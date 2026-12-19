# AniWorld-Downloader Web API

Base URL: `http://localhost:8080` (default)

## Authentication

Authentication is opt-in via environment variable:

```bash
ANIWORLD_WEB_AUTH=1      # Local username/password login
ANIWORLD_WEB_SSO=1       # OIDC / SSO login (implies auth)
ANIWORLD_WEB_FORCE_SSO=1 # SSO only, local login disabled
```

When auth is enabled every endpoint requires either a valid **Flask session** (browser) or a **Bearer token** (API clients, the TV web app). A subset of endpoints additionally requires the **admin** role (see table below).

### Bearer Token Flow

```
GET  /api/auth/check   → { auth_enabled, setup_needed }
POST /api/auth/setup   → { token, username, role }   (first-run only, creates admin)
POST /api/auth/login   → { token, username, role }
GET  /api/auth/me      → { id, username, role }
POST /api/auth/logout  → { ok: true }
```

Include the token on every subsequent request:

```
Authorization: Bearer <token>
```

All `/api/auth/*` endpoints are **public** (no auth required). All other `/api/*` endpoints require auth when `ANIWORLD_WEB_AUTH=1`.

---

## Auth Endpoints

### Check auth status
```
GET /api/auth/check
```
Always accessible (no auth required).

Response:
```json
{
  "auth_enabled": true,
  "setup_needed": false,
  "oidc_enabled": false,
  "oidc_display_name": "SSO",
  "force_sso": false
}
```
`setup_needed: true` means no admin account exists yet — call `/api/auth/setup` next. `oidc_enabled`/`oidc_display_name`/`force_sso` tell a client whether to show an SSO login button and whether to hide the local username/password form.

---

### Create first admin *(setup_needed only)*
```
POST /api/auth/setup
```
Returns 409 if an admin already exists.

Body:
```json
{ "username": "admin", "password": "yourpassword" }
```
Response:
```json
{ "token": "…", "username": "admin", "role": "admin" }
```

---

### Login
```
POST /api/auth/login
```
Body:
```json
{ "username": "admin", "password": "yourpassword" }
```
Response:
```json
{ "token": "…", "username": "admin", "role": "admin" }
```

---

### Get current user
```
GET /api/auth/me
```
Response:
```json
{ "id": 1, "username": "admin", "role": "admin" }
```

---

### Logout
```
POST /api/auth/logout
```
Revokes the Bearer token and clears the session. Returns `{ "ok": true }`.

---

## Pages

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/` | Main download UI |
| `GET` | `/library` | Local library browser |
| `GET` | `/settings` | Settings page *(admin only when auth enabled)* |
| `GET` | `/autosync` | Auto-sync job management page |

---

## Search & Metadata

### Search series
```
POST /api/search
```
Body:
```json
{
  "keyword": "highschool dxd",
  "site": "aniworld"
}
```
`site` accepts `"aniworld"` (default), `"sto"` or `"megakino"`.
Each result includes its `source`, a `kind` (`anime`, `series` or `movie`) and a
`year` string that may be empty. Use the URL to distinguish same-title results.

Response:
```json
{
  "results": [
    { "title": "Highschool DxD", "url": "https://aniworld.to/anime/stream/highschool-dxd", "source": "aniworld", "kind": "anime", "year": "" }
  ]
}
```

---

### Get series info
```
GET /api/series?url=<series_url>
```
Response:
```json
{
  "title": "Highschool DxD",
  "poster_url": "/api/proxy-image?url=...",
  "description": "...",
  "genres": ["Action", "Comedy"],
  "release_year": "2012"
}
```

---

### Get seasons
```
GET /api/seasons?url=<series_url>
```
Response:
```json
{
  "seasons": [
    { "url": "https://aniworld.to/anime/stream/highschool-dxd/staffel-1", "season_number": 1, "episode_count": 12, "are_movies": false }
  ]
}
```

---

### Get episodes
```
GET /api/episodes?url=<season_url>
```
Response:
```json
{
  "episodes": [
    {
      "url": "https://aniworld.to/anime/stream/highschool-dxd/staffel-1/episode-1",
      "episode_number": 1,
      "title_de": "Ich habe endlich eine Freundin!",
      "title_en": "I Got a Girlfriend!",
      "downloaded": false,
      "available_languages": ["German Dub", "English Sub", "German Sub"],
      "folder": null
    }
  ]
}
```
`folder` is the on-disk series folder name (only set when `downloaded` is true) — pass it as the `folder` param to `GET /api/stream` to resolve a playable URL for that episode.

---

### Get providers for an episode
```
GET /api/providers?url=<episode_url>
```
Response:
```json
{
  "providers": {
    "German Dub": ["VOE", "Vidmoly"],
    "English Sub": ["VOE"]
  }
}
```

---

### Random anime
```
GET /api/random
```
Only available for AniWorld (`site=sto` returns 400).

Response:
```json
{ "url": "https://aniworld.to/anime/stream/some-random-anime" }
```

---

## Browse (cached, 1 h TTL)

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/api/new-animes` | New anime from AniWorld |
| `GET` | `/api/popular-animes` | Popular anime from AniWorld |
| `GET` | `/api/new-series` | New series from s.to |
| `GET` | `/api/popular-series` | Popular series from s.to |

