//! Manage one profile's grants. Done stages changes in the parent settings draft.
use super::*;
use crate::proxy::firefox_permissions::{Connection, Draft, Grant};

pub(super) struct Manager {
    id: String,
    query: String,
    pending: BTreeSet<String>,
    confirm_all: bool,
}

impl Manager {
    pub(super) fn new(connection: &Connection) -> Self {
        Self {
            id: connection.id.clone(),
            query: String::new(),
            pending: connection
                .grants
                .iter()
                .filter(|g| g.revoke)
                .map(|g| g.uuid.clone())
                .collect(),
            confirm_all: false,
        }
    }

    pub(super) fn render(
        &mut self,
        ctx: &egui::Context,
        draft: &mut Draft,
        palette: &VaultPalette,
        t: &Texts,
    ) -> bool {
        let Some(connection) = draft.connections.iter_mut().find(|c| c.id == self.id) else {
            return true;
        };
        if self.confirm_all {
            match confirm_dialog(
                ctx,
                "quick_revoke_all",
                t.fx_revoke_all,
                t.fx_revoke_all_confirm,
                [t.cancel, t.fx_revoke_all],
                palette,
            ) {
                DialogResult::Open => return false,
                DialogResult::Confirmed => self
                    .pending
                    .extend(connection.grants.iter().map(|g| g.uuid.clone())),
                DialogResult::Cancelled => {}
            }
            self.confirm_all = false;
            return false;
        }
        let ((done, cancel), dismissed) = modal_dialog(
            ctx,
            "quick_manager",
            t.fx_quick_grants,
            600.0,
            palette,
            |ui| {
                ui.horizontal(|ui| {
                    ui.label(semibold_text(
                        format!(
                            "{} · ID {:.8}",
                            connection_label(&connection.name, &connection.id),
                            connection.id
                        ),
                        14.5,
                    ));
                    ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                        if settings_secondary(ui, t.fx_revoke_all, palette) {
                            self.confirm_all = true;
                        }
                    });
                });
                input_field(ui, &mut self.query, false, t.fx_grant_search, None, palette);
                let query = self.query.trim().to_lowercase();
                let rows: Vec<_> = connection
                    .grants
                    .iter()
                    .filter(|g| {
                        query.is_empty()
                            || g.uuid.contains(&query)
                            || g.origin.contains(&query)
                            || g.title
                                .as_ref()
                                .is_some_and(|title| title.to_lowercase().contains(&query))
                    })
                    .collect();
                let height = (ui.ctx().content_rect().height() - 250.0).clamp(96.0, 336.0);
                ui.allocate_ui(egui::vec2(ui.available_width(), height), |ui| {
                    if rows.is_empty() {
                        ui.colored_label(palette.text_muted, t.fx_grant_empty);
                    } else {
                        egui::ScrollArea::vertical()
                            .id_salt(&self.id)
                            .max_height(height)
                            .show_rows(ui, 48.0, rows.len(), |ui, range| {
                                for grant in &rows[range] {
                                    ui.push_id(&grant.uuid, |ui| self.row(ui, grant, palette, t));
                                }
                            });
                    }
                });
                card_divider(ui, palette);
                let hint = if self.pending.is_empty() {
                    ""
                } else {
                    t.dbs_pending
                };
                settings_footer(ui, palette, hint, t.btn_done, Some(t.cancel), true)
            },
        );
        if done && !cancel && !dismissed {
            for grant in &mut connection.grants {
                grant.revoke = self.pending.contains(&grant.uuid);
            }
        }
        done || cancel || dismissed
    }

    fn row(&mut self, ui: &mut egui::Ui, grant: &Grant, palette: &VaultPalette, t: &Texts) {
        let pending = self.pending.contains(&grant.uuid);
        let size = egui::vec2(ui.available_width(), 48.0);
        ui.allocate_ui_with_layout(
            size,
            egui::Layout::right_to_left(egui::Align::Center),
            |ui| {
                if settings_secondary(ui, if pending { t.dbs_undo } else { t.dbs_revoke }, palette)
                {
                    if pending {
                        self.pending.remove(&grant.uuid);
                    } else {
                        self.pending.insert(grant.uuid.clone());
                    }
                }
                ui.with_layout(egui::Layout::top_down(egui::Align::Min), |ui| {
                    ui.spacing_mut().item_spacing.y = 3.0;
                    let label = format!(
                        "{} · ID {:.8}",
                        grant.title.as_deref().unwrap_or(""),
                        grant.uuid
                    );
                    let color = if pending {
                        palette.warning
                    } else {
                        palette.text_primary
                    };
                    ui.add(egui::Label::new(semibold_text(label, 14.5).color(color)).truncate())
                        .on_hover_text(&grant.uuid);
                    ui.add(
                        egui::Label::new(
                            RichText::new(&grant.origin)
                                .size(13.0)
                                .color(palette.text_muted),
                        )
                        .truncate(),
                    )
                    .on_hover_text(&grant.origin);
                });
            },
        );
    }
}
