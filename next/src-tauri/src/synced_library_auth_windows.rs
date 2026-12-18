//! Windows-only OAuth transport and current-user device credential vault.

use super::{Error, Http, Operation, Reply, Vault, MAX_REPLY};
use reqwest::{blocking::Client, header, redirect, retry};
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    ptr,
    time::Duration,
};
use windows_sys::Win32::{
    Foundation::LocalFree,
    Security::Cryptography::{
        CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    },
};
use zeroize::{Zeroize, Zeroizing};

const MAX_CIPHERTEXT: u64 = 16 * 1024;

pub struct WindowsHttp(Client);

impl WindowsHttp {
    /// Construction and requests must run on a blocking native worker.
    pub fn new() -> Result<Self, Error> {
        Client::builder()
            .https_only(true)
            .no_proxy()
            .redirect(redirect::Policy::none())
            .retry(retry::never())
            .user_agent("Vaultor-Synced-Library")
            .connect_timeout(Duration::from_secs(5))
            .timeout(Duration::from_secs(12))
            .build()
            .map(Self)
            .map_err(|_| Error::Unavailable)
    }
}

impl Http for WindowsHttp {
    fn create_private_repository(&mut self, body: &[u8], access: &str) -> Result<Reply, Error> {
        let text = Zeroizing::new(format!("Bearer {access}"));
        let mut value = header::HeaderValue::from_str(&text).map_err(|_| Error::Denied)?;
        value.set_sensitive(true);
        let response = self.0.post("https://api.github.com/user/repos")
            .header(header::ACCEPT, "application/vnd.github+json")
            .header(header::AUTHORIZATION, value)
            .header(header::CONTENT_TYPE, "application/json")
            .header("x-github-api-version", "2026-03-10")
            .body(body.to_vec()).send().map_err(|_| Error::Unavailable)?;
        let status = response.status().as_u16();
        let mut result = Zeroizing::new(Vec::new());
        if status == 201 {
            response.take(MAX_REPLY as u64 + 1).read_to_end(&mut result).map_err(|_| Error::Unavailable)?;
            if result.len() > MAX_REPLY {
                return Err(Error::Unavailable);
            }
        }
        Ok(Reply { status, body: result })
    }

    fn request(
        &mut self,
        op: Operation,
        form: &[(&str, &str)],
        access: Option<&str>,
    ) -> Result<Reply, Error> {
        let pagination = || {
            if form.is_empty() {
                return Ok("per_page=2".to_owned());
            }
            let [("page", page), ("per_page", "5")] = form else { return Err(Error::InvalidReply) };
            let page = page.parse::<u16>().ok().filter(|page| *page > 0).ok_or(Error::InvalidReply)?;
            Ok(format!("per_page=5&page={page}"))
        };
        let mut request = match op {
            Operation::Device => self.0.post("https://github.com/login/device/code"),
            Operation::Token => self.0.post("https://github.com/login/oauth/access_token"),
            Operation::Account => self.0.get("https://api.github.com/user"),
            Operation::Installations => self.0.get(format!(
                "https://api.github.com/user/installations?{}", pagination()?
            )),
            Operation::Repositories(id) => self.0.get(format!(
                "https://api.github.com/user/installations/{id}/repositories?{}", pagination()?
            )),
        }
        .header(header::ACCEPT, "application/json");
        if let Some(access) = access {
            let text = Zeroizing::new(format!("Bearer {access}"));
            let mut value = header::HeaderValue::from_str(&text).map_err(|_| Error::Denied)?;
            value.set_sensitive(true);
            request = request
                .header(header::AUTHORIZATION, value)
                .header("x-github-api-version", "2026-03-10");
        }
        if !form.is_empty() && access.is_none() {
            let body = Zeroizing::new(url::form_urlencoded::Serializer::new(String::new())
                .extend_pairs(form.iter().copied())
                .finish());
            request = request
                .header(header::CONTENT_TYPE, "application/x-www-form-urlencoded")
                .body(body.as_bytes().to_vec());
        }
        let response = request.send().map_err(|_| Error::Unavailable)?;
        let mut status = response.status().as_u16();
        if status == 403
            && (response.headers().contains_key(header::RETRY_AFTER)
                || response
                    .headers()
                    .get("x-ratelimit-remaining")
                    .is_some_and(|value| value == "0"))
        {
            status = 429;
        }
        let mut body = Zeroizing::new(Vec::new());
        if status == 200 {
            response
                .take(MAX_REPLY as u64 + 1)
                .read_to_end(&mut body)
                .map_err(|_| Error::Unavailable)?;
        }
        Ok(Reply { status, body })
    }
}

