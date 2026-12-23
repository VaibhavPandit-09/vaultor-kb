//! Qualification-only reader for a publisher-approved full-Drive grant.
//! The grant is broad. Vaultor restricts its own reads to the selected subtree.
use crate::{
    synced_cloud_cache::{FolderTransport, PinnedMarkdown},
    synced_cloud_folders::{
        decode_children, first_children_url, FolderEntry, FolderError, LibraryLocation,
        StorageProvider,
    },
    synced_drive_selection::DriveGet,
};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use url::Url;

const API: &str = "https://www.googleapis.com/drive/v3";
const FOLDER: &str = "application/vnd.google-apps.folder";
const MAX_METADATA: usize = 1024 * 1024;
pub const FULL_DRIVE_SCOPE: &str = "https://www.googleapis.com/auth/drive";
pub const CONSENT_DISCLOSURE: &str =
    "Google will grant Vaultor access across your Drive. Vaultor reads files only inside the folder you choose.";

pub struct FullDriveGrant(());

impl FullDriveGrant {
    pub fn verify(granted_scopes: &str, acknowledged: bool) -> Result<Self, FolderError> {
        Self::check(
            matches!(
                option_env!("VAULTOR_GOOGLE_DRIVE_FOLDER_QUALIFICATION"),
                Some("verified")
            ),
            granted_scopes,
            acknowledged,
        )
    }

    pub(crate) fn check(enabled: bool, scopes: &str, acknowledged: bool) -> Result<Self, FolderError> {
        if !enabled || !acknowledged || !scopes.split_ascii_whitespace().eq([FULL_DRIVE_SCOPE]) {
            return Err(FolderError::UnsupportedProvider);
        }
        Ok(Self(()))
    }
}

/// Setup browses folder metadata only. Markdown reads begin after choosing a location.
pub struct DriveFolderPicker<T> {
    transport: T,
    grant: FullDriveGrant,
    account: String,
    root: String,
    choices: HashSet<String>,
    continuation: Option<(String, String)>,
    page_tokens: HashSet<String>,
}

impl<T: DriveGet> DriveFolderPicker<T> {
    pub fn open(mut transport: T, grant: FullDriveGrant) -> Result<Self, FolderError> {
        let account = drive_account(&mut transport)?;
        let meta = json_get(
            &mut transport,
            &api("files/root?fields=id,mimeType,trashed,driveId"),
        )?;
        let root = meta["id"]
            .as_str()
            .filter(|id| drive_id(id))
            .ok_or(FolderError::InvalidLocation)?;
        if meta["mimeType"].as_str() != Some(FOLDER)
            || meta["trashed"].as_bool() != Some(false)
            || !meta["driveId"].is_null()
        {
            return Err(FolderError::InvalidLocation);
        }
        Ok(Self {
            transport,
            grant,
            account,
            root: root.to_owned(),
            choices: HashSet::from([root.to_owned()]),
            continuation: None,
            page_tokens: HashSet::new(),
        })
    }

    pub fn root_id(&self) -> &str {
        &self.root
    }

    /// A continuation is kept in the native session and can resume only the same folder.
    pub fn folders(
        &mut self,
        parent: &str,
        next: bool,
    ) -> Result<(Vec<FolderEntry>, bool), FolderError> {
        if !self.choices.contains(parent) {
            return Err(FolderError::InvalidLocation);
        }
        let mut url = api("files");
        url.query_pairs_mut()
            .append_pair(
                "q",
                &format!("'{parent}' in parents and mimeType = '{FOLDER}' and trashed = false"),
            )
            .append_pair("pageSize", "100")
            .append_pair(
                "fields",
                "nextPageToken,incompleteSearch,files(id,name,parents,mimeType,driveId,trashed)",
            );
        if next {
            if self.page_tokens.len() >= 128 {
                return Err(FolderError::IncompleteListing);
            }
            let (_, previous) = self
                .continuation
                .as_ref()
                .filter(|(id, _)| id == parent)
                .ok_or(FolderError::InvalidLocation)?;
            url.query_pairs_mut().append_pair("pageToken", previous);
        }
        let response = json_get(&mut self.transport, &url)?;
        let rows = response["files"]
            .as_array()
            .ok_or(FolderError::InvalidResponse)?;
        if rows.iter().any(|row| {
            row["mimeType"].as_str() != Some(FOLDER)
                || !row["id"].as_str().is_some_and(drive_id)
                || !row["driveId"].is_null()
                || row["trashed"].as_bool() != Some(false)
        }) {
            return Err(FolderError::InvalidResponse);
        }
        let scope = LibraryLocation {
            provider: StorageProvider::GoogleDrive,
            account_id: self.account.clone(),
            drive_id: self.account.clone(),
            folder_id: parent.to_owned(),
            name: String::new(),
        };
        let entries = decode_children(&scope, &response)?.entries;
        let following = match &response["nextPageToken"] {
            Value::Null => None,
            Value::String(token)
                if !token.is_empty()
                    && token.len() <= 4096
                    && !token.chars().any(char::is_control)
                    && (!next || !self.page_tokens.contains(token)) =>
            {
                Some((parent.to_owned(), token.clone()))
            }
            _ => return Err(FolderError::InvalidResponse),
        };
        if self.choices.len().saturating_add(entries.len()) > 10_000 {
            return Err(FolderError::IncompleteListing);
        }
        self.choices
            .extend(entries.iter().map(|row| row.id.clone()));
        if !next {
            self.page_tokens.clear();
        }
        if let Some((_, token)) = &following {
            self.page_tokens.insert(token.clone());
        }
        self.continuation = following;
        Ok((entries, self.continuation.is_some()))
    }

    pub fn select(self, folder_id: &str) -> Result<DriveFolder<T>, FolderError> {
        if !self.choices.contains(folder_id) {
            return Err(FolderError::InvalidLocation);
        }
        DriveFolder::open(self.transport, self.grant, folder_id, Some(&self.account))
    }
}

fn drive_account(transport: &mut impl DriveGet) -> Result<String, FolderError> {
    let account = json_get(transport, &api("about?fields=user(permissionId)"))?;
    account["user"]["permissionId"]
        .as_str()
        .filter(|id| drive_id(id))
        .map(str::to_owned)
        .ok_or(FolderError::InvalidResponse)
}

pub struct DriveFolder<T> {
    transport: T,
    root: LibraryLocation,
    folders: HashMap<String, LibraryLocation>,
    pages: HashSet<Url>,
    files: HashMap<String, (String, FolderEntry)>,
}

