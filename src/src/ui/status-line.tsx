import { StatusLine } from '../diag-status'

// The status line (diag-status.ts) as the popup, the options page and History
// show it:
// while checks read none of the person's items, a ⚠ before it, and the words
// that say so on hover and, in the ⚠'s place, for screen readers
export function StatusLineText({ line }: { line: StatusLine }) {
  return (
    <span title={line.title}>
      {line.warning && (
        <>
          <span role="img" aria-label={line.title}>
            ⚠
          </span>{' '}
        </>
      )}
      {line.text}
    </span>
  )
}