pub struct WindowsVault {
    root: PathBuf,
}

impl WindowsVault {
    pub fn new(root: &Path) -> Self {
        Self { root: root.into() }
    }

    fn target(&self, key: &str) -> Result<PathBuf, Error> {
        if key.len() != 64
            || !key
                .bytes()
                .all(|byte| byte.is_ascii_digit() || matches!(byte, b'a'..=b'f'))
        {
            return Err(Error::Storage);
        }
        Ok(self.root.join(format!("{key}.dpapi")))
    }
}

impl Vault for WindowsVault {
    fn load(&mut self, key: &str) -> Result<Option<Zeroizing<Vec<u8>>>, Error> {
        let path = self.target(key)?;
        match fs::symlink_metadata(&path) {
            Ok(meta) if meta.is_file() && meta.len() <= MAX_CIPHERTEXT => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            _ => return Err(Error::Storage),
        }
        let mut ciphertext = Vec::new();
        fs::File::open(&path)
            .map_err(|_| Error::Storage)?
            .take(MAX_CIPHERTEXT + 1)
            .read_to_end(&mut ciphertext)
            .map_err(|_| Error::Storage)?;
        if ciphertext.len() as u64 > MAX_CIPHERTEXT {
            return Err(Error::Storage);
        }
        protect(&ciphertext, key, false).map(Some)
    }

    fn replace(&mut self, key: &str, data: &[u8]) -> Result<(), Error> {
        let path = self.target(key)?;
        let ciphertext = protect(data, key, true)?;
        fs::create_dir_all(&self.root).map_err(|_| Error::Storage)?;
        let mut temporary =
            tempfile::NamedTempFile::new_in(&self.root).map_err(|_| Error::Storage)?;
        temporary
            .write_all(&ciphertext)
            .map_err(|_| Error::Storage)?;
        temporary.as_file().sync_all().map_err(|_| Error::Storage)?;
        temporary.persist(path).map_err(|_| Error::Storage)?;
        Ok(())
    }

    fn remove(&mut self, key: &str) -> Result<(), Error> {
        match fs::remove_file(self.target(key)?) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(_) => Err(Error::Storage),
        }
    }
}

fn protect(bytes: &[u8], key: &str, encrypt: bool) -> Result<Zeroizing<Vec<u8>>, Error> {
    if bytes.is_empty() || bytes.len() as u64 > MAX_CIPHERTEXT {
        return Err(Error::Storage);
    }
    let input = CRYPT_INTEGER_BLOB {
        cbData: bytes.len() as u32,
        pbData: bytes.as_ptr().cast_mut(),
    };
    let entropy = CRYPT_INTEGER_BLOB {
        cbData: key.len() as u32,
        pbData: key.as_ptr().cast_mut(),
    };
    let mut output = CRYPT_INTEGER_BLOB {
        cbData: 0,
        pbData: ptr::null_mut(),
    };
    // Current-user scope is the default. DPAPI borrows input and allocates output via LocalAlloc.
    let ok = unsafe {
        if encrypt {
            CryptProtectData(
                &input,
                ptr::null(),
                &entropy,
                ptr::null(),
                ptr::null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        } else {
            CryptUnprotectData(
                &input,
                ptr::null_mut(),
                &entropy,
                ptr::null(),
                ptr::null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        }
    };
    if ok == 0 || output.pbData.is_null() {
        return Err(Error::Storage);
    }
    let value = unsafe {
        let bytes = std::slice::from_raw_parts_mut(output.pbData, output.cbData as usize);
        let copied = if bytes.len() as u64 <= MAX_CIPHERTEXT && !bytes.is_empty() {
            Ok(Zeroizing::new(bytes.to_vec()))
        } else {
            Err(Error::Storage)
        };
        bytes.zeroize();
        LocalFree(output.pbData.cast());
        copied
    };
    value
}
