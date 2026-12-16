use std::{sync::Arc, time::Duration};
use tauri::{ipc::Channel, AppHandle, Manager};
use tauri_plugin_updater::{Update, UpdaterExt};
use tokio::sync::Mutex;
use url::Url;
use vaultor_next::transfers::Transfers;

#[cfg(not(feature = "qualification-feed"))]
const REPOSITORY: &str = "VaibhavPandit-09/vaultor-kb";
const MANIFEST: &str = "vaultor-next-windows-update.json";
const MAX_INSTALLER: usize = 128 * 1024 * 1024;
const MAX_RELEASE_NOTES: usize = 16 * 1024;

#[derive(Default)]
pub struct StagedUpdate(Mutex<UpdateState>);

#[derive(Default)]
struct UpdateState {
    next_offer_id: u32,
    offer: Option<PendingOffer>,
    verified_bytes: Option<Vec<u8>>,
}

struct PendingOffer {
    id: u32,
    update: Update,
    client: reqwest::Client,
}

#[cfg(not(feature = "qualification-feed"))]
#[derive(serde::Deserialize)]
struct Release {
    draft: bool,
    prerelease: bool,
    tag_name: String,
    body: Option<String>,
    assets: Vec<Asset>,
}

#[cfg(not(feature = "qualification-feed"))]
#[derive(serde::Deserialize)]
struct Asset {
    name: String,
    browser_download_url: Url,
}

#[cfg(not(feature = "qualification-feed"))]
fn github_asset(url: &Url) -> bool {
    url.scheme() == "https"
        && url.host_str() == Some("github.com")
        && url.username().is_empty()
        && url.password().is_none()
        && url.port().is_none()
        && url.query().is_none()
        && url.fragment().is_none()
        && url
            .path()
            .starts_with(&format!("/{REPOSITORY}/releases/download/v"))
}

mod transfer;
#[cfg(not(feature = "qualification-feed"))]
use transfer::read_bounded;
use transfer::read_installer;
pub use transfer::Progress;

fn problem(error: impl std::fmt::Display) -> String {
    format!("Windows update: {error}")
}

fn available(app: &AppHandle) -> bool {
    app.config().identifier == "com.vaultor.next"
}

#[cfg(feature = "qualification-feed")]
fn disposable_endpoint() -> Result<Url, String> {
    let port = std::env::var("VAULTOR_QUALIFICATION_UPDATE_PORT")
        .ok()
        .and_then(|value| value.parse::<u16>().ok())
        .filter(|port| *port != 0)
        .ok_or("Disposable updater requires a loopback feed port")?;
    Url::parse(&format!("https://127.0.0.1:{port}/{MANIFEST}")).map_err(problem)
}

#[tauri::command]
pub fn next_update_info(app: AppHandle) -> (String, bool) {
    (app.package_info().version.to_string(), available(&app))
}

#[derive(serde::Serialize)]
pub struct UpdateOffer {
    id: u32,
    version: String,
    notes: Option<String>,
}

