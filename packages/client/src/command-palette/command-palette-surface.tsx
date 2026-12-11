import {
  useAction,
  useCommandRegistration,
  useResource,
  useViewState,
} from "@outer/constellation/react-dom"
import {
  AppSidebarHideToggleCommand,
  AppSidebarToggleAction,
  AppSidebarToggleCommand,
} from "#internal/app-sidebar-command"
import { SettingsOpenCommand } from "#internal/settings-command"
import { FindOpenCommand } from "#internal/find-command"
import {
  useOuterClientCommandShortcut,
  useOuterClientCommandShortcuts,
} from "#internal/command-shortcut-presentation"

import {
  APP_SETTINGS_NAVIGATION,
  OuterClientApplicationRoot,
  PINNED_SPACE_ID,
} from "#application-root"
import { JoinSharedSpaceDialog } from "#space-sharing-settings"
import {
  AvatarInput,
  CreateSpaceDialog,
  FindLayer,
  SpaceSwitcher,
  type CommandPaletteItem,
  type SpaceSwitcherItem,
} from "@outer/ui-react"
import { useMemo, useState } from "react"
import { SpacePolicyFields, readSpaceAvatar } from "#space-message-actions"
import { Effect, Option, Schema, type Types } from "effect"
import type { SpaceExecutionSetup } from "@outer/gate/contracts/space-messages"
import type { SpaceExecutionDefaults } from "@outer/gate/contracts/execution-selection"
import {
  AccountFoldersResource,
  CreateAction,
  CreationCatalogResource,
  ChooseCreationFolderAction,
  type CreationCatalog,
  type CreationInput,
} from "#creation-data"
import { APP_SETTINGS_SEARCH_INDEX } from "#internal/app-settings-contract"
import {
  ALL_FOLDER_KINDS,
  OuterAccountFolders,
  OuterCreateFolderDialog,
} from "#account-folders"
import type { FolderUploadSelection } from "#internal/folder-upload"
import { OuterPluginsResource } from "#internal/plugins"
import { useOuterClientPreparedAppearance } from "#internal/application-appearance"
import {
  OuterCommandPaletteViewState,
  PaletteOpenAction,
  PaletteOpenCommand,
  SpaceSelectAction,
  SpaceSwitchCommands,
  SpaceSwitcherNextCommand,
  SpaceSwitcherPreviousCommand,
} from "#internal/command-palette"
import type { OuterClientRootSurfaceInput } from "#internal/client-root-contract"
import {
  useOuterClientRouteComputersSelection,
  useOuterClientRoutePluginsSelection,
  useOuterClientRouteSettingsSection,
  useOuterClientRouteSpaceSettingsSection,
  useOuterClientRouteSpace,
  useOuterClientLastRouteSpace,
  useOuterClientRouteCreateFolderSpace,
  useOuterClientRouteAttachFolderSpace,
} from "#internal/route-projection"
import { useOuterRootViewNavigation } from "#internal/root-view-navigation"
import { OuterSetupMainResource } from "#internal/setup"
import {
  SpaceActivityResource,
  SpaceExecutionSettingsResource,
} from "#internal/space-thread"
import {
  orderSpaces,
  readSpaceOrder,
  reorderedSpaces,
  writeSpaceOrder,
} from "#internal/space-order"
import {
  readSpaceSeen,
  settleSpaceSeen,
  spaceUnread,
  writeSpaceSeen,
} from "#internal/space-unread"
import {
  OUTER_DEFAULT_IDENTITY_COLOR_ID,
  OuterIdentityColorIdSchema,
  identityColorValue,
} from "#internal/identity-palette"
import { SPACE_EXECUTION_DEFAULTS_SCHEMA_VERSION } from "@outer/gate/contracts/execution-selection"

const selectPalette = (snapshot: {
  readonly value: typeof OuterCommandPaletteViewState.state.Type
}) => snapshot.value

