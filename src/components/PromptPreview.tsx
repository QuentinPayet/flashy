import { useState } from 'react'
import { countWords } from '../text'

export interface PromptPreviewData {
  title?: string
  facts: [string, string][]
  optionalWords?: string[]
  optionalWordsLabel?: string
  note?: string
  prompt: string
  retryPrompt?: string
}

/** A debugging view of the writer: the exact prompt the next generation call
 *  would send, without sending anything. */
export function PromptPreview(props: {
  data: PromptPreviewData
  onReroll?: () => void
  onClose: () => void
}) {
  const { data, onReroll, onClose } = props
  const [copied, setCopied] = useState(false)

  async function copy() {
    try {
      await navigator.clipboard.writeText(data.prompt)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      // Clipboard blocked: the text is selectable anyway.
    }
  }

  return (
    <div className="overlay" onClick={onClose}>
      <div className="modal prompt-preview" onClick={(e) => e.stopPropagation()}>
        <h2>{data.title ?? 'Prompt preview'}</h2>
        <p className="note no-top">
          The exact instructions that would be sent right now. Nothing is sent.
        </p>

        <dl className="prompt-facts">
          {data.facts.map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>

        {data.optionalWords && (
          <>
            <div className="eyebrow">{data.optionalWordsLabel ?? 'Study words handed along'}</div>
            <p className="note">
              {data.optionalWords.length > 0 ? data.optionalWords.join(', ') : '—'}
            </p>
          </>
        )}

        <div className="prompt-head">
          <div className="eyebrow">
            The prompt · {countWords(data.prompt, 'en')} words · {data.prompt.length} characters
          </div>
          <button className="btn small ghost" onClick={copy}>
            {copied ? 'Copied' : 'Copy'}
          </button>
        </div>
        <pre className="prompt-text">{data.prompt}</pre>

        {data.retryPrompt && (
          <details className="prompt-retry">
            <summary>Fallback prompt, used only if the AI refuses the one above</summary>
            <p className="note">
              Same instructions with the previous part cut to its last few paragraphs and secrets left
              out.
            </p>
            <pre className="prompt-text">{data.retryPrompt}</pre>
          </details>
        )}

        {data.note && <p className="note">{data.note}</p>}

        <div className="modal-actions">
          {onReroll && (
            <button className="btn ghost left" onClick={onReroll}>
              Roll again
            </button>
          )}
          <button className="btn accent" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  )
}
