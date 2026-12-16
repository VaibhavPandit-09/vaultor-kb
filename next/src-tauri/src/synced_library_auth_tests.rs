use super::*;
use serde_json::json;
use std::{cell::Cell, collections::VecDeque};

#[derive(Default)]
struct FakeClock(Cell<u64>);

impl Clock for FakeClock {
    fn now(&self) -> Time {
        Time {
            monotonic_ms: self.0.get(),
            unix_seconds: 1_700_000_000 + self.0.get() / 1000,
        }
    }
}

impl FakeClock {
    fn advance(&self, milliseconds: u64) {
        self.0.set(self.0.get() + milliseconds);
    }
}

#[derive(Default)]
struct Memory {
    entry: Option<(String, Zeroizing<Vec<u8>>)>,
    writes: usize,
    deletes: usize,
}

impl Vault for Memory {
    fn load(&mut self, key: &str) -> Result<Option<Zeroizing<Vec<u8>>>, Error> {
        Ok(self
            .entry
            .as_ref()
            .filter(|(id, _)| id == key)
            .map(|(_, bytes)| bytes.clone()))
    }

    fn replace(&mut self, key: &str, data: &[u8]) -> Result<(), Error> {
        self.writes += 1;
        self.entry = Some((key.to_owned(), Zeroizing::new(data.to_vec())));
        Ok(())
    }

    fn remove(&mut self, key: &str) -> Result<(), Error> {
        self.deletes += 1;
        if self.entry.as_ref().is_some_and(|(id, _)| id == key) {
            self.entry = None;
        }
        Ok(())
    }
}

struct Replies<'a> {
    remaining: VecDeque<Result<Reply, Error>>,
    discovery: bool,
    polls: usize,
    refreshes: usize,
    delay: Option<(&'a FakeClock, u64)>,
}

impl Http for Replies<'_> {
    fn request(
        &mut self,
        op: Operation,
        form: &[(&str, &str)],
        access: Option<&str>,
    ) -> Result<Reply, Error> {
        assert!(!form.iter().any(|(key, _)| *key == "client_secret"));
        match op {
            Operation::Device => assert_eq!(form, &[("client_id", "FixtureClient")]),
            Operation::Token if form.contains(&("grant_type", "refresh_token")) => {
                self.refreshes += 1;
                assert!(form.contains(&("refresh_token", "ghr_localOriginal")));
            }
            Operation::Token => {
                self.polls += 1;
                assert_eq!(form.contains(&("repository_id", "4")), !self.discovery);
                assert!(form.contains(&("device_code", "privateDeviceCode")));
                if let Some((clock, milliseconds)) = self.delay.take() {
                    clock.advance(milliseconds);
                }
            }
            Operation::Account | Operation::Installations | Operation::Repositories(3) => {
                assert!(access.is_some_and(|token| token.starts_with("ghu_local")));
            }
            Operation::Repositories(_) => panic!("unexpected installation"),
        }
        self.remaining.pop_front().expect("unexpected HTTP request")
    }
}

fn trust() -> Trust {
    Trust {
        workspace: Uuid::nil(),
        client_id: "FixtureClient".into(),
        account_id: 1,
        app_id: 2,
        installation_id: 3,
        repository_id: 4,
        repository_node_id: "R_fixture".into(),
    }
}

fn replies(values: impl IntoIterator<Item = Value>) -> Replies<'static> {
    Replies {
        remaining: values
            .into_iter()
            .map(|value| {
                Ok(Reply {
                    status: 200,
                    body: Zeroizing::new(serde_json::to_vec(&value).unwrap()),
                })
            })
            .collect(),
        discovery: false,
        polls: 0,
        refreshes: 0,
        delay: None,
    }
}

fn device(uri: &str) -> Value {
    json!({"device_code":"privateDeviceCode","user_code":"ABCD-1234","verification_uri":uri,"interval":2,"expires_in":30})
}

fn tokens(suffix: &str) -> Value {
    json!({"access_token":format!("ghu_local{suffix}"), "refresh_token":format!("ghr_local{suffix}"),
        "token_type":"bearer","expires_in":60,"refresh_token_expires_in":600})
}

