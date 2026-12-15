//! Android setup for the native, repository-scoped GitHub App grant.
use super::{get_string, github_grant_vault::AndroidGrantVault, workspaces, wrap_result};
use jni::{
    objects::{JByteArray, JClass, JObject, JString, JValue},
    sys::{jboolean, jlong, jstring, JNI_FALSE, JNI_TRUE},
    JNIEnv,
};
use serde::{Deserialize, Serialize};
use std::{
    cell::RefCell,
    sync::Mutex,
    time::{Instant, SystemTime, UNIX_EPOCH},
};
use uuid::Uuid;
use vaultor_next::{
    synced_library::{Provider, Repository},
    synced_library_auth::{Authorization, Clock, Error, Http, Operation, Reply, Time, Trust, View},
    synced_library_github::{Github, GraphqlHttp, HttpError, HttpResponse, SetupCatalog},
};
use zeroize::Zeroizing;

type Callbacks<'a, 'env, 'local> = &'a RefCell<&'env mut JNIEnv<'local>>;

struct NativeHttp<'a, 'env, 'local> {
    env: Callbacks<'a, 'env, 'local>,
    client: &'a JObject<'local>,
}

fn receive(
    env: &mut JNIEnv,
    reply: JObject,
    maximum: usize,
) -> jni::errors::Result<Option<Zeroizing<Vec<u8>>>> {
    if reply.is_null() {
        return Ok(None);
    }
    let array = JByteArray::from(reply);
    let length = env.get_array_length(&array)? as usize;
    if length > maximum + 2 {
        return Ok(Some(Zeroizing::new(Vec::new())));
    }
    let bytes = Zeroizing::new(env.convert_byte_array(&array)?);
    env.set_byte_array_region(&array, 0, &vec![0; length])?;
    Ok(Some(bytes))
}

fn reply_bytes(
    env: &mut JNIEnv,
    result: jni::errors::Result<Option<Zeroizing<Vec<u8>>>>,
) -> Result<(u16, Zeroizing<Vec<u8>>), HttpError> {
    if env.exception_check().map_err(|_| HttpError::Interrupted)? {
        env.exception_clear().map_err(|_| HttpError::Interrupted)?;
        return Err(HttpError::Interrupted);
    }
    let wire = result
        .map_err(|_| HttpError::Interrupted)?
        .ok_or(HttpError::Interrupted)?;
    match wire.as_slice() {
        [high, low, body @ ..] => {
            let status = u16::from_be_bytes([*high, *low]);
            if !(100..=599).contains(&status) {
                return Err(HttpError::Interrupted);
            }
            Ok((status, Zeroizing::new(body.to_vec())))
        }
        [] => Err(HttpError::Limit),
        _ => Err(HttpError::Interrupted),
    }
}

impl Http for NativeHttp<'_, '_, '_> {
    fn request(
        &mut self,
        op: Operation,
        form: &[(&str, &str)],
        access: Option<&str>,
    ) -> Result<Reply, Error> {
        let (number, installation) = match op {
            Operation::Device => (0, String::new()),
            Operation::Token => (1, String::new()),
            Operation::Account => (2, String::new()),
            Operation::Installations => (3, String::new()),
            Operation::Repositories(id) => (4, id.to_string()),
        };
        let encoded = Zeroizing::new(
            url::form_urlencoded::Serializer::new(String::new())
                .extend_pairs(form.iter().copied())
                .finish(),
        );
        let mut env = self.env.try_borrow_mut().map_err(|_| Error::Unavailable)?;
        let result = env.with_local_frame(8, |env| {
            let id = JObject::from(env.new_string(installation)?);
            let body = JObject::from(env.byte_array_from_slice(encoded.as_bytes())?);
            let token = match access {
                Some(value) => JObject::from(env.byte_array_from_slice(value.as_bytes())?),
                None => JObject::null(),
            };
            let reply = env
                .call_method(
                    self.client,
                    "exchange",
                    "(ILjava/lang/String;[B[B)[B",
                    &[
                        JValue::Int(number),
                        JValue::Object(&id),
                        JValue::Object(&body),
                        JValue::Object(&token),
                    ],
                )?
                .l()?;
            receive(env, reply, 64 * 1024)
        });
        let (status, body) = reply_bytes(&mut env, result).map_err(|error| match error {
            HttpError::Interrupted => Error::Unavailable,
            HttpError::Limit => Error::InvalidReply,
        })?;
        Ok(Reply { status, body })
    }
}

struct SetupGraph<'a, 'env, 'local, 'token> {
    env: Callbacks<'a, 'env, 'local>,
    client: &'a JObject<'local>,
    token: &'token str,
}

