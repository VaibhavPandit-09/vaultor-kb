//! Native GitHub App authorization. Only View is serialized to the renderer.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use uuid::Uuid;
use zeroize::{ZeroizeOnDrop, Zeroizing};

pub const VERIFICATION_URL: &str = "https://github.com/login/device";
const MAX_REPLY: usize = 64 * 1024;

#[derive(Debug, PartialEq, Eq)]
pub enum Error {
    InvalidReply,
    WrongScope,
    GrantUnavailable,
    Denied,
    Unavailable,
    Storage,
    StaleHandle,
}

/// IDs resolved and approved by the native deployment/account picker. This is never IPC input.
pub struct Trust {
    pub workspace: Uuid,
    pub client_id: String,
    pub account_id: u64,
    pub app_id: u64,
    pub installation_id: u64,
    pub repository_id: u64,
    pub repository_node_id: String,
}

impl Trust {
    fn key(&self) -> String {
        let identity = serde_json::json!([
            self.workspace,
            self.client_id,
            self.account_id,
            self.app_id,
            self.installation_id,
            self.repository_id,
            self.repository_node_id,
        ]);
        format!("{:x}", Sha256::digest(identity.to_string().as_bytes()))
    }
}

/// Monotonic time controls pending-device timers. Wall time is only used for durable expiry.
pub struct Time {
    pub monotonic_ms: u64,
    pub unix_seconds: u64,
}

pub trait Clock {
    fn now(&self) -> Time;
}

#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Status {
    Disconnected,
    AwaitingApproval,
    Connected,
    Cancelled,
    Expired,
    ReconnectRequired,
    Revoked,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    pub status: Status,
    pub connection_handle: Option<Uuid>,
    pub authorization: Option<Instructions>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Instructions {
    pub id: Uuid,
    pub verification_uri: &'static str,
    pub user_code: String,
    pub poll_after_ms: u64,
    pub expires_in_ms: u64,
}

/// Narrow native HTTP boundary. Implementations use the endpoint associated with the operation,
/// never URLs supplied by the renderer or returned by an OAuth response.
pub enum Operation {
    Device,
    Token,
    Account,
    Installations,
    Repositories(u64),
}

pub struct Reply {
    pub status: u16,
    pub body: Zeroizing<Vec<u8>>,
}

pub trait Http {
    fn request(
        &mut self,
        op: Operation,
        form: &[(&str, &str)],
        access: Option<&str>,
    ) -> Result<Reply, Error>;

    fn create_private_repository(&mut self, _body: &[u8], _access: &str) -> Result<Reply, Error> {
        Err(Error::Denied)
    }
}

pub trait Vault {
    fn load(&mut self, key: &str) -> Result<Option<Zeroizing<Vec<u8>>>, Error>;
    fn replace(&mut self, key: &str, data: &[u8]) -> Result<(), Error>;
    fn remove(&mut self, key: &str) -> Result<(), Error>;
}

#[derive(Deserialize, ZeroizeOnDrop)]
struct DeviceReply {
    device_code: String,
    user_code: String,
    verification_uri: String,
    expires_in: u64,
    interval: u64,
}

struct Pending {
    id: Uuid,
    reply: DeviceReply,
    deadline: u64,
    next_poll: u64,
    interval_ms: u64,
}

#[derive(Serialize, Deserialize, ZeroizeOnDrop)]
struct Credentials {
    access_token: String,
    refresh_token: String,
    access_expiry: u64,
    refresh_expiry: u64,
    #[serde(default)]
    account_id: u64,
}

#[derive(Deserialize, ZeroizeOnDrop)]
struct TokenReply {
    access_token: String,
    refresh_token: String,
    expires_in: u64,
    refresh_token_expires_in: u64,
    token_type: String,
}