impl<T: DriveGet> DriveFolder<T> {
    pub fn open(
        mut transport: T,
        _grant: FullDriveGrant,
        folder_id: &str,
        expected_account: Option<&str>,
    ) -> Result<Self, FolderError> {
        let account = drive_account(&mut transport)?;
        if expected_account.is_some_and(|expected| expected != account) {
            return Err(FolderError::InvalidLocation);
        }
        let folder = json_get(
            &mut transport,
            &item(folder_id, "id,name,mimeType,trashed,driveId")?,
        )?;
        if folder["id"].as_str() != Some(folder_id)
            || folder["mimeType"].as_str() != Some(FOLDER)
            || folder["trashed"].as_bool() != Some(false)
            || !folder["driveId"].is_null()
        {
            return Err(FolderError::InvalidLocation);
        }
        let name = folder["name"]
            .as_str()
            .filter(|name| !name.is_empty() && !name.chars().any(char::is_control))
            .ok_or(FolderError::InvalidLocation)?;
        let root = LibraryLocation {
            provider: StorageProvider::GoogleDrive,
            account_id: account.clone(),
            drive_id: account,
            folder_id: folder_id.into(),
            name: name.into(),
        };
        first_children_url(&root)?;
        Ok(Self {
            transport,
            folders: HashMap::from([(folder_id.into(), root.clone())]),
            root,
            pages: HashSet::new(),
            files: HashMap::new(),
        })
    }

    pub fn root(&self) -> &LibraryLocation {
        &self.root
    }
}

/// A qualification transport can create a separate Markdown file. It cannot update an item.
pub trait DriveRecoveryTransport: DriveGet {
    fn post_multipart(
        &mut self, url: &Url, content_type: &str, body: &[u8],
    ) -> Result<u16, FolderError>;
}

/// Save this exact record durably before submitting it. Retrying reuses the same Drive ID.
#[derive(serde::Serialize, serde::Deserialize)]
pub struct DriveRecoveryCopy {
    account: String,
    parent: String,
    id: String,
    operation: uuid::Uuid,
    markdown: String,
}

impl<T: DriveRecoveryTransport> DriveFolder<T> {
    pub fn prepare_recovery_copy(&mut self, markdown: String) -> Result<DriveRecoveryCopy, FolderError> {
        if markdown.len() > 1024 * 1024 {
            return Err(FolderError::InvalidResponse);
        }
        let allocation = json_get(&mut self.transport, &api("files/generateIds?count=1&space=drive&type=files"))?;
        let ids = allocation["ids"].as_array().filter(|ids| ids.len() == 1)
            .ok_or(FolderError::InvalidResponse)?;
        let id = ids[0].as_str().filter(|id| drive_id(id) && *id != self.root.folder_id)
            .ok_or(FolderError::InvalidResponse)?;
        Ok(DriveRecoveryCopy {
            account: self.root.account_id.clone(), parent: self.root.folder_id.clone(),
            id: id.into(), operation: uuid::Uuid::new_v4(), markdown,
        })
    }

    pub fn publish_recovery_copy(&mut self, copy: &DriveRecoveryCopy) -> Result<(), FolderError> {
        if copy.account != self.root.account_id || copy.parent != self.root.folder_id
            || !drive_id(&copy.id) || copy.id == copy.parent || copy.markdown.len() > 1024 * 1024
            || drive_account(&mut self.transport)? != copy.account
        {
            return Err(FolderError::InvalidLocation);
        }
        let parent = json_get(&mut self.transport, &item(&copy.parent, "id,mimeType,trashed,driveId")?)?;
        if parent["id"].as_str() != Some(&copy.parent) || parent["mimeType"].as_str() != Some(FOLDER)
            || parent["trashed"].as_bool() != Some(false) || !parent["driveId"].is_null()
        {
            return Err(FolderError::InvalidLocation);
        }
        let name = format!("Vaultor recovery copy {}.md", copy.operation);
        let metadata = json!({"id":copy.id,"parents":[copy.parent],"name":name,"mimeType":"text/markdown"});
        let boundary = format!("vaultor-{}", uuid::Uuid::new_v4());
        if copy.markdown.contains(&boundary) {
            return Err(FolderError::InvalidResponse);
        }
        let body = format!(
            "--{boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n{metadata}\r\n--{boundary}\r\nContent-Type: text/markdown; charset=UTF-8\r\n\r\n{}\r\n--{boundary}--\r\n",
            copy.markdown
        );
        let endpoint = Url::parse("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart")
            .expect("fixed multipart create URL");
        let status = self.transport.post_multipart(&endpoint, &format!("multipart/related; boundary={boundary}"), body.as_bytes())?;
        if !matches!(status, 200 | 201 | 409) {
            return Err(FolderError::ReadFailed);
        }

        // A prior accepted request can return 409. It only counts if readback
        // proves this exact generated ID, destination, name and content.
        let url = item(&copy.id, "id,name,parents,mimeType,trashed,driveId,sha256Checksum,headRevisionId")?;
        let created = json_get(&mut self.transport, &url)?;
        if created["id"].as_str() != Some(&copy.id) || created["name"].as_str() != Some(&name)
            || created["parents"] != json!([copy.parent]) || created["mimeType"].as_str() != Some("text/markdown")
            || created["trashed"].as_bool() != Some(false) || !created["driveId"].is_null()
            || created["sha256Checksum"].as_str() != Some(&format!("{:x}", Sha256::digest(copy.markdown.as_bytes())))
            || created["headRevisionId"].as_str().is_none_or(str::is_empty)
        {
            return Err(FolderError::InvalidResponse);
        }
        Ok(())
    }
}

