//! Portable local domain. No Tauri types, HTTP, process launch or renderer-owned SQL.
use fs2::FileExt;
use rusqlite::{params, Connection, OpenFlags, Transaction};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    fs::{self, File, OpenOptions},
    path::{Path, PathBuf},
    time::Duration,
};
use uuid::Uuid;

#[derive(Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Request {
    Open {
        path: String,
    },
    New {
        path: String,
    },
    Snapshot,
    Session { path:String, value:Value },
    Behavior { path:String, value:Value },
    Preferences { value: Option<Value> },
    Media {
        request: Value,
        workspace: Option<String>,
    },
    Reviews {
        path: String,
        request: crate::reviews::Request,
    },
    Organization {
        request: crate::organization::Request,
    },
    Highlights {
        request: crate::highlights::Request,
    },
    WritingData {
        request: crate::writing::StorageRequest,
    },
    Linked {
        request: crate::linked::Request,
    },
    List {
        collection: Option<String>,
        cursor: Option<crate::library::Cursor>,
        limit: Option<u32>,
    },
    Search {
        options: crate::search::SearchOptions,
        cursor: Option<crate::search::SearchCursor>,
        limit: Option<u32>,
    },
    CreateCollection {
        name: String,
        #[serde(rename = "parentId")]
        parent_id: Option<String>,
    },
    UpdateCollection {
        id: String,
        name: String,
        #[serde(rename = "parentId")]
        parent_id: Option<String>,
    },
    Membership {
        id: String,
        add: Option<String>,
        remove: Option<String>,
    },
    BulkMembership {
        ids: Vec<String>,
        add: Option<String>,
        remove: Option<String>,
    },
    Memberships {
        id: String,
    },
    CreateNote {
        title: String,
        collection: Option<String>,
    },
    Read {
        id: String,
    },
    Save {
        id: String,
        revision: i64,
        title: String,
        content: Value,
        proof: Option<crate::editing::Proof>,
    },
    CommitDraft {
        id: String,
        revision: i64,
        proof: crate::editing::Proof,
    },
    Draft {
        id: String,
        #[serde(rename = "baseRevision")]
        base_revision: i64,
        token: String,
        sequence: i64,
        title: String,
        content: Value,
    },
    Drafts,
    ReadDraft {
        id: String,
    },
    DiscardDraft {
        id: String,
        token: String,
        sequence: i64,
    },
    RebaseDraft {
        id: String,
        token: String,
        sequence: i64,
        revision: i64,
    },
    Setting {
        key: String,
        value: Value,
    },
}
pub struct Workspace {
    pub(crate) db: Connection,
    pub(crate) root: PathBuf,
    _lock: File,
}
pub(crate) fn error(e: impl std::fmt::Display) -> String {
    e.to_string()
}
pub(crate) const STAGE_PREFIX: &str = ".vaultor-stage-";

