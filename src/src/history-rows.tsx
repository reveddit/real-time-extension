import { useMemo, type Ref } from 'react'
import styled from '@emotion/styled'
import { getItemFromLocalStorage, FOLLOWED_NOTIFICATION } from './storage'
import {
  CHANGE_TYPE_TEXT,
  COLLAPSED,
  PARENT_REMOVED,
  ChangeForStorage,
  LocalStorageItem,
  getPrettyDate,
  getPrettyTimeLength,
  isComment,
} from './common'
import {
  Card,
  CardHeader,
  CardMeta,
  CardBody,
  CardNote,
  CardActions,
  Badge,
  Button,
  BlueLink,
  MutedLink,
  Author,
  Subreddit,
  PostTitle,
  MdBody,
} from './ui/components'
import { tokens } from './ui/tokens'
import { markdownToHTML } from './ui/markdown'
import { redditItemUrl, revedditItemUrl } from './ui/links'

export interface ChangeRow {
  id: string | null
  action: string
  actionVariant: FilterOption | 'default'
  observedUTC: number
  createdUTC: number
  formattedObserved: string
  formattedObservedFull: string
  timeLength: string
  formattedCreated: string
  contentType: 'comment' | 'post'
  // null for a followed item: nothing stored says who wrote it
  user: string | null
  subreddit: string
  text: string
  body: string
  href: string
  // none for a comment whose post isn't known
  revedditHref: string
  needsResolve: boolean
  seenCount: number | null
}

export type FilterOption = 'removed' | 'deleted' | 'approved' | 'locked' | 'unlocked' | 'collapsed' | 'orphaned'
export type FilterValue = FilterOption[]
export type SortValue = 'observed' | 'delta' | 'created'

const variantFromAction = (action: string): ChangeRow['actionVariant'] => {
  if (action === 'removed') return 'removed'
  if (action === 'user deleted') return 'deleted'
  if (action === 'approved') return 'approved'
  if (action === 'locked') return 'locked'
  if (action === 'unlocked') return 'unlocked'
  if (action === CHANGE_TYPE_TEXT[COLLAPSED]) return 'collapsed'
  if (action === CHANGE_TYPE_TEXT[PARENT_REMOVED]) return 'orphaned'
  return 'default'
}

export const matchesFilter = (row: ChangeRow, filter: FilterValue): boolean => {
  if (filter.length === 0) return true
  return filter.includes(row.actionVariant as FilterOption)
}

// The page can open at one (history.tsx openAt), clear of the window's edge
const RowCard = styled(Card)`
  scroll-margin-top: ${tokens.space.md};
`

