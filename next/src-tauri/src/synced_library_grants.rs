//! Discovery reads only repositories visible to this GitHub App user grant.
use super::{request, Error, Http, Operation};
use crate::synced_library_github::valid_node;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{collections::HashSet, time::{Duration, Instant}};

const PAGE_SIZE: usize = 5;
const MAX_PAGES: usize = 20;
const MAX_INSTALLATIONS: usize = 10;

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
pub struct RepositoryGrant {
    pub account_id: u64,
    pub installation_id: u64,
    pub repository_id: u64,
    pub node_id: String,
    pub owner_id: u64,
    pub full_name: String,
    pub public: bool,
}

pub fn discover(
    http: &mut impl Http,
    token: &str,
    app_id: u64,
    account_id: u64,
    installation: Option<u64>,
) -> Result<Vec<RepositoryGrant>, Error> {
    let deadline = Instant::now() + Duration::from_secs(30);
    let installations = pages(http, token, deadline, || Operation::Installations, "installations")?;
    let eligible: Vec<_> = installations.iter().filter_map(|row| {
        let installation_id = id(&row["id"])?;
        let owner_id = id(&row["account"]["id"])?;
        let owner = slug(&row["account"]["login"])?;
        let permissions = row["permissions"].as_object()?;
        (installation.is_none_or(|selected| selected == installation_id)
            && row["app_id"].as_u64() == Some(app_id)
            && row["repository_selection"].as_str() == Some("selected")
            && row.get("suspended_at").is_some_and(Value::is_null)
            && permissions.len() == 2
            && permissions.get("metadata")?.as_str() == Some("read")
            && permissions.get("contents")?.as_str() == Some("write"))
            .then_some((installation_id, owner_id, owner))
    }).collect();
    if eligible.len() > MAX_INSTALLATIONS {
        return Err(Error::GrantUnavailable);
    }
    let mut grants = Vec::new();
    for (installation_id, owner_id, owner) in eligible {
        let repos = pages(http, token, deadline, || Operation::Repositories(installation_id), "repositories")?;
        grants.extend(repos.iter().filter_map(|row| {
            let repository_id = id(&row["id"])?;
            let node_id = row["node_id"].as_str().filter(|id| valid_node(id))?;
            let name = slug(&row["name"])?;
            let full_name = format!("{owner}/{name}");
            let public = match row["visibility"].as_str()? {
                "public" => true,
                "private" => false,
                _ => return None,
            };
            (id(&row["owner"]["id"]) == Some(owner_id)
                && row["owner"]["login"].as_str() == Some(owner)
                && row["full_name"].as_str() == Some(full_name.as_str())
                && row["permissions"]["push"].as_bool() == Some(true)
                && row["archived"].as_bool() == Some(false)
                && row["disabled"].as_bool() == Some(false))
                .then(|| RepositoryGrant { account_id, installation_id, repository_id, node_id: node_id.into(), owner_id, full_name, public })
        }));
    }
    Ok(grants)
}

pub fn revalidate(
    http: &mut impl Http,
    token: &str,
    app_id: u64,
    account_id: u64,
    selected: &RepositoryGrant,
) -> Result<(), Error> {
    if selected.account_id != account_id {
        return Err(Error::GrantUnavailable);
    }
    let eligible = discover(http, token, app_id, account_id, Some(selected.installation_id))?;
    if eligible.iter().any(|grant| grant == selected) {
        Ok(())
    } else {
        Err(Error::GrantUnavailable)
    }
}

fn id(value: &Value) -> Option<u64> {
    value.as_u64().filter(|id| *id != 0)
}

fn slug(value: &Value) -> Option<&str> {
    value.as_str().filter(|s| !s.is_empty() && s.len() <= 128 && s.bytes().all(|b| {
        b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.')
    }))
}

