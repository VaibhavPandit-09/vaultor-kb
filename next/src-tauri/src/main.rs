#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod preview;
#[cfg(windows)]
mod desktop_sync_setup;
#[cfg(feature = "host")]
mod desktop_host;
#[cfg(windows)]
mod windows_drag;
#[cfg(windows)]
mod windows_shell;
#[cfg(windows)]
mod windows_update;
use std::sync::{atomic::Ordering, Arc, RwLock};
use tauri::{Emitter, Manager};
use tauri_plugin_dialog::DialogExt;
use vaultor_next::{
    activity::Activity,
    transfers::{Request as TransferRequest, Transfers},
};
use vaultor_next::{
    domain::Request,
    worker::{OwnerPool, Storage, Worker},
};

struct ActiveDesktop {
    worker: Arc<Worker>,
    workspace_id: Option<uuid::Uuid>,
    root: std::path::PathBuf,
}

pub struct DesktopOwner {
    pool: Arc<OwnerPool>,
    active: RwLock<ActiveDesktop>,
    pointer: Option<std::path::PathBuf>,
    preferences_path: std::path::PathBuf,
}

impl DesktopOwner {
    fn worker(&self) -> Arc<Worker> {
        self.active.read().unwrap().worker.clone()
    }

    pub fn storage(&self) -> Storage {
        self.worker().storage()
    }

    pub fn active_info(&self) -> (Option<uuid::Uuid>, Option<std::path::PathBuf>) {
        let guard = self.active.read().unwrap();
        (guard.workspace_id, Some(guard.root.clone()))
    }

    async fn call(&self, request: Request) -> Result<serde_json::Value, String> {
        if let Request::Preferences { value } = request {
            let pref = self.preferences_path.clone();
            return tauri::async_runtime::spawn_blocking(move || {
                vaultor_next::desktop::preferences(Some(&pref), value)
            })
            .await
            .map_err(|e| e.to_string())?;
        }
        let worker = self.worker();
        worker.call(request).await
    }

    async fn switch_workspace(
        &self,
        path: String,
        create: bool,
        catalog: Option<&vaultor_next::host::HostCatalog>,
    ) -> Result<(serde_json::Value, Option<uuid::Uuid>), String> {
        let current = self.worker();
        if current.storage().active.load(Ordering::SeqCst) > 0 {
            return Err("Finish or cancel Activity tasks before switching workspace".into());
        }
        let target_path = std::path::PathBuf::from(&path);
        if create && target_path.exists() {
            return Err("New workspace folder already exists".into());
        }
        let current_canonical = {
            let guard = self.active.read().unwrap();
            guard.root.canonicalize().ok()
        };
        if let Some(cur) = &current_canonical {
            if target_path.canonicalize().ok().as_ref() == Some(cur) {
                let snap = current.call(Request::Snapshot).await?;
                let id = self.active.read().unwrap().workspace_id;
                return Ok((snap, id));
            }
        }
        let next_worker = if !create {
            if let Some(existing) = self.pool.worker_for_root(&target_path) {
                existing
            } else {
                Arc::new(Worker::start_existing(target_path.clone())?)
            }
        } else {
            Arc::new(Worker::start(target_path.clone(), None)?)
        };
        let snapshot = next_worker.call(Request::Snapshot).await?;
        let canonical = std::path::PathBuf::from(
            snapshot["path"]
                .as_str()
                .ok_or("Workspace snapshot missing path")?,
        )
        .canonicalize()
        .map_err(|e| e.to_string())?;
        let id_str = next_worker
            .storage()
            .call_host(&canonical, |ws| {
                Ok(serde_json::json!(ws.review_generation()?))
            })
            .await?;
        let new_id: uuid::Uuid = serde_json::from_value(id_str).map_err(|e| e.to_string())?;
        self.pool
            .attach_worker(new_id, canonical.clone(), next_worker.clone(), true)?;
        if let Some(pointer) = &self.pointer {
            std::fs::write(pointer, serde_json::to_vec(&snapshot["path"]).unwrap())
                .map_err(|e| e.to_string())?;
        }
        let prev = {
            let mut guard = self.active.write().unwrap();
            let old = ActiveDesktop {
                worker: guard.worker.clone(),
                workspace_id: guard.workspace_id,
                root: guard.root.clone(),
            };
            guard.worker = next_worker;
            guard.workspace_id = Some(new_id);
            guard.root = canonical;
            old
        };
        if let Some(old_id) = prev.workspace_id {
            if old_id != new_id {
                self.pool.set_pinned(old_id, false);
                let still_shared = catalog.is_some_and(|c| c.resolve(old_id).is_some());
                if !still_shared {
                    let _ = self.pool.evict_if_unpinned(old_id);
                }
            }
        } else {
            prev.worker.stop();
        }
        Ok((snapshot, Some(new_id)))
    }
}

#[cfg(windows)]
struct TrayAvailable(bool);

#[cfg(windows)]
#[tauri::command]
fn close_next(window: tauri::WebviewWindow, quit: bool, tray: tauri::State<'_, TrayAvailable>) -> Result<(), String> {
    if quit || !tray.0 {
        window.app_handle().exit(0);
        return Ok(());
    }
    windows_shell::close_to_tray(&window)
}

#[cfg(windows)]
#[derive(Default)]
struct DesktopSyncSetup {
    session: Arc<std::sync::Mutex<Option<desktop_sync_setup::Session>>>,
    simulated_root: Option<std::path::PathBuf>,
}

#[tauri::command]
fn cloud_provider_fixture_available() -> bool {
    cfg!(all(windows, feature = "cloud-provider-qualification"))
        && std::env::var("VAULTOR_NEXT_CLOUD_PROVIDER_TEST").is_ok_and(|value| value == "1")
}

#[cfg(all(windows, feature = "cloud-provider-qualification"))]
#[tauri::command]
async fn cloud_provider_fixture(
    app: tauri::AppHandle,
    workspace: String,
    request: vaultor_next::synced_cloud_session::Request,
    provider: Option<vaultor_next::synced_cloud_demo::DemoProvider>,
    owner: tauri::State<'_, DesktopOwner>,
) -> Result<vaultor_next::synced_cloud_demo::FixtureView, String> {
    use std::sync::{Mutex, OnceLock};
    use vaultor_next::synced_cloud_demo::{Demo, DemoProvider};
    static SESSIONS: OnceLock<Mutex<Option<(uuid::Uuid, DemoProvider, Demo)>>> = OnceLock::new();
    if !cloud_provider_fixture_available() {
        return Err("The cloud provider fixture is unavailable.".into());
    }
    let (identity, root) = owner.active_info();
    let id = identity.ok_or("Open a workspace first.")?;
    let path = root.as_ref().ok_or("Open a workspace first.")?;
    if !path.canonicalize().is_ok_and(|path| path.to_string_lossy() == workspace) {
        return Err("The active workspace changed. Reopen Synced Library.".into());
    }
    let provider = provider.unwrap_or_default();
    let data = app.path().app_data_dir().map_err(|_| "The cache is unavailable.")?;
    let result = tauri::async_runtime::spawn_blocking(move || -> Result<_, String> {
        let mut slot = SESSIONS.get_or_init(|| Mutex::new(None)).lock()
            .map_err(|_| "Synced Library is unavailable.")?;
        if slot.as_ref().is_none_or(|(known, current, _)| *known != id || *current != provider) {
            std::fs::create_dir_all(&data).map_err(|_| "The cache is unavailable.")?;
            *slot = Some((id, provider, Demo::for_provider(data.join("cloud-provider-fixture.sqlite"), id.to_string(), provider)?));
        }
        slot.as_mut().expect("workspace established").2.execute(request).map_err(str::to_owned)
    }).await.map_err(|_| "Synced Library is unavailable.")?;
    if owner.active_info() != (identity, root) {
        return Err("The active workspace changed. Reopen Synced Library.".into());
    }
    result
}

