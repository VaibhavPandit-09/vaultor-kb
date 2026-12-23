//! GitHub protocol adapter for the shared offline Synced Library.

use crate::synced_library::{FolderScope, Provider, Publish, Repository, SnapshotNote};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{de::DeserializeOwned, Deserialize};
use serde_json::{json, Value};
use sha1::{Digest, Sha1};
use std::collections::HashSet;

const SETUP: &str = r#"query SyncedSetup($repo: ID!, $after: String) {
    viewer { login }
    node(id: $repo) { ... on Repository { id visibility viewerPermission nameWithOwner
        defaultBranchRef { name }
        refs(refPrefix: "refs/heads/", first: 50, after: $after) {
            nodes { name prefix }
            pageInfo { hasNextPage endCursor }
        }
    } }
}"#;
const HEAD: &str = r#"query SyncedHead($repo: ID!, $ref: String!) {
    node(id: $repo) { ... on Repository { id visibility viewerPermission
        branch: ref(qualifiedName: $ref) { id name prefix
            target { ... on Commit { oid tree { oid } } } }
    } }
}"#;
const TREE: &str = r#"query SyncedTree($repo: ID!, $oid: GitObjectID!) {
    node(id: $repo) { ... on Repository { id visibility viewerPermission
        object(oid: $oid) { ... on Tree { oid entries { name nameRaw mode oid } } }
    } }
}"#;
const BLOB: &str = r#"query SyncedBlob($repo: ID!, $oid: GitObjectID!) {
    node(id: $repo) { ... on Repository { id visibility viewerPermission
        object(oid: $oid) { ... on Blob { oid byteSize isTruncated text } }
    } }
}"#;
const COMMIT: &str = r#"mutation SyncedWrite($input: CreateCommitOnBranchInput!) {
    createCommitOnBranch(input: $input) {
        ref { id }
        commit { oid parents(first: 1) { totalCount nodes { oid } } }
    }
}"#;

/// A first editable note for a newly initialized library.
pub const STARTER_NOTE_REQUEST: &str =
    r#"{"message":"Prepare Vaultor Synced Library","content":"IyBXZWxjb21lIHRvIHlvdXIgU3luY2VkIExpYnJhcnkKCkVkaXQgdGhpcyBub3RlIG9uIGFueSBjb25uZWN0ZWQgZGV2aWNlLiBTYXZlIGNoYW5nZXMgb24geW91ciBkZXZpY2UsIHRoZW4gY2hvb3NlIFN5bmMgbm93IHRvIHNlbmQgdGhlbSB0byB5b3VyIGxpYnJhcnkuCg=="}"#;

const DIRECTORY: u32 = 0o040000;
const PLAIN_FILE: u32 = 0o100644;
const MAX_RESPONSE: usize = 1024 * 1024;
const MAX_NOTE: usize = 128 * 1024;
const MAX_BYTES: usize = 16 * 1024 * 1024;
const MAX_ENTRIES: usize = 4096;
const MAX_DIRECTORIES: usize = 128;
const MAX_NOTES: usize = 512;
const MAX_DEPTH: usize = 16;

#[derive(Debug, PartialEq, Eq)]
pub enum Error {
    WrongScope,
    AccessDenied,
    MissingBranch,
    MissingFolder,
    Unavailable,
    InvalidResponse,
    UnsupportedObject,
    UnsafePath,
    Limit,
}

/// The native client owns authorization. Implementations send one HTTPS POST to
/// https://api.github.com/graphql, without redirects, replay or logging of request bodies.
pub trait GraphqlHttp {
    fn post(&mut self, json: &[u8], max_response: usize) -> Result<HttpResponse, HttpError>;

    /// One create-only Contents request for the fixed starter note.
    fn create_starter_note(&mut self, _owner: &str, _name: &str) -> Result<u16, HttpError> {
        Err(HttpError::Interrupted)
    }
}

pub struct HttpResponse {
    pub status: u16,
    pub body: Vec<u8>,
}

