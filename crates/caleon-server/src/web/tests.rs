use super::*;
use crate::{
    app::{Room, Snapshot},
    connection::Settings,
    store::{RoomSample, Store},
    weather::runtime::WeatherRuntime,
};
use anyhow::{bail, Result};
use caleon::{schema::Arg, Device, Found, RoomState, Transport};
use std::sync::{Mutex, RwLock};

#[derive(Default)]
struct Simulator {
    mode: Mutex<String>,
    writes: Mutex<Vec<i64>>,
    fail_return: bool,
    fail_day: Option<i64>,
}

fn sample(mode: &str) -> RoomState {
    RoomState {
        mode: mode.into(),
        tset: "20.0".into(),
        vacation: String::new(),
        season: "heating".into(),
        name: "Sala".into(),
    }
}

impl Transport for Simulator {
    fn kind(&self) -> &'static str {
        "sim"
    }
    fn invoke(&self, q: &str, args: &[(&str, Arg)], _: bool) -> Result<Value> {
        let int = |key| {
            args.iter()
                .find_map(|(k, a)| match a {
                    Arg::Int(n) if *k == key => Some(*n),
                    _ => None,
                })
                .unwrap()
        };
        match q {
            "room_state.json" => {
                let mut mode = self.mode.lock().unwrap();
                for (key, arg) in args {
                    if let ("mode", Arg::Bytes(b)) = (*key, arg) {
                        let m = String::from_utf8_lossy(b)
                            .trim_end_matches('\0')
                            .to_string();
                        if self.fail_return && m == "regular" && *mode != m {
                            bail!("timeout");
                        }
                        if !m.is_empty() {
                            *mode = m;
                        }
                    }
                }
                Ok(json!(sample(&mode)))
            }
            "room_timer.json" => {
                let day = int("day");
                let mut words = [0; 21];
                if day >= 0 {
                    self.writes.lock().unwrap().push(day);
                    if self.fail_day == Some(day) {
                        bail!("timeout");
                    }
                    let i = day as usize * 3;
                    words[i..i + 3].copy_from_slice(&[int("bf0"), int("bf1"), int("bf2")]);
                }
                Ok(json!({"timer":words.map(|value|json!({"value":value}))}))
            }
            "synch_flags.json" => Ok(json!({"synch":[{"flags":0}]})),
            "room_list.json" => {
                Ok(json!({"rooms":[{"name":"Sala","type":"living","temperature":"21"}]}))
            }
            "information.json" | "information_2.json" => Ok(json!({"menu":[]})),
            _ => bail!("unexpected RPC {q}"),
        }
    }
}

struct Fixture(Arc<App>, Arc<Simulator>);
impl Drop for Fixture {
    fn drop(&mut self) {
        std::fs::remove_dir_all(&self.0.data_dir).unwrap();
    }
}
fn fixture(sim: Simulator) -> Fixture {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let dir = std::env::temp_dir().join(format!(
        "caleon-fixture-{}-{}",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    ));
    std::fs::create_dir(&dir).unwrap();
    let sim = Arc::new(sim);
    *sim.mode.lock().unwrap() = "regular".into();
    let room = Room {
        id: 0,
        name: "Sala".into(),
        kind: "living".into(),
        temperature: "21".into(),
        humidity: "50".into(),
        state: Some(sample("regular")),
        week: Some(vec![]),
        outputs: vec![],
    };
    Fixture(
        Arc::new(App {
            queue: Default::default(),
            device: Device::new("mock".into(), sim.clone()),
            store: Store::open(&dir.join("history.sqlite")).unwrap(),
            weather: WeatherRuntime::new(&dir, false).unwrap(),
            data_dir: dir,
            snapshot: RwLock::new(Snapshot {
                rooms: vec![room],
                weeks_at: Some(now()),
                ..Default::default()
            }),
            crawling: Default::default(),
            crawl_done: Default::default(),
            crawl_expected: Default::default(),
            backup_hours: 0,
            read_only: false,
            prometheus: false,
            web: false,
            schema: Arc::new(caleon::schema().unwrap()),
            conn: RwLock::new((
                Settings {
                    transport: "sim".into(),
                    host: String::new(),
                    email: String::new(),
                },
                Found {
                    id: "mock".into(),
                    addr: "127.0.0.1:5570".parse().unwrap(),
                },
            )),
        }),
        sim,
    )
}

#[tokio::test]
async fn cancelled_client_does_not_release_device() {
    let f = fixture(Default::default());
    let app = f.0.clone();
    let (ready, rx) = tokio::sync::oneshot::channel();
    let (finish, wait) = std::sync::mpsc::channel();
    let worker = tokio::spawn(async move {
        app.run_device(move |_| {
            ready.send(()).unwrap();
            wait.recv().unwrap()
        })
        .await
    });
    rx.await.unwrap();
    worker.abort();
    assert!(f.0.queue.try_lock().is_err());
    finish.send(()).unwrap();
    f.0.run_device(|_| ()).await.unwrap();
}

#[test]
fn failed_return_and_stuck_setpoint_are_reported() {
    let f = fixture(Simulator {
        fail_return: true,
        ..Default::default()
    });
    assert!(f
        .0
        .set_mode_temps(0, &[], true)
        .unwrap_err()
        .to_string()
        .contains("vuelta"));
    assert!(f.0.snapshot.read().unwrap().error.is_some());
    let f = fixture(Default::default());
    assert!(f
        .0
        .set_mode_temps(0, &[("eco".into(), 19.0)], false)
        .is_err());
    assert_eq!(*f.1.mode.lock().unwrap(), "regular");
    assert_eq!(f.0.device.calls().0, 4);
    for value in ["NaN", "inf", "55", "17.2"] {
        assert!(crate::mqtt::parse_command("c/room/0/set/temperature", value, "c").is_none());
    }
}

