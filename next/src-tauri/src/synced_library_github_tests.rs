use super::*;
use crate::synced_library::{Conflict, Library, LocalSave, Scope, SyncError, SyncStatus};
use rusqlite::Connection;
use std::{cell::RefCell, collections::BTreeMap, rc::Rc};

const REPO: &str = "R_disposable";
const BRANCH: &str = "sync-test";
const REF: &str = "REF_disposable_branch";
const NOTE: &str = "notes/plan.md";
const OTHER: &str = "notes-other.md";
const ORIGINAL: &str = "\u{feff}# Plan\r\n\r\n<div>literal</div>\r\n![[unknown]]\r\n";
const EDIT: &str = "\u{feff}# Local 💡\r\n\r\n<div>literal</div>\r\n![[unknown]]\r\n";

struct Server {
    notes: BTreeMap<String, String>,
    revision: u64,
    commits: usize,
    attempts: Vec<Value>,
    blobs_read: Vec<String>,
    read_error: Option<u16>,
    before_commit: Option<(&'static str, Option<&'static str>)>,
    lose_response: bool,
    redact_tree: bool,
    normalize_blob: bool,
    malformed_success: bool,
    visibility: &'static str,
}

impl Server {
    fn change(&mut self, path: &str, content: Option<&str>) {
        self.revision += 1;
        if let Some(content) = content {
            self.notes.insert(path.into(), content.into());
        } else {
            self.notes.remove(path);
        }
    }

    fn head(&self) -> String {
        format!("{:040x}", self.revision)
    }

    fn objects(&self) -> (String, BTreeMap<String, Value>) {
        let mut objects = BTreeMap::new();
        let mut root = Vec::new();
        let mut folder = Vec::new();
        for (key, value) in &self.notes {
            let oid = object_digest("blob", value.as_bytes());
            let content = if self.normalize_blob {
                value.replace("\r\n", "\n")
            } else {
                value.clone()
            };
            objects.insert(
                oid.clone(),
                json!({
                    "oid": oid, "byteSize": value.len(), "isTruncated": false, "text": content
                }),
            );
            if let Some(name) = key.strip_prefix("notes/") {
                folder.push((name, PLAIN_FILE, oid));
            } else {
                root.push((key.as_str(), PLAIN_FILE, oid));
            }
        }
        if !folder.is_empty() {
            let folder_id = store_tree(&mut objects, folder);
            root.push(("notes", DIRECTORY, folder_id));
        }
        let root_id = store_tree(&mut objects, root);
        if self.redact_tree {
            objects.get_mut(&root_id).unwrap()["entries"] = json!([]);
        }
        (root_id, objects)
    }

    fn reply(&mut self, request: Value) -> Result<HttpResponse, HttpError> {
        let document = request["query"].as_str().unwrap();
        let variables = &request["variables"];
        if document == COMMIT {
            let input = &variables["input"];
            self.attempts.push(input.clone());
            assert_eq!(input["branch"], json!({"id": REF}));
            assert_eq!(input.as_object().unwrap().len(), 4);
            let changes = input["fileChanges"].as_object().unwrap();
            assert_eq!(changes.len(), 1);
            let additions = changes["additions"].as_array().unwrap();
            assert_eq!(additions.len(), 1);
            if let Some((path, contents)) = self.before_commit.take() {
                self.change(path, contents);
            }
            let parent = self.head();
            if input["expectedHeadOid"] != parent {
                // A GraphQL error body may arrive with HTTP 200.
                return ok(
                    json!({"data":{"createCommitOnBranch":null},"errors":[{"type":"STALE_DATA"}]}),
                );
            }
            let path = additions[0]["path"].as_str().unwrap();
            let bytes = STANDARD
                .decode(additions[0]["contents"].as_str().unwrap())
                .unwrap();
            self.change(path, Some(std::str::from_utf8(&bytes).unwrap()));
            self.commits += 1;
            if std::mem::take(&mut self.lose_response) {
                return Err(HttpError::Interrupted);
            }
            return ok(json!({"data":{"createCommitOnBranch":{
                "ref":{"id":REF},"commit":{"oid":self.head(),
                "parents":{"totalCount":1,"nodes":[{"oid":if self.malformed_success { self.head() } else { parent }}]}}
            }}}));
        }
        if let Some(status) = self.read_error {
            return Ok(HttpResponse {
                status,
                body: vec![],
            });
        }
        assert_eq!(variables["repo"], REPO);
        let (tree, objects) = self.objects();
        let mut repository =
            json!({"id": REPO, "visibility": self.visibility, "viewerPermission": "WRITE"});
        match document {
            HEAD => {
                assert_eq!(variables["ref"], "refs/heads/sync-test");
                repository["branch"] = json!({
                    "id": REF, "name":BRANCH, "prefix":"refs/heads/",
                    "target":{"oid":self.head(),"tree":{"oid":tree}}
                });
            }
            TREE | BLOB => {
                let oid = variables["oid"].as_str().unwrap();
                if document == BLOB {
                    self.blobs_read.push(oid.to_owned());
                }
                repository["object"] = objects[oid].clone();
                assert_eq!(repository["object"]["oid"], oid);
            }
            _ => panic!("Unexpected operation"),
        }
        ok(json!({"data":{"node":repository}}))
    }
}

