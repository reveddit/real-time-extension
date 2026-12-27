import styled from '@emotion/styled'
import type { ChangeRow, FilterOption, FilterValue, SortValue } from './history-rows'
import { BADGE_COLORS } from './ui/components'
import { tokens } from './ui/tokens'

// Above the history: a button for each kind of action in it, which shows that
// kind, alone or with others chosen, and the order they're listed in

// Each kind's name, in the order of the buttons
const KINDS: Record<FilterOption, string> = {
  removed: 'Removed',
  deleted: 'User deleted',
  locked: 'Locked',
  unlocked: 'Unlocked',
  collapsed: 'Collapsed',
  orphaned: 'Parent removed',
  approved: 'Approved',
}

const SORTS: Record<SortValue, string> = {
  observed: 'Newest action',
  created: 'Newest post or comment',
  delta: 'Longest time to action',
}

// The order goes at the right end, or on a line of its own from the left
const Bar = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: ${tokens.space.md} ${tokens.space.lg};
  margin-bottom: ${tokens.space.lg};
  font-size: 13px;
`

const Kinds = styled.div`
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
`

// Blue when chosen, as Reveddit's own things are. Its dot has the color of
// the kind's label on the cards, so a removal's is red (the user, 12-24).
const Kind = styled.button`
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 10px;
  background: none;
  border: 1px solid var(--border-light);
  border-radius: ${tokens.radius.pill};
  color: var(--text-primary);
  cursor: pointer;
  &:hover {
    background: var(--bg-surface-hover);
  }
  &:focus-visible {
    outline: 2px solid var(--input-focus);
    outline-offset: 2px;
  }
  & span {
    color: var(--text-secondary);
    font-variant-numeric: tabular-nums;
  }
  &[aria-pressed='true'] {
    background: var(--note-bg);
    border-color: var(--link);
  }
  &[aria-pressed='true'] span {
    color: inherit;
  }
`

const Dot = styled.i`
  width: 8px;
  height: 8px;
  border-radius: 50%;
`

const Sort = styled.label`
  display: flex;
  align-items: center;
  gap: ${tokens.space.sm};
  color: var(--text-secondary);
`

export function HistoryControls({
  rows,
  filter,
  setFilter,
  sort,
  setSort,
}: {
  rows: ChangeRow[]
  filter: FilterValue
  setFilter: (filter: FilterValue) => void
  sort: SortValue
  setSort: (sort: SortValue) => void
}) {
  // A kind the history has none of has no button, unless it's chosen
  const kinds = (Object.keys(KINDS) as FilterOption[])
    .map(kind => ({ kind, count: rows.filter(row => row.actionVariant === kind).length }))
    .filter(({ kind, count }) => count > 0 || filter.includes(kind))
  if (rows.length === 0 || (rows.length === 1 && kinds.length < 2)) return null
  const toggle = (kind: FilterOption) =>
    setFilter(filter.includes(kind) ? filter.filter(chosen => chosen !== kind) : [...filter, kind])

  return (
    <Bar>
      {kinds.length > 1 && (
        <Kinds role="group" aria-label="Show">
          <Kind aria-pressed={filter.length === 0} onClick={() => setFilter([])}>
            All <span>{rows.length.toLocaleString('en-US')}</span>
          </Kind>
          {kinds.map(({ kind, count }) => (
            <Kind key={kind} aria-pressed={filter.includes(kind)} onClick={() => toggle(kind)}>
              <Dot style={{ background: BADGE_COLORS[kind][1] }} />
              {KINDS[kind]} <span>{count.toLocaleString('en-US')}</span>
            </Kind>
          ))}
        </Kinds>
      )}
      <Sort>
        Sort by
        <select value={sort} onChange={e => setSort(e.target.value as SortValue)}>
          {Object.entries(SORTS).map(([value, name]) => (
            <option key={value} value={value}>
              {name}
            </option>
          ))}
        </select>
      </Sort>
    </Bar>
  )
}
