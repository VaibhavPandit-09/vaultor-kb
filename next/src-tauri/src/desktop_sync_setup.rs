//! Windows Synced Library. Deployment pins and transports are native-only.

#[cfg(all(feature = "synced-library-pinned-qualification", feature = "synced-library-qualification"))]
compile_error!("Build pinned live qualification and synthetic qualification separately.");

use std::{path::{Path, PathBuf}, time::{Instant, SystemTime, UNIX_EPOCH}};
use serde::{Deserialize, Serialize};
use uuid::Uuid;
use zeroize::Zeroizing;
#[cfg(any(feature = "synced-library-pinned-qualification", feature = "synced-library-qualification"))]
use vaultor_next::synced_library_auth::Trust;
use vaultor_next::{
    desktop_sync_notes::{Notes, NoteView},
    synced_library::{Error as LocalError, FolderScope, Provider, Repository, SyncError, SyncStatus},
    synced_library_auth::{AppIdentity, Authorization, Clock, Error, Http, Operation, Reply, Time, Vault, View, grants::{self, RepositoryGrant}, windows::{WindowsHttp, WindowsVault}},
    synced_library_github::{Error as GithubError, Github, GraphqlHttp, HttpError, HttpResponse, SetupCatalog, WindowsGithubHttp},
};

#[path = "../github_app_onboarding.rs"]
mod onboarding;

pub enum Configuration {
    App(AppIdentity),
    #[cfg(any(feature = "synced-library-pinned-qualification", feature = "synced-library-qualification"))]
    Fixed(Trust),
}

impl Configuration {
    pub fn workspace(&self) -> Uuid {
        match self {
            Self::App(app) => app.workspace,
            #[cfg(any(feature = "synced-library-pinned-qualification", feature = "synced-library-qualification"))]
            Self::Fixed(trust) => trust.workspace,
        }
    }
}

pub fn configuration(workspace: Uuid) -> Option<Configuration> {
    fn id(value: Option<&str>) -> Option<u64> {
        value?.parse::<u64>().ok().filter(|value| *value > 0)
    }
    #[cfg(feature = "synced-library-pinned-qualification")]
    if let Some(fixed) = (|| Some(Trust {
        workspace,
        client_id: client_identifier(option_env!("VAULTOR_SYNC_GITHUB_CLIENT_ID"))?,
        account_id: id(option_env!("VAULTOR_SYNC_GITHUB_ACCOUNT_ID"))?,
        app_id: id(option_env!("VAULTOR_SYNC_GITHUB_APP_ID"))?,
        installation_id: id(option_env!("VAULTOR_SYNC_GITHUB_INSTALLATION_ID"))?,
        repository_id: id(option_env!("VAULTOR_SYNC_GITHUB_REPOSITORY_ID"))?,
        repository_node_id: option_env!("VAULTOR_SYNC_GITHUB_REPOSITORY_NODE_ID")
            .filter(|id| vaultor_next::synced_library_github::valid_node(id))?.into(),
    }))() {
        return Some(Configuration::Fixed(fixed));
    }
    configured_installation_url()?;
    Some(Configuration::App(AppIdentity {
        workspace,
        client_id: client_identifier(option_env!("VAULTOR_SYNC_GITHUB_PUBLIC_CLIENT_ID"))?,
        app_id: id(option_env!("VAULTOR_SYNC_GITHUB_PUBLIC_APP_ID"))?,
    }))
}

fn configured_installation_url() -> Option<String> {
    onboarding::installation_url(option_env!("VAULTOR_SYNC_GITHUB_PUBLIC_APP_SLUG")?)
}

