import { fixture } from '../test/fixture.ts'

declare global {
  interface Window {
    setup: typeof fixture
    peer: Awaited<ReturnType<typeof fixture>>
  }
}
window.setup = fixture
