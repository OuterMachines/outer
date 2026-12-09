import { styles as modalSurface } from "#internal/presentation/modal.stylex"
import { styles as p0 } from "#internal/presentation/primitives.stylex"
import { Dialog } from "@astryxdesign/core/Dialog"
import * as stylex from "@stylexjs/stylex"
import { useId, useState } from "react"
import { Button } from "#components/button/button"
import { Icon } from "#components/icon/icon"
import { IconButton } from "#components/icon-button/icon-button"
import { styles as s } from "#components/plugin-folders-dialog/plugin-folders-dialog.stylex"

function containFolderDismissal(dialog: HTMLDialogElement | null) {
  if (dialog === null) return undefined
  const stopEscape = (event: KeyboardEvent) => {
    if (event.key === "Escape") event.stopPropagation()
  }
  dialog.addEventListener("keydown", stopEscape)
  return () => dialog.removeEventListener("keydown", stopEscape)
}

const COPY = {
  folders: {
    title: "Local plugin folders",
    description: "Choose where Outer looks for local plugins.",
    close: "Close local plugin folders",
    group: "Plugin folders",
    icon: "folder",
    empty: "No folders added",
    emptyHint: "Use + to add a plugin folder.",
    add: "Add folder",
    remove: "Remove selected folder",
    refresh: "Refresh folders",
    input: "Folder path",
    placeholder: "/Users/you/Plugins",
    footer: "Removing a folder keeps its installed plugins.",
  },
  marketplaces: {
    title: "Plugin marketplaces",
    description:
      "Add a marketplace by its address, a GitHub repository as owner/name, or a folder's full path. Its plugins run as untrusted plugins.",
    close: "Close plugin marketplaces",
    group: "Plugin marketplaces",
    icon: "store",
    empty: "No marketplaces added",
    emptyHint: "Use + to add a marketplace.",
    add: "Add marketplace",
    remove: "Remove selected marketplace",
    refresh: "Check now",
    input: "Marketplace address",
    placeholder: "https://example.com/plugins/marketplace.json",
    footer:
      "Removing a marketplace keeps its installed plugins, which stop getting updates.",
  },
} as const

