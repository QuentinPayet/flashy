/** Build the top 50,000 Chinese word frequency ranking by blending spoken
 *  film/TV subtitles (OpenSubtitles 2018, 70%) with modern broad-corpus Chinese
 *  (wordfreq large_zh: SUBTLEX-CH, OpenSubtitles, Wikipedia, News, Web, 30%).
 *
 *  Usage: node scripts/build-zh-freq.mjs
 *  Both sources carry CC BY-SA 4.0 attribution preserved in the output JSON. */

import { writeFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'

const OPENSUBTITLES_URL =
  'https://raw.githubusercontent.com/hermitdave/FrequencyWords/master/content/2018/zh_cn/zh_cn_50k.txt'
const WORDFREQ_URL =
  'https://raw.githubusercontent.com/rspeer/wordfreq/master/wordfreq/data/large_zh.msgpack.gz'

const LIMIT = 50_000
const HAN_ONLY = /^\p{Script=Han}+$/u

/** Minimal MessagePack unpacker covering the types used in wordfreq cB bundles. */
function unpackMsgpack(buf) {
  let pos = 0
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  const dec = new TextDecoder('utf-8')

  function readStr(len) {
    const s = dec.decode(buf.subarray(pos, pos + len))
    pos += len
    return s
  }
  function readArr(len) {
    const arr = new Array(len)
    for (let i = 0; i < len; i++) arr[i] = read()
    return arr
  }
  function readMap(len) {
    const obj = {}
    for (let i = 0; i < len; i++) {
      const k = read()
      obj[k] = read()
    }
    return obj
  }
  function read() {
    const b = buf[pos++]
    if (b <= 0x7f) return b
    if (b >= 0xe0) return b - 256
    if (b >= 0x80 && b <= 0x8f) return readMap(b & 0x0f)
    if (b >= 0x90 && b <= 0x9f) return readArr(b & 0x0f)
    if (b >= 0xa0 && b <= 0xbf) return readStr(b & 0x1f)
    if (b === 0xc0) return null
    if (b === 0xc2) return false
    if (b === 0xc3) return true
    if (b === 0xcc) return buf[pos++]
    if (b === 0xcd) {
      const v = view.getUint16(pos)
      pos += 2
      return v
    }
    if (b === 0xce) {
      const v = view.getUint32(pos)
      pos += 4
      return v
    }
    if (b === 0xd9) return readStr(buf[pos++])
    if (b === 0xda) {
      const len = view.getUint16(pos)
      pos += 2
      return readStr(len)
    }
    if (b === 0xdc) {
      const len = view.getUint16(pos)
      pos += 2
      return readArr(len)
    }
    if (b === 0xdd) {
      const len = view.getUint32(pos)
      pos += 4
      return readArr(len)
    }
    if (b === 0xde) {
      const len = view.getUint16(pos)
      pos += 2
      return readMap(len)
    }
    throw new Error(`Unsupported msgpack tag 0x${b.toString(16)} at offset ${pos - 1}`)
  }

  return read()
}

async function main() {
  const [osRes, wfRes] = await Promise.all([fetch(OPENSUBTITLES_URL), fetch(WORDFREQ_URL)])
  if (!osRes.ok) throw new Error(`Failed to fetch OpenSubtitles list: ${osRes.status}`)
  if (!wfRes.ok) throw new Error(`Failed to fetch wordfreq list: ${wfRes.status}`)

  const osText = await osRes.text()
  const osCounts = new Map()
  let osTotal = 0
  for (const line of osText.split('\n')) {
    const parts = line.trim().split(/\s+/)
    if (parts.length !== 2) continue
    const [word, countStr] = parts
    if (!HAN_ONLY.test(word)) continue
    const c = Number(countStr)
    if (!Number.isFinite(c) || c <= 0) continue
    osCounts.set(word, (osCounts.get(word) ?? 0) + c)
    osTotal += c
  }

  const wfBuf = gunzipSync(Buffer.from(await wfRes.arrayBuffer()))
  const wfData = unpackMsgpack(wfBuf)
  const wfProbs = new Map()
  for (let cb = 0; cb < wfData.length - 1; cb++) {
    const p = 10 ** (-cb / 100)
    for (const w of wfData[cb + 1]) {
      if (HAN_ONLY.test(w) && !wfProbs.has(w)) {
        wfProbs.set(w, p)
      }
    }
  }

  const allWords = new Set([...osCounts.keys(), ...wfProbs.keys()])
  const scored = []
  for (const word of allWords) {
    const pOs = (osCounts.get(word) ?? 0) / osTotal
    const pWf = wfProbs.get(word) ?? 0
    const score = 0.7 * pOs + 0.3 * pWf
    scored.push({ word, score })
  }
  scored.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.word < b.word ? -1 : 1))

  const ranked = scored.slice(0, LIMIT).map((x) => x.word)
  const out = {
    language: 'Chinese',
    source:
      'Blended from OpenSubtitles 2018 (HermitDave FrequencyWords, 70%) and wordfreq large_zh (SUBTLEX-CH, OpenSubtitles, Wikipedia, News, Web, 30%) — CC BY-SA 4.0.',
    license: 'CC BY-SA 4.0',
    words: ranked.join(' '),
  }

  writeFileSync('src/data/zh-freq.json', JSON.stringify(out))
  console.log(`Wrote src/data/zh-freq.json (${ranked.length} words)`)
}

main()
