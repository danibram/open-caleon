//! Shared state, the poller, the menu crawler and configuration backups.

use crate::connection::Settings;
use crate::store::{RoomSample, Store};
use anyhow::{anyhow, bail, Result};
use caleon::device::{self, Device, RoomChange, RoomState, SYSTEM_ROOM};
use caleon::schema::Schema;
use caleon::status::{self, Metric};
use caleon::transport::Found;
use serde::Serialize;
use serde_json::{json, Map, Value};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, RwLock};
use ts_rs::TS;

mod backups;
mod commands;
mod menu;
mod restore;
pub use commands::valid_target;
pub use restore::RestoreOptions;

pub struct App {
    pub queue: Arc<tokio::sync::Mutex<()>>,
    pub device: Device,
    pub store: Store,
    pub weather: crate::weather::runtime::WeatherRuntime,
    pub data_dir: PathBuf,
    pub snapshot: RwLock<Snapshot>,
    /// Set while a crawl walks the device menu, which moves the device's menu cursor.
    pub crawling: AtomicBool,
    /// Screens read so far by the running crawl, and how many the last one read.
    pub crawl_done: AtomicUsize,
    pub crawl_expected: AtomicUsize,
    /// Hours between automatic backups (0 = disabled).
    pub backup_hours: u64,
    /// READ_ONLY=1: refuse every write to the thermostat (for reviews and demos).
    pub read_only: bool,
    /// PROMETHEUS=0 turns off the /metrics exposition.
    pub prometheus: bool,
    /// WEB=0 serves only the API and /metrics, not the web UI.
    pub web: bool,
    pub schema: Arc<Schema>,
    /// Current connection settings and where the thermostat was found.
    pub conn: RwLock<(Settings, Found)>,
}

#[derive(Debug, Clone, Serialize, Default, TS)]
pub struct Snapshot {
    pub device: String,
    pub firmware: Option<String>,
    pub nabto: Option<String>,
    #[ts(type = "{ [key: string]: boolean }")]
    pub features: Map<String, Value>,
    pub rooms: Vec<Room>,
    pub system: Option<RoomState>,
    pub status: Vec<Metric>,
    pub status_lines: Vec<Vec<String>>,
    /// Zone letter -> room type, read from Ajustes > Zonas during a crawl.
    #[ts(type = "{ [key: string]: string }")]
    pub zones: Map<String, Value>,
    /// Sensor label ("1", "116.2") -> device room name, from Habitaciones > <room> > Temperatura.
    #[ts(type = "{ [key: string]: string }")]
    pub sensors: Map<String, Value>,
    /// CAN id -> device name ("116" -> "°CALEONbox"), from the last status screen.
    #[ts(type = "{ [key: string]: string }")]
    pub devices: Map<String, Value>,
    #[ts(type = "number | null")]
    pub updated: Option<i64>,
    pub error: Option<String>,
    #[serde(skip)]
    #[ts(skip)]
    pub weeks_at: Option<i64>,
    /// When the feature flags were last read; they change only with a firmware update.
    #[serde(skip)]
    #[ts(skip)]
    pub features_at: Option<i64>,
    /// How many status screens had content last time, and when an extra one was last looked for.
    #[serde(skip)]
    #[ts(skip)]
    pub status_pages: usize,
    #[serde(skip)]
    #[ts(skip)]
    pub status_probe_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize, TS)]
pub struct Room {
    pub id: u16,
    pub name: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub temperature: String,
    pub humidity: String,
    /// ts-rs cannot flatten an Option, so web/src/api/types.ts adds the RoomState fields.
    #[serde(flatten)]
    #[ts(skip)]
    pub state: Option<RoomState>,
    /// Zone outputs that heat this room, with their current state.
    #[ts(type = "Array<{ label: string, on: boolean, zone: string }>")]
    pub outputs: Vec<Value>,
    /// Weekly program of the active season (7 days x 48 half hours, Monday first).
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub week: Option<Vec<Vec<String>>>,
}

pub fn now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs() as i64
}

pub fn parse_number(s: &str) -> Option<f64> {
    let start = s.find(|c: char| c.is_ascii_digit() || c == '-')?;
    let rest = &s[start..];
    let end = rest
        .char_indices()
        .skip(1)
        .find(|(_, c)| !(c.is_ascii_digit() || *c == '.' || *c == ','))
        .map_or(rest.len(), |(i, _)| i);
    rest[..end].replace(',', ".").parse().ok()
}

