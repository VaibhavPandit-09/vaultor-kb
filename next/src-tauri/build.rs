#[cfg(feature = "desktop")]
mod windows_sync_release_policy;

fn main() {
    #[cfg(feature = "desktop")]
    {
        validate_windows_sync_release();
        tauri_build::build();
    }
    print_browser_assets();
}

#[cfg(feature = "desktop")]
fn validate_windows_sync_release() {
    use std::{env, fs};
    use windows_sync_release_policy::{
        effective_identifier, validate, APP_ID, CLIENT_ID, QA_ENV, QA_FEATURES,
    };

    if !env::var("CARGO_CFG_TARGET_OS").is_ok_and(|os| os == "windows") {
        return;
    }
    for key in [CLIENT_ID, APP_ID, "TAURI_CONFIG"]
        .iter()
        .chain(QA_ENV)
        .chain(QA_FEATURES)
    {
        println!("cargo:rerun-if-env-changed={key}");
    }
    println!("cargo:rerun-if-changed=tauri.conf.json");
    let platform = match fs::read_to_string("tauri.windows.conf.json") {
        Ok(value) => {
            println!("cargo:rerun-if-changed=tauri.windows.conf.json");
            Some(value)
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
        Err(_) => panic!("Could not read the Windows Tauri build configuration."),
    };
    let overlay = env::var("TAURI_CONFIG").ok();
    let sources: Vec<_> = std::iter::once(include_str!("tauri.conf.json"))
        .chain(platform.as_deref())
        .chain(overlay.as_deref())
        .collect();
    let result = effective_identifier(&sources).and_then(|id| {
        validate(&id, |key| {
            env::var_os(key).map(|value| value.to_string_lossy().into_owned())
        })
    });
    if let Err(message) = result {
        panic!("{message}");
    }
}

fn print_browser_assets() {
    use std::{env, fs, path::PathBuf};
    let root = PathBuf::from(env::var_os("CARGO_MANIFEST_DIR").unwrap())
        .join("../../frontend/dist-next-browser");
    println!("cargo:rerun-if-changed={}", root.display());
    let mut files = vec![("browser.html".to_owned(), root.join("browser.html"))];
    if let Ok(assets) = fs::read_dir(root.join("assets")) {
        for entry in assets.flatten().filter(|e| e.path().is_file()) {
            files.push((
                format!("assets/{}", entry.file_name().to_string_lossy()),
                entry.path(),
            ));
        }
    }
    let mut source =
        String::from("fn embedded(name: &str) -> Option<&'static [u8]> { match name {\n");
    for (name, path) in files {
        if path.is_file() {
            source.push_str(&format!(
                "{name:?} => Some(include_bytes!({:?})),\n",
                path.to_string_lossy()
            ));
        }
    }
    source.push_str("_ => None }}\n");
    fs::write(
        PathBuf::from(env::var_os("OUT_DIR").unwrap()).join("browser_assets.rs"),
        source,
    )
    .unwrap();
}
