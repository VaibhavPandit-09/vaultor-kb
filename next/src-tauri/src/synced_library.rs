//! Durable revision and write planning boundary. Network I/O belongs in the provider adapter.

use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use uuid::Uuid;

pub struct Scope<'a> {
    pub workspace: &'a str,
    pub provider: &'a str,
    pub repository_id: &'a str,
    pub branch: &'a str,
}

/// A case-sensitive repository-relative directory. Root is represented separately.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FolderScope(String);

impl FolderScope {
    pub fn parse(path: &str) -> Result<Self, Error> {
        if path.len() > 1024 || path.split('/').count() >= 16
            || path.contains(['\\', ':']) || path.chars().any(char::is_control)
            || path.split('/').any(|part| matches!(part, "" | "." | "..") || part.eq_ignore_ascii_case(".git"))
            || path.split('/').next().is_some_and(|part| part.eq_ignore_ascii_case(".github"))
        {
            return Err(Error::InvalidPath);
        }
        Ok(Self(path.to_owned()))
    }

    pub fn path(&self) -> &str {
        &self.0
    }

    pub fn contains(&self, path: &str) -> bool {
        path.strip_prefix(&self.0).is_some_and(|suffix| suffix.starts_with('/') && suffix.len() > 1)
    }
}

#[derive(Debug)]
pub enum Error {
    Database(rusqlite::Error),
    InvalidScope,
    InvalidRevision,
    InvalidPath,
    InvalidMarkdown,
    NoSnapshot,
    SnapshotChanged,
    PendingEdit,
    StaleEditor,
}