/// Titles that must never be entered automatically.
fn unsafe_title(title: &str) -> bool {
    let t = title.to_lowercase();
    [
        "fábrica",
        "fabrica",
        "factory",
        "werks",
        "reset",
        "borrar",
        "eliminar",
        "restabl",
        "actualiz",
        "update",
        "test",
        "prueba",
        "manual",
        "seleccionar red",
        "select network",
        "añadir",
        "anadir",
        "add ",
    ]
    .iter()
    .any(|w| t.contains(w))
}

impl App {
    pub fn extended(&self) -> bool {
        self.snapshot
            .read()
            .unwrap()
            .features
            .get("extended_api")
            .and_then(Value::as_bool)
            .unwrap_or(true)
    }

    pub fn has(&self, feature: &str) -> bool {
        self.snapshot
            .read()
            .unwrap()
            .features
            .get(feature)
            .and_then(Value::as_bool)
            .unwrap_or(false)
    }

    /// Reads everything shown on the overview and the status screens. Blocking.
    /// Reads the status screens cal:9, cal:9.1, ... up to `max_pages`, stopping at the first empty one.
    fn read_status(&self, extended: bool, max_pages: usize) -> Vec<Vec<String>> {
        let mut pages = Vec::new();
        for n in 0..max_pages {
            let id = if n == 0 {
                "cal:9".to_string()
            } else {
                format!("cal:9.{n}")
            };
            let lines: Vec<String> = match self.device.menu_detail(extended, "information", &id) {
                Ok(v) => v["menu"]
                    .as_array()
                    .map(|a| {
                        a.iter()
                            .map(|l| l["text"].as_str().unwrap_or("").to_string())
                            .collect()
                    })
                    .unwrap_or_default(),
                Err(e) => {
                    tracing::debug!("status page {id}: {e}");
                    vec![]
                }
            };
            if lines.is_empty() {
                break;
            }
            pages.push(lines);
        }
        pages
    }

    /// The zone valves of a room ("116.B Zona B: On"), through the zone -> room-type mapping.
    fn outputs_for(room: &Room, zones: &Map<String, Value>, metrics: &[Metric]) -> Vec<Value> {
        zones
            .iter()
            .filter(|(_, kind)| kind.as_str() == Some(room.kind.as_str()))
            .filter_map(|(zone, _)| {
                metrics
                    .iter()
                    .find(|m| m.group == "Salidas" && m.label.ends_with(&format!("Zona {zone}")))
                    .map(|m| json!({"zone": zone, "label": m.label, "on": m.value == Some(1.0)}))
            })
            .collect()
    }

    /// Rereads what one room shows in four calls instead of ten: every room's temperature, that
    /// room's mode and setpoint, and the status screens (valves, pump). For the moments after a
    /// change to the room.
    pub fn refresh_room(&self, id: u16) -> Result<()> {
        let d = &self.device;
        let list = d.room_list()?;
        let st = d.room_state(id, &RoomChange::default())?;
        let (extended, pages_known) = {
            let s = self.snapshot.read().unwrap();
            (
                s.features
                    .get("extended_api")
                    .and_then(Value::as_bool)
                    .unwrap_or(true),
                s.status_pages.max(1),
            )
        };
        let pages = self.read_status(extended, pages_known);
        let metrics = status::parse(&pages.concat());
        let mut snap = self.snapshot.write().unwrap();
        for (i, r) in list.iter().enumerate() {
            if let Some(room) = snap.rooms.iter_mut().find(|x| x.id == i as u16) {
                room.name = r["name"].as_str().unwrap_or("").to_string();
                room.temperature = r["temperature"].as_str().unwrap_or("").to_string();
                room.humidity = r["humidity"].as_str().unwrap_or("").to_string();
            }
        }
        if let Some(room) = snap.rooms.iter_mut().find(|x| x.id == id) {
            room.name = st.name.clone();
            if room.state.as_ref().is_some_and(|s| s.season != st.season) {
                room.week = None;
            }
            room.state = Some(st);
        }
        let zones = snap.zones.clone();
        for room in snap.rooms.iter_mut() {
            room.outputs = Self::outputs_for(room, &zones, &metrics);
        }
        snap.status = metrics;
        snap.devices = status::devices(&pages.concat())
            .into_iter()
            .map(|(id, name)| (id, json!(name)))
            .collect();
        snap.status_lines = pages;
        snap.updated = Some(now());
        snap.error = None;
        Ok(())
    }

