//! Disposable Library integration for the shared device-flow state machine.
use super::{get_string, github_grant_vault::AndroidGrantVault, wrap_result};
use jni::{
    objects::{JClass, JObject, JString},
    sys::jstring,
    JNIEnv,
};
use serde::{Deserialize, Serialize};
use std::{cell::RefCell, path::Path, sync::Mutex};
use uuid::Uuid;
use vaultor_next::{
    synced_library_auth::{Error, Vault, View as AuthorizationView},
    synced_library_android_fixture_auth::FixtureAuth,
    synced_library_github_fixture::{
        Branch, Fixture, Request as NoteRequest, Sample, SampleRepository, View as NoteView,
    },
};

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
enum Request {
    Open,
    Start,
    Poll { id: Uuid },
    Approve { id: Uuid },
    Cancel { id: Uuid },
    Expire { id: Uuid },
    Save { session: Uuid, markdown: String },
    Sync { session: Uuid, handle: Uuid },
    Refresh { handle: Uuid },
    LoseRefresh { handle: Uuid },
    Revoke { handle: Uuid },
    Disconnect,
}

#[derive(Serialize)]
struct View {
    authorization: AuthorizationView,
    library: NoteView,
    retry: bool,
}

struct DeviceFixture {
    auth: FixtureAuth,
    notes: Fixture,
}

impl DeviceFixture {
    fn new(workspace: Uuid, vault: &mut impl Vault) -> Result<Self, Error> {
        let mut auth = FixtureAuth::new(workspace);
        auth.resume(vault)?;
        Ok(Self {
            auth,
            notes: Fixture::default(),
        })
    }

    fn execute(
        &mut self,
        database: &Path,
        request: Request,
        vault: &mut impl Vault,
    ) -> Result<View, String> {
        let workspace = self.auth.workspace;
        let mut retry = false;
        let mut library = match request {
            Request::Open => self.open(database, vault)?,
            Request::Start => {
                self.auth.start().map_err(auth_error)?;
                self.notes
                    .execute(database, workspace, NoteRequest::Status)?
            }
            Request::Poll { id } => {
                let before = self.auth.view().connection_handle;
                let after = self
                    .auth
                    .poll(id, vault)
                    .map_err(auth_error)?
                    .connection_handle;
                if before.is_none() && after.is_some() {
                    self.open(database, vault)?
                } else {
                    self.notes
                        .execute(database, workspace, NoteRequest::Status)?
                }
            }
            Request::Approve { id } => {
                self.auth.approve(id).map_err(auth_error)?;
                self.notes
                    .execute(database, workspace, NoteRequest::Status)?
            }
            Request::Cancel { id } => {
                self.auth.cancel(id, vault).map_err(auth_error)?;
                self.notes
                    .execute(database, workspace, NoteRequest::Disconnect)?
            }
            Request::Expire { id } => {
                self.auth.expire_code(id).map_err(auth_error)?;
                self.notes
                    .execute(database, workspace, NoteRequest::Status)?
            }
            Request::Save { session, markdown } => {
                self.notes
                    .execute(database, workspace, NoteRequest::Save { session, markdown })?
            }
            Request::Sync { session, handle } => {
                // A stale editor fails closed in the shared fixture before any note operation.
                let access = self.auth.use_mock_access(handle, vault, |_| {
                    self.notes.execute(
                        database,
                        workspace,
                        NoteRequest::Connect {
                            repository: SampleRepository::NotesSandbox,
                        },
                    )?;
                    self.notes
                        .execute(database, workspace, NoteRequest::Sync { session })
                });
                match access {
                    Ok(view) => view?,
                    Err(Error::Denied | Error::Unavailable | Error::WrongScope) => {
                        retry = true;
                        self.notes
                            .execute(database, workspace, NoteRequest::Status)?
                    }
                    Err(error) => return Err(auth_error(error)),
                }
            }
            Request::Refresh { handle } => {
                self.auth.expire_access(handle).map_err(auth_error)?;
                self.auth
                    .use_mock_access(handle, vault, |_| ())
                    .map_err(auth_error)?;
                self.notes
                    .execute(database, workspace, NoteRequest::Status)?
            }
            Request::LoseRefresh { handle } => {
                self.auth.lose_refresh_reply(handle).map_err(auth_error)?;
                match self.auth.use_mock_access(handle, vault, |_| ()) {
                    Err(Error::Unavailable) => retry = true,
                    Err(error) => return Err(auth_error(error)),
                    Ok(()) => return Err("The simulated refresh unexpectedly completed.".into()),
                }
                self.notes
                    .execute(database, workspace, NoteRequest::Status)?
            }
            Request::Revoke { handle } => {
                match self.auth.revoke(handle, vault) {
                    Err(Error::Denied) => {}
                    Err(error) => return Err(auth_error(error)),
                    Ok(()) => return Err("The simulated grant was not revoked.".into()),
                }
                self.notes
                    .execute(database, workspace, NoteRequest::Disconnect)?
            }
            Request::Disconnect => {
                self.auth.disconnect(vault).map_err(auth_error)?;
                self.notes
                    .execute(database, workspace, NoteRequest::Disconnect)?
            }
        };
        let authorization = self.auth.view();
        if authorization.connection_handle.is_none() {
            library = self
                .notes
                .execute(database, workspace, NoteRequest::Disconnect)?;
        }
        Ok(View {
            authorization,
            library,
            retry,
        })
    }

