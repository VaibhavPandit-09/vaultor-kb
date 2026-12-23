//! Disposable GraphQL responder. It never opens a socket or accepts a credential.
use super::{
    object_digest, tree_digest, Entry, GraphqlHttp, HttpError, HttpResponse, BLOB, COMMIT, HEAD,
    DIRECTORY, PLAIN_FILE, SETUP, TREE,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use rusqlite::{params, Connection, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{collections::BTreeMap, path::Path};
use uuid::Uuid;

pub const MOCK_REPO_ID: &str = "R_vaultor_disposable_notes";

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Branch {
    Main,
    Review,
}

impl Branch {
    pub fn name(self) -> &'static str {
        match self {
            Self::Main => "main",
            Self::Review => "review",
        }
    }

    fn node(self) -> &'static str {
        match self {
            Self::Main => "REF_vaultor_fixture_main",
            Self::Review => "REF_vaultor_fixture_review",
        }
    }
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Link {
    #[default]
    Disconnected,
    Connected,
    Offline,
    ReconnectRequired,
    Revoked,
}

#[derive(Serialize, Deserialize)]
struct Remote {
    revision: u64,
    notes: BTreeMap<String, String>,
    lose_reply: bool,
    #[serde(default)]
    incomplete_snapshot: bool,
}

pub struct MockHttp {
    public:bool,
    db: Connection,
    workspace: String,
    branch: Branch,
    link: Link,
}

impl MockHttp {
    pub fn open(
        path: &Path,
        workspace: Uuid,
        branch: Branch,
        link: Link,
    ) -> rusqlite::Result<Self> {
        let db = Connection::open(path)?;
        db.execute_batch(
            "CREATE TABLE IF NOT EXISTS github_mock_branches (
                workspace TEXT NOT NULL, branch TEXT NOT NULL, payload TEXT NOT NULL,
                PRIMARY KEY (workspace, branch)
            );",
        )?;
        let workspace = workspace.to_string();
        let plan = match branch {
            Branch::Main => "# Project plan\n\nSynthetic project notes.\n",
            Branch::Review => "# Review plan\n\nIndependent fixture branch.\n",
        };
        let initial = Remote {
            revision: 1,
            notes: BTreeMap::from([
                ("plan.md".into(), plan.into()),
                ("Journal/plan.md".into(), "# SyntheticJournalBody".into()),
                ("Journal/other.md".into(), "# Separate note".into()),
                (
                    "Journal/Nested/field-notes.md".into(),
                    "# Field notes\n\nExternal **fixture note**.\n".into(),
                ),
                ("Journal-old/plan.md".into(), "# SyntheticJournalBody sibling".into()),
                (".github/control.md".into(), "# SyntheticJournalBody control".into()),
                (
                    "checklist.md".into(),
                    "# Checklist\n\n- [ ] Review sample\n".into(),
                ),
            ]),
            lose_reply: false,
            incomplete_snapshot: false,
        };
        db.execute(
            "INSERT INTO github_mock_branches (workspace, branch, payload)
             VALUES (?1, ?2, ?3) ON CONFLICT (workspace, branch) DO NOTHING",
            params![workspace, branch.name(), json!(initial).to_string()],
        )?;
        Ok(Self {
            db,
            workspace,
            branch,
            link,public:false,
        })
    }

    pub fn public_fixture(mut self,public:bool)->Self{self.public=public; self}

    pub fn compete(&mut self, path: &str) -> Result<(), HttpError> {
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| HttpError::Interrupted)?;
        let mut remote = read(&tx, &self.workspace, self.branch)?;
        if !remote.notes.contains_key(path) {
            return Err(HttpError::Interrupted);
        }
        remote.revision += 1;
        remote.notes.insert(
            path.into(),
            format!("# Competing fixture edit {}\n", remote.revision),
        );
        write(&tx, &self.workspace, self.branch, &remote)?;
        tx.commit().map_err(|_| HttpError::Interrupted)
    }

    pub fn toggle_incomplete_snapshot(&mut self) -> Result<(), HttpError> {
        let mut remote = read(&self.db, &self.workspace, self.branch)?;
        remote.incomplete_snapshot = !remote.incomplete_snapshot;
        write(&self.db, &self.workspace, self.branch, &remote)
    }

    pub fn lose_reply(&mut self) -> Result<(), HttpError> {
        let mut remote = read(&self.db, &self.workspace, self.branch)?;
        remote.lose_reply = true;
        write(&self.db, &self.workspace, self.branch, &remote)
    }

    fn commit(&mut self, input: &Value) -> Result<HttpResponse, HttpError> {
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| HttpError::Interrupted)?;
        let mut remote = read(&tx, &self.workspace, self.branch)?;
        let parent = revision(self.branch, remote.revision);
        if input["branch"] != json!({"id": self.branch.node()})
            || input["expectedHeadOid"].as_str() != Some(&parent)
        {
            return graphql_error("STALE_DATA");
        }
        let changes = &input["fileChanges"];
        let Some(additions) = changes["additions"]
            .as_array()
            .filter(|items| items.len() == 1)
        else {
            return graphql_error("BAD_USER_INPUT");
        };
        let Some(path) = additions[0]["path"].as_str() else {
            return graphql_error("BAD_USER_INPUT");
        };
        if changes.as_object().is_none_or(|value| value.len() != 1)
            || !remote.notes.contains_key(path)
        {
            return graphql_error("BAD_USER_INPUT");
        }
        let notes = additions[0]["contents"]
            .as_str()
            .and_then(|value| STANDARD.decode(value).ok())
            .and_then(|bytes| String::from_utf8(bytes).ok())
            .ok_or(HttpError::Interrupted)?;
        remote.notes.insert(path.into(), notes);
        remote.revision += 1;
        let lost = std::mem::take(&mut remote.lose_reply);
        write(&tx, &self.workspace, self.branch, &remote)?;
        tx.commit().map_err(|_| HttpError::Interrupted)?;
        if lost {
            return Err(HttpError::Interrupted);
        }
        reply(json!({"data":{"createCommitOnBranch":{
            "ref":{"id":self.branch.node()},
            "commit":{"oid":revision(self.branch, remote.revision),"parents":{"totalCount":1,"nodes":[{"oid":parent}]}}
        }}}))
    }
}

