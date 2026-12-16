use super::*;
use std::collections::BTreeMap;

const PATH: &str = "Projects/plan.md";
const ORIGINAL: &[u8] = b"\xef\xbb\xbf# Plan\r\n\r\n<div>literal</div>\r\n![[unknown]]\r\n";
const WINDOWS: &[u8] = b"\xef\xbb\xbf# Windows\r\n\r\n<div>literal</div>\r\n![[unknown]]\r\n";
const ANDROID: &[u8] = b"# Android\n";
const NEWER: &[u8] = b"\xef\xbb\xbf# Newer local draft\r\n<div>literal</div>\r\n![[unknown]]\r\n";
const REMOTE: &[u8] = b"# Separate writer\n";

fn device<'a>(db: &'a mut Connection, workspace: &str) -> Library<'a> {
    Library::open(
        db,
        Scope {
            workspace,
            provider: "synthetic",
            repository_id: "1",
            branch: "main",
        },
    )
    .unwrap()
}

#[derive(Debug, PartialEq, Eq)]
enum FixtureError {
    Offline,
    Denied,
}

type BeforeCommit = Box<dyn FnOnce(&mut GitFixture)>;

struct GitFixture {
    history: Vec<BTreeMap<String, Vec<u8>>>,
    before_commit: Option<BeforeCommit>,
    attempts: usize,
    lose_response: bool,
    read_error: Option<FixtureError>,
}

impl GitFixture {
    fn new() -> Self {
        Self {
            history: vec![BTreeMap::from([(PATH.into(), ORIGINAL.to_vec())])],
            before_commit: None,
            attempts: 0,
            lose_response: false,
            read_error: None,
        }
    }

    fn remote_edit(&mut self, path: &str, bytes: Option<&[u8]>) {
        let mut next = self.history.last().unwrap().clone();
        if let Some(bytes) = bytes {
            next.insert(path.into(), bytes.into());
        } else {
            next.remove(path);
        }
        self.history.push(next);
    }

    fn current(&self, path: &str) -> Option<&[u8]> {
        self.history.last().unwrap().get(path).map(Vec::as_slice)
    }

    fn commit(&self) -> String {
        self.history.len().to_string()
    }

    fn assert_repository(repository: &Repository) {
        assert_eq!(repository.provider, "synthetic");
        assert_eq!(repository.id, "1");
        assert_eq!(repository.branch, "main");
    }
}

impl Provider for GitFixture {
    type Error = FixtureError;

    fn head(&mut self, repository: &Repository) -> Result<String, Self::Error> {
        Self::assert_repository(repository);
        if let Some(error) = self.read_error.take() {
            return Err(error);
        }
        Ok(self.commit())
    }

    fn notes_at(
        &mut self,
        repository: &Repository,
        commit: &str,
    ) -> Result<Vec<SnapshotNote>, Self::Error> {
        Self::assert_repository(repository);
        Ok(self.history[commit.parse::<usize>().unwrap() - 1]
            .iter()
            .map(|(path, bytes)| SnapshotNote {
                path: path.clone(),
                blob: bytes.iter().map(|byte| format!("{byte:02x}")).collect(),
                markdown: bytes.clone(),
            })
            .collect())
    }

    fn compare_and_commit(
        &mut self,
        repository: &Repository,
        expected_head: &str,
        path: &str,
        markdown: &[u8],
    ) -> Result<Publish, Self::Error> {
        Self::assert_repository(repository);
        self.attempts += 1;
        if let Some(hook) = self.before_commit.take() {
            hook(self);
        }
        if self.commit() != expected_head {
            return Ok(Publish::HeadChanged);
        }
        self.remote_edit(path, Some(markdown));
        if std::mem::take(&mut self.lose_response) {
            return Ok(Publish::OutcomeUnknown);
        }
        Ok(Publish::Applied)
    }
}

#[test]
fn two_offline_clients_compete_and_a_rejected_cas_never_overwrites_the_winner() {
    let mut remote = GitFixture::new();
    let mut windows_db = Connection::open_in_memory().unwrap();
    let mut windows = device(&mut windows_db, "windows");
    let mut android_db = Connection::open_in_memory().unwrap();
    let mut android = device(&mut android_db, "android");
    windows.pull(&mut remote).unwrap();
    android.pull(&mut remote).unwrap();
    assert_eq!(windows.snapshot_version().unwrap().unwrap().commit(), "1");
    assert_eq!(android.snapshot_version().unwrap().unwrap().commit(), "1");
    let mut windows_editor = windows.open_editor(PATH).unwrap();
    let mut android_editor = android.open_editor(PATH).unwrap();
    assert_eq!(
        windows.save_editor(&mut windows_editor, WINDOWS).unwrap(),
        LocalSave::Queued
    );
    assert_eq!(
        android.save_editor(&mut android_editor, ANDROID).unwrap(),
        LocalSave::Queued
    );
    remote.before_commit = Some(Box::new(move |remote| {
        let mut android = device(&mut android_db, "android");
        assert_eq!(
            android.sync_once(remote, PATH).unwrap(),
            SyncStatus::Confirmed
        );
    }));

    assert_eq!(
        windows.sync_once(&mut remote, PATH).unwrap(),
        SyncStatus::RefreshRequired
    );
    assert_eq!(
        windows.sync_once(&mut remote, PATH).unwrap(),
        SyncStatus::Conflict(Conflict::RemoteChanged)
    );
    assert_eq!(remote.attempts, 2);
    assert_eq!(remote.history.len(), 2);
    assert_eq!(remote.current(PATH), Some(ANDROID));
    assert_eq!(
        windows.open_editor(PATH).unwrap().markdown.as_deref(),
        Some(WINDOWS)
    );
    assert_eq!(windows.load(PATH).unwrap().1.as_deref(), Some(ANDROID));
}

