use super::*;
/// Body: one of {"tdelta": ±1}, {"mode": ...}, {"name": ...}, {"season": ...},
/// {"vacation": "yyyy-MM-dd HH:mm"} or {"vacation": null} to cancel.
pub(super) async fn room_change(
    State(app): State<AppState>,
    Path(id): Path<u16>,
    Json(body): Json<Value>,
) -> ApiResult {
    guard_write(&app)?;
    check_room(&app, id)?;
    let mut change = RoomChange::default();
    let mut cancel_holiday = false;
    if let Some(d) = body.get("tdelta") {
        let d = d
            .as_i64()
            .filter(|d| *d == 1 || *d == -1)
            .ok_or_else(|| bad("tdelta must be 1 or -1"))?;
        change.tdelta = Some(d as i8);
    } else if let Some(m) = body.get("mode") {
        let m = m
            .as_str()
            .filter(|m| ROOM_MODES.contains(m))
            .ok_or_else(|| bad("mode must be off, regular, eco or turbo"))?;
        change.mode = Some(m.into());
    } else if let Some(n) = body.get("name") {
        let n = n
            .as_str()
            .map(str::trim)
            .filter(|n| !n.is_empty() && n.len() <= 32)
            .ok_or_else(|| bad("invalid name"))?;
        change.name = Some(n.into());
    } else if let Some(s) = body.get("season") {
        let s = s
            .as_str()
            .filter(|s| *s == "heating" || *s == "cooling")
            .ok_or_else(|| bad("season must be heating or cooling"))?;
        change.season = Some(s.into());
    } else if let Some(v) = body.get("vacation") {
        match v.as_str() {
            Some(s) => {
                let ok = s.len() == 16
                    && s.chars().enumerate().all(|(i, c)| match i {
                        4 | 7 => c == '-',
                        10 => c == ' ',
                        13 => c == ':',
                        _ => c.is_ascii_digit(),
                    });
                if !ok {
                    return Err(bad("vacation must be 'yyyy-MM-dd HH:mm'"));
                }
                change.vacation = Some(s.into());
            }
            None => cancel_holiday = true,
        }
    } else {
        return Err(bad("nothing to change"));
    }
    tracing::info!("room {id} change {body}");
    let st = command(&app, move |a| {
        if cancel_holiday {
            // the app cancels holiday mode by re-sending the current mode
            let cur = a.device.room_state(id, &RoomChange::default())?;
            let mode = cur
                .mode
                .split(' ')
                .next()
                .filter(|m| !m.is_empty())
                .unwrap_or("regular")
                .to_string();
            change.mode = Some(mode);
        }
        let st = a.change_room(id, &change)?;
        // "all rooms" changes every room, so read them all before answering and the answer shows it.
        // A single room answers right away; its valves and the rest follow in the background.
        if id == SYSTEM_ROOM {
            if let Err(e) = a.refresh(false) {
                tracing::debug!("reread after change: {e}");
            }
        }
        Ok(st)
    })
    .await?;
    let what = if let Some(d) = body.get("tdelta").and_then(Value::as_i64) {
        format!(
            "Consigna {} → {}",
            if d > 0 { "+0,5" } else { "−0,5" },
            st.tset.replace('.', ",")
        )
    } else if let Some(m) = body.get("mode").and_then(Value::as_str) {
        format!("Modo {}", mode_label(m))
    } else if let Some(n) = body.get("name").and_then(Value::as_str) {
        format!("Nombre cambiado a «{}»", n.trim())
    } else if let Some(s) = body.get("season").and_then(Value::as_str) {
        format!(
            "Estación: {}",
            if s == "cooling" {
                "refrigeración"
            } else {
                "calefacción"
            }
        )
    } else if body.get("vacation").map(Value::is_null).unwrap_or(false) {
        "Vacaciones terminadas".to_string()
    } else if let Some(v) = body.get("vacation").and_then(Value::as_str) {
        format!("Vacaciones hasta {v}")
    } else {
        "Cambio".to_string()
    };
    if id == SYSTEM_ROOM {
        app.log("web", None, format!("Toda la casa: {what}"));
    } else {
        app.log("web", Some(id), what);
    }
    reread_later(&app, (id != SYSTEM_ROOM).then_some(id), true);
    let mut v = serde_json::to_value(st).unwrap();
    v["state"] = state(State(app)).await.0;
    Ok(Json(v))
}

#[derive(Deserialize)]
pub(super) struct ModeTempsBody {
    regular: Option<f64>,
    eco: Option<f64>,
    turbo: Option<f64>,
    /// Also visit the modes not given, to learn their setpoints.
    #[serde(default)]
    read: bool,
}

/// Body: `{"regular": 21.5, "eco": 18, "turbo": 23, "read": true}`, any subset. The room visits each
/// mode briefly and comes back to the mode it had.
pub(super) async fn room_modes(
    State(app): State<AppState>,
    Path(id): Path<u16>,
    Json(b): Json<ModeTempsBody>,
) -> ApiResult {
    guard_write(&app)?;
    check_room(&app, id)?;
    if id == SYSTEM_ROOM {
        return Err(bad("mode temperatures are set per room"));
    }
    let mut targets = Vec::new();
    for (mode, v) in [("regular", b.regular), ("eco", b.eco), ("turbo", b.turbo)] {
        if let Some(v) = v {
            if !crate::app::valid_target(v) {
                return Err(bad("temperatures go from 5 to 30 in half-degree steps"));
            }
            targets.push((mode.to_string(), v));
        }
    }
    if targets.is_empty() && !b.read {
        return Err(bad("nothing to change"));
    }
    tracing::info!("room {id} mode temps {targets:?} read={}", b.read);
    let read = b.read;
    let said: Vec<String> = targets
        .iter()
        .map(|(m, v)| format!("{} {}", mode_label(m), fmt_temp(*v)))
        .collect();
    let seen = command(&app, move |a| a.set_mode_temps(id, &targets, read)).await?;
    if said.is_empty() {
        let got: Vec<String> = seen
            .iter()
            .filter_map(|(m, v)| {
                v.as_f64()
                    .map(|v| format!("{} {}", mode_label(m), fmt_temp(v)))
            })
            .collect();
        app.log(
            "web",
            Some(id),
            format!("Temperaturas de los modos leídas: {}", got.join(" · ")),
        );
    } else {
        app.log(
            "web",
            Some(id),
            format!("Temperaturas de los modos: {}", said.join(" · ")),
        );
    }
    reread_later(&app, Some(id), true);
    Ok(Json(
        json!({"temps": seen, "mode_temps": app.store.mode_temps()}),
    ))
}
