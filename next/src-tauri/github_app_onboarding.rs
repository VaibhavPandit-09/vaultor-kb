// A public deployment slug, never a user-entered repository or credential.
pub fn installation_url(slug: &str) -> Option<String> {
    let bytes = slug.as_bytes();
    let slug_char = |c: u8| c.is_ascii_lowercase() || c.is_ascii_digit();
    if !(1..=64).contains(&bytes.len())
        || !slug_char(bytes[0])
        || !slug_char(bytes[bytes.len() - 1])
        || !bytes.iter().all(|&c| slug_char(c) || c == b'-')
    {
        return None;
    }
    Some(format!("https://github.com/apps/{slug}/installations/new"))
}

#[cfg(test)]
mod tests {
    use super::installation_url;

    #[test]
    fn limits_navigation_to_the_configured_github_app() {
        assert_eq!(
            installation_url("vaultor-synthetic-1").as_deref(),
            Some("https://github.com/apps/vaultor-synthetic-1/installations/new")
        );
        for invalid in ["", "-vaultor", "vaultor-", "../other", "other/app", "abc?x=1", "abc%2fdef", "ABC"] {
            assert_eq!(installation_url(invalid), None, "{invalid}");
        }
    }
}