fn store_tree(objects: &mut BTreeMap<String, Value>, entries: Vec<(&str, u32, String)>) -> String {
    let encoded: Vec<_> = entries
        .iter()
        .map(|(name, mode, oid)| {
            json!({
                "name": name, "nameRaw": STANDARD.encode(name), "mode": mode, "oid": oid
            })
        })
        .collect();
    let oid = tree_digest(&serde_json::from_value::<Vec<Entry>>(json!(encoded)).unwrap()).unwrap();
    objects.insert(oid.clone(), json!({"oid":oid, "entries":encoded}));
    oid
}

fn ok(value: Value) -> Result<HttpResponse, HttpError> {
    Ok(HttpResponse {
        status: 200,
        body: serde_json::to_vec(&value).unwrap(),
    })
}

#[derive(Clone)]
struct HttpFixture(Rc<RefCell<Server>>);

impl GraphqlHttp for HttpFixture {
    fn post(&mut self, json: &[u8], max_response: usize) -> Result<HttpResponse, HttpError> {
        let result = self
            .0
            .borrow_mut()
            .reply(serde_json::from_slice(json).unwrap())?;
        assert!(result.body.len() <= max_response);
        Ok(result)
    }
}

impl HttpFixture {
    fn new() -> Self {
        Self(Rc::new(RefCell::new(Server {
            notes: BTreeMap::from([
                (NOTE.into(), ORIGINAL.into()),
                (OTHER.into(), "# Other\n".into()),
            ]),
            revision: 1,
            commits: 0,
            attempts: Vec::new(),
            blobs_read: Vec::new(),
            read_error: None,
            before_commit: None,
            lose_response: false,
            redact_tree: false,
            normalize_blob: false,
            malformed_success: false,
            visibility: "PRIVATE",
        })))
    }

    fn adapter(&self) -> Github<Self> {
        Github::new(self.clone(), REPO.into(), BRANCH.into()).unwrap()
    }
}

fn library(db: &mut Connection) -> Library<'_> {
    Library::open(
        db,
        Scope {
            workspace: "disposable-device",
            provider: "github",
            repository_id: REPO,
            branch: BRANCH,
        },
    )
    .unwrap()
}

fn local_edit(library: &mut Library<'_>, adapter: &mut Github<HttpFixture>) {
    library.pull(adapter).unwrap();
    let mut note = library.open_editor(NOTE).unwrap();
    assert_eq!(note.markdown.as_deref(), Some(ORIGINAL.as_bytes()));
    assert_eq!(
        library.save_editor(&mut note, EDIT.as_bytes()).unwrap(),
        LocalSave::Queued
    );
}