#[cfg(all(windows, feature = "cloud-provider-qualification"))]
fn cloud_native_qualification(app: &tauri::AppHandle) -> bool {
    app.config().identifier == "com.vaultor.next.experimental"
        && matches!(option_env!("VAULTOR_CLOUD_NATIVE_QUALIFICATION"), Some("enabled"))
}

#[cfg(all(windows, feature = "cloud-provider-qualification"))]
#[tauri::command]
fn google_drive_native_available(app: tauri::AppHandle) -> bool {
    (cloud_native_qualification(&app) || (cloud_provider_fixture_available()
        && app.config().identifier == "com.vaultor.next.experimental"))
        && vaultor_next::synced_drive_folder::desktop_enabled()
}

#[cfg(all(windows, feature = "cloud-provider-qualification"))]
#[derive(serde::Deserialize)]
#[serde(tag = "op", rename_all = "camelCase")]
enum DriveAction {
    Saved,
    OpenSaved,
    Connect { acknowledged: bool, #[serde(default)] reconnect: bool },
    Folders { parent: String, next: bool },
    Select { folder: String },
    Library { request: vaultor_next::synced_cloud_session::Request },
    Cancel,
    Disconnect,
}

#[cfg(all(windows, feature = "cloud-provider-qualification"))]
#[tauri::command]
async fn google_drive_native(
    app: tauri::AppHandle,
    workspace: String,
    action: DriveAction,
    owner: tauri::State<'_, DesktopOwner>,
) -> Result<serde_json::Value, String> {
    use std::sync::{atomic::{AtomicBool, Ordering}, Mutex};
    use vaultor_next::{
        synced_drive_browser::Browser,
        synced_drive_folder::{desktop_connect, DesktopDriveGet},
        synced_cloud_folders::FolderError,
    };
    type Slot = Option<(uuid::Uuid, Browser<DesktopDriveGet>)>;
    static SESSION: Mutex<Slot> = Mutex::new(None);
    static SIGN_IN: Mutex<Option<(uuid::Uuid, Arc<AtomicBool>)>> = Mutex::new(None);
    if !google_drive_native_available(app.clone()) {
        return Err("Google Drive qualification is unavailable.".into());
    }
    let (identity, root) = owner.active_info();
    let id = identity.ok_or("Open a workspace first.")?;
    if !root.as_ref().and_then(|root| root.canonicalize().ok())
        .is_some_and(|path| path.to_string_lossy() == workspace) {
        return Err("The active workspace changed.".into());
    }
    if matches!(action, DriveAction::Cancel) {
        let operation = SIGN_IN.lock().map_err(|_| "Sign-in is unavailable.")?;
        if let Some((_, cancelled)) = operation.as_ref().filter(|(workspace, _)| *workspace == id) {
            cancelled.store(true, Ordering::Release);
        }
        return Ok(serde_json::Value::Null);
    }
    let data = app.path().app_data_dir().map_err(|_| "The library cache is unavailable.")?;
    let result = tauri::async_runtime::spawn_blocking(move || -> Result<_, String> {
        let mut slot = SESSION.try_lock().map_err(|_| "Wait for the current library operation.")?;
        if slot.as_ref().is_some_and(|(known, _)| *known != id) { *slot = None; }
        let database = data.join("google-drive-qualification.sqlite");
        let value = match action {
            DriveAction::Saved => serde_json::json!({
                "name": Browser::<DesktopDriveGet>::saved_name(&database, &id.to_string())?
            }),
            DriveAction::OpenSaved => {
                let browser = Browser::reopen_saved(database, id.to_string())?;
                *slot = Some((id, browser));
                serde_json::Value::Null
            }
            DriveAction::Connect { acknowledged, reconnect } => {
                let cancelled = Arc::new(AtomicBool::new(false));
                *SIGN_IN.lock().map_err(|_| "Sign-in is unavailable.")? = Some((id, cancelled.clone()));
                struct ClearSignIn;
                impl Drop for ClearSignIn {
                    fn drop(&mut self) {
                        if let Ok(mut operation) = SIGN_IN.lock() { *operation = None; }
                    }
                }
                let _clear = ClearSignIn;
                let result = desktop_connect(acknowledged, |url| {
                    let target: Vec<u16> = url.as_str().encode_utf16().chain(Some(0)).collect();
                    let open: Vec<u16> = "open".encode_utf16().chain(Some(0)).collect();
                    let result = unsafe { windows_sys::Win32::UI::Shell::ShellExecuteW(
                        std::ptr::null_mut(), open.as_ptr(), target.as_ptr(),
                        std::ptr::null(), std::ptr::null(), 1,
                    ) };
                    if result as isize <= 32 { return Err(FolderError::ReadFailed) }
                    Ok(())
                }, || cancelled.load(Ordering::Acquire)).map_err(|_| "Could not connect to Google Drive. You can try again.")?;
                let Some((grant, wire)) = result else { return Err("Google Drive sign-in cancelled.".into()) };
                if reconnect {
                    let (_, browser) = slot.as_mut().ok_or("Open the saved library first.")?;
                    browser.reconnect(wire, grant)?;
                    serde_json::Value::Null
                } else {
                    let (browser, drive_root) = Browser::connect(wire, grant)?;
                    *slot = Some((id, browser));
                    serde_json::json!({ "root": drive_root })
                }
            }
            DriveAction::Folders { parent, next } => {
                let (_, browser) = slot.as_mut().ok_or("Connect to Google Drive first.")?;
                serde_json::to_value(browser.folders(&parent, next)?).map_err(|_| "Could not display these folders.")?
            }
            DriveAction::Select { folder } => {
                std::fs::create_dir_all(&data).map_err(|_| "The library cache is unavailable.")?;
                let (_, browser) = slot.take().ok_or("Connect to Google Drive first.")?;
                *slot = Some((id, browser.select(&folder, database, id.to_string())?));
                serde_json::Value::Null
            }
            DriveAction::Library { request } => {
                let (_, browser) = slot.as_mut().ok_or("Connect to Google Drive first.")?;
                serde_json::to_value(browser.library(request)?).map_err(|_| "Could not display this library.")?
            }
            DriveAction::Cancel => unreachable!("handled before scheduling"),
            DriveAction::Disconnect => { *slot = None; serde_json::Value::Null }
        };
        Ok(value)
    }).await.map_err(|_| "Google Drive is unavailable.")?;
    if owner.active_info() != (identity, root) { return Err("The active workspace changed.".into()); }
    result
}

#[cfg(all(windows, feature = "cloud-provider-qualification"))]
fn onedrive_qualification_client(app: &tauri::AppHandle) -> Option<uuid::Uuid> {
    let parse = |id: &str| uuid::Uuid::parse_str(id).ok().filter(|id| !id.is_nil());
    if cloud_native_qualification(app) {
        return option_env!("VAULTOR_ONEDRIVE_QUALIFICATION_CLIENT_ID").and_then(parse);
    }
    if cloud_provider_fixture_available() && app.config().identifier == "com.vaultor.next.experimental" {
        return std::env::var("VAULTOR_ONEDRIVE_QUALIFICATION_CLIENT_ID").ok().as_deref().and_then(parse);
    }
    None
}

#[cfg(all(windows, feature = "cloud-provider-qualification"))]
#[tauri::command]
fn onedrive_native_available(app: tauri::AppHandle) -> bool {
    onedrive_qualification_client(&app).is_some()
}

#[cfg(all(windows, feature = "cloud-provider-qualification"))]
static ONEDRIVE_GRANT_OPERATION: std::sync::Mutex<()> = std::sync::Mutex::new(());

#[cfg(all(windows, feature = "cloud-provider-qualification"))]
#[tauri::command]
async fn onedrive_native_library(
    app: tauri::AppHandle,
    workspace: String,
    request: vaultor_next::synced_cloud_session::Request,
    owner: tauri::State<'_, DesktopOwner>,
) -> Result<vaultor_next::synced_onedrive_browse::BrowseView, String> {
    use std::sync::{Mutex, OnceLock};
    use vaultor_next::{
        synced_onedrive::windows::Https,
        synced_onedrive_auth::windows,
        synced_onedrive_browse::{personal_root, Browse},
    };
    static BROWSER: OnceLock<Mutex<Option<(uuid::Uuid, Browse<Https>)>>> = OnceLock::new();
    let client = onedrive_qualification_client(&app).ok_or("Native qualification is unavailable.")?;
    let (identity, root) = owner.active_info();
    let id = identity.ok_or("Open a workspace first.")?;
    let path = root.as_ref().ok_or("Open a workspace first.")?;
    if !path.canonicalize().is_ok_and(|path| path.to_string_lossy() == workspace) {
        return Err("The active workspace changed.".into());
    }
    let data = app.path().app_data_dir().map_err(|_| "The cache is unavailable.")?;
    let result = tauri::async_runtime::spawn_blocking(move || -> Result<_, String> {
        let mut browser = BROWSER.get_or_init(|| Mutex::new(None)).lock()
            .map_err(|_| "The library is unavailable.")?;
        let _operation = ONEDRIVE_GRANT_OPERATION.try_lock()
            .map_err(|_| "Finish the current OneDrive connection operation first.")?;
        let mut auth = windows::session(client, id, &data).map_err(|_| "The saved account is unavailable.")?;
        let account = auth.bound_account().map_err(|_| "The saved account is unavailable.")?
            .ok_or("Connect a disposable OneDrive account first.")?;
        let location = personal_root(account.drive.clone(), account.root.clone())?;
        if browser.as_ref().is_none_or(|(known, browse)| *known != id || browse.location() != &location) {
            std::fs::create_dir_all(&data).map_err(|_| "The cache is unavailable.")?;
            *browser = Some((id, Browse::new(data.join("personal-onedrive-qualification.sqlite"),
                id.to_string(), location)));
        }
        browser.as_mut().expect("browse initialized").1.execute(request, || {
            let (verified, access) = auth.refresh().map_err(|failure| match failure {
                vaultor_next::synced_onedrive_auth::Error::Reconnect => "Reconnect to refresh files. Saved files and local edits are still available.",
                _ => "Could not refresh the online library. Saved files and local edits are still available.",
            })?;
            if verified != account {
                return Err("Connect the original account to refresh this library.");
            }
            Https::new(&access).map_err(|_| "Could not open the online library.")
        }).map_err(str::to_owned)
    }).await.map_err(|_| "The library is unavailable.")?;
    if owner.active_info() != (identity, root) {
        return Err("The active workspace changed.".into());
    }
    result
}

#[cfg(all(windows, feature = "cloud-provider-qualification"))]
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
enum OneDriveNativeAction {
    Connect,
    Refresh,
    Cancel,
}

#[cfg(all(windows, feature = "cloud-provider-qualification"))]
#[tauri::command]
async fn onedrive_native_auth(
    app: tauri::AppHandle,
    workspace: String,
    action: OneDriveNativeAction,
    owner: tauri::State<'_, DesktopOwner>,
) -> Result<serde_json::Value, String> {
    use std::sync::{atomic::{AtomicBool, Ordering}, Mutex};
    use vaultor_next::synced_onedrive_auth::{windows, Error};
    type Operation = (uuid::Uuid, Arc<AtomicBool>);
    static ACTIVE: Mutex<Option<Operation>> = Mutex::new(None);
    let client = onedrive_qualification_client(&app).ok_or("Native qualification is unavailable.")?;
    let (identity, root) = owner.active_info();
    let id = identity.ok_or("Open a workspace first.")?;
    let path = root.as_ref().ok_or("Open a workspace first.")?;
    if !path.canonicalize().is_ok_and(|path| path.to_string_lossy() == workspace) {
        return Err("The active workspace changed.".into());
    }
    let data = app.path().app_data_dir().map_err(|_| "Native qualification storage is unavailable.")?;
    let cancelled = {
        let mut active = ACTIVE.lock().map_err(|_| "Native qualification is unavailable.")?;
        if matches!(action, OneDriveNativeAction::Cancel) {
            if let Some((_, flag)) = active.as_ref().filter(|(workspace_id, _)| *workspace_id == id) {
                flag.store(true, Ordering::Release);
            }
            return Ok(serde_json::json!({"connected": false, "message": "Sign-in cancelled."}));
        }
        if active.is_some() {
            return Err("A native account operation is already in progress.".into());
        }
        let flag = Arc::new(AtomicBool::new(false));
        *active = Some((id, flag.clone()));
        flag
    };
    let result = tauri::async_runtime::spawn_blocking(move || {
        struct Release;
        impl Drop for Release {
            fn drop(&mut self) {
                if let Ok(mut active) = ACTIVE.lock() { *active = None; }
            }
        }
        let _release = Release;
        let _operation = ONEDRIVE_GRANT_OPERATION.try_lock().map_err(|_| Error::Unavailable)?;
        let mut auth = windows::session(client, id, &data)?;
        match action {
            OneDriveNativeAction::Connect => windows::authorize(&mut auth, || cancelled.load(Ordering::Acquire)),
            OneDriveNativeAction::Refresh => auth.refresh().map(|(account, _)| account),
            OneDriveNativeAction::Cancel => unreachable!("handled before scheduling"),
        }
    }).await.map_err(|_| "Native qualification is unavailable.")?;
    if owner.active_info() != (identity, root) {
        return Err("The active workspace changed.".into());
    }
    let connected = result.is_ok();
    let message = match result {
        Ok(_) => "Personal OneDrive app folder verified.",
        Err(Error::Cancelled) => "Sign-in cancelled.",
        Err(Error::TimedOut) => "Sign-in expired. Start again.",
        Err(Error::Reconnect) => "Consent expired or was revoked. Reconnect to the same account.",
        Err(Error::WrongAccount) => "Return with the originally connected account.",
        Err(_) => "Microsoft sign-in is unavailable. Saved edits remain on this device.",
    };
    Ok(serde_json::json!({"connected": connected, "message": message}))
}

#[tauri::command]
fn synced_library_setup_available(app: tauri::AppHandle) -> bool {
    #[cfg(windows)]
    { app.state::<DesktopSyncSetup>().simulated_root.is_some() || desktop_sync_setup::configuration(uuid::Uuid::nil()).is_some() }
    #[cfg(not(windows))]
    { let _ = app; false }
}

#[cfg(windows)]
#[tauri::command]
async fn synced_library_setup(
    app: tauri::AppHandle,
    workspace: String,
    request: desktop_sync_setup::Request,
    connection_handle: Option<uuid::Uuid>,
    setup: tauri::State<'_, DesktopSyncSetup>,
    owner: tauri::State<'_, DesktopOwner>,
) -> Result<desktop_sync_setup::Response, String> {
    let (identity, root) = owner.active_info();
    let active_root = root.clone().ok_or("Open a workspace first.")?;
    let workspace_id = identity.ok_or("Open a workspace first.")?;
    let simulated_root = setup.simulated_root.clone();
    let simulate = simulated_root.is_some();
    let mut trust = desktop_sync_setup::configuration(workspace_id);
    #[cfg(feature = "synced-library-qualification")]
    if simulate {
        let discovery = std::env::var("VAULTOR_NEXT_SYNC_EDITOR_TEST").is_ok_and(|value| value == "discovery");
        trust = Some(desktop_sync_setup::mock_configuration(workspace_id, discovery));
    }
    let trust = trust.take().ok_or("Synced Library is unavailable for this installation.")?;
    let vault = if let Some(root) = simulated_root {
        root
    } else {
        app.path().app_data_dir().map_err(|_| "The Windows credential store is unavailable.")?
            .join("synced-library")
    };
    let setup = setup.session.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        if !active_root.canonicalize().is_ok_and(|path| path.to_string_lossy() == workspace) {
            return Err("The active workspace changed. Reopen Synced Library setup.".into());
        }
        let mut session = setup.lock().map_err(|_| "Synced Library setup is unavailable.")?;
        if session.as_ref().is_none_or(|current| current.workspace != trust.workspace()) {
            *session = Some(desktop_sync_setup::Session::new(trust, &vault, simulate)?);
        }
        session.as_mut().expect("setup initialized").execute(request, connection_handle)
    }).await.map_err(|_| "Synced Library setup is unavailable.")?;
    if owner.active_info() != (identity, root) {
        return Err("The active workspace changed. Reopen Synced Library setup.".into());
    }
    result
}