All four return:
```json
{
  "results": [
    { "title": "...", "url": "...", "poster_url": "/api/proxy-image?url=..." }
  ]
}
```

---

## Download Queue

### Enqueue episodes
```
POST /api/download
```
Body:
```json
{
  "title": "Highschool DxD",
  "series_url": "https://aniworld.to/anime/stream/highschool-dxd",
  "episodes": [
    "https://aniworld.to/anime/stream/highschool-dxd/staffel-1/episode-1"
  ],
  "language": "German Dub",
  "provider": "VOE",
  "custom_path_id": null
}
```
Response:
```json
{ "queue_id": 42 }
```

---

### Get queue state
```
GET /api/queue
```
Response:
```json
{
  "items": [
    { "id": 42, "title": "Highschool DxD", "status": "downloading", "progress": 67 }
  ],
  "ffmpeg_progress": {
    "percent": 67.3,
    "time": "00:08:12",
    "speed": "3.2x",
    "bandwidth": "1.4 MB/s",
    "active": true
  }
}
```

---

### Remove a queue item
```
DELETE /api/queue/<id>
```

---

### Cancel a running download
```
POST /api/queue/<id>/cancel
```

---

### Reorder queue
```
POST /api/queue/<id>/move
```
Body:
```json
{ "direction": "up" }
```
`direction` accepts `"up"` or `"down"`.

---

### Clear completed entries
```
DELETE /api/queue/completed
```

---

## Captcha (Playwright)

These endpoints are used by the web UI to let the user solve provider captchas in-browser.

### Get screenshot of captcha page
```
GET /api/captcha/<id>/screenshot
```
Returns a JPEG image (`image/jpeg`). Returns 404 if no active captcha session exists.

---

### Forward a click to the captcha browser
```
POST /api/captcha/<id>/click
```
Body:
```json
{ "x": 320, "y": 240 }
```

---

### Get captcha session status
```
GET /api/captcha/<id>/status
```
Response:
```json
{ "active": true, "done": false }
```

---

## Streaming

### Get the HLS stream URL for a downloaded episode
```
GET /api/stream?folder=<folder>&season=<int>&episode=<int>[&custom_path_id=<int>]
```

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `folder` | string | yes | Series folder name as it appears on disk, e.g. `Highschool DxD (2012) [imdbid-tt2230051]` |
| `season` | int | yes | Season number |
| `episode` | int | yes | Episode number |
| `custom_path_id` | int | no | ID of a custom download path |

Response:
```json
{
  "url": "http://localhost:8080/api/stream/files/Highschool DxD (2012) [imdbid-tt2230051]/Season 01/Highschool DxD S01E01.m3u8"
}
```

The returned URL can be opened directly in any HLS-capable player (VLC, mpv, Safari, hls.js, …).

---

### Serve an HLS file
```
GET /api/stream/files/<path>
```
Serves `.m3u8` playlists and `.ts` segments from the configured download directories. All other file types return 404.

Responses include:
- `Content-Type: application/vnd.apple.mpegurl` for `.m3u8`
- `Content-Type: video/mp2t` for `.ts`
- `Access-Control-Allow-Origin: *` (allows web-based players on any origin)
- `Cache-Control: no-cache`

Path traversal outside the configured download directories is blocked.

---

## Library

### List downloaded titles
```
GET /api/library
```
Scans the download directory (and all custom paths) for video files matching the `S##E###` naming pattern.

