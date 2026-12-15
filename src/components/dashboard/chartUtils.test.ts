import { describe, expect, it } from 'vitest'
import { clampSelection } from './chartUtils'
import { compute, type RawData } from './compute'
import { DAY, startOfDay } from '../../time'

describe('clampSelection', () => {
  it('returns null when selection is out of range or array is empty', () => {
    expect(clampSelection(null, 10)).toBeNull()
    expect(clampSelection(5, 0)).toBeNull()
    expect(clampSelection(-1, 5)).toBeNull()
    expect(clampSelection(25, 7)).toBeNull()
    expect(clampSelection(7, 7)).toBeNull()
    expect(clampSelection(6, 7)).toBe(6)
    expect(clampSelection(0, 1)).toBe(0)
  })
})

describe('dashboard compute across scope & range transitions', () => {
  it('stays consistent across all ranges and languages including empty decks', () => {
    const today = startOfDay(Date.now())
    const raw: RawData = {
      decks: [
        { id: 1, name: 'Indonesian', language: 'Indonesian', createdAt: today - 400 * DAY },
        { id: 2, name: 'Chinese', language: 'Chinese', createdAt: today },
      ],
      cards: [],
      reviews: [],
      snapshots: [],
      stories: [],
      reading: [],
      listening: [],
    }
    const scopes = [
      { kind: 'all' } as const,
      { kind: 'language', language: 'id' } as const,
      { kind: 'language', language: 'zh' } as const,
      { kind: 'deck', deckId: 1 } as const,
      { kind: 'deck', deckId: 2 } as const,
    ]
    const ranges = [7, 30, 90, 365, 'all'] as const
    for (const s of scopes) {
      for (const r of ranges) {
        const res = compute(raw, r, s)
        expect(res.days.length).toBeGreaterThanOrEqual(1)
        expect(res.bankSeries.length).toBeGreaterThanOrEqual(1)
        expect(res.heatmap.length).toBeGreaterThanOrEqual(1)
        expect(res.gradeSeries.length).toBe(res.days.length)
        expect(res.timeSeries.length).toBe(res.days.length)
        expect(res.readWordsCumulative.length).toBe(res.days.length)
      }
    }
  })
})