#[derive(Debug, PartialEq, Eq)]
pub enum HttpError {
    Interrupted,
    Limit,
}

/// Bind an already verified, single-repository GitHub App grant to its global node ID
/// and exact branch. The native caller owns grant verification, rotation and revocation.
/// Display metadata only, obtained with the currently verified grant.
#[derive(Debug, serde::Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SetupCatalog {
    pub account: String,
    pub repository: String,
    pub visibility: String,
    pub default_branch: Option<String>,
    pub branches: Vec<String>,
}

fn label(value: &Value) -> Result<String, Error> {
    value.as_str()
        .filter(|text| !text.is_empty() && text.len() <= 255 && !text.chars().any(char::is_control))
        .map(str::to_owned)
        .ok_or(Error::InvalidResponse)
}

fn branch_name(value: &Value) -> Result<String, Error> {
    value.as_str().filter(|name| valid_branch(name)).map(str::to_owned).ok_or(Error::InvalidResponse)
}

fn valid_branch(branch: &str) -> bool {
    !branch.is_empty()
        && branch.len() <= 255
        && !branch.starts_with("refs/")
        && !branch.chars().any(|ch| ch.is_whitespace() || ch.is_control())
}

pub struct Github<T> {
    http: T,
    repository_id: String,
    branch: String,
    head: Option<Branch>,
    folder: Option<FolderScope>,
}

#[derive(Deserialize)]
struct Branch {
    id: String,
    name: String,
    prefix: String,
    target: Head,
}

#[derive(Deserialize)]
struct Head {
    oid: String,
    tree: ObjectId,
}

#[derive(Deserialize)]
struct ObjectId {
    oid: String,
}

#[derive(Deserialize)]
struct Tree {
    oid: String,
    entries: Vec<Entry>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Entry {
    name: String,
    name_raw: String,
    mode: u32,
    oid: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Blob {
    oid: String,
    byte_size: usize,
    is_truncated: bool,
    text: String,
}

#[derive(Deserialize)]
struct Envelope {
    data: Option<Value>,
    #[serde(default)]
    errors: Vec<GraphqlError>,
}

#[derive(Deserialize)]
struct GraphqlError {
    #[serde(rename = "type")]
    kind: Option<String>,
}

impl<T: GraphqlHttp> Github<T> {
    pub fn new(http: T, repository_id: String, branch: String) -> Result<Self, Error> {
        if !valid_node(&repository_id) || !valid_branch(&branch)
        {
            return Err(Error::WrongScope);
        }
        Ok(Self {
            http,
            repository_id,
            branch,
            head: None,
            folder: None,
        })
    }

    pub fn in_folder(mut self, folder: Option<FolderScope>) -> Self {
        self.folder = folder;
        self.head = None;
        self
    }

    /// Verify the chosen folder against the already pinned head without fetching any note.
    pub fn verify_folder(&mut self) -> Result<(), Error> {
        let root = self.head.as_ref().ok_or(Error::WrongScope)?.target.tree.oid.clone();
        self.folder_tree(root)?.ok_or(Error::MissingFolder).map(|_| ())
    }

    /// Use only inside the native authorization callback. No writes or outbox changes.
    pub fn setup(http: T, repository_id: String) -> Result<SetupCatalog, Error> {
        Self::new(http, repository_id, "main".into())?.read_catalog()
    }

    /// Requires the caller to have revalidated the exact selected private repository grant.
    /// Re-read after an uncertain response so a retry never writes a second starter note.
    pub fn prepare_empty_library(http: T, repository_id: String, name: &str) -> Result<SetupCatalog, Error> {
        let (owner, repo) = name.split_once('/').filter(|(owner, repo)| {
            !owner.is_empty() && owner.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
                && !repo.is_empty() && *repo != "." && *repo != ".."
                && repo.bytes().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'.' | b'_' | b'-'))
        }).ok_or(Error::WrongScope)?;
        let mut provider = Self::new(http, repository_id, "main".into())?;
        let before = provider.read_private_catalog(name)?;
        if !before.branches.is_empty() {
            return Ok(before);
        }
        let result = provider.http.create_starter_note(owner, repo);
        let after = provider.read_private_catalog(name)?;
        if !after.branches.is_empty() {
            return Ok(after);
        }
        match result {
            Ok(401 | 403 | 404) => Err(Error::AccessDenied),
            _ => Err(Error::Unavailable),
        }
    }