export function ChangeCard({
  row,
  isRemovedSince = false,
  onResolve,
  cardRef,
}: {
  row: ChangeRow
  isRemovedSince?: boolean
  onResolve: (id: string) => void
  cardRef?: Ref<HTMLDivElement>
}) {
  const rendered = useMemo(() => {
    if (row.contentType === 'comment') {
      return row.text ? markdownToHTML(row.text) : ''
    }
    return row.body ? markdownToHTML(row.body) : ''
  }, [row.text, row.body, row.contentType])

  const showPostTitle = row.contentType === 'post' && row.text
  const isCollapsed = row.actionVariant === 'collapsed'
  const isOrphaned = row.actionVariant === 'orphaned'
  const bodyIsEmpty = !rendered || rendered.trim() === '' || rendered.trim() === '<p></p>'

  return (
    <RowCard ref={cardRef}>
      <CardHeader>
        <Badge variant={row.actionVariant}>{row.action}</Badge>
        <span style={{ color: 'var(--text-secondary)', fontSize: '0.9em' }}>
          {row.user === null ? (
            `a ${row.contentType} you follow`
          ) : (
            <>
              {row.contentType} by <Author>u/{row.user}</Author>
            </>
          )}
          {row.subreddit ? (
            <>
              {' '}
              in <Subreddit>r/{row.subreddit}</Subreddit>
            </>
          ) : null}
        </span>
      </CardHeader>

      <CardMeta>
        <span title={row.formattedObservedFull}>observed {row.formattedObserved}</span>
        {row.timeLength !== 'n/a' && (
          <span title={row.formattedCreated}>
            {/* When Reddit folded it, or the parent went, isn't known, only when it was first seen so */}
            {isCollapsed ? 'first seen collapsed' : isOrphaned ? 'parent first seen removed' : row.action}{' '}
            {row.timeLength} after creation
          </span>
        )}
        {row.seenCount ? <span>seen {row.seenCount}×</span> : null}
      </CardMeta>

      {showPostTitle && <PostTitle>{row.text}</PostTitle>}

      <CardBody>
        {bodyIsEmpty ? (
          <span style={{ color: 'var(--text-muted)', fontStyle: 'italic' }}>(no body content stored)</span>
        ) : (
          <MdBody className="md-body" dangerouslySetInnerHTML={{ __html: rendered }} />
        )}
      </CardBody>

      {isCollapsed && !isRemovedSince && (
        <CardNote>
          Others see this comment folded in its thread and have to click to read it. You see it open, and so does anyone
          who follows a direct link to it.
        </CardNote>
      )}
      {isOrphaned && !isRemovedSince && (
        <CardNote>
          The comment this one replies to was removed. Others can still read yours, but it's harder to see in the
          thread.
        </CardNote>
      )}

      <CardActions>
        {row.needsResolve ? (
          <Button variant="secondary" onClick={() => onResolve(row.id!)}>
            Open on Reddit ↗
          </Button>
        ) : (
          <BlueLink href={row.href} target="_blank" rel="noreferrer">
            Open on Reddit ↗
          </BlueLink>
        )}
        {row.revedditHref && (
          <MutedLink href={row.revedditHref} target="_blank" rel="noreferrer">
            View on reveddit ↗
          </MutedLink>
        )}
      </CardActions>
    </RowCard>
  )
}

export function toRow(
  change: ChangeForStorage,
  localStorage: Parameters<typeof getItemFromLocalStorage>[3],
): ChangeRow {
  const id = change.getID()
  const observedUTC = change.getObservedUTC() || 0
  // A kind this version doesn't know comes from a newer one, on another computer
  const action = change.getChangeType() || 'changed'
  const seenCount = change.getSeenCount()
  const user = change.user || ''
  const isUser = user !== FOLLOWED_NOTIFICATION
  // Followed items are stored as "other"
  const item = getItemFromLocalStorage(isUser ? user : 'other', isUser, id!, localStorage)
  const contentType: 'comment' | 'post' = isComment(id!) ? 'comment' : 'post'
  let text = ''
  let body = ''
  let subreddit = ''
  let timeLength = 'n/a'
  let formattedCreated = ''
  let createdUTC = 0

  if (item && typeof item !== 'string') {
    const lsi = item as LocalStorageItem
    createdUTC = lsi.getCreatedUTC() || 0
    text = (lsi.getText() || '').trim()
    body = (lsi.getBody?.() || '').trim()
    subreddit = lsi.getSubreddit?.() || ''
    if (createdUTC) {
      timeLength = getPrettyTimeLength(observedUTC - createdUTC) || 'n/a'
      formattedCreated = new Date(createdUTC * 1000).toString()
    }
  }

  if (!text && !body) text = id || ''

  const postId = item && typeof item !== 'string' ? (item as LocalStorageItem).getPostID?.() : undefined
  let href = '#'
  let revedditHref = ''
  let needsResolve = false
  if (isComment(id!)) {
    if (postId) {
      href = redditItemUrl(id!, postId)
      revedditHref = revedditItemUrl(id!, postId, subreddit)
    } else {
      needsResolve = true
    }
  } else {
    href = redditItemUrl(id!)
    revedditHref = revedditItemUrl(id!, undefined, subreddit)
  }

  return {
    id,
    action,
    actionVariant: variantFromAction(action),
    observedUTC,
    createdUTC,
    formattedObserved: getPrettyDate(observedUTC),
    formattedObservedFull: new Date(observedUTC * 1000).toString(),
    timeLength,
    formattedCreated,
    contentType,
    user: isUser ? user : null,
    subreddit,
    text,
    body,
    href,
    revedditHref,
    needsResolve,
    seenCount,
  }
}
