use super::*;
use std::collections::BTreeMap;

#[derive(Deserialize)]
pub(super) struct WeekEdit {
    days: BTreeMap<u8, Vec<String>>,
}

pub(super) async fn save_week(
    State(app): State<AppState>,
    Path(id): Path<u16>,
    Query(q): Query<TimerQuery>,
    Json(input): Json<WeekEdit>,
) -> ApiResult {
    guard_write(&app)?;
    check_room(&app, id)?;
    let t = timer_type(id, &q);
    if input.days.is_empty()
        || input.days.keys().any(|d| *d > 6)
        || q.kind.is_some_and(|kind| kind != t)
    {
        return Err(bad("Programa o día incorrecto"));
    }
    let modes = device::timer_modes(id);
    let writes = input
        .days
        .into_iter()
        .map(|(d, slots)| device::bitfield(&slots, modes).map(|bits| (d, bits)))
        .collect::<anyhow::Result<Vec<_>>>()
        .map_err(|e| bad(e.to_string()))?;
    let result = command(&app, move |a| {
        let mut saved = vec![];
        let mut week = None;
        let mut error = None;
        for (day, bits) in writes {
            match a.write_day(id, t, day, bits) {
                Ok(reply) => {
                    week = Some(week_json(id, &reply));
                    saved.push(day);
                }
                Err(e) => {
                    error = Some(format!("{} · {e}", crate::app::DAYS[day as usize]));
                    break;
                }
            }
        }
        let names = saved
            .iter()
            .map(|&d| crate::app::DAYS[d as usize])
            .collect::<Vec<_>>()
            .join(", ");
        a.log(
            "web",
            (id != SYSTEM_ROOM).then_some(id),
            format!(
                "Horario{} · Días confirmados {}. {}",
                timer_kind(id, t),
                names,
                error.as_deref().unwrap_or_default()
            ),
        );
        Ok(json!({"saved":saved,"week":week,"failure":error}))
    })
    .await?;
    reread_later(&app, None, true);
    Ok(Json(result))
}
