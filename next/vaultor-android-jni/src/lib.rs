use jni::objects::{JByteArray, JClass, JString};
use jni::sys::{jbyteArray, jlong, jstring};
use jni::JNIEnv;
use rcgen::{
    BasicConstraints, CertificateParams, DistinguishedName, DnType, ExtendedKeyUsagePurpose, IsCa,
    Issuer, KeyPair, KeyUsagePurpose,
};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::net::{IpAddr, SocketAddr};
use std::path::PathBuf;
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use tokio::runtime::Runtime;
use vaultor_next::domain::Request;
use vaultor_next::host::{Host, HostCatalog, Identity, Listener};
use vaultor_next::media;
use vaultor_next::worker::{OwnerPool, Worker};
use vaultor_next::writing::WritingEngine;

static NEXT_HANDLE: AtomicI64 = AtomicI64::new(1);

fn runtime() -> &'static Runtime {
    static RT: OnceLock<Runtime> = OnceLock::new();
    RT.get_or_init(|| {
        tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .enable_all()
            .build()
            .expect("tokio runtime")
    })
}

struct OpenWorkspaceEntry {
    ws_id: uuid::Uuid,
    worker: Arc<Worker>,
    canonical_root: String,
}

fn shared_pool() -> &'static Arc<OwnerPool> {
    static POOL: OnceLock<Arc<OwnerPool>> = OnceLock::new();
    POOL.get_or_init(|| Arc::new(OwnerPool::new()))
}

fn ui_leases() -> &'static Mutex<HashMap<uuid::Uuid, usize>> {
    static MAP: OnceLock<Mutex<HashMap<uuid::Uuid, usize>>> = OnceLock::new();
    MAP.get_or_init(|| Mutex::new(HashMap::new()))
}

fn workspaces() -> &'static Mutex<HashMap<i64, OpenWorkspaceEntry>> {
    static MAP: OnceLock<Mutex<HashMap<i64, OpenWorkspaceEntry>>> = OnceLock::new();
    MAP.get_or_init(|| Mutex::new(HashMap::new()))
}

struct RunningHost {
    host: Host,
    listener: Option<Listener>,
    pool: Arc<OwnerPool>,
    leased_workspaces: HashSet<uuid::Uuid>,
}

fn hosts() -> &'static Mutex<HashMap<i64, RunningHost>> {
    static MAP: OnceLock<Mutex<HashMap<i64, RunningHost>>> = OnceLock::new();
    MAP.get_or_init(|| Mutex::new(HashMap::new()))
}

fn writing_engine() -> &'static Mutex<Option<WritingEngine>> {
    static ENGINE: OnceLock<Mutex<Option<WritingEngine>>> = OnceLock::new();
    ENGINE.get_or_init(|| Mutex::new(None))
}

fn get_string(env: &mut JNIEnv, input: JString) -> Result<String, String> {
    env.get_string(&input)
        .map(|s| s.into())
        .map_err(|e| format!("Invalid JNI string: {e}"))
}

fn to_jstring(env: &mut JNIEnv, value: Value) -> jstring {
    let text = value.to_string();
    match env.new_string(text) {
        Ok(s) => s.into_raw(),
        Err(_) => std::ptr::null_mut(),
    }
}

fn wrap_result(env: &mut JNIEnv, result: Result<Value, String>) -> jstring {
    let payload = match result {
        Ok(ok) => json!({ "ok": ok }),
        Err(err) => json!({ "error": err }),
    };
    to_jstring(env, payload)
}

