//! HTTP API and the embedded web UI.

use crate::app::{now, parse_number, App};
use axum::extract::{Path, Query, State};
use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post, put};
use axum::{Json, Router};
use caleon::device::{self, RoomChange, ROOM_MODES, SYSTEM_ROOM};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;

mod backups;
mod prometheus;
mod rooms;
use prometheus::prometheus;
use rooms::{room_change, room_modes};
mod week;
use backups::*;
type AppState = Arc<App>;

pub struct ApiError(StatusCode, String);

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (self.0, Json(json!({"error": self.1}))).into_response()
    }
}

impl From<anyhow::Error> for ApiError {
    fn from(e: anyhow::Error) -> Self {
        ApiError(StatusCode::BAD_GATEWAY, e.to_string())
    }
}

/// Weather errors: a provider failure is a bad gateway, a storage failure is ours, anything else
/// is a message about the request.
fn weather_error(e: anyhow::Error) -> ApiError {
    let status = if e.is::<crate::weather::ProviderError>() {
        StatusCode::BAD_GATEWAY
    } else if e.is::<rusqlite::Error>()
        || e.is::<std::io::Error>()
        || e.is::<tokio::task::JoinError>()
    {
        StatusCode::INTERNAL_SERVER_ERROR
    } else {
        StatusCode::BAD_REQUEST
    };
    ApiError(status, e.to_string())
}

fn guard_write(app: &App) -> Result<(), ApiError> {
    if app.read_only {
        Err(ApiError(
            StatusCode::FORBIDDEN,
            "Modo solo lectura: este servidor no puede cambiar el termostato".into(),
        ))
    } else {
        Ok(())
    }
}

fn mode_label(m: &str) -> &str {
    match m {
        "off" => "Apagado",
        "regular" => "Normal",
        "eco" => "Eco",
        "turbo" => "Confort",
        other => other,
    }
}

fn fmt_temp(v: f64) -> String {
    format!("{v:.1} °C").replace('.', ",")
}

fn timer_kind(id: u16, t: u8) -> &'static str {
    if id == SYSTEM_ROOM {
        " (agua caliente)"
    } else if t == 1 {
        " (refrigeración)"
    } else {
        ""
    }
}

/// Menu actions that only move between screens (allowed in read-only mode).
fn is_navigation(action: &str) -> bool {
    action.is_empty()
        || action.starts_with("goto:")
        || matches!(action, "back" | "forward" | "exit" | "status")
}

fn bad(msg: impl Into<String>) -> ApiError {
    ApiError(StatusCode::BAD_REQUEST, msg.into())
}

type ApiResult = Result<Json<Value>, ApiError>;

/// Bumped by every write, so a newer write takes over the rereads of the previous one.
static REREAD_GEN: AtomicU64 = AtomicU64::new(0);

/// After a change, reread everything a few more times in the background, because valves, pump and
/// the other rooms react seconds later. Writes in a row (a week of schedule, several taps on +)
/// share one series of rereads. The poller keeps its own one-minute rhythm.
/// With `room`, only that room is reread (four calls instead of ten), right away and ten seconds
/// later, when the valves have reacted. Without it, everything is reread at 5 and 15 s.
pub(crate) fn reread_later(app: &AppState, room: Option<u16>, now: bool) {
    let gen = REREAD_GEN.fetch_add(1, Ordering::SeqCst) + 1;
    let app = app.clone();
    tokio::spawn(async move {
        let waits: &[u64] = if room.is_some() {
            &[0, 10]
        } else if now {
            &[0, 15]
        } else {
            &[5, 15]
        };
        for secs in waits {
            tokio::time::sleep(std::time::Duration::from_secs(*secs)).await;
            if REREAD_GEN.load(Ordering::SeqCst) != gen {
                return;
            }
            let r = app
                .run_device(move |a| match room {
                    Some(id) => a.refresh_room(id),
                    None => a.refresh(false),
                })
                .await;
            if let Ok(Err(e)) = r {
                tracing::debug!("reread after change: {e}");
            }
        }
    });
}

