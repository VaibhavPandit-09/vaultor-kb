//! Windows Synced Library. Deployment pins and transports are native-only.
use std::{path::Path, time::{Instant, SystemTime, UNIX_EPOCH}};
use serde::{Deserialize, Serialize};
use uuid::Uuid;
use vaultor_next::{
    desktop_sync_notes::{Notes, NoteView},
    synced_library::{Error as LocalError, Provider, Repository, SyncError, SyncStatus},
    synced_library_auth::{Authorization, Clock, Error, Http, Operation, Reply, Time, Trust, View, windows::{WindowsHttp, WindowsVault}},
    synced_library_github::{Error as GithubError, Github, GraphqlHttp, HttpError, HttpResponse, SetupCatalog, WindowsGithubHttp},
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

#[cfg(feature = "synced-library-lost-ack-qualification")]
pub const LOST_ACK_APP_ID: &str = "com.vaultor.next.sync-lost-ack-qualification";

#[cfg(feature = "synced-library-lost-ack-qualification")]
pub fn lost_ack(
    identifier: &str,
    workspace: &Path,
    cache: &Path,
    trust: &Trust,
) -> Option<vaultor_next::synced_library_github::LostAck> {
    let disposable_workspace = std::env::var_os("VAULTOR_NEXT_WORKSPACE").map(std::path::PathBuf::from)?;
    if identifier != LOST_ACK_APP_ID
        || std::env::var("VAULTOR_NEXT_SYNC_LOST_ACK").as_deref() != Ok("1")
        || !disposable_workspace.is_absolute()
        || disposable_workspace.canonicalize().ok()? != workspace.canonicalize().ok()?
        || option_env!("VAULTOR_SYNC_LOST_ACK_REPOSITORY_NODE_ID")? != trust.repository_node_id
    {
        return None;
    }
    vaultor_next::synced_library_github::LostAck::new(
        trust.repository_node_id.clone(), "lost-ack-qualification".into(),
        "qualification/lost-ack.md".into(), std::env::var("VAULTOR_NEXT_SYNC_LOST_ACK_PARENT").ok()?,
        cache.join("lost-ack-consumed"),
    ).ok()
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

#[cfg(feature = "synced-library-qualification")]
pub fn mock_trust(workspace: Uuid) -> Trust {
    use vaultor_next::synced_library_github::mock::MOCK_REPO_ID;
    Trust { workspace, client_id: "VaultorDisposable".into(), account_id: 1, app_id: 2,
        installation_id: 3, repository_id: 4, repository_node_id: MOCK_REPO_ID.into() }
}

enum Network {
    GitHub(WindowsHttp),
    #[cfg(feature = "synced-library-qualification")]
    Simulated { oauth: vaultor_next::synced_library_fixture_auth::Simulated, db: std::path::PathBuf },
}

impl Http for Network {
    fn request(&mut self, op: Operation, form: &[(&str, &str)], access: Option<&str>) -> Result<Reply, Error> {
        match self {
            Self::GitHub(http) => http.request(op, form, access),
            #[cfg(feature = "synced-library-qualification")]
            Self::Simulated { oauth, .. } => oauth.request(op, form, access),
        }
    }
}

struct Transport(Box<dyn GraphqlHttp>);

impl GraphqlHttp for Transport {
    fn post(&mut self, body: &[u8], limit: usize) -> Result<HttpResponse, HttpError> {
        self.0.post(body, limit)
    }
}

impl Network {
    fn simulated(&self) -> bool {
        match self {
            Self::GitHub(_) => false,
            #[cfg(feature = "synced-library-qualification")]
            Self::Simulated { .. } => true,
        }
    }

    fn open(&self, token: &str, workspace: Uuid, branch: Option<&str>) -> Result<Transport, GithubError> {
        let _ = (workspace, branch);
        match self {
            Self::GitHub(_) => Ok(Transport(Box::new(WindowsGithubHttp::new(token)?))),
            #[cfg(feature = "synced-library-qualification")]
            Self::Simulated { db, .. } => {
                use vaultor_next::synced_library_github::mock::{Branch, Link, MockHttp};
                let branch = match branch {
                    None | Some("main") => Branch::Main,
                    Some("review") => Branch::Review,
                    _ => return Err(GithubError::MissingBranch),
                };
                MockHttp::open(db, workspace, branch, Link::Connected)
                    .map(|http| Transport(Box::new(http)))
                    .map_err(|_| GithubError::Unavailable)
            }
        }
    }
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", rename_all_fields = "camelCase", deny_unknown_fields)]
pub enum Request {
    Status,
    Connect,
    PollAuthorization { id: Uuid },
    CancelAuthorization { id: Uuid },
    Disconnect,
    ListBranches,
    SelectBranch { branch: String },
    OpenNote { path: String },
    Save { session: Uuid, markdown: String },
    PullBranch { branch: String },
    Sync { session: Uuid },
    Resolve { session: Uuid, review: Uuid, keep_local: bool },
    #[cfg(feature = "synced-library-qualification")]
    ApproveDevice { id: Uuid },
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Response {
    authorization: View,
    branch: Option<String>,
    catalog: Option<SetupCatalog>,
    paths: Vec<String>,
    note: Option<NoteView>,
    feedback: Option<&'static str>,
    simulation: bool,
}

pub struct Session {
    pub workspace: Uuid,
    auth: Authorization,
    network: Network,
    vault: WindowsVault,
    clock: NativeClock,
    notes: Notes,
    #[cfg(feature = "synced-library-lost-ack-qualification")]
    pub lost_ack: Option<vaultor_next::synced_library_github::LostAck>,
}

impl Session {
    pub fn new(trust: Trust, root: &Path, simulate: bool) -> Result<Self, String> {
        std::fs::create_dir_all(root).map_err(|_| "Could not open the Synced Library cache.")?;
        let database = root.join("synced-library.sqlite3");
        #[cfg(feature = "synced-library-qualification")]
        let network = if simulate {
            Network::Simulated { oauth: Default::default(), db: database.clone() }
        } else {
            Network::GitHub(WindowsHttp::new().map_err(message)?)
        };
        #[cfg(not(feature = "synced-library-qualification"))]
        let network = {
            let _ = simulate;
            Network::GitHub(WindowsHttp::new().map_err(message)?)
        };
        let mut session = Self {
            workspace: trust.workspace,
            #[cfg(feature = "synced-library-lost-ack-qualification")]
            lost_ack: None,
            notes: Notes::new(&database, trust.workspace, trust.repository_node_id.clone()).map_err(local)?,
            auth: Authorization::new(trust),
            network,
            vault: WindowsVault::new(&root.join("credentials")),
            clock: NativeClock(Instant::now()),
        };
        session.auth.resume(&mut session.vault, &session.clock).map_err(message)?;
        Ok(session)
    }

    pub fn execute(&mut self, request: Request, handle: Option<Uuid>) -> Result<Response, String> {
        let mut catalog = None;
        let mut reload = false;
        let mut feedback = None;
        match request {
            Request::Status => {}
            Request::Connect => {
                if self.auth.view(&self.clock).connection_handle.is_some() {
                    return Err("Disconnect before starting a new authorization.".into());
                }
                self.auth.start(&mut self.network, &self.clock).map_err(message)?;
            }
            Request::PollAuthorization { id } => {
                self.auth.poll(id, &mut self.network, &mut self.vault, &self.clock).map_err(message)?;
            }
            Request::CancelAuthorization { id } => {
                self.auth.cancel(id, &mut self.vault, &self.clock).map_err(message)?;
            }
            Request::Disconnect => {
                self.auth.disconnect(&mut self.vault).map_err(message)?;
            }
            #[cfg(feature = "synced-library-qualification")]
            Request::ApproveDevice { id } => {
                if self.auth.view(&self.clock).authorization.is_none_or(|pending| pending.id != id) {
                    return Err(message(Error::StaleHandle));
                }
                if let Network::Simulated { oauth, .. } = &mut self.network {
                    oauth.approve();
                } else {
                    return Err("Simulated approval is unavailable.".into());
                }
            }
            Request::ListBranches | Request::SelectBranch { .. } => {
                let selected = match request {
                    Request::SelectBranch { branch } => Some(branch),
                    _ => None,
                };
                let verified = self.authorized(handle, |network, token, repo, workspace| {
                    let transport = network.open(token, workspace, None).map_err(provider_error)?;
                    let catalog = Github::setup(transport, repo.into()).map_err(provider_error)?;
                    if let Some(branch) = &selected {
                        if !catalog.branches.contains(branch) {
                            return Err("That branch is unavailable. Refresh the branch list.".into());
                        }
                        let scope = Repository { provider: "github".into(), id: repo.into(), branch: branch.clone() };
                        let transport = network.open(token, workspace, Some(branch)).map_err(provider_error)?;
                        Github::new(transport, repo.into(), branch.clone())
                            .and_then(|mut provider| provider.head(&scope))
                            .map_err(provider_error)?;
                    }
                    Ok(catalog)
                })?;
                if let Some(branch) = selected {
                    self.notes.select(branch).map_err(local)?;
                }
                catalog = Some(verified);
            }
            Request::OpenNote { path } => self.notes.open(path).map_err(local)?,
            Request::Save { session, markdown } => self.notes.save(session, &markdown).map_err(local)?,
            Request::Resolve { session, review, keep_local } => {
                self.notes.resolve(session, review, keep_local).map_err(local)?;
                reload = true;
            }
            Request::PullBranch { branch } => {
                if self.notes.branch.as_ref() != Some(&branch) {
                    return Err("The selected branch changed. Reopen Synced Library.".into());
                }
                self.transfer(handle, None)?;
                reload = true;
                feedback = Some("Cached notes refreshed.");
            }
            Request::Sync { session } => {
                let path = self.notes.path(session).map_err(local)?.to_owned();
                let status = self.transfer(handle, Some(&path))?;
                reload = true;
                feedback = match status {
                    SyncStatus::Idle => Some("No pending edit for this note."),
                    SyncStatus::Confirmed => Some("Sync confirmed."),
                    SyncStatus::RefreshRequired => Some("Sync is unconfirmed. Pull or retry when available."),
                    SyncStatus::Conflict(_) => None,
                };
            }
        }
        Ok(Response {
            authorization: self.auth.view(&self.clock), branch: self.notes.branch.clone(), catalog,
            paths: self.notes.paths().map_err(local)?, note: self.notes.view(reload).map_err(local)?,
            feedback, simulation: self.network.simulated(),
        })
    }

    fn transfer(&mut self, handle: Option<Uuid>, path: Option<&str>) -> Result<SyncStatus, String> {
        let branch = self.notes.branch.clone().ok_or("Choose a branch first.")?;
        let mut db = self.notes.connection().map_err(local)?;
        let mut library = self.notes.library(&mut db).map_err(local)?;
        let expected = self.notes.repository.clone();
        #[cfg(feature = "synced-library-lost-ack-qualification")]
        let lost_ack = self.lost_ack.clone();
        self.authorized(handle, |network, token, repo, workspace| {
            if repo != expected {
                return Err("The repository grant changed. Your local edits are still available.".into());
            }
            let transport = network.open(token, workspace, Some(&branch)).map_err(provider_error)?;
            let mut github = Github::new(transport, repo.into(), branch).map_err(provider_error)?;
            #[cfg(feature = "synced-library-lost-ack-qualification")]
            if let Some(fault) = lost_ack.filter(|_| !network.simulated()) {
                github.qualify_lost_ack(fault);
            }
            let result = if let Some(path) = path {
                library.sync_once(&mut github, path)
            } else {
                library.pull(&mut github).map(|()| SyncStatus::Idle)
            };
            result.map_err(|error| match error {
                SyncError::Provider(error) => provider_error(error),
                SyncError::Local(error) => local(error),
            })
        })
    }

    fn authorized<T>(
        &mut self,
        handle: Option<Uuid>,
        action: impl FnOnce(&Network, &str, &str, Uuid) -> Result<T, String>,
    ) -> Result<T, String> {
        let handle = handle.ok_or_else(|| message(Error::StaleHandle))?;
        // Move no credentials through IPC. The OAuth transport is mutable during refresh, so
        // defer the provider action until the callback can borrow it independently.
        let workspace = self.workspace;
        self.auth.with_access(handle, &mut self.network, &mut self.vault, &self.clock, |token, repo| {
            (zeroize::Zeroizing::new(token.to_owned()), repo.to_owned())
        }).map_err(message).and_then(|(token, repo)| action(&self.network, &token, &repo, workspace))
    }
}

fn local(error: LocalError) -> String {
    match error {
        LocalError::StaleEditor | LocalError::SnapshotChanged => "This note changed. Reopen it and review the current versions.",
        LocalError::InvalidMarkdown => "This note cannot be edited without changing its original Markdown bytes.",
        LocalError::NoSnapshot => "Pull this branch before opening its first note.",
        _ => "The Synced Library cache operation failed. Your saved edits remain on this device.",
    }.into()
}

fn provider_error(error: GithubError) -> String {
    match error {
        GithubError::InvalidResponse => "Could not verify a complete repository snapshot. Your cached notes and saved local edits are still available.",
        GithubError::MissingBranch => "The selected branch is no longer available.",
        GithubError::Limit | GithubError::UnsafePath | GithubError::UnsupportedObject => "This repository contains content Synced Library cannot safely read. Your cache has been retained.",
        _ => "GitHub access is unavailable. Your local edits remain on this device.",
    }.into()
}

fn message(error: Error) -> String {
    match error {
        Error::StaleHandle => "Connect GitHub again before an online operation.",
        Error::Storage => "The Windows credential store is unavailable.",
        Error::Denied | Error::WrongScope => "GitHub did not grant access to the configured private repository.",
        _ => "GitHub authorization could not complete. Try again.",
    }.into()
}