impl From<rusqlite::Error> for Error {
    fn from(error: rusqlite::Error) -> Self {
        Self::Database(error)
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SnapshotVersion {
    commit: String,
    generation: String,
}

impl SnapshotVersion {
    pub fn commit(&self) -> &str {
        &self.commit
    }
}

pub struct RemoteNote<'a> {
    pub path: &'a str,
    pub blob: &'a str,
    pub markdown: &'a [u8],
}

pub struct QueuedEdit {
    pub operation: String,
    pub path: String,
    pub base_commit: String,
    pub base_blob: Option<String>,
    pub markdown: Vec<u8>,
    write_planned: bool,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Conflict {
    RemoteChanged,
    RemoteDeleted,
    RemoteCreated,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Plan {
    AlreadyPresent,
    /// Publish only if the destination still has this exact head. Never force a ref update.
    Write {
        expected_head: String,
    },
    Conflict(Conflict),
}

/// Editable bytes and the opaque revision the editor must return when saving.
pub struct EditorNote {
    path: String,
    origin: EditorOrigin,
    pub markdown: Option<Vec<u8>>,
}

enum EditorOrigin {
    Saved(SnapshotVersion),
    Local(String),
}

#[derive(Debug, PartialEq, Eq)]
pub enum LocalSave {
    Unchanged,
    Queued,
    Protected,
}

#[derive(Debug, PartialEq, Eq)]
pub struct Repository {
    pub provider: String,
    pub id: String,
    pub branch: String,
}

pub struct SnapshotNote {
    pub path: String,
    pub blob: String,
    pub markdown: Vec<u8>,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Publish {
    Applied,
    HeadChanged,
    OutcomeUnknown,
}

/// The adapter owns authorization, object validation and bounds. The only write operation
/// is an atomic compare-and-commit against the specified repository, branch and head.
pub trait Provider {
    type Error;

    fn head(&mut self, repository: &Repository) -> Result<String, Self::Error>;
    fn notes_at(
        &mut self,
        repository: &Repository,
        commit: &str,
    ) -> Result<Vec<SnapshotNote>, Self::Error>;
    fn compare_and_commit(
        &mut self,
        repository: &Repository,
        expected_head: &str,
        path: &str,
        markdown: &[u8],
    ) -> Result<Publish, Self::Error>;
}

#[derive(Debug)]
pub enum SyncError<E> {
    Local(Error),
    Provider(E),
}

impl<E> From<Error> for SyncError<E> {
    fn from(error: Error) -> Self {
        Self::Local(error)
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum SyncStatus {
    Idle,
    Confirmed,
    RefreshRequired,
    Conflict(Conflict),
}

pub struct LocalStatus {
    pub pending: bool,
    pub protected: bool,
    pub conflict: Option<Conflict>,
}

pub struct Library<'db> {
    db: &'db mut Connection,
    scope_id: i64,
    repository: Repository,
}

impl<'db> Library<'db> {
    /// The caller supplies a device-local database and an authorized immutable repository ID.
    pub fn open(db: &'db mut Connection, scope: Scope<'_>) -> Result<Self, Error> {
        let Scope {
            workspace,
            provider,
            repository_id,
            branch,
        } = scope;
        if [workspace, provider, repository_id, branch]
            .iter()
            .any(|value| value.trim().is_empty())
        {
            return Err(Error::InvalidScope);
        }
        db.execute_batch(
            "CREATE TABLE IF NOT EXISTS sync_libraries (
                id INTEGER PRIMARY KEY, workspace TEXT NOT NULL, provider TEXT NOT NULL,
                repository_id TEXT NOT NULL, branch TEXT NOT NULL, head TEXT, generation TEXT,
                UNIQUE (workspace, provider, repository_id, branch)
            );
            CREATE TABLE IF NOT EXISTS sync_library_notes (
                library_id INTEGER NOT NULL, path TEXT NOT NULL, blob TEXT NOT NULL,
                markdown BLOB NOT NULL, PRIMARY KEY (library_id, path)
            );
            CREATE TABLE IF NOT EXISTS sync_library_folders (
                library_id INTEGER NOT NULL, path TEXT NOT NULL, PRIMARY KEY (library_id, path)
            );
            CREATE TABLE IF NOT EXISTS sync_library_outbox (
                library_id INTEGER NOT NULL, path TEXT NOT NULL, operation TEXT NOT NULL,
                base_commit TEXT NOT NULL, base_blob TEXT, markdown BLOB NOT NULL,
                write_planned INTEGER NOT NULL DEFAULT 0,
                PRIMARY KEY (library_id, path)
            );
            CREATE TABLE IF NOT EXISTS sync_library_drafts (
                library_id INTEGER NOT NULL, path TEXT NOT NULL, operation TEXT NOT NULL,
                predecessor TEXT NOT NULL, markdown BLOB NOT NULL,
                PRIMARY KEY (library_id, path)
            );
            CREATE TABLE IF NOT EXISTS sync_library_acknowledged (
                library_id INTEGER NOT NULL, path TEXT NOT NULL, operation TEXT NOT NULL,
                commit_id TEXT NOT NULL, blob TEXT NOT NULL, PRIMARY KEY (library_id, path)
            );",
        )?;
        let identity = params![workspace, provider, repository_id, branch];
        db.execute(
            "INSERT INTO sync_libraries (workspace, provider, repository_id, branch)
             VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT (workspace, provider, repository_id, branch) DO NOTHING",
            identity,
        )?;
        let scope_id = db.query_row(
            "SELECT id FROM sync_libraries
             WHERE workspace = ?1 AND provider = ?2 AND repository_id = ?3 AND branch = ?4",
            identity,
            |row| row.get(0),
        )?;
        Ok(Self {
            db,
            scope_id,
            repository: Repository {
                provider: provider.into(),
                id: repository_id.into(),
                branch: branch.into(),
            },
        })
    }

    /// Pull a complete pinned inventory. Network I/O happens outside SQLite transactions.
    pub fn pull<P: Provider>(&mut self, provider: &mut P) -> Result<(), SyncError<P::Error>> {
        let previous = self.snapshot_version()?;
        let commit = provider
            .head(&self.repository)
            .map_err(SyncError::Provider)?;
        if previous
            .as_ref()
            .is_some_and(|base| base.commit() == commit)
        {
            // Check the generation even when the head appears unchanged.
            self.replace_snapshot(previous.as_ref(), &commit, &[])?;
            return Ok(());
        }
        let inventory = provider
            .notes_at(&self.repository, &commit)
            .map_err(SyncError::Provider)?;
        let notes: Vec<_> = inventory
            .iter()
            .map(|note| RemoteNote {
                path: &note.path,
                blob: &note.blob,
                markdown: &note.markdown,
            })
            .collect();
        self.replace_snapshot(previous.as_ref(), &commit, &notes)?;
        Ok(())
    }

    /// Attempt one write for a path. A head rejection or unknown outcome ends this attempt
    /// without further writes. The next attempt must pull and plan again.
    pub fn sync_once<P: Provider>(
        &mut self,
        provider: &mut P,
        path: &str,
    ) -> Result<SyncStatus, SyncError<P::Error>> {
        validate_path(path)?;
        self.pull(provider)?;
        let Some((edit, plan)) = self.plan(path)? else {
            return Ok(SyncStatus::Idle);
        };
        match plan {
            Plan::Conflict(reason) => return Ok(SyncStatus::Conflict(reason)),
            Plan::AlreadyPresent => {}
            Plan::Write { expected_head } => {
                let reply = provider
                    .compare_and_commit(&self.repository, &expected_head, path, &edit.markdown)
                    .map_err(SyncError::Provider)?;
                if reply != Publish::Applied {
                    return Ok(SyncStatus::RefreshRequired);
                }
                self.pull(provider)?;
            }
        }
        if self.acknowledge(path, &edit.operation)? {
            Ok(SyncStatus::Confirmed)
        } else {
            Ok(SyncStatus::RefreshRequired)
        }
    }

    pub fn snapshot_version(&self) -> Result<Option<SnapshotVersion>, Error> {
        version(self.db, self.scope_id)
    }

    /// The adapter supplies a complete Markdown inventory read by commit ID. A failed fetch
    /// must never be submitted as an empty inventory. Compare the generation captured before
    /// the fetch to reject an out-of-order response, including a return to an earlier commit.
    pub fn replace_snapshot(
        &mut self,
        previous: Option<&SnapshotVersion>,
        commit: &str,
        notes: &[RemoteNote<'_>],
    ) -> Result<(), Error> {
        self.replace_snapshot_inner(previous, commit, notes, None)
    }

    /// Cloud folders and Markdown are published in the same SQLite transaction.
    pub fn replace_cloud_snapshot(
        &mut self,
        previous: Option<&SnapshotVersion>,
        commit: &str,
        notes: &[RemoteNote<'_>],
        folders: &[&str],
    ) -> Result<(), Error> {
        self.replace_snapshot_inner(previous, commit, notes, Some(folders))
    }

    /// Read the explicitly cached directories in this selected location.
    pub fn cloud_folder_paths(&self) -> Result<Vec<String>, Error> {
        let mut query = self.db.prepare(
            "SELECT path FROM sync_library_folders WHERE library_id = ?1 ORDER BY path",
        )?;
        let rows = query.query_map([self.scope_id], |row| row.get(0))?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    fn replace_snapshot_inner(
        &mut self,
        previous: Option<&SnapshotVersion>,
        commit: &str,
        notes: &[RemoteNote<'_>],
        folders: Option<&[&str]>,
    ) -> Result<(), Error> {
        validate_revision(commit)?;
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        if version(&tx, self.scope_id)?.as_ref() != previous {
            return Err(Error::SnapshotChanged);
        }
        if previous.is_some_and(|snapshot| snapshot.commit == commit) {
            return Ok(());
        }
        tx.execute(
            "DELETE FROM sync_library_notes WHERE library_id = ?1",
            [self.scope_id],
        )?;
        {
            let mut insert = tx.prepare(
                "INSERT INTO sync_library_notes (library_id, path, blob, markdown)
                 VALUES (?1, ?2, ?3, ?4)",
            )?;
            for note in notes {
                validate_path(note.path)?;
                validate_revision(note.blob)?;
                validate_markdown(note.markdown)?;
                insert.execute(params![self.scope_id, note.path, note.blob, note.markdown])?;
            }
        }
        if let Some(folders) = folders {
            tx.execute("DELETE FROM sync_library_folders WHERE library_id = ?1", [self.scope_id])?;
            let mut insert = tx.prepare(
                "INSERT INTO sync_library_folders (library_id, path) VALUES (?1, ?2)",
            )?;
            for path in folders {
                validate_path_components(path)?;
                insert.execute(params![self.scope_id, path])?;
            }
        }
        tx.execute(
            "UPDATE sync_libraries SET head = ?1, generation = ?2 WHERE id = ?3",
            params![commit, Uuid::new_v4().to_string(), self.scope_id],
        )?;
        tx.commit()?;
        Ok(())
    }

    /// Load the note and its edit base atomically. Missing bytes permit a new note.
    pub fn load(&mut self, path: &str) -> Result<(SnapshotVersion, Option<Vec<u8>>), Error> {
        validate_path(path)?;
        let tx = self.db.transaction()?;
        let snapshot = version(&tx, self.scope_id)?.ok_or(Error::NoSnapshot)?;
        let markdown = note(&tx, self.scope_id, path)?.map(|(_, markdown)| markdown);
        Ok((snapshot, markdown))
    }

    /// Open the latest protected or queued bytes before falling back to the saved snapshot.
    pub fn open_editor(&mut self, path: &str) -> Result<EditorNote, Error> {
        validate_path(path)?;
        let tx = self.db.transaction()?;
        let (origin, markdown) = if let Some(draft) = draft(&tx, self.scope_id, path)? {
            (EditorOrigin::Local(draft.operation), Some(draft.markdown))
        } else if let Some(edit) = queued(&tx, self.scope_id, path)? {
            (EditorOrigin::Local(edit.operation), Some(edit.markdown))
        } else {
            let base = version(&tx, self.scope_id)?.ok_or(Error::NoSnapshot)?;
            let remote = note(&tx, self.scope_id, path)?;
            (EditorOrigin::Saved(base), remote.map(|(_, bytes)| bytes))
        };
        Ok(EditorNote {
            path: path.into(),
            origin,
            markdown,
        })
    }

    /// Persist an explicit Save and advance the editor's token only after SQLite commits.
    /// If the previous write might already be on the server, save a separate protected draft.
    pub fn save_editor(
        &mut self,
        editor: &mut EditorNote,
        markdown: &[u8],
    ) -> Result<LocalSave, Error> {
        validate_markdown(markdown)?;
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let scope = self.scope_id;
        let path = &editor.path;
        let pending = queued(&tx, scope, path)?;
        let protected = draft(&tx, scope, path)?;
        let operation = Uuid::new_v4().to_string();
        let outcome = match (&editor.origin, pending, protected) {
            (EditorOrigin::Local(id), Some(edit), Some(draft)) if *id == draft.operation => {
                if draft.markdown == markdown {
                    return Ok(LocalSave::Unchanged);
                }
                protect(&tx, scope, path, &operation, &edit.operation, markdown)?;
                LocalSave::Protected
            }
            (EditorOrigin::Local(id), Some(edit), None) if *id == edit.operation => {
                if edit.markdown == markdown {
                    return Ok(LocalSave::Unchanged);
                }
                if edit.write_planned {
                    protect(&tx, scope, path, &operation, &edit.operation, markdown)?;
                    LocalSave::Protected
                } else {
                    tx.execute(
                        "UPDATE sync_library_outbox SET operation = ?1, markdown = ?2
                         WHERE library_id = ?3 AND path = ?4",
                        params![operation, markdown, scope, path],
                    )?;
                    LocalSave::Queued
                }
            }
            (EditorOrigin::Local(id), None, None) => {
                // A completed response may arrive before Save. Use the acknowledged content's
                // revision as the base, even if a later pull changed or removed the remote note.
                let (commit, blob): (String, String) = tx
                    .query_row(
                        "SELECT commit_id, blob FROM sync_library_acknowledged
                     WHERE library_id = ?1 AND path = ?2 AND operation = ?3",
                        params![scope, path, id],
                        |row| Ok((row.get(0)?, row.get(1)?)),
                    )
                    .optional()?
                    .ok_or(Error::StaleEditor)?;
                if editor.markdown.as_deref() == Some(markdown) {
                    return Ok(LocalSave::Unchanged);
                }
                queue(&tx, scope, path, &operation, &commit, Some(&blob), markdown)?;
                LocalSave::Queued
            }
            (EditorOrigin::Saved(base), None, None) => {
                if version(&tx, scope)?.as_ref() != Some(base) {
                    return Err(Error::StaleEditor);
                }
                let remote = note(&tx, scope, path)?;
                if remote.as_ref().is_some_and(|(_, bytes)| bytes == markdown) {
                    return Ok(LocalSave::Unchanged);
                }
                queue(
                    &tx,
                    scope,
                    path,
                    &operation,
                    &base.commit,
                    remote.as_ref().map(|(blob, _)| blob.as_str()),
                    markdown,
                )?;
                LocalSave::Queued
            }
            _ => return Err(Error::StaleEditor),
        };
        tx.commit()?;
        editor.origin = EditorOrigin::Local(operation);
        editor.markdown = Some(markdown.to_vec());
        Ok(outcome)
    }

    /// Inspect the last observed state without freezing an edit or attempting a write.
    pub fn local_status(&mut self, path: &str) -> Result<LocalStatus, Error> {
        validate_path(path)?;
        let tx = self.db.transaction()?;
        let edit = queued(&tx, self.scope_id, path)?;
        let protected = draft(&tx, self.scope_id, path)?.is_some();
        let conflict = if let Some(edit) = &edit {
            let remote = note(&tx, self.scope_id, path)?;
            divergence(edit, remote.as_ref())
        } else {
            None
        };
        Ok(LocalStatus {
            pending: edit.is_some(),
            protected,
            conflict,
        })
    }

    /// Enumerate cached and pending paths for this scope only, including remote deletions.
    pub fn paths(&self) -> Result<Vec<String>, Error> {
        let mut statement = self.db.prepare(
            "SELECT path FROM sync_library_notes WHERE library_id = ?1
             UNION SELECT path FROM sync_library_drafts WHERE library_id = ?1
             UNION SELECT path FROM sync_library_outbox WHERE library_id = ?1 ORDER BY path"
        )?;
        let rows = statement.query_map([self.scope_id], |row| row.get(0))?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    /// Search only this cache/outbox, using the newest locally visible bytes.
    pub fn search_paths(&self, query: &str) -> Result<Vec<String>, Error> {
        let query = query.trim();
        if query.is_empty() {
            return self.paths();
        }
        if query.len() > 256 {
            return Err(Error::InvalidPath);
        }
        let query = query.to_lowercase();
        let mut statement = self.db.prepare(
            "WITH paths AS (
                SELECT path FROM sync_library_notes WHERE library_id = ?1
             UNION SELECT path FROM sync_library_drafts WHERE library_id = ?1
                UNION SELECT path FROM sync_library_outbox WHERE library_id = ?1
             )
             SELECT paths.path, coalesce(d.markdown, o.markdown, n.markdown)
               FROM paths
               LEFT JOIN sync_library_drafts d ON d.library_id = ?1 AND d.path = paths.path
               LEFT JOIN sync_library_outbox o ON o.library_id = ?1 AND o.path = paths.path
               LEFT JOIN sync_library_notes n ON n.library_id = ?1 AND n.path = paths.path
              ORDER BY paths.path",
        )?;
        let mut rows = statement.query([self.scope_id])?;
        let mut matches = Vec::new();
        while let Some(row) = rows.next()? {
            let path: String = row.get(0)?;
            let bytes: Vec<u8> = row.get(1)?;
            let markdown = std::str::from_utf8(&bytes).map_err(|_| Error::InvalidMarkdown)?;
            if path.to_lowercase().contains(&query) || markdown.to_lowercase().contains(&query) {
                matches.push(path);
            }
        }
        Ok(matches)
    }

    /// Resolve only the exact versions the user reviewed. Keeping local bytes queues a new
    /// explicit attempt based on the reviewed remote. This operation cannot publish.
    pub fn resolve_conflict(
        &mut self,
        editor: &EditorNote,
        reviewed: &SnapshotVersion,
        keep_local: bool,
    ) -> Result<(), Error> {
        let tx = self.db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let scope = self.scope_id;
        let path = &editor.path;
        if version(&tx, scope)?.as_ref() != Some(reviewed) {
            return Err(Error::SnapshotChanged);
        }
        let edit = queued(&tx, scope, path)?.ok_or(Error::StaleEditor)?;
        let protected = draft(&tx, scope, path)?;
        let (operation, bytes) = protected.as_ref()
            .map_or((&edit.operation, &edit.markdown), |draft| (&draft.operation, &draft.markdown));
        let remote = note(&tx, scope, path)?;
        if !matches!(&editor.origin, EditorOrigin::Local(id) if id == operation)
            || editor.markdown.as_ref() != Some(bytes)
            || divergence(&edit, remote.as_ref()).is_none()
        {
            return Err(Error::StaleEditor);
        }

        for sql in [
            "DELETE FROM sync_library_drafts WHERE library_id = ?1 AND path = ?2",
            "DELETE FROM sync_library_outbox WHERE library_id = ?1 AND path = ?2",
            "DELETE FROM sync_library_acknowledged WHERE library_id = ?1 AND path = ?2",
        ] {
            tx.execute(sql, params![scope, path])?;
        }
        if keep_local {
            queue(&tx, scope, path, &Uuid::new_v4().to_string(), reviewed.commit(),
                remote.as_ref().map(|(blob, _)| blob.as_str()), bytes)?;
        }
        tx.commit()?;
        Ok(())
    }

    pub fn pending_paths(&self) -> Result<Vec<String>, Error> {
        let mut statement = self
            .db
            .prepare("SELECT path FROM sync_library_outbox WHERE library_id = ?1 ORDER BY path")?;
        let rows = statement.query_map([self.scope_id], |row| row.get(0))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn queued_edit(&self, path: &str) -> Result<Option<QueuedEdit>, Error> {
        validate_path(path)?;
        queued(self.db, self.scope_id, path)
    }

    /// The base token comes from the snapshot displayed by the editor. Repeated offline saves
    /// coalesce against the same base until a write is planned. On PendingEdit, the caller keeps
    /// later edits in its protected draft storage instead of reporting that they were queued.
    pub fn enqueue(
        &mut self,
        base: &SnapshotVersion,
        path: &str,
        markdown: &[u8],
    ) -> Result<Option<String>, Error> {
        validate_path(path)?;
        validate_markdown(markdown)?;
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        if version(&tx, self.scope_id)?.as_ref() != Some(base) {
            return Err(Error::SnapshotChanged);
        }
        let existing = note(&tx, self.scope_id, path)?;
        if let Some(edit) = queued(&tx, self.scope_id, path)? {
            if edit.markdown == markdown {
                return Ok(Some(edit.operation));
            }
            let current_blob = existing.as_ref().map(|(blob, _)| blob);
            if edit.base_blob.as_ref() != current_blob {
                return Err(Error::PendingEdit);
            }
            let operation = Uuid::new_v4().to_string();
            let updated = tx.execute(
                "UPDATE sync_library_outbox SET operation = ?1, markdown = ?2
                 WHERE library_id = ?3 AND path = ?4 AND write_planned = 0",
                params![operation, markdown, self.scope_id, path],
            )?;
            if updated == 0 {
                return Err(Error::PendingEdit);
            }
            tx.commit()?;
            return Ok(Some(operation));
        }
        if existing
            .as_ref()
            .is_some_and(|(_, bytes)| bytes == markdown)
        {
            return Ok(None);
        }
        let operation = Uuid::new_v4().to_string();
        queue(
            &tx,
            self.scope_id,
            path,
            &operation,
            &base.commit,
            existing.as_ref().map(|(blob, _)| blob.as_str()),
            markdown,
        )?;
        tx.commit()?;
        Ok(Some(operation))
    }

    /// Fetch a fresh pinned inventory before planning. Enforce exact-head comparison at
    /// publication and refresh/replan after rejection or an ambiguous result.
    pub fn plan(&mut self, path: &str) -> Result<Option<(QueuedEdit, Plan)>, Error> {
        validate_path(path)?;
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let Some(edit) = queued(&tx, self.scope_id, path)? else {
            return Ok(None);
        };
        let current = version(&tx, self.scope_id)?.ok_or(Error::NoSnapshot)?;
        let remote = note(&tx, self.scope_id, path)?;
        let decision = if remote
            .as_ref()
            .is_some_and(|(_, bytes)| *bytes == edit.markdown)
        {
            Plan::AlreadyPresent
        } else if let Some(conflict) = divergence(&edit, remote.as_ref()) {
            Plan::Conflict(conflict)
        } else {
            Plan::Write {
                expected_head: current.commit,
            }
        };
        if matches!(decision, Plan::Write { .. }) {
            tx.execute(
                "UPDATE sync_library_outbox SET write_planned = 1
                 WHERE library_id = ?1 AND path = ?2",
                params![self.scope_id, path],
            )?;
        }
        tx.commit()?;
        Ok(Some((edit, decision)))
    }

    /// A transport response never clears a durable edit. The exact queued operation and
    /// intended bytes must match the pinned remote inventory currently in the database.
    pub fn acknowledge(&mut self, path: &str, operation: &str) -> Result<bool, Error> {
        validate_path(path)?;
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let scope = self.scope_id;
        let Some(edit) = queued(&tx, scope, path)? else {
            return Ok(false);
        };
        let Some((blob, bytes)) = note(&tx, scope, path)? else {
            return Ok(false);
        };
        if edit.operation != operation || edit.markdown != bytes {
            return Ok(false);
        }
        let base = version(&tx, scope)?.ok_or(Error::NoSnapshot)?;
        let protected = draft(&tx, scope, path)?;
        if protected
            .as_ref()
            .is_some_and(|draft| draft.predecessor != operation)
        {
            return Err(Error::StaleEditor);
        }
        tx.execute(
            "DELETE FROM sync_library_outbox WHERE library_id = ?1 AND path = ?2",
            params![scope, path],
        )?;
        tx.execute(
            "INSERT INTO sync_library_acknowledged (library_id, path, operation, commit_id, blob)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT (library_id, path) DO UPDATE SET
             operation = excluded.operation, commit_id = excluded.commit_id, blob = excluded.blob",
            params![scope, path, operation, base.commit, blob],
        )?;
        if let Some(draft) = protected {
            queue(
                &tx,
                scope,
                path,
                &draft.operation,
                &base.commit,
                Some(&blob),
                &draft.markdown,
            )?;
            tx.execute(
                "DELETE FROM sync_library_drafts WHERE library_id = ?1 AND path = ?2",
                params![scope, path],
            )?;
        }
        tx.commit()?;
        Ok(true)
    }
}

fn divergence(edit: &QueuedEdit, remote: Option<&(String, Vec<u8>)>) -> Option<Conflict> {
    match (edit.base_blob.as_deref(), remote) {
        (_, Some((_, bytes))) if *bytes == edit.markdown => None,
        (Some(base), Some((blob, _))) if base != blob => Some(Conflict::RemoteChanged),
        (Some(_), None) => Some(Conflict::RemoteDeleted),
        (None, Some(_)) => Some(Conflict::RemoteCreated),
        _ => None,
    }
}

fn version(db: &Connection, scope: i64) -> Result<Option<SnapshotVersion>, Error> {
    Ok(db
        .query_row(
            "SELECT head, generation FROM sync_libraries WHERE id = ?1 AND head IS NOT NULL",
            [scope],
            |row| {
                Ok(SnapshotVersion {
                    commit: row.get(0)?,
                    generation: row.get(1)?,
                })
            },
        )
        .optional()?)
}

fn note(db: &Connection, scope: i64, path: &str) -> Result<Option<(String, Vec<u8>)>, Error> {
    Ok(db
        .query_row(
            "SELECT blob, markdown FROM sync_library_notes WHERE library_id = ?1 AND path = ?2",
            params![scope, path],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?)
}

fn queued(db: &Connection, scope: i64, path: &str) -> Result<Option<QueuedEdit>, Error> {
    Ok(db
        .query_row(
            "SELECT operation, base_commit, base_blob, markdown, write_planned FROM sync_library_outbox
         WHERE library_id = ?1 AND path = ?2",
            params![scope, path],
            |row| {
                Ok(QueuedEdit {
                    operation: row.get(0)?,
                    path: path.into(),
                    base_commit: row.get(1)?,
                    base_blob: row.get(2)?,
                    markdown: row.get(3)?,
                    write_planned: row.get(4)?,
                })
            },
        )
        .optional()?)
}

fn queue(
    db: &Connection,
    scope: i64,
    path: &str,
    operation: &str,
    commit: &str,
    blob: Option<&str>,
    markdown: &[u8],
) -> Result<(), Error> {
    db.execute(
        "INSERT INTO sync_library_outbox (library_id, path, operation, base_commit, base_blob, markdown)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![scope, path, operation, commit, blob, markdown],
    )?;
    Ok(())
}

struct ProtectedDraft {
    operation: String,
    predecessor: String,
    markdown: Vec<u8>,
}

fn draft(db: &Connection, scope: i64, path: &str) -> Result<Option<ProtectedDraft>, Error> {
    Ok(db
        .query_row(
            "SELECT operation, predecessor, markdown FROM sync_library_drafts
         WHERE library_id = ?1 AND path = ?2",
            params![scope, path],
            |row| {
                Ok(ProtectedDraft {
                    operation: row.get(0)?,
                    predecessor: row.get(1)?,
                    markdown: row.get(2)?,
                })
            },
        )
        .optional()?)
}

fn protect(
    db: &Connection,
    scope: i64,
    path: &str,
    operation: &str,
    predecessor: &str,
    markdown: &[u8],
) -> Result<(), Error> {
    db.execute(
        "INSERT INTO sync_library_drafts (library_id, path, operation, predecessor, markdown)
         VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT (library_id, path) DO UPDATE SET
         operation = excluded.operation, markdown = excluded.markdown",
        params![scope, path, operation, predecessor, markdown],
    )?;
    Ok(())
}

fn validate_revision(value: &str) -> Result<(), Error> {
    if value.is_empty()
        || value
            .chars()
            .any(|ch| ch.is_control() || ch.is_whitespace())
    {
        return Err(Error::InvalidRevision);
    }
    Ok(())
}

fn validate_path(path: &str) -> Result<(), Error> {
    if !path.rsplit_once('.').is_some_and(|(_, ext)| ext.eq_ignore_ascii_case("md")) {
        return Err(Error::InvalidPath);
    }
    validate_path_components(path)
}

fn validate_path_components(path: &str) -> Result<(), Error> {
    if path.contains(['\\', ':'])
        || path.chars().any(char::is_control)
        || path.split('/').any(|part| matches!(part, "" | "." | "..") || part.eq_ignore_ascii_case(".git"))
    {
        return Err(Error::InvalidPath);
    }
    Ok(())
}

fn validate_markdown(markdown: &[u8]) -> Result<(), Error> {
    if markdown.contains(&0) || std::str::from_utf8(markdown).is_err() {
        return Err(Error::InvalidMarkdown);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const PATH: &str = "Projects/idea.md";
    const ORIGINAL: &[u8] =
        b"\xef\xbb\xbf# Title\r\n\r\n<div>raw HTML</div>\r\n![[internal link]]\r\n";
    const EDITED: &[u8] =
        b"\xef\xbb\xbf# Edited\r\n\r\n<div>raw HTML</div>\r\n![[internal link]]\r\n";

    fn open<'a>(db: &'a mut Connection, workspace: &str) -> Library<'a> {
        Library::open(
            db,
            Scope {
                workspace,
                provider: "fixture",
                repository_id: "stable-repository-id",
                branch: "main",
            },
        )
        .unwrap()
    }

    fn install(
        library: &mut Library<'_>,
        commit: &str,
        blob: &str,
        bytes: &[u8],
    ) -> SnapshotVersion {
        let before = library.snapshot_version().unwrap();
        library
            .replace_snapshot(
                before.as_ref(),
                commit,
                &[RemoteNote {
                    path: PATH,
                    blob,
                    markdown: bytes,
                }],
            )
            .unwrap();
        library.snapshot_version().unwrap().unwrap()
    }

    #[test]
    fn outbox_survives_reopen_and_ambiguous_publish_replays_without_a_write() {
        let location = tempfile::tempdir().unwrap();
        let database = location.path().join("sync.sqlite");
        let operation;
        {
            let mut db = Connection::open(&database).unwrap();
            let mut library = open(&mut db, "workspace");
            install(&mut library, "a", "blob-original", ORIGINAL);
            let (base, bytes) = library.load(PATH).unwrap();
            assert_eq!(bytes.as_deref(), Some(ORIGINAL));
            assert_eq!(library.enqueue(&base, PATH, ORIGINAL).unwrap(), None);
            let first_operation = library
                .enqueue(&base, PATH, b"first offline save")
                .unwrap()
                .unwrap();
            operation = library.enqueue(&base, PATH, EDITED).unwrap().unwrap();
            assert_ne!(first_operation, operation);
            assert!(!library.acknowledge(PATH, &first_operation).unwrap());
            assert_eq!(
                library.enqueue(&base, PATH, EDITED).unwrap(),
                Some(operation.clone())
            );
            assert!(matches!(
                library.plan(PATH).unwrap().unwrap().1,
                Plan::Write { .. }
            ));
            assert!(matches!(
                library.enqueue(&base, PATH, b"later draft"),
                Err(Error::PendingEdit)
            ));
            assert!(!library.acknowledge(PATH, &operation).unwrap());
        }
        let mut db = Connection::open(&database).unwrap();
        let mut library = open(&mut db, "workspace");
        assert_eq!(library.pending_paths().unwrap(), [PATH]);
        install(&mut library, "unrelated-commit", "blob-original", ORIGINAL);
        let (edit, decision) = library.plan(PATH).unwrap().unwrap();
        assert_eq!(edit.operation, operation);
        assert_eq!(edit.base_commit, "a");
        assert_eq!(edit.base_blob.as_deref(), Some("blob-original"));
        assert_eq!(edit.markdown, EDITED);
        let latest_base = library.snapshot_version().unwrap().unwrap();
        assert!(matches!(
            library.enqueue(&latest_base, PATH, b"later draft"),
            Err(Error::PendingEdit)
        ));
        assert_eq!(
            decision,
            Plan::Write {
                expected_head: "unrelated-commit".into()
            }
        );

        install(&mut library, "published", "blob-edited", EDITED);
        assert_eq!(library.plan(PATH).unwrap().unwrap().1, Plan::AlreadyPresent);
        assert!(!library.acknowledge(PATH, "wrong-operation").unwrap());
        assert!(library.acknowledge(PATH, &operation).unwrap());
        assert!(!library.acknowledge(PATH, &operation).unwrap());
        assert!(library.pending_paths().unwrap().is_empty());
        assert_eq!(library.load(PATH).unwrap().1.as_deref(), Some(EDITED));
    }

    #[test]
    fn changed_deleted_and_created_upstream_conflict_without_losing_the_edit() {
        let mut db = Connection::open_in_memory().unwrap();
        let mut library = open(&mut db, "workspace");
        let base = install(&mut library, "a", "blob-original", ORIGINAL);
        library.enqueue(&base, PATH, EDITED).unwrap();
        library.enqueue(&base, "new.md", b"offline create").unwrap();
        let changed = install(&mut library, "b", "blob-ai", b"edited elsewhere");
        assert_eq!(
            library.plan(PATH).unwrap().unwrap().1,
            Plan::Conflict(Conflict::RemoteChanged)
        );

        library
            .replace_snapshot(
                Some(&changed),
                "c",
                &[RemoteNote {
                    path: "new.md",
                    blob: "blob-remote",
                    markdown: b"remote create",
                }],
            )
            .unwrap();
        let (queued, decision) = library.plan(PATH).unwrap().unwrap();
        assert_eq!(decision, Plan::Conflict(Conflict::RemoteDeleted));
        assert_eq!(queued.markdown, EDITED);
        assert!(!library.acknowledge(PATH, &queued.operation).unwrap());
        assert_eq!(
            library.plan("new.md").unwrap().unwrap().1,
            Plan::Conflict(Conflict::RemoteCreated)
        );
    }

    #[test]
    fn folder_inventory_reopens_and_rolls_back_with_its_note_snapshot() {
        let mut db = Connection::open_in_memory().unwrap();
        let note = RemoteNote { path: PATH, blob: "old-blob", markdown: ORIGINAL };
        let mut library = open(&mut db, "folders");
        library.replace_cloud_snapshot(None, "first", &[note], &["Projects", "Projects/Empty"]).unwrap();
        let saved = library.snapshot_version().unwrap().unwrap();
        library.enqueue(&saved, PATH, EDITED).unwrap();
        let replacement = RemoteNote { path: "Another.md", blob: "new-blob", markdown: ORIGINAL };
        assert!(matches!(
            library.replace_cloud_snapshot(Some(&saved), "broken", &[replacement], &["New", "New/../Invalid"]),
            Err(Error::InvalidPath)
        ));
        let mut reopened = open(&mut db, "folders");
        assert_eq!(reopened.cloud_folder_paths().unwrap(), ["Projects", "Projects/Empty"]);
        assert_eq!(reopened.snapshot_version().unwrap(), Some(saved));
        assert_eq!(reopened.paths().unwrap(), [PATH]);
        assert_eq!(reopened.open_editor(PATH).unwrap().markdown.as_deref(), Some(EDITED));
        assert!(open(&mut db, "other").cloud_folder_paths().unwrap().is_empty());
    }

    #[test]
    fn failed_snapshot_and_old_fetch_do_not_replace_last_good_inventory() {
        let mut db = Connection::open_in_memory().unwrap();
        let mut library = open(&mut db, "workspace");
        let old = install(&mut library, "a", "blob-original", ORIGINAL);
        let operation = library.enqueue(&old, PATH, EDITED).unwrap().unwrap();
        let staged = RemoteNote {
            path: "other.md",
            blob: "other",
            markdown: b"new data",
        };
        let binary = RemoteNote {
            path: "binary.md",
            blob: "binary",
            markdown: b"\xff",
        };
        assert!(matches!(
            library.replace_snapshot(Some(&old), "failed", &[staged, binary]),
            Err(Error::InvalidMarkdown)
        ));
        assert_eq!(
            library.load(PATH).unwrap(),
            (old.clone(), Some(ORIGINAL.to_vec()))
        );
        assert_eq!(library.load("other.md").unwrap().1, None);
        let first = RemoteNote {
            path: PATH,
            blob: "first",
            markdown: b"first",
        };
        let duplicate = RemoteNote {
            path: PATH,
            blob: "second",
            markdown: b"second",
        };
        assert!(matches!(
            library.replace_snapshot(Some(&old), "duplicate", &[first, duplicate]),
            Err(Error::Database(_))
        ));
        assert_eq!(
            library.load(PATH).unwrap(),
            (old.clone(), Some(ORIGINAL.to_vec()))
        );
        assert_eq!(
            library.queued_edit(PATH).unwrap().unwrap().operation,
            operation
        );
        install(&mut library, "b", "blob-edited", EDITED);
        install(&mut library, "a", "blob-original", ORIGINAL);
        assert!(matches!(
            library.replace_snapshot(Some(&old), "stale", &[]),
            Err(Error::SnapshotChanged)
        ));
        assert!(matches!(
            library.enqueue(&old, "other.md", EDITED),
            Err(Error::SnapshotChanged)
        ));
        assert!(matches!(
            library.load("../other.md"),
            Err(Error::InvalidPath)
        ));
    }

    #[test]
    fn local_workspaces_keep_separate_snapshots_and_outboxes_even_for_the_same_repo() {
        let mut db = Connection::open_in_memory().unwrap();
        let source_base;
        {
            let mut source = open(&mut db, "source");
            source_base = install(&mut source, "a", "blob-original", ORIGINAL);
            source.enqueue(&source_base, PATH, EDITED).unwrap();
        }
        {
            let mut other = open(&mut db, "other");
            assert!(matches!(other.load(PATH), Err(Error::NoSnapshot)));
            let other_base = install(&mut other, "a", "blob-original", ORIGINAL);
            assert!(other.pending_paths().unwrap().is_empty());
            assert!(matches!(
                other.enqueue(&source_base, PATH, EDITED),
                Err(Error::SnapshotChanged)
            ));
            other.replace_snapshot(Some(&other_base), "b", &[]).unwrap();
        }
        let mut source = open(&mut db, "source");
        assert_eq!(source.load(PATH).unwrap().1.as_deref(), Some(ORIGINAL));
        assert_eq!(source.pending_paths().unwrap(), [PATH]);
    }
}

#[cfg(test)]
#[path = "synced_library_client_tests.rs"]
mod client_tests;
