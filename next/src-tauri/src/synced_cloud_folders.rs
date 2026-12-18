//! Initial folder adapters for Synced Library. Transport and credentials stay native.
use serde::Serialize;
use serde_json::Value;
use url::Url;

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum StorageProvider {
    Github,
    GoogleDrive,
    OneDrive,
}

/// Identifies an authorized library independently of its displayed name or path.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryLocation {
    pub provider: StorageProvider,
    pub account_id: String,
    pub drive_id: String,
    pub folder_id: String,
    pub name: String,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderEntry {
    pub id: String,
    pub name: String,
    pub folder: bool,
    pub revision: Option<String>,
}

#[derive(Debug, Eq, PartialEq)]
pub enum FolderError {
    InvalidLocation,
    InvalidResponse,
    AmbiguousName,
    UnsupportedProvider,
}

pub struct FolderPage {
    pub entries: Vec<FolderEntry>,
    pub next: Option<String>,
}

fn identifier(value: &str) -> bool {
    !value.is_empty() && value.len() <= 255 &&
        value.bytes().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-' | b'!' | b'.')) &&
        !matches!(value, "." | "..")
}

pub fn first_children_url(location: &LibraryLocation) -> Result<Url, FolderError> {
    if !identifier(&location.account_id) || !identifier(&location.folder_id) {
        return Err(FolderError::InvalidLocation);
    }
    match location.provider {
        StorageProvider::GoogleDrive => {
            let mut url = Url::parse("https://www.googleapis.com/drive/v3/files").unwrap();
            url.query_pairs_mut()
                .append_pair("q", &format!("'{}' in parents and trashed = false", location.folder_id))
                .append_pair("pageSize", "100")
                .append_pair("fields", "nextPageToken,incompleteSearch,files(id,name,parents,mimeType,headRevisionId)");
            Ok(url)
        }
        StorageProvider::OneDrive if identifier(&location.drive_id) => {
            let endpoint = format!("https://graph.microsoft.com/v1.0/drives/{}/items/{}/children", location.drive_id, location.folder_id);
            let mut url = Url::parse(&endpoint).map_err(|_| FolderError::InvalidLocation)?;
            url.query_pairs_mut().append_pair("$top", "100")
                .append_pair("$select", "id,name,parentReference,folder,file,eTag,remoteItem,deleted");
            Ok(url)
        }
        StorageProvider::OneDrive => Err(FolderError::InvalidLocation),
        StorageProvider::Github => Err(FolderError::UnsupportedProvider),
    }
}

fn string(value: &Value) -> Result<&str, FolderError> {
    value.as_str().filter(|v| !v.is_empty() && v.len() <= 255 && !v.chars().any(char::is_control))
        .ok_or(FolderError::InvalidResponse)
}

/// Decode one server page, rejecting shortcuts, wrong-parent items, and malformed or duplicate
/// paths before the app can turn the page into a cache snapshot.
pub fn decode_children(location: &LibraryLocation, response: &Value) -> Result<FolderPage, FolderError> {
    let base = first_children_url(location)?;
    let drive = location.provider == StorageProvider::GoogleDrive;
    if drive && response["incompleteSearch"].as_bool() == Some(true) {
        return Err(FolderError::InvalidResponse);
    }
    let rows = response[if drive { "files" } else { "value" }].as_array()
        .filter(|rows| rows.len() <= 100).ok_or(FolderError::InvalidResponse)?;
    let mut entries = Vec::new();
    let mut names = std::collections::HashSet::new();
    let mut ids = std::collections::HashSet::new();
    for row in rows {
        let id = string(&row["id"])?;
        let name = string(&row["name"])?;
        if !identifier(id) || name.contains(['/', '\\']) || matches!(name, "." | "..") || !ids.insert(id) {
            return Err(FolderError::InvalidResponse);
        }
        let (folder, revision) = if drive {
            let kind = string(&row["mimeType"])?;
            if row["parents"].as_array().and_then(|v| (v.len() == 1).then_some(&v[0]))
                .and_then(Value::as_str) != Some(location.folder_id.as_str()) {
                return Err(FolderError::InvalidResponse);
            }
            if kind == "application/vnd.google-apps.shortcut" { continue; }
            (kind == "application/vnd.google-apps.folder", &row["headRevisionId"])
        } else {
            if row["parentReference"]["id"].as_str() != Some(location.folder_id.as_str()) ||
                row["parentReference"]["driveId"].as_str() != Some(location.drive_id.as_str()) {
                return Err(FolderError::InvalidResponse);
            }
            if !row["remoteItem"].is_null() || !row["deleted"].is_null() { continue; }
            if row["folder"].is_null() && row["file"].is_null() { return Err(FolderError::InvalidResponse); }
            (!row["folder"].is_null(), &row["eTag"])
        };
        if !folder && !name.to_ascii_lowercase().ends_with(".md") { continue; }
        if !names.insert(name.to_lowercase()) { return Err(FolderError::AmbiguousName); }
        let revision = if folder { None } else { Some(string(revision)?.to_owned()) };
        entries.push(FolderEntry { id: id.into(), name: name.into(), folder, revision });
    }
    let next = if drive {
        match response.get("nextPageToken") {
            None => None,
            Some(token) => {
                let mut url = base;
                let token = token.as_str().filter(|v| !v.is_empty() && v.len() <= 4096 && !v.chars().any(char::is_control))
                    .ok_or(FolderError::InvalidResponse)?;
                url.query_pairs_mut().append_pair("pageToken", token);
                Some(url.into())
            }
        }
    } else {
        match response.get("@odata.nextLink") {
            None => None,
            Some(link) => {
                let url = link.as_str().filter(|v| v.len() <= 8192).and_then(|v| Url::parse(v).ok())
                    .ok_or(FolderError::InvalidResponse)?;
                if url.origin() != base.origin() || url.path() != base.path() || !url.username().is_empty() ||
                    url.password().is_some() || url.fragment().is_some() || url.query().is_none() {
                    return Err(FolderError::InvalidResponse);
                }
                Some(url.into())
            }
        }
    };
    Ok(FolderPage { entries, next })
}

