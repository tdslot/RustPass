//! Live KeePassXC-Browser IPC server hosted inside the `rustpass` desktop GUI, with explicit
//! user authorization popups for extension association, credential access, and login saving.

mod search;
mod save;
use super::RustPassApp;
use crate::i18n::{fill, texts};
use crate::model::{Entry, ProtectedString};
use crate::passkey::webauthn::{
    MatchedPasskey, apply_passkey_to_entry, extract_credential_ids, find_matching_passkeys,
    get_passkey_assertion, register_passkey, validate_origin_and_rpid,
};
use crate::proxy::ipc::{IpcBindError, IpcEndpoint, IpcServer, read_ipc_json, write_ipc_json};
use crate::proxy::{
    BrowserChannel, database_hash, decode_association_key, entry_origin_decision,
    find_matching_browser_entries, normalize_origin, remember_entry_origin,
    request_has_valid_vault_association, save_browser_pairing, verify_vault_association,
};
use crate::totp::TotpConfig;
use crate::ui::vectors::{Icon, draw_icon};
use crate::ui::widgets::{modal_dialog, primary_button, secondary_button};
use eframe::egui::{self, Align, Layout, RichText};
use serde_json::{Value, json};
use std::collections::VecDeque;
use std::sync::mpsc;
use uuid::Uuid;

/// Runtime status of the local browser IPC server (shown in Preferences).
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub enum BrowserServerStatus {
    #[default]
    Disabled,
    Listening(String),
    AlreadyInUse,
    Error(String),
}

struct IncomingBrowserRequest {
    inner: Value,
    reply_tx: mpsc::SyncSender<Value>,
}

struct LoginCandidate {
    uuid: Uuid,
    title: String,
    username: String,
    group: String,
}

// The browser hint selects a display label only. Never trust it as client identity.
fn pairing_suggestion(db: &crate::model::Database, request: &Value) -> (String, String) {
    let browser = match request.get("rustPassBrowser").and_then(Value::as_str) {
        Some("firefox") => "Firefox Browser",
        _ => "Browser",
    };
    let existing = crate::proxy::browser_connections(db).unwrap_or_default();
    loop {
        let id = Uuid::new_v4().simple().to_string();
        let short = &id[..8];
        let name = format!("{browser} · {short}");
        if !existing
            .iter()
            .any(|(key, item)| key.starts_with(short) || item.name == name)
        {
            return (id, name);
        }
    }
}

enum ActiveBrowserPrompt {
    FillOnce {
        review: Box<search::Review>,
        reply_tx: mpsc::SyncSender<Value>,
    },
    Associate {
        id: String,
        id_key: [u8; 32],
        name_buf: String,
        firefox_lab: bool,
        vault_hash: String,
        reply_tx: mpsc::SyncSender<Value>,
    },
    ApproveLogins {
        origin: String,
        candidates: Vec<LoginCandidate>,
        reply_tx: mpsc::SyncSender<Value>,
    },
    SmartSave(Box<save::Review>),
    SaveLogin {
        url: String,
        login: String,
        password: ProtectedString,
        update_uuid: Option<Uuid>,
        reply_tx: mpsc::SyncSender<Value>,
    },
    PasskeyRegister {
        origin: String,
        rp_id: String,
        username: String,
        public_key: Value,
        reply_tx: mpsc::SyncSender<Value>,
    },
    PasskeyGet {
        origin: String,
        rp_id: String,
        public_key: Value,
        candidates: Vec<MatchedPasskey>,
        selected: usize,
        reply_tx: mpsc::SyncSender<Value>,
    },
}

/// Owns the background IPC listener and the queue of user-approval prompts.
#[derive(Default)]
pub(super) struct BrowserServerState {
    server: Option<IpcServer>,
    rx: Option<mpsc::Receiver<IncomingBrowserRequest>>,
    pub(super) status: BrowserServerStatus,
    attempted_start: bool,
    offer: Option<Box<save::Offer>>,
    prompts: VecDeque<ActiveBrowserPrompt>,
}

impl BrowserServerState {
    /// Starts or stops the IPC server to match `enabled`. Never binds the global endpoint in
    /// `in_memory` test instances.
    pub(super) fn sync(&mut self, enabled: bool, in_memory: bool, ctx: &egui::Context) {
        if in_memory {
            return;
        }
        if !enabled {
            self.stop();
            self.attempted_start = false;
            return;
        }
        if self.server.is_some() || self.attempted_start {
            return;
        }
        self.attempted_start = true;
        let endpoint = IpcEndpoint::default_for_current_user();
        self.start_on_endpoint(endpoint, ctx.clone());
    }

    /// Starts the IPC server on `endpoint` (public within `app` for isolated integration tests).
    pub(super) fn start_on_endpoint(&mut self, endpoint: IpcEndpoint, ctx: egui::Context) {
        self.stop();
        let (tx, rx) = mpsc::channel::<IncomingBrowserRequest>();
        let addr = endpoint.address.clone();
        match IpcServer::start(endpoint, move |mut stream| {
            let mut channel = BrowserChannel::new();
            while let Ok(Some(req)) = read_ipc_json(&mut stream) {
                let resp = channel.handle_message(&req, |inner| {
                    let (reply_tx, reply_rx) = mpsc::sync_channel(1);
                    if tx
                        .send(IncomingBrowserRequest {
                            inner: inner.clone(),
                            reply_tx,
                        })
                        .is_err()
                    {
                        return json!({
                            "error": "RustPass browser server stopped",
                            "errorCode": "1",
                        });
                    }
                    ctx.request_repaint();
                    reply_rx.recv().unwrap_or_else(|_| {
                        json!({
                            "error": "RustPass cancelled the request",
                            "errorCode": "7",
                        })
                    })
                });
                if write_ipc_json(&mut stream, &resp).is_err() {
                    break;
                }
            }
        }) {
            Ok(server) => {
                self.server = Some(server);
                self.rx = Some(rx);
                self.status = BrowserServerStatus::Listening(addr);
            }
            Err(IpcBindError::AlreadyInUse) => {
                self.status = BrowserServerStatus::AlreadyInUse;
            }
            Err(IpcBindError::Os(msg)) => {
                self.status = BrowserServerStatus::Error(msg);
            }
        }
    }

    pub(super) fn stop(&mut self) {
        self.offer = None;
        self.server = None;
        self.rx = None;
        self.status = BrowserServerStatus::Disabled;
        while let Some(prompt) = self.prompts.pop_front() {
            reply_rejected(prompt);
        }
    }

    pub(super) fn has_prompt(&self) -> bool {
        !self.prompts.is_empty()
    }
}

fn reply_rejected(prompt: ActiveBrowserPrompt) {
    let reply_tx = match prompt {
        ActiveBrowserPrompt::SmartSave(_) => return,
        ActiveBrowserPrompt::Associate { reply_tx, .. }
        | ActiveBrowserPrompt::FillOnce { reply_tx, .. }
        | ActiveBrowserPrompt::ApproveLogins { reply_tx, .. }
        | ActiveBrowserPrompt::SaveLogin { reply_tx, .. }
        | ActiveBrowserPrompt::PasskeyRegister { reply_tx, .. }
        | ActiveBrowserPrompt::PasskeyGet { reply_tx, .. } => reply_tx,
    };
    let _ = reply_tx.send(json!({
        "error": "User rejected the request",
        "errorCode": "7",
    }));
}

