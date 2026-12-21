//! Injected Graph and Drive responses for the packaged provider walkthrough.
use crate::{
    synced_cloud_cache::{FolderTransport, PinnedMarkdown},
    synced_cloud_folders::{FolderEntry, FolderError, LibraryLocation},
    synced_drive_folder::{DriveFolder, DriveFolderPicker, FullDriveGrant, FULL_DRIVE_SCOPE},
    synced_drive_selection::DriveGet,
};
use crate::synced_cloud_session::{FixtureOutcome, Request, Session, View};
use crate::synced_onedrive::{Authorization, Get, PersonalOneDrive};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use serde_json::{json, Value};
use std::{path::PathBuf, sync::{Arc, atomic::{AtomicBool, Ordering}}};
use url::Url;
use uuid::Uuid;

const DEMO_ACCOUNT: &str = "demo-account";
const ORIGINAL: &str = "# Reading list\n\nA pre-existing Markdown file.\n";
const EXTERNAL: &str = "# Added from OneDrive\n\nAn external tool wrote this Markdown file.\n";

#[derive(Default)]
pub struct DemoGraph {
    partial: Arc<AtomicBool>,
    changed_revision: bool,
    downloaded: bool,
}

impl DemoGraph {
    fn file(id: &str, name: &str, body: &str) -> Value {
        json!({"id":id,"name":name,"parentReference":{"id":"journal","driveId":"demo-drive"},
            "file":{},"eTag":"initial","size":body.len(),
            "@microsoft.graph.downloadUrl":format!("https://demo.files.1drv.com/{id}?sig=fake")})
    }
}

impl Get for DemoGraph {
    fn get(
        &mut self,
        url: &Url,
        authorization: Authorization,
        limit: usize,
    ) -> Result<Vec<u8>, FolderError> {
        let result = match (authorization, url.host_str(), url.path()) {
            (
                Authorization::Graph,
                Some("graph.microsoft.com"),
                "/v1.0/me/drive/special/approot",
            ) => {
                json!({"id":"apps-vaultor","name":"Vaultor","parentReference":{"driveId":"demo-drive","driveType":"personal"},"folder":{}})
            }
            (
                Authorization::Graph,
                Some("graph.microsoft.com"),
                "/v1.0/drives/demo-drive/items/apps-vaultor/children",
            ) => {
                json!({"value":[{"id":"journal","name":"Journal","parentReference":{"id":"apps-vaultor","driveId":"demo-drive"},"folder":{}}]})
            }
            (
                Authorization::Graph,
                Some("graph.microsoft.com"),
                "/v1.0/drives/demo-drive/items/journal/children",
            ) => {
                let folder = |id, name| json!({"id":id,"name":name,"parentReference":{"id":"journal","driveId":"demo-drive"},"folder":{}});
                let empty_name = if self.partial.load(Ordering::Relaxed) { "Partial result" } else { "Nested empty" };
                json!({"value":[folder("empty",empty_name), folder("unsupported","Unsupported only"),
                    Self::file("reading","Reading list.md",ORIGINAL),Self::file("external","From another tool.md",EXTERNAL)]})
            }
            (Authorization::Graph, Some("graph.microsoft.com"), "/v1.0/drives/demo-drive/items/empty/children") => {
                if self.partial.load(Ordering::Relaxed) { return Err(FolderError::ReadFailed); }
                json!({"value":[]})
            }
            (Authorization::Graph, Some("graph.microsoft.com"), "/v1.0/drives/demo-drive/items/unsupported/children") =>
                json!({"value":[{"id":"pdf","name":"Guide.pdf","parentReference":{"id":"unsupported","driveId":"demo-drive"},"file":{}}]}),
            (
                Authorization::Graph,
                Some("graph.microsoft.com"),
                "/v1.0/drives/demo-drive/items/reading",
            ) => Self::file("reading", "Reading list.md", ORIGINAL),
            (
                Authorization::Graph,
                Some("graph.microsoft.com"),
                "/v1.0/drives/demo-drive/items/external",
            ) => {
                let mut file = Self::file("external", "From another tool.md", EXTERNAL);
                if self.changed_revision && self.downloaded {
                    file["eTag"] = json!("changed");
                }
                file
            }
            (Authorization::Download, Some("demo.files.1drv.com"), "/reading") => {
                return bounded(ORIGINAL.as_bytes().to_vec(), limit);
            }
            (Authorization::Download, Some("demo.files.1drv.com"), "/external") => {
                self.downloaded = true;
                return bounded(EXTERNAL.as_bytes().to_vec(), limit);
            }
            _ => return Err(FolderError::InvalidLocation),
        };
        bounded(
            serde_json::to_vec(&result).map_err(|_| FolderError::InvalidResponse)?,
            limit,
        )
    }
}