#[no_mangle]
pub extern "system" fn Java_com_vaultor_next_nativebridge_VaultorRust_nativeOpenWorkspace(
    mut env: JNIEnv,
    _class: JClass,
    root_path: JString,
) -> jstring {
    let res = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| -> Result<Value, String> {
        let root = PathBuf::from(get_string(&mut env, root_path)?);
        let pool = shared_pool();
        let (ws_uuid, canon_path) = pool.register_open(root, true)?;
        pool.set_pinned(ws_uuid, true);
        let worker = pool
            .worker_for(ws_uuid)
            .ok_or_else(|| "Authoritative workspace worker unavailable".to_string())?;
        let snapshot = runtime().block_on(worker.call(Request::Snapshot))?;
        let canonical = canon_path.to_string_lossy().into_owned();
        let ws_id = ws_uuid.to_string();
        if let Ok(mut leases) = ui_leases().lock() {
            *leases.entry(ws_uuid).or_insert(0) += 1;
        }
        let handle = NEXT_HANDLE.fetch_add(1, Ordering::SeqCst);
        workspaces()
            .lock()
            .map_err(|_| "Workspace registry lock failed".to_string())?
            .insert(
                handle,
                OpenWorkspaceEntry {
                    ws_id: ws_uuid,
                    worker,
                    canonical_root: canonical,
                },
            );
        Ok(json!({
            "handle": handle,
            "workspaceId": ws_id,
            "snapshot": snapshot,
        }))
    }))
    .unwrap_or_else(|_| Err("Panic in nativeOpenWorkspace".into()));
    wrap_result(&mut env, res)
}

#[no_mangle]
pub extern "system" fn Java_com_vaultor_next_nativebridge_VaultorRust_nativeCloseWorkspace(
    _env: JNIEnv,
    _class: JClass,
    handle: jlong,
) {
    let _ = std::panic::catch_unwind(|| {
        if let Ok(mut map) = workspaces().lock() {
            if let Some(entry) = map.remove(&handle) {
                let remaining_ui = if let Ok(mut leases) = ui_leases().lock() {
                    let count = leases.entry(entry.ws_id).or_insert(0);
                    *count = count.saturating_sub(1);
                    if *count == 0 {
                        leases.remove(&entry.ws_id);
                    }
                    *leases.get(&entry.ws_id).unwrap_or(&0)
                } else {
                    0
                };
                let host_active = hosts()
                    .lock()
                    .map(|h| h.values().any(|r| r.leased_workspaces.contains(&entry.ws_id)))
                    .unwrap_or(false);
                if remaining_ui == 0 && !host_active {
                    shared_pool().set_pinned(entry.ws_id, false);
                    let _ = shared_pool().evict_if_unpinned(entry.ws_id);
                }
            }
        }
    });
}

#[no_mangle]
pub extern "system" fn Java_com_vaultor_next_nativebridge_VaultorRust_nativeWorkspaceRequest(
    mut env: JNIEnv,
    _class: JClass,
    handle: jlong,
    request_json: JString,
) -> jstring {
    let res = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| -> Result<Value, String> {
        let raw = get_string(&mut env, request_json)?;
        let req: Request =
            serde_json::from_str(&raw).map_err(|e| format!("Invalid workspace request: {e}"))?;
        let worker = workspaces()
            .lock()
            .map_err(|_| "Workspace registry lock failed".to_string())?
            .get(&handle)
            .map(|e| e.worker.clone())
            .ok_or_else(|| "Workspace handle is closed".to_string())?;
        runtime().block_on(worker.call(req))
    }))
    .unwrap_or_else(|_| Err("Panic in nativeWorkspaceRequest".into()));
    wrap_result(&mut env, res)
}