#[test]
fn conditional_write_replans_after_an_unrelated_concurrent_commit() {
    let http = HttpFixture::new();
    let mut adapter = http.adapter();
    let mut db = Connection::open_in_memory().unwrap();
    let mut device = library(&mut db);
    local_edit(&mut device, &mut adapter);
    http.0.borrow_mut().before_commit = Some((OTHER, Some("# Parallel unrelated edit\n")));
    assert_eq!(
        device.sync_once(&mut adapter, NOTE).unwrap(),
        SyncStatus::RefreshRequired
    );
    assert_eq!(http.0.borrow().notes[NOTE], ORIGINAL);
    assert_eq!(
        device.sync_once(&mut adapter, NOTE).unwrap(),
        SyncStatus::Confirmed
    );
    let server = http.0.borrow();
    assert_eq!(server.commits, 1);
    assert_eq!(server.notes[NOTE], EDIT);
    assert_eq!(server.notes[OTHER], "# Parallel unrelated edit\n");
    assert_eq!(server.attempts.len(), 2);
    assert_eq!(server.attempts[0]["expectedHeadOid"], format!("{:040x}", 1));
    assert_eq!(server.attempts[1]["expectedHeadOid"], format!("{:040x}", 2));
}

#[test]
fn competing_edit_or_delete_preserves_local_markdown_and_the_remote_winner() {
    for (remote, reason) in [
        (Some("# Competing edit\n"), Conflict::RemoteChanged),
        (None, Conflict::RemoteDeleted),
    ] {
        let http = HttpFixture::new();
        let mut adapter = http.adapter();
        let mut db = Connection::open_in_memory().unwrap();
        let mut device = library(&mut db);
        local_edit(&mut device, &mut adapter);
        http.0.borrow_mut().before_commit = Some((NOTE, remote));
        assert_eq!(
            device.sync_once(&mut adapter, NOTE).unwrap(),
            SyncStatus::RefreshRequired
        );
        assert_eq!(
            device.sync_once(&mut adapter, NOTE).unwrap(),
            SyncStatus::Conflict(reason)
        );
        assert_eq!(
            device.open_editor(NOTE).unwrap().markdown.as_deref(),
            Some(EDIT.as_bytes())
        );
        assert_eq!(
            device.load(NOTE).unwrap().1.as_deref(),
            remote.map(str::as_bytes)
        );
        let server = http.0.borrow();
        assert_eq!(server.commits, 0);
        assert_eq!(server.attempts.len(), 1);
        assert_eq!(server.notes.get(NOTE).map(String::as_str), remote);
    }
}

#[test]
fn lost_reply_and_restart_acknowledge_exact_bytes_after_an_unrelated_advance() {
    let location = tempfile::tempdir().unwrap();
    let database = location.path().join("client.sqlite");
    let http = HttpFixture::new();
    {
        let mut db = Connection::open(&database).unwrap();
        let mut device = library(&mut db);
        let mut adapter = http.adapter();
        local_edit(&mut device, &mut adapter);
        http.0.borrow_mut().lose_response = true;
        assert_eq!(
            device.sync_once(&mut adapter, NOTE).unwrap(),
            SyncStatus::RefreshRequired
        );
        assert!(device.queued_edit(NOTE).unwrap().is_some());
    }
    http.0
        .borrow_mut()
        .change(OTHER, Some("# Later independent change\n"));
    let mut db = Connection::open(&database).unwrap();
    let mut device = library(&mut db);
    let mut adapter = http.adapter();
    assert_eq!(
        device.open_editor(NOTE).unwrap().markdown.as_deref(),
        Some(EDIT.as_bytes())
    );
    assert_eq!(
        device.sync_once(&mut adapter, NOTE).unwrap(),
        SyncStatus::Confirmed
    );
    assert!(device.queued_edit(NOTE).unwrap().is_none());
    assert_eq!(
        device.load(NOTE).unwrap().1.as_deref(),
        Some(EDIT.as_bytes())
    );
    assert_eq!(http.0.borrow().attempts.len(), 1);
}

