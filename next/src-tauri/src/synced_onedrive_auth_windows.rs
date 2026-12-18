//! Windows qualification entry point. The browser and credential store never
//! send tokens to the renderer.
use super::{Account, Auth, Error, Wire, AUTHORITY, MAX_REPLY};
use crate::synced_library_auth::windows::WindowsVault;
use reqwest::{blocking::{Client, Response}, redirect, retry};
use serde_json::Value;
use std::{io::Read, path::Path, time::Duration};
use url::Url;
use uuid::Uuid;
use windows_sys::Win32::UI::Shell::ShellExecuteW;
use zeroize::Zeroizing;

pub struct GraphHttp {
    client: Client,
    token_endpoint: Url,
    graph_endpoint: Url,
}

impl GraphHttp {
    fn with_endpoints(token_endpoint: Url, graph_endpoint: Url, https_only: bool) -> Result<Self, Error> {
        let client = Client::builder().https_only(https_only).no_proxy()
            .redirect(redirect::Policy::none()).retry(retry::never())
            .connect_timeout(Duration::from_secs(5)).timeout(Duration::from_secs(15))
            .build().map_err(|_| Error::Unavailable)?;
        Ok(Self { client, token_endpoint, graph_endpoint })
    }

    fn new() -> Result<Self, Error> {
        Self::with_endpoints(
            Url::parse(&format!("{AUTHORITY}/oauth2/v2.0/token")).expect("fixed token endpoint"),
            Url::parse("https://graph.microsoft.com/v1.0/me/drive/special/approot?$select=id,parentReference,folder,remoteItem,deleted")
                .expect("fixed Graph endpoint"),
            true,
        )
    }
}

fn body(response: Response) -> Result<Zeroizing<Vec<u8>>, Error> {
    if response.content_length().is_some_and(|size| size > MAX_REPLY as u64) {
        return Err(Error::InvalidReturn);
    }
    let mut bytes = Zeroizing::new(Vec::new());
    response.take(MAX_REPLY as u64 + 1).read_to_end(&mut bytes).map_err(|_| Error::Unavailable)?;
    if bytes.len() > MAX_REPLY {
        return Err(Error::InvalidReturn);
    }
    Ok(bytes)
}

impl Wire for GraphHttp {
    fn token(&mut self, form: &[(&str, &str)]) -> Result<Zeroizing<Vec<u8>>, Error> {
        let encoded = Zeroizing::new(url::form_urlencoded::Serializer::new(String::new())
            .extend_pairs(form.iter().copied()).finish());
        let response = self.client.post(self.token_endpoint.clone())
            .header(reqwest::header::CONTENT_TYPE, "application/x-www-form-urlencoded")
            .body(encoded.as_bytes().to_vec()).send().map_err(|_| Error::Unavailable)?;
        match response.status().as_u16() {
            200 => body(response),
            400 | 401 => {
                let raw = body(response)?;
                let error: Value = serde_json::from_slice(&raw).map_err(|_| Error::InvalidReturn)?;
                match error["error"].as_str() {
                    Some("invalid_grant" | "interaction_required" | "consent_required" | "login_required") => Err(Error::Reconnect),
                    _ => Err(Error::Unavailable),
                }
            }
            _ => Err(Error::Unavailable),
        }
    }

    fn app_root(&mut self, access: &str) -> Result<Account, Error> {
        let response = self.client.get(self.graph_endpoint.clone())
            .bearer_auth(access).send().map_err(|_| Error::Unavailable)?;
        match response.status().as_u16() {
            200 => {}
            401 | 403 => return Err(Error::Reconnect),
            _ => return Err(Error::Unavailable),
        }
        let value: Value = serde_json::from_slice(&body(response)?).map_err(|_| Error::InvalidReturn)?;
        if value["parentReference"]["driveType"].as_str() != Some("personal")
            || !value["folder"].is_object() || !value["remoteItem"].is_null() || !value["deleted"].is_null() {
            return Err(Error::WrongAccount);
        }
        Ok(Account {
            drive: value["parentReference"]["driveId"].as_str().ok_or(Error::InvalidReturn)?.into(),
            root: value["id"].as_str().ok_or(Error::InvalidReturn)?.into(),
        })
    }
}

pub type WindowsAuth = Auth<GraphHttp, WindowsVault>;

/// Explicitly constructed only from trusted native qualification config.
pub fn session(client: Uuid, workspace: Uuid, native_app_data: &Path) -> Result<WindowsAuth, Error> {
    Auth::new(client, workspace, GraphHttp::new()?,
        WindowsVault::new(&native_app_data.join("onedrive-personal-qualification-v1")))
}

pub fn authorize(auth: &mut WindowsAuth, cancelled: impl Fn() -> bool) -> Result<Account, Error> {
    let attempt = auth.begin()?;
    let url: Vec<u16> = attempt.authorization_url().as_str().encode_utf16().chain(Some(0)).collect();
    let open: Vec<u16> = "open".encode_utf16().chain(Some(0)).collect();
    let result = unsafe {
        ShellExecuteW(std::ptr::null_mut(), open.as_ptr(), url.as_ptr(),
            std::ptr::null(), std::ptr::null(), 1)
    };
    if result as usize <= 32 {
        return Err(Error::Unavailable);
    }
    auth.complete(attempt, cancelled)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::synced_library_auth::Vault;
    use std::{io::Write, net::TcpListener, thread};

    #[test]
    fn real_windows_http_form_and_current_user_dpapi_round_trip() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let server = thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            socket.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
            let mut buffer = Vec::new();
            let mut chunk = [0; 512];
            loop {
                let count = socket.read(&mut chunk).unwrap();
                assert!(count > 0 && buffer.len() < 8192);
                buffer.extend_from_slice(&chunk[..count]);
                if buffer.windows(b"code=fixture%2Bone".len()).any(|part| part == b"code=fixture%2Bone") {
                    break;
                }
            }
            assert!(buffer.starts_with(b"POST /token HTTP/1.1\r\n"));
            write!(socket, "HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{{}}").unwrap();
        });
        let mut wire = GraphHttp::with_endpoints(
            Url::parse(&format!("{base}/token")).unwrap(),
            Url::parse(&format!("{base}/root")).unwrap(),
            false,
        ).unwrap();
        assert_eq!(&wire.token(&[("code", "fixture+one")]).unwrap()[..], b"{}");
        server.join().unwrap();

        let dir = tempfile::tempdir().unwrap();
        let key = "a".repeat(64);
        let other = "b".repeat(64);
        let mut vault = WindowsVault::new(dir.path());
        vault.replace(&key, b"disposable credential").unwrap();
        let sealed = std::fs::read(dir.path().join(format!("{key}.dpapi"))).unwrap();
        assert!(!sealed.windows(b"disposable credential".len()).any(|part| part == b"disposable credential"));
        std::fs::write(dir.path().join(format!("{other}.dpapi")), sealed).unwrap();
        let mut reopened = WindowsVault::new(dir.path());
        assert_eq!(&reopened.load(&key).unwrap().unwrap()[..], b"disposable credential");
        assert!(reopened.load(&other).is_err());
        reopened.remove(&key).unwrap();
        assert!(reopened.load(&key).unwrap().is_none());
    }
}
