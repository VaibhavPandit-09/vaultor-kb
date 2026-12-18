//! The initial Drive flow reads an individually authorized Markdown file.
//! A folder selection never implies permission to read or enumerate its contents.
use crate::synced_cloud_folders::FolderError;
use serde_json::Value;
use url::Url;

const DRIVE_FILE: &str = "https://www.googleapis.com/auth/drive.file";
const PICKER_URL: &str = "https://accounts.google.com/o/oauth2/v2/auth";
const MAX_SELECTION: usize = 32;

pub struct DesktopPicker {
    callback: Url,
    state: String,
}

pub struct PickerSelection {
    // Keep the authorization code in the native exchange path.
    pub code: String,
    pub file_ids: Vec<String>,
}

#[derive(Debug, PartialEq, Eq)]
pub enum PickerError {
    InvalidSetup,
    InvalidResponse,
    Cancelled,
}

impl DesktopPicker {
    /// The caller binds the loopback socket and generates a fresh random state and
    /// the S256 challenge for a verifier retained only by the native OAuth owner.
    pub fn start(
        client_id: &str,
        callback: Url,
        state: String,
        challenge: &str,
    ) -> Result<(Self, Url), PickerError> {
        if !client_id.ends_with(".apps.googleusercontent.com")
            || client_id.len() > 255
            || !client_id
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'.'))
            || callback.scheme() != "http"
            || callback.host_str() != Some("127.0.0.1")
            || !callback.port().is_some_and(|port| port != 0)
            || callback.path() != "/vaultor/drive"
            || !callback.username().is_empty()
            || callback.password().is_some()
            || callback.query().is_some()
            || callback.fragment().is_some()
            || !(32..=128).contains(&state.len())
            || !state.bytes().all(base64_url_character)
            || challenge.len() != 43
            || !challenge.bytes().all(base64_url_character)
        {
            return Err(PickerError::InvalidSetup);
        }
        let mut url = Url::parse(PICKER_URL).map_err(|_| PickerError::InvalidSetup)?;
        url.query_pairs_mut()
            .append_pair("client_id", client_id)
            .append_pair("redirect_uri", callback.as_str())
            .append_pair("scope", DRIVE_FILE)
            .append_pair("response_type", "code")
            .append_pair("access_type", "offline")
            .append_pair("prompt", "consent")
            .append_pair("trigger_onepick", "true")
            .append_pair("allow_multiple", "true")
            .append_pair("code_challenge_method", "S256")
            .append_pair("code_challenge", challenge)
            .append_pair("state", &state);
        Ok((Self { callback, state }, url))
    }

    // Consume the attempt. A retry starts with its own state and verifier.
    pub fn finish(self, response: &Url) -> Result<PickerSelection, PickerError> {
        let mut callback = response.clone();
        callback.set_query(None);
        if callback != self.callback || response.as_str().len() > 16384 {
            return Err(PickerError::InvalidResponse);
        }
        let mut parameters = std::collections::HashMap::new();
        for (name, value) in response.query_pairs() {
            if parameters.insert(name, value).is_some() {
                return Err(PickerError::InvalidResponse);
            }
        }
        let get = |name| parameters.get(name).map(|value| value.as_ref());
        if get("state") != Some(self.state.as_str()) {
            return Err(PickerError::InvalidResponse);
        }
        if let Some(error) = get("error") {
            return Err(if error == "access_denied" && get("code").is_none() {
                PickerError::Cancelled
            } else {
                PickerError::InvalidResponse
            });
        }
        if get("scope") != Some(DRIVE_FILE) {
            return Err(PickerError::InvalidResponse);
        }
        let code = get("code")
            .filter(|code| {
                !code.is_empty() && code.len() <= 4096 && !code.chars().any(char::is_control)
            })
            .ok_or(PickerError::InvalidResponse)?;
        let file_ids =
            parse_picked_file_ids(get("picked_file_ids").ok_or(PickerError::InvalidResponse)?)?;
        Ok(PickerSelection {
            code: code.to_owned(),
            file_ids,
        })
    }
}

/// Parse the same picked_file_ids value from a verified desktop or Android
/// Picker return. The selection is an explicit set of files, without a
/// folder grant or implicit enumeration.
pub fn parse_picked_file_ids(value: &str) -> Result<Vec<String>, PickerError> {
    let mut file_ids = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for id in value.split(',') {
        if !valid_file_id(id) || !seen.insert(id) || file_ids.len() == MAX_SELECTION {
            return Err(PickerError::InvalidResponse);
        }
        file_ids.push(id.to_owned());
    }
    Ok(file_ids)
}

