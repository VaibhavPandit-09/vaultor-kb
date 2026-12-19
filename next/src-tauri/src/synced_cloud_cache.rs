//! Refresh a cloud folder into the same device-local library used by other providers.
use crate::synced_cloud_folders::{
    list_complete_folder, FolderEntry, FolderError, LibraryLocation, StorageProvider,
};
use crate::synced_library::{
    Error as LocalError, Library, Plan, Publish, RemoteNote, Scope, SyncStatus,
};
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

/// Implement only for a provider that can enforce the file's expected revision
/// and parent scope atomically at publication. No ordinary provider enables
/// this contract until its actual content endpoint passes that check.
pub trait ConditionalFolderTransport: FolderTransport {
    fn compare_and_replace(
        &mut self,
        parent: &LibraryLocation,
        file: &FolderEntry,
        markdown: &[u8],
    ) -> Result<Publish, FolderError>;
}

#[derive(Debug)]
pub enum CacheError {
    Provider(FolderError),
    Local(LocalError),
    ContentsChanged,
    ExistingFileRequired,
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

#[derive(PartialEq)]
struct Inventory {
    files: Vec<File>,
    folders: Vec<(String, String)>,
}

fn inventory(
    root: &LibraryLocation,
    transport: &mut impl FolderTransport,
) -> Result<Inventory, CacheError> {
    let mut files = Vec::new();
    let mut folders = Vec::new();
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
                folders.push((path.clone(), entry.id.clone()));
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
    folders.sort();
    Ok(Inventory { files, folders })
}

// Keep the immutable file and parent binding distinct from the revision digest
// so replay can reject a different item with identical bytes at the same path.
fn file_identity(file: &File) -> String {
    format!(
        "{:x}",
        Sha256::digest(serde_json::json!([file.parent.folder_id, file.entry.id]).to_string())
    )
}

fn matches_base(edit: &crate::synced_library::QueuedEdit, file: &File) -> bool {
    edit.base_blob
        .as_deref()
        .and_then(|blob| blob.split_once(':'))
        .is_some_and(|(identity, _)| identity == file_identity(file))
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
    replace_cache(&mut library, root, transport)?;
    Ok(())
}

fn replace_cache(
    library: &mut Library<'_>,
    root: &LibraryLocation,
    transport: &mut impl FolderTransport,
) -> Result<(String, Vec<File>), CacheError> {
    let previous = library.snapshot_version()?;
    let inventory_before = inventory(root, transport)?;
    let mut downloaded = Vec::with_capacity(inventory_before.files.len());
    let mut total_bytes = 0;
    for file in &inventory_before.files {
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
            format!(
                "{}:{:x}",
                file_identity(file),
                Sha256::digest(identity.to_string())
            ),
            reply.bytes,
        ));
    }
    if inventory(root, transport)? != inventory_before {
        return Err(CacheError::ContentsChanged);
    }
    let notes: Vec<_> = inventory_before.files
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
        Sha256::digest(serde_json::json!([manifest, inventory_before.folders]).to_string())
    );
    let folder_paths: Vec<_> = inventory_before.folders.iter().map(|(path, _)| path.as_str()).collect();
    library.replace_cloud_snapshot(previous.as_ref(), &revision, &notes, &folder_paths)?;
    Ok((revision, inventory_before.files))
}

