//! Draft desktop permissions. Only the vault stores the pairing keys.
use super::{
    BROWSER_ASSOC_KEY, FIREFOX, FIREFOX_SEARCH, StoredAssociation, decode_association_key,
};
use crate::model::Database;
use crate::timestamp::Timestamp;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use uuid::Uuid;

type Records = BTreeMap<String, StoredAssociation>;

const QUICK: &str = "firefox_quick_fill";
type Grants = BTreeMap<String, String>;

fn grants(record: &StoredAssociation) -> Grants {
    record
        .settings
        .get(QUICK)
        .and_then(|v| serde_json::from_value(v.clone()).ok())
        .unwrap_or_default()
}

pub(crate) fn quick_accounts(
    db: &Database,
    id: &str,
    page: &str,
) -> std::collections::BTreeSet<String> {
    serde_json::from_str::<Records>(raw(db))
        .ok()
        .and_then(|records| {
            records
                .get(id)
                .filter(|r| r.endpoint.as_deref() == Some(FIREFOX))
                .map(grants)
        })
        .unwrap_or_default()
        .into_iter()
        .filter_map(|(uuid, origin)| (origin == page).then_some(uuid))
        .collect()
}

// Only called after the desktop has rechecked the displayed account and pairing.
pub(crate) fn remember(db: &mut Database, id: &str, uuid: &str, page: &str) -> bool {
    let Ok(mut records) = serde_json::from_str::<Records>(raw(db)) else {
        return false;
    };
    let Some(record) = records.get_mut(id) else {
        return false;
    };
    if record.endpoint.as_deref() != Some(FIREFOX)
        || record.settings.get(FIREFOX_SEARCH) != Some(&Value::Bool(true))
        || !page.starts_with("https://")
    {
        return false;
    }
    let mut accounts = grants(record);
    accounts.insert(uuid.to_owned(), page.to_owned());
    record
        .settings
        .insert(QUICK.into(), serde_json::json!(accounts));
    let Ok(updated) = serde_json::to_string(&records) else {
        return false;
    };
    db.meta
        .custom_data
        .insert(BROWSER_ASSOC_KEY.into(), updated);
    true
}

pub(crate) struct Grant {
    pub title: Option<String>,
    pub uuid: String,
    pub origin: String,
    pub revoke: bool,
}

pub(crate) struct Connection {
    pub id: String,
    pub name: String,
    pub firefox: bool,
    pub created: Option<Timestamp>,
    pub enabled: bool,
    pub revoke: bool,
    pub grants: Vec<Grant>,
    initial: bool,
}

#[derive(Default)]
pub(crate) struct Draft {
    vault: Uuid,
    revision: [u8; 32],
    pub connections: Vec<Connection>,
}

fn raw(db: &Database) -> &str {
    db.meta
        .custom_data
        .get(BROWSER_ASSOC_KEY)
        .map_or("", String::as_str)
}

pub(crate) fn revision(db: &Database) -> [u8; 32] {
    Sha256::digest(raw(db).as_bytes()).into()
}

fn pairing_time(record: &StoredAssociation) -> Option<Timestamp> {
    let raw = record.settings.get("created_at")?.as_str()?;
    if let Some(old) = raw.strip_suffix(" UTC") {
        // Prototype timestamps had minute precision and an explicit UTC suffix.
        let (date, time) = old.split_once(' ')?;
        return Timestamp::parse_rfc3339(&format!("{date}T{time}:00Z"));
    }
    Timestamp::parse_rfc3339(raw)
}

