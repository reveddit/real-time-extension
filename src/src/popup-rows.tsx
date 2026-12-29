import React from 'react'
import styled from '@emotion/styled'
import { ActionBtn, MessageBanner } from './ui/components'
import { tokens } from './ui/tokens'
import {
  markThingSeen, updateBadgeUnseenCount, clearPendingNotification, notificationName, historyUrlFor,
} from './storage'
import { inIncognitoCopy } from './viewer'

const SubRow = styled.a`
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 10px 10px 12px;
  margin: 0 -10px;
  min-height: 36px;
  border-radius: ${tokens.radius.md};
  text-decoration: none;
  color: var(--link);
  cursor: pointer;
  transition: background-color 0.12s ease;

  & + & {
    border-top: 1px solid var(--border);
    border-top-left-radius: 0;
    border-top-right-radius: 0;
  }

  &:hover {
    background: var(--bg-surface-hover);
    text-decoration: none;
    & .sub-chev { color: var(--text-secondary); }
  }
  &:active {
    background: var(--bg-surface-hover);
    filter: brightness(0.95);
  }
  &:focus-visible {
    outline: 2px solid var(--input-focus);
    outline-offset: -2px;
  }
`

const SubRowText = styled.span`
  flex: 1;
  min-width: 0;
  font-size: 0.95em;
  color: var(--link);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
`

const SubRowChev = styled.span`
  flex-shrink: 0;
  font-size: 18px;
  line-height: 1;
  margin-left: 2px;
  color: var(--text-muted);
  transition: color 0.12s ease;
`

const UnseenPill = styled.span`
  min-width: 2em;
  text-align: center;
  padding: 2px 8px;
  border-radius: ${tokens.radius.pill};
  background: var(--bg-surface-hover);
  color: var(--text-secondary);
  font-size: 0.82em;
  font-weight: 600;
`

const UnseenPillActive = styled(UnseenPill)`
  background: var(--accent);
  color: var(--text-on-accent);
`


const SwitchRow = styled.div`
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 6px 0;
`

const SwitchLabel = styled.span<{ active: boolean }>`
  color: ${p => (p.active ? 'var(--text-primary)' : 'var(--text-secondary)')};
  cursor: pointer;
  font-size: 0.92em;
`

const SwitchWrapper = styled.label`
  position: relative;
  display: inline-block;
  width: 42px;
  height: 22px;
  & input { opacity: 0; width: 0; height: 0; }
  & .slider {
    position: absolute;
    cursor: pointer;
    top: 0; left: 0; right: 0; bottom: 0;
    background: var(--button-bg);
    border: 1px solid var(--border);
    border-radius: ${tokens.radius.pill};
    transition: 0.2s;
  }
  & .slider::before {
    position: absolute;
    content: '';
    height: 16px;
    width: 16px;
    left: 2px;
    top: 2px;
    background: var(--text-primary);
    border-radius: 50%;
    transition: 0.2s;
  }
  & input:checked + .slider {
    background: var(--accent);
    border-color: var(--accent);
  }
  & input:checked + .slider::before {
    transform: translateX(20px);
    background: var(--text-on-accent);
  }
`

export function ToggleSwitch({ type, checked, onToggle }: {
  type: string
  checked: boolean
  onToggle: (checked: boolean) => void
}) {
  return (
    <SwitchRow>
      <SwitchLabel active={checked} onClick={() => onToggle(!checked)}>
        {checked ? 'following' : 'follow'} this {type}
      </SwitchLabel>
      <SwitchWrapper>
        <input
          type="checkbox"
          checked={checked}
          onChange={e => onToggle(e.target.checked)}
        />
        <span className="slider" />
      </SwitchWrapper>
    </SwitchRow>
  )
}