    pub fn refresh(&self, record: bool) -> Result<()> {
        let d = &self.device;
        let ts = now();
        let (cached_features, features_at, pages_known, probe_at) = {
            let s = self.snapshot.read().unwrap();
            (
                s.features.clone(),
                s.features_at,
                s.status_pages,
                s.status_probe_at,
            )
        };
        // the feature flags only change with a firmware update: once an hour is plenty
        let features_fresh = cached_features.is_empty() || ts - features_at.unwrap_or(0) > 3600;
        let features = if features_fresh {
            d.features()?
        } else {
            cached_features
        };
        let list = d.room_list()?;
        let mut rooms = Vec::new();
        for (i, r) in list.iter().enumerate() {
            let kind = r["type"].as_str().unwrap_or("").to_string();
            let state = if kind == "outdoor" {
                None
            } else {
                Some(d.room_state(i as u16, &RoomChange::default())?)
            };
            rooms.push(Room {
                id: i as u16,
                name: r["name"].as_str().unwrap_or("").to_string(),
                kind,
                temperature: r["temperature"].as_str().unwrap_or("").to_string(),
                humidity: r["humidity"].as_str().unwrap_or("").to_string(),
                state,
                outputs: vec![],
                week: None,
            });
        }
        let system_control = features
            .get("system_control")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let system = if system_control {
            Some(d.room_state(SYSTEM_ROOM, &RoomChange::default())?)
        } else {
            None
        };

        // status screens: only the pages known to have content; once an hour look for one more,
        // which costs the one call that comes back empty
        let extended = features
            .get("extended_api")
            .and_then(Value::as_bool)
            .unwrap_or(true);
        let probe = pages_known == 0 || ts - probe_at.unwrap_or(0) > 3600;
        let pages = self.read_status(extended, if probe { 6 } else { pages_known });
        let metrics = status::parse(&pages.concat());

        // weekly programs change rarely, so reread them every 10 minutes
        let (prev_weeks, weeks_at) = {
            let snap = self.snapshot.read().unwrap();
            (
                snap.rooms
                    .iter()
                    .map(|r| {
                        (
                            r.id,
                            r.state.as_ref().map(|s| s.season.clone()),
                            r.week.clone(),
                        )
                    })
                    .collect::<Vec<_>>(),
                snap.weeks_at,
            )
        };
        let reread = ts - weeks_at.unwrap_or(0) > 600;
        for room in rooms.iter_mut() {
            let Some(state) = &room.state else { continue };
            let cached = prev_weeks
                .iter()
                .find(|(id, season, _)| *id == room.id && season.as_ref() == Some(&state.season))
                .and_then(|(_, _, w)| w.clone());
            room.week = if reread || cached.is_none() {
                let t = if state.season == "cooling" { 1 } else { 0 };
                d.room_timer(room.id, t, None)
                    .ok()
                    .map(|v| device::decode_week(&v, &device::ROOM_MODES))
            } else {
                cached
            };
        }
        let mut snap = self.snapshot.write().unwrap();
        if reread {
            snap.weeks_at = Some(ts);
        }
        if snap.firmware.is_none()
            && features
                .get("versions")
                .and_then(Value::as_bool)
                .unwrap_or(false)
        {
            if let Ok(v) = d.versions() {
                snap.firmware = v["firmware"].as_str().map(String::from);
                snap.nabto = v["nabto"].as_str().map(String::from);
            }
        }
        for room in rooms.iter_mut() {
            room.outputs = Self::outputs_for(room, &snap.zones, &metrics);
        }
        if features_fresh {
            snap.features_at = Some(ts);
        }
        if probe {
            snap.status_probe_at = Some(ts);
        }
        snap.status_pages = pages.len();
        if record && self.weather.history_enabled {
            let samples: Vec<RoomSample> = rooms
                .iter()
                .map(|r| RoomSample {
                    room: r.id,
                    temperature: parse_number(&r.temperature),
                    humidity: parse_number(&r.humidity),
                    tset: r.state.as_ref().and_then(|s| parse_number(&s.tset)),
                    mode: r.state.as_ref().map(|s| s.mode.clone()).unwrap_or_default(),
                })
                .collect();
            let activity = rooms
                .iter()
                .map(|r| {
                    let season = r.state.as_ref().map(|s| s.season.as_str());
                    let on =
                        (!r.outputs.is_empty()).then(|| r.outputs.iter().any(|o| o["on"] == true));
                    (on, season)
                })
                .collect::<Vec<_>>();
            let numeric: Vec<(String, f64)> = metrics
                .iter()
                .filter_map(|m| m.value.map(|v| (m.key.clone(), v)))
                .collect();
            self.store.record(ts, &samples, &activity, &numeric)?;
        }
        snap.features = features;
        snap.rooms = rooms;
        snap.system = system;
        snap.status = metrics;
        snap.devices = status::devices(&pages.concat())
            .into_iter()
            .map(|(id, name)| (id, json!(name)))
            .collect();
        snap.status_lines = pages;
        snap.updated = Some(ts);
        snap.error = None;
        Ok(())
    }

