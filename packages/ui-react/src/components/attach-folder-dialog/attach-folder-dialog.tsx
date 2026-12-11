import { styles as modalSurface } from "#internal/presentation/modal.stylex"
import { styles as p0 } from "#internal/presentation/primitives.stylex"
import { Dialog } from "@astryxdesign/core/Dialog"
import * as stylex from "@stylexjs/stylex"
import { useId, useState } from "react"
import { Button } from "#components/button/button"
import { ChoiceInput } from "#components/form-field/form-field"
import { Icon } from "#components/icon/icon"
import { IconButton } from "#components/icon-button/icon-button"
import { ToggleList } from "#components/toggle-list/toggle-list"
import { styles as s } from "#components/plugin-folders-dialog/plugin-folders-dialog.stylex"

export interface AttachableFolder {
  readonly id: string
  readonly label: string
  readonly detail?: string
  readonly spaceIds: ReadonlyArray<string>
}

export interface FolderAttachmentDraft {
  readonly folderId: string
  readonly attach: ReadonlyArray<string>
  readonly detach: ReadonlyArray<string>
}

const spacesFor = (
  folder: AttachableFolder | undefined,
  includeSpaceId: string | undefined,
) =>
  folder === undefined
    ? []
    : includeSpaceId === undefined || folder.spaceIds.includes(includeSpaceId)
      ? folder.spaceIds
      : [...folder.spaceIds, includeSpaceId]

export function AttachFolderDialog({
  open,
  folders,
  spaces,
  initialFolderId,
  includeSpaceId,
  pending,
  loading,
  error,
  onClose,
  onSubmit,
}: {
  readonly open: boolean
  readonly folders: ReadonlyArray<AttachableFolder>
  readonly spaces: ReadonlyArray<{
    readonly id: string
    readonly label: string
    readonly avatar?: string
  }>
  readonly initialFolderId?: string
  readonly includeSpaceId?: string
  readonly pending: boolean
  readonly loading: boolean
  readonly error?: string
  readonly onClose: () => void
  readonly onSubmit: (draft: FolderAttachmentDraft) => void
}) {
  const id = useId()
  const [folderId, setFolderId] = useState(initialFolderId)
  const folder = folders.find((entry) => entry.id === folderId)
  const [edited, setEdited] = useState<{
    readonly folderId: string | undefined
    readonly spaceIds: ReadonlyArray<string>
  }>()
  const spaceIds =
    edited !== undefined && edited.folderId === folderId
      ? edited.spaceIds
      : spacesFor(folder, includeSpaceId)
  const attach = spaceIds.filter(
    (spaceId) => !(folder?.spaceIds ?? []).includes(spaceId),
  )
  const detach = (folder?.spaceIds ?? []).filter(
    (spaceId) => !spaceIds.includes(spaceId),
  )
  const changed = attach.length > 0 || detach.length > 0
  const choices = folders.filter(
    (entry) =>
      entry.id === folderId ||
      initialFolderId !== undefined ||
      includeSpaceId === undefined ||
      !entry.spaceIds.includes(includeSpaceId),
  )
  const setSpaces = (next: ReadonlyArray<string>) =>
    setEdited({ folderId, spaceIds: next })
  return (
    <Dialog
      isOpen={open}
      onOpenChange={(value: boolean) => {
        if (!value && !pending) onClose()
      }}
      purpose={pending ? "required" : "info"}
      padding={0}
      width={520}
      aria-labelledby={id}
      aria-describedby={`${id}-description`}
      xstyle={[modalSurface.surface, p0.floatingCard, s.dialog]}
    >
      <form
        {...stylex.props(s.content)}
        aria-busy={pending}
        onSubmit={(event) => {
          event.preventDefault()
          if (pending || folderId === undefined || !changed) return
          onSubmit({ folderId, attach, detach })
        }}
      >
        <header {...stylex.props(s.header)}>
          <div {...stylex.props(s.heading)}>
            <h2 id={id} {...stylex.props(s.title)}>
              {initialFolderId !== undefined && folder !== undefined
                ? `Edit Spaces for ${folder.label}`
                : "Attach a folder"}
            </h2>
            <p id={`${id}-description`} {...stylex.props(s.description)}>
              Choose the Spaces that can use this folder.
            </p>
          </div>
          <IconButton
            icon="close"
            label="Close attach folder"
            native
            size="compact"
            disabled={pending}
            onPress={onClose}
          />
        </header>
        {initialFolderId === undefined ? (
          <ChoiceInput
            presentation="settings-page"
            label="Folder"
            value={folderId ?? ""}
            disabled={pending || loading || choices.length === 0}
            choices={choices.map((entry) => ({
              value: entry.id,
              label: entry.label,
            }))}
            onValueChange={(value) => {
              setFolderId(value)
            }}
          />
        ) : null}
        {!loading && choices.length === 0 ? (
          <p {...stylex.props(s.hint)}>
            Every folder in your account is already attached here. Create a new
            one instead.
          </p>
        ) : null}
        {folder === undefined ? (
          <div {...stylex.props(s.manager)}>
            <div {...stylex.props(s.empty)}>
              <Icon name="folder" size={22} tone="subtle" />
              <span>{loading ? "Loading folders" : "Choose a folder"}</span>
            </div>
          </div>
        ) : (
          <ToggleList
            key={folder.id}
            label="Spaces"
            noun={{ one: "Space", many: "Spaces" }}
            emptyIcon="spaces"
            items={spaces.map((space) => ({
              id: space.id,
              title: space.label,
              icon: "spaces",
              avatar: { src: space.avatar },
              enabled: spaceIds.includes(space.id),
            }))}
            pending={pending}
            onToggle={(ids, on) =>
              setSpaces(
                on
                  ? [
                      ...spaceIds,
                      ...ids.filter((value) => !spaceIds.includes(value)),
                    ]
                  : spaceIds.filter((value) => !ids.includes(value)),
              )
            }
          />
        )}
        {error === undefined ? null : (
          <p role="alert" {...stylex.props(s.description)}>
            {error}
          </p>
        )}
        <footer {...stylex.props(s.footer)}>
          <span />
          <div {...stylex.props(s.formActions)}>
            <Button
              variant="ghost"
              size="settings"
              disabled={pending}
              onPress={onClose}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              variant="native"
              size="settings"
              loading={pending}
              disabled={pending || folder === undefined || !changed}
            >
              {pending ? "Saving…" : "Save"}
            </Button>
          </div>
        </footer>
      </form>
    </Dialog>
  )
}
