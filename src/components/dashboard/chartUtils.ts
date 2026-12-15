/** Non-component helpers for the dashboard charts. Kept out of charts.tsx so
 *  that file exports only components and Fast Refresh keeps working. */
import { useEffect, useRef, useState } from 'react'
import { prevDay } from '../../time'

/** Clamp a chart column index to [0, n - 1], or return null if invalid/empty. */
export function clampSelection(sel: number | null, n: number): number | null {
  return sel !== null && sel >= 0 && sel < n ? sel : null
}

/** Bar charts are too narrow to tap a single bar on a phone, so the whole
 *  plot area is the target: whichever column the x position lands in wins. */
export function useColumnPick(n: number) {
  const [sel, setSel] = useState<number | null>(null)
  const ref = useRef<SVGSVGElement>(null)

  useEffect(() => {
    setSel(null)
  }, [n])

  const safeSel = clampSelection(sel, n)
  const pick = (clientX: number) => {
    const el = ref.current
    if (!el || n < 1) return
    const rect = el.getBoundingClientRect()
    if (rect.width <= 0) return
    const frac = (clientX - rect.left) / rect.width
    setSel(Math.max(0, Math.min(n - 1, Math.floor(frac * n))))
  }
  return { sel: safeSel, ref, pick, clear: () => setSel(null) }
}

export function formatBankDay(day: number, today: number): string {
  if (day === today) return 'Today'
  if (day === prevDay(today)) return 'Yesterday'
  return new Date(day).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

export function formatHour(h: number): string {
  return new Date(2000, 0, 1, h).toLocaleTimeString(undefined, { hour: 'numeric' })
}
