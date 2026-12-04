import { styles as card } from "#components/plugin-card/plugin-card.stylex"
import { styles as s0 } from "#components/folder-card/folder-card.stylex"
import * as stylex from "@stylexjs/stylex"
import {
  DeleteConfirmation,
  type DeleteConfirmationProps,
} from "#components/delete-confirmation/delete-confirmation"
import { PluginMark } from "#components/plugin-mark/plugin-mark"
import {
  PopupMenu,
  type PopupMenuItem,
} from "#components/popup-menu/popup-menu"
import { Text } from "#components/text/text"
import { type UiIconName } from "#icons/types"

export function FolderCard({
  name,
  detail,
  icon,
  menu,
  pending = false,
  onOpen,
  confirmation,
}: {
  readonly name: string
  readonly detail: string
  readonly icon: UiIconName
  readonly menu: ReadonlyArray<PopupMenuItem>
  readonly pending?: boolean
  readonly onOpen?: () => void
  readonly confirmation?: DeleteConfirmationProps
}) {
  return (
    <div
      {...stylex.props(card.card, confirmation !== undefined && s0.confirming)}
      role={confirmation === undefined ? "group" : "alertdialog"}
      aria-label={name}
    >
      <PluginMark icon={icon} size={42} />
      {confirmation === undefined ? (
        <>
          <span {...stylex.props(card.copy)}>
            {onOpen === undefined ? (
              <Text size="caption" truncate>
                {name}
              </Text>
            ) : (
              <button
                type="button"
                {...stylex.props(card.name)}
                onClick={onOpen}
                disabled={pending}
              >
                {name}
              </button>
            )}
            <Text size="micro" tone="subtle" truncate>
              {detail}
            </Text>
          </span>
          <PopupMenu
            label={`${name} actions`}
            triggerIcon="more"
            presentation="row"
            disabled={pending}
            items={menu}
          />
        </>
      ) : (
        <DeleteConfirmation {...confirmation} pending={pending} />
      )}
    </div>
  )
}