#[no_mangle]
pub extern "system" fn Java_com_vaultor_next_nativebridge_VaultorRust_nativeImportManagedMedia(
    mut env: JNIEnv,
    _class: JClass,
    handle: jlong,
    filename: JString,
    bytes_array: JByteArray,
) -> jstring {
    let res = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| -> Result<Value, String> {
        let name = get_string(&mut env, filename)?;
        let raw_bytes = env
            .convert_byte_array(bytes_array)
            .map_err(|e| format!("Invalid media byte array: {e}"))?;
        if raw_bytes.is_empty() || raw_bytes.len() > 20 * 1024 * 1024 {
            return Err("Media attachment must be between 1 byte and 20 MiB".into());
        }
        let detected = media::image_type(&raw_bytes);
        if let Some((_, w, h)) = detected {
            if w == 0 || h == 0 || (w as u64) * (h as u64) > 40_000_000 {
                return Err("Image dimensions exceed 40 million pixels".into());
            }
        }
        let hash = format!("{:x}", Sha256::digest(&raw_bytes));
        let len = raw_bytes.len() as i64;
        let id = uuid::Uuid::new_v4().to_string();

        let (worker, canonical_root) = {
            let guard = workspaces()
                .lock()
                .map_err(|_| "Workspace registry lock failed".to_string())?;
            let entry = guard.get(&handle).ok_or_else(|| "Workspace handle is closed".to_string())?;
            (entry.worker.clone(), entry.canonical_root.clone())
        };

        let id_call = id.clone();
        let hash_call = hash.clone();
        let meta = worker.storage().call(&canonical_root, move |w| {
            let path = w.new_media_path(&id_call)?;
            if let Some(parent) = path.parent() {
                std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
            }
            std::fs::write(&path, &raw_bytes).map_err(|e| e.to_string())?;
            w.attach_metadata(id_call, name, len, hash_call)
        })?;

        Ok(json!({
            "id": meta["id"],
            "name": meta["name"],
            "bytes": len,
            "hash": hash,
            "mime": detected.map(|(m, _, _)| m).unwrap_or("application/octet-stream"),
        }))
    }))
    .unwrap_or_else(|_| Err("Panic in nativeImportManagedMedia".into()));
    wrap_result(&mut env, res)
}

#[no_mangle]
pub extern "system" fn Java_com_vaultor_next_nativebridge_VaultorRust_nativeReadManagedMedia(
    mut env: JNIEnv,
    _class: JClass,
    handle: jlong,
    resource_id: JString,
) -> jbyteArray {
    let res = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| -> Result<Vec<u8>, String> {
        let id = get_string(&mut env, resource_id)?;
        let (worker, canonical_root) = {
            let guard = workspaces()
                .lock()
                .map_err(|_| "Workspace registry lock failed".to_string())?;
            let entry = guard.get(&handle).ok_or_else(|| "Workspace handle is closed".to_string())?;
            (entry.worker.clone(), entry.canonical_root.clone())
        };
        let info = runtime().block_on(worker.call(Request::Media {
            request: json!({ "op": "info", "id": id }),
            workspace: None,
        }))?;
        let hash = info["hash"]
            .as_str()
            .ok_or("Media record missing integrity hash")?
            .to_string();
        worker.storage().call(&canonical_root, move |w| {
            let path = w.managed_path(&id)?;
            let bytes = media::read_original(path, &hash)?;
            Ok(json!(bytes))
        }).and_then(|v| {
            let arr = v.as_array().ok_or("Invalid media payload")?;
            let mut out = Vec::with_capacity(arr.len());
            for b in arr {
                out.push(b.as_u64().ok_or("Invalid byte")? as u8);
            }
            Ok(out)
        })
    }));
    match res {
        Ok(Ok(bytes)) => env.byte_array_from_slice(&bytes).map(|a| a.into_raw()).unwrap_or(std::ptr::null_mut()),
        _ => std::ptr::null_mut(),
    }
}

#[no_mangle]
pub extern "system" fn Java_com_vaultor_next_nativebridge_VaultorRust_nativePurgeTrashedResource(
    mut env: JNIEnv,
    _class: JClass,
    handle: jlong,
    resource_id: JString,
) -> jstring {
    let res = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| -> Result<Value, String> {
        let id = get_string(&mut env, resource_id)?;
        let (worker, canonical_root) = {
            let guard = workspaces()
                .lock()
                .map_err(|_| "Workspace registry lock failed".to_string())?;
            let entry = guard.get(&handle).ok_or_else(|| "Workspace handle is closed".to_string())?;
            (entry.worker.clone(), entry.canonical_root.clone())
        };
        worker.storage().call(&canonical_root, move |w| {
            let path = w.new_media_path(&id)?;
            w.purge_one(&id)?;
            if path.exists() {
                let _ = std::fs::remove_file(&path);
            }
            Ok(json!({ "purged": id }))
        })
    }))
    .unwrap_or_else(|_| Err("Panic in nativePurgeTrashedResource".into()));
    wrap_result(&mut env, res)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WritingCheckInput {
    note_id: String,
    document_revision: i64,
    check_epoch: u64,
    #[serde(default = "default_mode")]
    mode: String,
    #[serde(default = "default_dialect")]
    dialect: String,
    #[serde(default)]
    block_paths: Vec<String>,
    chunk_offset: Option<usize>,
    chunk_limit: Option<usize>,
    #[serde(default = "default_true")]
    check_tables: bool,
    #[serde(default = "default_true")]
    check_headings: bool,
    #[serde(default)]
    disabled_rules: Vec<String>,
    #[serde(default)]
    words: Vec<String>,
    #[serde(default)]
    ignored_hashes: Vec<String>,
    content: Value,
}