impl<T: DriveGet> FolderTransport for DriveFolder<T> {
    fn list(&mut self, url: &Url) -> Result<Value, FolderError> {
        let (filter, pagination) = {
            let mut pairs = url.query_pairs();
            let (key, filter) = pairs.next().ok_or(FolderError::InvalidLocation)?;
            if key != "q" {
                return Err(FolderError::InvalidLocation);
            }
            let id = filter
                .strip_prefix('\'')
                .and_then(|value| value.strip_suffix("' in parents and trashed = false"))
                .ok_or(FolderError::InvalidLocation)?
                .to_owned();
            (id, pairs.any(|(name, _)| name == "pageToken"))
        };
        let location = self
            .folders
            .get(&filter)
            .cloned()
            .ok_or(FolderError::InvalidLocation)?;
        let initial = first_children_url(&location)?;
        if (pagination && !self.pages.remove(url)) || (!pagination && url != &initial) {
            return Err(FolderError::InvalidLocation);
        }
        if url == &first_children_url(&self.root)? {
            let root = json_get(
                &mut self.transport,
                &item(&self.root.folder_id, "id,mimeType,trashed,driveId")?,
            )?;
            if root["id"].as_str() != Some(&self.root.folder_id)
                || root["mimeType"].as_str() != Some(FOLDER)
                || root["trashed"].as_bool() != Some(false)
                || !root["driveId"].is_null()
            {
                return Err(FolderError::InvalidLocation);
            }
            // Start each full traversal with fresh ancestry. Previously seen
            // descendants cannot authorize a read if they moved between scans.
            self.folders.retain(|id, _| id == &self.root.folder_id);
            self.files.clear();
            self.pages.clear();
        }
        let body = json_get(&mut self.transport, url)?;
        if body["files"]
            .as_array()
            .is_some_and(|rows| rows.iter().any(|row| !row["driveId"].is_null()))
        {
            return Err(FolderError::InvalidLocation);
        }
        let page = decode_children(&location, &body)?;
        for entry in page.entries {
            if entry.folder {
                self.folders.insert(
                    entry.id.clone(),
                    LibraryLocation {
                        folder_id: entry.id,
                        name: entry.name,
                        ..location.clone()
                    },
                );
            } else {
                self.files
                    .insert(entry.id.clone(), (location.folder_id.clone(), entry));
            }
        }
        if let Some(next) = page.next {
            self.pages
                .insert(Url::parse(&next).map_err(|_| FolderError::InvalidResponse)?);
        }
        Ok(body)
    }

    fn read_markdown(
        &mut self,
        parent: &LibraryLocation,
        file: &FolderEntry,
        limit: usize,
    ) -> Result<PinnedMarkdown, FolderError> {
        if self
            .folders
            .get(&parent.folder_id)
            .map(LibraryLocation::scope)
            != Some(parent.scope())
            || !self
                .files
                .get(&file.id)
                .is_some_and(|(id, observed)| id == &parent.folder_id && observed == file)
        {
            return Err(FolderError::InvalidLocation);
        }
        let metadata = item(
            &file.id,
            "id,name,mimeType,parents,headRevisionId,trashed,driveId,size,sha256Checksum",
        )?;
        let before = json_get(&mut self.transport, &metadata)?;
        let checked = decode_children(parent, &json!({"files":[before]}))?;
        if checked.entries.as_slice() != [file.clone()]
            || before["trashed"].as_bool() != Some(false)
            || !before["driveId"].is_null()
        {
            return Err(FolderError::IncompleteListing);
        }
        let size = before["size"]
            .as_str()
            .and_then(|size| size.parse::<usize>().ok())
            .filter(|size| *size <= limit)
            .ok_or(FolderError::InvalidResponse)?;
        let sha = before["sha256Checksum"]
            .as_str()
            .filter(|v| v.len() == 64 && v.bytes().all(|b| b.is_ascii_hexdigit()))
            .ok_or(FolderError::InvalidResponse)?;
        let bytes = self
            .transport
            .get(&api(&format!("files/{}?alt=media", file.id)), size)?;
        if bytes.len() != size
            || !format!("{:x}", Sha256::digest(&bytes)).eq_ignore_ascii_case(sha)
            || before != json_get(&mut self.transport, &metadata)?
        {
            return Err(FolderError::IncompleteListing);
        }
        Ok(PinnedMarkdown {
            parent: parent.clone(),
            file_id: file.id.clone(),
            revision: file.revision.clone().ok_or(FolderError::InvalidResponse)?,
            bytes,
        })
    }
}

fn api(path: &str) -> Url {
    Url::parse(&format!("{API}/{path}")).expect("validated Drive API path")
}

fn drive_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 255
        && id != "root"
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
}

fn item(id: &str, fields: &str) -> Result<Url, FolderError> {
    if !drive_id(id) {
        return Err(FolderError::InvalidLocation);
    }
    let mut url = api(&format!("files/{id}"));
    url.query_pairs_mut().append_pair("fields", fields);
    Ok(url)
}

