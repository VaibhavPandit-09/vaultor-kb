//! One SQLite owner thread. Commands await receipts without blocking the webview/event loop.
use crate::domain::{Request, Workspace};
use std::{
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicUsize, Ordering},
        mpsc, Arc, Mutex,
    },
    thread,
};
use tokio::sync::oneshot;
use uuid::Uuid;
type Reply = oneshot::Sender<Result<serde_json::Value, String>>;
type Operation = Box<dyn FnOnce(&mut Workspace) -> Result<serde_json::Value, String> + Send>;
enum Message {
    Request(Request, Reply),
    Operation(String, Operation, Reply),
    Stop,
}
#[derive(Clone)]
pub struct Storage {
    sender: mpsc::Sender<Message>,
    #[cfg(feature = "host")]
    changes: tokio::sync::watch::Sender<u64>,
    pub active: Arc<AtomicUsize>,
}
impl Storage {
    #[cfg(feature = "host")]
    pub(crate) fn subscribe(&self) -> tokio::sync::watch::Receiver<u64> {
        self.changes.subscribe()
    }

    pub async fn call_host(
        &self,
        root: &std::path::Path,
        operation: impl FnOnce(&mut Workspace) -> Result<serde_json::Value, String> + Send + 'static,
    ) -> Result<serde_json::Value, String> {
        let (reply, receipt) = oneshot::channel();
        self.sender
            .send(Message::Operation(root.to_string_lossy().into_owned(), Box::new(operation), reply))
            .map_err(|_| "Storage closed")?;
        receipt.await.map_err(|_| "Storage closed")?
    }

    pub fn call(
        &self,
        root: &str,
        operation: impl FnOnce(&mut Workspace) -> Result<serde_json::Value, String> + Send + 'static,
    ) -> Result<serde_json::Value, String> {
        let (tx, rx) = oneshot::channel();
        self.sender
            .send(Message::Operation(root.into(), Box::new(operation), tx))
            .map_err(|_| "Storage closed")?;
        rx.blocking_recv().map_err(|_| "Storage closed")?
    }
}
pub struct Worker {
    sender: Mutex<Option<mpsc::Sender<Message>>>,
    thread: Mutex<Option<thread::JoinHandle<()>>>,
    active: Arc<AtomicUsize>,
    #[cfg(feature = "host")]
    changes: tokio::sync::watch::Sender<u64>,
}

#[cfg(feature = "host")]
fn search_generation(workspace: &Result<Workspace, String>, changes: &tokio::sync::watch::Sender<u64>) -> Option<i64> {
    if changes.receiver_count() == 0 {
        return None;
    }
    workspace.as_ref().ok()?.db.query_row("SELECT value FROM search_generation", [], |row| row.get(0)).ok()
}

#[cfg(feature = "host")]
fn notify_saved(workspace: &Result<Workspace, String>, changes: &tokio::sync::watch::Sender<u64>, before: Option<i64>) {
    if search_generation(workspace, changes).is_some_and(|after| Some(after) != before) {
        changes.send_modify(|sequence| *sequence += 1);
    }
}

impl Worker {
    pub fn start(root: PathBuf, pointer: Option<PathBuf>) -> Result<Self, String> {
        Self::start_with_mode(root, pointer, true)
    }

    pub fn start_existing(root: PathBuf) -> Result<Self, String> {
        Self::start_with_mode(root, None, false)
    }

