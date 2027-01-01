//! Firefox lab. All matching, folder suggestions and writes stay in the GUI.
use super::search::{Scope, has_url, origin, related};
use crate::model::{Database, Entry, Group, ProtectedString};
use crate::proxy::{entry_origin_decision, normalize_origin};
use eframe::egui;
use serde_json::Value;
use std::time::{Duration, Instant};
use uuid::Uuid;

#[derive(Default, PartialEq, Eq, PartialOrd, Ord)]
struct Rank {
    exact: Option<i64>,
    similar: usize,
    count: usize,
    recent: Option<i64>,
}

struct Folder {
    id: Uuid,
    path: String,
    rank: Rank,
}

impl Folder {
    fn reason(&self) -> &'static str {
        if self.rank.exact.is_some() {
            "Used for this site"
        } else if self.rank.similar > 0 {
            "Related sites or services"
        } else if self.rank.count > 0 {
            "Frequently used"
        } else {
            ""
        }
    }
}

// A hint for ordering only. Never use service similarity to identify an account.
fn service(site: &str) -> Option<&'static str> {
    let url = url::Url::parse(site).ok()?;
    let host = url.host_str()?;
    match host {
        "github.com" | "gitlab.com" | "bitbucket.org" => Some("git"),
        _ => host.split(['.', '-']).find_map(|part| match part {
            "ipmi" => Some("ipmi"),
            "ilo" => Some("ilo"),
            "esxi" => Some("esxi"),
            _ => None,
        }),
    }
}

#[derive(Default)]
struct Plan {
    folders: Vec<Folder>,
    // Group, entry and old value must still match when the user approves.
    existing: Option<(Uuid, Uuid, ProtectedString)>,
}

fn contains_login(group: &Group, site: &str, login: &str) -> bool {
    group.entries.iter().any(|entry| {
        entry.username == login
            && (origin(&entry.url).as_deref() == Some(site) || has_url(entry, site))
    }) || group.children.iter().any(|child| contains_login(child, site, login))
}

impl Plan {
    fn build(db: &Database, site: &str, login: &str) -> Option<Self> {
        let mut plan = Self::default();
        plan.visit(&db.root, db.meta.recycle_bin_uuid, "", site, login)?;
        plan.folders.sort_by(|a, b| {
            (a.id == db.root.uuid).cmp(&(b.id == db.root.uuid))
                .then_with(|| b.rank.cmp(&a.rank))
                .then_with(|| a.path.cmp(&b.path))
        });
        Some(plan)
    }

    fn visit(&mut self, group: &Group, bin: Uuid, parent: &str, site: &str, login: &str) -> Option<()> {
        if group.uuid == bin {
            return Some(());
        }
        if group.enable_searching == Some(false) {
            // A hidden subtree may already own this login. Do not create a duplicate.
            return (!contains_login(group, site, login)).then_some(());
        }
        let path = if parent.is_empty() {
            group.name.clone()
        } else {
            format!("{parent} / {}", group.name)
        };
        let mut rank = Rank::default();
        let kind = service(site);
        for entry in &group.entries {
            let saved = origin(&entry.url);
            let exact = saved.as_deref() == Some(site);
            if entry.username == login && (exact || has_url(entry, site)) {
                // Aliases, expired accounts and ambiguous duplicates need manual editing.
                if !exact || self.existing.is_some() || entry.times.is_expired()
                    || entry_origin_decision(entry, &normalize_origin(site)?) == Some(false)
                {
                    return None;
                }
                self.existing = Some((group.uuid, entry.uuid, entry.password.clone()));
            }
            let Some(saved) = saved else { continue };
            if entry.times.is_expired() {
                continue;
            }
            let created = entry.times.creation_time.unix_seconds();
            rank.count += 1;
            rank.recent = rank.recent.max(Some(created));
            if exact {
                rank.exact = rank.exact.max(Some(created));
            } else if related(&saved, site) || (kind.is_some() && service(&saved) == kind) {
                rank.similar += 1;
            }
        }
        self.folders.push(Folder { id: group.uuid, path: path.clone(), rank });
        for child in &group.children {
            self.visit(child, bin, &path, site, login)?;
        }
        Some(())
    }
}

// Titles are display labels only. Origin matching always uses the full site.
fn suggested_title(site: &str) -> Option<String> {
    let url = url::Url::parse(site).ok()?;
    let host = url.host_str()?;
    let address = site.split_once("://")?.1;
    if url.domain().is_none() || url.port().is_some() || !host.contains('.') {
        return Some(address.to_owned());
    }
    let host = host.strip_prefix("www.").unwrap_or(host);
    let Some(domain) = psl::domain_str(host) else { return Some(host.into()) };
    if host != domain {
        return Some(host.into());
    }
    let label = domain.split('.').next()?;
    if label.starts_with("xn--") {
        return Some(host.into());
    }
    Some(match label {
        "github" => "GitHub".into(),
        "gitlab" => "GitLab".into(),
        "paypal" => "PayPal".into(),
        _ => {
            let mut name = label.to_owned();
            name.get_mut(..1)?.make_ascii_uppercase();
            name
        }
    })
}

