//! Desktop qualification bridge. All provider mutations are scoped to the synthetic SQLite file.

use crate::synced_library::{
    Conflict, EditorNote, Library, Provider, Publish, Repository, Scope, SnapshotNote, SyncError,
    SyncStatus,
};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, path::Path};
use uuid::Uuid;

const REPOSITORY: &str = "desktop-fixture";
const MAX_MARKDOWN: usize = 64 * 1024;

#[derive(Clone, Copy, Deserialize)]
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

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
pub enum Request {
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
    ExpireAuthorization,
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
    pub session: Uuid,
    pub markdown: String,
    pub offline: bool,
    pub authorization_required: bool,
    pub local: LocalState,
    pub conflict: Option<ConflictState>,
    pub cached_markdown: Option<String>,
    pub attempt: Attempt,
}

struct Session {
    id: Uuid,
    workspace: Uuid,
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
}

impl Fixture {
    /// This opens only the qualification database. Workspace roots and regular note storage
    /// never enter this bridge. The desktop shell supplies the active workspace identity.
    pub fn execute(
        &mut self,
        database: &Path,
        workspace: Uuid,
        request: Request,
    ) -> Result<View, String> {
        match &request {
            Request::Open { .. } => {}
            Request::Save { session, .. }
            | Request::Pull { session }
            | Request::Sync { session }
            | Request::Scenario { session, .. } => {
                self.require(workspace, *session)?;
            }
        }
        let mut local = Connection::open(database).map_err(failure)?;
        let mut upstream = LocalProvider::open(database, workspace)?;
        let identity = workspace.to_string();
        let mut library = Library::open(
            &mut local,
            Scope {
                workspace: &identity,
                provider: "fixture",
                repository_id: REPOSITORY,
                branch: "main",
            },
        )
        .map_err(failure)?;

        let mut attempt = Attempt::None;
        match request {
            Request::Open { sample } => {
                if library.snapshot_version().map_err(failure)?.is_none() {
                    pull(&mut library, &mut upstream)?;
                }
                let editor = library.open_editor(sample.path()).map_err(failure)?;
                text(editor.markdown.as_deref())?;
                self.session = Some(Session {
                    id: Uuid::new_v4(),
                    workspace,
                    sample,
                    editor,
                });
            }
            Request::Save { session, markdown } => {
                let opened = self.require(workspace, session)?;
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
                self.require(workspace, session)?;
                pull(&mut library, &mut upstream)?;
            }
            Request::Sync { session } => {
                let path = self.require(workspace, session)?.sample.path();
                attempt = match library.sync_once(&mut upstream, path) {
                    Ok(SyncStatus::Confirmed) => Attempt::Confirmed,
                    Ok(SyncStatus::RefreshRequired)
                    | Err(SyncError::Provider(ProviderError::Offline | ProviderError::AuthorizationExpired)) => Attempt::Retry,
                    Ok(SyncStatus::Idle | SyncStatus::Conflict(_)) => Attempt::None,
                    Err(error) => return Err(failure(error)),
                };
            }
            Request::Scenario { session, condition } => {
                let path = self.require(workspace, session)?.sample.path();
                upstream.change(path, condition)?;
            }
        }

        let opened = self.session.as_mut().ok_or("Open a fixture note first.")?;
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
        let connection = upstream.record()?;
        Ok(View {
            session: opened.id,
            markdown: text(opened.editor.markdown.as_deref())?.unwrap_or_default(),
            offline: connection.offline,
            authorization_required: connection.authorization_expired,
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
        })
    }