function SpaceSwitchCommandRegistration(props: {
  readonly command: (typeof SpaceSwitchCommands)[number]
  readonly itemId: string
}) {
  useCommandRegistration(props.command, {
    input: { version: 1, itemId: props.itemId },
    enabled: true,
    priority: 0,
  })
  return null
}

function SpaceSwitcherLayer(props: {
  readonly items: ReadonlyArray<SpaceSwitcherItem>
  readonly currentItemId: string | undefined
  readonly switcherItemId: string | undefined
  readonly onCommit: (itemId: string) => void
  readonly onClose: () => void
}) {
  const { items, currentItemId, switcherItemId, onCommit, onClose } = props
  const itemIds = items.map((item) => item.id)
  useCommandRegistration(SpaceSwitcherNextCommand, {
    input: { version: 1, itemIds, currentItemId, direction: 1 },
    enabled: items.length > 1,
    priority: 0,
  })
  useCommandRegistration(SpaceSwitcherPreviousCommand, {
    input: { version: 1, itemIds, currentItemId, direction: -1 },
    enabled: items.length > 1,
    priority: 0,
  })
  return (
    <SpaceSwitcher
      items={items}
      selectedItemId={switcherItemId}
      onCommit={onCommit}
      onCancel={onClose}
    />
  )
}