    fn read_private_catalog(&mut self, name: &str) -> Result<SetupCatalog, Error> {
        let catalog = self.read_catalog()?;
        if catalog.repository != name || catalog.visibility != "PRIVATE" {
            return Err(Error::WrongScope);
        }
        Ok(catalog)
    }

    fn read_catalog(&mut self) -> Result<SetupCatalog, Error> {
        let mut after: Option<String> = None;
        let mut cursors = HashSet::new();
        let mut branches = Vec::new();
        let mut seen = HashSet::new();
        let mut identity = None;
        for _ in 0..10 {
            let data = self.query(SETUP, json!({"repo":self.repository_id, "after":after}))?;
            let repo = &data["node"];
            self.verify_repository(repo)?;
            let account = label(&data["viewer"]["login"])?;
            let repository = label(&repo["nameWithOwner"])?;
            let visibility = label(&repo["visibility"])?;
            let default = match repo.get("defaultBranchRef") {
                Some(Value::Null) => None,
                Some(branch) => Some(branch_name(&branch["name"])?),
                None => return Err(Error::InvalidResponse),
            };
            let page_identity = (account, repository, default, visibility);
            if identity.as_ref().is_some_and(|first| first != &page_identity) {
                return Err(Error::InvalidResponse);
            }
            let refs = &repo["refs"];
            let nodes = refs["nodes"].as_array().ok_or(Error::InvalidResponse)?;
            if nodes.len() > 50 {
                return Err(Error::Limit);
            }
            for node in nodes {
                let name = branch_name(&node["name"])?;
                if node["prefix"].as_str() != Some("refs/heads/") || !seen.insert(name.clone()) {
                    return Err(Error::InvalidResponse);
                }
                branches.push(name);
            }
            let page = &refs["pageInfo"];
            match page["hasNextPage"].as_bool() {
                Some(false) => {
                    let (account, repository, default_branch, visibility) = page_identity;
                    if default_branch.as_ref().is_some_and(|name| !seen.contains(name)) {
                        return Err(Error::InvalidResponse);
                    }
                    return Ok(SetupCatalog { account, repository, visibility, default_branch, branches });
                }
                Some(true) if !nodes.is_empty() => {
                    let cursor = page["endCursor"].as_str()
                        .filter(|value| !value.is_empty() && value.len() <= 1024)
                        .ok_or(Error::InvalidResponse)?;
                    if !cursors.insert(cursor.to_owned()) {
                        return Err(Error::InvalidResponse);
                    }
                    after = Some(cursor.into());
                    identity = Some(page_identity);
                }
                _ => return Err(Error::InvalidResponse),
            }
        }
        Err(Error::Limit)
    }

    fn check_scope(&self, scope: &Repository) -> Result<(), Error> {
        if scope.provider == "github"
            && scope.id == self.repository_id
            && scope.branch == self.branch
        {
            Ok(())
        } else {
            Err(Error::WrongScope)
        }
    }

