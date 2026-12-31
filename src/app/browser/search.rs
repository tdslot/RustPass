//! Opt-in, encrypted GUI requests for the Firefox lab.
use crate::model::{Database, Entry};
use crate::proxy::{database_hash, entry_origin_decision, normalize_origin, search_allowed};
use serde_json::{Value, json};
use std::time::{Duration, Instant};
use uuid::Uuid;

pub(super) const PREFIX: &str = "keepassxc://by-uuid/";

fn origin(raw: &str) -> Option<String> {
    let url = url::Url::parse(raw).ok()?;
    if !url.username().is_empty()
        || url.password().is_some()
        || !url.has_host()
        || !(url.scheme() == "https"
            || (url.scheme() == "http"
                && matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"))))
    {
        return None;
    }
    let address = url.origin().ascii_serialization();
    (address.len() <= 255).then_some(address)
}

fn eligible(entry: &Entry, target: &str) -> Option<String> {
    let saved = origin(&entry.url)?;
    if entry.times.is_expired()
        || entry.password.as_str().is_empty()
        || entry.title.trim().is_empty()
    {
        return None;
    }
    for site in [&saved[..], target] {
        let normalized = normalize_origin(site)?;
        if entry_origin_decision(entry, &normalized) == Some(false) {
            return None;
        }
    }
    Some(saved)
}

pub(super) struct Scope {
    hash: String,
    target: String,
    id: String,
    key: zeroize::Zeroizing<String>,
}

impl Scope {
    pub(super) fn parse(db: &Database, req: &Value) -> Option<Self> {
        let keys = req["keys"].as_array()?;
        let [pair] = keys.as_slice() else { return None };
        let target = req["submitUrl"].as_str()?;
        if origin(target)? != target {
            return None;
        }
        let scope = Self {
            hash: req["hash"].as_str()?.into(),
            target: target.into(),
            id: pair["id"].as_str()?.into(),
            key: zeroize::Zeroizing::new(pair["key"].as_str()?.into()),
        };
        scope.valid(db).then_some(scope)
    }
    fn valid(&self, db: &Database) -> bool {
        self.hash == database_hash(db) && search_allowed(db, &self.id, &self.key)
    }
    pub(super) fn list(&self, db: &Database) -> Value {
        let entries: Vec<_> = db
            .all_entries(false)
            .into_iter()
            .filter_map(|(_, e)| {
                let saved = eligible(e, &self.target)?;
                Some(json!({"title":e.title,"uuid":e.uuid.to_string(),"url":saved}))
            })
            .collect();
        // Leave space for the encrypted envelope and native messaging framing.
        if serde_json::to_vec(&entries).map_or(true, |bytes| bytes.len() > 480 * 1024) {
            return json!({"error":"Listing too large","errorCode":"limit"});
        }
        json!({"success":"true","hash":self.hash,"entries":entries})
    }
    pub(super) fn select(self, db: &Database, req: &Value) -> Option<Review> {
        let id = Uuid::parse_str(req["url"].as_str()?.strip_prefix(PREFIX)?).ok()?;
        let (_, entry) = db
            .all_entries(false)
            .into_iter()
            .find(|(_, e)| e.uuid == id)?;
        let saved = eligible(entry, &self.target)?;
        if req["savedOrigin"] != saved || req["title"] != entry.title {
            return None;
        }
        Some(Review {
            scope: self,
            id,
            saved,
            title: entry.title.clone(),
            deadline: Instant::now() + Duration::from_secs(60),
        })
    }
}

pub(super) struct Review {
    scope: Scope,
    id: Uuid,
    pub(super) saved: String,
    pub(super) title: String,
    pub(super) deadline: Instant,
}
impl Review {
    pub(super) fn target(&self) -> &str {
        &self.scope.target
    }
    pub(super) fn can_fill_directly(&self, db: &Database) -> bool {
        self.saved == self.target()
            && crate::proxy::browser_connections(db)
                .and_then(|map| {
                    map.get(&self.scope.id)
                        .map(|p| p.allow_search && p.quick_fill)
                })
                .unwrap_or(false)
    }
    pub(super) fn remember_matching(&self, db: &mut Database) -> Option<()> {
        if self.saved != self.target() || !self.scope.valid(db) || Instant::now() >= self.deadline {
            return None;
        }
        crate::proxy::update_browser_connections(
            db,
            &Default::default(),
            &[(self.scope.id.clone(), true)].into(),
        );
        self.can_fill_directly(db).then_some(())
    }
    pub(super) fn approve(&self, db: &Database) -> Option<Value> {
        if Instant::now() >= self.deadline || !self.scope.valid(db) {
            return None;
        }
        let (_, entry) = db
            .all_entries(false)
            .into_iter()
            .find(|(_, e)| e.uuid == self.id)?;
        if eligible(entry, self.target())? != self.saved || entry.title != self.title {
            return None;
        }
        Some(json!({"success":"true","hash":self.scope.hash,"entries":[{
            "uuid":self.id.to_string(),"login":entry.username,"password":entry.password.as_str()
        }]}))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::proxy::{BROWSER_ASSOC_KEY, save_browser_pairing};
    use base64::Engine as _;

    #[test]
    fn firefox_search_requires_grant_and_rechecks_selection() {
        let mut db = Database::new("Lab");
        let mut entry = Entry::new("Orbit");
        entry.url = "https://example.org:8443/private?secret=x#fragment".into();
        entry.username = "example".into();
        entry.password = "synthetic".into();
        let id = entry.uuid;
        db.root.entries.push(entry);
        let key = base64::engine::general_purpose::STANDARD.encode([7; 32]);
        let req = json!({"keys":[{"id":"test","key":key}],"hash":database_hash(&db),
            "submitUrl":"https://other.example","url":format!("{PREFIX}{id}"),
            "title":"Orbit","savedOrigin":"https://example.org:8443"});
        save_browser_pairing(&mut db, "test", "Firefox", &[7; 32], false, false);
        assert!(Scope::parse(&db, &req).is_none());
        save_browser_pairing(&mut db, "test", "Firefox", &[7; 32], true, false);
        let scope = Scope::parse(&db, &req).unwrap();
        assert_eq!(
            scope.list(&db)["entries"],
            json!([{"title":"Orbit","uuid":id.to_string(),"url":"https://example.org:8443"}])
        );
        let mut review = scope.select(&db, &req).unwrap();
        assert_ne!(review.saved, review.target());
        assert!(review.remember_matching(&mut db).is_none());
        let mut exact = req.clone();
        exact["submitUrl"] = exact["savedOrigin"].clone();
        let direct = Scope::parse(&db, &exact)
            .unwrap()
            .select(&db, &exact)
            .unwrap();
        assert!(!direct.can_fill_directly(&db));
        direct.remember_matching(&mut db).unwrap();
        assert!(direct.can_fill_directly(&db));
        assert!(!review.can_fill_directly(&db));
        assert_eq!(
            review.approve(&db).unwrap()["entries"][0]["login"],
            "example"
        );
        db.root.entries[0].url.clear();
        assert!(review.approve(&db).is_none());
        db.root.entries[0].url = "https://example.org:8443".into();
        review.deadline = Instant::now();
        assert!(review.approve(&db).is_none());
        review.deadline = Instant::now() + Duration::from_secs(30);
        db.meta.custom_data.remove(BROWSER_ASSOC_KEY);
        assert!(review.approve(&db).is_none());
        for bad in [
            "",
            "file:///tmp",
            "https://a:b@example.org",
            "http://example.org",
        ] {
            assert!(origin(bad).is_none());
        }
    }
}