fn checked_title(raw: &str) -> Option<String> {
    let title = raw.trim();
    if title.is_empty() || title.chars().count() > 128 ||
        title.chars().any(|c| c.is_control() || matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}'))
    {
        return None;
    }
    Some(title.to_owned())
}

/// One use, bound to the originating vault session, pairing, site and original entry.
pub(super) struct Offer {
    ticket: Uuid,
    review: Review,
}

impl Offer {
    pub(super) fn plan(db: &Database, session: Uuid, scope: Scope, req: &Value) -> Option<(Self, Value)> {
        if !scope.may_save(db) {
            return None;
        }
        let review = Review::prepare(db, session, scope, req)?;
        let ticket = Uuid::new_v4();
        let update = review.plan.existing.is_some();
        let folders: Vec<_> = review.plan.folders.iter()
            .filter(|folder| !update || Some(folder.id) == review.selected)
            .map(|folder| serde_json::json!({
                "id":folder.id.to_string(), "path":folder.path, "reason":folder.reason()
            })).collect();
        let response = serde_json::json!({
            "ticket":ticket.to_string(), "update":update, "title":review.title, "folders":folders,
            "selected":review.selected.map(|id| id.to_string())
        });
        if folders.is_empty() || response.to_string().len() > 400_000 {
            return None;
        }
        Some((Self { ticket, review }, response))
    }

    pub(super) fn live(&self, db: &Database, session: Uuid) -> bool {
        self.review.live(db, session) && self.review.scope.may_save(db)
    }

    pub(super) fn matches(&self, scope: &Scope, req: &Value) -> bool {
        self.review.scope.matches_pair(scope)
            && req["ticket"].as_str().and_then(|s| Uuid::parse_str(s).ok()) == Some(self.ticket)
    }

    pub(super) fn commit(mut self, db: &mut Database, session: Uuid, req: &Value) -> Option<()> {
        let scope = Scope::parse(db, req)?;
        if !self.live(db, session) || !self.matches(&scope, req) {
            return None;
        }
        let folder = Uuid::parse_str(req["folder"].as_str()?).ok()?;
        if self.review.plan.existing.is_some() && self.review.selected != Some(folder) {
            return None;
        }
        if self.review.plan.existing.is_none() && let Some(title) = req.get("title") {
            self.review.title = checked_title(title.as_str()?)?;
        }
        self.review.selected = Some(folder);
        self.review.apply(db, session)
    }
}

pub(super) struct Review {
    scope: Scope,
    session: Uuid,
    site: String,
    title: String,
    login: String,
    password: ProtectedString,
    plan: Plan,
    selected: Option<Uuid>,
    query: String,
    pub(super) deadline: Instant,
}

impl Review {
    pub(super) fn prepare(db: &Database, session: Uuid, scope: Scope, req: &Value) -> Option<Self> {
        let site = req["submitUrl"].as_str()?;
        let login = req["login"].as_str()?;
        let password = req["password"].as_str()?;
        if login.is_empty() || login.trim() != login || login.len() > 256
            || login.chars().any(char::is_control) || password.is_empty()
            || password.len() > 4096 || password.contains('\0')
        {
            return None;
        }
        let plan = Plan::build(db, site, login)?;
        let selected = if let Some((folder, _, old)) = &plan.existing {
            if old.as_str() == password {
                return None;
            }
            Some(*folder)
        } else {
            plan.folders.iter().find(|f| f.id != db.root.uuid && f.rank.count > 0).map(|f| f.id)
        };
        Some(Self {
            scope, session, site: site.into(), title: suggested_title(site)?, login: login.into(),
            password: ProtectedString::new(password), plan, selected,
            query: String::new(), deadline: Instant::now() + Duration::from_secs(60),
        })
    }

    pub(super) fn live(&self, db: &Database, session: Uuid) -> bool {
        self.session == session && Instant::now() < self.deadline && self.scope.valid(db)
    }

