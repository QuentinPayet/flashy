/** The scanner's heavy work, kept off the main thread so that taps and
 *  scrolling stay smooth while a picture is being read. */

import * as ort from './vendor/ort.wasm.min.mjs'
import engineUrl from './vendor/ort-wasm-simd-threaded.mjs?url'
import characters from './characters.json'
import { Dictionary } from './dictionary'
import { loadFiles, unzip } from './files'
import { isSingle, joinColumns, layOut } from './layout'
import { Reader } from './reader'
import type { FromWorker, ReadLine, ToWorker } from './types'

/** Below this it is usually a pattern mistaken for writing. */
const LEAST_CONFIDENCE = 0.5

const say = (message: FromWorker) => postMessage(message)

let ready: Promise<{ reader: Reader; dictionary: Dictionary }>
/** The picture being read; reading stops when this changes. */
let current = 0

async function prepare() {
  const files = await loadFiles((progress) => say({ type: 'progress', progress }))
  ort.env.wasm.wasmPaths = { mjs: new URL(engineUrl, location.origin).href }
  ort.env.wasm.wasmBinary = await unzip(files.engine).arrayBuffer()
  // Several cores need the two headers set in vercel.json; without them it
  // still works, just slower.
  ort.env.wasm.numThreads = self.crossOriginIsolated
    ? Math.min(4, navigator.hardwareConcurrency || 1)
    : 1
  const finder = await ort.InferenceSession.create(files.finder)
  const lineReader = await ort.InferenceSession.create(files.reader)
  const dictionary = new Dictionary(await unzip(files.dictionary).text())
  say({ type: 'ready' })
  return {
    dictionary,
    reader: new Reader(ort, finder, lineReader, characters, {
      pixelThreshold: 0.2,
      boxThreshold: 0.45,
      growth: 1.4,
      longSide: 1280,
    }),
  }
}

function start() {
  ready = prepare()
  ready.catch((error) => {
    console.error(error)
    say({ type: 'unavailable' })
  })
}

async function read({ number, picture }: Extract<ToWorker, { type: 'read' }>) {
  current = number
  const stopped = () => number !== current
  const { reader, dictionary } = await ready
  const send = (line: ReadLine) => {
    const laidOut = layOut(line, dictionary)
    if (laidOut) say({ type: 'line', picture: number, line: laidOut })
  }
  try {
    const singles: ReadLine[] = []
    for await (const line of reader.read(picture, stopped)) {
      if ((line.confidence ?? 1) < LEAST_CONFIDENCE) continue
      if (isSingle(line)) singles.push(line)
      else send(line)
    }
    if (stopped()) return
    joinColumns(singles).forEach(send)
    say({ type: 'finished', picture: number })
  } catch (error) {
    console.error(error)
    say({ type: 'failed', picture: number })
  }
}

async function lookUp({ id, term }: Extract<ToWorker, { type: 'lookUp' }>) {
  const { dictionary } = await ready
  const parts = dictionary
    .partsOf(term)
    .map((part) => ({ term: part, entry: dictionary.lookUp(part)[0] }))
  say({ type: 'found', id, entries: dictionary.lookUp(term), parts })
}

onmessage = ({ data }: MessageEvent<ToWorker>) => {
  if (data.type === 'read') void read(data)
  else if (data.type === 'lookUp') void lookUp(data)
  else if (data.type === 'stop') current = 0
  else start()
}
start()