    fn open(&mut self, database: &Path, vault: &mut impl Vault) -> Result<NoteView, String> {
        let workspace = self.auth.workspace;
        if let Some(handle) = self.auth.view().connection_handle {
            // Pull during first setup only. Reopening or approving a replacement grant never syncs.
            let access = self.auth.use_mock_access(handle, vault, |_| {
                let view = self.notes.execute(
                    database,
                    workspace,
                    NoteRequest::Connect {
                        repository: SampleRepository::NotesSandbox,
                    },
                )?;
                if view.branch.is_none() {
                    self.notes.execute(
                        database,
                        workspace,
                        NoteRequest::SelectBranch {
                            branch: Branch::Main,
                        },
                    )?;
                }
                self.notes.execute(
                    database,
                    workspace,
                    NoteRequest::Open {
                        sample: Sample::Plan,
                    },
                )
            });
            match access {
                Ok(view) => return view,
                Err(Error::Denied | Error::WrongScope | Error::Unavailable) => {}
                Err(error) => return Err(auth_error(error)),
            }
        }
        let library = self
            .notes
            .execute(database, workspace, NoteRequest::Disconnect)?;
        if library.branch.is_some() {
            self.notes.execute(
                database,
                workspace,
                NoteRequest::Open {
                    sample: Sample::Plan,
                },
            )
        } else {
            Ok(library)
        }
    }
}

fn auth_error(error: Error) -> String {
    match error {
        Error::Storage => {
            "Could not access the protected GitHub grant. Your notes remain on this device."
        }
        Error::StaleHandle => "That GitHub session ended. Reopen the connection.",
        _ => "Could not verify the GitHub grant. Your saved edits remain on this device.",
    }
    .into()
}

static FIXTURE: Mutex<Option<DeviceFixture>> = Mutex::new(None);

#[no_mangle]
pub extern "system" fn Java_com_vaultor_next_nativebridge_VaultorRust_nativeGitHubAuthorizationFixture<
    'local,
>(
    mut env: JNIEnv<'local>,
    _class: JClass,
    database: JString,
    workspace: JString,
    request: JString,
    store: JObject<'local>,
) -> jstring {
    let result = (|| {
        let database = get_string(&mut env, database)?;
        let workspace = Uuid::parse_str(&get_string(&mut env, workspace)?)
            .map_err(|_| "Invalid fixture workspace identity.")?;
        let request = serde_json::from_str(&get_string(&mut env, request)?)
            .map_err(|_| "Invalid device authorization fixture request.")?;
        let mut holder = FIXTURE
            .lock()
            .map_err(|_| "Authorization fixture is unavailable.")?;
        let callbacks = RefCell::new(&mut env);
        let mut vault = AndroidGrantVault {
            env: &callbacks,
            store: &store,
        };
        if holder
            .as_ref()
            .is_none_or(|fixture| fixture.auth.workspace != workspace)
        {
            *holder = Some(DeviceFixture::new(workspace, &mut vault).map_err(auth_error)?);
        }
        let fixture = holder
            .as_mut()
            .ok_or("Authorization fixture is unavailable.")?;
        let view = fixture.execute(Path::new(&database), request, &mut vault)?;
        serde_json::to_value(view).map_err(|_| "Could not read the authorization fixture.".into())
    })();
    wrap_result(&mut env, result)
}
