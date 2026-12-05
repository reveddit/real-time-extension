import { ReactNode } from 'react'
import styled from '@emotion/styled'

// The title's own color until hovered, when the global a:hover outranks this
const Link = styled.a`
  color: inherit;
`

// A news message's title and icon open the one place its words link to
// (soleLink), as people expect of a card's title and picture; with no such place
// they stay plain. Only the title's link is in the tab order and read out, so
// the same place isn't a second stop.
export function NewsLink({ href, icon = false, children }: { href?: string; icon?: boolean; children: ReactNode }) {
  const className = icon ? 'icon' : undefined
  if (!href) return <span className={className}>{children}</span>
  return (
    <Link
      className={className}
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      {...(icon ? { tabIndex: -1, 'aria-hidden': true } : {})}
    >
      {children}
    </Link>
  )
}
