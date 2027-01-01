//! Opt-in, encrypted GUI requests for the Firefox lab.
use crate::model::{Database, Entry};
use crate::proxy::{database_hash, entry_origin_decision, normalize_origin, search_allowed};
use serde_json::{Value, json};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use uuid::Uuid;

pub(super) const PREFIX: &str = "keepassxc://by-uuid/";

pub(super) fn origin(raw: &str) -> Option<String> {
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

// A shared registrable domain only suggests a review. It never grants access.
pub(super) fn related(saved: &str, target: &str) -> bool {
    if saved == target {
        return false;
    }
    let (Ok(a), Ok(b)) = (url::Url::parse(saved), url::Url::parse(target)) else {
        return false;
    };
    if a.scheme() != b.scheme() {
        return false;
    }
    let (Some(left), Some(right)) = (a.host_str(), b.host_str()) else {
        return false;
    };
    if left == right {
        return true;
    }
    if a.scheme() != "https" || a.domain().is_none() || b.domain().is_none() {
        return false;
    }
    psl::domain_str(left).is_some_and(|base| Some(base) == psl::domain_str(right))
}

pub(super) fn has_url(entry: &Entry, target: &str) -> bool {
    entry
        .additional_urls()
        .any(|raw| origin(raw).as_deref() == Some(target))
}

// Imported KP2A_URL fields alone must not silently authorize a browser fill.
fn grant_key(primary: &str, target: &str) -> String {
    format!("RustPass-Fill-Origin|{primary}|{target}")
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
    if related(&saved, target)
        && has_url(entry, target)
        && entry
            .custom_data
            .get(&grant_key(&saved, target))
            .is_some_and(|v| v == "1")
    {
        return Some(target.into());
    }
    Some(saved)
}

pub(super) struct Scope {
    hash: String,
    target: String,
    id: String,
    key: zeroize::Zeroizing<String>,
    include_otp_period: bool,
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
            include_otp_period: req["includeOtpPeriod"].as_bool() == Some(true),
            id: pair["id"].as_str()?.into(),
            key: zeroize::Zeroizing::new(pair["key"].as_str()?.into()),
        };
        scope.valid(db).then_some(scope)
    }
    pub(super) fn valid(&self, db: &Database) -> bool {
        self.hash == database_hash(db) && search_allowed(db, &self.id, &self.key)
    }
    pub(super) fn may_save(&self, db: &Database) -> bool {
        self.valid(db) && crate::proxy::browser_connections(db)
            .and_then(|map| map.get(&self.id).map(|item| item.browser_save)) == Some(true)
    }

    pub(super) fn matches_pair(&self, other: &Self) -> bool {
        self.id == other.id && self.hash == other.hash && self.target == other.target
    }

    pub(super) fn list(&self, db: &Database) -> Value {
        let entries: Vec<_> = db
            .all_entries(false)
            .into_iter()
            .filter_map(|(_, e)| {
                let saved = eligible(e, &self.target)?;
                let mut row = json!({"title":e.title,"uuid":e.uuid.to_string(),"url":saved});
                if self.include_otp_period && saved == self.target {
                    if let Ok(config) = crate::totp::TotpConfig::from_entry(e) {
                        if !config.is_hotp() && config.period > 0 {
                            row["otpPeriod"] = json!(config.period);
                        }
                    }
                }
                if related(&saved, &self.target) {
                    row["related"] = json!(true);
                }
                Some(row)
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
        let field = match req.get("field").and_then(Value::as_str).unwrap_or("login") {
            "login" => Field::Login,
            "username" => Field::Username,
            "password" => Field::Password,
            "otp" => Field::Otp,
            _ => return None,
        };
        Some(Review {
            field,
            has_url: has_url(entry, &self.target),
            scope: self,
            id,
            saved,
            title: entry.title.clone(),
            deadline: Instant::now() + Duration::from_secs(60),
        })
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Field {
    Login,
    Username,
    Password,
    Otp,
}

pub(super) struct Review {
    pub(super) field: Field,
    pub(super) has_url: bool,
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
    pub(super) fn can_add_site(&self) -> bool {
        related(&self.saved, self.target())
    }

    pub(super) fn add_site(&self, db: &mut Database) -> Option<()> {
        if !self.can_add_site() || !self.scope.valid(db) || Instant::now() >= self.deadline {
            return None;
        }
        let limit = db.meta.history_max_items;
        let entry = db.root.find_entry_by_uuid_mut(self.id)?;
        if eligible(entry, self.target())? != self.saved || entry.title != self.title {
            return None;
        }
        entry.push_history_snapshot(limit);
        if !has_url(entry, self.target()) {
            entry.add_additional_url(self.target());
        }
        entry
            .custom_data
            .insert(grant_key(&self.saved, self.target()), "1".into());
        entry.times.touch_modified();
        Some(())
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
        let mut row = json!({"uuid":self.id.to_string()});
        if matches!(self.field, Field::Username | Field::Login) {
            row["login"] = json!(entry.username);
        }
        if matches!(self.field, Field::Password | Field::Login) {
            row["password"] = json!(entry.password.as_str());
        }
        if self.field == Field::Otp {
            let config = crate::totp::TotpConfig::from_entry(entry).ok()?;
            if config.is_hotp() {
                return None;
            }
            // Use the same clock sample for generation and expiry, even at rollover.
            let now = SystemTime::now().duration_since(UNIX_EPOCH).ok()?.as_secs();
            let (code, remaining) = config.generate_at(now).ok()?;
            row["otp"] = json!(code);
            row["otpPeriod"] = json!(config.period);
            row["otpExpiresAt"] = json!(now.checked_add(remaining)?);
        }
        Some(json!({"success":"true","hash":self.scope.hash,"entries":[row]}))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::proxy::{BROWSER_ASSOC_KEY, save_browser_pairing};
    use base64::Engine as _;

    #[test]
    fn related_sites_are_suggestions_only() {
        for (a, b) in [
            ("https://github.com", "https://login.github.com"),
            ("https://accounts.example.co.uk", "https://id.example.co.uk"),
            ("http://127.0.0.1:8787", "http://127.0.0.1:8788"),
        ] {
            assert!(related(a, b));
        }
        for (a, b) in [
            ("https://github.com", "https://github.com"),
            ("https://github.com", "https://github.com.evil.example"),
            ("https://github.com", "https://fakegithub.com"),
            ("https://one.github.io", "https://two.github.io"),
            ("https://one.co.uk", "https://two.co.uk"),
            ("https://127.0.0.1", "https://127.0.0.2"),
            ("https://localhost", "http://localhost"),
        ] {
            assert!(!related(a, b));
        }
    }

    #[test]
    fn approved_additional_url_roundtrip_and_field_minimization() {
        let mut db = Database::new("Lab");
        let mut entry = Entry::new("Orbit");
        entry.url = "https://example.org/login?session=ignored".into();
        entry.username = "tester".into();
        entry.password = "synthetic".into();
        entry.otp = Some("otpauth://totp/Lab?secret=JBSWY3DPEHPK3PXP&period=45".into());
        let id = entry.uuid;
        let primary = entry.url.clone();
        let target = "https://auth.example.org";
        db.root.entries.push(entry);
        save_browser_pairing(&mut db, "test", "Firefox", &[7; 32], true, true);
        let key = base64::engine::general_purpose::STANDARD.encode([7; 32]);
        let mut req = json!({"keys":[{"id":"test","key":key}],"hash":database_hash(&db),
            "submitUrl":target,"url":format!("{PREFIX}{id}"),"title":"Orbit","savedOrigin":"https://example.org","field":"otp"});
        let mut listing = req.clone();
        listing["submitUrl"] = json!("https://example.org");
        let normal = Scope::parse(&db, &listing).unwrap().list(&db);
        assert!(normal["entries"][0].get("otpPeriod").is_none());
        listing["includeOtpPeriod"] = json!(true);
        let preview = Scope::parse(&db, &listing).unwrap().list(&db);
        assert_eq!(preview["entries"][0]["otpPeriod"], 45);
        assert_eq!(preview["entries"][0].as_object().unwrap().len(), 4);
        req["includeOtpPeriod"] = json!(true);
        let scope = Scope::parse(&db, &req).unwrap();
        assert!(scope.list(&db)["entries"][0].get("otpPeriod").is_none());
        assert_eq!(scope.list(&db)["entries"][0]["related"], true);
        let review = scope.select(&db, &req).unwrap();
        assert!(!review.can_fill_directly(&db));
        assert!(review.can_add_site());
        assert!(!review.has_url);
        let result = review.approve(&db).unwrap();
        let otp = &result["entries"][0];
        assert_eq!(otp.as_object().unwrap().len(), 4);
        assert_eq!(otp["otpPeriod"], 45);
        assert_eq!(otp["otpExpiresAt"].as_u64().unwrap() % 45, 0);
        assert_eq!(otp["otp"].as_str().unwrap().len(), 6);
        assert!(db.root.entries[0].additional_urls().next().is_none());
        review.add_site(&mut db).unwrap();
        assert!(review.add_site(&mut db).is_none());
        let creds = crate::crypto::kdf::MasterCredentials::with_password("synthetic-test");
        let bytes = db.to_kdbx_bytes(&creds).unwrap();
        let mut db = Database::from_kdbx_bytes(&bytes, &creds).unwrap();
        assert_eq!(db.root.entries[0].url, primary);
        assert_eq!(
            db.root.entries[0].additional_urls().collect::<Vec<_>>(),
            [target]
        );
        assert_eq!(db.root.entries[0].history.len(), 1);
        req["savedOrigin"] = json!(target);
        for (field, output) in [("username", "login"), ("password", "password")] {
            req["field"] = json!(field);
            let scope = Scope::parse(&db, &req).unwrap();
            let review = scope.select(&db, &req).unwrap();
            assert!(review.can_fill_directly(&db));
            let result = review.approve(&db).unwrap();
            let row = &result["entries"][0];
            assert!(row[output].is_string());
            assert_eq!(row.as_object().unwrap().len(), 2);
        }
        let entry = &mut db.root.entries[0];
        entry.custom_data.clear();
        assert_eq!(eligible(entry, target).unwrap(), "https://example.org");
        req["savedOrigin"] = json!("https://example.org");
        let review = Scope::parse(&db, &req).unwrap().select(&db, &req).unwrap();
        assert!(review.has_url);
        review.add_site(&mut db).unwrap();
        assert_eq!(db.root.entries[0].additional_urls().count(), 1);
        db.root.entries[0].custom_attributes.clear();
        assert_eq!(
            eligible(&db.root.entries[0], target).unwrap(),
            "https://example.org"
        );
    }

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
