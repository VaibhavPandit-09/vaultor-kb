//! Refresh a cloud folder into the same device-local library used by other providers.
use crate::synced_cloud_folders::{
    FolderEntry, FolderError, LibraryLocation, StorageProvider, list_complete_folder,
};
use crate::synced_library::{Error as LocalError, Library, RemoteNote, Scope};
use rusqlite::Connection;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use url::Url;

const MAX_DIRECTORIES: usize = 128;
const MAX_FILES: usize = 512;
const MAX_DEPTH: usize = 16;
const MAX_NOTE_BYTES: usize = 128 * 1024;
const MAX_LIBRARY_BYTES: usize = 16 * 1024 * 1024;

pub struct PinnedMarkdown {
    pub parent: LibraryLocation,
    pub file_id: String,
    pub revision: String,
    pub bytes: Vec<u8>,
}

/// The native adapter owns transport, credentials and the guarantee that the
/// returned bytes come from the reported immutable file revision.
pub trait FolderTransport {
    fn list(&mut self, url: &Url) -> Result<Value, FolderError>;

    fn read_markdown(
        &mut self,
        parent: &LibraryLocation,
        file: &FolderEntry,
        byte_limit: usize,
    ) -> Result<PinnedMarkdown, FolderError>;
}

#[derive(Debug)]
pub enum CacheError {
    Provider(FolderError),
    Local(LocalError),
    ContentsChanged,
    Limit,
}

impl From<LocalError> for CacheError {
    fn from(error: LocalError) -> Self {
        Self::Local(error)
    }
}

pub fn open_local<'db>(
    db: &'db mut Connection,
    workspace: &str,
    root: &LibraryLocation,
) -> Result<Library<'db>, CacheError> {
    let scope = root.scope();
    let provider = match scope.provider {
        StorageProvider::GoogleDrive => "googleDrive",
        StorageProvider::OneDrive => "oneDrive",
        StorageProvider::Github => {
            return Err(CacheError::Provider(FolderError::UnsupportedProvider));
        }
    };
    // A JSON tuple preserves boundaries even if the provider ID syntax evolves.
    let drive = serde_json::json!([scope.account_id, scope.drive_id]).to_string();
    Ok(Library::open(
        db,
        Scope {
            workspace,
            provider,
            repository_id: &drive,
            branch: scope.folder_id,
        },
    )?)
}

#[derive(Debug, Eq, PartialEq)]
struct File {
    parent: LibraryLocation,
    path: String,
    entry: FolderEntry,
}

fn inventory(
    root: &LibraryLocation,
    transport: &mut impl FolderTransport,
) -> Result<Vec<File>, CacheError> {
    let mut files = Vec::new();
    let mut directories = vec![(root.clone(), String::new(), 0)];
    let mut ids = HashSet::from([root.folder_id.clone()]);
    let mut visited_directories = 0;

    while let Some((parent, prefix, depth)) = directories.pop() {
        visited_directories += 1;
        let entries = list_complete_folder(&parent, |url| transport.list(url))
            .map_err(CacheError::Provider)?;
        for entry in entries {
            if !ids.insert(entry.id.clone()) {
                return Err(CacheError::ContentsChanged);
            }
            let path = format!("{prefix}{}", entry.name);
            if entry.folder {
                if depth + 1 >= MAX_DEPTH
                    || visited_directories + directories.len() >= MAX_DIRECTORIES
                {
                    return Err(CacheError::Limit);
                }
                directories.push((
                    LibraryLocation {
                        folder_id: entry.id,
                        name: entry.name,
                        ..parent.clone()
                    },
                    format!("{path}/"),
                    depth + 1,
                ));
            } else {
                if files.len() == MAX_FILES {
                    return Err(CacheError::Limit);
                }
                files.push(File {
                    parent: parent.clone(),
                    path,
                    entry,
                });
            }
        }
    }
    files.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(files)
}

