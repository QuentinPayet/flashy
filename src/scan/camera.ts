// The live camera. Frames are copied into memory only; nothing is ever saved.

/** Camera controls Android offers that TypeScript's own list leaves out. */
interface Abilities {
  torch?: boolean
  focusMode?: string[]
  zoom?: { min: number; max: number }
}

export class Camera {
  #video: HTMLVideoElement
  #stream: MediaStream | null = null
  #starting: Promise<void> | null = null
  #zoom = 1

  constructor(video: HTMLVideoElement) {
    this.#video = video
  }

  /** Safe to call repeatedly; throws when the camera is refused or missing. */
  start(): Promise<void> {
    this.#starting ??= this.#open().catch((error) => {
      this.#starting = null
      throw error
    })
    return this.#starting
  }

  async #open(): Promise<void> {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        facingMode: { ideal: 'environment' },
        width: { ideal: 3840 },
        height: { ideal: 2160 },
      },
    })
    if (!this.#starting) return stream.getTracks().forEach((t) => t.stop()) // stopped while opening
    this.#stream = stream
    this.#zoom = 1
    if (this.#abilities.focusMode?.includes('continuous')) this.#set({ focusMode: 'continuous' })
    this.#video.srcObject = stream
    await this.#video.play().catch(() => {}) // interrupted by stop()
  }

  stop() {
    this.#stream?.getTracks().forEach((track) => track.stop())
    this.#video.srcObject = null
    this.#stream = null
    this.#starting = null
  }

  get #track() {
    return this.#stream?.getVideoTracks()[0]
  }

  get #abilities(): Abilities {
    return (this.#track?.getCapabilities?.() as Abilities | undefined) ?? {}
  }

  get hasLight() {
    return Boolean(this.#abilities.torch)
  }

  setLight(on: boolean) {
    this.#set({ torch: on })
  }

  zoomBy(factor: number) {
    const range = this.#abilities.zoom
    if (!range) return
    this.#zoom = Math.min(range.max, Math.max(range.min, this.#zoom * factor))
    this.#set({ zoom: this.#zoom })
  }

  #set(setting: { torch?: boolean; zoom?: number; focusMode?: string }) {
    this.#track
      ?.applyConstraints({ advanced: [setting as MediaTrackConstraintSet] })
      .catch(() => {})
  }

  /** Copies exactly what is on screen, at the camera's full sharpness. Null until there is a picture. */
  freeze(): HTMLCanvasElement | null {
    const { videoWidth: w, videoHeight: h, clientWidth, clientHeight } = this.#video
    if (!this.#stream || !w) return null
    const scale = Math.max(clientWidth / w, clientHeight / h)
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(clientWidth / scale)
    canvas.height = Math.round(clientHeight / scale)
    canvas
      .getContext('2d', { willReadFrequently: true })!
      .drawImage(this.#video, (canvas.width - w) / 2, (canvas.height - h) / 2)
    return canvas
  }
}
