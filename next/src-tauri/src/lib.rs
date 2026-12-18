pub mod activity;
mod file_text;
#[doc(hidden)]
pub mod pdf_text;
mod references;
pub mod domain;
pub mod desktop;
mod editing;
pub mod highlights;
mod library;
mod linked;
pub use linked::Request as LinkedRequest;
#[cfg(windows)]
pub use linked::monitor::Monitor as LinkedMonitor;
#[cfg(test)]
mod m2_tests;
#[cfg(test)]
mod m3_tests;
#[cfg(test)]
mod m4_tests;
#[cfg(test)]
mod m5_tests;
mod search;
pub mod synced_library;
pub mod synced_cloud_folders;
pub mod synced_cloud_cache;
pub mod synced_onedrive;
pub mod synced_onedrive_browse;
#[cfg(all(feature = "github-sync", any(feature = "cloud-provider-qualification", test)))]
pub mod synced_onedrive_auth;
#[cfg(any(test, feature = "cloud-provider-qualification"))]
pub mod synced_drive_folder;
#[cfg(any(test, feature = "cloud-provider-qualification"))]
pub mod synced_drive_browser;
pub mod synced_drive_selection;
pub mod synced_cloud_session;
pub mod synced_markdown;
#[cfg(any(feature = "cloud-provider-qualification", test))]
pub mod synced_cloud_demo;
#[cfg(feature = "desktop")]
pub mod desktop_sync_notes;
#[cfg(feature = "github-sync")]
pub mod synced_library_github;
#[cfg(feature = "github-sync")]
pub mod synced_library_auth;
#[cfg(any(all(feature = "desktop", feature = "synced-library-qualification"), all(test, feature = "github-sync")))]
pub mod synced_library_fixture;
#[cfg(any(all(feature = "desktop", feature = "synced-library-qualification"), all(test, feature = "github-sync")))]
pub mod synced_library_fixture_auth;
#[cfg(feature = "synced-library-fixture")]
pub mod synced_library_android_fixture;
#[cfg(feature = "synced-library-fixture")]
pub mod synced_library_android_fixture_auth;
#[cfg(feature = "synced-library-fixture")]
pub mod synced_library_github_fixture;
pub mod transfers;
pub mod worker;
#[cfg(feature = "host")]
pub mod host;

mod organization;

pub mod media;
pub mod native_exports;
pub mod reviews;
pub mod writing;

mod file_category;

#[cfg(test)]
mod m15_tests;

#[cfg(test)]
mod m21_tests;
