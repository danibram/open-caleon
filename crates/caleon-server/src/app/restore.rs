use super::*;
use anyhow::ensure;
use serde::Deserialize;
use std::collections::{BTreeMap, HashSet};

#[derive(Deserialize)]
struct Backup {
    format: String,
    device: String,
    rooms: Vec<SavedRoom>,
}

#[derive(Deserialize)]
struct SavedRoom {
    id: u16,
    #[serde(default)]
    name: Option<String>,
    mode_temps: Option<BTreeMap<String, f64>>,
    #[serde(default)]
    timers: BTreeMap<String, Vec<Vec<String>>>,
}

pub struct RestoreOptions {
    pub names: bool,
    pub temperatures: bool,
    pub heating: bool,
    pub cooling: bool,
}

enum Edit {
    Name(String),
    Setpoint(String, f64),
    Day(u8, u8, [u32; 3]),
}

impl App {
    pub fn write_day(&self, id: u16, kind: u8, day: u8, bits: [u32; 3]) -> Result<Vec<u32>> {
        ensure!(
            !self.read_only && self.controls(id) && day < 7,
            "Día o habitación no disponible"
        );
        self.snapshot.write().unwrap().weeks_at = None;
        let reply = self.device.room_timer(id, kind, Some((day, bits)))?;
        let i = usize::from(day) * 3;
        ensure!(
            reply.get(i..i + 3) == Some(&bits[..]),
            "El equipo no confirmó el horario"
        );
        Ok(reply)
    }

    fn apply_edit(&self, id: u16, edit: Edit) -> Result<()> {
        match edit {
            Edit::Name(name) => {
                self.change_room(
                    id,
                    &RoomChange {
                        name: Some(name),
                        ..Default::default()
                    },
                )?;
            }
            Edit::Setpoint(mode, t) => {
                self.set_mode_temps(id, &[(mode, t)], false)?;
            }
            Edit::Day(kind, day, bits) => {
                self.write_day(id, kind, day, bits)?;
            }
        }
        Ok(())
    }

    pub fn restore(
        &self,
        raw: &Value,
        apply: bool,
        options: RestoreOptions,
        expected: Option<Value>,
    ) -> Result<Value> {
        ensure!(!apply || !self.read_only, "Servidor en modo solo lectura");
        let backup: Backup =
            serde_json::from_value(raw.clone()).map_err(|e| anyhow!("Copia incorrecta. {e}"))?;
        ensure!(
            backup.format == "caleon-backup/1" && backup.device == self.device.id,
            "Comprueba la versión y el dispositivo de la copia"
        );
        let current = self.snapshot.read().unwrap().clone();
        let temps = self.store.mode_temps();
        let mut ids = HashSet::new();
        let mut plan = Vec::new();
        for r in backup.rooms {
            let id = r.id;
            ensure!(ids.insert(id), "Habitación repetida");
            let cur = current
                .rooms
                .iter()
                .find(|c| c.id == id)
                .ok_or_else(|| anyhow!("La habitación {id} ya no existe"))?;
            if cur.kind == "outdoor" {
                continue;
            }
            ensure!(self.controls(id), "Habitación sin estado");
            if let Some(name) = r.name {
                ensure!(
                    !name.trim().is_empty() && name.len() <= 32 && !name.contains('\0'),
                    "Nombre incorrecto"
                );
                if options.names && name != cur.name {
                    plan.push((
                        id,
                        json!({"what":format!("Nombre de {}",cur.name),"from":cur.name,"to":name}),
                        Edit::Name(name),
                    ));
                }
            }
            for (mode, want) in r.mode_temps.unwrap_or_default() {
                let label = MODE_NAMES
                    .iter()
                    .find(|(k, _)| *k == mode)
                    .ok_or_else(|| anyhow!("Modo desconocido"))?
                    .1;
                ensure!(valid_target(want), "Temperatura incorrecta en {}", cur.name);
                let now = temps[id.to_string()][&mode].as_f64();
                if options.temperatures && now != Some(want) {
                    ensure!(
                        cur.state.as_ref().is_some_and(|s| s.vacation.is_empty()),
                        "Termina las vacaciones de {}",
                        cur.name
                    );
                    let detail = json!({
                        "what":format!("Temperatura de {label} en {}",cur.name),
                        "from":now.map(|v|format!("{v:.1} °C")).unwrap_or_else(||"sin dato".into()),
                        "to":format!("{want:.1} °C"),
                    });
                    plan.push((id, detail, Edit::Setpoint(mode, want)));
                }
            }
            for (kind, week) in r.timers {
                let (t, label, enabled) = match kind.as_str() {
                    "heating" => (0, "calefacción", options.heating),
                    "cooling" => (1, "refrigeración", options.cooling),
                    _ => bail!("Programa desconocido"),
                };
                ensure!(week.len() == 7, "El programa debe tener siete días");
                let bits = week
                    .iter()
                    .map(|day| device::bitfield(day, &device::ROOM_MODES))
                    .collect::<Result<Vec<_>>>()?;
                if !enabled {
                    continue;
                }
                let live =
                    device::decode_week(&self.device.room_timer(id, t, None)?, &device::ROOM_MODES);
                for (d, slots) in week.iter().enumerate() {
                    if live[d] != *slots {
                        let detail = json!({
                            "what":format!("Programa de {label} de {}, {}",cur.name,DAYS[d]),
                            "from":live[d],
                            "to":slots,
                        });
                        plan.push((id, detail, Edit::Day(t, d as u8, bits[d])));
                    }
                }
            }
        }
        let changes = json!(plan
            .iter()
            .map(|(id, detail, _)| {
                let mut item = detail.clone();
                item["room"] = json!(id);
                item
            })
            .collect::<Vec<_>>());
        let mut menu_diffs = Vec::new();
        if !apply && !raw["menu"].is_null() {
            let mut a = Vec::new();
            let mut b = Vec::new();
            flatten_values(&raw["menu"], &mut a);
            flatten_values(&self.crawl_menu()?, &mut b);
            for (path, val) in a {
                if let Some((_, cur)) = b.iter().find(|(p, _)| *p == path) {
                    if cur != &val {
                        menu_diffs.push(json!({"path":path,"backup":val,"current":cur}));
                    }
                }
            }
        }
        let mut confirmed = 0;
        if apply {
            ensure!(
                expected.is_none_or(|v| v == changes),
                "Los cambios han variado. Vuelve a comparar la copia"
            );
            for (id, detail, edit) in plan {
                if let Err(e) = self.apply_edit(id, edit) {
                    let msg = format!(
                        "{confirmed} cambios confirmados. No se pudo confirmar {}. {e}",
                        detail["what"].as_str().unwrap_or_default()
                    );
                    self.log("web", Some(id), &msg);
                    bail!("{msg}");
                }
                confirmed += 1;
                self.log(
                    "web",
                    Some(id),
                    format!(
                        "Restaurado · {}",
                        detail["what"].as_str().unwrap_or_default()
                    ),
                );
            }
        }
        Ok(
            json!({"changes":changes,"menu_differences":menu_diffs,"applied":apply,"confirmed":confirmed}),
        )
    }
}
const MODE_NAMES: [(&str, &str); 3] = [("regular", "Normal"), ("eco", "Eco"), ("turbo", "Confort")];
