// Windows production packaging accepts public App identity only. User grants are
// checked on the installed device, independently of build-time configuration.
use serde_json::Value;

#[path = "github_app_onboarding.rs"]
mod onboarding;

pub const CLIENT_ID: &str = "VAULTOR_SYNC_GITHUB_PUBLIC_CLIENT_ID";
pub const APP_SLUG: &str = "VAULTOR_SYNC_GITHUB_PUBLIC_APP_SLUG";
pub const APP_ID: &str = "VAULTOR_SYNC_GITHUB_PUBLIC_APP_ID";

pub const QA_ENV: &[&str] = &[
    "VAULTOR_SYNC_GITHUB_CLIENT_ID",
    "VAULTOR_SYNC_GITHUB_APP_ID",
    "VAULTOR_SYNC_GITHUB_ACCOUNT_ID",
    "VAULTOR_SYNC_GITHUB_INSTALLATION_ID",
    "VAULTOR_SYNC_GITHUB_REPOSITORY_ID",
    "VAULTOR_SYNC_GITHUB_REPOSITORY_NODE_ID",
    "VAULTOR_SYNC_LOST_ACK_REPOSITORY_NODE_ID",
    "VAULTOR_NEXT_SYNC_EDITOR_TEST",
    "VAULTOR_NEXT_SYNC_FIXTURE",
    "VAULTOR_NEXT_CLOUD_PROVIDER_TEST",
    "VAULTOR_CLOUD_NATIVE_QUALIFICATION",
    "VAULTOR_ONEDRIVE_QUALIFICATION_CLIENT_ID",
    "VAULTOR_GOOGLE_DRIVE_FOLDER_QUALIFICATION",
    "VAULTOR_GOOGLE_DRIVE_DESKTOP_CLIENT_ID",
    "VAULTOR_NEXT_WORKSPACE",
    "VAULTOR_QUALIFICATION_UPDATE_PORT",
    "VAULTOR_FIXTURE_LEAF",
    "VAULTOR_ARCHIVE_EXPORT_FIXTURE",
    "VAULTOR_MERGE_FIXTURE",
    "VAULTOR_RESTORE_FIXTURE",
];

pub const QA_FEATURES: &[&str] = &[
    "CARGO_FEATURE_SYNCED_LIBRARY_QUALIFICATION",
    "CARGO_FEATURE_SYNCED_LIBRARY_FIXTURE",
    "CARGO_FEATURE_CLOUD_PROVIDER_QUALIFICATION",
    "CARGO_FEATURE_SYNCED_LIBRARY_PINNED_QUALIFICATION",
    "CARGO_FEATURE_SYNCED_LIBRARY_LOST_ACK_QUALIFICATION",
    "CARGO_FEATURE_QUALIFICATION_FEED",
];

pub fn effective_identifier(configs: &[&str]) -> Result<String, &'static str> {
    let mut identifier = None;
    for source in configs {
        let value: Value =
            serde_json::from_str(source).map_err(|_| "Invalid Windows Tauri build configuration.")?;
        let object = value.as_object().ok_or("Invalid Windows Tauri build configuration.")?;
        if let Some(configured) = object.get("identifier") {
            identifier = configured.as_str().map(str::to_owned);
        }
    }
    identifier
        .filter(|id| !id.is_empty())
        .ok_or("Missing Windows application identifier.")
}

pub fn validate(
    identifier: &str,
    lookup: impl Fn(&str) -> Option<String>,
) -> Result<(), &'static str> {
    if identifier != "com.vaultor.next" {
        return Ok(());
    }

    if QA_ENV.iter().chain(QA_FEATURES).any(|name| lookup(name).is_some()) {
        return Err("Windows Synced Library production packaging refuses qualification settings.");
    }
    if !lookup(CLIENT_ID).is_some_and(|id| {
        !id.is_empty()
            && id.len() <= 128
            && id.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-'))
    }) {
        return Err("Windows Synced Library production packaging requires a valid public GitHub App Client ID.");
    }
    if !lookup(APP_ID).and_then(|id| id.parse::<u64>().ok()).is_some_and(|id| id != 0) {
        return Err("Windows Synced Library production packaging requires a positive numeric GitHub App ID.");
    }
    if lookup(APP_SLUG).and_then(|slug| onboarding::installation_url(&slug)).is_none() {
        return Err("Windows Synced Library production packaging requires the reviewed public GitHub App slug.");
    }
    Ok(())
}
