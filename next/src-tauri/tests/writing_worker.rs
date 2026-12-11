#![cfg(feature = "host")]

use serde_json::{json, Value};
use std::{
    io::{BufRead, BufReader, Write},
    process::{Command, Stdio},
};

#[test]
fn writing_subprocess_worker_checks_tiptap_document_and_exits_cleanly() {
    let mut worker = Command::new(env!("CARGO_BIN_EXE_vaultor-next-host"))
        .arg("--internal-writing-worker")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();

    let mut stdin = worker.stdin.take().unwrap();
    let mut stdout = BufReader::new(worker.stdout.take().unwrap());

    let check_req = json!({
        "op": "check",
        "note_id": "n-worker",
        "document_revision": 4,
        "check_epoch": 9,
        "mode": "essential",
        "dialect": "indian",
        "block_paths": ["0"],
        "chunk_offset": 0,
        "chunk_limit": 50,
        "check_tables": true,
        "check_headings": true,
        "disabled_rules": [],
        "words": ["Vaultor"],
        "ignored_hashes": [],
        "content": {
            "type": "doc",
            "content": [{
                "type": "paragraph",
                "content": [{
                    "type": "text",
                    "text": "Vaultor has 😀 an test and teh issue."
                }]
            }]
        }
    });
    writeln!(stdin, "{check_req}").unwrap();
    stdin.flush().unwrap();

    let mut line = String::new();
    stdout.read_line(&mut line).unwrap();
    let reply: Value = serde_json::from_str(&line).unwrap();
    let ok = &reply["ok"];
    assert_eq!(ok["noteId"], "n-worker");
    assert_eq!(ok["documentRevision"], 4);
    assert_eq!(ok["checkEpoch"], 9);
    assert_eq!(ok["engine"], "harper-core");
    assert_eq!(ok["engineVersion"], "3.2.0");
    let lints = ok["lints"].as_array().unwrap();
    assert!(lints.iter().any(|l| l["problemText"] == "an"));
    assert!(lints.iter().any(|l| l["problemText"] == "teh"));
    assert!(!lints.iter().any(|l| l["problemText"] == "Vaultor"));

    let rules_req = json!({
        "op": "rules",
        "mode": "essential",
        "dialect": "indian"
    });
    writeln!(stdin, "{rules_req}").unwrap();
    stdin.flush().unwrap();
    line.clear();
    stdout.read_line(&mut line).unwrap();
    let rules_reply: Value = serde_json::from_str(&line).unwrap();
    assert!(!rules_reply["ok"]["rules"].as_array().unwrap().is_empty());

    drop(stdin);
    let status = worker.wait().unwrap();
    assert!(status.success());
}
