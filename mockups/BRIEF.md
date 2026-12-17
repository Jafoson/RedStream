# RedStream UI mockup brief

Goal: **optimize the complete web UI for three form factors — TV, PC, phone** — and
deliver *static HTML mockups* for review. No app code is changed in this step.

RedStream is a self-hosted streaming app (anime / series / movies, German UI copy,
`serien.jasonmund.de`). Today one "TV-first" React layout serves TV *and* desktop,
and a separate phone layout (`webapp/src/mobile/`) mimics the native apps. The
point of these mockups is to give each form factor its own optimized layout while
keeping one brand.

## Read first (real source of truth)

- `webapp/src/styles/theme.css` — colors, radii, typography, layout tokens.
- `webapp/src/pages/*.tsx` — Home/Grid/Search/Detail/Player/Watchlist/Settings/
  Profile/DownloadPlay/Admin.
- `webapp/src/components/**` — Shell/sidebar, poster rails, player controls, focus ring.
- `webapp/src/mobile/**` — phone layout (bottom tabs, touch player, cast).
- `webapp/src/tv/FocusEngine.tsx` — D-pad focus model.
- `CLAUDE.md` → "Web UI" section — full screen inventory + behavior.

## Deliverable

One self-contained HTML file per form factor (inline CSS, no build step, no external
assets except optional Google Fonts):

- `mockups/tv.html`
- `mockups/pc.html`
- `mockups/phone.html`

Each file is a single scrollable **design board**: every screen drawn as a labeled
device frame, using the app's real color/typography tokens and real German copy.
Keep it self-contained and reasonably sized (< 500 KB).

## Screens to show (adapt per form factor)

1. **Start / Home** — hero/backdrop + rails (Weiterschauen, Beliebt, Neu, Meine Liste).
2. **Katalog / Grid** — Serien · Anime · Filme tabs, filters, paginated poster grid.
3. **Suche** — search field, recent searches, live results.
4. **Serie (Detail)** — backdrop, meta (Jahr, FSK, Genres), seasons/episodes,
   language override, watchlist, autosync.
5. **Player** — video area + custom controls (play/pause, seek/progress, volume,
   subtitles, language, next episode, skip intro/outro, fullscreen).
6. **Meine Liste / Watchlist**.
7. **Einstellungen** — Speicher / Anzeige / Wiedergabe / Verbindung / Verwaltung.
8. **Profilauswahl**.
9. **Zugriff bestätigen** (device approval / login-free access page).
10. **Cast** — target sheet + remote bar.
11. **Admin/Verwaltung** (TV + PC only) — Download-Queue + Bibliothek with storage stats.

## Per-form-factor optimization

- **TV (10-foot, 1920×1080):** large type, big focus targets, strong focus ring
  (accent border + glow + scale), horizontal rails, minimal chrome, safe-area padding,
  D-pad reachability, no hover-only affordances.
- **PC (desktop, ~1440×900):** denser layout, persistent left sidebar, hover states,
  multi-column detail, keyboard shortcuts hints, mouse-friendly controls, wider grids,
  useful information density.
- **Phone (390×844):** bottom tab bar (Start/Entdecken/Suche/Meine Liste/Mehr),
  thumb-reachable actions, ≥44px touch targets, full-width cards, sticky mini-player,
  native-app feel, safe-area insets.

## Rules

- Do **not** modify any file outside `mockups/`.
- Keep the existing brand (dark theme, accent color, poster-rail language) — this is an
  optimization, not a rebrand. If you propose a token change, show it as a variant.
- Real German UI text, real-looking poster titles/years (no lorem ipsum).
- Show empty/loading/error states where they matter (e.g. empty watchlist, loading player).
- Mark interactive affordances clearly (focus ring on TV, hover on PC, tap targets on phone).
- At the top of each board, add a short "Was ist neu / optimiert" note list.

When done, report: the file paths, and 3–6 bullet points of the most important
optimizations per form factor.
