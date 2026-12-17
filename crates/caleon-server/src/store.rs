//! SQLite history: room samples and every numeric value shown on the device status screens.

use anyhow::Result;
use rusqlite::{params, Connection};
use serde_json::{json, Map, Value};
use std::collections::BTreeMap;
use std::path::Path;
use std::sync::Mutex;

mod weather;

const SETPOINT: &str = "INSERT INTO mode_setpoints(room,mode,tset,ts) VALUES (?1,?2,?3,?4)
    ON CONFLICT(room,mode) DO UPDATE SET tset=excluded.tset,ts=excluded.ts
    WHERE excluded.ts>=mode_setpoints.ts";

pub struct Store {
    db: Mutex<Connection>,
    /// Last setpoint seen per (room, mode). Kept in memory because /api/state asks for it on every
    /// call and computing it from the samples table means a full scan.
    mode_temps: Mutex<BTreeMap<(u16, String), f64>>,
}

/// "turbo 01:23" -> "turbo"
fn base_mode(mode: &str) -> &str {
    mode.split(' ').next().unwrap_or("")
}

pub struct RoomSample {
    pub room: u16,
    pub temperature: Option<f64>,
    pub humidity: Option<f64>,
    pub tset: Option<f64>,
    pub mode: String,
}

impl Store {
    pub fn open(path: &Path) -> Result<Store> {
        let mut db = Connection::open(path)?;
        db.execute_batch(
            "PRAGMA journal_mode=WAL;
             CREATE TABLE IF NOT EXISTS samples (
               ts INTEGER NOT NULL, room INTEGER NOT NULL, temperature REAL, humidity REAL,
               tset REAL, mode TEXT, PRIMARY KEY (ts, room));
             CREATE TABLE IF NOT EXISTS metrics (
               ts INTEGER NOT NULL, key TEXT NOT NULL, value REAL NOT NULL, PRIMARY KEY (ts, key));
             CREATE INDEX IF NOT EXISTS metrics_key_ts ON metrics(key, ts);
             CREATE TABLE IF NOT EXISTS events (
               ts INTEGER NOT NULL, source TEXT NOT NULL, room INTEGER, text TEXT NOT NULL);
             CREATE INDEX IF NOT EXISTS events_ts ON events(ts);
             CREATE TABLE IF NOT EXISTS mode_setpoints (
               room INTEGER NOT NULL, mode TEXT NOT NULL, tset REAL NOT NULL, ts INTEGER NOT NULL,
               PRIMARY KEY (room, mode));",
        )?;
        weather::initialize(&db)?;
        let tx = db.transaction()?;
        let migrated: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM pragma_table_info('samples') WHERE name='heating')",
            [],
            |row| row.get(0),
        )?;
        if !migrated {
            tx.execute_batch(
                "ALTER TABLE samples ADD COLUMN heating INTEGER;
                 ALTER TABLE samples ADD COLUMN season TEXT;
                 INSERT INTO mode_setpoints(room,mode,tset,ts)
                 SELECT room, substr(mode,1,instr(mode || ' ',' ')-1) AS base,tset,MAX(ts)
                 FROM samples WHERE tset IS NOT NULL AND mode NOT IN ('','off')
                 GROUP BY room,base
                 ON CONFLICT(room,mode) DO UPDATE SET tset=excluded.tset,ts=excluded.ts
                 WHERE excluded.ts>mode_setpoints.ts;",
            )?;
        }
        tx.commit()?;
        let mut temps = BTreeMap::new();
        {
            let mut stmt = db.prepare("SELECT room, mode, tset FROM mode_setpoints")?;
            let rows = stmt.query_map([], |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, f64>(2)?,
                ))
            })?;
            for row in rows {
                let (room, mode, tset) = row?;
                temps.insert((room as u16, mode), tset);
            }
        }
        Ok(Store {
            db: Mutex::new(db),
            mode_temps: Mutex::new(temps),
        })
    }

    pub fn add_rooms(&self, ts: i64, rooms: &[RoomSample]) -> Result<()> {
        self.record(ts, rooms, &[], &[])
    }

    pub(crate) fn record(
        &self,
        ts: i64,
        rooms: &[RoomSample],
        activity: &[(Option<bool>, Option<&str>)],
        metrics: &[(String, f64)],
    ) -> Result<()> {
        let mut db = self.db.lock().unwrap();
        let tx = db.transaction()?;
        let mut updates = Vec::new();
        for (i, r) in rooms.iter().enumerate() {
            let (heating, season) = activity.get(i).copied().unwrap_or_default();
            tx.execute("INSERT OR REPLACE INTO samples(ts,room,temperature,humidity,tset,mode,heating,season) VALUES (?1,?2,?3,?4,?5,?6,?7,?8)",
                params![ts,r.room,r.temperature,r.humidity,r.tset,r.mode,heating,season])?;
            let mode = base_mode(&r.mode);
            if let Some(t) = r.tset.filter(|_| !matches!(mode, "" | "off")) {
                if tx.execute(SETPOINT, params![r.room, mode, t, ts])? > 0 {
                    updates.push(((r.room, mode.to_string()), t));
                }
            }
        }
        for (k, v) in metrics {
            tx.execute(
                "INSERT OR REPLACE INTO metrics VALUES (?1,?2,?3)",
                params![ts, k, v],
            )?;
        }
        tx.commit()?;
        self.mode_temps.lock().unwrap().extend(updates);
        Ok(())
    }

    pub fn add_metrics(&self, ts: i64, metrics: &[(String, f64)]) -> Result<()> {
        self.record(ts, &[], &[], metrics)
    }

    /// Something the server did or saw (a change sent, a backup, the device going quiet).
    pub fn add_event(&self, ts: i64, source: &str, room: Option<u16>, text: &str) {
        let db = self.db.lock().unwrap();
        if let Err(e) = db.execute(
            "INSERT INTO events VALUES (?1,?2,?3,?4)",
            params![ts, source, room, text],
        ) {
            tracing::warn!("events: {e}");
        }
        let _ = db.execute("DELETE FROM events WHERE ts < ?1", params![ts - 90 * 86400]);
    }

    /// The newest `limit` events: [{ts, source, room, text}].
    pub fn events(&self, limit: usize) -> Result<Vec<Value>> {
        let db = self.db.lock().unwrap();
        let mut stmt = db.prepare(
            "SELECT ts, source, room, text FROM events ORDER BY ts DESC, rowid DESC LIMIT ?1",
        )?;
        let rows = stmt.query_map([limit as i64], |r| {
            Ok(json!({
                "ts": r.get::<_, i64>(0)?, "source": r.get::<_, String>(1)?,
                "room": r.get::<_, Option<i64>>(2)?, "text": r.get::<_, String>(3)?,
            }))
        })?;
        Ok(rows.collect::<std::result::Result<Vec<_>, _>>()?)
    }

    /// Setpoint of a mode read by visiting it; kept across restarts.
    pub fn set_mode_temp(&self, room: u16, mode: &str, tset: f64) -> Result<()> {
        let db = self.db.lock().unwrap();
        if db.execute(SETPOINT, params![room, mode, tset, crate::app::now()])? > 0 {
            self.mode_temps
                .lock()
                .unwrap()
                .insert((room, mode.to_string()), tset);
        }
        Ok(())
    }

    /// Last setpoint seen for each room and mode: {"0": {"regular": 21.5, "turbo": 23.5}}.
    pub fn mode_temps(&self) -> Value {
        let mut out = Map::new();
        for ((room, mode), t) in self.mode_temps.lock().unwrap().iter() {
            out.entry(room.to_string())
                .or_insert_with(|| json!({}))
                .as_object_mut()
                .unwrap()
                .insert(mode.clone(), json!(t));
        }
        Value::Object(out)
    }

    /// Timestamp of the oldest room sample, if any.
    pub fn history_since(&self) -> Option<i64> {
        let db = self.db.lock().unwrap();
        db.query_row("SELECT MIN(ts) FROM samples", [], |r| {
            r.get::<_, Option<i64>>(0)
        })
        .ok()
        .flatten()
    }

    /// {room: [[ts, temperature, humidity, tset, mode], ...]}
    pub fn room_history(&self, since: i64) -> Result<Value> {
        self.history(since, 1, false)
    }

    pub fn history(&self, since: i64, bucket: i64, activity: bool) -> Result<Value> {
        let db = self.db.lock().unwrap();
        let sql = if bucket <= 1 {
            "SELECT ts,room,temperature,humidity,tset,mode,heating,season FROM samples WHERE ts>=?1 AND ?2<=1 ORDER BY ts"
        } else {
            "SELECT MAX(ts),room,AVG(temperature),AVG(humidity),tset,mode,heating,season
             FROM samples WHERE ts>=?1 GROUP BY room,ts/?2 ORDER BY MAX(ts)"
        };
        let mut stmt = db.prepare(sql)?;
        let mut out = Map::new();
        let rows = stmt.query_map(params![since, bucket], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, i64>(1)?,
                r.get::<_, Option<f64>>(2)?,
                r.get::<_, Option<f64>>(3)?,
                r.get::<_, Option<f64>>(4)?,
                r.get::<_, Option<String>>(5)?,
                r.get::<_, Option<bool>>(6)?,
                r.get::<_, Option<String>>(7)?,
            ))
        })?;
        for row in rows {
            let (ts, room, t, h, tset, mode, heating, season) = row?;
            out.entry(room.to_string())
                .or_insert_with(|| json!([]))
                .as_array_mut()
                .unwrap()
                .push(if activity {
                    json!([ts, t, h, tset, mode, heating, season])
                } else {
                    json!([ts, t, h, tset, mode])
                });
        }
        Ok(Value::Object(out))
    }

    /// Analog readings use bucket means. Relay transitions keep their original timestamps.
    pub fn metric_history(&self, since: i64, points: i64) -> Result<Value> {
        let db = self.db.lock().unwrap();
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)?
            .as_secs() as i64;
        let bucket = ((now - since) / points.max(1)).max(1);
        let mut stmt = db.prepare(
            "SELECT key, MAX(ts) AS stamp, AVG(value) FROM metrics
             WHERE ts >= ?1 AND key NOT LIKE 'Salidas%' GROUP BY key,ts/?2
             UNION ALL SELECT key, ts, value FROM metrics WHERE ts>=?1 AND key LIKE 'Salidas%'
             ORDER BY key,stamp",
        )?;
        let mut out = Map::new();
        let rows = stmt.query_map(params![since, bucket], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, i64>(1)?,
                r.get::<_, f64>(2)?,
            ))
        })?;
        for row in rows {
            let (k, ts, v) = row?;
            let relay = k.starts_with("Salidas");
            let series = out
                .entry(k)
                .or_insert_with(|| json!([]))
                .as_array_mut()
                .unwrap();
            let n = series.len();
            if relay
                && n >= 2
                && series[n - 2][1] == v
                && series[n - 1][1] == v
                && ts - series[n - 2][0].as_i64().unwrap() <= bucket.min(240)
            {
                series.pop();
            }
            series.push(json!([ts, v]));
        }
        Ok(Value::Object(out))
    }
}
