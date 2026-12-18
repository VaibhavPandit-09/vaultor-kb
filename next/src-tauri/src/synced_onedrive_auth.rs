//! Native public-client OneDrive authentication for disposable qualification.
//! The exact app-root identity, not a display name or unverified token claim,
//! binds refresh material to the existing workspace.
use crate::synced_library_auth::Vault;
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    io::{Read, Write},
    net::{Ipv4Addr, TcpListener, TcpStream},
    time::{Duration, Instant},
};
use url::Url;
use uuid::Uuid;
use zeroize::{ZeroizeOnDrop, Zeroizing};

pub const AUTHORITY: &str = "https://login.microsoftonline.com/consumers";
pub const GRAPH_SCOPE: &str = "https://graph.microsoft.com/Files.ReadWrite.AppFolder";
const SCOPES: &str = "https://graph.microsoft.com/Files.ReadWrite.AppFolder offline_access";
const CALLBACK_LIMIT: usize = 8192;
pub(super) const MAX_REPLY: usize = 64 * 1024;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Error {
    Cancelled,
    TimedOut,
    InvalidReturn,
    Reconnect,
    WrongAccount,
    Unavailable,
    Storage,
}

#[derive(Clone, Eq, PartialEq, Deserialize, Serialize)]
pub struct Account {
    pub drive: String,
    pub root: String,
}

impl Account {
    pub(super) fn valid(&self) -> bool {
        [&self.drive, &self.root].iter().all(|id| {
            !id.is_empty()
                && id.len() <= 256
                && id
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'!' | b'_' | b'-' | b'.'))
        })
    }
}

#[derive(Deserialize, ZeroizeOnDrop)]
struct TokenReply {
    token_type: String,
    scope: String,
    access_token: String,
    refresh_token: Option<String>,
}

/// Native I/O injection. No tokens cross the renderer or Android view boundary.
pub trait Wire {
    fn token(&mut self, form: &[(&str, &str)]) -> Result<Zeroizing<Vec<u8>>, Error>;
    fn app_root(&mut self, access: &str) -> Result<Account, Error>;
}

#[derive(Deserialize, Serialize, ZeroizeOnDrop)]
struct Saved {
    #[zeroize(skip)]
    account: Account,
    refresh: Option<String>,
}

/// Owns one workspace's grant independently of the SQLite cache and outbox.
pub struct Auth<W, V> {
    client_id: Uuid,
    key: String,
    wire: W,
    vault: V,
}

impl<W: Wire, V: Vault> Auth<W, V> {
    pub fn new(client_id: Uuid, workspace: Uuid, wire: W, vault: V) -> Result<Self, Error> {
        if client_id.is_nil() || workspace.is_nil() {
            return Err(Error::Unavailable);
        }
        let key = format!(
            "{:x}",
            Sha256::digest(format!(
                "vaultor-onedrive-personal-v1/{client_id}/{workspace}"
            ))
        );
        Ok(Self {
            client_id,
            key,
            wire,
            vault,
        })
    }

    /// Caller opens browser using the returned URL. The listener exists first.
    pub fn begin(&self) -> Result<Loopback, Error> {
        Loopback::bind(self.client_id)
    }

    /// Account return and consent are performed as a single native operation.
    pub fn complete(
        &mut self,
        attempt: Loopback,
        cancelled: impl Fn() -> bool,
    ) -> Result<Account, Error> {
        if attempt.client_id != self.client_id {
            return Err(Error::InvalidReturn);
        }
        let expected = self.saved()?.map(|saved| saved.account.clone());
        let code = attempt.wait(&cancelled)?;
        let id = self.client_id.to_string();
        let reply = self.wire.token(&[
            ("client_id", &id),
            ("grant_type", "authorization_code"),
            ("scope", SCOPES),
            ("redirect_uri", attempt.redirect.as_str()),
            ("code", &code),
            ("code_verifier", &attempt.verifier),
        ]);
        if cancelled() {
            return Err(Error::Cancelled);
        }
        self.accept(&reply?, expected, None, cancelled)
            .map(|(account, _)| account)
    }

    /// Obtain and revalidate a fresh access token in native code. A transient
    /// error retains credentials. Revocation clears only the refresh token.
    pub fn refresh(&mut self) -> Result<(Account, Zeroizing<String>), Error> {
        let mut saved = self.saved()?.ok_or(Error::Reconnect)?;
        let refresh = saved.refresh.as_deref().ok_or(Error::Reconnect)?;
        let id = self.client_id.to_string();
        let result = self.wire.token(&[
            ("client_id", &id),
            ("grant_type", "refresh_token"),
            ("scope", SCOPES),
            ("refresh_token", refresh),
        ]);
        match result {
            Err(Error::Reconnect) => {
                saved.refresh = None;
                self.persist(&saved)?;
                Err(Error::Reconnect)
            }
            Ok(body) => match self.accept(
                &body,
                Some(saved.account.clone()),
                saved.refresh.take().map(Zeroizing::new),
                || false,
            ) {
                Err(Error::Reconnect) => {
                    self.persist(&Saved {
                        account: saved.account.clone(),
                        refresh: None,
                    })?;
                    Err(Error::Reconnect)
                }
                result => result,
            },
            Err(error) => Err(error),
        }
    }

