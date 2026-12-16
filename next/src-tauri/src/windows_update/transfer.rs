use reqwest::{Client, StatusCode};
use std::time::Duration;
use url::Url;

enum Failure {
    Interrupted,
    Permanent(String),
}

// reqwest categorizes premature EOF and malformed payloads alike as decode errors.
// Retry only a timeout or an identifiable interruption in the transport.
fn interrupted(error: &reqwest::Error) -> bool {
    use std::error::Error;
    use std::io::{self, ErrorKind};

    if error.is_timeout() {
        return true;
    }
    let mut cause = error.source();
    while let Some(source) = cause {
        if let Some(io) = source.downcast_ref::<io::Error>() {
            return matches!(io.kind(), ErrorKind::UnexpectedEof | ErrorKind::ConnectionReset
                | ErrorKind::ConnectionAborted | ErrorKind::TimedOut);
        }
        cause = source.source();
    }
    false
}

// Only body reads can restart. Each attempt owns its buffer and starts at byte zero.
async fn read_once(client: &Client, url: &Url, limit: usize) -> Result<Vec<u8>, Failure> {
    let mut response = client.get(url.clone()).send().await
        .map_err(|error| Failure::Permanent(error.without_url().to_string()))?;
    if response.status() != StatusCode::OK {
        return Err(Failure::Permanent(format!("unexpected HTTP status {}", response.status())));
    }
    let length = response.content_length();
    let oversized = || Failure::Permanent("response exceeds the size limit".into());
    if length.is_some_and(|size| size > limit as u64) {
        return Err(oversized());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|error| {
        if interrupted(&error) {
            Failure::Interrupted
        } else {
            Failure::Permanent("could not decode the response".into())
        }
    })? {
        if chunk.len() > limit - bytes.len() {
            return Err(oversized());
        }
        bytes.extend(chunk);
    }
    if length.is_some_and(|size| size != bytes.len() as u64) {
        return Err(Failure::Interrupted);
    }
    Ok(bytes)
}

pub(super) async fn read_bounded(
    client: &Client, url: Url, limit: usize, stage: &str,
) -> Result<Vec<u8>, String> {
    let result = match read_once(client, &url, limit).await {
        Err(Failure::Interrupted) => {
            tokio::time::sleep(Duration::from_millis(400)).await;
            read_once(client, &url, limit).await
        }
        other => other,
    };
    result.map_err(|failure| {
        let reason = match failure {
            Failure::Interrupted => "download interrupted again after one retry".into(),
            Failure::Permanent(reason) => reason,
        };
        format!("Windows update: {stage} failed ({reason}).")
    })
}
