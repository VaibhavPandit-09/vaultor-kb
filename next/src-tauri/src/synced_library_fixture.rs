//! Opt-in desktop qualification bridge for the GitHub protocol with synthetic HTTP replies.

use crate::synced_library::{Conflict, EditorNote, Library, Scope, SyncError, SyncStatus};
use crate::synced_library_auth::{Error as AuthError, View as AuthView};
use crate::synced_library_fixture_auth::FixtureAuth;
use crate::synced_library_github::{
    mock::{Branch, Link, MockHttp, MOCK_REPO_ID},
    Error as GithubError, Github, SetupCatalog,
};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::path::Path;
use uuid::Uuid;

const MAX_MARKDOWN: usize = 64 * 1024;

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Sample {
    Plan,
    Checklist,
}

impl Sample {
    fn path(self) -> &'static str {
        match self {
            Self::Plan => "plan.md",
            Self::Checklist => "checklist.md",
        }
    }
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum SampleRepository {
    NotesSandbox,
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
pub enum Request {
    Status,
    Connect { repository: SampleRepository },
    PollAuthorization { id: Uuid },
    ApproveDevice { id: Uuid },
    CancelAuthorization { id: Uuid },
    ExpireDeviceCode { id: Uuid },
    ListBranches,
    SelectBranch { branch: String },
    Disconnect,
    Open { sample: Sample },
    Save { session: Uuid, markdown: String },
    Pull { session: Uuid },
    Sync { session: Uuid },
    Scenario { session: Uuid, condition: Condition },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Condition {
    Online,
    Offline,
    CompetingEdit,
    LoseConfirmation,
    Revoke,
    ExpireAccess,
    LoseRefreshReply,
    ToggleIncompleteSnapshot,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum LocalState {
    Cached,
    Queued,
    ProtectedDraft,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ConflictState {
    Changed,
    Deleted,
    Created,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Attempt {
    None,
    Confirmed,
    Retry,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    pub repository: Option<SampleRepository>,
    pub branch: Option<Branch>,
    pub connection: Link,
    pub authorization: AuthView,
    pub catalog: Option<SetupCatalog>,
    pub note: Option<NoteView>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteView {
    pub session: Uuid,
    pub sample: Sample,
    pub markdown: String,
    pub local: LocalState,
    pub conflict: Option<ConflictState>,
    pub cached_markdown: Option<String>,
    pub attempt: Attempt,
}

#[derive(Default, Deserialize, Serialize)]
struct Selection {
    repository: Option<SampleRepository>,
    branch: Option<Branch>,
    connection: Link,
}

impl Selection {
    fn load(db: &Connection, workspace: &str) -> Result<Self, String> {
        db.execute_batch(
            "CREATE TABLE IF NOT EXISTS github_mock_selection (
                workspace TEXT PRIMARY KEY, value TEXT NOT NULL
            );",
        )
        .map_err(failure)?;
        let value: Option<String> = db
            .query_row(
                "SELECT value FROM github_mock_selection WHERE workspace = ?1",
                [workspace],
                |row| row.get(0),
            )
            .optional()
            .map_err(failure)?;
        value
            .map(|json| serde_json::from_str(&json).map_err(failure))
            .transpose()
            .map(Option::unwrap_or_default)
    }

    fn save(&self, db: &Connection, workspace: &str) -> Result<(), String> {
        let value = serde_json::to_string(self).map_err(failure)?;
        db.execute(
            "INSERT INTO github_mock_selection VALUES (?1, ?2)
             ON CONFLICT(workspace) DO UPDATE SET value = excluded.value",
            params![workspace, value],
        )
        .map_err(failure)?;
        Ok(())
    }

    fn expect_branch(&self) -> Result<Branch, String> {
        self.branch
            .ok_or_else(|| "Choose a fixture branch first.".into())
    }
}

struct Session {
    id: Uuid,
    workspace: Uuid,
    branch: Branch,
    sample: Sample,
    editor: EditorNote,
}

/// Startup may capture the root before the worker creates its directory. Normalize only the
/// owner-controlled root and compare it to the canonical path sent by the workspace snapshot.
pub fn require_workspace(active_root: &Path, snapshot_path: &str) -> Result<(), String> {
    if active_root
        .canonicalize()
        .is_ok_and(|path| path.to_string_lossy() == snapshot_path)
    {
        Ok(())
    } else {
        Err("The active workspace changed. Reopen the sync fixture.".into())
    }
}

#[derive(Default)]
pub struct Fixture {
    session: Option<Session>,
    auth: Option<FixtureAuth>,
}

impl Fixture {
    pub fn execute(
        &mut self,
        database: &Path,
        workspace: Uuid,
        request: Request,
        connection_handle: Option<Uuid>,
    ) -> Result<View, String> {
        let mut db = Connection::open(database).map_err(failure)?;
        let key = workspace.to_string();
        let mut selection = Selection::load(&db, &key)?;
        if let Request::Save { session, .. }
        | Request::Pull { session }
        | Request::Sync { session }
        | Request::Scenario { session, .. } = &request
        {
            let branch = selection
                .branch
                .ok_or("The fixture note belongs to a different editor or workspace. Reopen it.")?;
            self.require(workspace, branch, *session)?;
        }
        if self
            .auth
            .as_ref()
            .is_none_or(|auth| auth.workspace != workspace)
        {
            self.auth = Some(
                FixtureAuth::open(
                    database,
                    workspace,
                    matches!(selection.connection, Link::Connected | Link::Offline),
                )
                .map_err(auth_failure)?,
            );
        }
        let auth = self.auth.as_mut().expect("fixture initialized");
        if matches!(selection.connection, Link::Connected | Link::Offline) {
            selection.connection = auth.project(selection.connection);
        }
        let mut attempt = Attempt::None;
        let mut catalog = None;
        match request {
            Request::Status => {}
            Request::Connect { repository } => {
                selection.repository = Some(repository);
                auth.start().map_err(auth_failure)?;
            }
            Request::PollAuthorization { id } => {
                auth.poll(id).map_err(auth_failure)?;
                selection.connection = auth.project(selection.connection);
            }
            Request::ApproveDevice { id } => auth.approve(id).map_err(auth_failure)?,
            Request::CancelAuthorization { id } => {
                auth.cancel(id).map_err(auth_failure)?;
                selection.connection = Link::Disconnected;
            }
            Request::ExpireDeviceCode { id } => auth.expire_code(id).map_err(auth_failure)?,
            Request::ListBranches => {
                catalog = Some(setup_catalog(auth, connection_handle, database, workspace, &selection)?);
            }
            Request::SelectBranch { branch } => {
                let verified = setup_catalog(auth, connection_handle, database, workspace, &selection)?;
                if !verified.branches.contains(&branch) {
                    return Err("That branch is unavailable. Refresh the branch list.".into());
                }
                // The disposable provider has two seeded branches. The shared catalog
                // reports arbitrary authorized names in a real repository.
                let branch = match branch.as_str() {
                    "main" => Branch::Main,
                    "review" => Branch::Review,
                    _ => return Err("That branch is unavailable in this fixture.".into()),
                };
                if selection.branch != Some(branch) {
                    let mut library = open_library(&mut db, workspace, branch)?;
                    let handle = connection_handle.ok_or_else(|| auth_failure(AuthError::StaleHandle))?;
                    auth.use_mock_access(handle, |repo| {
                        let transport = MockHttp::open(database, workspace, branch, Link::Connected)
                            .map_err(failure)?;
                        let mut provider = Github::new(transport, repo.into(), branch.name().into())
                            .map_err(failure)?;
                        library.pull(&mut provider).map_err(|_| {
                            "Could not open the selected branch. The previous branch and saved edits are unchanged.".to_owned()
                        })
                    }).map_err(auth_failure)??;
                    selection.branch = Some(branch);
                    self.session = None;
                }
                catalog = Some(verified);
            }
            Request::Disconnect => {
                auth.disconnect().map_err(auth_failure)?;
                selection.connection = Link::Disconnected;
            }
            other => {
                attempt = self.apply(
                    &mut db,
                    database,
                    workspace,
                    &mut selection,
                    other,
                    connection_handle,
                )?
            }
        }
        let note = self.view(&mut db, workspace, selection.branch, attempt)?;
        selection.save(&db, &key)?;
        Ok(View {
            repository: selection.repository,
            branch: selection.branch,
            connection: selection.connection,
            authorization: self.auth.as_mut().expect("fixture initialized").view(),
            catalog,
            note,
        })
    }

    fn apply(
        &mut self,
        db: &mut Connection,
        database: &Path,
        workspace: Uuid,
        selection: &mut Selection,
        request: Request,
        connection_handle: Option<Uuid>,
    ) -> Result<Attempt, String> {
        let branch = selection.expect_branch()?;
        let mut library = open_library(db, workspace, branch)?;
        match request {
            Request::Open { sample } => {
                if library.snapshot_version().map_err(failure)?.is_none() {
                    let auth = self.auth.as_mut().expect("fixture initialized");
                    refresh(
                        &mut library,
                        database,
                        workspace,
                        selection,
                        None,
                        auth,
                        connection_handle,
                    )?;
                    if library.snapshot_version().map_err(failure)?.is_none() {
                        return Err(
                            "Connect and pull this branch before opening its notes offline.".into(),
                        );
                    }
                }
                let editor = library.open_editor(sample.path()).map_err(failure)?;
                if text(editor.markdown.as_deref())?.is_none() {
                    return Err("This sample note does not exist in the cached branch.".into());
                }
                self.session = Some(Session {
                    id: Uuid::new_v4(),
                    workspace,
                    branch,
                    sample,
                    editor,
                });
            }
            Request::Save { session, markdown } => {
                let opened = self.require(workspace, branch, session)?;
                if markdown.len() > MAX_MARKDOWN
                    || markdown.contains('\r')
                    || markdown.contains('\0')
                {
                    return Err(
                        "This fixture accepts up to 64 KiB of Markdown with LF line endings."
                            .into(),
                    );
                }
                library
                    .save_editor(&mut opened.editor, markdown.as_bytes())
                    .map_err(|error| {
                        if matches!(error, crate::synced_library::Error::StaleEditor) {
                            "The note changed. Your text is still in the editor.".into()
                        } else {
                            failure(error)
                        }
                    })?;
            }
            Request::Pull { session } => {
                self.require(workspace, branch, session)?;
                let auth = self.auth.as_mut().expect("fixture initialized");
                return refresh(
                    &mut library,
                    database,
                    workspace,
                    selection,
                    None,
                    auth,
                    connection_handle,
                );
            }
            Request::Sync { session } => {
                let path = self.require(workspace, branch, session)?.sample.path();
                let auth = self.auth.as_mut().expect("fixture initialized");
                return refresh(
                    &mut library,
                    database,
                    workspace,
                    selection,
                    Some(path),
                    auth,
                    connection_handle,
                );
            }
            Request::Scenario { session, condition } => {
                let path = self.require(workspace, branch, session)?.sample.path();
                if !matches!(selection.connection, Link::Connected | Link::Offline) {
                    return Err("Reconnect the fixture before changing the simulation.".into());
                }
                match condition {
                    Condition::Offline => selection.connection = Link::Offline,
                    Condition::Online => selection.connection = Link::Connected,
                    Condition::Revoke | Condition::ExpireAccess | Condition::LoseRefreshReply => {
                        let auth = self.auth.as_mut().expect("fixture initialized");
                        let handle = connection_handle
                            .ok_or_else(|| auth_failure(AuthError::StaleHandle))?;
                        if matches!(condition, Condition::ExpireAccess) {
                            auth.expire_access(handle).map_err(auth_failure)?;
                        } else if matches!(condition, Condition::LoseRefreshReply) {
                            auth.lose_refresh_reply(handle).map_err(auth_failure)?;
                        } else {
                            match auth.revoke(handle) {
                                Err(AuthError::Denied) => selection.connection = Link::Revoked,
                                Err(error) => return Err(auth_failure(error)),
                                Ok(()) => {
                                    return Err("Revocation simulation was not refused.".into())
                                }
                            }
                        }
                    }
                    Condition::CompetingEdit | Condition::LoseConfirmation | Condition::ToggleIncompleteSnapshot => {
                        let mut transport =
                            MockHttp::open(database, workspace, branch, selection.connection)
                                .map_err(failure)?;
                        if matches!(condition, Condition::CompetingEdit) {
                            transport.compete(path).map_err(failure)?;
                        } else if matches!(condition, Condition::ToggleIncompleteSnapshot) {
                            transport.toggle_incomplete_snapshot().map_err(failure)?;
                        } else {
                            transport.lose_reply().map_err(failure)?;
                        }
                    }
                }
            }
            // The outer command owns selection changes.
            _ => unreachable!(),
        }
        Ok(Attempt::None)
    }

    fn view(
        &mut self,
        db: &mut Connection,
        workspace: Uuid,
        branch: Option<Branch>,
        attempt: Attempt,
    ) -> Result<Option<NoteView>, String> {
        let Some(opened) = self
            .session
            .as_mut()
            .filter(|active| active.workspace == workspace && Some(active.branch) == branch)
        else {
            return Ok(None);
        };
        let mut library = open_library(db, workspace, opened.branch)?;
        let path = opened.sample.path();
        opened.editor = library.open_editor(path).map_err(failure)?;
        let status = library.local_status(path).map_err(failure)?;
        let conflict = status.conflict.map(|reason| match reason {
            Conflict::RemoteChanged => ConflictState::Changed,
            Conflict::RemoteDeleted => ConflictState::Deleted,
            Conflict::RemoteCreated => ConflictState::Created,
        });
        let cached = if conflict.is_some() {
            library.load(path).map_err(failure)?.1
        } else {
            None
        };
        Ok(Some(NoteView {
            session: opened.id,
            sample: opened.sample,
            markdown: text(opened.editor.markdown.as_deref())?.unwrap_or_default(),
            local: if status.protected {
                LocalState::ProtectedDraft
            } else if status.pending {
                LocalState::Queued
            } else {
                LocalState::Cached
            },
            conflict,
            cached_markdown: text(cached.as_deref())?,
            attempt,
        }))
    }

    fn require(
        &mut self,
        workspace: Uuid,
        branch: Branch,
        id: Uuid,
    ) -> Result<&mut Session, String> {
        self.session
            .as_mut()
            .filter(|session| {
                session.workspace == workspace && session.branch == branch && session.id == id
            })
            .ok_or_else(|| {
                "The fixture note belongs to a different editor or workspace. Reopen it.".into()
            })
    }
}

fn open_library(
    db: &mut Connection,
    workspace: Uuid,
    branch: Branch,
) -> Result<Library<'_>, String> {
    Library::open(
        db,
        Scope {
            workspace: &workspace.to_string(),
            provider: "github",
            repository_id: MOCK_REPO_ID,
            branch: branch.name(),
        },
    )
    .map_err(failure)
}

fn setup_catalog(
    auth: &mut FixtureAuth,
    handle: Option<Uuid>,
    database: &Path,
    workspace: Uuid,
    selection: &Selection,
) -> Result<SetupCatalog, String> {
    if selection.connection != Link::Connected {
        return Err("Connect the repository before loading branches.".into());
    }
    let handle = handle.ok_or_else(|| auth_failure(AuthError::StaleHandle))?;
    auth.use_mock_access(handle, |repo| {
        let transport = MockHttp::open(database, workspace, Branch::Main, Link::Connected)
            .map_err(failure)?;
        Github::setup(transport, repo.into())
            .map_err(|_| "Could not load branches for the verified repository. Try again.".into())
    }).map_err(auth_failure)?
}

fn refresh(
    library: &mut Library<'_>,
    database: &Path,
    workspace: Uuid,
    selection: &mut Selection,
    path: Option<&str>,
    auth: &mut FixtureAuth,
    handle: Option<Uuid>,
) -> Result<Attempt, String> {
    if selection.connection != Link::Connected {
        return Ok(if path.is_some() {
            Attempt::Retry
        } else {
            Attempt::None
        });
    }
    let branch = selection.expect_branch()?;
    let handle = handle.ok_or_else(|| auth_failure(AuthError::StaleHandle))?;
    let outcome = auth.use_mock_access(handle, |repo| {
        let transport =
            MockHttp::open(database, workspace, branch, selection.connection).map_err(failure)?;
        let mut provider =
            Github::new(transport, repo.into(), branch.name().into()).map_err(failure)?;
        Ok::<_, String>(if let Some(path) = path {
            library.sync_once(&mut provider, path)
        } else {
            library.pull(&mut provider).map(|()| SyncStatus::Idle)
        })
    });
    match outcome {
        Ok(outcome) => {
            let attempt = observe(selection, outcome?)?;
            if selection.connection == Link::Revoked {
                auth.disconnect().map_err(auth_failure)?;
            }
            Ok(attempt)
        }
        Err(error @ (AuthError::Denied | AuthError::WrongScope | AuthError::Unavailable | AuthError::InvalidReply)) => {
            let fallback = if error == AuthError::Unavailable { Link::Offline } else { Link::Connected };
            let connection = auth.project(fallback);
            if connection == Link::Connected {
                return Err(auth_failure(error));
            }
            selection.connection = connection;
            Ok(Attempt::Retry)
        }
        Err(error) => Err(auth_failure(error)),
    }
}

fn auth_failure(error: AuthError) -> String {
    match error {
        AuthError::StaleHandle => {
            "The connection changed. Refresh the fixture before syncing.".into()
        }
        AuthError::Storage => {
            "The native credential store could not complete the operation.".into()
        }
        _ => "Fixture authorization could not complete. The cache remains available.".into(),
    }
}

fn observe(
    selection: &mut Selection,
    status: Result<SyncStatus, SyncError<GithubError>>,
) -> Result<Attempt, String> {
    match status {
        Ok(SyncStatus::Confirmed) => Ok(Attempt::Confirmed),
        Ok(SyncStatus::Idle | SyncStatus::Conflict(_)) => Ok(Attempt::None),
        Ok(SyncStatus::RefreshRequired) => Ok(Attempt::Retry),
        Err(SyncError::Provider(GithubError::AccessDenied)) => {
            selection.connection = Link::Revoked;
            Ok(Attempt::Retry)
        }
        Err(SyncError::Provider(GithubError::Unavailable)) => {
            selection.connection = Link::Offline;
            Ok(Attempt::Retry)
        }
        Err(SyncError::Provider(GithubError::InvalidResponse)) => Err(
            "Could not verify a complete repository snapshot. Your cached notes and saved local edits are still available. Try Pull again before syncing.".into(),
        ),
        Err(error) => Err(failure(error)),
    }
}

fn text(bytes: Option<&[u8]>) -> Result<Option<String>, String> {
    bytes
        .map(|bytes| {
            if bytes.len() > MAX_MARKDOWN || bytes.contains(&b'\r') || bytes.contains(&0) {
                return Err(
                    "The fixture editor cannot safely display these Markdown bytes.".into(),
                );
            }
            std::str::from_utf8(bytes)
                .map(str::to_owned)
                .map_err(failure)
        })
        .transpose()
}

fn failure(_: impl std::fmt::Debug) -> String {
    "The local fixture operation failed. Your saved content remains protected.".into()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn incomplete_snapshot_reports_retained_cache_without_changing_connection() {
        let mut selection = Selection { connection: Link::Connected, ..Selection::default() };
        let error = observe(
            &mut selection,
            Err(SyncError::Provider(GithubError::InvalidResponse)),
        )
        .unwrap_err();
        assert!(error.contains("Could not verify a complete repository snapshot"));
        assert!(error.contains("cached notes and saved local edits"));
        assert_eq!(selection.connection, Link::Connected);
    }

    #[test]
    fn fixture_accepts_canonical_snapshot_after_workspace_creation() {
        let directory = tempfile::tempdir().unwrap();
        let parent = directory.path().join("parent");
        std::fs::create_dir(&parent).unwrap();
        let startup_path = parent.join("..").join("new-workspace");
        let other = directory.path().join("old-workspace");
        assert!(require_workspace(&startup_path, &startup_path.to_string_lossy()).is_err());
        std::fs::create_dir(&startup_path).unwrap();
        std::fs::create_dir(&other).unwrap();
        let snapshot = startup_path.canonicalize().unwrap();
        assert!(require_workspace(&startup_path, &snapshot.to_string_lossy()).is_ok());
        let stale = other.canonicalize().unwrap();
        assert!(require_workspace(&startup_path, &stale.to_string_lossy()).is_err());
    }

    #[test]
    fn desktop_ipc_flow_keeps_offline_edits_through_reconnect_conflict_and_revocation() {
        let temp = tempfile::tempdir().unwrap();
        let database = temp.path().join("github-fixture.sqlite");
        let workspace = Uuid::new_v4();
        let dispatch = |fixture: &mut Fixture, request: serde_json::Value| {
            let handle = fixture
                .auth
                .as_mut()
                .and_then(|auth| auth.view().connection_handle);
            fixture.execute(
                &database,
                workspace,
                serde_json::from_value(request).unwrap(),
                handle,
            )
        };
        use serde_json::json;
        let connect = |fixture: &mut Fixture| {
            let started =
                dispatch(fixture, json!({"op":"connect","repository":"notesSandbox"})).unwrap();
            let code = started.authorization.authorization.unwrap();
            dispatch(fixture, json!({"op":"approveDevice","id":code.id})).unwrap();
            fixture.auth.as_mut().unwrap().advance(1000);
            let approved =
                dispatch(fixture, json!({"op":"pollAuthorization","id":code.id})).unwrap();
            assert!(approved.authorization.connection_handle.is_some());
        };
        let mut app = Fixture::default();
        let start = dispatch(&mut app, json!({"op":"status"})).unwrap();
        assert!(start.repository.is_none());
        assert!(start.note.is_none());
        assert_eq!(start.connection, Link::Disconnected);
        assert!(dispatch(&mut app, json!({"op":"selectBranch","branch":"main"})).is_err());
        assert!(dispatch(&mut app, json!({"op":"listBranches"})).is_err());
        connect(&mut app);
        let catalog = dispatch(&mut app, json!({"op":"listBranches"})).unwrap().catalog.unwrap();
        assert_eq!(catalog.default_branch.as_deref(), Some("main"));
        assert_eq!(catalog.branches, ["main", "review"]);
        assert!(dispatch(&mut app, json!({"op":"selectBranch","branch":"missing"})).is_err());
        dispatch(&mut app, json!({"op":"selectBranch","branch":"main"})).unwrap();
        let original = dispatch(&mut app, json!({"op":"open","sample":"plan"}))
            .unwrap()
            .note
            .unwrap();
        assert!(original.markdown.starts_with("# Project plan"));
        let session = original.session;
        dispatch(
            &mut app,
            json!({"op":"scenario","session":session,"condition":"offline"}),
        )
        .unwrap();

        let edit = "# Offline edit 💡\n\n![[keep raw syntax]]\n";
        let saved = dispatch(
            &mut app,
            json!({"op":"save","session":session,"markdown":edit}),
        )
        .unwrap();
        assert_eq!(saved.connection, Link::Offline);
        assert_eq!(saved.note.unwrap().local, LocalState::Queued);
        let attempt = dispatch(&mut app, json!({"op":"sync","session":session})).unwrap();
        assert_eq!(attempt.note.unwrap().attempt, Attempt::Retry);
        for condition in ["online", "loseRefreshReply"] {
            dispatch(
                &mut app,
                json!({"op":"scenario","session":session,"condition":condition}),
            )
            .unwrap();
        }
        let interrupted = dispatch(&mut app, json!({"op":"sync","session":session})).unwrap();
        assert_eq!(interrupted.connection, Link::ReconnectRequired);
        assert!(interrupted.authorization.connection_handle.is_none());
        let queued = interrupted.note.unwrap();
        assert_eq!(queued.local, LocalState::Queued);
        assert_eq!(queued.markdown, edit);
        let disconnected = dispatch(&mut app, json!({"op":"disconnect"})).unwrap();
        assert_eq!(disconnected.connection, Link::Disconnected);
        assert_eq!(disconnected.note.unwrap().markdown, edit);

        let mut app = Fixture::default();
        let opened = dispatch(&mut app, json!({"op":"open","sample":"plan"})).unwrap();
        assert_eq!(opened.connection, Link::Disconnected);
        let opened = opened.note.unwrap();
        assert_eq!(opened.markdown, edit);
        assert_eq!(opened.local, LocalState::Queued);
        connect(&mut app);
        dispatch(
            &mut app,
            json!({"op":"scenario","session":opened.session,"condition":"competingEdit"}),
        )
        .unwrap();
        let review = dispatch(&mut app, json!({"op":"sync","session":opened.session}))
            .unwrap()
            .note
            .unwrap();
        assert_eq!(review.conflict, Some(ConflictState::Changed));
        assert_eq!(review.markdown, edit);
        let remote = review.cached_markdown.unwrap();
        assert!(remote.starts_with("# Competing fixture edit"));
        let revoked = dispatch(
            &mut app,
            json!({"op":"scenario","session":opened.session,"condition":"revoke"}),
        )
        .unwrap();
        assert_eq!(revoked.connection, Link::Revoked);
        let cached = revoked.note.unwrap();
        assert_eq!(cached.markdown, edit);
        assert_eq!(cached.cached_markdown.as_deref(), Some(remote.as_str()));

        connect(&mut app);
        let switched = dispatch(&mut app, json!({"op":"selectBranch","branch":"review"})).unwrap();
        assert!(switched.note.is_none());
        assert!(dispatch(
            &mut app,
            json!({"op":"save","session":opened.session,"markdown":"stale"})
        )
        .is_err());
        let independent = dispatch(&mut app, json!({"op":"open","sample":"plan"}))
            .unwrap()
            .note
            .unwrap();
        assert!(independent.markdown.starts_with("# Review plan"));
        assert_eq!(independent.local, LocalState::Cached);
        let other = Uuid::new_v4();
        assert!(app
            .execute(
                &database,
                other,
                Request::Save {
                    session: independent.session,
                    markdown: "wrong workspace".into()
                },
                None,
            )
            .is_err());

        dispatch(
            &mut app,
            json!({"op":"save","session":independent.session,"markdown":"# Review-only edit\n"}),
        )
        .unwrap();
        dispatch(
            &mut app,
            json!({"op":"scenario","session":independent.session,"condition":"expireAccess"}),
        )
        .unwrap();
        let synced = dispatch(&mut app, json!({"op":"sync","session":independent.session}))
            .unwrap()
            .note
            .unwrap();
        assert_eq!(synced.attempt, Attempt::Confirmed);
        assert_eq!(synced.local, LocalState::Cached);
        assert_eq!(synced.markdown, "# Review-only edit\n");

        dispatch(&mut app, json!({"op":"selectBranch","branch":"main"})).unwrap();
        let restored = dispatch(&mut app, json!({"op":"open","sample":"plan"}))
            .unwrap()
            .note
            .unwrap();
        assert_eq!(restored.markdown, edit);
        assert_eq!(restored.cached_markdown.as_deref(), Some(remote.as_str()));
    }
}