    fn accept(
        &mut self,
        body: &[u8],
        expected: Option<Account>,
        old_refresh: Option<Zeroizing<String>>,
        cancelled: impl Fn() -> bool,
    ) -> Result<(Account, Zeroizing<String>), Error> {
        if body.len() > MAX_REPLY {
            return Err(Error::InvalidReturn);
        }
        let mut reply: TokenReply =
            serde_json::from_slice(body).map_err(|_| Error::InvalidReturn)?;
        let valid = |value: &str| {
            !value.is_empty()
                && value.len() <= 8192
                && !value
                    .bytes()
                    .any(|b| b.is_ascii_control() || b.is_ascii_whitespace())
        };
        let mut graph = false;
        for scope in reply.scope.split_ascii_whitespace() {
            match scope {
                GRAPH_SCOPE | "Files.ReadWrite.AppFolder" => graph = true,
                "offline_access" | "openid" | "profile" | "email" => {}
                _ => return Err(Error::InvalidReturn),
            }
        }
        if !graph
            || !reply.token_type.eq_ignore_ascii_case("bearer")
            || !valid(&reply.access_token)
            || reply
                .refresh_token
                .as_deref()
                .is_some_and(|key| !valid(key))
        {
            return Err(Error::InvalidReturn);
        }
        let access = Zeroizing::new(std::mem::take(&mut reply.access_token));
        let refresh = reply
            .refresh_token
            .take()
            .map(Zeroizing::new)
            .or(old_refresh)
            .ok_or(Error::Reconnect)?;
        let account = self.wire.app_root(&access)?;
        if !account.valid() {
            return Err(Error::InvalidReturn);
        }
        if expected.is_some_and(|saved| saved != account) {
            return Err(Error::WrongAccount);
        }
        if cancelled() {
            return Err(Error::Cancelled);
        }
        self.persist(&Saved {
            account: account.clone(),
            refresh: Some(refresh.as_str().to_owned()),
        })?;
        Ok((account, access))
    }

    /// The sealed binding can identify cached data while offline or after revocation.
    pub fn bound_account(&mut self) -> Result<Option<Account>, Error> {
        self.saved()?.map(|saved| {
            if !saved.account.valid() {
                return Err(Error::Storage);
            }
            Ok(saved.account.clone())
        }).transpose()
    }

    fn saved(&mut self) -> Result<Option<Saved>, Error> {
        self.vault
            .load(&self.key)
            .map_err(|_| Error::Storage)?
            .map(|bytes| serde_json::from_slice(&bytes).map_err(|_| Error::Storage))
            .transpose()
    }

    fn persist(&mut self, saved: &Saved) -> Result<(), Error> {
        let bytes = Zeroizing::new(serde_json::to_vec(saved).map_err(|_| Error::Storage)?);
        self.vault
            .replace(&self.key, &bytes)
            .map_err(|_| Error::Storage)
    }
}

pub struct Loopback {
    listener: TcpListener,
    client_id: Uuid,
    redirect: Url,
    state: Uuid,
    verifier: Zeroizing<String>,
    deadline: Instant,
}

