//! Personal OneDrive reader. Platform transports own the token and disable redirects.
use crate::synced_cloud_cache::{FolderTransport, PinnedMarkdown};
use crate::synced_cloud_folders::{
    decode_children, first_children_url, FolderEntry, FolderError, LibraryLocation, StorageProvider,
};
use serde_json::{json, Value};
use url::Url;

const GRAPH: &str = "https://graph.microsoft.com/v1.0";
const MAX_METADATA: usize = 1024 * 1024;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Authorization {
    Graph,
    Download,
}

/// Send an authenticated GET only for Graph requests, and send no authorization
/// or cookies for Download requests. Bound reads and disable automatic redirects.
pub trait Get {
    fn get(
        &mut self,
        url: &Url,
        authorization: Authorization,
        limit: usize,
    ) -> Result<Vec<u8>, FolderError>;
}

pub struct PersonalOneDrive<T> {
    transport: T,
    root: LibraryLocation,
}

impl<T: Get> PersonalOneDrive<T> {
    pub fn open(mut transport: T) -> Result<Self, FolderError> {
        let drive = graph(&mut transport, "/me/drive?$select=id,driveType,owner")?;
        if drive["driveType"].as_str() != Some("personal") {
            return Err(FolderError::UnsupportedProvider);
        }
        let drive_id = drive["id"].as_str().ok_or(FolderError::InvalidLocation)?;
        // Bind to the immutable OneDrive owner and drive, never a typed account name.
        let account = drive["owner"]["user"]["id"]
            .as_str()
            .ok_or(FolderError::InvalidLocation)?;
        let folder = graph(
            &mut transport,
            "/me/drive/special/approot?$select=id,name,parentReference,folder,remoteItem,deleted",
        )?;
        if !folder["folder"].is_object()
            || !folder["remoteItem"].is_null()
            || !folder["deleted"].is_null()
            || folder["parentReference"]["driveId"].as_str() != Some(drive_id)
        {
            return Err(FolderError::InvalidLocation);
        }
        let root = LibraryLocation {
            provider: StorageProvider::OneDrive,
            account_id: account.to_owned(),
            drive_id: drive_id.to_owned(),
            folder_id: folder["id"]
                .as_str()
                .ok_or(FolderError::InvalidLocation)?
                .to_owned(),
            name: "Apps/Vaultor".to_owned(),
        };
        first_children_url(&root)?;
        Ok(Self { transport, root })
    }

    pub fn root(&self) -> &LibraryLocation {
        &self.root
    }

    fn read_item(
        &mut self,
        parent: &LibraryLocation,
        file: &FolderEntry,
    ) -> Result<Value, FolderError> {
        // Use the same segment validation as the children endpoint before interpolating an ID.
        first_children_url(&LibraryLocation {
            folder_id: file.id.clone(),
            ..parent.clone()
        })?;
        let item = graph(&mut self.transport, &format!(
            "/drives/{}/items/{}?$select=id,name,parentReference,folder,file,eTag,remoteItem,deleted,size,@microsoft.graph.downloadUrl",
            parent.drive_id, file.id
        ))?;
        let parsed = decode_children(parent, &json!({"value": [item]}))?;
        if parsed.entries.as_slice() != [file.clone()] {
            return Err(FolderError::IncompleteListing);
        }
        Ok(item)
    }
}

impl<T: Get> FolderTransport for PersonalOneDrive<T> {
    fn list(&mut self, url: &Url) -> Result<Value, FolderError> {
        let prefix = format!("/v1.0/drives/{}/items/", self.root.drive_id);
        let item = url
            .path()
            .strip_prefix(&prefix)
            .and_then(|p| p.strip_suffix("/children"))
            .ok_or(FolderError::InvalidLocation)?;
        let expected = first_children_url(&LibraryLocation {
            folder_id: item.to_owned(),
            ..self.root.clone()
        })?;
        if url.origin() != expected.origin()
            || !url.username().is_empty()
            || url.password().is_some()
            || url.fragment().is_some()
        {
            return Err(FolderError::InvalidLocation);
        }
        json_reply(&mut self.transport, url)
    }

