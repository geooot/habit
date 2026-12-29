import { createSignal, onSettled, Show } from 'solid-js'
import encodeQR from 'qr'
import decodeQR from 'qr/decode.js'
import { pairingQR, readPairingQR } from '@habit/client'
import { Icon } from './Icon'

export function DeviceCode(props: { code: string }) {
  return (
    <>
      <p>On the owner device, open Settings and scan this QR code or enter the code below.</p>
      <img
        class="pairing-qr"
        alt="Habit pairing QR code"
        src={encodeQR(pairingQR(props.code), 'data-url', { ecc: 'medium', border: 4, scale: 8 })}
      />
      <code>{props.code}</code>
      <small>Connect both devices to the same Habit server. This code expires in two minutes.</small>
    </>
  )
}

export function PairingScanner(props: { close: () => void; found: (code: string) => void }) {
  let dialog!: HTMLDialogElement
  let video!: HTMLVideoElement
  const [hint, setHint] = createSignal('Allow camera access to scan a Habit device code.')
  const [failed, setFailed] = createSignal(false)
  onSettled(() => {
    dialog.showModal()
    let stream: MediaStream | undefined
    let timer: number | undefined
    let stopped = false
    const canvas = document.createElement('canvas')
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    function stop() {
      stopped = true
      clearTimeout(timer)
      stream?.getTracks().forEach((track) => track.stop())
      video.srcObject = null
    }
    function hidden() {
      if (document.hidden) {
        stop()
        dialog.close()
      }
    }
    function fail(message: string) {
      if (stopped) return
      stop()
      setFailed(true)
      setHint(message)
    }
    function scan() {
      if (stopped || !ctx) return
      const size = Math.min(video.videoWidth, video.videoHeight)
      if (size && video.readyState >= 2) {
        const side = Math.min(size, 640)
        if (canvas.width !== side || canvas.height !== side) canvas.width = canvas.height = side
        // Match the square preview and discard the frame after decoding.
        ctx.drawImage(
          video,
          (video.videoWidth - size) / 2,
          (video.videoHeight - size) / 2,
          size,
          size,
          0,
          0,
          side,
          side,
        )
        let found: string | undefined
        try {
          found = decodeQR(ctx.getImageData(0, 0, side, side))
        } catch {
          /* No readable symbol in this frame. */
        }
        if (found !== undefined) {
          const code = readPairingQR(found)
          if (code) {
            stop()
            dialog.close()
            props.found(code)
            return
          }
          setHint('Use the QR code shown by Habit on the other device.')
        }
      }
      timer = window.setTimeout(scan, 160)
    }
    async function start() {
      if (!navigator.mediaDevices?.getUserMedia || !ctx)
        return fail('Camera scanning is unavailable here. Enter the device code instead.')
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { facingMode: { ideal: 'environment' } },
        })
        if (stopped) return stop()
        stream
          .getVideoTracks()[0]
          ?.addEventListener('ended', () => fail('The camera stopped. Try again or enter the code.'))
        video.srcObject = stream
        await video.play()
        if (stopped) return
        setHint('Center the QR code from the other device in the frame.')
        scan()
      } catch (error) {
        fail(
          error instanceof DOMException && error.name === 'NotAllowedError'
            ? 'Camera access is off. Allow camera access in site settings or enter the code.'
            : 'Could not open the camera. Enter the device code instead.',
        )
      }
    }
    document.addEventListener('visibilitychange', hidden)
    dialog.addEventListener('close', stop)
    void start()
    return () => {
      document.removeEventListener('visibilitychange', hidden)
      dialog.removeEventListener('close', stop)
      stop()
    }
  })
  return (
    <dialog
      aria-labelledby="scan-heading"
      ref={(el) => {
        dialog = el
      }}
      onClose={props.close}
      onClick={(e) => {
        if (e.target === dialog) dialog.close()
      }}
    >
      <div class="panel scanner-panel">
        <div class="handle" />
        <div class="split">
          <h2 id="scan-heading">Scan QR code</h2>
          <button type="button" class="link" aria-label="Close scanner" onClick={() => dialog.close()}>
            <Icon name="close" />
          </button>
        </div>
        <video
          ref={(el) => {
            video = el
          }}
          muted
          playsinline
          hidden={failed()}
          aria-label="Camera preview"
        />
        <p role="status">{hint()}</p>
        <Show when={!failed()}>
          <small>Camera images stay on this device.</small>
        </Show>
        <button type="button" class="ghost wide" onClick={() => dialog.close()}>
          Enter code manually
        </button>
      </div>
    </dialog>
  )
}