fn identity() -> [Value; 3] {
    [
        json!({"id":1}),
        json!({"total_count":1,"installations":[{
            "id":3,"app_id":2,"repository_selection":"selected","suspended_at":null,
            "permissions":{"contents":"write","metadata":"read"}
        }]}),
        json!({"total_count":1,"repositories":[{"id":4,"node_id":"R_fixture","visibility":"private","permissions":{"push":true}}]}),
    ]
}

fn connect(auth: &mut Authorization, clock: &FakeClock, vault: &mut Memory) -> Uuid {
    let mut http = replies(
        [device(VERIFICATION_URL), tokens("Original")]
            .into_iter()
            .chain(identity()),
    );
    let start = auth.start(&mut http, clock).unwrap();
    clock.advance(2000);
    auth.poll(start.authorization.unwrap().id, &mut http, vault, clock)
        .unwrap()
        .connection_handle
        .unwrap()
}

#[test]
fn renderer_instructions_obey_interval_slowdown_and_cancel_without_exposing_device_code() {
    let clock = FakeClock::default();
    let mut auth = Authorization::new(trust());
    let mut vault = Memory::default();
    let mut http = replies([device(VERIFICATION_URL), json!({"error":"slow_down"})]);
    let start = auth.start(&mut http, &clock).unwrap();
    let wire = serde_json::to_string(&start).unwrap();
    assert!(wire.contains("ABCD-1234"));
    assert!(!wire.contains("privateDeviceCode"));
    let id = start.authorization.unwrap().id;
    auth.poll(id, &mut http, &mut vault, &clock).unwrap();
    assert_eq!(http.polls, 0);
    clock.advance(2000);
    let view = auth.poll(id, &mut http, &mut vault, &clock).unwrap();
    assert_eq!(view.authorization.unwrap().poll_after_ms, 7000);
    clock.advance(6999);
    auth.poll(id, &mut http, &mut vault, &clock).unwrap();
    assert_eq!(http.polls, 1);
    assert_eq!(
        auth.cancel(id, &mut vault, &clock).unwrap().status,
        Status::Cancelled
    );
    assert!(matches!(
        auth.poll(id, &mut http, &mut vault, &clock),
        Err(Error::StaleHandle)
    ));
    assert!(vault.entry.is_none());
}

#[test]
fn refuses_foreign_verification_url_and_drops_approval_received_after_deadline() {
    let clock = FakeClock::default();
    let mut auth = Authorization::new(trust());
    let mut vault = Memory::default();
    assert!(matches!(
        auth.start(
            &mut replies([device("https://example.invalid/device")]),
            &clock
        ),
        Err(Error::InvalidReply)
    ));
    let mut http = replies([device(VERIFICATION_URL), tokens("Original")]);
    let id = auth
        .start(&mut http, &clock)
        .unwrap()
        .authorization
        .unwrap()
        .id;
    clock.advance(2000);
    // Simulate a response arriving after the device-flow deadline.
    let mut delayed = Replies {
        delay: Some((&clock, 29_000)),
        ..http
    };
    assert_eq!(
        auth.poll(id, &mut delayed, &mut vault, &clock)
            .unwrap()
            .status,
        Status::Expired
    );
    assert!(vault.entry.is_none());
}

#[test]
fn queued_cancellation_removes_credentials_if_approval_won_the_response_race() {
    let clock = FakeClock::default();
    let mut auth = Authorization::new(trust());
    let mut vault = Memory::default();
    let mut http = replies(
        [device(VERIFICATION_URL), tokens("Original")]
            .into_iter()
            .chain(identity()),
    );
    let id = auth
        .start(&mut http, &clock)
        .unwrap()
        .authorization
        .unwrap()
        .id;
    clock.advance(2000);
    let handle = auth
        .poll(id, &mut http, &mut vault, &clock)
        .unwrap()
        .connection_handle
        .unwrap();
    assert!(vault.entry.is_some());
    let cancelled = auth.cancel(id, &mut vault, &clock).unwrap();
    assert_eq!(cancelled.status, Status::Cancelled);
    assert!(cancelled.connection_handle.is_none() && vault.entry.is_none());
    assert!(matches!(
        auth.with_access(handle, &mut http, &mut vault, &clock, |_, _| ()),
        Err(Error::StaleHandle)
    ));
}