/// Stage a complete inventory, check the listed revisions again, and only then
/// replace cached notes under the captured local generation. The manifest
/// digest identifies this local snapshot and is never sent as a write precondition.
pub fn refresh(
    db: &mut Connection,
    workspace: &str,
    root: &LibraryLocation,
    transport: &mut impl FolderTransport,
) -> Result<(), CacheError> {
    let mut library = open_local(db, workspace, root)?;
    let previous = library.snapshot_version()?;
    let inventory_before = inventory(root, transport)?;
    let mut downloaded = Vec::with_capacity(inventory_before.len());
    let mut total_bytes = 0;
    for file in &inventory_before {
        let reply = transport
            .read_markdown(&file.parent, &file.entry, MAX_NOTE_BYTES)
            .map_err(CacheError::Provider)?;
        if reply.parent.scope() != file.parent.scope()
            || reply.file_id != file.entry.id
            || Some(reply.revision.as_str()) != file.entry.revision.as_deref()
        {
            return Err(CacheError::ContentsChanged);
        }
        total_bytes += reply.bytes.len();
        if reply.bytes.len() > MAX_NOTE_BYTES || total_bytes > MAX_LIBRARY_BYTES {
            return Err(CacheError::Limit);
        }
        let identity = serde_json::json!([
            &reply.file_id,
            &reply.revision,
            format!("{:x}", Sha256::digest(&reply.bytes))
        ]);
        downloaded.push((
            format!("{:x}", Sha256::digest(identity.to_string())),
            reply.bytes,
        ));
    }
    if inventory(root, transport)? != inventory_before {
        return Err(CacheError::ContentsChanged);
    }
    let notes: Vec<_> = inventory_before
        .iter()
        .zip(&downloaded)
        .map(|(file, (blob, markdown))| RemoteNote {
            path: &file.path,
            blob,
            markdown,
        })
        .collect();
    let manifest: Vec<_> = notes.iter().map(|note| (note.path, note.blob)).collect();
    let revision = format!(
        "{:x}",
        Sha256::digest(serde_json::json!(manifest).to_string())
    );
    library.replace_snapshot(previous.as_ref(), &revision, &notes)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    struct FixtureCloud {
        provider: StorageProvider,
        reads: usize,
        change_on_recheck: bool,
        markdown: &'static [u8],
    }

    impl FolderTransport for FixtureCloud {
        fn list(&mut self, url: &Url) -> Result<Value, FolderError> {
            self.reads += 1;
            let revision = if self.change_on_recheck && self.reads > 2 {
                "second"
            } else {
                "first"
            };
            match self.provider {
                StorageProvider::GoogleDrive => {
                    assert_eq!(url.host_str(), Some("www.googleapis.com"));
                    let query = url.query_pairs().find(|(key, _)| key == "q").unwrap().1;
                    if query.starts_with("'root'") {
                        return Ok(json!({"files":[
                            {"id":"journal","name":"Journal","parents":["root"],"mimeType":"application/vnd.google-apps.folder"}
                        ]}));
                    }
                    assert!(query.starts_with("'journal'"));
                    Ok(
                        json!({"files":[{"id":"page","name":"Page.md","parents":["journal"],
                        "mimeType":"text/markdown","headRevisionId": revision}]}),
                    )
                }
                StorageProvider::OneDrive => {
                    assert_eq!(url.host_str(), Some("graph.microsoft.com"));
                    if url.path() == "/v1.0/drives/drive/items/root/children" {
                        return Ok(json!({"value":[{"id":"journal","name":"Journal",
                            "parentReference":{"id":"root","driveId":"drive"},"folder":{}}]}));
                    }
                    assert_eq!(url.path(), "/v1.0/drives/drive/items/journal/children");
                    Ok(json!({"value":[{"id":"page","name":"Page.md",
                        "parentReference":{"id":"journal","driveId":"drive"},"file":{},"eTag":revision}]}))
                }
                StorageProvider::Github => unreachable!(),
            }
        }

        fn read_markdown(
            &mut self,
            parent: &LibraryLocation,
            file: &FolderEntry,
            limit: usize,
        ) -> Result<PinnedMarkdown, FolderError> {
            assert_eq!(file.id, "page");
            assert!(self.markdown.len() <= limit);
            Ok(PinnedMarkdown {
                parent: parent.clone(),
                file_id: file.id.clone(),
                revision: file.revision.clone().unwrap(),
                bytes: self.markdown.to_vec(),
            })
        }
    }

    #[test]
    fn scoped_cache_preserves_offline_edits_when_folder_changes_during_refresh() {
        for provider in [StorageProvider::GoogleDrive, StorageProvider::OneDrive] {
            let fixture = tempfile::tempdir().unwrap();
            let database = fixture.path().join("library.sqlite");
            let mut db = Connection::open(&database).unwrap();
            let root = LibraryLocation {
                provider,
                account_id: "account".into(),
                drive_id: "drive".into(),
                folder_id: "root".into(),
                name: "Notes".into(),
            };
            let mut first = FixtureCloud {
                provider,
                reads: 0,
                change_on_recheck: false,
                markdown: b"# Original\n[[raw]]\n",
            };
            refresh(&mut db, "local", &root, &mut first).unwrap();
            let mut offline = open_local(&mut db, "local", &root).unwrap();
            let mut note = offline.open_editor("Journal/Page.md").unwrap();
            assert_eq!(
                note.markdown.as_deref(),
                Some(b"# Original\n[[raw]]\n".as_slice())
            );
            offline
                .save_editor(&mut note, b"# Local edit\n[[raw]]\n")
                .unwrap();
            assert_eq!(
                offline.search_paths("Local edit").unwrap(),
                vec!["Journal/Page.md"]
            );
            drop(db);
            let mut db = Connection::open(&database).unwrap();
            let mut changed = FixtureCloud {
                provider,
                reads: 0,
                change_on_recheck: true,
                markdown: b"# Unconfirmed bytes\n",
            };
            assert!(matches!(
                refresh(&mut db, "local", &root, &mut changed),
                Err(CacheError::ContentsChanged)
            ));
            let renamed_root = LibraryLocation {
                name: "Renamed".into(),
                ..root.clone()
            };
            let mut restored = open_local(&mut db, "local", &renamed_root).unwrap();
            assert_eq!(
                restored
                    .open_editor("Journal/Page.md")
                    .unwrap()
                    .markdown
                    .as_deref(),
                Some(b"# Local edit\n[[raw]]\n".as_slice())
            );
            assert_eq!(
                restored.load("Journal/Page.md").unwrap().1.as_deref(),
                Some(b"# Original\n[[raw]]\n".as_slice())
            );
            assert!(
                open_local(&mut db, "other workspace", &root)
                    .unwrap()
                    .paths()
                    .unwrap()
                    .is_empty()
            );
        }
    }
}