    fn start_with_mode(
        root: PathBuf,
        pointer: Option<PathBuf>,
        allow_create: bool,
    ) -> Result<Self, String> {
        let (sender, receiver) = mpsc::channel::<Message>();
        let active = Arc::new(AtomicUsize::new(0));
        let gate = active.clone();
        #[cfg(feature = "host")]
        let changes = tokio::sync::watch::Sender::new(0);
        #[cfg(feature = "host")]
        let signals = changes.clone();
        let thread = thread::Builder::new()
            .name("vaultor-storage".into())
            .spawn(move || {
                let preferences_path=Some(pointer.as_ref().and_then(|p|p.parent()).map(|p|p.join("preferences.json")).unwrap_or_else(||root.join(".profile-preferences.json")));
                // Failed initialization stays recoverable through an explicit Open request.
                let mut workspace = if allow_create {
                    match pointer.as_ref().map(|path| path.try_exists()).transpose() {
                        Ok(Some(true)) => Workspace::open_existing(&root),
                        Ok(_) => Workspace::open(&root),
                        Err(error) => Err(error.to_string()),
                    }
                } else {
                    Workspace::open_existing(&root)
                };
                // An explicit test override must establish ownership before it can store metadata.
                let preferences_owned=pointer.is_some()||workspace.is_ok();
                for message in receiver {
                    #[cfg(feature = "host")]
                    let before = search_generation(&workspace, &signals);
                    let (request, reply) = match message {
                        Message::Stop => break,
                        Message::Request(r, tx) => (r, tx),
                        Message::Operation(root, op, tx) => {
                            let result = match workspace.as_mut() {
                                Ok(w) if w.is_path(std::path::Path::new(&root)) => op(w),
                                _ => Err("Workspace changed; task refused".into()),
                            };
                            #[cfg(feature = "host")]
                            notify_saved(&workspace, &signals, before);
                            let _ = tx.send(result);
                            continue;
                        }
                    };
                    let request = match request {
                        Request::Preferences {value} => {let result=if preferences_owned{crate::desktop::preferences(preferences_path.as_deref(),value)}else{Err("Preferences refused: isolated workspace initialization failed".into())};let _=reply.send(result);continue;},
                        r => r,
                    };
                    let create = matches!(request, Request::New { .. });
                    let result = match request {
                        Request::Open { path } | Request::New { path } => {
                            if gate.load(Ordering::SeqCst) > 0 {
                                let _ = reply.send(Err(
                                    "Finish or cancel Activity tasks before switching workspace"
                                        .into(),
                                ));
                                continue;
                            }
                            if create && std::path::Path::new(&path).exists() {
                                Err("New workspace folder already exists".into())
                            } else if workspace
                                .as_ref()
                                .is_ok_and(|w| w.is_path(std::path::Path::new(&path)))
                            {
                                workspace.as_mut().unwrap().execute(Request::Snapshot)
                            } else {
                                let path = std::path::Path::new(&path);
                                let opened = if create { Workspace::open(path) } else { Workspace::open_existing(path) };
                                match opened {
                                    Ok(mut next) => {
                                        let snapshot = next.execute(Request::Snapshot);
                                        let remembered = match (&pointer, &snapshot) {
                                            (Some(pointer), Ok(snapshot)) => std::fs::write(
                                                pointer,
                                                serde_json::to_vec(&snapshot["path"]).unwrap(),
                                            )
                                            .map_err(|e| e.to_string()),
                                            _ => Ok(()),
                                        };
                                        match remembered {
                                            Ok(()) => {
                                                workspace = Ok(next);
                                                snapshot
                                            }
                                            Err(e) => Err(e),
                                        }
                                    }
                                    Err(error) => Err(error),
                                }
                            }
                        }
                        other => match workspace.as_mut() {
                            Ok(w) => w.execute(other),
                            Err(e) => Err(e.clone()),
                        },
                    };
                    let _ = reply.send(result);
                    #[cfg(feature = "host")]
                    notify_saved(&workspace, &signals, before);
                }
                // Connection, lock and statements drop together after queued work drains.
            })
            .map_err(|e| e.to_string())?;
        Ok(Self {
            sender: Mutex::new(Some(sender)),
            thread: Mutex::new(Some(thread)),
            active,
            #[cfg(feature = "host")]
            changes,
        })
    }
    pub async fn call(&self, request: Request) -> Result<serde_json::Value, String> {
        let (sender, receiver) = oneshot::channel();
        self.sender
            .lock()
            .map_err(|_| "Storage unavailable")?
            .as_ref()
            .ok_or("Storage closed")?
            .send(Message::Request(request, sender))
            .map_err(|_| "Storage closed")?;
        receiver
            .await
            .map_err(|_| "Storage stopped before receipt".to_string())?
    }
    pub fn storage(&self) -> Storage {
        Storage {
            sender: self.sender.lock().unwrap().as_ref().unwrap().clone(),
            #[cfg(feature = "host")]
            changes: self.changes.clone(),
            active: self.active.clone(),
        }
    }
    pub fn stop(&self) {
        if let Some(sender) = self.sender.lock().unwrap().take() {
            let _ = sender.send(Message::Stop);
        }
        if let Some(thread) = self.thread.lock().unwrap().take() {
            let _ = thread.join();
        }
    }
}
impl Drop for Worker {
    fn drop(&mut self) {
        self.stop();
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    fn run<T>(future: impl std::future::Future<Output = T>) -> T {
        tokio::runtime::Builder::new_current_thread().build().unwrap().block_on(future)
    }
    #[test]
    fn restored_workspace_identity_is_read_from_the_async_runtime() {
        let temp = tempfile::tempdir().unwrap();
        let original = temp.path().join("original");
        let restored = temp.path().join("restored");
        let original_worker = Worker::start(original.clone(), None).unwrap();
        let external = temp.path().join("external.md");
        std::fs::write(&external, b"existing external bytes\n").unwrap();
        let note = run(original_worker.call(Request::CreateNote {
            title: "Open workspace note".into(),
            collection: None,
        }))
        .unwrap();
        let note_id = note["id"].as_str().unwrap().to_owned();
        run(original_worker.call(Request::Draft {
            id: note_id.clone(),
            base_revision: note["revision"].as_i64().unwrap(),
            token: "switch-regression".into(),
            sequence: 1,
            title: "Protected draft".into(),
            content: serde_json::json!({"type":"doc","content":[{"type":"paragraph"}]}),
        }))
        .unwrap();
        let draft = run(original_worker.call(Request::ReadDraft { id: note_id.clone() })).unwrap();
        let fixture_worker = Worker::start(restored.clone(), None).unwrap();
        assert!(run(fixture_worker.call(Request::Snapshot)).is_ok());
        fixture_worker.stop();

        let restored_worker = Worker::start_existing(restored.clone()).unwrap();
        let restored_root = restored.canonicalize().unwrap();
        let original_root = original.canonicalize().unwrap();
        let id = run(restored_worker.storage().call_host(&restored_root, |workspace| {
            Ok(serde_json::json!(workspace.review_generation()?))
        }))
        .unwrap();
        assert!(serde_json::from_value::<uuid::Uuid>(id).is_ok());
        assert!(run(restored_worker.storage().call_host(&original_root, |_| {
            panic!("workspace-guarded work must not run against the wrong root");
        }))
        .is_err());
        assert_eq!(
            run(original_worker.call(Request::ReadDraft { id: note_id })).unwrap(),
            draft
        );
        assert_eq!(std::fs::read(external).unwrap(), b"existing external bytes\n");
    }

    #[test]
    fn isolated_preferences_do_not_write_into_unowned_folders() {
        let temp=tempfile::tempdir().unwrap();
        let root=temp.path().join("external");std::fs::create_dir(&root).unwrap();
        std::fs::write(root.join("original.txt"),"untouched").unwrap();
        let worker=Worker::start(root.clone(),None).unwrap();
        assert!(run(worker.call(Request::Preferences{value:Some(serde_json::json!({"theme":"oled"}))})).is_err());
        assert!(!root.join(".profile-preferences.json").exists());
        assert_eq!(std::fs::read_to_string(root.join("original.txt")).unwrap(),"untouched");worker.stop();
    }
    #[test]
    fn active_tasks_block_switch_and_stale_storage_receipts_are_refused() {
        let temp = tempfile::tempdir().unwrap();
        let first = temp.path().join("first");
        let worker = Worker::start(first.clone(), None).unwrap();
        let storage = worker.storage();
        let root = first.to_string_lossy().to_string();
        storage
            .call(&root, |_| Ok(serde_json::Value::Null))
            .unwrap();
        storage.active.store(1, Ordering::SeqCst);
        let second = temp.path().join("second");
        let call = |request| run(worker.call(request));
        assert!(call(Request::New {
            path: second.to_string_lossy().into_owned()
        })
        .unwrap_err()
        .contains("Activity"));
        assert!(!second.exists());
        storage.active.store(0, Ordering::SeqCst);
        call(Request::New {
            path: second.to_string_lossy().into_owned(),
        })
        .unwrap();
        assert!(storage
            .call(&root, |_| Ok(serde_json::Value::Null))
            .is_err());
        worker.stop();
    }

    #[test]
    fn owner_pool_reuses_single_owner_across_desktop_and_hosted_acquires() {
        let temp = tempfile::tempdir().unwrap();
        let ws_a = temp.path().join("ws_a");
        let ws_b = temp.path().join("ws_b");
        let pool = OwnerPool::new();
        let (id_a, _) = pool.register_open(ws_a.clone(), true).unwrap();
        let (id_b, _) = pool.register_open(ws_b.clone(), true).unwrap();
        assert_ne!(id_a, id_b);
        let s1 = pool.acquire(id_a, &ws_a).unwrap();
        let s2 = pool.acquire(id_a, &ws_a).unwrap();
        s1.call(&ws_a.canonicalize().unwrap().to_string_lossy(), |w| {
            w.execute(Request::CreateNote {
                title: "Pool note".into(),
                collection: None,
            })
        })
        .unwrap();
        let listed = s2
            .call(&ws_a.canonicalize().unwrap().to_string_lossy(), |w| {
                w.execute(Request::List {
                    collection: None,
                    cursor: None,
                    limit: Some(10),
                })
            })
            .unwrap();
        assert_eq!(listed["items"].as_array().unwrap().len(), 1);
        assert!(pool.acquire(Uuid::new_v4(), &ws_a).is_err());
        pool.shutdown_all();
    }
}

pub const MAX_POOL_OWNERS: usize = 8;

enum OwnerHandle {
    Managed(Arc<Worker>),
    External(Storage),
}

impl OwnerHandle {
    fn storage(&self) -> Storage {
        match self {
            Self::Managed(w) => w.storage(),
            Self::External(s) => s.clone(),
        }
    }

