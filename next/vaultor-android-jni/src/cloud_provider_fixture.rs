use super::{get_string, workspaces, wrap_result};
use jni::{
    objects::{JClass, JString},
    sys::{jlong, jstring},
    JNIEnv,
};
use std::{path::PathBuf, sync::Mutex};
use uuid::Uuid;
use vaultor_next::{synced_cloud_demo::Demo, synced_cloud_session::Request};

static FIXTURE: Mutex<Option<(jlong, Demo)>> = Mutex::new(None);

fn identity(lease: jlong) -> Option<Uuid> {
    workspaces()
        .lock()
        .ok()?
        .get(&lease)
        .map(|workspace| workspace.ws_id)
}

#[no_mangle]
pub extern "system" fn Java_com_vaultor_next_nativebridge_VaultorRust_nativeCloudProviderFixture<
    'local,
>(
    mut env: JNIEnv<'local>,
    _class: JClass,
    lease: jlong,
    database: JString,
    request: JString,
) -> jstring {
    let result = (|| {
        let workspace = identity(lease).ok_or("The local workspace is no longer open.")?;
        let path = PathBuf::from(get_string(&mut env, database)?);
        let request: Request = serde_json::from_str(&get_string(&mut env, request)?)
            .map_err(|_| "Unknown cloud provider fixture request.")?;
        let mut slot = FIXTURE
            .lock()
            .map_err(|_| "The cloud provider fixture is unavailable.")?;
        if slot.as_ref().is_none_or(|(known, _)| *known != lease) {
            *slot = Some((lease, Demo::new(path, workspace.to_string())?));
        }
        if identity(lease) != Some(workspace) {
            return Err("The local workspace changed.".into());
        }
        let view = slot
            .as_mut()
            .expect("workspace established")
            .1
            .execute(request)?;
        if identity(lease) != Some(workspace) {
            return Err("The local workspace changed.".into());
        }
        serde_json::to_value(view).map_err(|_| "The cloud provider fixture is unavailable.".into())
    })();
    wrap_result(&mut env, result)
}
