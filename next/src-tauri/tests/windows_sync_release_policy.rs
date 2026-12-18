#[path = "../windows_sync_release_policy.rs"]
mod policy;

use policy::{effective_identifier, validate, APP_ID, APP_SLUG, CLIENT_ID, QA_ENV, QA_FEATURES};

const RELEASE: &str = "com.vaultor.next";
const EXPERIMENTAL: &str = "com.vaultor.next.experimental";
const VALID: [(&str, &str); 3] = [(CLIENT_ID, "Iv1.synthetic"), (APP_ID, "123"), (APP_SLUG, "vaultor-synthetic")];

fn check(id: &str, vars: &[(&str, &str)]) -> Result<(), &'static str> {
    validate(id, |key| vars.iter().find(|(name, _)| *name == key).map(|(_, value)| value.to_string()))
}

#[test]
fn identifies_the_effective_windows_release_overlay() {
    let base = r#"{"identifier":"com.vaultor.next.experimental"}"#;
    let release = r#"{"identifier":"com.vaultor.next"}"#;
    assert_eq!(effective_identifier(&[base, release, r#"{"bundle":{}}"#]), Ok(RELEASE.into()));
    assert_eq!(effective_identifier(&[base, r#"{"bundle":{}}"#]), Ok(EXPERIMENTAL.into()));
    assert!(effective_identifier(&[base, "{invalid"]).is_err());
    assert!(effective_identifier(&[base, r#"{"identifier":null}"#]).is_err());
}

#[test]
fn production_requires_valid_public_app_configuration() {
    for vars in [vec![], vec![VALID[0]], vec![VALID[1]],
        vec![VALID[0], VALID[1]], vec![VALID[0], VALID[1], (APP_SLUG, "other/app")],
        vec![(CLIENT_ID, "not a client ID"), VALID[1], VALID[2]],
        vec![VALID[0], (APP_ID, "0"), VALID[2]], vec![VALID[0], (APP_ID, "123e4"), VALID[2]]] {
        assert!(check(RELEASE, &vars).is_err());
    }
    assert!(check(RELEASE, &VALID).is_ok());
}

#[test]
fn qa_settings_fail_closed_only_for_the_production_identity() {
    for name in QA_ENV.iter().chain(QA_FEATURES) {
        let vars = [VALID[0], VALID[1], VALID[2], (*name, "")];
        assert!(check(RELEASE, &vars).is_err(), "{name} was accepted");
        assert!(check(EXPERIMENTAL, &vars).is_ok());
    }
    assert!(check("com.vaultor.next.sync-pinned-qualification", &[]).is_ok());
}