fn json_get(wire: &mut impl DriveGet, url: &Url) -> Result<Value, FolderError> {
    let bytes = wire.get(url, MAX_METADATA)?;
    if bytes.len() > MAX_METADATA {
        return Err(FolderError::InvalidResponse);
    }
    serde_json::from_slice(&bytes).map_err(|_| FolderError::InvalidResponse)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::synced_cloud_cache::refresh;
    use rusqlite::Connection;

    struct Wire {
        added: bool,
        bad_bytes: bool,
    }

    impl DriveGet for Wire {
        fn get(&mut self, url: &Url, _: usize) -> Result<Vec<u8>, FolderError> {
            let bytes = b"ordinary nested Markdown";
            let row = |id: &str, name: &str| {
                json!({
                    "id":id,"name":name,"parents":["nested"],"mimeType":"text/markdown",
                    "headRevisionId":"r1","trashed":false,"size":bytes.len().to_string(),
                    "sha256Checksum":format!("{:x}",Sha256::digest(bytes))
                })
            };
            let value = match url.path() {
                "/drive/v3/about" => json!({"user":{"permissionId":"fixture-account"}}),
                "/drive/v3/files/chosen" => {
                    json!({"id":"chosen","name":"Library","mimeType":FOLDER,"trashed":false})
                }
                "/drive/v3/files"
                    if url
                        .query_pairs()
                        .any(|(_, value)| value.starts_with("'chosen' ")) =>
                {
                    json!({"files":[{"id":"nested","name":"Nested","parents":["chosen"],"mimeType":FOLDER}]})
                }
                "/drive/v3/files"
                    if url
                        .query_pairs()
                        .any(|(_, value)| value.starts_with("'nested' ")) =>
                {
                    let mut rows = vec![row("original", "Original.md")];
                    if self.added {
                        rows.push(row("added", "Externally added.md"));
                    }
                    json!({"files":rows})
                }
                "/drive/v3/files/original" | "/drive/v3/files/added"
                    if url
                        .query_pairs()
                        .any(|(name, value)| name == "alt" && value == "media") =>
                {
                    return Ok(if self.bad_bytes {
                        vec![b'x'; bytes.len()]
                    } else {
                        bytes.to_vec()
                    });
                }
                "/drive/v3/files/original" => row("original", "Original.md"),
                "/drive/v3/files/added" => row("added", "Externally added.md"),
                _ => return Err(FolderError::InvalidLocation),
            };
            serde_json::to_vec(&value).map_err(|_| FolderError::InvalidResponse)
        }
    }

    #[test]
    fn drive_saved_location_reopens_offline_in_a_fresh_scoped_browser() {
        use crate::{synced_cloud_session::{Request, Session}, synced_drive_browser::Browser};
        let directory = tempfile::tempdir().unwrap();
        let database = directory.path().join("local.sqlite");
        let scope = "desktop-workspace";
        let reader = DriveFolder::open(
            Wire { added: true, bad_bytes: false },
            FullDriveGrant::check(true, FULL_DRIVE_SCOPE, true).unwrap(),
            "chosen", Some("fixture-account"),
        ).unwrap();
        let location = reader.root().clone();
        let mut online = Browser::Library {
            session: Session::new(database.clone(), scope.into(), location, reader),
            saved: Some((database.clone(), scope.into())),
        };
        assert!(Browser::<Wire>::saved_name(&database, scope).unwrap().is_none());
        online.library(Request::OpenLibrary).unwrap();
        assert_eq!(Browser::<Wire>::saved_name(&database, scope).unwrap().as_deref(), Some("Library"));
        assert!(Browser::<Wire>::reopen_saved(database.clone(), "different-workspace".into()).is_err());
        let path = "Nested/Externally added.md";
        let opened = serde_json::to_value(online.library(Request::Open { path:path.into() }).unwrap()).unwrap();
        let editor: uuid::Uuid = opened["file"]["editor"].as_str().unwrap().parse().unwrap();
        online.library(Request::Save { editor, markdown:"# Recovery note".into() }).unwrap();
        drop(online);

        let mut offline = Browser::<Wire>::reopen_saved(database, scope.into()).unwrap();
        offline.library(Request::OpenLibrary).unwrap();
        assert!(offline.library(Request::Refresh).is_err());
        let opened = serde_json::to_value(offline.library(Request::Open { path:path.into() }).unwrap()).unwrap();
        assert_eq!(opened["file"]["markdown"], "# Recovery note");
        assert_eq!(opened["file"]["pending"], true);
    }

    #[test]
    fn drive_reconnect_keeps_the_selected_library_and_pending_edit_without_refreshing() {
        use crate::{synced_cloud_session::{Request, Session}, synced_drive_browser::Browser};
        struct ReconnectWire {
            account: &'static str,
            metadata_only: bool,
        }
        impl DriveGet for ReconnectWire {
            fn get(&mut self, url: &Url, limit: usize) -> Result<Vec<u8>, FolderError> {
                if url.path() == "/drive/v3/about" {
                    return serde_json::to_vec(&json!({"user":{"permissionId":self.account}}))
                        .map_err(|_| FolderError::InvalidResponse);
                }
                if self.metadata_only && url.path() != "/drive/v3/files/chosen" {
                    return Err(FolderError::ReconnectRequired);
                }
                Wire { added: true, bad_bytes: false }.get(url, limit)
            }
        }
        let dir = tempfile::tempdir().unwrap();
        let database = dir.path().join("reconnect.sqlite");
        let grant = || FullDriveGrant::check(true, FULL_DRIVE_SCOPE, true).unwrap();
        let wire = |account, metadata_only| ReconnectWire { account, metadata_only };
        let reader = DriveFolder::open(wire("fixture-account", false), grant(), "chosen", None).unwrap();
        let location = reader.root().clone();
        let mut browser = Browser::Library {
            session: Session::new(database.clone(), "workspace".into(), location, reader),
            saved: Some((database.clone(), "workspace".into())),
        };
        browser.library(Request::OpenLibrary).unwrap();
        let path = "Nested/Externally added.md";
        let open = || Request::Open { path: path.into() };
        let file = serde_json::to_value(browser.library(open()).unwrap()).unwrap();
        let editor = serde_json::from_value(file["file"]["editor"].clone()).unwrap();
        browser.library(Request::Save { editor, markdown: "# Unsynced local edit".into() }).unwrap();
        drop(browser);
        let mut browser = Browser::<ReconnectWire>::reopen_saved(database, "workspace".into()).unwrap();
        browser.library(Request::OpenLibrary).unwrap();
        assert!(browser.library(Request::Refresh).err().unwrap().starts_with("Reconnect"));
        assert!(browser.reconnect(wire("different-account", true), grant()).is_err());
        assert!(browser.library(Request::Refresh).err().unwrap().starts_with("Reconnect"));

        // This transport allows identity checks but rejects content listing as an expired grant.
        // The reconnect must succeed without listing, and the attempted refresh must retain the edit.
        browser.reconnect(wire("fixture-account", true), grant()).unwrap();
        assert!(browser.library(Request::Refresh).err().unwrap().starts_with("Reconnect"));
        browser.reconnect(wire("fixture-account", false), grant()).unwrap();
        let file = serde_json::to_value(browser.library(open()).unwrap()).unwrap();
        assert_eq!(file["file"]["path"], path);
        assert_eq!(file["file"]["markdown"], "# Unsynced local edit");
        assert_eq!(file["file"]["pending"], true);
        browser.library(Request::CloseFile).unwrap();
        browser.library(Request::Refresh).unwrap();
    }

    #[derive(Default)]
    struct RecoveryWire {
        created: Option<serde_json::Value>,
        lose_reply: bool,
        requests: u8,
    }

    impl DriveGet for RecoveryWire {
        fn get(&mut self, url: &Url, _: usize) -> Result<Vec<u8>, FolderError> {
            let value = match url.path() {
                "/drive/v3/about" => json!({"user":{"permissionId":"fixture-account"}}),
                "/drive/v3/files/chosen" => json!({"id":"chosen","name":"Library","mimeType":FOLDER,"trashed":false}),
                "/drive/v3/files/generateIds" => {
                    assert_eq!(url.query(), Some("count=1&space=drive&type=files"));
                    json!({"ids":["new-copy"]})
                }
                "/drive/v3/files/new-copy" => self.created.clone().ok_or(FolderError::ReadFailed)?,
                _ => panic!("Unexpected Drive recovery read {}", url.path()),
            };
            Ok(serde_json::to_vec(&value).unwrap())
        }
    }

    impl DriveRecoveryTransport for RecoveryWire {
        fn post_multipart(&mut self, url: &Url, content_type: &str, bytes: &[u8]) -> Result<u16, FolderError> {
            assert_eq!(url.as_str(), "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart");
            self.requests += 1;
            let boundary = content_type.strip_prefix("multipart/related; boundary=").unwrap();
            let body = std::str::from_utf8(bytes).unwrap();
            let (metadata, markdown) = body
                .strip_prefix(&format!("--{boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n")).unwrap()
                .split_once(&format!("\r\n--{boundary}\r\nContent-Type: text/markdown; charset=UTF-8\r\n\r\n")).unwrap();
            let mut file: Value = serde_json::from_str(metadata).unwrap();
            assert_eq!(file["id"], "new-copy");
            assert_eq!(file["parents"], json!(["chosen"]));
            assert_eq!(file["mimeType"], "text/markdown");
            let markdown = markdown.strip_suffix(&format!("\r\n--{boundary}--\r\n")).unwrap();
            if self.created.is_some() {
                return Ok(409);
            }
            file["sha256Checksum"] = json!(format!("{:x}", Sha256::digest(markdown.as_bytes())));
            file["headRevisionId"] = json!("new-revision");
            file["trashed"] = json!(false);
            self.created = Some(file);
            if std::mem::take(&mut self.lose_reply) {
                Err(FolderError::ReadFailed)
            } else {
                Ok(200)
            }
        }
    }

    #[test]
    fn drive_recovery_copy_reuses_the_reserved_id_after_a_lost_confirmation() {
        let open = |wire| {
            DriveFolder::open(wire, FullDriveGrant::check(true, FULL_DRIVE_SCOPE, true).unwrap(),
                "chosen", Some("fixture-account")).unwrap()
        };
        let mut library = open(RecoveryWire { lose_reply: true, ..RecoveryWire::default() });
        let pending = library.prepare_recovery_copy("# Offline edit\n[[Preserve syntax]]\n".into()).unwrap();
        let bytes = serde_json::to_vec(&pending).unwrap();
        assert_eq!(library.publish_recovery_copy(&pending), Err(FolderError::ReadFailed));
        assert_eq!(library.transport.requests, 1);

        let mut other_session = open(library.transport);
        let pending = serde_json::from_slice::<DriveRecoveryCopy>(&bytes).unwrap();
        assert_eq!(other_session.publish_recovery_copy(&pending), Ok(()));
        assert_eq!(other_session.transport.requests, 2);
        other_session.transport.created.as_mut().unwrap()["parents"] = json!(["moved"]);
        assert_eq!(other_session.publish_recovery_copy(&pending), Err(FolderError::InvalidResponse));
        let mut wrong_scope = pending;
        wrong_scope.parent = "sibling".into();
        let requests = other_session.transport.requests;
        assert_eq!(other_session.publish_recovery_copy(&wrong_scope), Err(FolderError::InvalidLocation));
        assert_eq!(other_session.transport.requests, requests);
    }

    struct PickerWire;

    impl DriveGet for PickerWire {
        fn get(&mut self, url: &Url, _: usize) -> Result<Vec<u8>, FolderError> {
            let row = |id: &str| json!({"id":id,"name":"Folder","parents":["my-root"],"mimeType":FOLDER,"trashed":false});
            let body = match url.path() {
                "/drive/v3/about" => json!({"user":{"permissionId":"signed-in"}}),
                "/drive/v3/files/root" => row("my-root"),
                "/drive/v3/files/second" => row("second"),
                "/drive/v3/files" if url.query_pairs().any(|(key, value)| key == "q" && value == format!("'my-root' in parents and mimeType = '{FOLDER}' and trashed = false")) => {
                    if url.query_pairs().any(|(key, value)| key == "pageToken" && value == "fixture-page") {
                        json!({"files":[row("second")]})
                    } else {
                        json!({"files":[row("first")], "nextPageToken":"fixture-page"})
                    }
                }
                _ => panic!("unexpected selector request: {}", url.path()),
            };
            Ok(serde_json::to_vec(&body).unwrap())
        }
    }

    #[test]
    fn folder_picker_lists_metadata_with_native_paging_then_pins_the_chosen_identity() {
        let start = || {
            DriveFolderPicker::open(
                PickerWire,
                FullDriveGrant::check(true, FULL_DRIVE_SCOPE, true).unwrap(),
            )
            .unwrap()
        };
        let mut picker = start();
        assert_eq!(picker.root_id(), "my-root");
        assert!(picker.folders("my-root", true).is_err());
        assert!(picker.folders("unseen", false).is_err());
        let (first, more) = picker.folders("my-root", false).unwrap();
        assert_eq!(first[0].id, "first");
        assert!(more);
        assert!(picker.folders("first", true).is_err());
        let (second, more) = picker.folders("my-root", true).unwrap();
        assert_eq!(second[0].id, "second");
        assert!(!more);
        assert!(start().select("second").is_err());
        assert_eq!(
            picker.select("second").unwrap().root().account_id,
            "signed-in"
        );
    }

    #[test]
    fn full_drive_requires_a_verified_publisher_and_broad_scope_acknowledgment() {
        assert!(FullDriveGrant::check(false, FULL_DRIVE_SCOPE, true).is_err());
        assert!(FullDriveGrant::check(true, FULL_DRIVE_SCOPE, false).is_err());
        assert!(
            FullDriveGrant::check(true, "https://www.googleapis.com/auth/drive.file", true)
                .is_err()
        );
        assert!(FullDriveGrant::check(true, FULL_DRIVE_SCOPE, true).is_ok());
    }

    #[test]
    fn chosen_drive_location_uses_the_shared_library_and_reopens_its_offline_edit() {
        use crate::synced_cloud_session::{Request, Session};
        let path = "Nested/Externally added.md";
        let folder = DriveFolder::open(
            Wire {
                added: true,
                bad_bytes: false,
            },
            FullDriveGrant::check(true, FULL_DRIVE_SCOPE, true).unwrap(),
            "chosen",
            Some("fixture-account"),
        )
        .unwrap();
        let location = folder.root().clone();
        let scratch = tempfile::tempdir().unwrap();
        let db = scratch.path().join("vaultor.sqlite");
        let mut session =
            Session::offline(db.clone(), "fixture-workspace".into(), location.clone());
        let opened = session
            .execute_with_provider(Request::OpenLibrary, &location, folder)
            .unwrap();
        let opened = serde_json::to_value(opened).unwrap();
        assert_eq!(opened["paths"], json!([path, "Nested/Original.md"]));

        let file = session
            .execute(Request::Open { path: path.into() }, false)
            .unwrap();
        let file = serde_json::to_value(file).unwrap();
        assert_eq!(file["file"]["markdown"], "ordinary nested Markdown");
        let editor = serde_json::from_value(file["file"]["editor"].clone()).unwrap();
        session
            .execute(
                Request::SaveDocument {
                    editor,
                    content: json!({"type":"doc", "content":[{"type":"paragraph", "content":[
                        {"type":"text","text":"A protected local Drive edit."}
                    ]}]}),
                },
                false,
            )
            .unwrap();
        drop(session);

        let mut reopened =
            Session::<DriveFolder<Wire>>::offline(db, "fixture-workspace".into(), location);
        reopened.execute(Request::OpenLibrary, false).unwrap();
        let search = reopened
            .execute(
                Request::Search {
                    query: "protected local".into(),
                },
                false,
            )
            .unwrap();
        assert_eq!(
            serde_json::to_value(search).unwrap()["matches"],
            json!([path])
        );
        let file = reopened
            .execute(Request::Open { path: path.into() }, false)
            .unwrap();
        let file = serde_json::to_value(file).unwrap();
        assert_eq!(file["file"]["markdown"], "A protected local Drive edit.");
        assert_eq!(file["file"]["pending"], true);
    }

    #[test]
    fn imports_external_descendants_without_per_file_selection_and_rejects_bad_bytes() {
        let grant = FullDriveGrant::check(true, FULL_DRIVE_SCOPE, true).unwrap();
        let mut drive = DriveFolder::open(
            Wire {
                added: false,
                bad_bytes: false,
            },
            grant,
            "chosen",
            Some("fixture-account"),
        )
        .unwrap();
        let root = drive.root().clone();
        let outside = LibraryLocation {
            folder_id: "other".into(),
            ..root.clone()
        };
        assert!(drive.list(&first_children_url(&outside).unwrap()).is_err());
        let mut db = Connection::open_in_memory().unwrap();
        refresh(&mut db, "fixture-workspace", &root, &mut drive).unwrap();
        drive.transport.added = true;
        refresh(&mut db, "fixture-workspace", &root, &mut drive).unwrap();
        let paths = crate::synced_cloud_cache::open_local(&mut db, "fixture-workspace", &root)
            .unwrap()
            .paths()
            .unwrap();
        assert_eq!(paths, ["Nested/Externally added.md", "Nested/Original.md"]);
        drive.transport.bad_bytes = true;
        assert!(refresh(&mut db, "fixture-workspace", &root, &mut drive).is_err());
        assert_eq!(
            crate::synced_cloud_cache::open_local(&mut db, "fixture-workspace", &root)
                .unwrap()
                .paths()
                .unwrap(),
            paths
        );
    }
}

