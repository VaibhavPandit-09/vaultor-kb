//! Windows setup. Deployment pins and credential transport are native-only.
use std::{path::Path, time::{Instant, SystemTime, UNIX_EPOCH}};
use serde::{Deserialize, Serialize};
use uuid::Uuid;
use vaultor_next::{
    synced_library::{Provider, Repository},
    synced_library_auth::{Authorization, Clock, Error, Time, Trust, View, windows::{WindowsHttp, WindowsVault}},
    synced_library_github::{Github, SetupCatalog, WindowsGithubHttp},
};

pub fn trust(workspace: Uuid) -> Option<Trust> {
    fn id(value: Option<&str>) -> Option<u64> {
        value?.parse::<u64>().ok().filter(|value| *value > 0)
    }
    fn identifier(value: Option<&str>) -> Option<String> {
        value.filter(|value| !value.is_empty() && value.len() <= 128 &&
            value.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-')))
            .map(str::to_owned)
    }
    Some(Trust {
        workspace,
        client_id: identifier(option_env!("VAULTOR_SYNC_GITHUB_CLIENT_ID"))?,
        account_id: id(option_env!("VAULTOR_SYNC_GITHUB_ACCOUNT_ID"))?,
        app_id: id(option_env!("VAULTOR_SYNC_GITHUB_APP_ID"))?,
        installation_id: id(option_env!("VAULTOR_SYNC_GITHUB_INSTALLATION_ID"))?,
        repository_id: id(option_env!("VAULTOR_SYNC_GITHUB_REPOSITORY_ID"))?,
        repository_node_id: identifier(option_env!("VAULTOR_SYNC_GITHUB_REPOSITORY_NODE_ID"))?,
    })
}

struct NativeClock(Instant);

impl Clock for NativeClock {
    fn now(&self) -> Time {
        Time {
            monotonic_ms: self.0.elapsed().as_millis() as u64,
            unix_seconds: SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs(),
        }
    }
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
pub enum Request {
    Status,
    Connect,
    PollAuthorization { id: Uuid },
    CancelAuthorization { id: Uuid },
    Disconnect,
    ListBranches,
    SelectBranch { branch: String },
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Response {
    authorization: View,
    branch: Option<String>,
    catalog: Option<SetupCatalog>,
}

pub struct Session {
    pub workspace: Uuid,
    auth: Authorization,
    http: WindowsHttp,
    vault: WindowsVault,
    clock: NativeClock,
    branch: Option<String>,
}

impl Session {
    pub fn new(trust: Trust, root: &Path) -> Result<Self, String> {
        let mut session = Self {
            workspace: trust.workspace,
            auth: Authorization::new(trust),
            http: WindowsHttp::new().map_err(message)?,
            vault: WindowsVault::new(root),
            clock: NativeClock(Instant::now()),
            branch: None,
        };
        session.auth.resume(&mut session.vault, &session.clock).map_err(message)?;
        Ok(session)
    }

    pub fn execute(&mut self, request: Request, handle: Option<Uuid>) -> Result<Response, String> {
        let mut catalog = None;
        match request {
            Request::Status => {}
            Request::Connect => {
                self.auth.start(&mut self.http, &self.clock).map_err(message)?;
            }
            Request::PollAuthorization { id } => {
                self.auth.poll(id, &mut self.http, &mut self.vault, &self.clock).map_err(message)?;
            }
            Request::CancelAuthorization { id } => {
                self.auth.cancel(id, &mut self.vault, &self.clock).map_err(message)?;
            }
            Request::Disconnect => {
                self.auth.disconnect(&mut self.vault).map_err(message)?;
                self.branch = None;
            }
            Request::ListBranches | Request::SelectBranch { .. } => {
                let selected = match request {
                    Request::SelectBranch { branch } => Some(branch),
                    _ => None,
                };
                let handle = handle.ok_or_else(|| message(Error::StaleHandle))?;
                let verified = self.auth.with_access(handle, &mut self.http, &mut self.vault, &self.clock, |token, repo| {
                    let transport = WindowsGithubHttp::new(token).map_err(|_| "GitHub access is unavailable.")?;
                    let catalog = Github::setup(transport, repo.into())
                        .map_err(|_| "Could not load branches for the verified repository. Try again.")?;
                    if let Some(branch) = &selected {
                        if !catalog.branches.contains(branch) {
                            return Err("That branch is unavailable. Refresh the branch list.");
                        }
                        let scope = Repository { provider: "github".into(), id: repo.into(), branch: branch.clone() };
                        let transport = WindowsGithubHttp::new(token).map_err(|_| "GitHub access is unavailable.")?;
                        Github::new(transport, repo.into(), branch.clone())
                            .and_then(|mut provider| provider.head(&scope))
                            .map_err(|_| "The selected branch is no longer available.")?;
                    }
                    Ok(catalog)
                }).map_err(message)?.map_err(str::to_owned)?;
                if selected.is_some() {
                    self.branch = selected;
                }
                catalog = Some(verified);
            }
        }
        Ok(Response { authorization: self.auth.view(&self.clock), branch: self.branch.clone(), catalog })
    }
}

fn message(error: Error) -> String {
    match error {
        Error::StaleHandle => "Connect GitHub again before loading branches.",
        Error::Storage => "The Windows credential store is unavailable.",
        Error::Denied | Error::WrongScope => "GitHub did not grant access to the configured private repository.",
        _ => "GitHub authorization could not complete. Try again.",
    }.into()
}
