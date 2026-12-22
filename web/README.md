# Web UI

React + TypeScript + Vite front end of the caleon server. The Rust binary embeds `dist/`, so a
release build needs `pnpm build` first (`build.rs` writes a placeholder page when `dist/` is
missing, so `cargo build` still works).

```sh
pnpm install
pnpm dev                 # proxies /api and /icons to http://127.0.0.1:8088
CALEON_API=http://127.0.0.1:8089 pnpm dev   # another server
VITE_MOCK=1 pnpm dev     # no server, no thermostat: fixtures from src/mocks
pnpm lint
pnpm build
```

TypeScript types for the API come from the Rust structs. `cargo test export_types` writes
`src/api/generated/`. See the [main README](../README.md) for the server and the API.

## Read-only comfort demo

Keep the snapshot in a private directory outside the repository. Save the responses to
`GET /api/state`, `GET /api/history?hours=720&activity=true` and `GET /api/metrics?hours=720`
as `state.json`, `history.json` and `metrics.json` in that directory. Optionally save the response
to `GET /api/weather/history?hours=720` as `weather.json` for outdoor comparisons. The report
only includes the mean of three hourly observations per window. It omits station coordinates.
Use the same time zone
as the thermostat. From this directory, with Node 22.18 or later, run

```sh
TZ=Europe/Madrid node --experimental-strip-types demo-snapshot.mjs /path/to/snapshot "Home"
```

Open [the local comparison](http://127.0.0.1:5177/). The server binds to loopback and
serves the compiled view and its report. The report includes room names, schedules and
half-hour summaries. It has no connection to the thermostat. Stop it with Ctrl+C.