#[test]
fn unauthorized_incomplete_or_normalized_reads_preserve_the_last_good_snapshot() {
    let http = HttpFixture::new();
    let mut adapter = http.adapter();
    let mut db = Connection::open_in_memory().unwrap();
    let mut device = library(&mut db);
    local_edit(&mut device, &mut adapter);
    let prior = device.snapshot_version().unwrap();
    http.0.borrow_mut().change(OTHER, Some("# New head\n"));
    http.0.borrow_mut().read_error = Some(404);
    assert!(matches!(
        device.pull(&mut adapter),
        Err(SyncError::Provider(Error::AccessDenied))
    ));
    http.0.borrow_mut().read_error = None;
    http.0.borrow_mut().visibility = "INTERNAL";
    assert!(matches!(
        device.pull(&mut adapter),
        Err(SyncError::Provider(Error::AccessDenied))
    ));
    http.0.borrow_mut().visibility = "PRIVATE";
    http.0.borrow_mut().redact_tree = true;
    assert!(matches!(
        device.pull(&mut adapter),
        Err(SyncError::Provider(Error::InvalidResponse))
    ));
    http.0.borrow_mut().redact_tree = false;
    http.0.borrow_mut().normalize_blob = true;
    assert!(matches!(
        device.pull(&mut adapter),
        Err(SyncError::Provider(Error::InvalidResponse))
    ));
    assert_eq!(device.snapshot_version().unwrap(), prior);
    assert_eq!(
        device.load(NOTE).unwrap().1.as_deref(),
        Some(ORIGINAL.as_bytes())
    );
    assert_eq!(
        device.open_editor(NOTE).unwrap().markdown.as_deref(),
        Some(EDIT.as_bytes())
    );
    assert!(http.0.borrow().attempts.is_empty());
}

#[test]
fn protects_existing_file_ancestors_and_refuses_cross_repository_requests() {
    let http = HttpFixture::new();
    let mut adapter = http.adapter();
    let mut db = Connection::open_in_memory().unwrap();
    let mut device = library(&mut db);
    device.pull(&mut adapter).unwrap();
    let mut note = device.open_editor("notes-other.md/child.md").unwrap();
    device
        .save_editor(&mut note, b"# A new local note\n")
        .unwrap();
    assert!(matches!(
        device.sync_once(&mut adapter, "notes-other.md/child.md"),
        Err(SyncError::Provider(Error::UnsupportedObject))
    ));
    assert!(matches!(
        adapter.head(&Repository {
            provider: "github".into(),
            id: "R_wrong".into(),
            branch: BRANCH.into()
        }),
        Err(Error::WrongScope)
    ));
    assert!(http.0.borrow().attempts.is_empty());
    assert!(device
        .queued_edit("notes-other.md/child.md")
        .unwrap()
        .is_some());
}

#[test]
fn a_success_response_with_the_wrong_parent_requires_reconciliation() {
    let http = HttpFixture::new();
    let mut adapter = http.adapter();
    let mut db = Connection::open_in_memory().unwrap();
    let mut device = library(&mut db);
    local_edit(&mut device, &mut adapter);
    http.0.borrow_mut().malformed_success = true;
    assert_eq!(
        device.sync_once(&mut adapter, NOTE).unwrap(),
        SyncStatus::RefreshRequired
    );
    assert!(device.queued_edit(NOTE).unwrap().is_some());
    assert_eq!(
        device.sync_once(&mut adapter, NOTE).unwrap(),
        SyncStatus::Confirmed
    );
    assert_eq!(http.0.borrow().attempts.len(), 1);
}

#[test]
fn publishes_a_new_note_without_replacing_its_directory_or_siblings() {
    let http = HttpFixture::new();
    let mut adapter = http.adapter();
    let mut db = Connection::open_in_memory().unwrap();
    let mut device = library(&mut db);
    device.pull(&mut adapter).unwrap();
    let mut note = device.open_editor("notes/new.md").unwrap();
    assert!(note.markdown.is_none());
    device.save_editor(&mut note, b"# New note\n").unwrap();
    assert_eq!(
        device.sync_once(&mut adapter, "notes/new.md").unwrap(),
        SyncStatus::Confirmed
    );
    assert_eq!(
        device.load("notes/new.md").unwrap().1.as_deref(),
        Some(b"# New note\n".as_slice())
    );
    let server = http.0.borrow();
    assert_eq!(server.notes[NOTE], ORIGINAL);
    assert_eq!(server.notes["notes/new.md"], "# New note\n");
    assert_eq!(server.attempts.len(), 1);
}

