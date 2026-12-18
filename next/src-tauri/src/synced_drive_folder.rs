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

    fn check(enabled: bool, scopes: &str, acknowledged: bool) -> Result<Self, FolderError> {
        if !enabled || !acknowledged || !scopes.split_ascii_whitespace().eq([FULL_DRIVE_SCOPE]) {
            return Err(FolderError::UnsupportedProvider);
        }
        Ok(Self(()))
    }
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
        let account = json_get(&mut transport, &api("about?fields=user(permissionId)"))?;
        let account = account["user"]["permissionId"]
            .as_str()
            .ok_or(FolderError::InvalidResponse)?;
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
            account_id: account.into(),
            drive_id: account.into(),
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

fn item(id: &str, fields: &str) -> Result<Url, FolderError> {
    if id.is_empty()
        || id.len() > 255
        || id == "root"
        || !id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
    {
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