Response:
```json
{
  "lang_sep": false,
  "locations": [
    {
      "label": "Default",
      "custom_path_id": null,
      "lang_folders": null,
      "titles": [
        {
          "folder": "Highschool DxD (2012) [imdbid-tt2230051]",
          "seasons": {
            "1": [
              { "episode": 1, "file": "Highschool DxD S01E001.m3u8", "size": 4096, "is_video": true }
            ]
          },
          "total_episodes": 12,
          "total_size": 2147483648
        }
      ]
    }
  ]
}
```

---

### Delete from library *(admin only)*
```
POST /api/library/delete
```
Body:
```json
{
  "folder": "Highschool DxD (2012) [imdbid-tt2230051]",
  "season": 1,
  "episode": 1,
  "custom_path_id": null,
  "lang_folder": null
}
```
Omit `episode` to delete a whole season. Omit both `season` and `episode` to delete the entire series folder.

Response:
```json
{ "ok": true, "deleted": 4 }
```

---

### List downloaded folder names
```
GET /api/downloaded-folders
```
Returns a sorted list of series folder names found in the download directory.

Response:
```json
{ "folders": ["Attack on Titan (2013) [imdbid-tt2560140]", "Highschool DxD (2012) [imdbid-tt2230051]"] }
```

---

## Settings

### Read settings *(admin only)*
```
GET /api/settings
```
Response:
```json
{
  "download_path": "/home/user/Downloads",
  "lang_separation": "0",
  "disable_english_sub": "0",
  "sync_schedule": "0",
  "sync_language": "German Dub",
  "sync_provider": "VOE",
  "provider_fallback_order": ["VOE", "Vidmoly", "Vidoza"],
  "available_providers": ["VOE", "Vidmoly", "Vidoza"]
}
```

---

### Update settings *(admin only)*
```
PUT /api/settings
```
All fields are optional. Only the fields included in the body are updated.

Body:
```json
{
  "download_path": "/mnt/media/anime",
  "lang_separation": false,
  "disable_english_sub": false,
  "sync_schedule": "daily",
  "sync_language": "German Dub",
  "sync_provider": "VOE",
  "provider_fallback_order": ["Vidmoly", "VOE", "Vidoza"]
}
```

---

### Get public IP *(admin only)*
```
GET /api/settings/public-ip
```
Response:
```json
{ "ok": true, "ip": "93.184.216.34", "country": "US" }
```

---

### List custom download paths
```
GET /api/custom-paths
```
Response:
```json
{ "paths": [{ "id": 1, "name": "NAS", "path": "/mnt/nas/anime" }] }
```

---

### Add custom path *(admin only)*
```
POST /api/custom-paths
```
Body:
```json
{ "name": "NAS", "path": "/mnt/nas/anime" }
```
Response:
```json
{ "ok": true, "id": 1 }
```

---

### Delete custom path *(admin only)*
```
DELETE /api/custom-paths/<id>
```

---

## Auto-Sync

Auto-sync jobs download new episodes of a series automatically on a configurable schedule.

### List jobs
```
GET /api/autosync
```
Admins see all jobs. Regular users see only their own.

Response:
```json
{
  "jobs": [
    { "id": 1, "title": "Highschool DxD", "series_url": "...", "language": "German Dub", "provider": "VOE", "enabled": true, "added_by": "alice" }
  ]
}
```

---

### Create a job *(admin only)*
```
POST /api/autosync
```
Body:
```json
{
  "title": "Highschool DxD",
  "series_url": "https://aniworld.to/anime/stream/highschool-dxd",
  "language": "German Dub",
  "provider": "VOE",
  "custom_path_id": null
}
```
Returns 409 if a job for this series already exists.

---

### Update a job *(admin or owner)*
```
PUT /api/autosync/<id>
```
Body (all fields optional):
```json
{ "language": "English Sub", "provider": "Vidmoly", "enabled": false, "custom_path_id": 1 }
```

---

### Delete a job *(admin or owner)*
```
DELETE /api/autosync/<id>
```

---

### Trigger a job manually *(admin or owner)*
```
POST /api/autosync/<id>/sync
```
Starts the sync in a background thread immediately.

Response:
```json
{ "ok": true, "message": "Sync started" }
```
Returns 409 if a sync is already running for that job.

