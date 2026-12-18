//! Lossless Markdown boundary for synced notes. Native save commands still own
//! the scoped editor token and durable outbox.
use crate::linked::markdown;
use serde::Serialize;
use serde_json::Value;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Projection {
    pub content: Option<Value>,
    pub read_only_reason: Option<String>,
}

pub fn project(source: &str) -> Projection {
    if source.len() > markdown::EDIT_BYTES {
        return read_only("This file is too large for formatted editing.".into());
    }
    let parsed = markdown::parse(source);
    if let Some(reason) = parsed.reason {
        return read_only(reason);
    }
    Projection { content: Some(parsed.document), read_only_reason: None }
}

fn read_only(reason: String) -> Projection {
    Projection { content: None, read_only_reason: Some(reason) }
}

pub fn patch(source: &str, content: &Value) -> Result<String, String> {
    if source.len() > markdown::EDIT_BYTES {
        return Err("This file is too large for formatted editing.".into());
    }
    let result = markdown::patch(source, content)?;
    if result.len() > markdown::EDIT_BYTES {
        return Err("The edit exceeds the Markdown size limit.".into());
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preserves_frontmatter_and_untouched_formatting_on_edit() {
        let source = "---\ntopic: example\n---\n\n# Nested file\n\nHello **world**.\n";
        let mut content = project(source).content.unwrap();
        assert_eq!(patch(source, &content).unwrap(), source);
        content["content"][1]["content"][0]["text"] = "Welcome ".into();
        assert_eq!(patch(source, &content).unwrap(), source.replace("Hello ", "Welcome "));
    }

    #[test]
    fn unsupported_source_stays_read_only() {
        let source = "Ordinary text\n\n<div>Preserve this verbatim.</div>\n";
        assert!(project(source).content.is_none());
        assert!(patch(source, &serde_json::json!({"type":"doc","content":[]})).is_err());
    }
}