    fn query(&mut self, query: &str, variables: Value) -> Result<Value, Error> {
        let body = json!({ "query": query, "variables": variables }).to_string();
        let reply = self
            .http
            .post(body.as_bytes(), MAX_RESPONSE)
            .map_err(|error| match error {
                HttpError::Interrupted => Error::Unavailable,
                HttpError::Limit => Error::Limit,
            })?;
        if reply.body.len() > MAX_RESPONSE {
            return Err(Error::Limit);
        }
        match reply.status {
            200 => {}
            401 | 403 | 404 => return Err(Error::AccessDenied),
            429 | 500..=599 => return Err(Error::Unavailable),
            _ => return Err(Error::InvalidResponse),
        }
        let envelope: Envelope =
            serde_json::from_slice(&reply.body).map_err(|_| Error::InvalidResponse)?;
        if !envelope.errors.is_empty() {
            return Err(
                if envelope.errors.iter().any(|error| {
                    matches!(
                        error.kind.as_deref(),
                        Some("FORBIDDEN" | "UNAUTHORIZED" | "NOT_FOUND")
                    )
                }) {
                    Error::AccessDenied
                } else if envelope
                    .errors
                    .iter()
                    .any(|error| error.kind.as_deref() == Some("RATE_LIMITED"))
                {
                    Error::Unavailable
                } else {
                    Error::InvalidResponse
                },
            );
        }
        envelope.data.ok_or(Error::InvalidResponse)
    }

    fn read_repository(&mut self, query: &str, variables: Value) -> Result<Value, Error> {
        let mut data = self.query(query, variables)?;
        let node = data.get_mut("node").ok_or(Error::InvalidResponse)?.take();
        self.verify_repository(&node)?;
        Ok(node)
    }

    fn verify_repository(&self, node: &Value) -> Result<(), Error> {
        if node["id"].as_str() != Some(&self.repository_id)
            || !matches!(node["visibility"].as_str(), Some("PRIVATE" | "PUBLIC"))
            || !matches!(
                node["viewerPermission"].as_str(),
                Some("WRITE" | "MAINTAIN" | "ADMIN")
            )
        {
            return Err(Error::AccessDenied);
        }
        Ok(())
    }

    fn object<O: DeserializeOwned>(&mut self, query: &str, oid: &str) -> Result<O, Error> {
        let mut node =
            self.read_repository(query, json!({ "repo": self.repository_id, "oid": oid }))?;
        serde_json::from_value(node["object"].take()).map_err(|_| Error::InvalidResponse)
    }

    fn read_tree(&mut self, oid: &str) -> Result<Vec<Entry>, Error> {
        let tree: Tree = self.object(TREE, oid)?;
        if tree.entries.len() > MAX_ENTRIES {
            return Err(Error::Limit);
        }
        if tree.oid != oid || tree_digest(&tree.entries)? != oid {
            return Err(Error::InvalidResponse);
        }
        Ok(tree.entries)
    }

    fn read_blob(&mut self, oid: &str) -> Result<Vec<u8>, Error> {
        let blob: Blob = self.object(BLOB, oid)?;
        let bytes = blob.text.into_bytes();
        if blob.is_truncated || blob.byte_size > MAX_NOTE {
            return Err(Error::Limit);
        }
        if blob.oid != oid || blob.byte_size != bytes.len() || object_digest("blob", &bytes) != oid
        {
            return Err(Error::InvalidResponse);
        }
        if bytes.contains(&0) {
            return Err(Error::UnsupportedObject);
        }
        Ok(bytes)
    }

    fn folder_tree(&mut self, mut tree: String) -> Result<Option<String>, Error> {
        let Some(folder) = self.folder.clone() else { return Ok(Some(tree)) };
        for part in folder.path().split('/') {
            let Some(entry) = self.read_tree(&tree)?.into_iter().find(|entry| entry.name == part)
            else { return Ok(None) };
            if entry.mode != DIRECTORY {
                return Err(Error::UnsupportedObject);
            }
            tree = entry.oid;
        }
        Ok(Some(tree))
    }

    /// Check the exact tree again when writing. A new path cannot replace a symlink,
    /// submodule or directory, or turn an existing file ancestor into a directory.
    fn writable_path(&mut self, mut tree: String, path: &str) -> Result<(), Error> {
        let mut parts = path.split('/').peekable();
        while let Some(part) = parts.next() {
            let Some(entry) = self
                .read_tree(&tree)?
                .into_iter()
                .find(|entry| entry.name == part)
            else {
                return Ok(());
            };
            let expected_mode = if parts.peek().is_some() {
                DIRECTORY
            } else {
                PLAIN_FILE
            };
            if entry.mode != expected_mode {
                return Err(Error::UnsupportedObject);
            }
            tree = entry.oid;
        }
        Ok(())
    }
}