fn bounded(bytes: Vec<u8>, limit: usize) -> Result<Vec<u8>, FolderError> {
    if bytes.len() > limit {
        return Err(FolderError::InvalidResponse);
    }
    Ok(bytes)
}

#[derive(Clone, Copy, Default, Eq, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DemoProvider { #[default] OneDrive, GoogleDrive }

struct DemoDrive(Arc<AtomicBool>);

impl DriveGet for DemoDrive {
    fn get(&mut self, url: &Url, limit: usize) -> Result<Vec<u8>, FolderError> {
        if url.host_str() != Some("www.googleapis.com") {
            return Err(FolderError::InvalidLocation);
        }
        let folder = "application/vnd.google-apps.folder";
        let body = b"# Added from Google Drive\n\nAn external tool wrote this Markdown file.\n";
        let file = json!({
            "id":"external","name":"From another tool.md","parents":["journal"],
            "mimeType":"text/markdown","headRevisionId":"first","trashed":false,
            "size":body.len().to_string(),"sha256Checksum":format!("{:x}", Sha256::digest(body))
        });
        let root = json!({"id":"drive-root","name":"My Drive","mimeType":folder,"trashed":false});
        let chosen = json!({"id":"drive-library","name":"Vaultor","parents":["drive-root"],"mimeType":folder,"trashed":false});
        let value = match url.path() {
            "/drive/v3/about" => json!({"user":{"permissionId":"demo-drive-user"}}),
            "/drive/v3/files/root" => root,
            "/drive/v3/files/drive-library" => chosen,
            "/drive/v3/files/external" if url.query_pairs().any(|(key, value)| key == "alt" && value == "media") => return bounded(body.to_vec(), limit),
            "/drive/v3/files/external" => file,
            "/drive/v3/files" => {
                let filter = url.query_pairs().find(|(key, _)| key == "q").map(|(_, value)| value);
                match filter.as_deref() {
                    Some(filter) if filter.starts_with("'drive-root' in parents") => json!({"files":[chosen]}),
                    Some(filter) if filter.starts_with("'drive-library' in parents") => json!({"files":[{"id":"journal","name":"Journal","parents":["drive-library"],"mimeType":folder,"trashed":false}]}),
                    Some(filter) if filter.starts_with("'journal' in parents") => {
                        let empty_name = if self.0.load(Ordering::Relaxed) { "Partial result" } else { "Nested empty" };
                        json!({"files":[file,
                            {"id":"empty","name":empty_name,"parents":["journal"],"mimeType":folder},
                            {"id":"unsupported","name":"Unsupported only","parents":["journal"],"mimeType":folder}]})
                    }
                    Some(filter) if filter.starts_with("'empty' in parents") =>
                        json!({"files":[],"incompleteSearch":self.0.load(Ordering::Relaxed)}),
                    Some(filter) if filter.starts_with("'unsupported' in parents") =>
                        json!({"files":[{"id":"pdf","name":"Guide.pdf","parents":["unsupported"],"mimeType":"application/pdf"}]}),
                    _ => return Err(FolderError::InvalidLocation),
                }
            }
            _ => return Err(FolderError::InvalidLocation),
        };
        bounded(serde_json::to_vec(&value).map_err(|_| FolderError::InvalidResponse)?, limit)
    }
}

