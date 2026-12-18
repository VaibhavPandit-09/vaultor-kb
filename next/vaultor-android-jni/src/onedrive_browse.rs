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
    synced_onedrive::{Authorization, Get},
    synced_onedrive_browse::{personal_root, Browse},
};

struct Reader {
    vm: JavaVM,
    wire: GlobalRef,
}
impl Get for Reader {
    fn get(
        &mut self,
        url: &Url,
        authorization: Authorization,
        limit: usize,
    ) -> Result<Vec<u8>, FolderError> {
        let mut env = self
            .vm
            .attach_current_thread()
            .map_err(|_| FolderError::ReadFailed)?;
        let result = env.with_local_frame::<_, _, jni::errors::Error>(8, |env| {
            let url = env.new_string(url.as_str())?;
            let body = env
                .call_method(
                    self.wire.as_obj(),
                    "read",
                    "(Ljava/lang/String;ZI)[B",
                    &[
                        JValue::Object(url.as_ref()),
                        JValue::Bool(u8::from(authorization == Authorization::Graph)),
                        JValue::Int(limit as i32),
                    ],
                )?
                .l()?;
            env.convert_byte_array(JByteArray::from(body))
        });
        if env.exception_check().unwrap_or(false) {
            let _ = env.exception_clear();
        }
        result.map_err(|_| FolderError::ReadFailed)
    }
}

static BROWSER: Mutex<Option<(jlong, Browse<Reader>)>> = Mutex::new(None);

fn identity(lease: jlong) -> Option<Uuid> {
    workspaces()
        .lock()
        .ok()?
        .get(&lease)
        .map(|workspace| workspace.ws_id)
}

#[no_mangle]
pub extern "system" fn Java_com_vaultor_next_nativebridge_VaultorRust_nativeOneDriveBrowse<
    'local,
>(
    mut env: JNIEnv<'local>,
    _class: JClass,
    lease: jlong,
    database: JString<'local>,
    drive: JString<'local>,
    root: JString<'local>,
    request: JString<'local>,
    wire: JObject<'local>,
) -> jstring {
    let result = (|| {
        let workspace = identity(lease).ok_or("The local workspace is no longer open.")?;
        let path = PathBuf::from(get_string(&mut env, database)?);
        let location = personal_root(get_string(&mut env, drive)?, get_string(&mut env, root)?)?;
        let request: Request = serde_json::from_str(&get_string(&mut env, request)?)
            .map_err(|_| "Unknown OneDrive browse request.")?;
        let mut slot = BROWSER
            .try_lock()
            .map_err(|_| "Wait for the current library operation.")?;
        if slot
            .as_ref()
            .is_none_or(|(known, browse)| *known != lease || browse.location() != &location)
        {
            *slot = Some((lease, Browse::new(path, workspace.to_string(), location)));
        }
        if identity(lease) != Some(workspace) {
            return Err("The local workspace changed.".into());
        }
        let view = slot
            .as_mut()
            .expect("browse initialized")
            .1
            .execute(request, || {
                if wire.is_null() {
                    return Err("Connect before refreshing files.");
                }
                Ok(Reader {
                    vm: env
                        .get_java_vm()
                        .map_err(|_| "Could not open the OneDrive reader.")?,
                    wire: env
                        .new_global_ref(wire)
                        .map_err(|_| "Could not open the OneDrive reader.")?,
                })
            })?;
        if identity(lease) != Some(workspace) {
            return Err("The local workspace changed.".into());
        }
        serde_json::to_value(view).map_err(|_| "The OneDrive library is unavailable.".into())
    })();
    wrap_result(&mut env, result)
}
