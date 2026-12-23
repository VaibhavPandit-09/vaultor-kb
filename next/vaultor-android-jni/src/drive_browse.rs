use super::{get_string, workspaces, wrap_result};
use jni::{
    objects::{GlobalRef, JByteArray, JClass, JObject, JString, JValue},
    sys::{jlong, jstring},
    JNIEnv, JavaVM,
};
use std::{path::PathBuf, sync::Mutex};
use url::Url;
use uuid::Uuid;
use vaultor_next::{
    synced_cloud_folders::FolderError,
    synced_cloud_session::Request,
    synced_drive_browser::Browser,
    synced_drive_folder::{FullDriveGrant, FULL_DRIVE_SCOPE},
    synced_drive_selection::DriveGet,
};

struct Reader {
    vm: JavaVM,
    wire: GlobalRef,
}

impl DriveGet for Reader {
    fn get(&mut self, url: &Url, limit: usize) -> Result<Vec<u8>, FolderError> {
        let mut env = self.vm.attach_current_thread().map_err(|_| FolderError::ReadFailed)?;
        let result = env.with_local_frame::<_, _, jni::errors::Error>(8, |env| {
            let url = env.new_string(url.as_str())?;
            let response = env.call_method(self.wire.as_obj(), "read", "(Ljava/lang/String;I)[B",
                &[JValue::Object(url.as_ref()), JValue::Int(limit as i32)])?.l()?;
            if response.is_null() { return Ok(None); }
            env.convert_byte_array(JByteArray::from(response)).map(Some)
        });
        if env.exception_check().unwrap_or(false) { let _ = env.exception_clear(); }
        result.map_err(|_| FolderError::ReadFailed)?.ok_or(FolderError::ReconnectRequired)
    }
}

#[derive(serde::Deserialize)]
#[serde(tag = "op", rename_all = "camelCase")]
enum Action {
    Saved,
    OpenSaved,
    Connect { scopes: String, acknowledged: bool, #[serde(default)] reconnect: bool },
    Folders { parent: String, next: bool },
    Select { folder: String },
    Library { request: Request },
    Disconnect,
}

type Slot = Option<(jlong, Uuid, Browser<Reader>)>;
static SESSION: Mutex<Slot> = Mutex::new(None);

fn identity(lease: jlong) -> Option<Uuid> {
    workspaces().lock().ok()?.get(&lease).map(|workspace| workspace.ws_id)
}

#[no_mangle]
pub extern "system" fn Java_com_vaultor_next_nativebridge_VaultorRust_nativeGoogleDriveAvailable(
    _env: JNIEnv<'_>, _class: JClass,
) -> jni::sys::jboolean {
    FullDriveGrant::verify(FULL_DRIVE_SCOPE, true).is_ok().into()
}

#[no_mangle]
pub extern "system" fn Java_com_vaultor_next_nativebridge_VaultorRust_nativeGoogleDrive<'local>(
    mut env: JNIEnv<'local>, _class: JClass, lease: jlong, database: JString<'local>,
    session: JString<'local>, request: JString<'local>, wire: JObject<'local>,
) -> jstring {
    let result = (|| {
        let workspace = identity(lease).ok_or("The local workspace is no longer open.")?;
        // No SDK grant can activate a build without the native publisher flag.
        FullDriveGrant::verify(FULL_DRIVE_SCOPE, true).map_err(|_| "Drive qualification is disabled.")?;
        let session = Uuid::parse_str(&get_string(&mut env, session)?).map_err(|_| "Invalid Drive session.")?;
        let action: Action = serde_json::from_str(&get_string(&mut env, request)?)
            .map_err(|_| "Unknown Drive action.")?;
        // The Activity runs teardown off the UI thread. Wait out a bounded in-flight
        // provider read so an exiting session cannot leave its grant in memory.
        let mut slot = if matches!(&action, Action::Disconnect) {
            SESSION.lock().map_err(|_| "Drive session unavailable.")?
        } else {
            SESSION.try_lock().map_err(|_| "Wait for the current library operation.")?
        };
        let applies = slot.as_ref().is_some_and(|(known, owner, _)| *known == lease && *owner == session);
        let path = PathBuf::from(get_string(&mut env, database)?);
        let value = match action {
            Action::Saved => serde_json::json!({
                "name": Browser::<Reader>::saved_name(&path, &workspace.to_string())?
            }),
            Action::OpenSaved => {
                let browser = Browser::reopen_saved(path, workspace.to_string())?;
                *slot = Some((lease, session, browser));
                serde_json::Value::Null
            }
            Action::Disconnect => {
                if applies { *slot = None; }
                serde_json::Value::Null
            }
            Action::Connect { scopes, acknowledged, reconnect } => {
                let grant = FullDriveGrant::verify(&scopes, acknowledged).map_err(|_| "Google Drive consent is incomplete.")?;
                if wire.is_null() { return Err("Google Drive sign-in is unavailable.".into()); }
                let reader = Reader {
                    vm: env.get_java_vm().map_err(|_| "Drive reader unavailable.")?,
                    wire: env.new_global_ref(wire).map_err(|_| "Drive reader unavailable.")?,
                };
                if identity(lease) != Some(workspace) { return Err("The local workspace changed.".into()); }
                if reconnect {
                    let (_, _, browser) = slot.as_mut().filter(|_| applies)
                        .ok_or("Open the saved library first.")?;
                    browser.reconnect(reader, grant)?;
                    serde_json::Value::Null
                } else {
                    let (browser, root) = Browser::connect(reader, grant)?;
                    if identity(lease) != Some(workspace) { return Err("The local workspace changed.".into()); }
                    *slot = Some((lease, session, browser));
                    serde_json::json!({ "root": root })
                }
            }
            action if applies => match action {
                Action::Folders { parent, next } => {
                    let browser = &mut slot.as_mut().expect("scoped session").2;
                    serde_json::to_value(browser.folders(&parent, next)?).map_err(|_| "Could not display folders.")?
                }
                Action::Select { folder } => {
                    let (_, _, browser) = slot.take().expect("scoped session");
                    *slot = Some((lease, session, browser.select(&folder, path, workspace.to_string())?));
                    serde_json::Value::Null
                }
                Action::Library { request } => {
                    let browser = &mut slot.as_mut().expect("scoped session").2;
                    serde_json::to_value(browser.library(request)?).map_err(|_| "Could not display the library.")?
                }
                _ => unreachable!(),
            },
            _ => return Err("Connect to Google Drive first.".into()),
        };
        if identity(lease) != Some(workspace) { return Err("The local workspace changed.".into()); }
        Ok(value)
    })();
    wrap_result(&mut env, result)
}