#[cfg(feature = "synced-library-qualification")]
struct DesktopSyncFixture {
    database: Option<std::path::PathBuf>,
    bridge: Arc<std::sync::Mutex<vaultor_next::synced_library_fixture::Fixture>>,
}

#[tauri::command]
fn synced_library_fixture_available(app: tauri::AppHandle) -> bool {
    #[cfg(feature = "synced-library-qualification")]
    { app.state::<DesktopSyncFixture>().database.is_some() }
    #[cfg(not(feature = "synced-library-qualification"))]
    { let _ = app; false }
}

#[cfg(feature = "synced-library-qualification")]
#[tauri::command]
async fn synced_library_fixture(
    workspace: String,
    request: vaultor_next::synced_library_fixture::Request,
    connection_handle: Option<uuid::Uuid>,
    fixture: tauri::State<'_, DesktopSyncFixture>,
    owner: tauri::State<'_, DesktopOwner>,
) -> Result<vaultor_next::synced_library_fixture::View, String> {
    let database = fixture.database.clone().ok_or("The local sync fixture is disabled.")?;
    let (identity, root) = owner.active_info();
    let identity = identity.ok_or("Open a disposable workspace first.")?;
    let active_root = root.clone().ok_or("Open a disposable workspace first.")?;
    let bridge = fixture.bridge.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        vaultor_next::synced_library_fixture::require_workspace(&active_root, &workspace)?;
        bridge.lock().map_err(|_| "The local sync fixture is unavailable.")?
            .execute(&database, identity, request, connection_handle)
    }).await.map_err(|_| "The local sync fixture is unavailable.")?;
    if owner.active_info() != (Some(identity), root) {
        return Err("The active workspace changed. Reopen the sync fixture.".into());
    }
    result
}

