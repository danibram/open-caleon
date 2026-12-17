use super::*;
pub(super) async fn backups_list(State(app): State<AppState>) -> ApiResult {
    Ok(Json(json!(blocking(&app, |a| a.list_backups()).await?)))
}

pub(super) async fn backup_create(State(app): State<AppState>) -> ApiResult {
    if app.crawling.load(Ordering::SeqCst) {
        return Err(ApiError(
            StatusCode::CONFLICT,
            "Ya hay una copia en curso".into(),
        ));
    }
    let name = command(&app, |a| a.create_backup("manual", false)).await?;
    app.log(
        "web",
        None,
        format!("Copia manual guardada ({})", name.as_deref().unwrap_or("?")),
    );
    Ok(Json(json!({"name": name})))
}

pub(super) async fn backup_get(
    State(app): State<AppState>,
    Path(name): Path<String>,
) -> Result<Response, ApiError> {
    let n = name.clone();
    let v = blocking(&app, move |a| a.read_backup(&n))
        .await
        .map_err(|e| ApiError(StatusCode::NOT_FOUND, e.1))?;
    Ok((
        [
            (header::CONTENT_TYPE, "application/json".to_string()),
            (
                header::CONTENT_DISPOSITION,
                format!("attachment; filename=\"{name}\""),
            ),
        ],
        serde_json::to_vec_pretty(&v).unwrap(),
    )
        .into_response())
}

pub(super) async fn backup_delete(
    State(app): State<AppState>,
    Path(name): Path<String>,
) -> ApiResult {
    guard_write(&app)?;
    let said = format!("Copia {name} borrada");
    blocking(&app, move |a| {
        a.read_backup(&name)?;
        Ok(std::fs::remove_file(a.backups_dir().join(&name))?)
    })
    .await?;
    app.log("web", None, said);
    Ok(Json(json!({"ok": true})))
}

#[derive(Deserialize)]
pub(super) struct RestoreBody {
    apply: bool,
    #[serde(default = "yes")]
    names: bool,
    #[serde(default = "yes")]
    timers: bool,
    heating: Option<bool>,
    cooling: Option<bool>,
    #[serde(default)]
    temperatures: bool,
    expected: Option<Value>,
    /// Optional uploaded backup; otherwise the named file is used.
    backup: Option<Value>,
}

fn yes() -> bool {
    true
}

pub(super) async fn backup_restore(
    State(app): State<AppState>,
    Path(name): Path<String>,
    Json(b): Json<RestoreBody>,
) -> ApiResult {
    if b.apply {
        guard_write(&app)?;
    }
    if app.crawling.load(Ordering::SeqCst) {
        return Err(ApiError(
            StatusCode::CONFLICT,
            "Ya hay una copia en curso".into(),
        ));
    }
    if let Some(up) = &b.backup {
        if up["format"]
            .as_str()
            .is_none_or(|f| !f.starts_with("caleon-backup/"))
            || !up["rooms"].is_array()
        {
            return Err(bad(
                "Ese archivo no es una copia de seguridad de esta aplicación",
            ));
        }
    }
    tracing::info!(
        "restore {name} apply={} names={} timers={}",
        b.apply,
        b.names,
        b.timers
    );
    let apply = b.apply;
    let backup_name = name.clone();
    let v = command(&app, move |a| {
        let backup = match b.backup {
            Some(v) => v,
            None => a.read_backup(&name)?,
        };
        a.restore(
            &backup,
            b.apply,
            crate::app::RestoreOptions {
                names: b.names,
                temperatures: b.temperatures,
                heating: b.heating.unwrap_or(b.timers),
                cooling: b.cooling.unwrap_or(b.timers),
            },
            b.expected,
        )
    })
    .await?;
    if apply {
        app.log(
            "web",
            None,
            format!(
                "Copia {} restaurada: {} cambios",
                backup_name,
                v["changes"].as_array().map_or(0, Vec::len)
            ),
        );
        app.snapshot.write().unwrap().weeks_at = None;
        reread_later(&app, None, false);
    }
    Ok(Json(v))
}