impl TokenReply {
    fn into_credentials(mut self, now: u64) -> Result<Credentials, Error> {
        if !valid_token(&self.access_token, "ghu_")
            || !valid_token(&self.refresh_token, "ghr_")
            || !self.token_type.eq_ignore_ascii_case("bearer")
            || !(1..=28_800).contains(&self.expires_in)
            || !(1..=15_897_600).contains(&self.refresh_token_expires_in)
        {
            return Err(Error::InvalidReply);
        }
        Ok(Credentials {
            access_token: std::mem::take(&mut self.access_token),
            refresh_token: std::mem::take(&mut self.refresh_token),
            access_expiry: now.saturating_add(self.expires_in),
            refresh_expiry: now.saturating_add(self.refresh_token_expires_in),
            account_id: 0,
        })
    }
}

fn valid_token(value: &str, prefix: &str) -> bool {
    value.strip_prefix(prefix).is_some_and(|tail| {
        !tail.is_empty()
            && tail.len() <= 512
            && tail
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
    })
}

#[derive(Clone)]
pub struct AppIdentity {
    pub workspace: Uuid,
    pub client_id: String,
    pub app_id: u64,
}

impl AppIdentity {
    pub fn storage_key(&self, purpose: &str) -> String {
        let identity = serde_json::json!([purpose, self.workspace, self.client_id, self.app_id]);
        format!("{:x}", Sha256::digest(identity.to_string().as_bytes()))
    }
}

pub struct Authorization {
    app: AppIdentity,
    fixed: Option<Trust>,
    handle: Option<Uuid>,
    pending: Option<Pending>,
    approved_attempt: Option<(Uuid, u64)>,
    status: Status,
}

impl Authorization {
    pub fn new(trust: Trust) -> Self {
        let app = AppIdentity { workspace: trust.workspace, client_id: trust.client_id.clone(), app_id: trust.app_id };
        let mut authorization = Self::for_app(app);
        authorization.fixed = Some(trust);
        authorization
    }

    pub fn for_app(app: AppIdentity) -> Self {
        Self {
            app,
            fixed: None,
            handle: None,
            pending: None,
            approved_attempt: None,
            status: Status::Disconnected,
        }
    }

    fn key(&self) -> String {
        self.fixed.as_ref().map(Trust::key).unwrap_or_else(|| self.app.storage_key("github-user-grant-v1"))
    }

    pub fn view(&mut self, clock: &impl Clock) -> View {
        let now = clock.now().monotonic_ms;
        if self
            .pending
            .as_ref()
            .is_some_and(|pending| now >= pending.deadline)
        {
            self.pending = None;
            self.status = Status::Expired;
        }
        View {
            status: self.status,
            connection_handle: self.handle,
            authorization: self.pending.as_ref().map(|pending| Instructions {
                id: pending.id,
                verification_uri: VERIFICATION_URL,
                user_code: pending.reply.user_code.clone(),
                poll_after_ms: pending.next_poll.saturating_sub(now),
                expires_in_ms: pending.deadline.saturating_sub(now),
            }),
        }
    }

    pub fn start(&mut self, http: &mut impl Http, clock: &impl Clock) -> Result<View, Error> {
        if self.handle.is_some() {
            return Err(Error::WrongScope);
        }
        if self.view(clock).authorization.is_some() {
            return Ok(self.view(clock));
        }
        let sent = clock.now().monotonic_ms;
        let bytes = request(
            http,
            Operation::Device,
            &[("client_id", &self.app.client_id)],
            None,
        )?;
        let reply: DeviceReply = serde_json::from_slice(&bytes).map_err(|_| Error::InvalidReply)?;
        if reply.verification_uri != VERIFICATION_URL
            || !(1..=900).contains(&reply.expires_in)
            || !(1..=60).contains(&reply.interval)
            || !(8..=16).contains(&reply.user_code.len())
            || !reply
                .user_code
                .bytes()
                .all(|byte| byte.is_ascii_uppercase() || byte.is_ascii_digit() || byte == b'-')
            || reply.device_code.is_empty()
            || reply.device_code.len() > 512
        {
            return Err(Error::InvalidReply);
        }
        let interval_ms = reply.interval * 1000;
        let now = clock.now().monotonic_ms;
        self.pending = Some(Pending {
            id: Uuid::new_v4(),
            next_poll: now.saturating_add(interval_ms),
            deadline: sent.saturating_add(reply.expires_in * 1000),
            interval_ms,
            reply,
        });
        self.status = Status::AwaitingApproval;
        Ok(self.view(clock))
    }