#[test]
fn restore_checks_every_change_before_writing() {
    let f = fixture(Default::default());
    let opts = || crate::app::RestoreOptions {
        names: true,
        temperatures: false,
        heating: true,
        cooling: false,
    };
    let mut b = json!({"format":"caleon-backup/1","device":"mock","rooms":[{"id":0,"name":"Nueva","mode_temps":{"eco":19}}]});
    let preview = f.0.restore(&b, false, opts(), None).unwrap();
    assert_eq!(preview["changes"].as_array().unwrap().len(), 1);
    assert!(f.0.restore(&b, true, opts(), Some(json!([]))).is_err());
    b["rooms"][0]["timers"] = json!({"heating":vec![vec!["off";48];8]});
    assert!(f.0.restore(&b, true, opts(), None).is_err());
    b["rooms"][0]["timers"] = json!({"heating":vec![vec!["off";47];7]});
    assert!(f.0.restore(&b, true, opts(), None).is_err());
    assert_eq!(f.0.device.calls().0, 0);
}

#[tokio::test]
async fn week_preflight_and_partial_confirmation() {
    let f = fixture(Simulator {
        fail_day: Some(1),
        ..Default::default()
    });
    let save = |days: Value| {
        week::save_week(
            State(f.0.clone()),
            Path(0),
            Query(TimerQuery { kind: Some(0) }),
            Json(serde_json::from_value(json!({"days":days})).unwrap()),
        )
    };
    let row = vec!["eco"; 48];
    assert!(save(json!({"0":row,"1":["bad"]})).await.is_err());
    assert!(f.1.writes.lock().unwrap().is_empty());
    let result = save(json!({"2":row,"0":row,"1":row})).await.ok().unwrap().0;
    assert_eq!(result["saved"], json!([0]));
    assert!(result["failure"].is_string());
    assert_eq!(*f.1.writes.lock().unwrap(), [0, 1]);
    assert!(f.0.snapshot.read().unwrap().weeks_at.is_none());
}

#[tokio::test]
async fn manual_refresh_respects_history_and_season() {
    let f = fixture(Default::default());
    let mut st = sample("regular");
    st.season = "cooling".into();
    f.0.apply_room_state(0, st);
    assert!(f.0.snapshot.read().unwrap().rooms[0].week.is_none());
    assert!(refresh(State(f.0.clone())).await.is_ok());
    assert_eq!(f.0.store.history_since(), None);
}

#[test]
fn latest_setpoint_survives_restart_and_old_samples() {
    let f = fixture(Default::default());
    let store = &f.0.store;
    store.set_mode_temp(0, "turbo", 18.).unwrap();
    let sample = |temp| RoomSample {
        room: 0,
        temperature: Some(21.),
        humidity: None,
        tset: Some(temp),
        mode: "turbo 01:10".into(),
    };
    let ts = now() + 60;
    store
        .record(ts, &[sample(19.)], &[(Some(true), Some("heating"))], &[])
        .unwrap();
    store.add_rooms(ts - 10, &[sample(17.)]).unwrap();
    let reopened = Store::open(&f.0.data_dir.join("history.sqlite")).unwrap();
    assert_eq!(reopened.mode_temps()["0"]["turbo"], 19.);
    assert_eq!(reopened.history(ts, 1, true).unwrap()["0"][0][5], true);
    assert_eq!(
        reopened.history(ts - 10, 3600, false).unwrap()["0"][0]
            .as_array()
            .unwrap()
            .len(),
        5
    );
}

#[test]
fn short_relay_pulse_survives_aggregation() {
    let f = fixture(Default::default());
    let key = "Salidas · Zona B";
    let ts = now() - 600;
    for (i, v) in [0., 1., 0., 0., 0.].into_iter().enumerate() {
        f.0.store
            .add_metrics(ts + i as i64 * 60, &[(key.into(), v), ("Sensor".into(), v)])
            .unwrap();
    }
    let rows = f.0.store.metric_history(ts, 1).unwrap();
    assert_eq!(rows[key][1], json!([ts + 60, 1.0]));
    assert_eq!(rows[key][2], json!([ts + 120, 0.0]));
}

#[test]
fn migration_keeps_newest_values_across_both_sources() {
    let f = fixture(Default::default());
    let path = f.0.data_dir.join("legacy.sqlite");
    let db = rusqlite::Connection::open(&path).unwrap();
    db.execute_batch("CREATE TABLE samples(ts INTEGER,room INTEGER,temperature REAL,humidity REAL,tset REAL,mode TEXT,PRIMARY KEY(ts,room));
        CREATE TABLE mode_setpoints(room INTEGER,mode TEXT,tset REAL,ts INTEGER,PRIMARY KEY(room,mode));
        INSERT INTO mode_setpoints VALUES(0,'eco',18,1),(0,'regular',22,4);
        INSERT INTO samples VALUES(2,0,20,50,19,'eco'),(3,0,21,50,20,'regular'),(4,0,21,50,24,'turbo 01:30'),(5,0,21,50,23,'turbo 00:45');").unwrap();
    drop(db);
    for _ in 0..2 {
        let store = Store::open(&path).unwrap();
        assert_eq!(
            store.mode_temps()["0"],
            json!({"regular":22.0,"eco":19.0,"turbo":23.0})
        );
        assert_eq!(store.history(0, 1, true).unwrap()["0"][0][5], Value::Null);
    }
}

#[test]
fn cached_index_opens_as_a_page() {
    assert_eq!(asset_mime("index.html"), "text/html; charset=utf-8");
}
