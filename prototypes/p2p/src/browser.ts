import { fixture } from '../test/fixture.ts'

declare global {
  interface Window {
    peer: Awaited<ReturnType<typeof fixture>>
  }
}
window.peer = await fixture()
