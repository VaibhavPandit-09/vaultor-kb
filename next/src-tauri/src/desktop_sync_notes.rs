//! Durable desktop editor projection shared by configured and disposable Windows sessions.
use crate::synced_library::{Conflict, EditorNote, Error, FolderScope, Library, Scope, SnapshotVersion};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use uuid::Uuid;

pub struct Notes {
    db: PathBuf,
    workspace: String,
    pub repository: String,
    pub branch: Option<String>,
    pub folder: Option<FolderScope>,
    editor: Option<OpenNote>,
}

struct OpenNote {
    path: String,
    id: Uuid,
    editor: EditorNote,
    review: Option<(Uuid, SnapshotVersion)>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteView {
    pub path: String,
    session: Uuid,
    markdown: String,
    local: &'static str,
    conflict: Option<&'static str>,
    cached_markdown: Option<String>,
    conflict_review: Option<Uuid>,
    editable: bool,
    #[serde(flatten)]
    projection: crate::synced_markdown::Projection,
}

impl Notes {
    pub fn new(db: &Path, workspace: Uuid, repository: String) -> Result<Self, Error> {
        let workspace = workspace.to_string();
        let connection = open_cache(db)?;
        connection.execute_batch(
            "CREATE TABLE IF NOT EXISTS desktop_sync_selection (
                workspace TEXT NOT NULL, repository TEXT NOT NULL, branch TEXT NOT NULL,
                PRIMARY KEY (workspace, repository)
            );
            CREATE TABLE IF NOT EXISTS desktop_sync_folders (
                workspace TEXT NOT NULL, repository TEXT NOT NULL, branch TEXT NOT NULL,
                folder TEXT NOT NULL, PRIMARY KEY (workspace, repository, branch)
            );"
        )?;
        let branch = connection.query_row(
            "SELECT branch FROM desktop_sync_selection WHERE workspace = ?1 AND repository = ?2",
            params![workspace, repository], |row| row.get(0)
        ).optional()?;
        let folder = branch.as_deref().map(|branch| selected_folder(&connection, &workspace, &repository, branch))
            .transpose()?.flatten();
        Ok(Self { db: db.into(), workspace, repository, branch, folder, editor: None })
    }

    /// Call after an exact current-grant head check. Selecting never pulls or writes.
    pub fn select(&mut self, branch: String) -> Result<(), Error> {
        if self.branch.as_ref() == Some(&branch) {
            return Ok(());
        }
        let connection = open_cache(&self.db)?;
        let folder = selected_folder(&connection, &self.workspace, &self.repository, &branch)?;
        connection.execute(
            "INSERT INTO desktop_sync_selection VALUES (?1, ?2, ?3)
             ON CONFLICT(workspace, repository) DO UPDATE SET branch = excluded.branch",
            params![self.workspace, self.repository, branch],
        )?;
        self.branch = Some(branch);
        self.folder = folder;
        self.editor = None;
        Ok(())
    }

    pub fn select_folder(&mut self, folder: Option<FolderScope>) -> Result<(), Error> {
        let branch = self.branch.as_deref().ok_or(Error::InvalidScope)?;
        if self.folder == folder {
            return Ok(());
        }
        let connection = open_cache(&self.db)?;
        if let Some(folder) = &folder {
            connection.execute(
                "INSERT INTO desktop_sync_folders VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT(workspace, repository, branch) DO UPDATE SET folder = excluded.folder",
                params![self.workspace, self.repository, branch, folder.path()],
            )?;
        } else {
            connection.execute(
                "DELETE FROM desktop_sync_folders WHERE workspace = ?1 AND repository = ?2 AND branch = ?3",
                params![self.workspace, self.repository, branch],
            )?;
        }
        self.folder = folder;
        self.editor = None;
        Ok(())
    }

    pub fn connection(&self) -> Result<Connection, Error> {
        // Preserve the existing repository-wide cache intact. Each selected directory
        // has its own child inventory and outbox, keyed again by workspace/repo/branch.
        let path = self.folder.as_ref().map(|folder| {
            let folder_id = Sha256::digest(folder.path().as_bytes());
            self.db.with_file_name(format!("synced-library-folder-{folder_id:x}.sqlite3"))
        });
        open_cache(path.as_deref().unwrap_or(&self.db))
    }

