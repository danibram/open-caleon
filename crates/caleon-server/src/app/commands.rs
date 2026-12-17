use super::*;
use anyhow::ensure;
use caleon::device::ROOM_MODES;

pub fn valid_target(t: f64) -> bool {
    (5.0..=30.0).contains(&t) && (t * 2.0).fract() == 0.0
}

fn mode_of(st: &RoomState) -> &str {
    st.mode.split_whitespace().next().unwrap_or("")
}

impl App {
    /// The blocking worker owns the FIFO lock even if its HTTP client disconnects.
    pub async fn run_device<T: Send + 'static>(
        self: &Arc<Self>,
        task: impl FnOnce(&App) -> T + Send + 'static,
    ) -> Result<T, tokio::task::JoinError> {
        let permit = self.queue.clone().lock_owned().await;
        let app = self.clone();
        tokio::task::spawn_blocking(move || {
            let _permit = permit;
            task(&app)
        })
        .await
    }

    pub fn controls(&self, id: u16) -> bool {
        let s = self.snapshot.read().unwrap();
        if id == SYSTEM_ROOM {
            s.system.is_some()
        } else {
            s.rooms.iter().any(|r| r.id == id && r.state.is_some())
        }
    }

    pub(crate) fn change_room(&self, id: u16, change: &RoomChange) -> Result<RoomState> {
        ensure!(
            !self.read_only && self.controls(id),
            "Habitación no disponible para cambios"
        );
        let st = self.device.room_state(id, change)?;
        self.apply_room_state(id, st.clone());
        if let Some(mode) = &change.mode {
            ensure!(
                mode_of(&st) == mode,
                "El equipo no confirmó el modo indicado"
            );
        }
        if let Some(season) = &change.season {
            ensure!(st.season == *season, "El equipo no confirmó la estación");
        }
        if let Some(name) = &change.name {
            ensure!(st.name == *name, "El equipo no confirmó el nombre");
        }
        if id != SYSTEM_ROOM && change.tdelta.is_some() {
            if let Some(t) = parse_number(&st.tset).filter(|t| valid_target(*t)) {
                if ROOM_MODES[1..].contains(&mode_of(&st)) {
                    self.store.set_mode_temp(id, mode_of(&st), t)?;
                }
            }
        }
        Ok(st)
    }

    pub(crate) fn adjust(
        &self,
        id: u16,
        mut state: RoomState,
        mode: &str,
        target: f64,
    ) -> Result<RoomState> {
        ensure!(
            valid_target(target) && ROOM_MODES[1..].contains(&mode),
            "Consigna o modo fuera de rango"
        );
        let mut previous = f64::INFINITY;
        for _ in 0..=50 {
            ensure!(
                mode_of(&state) == mode && state.vacation.is_empty(),
                "El modo cambió durante el ajuste"
            );
            let current = parse_number(&state.tset)
                .ok_or_else(|| anyhow!("El equipo no devuelve consigna"))?;
            let delta = target - current;
            if delta == 0.0 {
                return Ok(state);
            }
            ensure!(
                delta.abs() < previous && valid_target(current),
                "El equipo no avanza hacia la consigna"
            );
            previous = delta.abs();
            state = self.device.room_state(
                id,
                &RoomChange {
                    tdelta: Some(delta.signum() as i8),
                    ..Default::default()
                },
            )?;
        }
        bail!("No se alcanzó la consigna")
    }

    pub fn set_mode_temps(
        &self,
        id: u16,
        targets: &[(String, f64)],
        read_all: bool,
    ) -> Result<Map<String, Value>> {
        ensure!(
            !self.read_only && id != SYSTEM_ROOM && self.controls(id),
            "Habitación no disponible para cambios"
        );
        ensure!(
            targets
                .iter()
                .all(|(m, t)| ROOM_MODES[1..].contains(&m.as_str()) && valid_target(*t)),
            "Consigna o modo incorrectos"
        );
        let cur = self.device.room_state(id, &RoomChange::default())?;
        ensure!(
            cur.vacation.is_empty(),
            "Termina las vacaciones antes de cambiar las consignas"
        );
        let orig = mode_of(&cur);
        ensure!(
            ROOM_MODES.contains(&orig),
            "El equipo no indica un modo que se pueda recuperar"
        );
        let switch = |mode: &str| {
            self.device.room_state(
                id,
                &RoomChange {
                    mode: Some(mode.into()),
                    ..Default::default()
                },
            )
        };
        let mut seen = Map::new();
        let result = (|| -> Result<()> {
            for &mode in &ROOM_MODES[1..] {
                let target = targets.iter().find(|(m, _)| m == mode);
                if target.is_none() && !read_all {
                    continue;
                }
                let mut st = switch(mode)?;
                ensure!(mode_of(&st) == mode, "El equipo no confirmó el modo {mode}");
                if let Some((_, t)) = target {
                    st = self.adjust(id, st, mode, *t)?;
                }
                let temp = parse_number(&st.tset)
                    .ok_or_else(|| anyhow!("El equipo no devuelve consigna en {mode}"))?;
                self.store.set_mode_temp(id, mode, temp)?;
                seen.insert(mode.into(), json!(temp));
            }
            Ok(())
        })();
        let restored = switch(orig).or_else(|_| self.device.room_state(id, &RoomChange::default()));
        let verified = restored.as_ref().is_ok_and(|st| mode_of(st) == orig);
        if let Ok(st) = restored {
            self.apply_room_state(id, st);
        }
        if !verified {
            let reason =
                format!("No se pudo confirmar la vuelta al modo {orig}. Revisa la habitación.");
            self.snapshot.write().unwrap().error = Some(reason.clone());
            self.log("server", Some(id), &reason);
            bail!("{reason}");
        }
        result?;
        Ok(seen)
    }
}
