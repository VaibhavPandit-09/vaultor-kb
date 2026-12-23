//! Disposable device-flow responses and clock controls for native fixture builds.
use crate::synced_library_auth::{
    Authorization, Clock, Error, Http, Operation, Reply, Time, Trust, Vault, View, VERIFICATION_URL,
};
use crate::synced_library_github::android_mock::MOCK_REPO_ID;
use serde_json::{json, Value};
use std::time::{Instant, SystemTime, UNIX_EPOCH};
use uuid::Uuid;
use zeroize::Zeroizing;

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
    http: Simulated,
}

impl FixtureAuth {
    pub fn new(workspace: Uuid) -> Self {
        Self {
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
            http: Simulated::default(),
        }
    }

    pub fn resume(&mut self, vault: &mut impl Vault) -> Result<(), Error> {
        self.state.resume(vault, &self.clock)
    }

    pub fn view(&mut self) -> View {
        self.state.view(&self.clock)
    }

    pub fn start(&mut self) -> Result<View, Error> {
        self.state.start(&mut self.http, &self.clock)
    }

    pub fn poll(&mut self, id: Uuid, vault: &mut impl Vault) -> Result<View, Error> {
        self.state.poll(id, &mut self.http, vault, &self.clock)
    }

    pub fn cancel(&mut self, id: Uuid, vault: &mut impl Vault) -> Result<(), Error> {
        self.state.cancel(id, vault, &self.clock).map(|_| ())
    }

    pub fn approve(&mut self, id: Uuid) -> Result<(), Error> {
        if self
            .view()
            .authorization
            .is_none_or(|pending| pending.id != id)
        {
            return Err(Error::StaleHandle);
        }
        self.http.approved = true;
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

    pub fn disconnect(&mut self, vault: &mut impl Vault) -> Result<(), Error> {
        self.state.disconnect(vault)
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

    pub fn revoke(&mut self, handle: Uuid, vault: &mut impl Vault) -> Result<(), Error> {
        self.validate_handle(handle)?;
        self.http.revoked = true;
        // Exercise actual access reconciliation and vault deletion on an HTTP 403.
        self.use_mock_access(handle, vault, |_| ())
    }

    pub fn use_mock_access<R>(
        &mut self,
        handle: Uuid,
        vault: &mut impl Vault,
        run: impl FnOnce(&str) -> R,
    ) -> Result<R, Error> {
        self.state
            .with_access(handle, &mut self.http, vault, &self.clock, |_, repo| {
                run(repo)
            })
    }
}

#[derive(Default)]
struct Simulated {
    approved: bool,
    revoked: bool,
    lose_refresh_reply: bool,
    serial: u64,
}

impl Simulated {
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
        access: Option<&str>,
    ) -> Result<Reply, Error> {
        let result = match op {
            Operation::Device => {
                if !form.contains(&("client_id", "VaultorDisposable")) || access.is_some() {
                    return Err(Error::WrongScope);
                }
                self.approved = false;
                self.revoked = false;
                json!({"device_code":"synthetic_device","user_code":"DEMO-CODE","verification_uri":VERIFICATION_URL,"expires_in":60,"interval":1})
            }
            Operation::Token if self.revoked => json!({"error":"bad_refresh_token"}),
            Operation::Token => {
                let device = form.contains(&("device_code", "synthetic_device"));
                if !form.contains(&("client_id", "VaultorDisposable"))
                    || access.is_some()
                    || (device && !form.contains(&("repository_id", "4")))
                {
                    return Err(Error::WrongScope);
                }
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
            _ if access.is_none_or(|token| !token.starts_with("ghu_disposable")) => {
                return Err(Error::Denied);
            }
            Operation::Account => json!({"id":1}),
            Operation::Installations => json!({"total_count":1,"installations":[{
                "id":3,"app_id":2,"repository_selection":"selected","suspended_at":null,
                "permissions":{"contents":"write","metadata":"read"}
            }]}),
            Operation::Repositories(3) => json!({"total_count":1,"repositories":[{
                "id":4,"node_id":MOCK_REPO_ID,"visibility":"private","permissions":{"push":true}
            }]}),
            Operation::Repositories(_) => return Err(Error::WrongScope),
        };
        Ok(Reply {
            status: 200,
            body: Zeroizing::new(serde_json::to_vec(&result).map_err(|_| Error::InvalidReply)?),
        })
    }
}