fn pages(
    http: &mut impl Http,
    token: &str,
    deadline: Instant,
    operation: impl Fn() -> Operation,
    field: &str,
) -> Result<Vec<Value>, Error> {
    let mut results = Vec::new();
    let mut ids = HashSet::new();
    let mut total = None;
    for page in 1..=MAX_PAGES {
        if Instant::now() >= deadline {
            return Err(Error::Unavailable);
        }
        let bytes = request(http, operation(), &[("page", &page.to_string()), ("per_page", "5")], Some(token))
            .map_err(|err| if err == Error::Denied { Error::GrantUnavailable } else { err })?;
        let reply: Value = serde_json::from_slice(&bytes).map_err(|_| Error::InvalidReply)?;
        let count = reply["total_count"].as_u64().and_then(|count| usize::try_from(count).ok())
            .filter(|count| *count <= PAGE_SIZE * MAX_PAGES).ok_or(Error::GrantUnavailable)?;
        if total.replace(count).is_some_and(|previous| previous != count) {
            return Err(Error::GrantUnavailable);
        }
        let page_rows = reply[field].as_array().ok_or(Error::InvalidReply)?;
        if page_rows.len() != PAGE_SIZE.min(count.saturating_sub(results.len())) {
            return Err(Error::GrantUnavailable);
        }
        for row in page_rows {
            if !ids.insert(id(&row["id"]).ok_or(Error::InvalidReply)?) {
                return Err(Error::GrantUnavailable);
            }
            results.push(row.clone());
        }
        if results.len() == count {
            return if Instant::now() < deadline { Ok(results) } else { Err(Error::Unavailable) };
        }
    }
    Err(Error::GrantUnavailable)
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::Reply;
    use serde_json::json;
    use std::collections::VecDeque;
    use zeroize::Zeroizing;

    struct Script(VecDeque<(u64, &'static str, Value)>);

    impl Http for Script {
        fn request(&mut self, op: Operation, form: &[(&str, &str)], token: Option<&str>) -> Result<Reply, Error> {
            let installation = match op { Operation::Installations => 0, Operation::Repositories(id) => id, _ => panic!("unexpected endpoint") };
            let (expected, page, response) = self.0.pop_front().expect("unexpected request");
            assert_eq!(installation, expected);
            assert_eq!(form, &[("page", page), ("per_page", "5")]);
            assert_eq!(token, Some("synthetic-access"));
            Ok(Reply { status: 200, body: Zeroizing::new(serde_json::to_vec(&response).unwrap()) })
        }
    }

    fn installation(id: u64, selection: &str, contents: &str) -> Value {
        json!({"id":id,"app_id":2,"repository_selection":selection,"suspended_at":null,
            "account":{"id":8,"login":"org"},"permissions":{"metadata":"read","contents":contents}})
    }

    fn repo(id: u64, visibility: &str, push: bool) -> Value {
        json!({"id":id,"node_id":format!("R_{id}"),"full_name":format!("org/notes-{id}"),
            "name":format!("notes-{id}"),"owner":{"login":"org","id":8},"visibility":visibility,
            "permissions":{"push":push},"archived":false,"disabled":false})
    }

    #[test]
    fn discovery_lists_only_selected_writable_grants_and_reads_later_pages() {
        let mut script = Script([
            (0, "1", json!({"total_count":3,"installations":[installation(3,"selected","write"),installation(4,"all","write"),installation(5,"selected","read")]})),
            (3, "1", json!({"total_count":6,"repositories":[repo(1,"private",true),repo(2,"public",false),repo(3,"internal",true),repo(4,"private",false),repo(5,"private",false)]})),
            (3, "2", json!({"total_count":6,"repositories":[repo(6,"public",true)]})),
        ].into());
        let eligible = discover(&mut script, "synthetic-access", 2, 10, None).unwrap();
        assert_eq!(eligible.iter().map(|repo| (repo.repository_id, repo.public)).collect::<Vec<_>>(), [(1,false), (6,true)]);
        assert!(script.0.is_empty());
    }

    #[test]
    fn grant_must_keep_the_exact_account_installation_identity_owner_name_and_visibility() {
        let original = RepositoryGrant {
            account_id: 10, installation_id: 3, repository_id: 1, node_id: "R_1".into(),
            owner_id: 8, full_name: "org/notes-1".into(), public: false,
        };
        let mut renamed = repo(1,"private",true);
        renamed["name"] = json!("renamed");
        renamed["full_name"] = json!("org/renamed");
        let mut moved = repo(1,"private",true);
        moved["owner"]["id"] = json!(9);
        let mut wrong_node = repo(1,"private",true);
        wrong_node["node_id"] = json!("R_other");
        for changed in [renamed, moved, wrong_node, repo(1,"public",true), repo(1,"private",false), repo(99,"private",true)] {
            let mut script = Script([
                (0, "1", json!({"total_count":1,"installations":[installation(3,"selected","write")]})),
                (3, "1", json!({"total_count":1,"repositories":[changed]})),
            ].into());
            assert_eq!(revalidate(&mut script, "synthetic-access", 2, 10, &original), Err(Error::GrantUnavailable));
        }
        let mut wrong_install = Script([(0, "1", json!({"total_count":1,"installations":[installation(4,"selected","write")]}))].into());
        assert_eq!(revalidate(&mut wrong_install, "synthetic-access", 2, 10, &original), Err(Error::GrantUnavailable));
        assert_eq!(revalidate(&mut Script([].into()), "synthetic-access", 2, 99, &original), Err(Error::GrantUnavailable));
    }

    #[test]
    fn discovery_accepts_legacy_base64_graphql_node_ids() {
        let mut legacy = repo(1, "private", true);
        legacy["node_id"] = json!("MDEw+/VlcjE=");
        let mut script = Script([
            (0, "1", json!({"total_count":1,"installations":[installation(3,"selected","write")]})),
            (3, "1", json!({"total_count":1,"repositories":[legacy]})),
        ].into());
        let grants = discover(&mut script, "synthetic-access", 2, 10, None).unwrap();
        assert_eq!(grants.len(), 1);
        revalidate(&mut Script([
            (0, "1", json!({"total_count":1,"installations":[installation(3,"selected","write")]})),
            (3, "1", json!({"total_count":1,"repositories":[legacy]})),
        ].into()), "synthetic-access", 2, 10, &grants[0]).unwrap();
    }

    #[test]
    fn an_inconsistent_listing_never_returns_a_partial_catalog() {
        let mut script = Script([
            (0, "1", json!({"total_count":1,"installations":[installation(3,"selected","write")]})),
            (3, "1", json!({"total_count":2,"repositories":[repo(1,"private",true)]})),
        ].into());
        assert_eq!(discover(&mut script, "synthetic-access", 2, 10, None), Err(Error::GrantUnavailable));
    }
}
