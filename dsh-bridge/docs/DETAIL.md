# Fleet bridge

Read-only agent-state endpoint so an external desktop pet can show what DSH is doing.

## What it exposes

| Route | Body |
|---|---|
| `GET /snapshot` | Full state as one JSON object: `rev`, `ts`, `counts`, `agents[]` |
| `GET /stream` | SSE; one `snapshot` event per change, throttled (`throttleMs`) |
| `GET /health` | `{ ok, rev, clients }` |

Each agent row carries `id`, `status` (`running` / `waiting` / `error` / `idle`), `waiting` (`approval` or `question`), `role` (`root` / `subagent`), `parentId`, `cwd`, and `activityAt`.

## Sources

- `api-session/added` — a session became visible or its Agent was created/disposed; carries `running`, `parentSessionId`, `cwd`.
- `api-session/status` — running on/off.
- `api-session/removed` — session left the live registry.
- `api-session/activity`, `api-session/error`.
- `approval/request` and `user-questions/request` — these are waterfalls, so the listener forwards with `next()` and only marks "waiting" while the promise is pending. Approvals are never intercepted.

## Limitations

- Only sessions in this Host process are visible. Another DSH instance on a different port is not.
- Subagent rows have no human-readable name; the client shows `role` and `parentId` instead.
- State is in memory: after a restart the table is rebuilt from whatever sessions are live.
- Nothing is persisted, no session content or titles are served (`showTitles` exists but defaults to off and is not used for titles yet).

## Configuration

`port` (default `17301`), `bind` (default `127.0.0.1`), `throttleMs` (default `200`), `maxAgents` (default `64`), `showTitles` (default `false`).
