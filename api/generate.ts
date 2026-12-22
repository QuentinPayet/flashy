import type { VercelRequest, VercelResponse } from '@vercel/node'
import { isAuthed } from './_lib/auth.js'

const BASE = 'https://generativelanguage.googleapis.com/v1beta'

/** Which job a request is for. `plan` designs the novel architecture and
 *  chapter scene plans (Pro-class reasoning). `story` writes the prose. `fast`
 *  is everything else: translating, glossing, auditing, updating the ledger. */
type Tier = 'plan' | 'story' | 'fast'

/** Pinned model ids, overridable per environment. Pinned on purpose: the
 *  `-latest` aliases moved under us and pulled in runtime discovery, warm-up
 *  races, cooldowns and alias tracking to cope. A pinned id either answers or
 *  fails with an error that names it, and changing it is one env var.
 *
 *  Checked against this key on 2026-09-23: `gemini-flash-latest` resolved to
 *  gemini-3.8-flash, and neither it nor 3.7 accepts thinkingLevel MINIMAL. */
function modelFor(tier: Tier): string {
  if (tier === 'plan') return process.env.PLAN_MODEL || 'gemini-3.1-pro-preview'
  return tier === 'story'
    ? process.env.STORY_MODEL || 'gemini-3.8-flash'
    : process.env.FAST_MODEL || 'gemini-3.8-flash'
}

/** Where a request goes when its model is down, busy or too slow. Different
 *  from the primary so a bad day on one model isn't a bad day for the app.
 *  Not gemini-3.7-flash: Google now routes that id to gemini-3.8-flash, so
 *  falling back to it waits on the very model that just failed
 *  (ai.google.dev/gemini-api/docs/deprecations). */
function fallbackModel(): string {
  return process.env.FALLBACK_MODEL || 'gemini-3.6-flash'
}

/** Last stop for minimal-effort calls only: small and quick, good enough for
 *  short mechanical asks, not for prose that was meant to be thought about. */
const LAST_RESORT_MODEL = 'gemini-3.5-flash-lite'

/** How hard the model thinks before answering.
 *  - minimal: as little as the model allows. Right for mechanical passes, and
 *    by far the fastest.
 *  - medium: the story. Inventing something worth reading needs a moment of
 *    planning; writing it at no thinking gave the model's first, flattest idea.
 *  - high: what the reader's "think harder" setting asks for. */
type Effort = 'minimal' | 'medium' | 'high'

/** Models that accept thinkingLevel MINIMAL. The others (3.7 and 3.8 Flash,
 *  Pro) answer it with a 400, and LOW is their floor. `thinkingBudget: 0` is
 *  the 2.5 way of asking and does not turn thinking off on Gemini 3. */
const TAKES_MINIMAL = /^gemini-3\.(\d-flash-lite|[56]-flash)/

function thinkingFor(model: string, effort: Effort): { thinkingLevel: string } {
  if (effort === 'minimal') return { thinkingLevel: TAKES_MINIMAL.test(model) ? 'MINIMAL' : 'LOW' }
  return { thinkingLevel: effort === 'high' ? 'HIGH' : 'MEDIUM' }
}

/** The function is killed at its maxDuration (300s — see vercel.json). The
 *  budget stops a few seconds short so the handler, not the platform, decides
 *  what happens when a model runs long. */
const FUNCTION_BUDGET_MS = 290_000

/** Held back from a model so the ones after it still have time to answer.
 *  Never more than their even share of what's left. */
const FALLBACK_RESERVE_MS = 70_000

/** Nothing useful comes back from a slice shorter than this. */
const MIN_SLICE_MS = 8_000

/** Gemini's adjustable safety filters, all switched off. The stories are
 *  fiction for one adult reader, and the defaults refused romance, violence
 *  and darker plots outright — often on the previous part's text, before a
 *  word was written. What Google blocks regardless of these settings still
 *  comes back as a refusal, which `refusal` below names. */