#[tauri::command]
async fn workspace(
    request: Request,
    state: tauri::State<'_, DesktopOwner>,
    previews: tauri::State<'_, preview::Previews>,
    writing_svc: tauri::State<'_, Arc<vaultor_next::writing::WritingService>>,
    #[cfg(windows)] monitor: tauri::State<'_, vaultor_next::LinkedMonitor>,
    #[cfg(feature = "host")] hosting: tauri::State<'_, desktop_host::DesktopHost>,
) -> Result<serde_json::Value, String> {
    let switching = matches!(request, Request::Open { .. } | Request::New { .. });
    if switching {
        writing_svc.shutdown_worker();
    }
    #[cfg(windows)]
    let reconfigure = matches!(&request, Request::Linked { request:
        vaultor_next::LinkedRequest::Register { .. } | vaultor_next::LinkedRequest::RebindDescriptor { .. } | vaultor_next::LinkedRequest::RebindDescriptors { .. } | vaultor_next::LinkedRequest::Remove { .. }
    });
    let result = match request {
        Request::Open { path } => {
            #[cfg(feature = "host")]
            let catalog = Some(hosting.catalog().as_ref());
            #[cfg(not(feature = "host"))]
            let catalog: Option<&vaultor_next::host::HostCatalog> = None;
            let (snap, new_id) = state.switch_workspace(path, false, catalog).await?;
            #[cfg(feature = "host")]
            hosting.set_active_hint(new_id);
            Ok(snap)
        }
        Request::New { path } => {
            #[cfg(feature = "host")]
            let catalog = Some(hosting.catalog().as_ref());
            #[cfg(not(feature = "host"))]
            let catalog: Option<&vaultor_next::host::HostCatalog> = None;
            let (snap, new_id) = state.switch_workspace(path, true, catalog).await?;
            #[cfg(feature = "host")]
            hosting.set_active_hint(new_id);
            Ok(snap)
        }
        other => state.call(other).await,
    };
    #[cfg(windows)]
    if let Ok(value) = &result {
        if switching || reconfigure {
            monitor.reconfigure(if switching { value["path"].as_str() } else { None });
        }
    }
    if switching && result.is_ok() { previews.clear(); }
    result
}

