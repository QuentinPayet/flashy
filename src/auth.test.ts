import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { checkAuth, wasAuthed } from './auth'

/** A device that has signed in before must not be locked out by a bad network. */
describe('checkAuth', () => {
  beforeEach(() => {
    const kept = new Map([['flashy:authed', '1']])
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => kept.get(k) ?? null,
      setItem: (k: string, v: string) => kept.set(k, v),
      removeItem: (k: string) => kept.delete(k),
    })
  })
  afterEach(() => vi.unstubAllGlobals())
  const answer = (status: number) =>
    vi.stubGlobal('fetch', () => Promise.resolve(new Response(null, { status })))

  it('stays signed in when the server is having trouble', async () => {
    answer(502)
    expect(await checkAuth()).toBe(true)
    expect(wasAuthed()).toBe(true)
  })
  it('stays signed in when the server cannot be reached', async () => {
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('offline')))
    expect(await checkAuth()).toBe(true)
  })
  it('signs out when the server refuses', async () => {
    answer(401)
    expect(await checkAuth()).toBe(false)
    expect(wasAuthed()).toBe(false)
  })
})
