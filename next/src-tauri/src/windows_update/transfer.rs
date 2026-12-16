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
            return matches!(
                io.kind(),
                ErrorKind::UnexpectedEof
                    | ErrorKind::ConnectionReset
                    | ErrorKind::ConnectionAborted
                    | ErrorKind::TimedOut
            );
        }
        cause = source.source();
    }
    false
}

// Only body reads can restart. Each attempt owns its buffer and starts at byte zero.
async fn read_once(client: &Client, url: &Url, limit: usize) -> Result<Vec<u8>, Failure> {
    let mut response = client
        .get(url.clone())
        .send()
        .await
        .map_err(|error| Failure::Permanent(error.without_url().to_string()))?;
    if response.status() != StatusCode::OK {
        return Err(Failure::Permanent(format!(
            "unexpected HTTP status {}",
            response.status()
        )));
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
    client: &Client,
    url: Url,
    limit: usize,
    stage: &str,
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

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader, Write};
    use std::net::TcpListener;

    const SHORT: &str = "HTTP/1.1 200 OK\r\nContent-Length: 24\r\nConnection: close\r\n\r\nshort";
    const FULL: &str = "HTTP/1.1 200 OK\r\nContent-Length: 5\r\nConnection: close\r\n\r\nfresh";

    // Each response uses a new socket, so a dropped body cannot be resumed.
    fn fetch(replies: &[&'static str]) -> Result<Vec<u8>, String> {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let endpoint = format!(
            "http://{}/test?private=hidden",
            listener.local_addr().unwrap()
        );
        let replies = replies.to_vec();
        let server = std::thread::spawn(move || {
            for reply in replies {
                let (mut stream, _) = listener.accept().unwrap();
                let mut reader = BufReader::new(&stream);
                let mut line = String::new();
                loop {
                    line.clear();
                    assert_ne!(reader.read_line(&mut line).unwrap(), 0);
                    if line == "\r\n" {
                        break;
                    }
                    assert!(!line.to_ascii_lowercase().starts_with("range:"));
                }
                stream.write_all(reply.as_bytes()).unwrap();
            }
        });
        let result = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(async {
                let client = Client::builder()
                    .no_proxy()
                    .redirect(reqwest::redirect::Policy::none())
                    .timeout(Duration::from_secs(3))
                    .build()
                    .unwrap();
                read_bounded(
                    &client,
                    endpoint.parse().unwrap(),
                    24,
                    "release catalog download",
                )
                .await
            });
        // A missing expected request should fail this test, never block it indefinitely.
        for _ in 0..100 {
            if server.is_finished() {
                break;
            }
            std::thread::sleep(Duration::from_millis(5));
        }
        assert!(server.is_finished(), "expected another request");
        server.join().unwrap();
        result
    }

    #[test]
    fn replaces_partial_bytes_with_one_complete_response() {
        assert_eq!(fetch(&[SHORT, FULL]).unwrap(), b"fresh");
    }

    #[test]
    fn stops_after_second_interruption_without_returning_partial_bytes() {
        let error = fetch(&[SHORT, SHORT]).unwrap_err();
        assert!(error.contains("release catalog download failed"));
        assert!(error.contains("after one retry"));
        assert!(!error.contains("hidden"));
    }

    #[test]
    fn refuses_http_errors_partial_content_and_oversize_without_retry() {
        for (reply, expected) in [
            ("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n", "403"),
            (
                "HTTP/1.1 302 Found\r\nLocation: http://localhost/\r\n\r\n",
                "302",
            ),
            (
                "HTTP/1.1 206 Partial Content\r\nContent-Length: 1\r\n\r\nx",
                "206",
            ),
            (
                "HTTP/1.1 200 OK\r\nContent-Length: 25\r\n\r\n",
                "size limit",
            ),
            (
                "HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n1234567890123456789012345",
                "size limit",
            ),
        ] {
            let error = fetch(&[reply]).unwrap_err();
            assert!(error.contains(expected), "{error}");
        }
    }
}
