import { styles as s0 } from "#components/activity-table/activity-table.stylex"
import { styles as s1 } from "#internal/presentation/activity.stylex"
import { styles as s2 } from "#internal/presentation/primitives.stylex"
import * as stylex from "@stylexjs/stylex"
import { IconButton } from "#components/icon-button/icon-button"
import { Stack } from "#components/stack/stack"
import { Avatar } from "#components/avatar/avatar"
import { type UiSignal } from "#internal/presentation/types"
import { StatusBadge } from "#components/status-badge/status-badge"

export interface ActivityRowPresentation {
  readonly id: string
  readonly title: string
  readonly avatar?: string
  readonly context: string
  readonly status: { readonly signal: UiSignal; readonly label: string }
  readonly activity: string
  readonly workers: string
  readonly tokens: string
  readonly cost: string
  readonly elapsed: string
}

export interface ActivityTableProps {
  readonly label: string
  readonly itemLabel?: string
  readonly contextLabel?: string
  readonly rows: readonly ActivityRowPresentation[]
  readonly selected?: string
  readonly onOpen: (id: string) => void
  readonly onSettle?: (id: string) => void
  readonly onSnooze?: (id: string) => void
}

export function ActivityTable({
  label,
  itemLabel = "Item",
  contextLabel = "Context",
  rows,
  selected,
  onOpen,
  onSettle,
  onSnooze,
}: ActivityTableProps) {
  const hasActions = onSettle !== undefined || onSnooze !== undefined
  return (
    <div
      {...stylex.props(s0.scroll)}
      role="region"
      aria-label={label}
      tabIndex={0}
    >
      <table {...stylex.props(s0.table)} aria-label={label}>
        <thead>
          <tr {...stylex.props(s0.header)}>
            <th {...stylex.props(s0.heading, s0.titleColumn)} scope="col">
              {itemLabel}
            </th>
            <th {...stylex.props(s0.heading, s0.contextColumn)} scope="col">
              {contextLabel}
            </th>
            <th {...stylex.props(s0.heading, s0.statusColumn)} scope="col">
              Status
            </th>
            <th {...stylex.props(s0.heading)} scope="col">
              Current activity
            </th>
            <th {...stylex.props(s0.heading, s0.numberColumn)} scope="col">
              Workers
            </th>
            <th {...stylex.props(s0.heading, s0.tokensColumn)} scope="col">
              Tokens
            </th>
            <th {...stylex.props(s0.heading, s0.numberColumn)} scope="col">
              Cost
            </th>
            <th {...stylex.props(s0.heading, s0.numberColumn)} scope="col">
              Elapsed
            </th>
            {hasActions ? (
              <th {...stylex.props(s0.heading, s0.actionsColumn)} scope="col">
                Actions
              </th>
            ) : null}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr
              key={row.id}
              {...stylex.props(s0.row, selected === row.id && s1.selected)}
            >
              <td {...stylex.props(s0.cell, s0.titleColumn)}>
                <button
                  {...stylex.props(s0.title)}
                  type="button"
                  aria-current={selected === row.id ? "true" : undefined}
                  onClick={() => onOpen(row.id)}
                >
                  <Avatar
                    name={row.context}
                    src={row.avatar}
                    size="small"
                    decorative
                  />
                  <span {...stylex.props(s2.truncate)}>{row.title}</span>
                </button>
              </td>
              <td {...stylex.props(s0.cell)}>{row.context}</td>
              <td {...stylex.props(s0.cell)}>
                <StatusBadge
                  signal={row.status.signal}
                  label={row.status.label}
                />
              </td>
              <td {...stylex.props(s0.cell)} title={row.activity}>
                {row.activity}
              </td>
              <td {...stylex.props(s0.cell, s0.numberColumn)}>{row.workers}</td>
              <td {...stylex.props(s0.cell, s0.tokensColumn)}>{row.tokens}</td>
              <td {...stylex.props(s0.cell, s0.numberColumn)}>{row.cost}</td>
              <td {...stylex.props(s0.cell, s0.numberColumn)}>{row.elapsed}</td>
              {hasActions ? (
                <td {...stylex.props(s0.cell)}>
                  <Stack direction="row" gap="none">
                    {onSettle === undefined ? null : (
                      <IconButton
                        icon="check"
                        size="compact"
                        label={`Settle ${row.title}`}
                        onPress={() => onSettle(row.id)}
                      />
                    )}
                    {onSnooze === undefined ? null : (
                      <IconButton
                        icon="clock"
                        size="compact"
                        label={`Snooze ${row.title}`}
                        onPress={() => onSnooze(row.id)}
                      />
                    )}
                  </Stack>
                </td>
              ) : null}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