fn default_mode() -> String {
    "essential".into()
}
fn default_dialect() -> String {
    "american".into()
}
fn default_true() -> bool {
    true
}

#[no_mangle]
pub extern "system" fn Java_com_vaultor_next_nativebridge_VaultorRust_nativeWritingCheck(
    mut env: JNIEnv,
    _class: JClass,
    input_json: JString,
) -> jstring {
    let res = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| -> Result<Value, String> {
        let raw = get_string(&mut env, input_json)?;
        let input: WritingCheckInput =
            serde_json::from_str(&raw).map_err(|e| format!("Invalid writing request: {e}"))?;
        let mut guard = writing_engine()
            .lock()
            .map_err(|_| "Writing engine lock failed".to_string())?;
        let engine = guard.get_or_insert_with(WritingEngine::new);
        let ignored: HashSet<String> = input.ignored_hashes.into_iter().collect();
        engine.check_document(
            &input.note_id,
            input.document_revision,
            input.check_epoch,
            &input.mode,
            &input.dialect,
            &input.block_paths,
            input.chunk_offset.unwrap_or(0),
            input.chunk_limit.unwrap_or(100),
            input.check_tables,
            input.check_headings,
            &input.disabled_rules,
            &input.words,
            &ignored,
            &input.content,
        )
    }))
    .unwrap_or_else(|_| Err("Panic in nativeWritingCheck".into()));
    wrap_result(&mut env, res)
}

#[no_mangle]
pub extern "system" fn Java_com_vaultor_next_nativebridge_VaultorRust_nativeWritingRules(
    mut env: JNIEnv,
    _class: JClass,
    mode: JString,
    dialect: JString,
) -> jstring {
    let res = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| -> Result<Value, String> {
        let mode = get_string(&mut env, mode)?;
        let dialect = get_string(&mut env, dialect)?;
        let mut guard = writing_engine()
            .lock()
            .map_err(|_| "Writing engine lock failed".to_string())?;
        let engine = guard.get_or_insert_with(WritingEngine::new);
        engine.rules_catalog_for(&mode, &dialect)
    }))
    .unwrap_or_else(|_| Err("Panic in nativeWritingRules".into()));
    wrap_result(&mut env, res)
}

#[no_mangle]
pub extern "system" fn Java_com_vaultor_next_nativebridge_VaultorRust_nativeWritingShutdown(
    _env: JNIEnv,
    _class: JClass,
) {
    let _ = std::panic::catch_unwind(|| {
        if let Ok(mut guard) = writing_engine().lock() {
            *guard = None;
        }
    });
}