impl GraphqlHttp for SetupGraph<'_, '_, '_, '_> {
    fn post(&mut self, json: &[u8], maximum: usize) -> Result<HttpResponse, HttpError> {
        let limit = i32::try_from(maximum).map_err(|_| HttpError::Limit)?;
        let mut env = self
            .env
            .try_borrow_mut()
            .map_err(|_| HttpError::Interrupted)?;
        let result = env.with_local_frame(8, |env| {
            let body = JObject::from(env.byte_array_from_slice(json)?);
            let token = JObject::from(env.byte_array_from_slice(self.token.as_bytes())?);
            let reply = env
                .call_method(
                    self.client,
                    "graph",
                    "([B[BI)[B",
                    &[
                        JValue::Object(&body),
                        JValue::Object(&token),
                        JValue::Int(limit),
                    ],
                )?
                .l()?;
            receive(env, reply, maximum)
        });
        let (status, body) = reply_bytes(&mut env, result)?;
        Ok(HttpResponse {
            status,
            body: body.to_vec(),
        })
    }
}

fn configured_trust(workspace: Uuid) -> Option<Trust> {
    if cfg!(feature = "synced-library-fixture") {
        return None;
    }
    fn id(value: Option<&str>) -> Option<u64> {
        value?.parse::<u64>().ok().filter(|value| *value > 0)
    }
    fn identifier(value: Option<&str>) -> Option<String> {
        value
            .filter(|value| {
                !value.is_empty()
                    && value.len() <= 128
                    && value
                        .bytes()
                        .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
            })
            .map(str::to_owned)
    }
    Some(Trust {
        workspace,
        client_id: identifier(option_env!("VAULTOR_SYNC_GITHUB_CLIENT_ID"))?,
        account_id: id(option_env!("VAULTOR_SYNC_GITHUB_ACCOUNT_ID"))?,
        app_id: id(option_env!("VAULTOR_SYNC_GITHUB_APP_ID"))?,
        installation_id: id(option_env!("VAULTOR_SYNC_GITHUB_INSTALLATION_ID"))?,
        repository_id: id(option_env!("VAULTOR_SYNC_GITHUB_REPOSITORY_ID"))?,
        repository_node_id: identifier(option_env!("VAULTOR_SYNC_GITHUB_REPOSITORY_NODE_ID"))?,
    })
}

struct NativeClock {
    elapsed_at_start: u64,
    started: Instant,
}

impl Clock for NativeClock {
    fn now(&self) -> Time {
        Time {
            monotonic_ms: self
                .elapsed_at_start
                .saturating_add(self.started.elapsed().as_millis() as u64),
            unix_seconds: SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_secs(),
        }
    }
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
enum Request {
    Status,
    Connect,
    Poll { id: Uuid },
    Cancel { id: Uuid },
    Disconnect,
    ListBranches { handle: Uuid },
    SelectBranch { handle: Uuid, branch: String },
}

#[derive(Serialize)]
struct Response {
    authorization: View,
    branch: Option<String>,
    catalog: Option<SetupCatalog>,
    message: Option<&'static str>,
}

struct Session {
    lease: jlong,
    auth: Authorization,
    branch: Option<String>,
}

fn message(error: Error) -> &'static str {
    match error {
        Error::StaleHandle => "Connect GitHub again before loading branches.",
        Error::Storage => "Could not access the protected GitHub grant.",
        Error::Denied | Error::WrongScope => {
            "GitHub did not grant access to the configured private repository."
        }
        _ => "GitHub authorization could not complete. Try again.",
    }
}