    pub fn cancel(
        &mut self,
        id: Uuid,
        vault: &mut impl Vault,
        clock: &impl Clock,
    ) -> Result<View, Error> {
        self.view(clock);
        if self
            .pending
            .as_ref()
            .is_some_and(|pending| pending.id == id)
        {
            self.pending = None;
        } else if self
            .approved_attempt
            .is_some_and(|(attempt, deadline)| id == attempt && clock.now().monotonic_ms < deadline)
        {
            // A queued cancellation may get the native worker after the approval response.
            // Remove the freshly installed pair before returning cancellation to the renderer.
            self.disconnect(vault)?;
        } else {
            return Err(Error::StaleHandle);
        }
        self.status = Status::Cancelled;
        Ok(self.view(clock))
    }

    pub fn poll(
        &mut self,
        id: Uuid,
        http: &mut impl Http,
        vault: &mut impl Vault,
        clock: &impl Clock,
    ) -> Result<View, Error> {
        let status = self.view(clock);
        let Some(pending) = self.pending.as_mut().filter(|pending| pending.id == id) else {
            return if status.status == Status::Expired {
                Ok(status)
            } else {
                Err(Error::StaleHandle)
            };
        };
        if clock.now().monotonic_ms < pending.next_poll {
            return Ok(self.view(clock));
        }
        let repository = self.fixed.as_ref().map(|trust| trust.repository_id.to_string());
        let mut form = vec![
            ("client_id", self.app.client_id.as_str()),
            ("device_code", pending.reply.device_code.as_str()),
            ("grant_type", "urn:ietf:params:oauth:grant-type:device_code"),
        ];
        if let Some(repository) = &repository {
            form.push(("repository_id", repository));
        }
        let response = request(http, Operation::Token, &form, None);
        let now = clock.now();
        pending.next_poll = now.monotonic_ms.saturating_add(pending.interval_ms);
        if now.monotonic_ms >= pending.deadline {
            return Ok(self.view(clock));
        }
        let bytes = match response {
            Err(Error::Unavailable) => return Ok(self.view(clock)),
            Err(error) => {
                self.pending = None;
                self.status = Status::Revoked;
                return Err(error);
            }
            Ok(bytes) => bytes,
        };
        match token_status(&bytes)? {
            Some("authorization_pending") => return Ok(self.view(clock)),
            Some("slow_down") => {
                pending.interval_ms = pending.interval_ms.saturating_add(5000);
                pending.next_poll = now.monotonic_ms.saturating_add(pending.interval_ms);
                return Ok(self.view(clock));
            }
            Some("expired_token") => {
                self.pending = None;
                self.status = Status::Expired;
                return Ok(self.view(clock));
            }
            Some("access_denied") => {
                self.pending = None;
                self.status = Status::Revoked;
                return Ok(self.view(clock));
            }
            _ => {}
        }
        let deadline = pending.deadline;
        self.pending = None;
        self.status = Status::Revoked;
        let mut tokens = decode_tokens(&bytes, now.unix_seconds)?;
        tokens.account_id = self.verify(http, &tokens.access_token, 0)?;
        if clock.now().monotonic_ms >= deadline {
            self.status = Status::Expired;
            return Ok(self.view(clock));
        }
        persist(vault, &self.key(), &tokens)?;
        self.handle = Some(Uuid::new_v4());
        self.approved_attempt = Some((id, deadline));
        self.status = Status::Connected;
        Ok(self.view(clock))
    }

    /// Resume issues a new process-local handle. Stored credentials are revalidated before
    /// each online attempt, including before the repo-scoped adapter is constructed.
    pub fn resume(&mut self, vault: &mut impl Vault, clock: &impl Clock) -> Result<(), Error> {
        if self.handle.is_none() && self.pending.is_none() && self.status == Status::Disconnected {
            match read_tokens(vault, &self.key())? {
                Some(tokens) if tokens.refresh_expiry > clock.now().unix_seconds => {
                    self.handle = Some(Uuid::new_v4());
                    self.status = Status::Connected;
                }
                _ => self.require_reconnect(vault)?,
            }
        }
        Ok(())
    }

