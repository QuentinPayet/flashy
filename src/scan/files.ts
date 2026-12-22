/** The scanner's large files: downloaded once, the first time Scan is used,
 *  then kept on the device. They are deliberately left out of the app's own
 *  offline bundle, so anyone who never scans never downloads them.
 *
 *  The two .bin files are gzipped. They are not named .gz because some servers,
 *  Vite's among them, then unpack them on the way and the sizes stop matching.
 *
 *  When one changes, raise its version so phones fetch it again. */
const FILES = {
  engine: { url: '/scan/engine.bin?v=1', bytes: 3792479 },
  finder: { url: '/scan/finder.onnx?v=1', bytes: 9880512 },
  reader: { url: '/scan/reader.onnx?v=1', bytes: 21159378 },
  dictionary: { url: '/scan/dictionary.bin?v=1', bytes: 4148407 },
}

type Name = keyof typeof FILES

const STORE = 'scan-files'
const address = (url: string) => new URL(url, location.origin).href

/** Whether everything is already on this device. */
export async function filesKept(): Promise<boolean> {
  try {
    const store = await caches.open(STORE)
    const kept = await Promise.all(Object.values(FILES).map((f) => store.match(address(f.url))))
    return kept.every(Boolean)
  } catch {
    return false
  }
}

/** Every file's bytes, reporting 0 to 1 for whatever still has to download. */
export async function loadFiles(
  onProgress: (progress: number) => void,
): Promise<Record<Name, ArrayBuffer>> {
  const store = await caches.open(STORE)
  const wanted = new Set(Object.values(FILES).map((f) => address(f.url)))
  for (const old of await store.keys()) if (!wanted.has(old.url)) await store.delete(old)

  const total = Object.values(FILES).reduce((sum, f) => sum + f.bytes, 0)
  let done = 0
  const load = async ({ url, bytes }: { url: string; bytes: number }): Promise<ArrayBuffer> => {
    const kept = await store.match(address(url))
    if (kept) {
      done += bytes
      return kept.arrayBuffer()
    }
    const response = await fetch(address(url))
    if (!response.ok || !response.body) throw new Error(`${url}: ${response.status}`)
    const data = new Uint8Array(bytes)
    let at = 0
    for (const stream = response.body.getReader(); ;) {
      const { done: finished, value } = await stream.read()
      if (finished) break
      if (at + value.length > bytes) throw new Error(`${url} is larger than expected`)
      data.set(value, at)
      at += value.length
      done += value.length
      onProgress(done / total)
    }
    if (at !== bytes) throw new Error(`${url} stopped early`)
    await store.put(address(url), new Response(data))
    return data.buffer
  }
  const names = Object.keys(FILES) as Name[]
  const loaded = await Promise.all(names.map((name) => load(FILES[name])))
  return Object.fromEntries(names.map((name, i) => [name, loaded[i]])) as Record<Name, ArrayBuffer>
}

export const unzip = (data: ArrayBuffer) =>
  new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('gzip')))