    fn require(&mut self, workspace: Uuid, id: Uuid) -> Result<&mut Session, String> {
        self.session
            .as_mut()
            .filter(|session| session.workspace == workspace && session.id == id)
            .ok_or_else(|| {
                "The fixture note belongs to a different editor or workspace. Reopen it.".into()
            })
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

fn pull(library: &mut Library<'_>, upstream: &mut LocalProvider) -> Result<(), String> {
    match library.pull(upstream) {
        Ok(()) | Err(SyncError::Provider(ProviderError::Offline | ProviderError::AuthorizationExpired)) => Ok(()),
        Err(error) => Err(failure(error)),
    }
}

#[derive(Debug)]
enum ProviderError {
    Offline,
    AuthorizationExpired,
    Storage,
}

#[derive(Serialize, Deserialize)]
struct Record {
    revision: u64,
    notes: BTreeMap<String, String>,
    offline: bool,
    #[serde(default)]
    authorization_expired: bool,
    lose_confirmation: bool,
}

impl Record {
    fn require_connection(&self) -> Result<(), ProviderError> {
        if self.offline {
            return Err(ProviderError::Offline);
        }
        if self.authorization_expired {
            return Err(ProviderError::AuthorizationExpired);
        }
        Ok(())
    }
}

struct LocalProvider {
    db: Connection,
    workspace: String,
}

impl LocalProvider {
    fn open(database: &Path, workspace: Uuid) -> Result<Self, String> {
        let db = Connection::open(database).map_err(failure)?;
        db.execute_batch("CREATE TABLE IF NOT EXISTS fixture_remote (workspace TEXT PRIMARY KEY, snapshot TEXT NOT NULL);")
            .map_err(failure)?;
        let workspace = workspace.to_string();
        let initial = Record {
            revision: 1,
            notes: BTreeMap::from([
                (
                    Sample::Plan.path().into(),
                    "# Project plan\n\nSynthetic project notes.\n".into(),
                ),
                (
                    Sample::Checklist.path().into(),
                    "# Checklist\n\n- [ ] Review sample\n".into(),
                ),
            ]),
            offline: false,
            authorization_expired: false,
            lose_confirmation: false,
        };
        db.execute("INSERT INTO fixture_remote (workspace, snapshot) VALUES (?1, ?2) ON CONFLICT(workspace) DO NOTHING",
            params![workspace, serde_json::to_string(&initial).map_err(failure)?]).map_err(failure)?;
        Ok(Self { db, workspace })
    }

    fn record(&self) -> Result<Record, String> {
        read_record(&self.db, &self.workspace).map_err(failure)
    }

    fn change(&mut self, path: &str, condition: Condition) -> Result<(), String> {
        let tx = self
            .db
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(failure)?;
        let mut record = read_record(&tx, &self.workspace).map_err(failure)?;
        match condition {
            Condition::Online => {
                record.offline = false;
                record.authorization_expired = false;
            }
            Condition::ExpireAuthorization => record.authorization_expired = true,
            Condition::Offline => record.offline = true,
            Condition::LoseConfirmation => record.lose_confirmation = true,
            Condition::CompetingEdit => {
                record.revision += 1;
                record.notes.insert(
                    path.into(),
                    format!("# Competing fixture edit {}\n", record.revision),
                );
            }
        }
        write_record(&tx, &self.workspace, &record).map_err(failure)?;
        tx.commit().map_err(failure)
    }
}

fn read_record(db: &Connection, workspace: &str) -> Result<Record, ProviderError> {
    let json: String = db
        .query_row(
            "SELECT snapshot FROM fixture_remote WHERE workspace = ?1",
            [workspace],
            |row| row.get(0),
        )
        .map_err(|_| ProviderError::Storage)?;
    serde_json::from_str(&json).map_err(|_| ProviderError::Storage)
}

fn write_record(db: &Connection, workspace: &str, record: &Record) -> Result<(), ProviderError> {
    let json = serde_json::to_string(record).map_err(|_| ProviderError::Storage)?;
    db.execute(
        "UPDATE fixture_remote SET snapshot = ?1 WHERE workspace = ?2",
        params![json, workspace],
    )
    .map_err(|_| ProviderError::Storage)?;
    Ok(())
}

impl Provider for LocalProvider {
    type Error = ProviderError;

    fn head(&mut self, _: &Repository) -> Result<String, Self::Error> {
        let record = read_record(&self.db, &self.workspace)?;
        record.require_connection()?;
        Ok(record.revision.to_string())
    }

    fn notes_at(&mut self, _: &Repository, commit: &str) -> Result<Vec<SnapshotNote>, Self::Error> {
        let record = read_record(&self.db, &self.workspace)?;
        record.require_connection()?;
        if record.revision.to_string() != commit {
            return Err(ProviderError::Storage);
        }
        Ok(record
            .notes
            .into_iter()
            .map(|(path, text)| SnapshotNote {
                path,
                blob: text
                    .as_bytes()
                    .iter()
                    .map(|byte| format!("{byte:02x}"))
                    .collect(),
                markdown: text.into_bytes(),
            })
            .collect())
    }

    fn compare_and_commit(
        &mut self,
        _: &Repository,
        expected_head: &str,
        path: &str,
        markdown: &[u8],
    ) -> Result<Publish, Self::Error> {
        let tx = self
            .db
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(|_| ProviderError::Storage)?;
        let mut record = read_record(&tx, &self.workspace)?;
        record.require_connection()?;
        if record.revision.to_string() != expected_head {
            return Ok(Publish::HeadChanged);
        }
        let markdown = std::str::from_utf8(markdown).map_err(|_| ProviderError::Storage)?;
        record.notes.insert(path.into(), markdown.into());
        record.revision += 1;
        let lost = std::mem::take(&mut record.lose_confirmation);
        write_record(&tx, &self.workspace, &record)?;
        tx.commit().map_err(|_| ProviderError::Storage)?;
        Ok(if lost {
            Publish::OutcomeUnknown
        } else {
            Publish::Applied
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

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
        assert_ne!(startup_path, snapshot);
        assert!(require_workspace(&startup_path, &snapshot.to_string_lossy()).is_ok());
        let stale = other.canonicalize().unwrap();
        assert!(require_workspace(&startup_path, &stale.to_string_lossy()).is_err());
    }

    #[test]
    fn desktop_fixture_commands_keep_protected_markdown_scoped_across_switch_and_reopen() {
        let directory = tempfile::tempdir().unwrap();
        let database = directory.path().join("fixture.sqlite");
        let first = Uuid::new_v4();
        let second = Uuid::new_v4();
        let mut fixture = Fixture::default();
        let execute = |fixture: &mut Fixture, workspace, request| {
            fixture.execute(
                &database,
                workspace,
                serde_json::from_value(request).unwrap(),
            )
        };
        let start = execute(&mut fixture, first, json!({"op":"open","sample":"plan"})).unwrap();
        assert_eq!(start.local, LocalState::Cached);
        execute(
            &mut fixture,
            first,
            json!({"op":"scenario","session":start.session,"condition":"offline"}),
        )
        .unwrap();
        let payload = "# My offline text\n\n![[literal]]\n";
        let saved = execute(
            &mut fixture,
            first,
            json!({"op":"save","session":start.session,"markdown":payload}),
        )
        .unwrap();
        assert_eq!(saved.local, LocalState::Queued);
        assert!(saved.offline);
        let blocked = execute(
            &mut fixture,
            first,
            json!({"op":"sync","session":start.session}),
        )
        .unwrap();
        assert_eq!(blocked.attempt, Attempt::Retry);
        assert_eq!(blocked.markdown, payload);
        assert!(execute(
            &mut fixture,
            second,
            json!({"op":"save","session":start.session,"markdown":"wrong workspace"})
        )
        .is_err());

        let checklist = execute(
            &mut fixture,
            first,
            json!({"op":"open","sample":"checklist"}),
        )
        .unwrap();
        assert_eq!(checklist.local, LocalState::Cached);
        assert!(execute(
            &mut fixture,
            first,
            json!({"op":"save","session":start.session,"markdown":"wrong note"})
        )
        .is_err());
        let other = execute(&mut fixture, second, json!({"op":"open","sample":"plan"})).unwrap();
        assert_ne!(other.markdown, payload);
        assert!(!other.offline);
        let plan = execute(&mut fixture, first, json!({"op":"open","sample":"plan"})).unwrap();
        assert_eq!(plan.markdown, payload);
        execute(
            &mut fixture,
            first,
            json!({"op":"scenario","session":plan.session,"condition":"online"}),
        )
        .unwrap();
        execute(
            &mut fixture,
            first,
            json!({"op":"scenario","session":plan.session,"condition":"loseConfirmation"}),
        )
        .unwrap();
        let unconfirmed = execute(
            &mut fixture,
            first,
            json!({"op":"sync","session":plan.session}),
        )
        .unwrap();
        assert_eq!(unconfirmed.attempt, Attempt::Retry);
        let protected = execute(
            &mut fixture,
            first,
            json!({"op":"save","session":plan.session,"markdown":"# Newer draft\n"}),
        )
        .unwrap();
        assert_eq!(protected.local, LocalState::ProtectedDraft);
        assert!(execute(
            &mut fixture,
            first,
            json!({"op":"save","session":plan.session,"markdown":"Windows\r\n"})
        )
        .is_err());

        let mut fixture = Fixture::default();
        let reopened = execute(&mut fixture, first, json!({"op":"open","sample":"plan"})).unwrap();
        assert_eq!(reopened.local, LocalState::ProtectedDraft);
        assert_eq!(reopened.markdown, "# Newer draft\n");
        let replay = execute(
            &mut fixture,
            first,
            json!({"op":"sync","session":reopened.session}),
        )
        .unwrap();
        assert_eq!(replay.local, LocalState::Queued);
        assert_eq!(replay.attempt, Attempt::Confirmed);
        execute(
            &mut fixture,
            first,
            json!({"op":"scenario","session":reopened.session,"condition":"competingEdit"}),
        )
        .unwrap();
        let conflict = execute(
            &mut fixture,
            first,
            json!({"op":"pull","session":reopened.session}),
        )
        .unwrap();
        assert_eq!(conflict.conflict, Some(ConflictState::Changed));
        assert!(conflict
            .cached_markdown
            .unwrap()
            .starts_with("# Competing fixture edit"));
        assert_eq!(conflict.markdown, "# Newer draft\n");
        let rejected = execute(
            &mut fixture,
            first,
            json!({"op":"sync","session":reopened.session}),
        )
        .unwrap();
        assert_eq!(rejected.conflict, Some(ConflictState::Changed));
        assert_eq!(rejected.markdown, "# Newer draft\n");
    }
}
