import type { CSSProperties } from 'react'
import type { WordStatus } from '../db'
import type { TriageAction, TriageLayout } from '../wordTriage'
import { Icon } from './Icon'

interface BubblesProps {
  layout: TriageLayout
  word: string
  roman?: string
  meaning?: string
  rootLabel?: string
  loading?: boolean
  currentStatus: WordStatus | null
  isFavorite: boolean
  activeAction: TriageAction | null
  disabledActions: ReadonlySet<TriageAction>
  colorVars: CSSProperties
}

function actionBadgeLabel(action: TriageAction, isFavorite: boolean): string {
  switch (action) {
    case 'known':
      return 'Known'
    case 'inStudy':
      return 'Study'
    case 'ignored':
      return 'Ignore'
    case 'favorite':
      return isFavorite ? 'Unstar' : 'Star'
  }
}

export function WordTriageBubbles({
  layout,
  word,
  roman,
  meaning,
  rootLabel,
  loading,
  currentStatus,
  isFavorite,
  activeAction,
  disabledActions,
  colorVars,
}: BubblesProps) {
  const activeBubble = activeAction
    ? layout.bubbles.find((b) => b.action === activeAction)
    : undefined

  return (
    <div className="triage-overlay" style={colorVars} aria-hidden="true">
      <svg className="triage-tether" width="100%" height="100%">
        <circle
          cx={layout.hubX}
          cy={layout.hubY}
          r={24}
          className={`triage-hub-ring${activeAction ? ' has-target' : ''}`}
        />
        {activeBubble && (
          <line
            x1={layout.hubX}
            y1={layout.hubY}
            x2={activeBubble.x}
            y2={activeBubble.y}
            className={`triage-ray is-${activeBubble.action}`}
          />
        )}
      </svg>

      <div
        className={`triage-pill${activeAction ? ` has-action is-${activeAction}` : ''}`}
        style={{ left: layout.pillX, top: layout.pillY }}
      >
        <div className="triage-pill-head">
          <span className="triage-pill-word">{word}</span>
          {roman && <span className="triage-pill-roman">{roman}</span>}
          {rootLabel && <span className="triage-pill-root">{rootLabel}</span>}
          {activeAction && (
            <span className={`triage-pill-action is-${activeAction}`}>
              → {actionBadgeLabel(activeAction, isFavorite)}
            </span>
          )}
        </div>
        {(meaning || loading) && (
          <div className="triage-pill-meaning">{loading ? 'Looking up…' : meaning}</div>
        )}
      </div>

      {layout.bubbles.map((b, i) => {
        const isActive = activeAction === b.action
        const isDisabled = disabledActions.has(b.action)
        const isCurrent =
          (b.action === 'known' && currentStatus === 'known') ||
          (b.action === 'inStudy' && currentStatus === 'inStudy') ||
          (b.action === 'ignored' && currentStatus === 'ignored') ||
          (b.action === 'favorite' && isFavorite)
        const label =
          b.action === 'favorite' ? (isFavorite ? 'Unstar' : 'Star') : b.label

        return (
          <div
            key={b.action}
            className={[
              'triage-bubble',
              `is-${b.action}`,
              isActive ? 'is-active' : '',
              isCurrent ? 'is-current' : '',
              isDisabled ? 'is-disabled' : '',
            ]
              .filter(Boolean)
              .join(' ')}
            style={
              {
                left: b.x,
                top: b.y,
                '--triage-delay': `${i * 18}ms`,
              } as CSSProperties
            }
          >
            <span className="triage-bubble-glyph">
              {b.action === 'known' && '✓'}
              {b.action === 'inStudy' && '+'}
              {b.action === 'ignored' && '⊘'}
              {b.action === 'favorite' && (
                <Icon name={isFavorite ? 'starFilled' : 'star'} />
              )}
            </span>
            <span className="triage-bubble-label">{label}</span>
          </div>
        )
      })}
    </div>
  )
}

export interface TriageToastData {
  id: number
  word: string
  actionLabel: string
  canUndo: boolean
}

export function WordTriageToast({
  toast,
  onUndo,
  onDismiss,
}: {
  toast: TriageToastData | null
  onUndo: () => void
  onDismiss: () => void
}) {
  return (
    <div className="triage-toast-region" role="status" aria-live="polite">
      {toast && (
        <div className="triage-toast" key={toast.id}>
          <span className="triage-toast-text">
            <b>{toast.word}</b> → {toast.actionLabel}
          </span>
          {toast.canUndo && (
            <button type="button" className="triage-toast-undo" onClick={onUndo}>
              Undo
            </button>
          )}
          <button
            type="button"
            className="triage-toast-x"
            aria-label="Dismiss"
            onClick={onDismiss}
          >
            ×
          </button>
        </div>
      )}
    </div>
  )
}