    pub fn library<'a>(&self, db: &'a mut Connection) -> Result<Library<'a>, Error> {
        Library::open(db, Scope {
            workspace: &self.workspace, provider: "github", repository_id: &self.repository,
            branch: self.branch.as_deref().ok_or(Error::InvalidScope)?,
        })
    }

    pub fn paths(&self) -> Result<Vec<String>, Error> {
        if self.branch.is_none() {
            return Ok(Vec::new());
        }
        self.library(&mut self.connection()?)?.paths()
    }

    pub fn search(&self, query: &str) -> Result<Vec<String>, Error> {
        if self.branch.is_none() {
            return Ok(Vec::new());
        }
        self.library(&mut self.connection()?)?.search_paths(query)
    }

    pub fn open(&mut self, path: String) -> Result<(), Error> {
        if self.folder.as_ref().is_some_and(|folder| !folder.contains(&path)) {
            return Err(Error::InvalidPath);
        }
        let mut db = self.connection()?;
        let mut library = self.library(&mut db)?;
        let editor = library.open_editor(&path)?;
        if editor.markdown.is_none() {
            return Err(Error::InvalidPath);
        }
        self.editor = Some(OpenNote { path, id: Uuid::new_v4(), editor, review: None });
        Ok(())
    }

    pub fn path(&self, id: Uuid) -> Result<&str, Error> {
        self.editor.as_ref().filter(|opened| opened.id == id)
            .map(|opened| opened.path.as_str()).ok_or(Error::StaleEditor)
    }

    pub fn close(&mut self, id: Uuid) -> Result<(), Error> {
        self.path(id)?;
        self.editor = None;
        Ok(())
    }

    pub fn save_document(&mut self, id: Uuid, content: &serde_json::Value) -> Result<(), String> {
        self.path(id).map_err(|_| "Reopen the synced file.")?;
        let bytes = self.editor.as_ref().and_then(|opened| opened.editor.markdown.as_deref())
            .ok_or("Reopen the synced file.")?;
        let (base, _, editable) = display(bytes).map_err(|_| "This file cannot be read as Markdown.")?;
        if !editable {
            return Err("This editor cannot safely preserve the file's line endings.".into());
        }
        let candidate = crate::synced_markdown::patch(&base, content)?;
        self.save(id, &candidate).map_err(|_| "This file changed or could not be saved. Your editor is still open.".into())
    }

    pub fn save(&mut self, id: Uuid, text: &str) -> Result<(), Error> {
        self.path(id)?;
        let mut db = self.connection()?;
        let mut library = self.library(&mut db)?;
        let opened = self.editor.as_mut().ok_or(Error::StaleEditor)?;
        let original = opened.editor.markdown.as_deref().unwrap_or_default();
        let (normalized, crlf, editable) = display(original)?;
        if !editable || text.contains('\r') {
            return Err(Error::InvalidMarkdown);
        }
        if normalized == text {
            return Ok(());
        }
        let text = if crlf { text.replace('\n', "\r\n") } else { text.to_owned() };
        library.save_editor(&mut opened.editor, text.as_bytes())?;
        Ok(())
    }

    pub fn resolve(&mut self, id: Uuid, receipt: Uuid, keep_local: bool) -> Result<(), Error> {
        self.path(id)?;
        let mut db = self.connection()?;
        let mut library = self.library(&mut db)?;
        let opened = self.editor.as_mut().ok_or(Error::StaleEditor)?;
        let (_, version) = opened.review.as_ref().filter(|(seen, _)| *seen == receipt)
            .ok_or(Error::SnapshotChanged)?;
        library.resolve_conflict(&opened.editor, version, keep_local)?;
        Ok(())
    }

    /// Reopen the native editor token only following an intentional scoped operation.
    pub fn view(&mut self, reload: bool) -> Result<Option<NoteView>, Error> {
        let mut db = self.connection()?;
        if self.editor.is_none() {
            return Ok(None);
        }
        let mut library = self.library(&mut db)?;
        let opened = self.editor.as_mut().ok_or(Error::StaleEditor)?;
        if reload {
            opened.editor = library.open_editor(&opened.path)?;
        }
        let Some(bytes) = opened.editor.markdown.as_deref() else {
            self.editor = None;
            return Ok(None);
        };
        let (markdown, _, editable) = display(bytes)?;
        let status = library.local_status(&opened.path)?;
        let (conflict, cached_markdown) = if let Some(reason) = status.conflict {
            let (version, cached) = library.load(&opened.path)?;
            if reload || opened.review.is_none() {
                opened.review = Some((Uuid::new_v4(), version));
            }
            let reason = match reason {
                Conflict::RemoteChanged => "changed",
                Conflict::RemoteDeleted => "deleted",
                Conflict::RemoteCreated => "created",
            };
            (Some(reason), cached.map(|bytes| display(&bytes).map(|(text, _, _)| text)).transpose()?)
        } else {
            opened.review = None;
            (None, None)
        };
        Ok(Some(NoteView {
            path: opened.path.clone(), session: opened.id, projection: crate::synced_markdown::project(&markdown),
            markdown, editable, conflict, cached_markdown,
            local: if status.protected { "protectedDraft" } else if status.pending { "queued" } else { "cached" },
            conflict_review: opened.review.as_ref().map(|(receipt, _)| *receipt),
        }))
    }
}