impl Draft {
    pub fn load(db: &Database) -> Self {
        let records = serde_json::from_str::<Records>(raw(db)).unwrap_or_default();
        let mut connections = Vec::new();
        for (id, record) in records {
            if id.is_empty() || decode_association_key(&record.key).is_err() {
                continue;
            }
            let firefox = match record.endpoint.as_deref() {
                Some(FIREFOX) => true,
                None => false,
                _ => continue,
            };
            let search = record.settings.get(FIREFOX_SEARCH);
            let enabled = firefox && search == Some(&Value::Bool(true));
            connections.push(Connection {
                firefox,
                created: pairing_time(&record),
                id,
                grants: grants(&record)
                    .into_iter()
                    .map(|(uuid, origin)| Grant {
                        title: Uuid::parse_str(&uuid)
                            .ok()
                            .and_then(|id| db.root.find_entry_by_uuid(id))
                            .filter(|entry| !entry.is_title_protected(&db.meta))
                            .map(|entry| entry.title.chars().take(80).collect()),
                        uuid,
                        origin,
                        revoke: false,
                    })
                    .collect(),
                name: record.name,
                enabled,
                initial: enabled,
                revoke: false,
            });
        }
        connections.sort_by_key(|c| !c.firefox);
        Self {
            vault: db.root.uuid,
            revision: revision(db),
            connections,
        }
    }

    pub fn changed(&self) -> bool {
        self.connections
            .iter()
            .any(|c| c.revoke || c.enabled != c.initial || c.grants.iter().any(|g| g.revoke))
    }

    pub fn stale(&self, db: &Database) -> bool {
        self.vault != db.root.uuid || self.revision != revision(db)
    }