// A row of the list: what it's of, its pill, red while something there is
// unseen, and where it goes, opened in a tab of its own
function ListRow({ label, pill, active, url, title, onOpen }: {
  label: string
  pill: React.ReactNode
  active: boolean
  url: string
  title?: string
  onOpen: () => void
}) {
  const Pill = active ? UnseenPillActive : UnseenPill
  return (
    <SubRow
      href={url}
      target="_blank"
      title={title}
      onClick={e => {
        e.preventDefault()
        onOpen()
      }}
    >
      <SubRowText>{label}</SubRowText>
      <Pill>{pill}</Pill>
      <SubRowChev className="sub-chev" aria-hidden="true">›</SubRowChev>
    </SubRow>
  )
}

export function UnseenRow({ thing, isUser, unseenCount, totalStr, url }: {
  thing: string
  isUser: boolean
  unseenCount: number
  totalStr?: string
  url: string
}) {
  const open = async () => {
    clearPendingNotification(notificationName(thing, isUser)).catch(() => {})
    // The page opens even when marking them seen fails
    const unseenIDs = await markThingSeen(thing, isUser).catch((): string[] => [])
    // First, as the popup's page ends once the tab opens
    await updateBadgeUnseenCount()
    // At the latest unseen change, as their notification's click does (background.ts).
    // Followed items' own link has it too, for when none is unseen any more by now.
    chrome.tabs.create({
      url: isUser ? historyUrlFor(thing, unseenIDs) : unseenIDs.length ? historyUrlFor(null, unseenIDs) : url,
    })
    window.close()
  }
  // Followed items are kept under the thing "other", the code's word: their row
  // says what they are (12-19), apart from an account named "other"
  return (
    <ListRow
      label={isUser ? thing : 'followed'}
      title={isUser ? undefined : 'Posts and comments you follow'}
      pill={totalStr ?? unseenCount}
      active={unseenCount > 0}
      url={url}
      onOpen={open}
    />
  )
}

// The removals page's row (the user's ask, 12-09): the one place for the
// removals of people watched and of what was read, and the copies read that
// Reddit's pages stopped showing, which it lists grey; its count the ones
// found since the page last showed them, never on the toolbar's icon. Opening
// the page sees them.
export function RemovalsRow({ count, onOpen, url }: { count: number; onOpen: () => void; url: string }) {
  return (
    <ListRow
      label="removed: watched & read"
      pill={count}
      active={count > 0}
      url={url}
      title={
        'Posts and comments that moderators or Reddit removed, of people you watch and that you read, ' +
        "and ones you read that Reddit's pages stopped showing"
      }
      onOpen={onOpen}
    />
  )
}

export function CurrentUserSection({ currentUser, users, historyUrl, connectResult, connectMessage, connecting, onConnect }: {
  currentUser: string | null
  users: Record<string, { unseen: string[]; seen: string[] }>
  historyUrl: string
  connectResult: { success: boolean; user?: string } | null
  connectMessage: string | null
  connecting: boolean
  onConnect: () => void
}) {
  if (currentUser) {
    const userInfo = users[currentUser]
    const unseenIDs = userInfo ? userInfo.unseen : []
    return (
      <UnseenRow
        thing={currentUser}
        isUser={true}
        unseenCount={unseenIDs.length}
        url={historyUrl}
      />
    )
  }
  return (
    <div>
      {connectResult?.success ? (
        <MessageBanner variant="success">✓ Connected as {connectResult.user}!</MessageBanner>
      ) : (
        <>
          <MessageBanner variant="info">
            {connectMessage ||
              'Want to know when your own posts and comments, or ones you follow, are removed? Log in to Reddit in this browser.'}
          </MessageBanner>
          {/* Connect is tab-independent (direct cookie-authenticated fetch),
              so always offer it — the old tab gate left users with no
              button and no path forward when no Reddit tab was open.
              Except in Chrome's and Edge's private windows, whose
              login is never checked with (background.ts). */}
          {!inIncognitoCopy() && (
            <ActionBtn onClick={onConnect} disabled={connecting}>
              {connecting ? 'Connecting...' : 'Connect'}
            </ActionBtn>
          )}
        </>
      )}
    </div>
  )
}