    pub(super) fn show(&mut self, ui: &mut egui::Ui) -> Option<&'static str> {
        ui.monospace(&self.site);
        ui.label(&self.login);
        ui.add_space(8.0);
        if self.plan.existing.is_some() {
            ui.label("Only the password will change. Saved in");
            let folder = self.plan.folders.iter().find(|f| Some(f.id) == self.selected)?;
            ui.strong(folder.path.as_str());
            return Some("Update password");
        }
        ui.label("Save in");
        ui.add(egui::TextEdit::singleline(&mut self.query).hint_text("Search groups or paths"));
        let query = self.query.to_lowercase();
        let mut found = false;
        egui::ScrollArea::vertical().max_height(175.0).show(ui, |ui| {
            for folder in &self.plan.folders {
                let path = folder.path.to_lowercase();
                if !query.split_whitespace().all(|word| path.contains(word)) {
                    continue;
                }
                found = true;
                ui.selectable_value(&mut self.selected, Some(folder.id), folder.path.as_str());
                if self.selected == Some(folder.id) && !folder.reason().is_empty() {
                    ui.small(folder.reason());
                }
            }
            if !found {
                ui.label("No matching groups");
            }
        });
        let folder = self.plan.folders.iter().find(|f| Some(f.id) == self.selected)?;
        let selected_path = folder.path.to_lowercase();
        if !query.split_whitespace().all(|word| selected_path.contains(word)) {
            return None;
        }
        ui.strong(format!("Destination: {}", folder.path));
        Some("Save login")
    }

    pub(super) fn apply(&self, db: &mut Database, session: Uuid) -> Option<()> {
        if !self.live(db, session) {
            return None;
        }
        let fresh = Plan::build(db, &self.site, &self.login)?;
        let id = self.selected?;
        let path = &self.plan.folders.iter().find(|f| f.id == id)?.path;
        if self.plan.existing != fresh.existing
            || !fresh.folders.iter().any(|f| f.id == id && &f.path == path)
        {
            return None;
        }
        let group = db.root.find_group_by_uuid_mut(id)?;
        if let Some((parent, uuid, _)) = fresh.existing {
            if parent != id {
                return None;
            }
            let entry = group.entries.iter_mut().find(|entry| entry.uuid == uuid)?;
            entry.push_history_snapshot(db.meta.history_max_items);
            entry.password = self.password.clone();
            entry.times.touch_modified();
        } else {
            let mut entry = Entry::new(self.title.clone());
            entry.url = self.site.clone();
            entry.username = self.login.clone();
            entry.password = self.password.clone();
            group.entries.push(entry);
        }
        Some(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::crypto::kdf::MasterCredentials;
    use crate::proxy::{database_hash, save_browser_pairing};
    use base64::Engine as _;
    use serde_json::json;

    fn setup() -> (Database, Uuid, Value) {
        let mut db = Database::new("Demo");
        save_browser_pairing(&mut db, "lab", "Firefox", &[7; 32], true, false);
        let key = base64::engine::general_purpose::STANDARD.encode([7; 32]);
        let request = json!({
            "keys":[{"id":"lab","key":key}], "hash":database_hash(&db),
            "submitUrl":"https://gitlab.com", "login":"demo", "password":"sample"
        });
        (db, Uuid::new_v4(), request)
    }

    fn account(site: &str) -> Entry {
        let mut entry = Entry::new("Lab");
        entry.url = site.into();
        entry.username = "demo".into();
        entry.password = ProtectedString::new("previous");
        entry
    }

    #[test]
    fn smart_save_titles_preserve_endpoints_and_reject_invalid_labels() {
        assert_eq!(suggested_title("https://www.github.com").as_deref(), Some("GitHub"));
        assert_eq!(suggested_title("https://ilo.example.com").as_deref(), Some("ilo.example.com"));
        assert_eq!(suggested_title("http://127.0.0.1:8787").as_deref(), Some("127.0.0.1:8787"));
        assert!(checked_title("  ").is_none());
        assert!(checked_title("a\nb").is_none());
        assert!(checked_title(&"a".repeat(129)).is_none());
    }

    #[test]
    fn smart_save_browser_requires_explicit_grant_and_checks_ticket_and_folder() {
        let (mut db, session, mut req) = setup();
        let scope = Scope::parse(&db, &req).unwrap();
        assert!(Offer::plan(&db, session, scope, &req).is_none());
        let grant = |db: &mut Database, enabled| {
            crate::proxy::set_browser_save(db, &[("lab".to_string(), enabled)].into());
        };
        grant(&mut db, true);
        let plan = |db: &Database, req: &Value| {
            Offer::plan(db, session, Scope::parse(db, req).unwrap(), req).unwrap()
        };
        let (offer, preview) = plan(&db, &req);
        assert!(!preview.to_string().contains("sample"));
        req["folder"] = preview["folders"][0]["id"].clone();
        req["ticket"] = json!(Uuid::new_v4().to_string());
        assert!(offer.commit(&mut db, session, &req).is_none());
        let (offer, preview) = plan(&db, &req);
        req["ticket"] = preview["ticket"].clone();
        grant(&mut db, false);
        assert!(offer.commit(&mut db, session, &req).is_none());
        assert!(db.root.entries.is_empty());
        grant(&mut db, true);
        let (offer, preview) = plan(&db, &req);
        req["ticket"] = preview["ticket"].clone();
        assert_eq!(preview["title"], "GitLab");
        req["title"] = json!("  Orbit · Work  ");
        offer.commit(&mut db, session, &req).unwrap();
        assert_eq!(db.root.entries.len(), 1);
        assert_eq!(db.root.entries[0].title, "Orbit · Work");
        req["password"] = json!("replacement");
        let (offer, preview) = plan(&db, &req);
        assert_eq!(preview["update"], true);
        req["ticket"] = preview["ticket"].clone();
        req["folder"] = json!(Uuid::new_v4().to_string());
        assert!(offer.commit(&mut db, session, &req).is_none());
        let (offer, preview) = plan(&db, &req);
        req["ticket"] = preview["ticket"].clone();
        req["folder"] = preview["selected"].clone();
        req["title"] = json!("Ignored");
        offer.commit(&mut db, session, &req).unwrap();
        assert_eq!(db.root.entries[0].title, "Orbit · Work");
    }

    #[test]
    fn smart_save_ranks_groups_but_only_updates_exact_accounts() {
        let (mut db, session, req) = setup();
        let mut common = Group::new("Common");
        common.entries.push(account("https://a.example"));
        common.entries.push(account("https://b.example"));
        let mut git = Group::new("Development");
        let id = git.uuid;
        git.entries.push(account("https://github.com"));
        db.root.children.extend([common, git]);
        let review = Review::prepare(&db, session, Scope::parse(&db, &req).unwrap(), &req).unwrap();
        assert_eq!(review.selected, Some(id));
        assert!(review.apply(&mut db, Uuid::new_v4()).is_none());
        review.apply(&mut db, session).unwrap();
        assert!(review.apply(&mut db, session).is_none());
        assert!(Review::prepare(&db, session, Scope::parse(&db, &req).unwrap(), &req).is_none());
        assert!(db.root.entries.is_empty());
        assert_eq!(db.root.children[1].entries.len(), 2);
        assert_eq!(db.root.children[1].entries[0].password.as_str(), "previous");
    }

    #[test]
    fn smart_save_preserves_history_and_group_across_kdbx_roundtrip() {
        let (mut db, session, req) = setup();
        let mut folder = Group::new("Team");
        let mut entry = account("https://gitlab.com/accounts");
        entry.notes = "preserve".into();
        folder.entries.push(entry);
        db.root.children.push(folder);
        let review = Review::prepare(&db, session, Scope::parse(&db, &req).unwrap(), &req).unwrap();
        review.apply(&mut db, session).unwrap();
        db.kdf = crate::model::KdfConfig::Argon2 {
            variant: crate::model::Argon2Variant::Argon2id,
            memory_bytes: 1024 * 1024,
            iterations: 2,
            parallelism: 1,
            version: 0x13,
            salt: [7; 32],
        };
        let creds = MasterCredentials::with_password("disposable");
        let raw = db.to_kdbx_bytes(&creds).unwrap();
        let reopened = Database::from_kdbx_bytes(&raw, &creds).unwrap();
        let entry = &reopened.resolve_group("Team").unwrap().entries[0];
        assert_eq!(entry.password.as_str(), "sample");
        assert_eq!(entry.history[0].password.as_str(), "previous");
        assert_eq!(entry.notes, "preserve");
        assert_eq!(entry.url, "https://gitlab.com/accounts");
    }

    #[test]
    fn smart_save_rejects_stale_and_ambiguous_changes() {
        let (mut db, session, req) = setup();
        let mut review = Review::prepare(&db, session, Scope::parse(&db, &req).unwrap(), &req).unwrap();
        assert!(review.selected.is_none());
        review.selected = Some(db.root.uuid);
        review.apply(&mut db, session).unwrap();
        db.root.entries[0].password = ProtectedString::new("changed");
        let review = Review::prepare(&db, session, Scope::parse(&db, &req).unwrap(), &req).unwrap();
        db.root.entries[0].password = ProtectedString::new("changed again");
        assert!(review.apply(&mut db, session).is_none());
        db.root.entries.push(account("https://gitlab.com"));
        assert!(Review::prepare(&db, session, Scope::parse(&db, &req).unwrap(), &req).is_none());
        db.root.entries.clear();
        let review = Review::prepare(&db, session, Scope::parse(&db, &req).unwrap(), &req).unwrap();
        save_browser_pairing(&mut db, "lab", "Firefox", &[7; 32], false, false);
        assert!(!review.live(&db, session));
    }
}