impl<T: GraphqlHttp> Provider for Github<T> {
    type Error = Error;

    fn head(&mut self, scope: &Repository) -> Result<String, Error> {
        self.check_scope(scope)?;
        self.head = None;
        let mut node = self.read_repository(
            HEAD,
            json!({
                "repo": self.repository_id, "ref": format!("refs/heads/{}", self.branch),
            }),
        )?;
        let branch = node["branch"].take();
        if branch.is_null() {
            return Err(Error::MissingBranch);
        }
        let branch: Branch = serde_json::from_value(branch).map_err(|_| Error::InvalidResponse)?;
        if branch.name != self.branch
            || branch.prefix != "refs/heads/"
            || !valid_node(&branch.id)
            || !valid_oid(&branch.target.oid)
            || !valid_oid(&branch.target.tree.oid)
        {
            return Err(Error::InvalidResponse);
        }
        let commit = branch.target.oid.clone();
        self.head = Some(branch);
        Ok(commit)
    }

    fn notes_at(&mut self, scope: &Repository, commit: &str) -> Result<Vec<SnapshotNote>, Error> {
        self.check_scope(scope)?;
        let root = self
            .head
            .as_ref()
            .filter(|head| head.target.oid == commit)
            .ok_or(Error::WrongScope)?
            .target
            .tree
            .oid
            .clone();
        let Some(tree) = self.folder_tree(root)? else {
            // A complete pinned traversal proved the folder gone. Outbox entries
            // remain available and are evaluated as deleted remote paths.
            return Ok(Vec::new());
        };
        let prefix = self.folder.as_ref().map(|folder| format!("{}/", folder.path())).unwrap_or_default();
        let mut directories = vec![(prefix, tree)];
        let mut visited = 0;
        let mut entries = 0;
        let mut notes = Vec::new();
        let mut bytes = 0;
        while let Some((prefix, tree)) = directories.pop() {
            visited += 1;
            if visited > MAX_DIRECTORIES {
                return Err(Error::Limit);
            }
            let children = self.read_tree(&tree)?;
            entries += children.len();
            if entries > MAX_ENTRIES {
                return Err(Error::Limit);
            }
            for child in children {
                // This namespace is excluded from the library's write scope.
                if prefix.is_empty() && child.name.eq_ignore_ascii_case(".github") {
                    continue;
                }
                let path = format!("{prefix}{}", child.name);
                if child.mode == DIRECTORY {
                    if path.split('/').count() >= MAX_DEPTH {
                        return Err(Error::Limit);
                    }
                    directories.push((format!("{path}/"), child.oid));
                } else if is_markdown(&path) {
                    if child.mode != PLAIN_FILE {
                        return Err(Error::UnsupportedObject);
                    }
                    validate_path(&path)?;
                    let markdown = self.read_blob(&child.oid)?;
                    bytes += markdown.len();
                    if notes.len() >= MAX_NOTES || bytes > MAX_BYTES {
                        return Err(Error::Limit);
                    }
                    notes.push(SnapshotNote {
                        path,
                        blob: child.oid,
                        markdown,
                    });
                }
            }
        }
        Ok(notes)
    }