#[test]
fn refresh_rotates_atomically_and_rejects_stale_handles_after_restart() {
    let clock = FakeClock::default();
    let mut auth = Authorization::new(trust());
    let mut vault = Memory::default();
    let original = connect(&mut auth, &clock, &mut vault);
    let mut auth = Authorization::new(trust());
    auth.resume(&mut vault, &clock).unwrap();
    let resumed = auth.view(&clock).connection_handle.unwrap();
    assert_ne!(resumed, original);
    assert!(matches!(
        auth.with_access(original, &mut replies([]), &mut vault, &clock, |_, _| ()),
        Err(Error::StaleHandle)
    ));
    clock.advance(31_000);
    let mut http = replies([tokens("Rotated")].into_iter().chain(identity()));
    auth.with_access(resumed, &mut http, &mut vault, &clock, |access, repo| {
        assert_eq!(access, "ghu_localRotated");
        assert_eq!(repo, "R_fixture");
    })
    .unwrap();
    assert_eq!(http.refreshes, 1);
    assert_eq!(vault.writes, 2);
    assert_eq!(vault.deletes, 1);
    let wire = serde_json::to_string(&auth.view(&clock)).unwrap();
    assert!(!wire.contains("ghu_") && !wire.contains("ghr_"));
    auth.disconnect(&mut vault).unwrap();
    assert!(vault.entry.is_none());
    assert!(auth.view(&clock).connection_handle.is_none());
}

#[test]
fn lost_refresh_response_keeps_old_pair_unusable_and_requires_new_authorization() {
    let clock = FakeClock::default();
    let mut auth = Authorization::new(trust());
    let mut vault = Memory::default();
    let handle = connect(&mut auth, &clock, &mut vault);
    clock.advance(31_000);
    let mut interrupted = replies([]);
    interrupted.remaining.push_back(Err(Error::Unavailable));
    assert!(matches!(
        auth.with_access(handle, &mut interrupted, &mut vault, &clock, |_, _| ()),
        Err(Error::Unavailable)
    ));
    assert!(vault.entry.is_none());
    assert_eq!(auth.view(&clock).status, Status::ReconnectRequired);
    assert!(matches!(
        auth.with_access(handle, &mut interrupted, &mut vault, &clock, |_, _| ()),
        Err(Error::StaleHandle)
    ));
    assert_eq!(interrupted.refreshes, 1);

    let mut restarted = Authorization::new(trust());
    restarted.resume(&mut vault, &clock).unwrap();
    assert_eq!(restarted.view(&clock).status, Status::ReconnectRequired);
    assert!(restarted.view(&clock).connection_handle.is_none());
}

#[test]
fn refuses_broad_grant_and_erases_a_credential_when_access_is_revoked() {
    let clock = FakeClock::default();
    let mut auth = Authorization::new(trust());
    let mut vault = Memory::default();
    let mut evidence = identity();
    evidence[2]["total_count"] = json!(2);
    let mut broad = replies(
        [device(VERIFICATION_URL), tokens("Original")]
            .into_iter()
            .chain(evidence),
    );
    let id = auth
        .start(&mut broad, &clock)
        .unwrap()
        .authorization
        .unwrap()
        .id;
    clock.advance(2000);
    assert!(matches!(
        auth.poll(id, &mut broad, &mut vault, &clock),
        Err(Error::WrongScope)
    ));
    assert!(vault.entry.is_none());

    let handle = connect(&mut auth, &clock, &mut vault);
    let mut denied = replies([]);
    denied.remaining.push_back(Ok(Reply {
        status: 403,
        body: Zeroizing::new(vec![]),
    }));
    assert!(matches!(
        auth.with_access(handle, &mut denied, &mut vault, &clock, |_, _| ()),
        Err(Error::Denied)
    ));
    assert!(vault.entry.is_none());
    assert_eq!(auth.view(&clock).status, Status::Revoked);
}


