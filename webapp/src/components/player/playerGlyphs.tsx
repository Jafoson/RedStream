// Extra line icons the player needs (fullscreen, PiP, episode list, …) —
// kept next to the player because components/layout/icons.tsx is shared.
const PATHS: Record<string, string> = {
  fs: 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5',
  fsExit: 'M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5',
  pip: 'M3 6a1 1 0 0 1 1-1h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6Zm10 6h6v5h-6z',
  eps: 'M4 6h12M4 12h12M4 18h7M18 13v8l4-4-4-4Z',
  speed: 'M12 14l4-5M4.5 17.5a9 9 0 1 1 15 0',
}

export function Glyph({ name, w = 22 }: { name: keyof typeof PATHS; w?: number }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={w}
      height={w}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.9}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d={PATHS[name]} />
    </svg>
  )
}