enum DemoTransport {
    OneDrive(PersonalOneDrive<DemoGraph>),
    GoogleDrive(DriveFolder<DemoDrive>),
}

impl FolderTransport for DemoTransport {
    fn list(&mut self, url: &Url) -> Result<Value, FolderError> {
        match self {
            Self::OneDrive(wire) => wire.list(url),
            Self::GoogleDrive(wire) => wire.list(url),
        }
    }

    fn read_markdown(&mut self, parent: &LibraryLocation, entry: &FolderEntry, max_bytes: usize)
        -> Result<PinnedMarkdown, FolderError> {
        match self {
            Self::OneDrive(wire) => wire.read_markdown(parent, entry, max_bytes),
            Self::GoogleDrive(wire) => wire.read_markdown(parent, entry, max_bytes),
        }
    }
}

pub struct Demo {
    partial: Arc<AtomicBool>,
    session: Session<DemoTransport>,
    online: bool,
    pending_return: Option<Uuid>,
    notice: Option<&'static str>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FixtureView {
    #[serde(flatten)]
    library: View,
    online: bool,
    pending_return: Option<Uuid>,
    connection_notice: Option<&'static str>,
}

impl Demo {
    #[cfg(test)]
    pub fn new(db: PathBuf, workspace: String) -> Result<Self, &'static str> {
        Self::for_provider(db, workspace, DemoProvider::OneDrive)
    }

    pub fn for_provider(db: PathBuf, workspace: String, provider: DemoProvider) -> Result<Self, &'static str> {
        let partial = Arc::new(AtomicBool::new(false));
        let (root, transport) = match provider {
            DemoProvider::OneDrive => {
                let reader = PersonalOneDrive::open(DemoGraph { partial: partial.clone(), ..DemoGraph::default() }, DEMO_ACCOUNT)
                    .map_err(|_| "The disposable app folder is unavailable.")?;
                (reader.root().clone(), DemoTransport::OneDrive(reader))
            }
            DemoProvider::GoogleDrive => {
                let open = || -> Result<_, FolderError> {
                    let grant = FullDriveGrant::check(true, FULL_DRIVE_SCOPE, true)?;
                    let mut picker = DriveFolderPicker::open(DemoDrive(partial.clone()), grant)?;
                    let root = picker.root_id().to_owned();
                    picker.folders(&root, false)?;
                    picker.select("drive-library")
                };
                let reader = open().map_err(|_| "The disposable folder is unavailable.")?;
                (reader.root().clone(), DemoTransport::GoogleDrive(reader))
            }
        };
        Ok(Self {
            partial,
            session: Session::new(db, workspace, root, transport),
            online: false,
            pending_return: None,
            notice: None,
        })
    }

    pub fn execute(&mut self, request: Request) -> Result<FixtureView, &'static str> {
        let request = match request {
            Request::BeginFixtureSignIn => {
                self.pending_return = Some(Uuid::new_v4());
                self.notice = None;
                Request::Status
            }
            Request::FixtureReturn { state, outcome } => {
                if self.pending_return != Some(state) {
                    return Err("This account return expired. Start a new connection.");
                }
                self.pending_return = None;
                self.online = matches!(outcome, FixtureOutcome::Approved);
                self.notice = match outcome {
                    FixtureOutcome::Approved => None,
                    FixtureOutcome::Cancelled => Some("Sign-in cancelled."),
                    FixtureOutcome::DifferentAccount => Some("This is a different account. Connect the original account to refresh this library."),
                };
                Request::Status
            }
            Request::FixturePartialRefresh => {
                self.partial.store(true, Ordering::Relaxed);
                let result = self.session.execute(Request::Refresh, self.online);
                self.partial.store(false, Ordering::Relaxed);
                return result.map(|library| FixtureView {
                    library, online: self.online, pending_return: self.pending_return, connection_notice: None
                });
            }
            Request::FixtureExpireSession => {
                self.pending_return = None;
                self.online = false;
                self.notice = Some("Session expired. Saved files and local edits are still available.");
                Request::Status
            }
            Request::WorkOffline => {
                self.pending_return = None;
                self.online = false;
                self.notice = None;
                Request::Status
            }
            request => request,
        };
        let refresh = matches!(request, Request::Refresh);
        let library = self.session.execute(request, self.online)?;
        if refresh {
            self.notice = Some("Files refreshed.");
        }
        Ok(FixtureView {
            library,
            online: self.online,
            pending_return: self.pending_return,
            connection_notice: self.notice,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::synced_cloud_cache;
    use rusqlite::Connection;

    #[test]
    fn both_provider_fixtures_supply_a_regular_editor_document_and_reopen_local_edits() {
        let temp = tempfile::tempdir().unwrap();
        let db = temp.path().join("library.sqlite");
        for provider in [DemoProvider::OneDrive, DemoProvider::GoogleDrive] {
            let launch = || Demo::for_provider(db.clone(), "workspace".into(), provider).unwrap();
            let path = "Journal/From another tool.md";
            let mut demo = launch();
            let attempt = demo.execute(Request::BeginFixtureSignIn).unwrap().pending_return.unwrap();
            demo.execute(Request::FixtureReturn { state: attempt, outcome: FixtureOutcome::Cancelled }).unwrap();
            assert!(demo.execute(Request::OpenLibrary).is_err());
            let attempt = demo.execute(Request::BeginFixtureSignIn).unwrap().pending_return.unwrap();
            demo.execute(Request::FixtureReturn { state: attempt, outcome: FixtureOutcome::Approved }).unwrap();
            let initial = serde_json::to_value(demo.execute(Request::OpenLibrary).unwrap()).unwrap();
            assert_eq!(initial["folders"], json!(["Journal","Journal/Nested empty","Journal/Unsupported only"]));
            assert!(demo.execute(Request::FixturePartialRefresh).is_err());
            let retained = serde_json::to_value(demo.execute(Request::Status).unwrap()).unwrap();
            assert_eq!(retained["folders"], initial["folders"]);
            assert_eq!(retained["paths"], initial["paths"]);
            let view = serde_json::to_value(demo.execute(Request::Open { path:path.into() }).unwrap()).unwrap();
            let editor = Uuid::parse_str(view["file"]["editor"].as_str().unwrap()).unwrap();
            let mut content = view["file"]["content"].clone();
            assert_eq!(content["type"],"doc");
            content["content"][1]["content"][0]["text"] = json!("Local fixture edit.");
            demo.execute(Request::SaveDocument { editor, content }).unwrap();
            drop(demo);

            let mut offline = launch();
            let reopened = serde_json::to_value(offline.execute(Request::OpenLibrary).unwrap()).unwrap();
            assert_eq!(reopened["folders"], initial["folders"]);
            assert_eq!(reopened["paths"], initial["paths"]);
            let view = serde_json::to_value(offline.execute(Request::Open { path:path.into() }).unwrap()).unwrap();
            assert_eq!(view["file"]["pending"], true);
            assert_eq!(view["online"], false);
            assert!(view["file"]["markdown"].as_str().unwrap().contains("Local fixture edit."));
        }
    }


    #[test]
    fn graph_protocol_session_opens_external_markdown_and_restores_local_edit() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("cloud.sqlite");
        let mut demo = Demo::new(path.clone(), "workspace".into()).unwrap();
        let preview = serde_json::to_value(demo.execute(Request::Status).unwrap()).unwrap();
        assert_eq!(preview["location"], "Apps/Vaultor");
        assert_eq!(preview["opened"], false);
        let state = demo
            .execute(Request::BeginFixtureSignIn)
            .unwrap()
            .pending_return
            .unwrap();
        demo.execute(Request::FixtureReturn {
            state,
            outcome: FixtureOutcome::Approved,
        })
        .unwrap();
        let opened = serde_json::to_value(demo.execute(Request::OpenLibrary).unwrap()).unwrap();
        assert_eq!(
            opened["paths"],
            json!(["Journal/From another tool.md", "Journal/Reading list.md"])
        );
        let open = || Request::Open {
            path: "Journal/From another tool.md".into(),
        };
        let file = serde_json::to_value(demo.execute(open()).unwrap()).unwrap();
        assert_eq!(file["file"]["markdown"], EXTERNAL);
        let editor = serde_json::from_value(file["file"]["editor"].clone()).unwrap();
        demo.execute(Request::Save {
            editor,
            markdown: "# Saved locally".into(),
        })
        .unwrap();
        drop(demo);
        let mut reopened = Demo::new(path, "workspace".into()).unwrap();
        reopened.execute(Request::OpenLibrary).unwrap();
        let found = serde_json::to_value(
            reopened
                .execute(Request::Search {
                    query: "Saved locally".into(),
                })
                .unwrap(),
        )
        .unwrap();
        assert_eq!(found["matches"], json!(["Journal/From another tool.md"]));
        let view = serde_json::to_value(reopened.execute(open()).unwrap()).unwrap();
        assert_eq!(view["file"]["markdown"], "# Saved locally");
        assert_eq!(view["file"]["pending"], true);
        assert!(reopened
            .execute(Request::Save {
                editor,
                markdown: "Stale".into()
            })
            .is_err());
    }

    #[test]
    fn fixture_reconnect_rejects_stale_and_wrong_account_returns_without_dropping_cache() {
        let dir = tempfile::tempdir().unwrap();
        let mut demo = Demo::new(dir.path().join("library.sqlite"), "workspace".into()).unwrap();
        assert!(demo.execute(Request::OpenLibrary).is_err());
        let stale = demo
            .execute(Request::BeginFixtureSignIn)
            .unwrap()
            .pending_return
            .unwrap();
        let next = demo
            .execute(Request::BeginFixtureSignIn)
            .unwrap()
            .pending_return
            .unwrap();
        assert!(demo
            .execute(Request::FixtureReturn {
                state: stale,
                outcome: FixtureOutcome::Approved
            })
            .is_err());
        assert!(
            demo.execute(Request::FixtureReturn {
                state: next,
                outcome: FixtureOutcome::Approved
            })
            .unwrap()
            .online
        );
        demo.execute(Request::OpenLibrary).unwrap();
        let expired = demo.execute(Request::FixtureExpireSession).unwrap();
        assert!(!expired.online);
        assert!(expired.connection_notice.unwrap().starts_with("Session expired."));
        let cached = serde_json::to_value(expired).unwrap();
        assert_eq!(cached["opened"], true);
        assert_eq!(cached["hasSavedFiles"], true);
        assert!(demo.execute(Request::Refresh).is_err());
        let state = demo
            .execute(Request::BeginFixtureSignIn)
            .unwrap()
            .pending_return
            .unwrap();
        let wrong = demo
            .execute(Request::FixtureReturn {
                state,
                outcome: FixtureOutcome::DifferentAccount,
            })
            .unwrap();
        assert!(!wrong.online);
        assert!(wrong
            .connection_notice
            .unwrap()
            .contains("different account"));
        let current = serde_json::to_value(wrong).unwrap();
        assert_eq!(current["paths"].as_array().unwrap().len(), 2);
        assert!(demo
            .execute(Request::FixtureReturn {
                state,
                outcome: FixtureOutcome::Approved
            })
            .is_err());
        let state = demo
            .execute(Request::BeginFixtureSignIn)
            .unwrap()
            .pending_return
            .unwrap();
        let cancelled = demo
            .execute(Request::FixtureReturn {
                state,
                outcome: FixtureOutcome::Cancelled,
            })
            .unwrap();
        assert!(!cancelled.online);
        assert!(cancelled.connection_notice.unwrap().contains("cancelled"));
        let state = demo
            .execute(Request::BeginFixtureSignIn)
            .unwrap()
            .pending_return
            .unwrap();
        assert!(
            demo.execute(Request::FixtureReturn {
                state,
                outcome: FixtureOutcome::Approved
            })
            .unwrap()
            .online
        );
        demo.execute(Request::Refresh).unwrap();
    }

    #[test]
    fn changed_graph_revision_cannot_replace_a_cached_inventory() {
        let mut db = Connection::open_in_memory().unwrap();
        let mut stable = PersonalOneDrive::open(
            DemoGraph {
                changed_revision: false,
                downloaded: false,
                ..DemoGraph::default()
            },
            DEMO_ACCOUNT,
        )
        .unwrap();
        let location = stable.root().clone();
        synced_cloud_cache::refresh(&mut db, "workspace", &location, &mut stable).unwrap();
        let mut changed = PersonalOneDrive::open(
            DemoGraph {
                changed_revision: true,
                downloaded: false,
                ..DemoGraph::default()
            },
            DEMO_ACCOUNT,
        )
        .unwrap();
        assert!(
            synced_cloud_cache::refresh(&mut db, "workspace", &location, &mut changed).is_err()
        );
        assert_eq!(
            synced_cloud_cache::open_local(&mut db, "workspace", &location)
                .unwrap()
                .load("Journal/From another tool.md")
                .unwrap()
                .1
                .as_deref(),
            Some(EXTERNAL.as_bytes())
        );
    }
}