#[test]
fn matches_git_object_vectors() {
    let blob = "ce013625030ba8dba906f756967f9e9ca394464a";
    assert_eq!(object_digest("blob", b"hello\n"), blob);
    let entry = Entry {
        name: "note.md".into(),
        name_raw: "bm90ZS5tZA==".into(),
        mode: PLAIN_FILE,
        oid: blob.into(),
    };
    assert_eq!(
        tree_digest(&[entry]).unwrap(),
        "ef291492c35f7f7904032026012ab7da0ce87094"
    );
}

#[test]
fn setup_returns_empty_branches_and_refuses_an_unavailable_or_wrong_repository() {
    struct SetupResponse(HttpResponse);
    impl GraphqlHttp for SetupResponse {
        fn post(&mut self, _: &[u8], _: usize) -> Result<HttpResponse, HttpError> {
            Ok(HttpResponse { status: self.0.status, body: self.0.body.clone() })
        }
    }
    let response = |id: &str| HttpResponse {
        status: 200,
        body: json!({"data":{"viewer":{"login":"sample"},"node":{
            "id":id,"visibility":"PRIVATE","viewerPermission":"WRITE","nameWithOwner":"sample/notes",
            "defaultBranchRef":null,"refs":{"nodes":[],"pageInfo":{"hasNextPage":false,"endCursor":null}}
        }}}).to_string().into_bytes(),
    };
    let catalog = Github::setup(SetupResponse(response("R_setup")), "R_setup".into()).unwrap();
    assert_eq!(catalog.account, "sample");
    assert_eq!(catalog.repository, "sample/notes");
    assert!(catalog.branches.is_empty());
    assert!(catalog.default_branch.is_none());
    assert_eq!(
        Github::setup(SetupResponse(response("R_other")), "R_setup".into()),
        Err(Error::AccessDenied)
    );
    assert_eq!(
        Github::setup(SetupResponse(HttpResponse { status: 503, body: vec![] }), "R_setup".into()),
        Err(Error::Unavailable)
    );
}


#[test]
fn selected_folder_ignores_sibling_blobs_and_keeps_write_and_delete_boundaries() {
    let http = HttpFixture::new();
    http.0.borrow_mut().visibility = "PUBLIC";
    let folder = FolderScope::parse("notes").unwrap();
    let mut adapter = http.adapter().in_folder(Some(folder.clone()));
    let scope = Repository { provider: "github".into(), id: REPO.into(), branch: BRANCH.into() };
    let head = adapter.head(&scope).unwrap();
    adapter.verify_folder().unwrap();
    assert!(http.0.borrow().blobs_read.is_empty(), "selection must not fetch note bytes");
    let inventory = adapter.notes_at(&scope, &head).unwrap();
    assert_eq!(inventory.iter().map(|note| note.path.as_str()).collect::<Vec<_>>(), [NOTE]);
    assert_eq!(http.0.borrow().blobs_read, [object_digest("blob", ORIGINAL.as_bytes())]);
    assert_eq!(adapter.compare_and_commit(&scope, &head, OTHER, b"# Accidental write"), Err(Error::WrongScope));
    assert!(http.0.borrow().attempts.is_empty());

    let mut db = Connection::open_in_memory().unwrap();
    let mut library = library(&mut db);
    local_edit(&mut library, &mut adapter);
    assert_eq!(library.sync_once(&mut adapter, NOTE).unwrap(), SyncStatus::Confirmed);
    assert_eq!(http.0.borrow().notes[OTHER], "# Other\n");
    assert_eq!(http.0.borrow().commits, 1);
    assert_eq!(http.0.borrow().notes[NOTE], EDIT);

    let mut editor = library.open_editor(NOTE).unwrap();
    library.save_editor(&mut editor, b"# Unsent").unwrap();
    http.0.borrow_mut().change(NOTE, None);
    let head = adapter.head(&scope).unwrap();
    assert_eq!(adapter.verify_folder(), Err(Error::MissingFolder));
    assert_eq!(library.sync_once(&mut adapter, NOTE).unwrap(), SyncStatus::Conflict(Conflict::RemoteDeleted));
    assert_eq!(library.open_editor(NOTE).unwrap().markdown.unwrap(), b"# Unsent");
    assert_eq!(adapter.compare_and_commit(&scope, &head, NOTE, b"# Unexpected recreation"), Err(Error::MissingFolder));
    assert_eq!(http.0.borrow().commits, 1);
    assert!(FolderScope::parse(".GitHub/workflows").is_err());
    assert!(FolderScope::parse("notes/../elsewhere").is_err());
    assert!(!folder.contains("notes-sibling/note.md"));
}