#[cfg(windows)]
fn open_cache(path: &Path) -> Result<Connection, Error> {
    // SQLite appends journal and WAL suffixes. Resolve the existing parent
    // to a Windows verbatim path, then use the locking long-path VFS.
    let parent = std::fs::canonicalize(path.parent().ok_or(Error::InvalidPath)?)
        .map_err(|_| Error::InvalidPath)?;
    let absolute = parent.join(path.file_name().ok_or(Error::InvalidPath)?);
    Ok(Connection::open_with_flags_and_vfs(
        absolute, rusqlite::OpenFlags::default(), "win32-longpath",
    )?)
}

#[cfg(not(windows))]
fn open_cache(path: &Path) -> Result<Connection, Error> {
    Ok(Connection::open(path)?)
}

fn selected_folder(connection: &Connection, workspace: &str, repository: &str, branch: &str) -> Result<Option<FolderScope>, Error> {
    let folder: Option<String> = connection.query_row(
        "SELECT folder FROM desktop_sync_folders WHERE workspace = ?1 AND repository = ?2 AND branch = ?3",
        params![workspace, repository, branch], |row| row.get(0),
    ).optional()?;
    folder.as_deref().map(FolderScope::parse).transpose()
}

fn display(bytes: &[u8]) -> Result<(String, bool, bool), Error> {
    let raw = std::str::from_utf8(bytes).map_err(|_| Error::InvalidMarkdown)?;
    let crlf = raw.contains("\r\n");
    let normalized = raw.replace("\r\n", "\n");
    let editable = !normalized.contains('\r') && (!crlf || raw.matches('\n').count() == raw.matches("\r\n").count());
    Ok((normalized, crlf, editable))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::synced_library::{Plan, RemoteNote};

    fn snapshot(notes: &Notes, commit: &str, blob: &str, bytes: &[u8]) {
        let mut db = notes.connection().unwrap();
        let mut library = notes.library(&mut db).unwrap();
        let previous = library.snapshot_version().unwrap();
        library.replace_snapshot(previous.as_ref(), commit, &[RemoteNote {
            path: "Journal/plan.md", blob, markdown: bytes,
        }]).unwrap();
    }

    #[test]
    fn formatted_save_queues_exact_markdown_and_rejects_a_closed_editor() {
        let directory = tempfile::tempdir().unwrap();
        let db = directory.path().join("sync.sqlite");
        let workspace = Uuid::new_v4();
        let mut notes = Notes::new(&db, workspace, "R_test".into()).unwrap();
        notes.select("main".into()).unwrap();
        let original = b"---\r\nlabel: fixture\r\n---\r\n\r\n# Nested note\r\n\r\nHello **world**.\r\n";
        snapshot(&notes, "base", "blob", original);
        notes.open("Journal/plan.md".into()).unwrap();
        let view = notes.view(false).unwrap().unwrap();
        let mut content = view.projection.content.unwrap();
        content["content"][1]["content"][0]["text"] = "Welcome ".into();
        notes.save_document(view.session, &content).unwrap();
        notes.close(view.session).unwrap();
        assert!(notes.save_document(view.session, &content).is_err());
        drop(notes);

        let mut notes = Notes::new(&db, workspace, "R_test".into()).unwrap();
        notes.open("Journal/plan.md".into()).unwrap();
        let view = notes.view(false).unwrap().unwrap();
        assert_eq!(view.local, "queued");
        let (edit, plan) = notes.library(&mut notes.connection().unwrap()).unwrap()
            .plan("Journal/plan.md").unwrap().unwrap();
        assert_eq!(edit.markdown,
            b"---\r\nlabel: fixture\r\n---\r\n\r\n# Nested note\r\n\r\nWelcome **world**.\r\n");
        assert_eq!(plan, Plan::Write { expected_head: "base".into() });
    }

    #[test]
    fn desktop_editor_reopens_scoped_crlf_draft_and_resolves_only_the_reviewed_conflict() {
        let tmp = tempfile::tempdir().unwrap();
        let db = tmp.path().join("sync.sqlite");
        let workspace = Uuid::new_v4();
        let mut notes = Notes::new(&db, workspace, "R_pinned".into()).unwrap();
        notes.select("review".into()).unwrap();
        snapshot(&notes, "commit-1", "blob-1", b"\xef\xbb\xbf# Heading\r\n\r\n![[link]]\r\n");
        notes.open("Journal/plan.md".into()).unwrap();
        let original = notes.view(false).unwrap().unwrap();
        let edited = "\u{feff}# Edited\n\n![[link]]\n";
        notes.save(original.session, edited).unwrap();
        drop(notes);

        let mut notes = Notes::new(&db, workspace, "R_pinned".into()).unwrap();
        assert_eq!(notes.branch.as_deref(), Some("review"));
        notes.open("Journal/plan.md".into()).unwrap();
        let pending = notes.view(false).unwrap().unwrap();
        assert_eq!(pending.markdown, edited);
        assert_eq!(pending.local, "queued");
        assert!(notes.path(original.session).is_err());
        snapshot(&notes, "commit-2", "blob-2", b"# Remote one\r\n");
        let first = notes.view(true).unwrap().unwrap();
        assert_eq!(first.conflict, Some("changed"));
        snapshot(&notes, "commit-3", "blob-3", b"# Remote two\r\n");
        assert!(notes.resolve(first.session, first.conflict_review.unwrap(), true).is_err());
        let current = notes.view(true).unwrap().unwrap();
        notes.resolve(current.session, current.conflict_review.unwrap(), true).unwrap();

        let mut connection = notes.connection().unwrap();
        let mut library = notes.library(&mut connection).unwrap();
        let (edit, plan) = library.plan("Journal/plan.md").unwrap().unwrap();
        assert_eq!(edit.markdown, b"\xef\xbb\xbf# Edited\r\n\r\n![[link]]\r\n");
        assert_eq!(plan, Plan::Write { expected_head: "commit-3".into() });
        assert_eq!(library.load("Journal/plan.md").unwrap().1.unwrap(), b"# Remote two\r\n");
        notes.select("main".into()).unwrap();
        assert!(notes.path(current.session).is_err());
        assert!(notes.paths().unwrap().is_empty());
        let other = Notes::new(&db, Uuid::new_v4(), "R_pinned".into()).unwrap();
        assert!(other.branch.is_none());
        assert!(other.paths().unwrap().is_empty());

        notes.select("review".into()).unwrap();
        snapshot(&notes, "commit-4", "blob-4", b"# Reviewed replacement\r\n");
        notes.open("Journal/plan.md".into()).unwrap();
        let conflict = notes.view(true).unwrap().unwrap();
        notes.resolve(conflict.session, conflict.conflict_review.unwrap(), false).unwrap();
        let accepted = notes.view(true).unwrap().unwrap();
        assert_eq!(accepted.local, "cached");
        assert_eq!(accepted.markdown, "# Reviewed replacement\n");
    }

    #[test]
    fn folder_switch_fences_old_editors_and_searches_only_the_active_offline_scope() {
        let tmp = tempfile::tempdir().unwrap();
        let db = tmp.path().join("sync.sqlite");
        let workspace = Uuid::new_v4();
        let new_notes = || Notes::new(&db, workspace, "R_pinned".into()).unwrap();
        let mut notes = new_notes();
        notes.select("review".into()).unwrap();
        snapshot(&notes, "commit-1", "blob-1", b"# Root cache");
        notes.open("Journal/plan.md".into()).unwrap();
        let root = notes.view(false).unwrap().unwrap();
        notes.save(root.session, "# Root pending").unwrap();

        let folder = FolderScope::parse("Journal").unwrap();
        notes.select_folder(Some(folder.clone())).unwrap();
        assert!(notes.save(root.session, "# Wrong destination").is_err());
        assert!(notes.paths().unwrap().is_empty());
        snapshot(&notes, "commit-1", "blob-1", b"# Saved text");
        assert!(notes.open("Journal-neighbor/sibling.md".into()).is_err());
        notes.open("Journal/plan.md".into()).unwrap();
        let opened = notes.view(false).unwrap().unwrap();
        notes.save(opened.session, "# Café offline").unwrap();
        assert_eq!(notes.search("CAFÉ").unwrap(), ["Journal/plan.md"]);
        assert!(notes.search("Saved text").unwrap().is_empty());
        assert!(notes.search("Root pending").unwrap().is_empty());
        drop(notes);

        let mut notes = new_notes();
        assert_eq!(notes.folder, Some(folder.clone()));
        assert_eq!(notes.search("offline").unwrap(), ["Journal/plan.md"]);
        notes.select("main".into()).unwrap();
        assert!(notes.folder.is_none());
        assert!(notes.paths().unwrap().is_empty());
        notes.select("review".into()).unwrap();
        assert_eq!(notes.folder, Some(folder.clone()));
        notes.select_folder(None).unwrap();
        assert_eq!(notes.search("root pending").unwrap(), ["Journal/plan.md"]);
        assert!(notes.search("café").unwrap().is_empty());
        notes.select_folder(Some(folder)).unwrap();
        assert_eq!(notes.search("café").unwrap(), ["Journal/plan.md"]);
    }

    #[test]
    fn desktop_editor_makes_mixed_line_endings_read_only() {
        assert!(!display(b"first\r\nsecond\n").unwrap().2);
        assert!(!display(b"first\rsecond").unwrap().2);
        assert!(display(b"first\r\nsecond\r\n").unwrap().2);
    }
}