#[test]
fn timed_out_accepted_write_promotes_the_newest_protected_draft_after_restart() {
    let directory = tempfile::tempdir().unwrap();
    let database = directory.path().join("windows.sqlite");
    let mut remote = GitFixture::new();
    {
        let mut db = Connection::open(&database).unwrap();
        let mut windows = device(&mut db, "windows");
        windows.pull(&mut remote).unwrap();
        let mut editor = windows.open_editor(PATH).unwrap();
        windows.save_editor(&mut editor, WINDOWS).unwrap();
        let database = database.clone();
        remote.lose_response = true;
        remote.before_commit = Some(Box::new(move |_| {
            // Independent UI connection saves while the sync owner is waiting on the provider.
            let mut db = Connection::open(database).unwrap();
            let mut editor_owner = device(&mut db, "windows");
            let mut editor = editor_owner.open_editor(PATH).unwrap();
            let mut stale_editor = editor_owner.open_editor(PATH).unwrap();
            assert_eq!(editor.markdown.as_deref(), Some(WINDOWS));
            assert_eq!(
                editor_owner
                    .save_editor(&mut editor, b"interim draft")
                    .unwrap(),
                LocalSave::Protected
            );
            assert_eq!(
                editor_owner.save_editor(&mut editor, NEWER).unwrap(),
                LocalSave::Protected
            );
            assert!(matches!(
                editor_owner.save_editor(&mut stale_editor, b"obsolete"),
                Err(Error::StaleEditor)
            ));
        }));
        assert_eq!(
            windows.sync_once(&mut remote, PATH).unwrap(),
            SyncStatus::RefreshRequired
        );
        assert_eq!(remote.current(PATH), Some(WINDOWS));
    }

    let mut reopened = Connection::open(&database).unwrap();
    let mut windows = device(&mut reopened, "windows");
    assert_eq!(
        windows.open_editor(PATH).unwrap().markdown.as_deref(),
        Some(NEWER)
    );
    let first = windows.queued_edit(PATH).unwrap().unwrap();
    assert_eq!(first.markdown, WINDOWS);
    assert_eq!(
        windows.sync_once(&mut remote, PATH).unwrap(),
        SyncStatus::Confirmed
    );
    assert_eq!(remote.attempts, 1);
    let promoted = windows.queued_edit(PATH).unwrap().unwrap();
    assert_eq!(promoted.base_commit, "2");
    assert_ne!(promoted.base_blob, first.base_blob);
    assert!(!windows.acknowledge(PATH, &first.operation).unwrap());
    assert_eq!(
        windows.open_editor(PATH).unwrap().markdown.as_deref(),
        Some(NEWER)
    );
    assert_eq!(
        windows.sync_once(&mut remote, PATH).unwrap(),
        SyncStatus::Confirmed
    );
    assert_eq!(remote.current(PATH), Some(NEWER));
    assert_eq!(remote.attempts, 2);
    assert!(windows.pending_paths().unwrap().is_empty());
}

#[test]
fn revoked_access_is_not_a_delete_and_a_confirmed_delete_keeps_the_protected_edit() {
    let mut db = Connection::open_in_memory().unwrap();
    let mut android = device(&mut db, "android");
    let mut remote = GitFixture::new();
    android.pull(&mut remote).unwrap();
    let mut editor = android.open_editor(PATH).unwrap();
    android.save_editor(&mut editor, ANDROID).unwrap();
    remote.before_commit = Some(Box::new(|remote| remote.remote_edit(PATH, None)));
    assert_eq!(
        android.sync_once(&mut remote, PATH).unwrap(),
        SyncStatus::RefreshRequired
    );
    assert_eq!(
        android.save_editor(&mut editor, NEWER).unwrap(),
        LocalSave::Protected
    );
    remote.read_error = Some(FixtureError::Denied);
    assert!(matches!(
        android.sync_once(&mut remote, PATH),
        Err(SyncError::Provider(FixtureError::Denied))
    ));
    assert_eq!(android.load(PATH).unwrap().1.as_deref(), Some(ORIGINAL));
    assert_eq!(
        android.sync_once(&mut remote, PATH).unwrap(),
        SyncStatus::Conflict(Conflict::RemoteDeleted)
    );
    assert_eq!(android.load(PATH).unwrap().1, None);
    assert_eq!(
        android.open_editor(PATH).unwrap().markdown.as_deref(),
        Some(NEWER)
    );
    assert_eq!(remote.current(PATH), None);
    assert_eq!(remote.attempts, 1);
}