/// Provisions host TLS using Keystore-sealed CA key material provided in-memory from Kotlin.
/// Never reads or writes plaintext `ca-key.pem` to disk when sealed key handling is used.
fn provision_tls(
    access_dir: &std::path::Path,
    ip: IpAddr,
    sealed_ca_key_pem: Option<String>,
) -> Result<(PathBuf, PathBuf, PathBuf, Option<String>), String> {
    std::fs::create_dir_all(access_dir).map_err(|e| e.to_string())?;
    let ca_path = access_dir.join("ca.pem");
    let chain_path = access_dir.join("chain.pem");
    let key_path = access_dir.join("server-key.pem");

    // Clean up any legacy plaintext ca-key.pem if present after sealing
    let legacy_plain_key = access_dir.join("ca-key.pem");

    let (ca_pem, issuer, newly_generated_ca_key_pem) = if ca_path.exists() {
        let ca_pem = std::fs::read_to_string(&ca_path).map_err(|e| e.to_string())?;
        let key_pem = sealed_ca_key_pem
            .filter(|s| !s.trim().is_empty())
            .ok_or_else(|| "Sealed host CA private key is missing from Android Keystore".to_string())?;
        let ca_key = KeyPair::from_pem(&key_pem).map_err(|e| e.to_string())?;
        let issuer = Issuer::from_ca_cert_pem(&ca_pem, ca_key).map_err(|e| e.to_string())?;
        if legacy_plain_key.exists() {
            let _ = std::fs::remove_file(&legacy_plain_key);
        }
        (ca_pem, issuer, None)
    } else {
        let mut ca_params = CertificateParams::default();
        let mut ca_dn = DistinguishedName::new();
        ca_dn.push(DnType::CommonName, "Vaultor Android Host CA");
        ca_params.distinguished_name = ca_dn;
        ca_params.is_ca = IsCa::Ca(BasicConstraints::Unconstrained);
        ca_params.key_usages = vec![KeyUsagePurpose::KeyCertSign, KeyUsagePurpose::CrlSign];
        let ca_key = KeyPair::generate().map_err(|e| e.to_string())?;
        let ca_cert = ca_params.self_signed(&ca_key).map_err(|e| e.to_string())?;
        let ca_pem = ca_cert.pem();
        let ca_key_pem = ca_key.serialize_pem();
        std::fs::write(&ca_path, &ca_pem).map_err(|e| e.to_string())?;
        let issuer = Issuer::from_ca_cert_pem(&ca_pem, ca_key).map_err(|e| e.to_string())?;
        (ca_pem, issuer, Some(ca_key_pem))
    };

    if !access_dir.join("identity.json").exists() {
        Identity::initialize(access_dir, &ca_path).map_err(|e| e.to_string())?;
    }

    let mut leaf_params = CertificateParams::new(vec![ip.to_string()]).map_err(|e| e.to_string())?;
    let mut leaf_dn = DistinguishedName::new();
    leaf_dn.push(DnType::CommonName, "Vaultor Android Host");
    leaf_params.distinguished_name = leaf_dn;
    leaf_params.extended_key_usages = vec![ExtendedKeyUsagePurpose::ServerAuth];
    leaf_params.key_usages = vec![KeyUsagePurpose::DigitalSignature];
    let leaf_key = KeyPair::generate().map_err(|e| e.to_string())?;
    let leaf_cert = leaf_params
        .signed_by(&leaf_key, &issuer)
        .map_err(|e| e.to_string())?;
    std::fs::write(&chain_path, format!("{}{}", leaf_cert.pem(), ca_pem))
        .map_err(|e| e.to_string())?;
    std::fs::write(&key_path, leaf_key.serialize_pem()).map_err(|e| e.to_string())?;
    Ok((ca_path, chain_path, key_path, newly_generated_ca_key_pem))
}