    fn compare_and_commit(
        &mut self,
        scope: &Repository,
        expected_head: &str,
        path: &str,
        markdown: &[u8],
    ) -> Result<Publish, Error> {
        self.check_scope(scope)?;
        validate_path(path)?;
        if self.folder.as_ref().is_some_and(|folder| !folder.contains(path)) {
            return Err(Error::WrongScope);
        }
        if markdown.len() > MAX_NOTE {
            return Err(Error::Limit);
        }
        if markdown.contains(&0) || std::str::from_utf8(markdown).is_err() {
            return Err(Error::UnsupportedObject);
        }
        let Some(branch) = self
            .head
            .take()
            .filter(|branch| branch.target.oid == expected_head)
        else {
            return Ok(Publish::HeadChanged);
        };
        if self.folder.is_some() && self.folder_tree(branch.target.tree.oid.clone())?.is_none() {
            return Err(Error::MissingFolder);
        }
        self.writable_path(branch.target.tree.oid, path)?;
        let result = self.query(COMMIT, json!({"input": {
            "branch": {"id": branch.id},
            "expectedHeadOid": expected_head,
            "message": {"headline": "Save Markdown from Vaultor"},
            "fileChanges": {"additions": [{"path": path, "contents": STANDARD.encode(markdown)}]}
        }}));
        let data = match result {
            Ok(value) => value,
            Err(Error::AccessDenied) => return Err(Error::AccessDenied),
            // A GraphQL error, invalid receipt or interrupted reply does not prove which
            // revision won. The coordinator must pull before making another write attempt.
            Err(_) => return Ok(Publish::OutcomeUnknown),
        };
        let write = &data["createCommitOnBranch"];
        let commit = &write["commit"];
        if write["ref"]["id"].as_str() == Some(&branch.id)
            && commit["oid"]
                .as_str()
                .is_some_and(|oid| valid_oid(oid) && oid != expected_head)
            && commit["parents"]["totalCount"].as_u64() == Some(1)
            && commit["parents"]["nodes"][0]["oid"].as_str() == Some(expected_head)
        {
            Ok(Publish::Applied)
        } else {
            Ok(Publish::OutcomeUnknown)
        }
    }
}

pub fn valid_node(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 256
        && value.bytes().all(|byte| {
            byte.is_ascii_alphanumeric() || matches!(byte, b'+' | b'/' | b'=' | b'-' | b'_')
        })
}

fn valid_oid(oid: &str) -> bool {
    oid.len() == 40
        && oid
            .bytes()
            .all(|byte| byte.is_ascii_digit() || matches!(byte, b'a'..=b'f'))
}

fn is_markdown(path: &str) -> bool {
    path.rsplit_once('.')
        .is_some_and(|(_, ext)| ext.eq_ignore_ascii_case("md"))
}

fn valid_component(name: &str) -> bool {
    !matches!(name, "" | "." | "..")
        && !name.eq_ignore_ascii_case(".git")
        && !name.contains(['/', '\\', ':'])
        && !name.chars().any(char::is_control)
}

fn validate_path(path: &str) -> Result<(), Error> {
    if path.len() > 1024
        || !is_markdown(path)
        || path.split('/').count() > MAX_DEPTH
        || !path.split('/').all(valid_component)
        || path
            .split('/')
            .next()
            .is_some_and(|part| part.eq_ignore_ascii_case(".github"))
    {
        return Err(Error::UnsafePath);
    }
    Ok(())
}

fn object_digest(kind: &str, bytes: &[u8]) -> String {
    let mut digest = Sha1::new();
    digest.update(format!("{kind} {}\0", bytes.len()));
    digest.update(bytes);
    format!("{:x}", digest.finalize())
}

fn tree_digest(entries: &[Entry]) -> Result<String, Error> {
    let mut names = HashSet::new();
    let mut records = Vec::with_capacity(entries.len());
    for entry in entries {
        if !valid_component(&entry.name)
            || !names.insert(&entry.name)
            || !valid_oid(&entry.oid)
            || STANDARD.decode(&entry.name_raw).ok().as_deref() != Some(entry.name.as_bytes())
            || !matches!(
                entry.mode,
                DIRECTORY | PLAIN_FILE | 0o100755 | 0o120000 | 0o160000
            )
        {
            return Err(Error::UnsupportedObject);
        }
        let mut sort_key = entry.name.as_bytes().to_vec();
        if entry.mode == DIRECTORY {
            sort_key.push(b'/');
        }
        records.push((sort_key, entry));
    }
    records.sort_unstable_by(|left, right| left.0.cmp(&right.0));
    let mut bytes = Vec::new();
    for (_, entry) in records {
        bytes.extend_from_slice(format!("{:o} {}\0", entry.mode, entry.name).as_bytes());
        for index in (0..40).step_by(2) {
            bytes.push(
                u8::from_str_radix(&entry.oid[index..index + 2], 16)
                    .map_err(|_| Error::InvalidResponse)?,
            );
        }
    }
    Ok(object_digest("tree", &bytes))
}

