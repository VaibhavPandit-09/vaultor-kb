use reqwest::{Client, StatusCode};
use std::time::Duration;
use tokio::time::Instant;
use url::Url;

const INSTALLER_BUDGET: Duration = Duration::from_secs(10 * 60);
const INSTALLER_BODY_IDLE: Duration = Duration::from_secs(15);
const BODY_WAIT_NOTICE: Duration = Duration::from_secs(4);
const SAMPLE_INTERVAL: Duration = Duration::from_millis(250);

#[derive(serde::Serialize)]
#[serde(tag = "phase", rename_all = "camelCase")]
pub enum Progress {
    Downloading {
        received: usize,
        total: Option<u64>,
        elapsed_ms: u64,
    },
    Waiting,
    Stalled,
    Retrying,
    Verifying,
}

enum Failure {
    Interrupted,
    Stalled,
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
async fn read_once(
    client: &Client,
    url: &Url,
    limit: usize,
    idle: Option<Duration>,
    request_budget: Option<Duration>,
    progress: &impl Fn(Progress),
) -> Result<Vec<u8>, Failure> {
    let request = client.get(url.clone());
    let request = match request_budget {
        Some(budget) => request.timeout(budget),
        None => request,
    };
    let mut response = request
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
    let started = Instant::now();
    let mut last_byte = started;
    let mut last_sample = started;
    let mut waiting = false;
    let sample = |received| {
        progress(Progress::Downloading {
            received,
            total: length,
            elapsed_ms: started.elapsed().as_millis() as u64,
        })
    };
    sample(0);
    loop {
        let chunk = match idle {
            Some(idle) => {
                let mut chunk = std::pin::pin!(response.chunk());
                if !waiting && BODY_WAIT_NOTICE < idle {
                    match tokio::time::timeout_at(last_byte + BODY_WAIT_NOTICE, &mut chunk).await {
                        Ok(chunk) => Ok(chunk),
                        Err(_) => {
                            waiting = true;
                            progress(Progress::Waiting);
                            tokio::time::timeout_at(last_byte + idle, chunk).await
                        }
                    }
                } else {
                    tokio::time::timeout_at(last_byte + idle, chunk).await
                }
                .map_err(|_| Failure::Stalled)?
            }
            None => response.chunk().await,
        }
        .map_err(|error| {
            if interrupted(&error) {
                Failure::Interrupted
            } else {
                Failure::Permanent("could not decode the response".into())
            }
        })?;
        let Some(chunk) = chunk else { break };
        if chunk.len() > limit - bytes.len() {
            return Err(oversized());
        }
        if !chunk.is_empty() {
            last_byte = Instant::now();
            bytes.extend(chunk);
            if waiting || last_sample.elapsed() >= SAMPLE_INTERVAL {
                waiting = false;
                sample(bytes.len());
                last_sample = last_byte;
            }
        }
    }
    if length.is_some_and(|size| size != bytes.len() as u64) {
        return Err(Failure::Interrupted);
    }
    sample(bytes.len());
    Ok(bytes)
}

pub(super) async fn read_bounded(
    client: &Client,
    url: Url,
    limit: usize,
    stage: &str,
) -> Result<Vec<u8>, String> {
    read_with_retry(client, url, limit, stage, None, None, |_| {}).await
}

pub(super) async fn read_installer(
    client: &Client,
    url: Url,
    limit: usize,
    progress: impl Fn(Progress),
) -> Result<Vec<u8>, String> {
    read_installer_with_budget(
        client,
        url,
        limit,
        INSTALLER_BODY_IDLE,
        INSTALLER_BUDGET,
        progress,
    )
    .await
}

async fn read_installer_with_budget(
    client: &Client,
    url: Url,
    limit: usize,
    idle: Duration,
    budget: Duration,
    progress: impl Fn(Progress),
) -> Result<Vec<u8>, String> {
    // One deadline owns both requests, including redirects, headers and backoff.
    // Override the catalog request timeout only for these installer requests.
    tokio::time::timeout(
        budget,
        read_with_retry(
            client,
            url,
            limit,
            "installer download",
            Some(idle),
            Some(budget),
            progress,
        ),
    )
    .await
    .map_err(|_| "Windows update: installer download exceeded its total time limit.".to_owned())?
}

async fn read_with_retry(
    client: &Client,
    url: Url,
    limit: usize,
    stage: &str,
    idle: Option<Duration>,
    request_budget: Option<Duration>,
    progress: impl Fn(Progress),
) -> Result<Vec<u8>, String> {
    let result = match read_once(client, &url, limit, idle, request_budget, &progress).await {
        Err(failure @ (Failure::Interrupted | Failure::Stalled)) => {
            if matches!(failure, Failure::Stalled) {
                progress(Progress::Stalled);
            }
            tokio::time::sleep(Duration::from_millis(400)).await;
            progress(Progress::Retrying);
            read_once(client, &url, limit, idle, request_budget, &progress).await
        }
        other => other,
    };
    result.map_err(|failure| {
        let reason = match failure {
            Failure::Interrupted => "download interrupted again after one retry".into(),
            Failure::Stalled => "no installer bytes arrived again after one retry".into(),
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
        let replies = replies.iter().map(|reply| vec![(0, *reply)]).collect();
        fetch_script(replies, None, None).0
    }

    fn fetch_script(
        replies: Vec<Vec<(u64, &'static str)>>,
        idle: Option<Duration>,
        budget: Option<Duration>,
    ) -> (Result<Vec<u8>, String>, Vec<Progress>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let endpoint = format!(
            "http://{}/test?private=hidden",
            listener.local_addr().unwrap()
        );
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
                for (pause, chunk) in reply {
                    std::thread::sleep(Duration::from_millis(pause));
                    if stream.write_all(chunk.as_bytes()).is_err() {
                        break;
                    }
                }
            }
        });
        let events = std::cell::RefCell::new(Vec::new());
        let result = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(async {
                let client = Client::builder()
                    .no_proxy()
                    .redirect(if budget.is_some() {
                        reqwest::redirect::Policy::limited(3)
                    } else {
                        reqwest::redirect::Policy::none()
                    })
                    .timeout(if budget.is_some() {
                        Duration::from_millis(230)
                    } else {
                        Duration::from_secs(3)
                    })
                    .build()
                    .unwrap();
                let endpoint = endpoint.parse().unwrap();
                let progress = |event| events.borrow_mut().push(event);
                match budget {
                    Some(budget) => {
                        read_installer_with_budget(
                            &client,
                            endpoint,
                            24,
                            idle.unwrap(),
                            budget,
                            progress,
                        )
                        .await
                    }
                    None => {
                        read_with_retry(
                            &client,
                            endpoint,
                            24,
                            "release catalog download",
                            idle,
                            None,
                            progress,
                        )
                        .await
                    }
                }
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
        (result, events.into_inner())
    }

    #[test]
    fn keeps_an_advancing_body_past_the_idle_window() {
        let (result, events) = fetch_script(
            vec![vec![
                (
                    0,
                    "HTTP/1.1 200 OK\r\nContent-Length: 3\r\nConnection: close\r\n\r\na",
                ),
                (160, "b"),
                (160, "c"),
            ]],
            Some(Duration::from_millis(280)),
            Some(Duration::from_secs(2)),
        );
        assert_eq!(result.unwrap(), b"abc");
        assert!(!events
            .iter()
            .any(|event| matches!(event, Progress::Stalled | Progress::Retrying)));
        assert!(matches!(
            events.last(),
            Some(Progress::Downloading {
                received: 3,
                total: Some(3),
                ..
            })
        ));
    }

    #[test]
    fn retries_a_stalled_body_from_zero_and_reports_unknown_length() {
        let (result, events) = fetch_script(
            vec![
                vec![(0, SHORT), (420, "")],
                vec![(0, "HTTP/1.1 200 OK\r\nConnection: close\r\n\r\nfresh")],
            ],
            Some(Duration::from_millis(250)),
            None,
        );
        assert_eq!(result.unwrap(), b"fresh");
        assert!(matches!(
            events.as_slice(),
            [
                Progress::Downloading { received: 0, .. },
                Progress::Stalled,
                Progress::Retrying,
                Progress::Downloading {
                    received: 0,
                    total: None,
                    ..
                },
                Progress::Downloading {
                    received: 5,
                    total: None,
                    ..
                },
            ]
        ));
    }

    #[test]
    fn stops_after_second_stall() {
        let (result, events) = fetch_script(
            vec![vec![(0, SHORT), (420, "")]; 2],
            Some(Duration::from_millis(250)),
            None,
        );
        assert!(result
            .unwrap_err()
            .contains("no installer bytes arrived again after one retry"));
        assert_eq!(
            events
                .iter()
                .filter(|event| matches!(event, Progress::Retrying))
                .count(),
            1
        );
    }

    #[test]
    fn one_budget_covers_redirect_then_body_stall_and_retry() {
        let (result, events) = fetch_script(
            vec![
                vec![(150, "HTTP/1.1 302 Found\r\nLocation: /redirected\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")],
                vec![(0, SHORT), (300, "")],
                vec![(420, FULL)],
            ],
            Some(Duration::from_millis(240)),
            Some(Duration::from_millis(1050)),
        );
        assert!(result
            .unwrap_err()
            .contains("exceeded its total time limit"));
        assert!(events
            .iter()
            .any(|event| matches!(event, Progress::Stalled)));
        assert_eq!(
            events
                .iter()
                .filter(|event| matches!(event, Progress::Retrying))
                .count(),
            1
        );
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