fn client_identifier(value: Option<&str>) -> Option<String> {
    value.filter(|value| !value.is_empty() && value.len() <= 128
        && value.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-')))
        .map(str::to_owned)
}

#[cfg(test)]
mod configuration_tests {
    use super::client_identifier;

    #[test]
    fn accepts_dotted_and_undotted_github_app_client_ids() {
        assert_eq!(client_identifier(Some("Iv1.synthetic")), Some("Iv1.synthetic".into()));
        assert_eq!(client_identifier(Some("Iv23synthetic")), Some("Iv23synthetic".into()));
        assert!(client_identifier(Some("Iv1.synthetic&secret=value")).is_none());
    }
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
pub fn mock_configuration(workspace: Uuid, discovery: bool) -> Configuration {
    if discovery {
        return Configuration::App(AppIdentity { workspace, client_id: "VaultorDisposable".into(), app_id: 2 });
    }
    use vaultor_next::synced_library_github::mock::MOCK_REPO_ID;
    Configuration::Fixed(Trust { workspace, client_id: "VaultorDisposable".into(), account_id: 1, app_id: 2,
        installation_id: 3, repository_id: 4, repository_node_id: MOCK_REPO_ID.into() })
}

enum Network {
    GitHub(WindowsHttp),
    #[cfg(feature = "synced-library-qualification")]
    Simulated { oauth: vaultor_next::synced_library_fixture_auth::Simulated, db: std::path::PathBuf },
}

impl Http for Network {
    fn create_private_repository(&mut self, body: &[u8], access: &str) -> Result<Reply, Error> {
        match self {
            Self::GitHub(http) => http.create_private_repository(body, access),
            #[cfg(feature = "synced-library-qualification")]
            Self::Simulated { oauth, .. } => oauth.create_private_repository(body, access),
        }
    }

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
    fn create_starter_note(&mut self, owner: &str, name: &str) -> Result<u16, HttpError> {
        self.0.create_starter_note(owner, name)
    }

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
    ListRepositories,
    CreatePrivateRepository { name: String },
    SelectRepository { choice: Uuid },
    ListBranches,
    PrepareEmptyLibrary { repository: String },
    SelectBranch { branch: String },
    SelectFolder { path: Option<String> },
    Search { query: String },
    OpenNote { path: String },
    CloseNote { session: Uuid },
    SaveDocument { session: Uuid, content: serde_json::Value },
    Save { session: Uuid, markdown: String },
    PullBranch { branch: String },
    Sync { session: Uuid },
    Resolve { session: Uuid, review: Uuid, keep_local: bool },
    #[cfg(feature = "synced-library-qualification")]
    ApproveDevice { id: Uuid },
    #[cfg(feature = "synced-library-qualification")]
    RevokeSimulated,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Response {
    authorization: View,
    branch: Option<String>,
    folder: Option<String>,
    matches: Option<Vec<String>>,
    catalog: Option<SetupCatalog>,
    paths: Vec<String>,
    note: Option<NoteView>,
    feedback: Option<&'static str>,
    simulation: bool,
    repository_picker: bool,
    installation_url: Option<String>,
    selected_repository: Option<RepositoryLabel>,
    repositories: Option<Vec<RepositoryChoice>>,
    can_create_repository: Option<bool>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RepositoryChoice {
    choice: Uuid,
    label: RepositoryLabel,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RepositoryLabel {
    name: String,
    public: bool,
}

impl From<&RepositoryGrant> for RepositoryLabel {
    fn from(grant: &RepositoryGrant) -> Self {
        Self { name: grant.full_name.clone(), public: grant.public }
    }
}

pub struct Session {
    pub workspace: Uuid,
    auth: Authorization,
    network: Network,
    vault: WindowsVault,
    clock: NativeClock,
    notes: Notes,
    root: PathBuf,
    app: Option<AppIdentity>,
    selected: Option<RepositoryGrant>,
    choices: Vec<(Uuid, RepositoryGrant)>,
}

impl Session {
    pub fn new(configuration: Configuration, root: &Path, simulate: bool) -> Result<Self, String> {
        std::fs::create_dir_all(root).map_err(|_| "Could not open the Synced Library cache.")?;
        #[cfg(feature = "synced-library-qualification")]
        let network = if simulate {
            Network::Simulated { oauth: Default::default(), db: root.join("synced-library.sqlite3") }
        } else {
            Network::GitHub(WindowsHttp::new().map_err(message)?)
        };
        #[cfg(not(feature = "synced-library-qualification"))]
        let network = {
            let _ = simulate;
            Network::GitHub(WindowsHttp::new().map_err(message)?)
        };
        let workspace = configuration.workspace();
        let mut vault = WindowsVault::new(&root.join("credentials"));
        let (auth, app, selected, notes) = match configuration {
            Configuration::App(app) => {
                let selected: Option<RepositoryGrant> = vault.load(&app.storage_key("selected-repository-v1"))
                    .map_err(message)?.map(|bytes| serde_json::from_slice(&bytes))
                    .transpose().map_err(|_| message(Error::Storage))?;
                let notes = open_app_notes(root, &app, selected.as_ref())?;
                (Authorization::for_app(app.clone()), Some(app), selected, notes)
            }
            #[cfg(any(feature = "synced-library-pinned-qualification", feature = "synced-library-qualification"))]
            Configuration::Fixed(trust) => {
                let notes = Notes::new(&root.join("synced-library.sqlite3"), workspace, trust.repository_node_id.clone()).map_err(local)?;
                (Authorization::new(trust), None, None, notes)
            }
        };
        let mut session = Self {
            workspace, notes, auth, network, vault, clock: NativeClock(Instant::now()),
            root: root.into(), app, selected, choices: Vec::new(),
        };
        session.auth.resume(&mut session.vault, &session.clock).map_err(message)?;
        Ok(session)
    }

    pub fn execute(&mut self, request: Request, handle: Option<Uuid>) -> Result<Response, String> {
        let mut catalog = None;
        let mut matches = None;
        let mut reload = false;
        let mut feedback = None;
        let mut repositories = None;
        let mut can_create_repository = None;
        match request {
            Request::Status => {}
            Request::Connect => {
                if self.auth.view(&self.clock).connection_handle.is_some() {
                    return Err("Disconnect before starting a new authorization.".into());
                }
                self.choices.clear();
                self.auth.start(&mut self.network, &self.clock).map_err(message)?;
            }
            Request::PollAuthorization { id } => {
                self.auth.poll(id, &mut self.network, &mut self.vault, &self.clock).map_err(message)?;
                if let (Some(app), Some(grant), Some(handle), Some(_)) = (
                    &self.app, &self.selected, self.auth.view(&self.clock).connection_handle, &self.notes.branch,
                ) {
                    let checked = self.auth.with_app_access(handle, &mut self.network, &mut self.vault, &self.clock,
                        |http, token, account| grants::revalidate(http, token, app.app_id, account, grant));
                    if checked.is_err() {
                        self.auth.disconnect(&mut self.vault).map_err(message)?;
                        return Err("Could not restore access to this library. Reconnect with the account that has access. Your saved files and edits are still available.".into());
                    }
                }
            }
            Request::CancelAuthorization { id } => {
                self.auth.cancel(id, &mut self.vault, &self.clock).map_err(message)?;
            }
            Request::Disconnect => {
                self.choices.clear();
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
            #[cfg(feature = "synced-library-qualification")]
            Request::RevokeSimulated => {
                if let Network::Simulated { oauth, .. } = &mut self.network {
                    oauth.revoke();
                } else {
                    return Err("Simulated revocation is unavailable.".into());
                }
            }
            Request::ListRepositories | Request::CreatePrivateRepository { .. } => {
                let app_id = self.app.as_ref().ok_or_else(|| message(Error::GrantUnavailable))?.app_id;
                let handle = handle.ok_or_else(|| message(Error::StaleHandle))?;
                let enabled = grants::creation_enabled();
                let create = match request {
                    Request::CreatePrivateRepository { name } => Some(name),
                    _ => None,
                };
                if let Some(name) = create {
                    self.auth.with_app_access(handle, &mut self.network, &mut self.vault, &self.clock,
                        |http, token, account| grants::create_private(http, token, app_id, account, &name, enabled))
                        .map_err(creation_error)?;
                    feedback = Some("Private repository created. Choose it below when it appears. If needed, grant access on GitHub and check again.");
                }
                self.choices.clear();
                let (found, can_create) = self.auth.with_app_access(handle, &mut self.network, &mut self.vault, &self.clock,
                    |http, token, account| grants::discover_catalog(http, token, app_id, account, None)).map_err(message)?;
                can_create_repository = Some(enabled && can_create);
                self.choices = found.into_iter().map(|grant| (Uuid::new_v4(), grant)).collect();
                repositories = Some(self.choices.iter().map(|(choice, grant)| RepositoryChoice {
                    choice: *choice, label: grant.into(),
                }).collect());
            }
            Request::SelectRepository { choice } => {
                let app = self.app.as_ref().ok_or_else(|| message(Error::GrantUnavailable))?;
                let grant = self.choices.iter().find(|(id, _)| *id == choice).map(|(_, grant)| grant.clone())
                    .ok_or_else(|| message(Error::GrantUnavailable))?;
                let handle = handle.ok_or_else(|| message(Error::StaleHandle))?;
                self.auth.with_app_access(handle, &mut self.network, &mut self.vault, &self.clock,
                    |http, token, account| grants::revalidate(http, token, app.app_id, account, &grant)).map_err(message)?;
                let notes = open_app_notes(&self.root, app, Some(&grant))?;
                let bytes = serde_json::to_vec(&grant).map_err(|_| message(Error::Storage))?;
                self.vault.replace(&app.storage_key("selected-repository-v1"), &bytes).map_err(message)?;
                self.selected = Some(grant);
                self.notes = notes;
                self.choices.clear();
            }
            Request::PrepareEmptyLibrary { repository } => {
                let grant = self.selected.as_ref()
                    .filter(|grant| !grant.public && grant.full_name == repository)
                    .ok_or_else(|| message(Error::GrantUnavailable))?;
                let name = grant.full_name.clone();
                catalog = Some(self.authorized(handle, |network, token, repo, workspace| {
                    let transport = network.open(token, workspace, None).map_err(provider_error)?;
                    Github::prepare_empty_library(transport, repo.into(), &name).map_err(|_| {
                        "Could not prepare the library on GitHub. Check locations again before retrying.".into()
                    })
                })?);
            }
            Request::ListBranches | Request::SelectBranch { .. } => {
                let selected = match request {
                    Request::SelectBranch { branch } => Some(branch),
                    _ => None,
                };
                let identity = self.selected.clone();
                let verified = self.authorized(handle, |network, token, repo, workspace| {
                    let transport = network.open(token, workspace, None).map_err(provider_error)?;
                    let catalog = Github::setup(transport, repo.into()).map_err(provider_error)?;
                    if identity.as_ref().is_some_and(|grant| catalog.repository != grant.full_name
                        || catalog.visibility != if grant.public { "PUBLIC" } else { "PRIVATE" }) {
                        return Err(message(Error::GrantUnavailable));
                    }
                    if let Some(branch) = &selected {
                        if !catalog.branches.contains(branch) {
                            return Err("That branch is unavailable. Refresh connection settings.".into());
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
            Request::SelectFolder { path } => {
                let branch = self.notes.branch.clone().ok_or("Choose a branch first.")?;
                let folder = path.as_deref().map(FolderScope::parse).transpose()
                    .map_err(|_| "Enter a valid repository-relative folder path, such as Notes/Journal.")?;
                self.authorized(handle, |network, token, repo, workspace| {
                    let transport = network.open(token, workspace, Some(&branch)).map_err(provider_error)?;
                    let scope = Repository { provider: "github".into(), id: repo.into(), branch: branch.clone() };
                    let mut provider = Github::new(transport, repo.into(), branch)
                        .map_err(provider_error)?.in_folder(folder.clone());
                    provider.head(&scope).map_err(provider_error)?;
                    provider.verify_folder().map_err(provider_error)
                })?;
                self.notes.select_folder(folder).map_err(local)?;
            }
            Request::Search { query } => matches = Some(self.notes.search(&query).map_err(local)?),
            Request::OpenNote { path } => self.notes.open(path).map_err(local)?,
            Request::CloseNote { session } => self.notes.close(session).map_err(local)?,
            Request::SaveDocument { session, content } => self.notes.save_document(session, &content)?,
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
                    SyncStatus::RefreshRequired => Some("Sync is unconfirmed. Refresh files or try Sync now again."),
                    SyncStatus::Conflict(_) => None,
                };
            }
        }
        Ok(Response {
            authorization: self.auth.view(&self.clock), branch: self.notes.branch.clone(), catalog,
            folder: self.notes.folder.as_ref().map(|folder| folder.path().into()), matches,
            paths: self.notes.paths().map_err(local)?, note: self.notes.view(reload).map_err(local)?,
            feedback, simulation: self.network.simulated(),
            repository_picker: self.app.is_some(),
            installation_url: self.app.as_ref().filter(|_| !self.network.simulated())
                .and_then(|_| configured_installation_url()),
            selected_repository: self.selected.as_ref().map(RepositoryLabel::from),
            repositories,
            can_create_repository,
        })
    }

    fn transfer(&mut self, handle: Option<Uuid>, path: Option<&str>) -> Result<SyncStatus, String> {
        let branch = self.notes.branch.clone().ok_or("Choose a branch first.")?;
        let mut db = self.notes.connection().map_err(local)?;
        let mut library = self.notes.library(&mut db).map_err(local)?;
        let expected = self.notes.repository.clone();
        let folder = self.notes.folder.clone();
        self.authorized(handle, |network, token, repo, workspace| {
            if repo != expected {
                return Err("The repository grant changed. Your local edits are still available.".into());
            }
            let transport = network.open(token, workspace, Some(&branch)).map_err(provider_error)?;
            let mut github = Github::new(transport, repo.into(), branch).map_err(provider_error)?.in_folder(folder);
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
        // GitHub tokens stay native. Resolve a fresh exact grant before building any GraphQL transport.
        let (token, repo) = if let Some(app) = &self.app {
            let grant = self.selected.as_ref().ok_or_else(|| message(Error::GrantUnavailable))?;
            self.auth.with_app_access(handle, &mut self.network, &mut self.vault, &self.clock,
                |http, token, account| {
                    grants::revalidate(http, token, app.app_id, account, grant)?;
                    Ok((Zeroizing::new(token.to_owned()), grant.node_id.clone()))
                })
        } else {
            self.auth.with_access(handle, &mut self.network, &mut self.vault, &self.clock,
                |token, repo| (Zeroizing::new(token.to_owned()), repo.to_owned()))
        }.map_err(message)?;
        action(&self.network, &token, &repo, self.workspace)
    }
}

fn open_app_notes(root: &Path, app: &AppIdentity, grant: Option<&RepositoryGrant>) -> Result<Notes, String> {
    let (scope, node) = match grant {
        Some(grant) => (format!("cache:{}:{}:{}:{}", grant.account_id, grant.installation_id, grant.repository_id, grant.node_id), grant.node_id.as_str()),
        None => ("unselected-cache".into(), ""),
    };
    let dir = root.join(app.storage_key(&scope));
    std::fs::create_dir_all(&dir).map_err(|_| "Could not open the Synced Library cache.")?;
    Notes::new(&dir.join("synced-library.sqlite3"), app.workspace, node.into()).map_err(local)
}

fn local(error: LocalError) -> String {
    match error {
        LocalError::StaleEditor | LocalError::SnapshotChanged => "This note changed. Reopen it and review the current versions.",
        LocalError::InvalidMarkdown => "This note cannot be edited without changing its original Markdown bytes.",
        LocalError::NoSnapshot => "Refresh files before opening your first file.",
        _ => "The Synced Library cache operation failed. Your saved edits remain on this device.",
    }.into()
}

fn provider_error(error: GithubError) -> String {
    match error {
        GithubError::InvalidResponse => "Could not refresh all files. Your local files and saved changes are still available.",
        GithubError::MissingBranch => "The connected location is no longer available. Check connection settings.",
        GithubError::MissingFolder => "That folder is no longer available online.",
        GithubError::Limit | GithubError::UnsafePath | GithubError::UnsupportedObject => "Some online files could not be read safely. Your local files are still available.",
        _ => "GitHub access is unavailable. Your local edits remain on this device.",
    }.into()
}

fn creation_error(error: Error) -> String {
    match error {
        Error::Denied => "GitHub did not allow creation. Check your connection or create the private repository in your browser.",
        Error::InvalidReply => "GitHub rejected that repository name. Check whether it is already in use.",
        _ => "Vaultor could not confirm creation. Check your GitHub repositories before trying again.",
    }.into()
}

fn message(error: Error) -> String {
    match error {
        Error::StaleHandle => "Connect GitHub again before an online operation.",
        Error::Storage => "The Windows credential store is unavailable.",
        Error::Denied | Error::WrongScope => "GitHub authorization expired or changed. Reconnect to continue. Local edits are retained.",
        Error::GrantUnavailable => "Access to this connection changed. Check connection settings. Your local changes are safe.",
        _ => "GitHub authorization could not complete. Try again.",
    }.into()
}