#[test]
fn android_fixture_can_verify_and_read_exact_folder() {
    let dir = tempfile::tempdir().unwrap();
    let http = android_mock::MockHttp::open(&dir.path().join("remote.sqlite"), uuid::Uuid::new_v4(),
        android_mock::Branch::Main, android_mock::Link::Connected).unwrap();
    let scope = Repository { provider: "github".into(), id: android_mock::MOCK_REPO_ID.into(), branch:"main".into() };
    let mut git = Github::new(http, scope.id.clone(), scope.branch.clone()).unwrap()
        .in_folder(Some(FolderScope::parse("Journal").unwrap()));
    let head = git.head(&scope).unwrap();
    git.verify_folder().unwrap();
    let notes = git.notes_at(&scope,&head).unwrap();
    assert_eq!(notes.len(), 3);
    assert!(notes.iter().all(|note| note.path.starts_with("Journal/")));

    let mut root = git.in_folder(None);
    let head = root.head(&scope).unwrap();
    let notes = root.notes_at(&scope, &head).unwrap();
    assert!(notes.iter().any(|note| note.path == "Journal/plan.md"));
    assert!(!notes.iter().any(|note| note.path.starts_with(".github/")));
    assert!(matches!(
        root.compare_and_commit(&scope, &head, ".github/control.md", b"must stay unchanged"),
        Err(Error::UnsafePath)
    ));
}

#[test]
fn empty_library_setup_checks_the_exact_grant_and_reconciles_a_lost_reply() {
    struct EmptyRepo<'a> {
        visibility: &'static str,
        permission: &'static str,
        name: &'static str,
        has_branch: bool,
        writes: &'a mut usize,
        accepts_write: bool,
    }
    impl GraphqlHttp for EmptyRepo<'_> {
        fn post(&mut self, body: &[u8], _: usize) -> Result<HttpResponse, HttpError> {
            let query: Value = serde_json::from_slice(body).unwrap();
            assert_eq!(query["variables"]["repo"], "R_setup");
            let default = self.has_branch.then(|| json!({"name":"trunk"}));
            let nodes = if self.has_branch {
                json!([{"name":"trunk","prefix":"refs/heads/"}])
            } else {
                json!([])
            };
            Ok(HttpResponse {status: 200, body: serde_json::to_vec(&json!({
                "data":{"viewer":{"login":"sample"},"node":{
                    "id":"R_setup","visibility":self.visibility,"viewerPermission":self.permission,
                    "nameWithOwner":self.name,"defaultBranchRef":default,
                    "refs":{"nodes":nodes,"pageInfo":{"hasNextPage":false,"endCursor":null}}
                }}
            })).unwrap()})
        }
        fn create_starter_note(&mut self, owner: &str, name: &str) -> Result<u16, HttpError> {
            assert_eq!((owner, name), ("sample", "notes"));
            *self.writes += 1;
            self.has_branch = self.accepts_write;
            Err(HttpError::Interrupted)
        }
    }

    for (visibility, permission, name, has_branch, accepts_write, result, expected_writes) in [
        ("PRIVATE", "WRITE", "sample/notes", false, true, Ok("trunk"), 1),
        ("PRIVATE", "WRITE", "sample/notes", true, true, Ok("trunk"), 0),
        ("PRIVATE", "WRITE", "sample/notes", false, false, Err(Error::Unavailable), 1),
        ("PRIVATE", "WRITE", "sample/renamed", false, true, Err(Error::WrongScope), 0),
        ("PUBLIC", "WRITE", "sample/notes", false, true, Err(Error::WrongScope), 0),
        ("PRIVATE", "READ", "sample/notes", false, true, Err(Error::AccessDenied), 0),
    ] {
        let mut writes = 0;
        let http = EmptyRepo { visibility, permission, name, has_branch, writes: &mut writes, accepts_write };
        let outcome = Github::prepare_empty_library(http, "R_setup".into(), "sample/notes");
        assert_eq!(outcome.map(|catalog| catalog.default_branch.unwrap()), result.map(str::to_owned));
        assert_eq!(writes, expected_writes);
    }
    let starter: Value = serde_json::from_str(STARTER_NOTE_REQUEST).unwrap();
    assert_eq!(starter.as_object().unwrap().len(), 2, "a Contents update SHA or branch override is forbidden");
    assert!(STANDARD.decode(starter["content"].as_str().unwrap()).unwrap().starts_with(b"# Welcome"));
}