---

### Check if a sync job exists for a URL
```
GET /api/autosync/check?url=<series_url>
```
Returns job details only if you own it or are an admin.

Response:
```json
{ "exists": true, "job": { "id": 1, ... } }
```

---

## Web App Access & Admin Dashboard

Only registered while `ANIWORLD_ENABLE_WEBAPP=1` (default). Approvals happen
in the server terminal: `aniworld --web-requests` lists every request with its
ID, type (`webapp`/`admin`) and confirmation code, `--web-approve <id>`,
`--web-deny <id>` and `--web-revoke <id>` decide them.

### Request web app access *(public)*
```
POST /api/webapp/request-access
GET  /api/webapp/request-access/<device_id>
```
The POST returns `{ "device_id", "status": "pending", "code" }`; poll the GET
(which repeats the `code`) until `status` is `approved` (then it carries a
normal bearer `token`), `denied` or `revoked`. The browser shows the code so
the admin can match it to the row in `--web-requests`.

---

### Request admin dashboard access *(web app bearer token required)*
```
POST /api/webapp/admin-access
GET  /api/webapp/admin-access/<device_id>
```
Same flow, but the approval must be given for the request of type `admin` in
the terminal — it can't be approved from the dashboard. The first poll after
approval returns `{ "status": "approved", "token" }`; the token is handed out
only once (later polls say `"used"`) and stays valid until it is revoked
(`POST /api/admin/logout` or `aniworld --web-revoke <id>`).

---

### Admin API *(header `X-Admin-Token: <admin token>`)*

All `/api/admin/*` routes answer `401` without a live admin token (with
`--web-auth` they additionally need the normal bearer token).