export function PluginFoldersDialog({
  kind = "folders",
  open,
  folders,
  pending,
  error,
  onClose,
  onAdd,
  onRemove,
  onRefresh,
}: {
  readonly kind?: keyof typeof COPY
  readonly open: boolean
  readonly folders: ReadonlyArray<{
    readonly id: string
    readonly path: string
    readonly name?: string
    readonly error: string | null
  }>
  readonly pending: boolean
  readonly error?: string
  readonly onClose: () => void
  readonly onAdd: (path: string) => void
  readonly onRemove: (id: string) => void
  readonly onRefresh: () => void
}) {
  const copy = COPY[kind]
  const id = useId()
  const [selected, setSelected] = useState<string>()
  const [adding, setAdding] = useState(false)
  const [path, setPath] = useState("")
  const [submittedAt, setSubmittedAt] = useState<ReadonlyArray<string>>()
  const selectedFolder = folders.find((folder) => folder.id === selected)
  const fresh =
    submittedAt === undefined
      ? undefined
      : folders.find((folder) => !submittedAt.includes(folder.id))
  const added =
    fresh ??
    (path.trim() === ""
      ? undefined
      : folders.find((folder) => folder.path === path.trim()))
  if (added !== undefined && adding) {
    setAdding(false)
    setPath("")
    setSubmittedAt(undefined)
    setSelected(added.id)
  }
  return (
    <Dialog
      ref={containFolderDismissal}
      isOpen={open}
      onOpenChange={(value: boolean) => {
        if (!value && !pending) onClose()
      }}
      purpose={pending ? "required" : "info"}
      padding={0}
      width={480}
      aria-labelledby={id}
      aria-describedby={`${id}-description`}
      xstyle={[modalSurface.surface, p0.floatingCard, s.dialog]}
    >
      <div {...stylex.props(s.content)}>
        <header {...stylex.props(s.header)}>
          <div {...stylex.props(s.heading)}>
            <h2 id={id} {...stylex.props(s.title)}>
              {copy.title}
            </h2>
            <p id={`${id}-description`} {...stylex.props(s.description)}>
              {copy.description}
            </p>
          </div>
          <IconButton
            icon="close"
            label={copy.close}
            native
            size="compact"
            disabled={pending}
            onPress={onClose}
          />
        </header>
        <div {...stylex.props(s.manager)}>
          <div {...stylex.props(s.list)} role="group" aria-label={copy.group}>
            {folders.length === 0 ? (
              <div {...stylex.props(s.empty)}>
                <Icon name={copy.icon} size={24} tone="subtle" />
                <span>{copy.empty}</span>
                <span {...stylex.props(s.hint)}>{copy.emptyHint}</span>
              </div>
            ) : (
              folders.map((folder) => (
                <button
                  key={folder.id}
                  type="button"
                  {...stylex.props(s.row, selected === folder.id && s.selected)}
                  aria-pressed={selected === folder.id}
                  disabled={pending}
                  onClick={() => setSelected(folder.id)}
                >
                  <Icon name={copy.icon} size={22} tone="muted" />
                  <span {...stylex.props(s.folder)}>
                    <span {...stylex.props(s.folderName)}>
                      {folder.name ??
                        folder.path.split(/[\\/]/u).filter(Boolean).at(-1) ??
                        folder.path}
                    </span>
                    <span {...stylex.props(s.folderPath)}>{folder.path}</span>
                    {folder.error ? (
                      <span {...stylex.props(s.folderPath)}>
                        {folder.error}
                      </span>
                    ) : null}
                  </span>
                </button>
              ))
            )}
          </div>
          <div {...stylex.props(s.toolbar)}>
            <div {...stylex.props(s.controls)}>
              <IconButton
                icon="plus"
                label={copy.add}
                size="compact"
                disabled={pending || adding}
                onPress={() => setAdding(true)}
              />
              <span {...stylex.props(s.separator)} />
              <IconButton
                icon="minus"
                label={copy.remove}
                size="compact"
                disabled={pending || !selectedFolder}
                onPress={() => {
                  if (selectedFolder) onRemove(selectedFolder.id)
                }}
              />
            </div>
            <Button
              variant="ghost"
              size="settings"
              disabled={pending}
              onPress={onRefresh}
            >
              {copy.refresh}
            </Button>
          </div>
        </div>
        {adding ? (
          <form
            {...stylex.props(s.addForm)}
            onSubmit={(event) => {
              event.preventDefault()
              if (!path.trim()) return
              setSubmittedAt(folders.map((folder) => folder.id))
              onAdd(path.trim())
            }}
          >
            <label htmlFor={`${id}-path`} {...stylex.props(s.hint)}>
              {copy.input}
            </label>
            <input
              id={`${id}-path`}
              {...stylex.props(s.input, p0.glassField)}
              value={path}
              onChange={(event) => setPath(event.currentTarget.value)}
              placeholder={copy.placeholder}
              autoComplete="off"
              spellCheck={false}
              disabled={pending}
            />
            <div {...stylex.props(s.formActions)}>
              <Button
                size="settings"
                variant="ghost"
                disabled={pending}
                onPress={() => {
                  setAdding(false)
                  setPath("")
                }}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                size="settings"
                variant="native"
                disabled={pending || !path.trim()}
                loading={pending}
              >
                Add
              </Button>
            </div>
          </form>
        ) : null}
        {error ? (
          <p role="alert" {...stylex.props(s.description)}>
            {error}
          </p>
        ) : null}
        <footer {...stylex.props(s.footer)}>
          <p {...stylex.props(s.hint)}>{copy.footer}</p>
          <Button
            size="settings"
            variant="native"
            disabled={pending}
            onPress={onClose}
          >
            Done
          </Button>
        </footer>
      </div>
    </Dialog>
  )
}
