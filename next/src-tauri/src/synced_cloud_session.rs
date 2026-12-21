//! Shared desktop and Android projection of a scoped cloud library.
use crate::synced_cloud_cache::{self, FolderTransport};
use crate::synced_cloud_folders::LibraryLocation;
use crate::synced_library::{Conflict, EditorNote};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use uuid::Uuid;

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase")]
pub enum Request {
    Status,
    BeginFixtureSignIn,
    FixtureReturn {
        state: Uuid,
        outcome: FixtureOutcome,
    },
    WorkOffline,
    FixtureExpireSession,
    FixturePartialRefresh,
    OpenLibrary,
    Refresh,
    Search {
        query: String,
    },
    Open {
        path: String,
    },
    Save {
        editor: Uuid,
        markdown: String,
    },
    SaveDocument { editor: Uuid, content: serde_json::Value },
    CloseFile,
}

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "camelCase")]
pub enum FixtureOutcome {
    Approved,
    Cancelled,
    DifferentAccount,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileView {
    editor: Uuid,
    path: String,
    markdown: String,
    editable: bool,
    content: Option<serde_json::Value>,
    read_only_reason: Option<String>,
    pending: bool,
    protected: bool,
    conflict: Option<&'static str>,
    online_markdown: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    location: String,
    opened: bool,
    has_saved_files: bool,
    paths: Vec<String>,
    folders: Vec<String>,
    matches: Option<Vec<String>>,
    file: Option<FileView>,
}

pub struct Session<T> {
    db: PathBuf,
    workspace: String,
    root: LibraryLocation,
    transport: Option<T>,
    opened: bool,
    editor: Option<(Uuid, String, EditorNote)>,
}

impl<T: FolderTransport> Session<T> {
    pub fn new(db: PathBuf, workspace: String, root: LibraryLocation, transport: T) -> Self {
        Self {
            db,
            workspace,
            root,
            transport: Some(transport),
            opened: false,
            editor: None,
        }
    }

    /// Reopen the local cache from a previously verified native account binding.
    pub fn offline(db: PathBuf, workspace: String, root: LibraryLocation) -> Self {
        Self { db, workspace, root, transport: None, opened: false, editor: None }
    }

    pub fn location(&self) -> &LibraryLocation {
        &self.root
    }

    pub fn has_transport(&self) -> bool {
        self.transport.is_some()
    }

    pub fn reconnect(&mut self, location: &LibraryLocation, transport: T) -> Result<(), &'static str> {
        if self.root.scope() != location.scope() {
            return Err("This account does not match the saved library.");
        }
        self.transport = Some(transport);
        Ok(())
    }