#[no_mangle]
pub extern "system" fn Java_com_vaultor_next_nativebridge_VaultorRust_nativeHostStartSealed(
    mut env: JNIEnv,
    _class: JClass,
    access_dir_str: JString,
    workspace_root_str: JString,
    address_str: JString,
    sealed_ca_key_pem: JString,
) -> jstring {
    let res = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| -> Result<Value, String> {
        let access_dir = PathBuf::from(get_string(&mut env, access_dir_str)?);
        let ws_root = PathBuf::from(get_string(&mut env, workspace_root_str)?);
        let addr: SocketAddr = get_string(&mut env, address_str)?
            .parse()
            .map_err(|e| format!("Invalid bind address: {e}"))?;
        let key_pem = get_string(&mut env, sealed_ca_key_pem)?;
        let key_opt = if key_pem.trim().is_empty() { None } else { Some(key_pem) };

        let (ca_path, chain_path, key_path, generated_ca_key) = provision_tls(&access_dir, addr.ip(), key_opt)?;
        let pool = shared_pool().clone();
        let (ws_id, canon_root) = pool.register_open(ws_root, true)?;
        let catalog = HostCatalog::open(&access_dir)?;
        catalog.register(ws_id, ws_id, canon_root, None, true)?;
        let identity = Identity::open(&access_dir, &ca_path).map_err(|e| e.to_string())?;
        let host = Host::new_pooled(pool.clone(), catalog, identity, Some(ws_id))?;
        let listener = runtime()
            .block_on(host.clone().listen(addr, chain_path, key_path))
            .map_err(|e| e.to_string())?;
        let bound = listener.address().to_string();
        let host_id = host.host_id().to_string();
        let fp = host.fingerprint().to_string();
        let handle = NEXT_HANDLE.fetch_add(1, Ordering::SeqCst);
        let mut leased = HashSet::new();
        leased.insert(ws_id);
        hosts()
            .lock()
            .map_err(|_| "Host registry lock failed".to_string())?
            .insert(
                handle,
                RunningHost {
                    host,
                    listener: Some(listener),
                    pool,
                    leased_workspaces: leased,
                },
            );
        Ok(json!({
            "handle": handle,
            "address": bound,
            "hostId": host_id,
            "workspaceId": ws_id,
            "fingerprint": fp,
            "caPemPath": ca_path,
            "generatedCaKeyPem": generated_ca_key,
        }))
    }))
    .unwrap_or_else(|_| Err("Panic in nativeHostStartSealed".into()));
    wrap_result(&mut env, res)
}

#[no_mangle]
pub extern "system" fn Java_com_vaultor_next_nativebridge_VaultorRust_nativeHostOwnerCommand(
    mut env: JNIEnv,
    _class: JClass,
    handle: jlong,
    command_str: JString,
) -> jstring {
    let res = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| -> Result<Value, String> {
        let cmd = get_string(&mut env, command_str)?;
        let host = hosts()
            .lock()
            .map_err(|_| "Host registry lock failed".to_string())?
            .get(&handle)
            .map(|r| r.host.clone())
            .ok_or_else(|| "Host handle not running".to_string())?;
        let out = host.owner_command(&cmd)?;
        if cmd.trim().starts_with("share ") {
            if let Some(id_str) = out.get("id").and_then(|v| v.as_str()) {
                if let Ok(ws_id) = uuid::Uuid::parse_str(id_str) {
                    if let Ok(mut map) = hosts().lock() {
                        if let Some(r) = map.get_mut(&handle) {
                            r.leased_workspaces.insert(ws_id);
                        }
                    }
                }
            }
        }
        Ok(out)
    }))
    .unwrap_or_else(|_| Err("Panic in nativeHostOwnerCommand".into()));
    wrap_result(&mut env, res)
}

#[no_mangle]
pub extern "system" fn Java_com_vaultor_next_nativebridge_VaultorRust_nativeHostStop(
    _env: JNIEnv,
    _class: JClass,
    handle: jlong,
) {
    let _ = std::panic::catch_unwind(|| {
        if let Ok(mut map) = hosts().lock() {
            if let Some(mut running) = map.remove(&handle) {
                if let Some(listener) = running.listener.take() {
                    let _ = runtime().block_on(listener.stop());
                }
                for ws_id in running.leased_workspaces {
                    let ui_open = ui_leases()
                        .lock()
                        .map(|u| u.get(&ws_id).copied().unwrap_or(0) > 0)
                        .unwrap_or(false);
                    if !ui_open {
                        running.pool.set_pinned(ws_id, false);
                        let _ = running.pool.evict_if_unpinned(ws_id);
                    }
                }
            }
        }
    });
}

#[cfg(feature = "synced-library-fixture")]
mod synced_fixture;
#[cfg(feature = "synced-library-fixture")]
mod github_authorization_fixture;
#[cfg(feature = "github-sync")]
mod github_grant_vault;

#[cfg(feature = "github-sync")]
mod github_http;
#[cfg(feature = "github-sync")]
mod github_setup;
#[cfg(feature = "github-sync")]
mod github_library;

#[cfg(feature = "synced-library-fixture")]
mod cloud_provider_fixture;

#[cfg(feature = "synced-library-fixture")]
mod onedrive_browse;

#[cfg(feature = "synced-library-fixture")]
mod drive_browse;
