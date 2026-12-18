use super::*;
use crate::synced_library_auth::Error as VaultError;
use std::{
    collections::VecDeque,
    io::Write,
    net::SocketAddr,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    thread,
};

#[derive(Default)]
struct MemoryVault(Option<Zeroizing<Vec<u8>>>);

impl Vault for MemoryVault {
    fn load(&mut self, _: &str) -> Result<Option<Zeroizing<Vec<u8>>>, VaultError> {
        Ok(self.0.clone())
    }
    fn replace(&mut self, _: &str, bytes: &[u8]) -> Result<(), VaultError> {
        self.0 = Some(Zeroizing::new(bytes.to_vec()));
        Ok(())
    }
    fn remove(&mut self, _: &str) -> Result<(), VaultError> {
        self.0 = None;
        Ok(())
    }
}

struct WireFixture {
    code: Option<(String, String)>,
    exchanges: VecDeque<Result<&'static str, Error>>,
    account: Account,
    seen: Vec<String>,
    cancel_on_root: Option<Arc<AtomicBool>>,
}

impl Default for WireFixture {
    fn default() -> Self {
        Self {
            code: None,
            exchanges: VecDeque::from([Ok("refresh-one")]),
            account: Account {
                drive: "drive".into(),
                root: "root".into(),
            },
            seen: Vec::new(),
            cancel_on_root: None,
        }
    }
}

impl Wire for WireFixture {
    fn token(&mut self, form: &[(&str, &str)]) -> Result<Zeroizing<Vec<u8>>, Error> {
        let get = |name| {
            form.iter()
                .find(|(key, _)| *key == name)
                .map(|(_, value)| *value)
        };
        let grant = get("grant_type").unwrap();
        assert!(get("client_secret").is_none());
        assert_eq!(get("scope"), Some(SCOPES));
        if grant == "authorization_code" {
            let (challenge, redirect) = self.code.take().unwrap();
            assert_eq!(get("code"), Some("disposable-code"));
            assert_eq!(get("redirect_uri"), Some(redirect.as_str()));
            assert_eq!(
                URL_SAFE_NO_PAD.encode(Sha256::digest(get("code_verifier").unwrap().as_bytes())),
                challenge
            );
        } else {
            self.seen.push(get("refresh_token").unwrap().to_owned());
        }
        let token = self.exchanges.pop_front().unwrap()?;
        Ok(Zeroizing::new(
            serde_json::to_vec(&serde_json::json!({
                "token_type": "Bearer", "scope": GRAPH_SCOPE,
                "access_token": "disposable-bearer", "refresh_token": token
            }))
            .unwrap(),
        ))
    }

    fn app_root(&mut self, access: &str) -> Result<Account, Error> {
        assert_eq!(access, "disposable-bearer");
        if let Some(flag) = self.cancel_on_root.take() {
            flag.store(true, Ordering::Release);
        }
        Ok(self.account.clone())
    }
}

fn auth() -> Auth<WireFixture, MemoryVault> {
    Auth::new(
        Uuid::new_v4(),
        Uuid::new_v4(),
        WireFixture::default(),
        MemoryVault::default(),
    )
    .unwrap()
}

fn deliver(port: u16, query: &str) {
    let mut stream = TcpStream::connect(SocketAddr::from((Ipv4Addr::LOCALHOST, port))).unwrap();
    write!(
        stream,
        "GET /?{query} HTTP/1.1\r\nHost: localhost:{port}\r\nConnection: close\r\n\r\n"
    )
    .unwrap();
    // Wait for the receiver to process the callback before another attempt.
    let _ = stream.read(&mut [0; 64]);
}

fn consent(auth: &mut Auth<WireFixture, MemoryVault>) -> Result<Account, Error> {
    consent_until(auth, || false)
}

fn consent_until(
    auth: &mut Auth<WireFixture, MemoryVault>,
    cancelled: impl Fn() -> bool,
) -> Result<Account, Error> {
    let attempt = auth.begin().unwrap();
    let url = attempt.authorization_url();
    assert_eq!(url.host_str(), Some("login.microsoftonline.com"));
    let lookup = |name| {
        url.query_pairs()
            .find(|(key, _)| key == name)
            .unwrap()
            .1
            .into_owned()
    };
    auth.wire.code = Some((lookup("code_challenge"), lookup("redirect_uri")));
    let port = attempt.redirect.port().unwrap();
    let state = lookup("state");
    let send = thread::spawn(move || {
        deliver(
            port,
            "code=intruder&state=00000000-0000-0000-0000-000000000000",
        );
        deliver(port, &format!("code=disposable-code&state={state}"));
    });
    let result = auth.complete(attempt, cancelled);
    send.join().unwrap();
    result
}

#[test]
fn real_socket_pkce_refresh_rotation_and_reconsent_keep_the_original_account() {
    let mut auth = auth();
    assert!(consent(&mut auth).is_ok());
    auth.wire.exchanges = VecDeque::from([
        Ok("refresh-two"),
        Err(Error::Unavailable),
        Err(Error::Reconnect),
        Ok("refresh-three"),
    ]);
    assert!(auth.refresh().is_ok());
    assert!(matches!(auth.refresh(), Err(Error::Unavailable)));
    assert!(auth.saved().unwrap().unwrap().refresh.is_some());
    assert!(matches!(auth.refresh(), Err(Error::Reconnect)));
    assert_eq!(
        auth.wire.seen,
        ["refresh-one", "refresh-two", "refresh-two"]
    );
    assert!(auth.saved().unwrap().unwrap().refresh.is_none());
    auth.wire.account.root = "another-root".into();
    assert!(matches!(consent(&mut auth), Err(Error::WrongAccount)));
    let saved = auth.saved().unwrap().unwrap();
    assert_eq!(saved.account.root, "root");
    assert!(saved.refresh.is_none());
    auth.wire.account.root = "root".into();
    auth.wire.exchanges.push_back(Ok("refresh-four"));
    assert!(consent(&mut auth).is_ok());
}

#[test]
fn local_cancel_and_provider_denial_do_not_exchange_or_change_storage() {
    let mut auth = auth();
    let attempt = auth.begin().unwrap();
    assert!(matches!(
        auth.complete(attempt, || true),
        Err(Error::Cancelled)
    ));
    let attempt = auth.begin().unwrap();
    let state = attempt.state;
    let port = attempt.redirect.port().unwrap();
    let send = thread::spawn(move || deliver(port, &format!("state={state}&error=access_denied")));
    assert!(matches!(
        auth.complete(attempt, || false),
        Err(Error::Cancelled)
    ));
    send.join().unwrap();
    assert!(auth.vault.0.is_none());
    assert_eq!(auth.wire.exchanges.len(), 1);
}

#[test]
fn cancelling_during_identity_verification_does_not_store_the_grant() {
    let mut auth = auth();
    let flag = Arc::new(AtomicBool::new(false));
    auth.wire.cancel_on_root = Some(flag.clone());
    assert!(matches!(
        consent_until(&mut auth, || flag.load(Ordering::Acquire)),
        Err(Error::Cancelled)
    ));
    assert!(auth.vault.0.is_none());
}