fn valid_desktop_client_id(id: &str) -> bool {
    id.len() <= 255
        && id.strip_suffix(".apps.googleusercontent.com").is_some_and(|prefix| {
            !prefix.is_empty() && prefix.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
        })
}

/// Windows browser authorization for folder sync. The native caller must retain
/// the PKCE verifier and bind the loopback listener before asking for this URL.
pub struct FolderAuthorization {
    callback: Url,
    state: String,
    #[cfg(feature = "desktop")]
    client_id: String,
    #[cfg(feature = "desktop")]
    challenge: String,
}

impl FolderAuthorization {
    pub fn start(
        acknowledged: bool,
        callback: Url,
        state: String,
        challenge: &str,
    ) -> Result<(Self, Url), FolderError> {
        Self::prepare(
            option_env!("VAULTOR_GOOGLE_DRIVE_DESKTOP_CLIENT_ID"),
            matches!(
                option_env!("VAULTOR_GOOGLE_DRIVE_FOLDER_QUALIFICATION"),
                Some("verified")
            ),
            acknowledged,
            callback,
            state,
            challenge,
        )
    }

    fn prepare(
        client_id: Option<&str>,
        enabled: bool,
        acknowledged: bool,
        callback: Url,
        state: String,
        challenge: &str,
    ) -> Result<(Self, Url), FolderError> {
        if !enabled || !acknowledged {
            return Err(FolderError::UnsupportedProvider);
        }
        let client = client_id
            .filter(|id| valid_desktop_client_id(id))
            .ok_or(FolderError::InvalidLocation)?;
        let base64url = |value: &str| {
            value
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
        };
        if callback.scheme() != "http"
            || callback.host_str() != Some("127.0.0.1")
            || !callback.port().is_some_and(|port| port > 0)
            || callback.path() != "/vaultor/drive-folder"
            || !callback.username().is_empty()
            || callback.password().is_some()
            || callback.query().is_some()
            || callback.fragment().is_some()
            || !(32..=128).contains(&state.len())
            || !base64url(&state)
            || challenge.len() != 43
            || !base64url(challenge)
        {
            return Err(FolderError::InvalidLocation);
        }
        let mut url = Url::parse("https://accounts.google.com/o/oauth2/v2/auth")
            .expect("fixed Google authorization endpoint");
        url.query_pairs_mut()
            .append_pair("client_id", client)
            .append_pair("redirect_uri", callback.as_str())
            .append_pair("response_type", "code")
            .append_pair("scope", FULL_DRIVE_SCOPE)
            .append_pair("access_type", "online")
            .append_pair("prompt", "select_account consent")
            .append_pair("code_challenge_method", "S256")
            .append_pair("code_challenge", challenge)
            .append_pair("state", &state);
        Ok((
            Self {
                callback,
                state,
                #[cfg(feature = "desktop")]
                client_id: client.to_owned(),
                #[cfg(feature = "desktop")]
                challenge: challenge.to_owned(),
            },
            url,
        ))
    }