fn base64_url_character(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-')
}

fn valid_file_id(value: &str) -> bool {
    !value.is_empty() && value.len() <= 255 && value.bytes().all(base64_url_character)
}

pub trait DriveGet {
    /// Native transport attaches the explicitly verified Drive grant only to this API origin.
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
    if !valid_file_id(file_id) {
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

    const CALLBACK: &str = "http://127.0.0.1:58937/vaultor/drive";
    const STATE: &str = "bPik1gC32_XdZe3oo3xpiVu7m8x05k7Fku00YHHMtsA";
    const CHALLENGE: &str = "WXnQAY2-TQdxCp-mXfZhzx1t5x0glV-XSrjXwhtpL_w";

    fn picker() -> (DesktopPicker, Url) {
        DesktopPicker::start(
            "fixture.apps.googleusercontent.com",
            Url::parse(CALLBACK).unwrap(),
            STATE.to_owned(),
            CHALLENGE,
        )
        .unwrap()
    }

    #[test]
    fn desktop_picker_requests_explicit_files_and_accepts_only_the_scoped_callback() {
        let (picker, browser) = picker();
        let parameters: std::collections::HashMap<_, _> = browser.query_pairs().collect();
        assert_eq!(browser.host_str(), Some("accounts.google.com"));
        assert_eq!(parameters.get("scope").unwrap(), DRIVE_FILE);
        assert_eq!(parameters.get("trigger_onepick").unwrap(), "true");
        assert_eq!(parameters.get("code_challenge_method").unwrap(), "S256");
        assert!(!parameters.contains_key("allow_folder_selection"));
        let mut response = Url::parse(CALLBACK).unwrap();
        response
            .query_pairs_mut()
            .append_pair("state", STATE)
            .append_pair("scope", DRIVE_FILE)
            .append_pair("code", "fake-disposable-code")
            .append_pair("picked_file_ids", "selected,nested");
        let selection = picker.finish(&response).unwrap();
        assert_eq!(selection.code, "fake-disposable-code");
        assert_eq!(selection.file_ids, ["selected", "nested"]);
    }

    #[test]
    fn desktop_picker_disambiguates_denial_and_rejects_replayed_or_broad_responses() {
        for (port, state, error, extra) in [
            (58937, STATE, PickerError::Cancelled, ""),
            (58937, "wrong-state", PickerError::InvalidResponse, ""),
            (58938, STATE, PickerError::InvalidResponse, ""),
            (
                58937,
                STATE,
                PickerError::InvalidResponse,
                "&code=unexpected",
            ),
            (
                58937,
                STATE,
                PickerError::InvalidResponse,
                "&state=duplicate",
            ),
        ] {
            let response = Url::parse(&format!(
                "http://127.0.0.1:{port}/vaultor/drive?state={state}&error=access_denied{extra}"
            ))
            .unwrap();
            assert_eq!(picker().0.finish(&response).err(), Some(error));
        }
        let mut broad = Url::parse(CALLBACK).unwrap();
        broad
            .query_pairs_mut()
            .append_pair("state", STATE)
            .append_pair("scope", "https://www.googleapis.com/auth/drive")
            .append_pair("code", "fake-disposable-code")
            .append_pair("picked_file_ids", "selected");
        assert_eq!(
            picker().0.finish(&broad).err(),
            Some(PickerError::InvalidResponse)
        );
    }

    #[test]
    fn mobile_picker_selection_has_the_same_file_id_boundary() {
        assert_eq!(
            parse_picked_file_ids("page_A,page-B").unwrap(),
            ["page_A", "page-B"]
        );
        for rejected in ["", "a,a", "a,", "folder/child", "a, b"] {
            assert_eq!(
                parse_picked_file_ids(rejected),
                Err(PickerError::InvalidResponse)
            );
        }
        let too_many = (0..=MAX_SELECTION)
            .map(|i| format!("id{i}"))
            .collect::<Vec<_>>()
            .join(",");
        assert_eq!(
            parse_picked_file_ids(&too_many),
            Err(PickerError::InvalidResponse)
        );
    }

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
