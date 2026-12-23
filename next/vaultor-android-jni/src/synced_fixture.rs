use super::{get_string, github_http::AndroidGraphqlHttp, wrap_result};
use jni::{
    objects::{JClass, JObject, JString},
    sys::{jboolean, jstring, JNI_FALSE},
    JNIEnv,
};
use std::{path::Path, sync::Mutex};
use uuid::Uuid;
use vaultor_next::{
    synced_library_android_fixture::{Fixture, Request},
    synced_library_github::GraphqlHttp,
    synced_library_github_fixture,
};

static FIXTURE: Mutex<Option<Fixture>> = Mutex::new(None);
static GITHUB_FIXTURE: Mutex<Option<synced_library_github_fixture::Fixture>> = Mutex::new(None);

#[no_mangle]
pub extern "system" fn Java_com_vaultor_next_nativebridge_VaultorRust_nativeSyncedFixture<'local>(
    mut env: JNIEnv<'local>,
    _class: JClass,
    database: JString,
    workspace: JString,
    request: JString,
    github: jboolean,
    transport: JObject<'local>,
) -> jstring {
    let result = (|| {
        let database = get_string(&mut env, database)?;
        let workspace = get_string(&mut env, workspace)?;
        let request = get_string(&mut env, request)?;
        let database = Path::new(&database);
        let workspace =
            Uuid::parse_str(&workspace).map_err(|_| "Invalid fixture workspace identity.")?;
        let view = if github != JNI_FALSE {
            let request = serde_json::from_str(&request).map_err(|_| "Invalid GitHub fixture request.")?;
            let mut holder = GITHUB_FIXTURE.lock().map_err(|_| "GitHub fixture is unavailable.")?;
            let fixture = holder.get_or_insert_with(synced_library_github_fixture::Fixture::default);
            let mut android = AndroidGraphqlHttp { env: &mut env, transport: &transport };
            let http = if transport.is_null() {
                None
            } else {
                Some(&mut android as &mut dyn GraphqlHttp)
            };
            serde_json::to_value(fixture.execute_with_http(database, workspace, request, http)?)
        } else {
            let request: Request =
                serde_json::from_str(&request).map_err(|_| "Invalid sync fixture request.")?;
            let mut holder = FIXTURE.lock().map_err(|_| "Sync fixture is unavailable.")?;
            serde_json::to_value(
                holder.get_or_insert_with(Fixture::default).execute(database, workspace, request)?,
            )
        };
        view.map_err(|_| "Could not read the sync fixture response.".into())
    })();
    wrap_result(&mut env, result)
}