/// A lost write reply cannot be replayed until the exact file has been read again.
#[derive(Debug, Eq, PartialEq)]
pub enum Replay {
    Confirmed,
    RecheckWritePrecondition,
    Conflict,
}

pub fn after_lost_write(original_revision: &str, original: &[u8], intended: &[u8], observed: Option<(&str, &[u8])>) -> Replay {
    match observed {
        Some((_, body)) if body == intended => Replay::Confirmed,
        Some((revision, body)) if revision == original_revision && body == original => Replay::RecheckWritePrecondition,
        _ => Replay::Conflict,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn location(provider: StorageProvider) -> LibraryLocation {
        LibraryLocation {provider, account_id:"user1".into(), drive_id:"drive1".into(), folder_id:"root1".into(), name:"Notes".into()}
    }

    #[test]
    fn drive_rejects_incomplete_and_ambiguous_pages() {
        let scope = location(StorageProvider::GoogleDrive);
        let note = json!({"id":"a","name":"Hello.md","parents":["root1"],"mimeType":"text/markdown","headRevisionId":"r1"});
        let page = decode_children(&scope,&json!({"files":[note.clone()],"nextPageToken":"one+/="})).unwrap();
        assert_eq!(page.entries[0].revision.as_deref(),Some("r1"));
        assert!(page.next.unwrap().contains("pageToken=one%2B%2F%3D"));
        assert_eq!(decode_children(&scope,&json!({"files":[],"incompleteSearch":true})).err(),Some(FolderError::InvalidResponse));
        let mut other = note.clone();
        other["id"] = json!("b");
        other["name"] = json!("hello.md");
        assert_eq!(decode_children(&scope,&json!({"files":[note,other]})).err(),Some(FolderError::AmbiguousName));
    }

    #[test]
    fn graph_keeps_folder_identity_and_never_follows_an_untrusted_next_link() {
        let scope = location(StorageProvider::OneDrive);
        let note = json!({"id":"b","name":"Note.md","parentReference":{"id":"root1","driveId":"drive1"},"file":{},"eTag":"quoted-etag"});
        let base = first_children_url(&scope).unwrap();
        assert_eq!(decode_children(&scope,&json!({"value":[note.clone()],"@odata.nextLink":base.as_str()})).unwrap().entries.len(),1);
        for invalid in ["https://example.org/v1.0/drives/drive1/items/root1/children?$skiptoken=1",
                        "https://graph.microsoft.com/v1.0/drives/drive1/items/other/children?$skiptoken=1"] {
            assert_eq!(decode_children(&scope,&json!({"value":[note.clone()],"@odata.nextLink":invalid})).err(),Some(FolderError::InvalidResponse));
        }
    }

    #[test]
    fn replay_requires_readback_or_exact_original_revision() {
        assert_eq!(after_lost_write("v1",b"old",b"new",Some(("v2",b"new"))),Replay::Confirmed);
        assert_eq!(after_lost_write("v1",b"old",b"new",Some(("v1",b"old"))),Replay::RecheckWritePrecondition);
        assert_eq!(after_lost_write("v1",b"old",b"new",Some(("v2",b"old"))),Replay::Conflict);
        assert_eq!(after_lost_write("v1",b"old",b"new",None),Replay::Conflict);
    }
}