    fn active_count(&self) -> usize {
        self.storage().active.load(Ordering::SeqCst)
    }

    fn stop(self) {
        if let Self::Managed(worker) = self {
            worker.stop();
        }
    }
}

struct PoolEntry {
    id: Uuid,
    root: PathBuf,
    owner: OwnerHandle,
    pinned: bool,
    last_used: std::time::Instant,
}

/// Bounded multi-workspace owner pool ensuring at most one SQLite owner thread
/// and exclusive `workspace.lock` per canonical root.
pub struct OwnerPool {
    entries: Mutex<std::collections::HashMap<Uuid, PoolEntry>>,
}

impl Default for OwnerPool {
    fn default() -> Self {
        Self::new()
    }
}

impl OwnerPool {
    pub fn new() -> Self {
        Self {
            entries: Mutex::new(std::collections::HashMap::new()),
        }
    }

    pub fn from_single(id: Uuid, root: PathBuf, storage: Storage) -> Self {
        let canonical = root.canonicalize().unwrap_or(root);
        let mut map = std::collections::HashMap::new();
        map.insert(
            id,
            PoolEntry {
                id,
                root: canonical,
                owner: OwnerHandle::External(storage),
                pinned: true,
                last_used: std::time::Instant::now(),
            },
        );
        Self {
            entries: Mutex::new(map),
        }
    }

