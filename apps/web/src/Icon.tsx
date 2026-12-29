const paths = {
  plus: 'M12 5v14M5 12h14',
  tick: 'M5 12l4 4L19 6',
  next: 'm9 6 6 6-6 6',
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
