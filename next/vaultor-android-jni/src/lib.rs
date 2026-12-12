use jni::objects::{JClass, JString};
use jni::sys::{jlong, jstring};
use jni::JNIEnv;
use rcgen::{
    BasicConstraints, CertificateParams, DistinguishedName, DnType, ExtendedKeyUsagePurpose, IsCa,
    Issuer, KeyPair, KeyUsagePurpose,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::net::{IpAddr, SocketAddr};
use std::path::PathBuf;
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use tokio::runtime::Runtime;
use vaultor_next::domain::Request;
use vaultor_next::host::{Host, HostCatalog, Identity, Listener};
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

fn workspaces() -> &'static Mutex<HashMap<i64, Arc<Worker>>> {
    static MAP: OnceLock<Mutex<HashMap<i64, Arc<Worker>>>> = OnceLock::new();
    MAP.get_or_init(|| Mutex::new(HashMap::new()))
}

struct RunningHost {
    host: Host,
    listener: Option<Listener>,
    pool: Arc<OwnerPool>,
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
        let worker = Arc::new(Worker::start(root, None)?);
        let snapshot = runtime().block_on(worker.call(Request::Snapshot))?;
        let canonical = PathBuf::from(
            snapshot["path"]
                .as_str()
                .ok_or("Snapshot missing workspace path")?,
        );
        let ws_id = worker
            .storage()
            .call(&canonical.to_string_lossy(), |w| {
                Ok(json!(w.review_generation()?))
            })?;
        let handle = NEXT_HANDLE.fetch_add(1, Ordering::SeqCst);
        workspaces()
            .lock()
            .map_err(|_| "Workspace registry lock failed".to_string())?
            .insert(handle, worker);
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
            if let Some(worker) = map.remove(&handle) {
                worker.stop();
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
            .cloned()
            .ok_or_else(|| "Workspace handle is closed".to_string())?;
        runtime().block_on(worker.call(req))
    }))
    .unwrap_or_else(|_| Err("Panic in nativeWorkspaceRequest".into()));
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

fn provision_tls(access_dir: &std::path::Path, ip: IpAddr) -> Result<(PathBuf, PathBuf, PathBuf), String> {
    std::fs::create_dir_all(access_dir).map_err(|e| e.to_string())?;
    let ca_path = access_dir.join("ca.pem");
    let ca_key_path = access_dir.join("ca-key.pem");
    let chain_path = access_dir.join("chain.pem");
    let key_path = access_dir.join("server-key.pem");

    let (ca_pem, issuer) = if ca_path.exists() && ca_key_path.exists() {
        let ca_pem = std::fs::read_to_string(&ca_path).map_err(|e| e.to_string())?;
        let ca_key_pem = std::fs::read_to_string(&ca_key_path).map_err(|e| e.to_string())?;
        let ca_key = KeyPair::from_pem(&ca_key_pem).map_err(|e| e.to_string())?;
        let issuer = Issuer::from_ca_cert_pem(&ca_pem, ca_key).map_err(|e| e.to_string())?;
        (ca_pem, issuer)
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
        std::fs::write(&ca_key_path, ca_key.serialize_pem()).map_err(|e| e.to_string())?;
        std::fs::write(&ca_path, &ca_pem).map_err(|e| e.to_string())?;
        let issuer = Issuer::from_ca_cert_pem(&ca_pem, ca_key).map_err(|e| e.to_string())?;
        (ca_pem, issuer)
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
    Ok((ca_path, chain_path, key_path))
}

#[no_mangle]
pub extern "system" fn Java_com_vaultor_next_nativebridge_VaultorRust_nativeHostStart(
    mut env: JNIEnv,
    _class: JClass,
    access_dir_str: JString,
    workspace_root_str: JString,
    address_str: JString,
) -> jstring {
    let res = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| -> Result<Value, String> {
        let access_dir = PathBuf::from(get_string(&mut env, access_dir_str)?);
        let ws_root = PathBuf::from(get_string(&mut env, workspace_root_str)?);
        let addr: SocketAddr = get_string(&mut env, address_str)?
            .parse()
            .map_err(|e| format!("Invalid bind address: {e}"))?;
        let (ca_path, chain_path, key_path) = provision_tls(&access_dir, addr.ip())?;
        let pool = Arc::new(OwnerPool::new());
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
        hosts()
            .lock()
            .map_err(|_| "Host registry lock failed".to_string())?
            .insert(
                handle,
                RunningHost {
                    host,
                    listener: Some(listener),
                    pool,
                },
            );
        Ok(json!({
            "handle": handle,
            "address": bound,
            "hostId": host_id,
            "workspaceId": ws_id,
            "fingerprint": fp,
            "caPemPath": ca_path,
        }))
    }))
    .unwrap_or_else(|_| Err("Panic in nativeHostStart".into()));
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
        host.owner_command(&cmd)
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
                running.pool.shutdown_all();
            }
        }
    });
}
