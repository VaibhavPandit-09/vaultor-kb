//! Android Library sessions and durable selection for the shared scoped Markdown store.
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use std::path::Path;
use uuid::Uuid;
use vaultor_next::synced_library::{
    Conflict, EditorNote, Library, Provider, Scope, SyncError, SyncStatus,
};

const CACHE_ERROR: &str =
    "The Synced Library cache is unavailable. Your saved edits remain on this device.";
const STALE_EDITOR: &str = "The editor session changed. Reopen the note to continue.";
const MAX_MARKDOWN: usize = 128 * 1024;

pub(super) struct Cache {
    db: Connection,
    workspace: String,
    repository: String,
}

impl Cache {
    pub fn open(path: &Path, workspace: Uuid, repository: String) -> Result<Self, &'static str> {
        let db = Connection::open(path).map_err(|_| CACHE_ERROR)?;
        db.execute_batch(
            "CREATE TABLE IF NOT EXISTS android_synced_branch_selection (
                workspace TEXT NOT NULL, repository_id TEXT NOT NULL, branch TEXT NOT NULL,
                PRIMARY KEY (workspace, repository_id)
            );",
        )
        .map_err(|_| CACHE_ERROR)?;
        Ok(Self {
            db,
            workspace: workspace.to_string(),
            repository,
        })
    }

    pub fn selected(&self) -> Result<Option<String>, &'static str> {
        self.db.query_row(
            "SELECT branch FROM android_synced_branch_selection WHERE workspace = ?1 AND repository_id = ?2",
            params![self.workspace, self.repository],
            |row| row.get(0),
        ).optional().map_err(|_| CACHE_ERROR)
    }

    pub fn select(&mut self, branch: &str) -> Result<(), &'static str> {
        self.db
            .execute(
                "INSERT INTO android_synced_branch_selection VALUES (?1, ?2, ?3)
             ON CONFLICT(workspace, repository_id) DO UPDATE SET branch = excluded.branch",
                params![self.workspace, self.repository, branch],
            )
            .map_err(|_| CACHE_ERROR)?;
        Ok(())
    }

    fn library(&mut self, branch: &str) -> Result<Library<'_>, &'static str> {
        Library::open(
            &mut self.db,
            Scope {
                workspace: &self.workspace,
                provider: "github",
                repository_id: &self.repository,
                branch,
            },
        )
        .map_err(|_| CACHE_ERROR)
    }

    pub fn update<P: Provider>(
        &mut self,
        branch: &str,
        provider: &mut P,
        sync_path: Option<&str>,
    ) -> Result<SyncStatus, UpdateError<P::Error>> {
        let mut library = self.library(branch).map_err(UpdateError::Cache)?;
        match sync_path {
            Some(path) => library.sync_once(provider, path),
            None => library.pull(provider).map(|()| SyncStatus::Idle),
        }
        .map_err(UpdateError::Sync)
    }
}

pub(super) enum UpdateError<E> {
    Cache(&'static str),
    Sync(SyncError<E>),
}

#[derive(Default)]
pub(super) struct Browser {
    editor: Option<Opened>,
}

struct Opened {
    id: Uuid,
    branch: String,
    path: String,
    note: EditorNote,
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub(super) struct LibraryView {
    paths: Vec<String>,
    pending_paths: Vec<String>,
    has_snapshot: bool,
    note: Option<NoteView>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct NoteView {
    editor: Uuid,
    path: String,
    markdown: String,
    pending: bool,
    protected: bool,
    conflict: Option<&'static str>,
    remote_markdown: Option<String>,
}

impl Browser {
    pub fn close(&mut self) {
        self.editor = None;
    }

    pub fn open(
        &mut self,
        cache: &mut Cache,
        branch: &str,
        path: String,
    ) -> Result<(), &'static str> {
        let note = cache
            .library(branch)?
            .open_editor(&path)
            .map_err(|_| CACHE_ERROR)?;
        if note.markdown.is_none() {
            return Err("This note is no longer in the saved branch.");
        }
        self.editor = Some(Opened {
            id: Uuid::new_v4(),
            branch: branch.to_owned(),
            path,
            note,
        });
        Ok(())
    }

    pub fn path(&self, branch: &str, editor: Uuid) -> Result<&str, &'static str> {
        self.editor
            .as_ref()
            .filter(|opened| opened.id == editor && opened.branch == branch)
            .map(|opened| opened.path.as_str())
            .ok_or(STALE_EDITOR)
    }

    pub fn save(
        &mut self,
        cache: &mut Cache,
        branch: &str,
        editor: Uuid,
        markdown: &str,
    ) -> Result<(), &'static str> {
        if markdown.len() > MAX_MARKDOWN || markdown.contains('\0') {
            return Err("This editor supports UTF-8 Markdown up to 128 KiB.");
        }
        let opened = self
            .editor
            .as_mut()
            .filter(|opened| opened.id == editor && opened.branch == branch)
            .ok_or(STALE_EDITOR)?;
        cache
            .library(branch)?
            .save_editor(&mut opened.note, markdown.as_bytes())
            .map_err(|error| match error {
                vaultor_next::synced_library::Error::StaleEditor => STALE_EDITOR,
                _ => CACHE_ERROR,
            })?;
        Ok(())
    }

    pub fn reload(&mut self, cache: &mut Cache, branch: &str) -> Result<(), &'static str> {
        if let Some(opened) = self
            .editor
            .as_mut()
            .filter(|opened| opened.branch == branch)
        {
            let note = cache
                .library(branch)?
                .open_editor(&opened.path)
                .map_err(|_| CACHE_ERROR)?;
            if note.markdown.is_some() {
                opened.note = note;
            } else {
                self.close();
            }
        }
        Ok(())
    }

    pub fn view(
        &self,
        cache: &mut Cache,
        branch: Option<&str>,
    ) -> Result<LibraryView, &'static str> {
        let Some(branch) = branch else {
            return Ok(LibraryView::default());
        };
        let mut library = cache.library(branch)?;
        let paths = library.editable_paths().map_err(|_| CACHE_ERROR)?;
        let pending_paths = library.pending_paths().map_err(|_| CACHE_ERROR)?;
        let has_snapshot = library
            .snapshot_version()
            .map_err(|_| CACHE_ERROR)?
            .is_some();
        let note = self
            .editor
            .as_ref()
            .filter(|opened| opened.branch == branch)
            .map(|opened| -> Result<NoteView, &'static str> {
                let markdown = opened.note.markdown.as_deref().ok_or(STALE_EDITOR)?;
                let status = library
                    .local_status(&opened.path)
                    .map_err(|_| CACHE_ERROR)?;
                let conflict = status.conflict.map(|reason| match reason {
                    Conflict::RemoteChanged => "Remote note changed",
                    Conflict::RemoteDeleted => "Remote note removed",
                    Conflict::RemoteCreated => "Remote note was created",
                });
                let remote_markdown = if conflict.is_some() {
                    library
                        .load(&opened.path)
                        .map_err(|_| CACHE_ERROR)?
                        .1
                        .map(|bytes| String::from_utf8(bytes).map_err(|_| CACHE_ERROR))
                        .transpose()?
                } else {
                    None
                };
                Ok(NoteView {
                    editor: opened.id,
                    path: opened.path.clone(),
                    markdown: std::str::from_utf8(markdown)
                        .map_err(|_| CACHE_ERROR)?
                        .to_owned(),
                    pending: status.pending,
                    protected: status.protected,
                    conflict,
                    remote_markdown,
                })
            })
            .transpose()?;
        Ok(LibraryView {
            paths,
            pending_paths,
            has_snapshot,
            note,
        })
    }
}
