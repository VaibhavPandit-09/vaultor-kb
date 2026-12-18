//! Credential-free session owner for cached personal OneDrive Markdown.
//! Clients supply explicit, short-lived native read transports.
use crate::{
    synced_cloud_folders::{first_children_url, LibraryLocation, StorageProvider},
    synced_cloud_session::{Request, Session, View},
    synced_onedrive::{Get, PersonalOneDrive},
};
use serde::Serialize;
use std::path::PathBuf;

pub struct Browse<T: Get> {
    session: Session<PersonalOneDrive<T>>,
    last_online: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowseView {
    #[serde(flatten)]
    library: View,
    online: bool,
    connection_notice: Option<&'static str>,
}

pub fn personal_root(drive: String, root: String) -> Result<LibraryLocation, &'static str> {
    let location = LibraryLocation {
        provider: StorageProvider::OneDrive,
        // A Personal OneDrive ID identifies the verified account's drive. Do not use
        // an email address, drive display name or an unverified token claim.
        account_id: drive.clone(),
        drive_id: drive,
        folder_id: root,
        name: "Personal OneDrive app folder".into(),
    };
    first_children_url(&location).map_err(|_| "The saved library identity is invalid.")?;
    Ok(location)
}

impl<T: Get> Browse<T> {
    pub fn new(db: PathBuf, workspace: String, location: LibraryLocation) -> Self {
        Self {
            session: Session::offline(db, workspace, location),
            last_online: false,
        }
    }

    pub fn location(&self) -> &LibraryLocation {
        self.session.location()
    }

    pub fn execute(
        &mut self,
        request: Request,
        authorize_read: impl FnOnce() -> Result<T, &'static str>,
    ) -> Result<BrowseView, &'static str> {
        let mut connection_notice = None;
        let library = if self.session.needs_provider(&request)? {
            self.last_online = false;
            let wire = authorize_read()?;
            let provider =
                PersonalOneDrive::open(wire, &self.location().account_id).map_err(|_| {
                    "Could not verify the online app folder. Your saved files are unchanged."
                })?;
            let checked = provider.root().clone();
            let result = self
                .session
                .execute_with_provider(request, &checked, provider)?;
            self.last_online = true;
            connection_notice = Some("Files downloaded for offline use.");
            result
        } else {
            self.session.execute(request, false)?
        };
        Ok(BrowseView {
            library,
            online: self.last_online,
            connection_notice,
        })
    }
}