export function OuterCommandPaletteSurface(props: {
  readonly input: OuterClientRootSurfaceInput
}) {
  const [createOpen, setCreateOpen] = useState(false)
  const [createMode, setCreateMode] = useState<"space" | "folder">("space")
  const [dropped, setDropped] = useState<FolderUploadSelection>()
  const [foldersOpen, setFoldersOpen] = useState(false)
  const [folderKind, setFolderKind] = useState(ALL_FOLDER_KINDS)
  const [refreshKey, setRefreshKey] = useState(0)
  const creation = useAction(CreateAction)
  const folderPath = useAction(ChooseCreationFolderAction)
  const [previousFolder, setPreviousFolder] = useState(folderPath.state.latest)
  const [previousCreation, setPreviousCreation] = useState(
    creation.state.latest,
  )
  const catalog = useResource(CreationCatalogResource, {
    refreshKey: `${refreshKey}:0`,
  })
  const creationCatalog =
    catalog.status === "ready" || catalog.status === "refreshing"
      ? catalog.value
      : undefined
  const pendingCreation =
    creation.state.active.length > 0 || creation.state.queued.length > 0
  const identity = useResource(OuterSetupMainResource, {
    version: 1,
    refreshKey: "workspace",
    identityOnly: true,
  })
  const main =
    identity.status === "ready" || identity.status === "refreshing"
      ? identity.value
      : undefined
  const spaceActivity = useResource(SpaceActivityResource, { version: 1 })
  const activity =
    spaceActivity.status === "ready" || spaceActivity.status === "refreshing"
      ? spaceActivity.value
      : undefined
  const [spaceSeen, setSpaceSeen] = useState(readSpaceSeen)
  const catalogItems =
    creationCatalog?.spaces.map((space) => ({
      ...props.input.items.find((item) => item.id === space.slug),
      id: space.slug,
      label: space.displayName,
      description: space.description ?? undefined,
      avatar: space.spaceAvatar ?? undefined,
      color: identityColorValue(
        Option.getOrUndefined(
          Schema.decodeUnknownOption(OuterIdentityColorIdSchema)(
            space.spaceColor,
          ),
        ),
      ),
    })) ??
    props.input.items.map((item) =>
      item.id === main?.slug
        ? { ...item, label: main.name, avatar: main.avatar ?? undefined }
        : item,
    )
  const listedItems =
    main && !catalogItems.some((item) => item.id === main.slug)
      ? [
          {
            id: main.slug,
            label: main.name,
            avatar: main.avatar ?? undefined,
          },
          ...catalogItems,
        ]
      : catalogItems
  const commandShortcuts = useOuterClientCommandShortcuts()
  const [spaceOrder, setSpaceOrder] = useState(readSpaceOrder)
  const reorderSpaces = (moved: ReadonlyArray<string>) => {
    const next = reorderedSpaces({ order: spaceOrder, moved })
    setSpaceOrder(next)
    writeSpaceOrder(next)
  }
  const items = orderSpaces({
    items: listedItems,
    order: spaceOrder,
    pinned: PINNED_SPACE_ID,
  }).map((item, index) => ({
    ...item,
    shortcut: commandShortcuts.get(`space.switch.${index + 1}`)?.label,
  }))
  const appearance = useOuterClientPreparedAppearance()
  const navigation = useOuterRootViewNavigation()
  const [joinSharedSpaceOpen, setJoinSharedSpaceOpen] = useState(false)
  const latestCreation = creation.state.latest
  const creationFinished =
    latestCreation !== previousCreation && latestCreation._tag === "succeeded"
  const createForSpace = useOuterClientRouteCreateFolderSpace()
  const [openedForSpace, setOpenedForSpace] = useState(createForSpace)
  if (openedForSpace !== createForSpace) {
    setOpenedForSpace(createForSpace)
    if (createForSpace !== undefined) {
      setPreviousFolder(folderPath.state.latest)
      setPreviousCreation(creation.state.latest)
    }
  }
  const attachForSpace = useOuterClientRouteAttachFolderSpace()
  const [countedCreation, setCountedCreation] = useState(latestCreation)
  if (countedCreation !== latestCreation) {
    setCountedCreation(latestCreation)
    if (latestCreation._tag === "succeeded" && createForSpace !== undefined)
      navigation.openSpace(createForSpace, { replace: true })
  }
  const creationShown =
    (createOpen || createForSpace !== undefined) && !creationFinished
  const [creationOpenings, setCreationOpenings] = useState({
    shown: creationShown,
    count: 0,
  })
  if (creationOpenings.shown !== creationShown)
    setCreationOpenings({
      shown: creationShown,
      count: creationOpenings.count + (creationShown ? 1 : 0),
    })
  const dialogCatalog = useResource(CreationCatalogResource, {
    refreshKey: `${refreshKey}:${creationOpenings.count}`,
  })
  const dialogCreationCatalog =
    dialogCatalog.status === "ready" || dialogCatalog.status === "refreshing"
      ? dialogCatalog.value
      : creationCatalog
  const routeSpace = useOuterClientRouteSpace()
  const lastRouteSpace = useOuterClientLastRouteSpace()
  const settingsSection = useOuterClientRouteSettingsSection()
  const spaceSettingsSection = useOuterClientRouteSpaceSettingsSection()
  const pluginsSelection = useOuterClientRoutePluginsSelection()
  const computersSelection = useOuterClientRouteComputersSelection()
  const palette = useViewState(OuterCommandPaletteViewState, selectPalette)
  const addressedPage =
    settingsSection !== undefined ||
    spaceSettingsSection !== undefined ||
    pluginsSelection !== undefined ||
    computersSelection !== undefined
  const [foldersContext, setFoldersContext] = useState({
    addressedPage,
    space: lastRouteSpace,
  })
  if (
    foldersContext.addressedPage !== addressedPage ||
    foldersContext.space !== lastRouteSpace
  ) {
    setFoldersContext({ addressedPage, space: lastRouteSpace })
    if (addressedPage || foldersContext.space !== lastRouteSpace)
      setFoldersOpen(false)
  }
  // Choosing a Space, by its Mod+number shortcut or anywhere else, leaves
  // Folders even when that Space is already the one behind it.
  const [seenSpaceSelections, setSeenSpaceSelections] = useState(
    palette.state.spaceSelections,
  )
  if (seenSpaceSelections !== palette.state.spaceSelections) {
    setSeenSpaceSelections(palette.state.spaceSelections)
    setFoldersOpen(false)
  }
  const foldersShown = foldersOpen && !addressedPage
  const openSettingsSection = (section: string) => {
    if (section === "plugins") {
      navigation.open("/plugins", "")
    } else if (section === "general") {
      navigation.open("/settings", "")
    } else {
      navigation.open("/settings", `?section=${section}`)
    }
  }
  const openSettingsField = (section: string, field: string) => {
    // Pages with rows take the field to highlight; the others open on their
    // section alone.
    const query = `field=${encodeURIComponent(field)}`
    if (section === "plugins") {
      navigation.open("/plugins", "")
    } else if (section === "general") {
      navigation.open("/settings", `?${query}`)
    } else if (section === "appearance") {
      navigation.open("/settings", "?section=appearance")
    } else {
      navigation.open("/settings", `?section=${section}&${query}`)
    }
  }
  const currentSpace =
    [routeSpace, lastRouteSpace, palette.state.activeItemId].find((id) =>
      items.some((item) => item.id === id),
    ) ?? items[0]?.id
  const spaceIds = items.map((item) => item.id).join("\n")
  const [seenFor, setSeenFor] = useState({ currentSpace, activity, spaceIds })
  if (
    seenFor.currentSpace !== currentSpace ||
    seenFor.activity !== activity ||
    seenFor.spaceIds !== spaceIds
  ) {
    setSeenFor({ currentSpace, activity, spaceIds })
    const settled =
      activity === undefined
        ? spaceSeen
        : settleSpaceSeen({
            seen: spaceSeen,
            spaces: items.map((item) => item.id),
            lastMessages: activity.lastMessages,
            shown: [seenFor.currentSpace, currentSpace],
          })
    if (settled !== spaceSeen) {
      setSpaceSeen(settled)
      writeSpaceSeen(settled)
    }
  }
  const sidebarItems = items.map((item) => ({
    ...item,
    color: item.color ?? identityColorValue(OUTER_DEFAULT_IDENTITY_COLOR_ID),
    signal:
      item.id !== currentSpace &&
      spaceUnread({
        seen: spaceSeen,
        lastMessages: activity?.lastMessages ?? [],
        space: item.id,
      })
        ? { kind: "unread" as const, label: `${item.label} has a new message` }
        : activity?.running.includes(item.id)
          ? { kind: "running" as const, label: `${item.label} is working` }
          : undefined,
  }))
  const currentSpaceLabel =
    items.find((item) => item.id === currentSpace)?.label ?? currentSpace
  // The palette's actions: the open Space's own settings, the pages the
  // navigation rail opens, every settings section, and each settings field
  // once the query narrows things.
  const searching = palette.state.query.trim().length > 0
  const paletteItems: ReadonlyArray<CommandPaletteItem> = [
    ...items.map((item) => ({ ...item, kind: "space" as const })),
    {
      id: "action:space-settings",
      label: "Space settings",
      description: `Current Space · ${currentSpaceLabel}`,
      icon: "settings" as const,
      kind: "action" as const,
    },
    {
      id: "action:join-shared-space",
      label: "Join shared Space",
      description: "Join another person's Space with an invite link or code",
      icon: "person" as const,
      kind: "action" as const,
    },
    {
      id: "action:folders",
      label: "Folders",
      description: "Page",
      icon: "folder" as const,
      kind: "action" as const,
    },
    {
      id: "action:settings:computers",
      label: "Computers",
      description: "Page",
      icon: "laptop" as const,
      kind: "action" as const,
    },
    {
      id: "action:settings:plugins",
      label: "Plugins",
      description: "Page",
      icon: "store" as const,
      kind: "action" as const,
      keywords: ["Apps"],
    },
    ...APP_SETTINGS_NAVIGATION.flatMap((section) => [
      {
        id: `action:settings:${section.id}`,
        label: `Settings: ${section.label}`,
        description: "Settings",
        icon: section.icon,
        kind: "action" as const,
      },
      ...(searching
        ? (
            Object.entries(APP_SETTINGS_SEARCH_INDEX).find(
              ([id]) => id === section.id,
            )?.[1] ?? []
          ).map((field) => ({
            id: `action:settings-field:${section.id}:${field.id}`,
            label: `Settings: ${field.title}`,
            description: section.label,
            icon: section.icon,
            kind: "action" as const,
          }))
        : []),
    ]),
  ]
  const runPaletteAction = (itemId: string): boolean => {
    if (itemId === "action:space-settings") {
      if (currentSpace === undefined) return true
      navigation.open(
        `/spaces/${encodeURIComponent(currentSpace)}/settings`,
        "",
      )
      return true
    }
    if (itemId === "action:join-shared-space") {
      setJoinSharedSpaceOpen(true)
      return true
    }
    if (itemId === "action:folders") {
      setFoldersOpen(true)
      if (addressedPage) backToSpaces()
      return true
    }
    const section = /^action:settings:(.+)$/u.exec(itemId)?.[1]
    if (section !== undefined) {
      openSettingsSection(section)
      return true
    }
    const field = /^action:settings-field:([^:]+):(.+)$/u.exec(itemId)
    if (field?.[1] !== undefined && field[2] !== undefined) {
      openSettingsField(field[1], field[2])
      return true
    }
    return false
  }
  const backToSpaces = () => {
    const space = currentSpace
    if (space === undefined) {
      navigation.open("/", "")
    } else {
      navigation.openSpace(space)
    }
  }
  // The address is the authority for which Space is open; the palette's own
  // selection only stands in until a Space route is presented.
  const selectedItemId = currentSpace
  const toggleSidebar = useAction(AppSidebarToggleAction)
  const open = useAction(PaletteOpenAction)
  const selectSpace = useAction(SpaceSelectAction)
  useCommandRegistration(AppSidebarToggleCommand, {
    input: { version: 1 },
    enabled: true,
    priority: 0,
  })
  const sidebarShortcut = useOuterClientCommandShortcut(
    AppSidebarToggleCommand.id,
  )
  useCommandRegistration(AppSidebarHideToggleCommand, {
    input: { version: 1 },
    enabled: true,
    priority: 0,
  })
  useCommandRegistration(SettingsOpenCommand, {
    input: { version: 1 },
    enabled: true,
    priority: 0,
  })
  const settingsShortcut = useOuterClientCommandShortcut(SettingsOpenCommand.id)
  useCommandRegistration(FindOpenCommand, {
    input: { version: 1 },
    enabled: true,
    priority: 0,
  })
  const paletteShortcut = useOuterClientCommandShortcut(PaletteOpenCommand.id)
  useCommandRegistration(PaletteOpenCommand, {
    input: {
      version: 1,
      selectedItemId: palette.state.activeItemId,
    },
    enabled: !palette.state.open,
    priority: 0,
  })

  return (
    <>
      {items.map((item, index) => {
        const command = SpaceSwitchCommands[index]
        return command === undefined ? null : (
          <SpaceSwitchCommandRegistration
            key={command.id}
            command={command}
            itemId={item.id}
          />
        )
      })}
      <FindLayer />
      <SpaceSwitcherLayer
        items={items}
        currentItemId={currentSpace}
        switcherItemId={palette.state.switcherItemId}
        onCommit={(itemId) => {
          palette.dispatch({ version: 1, _tag: "switcher-closed" })
          if (itemId !== currentSpace || foldersShown)
            selectSpace.execute({ version: 1, itemId })
        }}
        onClose={() =>
          palette.dispatch({ version: 1, _tag: "switcher-closed" })
        }
      />
      <OuterClientApplicationRoot
        items={sidebarItems}
        onReorderItems={reorderSpaces}
        onCreate={() => {
          setPreviousFolder(folderPath.state.latest)
          setPreviousCreation(creation.state.latest)
          setCreateMode("space")
          setCreateOpen(true)
        }}
        folders={{
          open: foldersShown,
          onOpen: () => {
            setFoldersOpen(true)
            if (addressedPage) backToSpaces()
          },
          kind: folderKind,
          onSelectKind: setFolderKind,
          content: (
            <OuterAccountFolders
              listOpen={foldersShown}
              attachSpaceSlug={attachForSpace}
              kind={folderKind}
              onCreateFolder={() => {
                setPreviousFolder(folderPath.state.latest)
                setPreviousCreation(creation.state.latest)
                setDropped(undefined)
                setCreateMode("folder")
                setCreateOpen(true)
              }}
              onDropFiles={
                creationShown
                  ? undefined
                  : (selection) => {
                      setPreviousFolder(folderPath.state.latest)
                      setPreviousCreation(creation.state.latest)
                      setDropped(selection)
                      setCreateMode("folder")
                      setCreateOpen(true)
                    }
              }
              onCloseAttach={() => {
                if (attachForSpace !== undefined)
                  navigation.openSpace(attachForSpace, { replace: true })
              }}
            />
          ),
        }}
        creationDialog={
          joinSharedSpaceOpen ? (
            <JoinSharedSpaceDialog
              onClose={() => setJoinSharedSpaceOpen(false)}
              onJoined={(slug) => {
                setJoinSharedSpaceOpen(false)
                navigation.openSpace(slug)
              }}
            />
          ) : !creationShown ? undefined : createForSpace === undefined &&
            createMode === "space" ? (
            <SpaceCreationDialog
              catalog={dialogCreationCatalog}
              currentSpace={currentSpace}
              pending={pendingCreation}
              error={
                latestCreation !== previousCreation &&
                latestCreation._tag === "expected-failure"
                  ? latestCreation.presentation.label
                  : undefined
              }
              onClose={() => setCreateOpen(false)}
              onSubmit={(input) => creation.execute(input)}
            />
          ) : (
            <OuterCreateFolderDialog
              key={`${createForSpace ?? ""}:${dropped?.key ?? ""}`}
              space={createForSpace}
              dropped={dropped}
              initialSpaceIds={
                createForSpace === undefined
                  ? []
                  : (dialogCreationCatalog?.spaces ?? [])
                      .filter((space) => space.slug === createForSpace)
                      .map((space) => space.id)
              }
              spaces={(dialogCreationCatalog?.spaces ?? []).map((space) => ({
                id: space.id,
                label: space.displayName,
                avatar: space.spaceAvatar || undefined,
              }))}
              folderKinds={dialogCreationCatalog?.kinds ?? []}
              computers={dialogCreationCatalog?.computers ?? []}
              folderPicker={dialogCreationCatalog?.folderPicker ?? false}
              pickedFolder={
                folderPath.state.latest !== previousFolder &&
                folderPath.state.latest._tag === "succeeded" &&
                folderPath.state.latest.value.path
                  ? folderPath.state.latest.value.path
                  : undefined
              }
              pickingFolder={
                folderPath.state.active.length > 0 ||
                folderPath.state.queued.length > 0
              }
              onChooseFolder={() => folderPath.execute({})}
              pending={pendingCreation}
              loading={
                dialogCatalog.status === "pending" ||
                dialogCatalog.status === "refreshing"
              }
              error={
                folderPath.state.latest !== previousFolder &&
                folderPath.state.latest._tag === "expected-failure"
                  ? folderPath.state.latest.presentation.label
                  : latestCreation !== previousCreation &&
                      latestCreation._tag === "expected-failure"
                    ? latestCreation.presentation.label
                    : dialogCatalog.status === "failed"
                      ? "Folder options could not be loaded."
                      : undefined
              }
              onRetry={
                dialogCatalog.status === "failed"
                  ? () => setRefreshKey((value) => value + 1)
                  : undefined
              }
              onClose={() => {
                setCreateOpen(false)
                if (createForSpace !== undefined)
                  navigation.openSpace(createForSpace, { replace: true })
              }}
              onSubmit={(draft) => creation.execute(draft)}
            />
          )
        }
        defaultSpaceId={main?.slug}
        onOpenDefaultSpace={() =>
          main === undefined
            ? navigation.open("/", "")
            : navigation.openSpace(main.slug)
        }
        appSidebarWidthPx={appearance.appSidebarWidthPx}
        selectedItemId={selectedItemId}
        onOpenSettings={() => navigation.open("/settings", "")}
        settingsShortcut={settingsShortcut}
        settings={
          settingsSection === undefined
            ? undefined
            : {
                section: settingsSection,
                onSelectSection: openSettingsSection,
                onSelectField: openSettingsField,
              }
        }
        plugins={
          pluginsSelection === undefined
            ? undefined
            : {
                selectedId: pluginsSelection,
                onSelectMarketplace: () => navigation.open("/plugins", ""),
                onSelectInstalled: (id) =>
                  navigation.open(
                    "/plugins",
                    `?detailKind=plugin&detailSource=installed&detailInstalledId=${encodeURIComponent(id)}`,
                  ),
              }
        }
        spaceSettingsOpen={spaceSettingsSection !== undefined}
        computers={
          computersSelection === undefined
            ? undefined
            : {
                selectedId: computersSelection,
                onSelectConfigure: () =>
                  navigation.open("/settings", "?section=computers"),
                onSelectComputer: (id) =>
                  navigation.open(
                    "/settings",
                    `?section=computers&itemKind=computer&itemId=${encodeURIComponent(id)}`,
                  ),
              }
        }
        commandPalette={{
          state: palette.state,
          open: () =>
            open.execute({
              version: 1,
              selectedItemId: palette.state.activeItemId,
            }),
          close: () => palette.dispatch({ version: 1, _tag: "closed" }),
          setQuery: (query) =>
            palette.dispatch({ version: 1, _tag: "query-changed", query }),
          setCategory: (category) =>
            palette.dispatch({
              version: 1,
              _tag: "category-changed",
              category,
            }),
          setHighlightedItem: (itemId) =>
            palette.dispatch({
              version: 1,
              _tag: "selection-changed",
              itemId,
            }),
          items: paletteItems,
          selectItem: (itemId) => {
            if (runPaletteAction(itemId)) return
            setFoldersOpen(false)
            selectSpace.execute({ version: 1, itemId })
          },
        }}
        onAppSidebarWidthChange={appearance.setAppSidebarWidth}
        appSidebarOpen={appearance.appSidebarOpen}
        hideSidebar={appearance.hideSidebar}
        onOpenSpaces={() => {
          appearance.setAppSidebarOpen(true)
          setFoldersOpen(false)
          if (addressedPage) backToSpaces()
        }}
        onToggleSpaces={() => toggleSidebar.execute({ version: 1 })}
        sidebarShortcut={sidebarShortcut}
        commandPaletteShortcut={paletteShortcut?.label}
        commandPaletteShortcutKeys={paletteShortcut}
      />
    </>
  )
}

