//! Lossless Markdown boundary for synced notes. Native save commands still own
//! the scoped editor token and durable outbox.
use crate::linked::markdown;
use serde::Serialize;
use std::borrow::Cow;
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
    let source = match normalized_lines(source) {
        Ok(source) => source,
        Err(reason) => return read_only(reason.into()),
    };
    let parsed = markdown::parse(&source);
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
    let normalized = normalized_lines(source)?;
    let result = markdown::patch(&normalized, content)?;
    let result = if matches!(normalized, Cow::Owned(_)) { result.replace('\n', "\r\n") } else { result };
    if result.len() > markdown::EDIT_BYTES {
        return Err("The edit exceeds the Markdown size limit.".into());
    }
    Ok(result)
}

fn normalized_lines(source: &str) -> Result<Cow<'_, str>, &'static str> {
    if !source.contains('\r') {
        return Ok(Cow::Borrowed(source));
    }
    let normalized = source.replace("\r\n", "\n");
    if normalized.contains('\r') || source.matches('\n').count() != source.matches("\r\n").count() {
        return Err("This file uses mixed line endings. It is available to read.");
    }
    Ok(Cow::Owned(normalized))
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
    fn preserves_crlf_for_formatted_saves_on_both_platforms() {
        let source = "# Heading\r\n\r\nOriginal text.\r\n";
        let mut content = project(source).content.unwrap();
        content["content"][1]["content"][0]["text"] = "Edited text.".into();
        assert_eq!(patch(source, &content).unwrap(), "# Heading\r\n\r\nEdited text.\r\n");
        assert!(project("# Heading\r\nMixed\n").content.is_none());
    }

    #[test]
    fn managed_editor_marks_cannot_be_silently_dropped_from_a_synced_save() {
        let source = "# Heading\n\nOriginal **bold** text.\n";
        let content = project(source).content.unwrap();
        for mark in ["underline", "highlight", "textStyle"] {
            let mut candidate = content.clone();
            candidate["content"][1]["content"][0]["marks"] = serde_json::json!([{ "type": mark }]);
            assert!(patch(source, &candidate).unwrap_err().contains("not supported"));
        }
        assert_eq!(patch(source, &content).unwrap(), source);
    }

    #[test]
    fn unsupported_source_stays_read_only() {
        let source = "Ordinary text\n\n<div>Preserve this verbatim.</div>\n";
        assert!(project(source).content.is_none());
        assert!(patch(source, &serde_json::json!({"type":"doc","content":[]})).is_err());
    }
}
