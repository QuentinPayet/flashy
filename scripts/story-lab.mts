/** Story lab: run the real story pipeline from src/ai.ts locally, against the
 *  real Gemini API, and print what it makes — so prompt changes can be judged
 *  by reading their output instead of by staring at the prompt.
 *
 *  `vercel dev` cannot serve the API functions locally (the cloud Development
 *  env is empty and overrides local .env files), so this replaces
 *  globalThis.fetch and forwards /api/generate calls straight to Gemini,
 *  replicating api/generate.ts's model and thinking choices. The key comes
 *  from .env.production.local (`vercel env pull --environment=production`).
 *
 *  Usage:
 *    npx tsx scripts/story-lab.mts novel "two siblings inherit a warung"
 *    CHAPTERS=5 LENGTH=2000 LEVEL=3 REGISTER=casual npx tsx scripts/story-lab.mts novel "..."
 *    npx tsx scripts/story-lab.mts novel-next <book.json> "optional editorial nudge"
 *    npx tsx scripts/story-lab.mts learn "the history of Indonesia"
 *    npx tsx scripts/story-lab.mts learn-next <file.json> "steer"
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'

// ---- key ----
const envFile = readFileSync(new URL('../.env.production.local', import.meta.url), 'utf-8')
const keyLine = envFile.split('\n').find((l) => l.startsWith('GEMINI_API_KEY='))
if (!keyLine) throw new Error('GEMINI_API_KEY not in .env.production.local')
const API_KEY = keyLine.slice('GEMINI_API_KEY='.length).trim().replace(/^"|"$/g, '')

// ---- the real endpoint, in-process ----
// The lab used to reimplement api/generate.ts's model and thinking choices,
// which meant the two drifted apart exactly where it mattered — the recovery
// paths. It now calls the handler itself, so a story generated here goes
// through the same model picking, the same deadlines and the same fallbacks
// production does. The key and a session come from the environment.
process.env.GEMINI_API_KEY = API_KEY
process.env.SESSION_SECRET ||= 'story-lab'
const { sessionCookie } = await import('../api/_lib/auth.ts')
const handler = (await import('../api/generate.ts')).default
const cookie = sessionCookie(process.env.SESSION_SECRET)

const realFetch = globalThis.fetch
globalThis.fetch = (async (url: any, init?: any) => {
  if (!String(url).includes('/api/generate')) return realFetch(url, init)
  const body = JSON.parse(init.body)
  const started = Date.now()
  let status = 200
  let payload: any
  const res: any = {
    status(code: number) {
      status = code
      return res
    },
    json(out: any) {
      payload = out
      return res
    },
  }
  await handler({ method: 'POST', headers: { cookie }, body } as any, res)
  const secs = ((Date.now() - started) / 1000).toFixed(1)
  if (status === 200) {
    const m = payload.meta ?? {}
    console.error(
      `  · ${body.label ?? 'call'} ${secs}s  [${m.model} ${JSON.stringify(m.thinking)}]` +
        ` out=${m.outputTokens ?? '?'} thought=${m.thoughtTokens ?? 0}${m.rescued ? ' RESCUED' : ''}`,
    )
  } else {
    console.error(`  ! ${body.label ?? 'call'} ${secs}s  ${status} ${payload?.error}`)
  }
  return new Response(JSON.stringify(payload), { status })
}) as typeof fetch

// ---- scenarios ----
const { generateLearnPart, annotateStory } = await import('../src/ai.ts')
const { architectNovel, reviseNovelBlueprint, generateNovelChapter } = await import('../src/novel.ts')
const { isSceneHeader, parseSpeakerPrefix } = await import('../src/script.ts')

const deck: any = { id: 1, name: 'Indonesian', language: 'Indonesian' }
const OUT = new URL('../.story-lab/', import.meta.url).pathname
mkdirSync(OUT, { recursive: true })

const [, , cmd, arg1, arg2] = process.argv
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)

function save(name: string, obj: unknown) {
  const path = `${OUT}${stamp}-${name}.json`
  writeFileSync(path, JSON.stringify(obj, null, 2))
  console.error(`  → ${path}`)
}

if (cmd === 'learn' || cmd === 'learn-next') {
  const prev = cmd === 'learn-next' ? JSON.parse(readFileSync(arg1!, 'utf-8')) : undefined
  const part = prev ? (prev.part ?? 1) + 1 : 1
  const register = prev
    ? (prev.register ?? 'standard')
    : process.env.REGISTER === 'casual' || process.env.REGISTER === 'friend'
      ? process.env.REGISTER
      : 'standard'
  const story = await generateLearnPart({
    deck,
    knownWords: [],
    learningWords: [],
    vocabLevel: (Number(process.env.LEVEL ?? 2) as 1 | 2 | 3 | 4),
    topic: prev ? undefined : arg1 || undefined,
    lengthWords: Number(process.env.LENGTH ?? 300),
    continueFrom: prev
      ? {
          title: prev.title,
          story: prev.story,
          direction: arg2 || undefined,
          bible: prev.bible,
          topic: process.env.TOPIC || prev.topic || undefined,
        }
      : undefined,
    knownGlossary: prev?.glossary ?? undefined,
    register,
    outline: prev?.outline,
    partIndex: part - 1,
    commonWords: (process.env.COMMON ?? '').split(',').filter(Boolean),
    onProgress: () => {},
  })
  save(cmd, {
    topic: prev ? ((process.env.TOPIC || prev.topic) ?? null) : (arg1 ?? null),
    kind: 'learn',
    register,
    part,
    ...story,
    outline: story.outline ?? prev?.outline,
  })
  if (story.outline) console.log(`\n----- plan -----\n${story.outline.map((p, i) => `${i + 1}. ${p}`).join('\n')}`)
  console.log(`\n===== ${story.title} =====\n\n${story.story}\n\n----- summary -----\n${story.summary}\n\n----- translation -----\n${story.translation}`)
} else if (cmd === 'novel') {
  const totalChapters = Math.max(1, Number(process.env.CHAPTERS ?? 5))
  const lengthWords = Number(process.env.LENGTH ?? 2000)
  const vocabLevel = (Number(process.env.LEVEL ?? 3) as 1 | 2 | 3 | 4)
  const format = process.env.FORMAT === 'prose' ? 'prose' : 'script'
  const register =
    process.env.REGISTER === 'standard' || process.env.REGISTER === 'friend'
      ? process.env.REGISTER
      : 'casual'
  const topic = arg1 || undefined
  const focusWords = (process.env.LEARNING ?? '').split(',').filter(Boolean)
  const recurWords = (process.env.COMMON ?? '').split(',').filter(Boolean)
  const shouldAnnotate = process.env.ANNOTATE === '1'

  console.error(`\n[novel] Architecting ${totalChapters}-chapter ${format} (${register}, L${vocabLevel}, ~${lengthWords}w/ch)...`)
  let blueprint = await architectNovel({
    deck,
    topic,
    totalChapters,
    lengthWords,
    register,
    format,
  })
  if (process.env.TWEAK?.trim()) {
    console.error(`[novel] Revising blueprint: "${process.env.TWEAK.trim()}"`)
    blueprint = await reviseNovelBlueprint({
      deck,
      blueprint,
      feedback: process.env.TWEAK.trim(),
      register,
      lengthWords,
    })
  }

  console.log(`\n==================== ${blueprint.bookTitle} ====================`)
  console.log(`Setting: ${blueprint.setting}`)
  console.log(`Tone:    ${blueprint.tone}`)
  console.log(`POV:     ${blueprint.pov}${blueprint.narratorName ? ` (${blueprint.narratorName})` : ''}`)
  console.log(`Blurb:   ${blueprint.blurb}`)
  console.log(`\n--- Cast ---`)
  for (const c of blueprint.cast) {
    console.log(`• ${c.name} (${c.role}) — ${c.publicBio}`)
    console.log(`  Want: ${c.want} | Flaw: ${c.flawOrFear}`)
    console.log(`  Voice: ${c.voice}`)
  }
  if (blueprint.setups.length > 0) {
    console.log(`\n--- Setups ---`)
    for (const s of blueprint.setups) {
      console.log(`• [${s.id}] Ch ${s.plantChapter} → Ch ${s.payoffChapter}: ${s.detail} (${s.meaning})`)
    }
  }
  console.log(`\n--- Roadmap ---`)
  for (const ch of blueprint.chapters) {
    console.log(`${ch.number}. [${ch.role}] ${ch.intention} (End: ${ch.endingFeel})`)
  }

  const chapters: any[] = []
  let ledger: any = undefined
  for (let ch = 1; ch <= totalChapters; ch++) {
    console.error(`\n[novel] Chapter ${ch}/${totalChapters}...`)
    const prev = chapters.at(-1)
    const res = await generateNovelChapter({
      deck,
      blueprint,
      chapterNumber: ch,
      lengthWords,
      vocabLevel,
      register,
      previousChapter: prev ? { title: prev.title, story: prev.story } : undefined,
      previousLedger: ledger,
      focusWords,
      recurWords,
      onProgress: () => {},
    })
    blueprint = res.updatedBlueprint
    ledger = res.ledger
    let annotation: { translation?: string; summary?: string } = {}
    if (shouldAnnotate) {
      const ann = await annotateStory({
        deck,
        prose: {
          title: res.title,
          story: res.story,
          characterNames: res.characterNames,
          bible: res.bible,
        },
        bankWords: [],
        kind: 'story',
      })
      annotation = { translation: ann.translation, summary: ann.summary }
    }
    chapters.push({
      chapterNumber: ch,
      title: res.title,
      story: res.story,
      characterNames: res.characterNames,
      scenePlan: res.scenePlan,
      ledger: res.ledger,
      ...annotation,
    })

    console.log(`\n===== Chapter ${ch}: ${res.title} [${res.scenePlan.role}] =====`)
    console.log(`Scenes: ${res.scenePlan.scenes.map((s) => `${s.setting} (${s.present.join(', ')})`).join(' → ')}`)
    console.log(`End beat: ${res.scenePlan.endingImageOrBeat}`)
    const paras = res.story.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean)
    const sceneCount = paras.filter((p) => isSceneHeader(p)).length
    const turnCount = paras.filter((p) => !isSceneHeader(p) && parseSpeakerPrefix(p)).length
    const nonHeader = Math.max(1, paras.length - sceneCount)
    console.log(`Format stats: ${turnCount}/${nonHeader} spoken turns (${Math.round((turnCount / nonHeader) * 100)}%), ${sceneCount} scene headers\n`)
    console.log(res.story)
    console.log(`\n--- Ledger after Ch ${ch} ---`)
    console.log(`Chronicle: ${res.ledger.chronicle.at(-1)}`)
    for (const c of res.ledger.characters) {
      console.log(`• ${c.name}: ${c.situation} (${c.emotionalState})`)
      console.log(`  knows: ${c.knows.join(' | ') || '—'}`)
      console.log(`  assumes: ${c.believesOrAssumes.join(' | ') || '—'}`)
      console.log(`  hiding: ${c.hiding.join(' | ') || '—'}`)
    }
    if (res.ledger.setupStatus.length > 0) {
      console.log(`Setups: ${res.ledger.setupStatus.map((s) => `${s.id}=${s.status}`).join(', ')}`)
    }
  }
  save('novel', { topic: topic ?? null, register, vocabLevel, lengthWords, blueprint, chapters })
} else if (cmd === 'novel-next') {
  const book = JSON.parse(readFileSync(arg1!, 'utf-8'))
  const nextNum = (book.chapters?.length ?? 0) + 1
  if (nextNum > book.blueprint.totalChapters) {
    console.error(`Book already has all ${book.blueprint.totalChapters} chapters.`)
    process.exit(1)
  }
  const prev = book.chapters?.at(-1)
  const res = await generateNovelChapter({
    deck,
    blueprint: book.blueprint,
    chapterNumber: nextNum,
    lengthWords: Number(process.env.LENGTH ?? book.lengthWords ?? 2000),
    vocabLevel: (Number(process.env.LEVEL ?? book.vocabLevel ?? 3) as 1 | 2 | 3 | 4),
    register: book.register ?? 'casual',
    previousChapter: prev ? { title: prev.title, story: prev.story } : undefined,
    previousLedger: prev?.ledger,
    nudge: arg2 || undefined,
    onProgress: () => {},
  })
  const nextChapters = [
    ...(book.chapters ?? []),
    {
      chapterNumber: nextNum,
      title: res.title,
      story: res.story,
      characterNames: res.characterNames,
      scenePlan: res.scenePlan,
      ledger: res.ledger,
    },
  ]
  save('novel-next', { ...book, blueprint: res.updatedBlueprint, chapters: nextChapters })
  console.log(`\n===== Chapter ${nextNum}: ${res.title} [${res.scenePlan.role}] =====\n\n${res.story}`)
} else {
  console.error('usage: story-lab.mts novel|learn "topic"  OR  novel-next <book.json> "nudge"  OR  learn-next <file.json> "steer"')
  process.exit(1)
}