impl GraphqlHttp for MockHttp {
    fn post(&mut self, body: &[u8], max_response: usize) -> Result<HttpResponse, HttpError> {
        match self.link {
            Link::Revoked => {
                return Ok(HttpResponse {
                    status: 403,
                    body: vec![],
                })
            }
            Link::Offline | Link::Disconnected | Link::ReconnectRequired => {
                return Err(HttpError::Interrupted)
            }
            Link::Connected => {}
        }
        let request: Value = serde_json::from_slice(body).map_err(|_| HttpError::Interrupted)?;
        let query = request["query"].as_str().ok_or(HttpError::Interrupted)?;
        let variables = &request["variables"];
        if query == COMMIT {
            return self.commit(&variables["input"]);
        }
        let node_id=if self.public {"R_vaultor_public_notes"}else{MOCK_REPO_ID};
        if variables["repo"].as_str() != Some(node_id) {
            return graphql_error("NOT_FOUND");
        }
        if query == SETUP {
            let (name, next) = match &variables["after"] {
                Value::Null => ("main", true),
                Value::String(cursor) if cursor == "review-page" => ("review", false),
                _ => return graphql_error("NOT_FOUND"),
            };
            return graphql_response(json!({"data":{"viewer":{"login":"disposable-user"}, "node":{
                "id":MOCK_REPO_ID,"visibility":"PRIVATE","viewerPermission":"WRITE",
                "nameWithOwner":"disposable-user/notes-sandbox","defaultBranchRef":{"name":"main"},
                "refs":{"nodes":[{"name":name,"prefix":"refs/heads/"}],
                    "pageInfo":{"hasNextPage":next,"endCursor":next.then_some("review-page")}}
            }}}), max_response);
        }
        let remote = read(&self.db, &self.workspace, self.branch)?;
        let mut pending = BTreeMap::from([(String::new(), Vec::new())]);
        let mut blobs = BTreeMap::new();
        for (path, text) in &remote.notes {
            let (parent, name) = path.rsplit_once('/').unwrap_or(("", path));
            let oid = object_digest("blob", text.as_bytes());
            blobs.insert(oid.clone(), text);
            pending.entry(parent.into()).or_default().push(mock_entry(name, PLAIN_FILE, oid));
        }
        let mut trees = BTreeMap::new();
        let tree = loop {
            let (directory, entries) = pending.pop_last().ok_or(HttpError::Interrupted)?;
            let oid = tree_digest(&entries).map_err(|_| HttpError::Interrupted)?;
            trees.insert(oid.clone(), entries);
            if directory.is_empty() { break oid; }
            let (parent, name) = directory.rsplit_once('/').unwrap_or(("", &directory));
            pending.entry(parent.into()).or_default().push(mock_entry(name, DIRECTORY, oid));
        };
        let mut node =
            json!({"id":node_id, "visibility":if self.public {"PUBLIC"}else{"PRIVATE"}, "viewerPermission":"WRITE"});
        match query {
            HEAD if variables["ref"].as_str()
                == Some(&format!("refs/heads/{}", self.branch.name())) =>
            {
                node["branch"] = json!({"id":self.branch.node(), "name":self.branch.name(), "prefix":"refs/heads/",
                    "target":{"oid":revision(self.branch,remote.revision),"tree":{"oid":tree}}});
            }
            TREE => {
                let oid = variables["oid"].as_str().ok_or(HttpError::Interrupted)?;
                let Some(entries) = trees.get(oid) else { return graphql_error("NOT_FOUND") };
                let redact = remote.incomplete_snapshot && oid == tree;
                let children: Vec<_> = entries.iter().skip(usize::from(redact)).map(|entry| json!({
                    "name":entry.name, "nameRaw":entry.name_raw, "mode":entry.mode, "oid":entry.oid
                })).collect();
                node["object"] = json!({"oid":oid,"entries":children});
            }
            BLOB => {
                let oid = variables["oid"].as_str().ok_or(HttpError::Interrupted)?;
                let Some(text) = blobs.get(oid) else { return graphql_error("NOT_FOUND") };
                node["object"] = json!({"oid":oid,"byteSize":text.len(),"isTruncated":false,"text":text});
            }
            _ => return graphql_error("NOT_FOUND"),
        }
        let response = reply(json!({"data":{"node":node}}))?;
        if response.body.len() > max_response {
            return Err(HttpError::Limit);
        }
        Ok(response)
    }
}

