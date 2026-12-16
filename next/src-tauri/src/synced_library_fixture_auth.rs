//! Disposable authorization fixture. This module is absent from ordinary desktop builds.
use crate::synced_library_auth::{
    Authorization, Clock, Error, Http, Operation, Reply, Status, Time, Trust, Vault, View,
    VERIFICATION_URL,
};
use crate::synced_library_github::mock::{Link, MOCK_REPO_ID};
use serde_json::{json, Value};
use std::{
    path::Path,
    time::{Instant, SystemTime, UNIX_EPOCH},
};
use uuid::Uuid;
use zeroize::Zeroizing;

#[cfg(windows)]
type Store = crate::synced_library_auth::windows::WindowsVault;

#[cfg(not(windows))]
#[derive(Default)]
struct Store(std::collections::BTreeMap<String, Zeroizing<Vec<u8>>>);

#[cfg(not(windows))]
impl Vault for Store {
    fn load(&mut self, key: &str) -> Result<Option<Zeroizing<Vec<u8>>>, Error> {
        Ok(self.0.get(key).cloned())
    }

    fn replace(&mut self, key: &str, data: &[u8]) -> Result<(), Error> {
        self.0.insert(key.into(), Zeroizing::new(data.to_vec()));
        Ok(())
    }

    fn remove(&mut self, key: &str) -> Result<(), Error> {
        self.0.remove(key);
        Ok(())
    }
}

struct FixtureClock {
    started: Instant,
    advance_ms: u64,
    wall_offset_seconds: u64,
}

impl Clock for FixtureClock {
    fn now(&self) -> Time {
        Time {
            monotonic_ms: (self.started.elapsed().as_millis() as u64)
                .saturating_add(self.advance_ms),
            unix_seconds: SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_secs()
                .saturating_add(self.wall_offset_seconds),
        }
    }
}

pub struct FixtureAuth {
    pub workspace: Uuid,
    state: Authorization,
    clock: FixtureClock,
    store: Store,
    http: Simulated,
}

impl FixtureAuth {
    pub fn open(database: &Path, workspace: Uuid, resume: bool) -> Result<Self, Error> {
        #[cfg(windows)]
        let store = Store::new(
            &database
                .parent()
                .ok_or(Error::Storage)?
                .join("synced-library-qualification-credentials"),
        );
        #[cfg(not(windows))]
        let store = {
            let _ = database;
            Store::default()
        };
        let mut auth = Self {
            workspace,
            state: Authorization::new(Trust {
                workspace,
                client_id: "VaultorDisposable".into(),
                account_id: 1,
                app_id: 2,
                installation_id: 3,
                repository_id: 4,
                repository_node_id: MOCK_REPO_ID.into(),
            }),
            clock: FixtureClock {
                started: Instant::now(),
                advance_ms: 0,
                wall_offset_seconds: 0,
            },
            store,
            http: Simulated::default(),
        };
        if resume {
            auth.state.resume(&mut auth.store, &auth.clock)?;
        }
        Ok(auth)
    }

    pub fn view(&mut self) -> View {
        self.state.view(&self.clock)
    }

    pub fn start(&mut self) -> Result<View, Error> {
        self.state.start(&mut self.http, &self.clock)
    }

    pub fn poll(&mut self, id: Uuid) -> Result<View, Error> {
        self.state
            .poll(id, &mut self.http, &mut self.store, &self.clock)
    }

    pub fn cancel(&mut self, id: Uuid) -> Result<(), Error> {
        self.state
            .cancel(id, &mut self.store, &self.clock)
            .map(|_| ())
    }

    pub fn approve(&mut self, id: Uuid) -> Result<(), Error> {
        if self
            .view()
            .authorization
            .is_none_or(|pending| pending.id != id)
        {
            return Err(Error::StaleHandle);
        }
        self.http.approve();
        Ok(())
    }

    pub fn expire_code(&mut self, id: Uuid) -> Result<(), Error> {
        if self
            .view()
            .authorization
            .is_none_or(|pending| pending.id != id)
        {
            return Err(Error::StaleHandle);
        }
        self.advance(61_000);
        Ok(())
    }

    pub fn expire_access(&mut self, handle: Uuid) -> Result<(), Error> {
        self.validate_handle(handle)?;
        self.clock.wall_offset_seconds = self.clock.wall_offset_seconds.saturating_add(121);
        Ok(())
    }

    pub fn lose_refresh_reply(&mut self, handle: Uuid) -> Result<(), Error> {
        self.expire_access(handle)?;
        self.http.lose_refresh_reply = true;
        Ok(())
    }

    pub fn disconnect(&mut self) -> Result<(), Error> {
        self.state.disconnect(&mut self.store)
    }