    // Recheck the entire snapshot before applying any edits, including removals.
    pub fn apply(&self, db: &mut Database) -> bool {
        if !self.changed() {
            return true;
        }
        if self.stale(db) {
            return false;
        }
        let Ok(mut records) = serde_json::from_str::<Records>(raw(db)) else {
            return false;
        };
        for connection in &self.connections {
            let Some(record) = records.get_mut(&connection.id) else {
                return false;
            };
            let expected = connection.firefox.then_some(FIREFOX);
            if record.endpoint.as_deref() != expected {
                return false;
            }
            if connection.revoke {
                records.remove(&connection.id);
                continue;
            }
            if connection.firefox && connection.grants.iter().any(|g| g.revoke) {
                let mut kept = grants(record);
                for grant in &connection.grants {
                    if grant.revoke {
                        kept.remove(&grant.uuid);
                    }
                }
                record
                    .settings
                    .insert(QUICK.into(), serde_json::json!(kept));
            }
            if connection.enabled != connection.initial {
                if !connection.firefox {
                    return false;
                }
                record.set_search(connection.enabled);
            }
        }
        let Ok(updated) = serde_json::to_string(&records) else {
            return false;
        };
        db.meta
            .custom_data
            .insert(BROWSER_ASSOC_KEY.into(), updated);
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::proxy::{
        firefox_search_enabled, load_vault_associations, save_association, save_vault_association,
    };

    fn fixture() -> Database {
        let mut db = Database::new("Fixture");
        save_association(&mut db, "a", "Firefox", &[1; 32], Some(FIREFOX));
        save_association(&mut db, "b", "Firefox", &[2; 32], Some(FIREFOX));
        save_vault_association(&mut db, "legacy", "Browser", &[3; 32]);
        db
    }

    #[test]
    fn firefox_permissions_are_staged_until_apply() {
        let mut db = fixture();
        let mut draft = Draft::load(&db);
        assert_eq!(draft.connections.len(), 3);
        assert_eq!(draft.connections[2].id, "legacy");
        assert!(!draft.changed());
        draft.connections[0].enabled = true;
        assert!(draft.changed());
        assert!(!firefox_search_enabled(&db, "a", &[1; 32]));
        assert!(draft.apply(&mut db));
        assert!(firefox_search_enabled(&db, "a", &[1; 32]));
        assert!(!firefox_search_enabled(&db, "b", &[2; 32]));
        let mut draft = Draft::load(&db);
        assert!(draft.connections[0].enabled);
        draft.connections[0].enabled = false;
        draft.connections[1].revoke = true;
        assert!(draft.apply(&mut db));
        assert!(!firefox_search_enabled(&db, "a", &[1; 32]));
        assert_eq!(Draft::load(&db).connections.len(), 2);
        assert!(load_vault_associations(&db).contains_key("legacy"));
    }

    #[test]
    fn firefox_consent_and_revocation_survive_vault_reopen() {
        let credentials = crate::crypto::kdf::MasterCredentials::with_password("synthetic-master");
        let mut db = fixture();
        let mut draft = Draft::load(&db);
        draft.connections[0].enabled = true;
        assert!(draft.apply(&mut db));
        let account = Uuid::new_v4().simple().to_string();
        assert!(remember(&mut db, "a", &account, "https://example.test"));
        let bytes = db.to_kdbx_bytes(&credentials).unwrap();
        let mut reopened = Database::from_kdbx_bytes(&bytes, &credentials).unwrap();
        assert!(firefox_search_enabled(&reopened, "a", &[1; 32]));
        assert!(!firefox_search_enabled(&reopened, "b", &[2; 32]));

        assert!(quick_accounts(&reopened, "a", "https://example.test").contains(&account));
        let mut draft = Draft::load(&reopened);
        draft.connections[0].revoke = true;
        assert!(draft.apply(&mut reopened));
        let bytes = reopened.to_kdbx_bytes(&credentials).unwrap();
        let saved = Database::from_kdbx_bytes(&bytes, &credentials).unwrap();
        let remaining = Draft::load(&saved).connections;
        assert_eq!(remaining.len(), 2);
        assert!(remaining.iter().all(|c| c.id != "a" && !c.enabled));
        assert!(load_vault_associations(&saved).contains_key("legacy"));
    }

    #[test]
    fn browser_revoke_allows_undo_and_keeps_other_pairings() {
        let mut db = fixture();
        let mut draft = Draft::load(&db);
        assert!(!draft.connections[2].firefox);
        draft.connections[2].revoke = true;
        assert!(draft.changed());
        draft.connections[2].revoke = false;
        assert!(!draft.changed());
        assert!(load_vault_associations(&db).contains_key("legacy"));
        draft.connections[2].enabled = true;
        assert!(!draft.apply(&mut db));
        draft.connections[2].enabled = false;
        draft.connections[2].revoke = true;
        assert!(draft.apply(&mut db));
        assert!(load_vault_associations(&db).is_empty());
        assert_eq!(Draft::load(&db).connections.len(), 2);
    }

    #[test]
    fn browser_pairing_time_supports_old_and_missing_dates() {
        let mut db = fixture();
        let mut draft = Draft::load(&db);
        let created = draft.connections[0].created.unwrap();
        assert!(draft.connections[2].created.is_some());
        draft.connections[0].enabled = true;
        assert!(draft.apply(&mut db));
        assert_eq!(Draft::load(&db).connections[0].created, Some(created));

        let mut record = StoredAssociation::default();
        assert!(pairing_time(&record).is_none());
        let key = "created_at".to_owned();
        let old = Value::from("2026-12-31 23:59 UTC");
        record.settings.insert(key.clone(), old);
        let parsed = pairing_time(&record).unwrap();
        assert_eq!(parsed.iso8601(), "2026-12-31T23:59:00Z");
        record.settings.insert(key, Value::from("invalid"));
        assert!(pairing_time(&record).is_none());
    }

    #[test]
    fn firefox_permissions_reject_stale_drafts_without_partial_writes() {
        let mut db = fixture();
        let mut draft = Draft::load(&db);
        draft.connections[0].revoke = true;
        draft.connections[1].enabled = true;
        let mut other = fixture();
        assert!(!draft.apply(&mut other));
        save_association(&mut db, "b", "Replacement", &[4; 32], Some(FIREFOX));
        let before = raw(&db).to_owned();
        assert!(!draft.apply(&mut db));
        assert_eq!(raw(&db), before);
        assert!(!firefox_search_enabled(&db, "b", &[4; 32]));
    }
}