/// Make one explicitly requested conditional update of an existing note.
/// A rejection or interrupted response leaves the operation waiting for the
/// next refresh. A successful response alone never clears the outbox.
pub fn sync_existing(
    db: &mut Connection,
    workspace: &str,
    root: &LibraryLocation,
    transport: &mut impl ConditionalFolderTransport,
    path: &str,
) -> Result<SyncStatus, CacheError> {
    let mut library = open_local(db, workspace, root)?;
    let (revision, files) = replace_cache(&mut library, root, transport)?;
    let file = files.iter().find(|file| file.path == path);
    let Some(queued) = library.queued_edit(path)? else {
        return Ok(SyncStatus::Idle);
    };
    if queued.base_blob.is_none() {
        return Err(CacheError::ExistingFileRequired);
    }
    if file.is_some_and(|file| !matches_base(&queued, file)) {
        return Ok(SyncStatus::Conflict(
            crate::synced_library::Conflict::RemoteChanged,
        ));
    }
    let Some((edit, plan)) = library.plan(path)? else {
        return Ok(SyncStatus::Idle);
    };
    match plan {
        Plan::Conflict(reason) => return Ok(SyncStatus::Conflict(reason)),
        Plan::AlreadyPresent => {}
        Plan::Write { expected_head } => {
            if expected_head != revision {
                return Ok(SyncStatus::RefreshRequired);
            }
            let file = file.ok_or(CacheError::ExistingFileRequired)?;
            if edit.markdown.len() > MAX_NOTE_BYTES {
                return Err(CacheError::Limit);
            }
            let reply = transport
                .compare_and_replace(&file.parent, &file.entry, &edit.markdown)
                .map_err(CacheError::Provider)?;
            if reply != Publish::Applied {
                return Ok(SyncStatus::RefreshRequired);
            }
            let (_, verified) = replace_cache(&mut library, root, transport)?;
            match verified.iter().find(|file| file.path == path) {
                Some(published) if matches_base(&edit, published) => {}
                Some(_) => {
                    return Ok(SyncStatus::Conflict(
                        crate::synced_library::Conflict::RemoteChanged,
                    ))
                }
                None => {
                    return Ok(SyncStatus::Conflict(
                        crate::synced_library::Conflict::RemoteDeleted,
                    ))
                }
            }
        }
    }
    if library.acknowledge(path, &edit.operation)? {
        Ok(SyncStatus::Confirmed)
    } else {
        Ok(SyncStatus::RefreshRequired)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    struct FixtureNote {
        name: &'static str,
        markdown: Vec<u8>,
        revision: u64,
    }

    #[derive(Clone, Copy, PartialEq, Eq)]
    enum WriteBoundary {
        BeforeSession,
        AfterSession,
        AfterStaging,
        BeforePublication,
    }

    struct FixtureCloud {
        provider: StorageProvider,
        reads: usize,
        change_on_recheck: bool,
        notes: std::collections::BTreeMap<&'static str, FixtureNote>,
        writes: usize,
        competing_write: Option<WriteBoundary>,
        lose_next_reply: bool,
    }

    impl FolderTransport for FixtureCloud {
        fn list(&mut self, url: &Url) -> Result<Value, FolderError> {
            self.reads += 1;
            let revision = |note: &FixtureNote| {
                if self.change_on_recheck && self.reads > 2 {
                    "changed".to_owned()
                } else {
                    note.revision.to_string()
                }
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
                    let files: Vec<_> = self.notes.iter().map(|(id,note)| json!({"id":id,"name":note.name,
                        "parents":["journal"],"mimeType":"text/markdown","headRevisionId":revision(note)})).collect();
                    Ok(json!({"files":files}))
                }
                StorageProvider::OneDrive => {
                    assert_eq!(url.host_str(), Some("graph.microsoft.com"));
                    if url.path() == "/v1.0/drives/drive/items/root/children" {
                        return Ok(json!({"value":[{"id":"journal","name":"Journal",
                            "parentReference":{"id":"root","driveId":"drive"},"folder":{}}]}));
                    }
                    assert_eq!(url.path(), "/v1.0/drives/drive/items/journal/children");
                    let files: Vec<_> = self.notes.iter().map(|(id,note)| json!({"id":id,"name":note.name,
                        "parentReference":{"id":"journal","driveId":"drive"},"file":{},"eTag":revision(note)})).collect();
                    Ok(json!({"value":files}))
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
            let note = &self.notes[file.id.as_str()];
            assert_eq!(parent.folder_id, "journal");
            assert!(note.markdown.len() <= limit);
            Ok(PinnedMarkdown {
                parent: parent.clone(),
                file_id: file.id.clone(),
                revision: note.revision.to_string(),
                bytes: note.markdown.clone(),
            })
        }
    }

    impl FixtureCloud {
        fn new(provider: StorageProvider, markdown: &[u8]) -> Self {
            Self {
                provider,
                reads: 0,
                change_on_recheck: false,
                notes: std::collections::BTreeMap::from([(
                    "page",
                    FixtureNote {
                        name: "Page.md",
                        markdown: markdown.to_vec(),
                        revision: 1,
                    },
                )]),
                writes: 0,
                competing_write: None,
                lose_next_reply: false,
            }
        }
    }

    impl ConditionalFolderTransport for FixtureCloud {
        fn compare_and_replace(
            &mut self,
            parent: &LibraryLocation,
            file: &FolderEntry,
            markdown: &[u8],
        ) -> Result<Publish, FolderError> {
            assert_eq!(parent.folder_id, "journal");
            let note = self.notes.get_mut(file.id.as_str()).unwrap();
            self.writes += 1;
            let frozen = file.revision.as_deref();
            let change = self.competing_write.take();
            let compete = |note: &mut FixtureNote, boundary| {
                if change == Some(boundary) {
                    note.markdown = b"# Competitor kept\n".to_vec();
                    note.revision += 1;
                }
            };
            compete(note, WriteBoundary::BeforeSession);
            if frozen != Some(note.revision.to_string().as_str()) {
                return Ok(Publish::HeadChanged);
            }
            // Model Graph's deferred staging: holding the bytes privately does
            // not update the item. Only an explicit conditional commit can.
            compete(note, WriteBoundary::AfterSession);
            let staged = markdown.to_vec();
            compete(note, WriteBoundary::AfterStaging);
            compete(note, WriteBoundary::BeforePublication);
            if frozen != Some(note.revision.to_string().as_str()) {
                return Ok(Publish::HeadChanged);
            }
            note.markdown = staged;
            note.revision += 1;
            if std::mem::take(&mut self.lose_next_reply) {
                return Ok(Publish::OutcomeUnknown);
            }
            Ok(Publish::Applied)
        }
    }

    fn root(provider: StorageProvider) -> LibraryLocation {
        LibraryLocation {
            provider,
            account_id: "account".into(),
            drive_id: "drive".into(),
            folder_id: "root".into(),
            name: "Notes".into(),
        }
    }

    #[test]
    fn interrupted_response_replays_without_writing_twice_after_reopen() {
        for provider in [StorageProvider::GoogleDrive, StorageProvider::OneDrive] {
            let fixture = tempfile::tempdir().unwrap();
            let database = fixture.path().join("library.sqlite");
            let mut db = Connection::open(&database).unwrap();
            let root = root(provider);
            let mut online = FixtureCloud::new(
                provider,
                b"# Original
",
            );
            online.lose_next_reply = true;
            refresh(&mut db, "local", &root, &mut online).unwrap();
            let path = "Journal/Page.md";
            let mut library = open_local(&mut db, "local", &root).unwrap();
            let mut editor = library.open_editor(path).unwrap();
            library
                .save_editor(
                    &mut editor,
                    b"# Edited offline
",
                )
                .unwrap();
            assert_eq!(
                sync_existing(&mut db, "local", &root, &mut online, path).unwrap(),
                SyncStatus::RefreshRequired
            );
            assert_eq!(online.writes, 1);
            assert_eq!(
                online.notes["page"].markdown,
                b"# Edited offline
"
            );

            drop(db);
            let mut db = Connection::open(&database).unwrap();
            assert_eq!(
                sync_existing(&mut db, "local", &root, &mut online, path).unwrap(),
                SyncStatus::Confirmed
            );
            assert_eq!(online.writes, 1);
            assert_eq!(
                sync_existing(&mut db, "local", &root, &mut online, path).unwrap(),
                SyncStatus::Idle
            );
        }
    }

    #[test]
    fn competing_change_rejects_the_conditional_write_and_keeps_both_versions() {
        for provider in [StorageProvider::GoogleDrive, StorageProvider::OneDrive] {
            let mut db = Connection::open_in_memory().unwrap();
            let root = root(provider);
            let mut online = FixtureCloud::new(
                provider,
                b"# Original
",
            );
            refresh(&mut db, "local", &root, &mut online).unwrap();
            let path = "Journal/Page.md";
            let mut library = open_local(&mut db, "local", &root).unwrap();
            let mut editor = library.open_editor(path).unwrap();
            library
                .save_editor(
                    &mut editor,
                    b"# Pending offline
",
                )
                .unwrap();
            online.competing_write = Some(WriteBoundary::BeforePublication);
            assert_eq!(
                sync_existing(&mut db, "local", &root, &mut online, path).unwrap(),
                SyncStatus::RefreshRequired
            );
            assert_eq!(
                sync_existing(&mut db, "local", &root, &mut online, path).unwrap(),
                SyncStatus::Conflict(crate::synced_library::Conflict::RemoteChanged)
            );
            assert_eq!(online.writes, 1);
            assert_eq!(
                online.notes["page"].markdown,
                b"# Competitor kept
"
            );
            let mut library = open_local(&mut db, "local", &root).unwrap();
            assert_eq!(
                library.open_editor(path).unwrap().markdown.as_deref(),
                Some(
                    b"# Pending offline
"
                    .as_slice()
                )
            );
        }
    }

    #[test]
    fn onedrive_fixture_rechecks_the_frozen_revision_at_each_publication_boundary() {
        let root = root(StorageProvider::OneDrive);
        let path = "Journal/Page.md";
        for boundary in [
            WriteBoundary::BeforeSession,
            WriteBoundary::AfterSession,
            WriteBoundary::AfterStaging,
            WriteBoundary::BeforePublication,
        ] {
            let mut db = Connection::open_in_memory().unwrap();
            let mut remote = FixtureCloud::new(StorageProvider::OneDrive, b"# Original");
            refresh(&mut db, "local", &root, &mut remote).unwrap();
            let mut library = open_local(&mut db, "local", &root).unwrap();
            let mut editor = library.open_editor(path).unwrap();
            library.save_editor(&mut editor, b"# Offline edit").unwrap();
            remote.competing_write = Some(boundary);
            assert_eq!(
                sync_existing(&mut db, "local", &root, &mut remote, path).unwrap(),
                SyncStatus::RefreshRequired
            );
            assert_eq!(remote.writes, 1);
            assert_eq!(remote.notes["page"].markdown, b"# Competitor kept\n");
            assert_eq!(
                sync_existing(&mut db, "local", &root, &mut remote, path).unwrap(),
                SyncStatus::Conflict(crate::synced_library::Conflict::RemoteChanged)
            );
            assert!(open_local(&mut db, "local", &root)
                .unwrap()
                .queued_edit(path)
                .unwrap()
                .is_some());
        }
    }

    #[test]
    fn onedrive_replay_cannot_acknowledge_an_identical_replacement_at_the_same_path() {
        let root = root(StorageProvider::OneDrive);
        let path = "Journal/Page.md";
        let mut db = Connection::open_in_memory().unwrap();
        let mut remote = FixtureCloud::new(StorageProvider::OneDrive, b"# Original");
        refresh(&mut db, "local", &root, &mut remote).unwrap();
        let mut library = open_local(&mut db, "local", &root).unwrap();
        let mut editor = library.open_editor(path).unwrap();
        library.save_editor(&mut editor, b"# Offline edit").unwrap();
        remote.lose_next_reply = true;
        assert_eq!(
            sync_existing(&mut db, "local", &root, &mut remote, path).unwrap(),
            SyncStatus::RefreshRequired
        );
        let replacement = remote.notes.remove("page").unwrap();
        remote.notes.insert("different-id", replacement);
        assert_eq!(
            sync_existing(&mut db, "local", &root, &mut remote, path).unwrap(),
            SyncStatus::Conflict(crate::synced_library::Conflict::RemoteChanged)
        );
        assert!(open_local(&mut db, "local", &root)
            .unwrap()
            .queued_edit(path)
            .unwrap()
            .is_some());
        assert_eq!(remote.writes, 1);
    }

    #[test]
    fn onedrive_lost_reply_followed_by_a_competing_write_keeps_both_versions_after_restart() {
        let fixture = tempfile::tempdir().unwrap();
        let database = fixture.path().join("library.sqlite");
        let root = root(StorageProvider::OneDrive);
        let path = "Journal/Page.md";
        let mut db = Connection::open(&database).unwrap();
        let mut remote = FixtureCloud::new(StorageProvider::OneDrive, b"# Original");
        refresh(&mut db, "local", &root, &mut remote).unwrap();
        let mut library = open_local(&mut db, "local", &root).unwrap();
        let mut editor = library.open_editor(path).unwrap();
        library.save_editor(&mut editor, b"# Offline edit").unwrap();
        remote.lose_next_reply = true;
        assert_eq!(
            sync_existing(&mut db, "local", &root, &mut remote, path).unwrap(),
            SyncStatus::RefreshRequired
        );
        let note = remote.notes.get_mut("page").unwrap();
        assert_eq!(note.markdown, b"# Offline edit");
        note.revision += 1;
        note.markdown = b"# Competitor wrote after acceptance".to_vec();
        drop(db);

        let mut db = Connection::open(&database).unwrap();
        assert_eq!(
            sync_existing(&mut db, "local", &root, &mut remote, path).unwrap(),
            SyncStatus::Conflict(crate::synced_library::Conflict::RemoteChanged)
        );
        let mut library = open_local(&mut db, "local", &root).unwrap();
        assert_eq!(
            library.queued_edit(path).unwrap().unwrap().markdown,
            b"# Offline edit"
        );
        assert_eq!(
            library.load(path).unwrap().1.as_deref(),
            Some(b"# Competitor wrote after acceptance".as_slice())
        );
        assert_eq!(remote.writes, 1);
    }

    #[test]
    fn two_local_clients_discover_nested_markdown_created_outside_vaultor() {
        for provider in [StorageProvider::GoogleDrive, StorageProvider::OneDrive] {
            let fixture = tempfile::tempdir().unwrap();
            let desktop_file = fixture.path().join("desktop.sqlite");
            let android_file = fixture.path().join("android.sqlite");
            let mut desktop = Connection::open(&desktop_file).unwrap();
            let mut android = Connection::open(&android_file).unwrap();
            let root = root(provider);
            let original = b"# Pre-existing marker\n";
            let external = b"# Added outside Vaultor\n[[keep raw syntax]]\n";
            let edited = b"# Edited offline on desktop\n[[keep raw syntax]]\n";
            let external_path = "Journal/Tool.md";
            let mut online = FixtureCloud::new(provider, original);

            refresh(&mut desktop, "desktop", &root, &mut online).unwrap();
            refresh(&mut android, "android", &root, &mut online).unwrap();
            assert_eq!(
                open_local(&mut android, "android", &root)
                    .unwrap()
                    .paths()
                    .unwrap(),
                vec!["Journal/Page.md"]
            );
            online.notes.insert(
                "tool",
                FixtureNote {
                    name: "Tool.md",
                    markdown: external.to_vec(),
                    revision: 1,
                },
            );
            refresh(&mut desktop, "desktop", &root, &mut online).unwrap();
            refresh(&mut android, "android", &root, &mut online).unwrap();

            drop(desktop);
            drop(android);
            let mut desktop = Connection::open(&desktop_file).unwrap();
            let mut android = Connection::open(&android_file).unwrap();
            for (database, name) in [(&mut desktop, "desktop"), (&mut android, "android")] {
                let mut cached = open_local(database, name, &root).unwrap();
                assert_eq!(
                    cached.search_paths("Added outside Vaultor").unwrap(),
                    vec![external_path]
                );
                assert_eq!(
                    cached
                        .open_editor(external_path)
                        .unwrap()
                        .markdown
                        .as_deref(),
                    Some(external.as_slice())
                );
                assert_eq!(
                    cached
                        .open_editor("Journal/Page.md")
                        .unwrap()
                        .markdown
                        .as_deref(),
                    Some(original.as_slice())
                );
            }

            let mut desktop_cache = open_local(&mut desktop, "desktop", &root).unwrap();
            let mut editor = desktop_cache.open_editor(external_path).unwrap();
            desktop_cache.save_editor(&mut editor, edited).unwrap();
            assert_eq!(online.writes, 0);
            assert_eq!(online.notes["tool"].markdown, external);
            assert_eq!(
                sync_existing(&mut desktop, "desktop", &root, &mut online, external_path).unwrap(),
                SyncStatus::Confirmed
            );
            assert_eq!(online.writes, 1);
            assert_eq!(online.notes["page"].markdown, original);

            refresh(&mut android, "android", &root, &mut online).unwrap();
            drop(android);
            let mut android = Connection::open(&android_file).unwrap();
            let mut cached = open_local(&mut android, "android", &root).unwrap();
            assert_eq!(
                cached.search_paths("Edited offline").unwrap(),
                vec![external_path]
            );
            assert_eq!(
                cached
                    .open_editor(external_path)
                    .unwrap()
                    .markdown
                    .as_deref(),
                Some(edited.as_slice())
            );
            let mut android_editor = cached.open_editor(external_path).unwrap();
            cached.save_editor(&mut android_editor, b"# Android offline edit").unwrap();
            let mut desktop_cache = open_local(&mut desktop, "desktop", &root).unwrap();
            let mut desktop_editor = desktop_cache.open_editor(external_path).unwrap();
            desktop_cache.save_editor(&mut desktop_editor, b"# Competing desktop edit").unwrap();
            online.lose_next_reply = true;
            assert_eq!(sync_existing(&mut android, "android", &root, &mut online, external_path).unwrap(),
                SyncStatus::RefreshRequired);
            assert_eq!(online.notes["tool"].markdown, b"# Android offline edit");
            assert_eq!(online.writes, 2);

            drop(android);
            let mut android = Connection::open(&android_file).unwrap();
            assert_eq!(sync_existing(&mut android, "android", &root, &mut online, external_path).unwrap(),
                SyncStatus::Confirmed);
            assert_eq!(sync_existing(&mut desktop, "desktop", &root, &mut online, external_path).unwrap(),
                SyncStatus::Conflict(crate::synced_library::Conflict::RemoteChanged));
            let mut cached = open_local(&mut desktop, "desktop", &root).unwrap();
            assert_eq!(cached.queued_edit(external_path).unwrap().unwrap().markdown, b"# Competing desktop edit");
            assert_eq!(cached.load(external_path).unwrap().1.as_deref(), Some(b"# Android offline edit".as_slice()));
            assert_eq!(online.notes["page"].markdown, original);
            assert_eq!(online.writes, 2);

        }
    }

    #[test]
    fn unsupported_new_file_remains_queued_without_starting_a_write() {
        let mut db = Connection::open_in_memory().unwrap();
        let root = root(StorageProvider::GoogleDrive);
        let mut online = FixtureCloud::new(root.provider, b"# Original");
        refresh(&mut db, "local", &root, &mut online).unwrap();
        let path = "New.md";
        let mut library = open_local(&mut db, "local", &root).unwrap();
        let mut editor = library.open_editor(path).unwrap();
        assert_eq!(
            library.save_editor(&mut editor, b"# First edit").unwrap(),
            crate::synced_library::LocalSave::Queued
        );
        assert!(matches!(
            sync_existing(&mut db, "local", &root, &mut online, path),
            Err(CacheError::ExistingFileRequired)
        ));
        assert_eq!(online.writes, 0);
        let mut library = open_local(&mut db, "local", &root).unwrap();
        let mut editor = library.open_editor(path).unwrap();
        assert_eq!(
            library.save_editor(&mut editor, b"# Second edit").unwrap(),
            crate::synced_library::LocalSave::Queued
        );
    }

    #[test]
    fn scoped_cache_preserves_offline_edits_when_folder_changes_during_refresh() {
        for provider in [StorageProvider::GoogleDrive, StorageProvider::OneDrive] {
            let fixture = tempfile::tempdir().unwrap();
            let database = fixture.path().join("library.sqlite");
            let mut db = Connection::open(&database).unwrap();
            let root = root(provider);
            let mut first = FixtureCloud::new(
                provider,
                b"# Original
[[raw]]
",
            );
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
            let mut changed = FixtureCloud::new(
                provider,
                b"# Unconfirmed bytes
",
            );
            changed.change_on_recheck = true;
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
            assert!(open_local(&mut db, "other workspace", &root)
                .unwrap()
                .paths()
                .unwrap()
                .is_empty());
        }
    }
}