#[cfg(all(windows, feature = "desktop"))]
pub use windows_http::WindowsGithubHttp;

#[cfg(all(windows, feature = "desktop"))]
mod windows_http {
    use super::{Error, GraphqlHttp, HttpError, HttpResponse};
    use reqwest::{blocking::Client, header, redirect, retry};
    use std::{io::Read, time::Duration};

    pub struct WindowsGithubHttp {
        client: Client,
        authorization: header::HeaderValue,
    }

    impl WindowsGithubHttp {
        /// Used only by a native credential owner on a blocking worker. The caller supplies
        /// a current GitHub App user token for the exact selected notes repository.
        pub fn new(user_token: &str) -> Result<Self, Error> {
            if !user_token.starts_with("ghu_")
                || user_token.len() > 512
                || !user_token
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
            {
                return Err(Error::AccessDenied);
            }
            let mut authorization = header::HeaderValue::from_str(&format!("Bearer {user_token}"))
                .map_err(|_| Error::AccessDenied)?;
            authorization.set_sensitive(true);
            let client = Client::builder()
                .https_only(true)
                .no_proxy()
                .redirect(redirect::Policy::none())
                .retry(retry::never())
                .connect_timeout(Duration::from_secs(5))
                .timeout(Duration::from_secs(15))
                .user_agent("Vaultor-Synced-Library")
                .build()
                .map_err(|_| Error::Unavailable)?;
            Ok(Self {
                client,
                authorization,
            })
        }
    }

    impl GraphqlHttp for WindowsGithubHttp {
        fn create_starter_note(&mut self, owner: &str, name: &str) -> Result<u16, HttpError> {
            self.client
                .put(format!("https://api.github.com/repos/{owner}/{name}/contents/Welcome.md"))
                .header(header::AUTHORIZATION, self.authorization.clone())
                .header(header::ACCEPT, "application/vnd.github+json")
                .header(header::CONTENT_TYPE, "application/json")
                .header("X-GitHub-Api-Version", "2026-03-10")
                .body(super::STARTER_NOTE_REQUEST)
                .send()
                .map(|response| response.status().as_u16())
                .map_err(|_| HttpError::Interrupted)
        }

        fn post(&mut self, json: &[u8], max_response: usize) -> Result<HttpResponse, HttpError> {
            let response = self
                .client
                .post("https://api.github.com/graphql")
                .header(header::AUTHORIZATION, self.authorization.clone())
                .header(header::ACCEPT, "application/json")
                .header(header::CONTENT_TYPE, "application/json")
                .body(json.to_vec())
                .send()
                .map_err(|_| HttpError::Interrupted)?;
            let status = response.status().as_u16();
            let mut body = Vec::new();
            if status == 200 {
                if response
                    .content_length()
                    .is_some_and(|length| length > max_response as u64)
                {
                    return Err(HttpError::Limit);
                }
                response
                    .take((max_response as u64).saturating_add(1))
                    .read_to_end(&mut body)
                    .map_err(|_| HttpError::Interrupted)?;
                if body.len() > max_response {
                    return Err(HttpError::Limit);
                }
            }
            Ok(HttpResponse { status, body })
        }
    }
}

#[cfg(any(feature = "synced-library-qualification", test))]
#[path = "synced_library_mock_http.rs"]
pub mod mock;

#[cfg(any(feature = "synced-library-fixture", test))]
#[path = "synced_library_android_mock_http.rs"]
pub mod android_mock;

#[cfg(feature = "synced-library-fixture")]
pub use android_mock::{Branch as FixtureBranch, Link as FixtureLink, MockHttp as FixtureHttp, MOCK_REPO_ID};

#[cfg(test)]
#[path = "synced_library_github_tests.rs"]
mod tests;