#[test]
fn save_arriving_after_confirmation_uses_the_observed_base_and_conflicts_after_a_later_edit() {
    let mut db = Connection::open_in_memory().unwrap();
    let mut windows = device(&mut db, "windows");
    let mut remote = GitFixture::new();
    windows.pull(&mut remote).unwrap();
    let mut editor = windows.open_editor(PATH).unwrap();
    windows.save_editor(&mut editor, WINDOWS).unwrap();
    assert_eq!(
        windows.sync_once(&mut remote, PATH).unwrap(),
        SyncStatus::Confirmed
    );
    remote.remote_edit(PATH, Some(REMOTE));
    windows.pull(&mut remote).unwrap();

    remote.read_error = Some(FixtureError::Offline);
    assert_eq!(
        windows.save_editor(&mut editor, NEWER).unwrap(),
        LocalSave::Queued
    );
    assert!(matches!(
        windows.sync_once(&mut remote, PATH),
        Err(SyncError::Provider(FixtureError::Offline))
    ));
    assert_eq!(windows.queued_edit(PATH).unwrap().unwrap().base_commit, "2");
    assert_eq!(
        windows.sync_once(&mut remote, PATH).unwrap(),
        SyncStatus::Conflict(Conflict::RemoteChanged)
    );
    assert_eq!(
        windows.open_editor(PATH).unwrap().markdown.as_deref(),
        Some(NEWER)
    );
    assert_eq!(remote.current(PATH), Some(REMOTE));
    assert_eq!(remote.attempts, 1);
}

#[test]
fn reviewed_conflict_binds_snapshot_and_operation_even_after_identical_reedit() {
    let mut remote = GitFixture::new();
    let mut db = Connection::open_in_memory().unwrap();
    let mut android = device(&mut db, "android");
    android.pull(&mut remote).unwrap();
    let mut local = android.open_editor(PATH).unwrap();
    android.save_editor(&mut local, ANDROID).unwrap();
    remote.remote_edit(PATH, Some(WINDOWS));
    android.pull(&mut remote).unwrap();
    let reviewed = android.snapshot_version().unwrap().unwrap();
    let mut other = android.open_editor(PATH).unwrap();
    android.save_editor(&mut other, NEWER).unwrap();
    android.save_editor(&mut other, ANDROID).unwrap();
    for keep in [false, true] {
        assert!(matches!(
            android.resolve_conflict(&local, &reviewed, keep),
            Err(Error::StaleEditor)
        ));
    }
    remote.remote_edit(PATH, Some(REMOTE));
    android.pull(&mut remote).unwrap();
    assert!(matches!(
        android.resolve_conflict(&other, &reviewed, false),
        Err(Error::SnapshotChanged)
    ));
    let current = android.snapshot_version().unwrap().unwrap();
    android.resolve_conflict(&other, &current, true).unwrap();
    assert_eq!(remote.attempts, 0);
    remote.remote_edit(PATH, Some(WINDOWS));
    assert_eq!(
        android.sync_once(&mut remote, PATH).unwrap(),
        SyncStatus::Conflict(Conflict::RemoteChanged)
    );
    assert_eq!(remote.attempts, 0);
    assert_eq!(remote.current(PATH), Some(WINDOWS));
    assert_eq!(android.open_editor(PATH).unwrap().markdown.as_deref(), Some(ANDROID));
}

#[test]
fn offline_search_prefers_the_protected_draft_over_queue_and_snapshot() {
    let mut remote = GitFixture::new();
    let mut db = Connection::open_in_memory().unwrap();
    let mut android = device(&mut db, "android");
    android.pull(&mut remote).unwrap();
    let mut local = android.open_editor(PATH).unwrap();
    android.save_editor(&mut local, ANDROID).unwrap();
    android.plan(PATH).unwrap();
    assert_eq!(android.save_editor(&mut local, NEWER).unwrap(), LocalSave::Protected);
    assert_eq!(android.search_paths(" NEWER LOCAL ").unwrap(), [PATH]);
    assert_eq!(android.search_paths("projects/plan").unwrap(), [PATH]);
    assert!(android.search_paths("android").unwrap().is_empty());
    assert!(android.search_paths("# Plan").unwrap().is_empty());
    assert_eq!(remote.attempts, 0);
}
