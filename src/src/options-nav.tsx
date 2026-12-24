import { useEffect, useRef, useState, type ReactNode } from 'react'
import styled from '@emotion/styled'
import { NARROW } from './options-shared'
import { tokens } from './ui/tokens'

const icon = (parts: ReactNode) => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    {parts}
  </svg>
)

// The options page's groups, in page order. The ids are the links into them:
// #second-account and #personal-archive come from the popup, the sign-in's
// return, what's new and the removals page.
export const GROUPS = [
  {
    id: 'notifications',
    name: 'Notifications',
    icon: icon(
      <>
        <path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" />
        <path d="M13.73 21a2 2 0 0 1-3.46 0" />
      </>,
    ),
  },
  {
    id: 'whats-checked',
    name: 'Whose posts it checks',
    icon: icon(
      <>
        <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
        <circle cx="12" cy="12" r="3" />
      </>,
    ),
  },
  {
    id: 'personal-archive',
    name: 'Copies of what you read',
    icon: icon(
      <>
        <polyline points="21 8 21 21 3 21 3 8" />
        <rect x="1" y="3" width="22" height="5" />
        <line x1="10" y1="12" x2="14" y2="12" />
      </>,
    ),
  },
  {
    id: 'second-account',
    name: 'Second account',
    icon: icon(
      <>
        <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
        <circle cx="9" cy="7" r="4" />
        <path d="M23 21v-2a4 4 0 0 0-3-3.87" />
        <path d="M16 3.13a4 4 0 0 1 0 7.75" />
      </>,
    ),
  },
  {
    id: 'checking',
    name: 'How often it checks',
    icon: icon(
      <>
        <circle cx="12" cy="12" r="10" />
        <polyline points="12 6 12 12 16 14" />
      </>,
    ),
  },
  {
    id: 'on-reddit',
    name: "On Reddit's pages",
    icon: icon(
      <>
        <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
        <line x1="3" y1="9" x2="21" y2="9" />
        <line x1="9" y1="21" x2="9" y2="9" />
      </>,
    ),
  },
  {
    id: 'appearance',
    name: 'Appearance',
    icon: icon(<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />),
  },
  {
    id: 'troubleshooting',
    name: 'Troubleshooting',
    icon: icon(
      <path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z" />,
    ),
  },
]

const Side = styled.nav`
  position: sticky;
  top: ${tokens.space.lg};
  max-height: calc(100vh - 32px);
  overflow: auto;
  ${NARROW} {
    top: 0;
    z-index: 5;
    max-height: none;
    overflow: visible;
    background: var(--bg-primary);
    padding: ${tokens.space.sm} 0 10px;
    margin-bottom: ${tokens.space.lg};
    border-bottom: 1px solid var(--border);
  }
`

const Links = styled.ul`
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
  & a {
    position: relative;
    display: flex;
    gap: 10px;
    align-items: center;
    padding: 7px 10px 7px 12px;
    border-radius: ${tokens.radius.md};
    color: var(--text-secondary);
  }
  & a:hover {
    background: var(--bg-surface-hover);
    color: var(--text-primary);
    text-decoration: none;
  }
  & a[aria-current] {
    background: var(--bg-surface);
    color: var(--text-primary);
    font-weight: 600;
  }
  & a[aria-current]::before {
    content: '';
    position: absolute;
    left: 0;
    top: 7px;
    bottom: 7px;
    width: 3px;
    border-radius: 2px;
    background: var(--accent);
  }
  & svg {
    width: 16px;
    height: 16px;
    flex: none;
  }
  ${NARROW} {
    flex-direction: row;
    overflow-x: auto;
    gap: 6px;
    scrollbar-width: none;
    &::-webkit-scrollbar {
      display: none;
    }
    & a {
      white-space: nowrap;
      padding: ${tokens.space.xs} 11px;
      border: 1px solid var(--border);
      border-radius: ${tokens.radius.pill};
      font-size: 13px;
    }
    & a[aria-current] {
      border-color: var(--accent);
    }
    & a[aria-current]::before,
    & svg {
      display: none;
    }
  }
`

// Beside a group's name while something there needs a look, with its words
// for a screen reader and on hover
const Dot = styled.span`
  width: 7px;
  height: 7px;
  margin-left: auto;
  border-radius: 50%;
  background: var(--locked-border);
  flex: none;
  ${NARROW} {
    margin-left: 0;
  }
`

const Foot = styled.div`
  margin-top: ${tokens.space.lg};
  padding-top: ${tokens.space.md};
  border-top: 1px solid var(--border);
  font-size: 12px;
  color: var(--text-muted);
  ${NARROW} {
    display: none;
  }
`

// A group counts as in view once its top has come this near the window's top
const IN_VIEW_PX = 120

// The group in view: the last whose top has passed near the top of the window.
// The page leaves room below the last group so its top can get there too.
const useGroupInView = () => {
  const [inView, setInView] = useState(GROUPS[0].id)
  useEffect(() => {
    let waiting = false
    const look = () => {
      waiting = false
      let last = GROUPS[0].id
      for (const { id } of GROUPS) {
        const top = document.getElementById(id)?.getBoundingClientRect?.().top
        if (top !== undefined && top <= IN_VIEW_PX) last = id
      }
      setInView(last)
    }
    const onScroll = () => {
      if (waiting) return
      waiting = true
      window.setTimeout(look, 50)
    }
    window.addEventListener('scroll', onScroll, { passive: true })
    window.addEventListener('resize', onScroll)
    look()
    return () => {
      window.removeEventListener('scroll', onScroll)
      window.removeEventListener('resize', onScroll)
    }
  }, [])
  return [inView, setInView] as const
}

// alerts: the groups to mark with a dot, each with the words it stands for
export function Sidebar({ version, alerts = {} }: { version: string; alerts?: Record<string, string> }) {
  const [inView, setInView] = useGroupInView()
  const links = useRef<HTMLUListElement>(null)
  // In a narrow window the links scroll sideways: keep the current one in sight
  useEffect(() => {
    links.current?.querySelector('[aria-current]')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  }, [inView])
  return (
    <Side aria-label="Option groups">
      <Links ref={links}>
        {GROUPS.map(group => (
          <li key={group.id}>
            <a
              href={`#${group.id}`}
              aria-current={group.id === inView ? 'true' : undefined}
              onClick={() => setInView(group.id)}
            >
              {group.icon}
              <span>{group.name}</span>
              {alerts[group.id] && <Dot role="img" aria-label={alerts[group.id]} title={alerts[group.id]} />}
            </a>
          </li>
        ))}
      </Links>
      {version && <Foot>Version {version}</Foot>}
    </Side>
  )
}