fn mock_entry(name: &str, mode: u32, oid: String) -> Entry {
    Entry { name: name.into(), name_raw: STANDARD.encode(name), mode, oid }
}

fn revision(branch: Branch, revision: u64) -> String {
    object_digest(
        "commit",
        format!("fixture {} {revision}", branch.name()).as_bytes(),
    )
}

fn read(db: &Connection, workspace: &str, branch: Branch) -> Result<Remote, HttpError> {
    let payload: String = db
        .query_row(
            "SELECT payload FROM github_mock_branches WHERE workspace = ?1 AND branch = ?2",
            params![workspace, branch.name()],
            |row| row.get(0),
        )
        .map_err(|_| HttpError::Interrupted)?;
    serde_json::from_str(&payload).map_err(|_| HttpError::Interrupted)
}

fn write(
    db: &Connection,
    workspace: &str,
    branch: Branch,
    remote: &Remote,
) -> Result<(), HttpError> {
    db.execute(
        "UPDATE github_mock_branches SET payload = ?1 WHERE workspace = ?2 AND branch = ?3",
        params![json!(remote).to_string(), workspace, branch.name()],
    )
    .map_err(|_| HttpError::Interrupted)?;
    Ok(())
}

fn graphql_response(value: Value, limit: usize) -> Result<HttpResponse, HttpError> {
    let body = value.to_string().into_bytes();
    if body.len() > limit {
        return Err(HttpError::Limit);
    }
    Ok(HttpResponse { status: 200, body })
}

fn graphql_error(kind: &str) -> Result<HttpResponse, HttpError> {
    reply(json!({"errors":[{"type":kind}]}))
}

fn reply(value: Value) -> Result<HttpResponse, HttpError> {
    let body = serde_json::to_vec(&value).map_err(|_| HttpError::Interrupted)?;
    Ok(HttpResponse { status: 200, body })
}