    /// A callback with the right state that explicitly denies access is clean cancellation.
    fn finish(&self, response: &Url) -> Result<Option<String>, FolderError> {
        let mut address = response.clone();
        address.set_query(None);
        if address != self.callback || response.as_str().len() > 8192 {
            return Err(FolderError::InvalidResponse);
        }
        let mut values = HashMap::new();
        for (key, value) in response.query_pairs() {
            if values.insert(key, value).is_some() {
                return Err(FolderError::InvalidResponse);
            }
        }
        if values.get("state").map(|state| state.as_ref()) != Some(&self.state) {
            return Err(FolderError::InvalidResponse);
        }
        if values.get("error").map(|error| error.as_ref()) == Some("access_denied")
            && !values.contains_key("code")
        {
            return Ok(None);
        }
        if values.contains_key("error") {
            return Err(FolderError::InvalidResponse);
        }
        let code = values
            .remove("code")
            .filter(|code| {
                !code.is_empty() && code.len() <= 4096 && !code.chars().any(char::is_control)
            })
            .ok_or(FolderError::InvalidResponse)?;
        Ok(Some(code.into_owned()))
    }
}

#[cfg(feature = "desktop")]
mod desktop_transport {
    use super::*;
    use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
    use reqwest::{
        blocking::{Client, Response},
        redirect::Policy,
    };
    use serde::Deserialize;
    use std::{io::Read, time::Duration};
    use zeroize::{ZeroizeOnDrop, Zeroizing};

