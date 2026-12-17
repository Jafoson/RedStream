# RedStream UI overhaul — implementation notes

The mockups (`mockups/tv.html`, `mockups/pc.html`, `mockups/phone.html`) are the
design source of truth. Implement them in the real app (`webapp/src`), keeping
behaviour and data flow intact — this is a visual/interaction overhaul, not a
rewrite of the API layer.

## Foundation already in place (do NOT change these files)

`main.tsx`, `styles/theme.css`, `styles/global.css`, `styles/useFormFactor.ts`,
`components/layout/Shell.tsx`, `components/layout/Sidebar.tsx`,
`components/layout/Sidebar.css` are done. Build on them:

- `html[data-form='tv' | 'pc' | 'phone']` is set before first paint. Use it in CSS
  for form-scoped rules; `useFormFactor()` (`src/styles/useFormFactor.ts`) returns
  the value in JS when you need to branch.
- Focus ring: every `.is-foc` element should use `box-shadow: var(--focus-shadow)`
  and `transform: scale(var(--focus-scale))` (5px accent + halo + glow). On accent
  surfaces add a `0 0 0 3px #fff` inner ring first. Never signal focus by colour
  alone — keep/add an icon, label or badge.
- Tokens: `--tv-safe-x/--tv-safe-y`, `--tv-btn-h/--tv-chip-h/--tv-row-h`,
  `--tv-body/--tv-min`, `--sidebar-w/--sidebar-collapsed`, `--card-w`,
  `--gutter-x`, `--radius/-lg/-sm`, `--accent/-2`, `--panel/-2/-3`, `--line/-2`,
  `--text`, `--muted/-2`. Do not invent new colours — brand stays `#d9824b`.
- `global.css` already scales `.btn`, `.filter`, `.text-input`, `.text-*`,
  `.section-title` per form factor. Reuse those classes.
- Shell: TV = icon rail that expands as an overlay on focus; PC = persistent
  232px sidebar; phone = `mobile/` app (Shell isn't used).

## Rules

- Keep TypeScript strict-clean and run **`npm run build`** and **`npm run lint`**
  in `webapp/` before you report — both must pass.
- Only touch the files assigned to your task (plus their own `*.css`). If you need
  a shared helper, add it inside your own folder.
- Use real German copy and the app's real data. No lorem ipsum, no new npm deps.
- Preserve accessibility: keyboard/D-pad reachability on TV/PC, ≥44px touch
  targets on phone, `aria-label`s, focus visible.
- Match the mockups' *intent*; exact pixel values are guidance, not law.

## Screens per mockup

See each mockup's "Was ist neu / optimiert" list at the top and the labelled
frames. TV: 10-foot sizing, horizontal episode rows, catalog tabs + pager,
on-screen search keyboard, calm player with labelled controls, strong states.
PC: dense multi-column layouts, hover states, keyboard shortcuts, mouse player.
Phone: bottom tabs + mini-player, sticky CTA, bottom sheets, safe areas.
