//! Persistent multi-workspace host catalog. Only explicitly registered and enabled
//! workspaces are exposed to authenticated devices; raw paths never cross the wire.
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    fs::{self, File},
    io::{self, Read, Write},
    path::{Path, PathBuf},
    sync::{Arc, RwLock},
};
use uuid::Uuid;

pub const MAX_CATALOG_WORKSPACES: usize = 16;
const CATALOG_FILE: &str = "host-catalog.json";
const CATALOG_MAX_BYTES: u64 = 64 * 1024;

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CatalogEntry {
    pub id: Uuid,
    pub generation: Uuid,
    pub root: PathBuf,
    pub name: String,
    pub enabled: bool,
}

#[derive(Default, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct CatalogFile {
    version: u8,
    workspaces: Vec<CatalogEntry>,
}

/// Thread-safe registry of explicitly shared host workspaces.
/// When `backing_dir` is `None` (in-memory single-workspace compatibility), mutations stay in memory.
pub struct HostCatalog {
    backing_dir: Option<PathBuf>,
    entries: RwLock<BTreeMap<Uuid, CatalogEntry>>,
}

impl HostCatalog {
    pub fn in_memory(entry: CatalogEntry) -> Arc<Self> {
        let mut map = BTreeMap::new();
        map.insert(entry.id, entry);
        Arc::new(Self {
            backing_dir: None,
            entries: RwLock::new(map),
        })
    }

    pub fn open(access_dir: &Path) -> Result<Arc<Self>, String> {
        let canonical = access_dir.canonicalize().map_err(crate::domain::error)?;
        let path = canonical.join(CATALOG_FILE);
        let mut map = BTreeMap::new();
        match fs::symlink_metadata(&path) {
            Err(err) if err.kind() == io::ErrorKind::NotFound => {}
            Err(err) => return Err(format!("Cannot read host catalog: {err}")),
            Ok(meta) => {
                if !meta.is_file() || meta.len() > CATALOG_MAX_BYTES {
                    return Err("Host catalog is invalid or exceeds bounds".into());
                }
                let mut bytes = Vec::with_capacity(meta.len() as usize);
                File::open(&path)
                    .map_err(crate::domain::error)?
                    .take(CATALOG_MAX_BYTES + 1)
                    .read_to_end(&mut bytes)
                    .map_err(crate::domain::error)?;
                if bytes.len() as u64 > CATALOG_MAX_BYTES {
                    return Err("Host catalog exceeds bounds".into());
                }
                let parsed: CatalogFile =
                    serde_json::from_slice(&bytes).map_err(crate::domain::error)?;
                if parsed.version != 1 || parsed.workspaces.len() > MAX_CATALOG_WORKSPACES {
                    return Err("Unsupported host catalog version or size".into());
                }
                for entry in parsed.workspaces {
                    map.insert(entry.id, entry);
                }
            }
        }
        Ok(Arc::new(Self {
            backing_dir: Some(canonical),
            entries: RwLock::new(map),
        }))
    }

    fn persist_locked(&self, map: &BTreeMap<Uuid, CatalogEntry>) -> Result<(), String> {
        let Some(dir) = &self.backing_dir else {
            return Ok(());
        };
        let payload = CatalogFile {
            version: 1,
            workspaces: map.values().cloned().collect(),
        };
        let mut staged = tempfile::NamedTempFile::new_in(dir).map_err(crate::domain::error)?;
        serde_json::to_writer(staged.as_file_mut(), &payload).map_err(crate::domain::error)?;
        staged.flush().map_err(crate::domain::error)?;
        staged.as_file().sync_all().map_err(crate::domain::error)?;
        staged
            .persist(dir.join(CATALOG_FILE))
            .map_err(crate::domain::error)?;
        Ok(())
    }

    pub fn list(&self) -> Vec<CatalogEntry> {
        self.entries
            .read()
            .map(|guard| guard.values().cloned().collect())
            .unwrap_or_default()
    }

    pub fn enabled_list(&self) -> Vec<CatalogEntry> {
        self.entries
            .read()
            .map(|guard| {
                guard
                    .values()
                    .filter(|entry| entry.enabled)
                    .cloned()
                    .collect()
            })
            .unwrap_or_default()
    }

    pub fn resolve(&self, id: Uuid) -> Option<CatalogEntry> {
        self.entries
            .read()
            .ok()
            .and_then(|guard| guard.get(&id).filter(|entry| entry.enabled).cloned())
    }

    pub fn contains_root(&self, canonical_root: &Path) -> bool {
        self.entries
            .read()
            .ok()
            .is_some_and(|guard| {
                guard
                    .values()
                    .any(|entry| entry.enabled && entry.root == canonical_root)
            })
    }

    pub fn register(
        &self,
        id: Uuid,
        generation: Uuid,
        root: PathBuf,
        name: Option<String>,
        enabled: bool,
    ) -> Result<CatalogEntry, String> {
        let canonical = root.canonicalize().map_err(crate::domain::error)?;
        if let Some(dir) = &self.backing_dir {
            if dir.starts_with(&canonical) || canonical.starts_with(dir) {
                return Err(
                    "Keep the private host access directory separate from workspace storage".into(),
                );
            }
        }
        let display = name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.chars().take(120).collect::<String>())
            .unwrap_or_else(|| {
                canonical
                    .file_name()
                    .and_then(|n| n.to_str())
                    .filter(|s| !s.is_empty())
                    .unwrap_or("Vaultor workspace")
                    .to_owned()
            });
        let entry = CatalogEntry {
            id,
            generation,
            root: canonical.clone(),
            name: display,
            enabled,
        };
        let mut guard = self.entries.write().map_err(|_| "Host catalog unavailable")?;
        if !guard.contains_key(&id) && guard.len() >= MAX_CATALOG_WORKSPACES {
            return Err("Host catalog workspace limit (16) reached".into());
        }
        if guard
            .values()
            .any(|other| other.id != id && other.root == canonical)
        {
            return Err("This workspace folder is already registered under another ID".into());
        }
        guard.insert(id, entry.clone());
        self.persist_locked(&guard)?;
        Ok(entry)
    }

    pub fn set_enabled(&self, id: Uuid, enabled: bool) -> Result<CatalogEntry, String> {
        let mut guard = self.entries.write().map_err(|_| "Host catalog unavailable")?;
        let Some(entry) = guard.get_mut(&id) else {
            return Err("Workspace is not registered in the host catalog".into());
        };
        entry.enabled = enabled;
        let updated = entry.clone();
        self.persist_locked(&guard)?;
        Ok(updated)
    }

    pub fn unregister(&self, id: Uuid) -> Result<bool, String> {
        let mut guard = self.entries.write().map_err(|_| "Host catalog unavailable")?;
        let removed = guard.remove(&id).is_some();
        if removed {
            self.persist_locked(&guard)?;
        }
        Ok(removed)
    }
}