    const TOKEN: &str = "https://oauth2.googleapis.com/token";
    const TOKEN_LIMIT: usize = 64 * 1024;

    #[derive(Deserialize, ZeroizeOnDrop)]
    struct TokenReply {
        token_type: String,
        scope: String,
        access_token: String,
    }

    pub struct DesktopDriveGet {
        http: Client,
        access: Zeroizing<String>,
    }

    pub fn enabled() -> bool {
        FullDriveGrant::verify(FULL_DRIVE_SCOPE, true).is_ok()
            && option_env!("VAULTOR_GOOGLE_DRIVE_DESKTOP_CLIENT_ID").is_some_and(super::valid_desktop_client_id)
    }

    #[cfg(all(windows, feature = "cloud-provider-qualification"))]
    pub fn connect(acknowledged: bool, open: impl FnOnce(&Url) -> Result<(), FolderError>,
        cancelled: impl Fn() -> bool) -> Result<Option<(FullDriveGrant, DesktopDriveGet)>, FolderError>
    {
        use std::{io::Write, net::{Ipv4Addr, TcpListener}, time::Instant};
        if !enabled() || !acknowledged { return Err(FolderError::UnsupportedProvider) }
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).map_err(|_| FolderError::ReadFailed)?;
        listener.set_nonblocking(true).map_err(|_| FolderError::ReadFailed)?;
        let host = format!("127.0.0.1:{}", listener.local_addr().map_err(|_| FolderError::ReadFailed)?.port());
        let base = format!("http://{host}");
        let callback = Url::parse(&format!("{base}/vaultor/drive-folder")).expect("local callback");
        let verifier = Zeroizing::new(format!("{}{}", uuid::Uuid::new_v4().simple(), uuid::Uuid::new_v4().simple()));
        let state = uuid::Uuid::new_v4().simple().to_string();
        let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
        let (attempt, address) = FolderAuthorization::start(true, callback, state, &challenge)?;
        open(&address)?;
        let deadline = Instant::now() + Duration::from_secs(180);
        while Instant::now() < deadline && !cancelled() {
            let mut stream = match listener.accept() {
                Ok((stream, _)) => stream,
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                    std::thread::sleep(Duration::from_millis(25));
                    continue;
                }
                Err(_) => return Err(FolderError::ReadFailed),
            };
            let target = match crate::synced_onedrive_auth::read_loopback_target(&mut stream, deadline, &host) {
                Ok(target) => target,
                Err(_) => continue,
            };
            if !target.starts_with("/vaultor/drive-folder?") { continue }
            let Ok(response) = Url::parse(&format!("{base}{}", target.as_str())) else { continue };
            if attempt.finish(&response).is_err() { continue }
            let _ = stream.set_write_timeout(Some(Duration::from_secs(1)));
            let _ = stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nConnection: close\r\n\r\nReturn to Vaultor to continue.");
            if cancelled() { return Ok(None) }
            return attempt.exchange(&response, verifier);
        }
        if cancelled() { Ok(None) } else { Err(FolderError::ReadFailed) }
    }

    impl FolderAuthorization {
        /// Exchange a validated loopback callback after explicit full-scope consent.
        /// This qualification slice does not keep refresh material.
        pub fn exchange(
            self,
            response: &Url,
            verifier: Zeroizing<String>,
        ) -> Result<Option<(FullDriveGrant, DesktopDriveGet)>, FolderError> {
            let http = Client::builder()
                .redirect(Policy::none())
                .https_only(true)
                .connect_timeout(Duration::from_secs(8))
                .timeout(Duration::from_secs(20))
                .build()
                .map_err(|_| FolderError::ReadFailed)?;
            self.exchange_with(response, &verifier, |form| {
                let mut encoder = url::form_urlencoded::Serializer::new(String::new());
                encoder.extend_pairs(form.iter().copied());
                let reply = http
                    .post(TOKEN)
                    .header(
                        reqwest::header::CONTENT_TYPE,
                        "application/x-www-form-urlencoded",
                    )
                    .body(encoder.finish())
                    .send()
                    .map_err(|_| FolderError::ReadFailed)?;
                read_bounded(reply, TOKEN_LIMIT)
            })
            .map(|grant| grant.map(|(grant, access)| (grant, DesktopDriveGet { http, access })))
        }

        fn exchange_with(
            self,
            response: &Url,
            verifier: &str,
            post: impl FnOnce(&[(&str, &str)]) -> Result<Zeroizing<Vec<u8>>, FolderError>,
        ) -> Result<Option<(FullDriveGrant, Zeroizing<String>)>, FolderError> {
            let Some(code) = self.finish(response)? else {
                return Ok(None);
            };
            let code = Zeroizing::new(code);
            if !(43..=128).contains(&verifier.len())
                || !verifier
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~'))
                || URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes())) != self.challenge
            {
                return Err(FolderError::InvalidResponse);
            }
            let body = post(&[
                ("client_id", &self.client_id),
                ("code", &code),
                ("code_verifier", verifier),
                ("grant_type", "authorization_code"),
                ("redirect_uri", self.callback.as_str()),
            ])?;
            if body.len() > TOKEN_LIMIT {
                return Err(FolderError::InvalidResponse);
            }
            let mut token: TokenReply =
                serde_json::from_slice(&body).map_err(|_| FolderError::InvalidResponse)?;
            if !token.token_type.eq_ignore_ascii_case("Bearer")
                || token.access_token.is_empty()
                || token.access_token.len() > 8192
                || !token.access_token.bytes().all(|b| b.is_ascii_graphic())
            {
                return Err(FolderError::InvalidResponse);
            }
            // Authorization attempts can only be constructed by the acknowledged
            // publisher-gated planner. Independently confirm what Google granted.
            let grant = FullDriveGrant::check(true, &token.scope, true)?;
            Ok(Some((
                grant,
                Zeroizing::new(std::mem::take(&mut token.access_token)),
            )))
        }
    }

    fn check_destination(url: &Url) -> Result<(), FolderError> {
        let drive_route = matches!(url.path(), "/drive/v3/about" | "/drive/v3/files")
            || url
                .path()
                .strip_prefix("/drive/v3/files/")
                .is_some_and(|id| {
                    !id.is_empty()
                        && id.len() <= 255
                        && id
                            .bytes()
                            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
                });
        if url.scheme() == "https"
            && url.host_str() == Some("www.googleapis.com")
            && url.port_or_known_default() == Some(443)
            && url.username().is_empty()
            && url.password().is_none()
            && url.fragment().is_none()
            && drive_route
        {
            return Ok(());
        }
        Err(FolderError::InvalidLocation)
    }

    impl DriveGet for DesktopDriveGet {
        fn get(&mut self, url: &Url, max: usize) -> Result<Vec<u8>, FolderError> {
            check_destination(url)?;
            let response = self
                .http
                .get(url.clone())
                .bearer_auth(self.access.as_str())
                .send()
                .map_err(|_| FolderError::ReadFailed)?;
            if response.status().as_u16() == 401 {
                return Err(FolderError::ReconnectRequired);
            }
            read_bounded(response, max).map(|mut bytes| std::mem::take(&mut *bytes))
        }
    }

    fn read_bounded(response: Response, max: usize) -> Result<Zeroizing<Vec<u8>>, FolderError> {
        if !response.status().is_success() {
            return Err(FolderError::ReadFailed);
        }
        if response
            .content_length()
            .is_some_and(|length| length > max as u64)
        {
            return Err(FolderError::InvalidResponse);
        }
        let mut body = Zeroizing::new(Vec::new());
        response
            .take((max as u64).saturating_add(1))
            .read_to_end(&mut body)
            .map_err(|_| FolderError::ReadFailed)?;
        if body.len() > max {
            return Err(FolderError::InvalidResponse);
        }
        Ok(body)
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn desktop_exchange_binds_state_and_pkce_and_checks_the_returned_scope() {
            let verifier = "a".repeat(43);
            let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
            let callback = Url::parse("http://127.0.0.1:51517/vaultor/drive-folder").unwrap();
            let start = || {
                FolderAuthorization::prepare(
                    Some("example.apps.googleusercontent.com"),
                    true,
                    true,
                    callback.clone(),
                    "b".repeat(32),
                    &challenge,
                )
                .unwrap()
                .0
            };
            let mut reply = callback.clone();
            reply
                .query_pairs_mut()
                .append_pair("state", &"b".repeat(32))
                .append_pair("code", "synthetic");
            let exchange = |scope: &str| {
                Zeroizing::new(
                    serde_json::to_vec(&json!({
                        "scope": scope, "access_token": "disposable", "token_type": "Bearer"
                    }))
                    .unwrap(),
                )
            };
            assert!(start()
                .exchange_with(&reply, "wrong-verifier", |_| panic!("must not post"))
                .is_err());
            assert!(start()
                .exchange_with(&reply, &verifier, |_| Ok(exchange("drive.file")))
                .is_err());
            let outcome = start()
                .exchange_with(&reply, &verifier, |form| {
                    assert_eq!(form[1], ("code", "synthetic"));
                    assert_eq!(form[2], ("code_verifier", verifier.as_str()));
                    assert_eq!(form[4], ("redirect_uri", callback.as_str()));
                    assert!(!form.iter().any(|(key, _)| *key == "client_secret"));
                    Ok(exchange(FULL_DRIVE_SCOPE))
                })
                .unwrap();
            assert_eq!(outcome.unwrap().1.as_str(), "disposable");
            reply.set_query(None);
            reply
                .query_pairs_mut()
                .append_pair("state", &"b".repeat(32))
                .append_pair("error", "access_denied");
            assert!(start()
                .exchange_with(&reply, &verifier, |_| panic!("must not post"))
                .unwrap()
                .is_none());
        }

        #[test]
        fn bearer_transport_has_one_drive_origin() {
            let allowed = "https://www.googleapis.com/drive/v3/files/chosen?alt=media";
            assert!(check_destination(&Url::parse(allowed).unwrap()).is_ok());
            for rejected in [
                "https://www.googleapis.com:444/drive/v3/about",
                "https://www.googleapis.com@invalid.example/drive/v3/files",
                "https://oauth2.googleapis.com/drive/v3/about",
                "https://www.googleapis.com/auth",
                "http://www.googleapis.com/drive/v3/about",
            ] {
                assert!(check_destination(&Url::parse(rejected).unwrap()).is_err());
            }
        }
    }
}

