use super::*;
impl App {
    // ---- backups

    pub fn backups_dir(&self) -> PathBuf {
        self.data_dir.join("backups")
    }

    /// Full configuration snapshot: rooms, weekly timers and every menu screen. Blocking.
    /// With `only_if_changed`, nothing is written when the configuration matches the newest
    /// backup (returns None), so daily backups don't pile up identical files.
    pub fn create_backup(&self, reason: &str, only_if_changed: bool) -> Result<Option<String>> {
        self.refresh(false)?;
        let snap = self.snapshot.read().unwrap().clone();
        let mut rooms = Vec::new();
        for r in &snap.rooms {
            let mut timers = Map::new();
            for (t, name) in [(0u8, "heating"), (1, "cooling")] {
                match self.device.room_timer(r.id, t, None) {
                    Ok(v) => {
                        timers.insert(
                            name.into(),
                            json!(device::decode_week(&v, &device::ROOM_MODES)),
                        );
                    }
                    Err(e) => tracing::warn!("backup: timer {name} of room {}: {e}", r.id),
                }
            }
            let mode_temps = self.store.mode_temps()[r.id.to_string()].clone();
            rooms.push(json!({"id": r.id, "name": r.name, "type": r.kind, "state": r.state, "timers": timers, "mode_temps": mode_temps}));
        }
        let hws = if self.has("dhw_timer") {
            self.device
                .room_timer(SYSTEM_ROOM, 2, None)
                .ok()
                .map(|v| device::decode_week(&v, &device::HWS_MODES))
        } else {
            None
        };
        let menu = self.crawl_menu()?;
        let created = now();
        let backup = json!({
            "format": "caleon-backup/1",
            "created": created,
            "reason": reason,
            "device": snap.device,
            "firmware": snap.firmware,
            "features": snap.features,
            "rooms": rooms,
            "system": snap.system,
            "hws_timer": hws,
            "zones": self.snapshot.read().unwrap().zones,
            "sensors": self.snapshot.read().unwrap().sensors,
            "menu": menu,
        });
        if only_if_changed {
            let newest = self
                .list_backups()?
                .first()
                .and_then(|b| b["name"].as_str().map(String::from));
            if let Some(prev) = newest.and_then(|n| self.read_backup(&n).ok()) {
                if config_fingerprint(&prev) == config_fingerprint(&backup) {
                    tracing::info!("backup skipped ({reason}): no changes since the last one");
                    return Ok(None);
                }
            }
        }
        std::fs::create_dir_all(self.backups_dir())?;
        let name = format!("caleon-{}.json", timestamp_name(created));
        std::fs::write(
            self.backups_dir().join(&name),
            serde_json::to_vec_pretty(&backup)?,
        )?;
        tracing::info!("backup {name} written ({reason})");
        Ok(Some(name))
    }

    pub fn list_backups(&self) -> Result<Vec<Value>> {
        let mut out = Vec::new();
        if let Ok(entries) = std::fs::read_dir(self.backups_dir()) {
            for e in entries.flatten() {
                let name = e.file_name().to_string_lossy().to_string();
                if !name.ends_with(".json") {
                    continue;
                }
                let meta = e.metadata()?;
                let head: Value = std::fs::read(e.path())
                    .ok()
                    .and_then(|b| serde_json::from_slice(&b).ok())
                    .unwrap_or(Value::Null);
                out.push(json!({
                    "name": name, "size": meta.len(), "created": head["created"], "reason": head["reason"],
                    "rooms": head["rooms"].as_array().map(|r| r.len()), "firmware": head["firmware"],
                }));
            }
        }
        out.sort_by(|a, b| b["created"].as_i64().cmp(&a["created"].as_i64()));
        Ok(out)
    }

    pub fn read_backup(&self, name: &str) -> Result<Value> {
        if name.contains('/') || name.contains("..") || !name.ends_with(".json") {
            bail!("invalid backup name");
        }
        Ok(serde_json::from_slice(&std::fs::read(
            self.backups_dir().join(name),
        )?)?)
    }

    /// Deletes old automatic backups, keeping the newest `keep`.
    pub fn prune_backups(&self, keep: usize) {
        if let Ok(list) = self.list_backups() {
            for b in list
                .iter()
                .filter(|b| b["reason"] == "automática")
                .skip(keep)
            {
                if let Some(n) = b["name"].as_str() {
                    let _ = std::fs::remove_file(self.backups_dir().join(n));
                }
            }
        }
    }
}
