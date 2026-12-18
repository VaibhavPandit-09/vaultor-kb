//! The initial Drive flow reads an individually authorized Markdown file.
//! A folder selection never implies permission to read or enumerate its contents.
use crate::synced_cloud_folders::FolderError;
use serde_json::Value;
use url::Url;

pub trait DriveGet {
    /// Native transport attaches the current drive.file grant only to this API origin.
    /// Redirects must be disabled and the response read must respect the limit.
    fn get(&mut self, url: &Url, limit: usize) -> Result<Vec<u8>, FolderError>;
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SelectedMarkdown {
    pub id: String,
    pub name: String,
    pub revision: String,
    pub bytes: Vec<u8>,
}

pub fn read_selection(
    transport: &mut impl DriveGet,
    file_id: &str,
    limit: usize,
) -> Result<SelectedMarkdown, FolderError> {
    if file_id.is_empty()
        || file_id.len() > 255
        || !file_id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
    {
        return Err(FolderError::InvalidLocation);
    }
    let file = Url::parse(&format!(
        "https://www.googleapis.com/drive/v3/files/{file_id}"
    ))
    .map_err(|_| FolderError::InvalidLocation)?;
    let mut metadata = file.clone();
    metadata.query_pairs_mut().append_pair(
        "fields",
        "id,name,mimeType,isAppAuthorized,trashed,parents,headRevisionId,size",
    );
    let before = read_metadata(transport, &metadata, file_id)?;
    let size = before["size"]
        .as_str()
        .and_then(|size| size.parse::<usize>().ok())
        .filter(|size| *size <= limit)
        .ok_or(FolderError::InvalidResponse)?;
    let mut media = file;
    media.query_pairs_mut().append_pair("alt", "media");
    let bytes = transport.get(&media, limit)?;
    if bytes.len() != size
        || bytes.contains(&0)
        || std::str::from_utf8(&bytes).is_err()
        || read_metadata(transport, &metadata, file_id)? != before
    {
        return Err(FolderError::IncompleteListing);
    }
    Ok(SelectedMarkdown {
        id: file_id.into(),
        name: before["name"].as_str().expect("validated name").into(),
        revision: before["headRevisionId"]
            .as_str()
            .expect("validated revision")
            .into(),
        bytes,
    })
}

fn read_metadata(
    transport: &mut impl DriveGet,
    url: &Url,
    file_id: &str,
) -> Result<Value, FolderError> {
    let raw = transport.get(url, 64 * 1024)?;
    if raw.len() > 64 * 1024 {
        return Err(FolderError::InvalidResponse);
    }
    let metadata: Value = serde_json::from_slice(&raw).map_err(|_| FolderError::InvalidResponse)?;
    let supported_name = metadata["name"].as_str().is_some_and(|name| {
        name.len() <= 255
            && !name.contains(['/', '\\', ':'])
            && !name.chars().any(char::is_control)
            && name.to_ascii_lowercase().ends_with(".md")
    });
    let media_type = metadata["mimeType"]
        .as_str()
        .is_some_and(|kind| !kind.starts_with("application/vnd.google-apps."));
    let revision = metadata["headRevisionId"].as_str().is_some_and(|revision| {
        !revision.is_empty() && revision.len() <= 255 && !revision.chars().any(char::is_control)
    });
    if metadata["id"].as_str() != Some(file_id)
        || metadata["isAppAuthorized"].as_bool() != Some(true)
        || metadata["trashed"].as_bool() != Some(false)
        || !supported_name
        || !media_type
        || !revision
    {
        return Err(FolderError::UnsupportedProvider);
    }
    Ok(metadata)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    struct Wire {
        authorized: bool,
        folder: bool,
        change: bool,
        media: usize,
    }
    impl DriveGet for Wire {
        fn get(&mut self, url: &Url, limit: usize) -> Result<Vec<u8>, FolderError> {
            assert_eq!(url.host_str(), Some("www.googleapis.com"));
            assert_eq!(url.path(), "/drive/v3/files/selected");
            let out = if url.query() == Some("alt=media") {
                self.media += 1;
                b"# Note".to_vec()
            } else {
                json!({"id":"selected","name":"Selected.md","mimeType":if self.folder {"application/vnd.google-apps.folder"} else {"text/markdown"},
                    "isAppAuthorized":self.authorized,"trashed":false,"parents":["picked-parent"],"size":"6",
                    "headRevisionId":if self.change && self.media > 0 {"new"} else {"old"}}).to_string().into_bytes()
            };
            assert!(out.len() <= limit);
            Ok(out)
        }
    }
    #[test]
    fn drive_selection_checks_the_file_grant_and_never_expands_a_folder() {
        for (authorized, folder) in [(false, false), (true, true)] {
            let mut wire = Wire {
                authorized,
                folder,
                change: false,
                media: 0,
            };
            assert_eq!(
                read_selection(&mut wire, "selected", 1024),
                Err(FolderError::UnsupportedProvider)
            );
            assert_eq!(wire.media, 0);
        }
        let mut wire = Wire {
            authorized: true,
            folder: false,
            change: false,
            media: 0,
        };
        assert_eq!(
            read_selection(&mut wire, "selected", 1024).unwrap().bytes,
            b"# Note"
        );
        let mut wire = Wire {
            authorized: true,
            folder: false,
            change: true,
            media: 0,
        };
        assert_eq!(
            read_selection(&mut wire, "selected", 1024),
            Err(FolderError::IncompleteListing)
        );
    }
}