#[tauri::command]
async fn writing(
    request: vaultor_next::writing::CommandRequest,
    writing_svc: tauri::State<'_, Arc<vaultor_next::writing::WritingService>>,
    worker: tauri::State<'_, DesktopOwner>,
) -> Result<serde_json::Value, String> {
    use vaultor_next::writing::{
        profile_dictionary_list, profile_dictionary_mutate, CommandRequest, StorageRequest,
    };
    let svc = writing_svc.inner().clone();
    match request {
        CommandRequest::Status => Ok(svc.status()),
        CommandRequest::Shutdown => {
            tauri::async_runtime::spawn_blocking(move || {
                svc.shutdown_worker();
                Ok(serde_json::Value::Null)
            })
            .await
            .map_err(|e| e.to_string())?
        }
        CommandRequest::Rules { mode, dialect } => {
            tauri::async_runtime::spawn_blocking(move || svc.rules_with_worker(mode, dialect))
                .await
                .map_err(|e| e.to_string())?
        }
        CommandRequest::DictionaryList { scope } => {
            if scope == "personal" {
                let path = svc.profile_dict_path().to_path_buf();
                let words = tauri::async_runtime::spawn_blocking(move || profile_dictionary_list(&path))
                    .await
                    .map_err(|e| e.to_string())??;
                Ok(serde_json::json!({ "words": words, "scope": "personal" }))
            } else {
                worker
                    .call(Request::WritingData {
                        request: StorageRequest::DictionaryList,
                    })
                    .await
            }
        }
        CommandRequest::DictionaryAdd { word, scope } => {
            if scope == "personal" {
                let path = svc.profile_dict_path().to_path_buf();
                let words = tauri::async_runtime::spawn_blocking(move || {
                    profile_dictionary_mutate(&path, &word, true)
                })
                .await
                .map_err(|e| e.to_string())??;
                Ok(serde_json::json!({ "added": true, "totalWords": words.len(), "scope": "personal" }))
            } else {
                worker
                    .call(Request::WritingData {
                        request: StorageRequest::DictionaryAdd { word },
                    })
                    .await
            }
        }
        CommandRequest::DictionaryRemove { word, scope } => {
            if scope == "personal" {
                let path = svc.profile_dict_path().to_path_buf();
                let words = tauri::async_runtime::spawn_blocking(move || {
                    profile_dictionary_mutate(&path, &word, false)
                })
                .await
                .map_err(|e| e.to_string())??;
                Ok(serde_json::json!({ "removed": true, "totalWords": words.len(), "scope": "personal" }))
            } else {
                worker
                    .call(Request::WritingData {
                        request: StorageRequest::DictionaryRemove { word },
                    })
                    .await
            }
        }
        CommandRequest::IgnoreLint {
            resource_id,
            context_hash,
        } => {
            worker
                .call(Request::WritingData {
                    request: StorageRequest::IgnoreLint {
                        resource_id,
                        context_hash,
                    },
                })
                .await
        }
        CommandRequest::ClearIgnored { resource_id } => {
            worker
                .call(Request::WritingData {
                    request: StorageRequest::ClearIgnored { resource_id },
                })
                .await
        }
        CommandRequest::GetNoteConfig { resource_id } => {
            worker
                .call(Request::WritingData {
                    request: StorageRequest::GetNoteConfig { resource_id },
                })
                .await
        }
        CommandRequest::SetNoteConfig {
            resource_id,
            mode,
            dialect,
        } => {
            worker
                .call(Request::WritingData {
                    request: StorageRequest::SetNoteConfig {
                        resource_id,
                        mode,
                        dialect,
                    },
                })
                .await
        }
        CommandRequest::Check {
            note_id,
            document_revision,
            check_epoch,
            mode,
            dialect,
            block_paths,
            chunk_offset,
            chunk_limit,
            check_tables,
            check_headings,
            disabled_rules,
            content,
        } => {
            let root = worker.call(Request::Snapshot).await?["path"]
                .as_str()
                .ok_or("Workspace unavailable")?
                .to_string();
            let snap = worker
                .call(Request::WritingData {
                    request: StorageRequest::SnapshotForCheck {
                        resource_id: note_id.clone(),
                    },
                })
                .await?;
            let words: Vec<String> = serde_json::from_value(snap["words"].clone()).unwrap_or_default();
            let ignored: Vec<String> =
                serde_json::from_value(snap["ignored"].clone()).unwrap_or_default();
            let offset = chunk_offset.unwrap_or(0);
            let limit = chunk_limit.unwrap_or(100);
            tauri::async_runtime::spawn_blocking(move || {
                svc.check_with_worker(
                    &root,
                    note_id,
                    document_revision,
                    check_epoch,
                    mode,
                    dialect,
                    block_paths,
                    offset,
                    limit,
                    check_tables,
                    check_headings,
                    disabled_rules,
                    words,
                    ignored,
                    content,
                )
            })
            .await
            .map_err(|e| e.to_string())?
        }
    }
}
#[tauri::command]
async fn transfer(
    request: TransferRequest,
    state: tauri::State<'_, Arc<Transfers>>,
    worker: tauri::State<'_, DesktopOwner>,
) -> Result<serde_json::Value, String> {
    let root = if matches!(
        &request,
        TransferRequest::Tasks | TransferRequest::Cancel { .. }
    ) {
        String::new()
    } else {
        worker.call(Request::Snapshot).await?["path"]
            .as_str()
            .ok_or("Workspace unavailable")?
            .to_string()
    };
    let service = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || service.execute(root, request))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn resource_bytes(
    id: String,
    workspace: Option<String>,
    worker: tauri::State<'_, DesktopOwner>,
) -> Result<tauri::ipc::Response, String> {
    let root = worker.call(Request::Snapshot).await?["path"]
        .as_str()
        .unwrap()
        .to_string();
    if workspace.is_some_and(|expected|expected!=root) {
        return Err("Workspace changed. Open the preview again.".into());
    }
    let storage = worker.storage();
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(windows)]
        if let Some(linked) = id.strip_prefix("linked:").map(str::to_owned) {
            let (send, receive) = std::sync::mpsc::channel();
            storage.call(&root, move |w| {
                let bytes = w.linked_pdf_bytes(&linked)?;
                send.send(bytes).map_err(|_| "Preview closed")?;
                Ok(serde_json::Value::Null)
            })?;
            return receive.recv().map(tauri::ipc::Response::new).map_err(|error| error.to_string());
        }
        let info = storage.call(&root, move |w| {
            let info = w.media(serde_json::json!({"op":"info","id":id}))?;
            Ok(serde_json::json!({"path":w.managed_path(&id)?,"hash":info["hash"]}))
        })?;
        vaultor_next::media::read_original(
            info["path"].as_str().unwrap().into(),
            info["hash"].as_str().unwrap(),
        )
        .map(tauri::ipc::Response::new)
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
async fn attachment(
    request: tauri::ipc::Request<'_>,
    worker: tauri::State<'_, DesktopOwner>,
) -> Result<serde_json::Value, String> {
    let bytes = match request.body() {
        tauri::ipc::InvokeBody::Raw(b) => b.clone(),
        _ => return Err("Expected binary attachment".into()),
    };
    if bytes.len() > 20 * 1024 * 1024 {
        return Err("Attachment exceeds20MiB".into());
    }
    let name = request
        .headers()
        .get("x-file-name")
        .and_then(|h| h.to_str().ok())
        .unwrap_or("image.png");
    let name = percent_encoding::percent_decode_str(name)
        .decode_utf8()
        .map_err(|e| e.to_string())?
        .to_string();
    if name.is_empty()
        || name.len() > 960
        || name
            .chars()
            .any(|c| "<>:\"/\\|?*".contains(c) || c.is_control())
    {
        return Err("Invalid attachment name".into());
    }
    let table_source = request.headers().get("x-editor-table").is_some_and(|v| v == "1");
    if table_source {
        if bytes.len() > 1024 * 1024 || std::str::from_utf8(&bytes).is_err() ||
            !std::path::Path::new(&name).extension().and_then(|e| e.to_str()).is_some_and(|e| e.eq_ignore_ascii_case("csv") || e.eq_ignore_ascii_case("tsv")) {
            return Err("Expected a UTF-8 CSV or TSV original, at most 1 MiB".into());
        }
    } else {
        let Some((_, w, h)) = vaultor_next::media::image_type(&bytes) else {
            return Err("Paste/select PNG, JPEG, GIF or WebP images;other files use Import".into());
        };
        if w == 0 || h == 0 || w as u64 * h as u64 > 40_000_000 {
            return Err("Image exceeds40million pixels".into());
        }
    }
    let root = worker.call(Request::Snapshot).await?["path"]
        .as_str()
        .unwrap()
        .to_string();
    if (table_source || request.headers().contains_key("x-workspace")) && request.headers().get("x-workspace").and_then(|v| v.to_str().ok())
        .and_then(|v| percent_encoding::percent_decode_str(v).decode_utf8().ok()).as_deref() != Some(&root) {
        return Err("Workspace changed. Choose the table source again.".into());
    }
    let storage = worker.storage();
    tauri::async_runtime::spawn_blocking(move || {
        use sha2::{Digest, Sha256};
        let id = uuid::Uuid::new_v4().to_string();
        let key = id.clone();
        let path = storage.call(&root, move |w| {
            let target = w.new_media_path(&key)?;
            std::fs::create_dir_all(target.parent().unwrap()).map_err(|e| e.to_string())?;
            Ok(serde_json::json!(target))
        })?;
        let path = std::path::PathBuf::from(path.as_str().unwrap());
        use std::io::Write;
        let mut file = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
            .map_err(|e| e.to_string())?;
        if let Err(e) = file.write_all(&bytes).and_then(|_| file.sync_all()) {
            drop(file);
            let _ = std::fs::remove_file(&path);
            return Err(e.to_string());
        }
        drop(file);
        let hash = format!("{:x}", Sha256::digest(&bytes));
        let count = bytes.len() as i64;
        let result = storage.call(&root, move |w| w.attach_metadata(id, name, count, hash));
        if result.is_err() {
            let _ = std::fs::remove_file(path);
        }
        result
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
async fn native_resource(
    window: tauri::WebviewWindow,
    id: Option<String>,
    action: String,
    text: Option<String>,
    receipt: Option<String>,
    worker: tauri::State<'_, DesktopOwner>,
) -> Result<String, String> {
    let hwnd = window.hwnd().map_err(|e| e.to_string())?.0 as isize;
    if matches!(action.as_str(),"clipboardWrite" | "clipboardWriteResource") {
        return tauri::async_runtime::spawn_blocking(move || {
            let text=text.unwrap_or_default();
            if action=="clipboardWriteResource" {
                vaultor_next::media::clipboard::write_resources(&text,&receipt.ok_or("Missing resource clipboard receipt")?,hwnd)?;
            } else {
                vaultor_next::media::clipboard::write(&text,hwnd)?;
            }
            Ok(String::new())
        })
        .await
        .map_err(|e| e.to_string())?;
    }
    if action == "clipboardReadResource" {
        return tauri::async_runtime::spawn_blocking(vaultor_next::media::clipboard::read_resource)
            .await.map_err(|e|e.to_string())?;
    }
    if action == "clipboardRead" {
        return tauri::async_runtime::spawn_blocking(vaultor_next::media::clipboard::read)
            .await
            .map_err(|e| e.to_string())?;
    }
    let root = worker.call(Request::Snapshot).await?["path"]
        .as_str()
        .unwrap()
        .to_string();
    let storage = worker.storage();
    tauri::async_runtime::spawn_blocking(move || {
        let id = id.ok_or("Missing resource")?;
        let info = storage.call(&root, move |w| {
            let info = w.media(serde_json::json!({"op":"info","id":id}))?;
            Ok(serde_json::json!({"path":w.managed_path(&id)?,"name":info["name"],"hash":info["hash"]}))
        })?;
        let name = info["name"].as_str().unwrap();
        if name.is_empty()
            || name == "."
            || name == ".."
            || name
                .chars()
                .any(|c| "<>:\"/\\|?*".contains(c) || c.is_control())
        {
            return Err("Invalid original filename".into());
        }
        let ext = std::path::Path::new(name)
            .extension()
            .and_then(|x| x.to_str())
            .unwrap_or("")
            .to_lowercase();
        if !matches!(action.as_str(), "open" | "reveal" | "copyPath") {
            return Err("Unknown native action".into());
        }
        if action == "open"
            && !matches!(
                ext.as_str(),
                "png" | "jpg" | "jpeg" | "gif" | "webp" | "pdf" | "txt" | "md" | "csv" | "tsv" | "json" |
                "mp3" | "wav" | "ogg" | "opus" | "flac" | "m4a" | "mp4" | "webm"
            )
        {
            return Err("Use Export original for this type;active content is not launched".into());
        }
        let out = vaultor_next::media::prepare_copy(
            std::path::Path::new(info["path"].as_str().unwrap()),
            name,info["hash"].as_str().unwrap(),
        )?;
        if action=="copyPath" {
            vaultor_next::media::clipboard::write(out.to_str().ok_or("Prepared path is not Unicode")?,hwnd)?;
            return Ok("Copied the prepared file path".into());
        }
        if action == "reveal" {
            std::process::Command::new("explorer.exe")
                .arg(format!("/select,{}", out.display()))
                .spawn()
                .map_err(|e| e.to_string())?;
        } else {
            std::process::Command::new("rundll32.exe")
                .arg("url.dll,FileProtocolHandler")
                .arg(&out)
                .spawn()
                .map_err(|e| e.to_string())?;
        }
        Ok("Prepared independent copy in temporary export storage".into())
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
async fn pick_editor_text(window: tauri::WebviewWindow, format: String) -> Result<Option<serde_json::Value>, String> {
    let (label, extensions): (&str, &[&str]) = match format.as_str() {
        "table" => ("Tabular data", &["csv", "tsv"]),
        "markdown" => ("Markdown", &["md", "markdown"]),
        _ => return Err("Unsupported editor import format".into()),
    };
    tauri::async_runtime::spawn_blocking(move || {
        use std::io::Read;
        let Some(selection) = window.dialog().file().set_parent(&window).add_filter(label, extensions).blocking_pick_file() else {
            return Ok(None);
        };
        let path = selection.into_path().map_err(|e| e.to_string())?;
        let extension = path.extension().and_then(|v| v.to_str()).unwrap_or_default();
        if !extensions.iter().any(|value| extension.eq_ignore_ascii_case(value)) {
            return Err(format!("Choose a {label} file"));
        }
        let file = vaultor_next::transfers::plain_file(&path)?;
        const LIMIT: usize = 1024 * 1024;
        let mut bytes = Vec::new();
        file.take((LIMIT + 1) as u64).read_to_end(&mut bytes).map_err(|e| e.to_string())?;
        if bytes.len() > LIMIT {
            return Err("Editor file insertion is limited to 1 MiB".into());
        }
        let text = String::from_utf8(bytes).map_err(|_| "Choose a UTF-8 text file")?;
        let name = path.file_name().and_then(|v| v.to_str()).ok_or("Unsupported filename")?;
        Ok(Some(serde_json::json!({"text":text,"name":name})))
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
async fn save_table_csv(window: tauri::WebviewWindow, text: String, visible: bool) -> Result<bool, String> {
    if text.len() > 8 * 1024 * 1024 {
        return Err("CSV export is limited to 8 MiB".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let name = if visible { "table-visible.csv" } else { "table-all.csv" };
        let Some(selection) = window.dialog().file().set_parent(&window).add_filter("CSV", &["csv"]).set_file_name(name).blocking_save_file() else {
            return Ok(false);
        };
        let path = selection.into_path().map_err(|e| e.to_string())?;
        if !path.extension().and_then(|v| v.to_str()).is_some_and(|ext| ext.eq_ignore_ascii_case("csv")) {
            return Err("Choose a .csv filename".into());
        }
        vaultor_next::transfers::save_csv_copy(&path, &text)?;
        Ok(true)
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
async fn selected_image(path: String) -> Result<tauri::ipc::Response, String> {
    tauri::async_runtime::spawn_blocking(move || {
        use std::io::Read;
        let file = vaultor_next::transfers::plain_file(std::path::Path::new(&path))?;
        if file.metadata().map_err(|e| e.to_string())?.len() > 20 * 1024 * 1024 {
            return Err("Image exceeds20MiB".into());
        }
        let mut bytes = vec![];
        file.take(20 * 1024 * 1024 + 1)
            .read_to_end(&mut bytes)
            .map_err(|e| e.to_string())?;
        let Some((_, w, h)) = vaultor_next::media::image_type(&bytes) else {
            return Err("Choose PNG, JPEG, GIF or WebP".into());
        };
        if w == 0 || h == 0 || w as u64 * h as u64 > 40_000_000 {
            return Err("Image dimensions exceed limit".into());
        }
        Ok(tauri::ipc::Response::new(bytes))
    })
    .await
    .map_err(|e| e.to_string())?
}
fn startup_failure(error: &impl std::fmt::Display) {
    let message = format!(
        "Vaultor Next could not start.\n\n{error}\n\n\
        If another Vaultor Next version is running, save any linked-file edits, \
        close it normally, then reopen Vaultor Next. Only one version can own this profile at a time. \
        Do not delete workspace or profile lock files."
    );
    #[cfg(all(windows, feature = "qualification-feed"))]
    eprintln!("{message}");
    // Setup can fail before the hidden webview is ready. Use a native dialog that
    // does not depend on renderer bootstrap or successfully managed Tauri state.
    #[cfg(windows)]
    {
        use windows_sys::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONERROR, MB_OK};
        let text: Vec<u16> = message.encode_utf16().chain(Some(0)).collect();
        let title: Vec<u16> = "Vaultor Next — Startup failed"
            .encode_utf16()
            .chain(Some(0))
            .collect();
        unsafe {
            MessageBoxW(std::ptr::null_mut(), text.as_ptr(), title.as_ptr(), MB_OK | MB_ICONERROR);
        }
    }
    #[cfg(not(windows))]
    eprintln!("{message}");
}

fn main() {
    vaultor_next::pdf_text::run_worker_if_requested();
    vaultor_next::writing::run_worker_if_requested();
    let builder = tauri::Builder::default();
    #[cfg(windows)]
    let builder = builder.plugin(tauri_plugin_updater::Builder::new().build())
        .manage(windows_update::StagedUpdate::default());
    let application = builder
        .manage(preview::Previews::default())
        .register_asynchronous_uri_scheme_protocol("vaultor-preview", preview::respond)
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            // Tauri panics on a setup-hook error before build can return it.
            // Finish unwinding our services, then report before returning to Tauri.
            let initialization = (|| -> Result<(), Box<dyn std::error::Error>> {
            // This identifier has its own profile; never open the Electron workspace.
            let data = app.path().app_data_dir()?;
            std::fs::create_dir_all(&data)?;
            let pointer = data.join("last-workspace.json");
            let production = app.config().identifier == "com.vaultor.next";
            let override_root = if production { None } else { std::env::var_os("VAULTOR_NEXT_WORKSPACE") };
            let profile_root = override_root
                .as_ref()
                .and_then(|path| std::path::Path::new(path).parent())
                .unwrap_or(&data);
            #[cfg(windows)]
            app.manage(DesktopSyncSetup {
                session: Arc::default(),
                simulated_root: {
                    #[cfg(feature = "synced-library-qualification")]
                    {
                        (override_root.as_ref().is_some_and(|path| std::path::Path::new(path).is_absolute())
                            && std::env::var("VAULTOR_NEXT_SYNC_EDITOR_TEST").is_ok_and(|value| matches!(value.as_str(), "1" | "discovery")))
                            .then(|| profile_root.join("synced-library-editor-qualification"))
                    }
                    #[cfg(not(feature = "synced-library-qualification"))]
                    { None }
                },
            });
            #[cfg(feature = "synced-library-qualification")]
            {
                let fixture_database = (override_root.as_ref().is_some_and(|path| std::path::Path::new(path).is_absolute())
                    && std::env::var("VAULTOR_NEXT_SYNC_FIXTURE").is_ok_and(|value| value == "1"))
                    .then(|| profile_root.join("synced-library-github-fixture.sqlite"));
                app.manage(DesktopSyncFixture {
                    database: fixture_database,
                    bridge: Arc::default(),
                });
            }
            let access_dir = profile_root.join("host-access");
            let pool = Arc::new(OwnerPool::new());
            #[cfg(feature = "host")]
            let catalog = {
                // The Windows authority publishes host-access with one rename on
                // first start. Opening the catalog must not create that directory.
                let catalog_dir = profile_root.join("host-catalog");
                std::fs::create_dir_all(&catalog_dir)?;
                vaultor_next::host::HostCatalog::open(&catalog_dir)?
            };
            #[cfg(feature = "host")]
            let desktop_host = desktop_host::DesktopHost::new(
                access_dir.clone(),
                pool.clone(),
                catalog,
                app.handle().clone(),
            );
            #[cfg(windows)]
            app.manage(windows_drag::NativeDrag::new(override_root.as_ref()
                .and_then(|path| std::path::Path::new(path).parent()).unwrap_or(&data)
                .join("native-export-copies")));
            let root = match override_root.clone() {
                Some(path) => std::path::PathBuf::from(path),
                None => match std::fs::read(&pointer) {
                    Ok(bytes) => serde_json::from_slice::<std::path::PathBuf>(&bytes)
                        .map_err(|_| "The last workspace record is invalid")?,
                    Err(error) if error.kind() == std::io::ErrorKind::NotFound => data.join(
                        if production { "Workspace" } else { "Workspace-M2" },
                    ),
                    Err(error) => return Err(error.into()),
                },
            };
            let active_pointer = if override_root.is_some() {
                None
            } else {
                Some(pointer)
            };
            let preferences_path = active_pointer
                .as_ref()
                .and_then(|p| p.parent())
                .map(|p| p.join("preferences.json"))
                .unwrap_or_else(|| root.join(".profile-preferences.json"));
            let worker = Arc::new(Worker::start(root.clone(), active_pointer.clone())?);
            let storage = worker.storage();
            let canonical_root = root.canonicalize().unwrap_or_else(|_| root.clone());
            let initial_id = storage
                .call(&canonical_root.to_string_lossy(), |w| {
                    Ok(serde_json::json!(w.review_generation()?))
                })
                .ok()
                .and_then(|v| serde_json::from_value::<uuid::Uuid>(v).ok());
            if let Some(id) = initial_id {
                let _ = pool.attach_worker(id, canonical_root.clone(), worker.clone(), true);
                #[cfg(feature = "host")]
                desktop_host.set_active_hint(Some(id));
            }
            #[cfg(feature = "host")]
            app.manage(desktop_host);
            let handle = app.handle().clone();
            #[cfg(windows)]
            let projection = {
                let available=app.get_webview_window("main").as_ref().is_some_and(windows_shell::install);
                app.manage(TrayAvailable(available));
                Arc::new(std::sync::Mutex::new(windows_shell::ActivityProjection::default()))
            };
            let activity = Activity::new_with_pool(
                override_root
                    .as_ref()
                    .map(|p| {
                        std::path::PathBuf::from(p)
                            .parent()
                            .unwrap()
                            .join("next-activity.json")
                    })
                    .unwrap_or(data.join("next-activity.json")),
                storage.clone(),
                Some(pool.clone()),
                move |tasks| {
                    let _ = handle.emit("next-activity", &tasks);
                    #[cfg(windows)]
                    {
                        let app=handle.clone();
                        let projection=projection.clone();
                        let _=handle.run_on_main_thread(move || {
                            if let Some(window)=app.get_webview_window("main") {
                                if let Ok(mut projection)=projection.lock() { projection.update(&window,&tasks); }
                            }
                        });
                    }
                },
            )?;
            if storage
                .call(&root.to_string_lossy(), |w| {
                    let pending: bool = w.pending_cleanup()?;
                    Ok(serde_json::json!(pending))
                })
                .ok()
                .and_then(|v| v.as_bool())
                == Some(true)
            {
                activity.submit(
                    root.to_string_lossy().into_owned(),
                    vaultor_next::transfers::Job::Purge { ids: Some(vec![]) },
                )?;
            }
            #[cfg(windows)]
            {
                let handle=app.handle().clone();
                app.manage(vaultor_next::LinkedMonitor::start(root.canonicalize().unwrap_or(root).to_string_lossy().into_owned(),
                    storage.clone(),activity.clone(),move |workspace| { let _=handle.emit("next-linked-change",workspace); })?);
            }
            app.manage(Arc::new(Transfers::new_with_pool(storage, Some(pool.clone()), activity)));
            app.manage(Arc::new(vaultor_next::writing::WritingService::new(
                override_root
                    .as_ref()
                    .and_then(|p| std::path::Path::new(p).parent())
                    .unwrap_or(&data)
                    .join("writing-dictionary.json"),
            )));
            app.manage(DesktopOwner {
                pool: pool.clone(),
                active: RwLock::new(ActiveDesktop {
                    worker,
                    workspace_id: initial_id,
                    root: canonical_root,
                }),
                pointer: active_pointer,
                preferences_path,
            });
            #[cfg(feature = "host")]
            {
                let handle = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    let hosting = handle.state::<desktop_host::DesktopHost>();
                    let owner = handle.state::<DesktopOwner>();
                    let (active_id, active_root) = owner.active_info();
                    hosting.resume(active_id, active_root).await;
                    let _ = handle.emit("next-host-status", ());
                    hosting.monitor(&handle).await;
                });
            }
            Ok(())
            })();
            if let Err(error) = initialization {
                startup_failure(&error);
                std::process::exit(1);
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            workspace,
            cloud_provider_fixture_available,
            #[cfg(all(windows, feature = "cloud-provider-qualification"))]
            cloud_provider_fixture,
            #[cfg(all(windows, feature = "cloud-provider-qualification"))]
            onedrive_native_available,
            #[cfg(all(windows, feature = "cloud-provider-qualification"))]
            onedrive_native_auth,
            #[cfg(all(windows, feature = "cloud-provider-qualification"))]
            onedrive_native_library,
            #[cfg(all(windows, feature = "cloud-provider-qualification"))]
            google_drive_native_available,
            #[cfg(all(windows, feature = "cloud-provider-qualification"))]
            google_drive_native,
            synced_library_setup_available,
            #[cfg(windows)]
            synced_library_setup,
            synced_library_fixture_available,
            #[cfg(feature = "synced-library-qualification")]
            synced_library_fixture,
            #[cfg(feature = "host")]
            desktop_host::hosting,
            transfer,
            resource_bytes,
            attachment,
            native_resource,
            #[cfg(windows)]
            close_next,
            #[cfg(windows)]
            windows_drag::prepare_drag,
            #[cfg(windows)]
            windows_drag::start_drag,
            #[cfg(windows)]
            windows_drag::release_drag,
            #[cfg(windows)]
            windows_update::next_update_info,
            #[cfg(windows)]
            windows_update::check_next_update,
            #[cfg(windows)]
            windows_update::download_next_update,
            #[cfg(windows)]
            windows_update::install_next_update,
            selected_image,
            pick_editor_text,
            save_table_csv,
            preview::open_media_preview,
            preview::close_media_preview,
            writing
        ])
        .build(tauri::generate_context!());
    let application = match application {
        Ok(application) => application,
        Err(error) => {
            startup_failure(&error);
            std::process::exit(1);
        }
    };
    application.run(|app, event| {
        if matches!(event, tauri::RunEvent::Exit) {
            #[cfg(feature = "host")]
            tauri::async_runtime::block_on(async {
                let hosting = app.state::<desktop_host::DesktopHost>();
                let mut slot = hosting.running.lock().await;
                let _ = desktop_host::DesktopHost::stop(&mut slot).await;
            });
            app.state::<Arc<Transfers>>().activity.shutdown();
            #[cfg(windows)]
            app.state::<vaultor_next::LinkedMonitor>().shutdown();
            app.state::<Arc<vaultor_next::writing::WritingService>>()
                .shutdown_worker();
            app.state::<DesktopOwner>().pool.shutdown_all();
        }
    });
}