    pub fn disconnect(&mut self, vault: &mut impl Vault) -> Result<(), Error> {
        self.pending = None;
        self.approved_attempt = None;
        self.handle = None;
        self.status = Status::Disconnected;
        vault.remove(&self.key())
    }

    pub fn revoke(&mut self, vault: &mut impl Vault) -> Result<(), Error> {
        let result = self.disconnect(vault);
        self.status = Status::Revoked;
        result
    }

    fn require_reconnect(&mut self, vault: &mut impl Vault) -> Result<(), Error> {
        let result = self.disconnect(vault);
        self.status = Status::ReconnectRequired;
        result
    }

    /// Native-side access only. The callback is bound to the trusted repository.
    pub fn with_access<R>(
        &mut self,
        handle: Uuid,
        http: &mut impl Http,
        vault: &mut impl Vault,
        clock: &impl Clock,
        use_access: impl FnOnce(&str, &str) -> R,
    ) -> Result<R, Error> {
        let repository = self.fixed.as_ref().ok_or(Error::WrongScope)?.repository_node_id.clone();
        self.access(handle, http, vault, clock, |_, token, _| Ok(use_access(token, &repository)))
    }

    /// Only native callers may use this connection to enumerate or verify installation grants.
    pub fn with_app_access<R, H: Http>(
        &mut self,
        handle: Uuid,
        http: &mut H,
        vault: &mut impl Vault,
        clock: &impl Clock,
        use_access: impl FnOnce(&mut H, &str, u64) -> Result<R, Error>,
    ) -> Result<R, Error> {
        if self.fixed.is_some() {
            return Err(Error::WrongScope);
        }
        self.access(handle, http, vault, clock, use_access)
    }

    fn access<R, H: Http>(
        &mut self,
        handle: Uuid,
        http: &mut H,
        vault: &mut impl Vault,
        clock: &impl Clock,
        use_access: impl FnOnce(&mut H, &str, u64) -> Result<R, Error>,
    ) -> Result<R, Error> {
        if self.handle != Some(handle) {
            return Err(Error::StaleHandle);
        }
        let key = self.key();
        let Some(mut tokens) = read_tokens(vault, &key)? else {
            self.require_reconnect(vault)?;
            return Err(Error::Denied);
        };
        let now = clock.now().unix_seconds;
        if tokens.refresh_expiry <= now {
            self.require_reconnect(vault)?;
            return Err(Error::Denied);
        }
        if tokens.access_expiry <= now.saturating_add(30) {
            // Refresh is single-use. Remove the old durable pair before sending the request so
            // a crash or lost response cannot cause the old refresh token to be replayed.
            self.handle = None;
            self.status = Status::ReconnectRequired;
            vault.remove(&key)?;
            let response = request(
                http,
                Operation::Token,
                &[
                    ("client_id", &self.app.client_id),
                    ("grant_type", "refresh_token"),
                    ("refresh_token", &tokens.refresh_token),
                ],
                None,
            )?;
            let mut rotated = decode_tokens(&response, now)?;
            if rotated.refresh_token == tokens.refresh_token
                || rotated.access_token == tokens.access_token
            {
                return Err(Error::InvalidReply);
            }
            rotated.account_id = self.verify(http, &rotated.access_token, tokens.account_id)?;
            persist(vault, &key, &rotated)?;
            tokens = rotated;
            self.handle = Some(handle);
            self.status = Status::Connected;
        } else if let Err(error) = self.verify(http, &tokens.access_token, tokens.account_id) {
            if matches!(error, Error::Denied | Error::WrongScope) {
                self.revoke(vault)?;
            }
            return Err(error);
        }
        if tokens.access_expiry <= clock.now().unix_seconds {
            return Err(Error::Denied);
        }
        use_access(http, &tokens.access_token, tokens.account_id)
    }