    pub fn advance(&mut self, delta_ms: u64) {
        self.clock.advance_ms = self.clock.advance_ms.saturating_add(delta_ms);
    }

    pub fn validate_handle(&mut self, handle: Uuid) -> Result<(), Error> {
        if self.view().connection_handle == Some(handle) {
            Ok(())
        } else {
            Err(Error::StaleHandle)
        }
    }

    pub fn revoke(&mut self, handle: Uuid) -> Result<(), Error> {
        self.validate_handle(handle)?;
        self.http.revoked = true;
        // Exercise actual access reconciliation and vault deletion on an HTTP 403.
        self.use_mock_access(handle, |_| ())
    }

    pub fn use_mock_access<R>(
        &mut self,
        handle: Uuid,
        run: impl FnOnce(&str) -> R,
    ) -> Result<R, Error> {
        self.state.with_access(
            handle,
            &mut self.http,
            &mut self.store,
            &self.clock,
            |_, repo| run(repo),
        )
    }

    pub fn project(&mut self, previous: Link) -> Link {
        match self.view().status {
            Status::Connected if previous == Link::Offline => Link::Offline,
            Status::Connected => Link::Connected,
            Status::ReconnectRequired => Link::ReconnectRequired,
            Status::Revoked => Link::Revoked,
            _ => Link::Disconnected,
        }
    }
}

#[derive(Default)]
pub struct Simulated {
    approved: bool,
    revoked: bool,
    lose_refresh_reply: bool,
    serial: u64,
}

impl Simulated {
    pub fn approve(&mut self) { self.approved = true; }

    pub fn revoke(&mut self) { self.revoked = true; }

    fn token_pair(&mut self) -> Value {
        self.serial += 1;
        json!({
            "access_token":format!("ghu_disposable{}", self.serial),
            "refresh_token":format!("ghr_disposable{}", self.serial),
            "expires_in":120,"refresh_token_expires_in":600,"token_type":"bearer"
        })
    }
}

impl Http for Simulated {
    fn request(
        &mut self,
        op: Operation,
        form: &[(&str, &str)],
        _access: Option<&str>,
    ) -> Result<Reply, Error> {
        let result = match op {
            Operation::Device => {
                self.approved = false;
                self.revoked = false;
                json!({"device_code":"synthetic_device","user_code":"DEMO-CODE","verification_uri":VERIFICATION_URL,"expires_in":60,"interval":1})
            }
            Operation::Token if self.revoked => json!({"error":"bad_refresh_token"}),
            Operation::Token => {
                let device = form.contains(&("device_code", "synthetic_device"));
                if device && !self.approved {
                    json!({"error":"authorization_pending"})
                } else {
                    if let Some(serial) = form
                        .iter()
                        .find(|(key, _)| *key == "refresh_token")
                        .and_then(|(_, value)| value.strip_prefix("ghr_disposable"))
                        .and_then(|value| value.parse().ok())
                    {
                        self.serial = self.serial.max(serial);
                    }
                    let pair = self.token_pair();
                    if !device && std::mem::take(&mut self.lose_refresh_reply) {
                        return Err(Error::Unavailable);
                    }
                    pair
                }
            }
            _ if self.revoked => {
                return Ok(Reply {
                    status: 403,
                    body: Zeroizing::new(vec![]),
                })
            }
            Operation::Account => json!({"id":1}),
            Operation::Installations => json!({"total_count":1,"installations":[{
                "id":3,"app_id":2,"repository_selection":"selected","suspended_at":null,
                "account":{"id":8,"login":"disposable-user"},
                "permissions":{"contents":"write","metadata":"read"}
            }]}),
            Operation::Repositories(3) => json!({"total_count":1,"repositories":[{
                "id":4,"node_id":MOCK_REPO_ID,"visibility":"private","permissions":{"push":true},
                "owner":{"id":8,"login":"disposable-user"},"name":"notes-sandbox",
                "full_name":"disposable-user/notes-sandbox","archived":false,"disabled":false
            }]}),
            Operation::Repositories(_) => return Err(Error::WrongScope),
        };
        Ok(Reply {
            status: 200,
            body: Zeroizing::new(serde_json::to_vec(&result).map_err(|_| Error::InvalidReply)?),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn expiring_device_code_does_not_move_mock_credential_wall_clock() {
        let temp = tempfile::tempdir().unwrap();
        let mut auth =
            FixtureAuth::open(&temp.path().join("fixture.sqlite"), Uuid::new_v4(), false).unwrap();
        let instructions = auth.start().unwrap().authorization.unwrap();
        auth.expire_code(instructions.id).unwrap();
        assert_eq!(auth.view().status, Status::Expired);
        assert_eq!(auth.clock.advance_ms, 61_000);
        assert_eq!(auth.clock.wall_offset_seconds, 0);
    }
}