#[test]
fn two_folder_scoped_clients_receive_markdown_created_outside_vaultor() {
    const EXTERNAL: &str = "notes/tool.md";
    const ADDED: &str = "# Added by another tool\r\n[[literal]]\r\n";
    const EDITED: &str = "# Edited offline on desktop\r\n[[literal]]\r\n";
    let http = HttpFixture::new();
    let folder = FolderScope::parse("notes").unwrap();
    let mut network = http.adapter().in_folder(Some(folder));
    let fixture = tempfile::tempdir().unwrap();
    let desktop_file = fixture.path().join("desktop.sqlite");
    let android_file = fixture.path().join("android.sqlite");
    let mut desktop = Connection::open(&desktop_file).unwrap();
    let mut android = Connection::open(&android_file).unwrap();
    library(&mut desktop).pull(&mut network).unwrap();
    library(&mut android).pull(&mut network).unwrap();
    assert_eq!(library(&mut android).paths().unwrap(), [NOTE]);

    http.0.borrow_mut().change(EXTERNAL, Some(ADDED));
    library(&mut desktop).pull(&mut network).unwrap();
    library(&mut android).pull(&mut network).unwrap();

    drop(desktop);
    drop(android);
    let mut desktop = Connection::open(&desktop_file).unwrap();
    let mut android = Connection::open(&android_file).unwrap();
    for database in [&mut desktop, &mut android] {
        let mut cached = library(database);
        assert_eq!(cached.search_paths("Added by another tool").unwrap(), [EXTERNAL]);
        assert_eq!(cached.open_editor(NOTE).unwrap().markdown.as_deref(), Some(ORIGINAL.as_bytes()));
        assert_eq!(cached.open_editor(EXTERNAL).unwrap().markdown.as_deref(), Some(ADDED.as_bytes()));
        assert!(!cached.paths().unwrap().iter().any(|path| path == OTHER));
    }

    let mut cached = library(&mut desktop);
    let mut note = cached.open_editor(EXTERNAL).unwrap();
    cached.save_editor(&mut note, EDITED.as_bytes()).unwrap();
    assert_eq!(http.0.borrow().commits, 0);
    assert_eq!(http.0.borrow().notes[EXTERNAL], ADDED);
    assert_eq!(cached.sync_once(&mut network, EXTERNAL).unwrap(), SyncStatus::Confirmed);
    assert_eq!(http.0.borrow().commits, 1);
    assert_eq!(http.0.borrow().notes[OTHER], "# Other\n");

    library(&mut android).pull(&mut network).unwrap();
    drop(android);
    let mut android = Connection::open(&android_file).unwrap();
    let mut cached = library(&mut android);
    assert_eq!(cached.search_paths("Edited offline").unwrap(), [EXTERNAL]);
    assert_eq!(cached.open_editor(EXTERNAL).unwrap().markdown.as_deref(), Some(EDITED.as_bytes()));
}