impl RustPassApp {
    /// Syncs the browser IPC server lifecycle and processes incoming decrypted browser requests.
    pub(super) fn poll_browser_requests(&mut self, ctx: &egui::Context) {
        self.browser.sync(
            self.settings.browser_integration_enabled,
            self.settings.in_memory,
            ctx,
        );

        if self.browser.offer.as_ref().is_some_and(|offer| {
            !self.active_session().is_some_and(|session| {
                session.db.as_ref().is_some_and(|db| offer.live(db, session.id))
            })
        }) {
            self.browser.offer = None;
        }
        let mut incoming = Vec::new();
        if let Some(ref rx) = self.browser.rx {
            while let Ok(req) = rx.try_recv() {
                incoming.push(req);
            }
        }
        for req in incoming {
            self.handle_decrypted_browser_request(req, ctx);
        }
    }

    fn handle_decrypted_browser_request(
        &mut self,
        req: IncomingBrowserRequest,
        ctx: &egui::Context,
    ) {
        let action = req
            .inner
            .get("action")
            .and_then(Value::as_str)
            .unwrap_or("unknown");

        match action {
            "get-databasehash" => {
                let resp = match self.active_session().and_then(|s| s.db.as_ref()) {
                    Some(db) => json!({
                        "version": env!("CARGO_PKG_VERSION"),
                        "hash": database_hash(db),
                        "success": "true",
                    }),
                    None => {
                        if req.inner.get("triggerUnlock").and_then(Value::as_bool) == Some(true) {
                            ctx.send_viewport_cmd(egui::ViewportCommand::RequestUserAttention(
                                egui::UserAttentionType::Informational,
                            ));
                        }
                        json!({
                            "error": "Database not opened",
                            "errorCode": "1",
                        })
                    }
                };
                let _ = req.reply_tx.send(resp);
            }
            "test-associate" => {
                let id = req.inner.get("id").and_then(Value::as_str).unwrap_or("");
                let key = req.inner.get("key").and_then(Value::as_str).unwrap_or("");
                let resp = match self.active_session().and_then(|s| s.db.as_ref()) {
                    Some(db) => {
                        let ok = verify_vault_association(db, id, key);
                        json!({
                            "version": env!("CARGO_PKG_VERSION"),
                            "id": id,
                            "hash": database_hash(db),
                            "success": if ok { "true" } else { "false" },
                        })
                    }
                    None => json!({
                        "error": "Database not opened",
                        "errorCode": "1",
                    }),
                };
                let _ = req.reply_tx.send(resp);
            }
            "generate-password" => {
                let resp = match self.settings.password_generator.generate() {
                    Ok(pw) => json!({
                        "version": env!("CARGO_PKG_VERSION"),
                        "password": pw.as_str(),
                        "success": "true",
                    }),
                    Err(e) => json!({
                        "error": e.to_string(),
                        "errorCode": "15",
                    }),
                };
                let _ = req.reply_tx.send(resp);
            }
            "associate" => {
                let Some(db) = self.active_session().and_then(|s| s.db.as_ref()) else {
                    let _ = req.reply_tx.send(json!({
                        "error": "Database not opened",
                        "errorCode": "1",
                    }));
                    return;
                };
                let Some(key_b64) = req.inner.get("key").and_then(Value::as_str) else {
                    let _ = req.reply_tx.send(json!({
                        "error": "associate request is missing idKey",
                        "errorCode": "1",
                    }));
                    return;
                };
                match decode_association_key(key_b64) {
                    Ok(id_key) => {
                        let (id, name_buf) = pairing_suggestion(db, &req.inner);
                        let vault_hash = database_hash(db);
                        self.browser
                            .prompts
                            .push_back(ActiveBrowserPrompt::Associate {
                                vault_hash,
                                firefox_lab: req.inner["rustPassBrowser"] == "firefox",
                                id_key,
                                id,
                                name_buf,
                                reply_tx: req.reply_tx,
                            });
                        ctx.send_viewport_cmd(egui::ViewportCommand::RequestUserAttention(
                            egui::UserAttentionType::Informational,
                        ));
                    }
                    Err(e) => {
                        let _ = req.reply_tx.send(json!({
                            "error": e,
                            "errorCode": "1",
                        }));
                    }
                }
            }
            "get-database-entries" | "get-logins"
                if action == "get-database-entries"
                    || req.inner["url"]
                        .as_str()
                        .is_some_and(|url| url.starts_with(search::PREFIX)) =>
            {
                let denied = json!({"error":"Search or fill not permitted","errorCode":"8"});
                let Some(db) = self.active_session().and_then(|s| s.db.as_ref()) else {
                    let _ = req.reply_tx.send(denied);
                    return;
                };
                let Some(scope) = search::Scope::parse(db, &req.inner) else {
                    let _ = req.reply_tx.send(denied);
                    return;
                };
                if action == "get-database-entries" {
                    let _ = req.reply_tx.send(scope.list(db));
                } else if let Some(review) = scope.select(db, &req.inner) {
                    if review.can_fill_directly(db) {
                        let _ = req.reply_tx.send(review.approve(db).unwrap_or(denied));
                        return;
                    }
                    self.browser
                        .prompts
                        .push_back(ActiveBrowserPrompt::FillOnce {
                            review: Box::new(review),
                            reply_tx: req.reply_tx,
                        });
                    ctx.send_viewport_cmd(egui::ViewportCommand::RequestUserAttention(
                        egui::UserAttentionType::Informational,
                    ));
                } else {
                    let _ = req.reply_tx.send(denied);
                }
            }
            "get-logins" => {
                let Some(db) = self.active_session().and_then(|s| s.db.as_ref()) else {
                    let _ = req.reply_tx.send(json!({
                        "error": "Database not opened",
                        "errorCode": "1",
                    }));
                    return;
                };
                if !request_has_valid_vault_association(&req.inner, db) {
                    let _ = req.reply_tx.send(json!({
                        "error": "client is not associated",
                        "errorCode": "8",
                    }));
                    return;
                }
                let target_url = req.inner.get("url").and_then(Value::as_str).unwrap_or("");
                let Some(origin) = normalize_origin(target_url) else {
                    let _ = req.reply_tx.send(json!({
                        "version": env!("CARGO_PKG_VERSION"),
                        "count": 0,
                        "entries": [],
                        "hash": database_hash(db),
                        "success": "true",
                    }));
                    return;
                };
                let matches = find_matching_browser_entries(db, target_url);
                if matches.is_empty() {
                    let _ = req.reply_tx.send(json!({
                        "version": env!("CARGO_PKG_VERSION"),
                        "count": 0,
                        "entries": [],
                        "hash": database_hash(db),
                        "success": "true",
                    }));
                    return;
                }
                let all_remembered = matches
                    .iter()
                    .all(|(_, e)| entry_origin_decision(e, &origin) == Some(true));
                if all_remembered {
                    let entries: Vec<Value> = matches
                        .iter()
                        .map(|(group, e)| {
                            json!({
                                "uuid": e.uuid.to_string(),
                                "name": e.title,
                                "login": e.username,
                                "password": e.password.as_str(),
                                "group": group,
                            })
                        })
                        .collect();
                    let _ = req.reply_tx.send(json!({
                        "version": env!("CARGO_PKG_VERSION"),
                        "count": entries.len(),
                        "entries": entries,
                        "hash": database_hash(db),
                        "success": "true",
                    }));
                    return;
                }
                let candidates = matches
                    .into_iter()
                    .map(|(group, e)| LoginCandidate {
                        uuid: e.uuid,
                        title: e.title.clone(),
                        username: e.username.clone(),
                        group,
                    })
                    .collect();
                self.browser
                    .prompts
                    .push_back(ActiveBrowserPrompt::ApproveLogins {
                        origin,
                        candidates,
                        reply_tx: req.reply_tx,
                    });
                ctx.send_viewport_cmd(egui::ViewportCommand::RequestUserAttention(
                    egui::UserAttentionType::Informational,
                ));
            }
            "get-totp" => {
                let Some(db) = self.active_session().and_then(|s| s.db.as_ref()) else {
                    let _ = req.reply_tx.send(json!({
                        "error": "Database not opened",
                        "errorCode": "1",
                    }));
                    return;
                };
                let uuid_str = req.inner.get("uuid").and_then(Value::as_str).unwrap_or("");
                let resp = Uuid::parse_str(uuid_str)
                    .ok()
                    .and_then(|id| db.root.find_entry_by_uuid(id))
                    .map(|entry| {
                        match TotpConfig::from_entry(entry).and_then(|c| c.current_code()) {
                            Ok(code) => json!({
                                "version": env!("CARGO_PKG_VERSION"),
                                "totp": code,
                                "success": "true",
                            }),
                            Err(e) => json!({
                                "error": e.to_string(),
                                "errorCode": "15",
                            }),
                        }
                    })
                    .unwrap_or_else(|| {
                        json!({
                            "error": "Entry not found",
                            "errorCode": "15",
                        })
                    });
                let _ = req.reply_tx.send(resp);
            }
            "rustpass-plan-login" | "rustpass-apply-login" | "rustpass-cancel-login" => {
                let denied = json!({"error":"Browser save unavailable","errorCode":"8"});
                let Some(session) = self.active_session() else {
                    let _ = req.reply_tx.send(denied);
                    return;
                };
                let Some(db) = session.db.as_ref() else {
                    let _ = req.reply_tx.send(denied);
                    return;
                };
                let Some(scope) = search::Scope::parse(db, &req.inner).filter(|s| s.may_save(db)) else {
                    let _ = req.reply_tx.send(denied);
                    return;
                };
                let hash = database_hash(db);
                if action == "rustpass-plan-login" {
                    let Some((offer, mut response)) = save::Offer::plan(db, session.id, scope, &req.inner) else {
                        let _ = req.reply_tx.send(json!({"hash":hash,"skipped":true}));
                        return;
                    };
                    self.browser.offer = Some(Box::new(offer));
                    ctx.request_repaint_after(std::time::Duration::from_secs(60));
                    response["hash"] = json!(hash);
                    let _ = req.reply_tx.send(response);
                    return;
                }
                if !self.browser.offer.as_ref().is_some_and(|o| o.matches(&scope, &req.inner)) {
                    let _ = req.reply_tx.send(denied);
                    return;
                }
                let Some(offer) = self.browser.offer.take() else { return };
                if action == "rustpass-cancel-login" {
                    let _ = req.reply_tx.send(json!({"hash":hash,"cancelled":true}));
                    return;
                }
                let mut autosave = false;
                let applied = self.active_session_mut().and_then(|session| {
                    offer.commit(session.db.as_mut()?, session.id, &req.inner)?;
                    session.mark_dirty();
                    autosave = session.path.is_some();
                    Some(())
                });
                if applied.is_none() {
                    let _ = req.reply_tx.send(denied);
                    return;
                }
                let _ = req.reply_tx.send(json!({"hash":hash,"applied":true}));
                if autosave && self.settings.auto_save_on_change {
                    self.save_active_vault(false);
                }
            }
            "rustpass-review-login" => {
                let Some(session) = self.active_session() else {
                    let _ = req.reply_tx.send(json!({"error":"Database not opened","errorCode":"1"}));
                    return;
                };
                let Some(db) = session.db.as_ref() else {
                    let _ = req.reply_tx.send(json!({"error":"Database not opened","errorCode":"1"}));
                    return;
                };
                let Some(scope) = search::Scope::parse(db, &req.inner) else {
                    let _ = req.reply_tx.send(json!({"error":"Review unavailable","errorCode":"8"}));
                    return;
                };
                // Acknowledge before inspecting the account. Never report whether a
                // proposed password matched, was changed, or was refused by the user.
                let ack = json!({"received":true, "hash":database_hash(db)});
                if req.reply_tx.send(ack).is_err() {
                    return;
                }
                if self.browser.prompts.iter().any(|p| matches!(p, ActiveBrowserPrompt::SmartSave(_))) {
                    self.status_message = "Finish the pending login review first.".into();
                    return;
                }
                let Some(review) = save::Review::prepare(db, session.id, scope, &req.inner) else {
                    self.status_message = "Login unchanged or unavailable. Check the entry in RustPass.".into();
                    return;
                };
                self.browser.prompts.push_back(ActiveBrowserPrompt::SmartSave(Box::new(review)));
                ctx.send_viewport_cmd(egui::ViewportCommand::RequestUserAttention(
                    egui::UserAttentionType::Informational,
                ));
            }
            "set-login" => {
                let Some(db) = self.active_session().and_then(|s| s.db.as_ref()) else {
                    let _ = req.reply_tx.send(json!({
                        "error": "Database not opened",
                        "errorCode": "1",
                    }));
                    return;
                };
                if !request_has_valid_vault_association(&req.inner, db) {
                    let _ = req.reply_tx.send(json!({
                        "error": "client is not associated",
                        "errorCode": "8",
                    }));
                    return;
                }
                let url = req
                    .inner
                    .get("url")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                let login = req
                    .inner
                    .get("login")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                let password = ProtectedString::new(
                    req.inner
                        .get("password")
                        .and_then(Value::as_str)
                        .unwrap_or(""),
                );
                let update_uuid = req
                    .inner
                    .get("uuid")
                    .and_then(Value::as_str)
                    .and_then(|s| Uuid::parse_str(s).ok());
                self.browser
                    .prompts
                    .push_back(ActiveBrowserPrompt::SaveLogin {
                        url,
                        login,
                        password,
                        update_uuid,
                        reply_tx: req.reply_tx,
                    });
                ctx.send_viewport_cmd(egui::ViewportCommand::RequestUserAttention(
                    egui::UserAttentionType::Informational,
                ));
            }
            "lock-database" => {
                self.lock_active_vault();
                let _ = req.reply_tx.send(json!({
                    "version": env!("CARGO_PKG_VERSION"),
                    "success": "true",
                }));
            }
            "passkeys-register" => {
                let Some(db) = self.active_session().and_then(|s| s.db.as_ref()) else {
                    let _ = req.reply_tx.send(json!({
                        "error": "Database not opened",
                        "errorCode": "1",
                    }));
                    return;
                };
                if !request_has_valid_vault_association(&req.inner, db) {
                    let _ = req.reply_tx.send(json!({
                        "error": "client is not associated",
                        "errorCode": "8",
                    }));
                    return;
                }
                let origin = req
                    .inner
                    .get("origin")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                let Some(public_key) = req.inner.get("publicKey").cloned() else {
                    let _ = req.reply_tx.send(json!({
                        "error": "passkeys-register missing publicKey",
                        "errorCode": "1",
                    }));
                    return;
                };
                let rp_opt = public_key
                    .get("rp")
                    .and_then(|rp| rp.get("id"))
                    .and_then(Value::as_str);
                let (norm_origin, rp_id) = match validate_origin_and_rpid(&origin, rp_opt) {
                    Ok(pair) => pair,
                    Err(e) => {
                        let _ = req.reply_tx.send(json!({
                            "error": e.to_string(),
                            "errorCode": "15",
                        }));
                        return;
                    }
                };
                let username = public_key
                    .get("user")
                    .and_then(|u| u.get("name").or_else(|| u.get("displayName")))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                self.browser
                    .prompts
                    .push_back(ActiveBrowserPrompt::PasskeyRegister {
                        origin: norm_origin,
                        rp_id,
                        username,
                        public_key,
                        reply_tx: req.reply_tx,
                    });
                ctx.send_viewport_cmd(egui::ViewportCommand::RequestUserAttention(
                    egui::UserAttentionType::Informational,
                ));
            }
            "passkeys-get" => {
                let Some(db) = self.active_session().and_then(|s| s.db.as_ref()) else {
                    let _ = req.reply_tx.send(json!({
                        "error": "Database not opened",
                        "errorCode": "1",
                    }));
                    return;
                };
                if !request_has_valid_vault_association(&req.inner, db) {
                    let _ = req.reply_tx.send(json!({
                        "error": "client is not associated",
                        "errorCode": "8",
                    }));
                    return;
                }
                let origin = req
                    .inner
                    .get("origin")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                let Some(public_key) = req.inner.get("publicKey").cloned() else {
                    let _ = req.reply_tx.send(json!({
                        "error": "passkeys-get missing publicKey",
                        "errorCode": "1",
                    }));
                    return;
                };
                let rp_opt = public_key.get("rpId").and_then(Value::as_str);
                let (norm_origin, rp_id) = match validate_origin_and_rpid(&origin, rp_opt) {
                    Ok(pair) => pair,
                    Err(e) => {
                        let _ = req.reply_tx.send(json!({
                            "error": e.to_string(),
                            "errorCode": "15",
                        }));
                        return;
                    }
                };
                let allow_ids = extract_credential_ids(public_key.get("allowCredentials"));
                let candidates = find_matching_passkeys(db, &rp_id, &allow_ids);
                if candidates.is_empty() {
                    let _ = req.reply_tx.send(json!({
                        "error": "No matching passkey found",
                        "errorCode": "15",
                    }));
                    return;
                }
                self.browser
                    .prompts
                    .push_back(ActiveBrowserPrompt::PasskeyGet {
                        origin: norm_origin,
                        rp_id,
                        public_key,
                        candidates,
                        selected: 0,
                        reply_tx: req.reply_tx,
                    });
                ctx.send_viewport_cmd(egui::ViewportCommand::RequestUserAttention(
                    egui::UserAttentionType::Informational,
                ));
            }
            other => {
                let _ = req.reply_tx.send(json!({
                    "error": format!("Unsupported action: {other}"),
                    "errorCode": "15",
                }));
            }
        }
    }