    fn read_markdown(
        &mut self,
        parent: &LibraryLocation,
        file: &FolderEntry,
        byte_limit: usize,
    ) -> Result<PinnedMarkdown, FolderError> {
        if parent.provider != self.root.provider
            || parent.drive_id != self.root.drive_id
            || parent.account_id != self.root.account_id
            || file.folder
        {
            return Err(FolderError::InvalidLocation);
        }
        let before = self.read_item(parent, file)?;
        let size = before["size"]
            .as_u64()
            .filter(|n| *n <= byte_limit as u64)
            .ok_or(FolderError::InvalidResponse)?;
        let download = before["@microsoft.graph.downloadUrl"]
            .as_str()
            .and_then(|raw| Url::parse(raw).ok())
            .filter(allowed_download)
            .ok_or(FolderError::InvalidResponse)?;
        let bytes = self
            .transport
            .get(&download, Authorization::Download, byte_limit)?;
        if bytes.len() as u64 != size {
            return Err(FolderError::IncompleteListing);
        }
        let after = self.read_item(parent, file)?;
        if after["size"].as_u64() != Some(size) {
            return Err(FolderError::IncompleteListing);
        }
        Ok(PinnedMarkdown {
            parent: parent.clone(),
            file_id: file.id.clone(),
            revision: file.revision.clone().ok_or(FolderError::InvalidResponse)?,
            bytes,
        })
    }
}

fn graph(transport: &mut impl Get, path: &str) -> Result<Value, FolderError> {
    let url = Url::parse(&format!("{GRAPH}{path}")).map_err(|_| FolderError::InvalidLocation)?;
    json_reply(transport, &url)
}

fn json_reply(transport: &mut impl Get, url: &Url) -> Result<Value, FolderError> {
    serde_json::from_slice(&transport.get(url, Authorization::Graph, MAX_METADATA)?)
        .map_err(|_| FolderError::InvalidResponse)
}

fn allowed_download(url: &Url) -> bool {
    url.scheme() == "https"
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && url.fragment().is_none()
        && url.host_str().is_some_and(|host| {
            host.ends_with(".files.1drv.com") || host.ends_with(".storage.live.com")
        })
}

#[cfg(all(windows, feature = "desktop"))]
pub mod windows {
    use super::{Authorization, FolderError, Get, Url};
    use reqwest::{blocking::Client, redirect, retry};
    use std::{io::Read, time::Duration};
    use zeroize::Zeroizing;

    pub struct Https {
        client: Client,
        authorization: reqwest::header::HeaderValue,
    }

    impl Https {
        /// Called by the native grant owner. Never accept a renderer-supplied bearer token.
        pub fn new(token: &str) -> Result<Self, FolderError> {
            if token.is_empty() || token.len() > 16384 {
                return Err(FolderError::InvalidLocation);
            }
            let value = Zeroizing::new(format!("Bearer {token}"));
            let mut authorization = reqwest::header::HeaderValue::from_str(&value)
                .map_err(|_| FolderError::InvalidLocation)?;
            authorization.set_sensitive(true);
            let client = Client::builder()
                .https_only(true)
                .no_proxy()
                .redirect(redirect::Policy::none())
                .retry(retry::never())
                .connect_timeout(Duration::from_secs(8))
                .timeout(Duration::from_secs(25))
                .build()
                .map_err(|_| FolderError::ReadFailed)?;
            Ok(Self {
                client,
                authorization,
            })
        }
    }

    impl Get for Https {
        fn get(
            &mut self,
            url: &Url,
            auth: Authorization,
            limit: usize,
        ) -> Result<Vec<u8>, FolderError> {
            let mut request = self.client.get(url.clone());
            match auth {
                Authorization::Graph
                    if url.host_str() == Some("graph.microsoft.com")
                        && url.port().is_none()
                        && url.username().is_empty()
                        && url.password().is_none() =>
                {
                    request =
                        request.header(reqwest::header::AUTHORIZATION, self.authorization.clone());
                }
                Authorization::Download if super::allowed_download(url) => {}
                _ => return Err(FolderError::InvalidLocation),
            }
            let response = request.send().map_err(|_| FolderError::ReadFailed)?;
            if !response.status().is_success()
                || response.content_length().is_some_and(|n| n > limit as u64)
            {
                return Err(FolderError::ReadFailed);
            }
            let mut bytes = Vec::new();
            response
                .take(limit as u64 + 1)
                .read_to_end(&mut bytes)
                .map_err(|_| FolderError::ReadFailed)?;
            if bytes.len() > limit {
                return Err(FolderError::ReadFailed);
            }
            Ok(bytes)
        }
    }
}