/// File and database work can run while a thermostat command owns the queue.
async fn blocking<T: Send + 'static>(
    app: &AppState,
    f: impl FnOnce(&App) -> anyhow::Result<T> + Send + 'static,
) -> Result<T, ApiError> {
    let app = app.clone();
    tokio::task::spawn_blocking(move || f(&app))
        .await
        .map_err(|e| ApiError(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .map_err(Into::into)
}

async fn command<T: Send + 'static>(
    app: &AppState,
    f: impl FnOnce(&App) -> anyhow::Result<T> + Send + 'static,
) -> Result<T, ApiError> {
    app.run_device(f)
        .await
        .map_err(|e| ApiError(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .map_err(Into::into)
}

pub fn router(app: AppState) -> Router {
    let api = Router::new()
        .route("/icons/:name", get(icon))
        .route("/metrics", get(prometheus))
        .route("/api/state", get(state))
        .route("/api/refresh", post(refresh))
        .route("/api/history", get(history))
        .route("/api/metrics", get(metrics))
        .route("/api/log", get(message_log))
        .route("/api/events", get(events))
        .route("/api/rooms/:id", post(room_change))
        .route("/api/rooms/:id/modes", post(room_modes))
        .route("/api/rooms/:id/timer", get(timer_get).put(week::save_week))
        .route("/api/rooms/:id/timer/:day", put(timer_put))
        .route("/api/rooms/:id/timer/:day/copy", post(timer_copy))
        .route("/api/menu/action", post(menu_action))
        .route("/api/menu/detail", get(menu_detail))
        .route("/api/menu/set", post(menu_set))
        .route("/api/menu/open", post(menu_open))
        .route("/api/menu/values", get(menu_values))
        .route("/api/settings", get(settings_get).post(settings_set))
        .route("/api/weather", get(weather_get).post(weather_set))
        .route("/api/weather/locations", get(weather_locations))
        .route("/api/weather/stations", post(weather_stations))
        .route("/api/weather/history", get(weather_history))
        .route("/api/weather/forecast", get(weather_forecast))
        .route("/api/weather/recover", post(weather_recover))
        .route("/api/backups", get(backups_list).post(backup_create))
        .route("/api/backups/:name", get(backup_get).delete(backup_delete))
        .route("/api/backups/:name/restore", post(backup_restore));
    let router = if app.web {
        api.route("/", get(index)).fallback(get(static_file))
    } else {
        api.fallback(get(no_web))
    };
    router.with_state(app)
}

async fn no_web() -> Response {
    (
        StatusCode::NOT_FOUND,
        "web UI disabled (WEB=0); the API is under /api and Prometheus metrics under /metrics",
    )
        .into_response()
}

async fn index() -> impl IntoResponse {
    spa_index()
}

#[derive(rust_embed::RustEmbed)]
#[folder = "$CARGO_MANIFEST_DIR/../../web/dist"]
struct WebDist;

#[derive(rust_embed::RustEmbed)]
#[folder = "$CARGO_MANIFEST_DIR/../../static/icons"]
struct Icons;

fn spa_index() -> Response {
    match WebDist::get("index.html") {
        Some(file) => (
            [
                (header::CACHE_CONTROL, "no-cache"),
                (header::CONTENT_TYPE, "text/html; charset=utf-8"),
            ],
            file.data.into_owned(),
        )
            .into_response(),
        None => (
            StatusCode::SERVICE_UNAVAILABLE,
            "Web UI not built: run pnpm build in web/",
        )
            .into_response(),
    }
}

fn asset_mime(path: &str) -> &'static str {
    if path.ends_with(".html") {
        "text/html; charset=utf-8"
    } else if path.ends_with(".js") {
        "application/javascript"
    } else if path.ends_with(".css") {
        "text/css"
    } else if path.ends_with(".svg") {
        "image/svg+xml"
    } else if path.ends_with(".webmanifest") {
        "application/manifest+json"
    } else if path.ends_with(".png") {
        "image/png"
    } else if path.ends_with(".woff2") {
        "font/woff2"
    } else {
        "application/octet-stream"
    }
}

/// Files of the built web app (`/assets/index-*.js`, `/favicon.svg`...). Anything else that is
/// not an API path gets the app's index, so a bookmarked page still loads.
async fn static_file(uri: axum::http::Uri) -> Response {
    let key = uri.path().trim_start_matches('/');
    match WebDist::get(key) {
        Some(file) => (
            [
                (header::CONTENT_TYPE, asset_mime(key)),
                (
                    header::CACHE_CONTROL,
                    if key.starts_with("assets/") {
                        "public, max-age=31536000, immutable"
                    } else {
                        "no-cache"
                    },
                ),
            ],
            file.data.into_owned(),
        )
            .into_response(),
        None if key.starts_with("api/") || key.starts_with("assets/") => {
            StatusCode::NOT_FOUND.into_response()
        }
        None => spa_index(),
    }
}

/// The app's SVG icons style themselves through classes; give them colours here.
async fn icon(Path(name): Path<String>, Query(q): Query<HashMap<String, String>>) -> Response {
    let Some(file) = Icons::get(&name) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let svg = String::from_utf8_lossy(&file.data);
    // ?mask=1 keeps only the artwork, for CSS masks coloured by the page theme
    let style = if q.contains_key("mask") {
        "<style>.icon-background{fill:none}.icon-foreground{fill:#000}</style>"
    } else {
        "<style>.icon-background{fill:#f2612a}.icon-foreground{fill:#fff}</style>"
    };
    let svg = match svg
        .find("<svg")
        .and_then(|i| svg[i..].find('>').map(|j| i + j + 1))
    {
        Some(at) => format!("{}{style}{}", &svg[..at], &svg[at..]),
        None => svg.into_owned(),
    };
    (
        [
            (header::CONTENT_TYPE, "image/svg+xml"),
            (header::CACHE_CONTROL, "max-age=86400"),
        ],
        svg,
    )
        .into_response()
}

async fn state(State(app): State<AppState>) -> Json<Value> {
    let (calls, last_minute) = app.device.calls();
    let mut v = serde_json::to_value(&*app.snapshot.read().unwrap()).unwrap();
    v["device_calls"] = json!({"total": calls, "last_minute": last_minute});
    v["crawling"] = json!(app.crawling.load(Ordering::SeqCst));
    v["crawl_done"] = json!(app.crawl_done.load(Ordering::SeqCst));
    v["crawl_expected"] = json!(app.crawl_expected.load(Ordering::SeqCst));
    v["history_since"] = json!(app.store.history_since());
    v["backup_hours"] = json!(app.backup_hours);
    v["read_only"] = json!(app.read_only);
    v["mode_temps"] = app.store.mode_temps();
    Json(v)
}

async fn refresh(State(app): State<AppState>) -> ApiResult {
    command(&app, |a| a.refresh(true)).await?;
    Ok(state(State(app)).await)
}

#[derive(Deserialize)]
struct HoursQuery {
    hours: Option<f64>,
    points: Option<u32>,
    #[serde(default)]
    activity: bool,
}

impl HoursQuery {
    fn span(&self) -> Result<i64, ApiError> {
        let hours = self.hours.unwrap_or(24.0);
        if !hours.is_finite() || !(0.0..=8784.0).contains(&hours) || hours == 0.0 {
            return Err(bad("Periodo fuera de rango"));
        }
        Ok((hours * 3600.0).ceil() as i64)
    }
}

async fn history(State(app): State<AppState>, Query(q): Query<HoursQuery>) -> ApiResult {
    let since = now() - q.span()?;
    Ok(Json(
        blocking(&app, move |a| {
            let bucket = q.points.map_or(1, |p| {
                ((now() - since) / i64::from(p.clamp(60, 5000))).max(1)
            });
            a.store.history(since, bucket, q.activity)
        })
        .await?,
    ))
}

async fn metrics(State(app): State<AppState>, Query(q): Query<HoursQuery>) -> ApiResult {
    let since = now() - q.span()?;
    Ok(Json(
        blocking(&app, move |a| a.store.metric_history(since, 600)).await?,
    ))
}

/// What the server did, newest first: changes sent to the thermostat, backups, outages.
async fn events(
    State(app): State<AppState>,
    Query(q): Query<HashMap<String, String>>,
) -> ApiResult {
    let limit = q
        .get("limit")
        .and_then(|l| l.parse().ok())
        .unwrap_or(300usize)
        .min(2000);
    Ok(Json(json!(
        blocking(&app, move |a| a.store.events(limit)).await?
    )))
}

async fn message_log(State(app): State<AppState>) -> ApiResult {
    Ok(Json(command(&app, |a| a.device.message_log()).await?))
}

fn check_room(app: &App, id: u16) -> Result<(), ApiError> {
    if app.controls(id) {
        Ok(())
    } else {
        Err(ApiError(StatusCode::NOT_FOUND, format!("no room {id}")))
    }
}

#[derive(Deserialize)]
struct TimerQuery {
    #[serde(rename = "type")]
    kind: Option<u8>,
}

fn timer_type(id: u16, q: &TimerQuery) -> u8 {
    if id == SYSTEM_ROOM {
        2
    } else {
        q.kind.unwrap_or(0).min(1)
    }
}

fn week_json(id: u16, values: &[u32]) -> Value {
    let modes = device::timer_modes(id);
    json!({"modes": modes, "days": device::decode_week(values, modes)})
}

async fn timer_get(
    State(app): State<AppState>,
    Path(id): Path<u16>,
    Query(q): Query<TimerQuery>,
) -> ApiResult {
    check_room(&app, id)?;
    let t = timer_type(id, &q);
    let v = command(&app, move |a| a.device.room_timer(id, t, None)).await?;
    Ok(Json(week_json(id, &v)))
}

#[derive(Deserialize)]
struct DaySlots {
    slots: Vec<String>,
}

async fn timer_put(
    State(app): State<AppState>,
    Path((id, day)): Path<(u16, u8)>,
    Query(q): Query<TimerQuery>,
    Json(body): Json<DaySlots>,
) -> ApiResult {
    guard_write(&app)?;
    check_room(&app, id)?;
    if day > 6 {
        return Err(bad("day must be 0 (Monday) to 6"));
    }
    let bf =
        device::bitfield(&body.slots, device::timer_modes(id)).map_err(|e| bad(e.to_string()))?;
    let t = timer_type(id, &q);
    tracing::info!("room {id} timer type {t} day {day} set");
    let v = command(&app, move |a| a.write_day(id, t, day, bf)).await?;
    app.log(
        "web",
        (id != SYSTEM_ROOM).then_some(id),
        format!(
            "Horario del {} guardado{}",
            crate::app::DAYS[day as usize],
            timer_kind(id, t)
        ),
    );
    app.snapshot.write().unwrap().weeks_at = None;
    reread_later(&app, None, false);
    Ok(Json(week_json(id, &v)))
}

#[derive(Deserialize)]
struct CopyBody {
    mask: u8,
}

async fn timer_copy(
    State(app): State<AppState>,
    Path((id, day)): Path<(u16, u8)>,
    Query(q): Query<TimerQuery>,
    Json(body): Json<CopyBody>,
) -> ApiResult {
    guard_write(&app)?;
    check_room(&app, id)?;
    if day > 6 || body.mask == 0 || body.mask > 127 {
        return Err(bad("invalid day or mask"));
    }
    let t = timer_type(id, &q);
    tracing::info!(
        "room {id} timer type {t} copy day {day} to mask {:#09b}",
        body.mask
    );
    let v = command(&app, move |a| {
        a.device.room_timer_copy(id, t, day, body.mask)
    })
    .await?;
    let to: Vec<&str> = (0..7)
        .filter(|d| body.mask >> d & 1 == 1)
        .map(|d| crate::app::DAYS[d])
        .collect();
    app.log(
        "web",
        (id != SYSTEM_ROOM).then_some(id),
        format!(
            "Horario del {} copiado a {}{}",
            crate::app::DAYS[day as usize],
            to.join(", "),
            timer_kind(id, t)
        ),
    );
    app.snapshot.write().unwrap().weeks_at = None;
    reread_later(&app, None, false);
    Ok(Json(week_json(id, &v)))
}

#[derive(Deserialize)]
struct MenuActionBody {
    id: String,
    action: String,
}

/// Sends a menu action (navigation, +/-, selection, yes/no...) and returns the new screen.
async fn menu_action(State(app): State<AppState>, Json(b): Json<MenuActionBody>) -> ApiResult {
    if !is_navigation(&b.action) {
        guard_write(&app)?;
    }
    if app.crawling.load(Ordering::SeqCst) {
        return Err(ApiError(
            StatusCode::CONFLICT,
            "Se está leyendo la configuración del equipo, espera a que termine".into(),
        ));
    }
    tracing::info!("menu action {:?} on {:?}", b.action, b.id);
    let writes = !is_navigation(&b.action);
    let b_action = b.action.clone();
    let v = command(&app, move |a| {
        let ext = a.extended();
        let menu = a.device.menu_action(ext, &b.id, &b.action)?;
        let kind = menu["type"].as_str().unwrap_or("").to_string();
        let id = menu["id"].as_str().unwrap_or("").to_string();
        let detail = if kind.is_empty() {
            Value::Null
        } else {
            a.device.menu_detail(ext, &kind, &id)?
        };
        Ok(json!({"menu": menu, "detail": detail}))
    })
    .await?;
    if writes {
        app.log(
            "web",
            None,
            format!(
                "Experto: {} en «{}»",
                b_action,
                v["menu"]["title"].as_str().unwrap_or("?")
            ),
        );
        reread_later(&app, None, false);
    }
    Ok(Json(v))
}

async fn menu_detail(
    State(app): State<AppState>,
    Query(q): Query<HashMap<String, String>>,
) -> ApiResult {
    let id = q.get("id").cloned().ok_or_else(|| bad("missing id"))?;
    let kind = q.get("type").cloned().ok_or_else(|| bad("missing type"))?;
    Ok(Json(
        command(&app, move |a| {
            a.device.menu_detail(a.extended(), &kind, &id)
        })
        .await?,
    ))
}

async fn menu_set(State(app): State<AppState>, Json(b): Json<Value>) -> ApiResult {
    guard_write(&app)?;
    let id = b["id"]
        .as_str()
        .ok_or_else(|| bad("missing id"))?
        .to_string();
    let kind = b["type"]
        .as_str()
        .ok_or_else(|| bad("missing type"))?
        .to_string();
    tracing::info!("menu set {kind} {id}: {b}");
    let said = format!("Experto: {kind} guardado en {id}");
    let v = command(&app, move |a| a.device.menu_set(&kind, &id, &b)).await?;
    app.log("web", None, said);
    reread_later(&app, None, false);
    Ok(Json(v))
}

fn settings_json(app: &App) -> Value {
    let (settings, found) = &*app.conn.read().unwrap();
    json!({
        "transport": settings.transport,
        "host": settings.host,
        "email": settings.email,
        "active": app.device.transport().kind(),
        "available": crate::connection::available(),
        "device": found.id,
        "addr": found.addr.to_string(),
    })
}

async fn settings_get(State(app): State<AppState>) -> Json<Value> {
    Json(settings_json(&app))
}

#[derive(Deserialize)]
struct SettingsBody {
    transport: String,
    #[serde(default)]
    host: String,
    #[serde(default)]
    email: String,
}

/// Switches the connection mode: locates the device, checks the new transport answers and only
/// then replaces the current one and saves the settings.
async fn settings_set(State(app): State<AppState>, Json(b): Json<SettingsBody>) -> ApiResult {
    guard_write(&app)?;
    if app.crawling.load(Ordering::SeqCst) {
        return Err(ApiError(
            StatusCode::CONFLICT,
            "Hay una copia en curso, espera a que termine".into(),
        ));
    }
    let host = b.host.trim().to_string();
    tracing::info!(
        "settings: transport={} host={host:?} email={:?}",
        b.transport,
        b.email
    );
    command(&app, move |a| {
        let want = a.device.id.clone();
        let found = caleon::locate(&host, &want)?;
        let settings = crate::connection::Settings {
            transport: b.transport.clone(),
            host,
            email: b.email.trim().to_string(),
        };
        let t = crate::connection::build(&settings, &found, &a.schema, &a.data_dir)?;
        t.invoke("versions.json", &[], true)
            .map_err(|e| anyhow::anyhow!("el modo «{}» no respondió: {e}", b.transport))?;
        a.device.set_transport(t);
        settings.save(&a.data_dir)?;
        *a.conn.write().unwrap() = (settings, found);
        Ok(())
    })
    .await?;
    app.log(
        "web",
        None,
        format!("Modo de conexión: {}", app.device.transport().kind()),
    );
    Ok(Json(settings_json(&app)))
}

#[derive(Deserialize)]
struct MenuOpenBody {
    path: Vec<String>,
}

/// Opens the device menu at a path of entry titles (used to restore the screen after a reload).
async fn menu_open(State(app): State<AppState>, Json(b): Json<MenuOpenBody>) -> ApiResult {
    if app.crawling.load(Ordering::SeqCst) {
        return Err(ApiError(
            StatusCode::CONFLICT,
            "Se está leyendo la configuración del equipo, espera a que termine".into(),
        ));
    }
    let v = command(&app, move |a| {
        let ext = a.extended();
        let menu = a.renavigate(ext, &b.path)?;
        let kind = menu["type"].as_str().unwrap_or("").to_string();
        let id = menu["id"].as_str().unwrap_or("").to_string();
        let detail = if kind.is_empty() {
            Value::Null
        } else {
            a.device.menu_detail(ext, &kind, &id)?
        };
        Ok(json!({"menu": menu, "detail": detail}))
    })
    .await?;
    Ok(Json(v))
}

/// Value shown on each menu screen, from the latest backup: {"Ajustes › Zonas › Zona B › Día V/I": "21.0°C"}.
async fn menu_values(State(app): State<AppState>) -> ApiResult {
    Ok(Json(blocking(&app, |a| {
        let Some(name) = a.list_backups()?.first().and_then(|b| b["name"].as_str().map(String::from)) else {
            return Ok(json!({}));
        };
        let backup = a.read_backup(&name)?;
        let mut flat = Vec::new();
        crate::app::flatten_values(&backup["menu"], &mut flat);
        Ok(json!({"created": backup["created"], "values": flat.into_iter().map(|(k, v)| (k, Value::String(v))).collect::<serde_json::Map<String, Value>>()}))
    })
    .await?))
}

async fn weather_get(State(app): State<AppState>) -> Json<crate::weather::runtime::WeatherView> {
    Json(app.weather.view())
}

async fn weather_set(
    State(app): State<AppState>,
    Json(input): Json<crate::weather::runtime::WeatherUpdate>,
) -> ApiResult {
    let view = app.weather.save(&app, input).await.map_err(weather_error)?;
    Ok(Json(
        serde_json::to_value(view).map_err(anyhow::Error::from)?,
    ))
}

#[derive(Deserialize)]
struct WeatherLocationQuery {
    name: String,
}

async fn weather_locations(
    State(app): State<AppState>,
    Query(query): Query<WeatherLocationQuery>,
) -> ApiResult {
    let locations = crate::weather::open_meteo::OpenMeteo::new(app.weather.client.clone())
        .locations(&query.name)
        .await
        .map_err(anyhow::Error::from)?;
    Ok(Json(
        serde_json::to_value(locations).map_err(anyhow::Error::from)?,
    ))
}

#[derive(Deserialize)]
struct WeatherStationsQuery {
    location: crate::weather::Coordinates,
    aemet_api_key: Option<String>,
}

async fn weather_stations(
    State(app): State<AppState>,
    Json(query): Json<WeatherStationsQuery>,
) -> ApiResult {
    use crate::weather::WeatherProvider;
    query.location.validate().map_err(weather_error)?;
    let key = app
        .weather
        .configured_key(query.aemet_api_key)
        .map_err(weather_error)?;
    let stations = crate::weather::aemet::Aemet::new(app.weather.client.clone(), key)
        .stations(query.location)
        .await
        .map_err(anyhow::Error::from)?;
    Ok(Json(
        serde_json::to_value(stations).map_err(anyhow::Error::from)?,
    ))
}

async fn weather_forecast(State(app): State<AppState>) -> ApiResult {
    let settings = app.weather.view().settings;
    let Some(selection) = settings.selection.filter(|_| settings.enabled) else {
        return Ok(Json(json!([])));
    };
    let hours = crate::weather::open_meteo::OpenMeteo::new(app.weather.client.clone())
        .outlook(&selection)
        .await
        .map_err(anyhow::Error::from)?;
    Ok(Json(json!(hours)))
}

async fn weather_history(
    State(app): State<AppState>,
    Query(query): Query<HoursQuery>,
) -> ApiResult {
    let hours = query.hours.unwrap_or(24.0);
    if !hours.is_finite() || hours <= 0.0 || hours > 721.0 {
        return Err(bad("El periodo debe estar entre 0 y 721 horas"));
    }
    let range = crate::weather::TimeRange {
        start: (now() - (hours * 3600.0) as i64).max(0),
        end: now() + 1,
    };
    Ok(Json(
        blocking(&app, move |app| {
            Ok(serde_json::to_value(
                app.store.weather_history(range, true)?,
            )?)
        })
        .await?,
    ))
}

async fn weather_recover(State(app): State<AppState>) -> ApiResult {
    app.weather.request_recovery().map_err(weather_error)?;
    Ok(Json(json!({"started":true})))
}

#[cfg(test)]
mod tests;
