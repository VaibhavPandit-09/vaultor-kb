//! Shared state for the disabled Google Drive qualification entry points.
use crate::{
    synced_cloud_cache::open_local,
    synced_cloud_folders::{FolderEntry, LibraryLocation, StorageProvider},
    synced_cloud_session::{Request, Session, View},
    synced_drive_folder::{DriveFolder, DriveFolderPicker, FullDriveGrant},
    synced_drive_selection::DriveGet,
};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use std::path::{Path, PathBuf};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Choices {
    folders: Vec<FolderEntry>,
    more: bool,
}

pub enum Browser<T> {
    Choose(DriveFolderPicker<T>),
    Library { session: Session<DriveFolder<T>>, saved: Option<(PathBuf, String)> },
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
        Ok(Self::Library {
            session: Session::new(database.clone(), workspace.clone(), location, reader),
            saved: Some((database, workspace)),
        })
    }

    pub fn saved_name(database: &Path, workspace: &str) -> Result<Option<String>, &'static str> {
        Ok(read_saved_location(database, workspace)?.map(|location| location.name))
    }

    pub fn reopen_saved(database: PathBuf, workspace: String) -> Result<Self, &'static str> {
        let location = read_saved_location(&database, &workspace)?
            .ok_or("Download a library before opening it offline.")?;
        Ok(Self::Library { session: Session::offline(database, workspace, location), saved: None })
    }

    /// Verify the original account and immutable folder before replacing the native reader.
    /// Reauthorization only changes the credential. Refresh remains a separate user action.
    pub fn reconnect(&mut self, wire: T, grant: FullDriveGrant) -> Result<(), &'static str> {
        let Self::Library { session, .. } = self else { return Err("Open the saved library first.") };
        let location = session.location();
        let reader = DriveFolder::open(wire, grant, &location.folder_id, Some(&location.account_id))
            .map_err(|_| "Could not verify the original account and folder. Saved files and edits are still available.")?;
        let verified = reader.root().clone();
        session.reconnect(&verified, reader)
    }

    pub fn library(&mut self, request: Request) -> Result<View, &'static str> {
        let Self::Library { session, saved } = self else { return Err("Choose a folder before opening the library.") };
        let opening = matches!(&request, Request::OpenLibrary);
        let view = session.execute(request, session.has_transport())?;
        if opening {
            if let Some((database, workspace)) = saved.as_ref() {
                let location = session.location();
                saved_db(database)?.execute(
                    "INSERT INTO drive_saved_library(workspace, account, folder, name) VALUES (?1, ?2, ?3, ?4)
                     ON CONFLICT(workspace) DO UPDATE SET account=excluded.account, folder=excluded.folder, name=excluded.name",
                    params![workspace, location.account_id, location.folder_id, location.name],
                ).map_err(|_| SAVED_ERROR)?;
            }
        }
        Ok(view)
    }
}

const SAVED_ERROR: &str = "The saved library identity is unavailable.";

fn saved_db(database: &Path) -> Result<Connection, &'static str> {
    let db = Connection::open(database).map_err(|_| SAVED_ERROR)?;
    db.busy_timeout(std::time::Duration::from_millis(1500)).map_err(|_| SAVED_ERROR)?;
    db.execute_batch("CREATE TABLE IF NOT EXISTS drive_saved_library(
        workspace TEXT PRIMARY KEY, account TEXT NOT NULL, folder TEXT NOT NULL, name TEXT NOT NULL
    );").map_err(|_| SAVED_ERROR)?;
    Ok(db)
}

fn read_saved_location(database: &Path, workspace: &str) -> Result<Option<LibraryLocation>, &'static str> {
    if !database.exists() { return Ok(None); }
    let mut db = saved_db(database)?;
    let location = db.query_row(
        "SELECT account, folder, name FROM drive_saved_library WHERE workspace=?1", [workspace], |row| {
            let account: String = row.get(0)?;
            Ok(LibraryLocation {
                provider: StorageProvider::GoogleDrive, drive_id: account.clone(), account_id: account,
                folder_id: row.get(1)?, name: row.get(2)?,
            })
        },
    ).optional().map_err(|_| SAVED_ERROR)?;
    if let Some(location) = location {
        let has_snapshot = open_local(&mut db, workspace, &location).map_err(|_| SAVED_ERROR)?
            .snapshot_version().map_err(|_| SAVED_ERROR)?.is_some();
        return Ok(has_snapshot.then_some(location));
    }
    Ok(None)
}