    /// Renders the active browser authorization popup (if any).
    pub(super) fn render_browser_prompt_modal(&mut self, ctx: &egui::Context) {
        let Some(mut prompt) = self.browser.prompts.pop_front() else {
            return;
        };
        let t = texts(self.settings.language);
        let palette = self.palette;

        match &mut prompt {
            ActiveBrowserPrompt::FillOnce { review, reply_tx } => {
                let now = std::time::Instant::now();
                if now >= review.deadline {
                    reply_rejected(prompt);
                    return;
                }
                ctx.request_repaint_after(review.deadline - now);
                let matching = review.saved == review.target();
                let mut add_site = false;
                let mut remember = false;
                let mut allow = false;
                let mut deny = false;
                let (_, dismissed) = modal_dialog(
                    ctx,
                    "browser_fill_once",
                    t.browser_access_title,
                    480.0,
                    &palette,
                    |ui| {
                        ui.add(egui::Label::new(RichText::new(&review.title).strong()).truncate());
                        ui.label(match review.field {
                            search::Field::Login => t.browser_login_fields,
                            search::Field::Username => t.browser_username_only,
                            search::Field::Password => t.browser_password_only,
                            search::Field::Otp => t.browser_otp_only,
                        });
                        if matching {
                            ui.label(RichText::new(review.target()).monospace());
                            ui.label(t.browser_remember_scope);
                        } else {
                            ui.label(t.browser_saved_site);
                            ui.add(
                                egui::Label::new(RichText::new(&review.saved).monospace()).wrap(),
                            );
                            ui.label(t.browser_current_site);
                            ui.add(
                                egui::Label::new(RichText::new(review.target()).monospace()).wrap(),
                            );
                            ui.label(RichText::new(t.browser_mismatch).color(palette.warning));
                            if review.can_add_site() {
                                ui.label(t.browser_add_url_hint);
                            }
                        }
                        ui.add_space(12.0);
                        ui.horizontal_wrapped(|ui| {
                            deny = ui.add(secondary_button(t.browser_deny, &palette)).clicked();
                            if matching {
                                allow = ui
                                    .add(secondary_button(t.browser_fill_once, &palette))
                                    .clicked();
                                remember = ui
                                    .add(primary_button(t.browser_fill_remember, &palette))
                                    .clicked();
                            } else if review.can_add_site() {
                                allow = ui
                                    .add(secondary_button(t.browser_fill_once, &palette))
                                    .clicked();
                                let caption = if review.has_url {
                                    t.browser_trust_url
                                } else {
                                    t.browser_add_url
                                };
                                add_site = ui.add(primary_button(caption, &palette)).clicked();
                            } else {
                                allow = ui
                                    .add(primary_button(t.browser_fill_once, &palette))
                                    .clicked();
                            }
                        });
                    },
                );
                if deny || dismissed {
                    reply_rejected(prompt);
                } else if allow || remember || add_site {
                    let mut save = false;
                    let result = self
                        .active_session_mut()
                        .and_then(|session| {
                            let db = session.db.as_mut()?;
                            let result = review.approve(db)?;
                            if remember {
                                review.remember_matching(db)?;
                            } else if add_site {
                                review.add_site(db)?;
                            }
                            if remember || add_site {
                                session.mark_dirty();
                                save = session.path.is_some();
                            }
                            Some(result)
                        })
                        .unwrap_or_else(|| json!({"error":"Selection expired","errorCode":"7"}));
                    let _ = reply_tx.send(result);
                    if save && self.settings.auto_save_on_change {
                        self.save_active_vault(false);
                    }
                } else {
                    self.browser.prompts.push_front(prompt);
                }
            }
            ActiveBrowserPrompt::Associate {
                name_buf,
                firefox_lab,
                vault_hash,
                ..
            } => {
                if !self
                    .active_session()
                    .and_then(|s| s.db.as_ref())
                    .is_some_and(|db| database_hash(db) == *vault_hash)
                {
                    reply_rejected(prompt);
                    return;
                }
                let mut grant = false;
                let mut allow = false;
                let mut deny = false;
                let ((), dismissed) = modal_dialog(
                    ctx,
                    "browser_associate",
                    t.browser_assoc_title,
                    460.0,
                    &palette,
                    |ui| {
                        ui.horizontal(|ui| {
                            draw_icon(ui, Icon::Shield, 18.0, palette.accent);
                            ui.add(
                                egui::Label::new(
                                    RichText::new(if *firefox_lab {
                                        t.browser_search_grant
                                    } else {
                                        t.browser_assoc_body
                                    })
                                    .color(palette.text_primary),
                                )
                                .wrap(),
                            );
                        });
                        ui.add_space(10.0);
                        ui.label(RichText::new(t.browser_assoc_name).color(palette.text_muted));
                        ui.add(egui::TextEdit::singleline(name_buf).desired_width(f32::INFINITY));
                        ui.add_space(14.0);
                        ui.horizontal(|ui| {
                            ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                                if *firefox_lab {
                                    grant = ui
                                        .add(primary_button(t.browser_pair_fill, &palette))
                                        .clicked();
                                    allow = ui
                                        .add(secondary_button(t.browser_pair_only, &palette))
                                        .clicked();
                                } else {
                                    allow =
                                        ui.add(primary_button(t.browser_allow, &palette)).clicked();
                                }
                                deny = ui.add(secondary_button(t.browser_deny, &palette)).clicked();
                            });
                        });
                    },
                );
                if (allow || grant) && !dismissed && !deny {
                    if let ActiveBrowserPrompt::Associate {
                        id,
                        id_key,
                        name_buf,
                        reply_tx,
                        ..
                    } = prompt
                    {
                        self.complete_browser_associate(id, id_key, name_buf, grant, reply_tx);
                    }
                } else if deny || dismissed {
                    reply_rejected(prompt);
                } else {
                    self.browser.prompts.push_front(prompt);
                }
            }
            ActiveBrowserPrompt::ApproveLogins {
                origin, candidates, ..
            } => {
                let mut allow_once = false;
                let mut allow_remember = false;
                let mut deny = false;
                let origin_label = origin.clone();
                let ((), dismissed) = modal_dialog(
                    ctx,
                    "browser_approve_logins",
                    t.browser_access_title,
                    500.0,
                    &palette,
                    |ui| {
                        ui.horizontal(|ui| {
                            draw_icon(ui, Icon::Shield, 18.0, palette.accent);
                            ui.add(
                                egui::Label::new(
                                    RichText::new(fill(t.browser_access_body, &[&origin_label]))
                                        .color(palette.text_primary),
                                )
                                .wrap(),
                            );
                        });
                        ui.add_space(10.0);
                        for cand in candidates.iter().take(6) {
                            let label = if cand.username.is_empty() {
                                cand.title.clone()
                            } else {
                                format!("{} ({})", cand.title, cand.username)
                            };
                            ui.label(
                                RichText::new(format!("• {label}")).color(palette.text_primary),
                            );
                        }
                        ui.add_space(14.0);
                        ui.horizontal_wrapped(|ui| {
                            ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                                allow_remember = ui
                                    .add(primary_button(t.browser_allow_remember, &palette))
                                    .clicked();
                                allow_once = ui
                                    .add(secondary_button(t.browser_allow_once, &palette))
                                    .clicked();
                                deny = ui.add(secondary_button(t.browser_deny, &palette)).clicked();
                            });
                        });
                    },
                );
                if allow_once || allow_remember {
                    if let ActiveBrowserPrompt::ApproveLogins {
                        origin,
                        candidates,
                        reply_tx,
                    } = prompt
                    {
                        self.complete_browser_logins(origin, candidates, allow_remember, reply_tx);
                    }
                } else if deny || dismissed {
                    reply_rejected(prompt);
                } else {
                    self.browser.prompts.push_front(prompt);
                }
            }
            ActiveBrowserPrompt::SmartSave(review) => {
                let live = self.active_session().is_some_and(|session| {
                    session.db.as_ref().is_some_and(|db| review.live(db, session.id))
                });
                if !live {
                    reply_rejected(prompt);
                    return;
                }
                ctx.request_repaint_after(review.deadline.saturating_duration_since(std::time::Instant::now()));
                let mut accept = false;
                let mut deny = false;
                let ((), dismissed) = modal_dialog(
                    ctx, "firefox_save_review", t.browser_save_title, 480.0, &palette,
                    |ui| {
                        let action = review.show(ui);
                        ui.add_space(12.0);
                        ui.horizontal(|ui| {
                            deny = ui.add(secondary_button(t.browser_deny, &palette)).clicked();
                            if let Some(label) = action {
                                accept = ui.add(primary_button(label, &palette)).clicked();
                            }
                        });
                    },
                );
                if deny || dismissed {
                    reply_rejected(prompt);
                } else if accept {
                    let mut autosave = false;
                    let result = self.active_session_mut().and_then(|session| {
                        let db = session.db.as_mut()?;
                        review.apply(db, session.id)?;
                        session.mark_dirty();
                        autosave = session.path.is_some();
                        Some(())
                    });
                    self.status_message = if result.is_some() {
                        "Login applied. Save the vault to keep changes.".into()
                    } else {
                        "Login review expired. Nothing changed.".into()
                    };
                    if autosave && self.settings.auto_save_on_change {
                        self.save_active_vault(false);
                    }
                } else {
                    self.browser.prompts.push_front(prompt);
                }
            }
            ActiveBrowserPrompt::SaveLogin { url, login, .. } => {
                let mut save = false;
                let mut deny = false;
                let url_label = url.clone();
                let login_label = login.clone();
                let ((), dismissed) = modal_dialog(
                    ctx,
                    "browser_save_login",
                    t.browser_save_title,
                    480.0,
                    &palette,
                    |ui| {
                        ui.add(
                            egui::Label::new(
                                RichText::new(fill(
                                    t.browser_save_body,
                                    &[&url_label, &login_label],
                                ))
                                .color(palette.text_primary),
                            )
                            .wrap(),
                        );
                        ui.add_space(14.0);
                        ui.horizontal(|ui| {
                            ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                                save = ui
                                    .add(primary_button(t.browser_save_confirm, &palette))
                                    .clicked();
                                deny = ui.add(secondary_button(t.browser_deny, &palette)).clicked();
                            });
                        });
                    },
                );
                if save {
                    if let ActiveBrowserPrompt::SaveLogin {
                        url,
                        login,
                        password,
                        update_uuid,
                        reply_tx,
                    } = prompt
                    {
                        self.complete_browser_save_login(
                            url,
                            login,
                            password,
                            update_uuid,
                            reply_tx,
                        );
                    }
                } else if deny || dismissed {
                    reply_rejected(prompt);
                } else {
                    self.browser.prompts.push_front(prompt);
                }
            }
            ActiveBrowserPrompt::PasskeyRegister {
                rp_id, username, ..
            } => {
                let mut allow = false;
                let mut deny = false;
                let rp_label = rp_id.clone();
                let user_label = username.clone();
                let ((), dismissed) = modal_dialog(
                    ctx,
                    "browser_passkey_register",
                    t.passkey_register_title,
                    480.0,
                    &palette,
                    |ui| {
                        ui.horizontal(|ui| {
                            draw_icon(ui, Icon::Key, 18.0, palette.accent);
                            ui.add(
                                egui::Label::new(
                                    RichText::new(fill(
                                        t.passkey_register_body,
                                        &[&rp_label, &user_label],
                                    ))
                                    .color(palette.text_primary),
                                )
                                .wrap(),
                            );
                        });
                        ui.add_space(14.0);
                        ui.horizontal(|ui| {
                            ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                                allow = ui
                                    .add(primary_button(t.passkey_create_btn, &palette))
                                    .clicked();
                                deny = ui.add(secondary_button(t.browser_deny, &palette)).clicked();
                            });
                        });
                    },
                );
                if allow {
                    if let ActiveBrowserPrompt::PasskeyRegister {
                        origin,
                        rp_id,
                        public_key,
                        reply_tx,
                        ..
                    } = prompt
                    {
                        self.complete_passkey_register(origin, rp_id, public_key, reply_tx);
                    }
                } else if deny || dismissed {
                    reply_rejected(prompt);
                } else {
                    self.browser.prompts.push_front(prompt);
                }
            }
            ActiveBrowserPrompt::PasskeyGet {
                rp_id,
                candidates,
                selected,
                ..
            } => {
                let mut allow = false;
                let mut deny = false;
                let rp_label = rp_id.clone();
                let ((), dismissed) = modal_dialog(
                    ctx,
                    "browser_passkey_get",
                    t.passkey_get_title,
                    480.0,
                    &palette,
                    |ui| {
                        ui.horizontal(|ui| {
                            draw_icon(ui, Icon::Key, 18.0, palette.accent);
                            ui.add(
                                egui::Label::new(
                                    RichText::new(fill(t.passkey_get_body, &[&rp_label]))
                                        .color(palette.text_primary),
                                )
                                .wrap(),
                            );
                        });
                        ui.add_space(10.0);
                        for (idx, cand) in candidates.iter().enumerate() {
                            let label = if cand.record.username.is_empty() {
                                cand.entry_title.clone()
                            } else {
                                format!("{} ({})", cand.entry_title, cand.record.username)
                            };
                            if ui.selectable_label(*selected == idx, label).clicked() {
                                *selected = idx;
                            }
                        }
                        ui.add_space(14.0);
                        ui.horizontal(|ui| {
                            ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                                allow = ui.add(primary_button(t.browser_allow, &palette)).clicked();
                                deny = ui.add(secondary_button(t.browser_deny, &palette)).clicked();
                            });
                        });
                    },
                );
                if allow {
                    if let ActiveBrowserPrompt::PasskeyGet {
                        origin,
                        public_key,
                        candidates,
                        selected,
                        reply_tx,
                        ..
                    } = prompt
                    {
                        if let Some(chosen) = candidates.get(selected) {
                            self.complete_passkey_get(
                                &chosen.record,
                                &origin,
                                &public_key,
                                reply_tx,
                            );
                        } else {
                            let _ = reply_tx.send(json!({
                                "error": "No passkey selected",
                                "errorCode": "7",
                            }));
                        }
                    }
                } else if deny || dismissed {
                    reply_rejected(prompt);
                } else {
                    self.browser.prompts.push_front(prompt);
                }
            }
        }
    }

    fn complete_browser_associate(
        &mut self,
        id: String,
        id_key: [u8; 32],
        name: String,
        grant: bool,
        reply_tx: mpsc::SyncSender<Value>,
    ) {
        let auto_save = self.settings.auto_save_on_change;
        let mut should_autosave = false;
        let resp = if let Some(sess) = self.active_session_mut()
            && let Some(ref mut db) = sess.db
        {
            let clean_name = if name.trim().is_empty() {
                format!("Browser · {:.8}", id)
            } else {
                name.trim().to_string()
            };
            save_browser_pairing(db, &id, &clean_name, &id_key, grant, grant);
            let hash = database_hash(db);
            sess.mark_dirty();
            should_autosave = auto_save && sess.path.is_some();
            json!({
                "version": env!("CARGO_PKG_VERSION"),
                "id": id,
                "hash": hash,
                "success": "true",
            })
        } else {
            json!({
                "error": "Database not opened",
                "errorCode": "1",
            })
        };
        let _ = reply_tx.send(resp);
        if should_autosave {
            self.save_active_vault(false);
        }
    }

    fn complete_browser_logins(
        &mut self,
        origin: String,
        candidates: Vec<LoginCandidate>,
        remember: bool,
        reply_tx: mpsc::SyncSender<Value>,
    ) {
        let auto_save = self.settings.auto_save_on_change;
        let mut should_autosave = false;
        let resp = if let Some(sess) = self.active_session_mut()
            && let Some(ref mut db) = sess.db
        {
            let mut entries = Vec::new();
            for cand in &candidates {
                if let Some(entry) = db.root.find_entry_by_uuid_mut(cand.uuid) {
                    if remember {
                        remember_entry_origin(entry, &origin, true);
                    }
                    entries.push(json!({
                        "uuid": entry.uuid.to_string(),
                        "name": entry.title,
                        "login": entry.username,
                        "password": entry.password.as_str(),
                        "group": cand.group,
                    }));
                }
            }
            let hash = database_hash(db);
            if remember && !entries.is_empty() {
                sess.mark_dirty();
                should_autosave = auto_save && sess.path.is_some();
            }
            json!({
                "version": env!("CARGO_PKG_VERSION"),
                "count": entries.len(),
                "entries": entries,
                "hash": hash,
                "success": "true",
            })
        } else {
            json!({
                "error": "Database not opened",
                "errorCode": "1",
            })
        };
        let _ = reply_tx.send(resp);
        if should_autosave {
            self.save_active_vault(false);
        }
    }

    fn complete_browser_save_login(
        &mut self,
        url: String,
        login: String,
        password: ProtectedString,
        update_uuid: Option<Uuid>,
        reply_tx: mpsc::SyncSender<Value>,
    ) {
        let auto_save = self.settings.auto_save_on_change;
        let mut should_autosave = false;
        let resp = if let Some(sess) = self.active_session_mut()
            && let Some(ref mut db) = sess.db
        {
            let history_max = db.meta.history_max_items;
            if let Some(id) = update_uuid
                && let Some(existing) = db.root.find_entry_by_uuid_mut(id)
            {
                existing.push_history_snapshot(history_max);
                existing.username = login;
                existing.password = password;
                if !url.is_empty() {
                    existing.url = url;
                }
                existing.times.touch_modified();
            } else {
                let title = normalize_origin(&url)
                    .map(|o| {
                        o.trim_start_matches("https://")
                            .trim_start_matches("http://")
                            .to_string()
                    })
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| "Browser Login".to_string());
                let mut entry = Entry::new(title);
                entry.username = login;
                entry.password = password;
                entry.url = url;
                db.root.entries.push(entry);
            }
            let hash = database_hash(db);
            sess.mark_dirty();
            should_autosave = auto_save && sess.path.is_some();
            json!({
                "version": env!("CARGO_PKG_VERSION"),
                "hash": hash,
                "success": "true",
            })
        } else {
            json!({
                "error": "Database not opened",
                "errorCode": "1",
            })
        };
        let _ = reply_tx.send(resp);
        if should_autosave {
            self.save_active_vault(false);
        }
    }

    fn complete_passkey_register(
        &mut self,
        origin: String,
        rp_id: String,
        public_key: Value,
        reply_tx: mpsc::SyncSender<Value>,
    ) {
        let auto_save = self.settings.auto_save_on_change;
        let mut should_autosave = false;
        let resp = if let Some(sess) = self.active_session_mut()
            && let Some(ref mut db) = sess.db
        {
            match register_passkey(db, &origin, &public_key) {
                Ok((record, webauthn_resp)) => {
                    let existing_uuid = find_matching_browser_entries(db, &origin)
                        .into_iter()
                        .find(|(_, e)| {
                            e.username.eq_ignore_ascii_case(&record.username)
                                || record.username.is_empty()
                        })
                        .map(|(_, e)| e.uuid);
                    if let Some(id) = existing_uuid
                        && let Some(entry) = db.root.find_entry_by_uuid_mut(id)
                    {
                        apply_passkey_to_entry(entry, &record, &origin);
                    } else {
                        let mut entry = Entry::new(&rp_id);
                        apply_passkey_to_entry(&mut entry, &record, &origin);
                        db.root.entries.push(entry);
                    }
                    let hash = database_hash(db);
                    sess.mark_dirty();
                    should_autosave = auto_save && sess.path.is_some();
                    json!({
                        "version": env!("CARGO_PKG_VERSION"),
                        "hash": hash,
                        "response": webauthn_resp,
                        "success": "true",
                    })
                }
                Err(e) => json!({
                    "error": e.to_string(),
                    "errorCode": "15",
                }),
            }
        } else {
            json!({
                "error": "Database not opened",
                "errorCode": "1",
            })
        };
        let _ = reply_tx.send(resp);
        if should_autosave {
            self.save_active_vault(false);
        }
    }

    fn complete_passkey_get(
        &mut self,
        record: &crate::passkey::PasskeyRecord,
        origin: &str,
        public_key: &Value,
        reply_tx: mpsc::SyncSender<Value>,
    ) {
        let resp = match get_passkey_assertion(record, origin, public_key) {
            Ok(webauthn_resp) => json!({
                "version": env!("CARGO_PKG_VERSION"),
                "response": webauthn_resp,
                "success": "true",
            }),
            Err(e) => json!({
                "error": e.to_string(),
                "errorCode": "15",
            }),
        };
        let _ = reply_tx.send(resp);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cli::GuiCliArgs;
    use crate::i18n::Language;
    use crate::proxy::ipc::IpcStream;
    use base64::Engine as _;
    use crypto_box::aead::Aead;
    use crypto_box::{SalsaBox, SecretKey};
    use std::time::{Duration, Instant};

    #[test]
    fn pairing_suggestion_matches_saved_id_and_ignores_arbitrary_labels() {
        let mut db = crate::model::Database::new("Test");
        let request = json!({"rustPassBrowser":"firefox"});
        let (id, name) = pairing_suggestion(&db, &request);
        assert_eq!(id.len(), 32);
        assert_eq!(name, format!("Firefox Browser · {}", &id[..8]));
        crate::proxy::save_vault_association(&mut db, &id, &name, &[1; 32]);
        let (next, next_name) = pairing_suggestion(&db, &request);
        assert_ne!(name, next_name);
        assert_ne!(&id[..8], &next[..8]);
        for other in [json!({}), json!({"rustPassBrowser":"Custom text"})] {
            let (id, name) = pairing_suggestion(&db, &other);
            assert_eq!(name, format!("Browser · {}", &id[..8]));
        }
    }

    fn test_endpoint(tag: &str) -> IpcEndpoint {
        let id = Uuid::new_v4().simple();
        #[cfg(windows)]
        {
            IpcEndpoint::custom(format!(r"\\.\pipe\rustpass_gui_ipc_{tag}_{id}"))
        }
        #[cfg(unix)]
        {
            IpcEndpoint::custom(
                std::env::temp_dir()
                    .join(format!("rustpass_gui_ipc_{tag}_{id}.sock"))
                    .display()
                    .to_string(),
            )
        }
    }

    #[test]
    fn firefox_search_denial_releases_no_credentials_even_for_matching_site() {
        let ctx = egui::Context::default();
        let mut app = RustPassApp::new_for_test(
            &ctx,
            GuiCliArgs {
                showcase: true,
                ..Default::default()
            },
        );
        let db = app.active_session_mut().unwrap().db.as_mut().unwrap();
        let mut login = Entry::new("Orbit");
        login.url = "http://127.0.0.1:8787/".into();
        login.username = "test".into();
        login.password = "synthetic".into();
        let id = login.uuid;
        db.root.entries.push(login);
        save_browser_pairing(db, "lab", "Firefox", &[1; 32], true, false);
        let key = base64::engine::general_purpose::STANDARD.encode([1; 32]);
        let mut inner = json!({"action":"get-database-entries","submitUrl":"http://127.0.0.1:8787",
            "keys":[{"id":"lab","key":key}],"hash":database_hash(db)});
        let (reply_tx, rx) = mpsc::sync_channel(1);
        app.handle_decrypted_browser_request(
            IncomingBrowserRequest {
                inner: inner.clone(),
                reply_tx,
            },
            &ctx,
        );
        let listed = rx.try_recv().unwrap();
        assert!(
            listed["entries"]
                .as_array()
                .unwrap()
                .iter()
                .any(|e| e["uuid"] == id.to_string())
        );
        inner["action"] = json!("get-logins");
        inner["url"] = json!(format!("keepassxc://by-uuid/{id}"));
        inner["title"] = json!("Orbit");
        inner["savedOrigin"] = inner["submitUrl"].clone();
        let (reply_tx, rx) = mpsc::sync_channel(1);
        app.handle_decrypted_browser_request(
            IncomingBrowserRequest {
                inner: inner.clone(),
                reply_tx,
            },
            &ctx,
        );
        assert!(rx.try_recv().is_err());
        for &lang in Language::ALL {
            app.settings.language = lang;
            let mut output = ctx.run_ui(egui::RawInput::default(), |ui| {
                app.render_browser_prompt_modal(ui.ctx())
            });
            output.textures_delta.clear();
        }
        let prompt = app.browser.prompts.pop_front().unwrap();
        assert!(matches!(prompt, ActiveBrowserPrompt::FillOnce { .. }));
        reply_rejected(prompt);
        let denied = rx.try_recv().unwrap();
        assert_eq!(denied["errorCode"], "7");
        assert!(denied.get("entries").is_none());
        let db = app.active_session_mut().unwrap().db.as_mut().unwrap();
        save_browser_pairing(db, "lab", "Firefox", &[1; 32], true, true);
        for address in [
            "http://127.0.0.1:8787",
            "http://127.0.0.1:8788",
            "http://localhost:8787",
            "https://127.0.0.1:8787",
        ] {
            inner["submitUrl"] = json!(address);
            let (reply_tx, rx) = mpsc::sync_channel(1);
            app.handle_decrypted_browser_request(
                IncomingBrowserRequest {
                    inner: inner.clone(),
                    reply_tx,
                },
                &ctx,
            );
            if address == "http://127.0.0.1:8787" {
                assert_eq!(rx.try_recv().unwrap()["entries"][0]["login"], "test");
                assert!(!app.browser.has_prompt());
            } else {
                assert!(rx.try_recv().is_err());
                reply_rejected(app.browser.prompts.pop_front().unwrap());
                assert_eq!(rx.try_recv().unwrap()["errorCode"], "7");
            }
        }
    }

    #[test]
    fn gui_ipc_nacl_associate_and_get_logins_with_remember_roundtrip() {
        let ctx = egui::Context::default();
        let mut app = RustPassApp::new_for_test(
            &ctx,
            GuiCliArgs {
                showcase: true,
                ..Default::default()
            },
        );
        let ep = test_endpoint("e2e");
        app.browser.start_on_endpoint(ep.clone(), ctx.clone());
        assert!(matches!(
            app.browser.status,
            BrowserServerStatus::Listening(_)
        ));

        // Background client speaking KeePassXC-Browser encrypted protocol over local IPC.
        let client_handle = std::thread::spawn(move || {
            let mut stream = IpcStream::connect(&ep).expect("connect");
            let nonce24 = *b"0123456789abcdefghijklmn";
            let nonce_b64 = base64::engine::general_purpose::STANDARD.encode(nonce24);
            let client_sk = SecretKey::from([0x33u8; 32]);
            let client_pk = client_sk.public_key();

            // 1. Key exchange
            write_ipc_json(
                &mut stream,
                &json!({
                    "action": "change-public-keys",
                    "publicKey": base64::engine::general_purpose::STANDARD.encode(client_pk.as_bytes()),
                    "nonce": nonce_b64,
                }),
            )
            .unwrap();
            let kx = read_ipc_json(&mut stream).unwrap().unwrap();
            assert_eq!(kx["success"], "true");
            let server_pk_bytes = base64::engine::general_purpose::STANDARD
                .decode(kx["publicKey"].as_str().unwrap())
                .unwrap();
            let server_arr: [u8; 32] = server_pk_bytes.as_slice().try_into().unwrap();
            let cbox = SalsaBox::new(&crypto_box::PublicKey::from(server_arr), &client_sk);

            let send_boxed = |stream: &mut IpcStream, action: &str, extra: Value| -> Value {
                let mut inner = json!({ "action": action, "nonce": nonce_b64 });
                if let (Some(dst), Some(src)) = (inner.as_object_mut(), extra.as_object()) {
                    for (k, v) in src {
                        dst.insert(k.clone(), v.clone());
                    }
                }
                let pt = serde_json::to_vec(&inner).unwrap();
                let ct = cbox
                    .encrypt(crypto_box::Nonce::from_slice(&nonce24), pt.as_slice())
                    .unwrap();
                let mut msg = nonce24.to_vec();
                msg.extend_from_slice(&ct);
                write_ipc_json(
                    stream,
                    &json!({
                        "action": action,
                        "message": base64::engine::general_purpose::STANDARD.encode(&msg),
                        "nonce": nonce_b64,
                    }),
                )
                .unwrap();
                let outer = read_ipc_json(stream).unwrap().unwrap();
                let raw = base64::engine::general_purpose::STANDARD
                    .decode(outer["message"].as_str().unwrap())
                    .unwrap();
                let (rn, ct) = raw.split_at(24);
                let pt = cbox.decrypt(crypto_box::Nonce::from_slice(rn), ct).unwrap();
                serde_json::from_slice(&pt).unwrap()
            };

            // 2. Associate (triggers GUI Associate popup)
            let id_key_b64 = base64::engine::general_purpose::STANDARD.encode([0x55u8; 32]);
            let assoc = send_boxed(&mut stream, "associate", json!({ "key": id_key_b64 }));
            assert_eq!(assoc["success"], "true");
            let id = assoc["id"].as_str().unwrap().to_string();

            // 3. Test-associate succeeds directly against KDBX persisted association
            let test = send_boxed(
                &mut stream,
                "test-associate",
                json!({ "id": id, "key": id_key_b64 }),
            );
            assert_eq!(test["success"], "true");

            // 4. First get-logins triggers ApproveLogins popup -> Allow & Remember
            let logins1 = send_boxed(
                &mut stream,
                "get-logins",
                json!({
                    "url": "https://github.com/login",
                    "keys": [{ "id": id, "key": id_key_b64 }],
                }),
            );
            assert_eq!(logins1["count"], 1);
            assert_eq!(logins1["entries"][0]["login"], "octo-sec");

            // 5. Second get-logins for same origin succeeds immediately (remembered)
            let logins2 = send_boxed(
                &mut stream,
                "get-logins",
                json!({
                    "url": "https://github.com/settings",
                    "keys": [{ "id": id.clone(), "key": id_key_b64.clone() }],
                }),
            );
            assert_eq!(logins2["count"], 1);
            assert_eq!(logins2["entries"][0]["login"], "octo-sec");

            // 6. Passkey registration + assertion over encrypted IPC
            let pk_reg = send_boxed(
                &mut stream,
                "passkeys-register",
                json!({
                    "origin": "https://github.com",
                    "publicKey": {
                        "challenge": "cmVnLWNoYWxsZW5nZQ",
                        "rp": { "id": "github.com", "name": "GitHub" },
                        "user": { "id": "dXNlci0x", "name": "octo-sec" },
                        "pubKeyCredParams": [{ "type": "public-key", "alg": -7 }],
                    },
                    "keys": [{ "id": id.clone(), "key": id_key_b64.clone() }],
                }),
            );
            assert_eq!(pk_reg["success"], "true");
            assert_eq!(pk_reg["response"]["type"], "public-key");

            let pk_get = send_boxed(
                &mut stream,
                "passkeys-get",
                json!({
                    "origin": "https://github.com",
                    "publicKey": {
                        "challenge": "Z2V0LWNoYWxsZW5nZQ",
                        "rpId": "github.com",
                    },
                    "keys": [{ "id": id, "key": id_key_b64 }],
                }),
            );
            assert_eq!(pk_get["success"], "true");
            assert!(
                pk_get["response"]["response"]["signature"]
                    .as_str()
                    .is_some_and(|s| !s.is_empty())
            );
        });

        // Drive GUI event loop, approving the Associate prompt and then ApproveLogins (remember=true).
        let deadline = Instant::now() + Duration::from_secs(15);
        while !client_handle.is_finished() {
            assert!(Instant::now() < deadline, "IPC e2e test timed out");
            app.poll_browser_requests(&ctx);
            if let Some(prompt) = app.browser.prompts.pop_front() {
                // Render the modal in every shipped language to ensure no layout/i18n panic.
                app.browser.prompts.push_front(prompt);
                for &lang in Language::ALL {
                    app.settings.language = lang;
                    let mut out = ctx.run_ui(egui::RawInput::default(), |ui| {
                        app.render_browser_prompt_modal(ui.ctx());
                    });
                    out.textures_delta.clear();
                }
                match app.browser.prompts.pop_front().unwrap() {
                    ActiveBrowserPrompt::SmartSave(_) => panic!("unexpected lab save"),
                    ActiveBrowserPrompt::FillOnce { .. } => panic!("unexpected UUID request"),
                    ActiveBrowserPrompt::Associate {
                        id,
                        id_key,
                        name_buf,
                        reply_tx,
                        ..
                    } => app.complete_browser_associate(id, id_key, name_buf, false, reply_tx),
                    ActiveBrowserPrompt::ApproveLogins {
                        origin,
                        candidates,
                        reply_tx,
                    } => app.complete_browser_logins(origin, candidates, true, reply_tx),
                    ActiveBrowserPrompt::SaveLogin {
                        url,
                        login,
                        password,
                        update_uuid,
                        reply_tx,
                    } => {
                        app.complete_browser_save_login(url, login, password, update_uuid, reply_tx)
                    }
                    ActiveBrowserPrompt::PasskeyRegister {
                        origin,
                        rp_id,
                        public_key,
                        reply_tx,
                        ..
                    } => app.complete_passkey_register(origin, rp_id, public_key, reply_tx),
                    ActiveBrowserPrompt::PasskeyGet {
                        origin,
                        public_key,
                        candidates,
                        selected,
                        reply_tx,
                        ..
                    } => app.complete_passkey_get(
                        &candidates[selected].record,
                        &origin,
                        &public_key,
                        reply_tx,
                    ),
                }
            }
            std::thread::sleep(Duration::from_millis(5));
        }

        client_handle.join().expect("client thread succeeded");
        app.browser.stop();
    }
}
