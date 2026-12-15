use super::{get_string, wrap_result};
use jni::{
    objects::{JClass, JString},
    sys::jstring,
    JNIEnv,
};
use serde_json::Value;
use std::{path::Path, sync::Mutex};
use uuid::Uuid;
use vaultor_next::synced_library_fixture::{Fixture, Request};

static FIXTURE: Mutex<Option<Fixture>> = Mutex::new(None);

fn execute(
    fixture: &mut Fixture,
    database: &Path,
    workspace: &str,
    json: &str,
) -> Result<Value, String> {
    let workspace = Uuid::parse_str(workspace).map_err(|_| "Invalid fixture workspace identity.")?;
    let request: Request = serde_json::from_str(json).map_err(|_| "Invalid sync fixture request.")?;
    let view = fixture.execute(database, workspace, request)?;
    serde_json::to_value(view).map_err(|_| "Could not read the sync fixture response.".into())
}

#[no_mangle]
pub extern "system" fn Java_com_vaultor_next_nativebridge_VaultorRust_nativeSyncedFixture(
    mut env: JNIEnv,
    _class: JClass,
    database: JString,
    workspace: JString,
    request: JString,
) -> jstring {
    let result = (|| {
        let database = get_string(&mut env, database)?;
        let workspace = get_string(&mut env, workspace)?;
        let request = get_string(&mut env, request)?;
        let mut holder = FIXTURE.lock().map_err(|_| "Sync fixture is unavailable.")?;
        execute(
            holder.get_or_insert_with(Fixture::default),
            Path::new(&database),
            &workspace,
            &request,
        )
    })();
    wrap_result(&mut env, result)
}
