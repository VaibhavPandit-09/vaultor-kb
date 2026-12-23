//! Initial folder adapters for Synced Library. Transport and credentials stay native.
use serde::Serialize;
use serde_json::{Value, json};
use std::collections::HashSet;
use url::Url;

pub(crate) const MAX_CACHED_DIRECTORIES: usize = 128;
pub(crate) const MAX_CACHED_FILES: usize = 512;

#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq, Serialize)]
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

/// Scope for a native cache or outbox. Renaming a folder does not move its edits.
#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryScope<'a> {
    pub provider: StorageProvider,
    pub account_id: &'a str,
    pub drive_id: &'a str,
    pub folder_id: &'a str,
}

impl LibraryLocation {
    pub fn scope(&self) -> LibraryScope<'_> {
        LibraryScope {
            provider: self.provider,
            account_id: &self.account_id,
            drive_id: &self.drive_id,
            folder_id: &self.folder_id,
        }
    }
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
    ReadFailed,
    ReconnectRequired,
    IncompleteListing,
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
                .append_pair("fields", "nextPageToken,incompleteSearch,files(id,name,parents,mimeType,headRevisionId,driveId,trashed)");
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

fn cacheable_name(name: &str) -> bool {
    !name.contains(':') && !name.eq_ignore_ascii_case(".git")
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
    let mut names = HashSet::new();
    let mut ids = HashSet::new();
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
            if kind.starts_with("application/vnd.google-apps.") && kind != "application/vnd.google-apps.folder" { continue; }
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
        // Paths rejected by the shared offline store must not reach the
        // download phase. Unsupported files are still omitted above.
        if !cacheable_name(name) {
            return Err(FolderError::InvalidResponse);
        }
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

/// A folder-create request scoped to an already authorized parent.
pub struct CreateFolder {
    pub url: Url,
    pub body: Value,
    name: String,
    generated_id: Option<String>,
    parent: LibraryLocation,
}

impl CreateFolder {
    /// The Google ID must come from files.generateIds and be persisted before the
    /// first create request. Graph currently provides no equivalent ID.
    pub fn new(
        parent: LibraryLocation,
        name: &str,
        generated_id: Option<&str>,
    ) -> Result<Self, FolderError> {
        if name.is_empty() || name.len() > 255 || name.trim() != name
            || name.chars().any(char::is_control) || name.contains(['/', '\\'])
            || matches!(name, "." | "..") || !cacheable_name(name)
        {
            return Err(FolderError::InvalidLocation);
        }
        let mut url = first_children_url(&parent)?;
        url.set_query(None);
        let body = match (parent.provider, generated_id) {
            (StorageProvider::GoogleDrive, Some(id)) if identifier(id) => {
                url.query_pairs_mut().append_pair("fields", "id,name,parents,mimeType");
                json!({"id": id, "name": name, "parents": [&parent.folder_id],
                    "mimeType": "application/vnd.google-apps.folder"})
            }
            (StorageProvider::OneDrive, None) => {
                if name.contains(['"', '*', '<', '>', '?', '|']) || name.ends_with('.') {
                    return Err(FolderError::InvalidLocation);
                }
                json!({"name": name, "folder": {}, "@microsoft.graph.conflictBehavior": "fail"})
            }
            _ => return Err(FolderError::InvalidLocation),
        };
        Ok(Self { url, body, name: name.into(), generated_id: generated_id.map(str::to_owned), parent })
    }

    /// Accept the successful create response only for this requested folder and parent.
    pub fn verify_receipt(&self, response: &Value) -> Result<FolderEntry, FolderError> {
        let list = if self.parent.provider == StorageProvider::GoogleDrive {
            json!({"files": [response]})
        } else {
            json!({"value": [response]})
        };
        let mut page = decode_children(&self.parent, &list)?;
        let entry = page.entries.pop().ok_or(FolderError::InvalidResponse)?;
        if !entry.folder || entry.name != self.name
            || self.generated_id.as_ref().is_some_and(|id| id != &entry.id)
        {
            return Err(FolderError::InvalidResponse);
        }
        Ok(entry)
    }

    /// Recover a Google create only by fetching its exact reserved ID. An
    /// ambiguous Graph result requires the user to review and select a folder.
    pub fn recover_reserved_folder(&self, response: &Value) -> Result<FolderEntry, FolderError> {
        if self.generated_id.is_none() {
            return Err(FolderError::IncompleteListing);
        }
        self.verify_receipt(response)
    }
}

/// Read a bounded complete folder listing. Callers can replace cached entries
/// only after success. A returned listing is not a pinned snapshot of file bytes.
pub fn list_complete_folder(
    location: &LibraryLocation,
    mut read: impl FnMut(&Url) -> Result<Value, FolderError>,
) -> Result<Vec<FolderEntry>, FolderError> {
    const MAX_PAGES: usize = 500;
    let mut url = first_children_url(location)?;
    let mut visited = HashSet::new();
    let mut names = HashSet::new();
    let mut ids = HashSet::new();
    let mut entries = Vec::new();

    for _ in 0..MAX_PAGES {
        if !visited.insert(url.clone()) {
            return Err(FolderError::IncompleteListing);
        }
        let page = decode_children(location, &read(&url)?)?;
        if entries.len() + page.entries.len() > MAX_CACHED_DIRECTORIES + MAX_CACHED_FILES {
            return Err(FolderError::IncompleteListing);
        }
        for entry in page.entries {
            if !ids.insert(entry.id.clone()) {
                return Err(FolderError::IncompleteListing);
            }
            if !names.insert(entry.name.to_lowercase()) {
                return Err(FolderError::AmbiguousName);
            }
            entries.push(entry);
        }
        match page.next {
            None => return Ok(entries),
            Some(next) => url = Url::parse(&next).map_err(|_| FolderError::InvalidResponse)?,
        }
    }
    Err(FolderError::IncompleteListing)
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
    fn scope_ignores_display_rename_but_retains_provider_drive_and_account() {
        let original = location(StorageProvider::OneDrive);
        let renamed = LibraryLocation { name: "Journal".into(), ..original.clone() };
        assert_eq!(renamed.scope(), original.scope());
        assert_ne!(LibraryLocation { account_id: "other".into(), ..original.clone() }.scope(), original.scope());
        assert_ne!(LibraryLocation { drive_id: "other".into(), ..original.clone() }.scope(), original.scope());
        assert_ne!(LibraryLocation { folder_id: "other".into(), ..original.clone() }.scope(), original.scope());
        assert_ne!(LibraryLocation { provider: StorageProvider::GoogleDrive, ..original.clone() }.scope(), original.scope());
        assert_eq!(serde_json::to_value(original.scope()).unwrap(),
            json!({"provider":"oneDrive","accountId":"user1","driveId":"drive1","folderId":"root1"}));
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
    fn full_drive_listing_rejects_cross_page_collisions_and_read_failures() {
        let scope = location(StorageProvider::GoogleDrive);
        fn file(id: &str, name: &str) -> Value {
            json!({"id":id,"name":name,"parents":["root1"],"mimeType":"text/markdown","headRevisionId":"r1"})
        }
        let list = |name: &str, id: &str| {
            list_complete_folder(&scope, |url| {
                if url.query_pairs().any(|(key, value)| key == "pageToken" && value == "two") {
                    if id.is_empty() { return Err(FolderError::ReadFailed); }
                    return Ok(json!({"files":[file(id,name)]}));
                }
                Ok(json!({"files":[file("a","One.md")],"nextPageToken":"two"}))
            })
        };
        let entries = list("Two.md", "b").unwrap();
        assert_eq!(entries.iter().map(|entry| entry.id.as_str()).collect::<Vec<_>>(), ["a", "b"]);
        assert_eq!(list("one.md", "b"), Err(FolderError::AmbiguousName));
        assert_eq!(list("Two.md", "a"), Err(FolderError::IncompleteListing));
        assert_eq!(list("Two.md", ""), Err(FolderError::ReadFailed));
    }

    #[test]
    fn cached_path_rules_apply_before_supported_entries_can_be_downloaded() {
        for provider in [StorageProvider::GoogleDrive, StorageProvider::OneDrive] {
            let scope = location(provider);
            let page = |name: &str, folder: bool| match provider {
                StorageProvider::GoogleDrive => json!({"files": [{
                    "id":"item", "name":name, "parents":["root1"], "headRevisionId":"revision",
                    "mimeType":if folder { "application/vnd.google-apps.folder" } else { "text/plain" }
                }]}),
                StorageProvider::OneDrive => {
                    let mut row = json!({"id":"item", "name":name,
                        "parentReference":{"id":"root1","driveId":"drive1"}, "eTag":"revision"});
                    row[if folder { "folder" } else { "file" }] = json!({});
                    json!({"value":[row]})
                }
                StorageProvider::Github => unreachable!(),
            };
            assert_eq!(decode_children(&scope, &page("Meeting: notes.md", false)).err(), Some(FolderError::InvalidResponse));
            assert_eq!(decode_children(&scope, &page(".GiT", true)).err(), Some(FolderError::InvalidResponse));
            assert!(decode_children(&scope, &page("Meeting: slides.pdf", false)).unwrap().entries.is_empty());
            assert_eq!(decode_children(&scope, &page("Journal", true)).unwrap().entries.len(), 1);
        }
    }

    #[test]
    fn listings_stop_when_supported_entries_exceed_the_cache_budget() {
        for provider in [StorageProvider::GoogleDrive, StorageProvider::OneDrive] {
            let scope = location(provider);
            let base = first_children_url(&scope).unwrap();
            let limit = MAX_CACHED_DIRECTORIES + MAX_CACHED_FILES;

            for count in [limit, limit + 1] {
                let mut delivered = 0;
                let mut pages = 0;
                let result = list_complete_folder(&scope, |_| {
                    pages += 1;
                    let end = (delivered + 100).min(count);
                    let files: Vec<_> = (delivered..end).map(|number| {
                        let name = format!("Note {number}.md");
                        if provider == StorageProvider::GoogleDrive {
                            json!({"id": format!("file{number}"), "name": name, "parents": ["root1"],
                                "mimeType": "text/markdown", "headRevisionId": "revision"})
                        } else {
                            json!({"id": format!("file{number}"), "name": name, "file": {},
                                "parentReference": {"id":"root1","driveId":"drive1"}, "eTag":"revision"})
                        }
                    }).collect();
                    delivered = end;
                    if provider == StorageProvider::GoogleDrive {
                        let mut response = json!({"files": files});
                        if delivered < count || count > limit {
                            response["nextPageToken"] = json!(pages.to_string());
                        }
                        Ok(response)
                    } else {
                        let mut response = json!({"value": files});
                        if delivered < count || count > limit {
                            let mut next = base.clone();
                            next.query_pairs_mut().append_pair("$skiptoken", &pages.to_string());
                            response["@odata.nextLink"] = json!(next.as_str());
                        }
                        Ok(response)
                    }
                });
                assert_eq!(pages, 7);
                if count > limit {
                    assert_eq!(result, Err(FolderError::IncompleteListing));
                } else {
                    assert_eq!(result.unwrap().len(), limit);
                }
            }
        }
    }

    #[test]
    fn full_graph_listing_stops_at_a_repeated_continuation() {
        let scope = location(StorageProvider::OneDrive);
        let mut continuation = first_children_url(&scope).unwrap();
        continuation.query_pairs_mut().append_pair("$skiptoken", "same");
        let mut requests = 0;
        let result = list_complete_folder(&scope, |_| {
            requests += 1;
            Ok(json!({"value":[],"@odata.nextLink":continuation.as_str()}))
        });
        assert_eq!(result, Err(FolderError::IncompleteListing));
        assert_eq!(requests, 2);
    }

    #[test]
    fn folder_create_rejects_names_the_offline_cache_cannot_store() {
        for (provider, reserved) in [
            (StorageProvider::GoogleDrive, Some("reserved_1")),
            (StorageProvider::OneDrive, None),
        ] {
            for name in [".git", ".GiT", "Meeting: notes"] {
                assert!(matches!(
                    CreateFolder::new(location(provider), name, reserved),
                    Err(FolderError::InvalidLocation)
                ));
            }
            assert!(CreateFolder::new(location(provider), "Meeting notes", reserved).is_ok());
        }
    }

    #[test]
    fn drive_create_is_bound_to_a_reserved_id_and_never_adopts_a_namesake() {
        let scope = location(StorageProvider::GoogleDrive);
        let plan = CreateFolder::new(scope, "Reading notes", Some("reserved_1")).unwrap();
        assert_eq!(plan.url.as_str(), "https://www.googleapis.com/drive/v3/files?fields=id%2Cname%2Cparents%2CmimeType");
        assert_eq!(plan.body["id"], "reserved_1");
        assert_eq!(plan.body["parents"], json!(["root1"]));
        let mut receipt = json!({"id":"reserved_1","name":"Reading notes","parents":["root1"],"mimeType":"application/vnd.google-apps.folder"});
        assert_eq!(plan.recover_reserved_folder(&receipt).unwrap().id, "reserved_1");
        receipt["id"] = json!("another");
        assert_eq!(plan.recover_reserved_folder(&receipt), Err(FolderError::InvalidResponse));
    }

    #[test]
    fn graph_create_fails_on_name_collision_and_does_not_replay_an_unknown_result() {
        let scope = location(StorageProvider::OneDrive);
        assert!(CreateFolder::new(scope.clone(), "../Other", None).is_err());
        let plan = CreateFolder::new(scope, "Reading notes", None).unwrap();
        assert_eq!(plan.url.as_str(), "https://graph.microsoft.com/v1.0/drives/drive1/items/root1/children");
        assert_eq!(plan.body["@microsoft.graph.conflictBehavior"], "fail");
        let mut receipt = json!({"id":"new1","name":"Reading notes","parentReference":{"id":"root1","driveId":"drive1"},"folder":{}});
        assert_eq!(plan.verify_receipt(&receipt).unwrap().id, "new1");
        assert_eq!(plan.recover_reserved_folder(&receipt), Err(FolderError::IncompleteListing));
        receipt["parentReference"]["id"] = json!("other");
        assert_eq!(plan.verify_receipt(&receipt), Err(FolderError::InvalidResponse));
    }

    #[test]
    fn replay_requires_readback_or_exact_original_revision() {
        assert_eq!(after_lost_write("v1",b"old",b"new",Some(("v2",b"new"))),Replay::Confirmed);
        assert_eq!(after_lost_write("v1",b"old",b"new",Some(("v1",b"old"))),Replay::RecheckWritePrecondition);
        assert_eq!(after_lost_write("v1",b"old",b"new",Some(("v2",b"old"))),Replay::Conflict);
        assert_eq!(after_lost_write("v1",b"old",b"new",None),Replay::Conflict);
    }
}