    pub fn needs_provider(&self, request: &Request) -> Result<bool, &'static str> {
        match request {
            Request::Refresh => Ok(self.opened && self.editor.is_none()),
            Request::OpenLibrary => {
                let mut db = Connection::open(&self.db).map_err(|_| "The offline library is unavailable.")?;
                let library = synced_cloud_cache::open_local(&mut db, &self.workspace, &self.root)
                    .map_err(cache_error)?;
                Ok(library.snapshot_version().map_err(local_error)?.is_none())
            }
            _ => Ok(false),
        }
    }

    /// The transport owns a short-lived access credential and is dropped after
    /// this explicit network operation, including when refresh fails.
    pub fn execute_with_provider(
        &mut self,
        request: Request,
        location: &LibraryLocation,
        transport: T,
    ) -> Result<View, &'static str> {
        self.reconnect(location, transport)?;
        let result = self.execute(request, true);
        self.transport = None;
        result
    }

    pub fn execute(&mut self, request: Request, online: bool) -> Result<View, &'static str> {
        let mut db =
            Connection::open(&self.db).map_err(|_| "The offline library is unavailable.")?;
        db.busy_timeout(std::time::Duration::from_millis(1500))
            .map_err(|_| "The offline library is unavailable.")?;
        let mut matches = None;
        match request {
            Request::Status => {}
            Request::BeginFixtureSignIn | Request::FixtureReturn { .. } | Request::WorkOffline | Request::FixtureExpireSession | Request::FixturePartialRefresh => {
                return Err("Connection actions require the test account driver.");
            }
            Request::OpenLibrary => {
                let cached = synced_cloud_cache::open_local(&mut db, &self.workspace, &self.root)
                    .and_then(|library| Ok(library.snapshot_version()?.is_some()))
                    .map_err(cache_error)?;
                if !cached {
                    if !online {
                        return Err("Connect before downloading this library for offline use.");
                    }
                    self.refresh(&mut db)?;
                }
                self.opened = true;
            }
            request => {
                if !self.opened {
                    return Err("Open the library first.");
                }
                if matches!(request, Request::Refresh) {
                    if !online {
                        return Err("Reconnect to refresh files. Saved files and local edits are still available.");
                    }
                    self.refresh(&mut db)?;
                } else {
                    let mut library =
                        synced_cloud_cache::open_local(&mut db, &self.workspace, &self.root)
                            .map_err(cache_error)?;
                    match request {
                        Request::Search { query } => {
                            matches = if query.trim().is_empty() {
                                None
                            } else {
                                Some(library.search_paths(&query).map_err(local_error)?)
                            }
                        }
                        Request::Open { path } => {
                            let note = library.open_editor(&path).map_err(local_error)?;
                            if note.markdown.is_none() {
                                return Err("The file is unavailable offline.");
                            }
                            self.editor = Some((Uuid::new_v4(), path, note));
                        }
                        Request::Save { editor, markdown } => {
                            let (_, _, note) = self
                                .editor
                                .as_mut()
                                .filter(|(id, _, _)| *id == editor)
                                .ok_or("The open file changed. Reopen it before saving.")?;
                            let bytes = note
                                .markdown
                                .as_deref()
                                .ok_or("The file is no longer available.")?;
                            let (original, crlf, editable) = display(bytes)?;
                            if !editable || markdown.contains('\r') {
                                return Err(
                                    "This file’s mixed line endings make it read-only here.",
                                );
                            }
                            if original != markdown {
                                let source = if crlf {
                                    markdown.replace('\n', "\r\n")
                                } else {
                                    markdown
                                };
                                library
                                    .save_editor(note, source.as_bytes())
                                    .map_err(local_error)?;
                            }
                        }
                        Request::SaveDocument { editor, content } => {
                            let (_, _, note) = self.editor.as_mut().filter(|(id, _, _)| *id == editor)
                                .ok_or("The open file changed. Reopen it before saving.")?;
                            let original = std::str::from_utf8(note.markdown.as_deref()
                                .ok_or("The file is no longer available.")?).map_err(|_| "The file is not UTF-8 Markdown.")?;
                            let edited = crate::synced_markdown::patch(original, &content)
                                .map_err(|_| "This edit cannot be saved as Markdown without changing its meaning.")?;
                            if original != edited {
                                library.save_editor(note, edited.as_bytes()).map_err(local_error)?;
                            }
                        }
                        Request::CloseFile => self.editor = None,
                        _ => unreachable!(),
                    }
                }
            }
        }
        let mut library = synced_cloud_cache::open_local(&mut db, &self.workspace, &self.root)
            .map_err(cache_error)?;
        let paths = if self.opened {
            library.paths().map_err(local_error)?
        } else {
            Vec::new()
        };
        let folders = if self.opened {
            library.cloud_folder_paths().map_err(local_error)?
        } else {
            Vec::new()
        };
        let file = if let Some((id, path, note)) = &self.editor {
            let bytes = note.markdown.as_deref().ok_or("The file is unavailable offline.")?;
            let (markdown, _, editable) = display(bytes)?;
            let status = library.local_status(path).map_err(local_error)?;
            let online_markdown = if status.conflict.is_some() {
                library
                    .load(path)
                    .map_err(local_error)?
                    .1
                    .map(|bytes| display(&bytes).map(|(text, _, _)| text))
                    .transpose()?
            } else {
                None
            };
            let source = std::str::from_utf8(bytes).map_err(|_| "The file is not UTF-8 Markdown.")?;
            let projection = crate::synced_markdown::project(source);
            Some(FileView {
                editor: *id,
                path: path.clone(),
                markdown,
                editable,
                content: projection.content,
                read_only_reason: projection.read_only_reason,
                pending: status.pending,
                protected: status.protected,
                conflict: status.conflict.map(|reason| match reason {
                    Conflict::RemoteChanged => "The online file changed.",
                    Conflict::RemoteDeleted => "The online file was deleted.",
                    Conflict::RemoteCreated => "A file appeared online at this path.",
                }),
                online_markdown,
            })
        } else {
            None
        };
        Ok(View {
            location: self.root.name.clone(),
            opened: self.opened,
            has_saved_files: library.snapshot_version().map_err(local_error)?.is_some(),
            paths,
            folders,
            matches,
            file,
        })
    }

    fn refresh(&mut self, db: &mut Connection) -> Result<(), &'static str> {
        if self.editor.is_some() {
            return Err("Close the file before refreshing to keep its editing session intact.");
        }
        let transport = self.transport.as_mut()
            .ok_or("Connect before refreshing the online library.")?;
        synced_cloud_cache::refresh(db, &self.workspace, &self.root, transport).map_err(cache_error)
    }
}

fn display(bytes: &[u8]) -> Result<(String, bool, bool), &'static str> {
    let source = std::str::from_utf8(bytes).map_err(|_| "The file is not UTF-8 Markdown.")?;
    let crlf = source.contains("\r\n");
    let normalized = source.replace("\r\n", "\n");
    let editable = !normalized.contains('\r')
        && (!crlf || source.matches('\n').count() == source.matches("\r\n").count());
    Ok((normalized, crlf, editable))
}

fn cache_error(error: synced_cloud_cache::CacheError) -> &'static str {
    match error {
        synced_cloud_cache::CacheError::Provider(crate::synced_cloud_folders::FolderError::ReconnectRequired) =>
            "Reconnect to refresh files. Saved files and local edits are still available.",
        _ => "Could not refresh the online library. Saved files and local edits are still available.",
    }
}
fn local_error(_: crate::synced_library::Error) -> &'static str {
    "The offline operation could not be completed. Your existing files and edits remain on this device."
}