#[tauri::command]
pub async fn check_next_update(app: AppHandle) -> Result<Option<UpdateOffer>, String> {
    if !available(&app) {
        return Err("Updates are available in the installed Windows release".into());
    }
    let state = app.state::<StagedUpdate>();
    let mut slot = state
        .0
        .try_lock()
        .map_err(|_| "An update check is running")?;
    slot.offer = None;
    slot.verified_bytes = None;
    #[cfg(feature = "qualification-feed")]
    let endpoint = disposable_endpoint()?;
    #[cfg(feature = "qualification-feed")]
    let leaf = reqwest::Certificate::from_pem(
        option_env!("VAULTOR_FIXTURE_LEAF")
            .ok_or("Missing loopback TLS pin")?
            .as_bytes(),
    )
    .map_err(problem)?;
    let client = reqwest::Client::builder()
        .user_agent("Vaultor-Next-Windows-Updater")
        .timeout(Duration::from_secs(90))
        .redirect(reqwest::redirect::Policy::custom(|attempt| {
            if !cfg!(feature = "qualification-feed")
                && attempt.previous().len() < 5
                && attempt.url().scheme() == "https"
                && matches!(
                    attempt.url().host_str(),
                    Some("github.com" | "release-assets.githubusercontent.com")
                )
            {
                attempt.follow()
            } else {
                attempt.stop()
            }
        }));
    #[cfg(feature = "qualification-feed")]
    let client = client.tls_certs_only([leaf.clone()]);
    let client = client.build().map_err(problem)?;
    #[cfg(not(feature = "qualification-feed"))]
    let (endpoint, tag, body) = {
        let catalog = Url::parse(&format!(
            "https://api.github.com/repos/{REPOSITORY}/releases?per_page=30"
        ))
        .map_err(problem)?;
        let data = read_bounded(
            &client,
            catalog,
            2 * 1024 * 1024,
            "release catalog download",
        )
        .await?;
        let releases: Vec<Release> = serde_json::from_slice(&data)
            .map_err(|_| "Windows update: the release catalog is invalid.")?;
        let selected = releases
            .into_iter()
            .filter(|release| !release.draft && !release.prerelease)
            .find_map(|release| {
                let asset = release.assets.into_iter().find(|asset| {
                    asset.name == MANIFEST && github_asset(&asset.browser_download_url)
                })?;
                Some((asset.browser_download_url, release.tag_name, release.body))
            });
        let Some(selected) = selected else {
            return Ok(None);
        };
        selected
    };
    let updater = app
        .updater_builder()
        .endpoints(vec![endpoint.clone()])
        .map_err(problem)?
        .timeout(Duration::from_secs(30));
    #[cfg(feature = "qualification-feed")]
    let updater = updater.configure_client(move |client| {
        client
            .tls_certs_only([leaf.clone()])
            .redirect(reqwest::redirect::Policy::none())
    });
    let updater = updater.build().map_err(problem)?;
    let Some(update) = updater
        .check()
        .await
        .map_err(|_| "The Windows update manifest could not be read or validated")?
    else {
        return Ok(None);
    };
    #[cfg(not(feature = "qualification-feed"))]
    let source_valid = github_asset(&update.download_url);
    #[cfg(feature = "qualification-feed")]
    let source_valid = endpoint.origin() == update.download_url.origin()
        && update.download_url.path() == "/second.exe";
    if !source_valid {
        return Err("The Windows installer is outside the official release channel".into());
    }
    let version = update.version.clone();
    #[cfg(not(feature = "qualification-feed"))]
    let notes = {
        let release_path = format!("/{REPOSITORY}/releases/download/v{version}/");
        body.filter(|text| {
            tag == format!("v{version}")
                && endpoint.path().starts_with(&release_path)
                && update.download_url.path().starts_with(&release_path)
                && !text.trim().is_empty()
                && text.len() <= MAX_RELEASE_NOTES
        })
    };
    #[cfg(feature = "qualification-feed")]
    let notes = update
        .body
        .as_ref()
        .filter(|text| !text.trim().is_empty() && text.len() <= MAX_RELEASE_NOTES)
        .cloned();
    let id = slot
        .next_offer_id
        .checked_add(1)
        .ok_or("Restart Vaultor and check for updates again")?;
    slot.next_offer_id = id;
    slot.offer = Some(PendingOffer { id, update, client });
    Ok(Some(UpdateOffer { id, version, notes }))
}

#[tauri::command]
pub async fn download_next_update(
    app: AppHandle,
    offer_id: u32,
    progress: Channel<Progress>,
) -> Result<(), String> {
    if !available(&app) {
        return Err("Updates are available in the installed Windows release".into());
    }
    let state = app.state::<StagedUpdate>();
    let mut slot = state
        .0
        .try_lock()
        .map_err(|_| "Another Windows update operation is running")?;
    let UpdateState {
        offer,
        verified_bytes,
        ..
    } = &mut *slot;
    let pending = offer
        .as_ref()
        .filter(|offer| offer.id == offer_id)
        .ok_or("This update offer expired. Check for updates again")?;
    *verified_bytes = None;
    let bytes = read_installer(
        &pending.client,
        pending.update.download_url.clone(),
        MAX_INSTALLER,
        |event| {
            // The native result remains authoritative if Settings closes during transfer.
            let _ = progress.send(event);
        },
    )
    .await?;
    let _ = progress.send(Progress::Verifying);
    if pending.update.verify(&bytes).is_err() {
        *offer = None;
        return Err("Windows update: installer signature verification failed.".into());
    }
    *verified_bytes = Some(bytes);
    Ok(())
}

#[tauri::command]
pub async fn install_next_update(app: AppHandle, version: String) -> Result<(), String> {
    if !available(&app) {
        return Err("Updates are available in the installed Windows release".into());
    }
    let state = app.state::<StagedUpdate>();
    let slot = state
        .0
        .try_lock()
        .map_err(|_| "An update check is running")?;
    let update = slot
        .offer
        .as_ref()
        .map(|offer| &offer.update)
        .filter(|update| update.version == version)
        .ok_or("Check for updates and verify the installer first")?;
    let bytes = slot
        .verified_bytes
        .as_ref()
        .ok_or("Check for updates and verify the installer first")?;
    let transfers = app.state::<Arc<Transfers>>();
    if transfers
        .activity
        .list()
        .iter()
        .any(|task| matches!(task.state.as_str(), "queued" | "running"))
    {
        return Err("Finish or cancel work in Activity before updating".into());
    }
    update
        .verify(bytes)
        .map_err(|_| "Windows update: installer signature verification failed.")?;
    #[cfg(feature = "host")]
    {
        let hosting = app.state::<crate::desktop_host::DesktopHost>();
        let mut running = hosting.running.lock().await;
        crate::desktop_host::DesktopHost::stop(&mut running).await?;
    }
    update.install(bytes).map_err(problem)
}