    /// Registers an already-running `Worker` (e.g. desktop startup worker) into the pool.
    pub fn attach_worker(
        &self,
        id: Uuid,
        root: PathBuf,
        worker: Arc<Worker>,
        pinned: bool,
    ) -> Result<(), String> {
        let canonical = root.canonicalize().map_err(crate::domain::error)?;
        let mut guard = self.entries.lock().map_err(|_| "Owner pool unavailable")?;
        if guard.values().any(|e| e.root == canonical && e.id != id) {
            return Err("Workspace root is already owned under another ID".into());
        }
        guard.insert(
            id,
            PoolEntry {
                id,
                root: canonical,
                owner: OwnerHandle::Managed(worker),
                pinned,
                last_used: std::time::Instant::now(),
            },
        );
        Ok(())
    }

    pub fn register_open(&self, root: PathBuf, create_if_missing: bool) -> Result<(Uuid, PathBuf), String> {
        if let Ok(canonical) = root.canonicalize() {
            if let Ok(guard) = self.entries.lock() {
                if let Some(existing) = guard.values().find(|e| e.root == canonical) {
                    return Ok((existing.id, existing.root.clone()));
                }
            }
        }
        let worker = if create_if_missing {
            Arc::new(Worker::start(root.clone(), None)?)
        } else {
            Arc::new(Worker::start_existing(root.clone())?)
        };
        let (tx, rx) = oneshot::channel();
        worker
            .sender
            .lock()
            .map_err(|_| "Storage unavailable")?
            .as_ref()
            .ok_or("Storage closed")?
            .send(Message::Request(Request::Snapshot, tx))
            .map_err(|_| "Storage closed")?;
        let snapshot = std::thread::spawn(move || rx.blocking_recv())
            .join()
            .map_err(|_| "Snapshot thread panicked")?
            .map_err(|_| "Storage stopped before receipt")??;
        let canonical = PathBuf::from(
            snapshot["path"]
                .as_str()
                .ok_or("Workspace path missing from snapshot")?,
        )
        .canonicalize()
        .map_err(crate::domain::error)?;
        let (tx2, rx2) = oneshot::channel();
        worker
            .sender
            .lock()
            .map_err(|_| "Storage unavailable")?
            .as_ref()
            .ok_or("Storage closed")?
            .send(Message::Operation(
                canonical.to_string_lossy().into_owned(),
                Box::new(|ws| Ok(serde_json::json!(ws.review_generation()?))),
                tx2,
            ))
            .map_err(|_| "Storage closed")?;
        let id_str = std::thread::spawn(move || rx2.blocking_recv())
            .join()
            .map_err(|_| "ID thread panicked")?
            .map_err(|_| "Storage stopped before receipt")??;
        let id: Uuid = serde_json::from_value(id_str).map_err(crate::domain::error)?;
        self.attach_worker(id, canonical.clone(), worker, false)?;
        Ok((id, canonical))
    }

