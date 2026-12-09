import { styles as s0 } from "#components/folder-table/folder-table.stylex"
import * as stylex from "@stylexjs/stylex"
import { DeleteConfirmation } from "#components/delete-confirmation/delete-confirmation"
import { Icon } from "#components/icon/icon"
import {
  PopupMenu,
  type PopupMenuItem,
} from "#components/popup-menu/popup-menu"
import { type UiIconName } from "#icons/types"

export interface FolderTableRow {
  readonly id: string
  readonly name: string
  readonly icon: UiIconName
  readonly kind: string
  readonly spaces: string
  readonly note?: string | undefined
  readonly menu: ReadonlyArray<PopupMenuItem>
  readonly onOpen?: () => void
  readonly confirmation?: {
    readonly message: string
    readonly detail: string
    readonly confirmLabel: string
    readonly onConfirm: () => void
    readonly onCancel: () => void
  }
}

export function FolderTable({
  label,
  rows,
  pending = false,
}: {
  readonly label: string
  readonly rows: ReadonlyArray<FolderTableRow>
  readonly pending?: boolean
}) {
  return (
    <div {...stylex.props(s0.table)} role="table" aria-label={label}>
      <div {...stylex.props(s0.row, s0.headerRow)} role="row">
        <span {...stylex.props(s0.heading)} role="columnheader">
          Name
        </span>
        <span {...stylex.props(s0.heading)} role="columnheader">
          Kind
        </span>
        <span {...stylex.props(s0.heading, s0.wide)} role="columnheader">
          Spaces
        </span>
        <span role="columnheader" aria-label="Actions" />
      </div>
      {rows.map((row) => {
        const confirming = row.confirmation !== undefined
        return (
          <div
            key={row.id}
            {...stylex.props(
              s0.row,
              s0.bodyRow,
              row.onOpen !== undefined &&
                !pending &&
                !confirming &&
                s0.openable,
              confirming && s0.confirmRow,
            )}
            role="row"
            onClick={pending || confirming ? undefined : row.onOpen}
          >
            <span {...stylex.props(s0.nameCell)} role="cell">
              <span {...stylex.props(s0.tile)} aria-hidden="true">
                <Icon name={row.icon} size={16} tone="inherit" />
              </span>
              <span {...stylex.props(s0.nameStack)}>
                {row.onOpen === undefined || confirming ? (
                  <span {...stylex.props(s0.name)}>{row.name}</span>
                ) : (
                  <button
                    type="button"
                    {...stylex.props(s0.name, s0.nameButton)}
                    disabled={pending}
                    onClick={(event) => {
                      event.stopPropagation()
                      row.onOpen?.()
                    }}
                  >
                    {row.name}
                  </button>
                )}
                {row.note === undefined ? null : (
                  <span {...stylex.props(s0.note)}>{row.note}</span>
                )}
              </span>
            </span>
            <span {...stylex.props(s0.cell)} role="cell">
              {row.kind}
            </span>
            <span {...stylex.props(s0.cell, s0.wide)} role="cell">
              {row.spaces}
            </span>
            <span
              {...stylex.props(s0.actions)}
              role="cell"
              onClick={(event) => event.stopPropagation()}
            >
              {confirming ? null : (
                <PopupMenu
                  label={`${row.name} actions`}
                  triggerIcon="more"
                  presentation="row"
                  disabled={pending}
                  items={row.menu}
                />
              )}
            </span>
            {row.confirmation === undefined ? null : (
              <span {...stylex.props(s0.confirmLine)}>
                <DeleteConfirmation {...row.confirmation} pending={pending} />
              </span>
            )}
          </div>
        )
      })}
    </div>
  )
}