#[cfg(test)]
mod native_browse_tests {
    use super::*;
    use crate::synced_onedrive_browse::{personal_root, Browse};

    #[test]
    fn cached_real_reader_path_reopens_without_requests_and_refuses_a_different_root() {
        let directory = tempfile::tempdir().unwrap();
        let db = directory.path().join("browse.sqlite");
        let root = personal_root("demo-drive".into(), "apps-vaultor".into()).unwrap();
        let mut session = Session::offline(db.clone(), "workspace".into(), root.clone());
        let other = personal_root("other-drive".into(), "other-root".into()).unwrap();
        let wrong = PersonalOneDrive::open(DemoGraph::default(), DEMO_ACCOUNT).unwrap();
        assert!(session.execute_with_provider(Request::OpenLibrary, &other, wrong).is_err());
        let mut browse = Browse::new(db.clone(), "workspace".into(), root.clone());
        let open = browse.execute(Request::OpenLibrary, || Ok(DemoGraph::default())).unwrap();
        assert!(serde_json::to_value(open).unwrap()["paths"].as_array().unwrap().len() > 1);
        let old = browse.execute(Request::Open { path:"Journal/From another tool.md".into() },
            || panic!("Opening cached content must not request a token")).unwrap();
        let id = serde_json::from_value(serde_json::to_value(old).unwrap()["file"]["editor"].clone()).unwrap();
        browse.execute(Request::Save { editor:id, markdown:"# Kept locally".into() },
            || panic!("Local save must not request a token")).unwrap();
        drop(browse);

        let mut browse = Browse::<DemoGraph>::new(db, "workspace".into(), root);
        browse.execute(Request::OpenLibrary, || panic!("Cached reopen must not request a token")).unwrap();
        let reopened = browse.execute(Request::Open { path:"Journal/From another tool.md".into() },
            || panic!("Cached open must not request a token")).unwrap();
        let note = serde_json::to_value(reopened).unwrap();
        assert_eq!(note["file"]["markdown"], "# Kept locally");
        assert_eq!(note["file"]["pending"], true);
        assert_eq!(note["online"], false);
        browse.execute(Request::CloseFile, || panic!("Close must not request a token")).unwrap();
        assert!(browse.execute(Request::Refresh, || Err("Reconnect")).is_err());
        let file = browse.execute(Request::Open { path:"Journal/From another tool.md".into() },
            || panic!("Failed refresh must not break a cached note")).unwrap();
        assert_eq!(serde_json::to_value(file).unwrap()["file"]["markdown"], "# Kept locally");
    }
}