const SAFETY_SETTINGS = [
  'HARM_CATEGORY_HARASSMENT',
  'HARM_CATEGORY_HATE_SPEECH',
  'HARM_CATEGORY_SEXUALLY_EXPLICIT',
  'HARM_CATEGORY_DANGEROUS_CONTENT',
].map((category) => ({ category, threshold: 'BLOCK_NONE' }))

/** Plain words for why Gemini refused, from the two places it says so: a
 *  block on the request itself, or a candidate stopped for safety. */
const REFUSAL_WHY: Record<string, string> = {
  SAFETY: 'its safety filter',
  SEXUALLY_EXPLICIT: 'sexual content',
  PROHIBITED_CONTENT: 'content Google never allows',
  BLOCKLIST: 'a blocked term',
  SPII: 'personal information',
  RECITATION: 'text too close to something published',
  OTHER: 'an unstated reason',
}

/** The reason Gemini refused, if it did — or null when it simply answered. */
function refusal(data: any): { code: string; message: string } | null {
  const blocked: string | undefined = data?.promptFeedback?.blockReason
  const candidate = data?.candidates?.[0]
  const finish: string | undefined = candidate?.finishReason
  const stopped =
    finish && finish in REFUSAL_WHY && !candidate?.content?.parts?.[0]?.text ? finish : undefined
  const code = blocked ?? stopped
  if (!code) return null
  // Which category tripped, when Gemini says — "sexual content" tells the
  // reader far more than "safety".
  const rated: { category?: string; blocked?: boolean; probability?: string }[] =
    data?.promptFeedback?.safetyRatings ?? candidate?.safetyRatings ?? []
  const tripped = rated.find((r) => r.blocked || r.probability === 'HIGH')?.category
  const category = tripped?.replace('HARM_CATEGORY_', '')
  const why = (category && REFUSAL_WHY[category]) || REFUSAL_WHY[code] || code.toLowerCase()
  const where = blocked ? 'the request' : 'this part'
  return { code: category ? `${code}/${category}` : code, message: `Gemini refused ${where} (${why}).` }
}

class UpstreamError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

/** Failures another model might not have: gone, busy, overloaded or too slow.
 *  A 400 is the request itself, and the fallback would reject it too. */
function worthFallingBack(e: unknown): boolean {
  if (!(e instanceof UpstreamError)) return true // network trouble
  return e.status === 404 || e.status === 429 || e.status >= 500
}