    /// Records what the server did (source: "web", "ha", "auto", "server") for the Avisos page.
    pub fn log(&self, source: &str, room: Option<u16>, text: impl Into<String>) {
        let text = text.into();
        tracing::info!(
            "[{source}] {}{text}",
            room.map(|r| format!("room {r}: ")).unwrap_or_default()
        );
        self.store.add_event(now(), source, room, &text);
    }

    pub fn apply_room_state(&self, id: u16, state: RoomState) {
        let mut snap = self.snapshot.write().unwrap();
        if id == SYSTEM_ROOM {
            snap.system = Some(state);
        } else if let Some(r) = snap.rooms.iter_mut().find(|r| r.id == id) {
            r.name = state.name.clone();
            let changed = r.state.as_ref().is_some_and(|s| s.season != state.season);
            r.state = Some(state);
            if changed {
                r.week = None;
                snap.weeks_at = None;
            }
        }
    }
}

pub const DAYS: [&str; 7] = [
    "lunes",
    "martes",
    "miércoles",
    "jueves",
    "viernes",
    "sábado",
    "domingo",
];

/// (path, shown value) for every value-bearing screen of a crawled menu tree.
/// What a backup configures, without the parts that change on their own: when it was made, live
/// sensor readings and the menu tree's shape (only each screen's value counts).
fn config_fingerprint(b: &Value) -> Value {
    let mut values = Vec::new();
    flatten_values(&b["menu"], &mut values);
    // the mode and setpoint of the moment follow the schedule, so they are not configuration
    let rooms: Vec<Value> = b["rooms"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|r| json!({"id": r["id"], "name": r["name"], "type": r["type"], "timers": r["timers"], "mode_temps": r["mode_temps"]}))
        .collect();
    json!({
        "rooms": rooms, "hws_timer": b["hws_timer"],
        "zones": b["zones"], "sensors": b["sensors"], "firmware": b["firmware"], "values": values,
    })
}

pub fn flatten_values(node: &Value, out: &mut Vec<(String, String)>) {
    let path = node["path"]
        .as_array()
        .map(|p| {
            p.iter()
                .filter_map(Value::as_str)
                .collect::<Vec<_>>()
                .join(" › ")
        })
        .unwrap_or_default();
    let d = &node["detail"];
    let value = match node["type"].as_str().unwrap_or("") {
        "options" | "binary query" | "text" => d["value"].as_str().map(String::from),
        "dynamic list" | "dynamic list tiled" => {
            let sel: Vec<String> = d["menu"]
                .as_array()
                .map(|a| {
                    a.iter()
                        .filter(|i| i["highlighted"].as_u64().unwrap_or(0) != 0)
                        .map(|i| {
                            // sensor pickers show live readings in the title ("1-Wire Sensor:25.2°C ..."),
                            // so the configured choice is the sensor id, not its current value
                            let title = i["title"].as_str().unwrap_or("");
                            let live =
                                title.contains(':') && title.chars().any(|c| c.is_ascii_digit());
                            let icon_text = i["icon_text"].as_str().unwrap_or("");
                            let shown = if live || title.is_empty() {
                                icon_text
                            } else {
                                title
                            };
                            let fallback = if shown.is_empty() {
                                i["icon"].as_str().unwrap_or("")
                            } else {
                                shown
                            };
                            if live || title.is_empty() {
                                fallback.to_string()
                            } else {
                                format!("{icon_text} {title}").trim().to_string()
                            }
                        })
                        .collect()
                })
                .unwrap_or_default();
            if sel.is_empty() {
                None
            } else {
                Some(sel.join(", "))
            }
        }
        // the one information screen that is configuration: e-mails allowed to connect
        "information" if path.ends_with("Control de acceso") => d["menu"].as_array().map(|a| {
            a.iter()
                .filter_map(|l| l["text"].as_str())
                .filter(|t| !t.is_empty())
                .collect::<Vec<_>>()
                .join(", ")
        }),
        "offset" => d["menu"].as_array().map(|a| {
            a.iter()
                .map(|i| {
                    format!(
                        "{}={}",
                        i["icon_text"].as_str().unwrap_or(""),
                        i["offset"].as_str().unwrap_or("")
                    )
                })
                .collect::<Vec<_>>()
                .join(", ")
        }),
        _ => None,
    };
    if let Some(v) = value {
        out.push((path, v));
    }
    for c in node["children"].as_array().into_iter().flatten() {
        flatten_values(c, out);
    }
}