| Method & path | Purpose |
|---|---|
| `GET /api/admin/session` | `{ id, approved_at, ip_address }` of the current admin session |
| `POST /api/admin/logout` | Revoke the current admin session |
| `GET /api/admin/access-requests` | `{ requests: [...], current_session_id }`, all types, newest first |
| `POST /api/admin/access-requests/<id>/approve` | Approve a pending `webapp` request (`403` for `admin` requests) |
| `POST /api/admin/access-requests/<id>/deny` | Deny a pending request |
| `POST /api/admin/access-requests/<id>/revoke` | Revoke an approved request |
| `POST /api/admin/access-requests/bulk` | Body `{ "ids": [..], "action": "approve" \| "deny" \| "revoke" }` → `{ done: [ids], failed: [{ id, error }] }`; each id is handled on its own |
| `GET /api/admin/profiles` | Profiles with `entries`, `completed`, `last_watched` |
| `GET /api/admin/history?profile_id=&series_url=&q=&sort=&limit=&offset=` | `{ entries: [...], total }` — watch progress rows; `sort` = `recent` (default) \| `oldest` \| `episode` \| `episode_desc` \| `title` |
| `GET /api/admin/history/series?profile_id=&q=&sort=&limit=&offset=` | `{ series: [...], total }` — grouped per profile + series with `episodes`, `completed`, highest (`latest_season/latest_episode`) and last watched (`last_season/last_episode`) episode; `sort` = `recent` \| `latest_episode` \| `title` \| `episodes` |
| `DELETE /api/admin/history/<entry_id>` | Forget one watched episode (the profile hasn't seen it anymore) |
| `DELETE /api/admin/history?profile_id=&series_url=` | Forget a whole series for one profile |

---

## Direct Streaming

Plays an episode that isn't downloaded straight from the hoster, relayed
through the backend (hosters require Referer/Origin/User-Agent headers and
send no CORS headers, so a browser can't fetch them itself). Nothing is
written to disk. Only registered while `ANIWORLD_ENABLE_WEBAPP=1`.

### Resolve a stream
```
POST /api/live/resolve
```
Body: `{ "episode_url", "language"?, "provider"? }` — uses the same provider
fallback order as a download. Returns
`{ "url": "/api/live/<sid>/playlist?u=…", "kind": "hls" | "file", "provider" }`
or `502` when no provider yields a stream (clients then fall back to
`POST /api/download`).

### Resolve as a job (browser verification)
```
POST   /api/live/resolve        {"episode_url", ..., "async": true}  → 202 { "job": id }
GET    /api/live/jobs/<id>      → { status: resolving|done|failed|cancelled, captcha, url?, kind?, provider?, error? }
DELETE /api/live/jobs/<id>      → give up (stops a waiting verification)
```
Some sites (S.to from a datacenter IP) only open the player after a
verification in a real browser that the viewer completes. While `captcha` is
true, show `GET /api/captcha/<id>/screenshot` and forward clicks/taps with
`POST /api/captcha/<id>/click {x, y}` (screenshot pixels) — the same viewer
the download queue uses. The web app does this in `CaptchaOverlay`.

### Relay
```
GET /api/live/<sid>/playlist?u=<b64url>   # HLS playlist, every URI rewritten to this proxy
GET /api/live/<sid>/media?u=<b64url>      # segment / key / MP4, Range supported
```
`<sid>` is a random, in-memory session (expires after 4 h unused) and is the
only credential these two routes need — a plain `<video src>` can't send an
Authorization header. A session only relays hosts that appeared in its own
playlists (`403` otherwise).

---

## Login-free playback URLs (Google Cast / AirPlay)

A Chromecast / Android TV or an Apple TV fetches the stream itself and can't send the `Authorization` header. The direct-stream relay (`/api/live/<sid>/…`) is already login-free (the session id is the credential); for downloaded episodes:

```
POST /api/share
```

Body `{ "path": "/api/stream/files/…/Show S01E001.m3u8" }` (the path from `GET /api/stream`) → `{ "url": "/api/share/<token>/Show%20S01E001.m3u8", "expires_in": 43200 }`. `GET /api/share/<token>/<file>` needs no login and serves only that episode's `.m3u8`/`.ts` files (Range supported) for 12 h. `/api/share/*` and `/api/live/*` send CORS headers (`Access-Control-Allow-Origin: *`, `Range` allowed), which the Cast receiver needs. Clients load the absolute URL on Google's Default Media Receiver (`application/x-mpegurl`, TS segments) or hand it to AirPlay.

## Cast ("Auf TV abspielen")

Lets the phone view of the web app remote-control a browser that runs the TV web app.
Only registered while `ANIWORLD_ENABLE_WEBAPP=1`; everything is in memory.

| Method & path | Side | Purpose |
|---|---|---|
| `POST /api/cast/heartbeat` | screen | Body `{ screen_id?, name, state }` (+ `X-Profile-ID`), every ~1.5 s. Registers the screen (unknown/missing `screen_id` → a new one is returned), stores its state (`status` idle/loading/playing/paused/buffering, episode fields, `position`, `duration`) and returns `{ screen_id, commands: [...] }` — each queued command exactly once. |
| `DELETE /api/cast/screens/<id>` | screen | Screen mode switched off |
| `GET /api/cast/screens` | controller | `{ screens: [{ id, name, kind, profile_id, profile_name, online, seconds_since_seen, state }] }` — screens with a heartbeat in the last 10 s (`kind: "browser"`), plus Chromecast / Android TV devices the server found itself (`kind: "chromecast"`, `id: "gc-…"`, `model`). Commands to a `gc-` id are executed by the server directly (it casts the episode, saves progress and moves on to the next episode by itself). |
| `POST /api/cast/screens/<id>/command` | controller | `{ type: "play", episode_url, series_url, series_title, season, episode_number, episode_title?, language?, provider?, absolute_episode_number? }` (plays under the sender's `X-Profile-ID`), `{ type: "seek", position \| delta }`, or `{ type: "pause" \| "resume" \| "toggle" \| "stop" }`. `404` if the screen is offline; commands expire after 30 s. |

---

## Statistics

### Sync statistics
```
GET /api/stats/sync
```
Response:
```json
{
  "total_synced": 48,
  "last_check": "2026-05-31 14:00:00",
  "schedule": "daily",
  "next_run_at": "2026-06-01 14:00:00"
}
```

---

### Queue statistics
```
GET /api/stats/queue
```
Response:
```json
{ "total": 120, "completed": 115, "failed": 2, "pending": 3 }
```

---

### General statistics
```
GET /api/stats/general
```
Response:
```json
{ "total_downloads": 120, "total_size_bytes": 53687091200 }
```

---

## Profiles

User profiles are scoped per-session. Include the active profile by setting the `X-Profile-ID` header (or it defaults to profile 1).

### List profiles
```
GET /api/profiles
```
Response:
```json
{ "profiles": [{ "id": 1, "name": "Jason", "avatar_color": "#E50914" }] }
```

---

### Create profile
```
POST /api/profiles
```
Body:
```json
{ "name": "Jason", "avatar_color": "#E50914" }
```
Response:
```json
{ "id": 1, "ok": true }
```

---

### Update profile
```
PUT /api/profiles/<id>
```
Body (all fields optional):
```json
{ "name": "Jason", "avatar_color": "#1DB954" }
```

---

### Delete profile
```
DELETE /api/profiles/<id>
```
Returns 400 if the profile cannot be deleted (e.g. last remaining profile).

---

## Watch Progress

Progress is scoped per profile via `X-Profile-ID` header.

### Save / update progress
```
POST /api/progress
```
Body:
```json
{
  "episode_url": "https://aniworld.to/anime/stream/…/episode-1",
  "series_title": "Highschool DxD",
  "series_url": "https://aniworld.to/anime/stream/highschool-dxd",
  "season": 1,
  "episode_number": 1,
  "episode_title": "I Got a Girlfriend!",
  "position_seconds": 423.5,
  "duration_seconds": 1452.0,
  "completed": false,
  "stream_file": "http://localhost:8080/api/stream/files/Highschool%20DxD/S01E001.m3u8"
}
```
`stream_file` is optional — used to attach a local preview thumbnail.

---

### List watch progress (Continue Watching)
```
GET /api/progress?limit=50&continue=0
```

| Parameter | Default | Description |
|-----------|---------|-------------|
| `limit` | 50 | Max results |
| `continue` | `0` | `1` = only return incomplete episodes (Continue Watching) |

Response:
```json
{
  "progress": [
    {
      "episode_url": "…",
      "series_title": "Highschool DxD",
      "series_url": "…",
      "season": 1,
      "episode_number": 1,
      "episode_title": "I Got a Girlfriend!",
      "position_seconds": 423.5,
      "duration_seconds": 1452.0,
      "completed": false,
      "updated_at": "2026-06-09 14:00:00",
      "poster_url": "/api/proxy-image?url=…",
      "preview_url": "/api/episode-preview/…"
    }
  ]
}
```

---

### Get progress for a single episode
```
GET /api/progress/<episode_url>
```
Response:
```json
{ "progress": { "position_seconds": 423.5, "duration_seconds": 1452.0, "completed": false, … } }
```
Returns `{ "progress": null }` if no record exists.

---

## Watchlist

Watchlist is scoped per profile via `X-Profile-ID` header.

### Get watchlist
```
GET /api/watchlist
```
Response:
```json
{ "items": [{ "title": "Highschool DxD", "url": "…", "poster_url": "/api/proxy-image?url=…" }] }
```

---

### Get enriched watchlist (with new-content flag)
```
GET /api/watchlist/enriched
```
Response:
```json
{
  "items": [
    {
      "title": "Highschool DxD",
      "url": "…",
      "poster_url": "/api/proxy-image?url=…",
      "last_watched_at": "2026-06-09 14:00:00",
      "new_content": false
    }
  ]
}
```
`new_content: true` means new episodes have been released since this series was last watched.

---

### Add to watchlist
```
POST /api/watchlist
```
Body:
```json
{ "series_url": "…", "series_title": "Highschool DxD", "poster_url": "/api/proxy-image?url=…" }
```

---

### Remove from watchlist
```
DELETE /api/watchlist
```
Body:
```json
{ "series_url": "…" }
```

---

### Check if in watchlist
```
GET /api/watchlist/check?url=<series_url>
```
Response:
```json
{ "in_list": true }
```

---

## Utilities

### Proxy an external image
```
GET /api/proxy-image?url=<image_url>
```
Proxies external poster images to avoid CORS issues in the browser. Cached for 1 hour.

---

## Error responses

All endpoints return errors in a consistent JSON envelope:

```json
{ "error": "description of the problem" }
```

Common HTTP status codes:

| Code | Meaning |
|------|---------|
| `400` | Missing or invalid parameters |
| `403` | Action not permitted (e.g. English Sub disabled, insufficient role) |
| `404` | Resource not found |
| `409` | Conflict (e.g. duplicate autosync job, sync already running) |
| `500` | Internal server error |
| `502` | Upstream request failed (proxy image, public IP lookup) |