#[test]
fn a_public_repository_still_requires_the_exact_native_grant() {
    for (repo_id, visibility, expected) in [(4, "public", true), (99, "public", false), (4, "internal", false)] {
        let clock = FakeClock::default();
        let mut auth = Authorization::new(trust());
        let mut vault = Memory::default();
        let mut identity = identity();
        identity[2]["repositories"][0]["visibility"] = json!(visibility);
        identity[2]["repositories"][0]["id"] = json!(repo_id);
        let mut http = replies([device(VERIFICATION_URL), tokens("Original")].into_iter().chain(identity));
        let id = auth.start(&mut http, &clock).unwrap().authorization.unwrap().id;
        clock.advance(2000);
        let result = auth.poll(id, &mut http, &mut vault, &clock);
        assert_eq!(result.ok().and_then(|view| view.connection_handle).is_some(), expected);
        assert_eq!(vault.writes, usize::from(expected));
    }
}

#[test]
fn discovery_lease_rotates_only_for_the_same_account_and_fails_closed_after_revocation() {
    let clock = FakeClock::default();
    let mut vault = Memory::default();
    let app = AppIdentity { workspace: Uuid::new_v4(), client_id: "FixtureClient".into(), app_id: 2 };
    let mut auth = Authorization::for_app(app.clone());
    let mut http = replies([device(VERIFICATION_URL), tokens("Original"), json!({"id":1})]);
    http.discovery = true;
    let id = auth.start(&mut http, &clock).unwrap().authorization.unwrap().id;
    clock.advance(2000);
    let handle = auth.poll(id, &mut http, &mut vault, &clock).unwrap().connection_handle.unwrap();

    let mut different_workspace = Authorization::for_app(AppIdentity { workspace: Uuid::new_v4(), ..app });
    different_workspace.resume(&mut vault, &clock).unwrap();
    assert!(different_workspace.view(&clock).connection_handle.is_none());

    clock.advance(61_000);
    let mut refresh = replies([tokens("Rotated"), json!({"id":1})]);
    let account = auth.with_app_access(handle, &mut refresh, &mut vault, &clock, |_, token, account| {
        assert_eq!(token, "ghu_localRotated");
        Ok(account)
    }).unwrap();
    assert_eq!(account, 1);
    assert_eq!(refresh.refreshes, 1);

    let mut revoked = replies([]);
    revoked.remaining.push_back(Ok(Reply { status: 401, body: Zeroizing::new(vec![]) }));
    assert_eq!(auth.with_app_access(handle, &mut revoked, &mut vault, &clock,
        |_, _, _| -> Result<(), Error> { panic!("revocation must block native repository access") }),
        Err(Error::Denied));
    assert_eq!(auth.view(&clock).status, Status::Revoked);
    assert!(vault.entry.is_none());
}

#[test]
fn discovery_rejects_an_account_change_during_refresh() {
    let clock = FakeClock::default();
    let mut vault = Memory::default();
    let mut auth = Authorization::for_app(AppIdentity { workspace: Uuid::nil(), client_id: "FixtureClient".into(), app_id: 2 });
    let mut http = replies([device(VERIFICATION_URL), tokens("Original"), json!({"id":1})]);
    http.discovery = true;
    let id = auth.start(&mut http, &clock).unwrap().authorization.unwrap().id;
    clock.advance(2000);
    let handle = auth.poll(id, &mut http, &mut vault, &clock).unwrap().connection_handle.unwrap();
    clock.advance(61_000);
    let mut refresh = replies([tokens("Rotated"), json!({"id":99})]);
    assert_eq!(auth.with_app_access(handle, &mut refresh, &mut vault, &clock,
        |_, _, _| -> Result<(), Error> { panic!("account mismatch must block native repository access") }),
        Err(Error::WrongScope));
    assert!(vault.entry.is_none());
}