fn count_nodes(n: &Value) -> usize {
    1 + n["children"]
        .as_array()
        .map_or(0, |c| c.iter().map(count_nodes).sum())
}

/// Sensor label -> room name, from Ajustes > Habitaciones > <room> > Temperatura (highlighted sensor).
fn sensor_map(tree: &Value) -> Map<String, Value> {
    let mut out = Map::new();
    fn walk(n: &Value, out: &mut Map<String, Value>) {
        let path: Vec<&str> = n["path"]
            .as_array()
            .map(|p| p.iter().filter_map(Value::as_str).collect())
            .unwrap_or_default();
        if path.len() >= 3
            && path[path.len() - 1] == "Temperatura"
            && path[path.len() - 3] == "Habitaciones"
        {
            for item in n["detail"]["menu"].as_array().into_iter().flatten() {
                if item["highlighted"].as_u64().unwrap_or(0) != 0 {
                    if let Some(label) = item["icon_text"].as_str().filter(|l| !l.is_empty()) {
                        out.insert(label.to_string(), json!(path[path.len() - 2]));
                    }
                }
            }
        }
        for c in n["children"].as_array().into_iter().flatten() {
            walk(c, out);
        }
    }
    walk(tree, &mut out);
    out
}

/// Zone letter -> room type, from Ajustes > Zonas > Zona X > Habitación (highlighted icon).
fn zone_map(tree: &Value) -> Map<String, Value> {
    let mut out = Map::new();
    fn walk(n: &Value, out: &mut Map<String, Value>) {
        let path: Vec<&str> = n["path"]
            .as_array()
            .map(|p| p.iter().filter_map(Value::as_str).collect())
            .unwrap_or_default();
        if path.len() >= 2
            && path[path.len() - 1] == "Habitación"
            && path[path.len() - 2].starts_with("Zona ")
        {
            let zone = path[path.len() - 2].trim_start_matches("Zona ").to_string();
            if let Some(item) = n["detail"]["menu"].as_array().and_then(|a| {
                a.iter()
                    .find(|i| i["highlighted"].as_u64().unwrap_or(0) != 0)
            }) {
                out.insert(zone, item["icon"].clone());
            }
        }
        for c in n["children"].as_array().into_iter().flatten() {
            walk(c, out);
        }
    }
    walk(tree, &mut out);
    out
}

/// UTC "YYYYmmdd-HHMMSS" without a date library.
pub fn timestamp_name(ts: i64) -> String {
    let days = ts.div_euclid(86400);
    let secs = ts.rem_euclid(86400);
    // civil_from_days (Howard Hinnant)
    let z = days + 719468;
    let era = z.div_euclid(146097);
    let doe = z - era * 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + if m <= 2 { 1 } else { 0 };
    format!(
        "{y:04}{m:02}{d:02}-{:02}{:02}{:02}",
        secs / 3600,
        secs % 3600 / 60,
        secs % 60
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn timestamp() {
        assert_eq!(timestamp_name(1792094926), "20261015-200846");
    }

    #[test]
    fn numbers() {
        assert_eq!(parse_number("25.2°C"), Some(25.2));
        assert_eq!(parse_number("72.8%"), Some(72.8));
        assert_eq!(parse_number("Off"), None);
    }
}

#[cfg(test)]
mod fingerprint_tests {
    use super::*;

    #[test]
    fn fingerprint_ignores_the_state_of_the_moment() {
        let backup = |mode: &str, eco: f64| {
            json!({
                "rooms": [{"id": 0, "name": "Habitación 1", "type": "living", "state": {"mode": mode, "tset": "21.5°C"},
                           "timers": {"heating": [["regular"]]}, "mode_temps": {"regular": 21.5, "eco": eco}}],
                "system": {"mode": mode}, "zones": {"B": "living"}, "menu": {"children": []},
            })
        };
        assert_eq!(
            config_fingerprint(&backup("regular", 18.0)),
            config_fingerprint(&backup("eco", 18.0))
        );
        assert_ne!(
            config_fingerprint(&backup("regular", 18.0)),
            config_fingerprint(&backup("regular", 18.5))
        );
    }
}
