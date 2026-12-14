import { useEffect, useRef, type ReactNode } from 'react'
import styled from '@emotion/styled'
import { Button } from './ui/components'
import { tokens } from './ui/tokens'

export const Note = styled.p`
  color: var(--text-secondary);
  font-size: 0.88em;
  margin: ${tokens.space.sm} 0;
`

// A line under a field's label, saying more about it
export const Hint = styled.div`
  font-size: 0.8em;
  font-weight: normal;
  color: var(--text-secondary);
  margin-top: 3px;
  max-width: 28em;
`

export const DiagActions = styled.div`
  display: flex;
  gap: ${tokens.space.sm};
  margin-top: ${tokens.space.sm};
`

export const Field = styled.div`
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: ${tokens.space.md};
  padding: ${tokens.space.sm} 0;
  border-bottom: 1px solid var(--border);
  &:last-child {
    border-bottom: 0;
  }
  & > label {
    color: var(--text-primary);
    flex: 1;
  }
  & > input[type='text'],
  & > input[type='number'],
  & > select {
    width: 90px;
    text-align: right;
  }
`

export const FieldStack = styled.div``

export const CheckField = ({
  label,
  checked,
  onChange,
}: {
  label: string
  checked: boolean
  onChange: (checked: boolean) => void
}) => (
  <Field>
    <label>{label}</label>
    <input type="checkbox" checked={checked} onChange={e => onChange(e.target.checked)} />
  </Field>
)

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
// is off).
export function ConfirmDialog({ anchor, title, text, note, confirmLabel, action, onConfirm, onCancel }: {
  anchor: HTMLElement | null
  title: string
  text: string
  note?: string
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
    <Dialog ref={ref} aria-label={title} onCancel={e => { e.preventDefault(); onCancel() }}>
      <h3>{title}</h3>
      <p>{text}</p>
      {note && <p>{note}</p>}
      <DialogActions>
        <Button variant="secondary" onClick={onCancel}>cancel</Button>
        {action ?? <Button variant="primary" onClick={onConfirm} autoFocus>{confirmLabel}</Button>}
      </DialogActions>
    </Dialog>
  )
}