pub(crate) fn is_stage_path(path: &Path) -> bool {
    path.file_name()
        .and_then(|name| name.to_str())
        .is_some_and(|name| {
            name.to_ascii_lowercase()
                .strip_prefix(STAGE_PREFIX)
                .is_some_and(|id| Uuid::parse_str(id).is_ok())
        })
}
pub(crate) fn title(value: &str) -> Result<&str, String> {
    let value = value.trim();
    if value.is_empty() || value.chars().count() > 240 {
        return Err("Name must contain 1–240 characters".into());
    }
    Ok(value)
}
pub(crate) fn insert_note(tx: &Transaction<'_>, name: &str, collection: Option<&str>) -> Result<String, String> {
    let name = title(name)?;
    let id = Uuid::new_v4().to_string();
    tx.execute(
        "INSERT INTO resources(id,title,content) VALUES(?1,?2,?3)",
        params![id, name, r#"{"type":"doc","content":[{"type":"paragraph"}]}"#],
    ).map_err(error)?;
    if let Some(collection) = collection {
        tx.execute("INSERT INTO memberships VALUES(?1,?2)", params![id, collection]).map_err(error)?;
    }
    Ok(id)
}
impl Workspace {
    pub fn is_path(&self, path: &Path) -> bool {
        path.canonicalize().is_ok_and(|p| p == self.root)
    }
    pub fn open(root: &Path) -> Result<Self, String> {
        Self::open_workspace(root, true, false)
    }

    pub(crate) fn open_existing(root: &Path) -> Result<Self, String> {
        Self::open_workspace(root, false, false)
    }

    pub(crate) fn open_restore_stage(root: &Path) -> Result<Self, String> {
        Self::open_workspace(root, true, true)
    }

    fn open_workspace(root: &Path, initialize: bool, restoring: bool) -> Result<Self, String> {
        if !restoring && is_stage_path(root) {
            return Err("Restore staging folders cannot be opened directly".into());
        }
        if initialize {
            fs::create_dir_all(root).map_err(error)?;
        }
        let root = root.canonicalize().map_err(error)?;
        if !restoring && is_stage_path(&root) {
            return Err("Restore staging folders cannot be opened directly".into());
        }
        let marker = root.join("vaultor-next.json");
        let existing = marker.try_exists().map_err(error)?;
        let database = root.join("workspace.sqlite3");
        if existing {
            crate::transfers::plain_file(&marker)?;
            let metadata: Value =
                serde_json::from_slice(&fs::read(&marker).map_err(error)?).map_err(error)?;
            if metadata != json!({"format": "vaultor-next", "version": 2}) {
                return Err("M2 requires a new empty workspace or an M2 workspace. M1 data is not migrated.".into());
            }
        } else {
            if !initialize {
                return Err("Workspace marker is missing. Select an existing Vaultor Next workspace.".into());
            }
            if fs::read_dir(&root).map_err(error)?.next().is_some() {
                return Err("Choose an empty directory or an existing Vaultor Next workspace. Legacy workspaces are not supported.".into());
            }
            OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&marker)
                .map_err(error)?;
            fs::write(
                &marker,
                serde_json::to_vec(&json!({"format":"vaultor-next","version":2})).unwrap(),
            )
            .map_err(error)?;
        }
        let lock = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(root.join("workspace.lock"))
            .map_err(error)?;
        lock.try_lock_exclusive()
            .map_err(|_| "Workspace is already open in another process".to_string())?;
        let mut db = if existing {
            crate::transfers::plain_file_with_limit(&database, u64::MAX)
                .map_err(|_| "Vaultor workspace database is missing or unsafe. Restore the workspace from a verified copy.".to_string())?;
            Connection::open_with_flags(&database, OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX)
        } else {
            Connection::open(&database)
        }.map_err(error)?;
        db.busy_timeout(Duration::from_secs(3)).map_err(error)?;
        let version: i64 = db
            .pragma_query_value(None, "user_version", |r| r.get(0))
            .map_err(error)?;
        if version != 2 && (existing || version != 0) {
            return Err("Unsupported SQLite workspace version".into());
        }
        db.execute_batch("PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
            BEGIN IMMEDIATE;
            CREATE TABLE IF NOT EXISTS collections(id TEXT PRIMARY KEY, name TEXT NOT NULL, normalized TEXT NOT NULL, parent_id TEXT REFERENCES collections(id));
            CREATE UNIQUE INDEX IF NOT EXISTS collection_name ON collections(COALESCE(parent_id,''),normalized);
            CREATE TABLE IF NOT EXISTS resources(seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, title TEXT NOT NULL, content TEXT NOT NULL CHECK(json_valid(content)), revision INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL DEFAULT(strftime('%Y-%m-%dT%H:%M:%fZ','now')));
            CREATE TABLE IF NOT EXISTS memberships(resource_id TEXT NOT NULL REFERENCES resources(id), collection_id TEXT NOT NULL REFERENCES collections(id), PRIMARY KEY(resource_id,collection_id));
            CREATE INDEX IF NOT EXISTS membership_collection ON memberships(collection_id,resource_id);
            CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL CHECK(json_valid(value)));
            CREATE TABLE IF NOT EXISTS drafts(resource_id TEXT PRIMARY KEY REFERENCES resources(id), base_revision INTEGER NOT NULL, token TEXT NOT NULL, sequence INTEGER NOT NULL, title TEXT NOT NULL, content TEXT NOT NULL CHECK(json_valid(content)), updated_at TEXT NOT NULL DEFAULT(strftime('%Y-%m-%dT%H:%M:%fZ','now')));
            PRAGMA user_version=2; COMMIT;").map_err(error)?;
        crate::transfers::initialize(&db)?;
        crate::search::initialize(&mut db)?;
        crate::file_text::initialize(&db)?;
        crate::linked::initialize(&db)?;
        crate::organization::initialize(&db)?;
        crate::media::initialize(&db)?;
        crate::references::initialize(&db)?;
        crate::highlights::initialize(&db)?;
        crate::writing::initialize(&db)?;
        crate::reviews::initialize(&db)?;
        #[cfg(feature = "host")]
        crate::host::initialize_browser(&db)?;
        Ok(Self {
            db,
            root,
            _lock: lock,
        })
    }
    pub fn execute(&mut self, request: Request) -> Result<Value, String> {
        match request {
            Request::Open { .. } | Request::New { .. } => Err("Open belongs to workspace lifecycle".into()),
            Request::Linked { request } => self.linked(request),
            Request::Organization {request} => self.organization(request),
            Request::Highlights { request } => self.highlights(request),
            Request::WritingData { request } => self.writing_data(request),
            Request::Media {request,workspace} => {
                if workspace.is_some_and(|path| !self.is_path(Path::new(&path))) {
                    return Err("Workspace changed; resource operation refused".into());
                }
                self.media(request)
            },
            Request::Reviews {path,request} => {
                if !self.is_path(Path::new(&path)) { return Err("Workspace changed; Review request refused".into()); }
                self.reviews(request)
            },
            Request::Snapshot => {
                let mut stmt = self.db.prepare("SELECT c.id,c.name,c.parent_id,COUNT(CASE WHEN COALESCE(s.trashed,0)=0 AND v.id IS NOT NULL THEN m.resource_id END),COALESCE((SELECT pinned FROM collection_state WHERE collection_id=c.id),0) FROM collections c LEFT JOIN memberships m ON m.collection_id=c.id LEFT JOIN resource_state s ON s.resource_id=m.resource_id LEFT JOIN visible_resources v ON v.id=m.resource_id GROUP BY c.id ORDER BY c.normalized,c.id").map_err(error)?;
                let collections = stmt.query_map([], |r| Ok(json!({"id":r.get::<_,String>(0)?,"name":r.get::<_,String>(1)?,"parentId":r.get::<_,Option<String>>(2)?,"count":r.get::<_,i64>(3)?,"pinned":r.get::<_,bool>(4)?}))).map_err(error)?.collect::<Result<Vec<_>,_>>().map_err(error)?;
                let mut stmt = self.db.prepare("SELECT key,value FROM settings").map_err(error)?;
                let settings = stmt.query_map([], |r| Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?))).map_err(error)?.collect::<Result<Vec<_>,_>>().map_err(error)?;
                let settings: serde_json::Map<String,Value> = settings.into_iter().map(|(k,v)| Ok((k,serde_json::from_str(&v).map_err(error)?))).collect::<Result<_,String>>()?;
                Ok(json!({"path":self.root,"collections":collections,"settings":settings}))
            },
            Request::List { collection, cursor, limit } => self.list(collection, cursor, limit),
            Request::Search { options, cursor, limit } => self.search(options, cursor, limit),
            Request::CreateCollection { name, parent_id } => self.collection(None, name, parent_id),
            Request::UpdateCollection { id, name, parent_id } => self.collection(Some(id), name, parent_id),
            Request::Membership { id, add, remove } => self.membership(id, add, remove),
            Request::BulkMembership { ids, add, remove } => self.bulk_membership(ids, add, remove),
            Request::Memberships { id } => self.memberships(id),
            Request::CreateNote { title: name, collection } => {
                let tx = self.db.transaction().map_err(error)?;
                let id = insert_note(&tx, &name, collection.as_deref())?;
                tx.commit().map_err(error)?;
                self.execute(Request::Read { id })
            },
            Request::Read { id } => self.db.query_row("SELECT id,title,content,revision FROM resources WHERE id=?1 AND id NOT LIKE 'linked:%' AND NOT EXISTS(SELECT 1 FROM resource_state WHERE resource_id=resources.id AND trashed=1)", [&id], |r| {
                Ok(json!({"id":r.get::<_,String>(0)?,"title":r.get::<_,String>(1)?,"content":r.get::<_,String>(2)?,"revision":r.get::<_,i64>(3)?}))
            }).map_err(error).and_then(|mut value| { value["content"] = serde_json::from_str(value["content"].as_str().unwrap()).map_err(error)?; let mut q=self.db.prepare("SELECT collection_id FROM memberships WHERE resource_id=?1 ORDER BY collection_id").map_err(error)?; value["collections"]=json!(q.query_map([&id],|r|r.get::<_,String>(0)).map_err(error)?.collect::<Result<Vec<_>,_>>().map_err(error)?); value["kind"]=self.db.query_row("SELECT kind FROM managed_originals WHERE resource_id=?1",[&id],|r|r.get::<_,String>(0)).map(Value::String).unwrap_or(json!("note")); Ok(value) }),
            Request::Save { id, revision, title, content, proof } => self.save(id, revision, title, content, proof),
            Request::CommitDraft { id, revision, proof } => self.commit_draft(id, revision, proof),
            Request::Draft { id, base_revision, token, sequence, title, content } => self.draft(id,base_revision,token,sequence,title,content),
            Request::Drafts => self.drafts(),
            Request::ReadDraft { id } => self.read_draft(id),
            Request::DiscardDraft { id, token, sequence } => self.discard_draft(id,token,sequence),
            Request::RebaseDraft { id, token, sequence, revision } => self.rebase_draft(id,token,sequence,revision),
            Request::Setting { key, value } => {
                let valid = match key.as_str() {
                    "theme" => [json!("light"), json!("dark"), json!("oled")].contains(&value),
                    "session" => value.is_object() && value.to_string().len() <= 32768,
                    "highlightAliases" => crate::desktop::validate_highlight_aliases(&value).is_ok(),
                    "writingConfig" => crate::desktop::validate_writing_config(&value).is_ok(),
                    _ => false,
                };
                if !valid {
                    return Err("Unsupported setting".into());
                }
                self.db.execute("INSERT INTO settings VALUES(?1,?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value",params![key,value.to_string()]).map_err(error)?;
                Ok(Value::Null)
            },
            Request::Behavior {path,value} => {
                if !self.is_path(Path::new(&path)){return Err("Workspace changed; behavior refused".into());}
                crate::desktop::validate_behavior(&value)?;
                self.db.execute("INSERT INTO settings VALUES('behavior',?1) ON CONFLICT(key) DO UPDATE SET value=excluded.value",[value.to_string()]).map_err(error)?;
                Ok(Value::Null)
            },
            Request::Session {path,value} => {if !self.is_path(Path::new(&path)){return Err("Workspace changed; session refused".into());}self.execute(Request::Setting{key:"session".into(),value})},
            Request::Preferences { .. } => Err("Preferences belong to the application profile".into()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn collection_counts_include_direct_active_memberships_only() {
        let temp = tempfile::tempdir().unwrap();
        let mut w = Workspace::open(temp.path()).unwrap();
        let parent=w.execute(Request::CreateCollection{name:"Parent".into(),parent_id:None}).unwrap();
        let child=w.execute(Request::CreateCollection{name:"Child".into(),parent_id:Some(parent["id"].as_str().unwrap().into())}).unwrap();
        let n=w.execute(Request::CreateNote{title:"Note".into(),collection:Some(child["id"].as_str().unwrap().into())}).unwrap();
        let snapshot=w.execute(Request::Snapshot).unwrap();
        let count=|id:&Value| snapshot["collections"].as_array().unwrap().iter().find(|c|c["id"]==id["id"]).unwrap()["count"].as_i64().unwrap();
        assert_eq!(count(&parent),0); assert_eq!(count(&child),1);
        w.db.execute("INSERT INTO resource_state(resource_id,trashed) VALUES(?1,1)",[n["id"].as_str().unwrap()]).unwrap();
        let snapshot=w.execute(Request::Snapshot).unwrap();
        assert!(snapshot["collections"].as_array().unwrap().iter().all(|c|c["count"]==0));
    }
    #[test]
    fn transactions_revisions_restart_and_ownership() {
        let temp = tempfile::tempdir().unwrap();
        let mut w = Workspace::open(temp.path()).unwrap();
        assert!(Workspace::open(temp.path()).is_err());
        let c = w
            .execute(Request::CreateCollection {
                name: "Research".into(),
                parent_id: None,
            })
            .unwrap();
        assert!(w
            .execute(Request::CreateCollection {
                name: " research ".into(),
                parent_id: None
            })
            .is_err());
        assert!(w
            .execute(Request::CreateNote {
                title: "Rollback".into(),
                collection: Some("missing".into())
            })
            .is_err());
        let n = w
            .execute(Request::CreateNote {
                title: "Note".into(),
                collection: Some(c["id"].as_str().unwrap().into()),
            })
            .unwrap();
        let id = n["id"].as_str().unwrap().to_string();
        let doc = json!({"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"Persisted λ"}]}]});
        w.execute(Request::Save {
            id: id.clone(),
            revision: 1,
            title: "Edited".into(),
            content: doc.clone(),
            proof: None,
        })
        .unwrap();
        assert!(w
            .execute(Request::Save {
                id: id.clone(),
                revision: 1,
                title: "Stale".into(),
                content: doc.clone(),
                proof: None
            })
            .is_err());
        w.execute(Request::Setting {
            key: "theme".into(),
            value: json!("dark"),
        })
        .unwrap();
        drop(w);
        let mut w = Workspace::open(temp.path()).unwrap();
        let saved = w.execute(Request::Read { id }).unwrap();
        assert_eq!(saved["content"], doc);
        assert_eq!(saved["revision"], 2);
        assert_eq!(saved["title"], "Edited");
        assert_eq!(
            w.execute(Request::List {
                collection: None,
                cursor: None,
                limit: None
            })
            .unwrap()["items"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
        assert_eq!(
            w.execute(Request::Snapshot).unwrap()["settings"]["theme"],
            "dark"
        );
    }
    #[test]
    fn refuses_unowned_storage_and_invalid_documents() {
        let temp = tempfile::tempdir().unwrap();
        fs::write(temp.path().join("external.md"), "untouched").unwrap();
        assert!(Workspace::open(temp.path()).is_err());
        assert_eq!(
            fs::read_to_string(temp.path().join("external.md")).unwrap(),
            "untouched"
        );
        assert!(!temp.path().join("workspace.sqlite3").exists());
    }

    #[test]
    fn marked_workspace_never_initializes_a_missing_or_empty_database() {
        let temp = tempfile::tempdir().unwrap();
        drop(Workspace::open(temp.path()).unwrap());
        let db = temp.path().join("workspace.sqlite3");
        fs::rename(&db, temp.path().join("preserved.sqlite3")).unwrap();
        assert!(Workspace::open(temp.path()).is_err());
        assert!(!db.exists());
        fs::write(&db, []).unwrap();
        assert!(Workspace::open(temp.path()).is_err());
        assert_eq!(fs::metadata(db).unwrap().len(), 0);
    }
}