#[cfg(feature = "desktop")]
pub use desktop_transport::{enabled as desktop_enabled, DesktopDriveGet};
#[cfg(all(windows, feature = "cloud-provider-qualification"))]
pub use desktop_transport::connect as desktop_connect;

#[cfg(test)]
mod authorization_tests {
    use super::*;

    #[test]
    fn folder_read_authorization_has_no_picker_or_implicit_scope_upgrade() {
        let callback = Url::parse("http://127.0.0.1:51517/vaultor/drive-folder").unwrap();
        let start = |enabled, acknowledged| {
            FolderAuthorization::prepare(
                Some("example.apps.googleusercontent.com"),
                enabled,
                acknowledged,
                callback.clone(),
                "a".repeat(32),
                &"b".repeat(43),
            )
        };
        assert!(start(false, true).is_err());
        assert!(start(true, false).is_err());
        let (attempt, consent) = start(true, true).unwrap();
        let parameters: HashMap<_, _> = consent.query_pairs().collect();
        assert_eq!(parameters["scope"], FULL_DRIVE_SCOPE);
        assert_eq!(parameters["code_challenge_method"], "S256");
        assert!(!parameters.contains_key("trigger_onepick"));
        let mut response = callback.clone();
        response
            .query_pairs_mut()
            .append_pair("state", &"a".repeat(32))
            .append_pair("error", "access_denied");
        assert!(attempt.finish(&response).unwrap().is_none());

        let (attempt, _) = start(true, true).unwrap();
        response.set_query(None);
        response
            .query_pairs_mut()
            .append_pair("state", "wrong-state")
            .append_pair("code", "fixture-code");
        assert!(attempt.finish(&response).is_err());

        let (attempt, _) = start(true, true).unwrap();
        response.set_query(None);
        response
            .query_pairs_mut()
            .append_pair("state", &"a".repeat(32))
            .append_pair("code", "fixture-code");
        assert_eq!(
            attempt.finish(&response).unwrap().as_deref(),
            Some("fixture-code")
        );
    }
}
