import { styles as s } from "#components/form-dialog/form-dialog.stylex"
import { styles as tabs } from "#components/marketplace-page/marketplace-page.stylex"
import { styles as p0 } from "#internal/presentation/primitives.stylex"
import * as stylex from "@stylexjs/stylex"
import { useId, useState, type ReactNode } from "react"
import {
  FormDialog,
  FormDialogField,
  FormDialogSelect,
} from "#components/form-dialog/form-dialog"
import { Icon } from "#components/icon/icon"
import { IconButton } from "#components/icon-button/icon-button"
import { LogoLoader } from "#components/logo-loader/logo-loader"
import { SettingsRow } from "#components/settings-row/settings-row"
import { type UiIconName } from "#icons/types"

export interface CreateSpaceDraft {
  readonly kind: "space"
  readonly displayName: string
  readonly description: string
}

export interface CreateSpaceFolderOption {
  readonly id: string
  readonly label: string
  readonly detail: string
  readonly icon: UiIconName
}

export interface CreateSpacePluginOption {
  readonly id: string
  readonly label: string
  readonly description: string
  readonly default: boolean
}

export function CreateSpaceDialog({
  avatar,
  folders = [],
  plugins = [],
  pluginsLoading = false,
  pluginsError,
  models,
  pending,
  error,
  onClose,
  onSubmit,
}: {
  readonly avatar?: ReactNode
  readonly folders?: ReadonlyArray<CreateSpaceFolderOption>
  readonly plugins?: ReadonlyArray<CreateSpacePluginOption>
  readonly pluginsLoading?: boolean
  readonly pluginsError?: string
  readonly models?: ReactNode
  readonly pending: boolean
  readonly error?: string
  readonly onClose: () => void
  readonly onSubmit: (
    draft: CreateSpaceDraft,
    folderIds: ReadonlyArray<string>,
    pluginIds: ReadonlyArray<string> | undefined,
  ) => void
}) {
  const id = useId()
  const [name, setName] = useState("")
  const [description, setDescription] = useState("")
  const [folderIds, setFolderIds] = useState<ReadonlyArray<string>>([])
  const [addingFolder, setAddingFolder] = useState(false)
  const [section, setSection] = useState<"general" | "plugins" | "models">(
    "general",
  )
  const [chosenPlugins, setChosenPlugins] = useState<ReadonlyArray<string>>()
  const pluginIds =
    chosenPlugins ??
    plugins.filter((plugin) => plugin.default).map((plugin) => plugin.id)
  const [pluginQuery, setPluginQuery] = useState("")
  const [pluginState, setPluginState] = useState<"all" | "on" | "off">("all")
  const pluginNeedle = pluginQuery.trim().toLowerCase()
  const shownPlugins = plugins.filter(
    (plugin) =>
      (pluginState === "all" ||
        (pluginState === "on") === pluginIds.includes(plugin.id)) &&
      (pluginNeedle === "" ||
        plugin.label.toLowerCase().includes(pluginNeedle) ||
        plugin.description.toLowerCase().includes(pluginNeedle)),
  )
  const chosen = folderIds.flatMap(
    (folderId) => folders.find((item) => item.id === folderId) ?? [],
  )
  const available = folders.filter((item) => !folderIds.includes(item.id))
  return (
    <FormDialog
      title={
        section === "plugins"
          ? "Plugins"
          : section === "models"
            ? "Agents and models"
            : "General"
      }
      navigation={{
        label: "New Space",
        items: [
          { id: "general", label: "General", icon: "settings" },
          { id: "plugins", label: "Plugins", icon: "plugins" },
          { id: "models", label: "Agents and models", icon: "bot" },
        ],
        selected: section,
        onSelect: (id) => {
          if (id === "general" || id === "plugins" || id === "models")
            setSection(id)
        },
      }}
      busy={pending}
      pending={pending}
      ready={name.trim() !== ""}
      submitLabel="Create Space"
      error={error}
      onClose={onClose}
      onSubmit={() =>
        onSubmit(
          {
            kind: "space",
            displayName: name.trim(),
            description: description.trim(),
          },
          folderIds,
          chosenPlugins,
        )
      }
    >
      {section === "general" ? (
        <>
          <FormDialogField label="Name">
            <div {...stylex.props(s.input, p0.glassField, s.inputGroup)}>
              {avatar}
              <input
                id={`${id}-name`}
                {...stylex.props(s.bareInput)}
                aria-label="Name"
                value={name}
                required
                autoComplete="off"
                spellCheck={false}
                placeholder="Design studio"
                data-autofocus
                onChange={(event) => setName(event.currentTarget.value)}
              />
            </div>
          </FormDialogField>
          <FormDialogField
            label="Description"
            optional
            htmlFor={`${id}-description`}
          >
            <textarea
              id={`${id}-description`}
              {...stylex.props(s.input, p0.glassField, s.textarea)}
              value={description}
              placeholder="What is this Space for?"
              onChange={(event) => setDescription(event.currentTarget.value)}
            />
          </FormDialogField>
          <div {...stylex.props(s.field)}>
            <div {...stylex.props(s.sectionHeader)}>
              <span {...stylex.props(s.label)}>
                Folders
                <span {...stylex.props(s.optional)}> (optional)</span>
              </span>
              <IconButton
                icon="plus"
                label="Add folder"
                native
                size="compact"
                disabled={pending}
                onPress={() => setAddingFolder(!addingFolder)}
              />
            </div>
            <div {...stylex.props(s.box)} role="group" aria-label="Folders">
              {chosen.length === 0 ? (
                <div {...stylex.props(s.dropZone)}>
                  <Icon name="folder" size={18} tone="subtle" />
                  <span>Add folders, repositories or services</span>
                </div>
              ) : (
                chosen.map((folder) => (
                  <div key={folder.id} {...stylex.props(s.listRow)}>
                    <span {...stylex.props(s.listTile)} aria-hidden="true">
                      <Icon name={folder.icon} size={14} tone="inherit" />
                    </span>
                    <span {...stylex.props(s.listText)}>
                      <span {...stylex.props(s.listName)}>{folder.label}</span>
                      <span {...stylex.props(s.listDetail)}>
                        {folder.detail}
                      </span>
                    </span>
                    <IconButton
                      icon="close"
                      label={`Remove ${folder.label}`}
                      size="compact"
                      disabled={pending}
                      onPress={() =>
                        setFolderIds(
                          folderIds.filter((value) => value !== folder.id),
                        )
                      }
                    />
                  </div>
                ))
              )}
            </div>
            {addingFolder && available.length === 0 ? (
              <span {...stylex.props(s.hint)}>
                {folders.length === 0
                  ? "You have no folders yet. Add one from the Folders page."
                  : "Every folder is already added."}
              </span>
            ) : null}
            {addingFolder && available.length > 0 ? (
              <FormDialogSelect
                label="Add folder"
                value=""
                disabled={pending}
                choices={available.map((item) => ({
                  value: item.id,
                  label: `${item.label} · ${item.detail}`,
                }))}
                onValueChange={(value) => {
                  setFolderIds([...folderIds, value])
                  setAddingFolder(false)
                }}
              />
            ) : null}
          </div>
        </>
      ) : null}
      {section === "plugins" && pluginsLoading ? (
        <div {...stylex.props(s.paneState)}>
          <LogoLoader label="Loading plugins" size={40} />
        </div>
      ) : null}
      {section === "plugins" &&
      !pluginsLoading &&
      pluginsError !== undefined ? (
        <div {...stylex.props(s.paneState)}>
          <span {...stylex.props(s.hint)}>{pluginsError}</span>
        </div>
      ) : null}
      {section === "plugins" &&
      !pluginsLoading &&
      pluginsError === undefined ? (
        <div {...stylex.props(s.field)}>
          <span {...stylex.props(s.hint)}>
            The Space starts with the plugins turned on here. You can change
            them later.
          </span>
          <div {...stylex.props(s.filterRow)}>
            <div
              {...stylex.props(
                s.input,
                p0.glassField,
                s.inputGroup,
                s.filterSearch,
              )}
            >
              <Icon name="search" size={14} tone="muted" />
              <input
                {...stylex.props(s.bareInput)}
                type="search"
                aria-label="Filter plugins"
                placeholder="Filter plugins"
                value={pluginQuery}
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => setPluginQuery(event.currentTarget.value)}
              />
            </div>
            <div role="tablist" aria-label="Show plugins">
              {(
                [
                  ["all", `All ${plugins.length}`],
                  ["on", `On ${pluginIds.length}`],
                  ["off", `Off ${plugins.length - pluginIds.length}`],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={pluginState === id}
                  {...stylex.props(
                    tabs.tab,
                    pluginState === id && tabs.tabSelected,
                  )}
                  onClick={() => setPluginState(id)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
          <div {...stylex.props(s.box)} role="group" aria-label="Plugins">
            {shownPlugins.length === 0 ? (
              <div {...stylex.props(s.dropZone)}>No plugins match.</div>
            ) : null}
            {shownPlugins.map((plugin) => (
              <SettingsRow
                key={plugin.id}
                variant="page"
                title={plugin.label}
                description={plugin.description || undefined}
                control={{
                  kind: "switch",
                  checked: pluginIds.includes(plugin.id),
                  onChange: (checked) =>
                    setChosenPlugins(
                      checked
                        ? [...pluginIds, plugin.id]
                        : pluginIds.filter((value) => value !== plugin.id),
                    ),
                }}
              />
            ))}
          </div>
        </div>
      ) : null}
      {section === "models" ? models : null}
    </FormDialog>
  )
}