impl Loopback {
    fn bind(client_id: Uuid) -> Result<Self, Error> {
        let listener =
            TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).map_err(|_| Error::Unavailable)?;
        listener
            .set_nonblocking(true)
            .map_err(|_| Error::Unavailable)?;
        let port = listener
            .local_addr()
            .map_err(|_| Error::Unavailable)?
            .port();
        let redirect =
            Url::parse(&format!("http://localhost:{port}/")).map_err(|_| Error::Unavailable)?;
        let verifier = Zeroizing::new(format!(
            "{}{}",
            Uuid::new_v4().simple(),
            Uuid::new_v4().simple()
        ));
        Ok(Self {
            listener,
            client_id,
            redirect,
            state: Uuid::new_v4(),
            verifier,
            deadline: Instant::now() + Duration::from_secs(180),
        })
    }

    pub fn authorization_url(&self) -> Url {
        let mut url = Url::parse(&format!("{AUTHORITY}/oauth2/v2.0/authorize"))
            .expect("fixed Microsoft authorization origin");
        url.query_pairs_mut()
            .append_pair("client_id", &self.client_id.to_string())
            .append_pair("response_type", "code")
            .append_pair("response_mode", "query")
            .append_pair("scope", SCOPES)
            .append_pair("redirect_uri", self.redirect.as_str())
            .append_pair("state", &self.state.to_string())
            .append_pair("code_challenge_method", "S256")
            .append_pair(
                "code_challenge",
                &URL_SAFE_NO_PAD.encode(Sha256::digest(self.verifier.as_bytes())),
            )
            .append_pair("prompt", "select_account");
        url
    }

    fn wait(&self, cancelled: impl Fn() -> bool) -> Result<Zeroizing<String>, Error> {
        while Instant::now() < self.deadline {
            if cancelled() {
                return Err(Error::Cancelled);
            }
            let mut stream = match self.listener.accept() {
                Ok((stream, _)) => stream,
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                    std::thread::sleep(Duration::from_millis(25));
                    continue;
                }
                Err(_) => return Err(Error::Unavailable),
            };
            let result = self.receive(&mut stream);
            let (status, message) = match &result {
                Ok(_) => ("200 OK", "Return received. Continue in Vaultor."),
                Err(Error::Cancelled) => ("200 OK", "Sign-in cancelled. Return to Vaultor."),
                _ => ("400 Bad Request", "Invalid sign-in return."),
            };
            let _ = stream.set_write_timeout(Some(Duration::from_secs(1)));
            let _ = write!(stream, "HTTP/1.1 {status}\r\nContent-Type: text/plain\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{message}", message.len());
            if cancelled() {
                return Err(Error::Cancelled);
            }
            match result {
                Err(Error::InvalidReturn) => continue,
                _ => return result,
            }
        }
        Err(Error::TimedOut)
    }

    fn receive(&self, stream: &mut TcpStream) -> Result<Zeroizing<String>, Error> {
        let expected_host = format!("localhost:{}", self.redirect.port().ok_or(Error::InvalidReturn)?);
        let target = read_loopback_target(stream, self.deadline, &expected_host)?;
        if !target.starts_with("/?") { return Err(Error::InvalidReturn) }
        let mut state = None;
        let mut code = None;
        let mut error = None;
        for (name, value) in url::form_urlencoded::parse(target[2..].as_bytes()) {
            let field = match name.as_ref() {
                "state" => &mut state,
                "code" => &mut code,
                "error" => &mut error,
                _ => continue,
            };
            if field.replace(Zeroizing::new(value.into_owned())).is_some() {
                return Err(Error::InvalidReturn);
            }
        }
        if !state
            .as_ref()
            .is_some_and(|state| Uuid::parse_str(state).ok() == Some(self.state))
        {
            return Err(Error::InvalidReturn);
        }
        match (code, error) {
            (Some(code), None)
                if !code.is_empty() && !code.bytes().any(|b| b.is_ascii_control()) =>
            {
                Ok(code)
            }
            (None, Some(error)) if error.as_str() == "access_denied" => Err(Error::Cancelled),
            _ => Err(Error::InvalidReturn),
        }
    }
}

/// Read one bounded HTTP request on the native OAuth loopback listener.
pub(crate) fn read_loopback_target(stream: &mut TcpStream, deadline: Instant, expected_host: &str)
    -> Result<Zeroizing<String>, Error>
{
        // Limit the total time per request so slow local clients cannot keep the
        // authorization listener alive past its outer deadline.
        let expires = deadline.min(Instant::now() + Duration::from_secs(2));
        let mut bytes = Zeroizing::new(Vec::new());
        let mut chunk = [0; 512];
        while !bytes.windows(4).any(|part| part == b"\r\n\r\n") {
            let left = expires.saturating_duration_since(Instant::now());
            if left.is_zero() || bytes.len() >= CALLBACK_LIMIT {
                return Err(Error::InvalidReturn);
            }
            stream
                .set_read_timeout(Some(left))
                .map_err(|_| Error::InvalidReturn)?;
            let count = stream.read(&mut chunk).map_err(|_| Error::InvalidReturn)?;
            if count == 0 || bytes.len() + count > CALLBACK_LIMIT {
                return Err(Error::InvalidReturn);
            }
            bytes.extend_from_slice(&chunk[..count]);
            chunk.fill(0);
        }
        let raw = std::str::from_utf8(&bytes).map_err(|_| Error::InvalidReturn)?;
        let mut lines = raw.split("\r\n");
        let mut fields = lines.next().ok_or(Error::InvalidReturn)?.split(' ');
        let (Some("GET"), Some(target), Some("HTTP/1.1"), None) =
            (fields.next(), fields.next(), fields.next(), fields.next())
        else {
            return Err(Error::InvalidReturn);
        };
        let mut hosts = lines
            .take_while(|line| !line.is_empty())
            .filter_map(|line| line.split_once(':'))
            .filter(|(name, _)| name.eq_ignore_ascii_case("host"));
        if !hosts
            .next()
            .is_some_and(|(_, host)| host.trim() == expected_host)
            || hosts.next().is_some()
            || target.len() > CALLBACK_LIMIT
        {
            return Err(Error::InvalidReturn);
        }
        Ok(Zeroizing::new(target.to_owned()))
}

#[cfg(all(windows, feature = "desktop"))]
#[path = "synced_onedrive_auth_windows.rs"]
pub mod windows;

#[cfg(test)]
#[path = "synced_onedrive_auth_tests.rs"]
mod tests;