async function callModel(
  apiKey: string,
  model: string,
  prompt: string,
  schema: object,
  thinkingConfig: object,
  timeoutMs: number,
) {
  let res: Response
  try {
    res = await fetch(`${BASE}/models/${model}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: {
          responseMimeType: 'application/json',
          responseSchema: schema,
          thinkingConfig,
        },
        safetySettings: SAFETY_SETTINGS,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (e) {
    const name = (e as Error)?.name
    if (name === 'TimeoutError' || name === 'AbortError') {
      throw new UpstreamError(504, `${model} did not answer within ${Math.round(timeoutMs / 1000)}s.`)
    }
    throw e
  }
  if (!res.ok) {
    let message = `Request failed (${res.status})`
    try {
      const err = await res.json()
      message = err?.error?.message ?? message
    } catch {
      /* keep generic message */
    }
    throw new UpstreamError(res.status, message)
  }
  return res.json()
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' })
  if (!isAuthed(req.headers.cookie)) return res.status(401).json({ error: 'Not signed in' })

  const apiKey = process.env.GEMINI_API_KEY
  if (!apiKey) return res.status(500).json({ error: 'Server is missing GEMINI_API_KEY.' })

  const { prompt, schema, thinking, tier: rawTier, effort: rawEffort, budgetMs } = req.body ?? {}
  if (typeof prompt !== 'string' || !prompt || typeof schema !== 'object' || !schema) {
    return res.status(400).json({ error: 'Expected { prompt, schema }.' })
  }
  const tier: Tier = rawTier === 'plan' || rawTier === 'story' ? rawTier : 'fast'
  // An explicit effort wins; otherwise the reader's "think harder" setting.
  const effort: Effort =
    rawEffort === 'minimal' || rawEffort === 'medium' || rawEffort === 'high'
      ? rawEffort
      : thinking === true
        ? 'high'
        : 'minimal'
  const label = typeof req.body?.label === 'string' ? req.body.label : 'call'
  // A caller that knows its ask is small can say so, and get its failure back
  // in time to retry. Clamped: the budget is ours to enforce.
  const budget = Math.min(
    FUNCTION_BUDGET_MS,
    Math.max(MIN_SLICE_MS, Number(budgetMs) || FUNCTION_BUDGET_MS),
  )
  const started = Date.now()
  // Logged before the work starts, so a request killed at the wall still
  // leaves a record of what it was attempting.
  console.log(
    JSON.stringify({ at: 'generate/start', label, tier, effort, budget, promptChars: prompt.length }),
  )

  const primary = modelFor(tier)
  const fallback = fallbackModel()
  const models =
    tier === 'plan'
      ? [...new Set([primary, modelFor('story'), fallback])]
      : [...new Set([primary, fallback, ...(effort === 'minimal' ? [LAST_RESORT_MODEL] : [])])]
  let fellBack = false

  try {
    let data
    let model = primary
    for (const [i, m] of models.entries()) {
      model = m
      fellBack = i > 0
      const left = budget - (Date.now() - started)
      const after = models.length - 1 - i
      const last = after === 0
      const slice = left - Math.min(FALLBACK_RESERVE_MS, Math.floor((left * after) / (after + 1)))
      if (slice < MIN_SLICE_MS) {
        throw new UpstreamError(504, 'Ran out of time before the model answered.')
      }
      try {
        data = await callModel(apiKey, m, prompt, schema, thinkingFor(m, effort), slice)
        break
      } catch (e) {
        if (last || !worthFallingBack(e)) throw e
        console.warn(
          JSON.stringify({
            at: 'generate/fallback',
            label,
            from: m,
            to: models[i + 1],
            why: e instanceof Error ? e.message : String(e),
          }),
        )
      }
    }
    // A refusal is the content, not the connection: the fallback would refuse
    // it too and a retry would get the same answer, so it is answered with a
    // 422, which the app does not retry, and says why.
    const refused = refusal(data)
    if (refused) {
      console.warn(
        JSON.stringify({ at: 'generate/refused', label, tier, model, ms: Date.now() - started, reason: refused.code }),
      )
      return res.status(422).json({ error: refused.message })
    }
    const text: string | undefined = data?.candidates?.[0]?.content?.parts?.[0]?.text
    if (!text) {
      console.warn(
        JSON.stringify({
          at: 'generate/empty',
          label,
          tier,
          model,
          finishReason: data?.candidates?.[0]?.finishReason,
        }),
      )
      return res.status(502).json({ error: 'The model returned no usable output.' })
    }

    const usage = data?.usageMetadata ?? {}
    // What the call actually cost. `thoughtTokens` is the reasoning done
    // before writing anything — invisible in the output, and usually why a
    // call was slow.
    const meta = {
      model,
      thinking: thinkingFor(model, effort),
      ms: Date.now() - started,
      promptTokens: usage.promptTokenCount,
      outputTokens: usage.candidatesTokenCount,
      thoughtTokens: usage.thoughtsTokenCount,
      finishReason: data?.candidates?.[0]?.finishReason,
      ...(fellBack ? { rescued: true } : {}),
    }
    console.log(JSON.stringify({ at: 'generate/done', label, tier, ...meta }))
    return res.status(200).json({ data: JSON.parse(text), meta })
  } catch (e) {
    const ms = Date.now() - started
    const message = e instanceof Error ? e.message : String(e)
    console.error(JSON.stringify({ at: 'generate/fail', label, tier, ms, message }))
    if (e instanceof UpstreamError) {
      // Don't leak upstream auth details; map key problems to a server error.
      const status = e.status === 401 || e.status === 403 ? 500 : e.status
      return res.status(status).json({ error: e.message })
    }
    return res.status(500).json({ error: 'Generation failed.' })
  }
}
