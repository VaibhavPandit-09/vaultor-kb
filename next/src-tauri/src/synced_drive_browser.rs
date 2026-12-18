//! Shared state for the disabled Google Drive qualification entry points.
use crate::{
    synced_cloud_folders::FolderEntry,
    synced_cloud_session::{Request, Session, View},
    synced_drive_folder::{DriveFolder, DriveFolderPicker, FullDriveGrant},
    synced_drive_selection::DriveGet,
};
use serde::Serialize;
use std::path::PathBuf;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Choices {
    folders: Vec<FolderEntry>,
    more: bool,
}

pub enum Browser<T> {
    Choose(DriveFolderPicker<T>),
    Library(Session<DriveFolder<T>>),
}

impl<T: DriveGet> Browser<T> {
    pub fn connect(wire: T, grant: FullDriveGrant) -> Result<(Self, String), &'static str> {
        let picker = DriveFolderPicker::open(wire, grant)
            .map_err(|_| "Could not verify your Google Drive account and folders.")?;
        let root = picker.root_id().to_owned();
        Ok((Self::Choose(picker), root))
    }

    pub fn folders(&mut self, parent: &str, next: bool) -> Result<Choices, &'static str> {
        let Self::Choose(picker) = self else { return Err("Reconnect to choose another folder.") };
        let (folders, more) = picker.folders(parent, next)
            .map_err(|_| "Could not list folders. Return to the last available location and retry.")?;
        Ok(Choices { folders, more })
    }

    pub fn select(self, folder: &str, database: PathBuf, workspace: String) -> Result<Self, &'static str> {
        let Self::Choose(picker) = self else { return Err("Reconnect to choose another folder.") };
        let reader = picker.select(folder)
            .map_err(|_| "Could not verify this folder. Reconnect and choose it again.")?;
        let location = reader.root().clone();
        Ok(Self::Library(Session::new(database, workspace, location, reader)))
    }

    pub fn library(&mut self, request: Request) -> Result<View, &'static str> {
        let Self::Library(library) = self else { return Err("Choose a folder before opening the library.") };
        library.execute(request, true)
    }
}
