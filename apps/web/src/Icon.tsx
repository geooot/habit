const paths = {
  homeScreen: 'M8 3h8a3 3 0 0 1 3 3v12a3 3 0 0 1-3 3H8a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3ZM9 11h6m-3-3v6m-1 4h2',
  lock: 'M7 10V7a5 5 0 0 1 10 0v3M6 10h12a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2Zm6 5v2',
  plus: 'M12 5v14M5 12h14',
  tick: 'M5 12l4 4L19 6',
  next: 'm9 6 6 6-6 6',
  external: 'M6 18 18 6M7 6h11v11',
  back: 'm15 6-6 6 6 6',
  down: 'm6 9 6 6 6-6',
  close: 'm6 6 12 12M6 18 18 6',
}
export function Icon(props: { name: keyof typeof paths; size?: number }) {
  return (
    <svg
      aria-hidden="true"
      width={props.size ?? 21}
      height={props.size ?? 21}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.85"
      stroke-linecap="round"
      stroke-linejoin="round"
    >
      <path d={paths[props.name]} />
    </svg>
  )
}

export function TabArt() {
  return (
    <svg width="0" height="0" aria-hidden="true" style={{ position: 'absolute' }}>
      <defs>
        <linearGradient id="fresh" x2=".3" y2="1">
          <stop stop-color="#9ff792" />
          <stop offset=".55" stop-color="#32b58a" />
          <stop offset="1" stop-color="#086365" />
        </linearGradient>
        <linearGradient id="water" x2=".45" y2="1">
          <stop stop-color="#d5fdff" />
          <stop offset=".5" stop-color="#52d5fe" />
          <stop offset="1" stop-color="#3377e6" />
        </linearGradient>
        <symbol id="obj-settings" viewBox="0 0 48 48">
          <g fill="url(#steel)">
            <path d="M20 2h8l1 6 4 2 5-3 5 6-4 5 1 3 6 2-1 8-6 1-2 4 2 5-7 4-4-5h-7l-4 5-7-4 2-6-3-3-6-1-1-8 6-2 1-4-4-4 5-6 5 3 4-2z" />
            <circle cx="24" cy="24" r="16" fill="url(#enamel)" />
            <circle cx="24" cy="24" r="12" fill="#596781" />
            <circle cx="24" cy="24" r="9" />
            <circle cx="24" cy="24" r="6" fill="#38394d" />
          </g>
        </symbol>
        <symbol id="obj-chat" viewBox="0 0 48 48">
          <path
            fill="url(#iris)"
            d="M24 5C11 5 3 12 3 23c0 6 3 11 9 14l-3 8 12-5h3c13 0 21-7 21-17S37 5 24 5Z"
          />
          <g fill="url(#enamel)">
            <circle cx="14" cy="23" r="3" />
            <circle cx="24" cy="23" r="3" />
            <circle cx="34" cy="23" r="3" />
          </g>
        </symbol>
        <symbol id="obj-progress" viewBox="0 0 48 48">
          <rect x="3" y="23" width="12" height="20" rx="3" fill="url(#fresh)" />
          <rect x="18" y="13" width="12" height="30" rx="3" fill="url(#water)" />
          <rect x="33" y="4" width="12" height="39" rx="3" fill="url(#iris)" />
          <path d="M6 26h6M21 16h6M36 7h6" stroke="#ffffffa0" stroke-width="2" stroke-linecap="round" />
        </symbol>
      </defs>
    </svg>
  )
}