    /// Acquires the exclusive `Storage` handle for an existing workspace, opening it on demand
    /// and evicting an idle non-pinned owner if the pool is at capacity.
    pub fn acquire(&self, id: Uuid, root: &Path) -> Result<Storage, String> {
        let canonical = root.canonicalize().map_err(crate::domain::error)?;
        {
            let mut guard = self.entries.lock().map_err(|_| "Owner pool unavailable")?;
            if let Some(entry) = guard.get_mut(&id) {
                if entry.root != canonical {
                    return Err("Workspace root changed; reopening refused".into());
                }
                entry.last_used = std::time::Instant::now();
                return Ok(entry.owner.storage());
            }
            if guard.values().any(|entry| entry.root == canonical) {
                return Err("Workspace root is already owned under a different identity".into());
            }
            if guard.len() >= MAX_POOL_OWNERS {
                let candidate = guard
                    .values()
                    .filter(|e| !e.pinned && e.owner.active_count() == 0)
                    .min_by_key(|e| e.last_used)
                    .map(|e| e.id);
                let Some(evict_id) = candidate else {
                    return Err("Too many active workspaces open; close or unshare one first".into());
                };
                if let Some(evicted) = guard.remove(&evict_id) {
                    drop(guard);
                    evicted.owner.stop();
                }
            }
        }
        let worker = Arc::new(Worker::start_existing(canonical.clone())?);
        let actual_id: Uuid = serde_json::from_value(
            worker
                .storage()
                .call(&canonical.to_string_lossy(), |ws| Ok(serde_json::json!(ws.review_generation()?)))?,
        )
        .map_err(crate::domain::error)?;
        if actual_id != id {
            worker.stop();
            return Err("Workspace generation mismatch".into());
        }
        let storage = worker.storage();
        let mut guard = self.entries.lock().map_err(|_| "Owner pool unavailable")?;
        if let Some(existing) = guard.get_mut(&id) {
            let existing_storage = existing.owner.storage();
            drop(guard);
            worker.stop();
            return Ok(existing_storage);
        }
        if guard.values().any(|entry| entry.root == canonical) {
            drop(guard);
            worker.stop();
            return Err("Workspace root already owned".into());
        }
        guard.insert(
            id,
            PoolEntry {
                id,
                root: canonical,
                owner: OwnerHandle::Managed(worker),
                pinned: false,
                last_used: std::time::Instant::now(),
            },
        );
        Ok(storage)
    }

    pub fn set_pinned(&self, id: Uuid, pinned: bool) {
        if let Ok(mut guard) = self.entries.lock() {
            if let Some(entry) = guard.get_mut(&id) {
                entry.pinned = pinned;
                entry.last_used = std::time::Instant::now();
            }
        }
    }

    pub fn worker_for(&self, id: Uuid) -> Option<Arc<Worker>> {
        self.entries.lock().ok().and_then(|guard| {
            guard.get(&id).and_then(|e| match &e.owner {
                OwnerHandle::Managed(w) => Some(w.clone()),
                OwnerHandle::External(_) => None,
            })
        })
    }

    pub fn worker_for_root(&self, root: &Path) -> Option<Arc<Worker>> {
        let canonical = root.canonicalize().ok()?;
        self.entries.lock().ok().and_then(|guard| {
            guard.values().find(|e| e.root == canonical).and_then(|e| match &e.owner {
                OwnerHandle::Managed(w) => Some(w.clone()),
                OwnerHandle::External(_) => None,
            })
        })
    }

    pub fn evict_if_unpinned(&self, id: Uuid) -> Result<(), String> {
        let removed = {
            let mut guard = self.entries.lock().map_err(|_| "Owner pool unavailable")?;
            match guard.get(&id) {
                Some(entry) if entry.pinned => return Ok(()),
                Some(entry) if entry.owner.active_count() > 0 => {
                    return Err("Workspace has active background tasks".into());
                }
                Some(_) => guard.remove(&id),
                None => None,
            }
        };
        if let Some(entry) = removed {
            entry.owner.stop();
        }
        Ok(())
    }

    pub fn shutdown_all(&self) {
        let owners: Vec<OwnerHandle> = {
            let Ok(mut guard) = self.entries.lock() else {
                return;
            };
            guard.drain().map(|(_, e)| e.owner).collect()
        };
        for owner in owners {
            owner.stop();
        }
    }
}