    fn verify(&self, http: &mut impl Http, token: &str, expected_account: u64) -> Result<u64, Error> {
        let account = json_request(http, Operation::Account, token)?;
        let account_id = account["id"].as_u64().filter(|id| *id != 0).ok_or(Error::InvalidReply)?;
        if expected_account != 0 && account_id != expected_account {
            return Err(Error::WrongScope);
        }
        let Some(trust) = &self.fixed else { return Ok(account_id) };
        let installations = json_request(http, Operation::Installations, token)?;
        let repos = json_request(
            http,
            Operation::Repositories(trust.installation_id),
            token,
        )?;
        let installation = single(&installations, "installations")?;
        let repo = single(&repos, "repositories")?;
        let permissions = installation["permissions"]
            .as_object()
            .ok_or(Error::WrongScope)?;
        if account["id"].as_u64() != Some(trust.account_id)
            || installation["id"].as_u64() != Some(trust.installation_id)
            || installation["app_id"].as_u64() != Some(trust.app_id)
            || installation["repository_selection"].as_str() != Some("selected")
            || installation
                .get("suspended_at")
                .is_none_or(|value| !value.is_null())
            || permissions.get("contents").and_then(Value::as_str) != Some("write")
            || permissions.iter().any(|(key, value)| {
                key != "contents" && !(key == "metadata" && value.as_str() == Some("read"))
            })
            || repo["id"].as_u64() != Some(trust.repository_id)
            || repo["node_id"].as_str() != Some(&trust.repository_node_id)
            || !matches!(repo["visibility"].as_str(), Some("private" | "public"))
            || repo["permissions"]["push"].as_bool() != Some(true)
        {
            return Err(Error::WrongScope);
        }
        Ok(account_id)
    }
}

fn single<'a>(value: &'a Value, field: &str) -> Result<&'a Value, Error> {
    let members = value[field].as_array().ok_or(Error::WrongScope)?;
    if members.len() != 1 || value["total_count"].as_u64() != Some(1) {
        return Err(Error::WrongScope);
    }
    Ok(&members[0])
}

fn request(
    http: &mut impl Http,
    op: Operation,
    form: &[(&str, &str)],
    access: Option<&str>,
) -> Result<Zeroizing<Vec<u8>>, Error> {
    let reply = http.request(op, form, access)?;
    match reply.status {
        200 if reply.body.len() <= MAX_REPLY => Ok(reply.body),
        401 | 403 | 404 => Err(Error::Denied),
        429 | 500..=599 => Err(Error::Unavailable),
        _ => Err(Error::InvalidReply),
    }
}

fn json_request(http: &mut impl Http, op: Operation, access: &str) -> Result<Value, Error> {
    let reply = request(http, op, &[], Some(access))?;
    serde_json::from_slice(&reply).map_err(|_| Error::InvalidReply)
}

#[derive(Deserialize)]
struct TokenStatus<'a> {
    #[serde(borrow)]
    error: Option<&'a str>,
}

fn token_status(bytes: &[u8]) -> Result<Option<&str>, Error> {
    serde_json::from_slice::<TokenStatus>(bytes)
        .map(|status| status.error)
        .map_err(|_| Error::InvalidReply)
}

fn decode_tokens(bytes: &[u8], now: u64) -> Result<Credentials, Error> {
    match token_status(bytes)? {
        Some("bad_refresh_token" | "invalid_grant" | "access_denied") => Err(Error::Denied),
        Some(_) => Err(Error::InvalidReply),
        None => serde_json::from_slice::<TokenReply>(bytes)
            .map_err(|_| Error::InvalidReply)?
            .into_credentials(now),
    }
}

fn read_tokens(vault: &mut impl Vault, key: &str) -> Result<Option<Credentials>, Error> {
    vault
        .load(key)?
        .map(|bytes| serde_json::from_slice(&bytes).map_err(|_| Error::Storage))
        .transpose()
}

fn persist(vault: &mut impl Vault, key: &str, tokens: &Credentials) -> Result<(), Error> {
    let data = Zeroizing::new(serde_json::to_vec(tokens).map_err(|_| Error::Storage)?);
    vault.replace(key, &data)
}

#[cfg(all(windows, feature = "desktop"))]
#[path = "synced_library_auth_windows.rs"]
pub mod windows;

#[path = "synced_library_grants.rs"]
pub mod grants;

#[cfg(test)]
#[path = "synced_library_auth_tests.rs"]
mod tests;