function SpaceCreationDialog(props: {
  readonly catalog?: CreationCatalog
  readonly currentSpace?: string | undefined
  readonly pending: boolean
  readonly error?: string
  readonly onClose: () => void
  readonly onSubmit: (input: CreationInput) => void
}) {
  const [avatar, setAvatar] = useState<string>()
  const [imageError, setImageError] = useState<string>()
  const [readingImage, setReadingImage] = useState(false)
  const [defaults, setDefaults] = useState<SpaceExecutionDefaults>()
  const [agentId, setAgentId] = useState<string>()
  const currentInput = {
    space:
      props.currentSpace ?? props.catalog?.spaces[0]?.slug ?? PINNED_SPACE_ID,
  }
  const current = useResource(SpaceExecutionSettingsResource, currentInput)
  const currentSetup =
    (current.status === "ready" || current.status === "refreshing") &&
    current.value.mayChange.agent
      ? current.value
      : undefined
  const baseSpace = props.catalog?.spaces[0]?.slug
  const everyModel =
    baseSpace !== undefined &&
    props.catalog?.execution?.mayChange.agent === true &&
    (currentSetup?.agents ?? props.catalog.execution.agents) === undefined
  const everySetting = useResource(
    SpaceExecutionSettingsResource,
    everyModel ? { space: baseSpace, models: "all" } : currentInput,
  )
  const listedSetup =
    everySetting.status === "ready" || everySetting.status === "refreshing"
      ? everySetting.value
      : undefined
  const execution = useMemo(
    () =>
      everyModel
        ? listedSetup === undefined
          ? undefined
          : {
              ...listedSetup,
              defaults: {
                schemaVersion: SPACE_EXECUTION_DEFAULTS_SCHEMA_VERSION,
                processorSelection: { mode: "all" as const },
              },
            }
        : props.catalog?.execution,
    [everyModel, listedSetup, props.catalog?.execution],
  )
  const chosenAgent = agentId
  const listed = useResource(AccountFoldersResource, { version: 1 })
  const folders =
    listed.status === "ready" || listed.status === "refreshing"
      ? listed.value.folders
      : []
  const catalog = useResource(OuterPluginsResource, { version: 1 })
  const plugins = (
    catalog.status === "ready" || catalog.status === "refreshing"
      ? catalog.value.sections.flatMap((section) => section.plugins)
      : []
  ).flatMap((plugin) =>
    plugin.role === "space"
      ? [
          {
            id: plugin.pluginId ?? plugin.id,
            label: plugin.name,
            description: plugin.description,
            default: plugin.default === true,
          },
        ]
      : [],
  )
  const spacePlugins = [
    ...new Map(plugins.map((plugin) => [plugin.id, plugin])).values(),
  ].toSorted(
    (left, right) =>
      Number(right.default) - Number(left.default) ||
      left.label.localeCompare(right.label),
  )
  const setup = useMemo(() => {
    if (!execution) return undefined
    const base: Types.Mutable<SpaceExecutionSetup> = { ...execution }
    if (defaults) base.defaults = defaults
    if (currentSetup?.agents !== undefined) base.agents = currentSetup.agents
    if (chosenAgent !== undefined) base.agentId = chosenAgent
    return base
  }, [execution, defaults, currentSetup?.agents, chosenAgent])
  return (
    <CreateSpaceDialog
      pending={props.pending || readingImage}
      error={imageError ?? props.error}
      plugins={spacePlugins}
      pluginsLoading={catalog.status === "pending"}
      pluginsError={
        catalog.status === "failed"
          ? "Plugins could not be loaded. Close this and open it again to retry."
          : undefined
      }
      folders={folders.map((folder) => ({
        id: folder.folderId,
        label: folder.displayName,
        detail: folder.kind,
        icon: "folder",
      }))}
      models={
        <SpacePolicyFields
          setup={setup}
          pending={props.pending}
          loadingFailed={
            props.catalog !== undefined &&
            !setup &&
            !(everyModel && everySetting.status === "pending")
          }
          onOperation={(operation) => {
            if (operation.kind === "set_defaults")
              setDefaults(operation.defaults)
            if (operation.kind === "set_agent")
              setAgentId(operation.agentId ?? undefined)
          }}
        />
      }
      avatar={
        <AvatarInput
          presentation="chip"
          label="Avatar"
          name="New Space"
          src={avatar}
          disabled={props.pending || readingImage}
          onFileChange={(file) => {
            setReadingImage(true)
            setImageError(undefined)
            void Effect.runPromise(
              readSpaceAvatar(file).pipe(
                Effect.match({
                  onSuccess: setAvatar,
                  onFailure: setImageError,
                }),
                Effect.ensuring(Effect.sync(() => setReadingImage(false))),
              ),
            )
          }}
        />
      }
      onClose={props.onClose}
      onSubmit={(draft, folderIds, pluginIds) => {
        let input: CreationInput = draft
        if (avatar) input = { ...input, spaceAvatar: avatar }
        if (defaults) input = { ...input, executionDefaults: defaults }
        if (chosenAgent !== undefined && setup?.agents !== undefined)
          input = { ...input, agentId: chosenAgent }
        if (folderIds.length > 0) input = { ...input, folderIds }
        if (pluginIds !== undefined)
          input = { ...input, spacePlugins: pluginIds }
        props.onSubmit(input)
      }}
    />
  )
}
