import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import styled from '@emotion/styled'
import { keyframes } from '@emotion/react'
import { Button } from './ui/components'
import { tokens } from './ui/tokens'

// The options page's parts (options.tsx): groups of cards, each card rows of a
// name, a hint and a control. A name is tied to its control by id, so a click
// on the words works and a screen reader says what the control is.

// Below this width the sidebar is a row of links that stays at the top
export const NARROW = '@media (max-width: 760px)'

export const Note = styled.p`
  color: var(--text-secondary);
  font-size: 0.88em;
  margin: ${tokens.space.sm} 0;
`

// A line under a row's name, saying more about it
export const Hint = styled.div`
  font-size: 12.5px;
  color: var(--text-secondary);
  margin-top: 3px;
`

const GroupBox = styled.section`
  scroll-margin-top: ${tokens.space.lg};
  margin-bottom: 44px;
  & > h2 {
    font-size: 18px;
    margin: 0 0 ${tokens.space.xs};
  }
  ${NARROW} {
    scroll-margin-top: 64px;
  }
`

const Lead = styled.p`
  color: var(--text-secondary);
  margin: 0 0 ${tokens.space.md};
  font-size: 13.5px;
`

// One of the sidebar's groups (options-nav.tsx GROUPS), which its id links to
export function Group({
  id,
  title,
  lead,
  children,
}: {
  id: string
  title: string
  lead?: ReactNode
  children: ReactNode
}) {
  return (
    <GroupBox id={id} aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`}>{title}</h2>
      {lead && <Lead>{lead}</Lead>}
      {children}
    </GroupBox>
  )
}

export const Card = styled.div`
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: ${tokens.radius.lg};
  padding: 2px ${tokens.space.lg};
  margin-bottom: ${tokens.space.md};
  & > h3 {
    font-size: 13px;
    font-weight: 600;
    color: var(--text-secondary);
    margin: ${tokens.space.md} 0 0;
  }
`

export const CardLead = styled.p`
  color: var(--text-secondary);
  font-size: 13px;
  margin: 6px 0 2px;
`

// Under a card, about all of it
export const GroupNote = styled.p`
  font-size: 12.5px;
  color: var(--text-secondary);
  margin: -4px 0 ${tokens.space.md};
`

const RowBox = styled.div<{ dim?: boolean; stack?: boolean }>`
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: ${tokens.space.lg};
  padding: ${tokens.space.md} 0;
  border-bottom: 1px solid var(--border);
  &:last-child {
    border-bottom: 0;
  }
  & > div:first-of-type > label {
    cursor: pointer;
  }
  ${p =>
    p.dim
      ? '& > div:first-of-type > label, & > div:first-of-type > span:first-of-type { color: var(--text-muted); }'
      : ''}
  ${NARROW} {
    ${p => (p.stack ? `flex-direction: column; align-items: stretch; gap: ${tokens.space.sm};` : '')}
  }
`

const RowText = styled.div`
  flex: 1;
  min-width: 0;
`

const RowControl = styled.div`
  flex: none;
  display: flex;
  align-items: center;
  gap: ${tokens.space.sm};
`

const fadeIn = keyframes`
  from { opacity: 0; }
  to { opacity: 1; }
`

const SavedMark = styled.span`
  margin-left: ${tokens.space.sm};
  font-size: 12px;
  color: var(--approved-border);
  white-space: nowrap;
  animation: ${fadeIn} 0.25s;
`

const WhyLine = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: ${tokens.space.sm};
  margin-top: 6px;
  font-size: 12.5px;
  color: var(--text-secondary);
`

const PausedLine = styled.div`
  margin-top: 6px;
  padding: 6px 10px;
  border-radius: ${tokens.radius.md};
  font-size: 12.5px;
  background: var(--locked-bg);
  border: 1px solid var(--locked-border);
  color: var(--text-primary);
`

const ErrorLine = styled.div`
  margin-top: ${tokens.space.xs};
  font-size: 12.5px;
  color: var(--accent);
`

// What a setting says while a remote switch has paused what it governs
// (remote-pauses.ts), in the owner's words (12-19)
export const PAUSED_TEXT = 'Paused for now while Reveddit looks into a change on Reddit. It comes back by itself.'

// Which control saved last, so "Saved" shows beside its name for a moment and
// a screen reader hears it (SavedLive)
export const Saved = createContext<{ savedId: string; markSaved: (id: string) => void }>({
  savedId: '',
  markSaved: () => {},
})
const SAVED_SHOWN_MS = 1800
export function useSavedMark() {
  const [savedId, setSavedId] = useState('')
  const timer = useRef(0)
  useEffect(() => () => window.clearTimeout(timer.current), [])
  const markSaved = (id: string) => {
    setSavedId(id)
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setSavedId(''), SAVED_SHOWN_MS)
  }
  return { savedId, markSaved }
}

const VisuallyHidden = styled.div`
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
`
export function SavedLive() {
  return <VisuallyHidden aria-live="polite">{useContext(Saved).savedId ? 'Saved' : ''}</VisuallyHidden>
}

// A row: its name, tied to the control whose id it's given (or, for a group of
// radio buttons, naming the group by `${id}-name`), a hint, and the control.
// A dimmed row can't apply now: it says why, and offers what makes it apply.
export function Row({
  id,
  radios,
  label,
  hint,
  dim,
  why,
  paused,
  error,
  stack,
  children,
}: {
  id?: string
  radios?: boolean
  label: ReactNode
  hint?: ReactNode
  dim?: boolean
  why?: ReactNode
  paused?: boolean
  error?: string
  stack?: boolean
  children?: ReactNode
}) {
  const { savedId } = useContext(Saved)
  return (
    <RowBox dim={dim} stack={stack}>
      <RowText>
        {id && !radios ? <label htmlFor={id}>{label}</label> : <span id={id && `${id}-name`}>{label}</span>}
        {id && savedId === id && <SavedMark aria-hidden="true">✓ Saved</SavedMark>}
        {hint && <Hint>{hint}</Hint>}
        {dim && why && <WhyLine>{why}</WhyLine>}
        {paused && <PausedLine>{PAUSED_TEXT}</PausedLine>}
        {error && <ErrorLine role="alert">{error}</ErrorLine>}
      </RowText>
      {children && <RowControl>{children}</RowControl>}
    </RowBox>
  )
}

// The checkbox covers the drawn switch, so a click anywhere on it ticks it
const SwitchBox = styled.span`
  position: relative;
  display: inline-block;
  width: 42px;
  height: 22px;
  flex: none;
  & > input {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    margin: 0;
    opacity: 0;
    cursor: pointer;
    z-index: 1;
  }
  & > span {
    position: absolute;
    inset: 0;
    background: var(--button-bg);
    border: 1px solid var(--border);
    border-radius: ${tokens.radius.pill};
    transition: 0.2s;
  }
  & > span::before {
    content: '';
    position: absolute;
    width: 16px;
    height: 16px;
    left: 2px;
    top: 2px;
    border-radius: 50%;
    background: var(--text-primary);
    transition: 0.2s;
  }
  & > input:checked + span {
    background: var(--link);
    border-color: var(--link);
  }
  & > input:checked + span::before {
    transform: translateX(20px);
    background: var(--text-on-accent);
  }
  & > input:focus-visible + span {
    outline: 2px solid var(--input-focus);
    outline-offset: 2px;
  }
  & > input:disabled {
    cursor: not-allowed;
  }
  & > input:disabled + span {
    opacity: 0.45;
  }
`

export function Switch({
  id,
  checked,
  disabled,
  onChange,
}: {
  id: string
  checked: boolean
  disabled?: boolean
  onChange: (checked: boolean) => void
}) {
  return (
    <SwitchBox>
      <input
        type="checkbox"
        role="switch"
        id={id}
        checked={checked}
        disabled={disabled}
        onChange={e => onChange(e.target.checked)}
      />
      <span aria-hidden="true" />
    </SwitchBox>
  )
}

export const Actions = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: ${tokens.space.sm};
  padding: ${tokens.space.md} 0;
`

// What an action did, beside its buttons
export const ActionNote = styled.span`
  font-size: 12.5px;
  color: var(--text-secondary);
`

// A link to another page, looking like the buttons beside it
export const ButtonLink = styled(Button.withComponent('a'))`
  background: var(--button-bg);
  color: var(--button-text);
  border-color: var(--border);
  &:hover {
    background: var(--bg-surface-hover);
    color: var(--button-text);
    text-decoration: none;
  }
`

export const SmallButton = styled(Button)`
  padding: 3px 10px;
  font-size: 12px;
`

export const Value = styled.span`
  color: var(--text-secondary);
  font-size: 13px;
  text-align: right;
`

export const Count = styled.span`
  min-width: 28px;
  padding: 1px ${tokens.space.sm};
  border-radius: ${tokens.radius.pill};
  font-size: 12px;
  text-align: center;
  color: var(--text-secondary);
  background: var(--bg-primary);
  border: 1px solid var(--border);
`

// Words most people needn't read, folded under a link
export const Fold = styled.details`
  border-top: 1px solid var(--border);
  padding: 10px 0;
  & > summary {
    cursor: pointer;
    color: var(--link);
    font-size: 13px;
  }
  & p {
    margin: ${tokens.space.sm} 0;
    color: var(--text-secondary);
    font-size: 13px;
  }
`

// Callback-style sendMessage and lastError aren't in this chrome typings
// surface — same cast popup.tsx uses for try-reconnect.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const sendMessageAny = chrome.runtime.sendMessage as any
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const runtimeAny = chrome.runtime as any

const Dialog = styled.dialog`
  max-width: 400px;
  padding: ${tokens.space.lg};
  color: var(--text-primary);
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: ${tokens.radius.lg};
  &::backdrop {
    background: rgba(0, 0, 0, 0.45);
  }
  h3 {
    margin: 0 0 ${tokens.space.sm};
    font-size: 1em;
  }
  p {
    margin: 0 0 ${tokens.space.md};
    color: var(--text-secondary);
    font-size: 0.92em;
  }
`

const DialogActions = styled.div`
  display: flex;
  justify-content: flex-end;
  gap: ${tokens.space.sm};
`

const DIALOG_EDGE_PX = 8

// The page's own dialog rather than the browser's confirm(): Esc or cancel
// closes it, continue goes ahead. It opens over the button that asked for it,
// not in the middle of the page: Firefox shows options inside about:addons in
// a frame as tall as the whole page, where the middle is off screen. A note
// goes under the text, and an action in place of continue, where there's
// nothing to go ahead with here (the removals page's watch while the archive
// is off). The options page names its buttons in sentence case, the
// removals page in lower case.
export function ConfirmDialog({
  anchor,
  title,
  text,
  note,
  cancelLabel = 'cancel',
  confirmLabel,
  action,
  onConfirm,
  onCancel,
}: {
  anchor: HTMLElement | null
  title: string
  text: string
  note?: string
  cancelLabel?: string
  confirmLabel: string
  action?: ReactNode
  onConfirm: () => void
  onCancel: () => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current
    if (anchor && dialog && !dialog.open) {
      dialog.showModal()
      const a = anchor.getBoundingClientRect()
      const h = dialog.offsetHeight
      const top = Math.max(
        DIALOG_EDGE_PX,
        Math.min(a.top + a.height / 2 - h / 2, window.innerHeight - h - DIALOG_EDGE_PX),
      )
      dialog.style.margin = `${top}px auto auto`
    }
    if (!anchor && dialog?.open) dialog.close()
  }, [anchor])
  return (
    <Dialog
      ref={ref}
      aria-label={title}
      onCancel={e => {
        e.preventDefault()
        onCancel()
      }}
    >
      <h3>{title}</h3>
      <p>{text}</p>
      {note && <p>{note}</p>}
      <DialogActions>
        <Button variant="secondary" onClick={onCancel}>
          {cancelLabel}
        </Button>
        {action ?? (
          <Button variant="primary" onClick={onConfirm} autoFocus>
            {confirmLabel}
          </Button>
        )}
      </DialogActions>
    </Dialog>
  )
}