fn run_setup<'local>(
    env: &mut JNIEnv<'local>,
    lease: jlong,
    request: JString<'local>,
    client: JObject<'local>,
    store: JObject<'local>,
    sessions: &Mutex<Option<Session>>,
    trust: impl FnOnce(Uuid) -> Option<Trust>,
) -> Result<serde_json::Value, String> {
    let workspace = open_workspace(lease).ok_or("The local workspace is no longer open.")?;
    let trust = trust(workspace).ok_or("GitHub setup is unavailable in this build.")?;
    let request: Request = serde_json::from_str(&get_string(env, request)?)
        .map_err(|_| "Invalid GitHub setup request.")?;
    let elapsed_at_start =
        env.call_static_method("android/os/SystemClock", "elapsedRealtime", "()J", &[])
            .and_then(|value| value.j())
            .map_err(|_| "The Android authorization clock is unavailable.")? as u64;
    let clock = NativeClock {
        elapsed_at_start,
        started: Instant::now(),
    };
    let callbacks = RefCell::new(env);
    let mut vault = AndroidGrantVault {
        env: &callbacks,
        store: &store,
    };
    let mut http = NativeHttp {
        env: &callbacks,
        client: &client,
    };
    let mut current = sessions
        .lock()
        .map_err(|_| "GitHub setup is unavailable.")?;
    if current
        .as_ref()
        .is_none_or(|session| session.lease != lease)
    {
        let mut auth = Authorization::new(trust);
        auth.resume(&mut vault, &clock).map_err(message)?;
        *current = Some(Session {
            lease,
            auth,
            branch: None,
        });
    }
    let session = current.as_mut().ok_or("GitHub setup is unavailable.")?;
    let mut catalog = None;
    let had_handle = session.auth.view(&clock).connection_handle.is_some();
    let newly_authorizing = matches!(request, Request::Poll { .. }) && !had_handle;
    let outcome = match request {
        Request::Status => Ok(()),
        Request::Connect => session
            .auth
            .start(&mut http, &clock)
            .map(|_| ())
            .map_err(message),
        Request::Poll { id } => session
            .auth
            .poll(id, &mut http, &mut vault, &clock)
            .map(|_| ())
            .map_err(message),
        Request::Cancel { id } => session
            .auth
            .cancel(id, &mut vault, &clock)
            .map(|_| ())
            .map_err(message),
        Request::Disconnect => {
            session.branch = None;
            session.auth.disconnect(&mut vault).map_err(message)
        }
        Request::ListBranches { handle } | Request::SelectBranch { handle, .. } => {
            let selected = match request {
                Request::SelectBranch { branch, .. } => Some(branch),
                _ => None,
            };
            let result =
                session
                    .auth
                    .with_access(handle, &mut http, &mut vault, &clock, |token, repo| {
                        let transport = || SetupGraph {
                            env: &callbacks,
                            client: &client,
                            token,
                        };
                        let found = Github::setup(transport(), repo.into())
                            .map_err(|_| "Could not load branches for the verified repository.")?;
                        if let Some(branch) = &selected {
                            if !found.branches.contains(branch) {
                                return Err("That branch is unavailable. Refresh the branch list.");
                            }
                            let scope = Repository {
                                provider: "github".into(),
                                id: repo.into(),
                                branch: branch.clone(),
                            };
                            Github::new(transport(), repo.into(), branch.clone())
                                .and_then(|mut git| git.head(&scope))
                                .map_err(|_| "The selected branch is no longer available.")?;
                        }
                        Ok(found)
                    });
            match result {
                Ok(Ok(found)) => {
                    if selected.is_some() {
                        session.branch = selected;
                    }
                    catalog = Some(found);
                    Ok(())
                }
                Ok(Err(error)) => Err(error),
                Err(error) => Err(message(error)),
            }
        }
    };
    let authorization = session.auth.view(&clock);
    if authorization.connection_handle.is_none() {
        session.branch = None;
    }
    if open_workspace(lease) != Some(workspace) {
        if newly_authorizing && authorization.connection_handle.is_some() {
            session.auth.disconnect(&mut vault).map_err(message)?;
        }
        *current = None;
        return Err("The local workspace changed. Reopen GitHub setup.".into());
    }
    serde_json::to_value(Response {
        authorization,
        branch: session.branch.clone(),
        catalog,
        message: outcome.err(),
    })
    .map_err(|_| "Could not read GitHub setup status.".into())
}

fn open_workspace(lease: jlong) -> Option<Uuid> {
    workspaces()
        .lock()
        .ok()?
        .get(&lease)
        .map(|entry| entry.ws_id)
}

static LIVE: Mutex<Option<Session>> = Mutex::new(None);

#[no_mangle]
pub extern "system" fn Java_com_vaultor_next_nativebridge_VaultorRust_nativeGitHubSetupAvailable(
    _env: JNIEnv,
    _class: JClass,
) -> jboolean {
    if configured_trust(Uuid::nil()).is_some() {
        JNI_TRUE
    } else {
        JNI_FALSE
    }
}

#[no_mangle]
pub extern "system" fn Java_com_vaultor_next_nativebridge_VaultorRust_nativeGitHubSetup<'local>(
    mut env: JNIEnv<'local>,
    _class: JClass,
    lease: jlong,
    request: JString<'local>,
    client: JObject<'local>,
    store: JObject<'local>,
) -> jstring {
    let result = run_setup(
        &mut env,
        lease,
        request,
        client,
        store,
        &LIVE,
        configured_trust,
    );
    wrap_result(&mut env, result)
}

#[cfg(feature = "synced-library-fixture")]
#[no_mangle]
pub extern "system" fn Java_com_vaultor_next_nativebridge_VaultorRust_nativeGitHubSetupFixture<
    'local,
>(
    mut env: JNIEnv<'local>,
    _class: JClass,
    lease: jlong,
    request: JString<'local>,
    client: JObject<'local>,
    store: JObject<'local>,
) -> jstring {
    static MOCK: Mutex<Option<Session>> = Mutex::new(None);
    let result = run_setup(
        &mut env,
        lease,
        request,
        client,
        store,
        &MOCK,
        |workspace| {
            Some(Trust {
                workspace,
                client_id: "VaultorSetupFixture".into(),
                account_id: 101,
                app_id: 102,
                installation_id: 103,
                repository_id: 104,
                repository_node_id: "R_setupFixture".into(),
            })
        },
    );
    wrap_result(&mut env, result)
}
