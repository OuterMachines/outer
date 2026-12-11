import type { ResourceState } from "@outer/constellation"
import { useAction, useResource } from "@outer/constellation/react-dom"
import { ManagedControl } from "#managed-control"
import {
  AccountLabelDialog,
  AddAccountDialog,
  LogoLoader,
  MarketplacePage,
  MarketplaceSection,
  OuterThemeRegion,
  PluginCard,
  PluginMark,
  SectionSidebar,
  SettingsPage,
  SettingsGroup,
  SettingsRow,
  SetupSteps,
  PluginFoldersDialog,
  Button,
  ChoiceInput,
  PluginAccountsConsentDialog,
  PluginAccountsGroup,
  type PluginAccountRowView,
  listed,
  RemoveAccountDialog,
  PluginDetailPage,
  PopupMenu,
  TextInput,
  Text,
  ToggleListDialog,
} from "@outer/ui-react"
import type { UserPluginAccountsChangeInput } from "@outer/gate/contracts/user-plugins"
import { createContext, useContext, useState } from "react"
import { Schema } from "effect"

import { identityColorValue } from "#internal/identity-palette"
import {
  type OuterPluginsSurfaceInput,
  type PluginAbout,
  type PluginListing,
  type PluginMarketplaceStatus,
  type PluginSettingField,
  type PluginSettingItem,
  PluginSettingItemSchema,
  type PluginSettingValue,
  type PluginsCatalog,
} from "#internal/plugins-contract"
import {
  OuterPluginsResource,
  PluginAccountsAction,
  PluginAccountSignInWatchResource,
  type PluginAccountSignInWatchInput,
  PluginInstallAction,
  PluginSettingsAction,
  PluginSetupAction,
  PluginRollbackAction,
  PluginUninstallAction,
  PluginFolderAction,
  PluginGrantPermissionsAction,
  PluginSpaceEnabledAction,
  PluginUpdateAction,
  PluginMarketplacesRefreshAction,
  PluginMarketplaceAction,
} from "#internal/plugins"
import { useOuterRootViewNavigation } from "#internal/root-view-navigation"
import { AppPlacesPluginSection } from "#app-places-section"
import { ComputerSetupPluginSection } from "#computer-setup-section"
import { HostedComputersPluginSection } from "#hosted-setup-section"
import { OuterSignupPolicyResource } from "#signup-policy-data"
import { useOuterClientRoutePluginsSelection } from "#internal/route-projection"

const downloadProgress = (
  plugin: PluginListing,
  retrying: boolean,
  onRetry: () => void,
) =>
  plugin.download === undefined
    ? undefined
    : {
        id: plugin.id,
        name: plugin.name,
        percent: plugin.download.percent,
        detail: plugin.download.detail,
        failure: plugin.download.failure,
        retrying,
        onRetry,
      }

const ALL_CATEGORY = "all"
const INSTALLED_CATEGORY = "installed"
const MARKETPLACE_ID = "marketplace"

const installedHere = (catalog: PluginsCatalog) => new Set(catalog.installed)

const usePluginInstall = () => useAction(PluginInstallAction)
const usePluginUninstall = () => useAction(PluginUninstallAction)
const usePluginRollback = () => useAction(PluginRollbackAction)
const usePluginSetup = () => useAction(PluginSetupAction)
const usePluginSettings = () => useAction(PluginSettingsAction)
const usePluginFolder = () => useAction(PluginFolderAction)
const usePluginSpaceEnabled = () => useAction(PluginSpaceEnabledAction)
const usePluginGrantPermissions = () => useAction(PluginGrantPermissionsAction)
const usePluginAccounts = () => useAction(PluginAccountsAction)
const usePluginAccountSignInWatch = (input: PluginAccountSignInWatchInput) =>
  useResource(PluginAccountSignInWatchResource, input)

const IDLE_SIGN_IN_WATCH: PluginAccountSignInWatchInput = {
  pluginId: null,
  loginId: null,
  expiresAt: null,
}
const usePluginUpdate = () => useAction(PluginUpdateAction)
const usePluginMarketplacesRefresh = () =>
  useAction(PluginMarketplacesRefreshAction)
const usePluginMarketplace = () => useAction(PluginMarketplaceAction)

export type PluginsPresentationServices = {
  readonly useInstall: typeof usePluginInstall
  readonly useUninstall: typeof usePluginUninstall
  readonly useRollback: typeof usePluginRollback
  readonly useSetup: typeof usePluginSetup
  readonly useSettings: typeof usePluginSettings
  readonly useFolder: typeof usePluginFolder
  readonly useSpaceEnabled: typeof usePluginSpaceEnabled
  readonly useGrantPermissions: typeof usePluginGrantPermissions
  readonly useAccounts: typeof usePluginAccounts
  readonly useSignInWatch: typeof usePluginAccountSignInWatch
  readonly useUpdate: typeof usePluginUpdate
  readonly useMarketplacesRefresh: typeof usePluginMarketplacesRefresh
  readonly useMarketplace: typeof usePluginMarketplace
}

const updatable = (catalog: PluginsCatalog) => {
  const installed = installedHere(catalog)
  return catalog.sections
    .flatMap((section) => section.plugins)
    .filter((plugin) => plugin.update !== undefined && installed.has(plugin.id))
}

const readAtLabel = (iso: string, now: number) => {
  const minutes = Math.round((now - Date.parse(iso)) / 60_000)
  if (minutes < 1) return "just now"
  if (minutes < 60) return `${minutes} min ago`
  return new Date(iso).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  })
}

export const marketplaceStatusLine = (
  marketplace: PluginMarketplaceStatus,
  now: number,
) => {
  const name = `${marketplace.label} marketplace`
  if (marketplace.reachable === false)
    return marketplace.lastReadAt === null
      ? `${name} is unreachable and has not been read yet.`
      : `${name} is unreachable; showing the list read ${readAtLabel(marketplace.lastReadAt, now)}.`
  if (marketplace.lastReadAt === null) return `${name} has not been read yet.`
  return `${name} read ${readAtLabel(marketplace.lastReadAt, now)}.`
}

const PERMISSION_LABELS = {
  accessibility: "Accessibility",
  screen_recording: "Screen Recording",
} satisfies Record<
  NonNullable<PluginListing["permissions"]>["items"][number]["permission"],
  string
>

const PERMISSION_STATE_LABELS = {
  granted: "Granted",
  missing: "Missing",
  unchecked: "Not checked",
} satisfies Record<
  NonNullable<PluginListing["permissions"]>["items"][number]["state"],
  string
>

const ADDED_KIND_LABELS = {
  tool: "Tool",
  skill: "Skill",
  agent: "Agent",
  model_provider: "Model provider",
  place: "Place",
  mcp_server: "MCP server",
  folder: "Folder type",
} satisfies Record<PluginAbout["adds"][number]["kind"], string>
const ADDED_SHOWN = 6

export type SettingValue = PluginSettingValue
export type SettingsDraft = Readonly<Record<string, SettingValue>>

const listEntries = (text: string) =>
  text
    .split(/[,\n]/u)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)

const isItemList = Schema.is(Schema.Array(PluginSettingItemSchema))

const textOf = (value: SettingValue | undefined) =>
  typeof value === "string" || typeof value === "number" ? String(value) : ""

const StringListSetting = ({
  field,
  value,
  disabled,
  onChange,
}: {
  readonly field: Pick<
    PluginSettingField,
    "label" | "description" | "placeholder"
  >
  readonly value: SettingValue | undefined
  readonly disabled: boolean
  readonly onChange: (value: ReadonlyArray<string>) => void
}) => {
  const [text, setText] = useState(() =>
    Array.isArray(value) ? value.join(", ") : "",
  )
  return (
    <TextInput
      label={field.label}
      description={field.description}
      presentation="settings-page"
      disabled={disabled}
      placeholder={field.placeholder ?? "Separate entries with commas"}
      value={text}
      onValueChange={(next) => {
        setText(next)
        onChange(listEntries(next))
      }}
    />
  )
}

type SettingPlace = {
  readonly placeId: string
  readonly name: string
}

type SettingPlaces = {
  readonly places: ReadonlyArray<SettingPlace>
  readonly unread: string | undefined
}

const SettingPlacesContext = createContext<SettingPlaces | undefined>(undefined)

const PlacesSetting = ({
  field,
  value,
  disabled,
  onChange,
}: {
  readonly field: Pick<PluginSettingField, "label" | "description">
  readonly value: SettingValue | undefined
  readonly disabled: boolean
  readonly onChange: (value: ReadonlyArray<string>) => void
}) => {
  const offered = useContext(SettingPlacesContext)
  const chosen = Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string")
    : []
  const count =
    chosen.length === 0
      ? "None"
      : chosen.length === 1
        ? "1 place"
        : `${chosen.length} places`
  if (offered === undefined)
    return (
      <SettingsRow
        title={field.label}
        description={`${field.description ?? ""} Chosen in each Space's settings, under Plugins.`.trim()}
        wrapDescription
        variant="page"
        control={{ kind: "value", value: count }}
      />
    )
  if (offered.unread !== undefined)
    return (
      <>
        <SettingsRow
          title={field.label}
          description={field.description}
          wrapDescription
          variant="page"
          control={{ kind: "value", value: count }}
        />
        <SettingsRow
          title="This Space's places could not be read"
          description={`${offered.unread} The places chosen stay as they are; open this page again to change them.`}
          wrapDescription
          variant="page"
          control={{
            kind: "custom",
            node: (
              <Text size="micro" tone="critical">
                Not read
              </Text>
            ),
          }}
        />
      </>
    )
  const places = offered.places
  const removed = chosen.filter(
    (placeId) => !places.some((place) => place.placeId === placeId),
  )
  return (
    <>
      <SettingsRow
        title={field.label}
        description={field.description}
        wrapDescription
        variant="page"
        control={{ kind: "value", value: count }}
      />
      {places.map((place) => (
        <SettingsRow
          key={place.placeId}
          title={place.name}
          variant="page"
          control={{
            kind: "checkbox",
            checked: chosen.includes(place.placeId),
            disabled,
            onChange: (checked) =>
              onChange(
                checked
                  ? [...chosen, place.placeId]
                  : chosen.filter((placeId) => placeId !== place.placeId),
              ),
          }}
        />
      ))}
      {removed.map((placeId) => (
        <SettingsRow
          key={placeId}
          title="Removed place"
          description={placeId}
          variant="page"
          control={{
            kind: "custom",
            node: (
              <Button
                size="settings"
                variant="native"
                disabled={disabled}
                onPress={() =>
                  onChange(chosen.filter((entry) => entry !== placeId))
                }
              >
                Remove
              </Button>
            ),
          }}
        />
      ))}
    </>
  )
}

const SettingControl = ({
  field,
  value,
  disabled,
  onChange,
}: {
  readonly field: Omit<PluginSettingField, "type"> & {
    readonly type: Exclude<PluginSettingField["type"], "array">
  }
  readonly value: SettingValue | undefined
  readonly disabled: boolean
  readonly onChange: (value: SettingValue) => void
}) => {
  switch (field.type) {
    case "switch":
      return (
        <SettingsRow
          title={field.label}
          description={field.description}
          variant="page"
          control={{
            kind: "switch",
            checked: value === true,
            disabled,
            onChange,
          }}
        />
      )
    case "places":
      return (
        <PlacesSetting
          field={field}
          value={value}
          disabled={disabled}
          onChange={onChange}
        />
      )
    case "string_array":
      return (
        <StringListSetting
          field={field}
          value={value}
          disabled={disabled}
          onChange={onChange}
        />
      )
    case "select":
      return (
        <ChoiceInput
          label={field.label}
          description={field.description}
          presentation="settings-page"
          value={textOf(value)}
          disabled={disabled}
          choices={field.options ?? []}
          onValueChange={onChange}
        />
      )
    default:
      return (
        <TextInput
          label={field.label}
          description={field.description}
          presentation="settings-page"
          disabled={disabled}
          secret={field.sensitive}
          placeholder={
            field.sensitive && field.saved ? "Saved" : field.placeholder
          }
          value={textOf(value)}
          onValueChange={(next) =>
            onChange(
              field.type === "number" &&
                next.trim() !== "" &&
                Number.isFinite(Number(next))
                ? Number(next)
                : next,
            )
          }
        />
      )
  }
}

const ItemListSetting = ({
  field,
  item,
  value,
  disabled,
  onChange,
}: {
  readonly field: PluginSettingField
  readonly item: NonNullable<PluginSettingField["item"]>
  readonly value: SettingValue | undefined
  readonly disabled: boolean
  readonly onChange: (value: ReadonlyArray<PluginSettingItem>) => void
}) => {
  const items: ReadonlyArray<PluginSettingItem> = isItemList(value) ? value : []
  const nameOf = (entry: PluginSettingItem, index: number) => {
    const named = item.nameKey === undefined ? undefined : entry[item.nameKey]
    return typeof named === "string" && named.trim().length > 0
      ? named
      : `${item.label} ${index + 1}`
  }
  return (
    <>
      {items.length === 0 ? (
        <SettingsGroup label={field.label} variant="page">
          <SettingsRow
            title={`No ${item.label.toLowerCase()} yet`}
            description={field.description}
            variant="page"
            control={{ kind: "value", value: "" }}
          />
        </SettingsGroup>
      ) : null}
      {items.map((entry, index) => (
        <SettingsGroup
          key={`${field.key}:${index}:${items.length}`}
          label={`${field.label}: ${nameOf(entry, index)}`}
          variant="page"
        >
          {item.fields.map((nested) => (
            <SettingControl
              key={nested.key}
              field={{ ...nested, sensitive: false, saved: false }}
              value={entry[nested.key]}
              disabled={disabled}
              onChange={(next) => {
                if (isItemList(next)) return
                onChange(
                  items.map((held, at) =>
                    at === index ? { ...held, [nested.key]: next } : held,
                  ),
                )
              }}
            />
          ))}
          <SettingsRow
            title={`Remove this ${item.label.toLowerCase()}`}
            variant="page"
            control={{
              kind: "custom",
              node: (
                <Button
                  size="settings"
                  variant="native"
                  disabled={disabled}
                  onPress={() =>
                    onChange(items.filter((_, at) => at !== index))
                  }
                >
                  Remove
                </Button>
              ),
            }}
          />
        </SettingsGroup>
      ))}
      <Button
        size="settings"
        variant="native"
        disabled={disabled}
        onPress={() => onChange([...items, item.blank])}
      >
        {`Add ${item.label.toLowerCase()}`}
      </Button>
    </>
  )
}

export const PluginSettingFields = ({
  label = "Settings",
  fields,
  places,
  placesUnread,
  draft,
  disabled = false,
  onChange,
}: {
  readonly label?: string
  readonly fields: ReadonlyArray<PluginSettingField>
  readonly places?: ReadonlyArray<SettingPlace>
  readonly placesUnread?: string
  readonly draft: SettingsDraft
  readonly disabled?: boolean
  readonly onChange: (key: string, value: SettingValue) => void
}) => {
  const plain = fields.flatMap((field) =>
    field.type === "array" ? [] : [{ ...field, type: field.type }],
  )
  return (
    <SettingPlacesContext.Provider
      value={
        places === undefined ? undefined : { places, unread: placesUnread }
      }
    >
      {plain.length === 0 ? null : (
        <SettingsGroup label={label} variant="page">
          {plain.map((field) => (
            <SettingControl
              key={field.key}
              field={field}
              value={draft[field.key] ?? field.value}
              disabled={disabled}
              onChange={(value) => onChange(field.key, value)}
            />
          ))}
        </SettingsGroup>
      )}
      {fields.map((field) =>
        field.item === undefined ? null : (
          <ItemListSetting
            key={field.key}
            field={field}
            item={field.item}
            value={draft[field.key] ?? field.value}
            disabled={disabled}
            onChange={(value) => onChange(field.key, value)}
          />
        ),
      )}
    </SettingPlacesContext.Provider>
  )
}

export function createPluginsPresentation(
  services: PluginsPresentationServices,
) {
  const FolderSources = ({ catalog }: { readonly catalog: PluginsCatalog }) => {
    const action = services.useFolder()
    const [open, setOpen] = useState(false)
    const pending =
      action.state.active.length > 0 || action.state.queued.length > 0
    return (
      <>
        <Button size="settings" variant="native" onPress={() => setOpen(true)}>
          Add local plugin
        </Button>
        {open ? (
          <PluginFoldersDialog
            open={open}
            folders={catalog.folders ?? []}
            pending={pending}
            error={
              action.state.latest._tag === "expected-failure"
                ? "The folder could not be updated. Check that its full path exists on this computer."
                : undefined
            }
            onClose={() => setOpen(false)}
            onAdd={(path) => action.execute({ kind: "add_folder", path })}
            onRemove={(id) => action.execute({ kind: "remove_folder", id })}
            onRefresh={() => action.execute({ kind: "list" })}
          />
        ) : null}
      </>
    )
  }

  const MarketplaceSources = ({
    catalog,
  }: {
    readonly catalog: PluginsCatalog
  }) => {
    const action = services.useMarketplace()
    const refresh = services.useMarketplacesRefresh()
    const [open, setOpen] = useState(false)
    if (catalog.marketplaces === undefined || catalog.marketplaces.length === 0)
      return null
    const pending = running(action.state) || running(refresh.state)
    return (
      <>
        <Button size="settings" variant="native" onPress={() => setOpen(true)}>
          Add marketplace
        </Button>
        {open ? (
          <PluginFoldersDialog
            kind="marketplaces"
            open={open}
            folders={catalog.marketplaces
              .filter((marketplace) => marketplace.personal)
              .map((marketplace) => ({
                id: marketplace.id,
                path: marketplace.address,
                name: marketplace.label,
                error:
                  marketplace.reachable === false ? marketplace.error : null,
              }))}
            pending={pending}
            error={
              action.state.latest._tag === "expected-failure"
                ? "The marketplace could not be added. Check its address and that it lists plugins for this Gateway."
                : undefined
            }
            onClose={() => setOpen(false)}
            onAdd={(address) =>
              action.execute({ kind: "add_marketplace", address })
            }
            onRemove={(id) =>
              action.execute({ kind: "remove_marketplace", id })
            }
            onRefresh={() => refresh.execute({ version: 1 })}
          />
        ) : null}
      </>
    )
  }

  const MarketplaceStatusLines = ({
    catalog,
  }: {
    readonly catalog: PluginsCatalog
  }) => {
    const refresh = services.useMarketplacesRefresh()
    const [now] = useState(() => Date.now())
    const marketplaces = catalog.marketplaces ?? []
    if (marketplaces.length === 0) return null
    const checking = running(refresh.state)
    return (
      <div role="status">
        {marketplaces.map((marketplace) => (
          <p key={marketplace.id}>
            <Text
              size="caption"
              tone={marketplace.reachable === false ? "attention" : "subtle"}
            >
              {marketplaceStatusLine(marketplace, now)}
            </Text>
          </p>
        ))}
        <Button
          size="settings"
          variant="ghost"
          disabled={checking}
          onPress={() => refresh.execute({ version: 1 })}
        >
          {checking ? "Checking…" : "Check now"}
        </Button>
      </div>
    )
  }

  const UpdateAll = ({ catalog }: { readonly catalog: PluginsCatalog }) => {
    const update = services.useUpdate()
    const count = updatable(catalog).length
    if (count === 0) return null
    const updating = running(update.state)
    return (
      <Button
        size="settings"
        variant="solid"
        disabled={updating}
        onPress={() => update.execute({ version: 1 })}
      >
        {updating ? "Updating…" : `Update all (${count})`}
      </Button>
    )
  }

  const AboutSections = ({
    about,
    installed,
  }: {
    readonly about: PluginAbout
    readonly installed: boolean
  }) => {
    const [expanded, setExpanded] = useState(false)
    const navigation = useOuterRootViewNavigation()
    const openPlugin = (pluginId: string) =>
      navigation.open("/plugins", pluginPageQuery(`product:${pluginId}`))
    const shown = expanded ? about.adds : about.adds.slice(0, ADDED_SHOWN)
    const hidden = about.adds.length - shown.length
    const usesAccounts = about.usesAccounts ?? []
    const after =
      !installed &&
      (about.settings.length > 0 ||
        about.asksPasswords ||
        usesAccounts.length > 0)
    return (
      <>
        {!installed && about.setup !== null ? (
          <SetupSteps
            label={about.setup.label}
            description={about.setup.description}
            steps={about.setup.steps ?? []}
            onOpenPlugin={openPlugin}
          />
        ) : null}
        {after ? (
          <SettingsGroup label="After you install" variant="page">
            {about.settings.length === 0 ? null : (
              <SettingsRow
                title="Asks for"
                description={about.settings
                  .map((setting) => setting.label)
                  .join(", ")}
                variant="page"
                control={{
                  kind: "value",
                  value: about.settings.some((setting) => setting.sensitive)
                    ? "Kept as a secret"
                    : "Settings",
                }}
              />
            )}
            {about.asksPasswords ? (
              <SettingsRow
                title="Uses your saved passwords"
                description="It asks before it reads one."
                variant="page"
                control={{ kind: "value", value: "Passwords" }}
              />
            ) : null}
            {usesAccounts.length === 0 ? null : (
              <SettingsRow
                title={`Uses your ${listed(usesAccounts.map((uses) => uses.name))} accounts`}
                description="Turning it on in a Space asks you once. It uses the account each Space chooses, and Outer adds its token at the proxy."
                variant="page"
                control={{ kind: "value", value: "Accounts" }}
              />
            )}
          </SettingsGroup>
        ) : null}
        {shown.length > 0 ? (
          <SettingsGroup label="What it adds" variant="page">
            {shown.map((added) => (
              <SettingsRow
                key={`${added.kind}:${added.name}`}
                title={added.name}
                description={added.description ?? undefined}
                variant="page"
                control={{
                  kind: "value",
                  value: ADDED_KIND_LABELS[added.kind],
                }}
              />
            ))}
            {hidden > 0 ? (
              <SettingsRow
                title={`Show ${hidden} more`}
                variant="page"
                control={{ kind: "navigate" }}
                onPress={() => setExpanded(true)}
              />
            ) : null}
          </SettingsGroup>
        ) : null}
      </>
    )
  }

  const PermissionsGroup = ({
    permissions,
  }: {
    readonly permissions: NonNullable<PluginListing["permissions"]>
  }) => (
    <SettingsGroup label="macOS permissions" variant="page">
      {permissions.items.map((item) => (
        <SettingsRow
          key={item.permission}
          title={PERMISSION_LABELS[item.permission]}
          description={`For ${permissions.application}`}
          variant="page"
          control={{
            kind: "value",
            value: PERMISSION_STATE_LABELS[item.state],
          }}
        />
      ))}
    </SettingsGroup>
  )

  const SpacesChoice = ({
    catalog,
    plugin,
    onClose,
  }: {
    readonly catalog: PluginsCatalog
    readonly plugin: PluginListing
    readonly onClose: () => void
  }) => {
    const toggle = services.useSpaceEnabled()
    const [asking, setAsking] = useState<ReadonlyArray<string>>()
    const on = new Set(plugin.enabledIn ?? [])
    const usesAccounts = plugin.about?.usesAccounts ?? []
    const turn = (
      slugs: ReadonlyArray<string>,
      enabled: boolean,
      accounts?: ReadonlyArray<string>,
    ) => {
      for (const space of slugs)
        toggle.execute({
          version: 1,
          pluginId: plugin.id,
          space,
          enabled,
          ...(accounts === undefined ? {} : { accounts }),
        })
    }
    return (
      <>
        <ToggleListDialog
          open
          title={`Turn on ${plugin.name}`}
          description={`${plugin.name} is installed. Choose the spaces that can use it.`}
          noun={{ one: "space", many: "spaces" }}
          emptyIcon="spaces"
          items={(catalog.spaces ?? []).map((space) => ({
            id: space.slug,
            title: space.name || space.slug,
            icon: "spaces",
            avatar: { src: space.avatar },
            enabled: on.has(space.slug),
          }))}
          pending={running(toggle.state)}
          error={
            toggle.state.latest._tag === "expected-failure"
              ? toggle.state.latest.presentation.label
              : undefined
          }
          onToggle={(slugs, enabled) => {
            if (enabled && usesAccounts.length > 0) setAsking(slugs)
            else turn(slugs, enabled)
          }}
          onClose={onClose}
        />
        {asking === undefined ? null : (
          <PluginAccountsConsentDialog
            pluginName={plugin.name}
            families={usesAccounts.map((uses) => uses.name)}
            onAllow={() => {
              turn(
                asking,
                true,
                usesAccounts.map((uses) => uses.family),
              )
              setAsking(undefined)
            }}
            onDecline={() => setAsking(undefined)}
          />
        )}
      </>
    )
  }

  const SpacesSection = ({
    catalog,
    plugin,
    installed,
  }: {
    readonly catalog: PluginsCatalog
    readonly plugin: PluginListing
    readonly installed: boolean
  }) => {
    const [choosing, setChoosing] = useState(false)
    const names = new Map(
      (catalog.spaces ?? []).map(
        (space) => [space.slug, space.name || space.slug] as const,
      ),
    )
    const enabled = (plugin.enabledIn ?? []).map((slug) => ({
      slug,
      name: names.get(slug) ?? slug,
    }))
    return (
      <SettingsGroup
        label="Spaces"
        variant="page"
        action={
          installed ? (
            <Button
              size="settings"
              variant="native"
              onPress={() => setChoosing(true)}
            >
              Choose Spaces
            </Button>
          ) : undefined
        }
      >
        {enabled.length === 0 ? (
          <SettingsRow
            title="Not on in any Space"
            description={`Turn ${plugin.name} on in a Space so its Tasks can use it.`}
            variant="page"
            control={{ kind: "value", value: "Off" }}
          />
        ) : (
          enabled.map((space) => (
            <SettingsRow
              key={space.slug}
              title={space.name}
              variant="page"
              control={{ kind: "value", value: "On" }}
            />
          ))
        )}
        {choosing ? (
          <SpacesChoice
            catalog={catalog}
            plugin={plugin}
            onClose={() => setChoosing(false)}
          />
        ) : null}
      </SettingsGroup>
    )
  }

  const useSpacesChoiceAfterInstall = (
    install: ReturnType<typeof usePluginInstall>,
  ) => {
    const latest = install.state.latest
    const [choosing, setChoosing] = useState<{
      readonly id: string
      readonly before: typeof latest
    }>()
    const settled =
      choosing !== undefined &&
      !running(install.state) &&
      latest._tag === "succeeded" &&
      latest !== choosing.before
    return {
      choose: (id: string) => setChoosing({ id, before: latest }),
      shown: settled ? choosing.id : undefined,
      close: () => setChoosing(undefined),
    }
  }

  const running = (state: {
    readonly active: ReadonlyArray<unknown>
    readonly queued: ReadonlyArray<unknown>
  }) => state.active.length > 0 || state.queued.length > 0

  const AccountsSection = ({
    plugin,
    accounts,
    addRequest,
  }: {
    readonly plugin: PluginListing
    readonly accounts: NonNullable<PluginListing["accounts"]>
    readonly addRequest: number
  }) => {
    const action = services.useAccounts()
    const refresh = services.useFolder()
    const latest = action.state.latest
    const busy = running(action.state)
    const [dialog, setDialog] = useState<{
      readonly kind: "add" | "again" | "rename" | "remove"
      readonly account?: PluginAccountRowView & { readonly kindId: string }
      readonly before: typeof latest
    }>()
    const [dismissed, setDismissed] = useState<typeof latest>()
    const [seenRequest, setSeenRequest] = useState(addRequest)
    if (seenRequest !== addRequest) {
      setSeenRequest(addRequest)
      setDialog({ kind: "add", before: latest })
    }
    const answered =
      dialog !== undefined && latest !== dialog.before ? latest : undefined
    const started =
      answered?._tag === "succeeded" ? answered.value.signIn : null
    const watchInput: PluginAccountSignInWatchInput =
      started?.step.state === "authorize"
        ? {
            pluginId: plugin.id,
            loginId: started.step.loginId,
            expiresAt: started.step.expiresAt ?? null,
          }
        : IDLE_SIGN_IN_WATCH
    const watch = services.useSignInWatch(watchInput)
    const watched =
      watchInput.loginId !== null &&
      (watch.status === "ready" || watch.status === "refreshing")
        ? watch.value
        : null
    const signIn = watched ?? started
    const step = signIn?.step ?? null
    const settled =
      answered?._tag === "succeeded" &&
      !busy &&
      (step === null || step.state === "success")
    const shown = settled ? undefined : dialog
    const change = (accountsChange: UserPluginAccountsChangeInput) =>
      action.execute({
        version: 1,
        pluginId: plugin.id,
        change: accountsChange,
      })
    const failure =
      answered?._tag === "expected-failure"
        ? answered.presentation.label
        : dialog === undefined &&
            latest._tag === "expected-failure" &&
            latest !== dismissed &&
            !busy
          ? latest.presentation.label
          : watchInput.loginId !== null && watch.status === "failed"
            ? "The sign-in could not continue. Start it again."
            : undefined
    const loginId = step !== null && "loginId" in step ? step.loginId : null
    const close = () => {
      if (loginId !== null && step?.state !== "success")
        change({ action: "sign_in_cancel", loginId })
      setDismissed(latest)
      setDialog(undefined)
    }
    const borrowed = accounts.kinds.every((kind) => kind.owner !== undefined)
      ? accounts.kinds[0]?.owner
      : undefined
    const kindOfRow = (row: PluginAccountRowView) =>
      accounts.accounts.find((account) => account.accountId === row.accountId)
        ?.kindId
    return (
      <>
        <PluginAccountsGroup
          accounts={accounts.accounts}
          pending={busy}
          addLabel={
            borrowed === undefined
              ? undefined
              : `Sign in with ${borrowed.displayName}`
          }
          onAdd={() => setDialog({ kind: "add", before: latest })}
          onRepair={(account) => {
            const kindId = kindOfRow(account)
            if (kindId !== undefined)
              setDialog({
                kind: "again",
                account: { ...account, kindId },
                before: latest,
              })
          }}
          onMakeDefault={(accountId) =>
            change({ action: "make_default", accountId })
          }
          onRename={(account) =>
            setDialog({
              kind: "rename",
              account: { ...account, kindId: kindOfRow(account) ?? "" },
              before: latest,
            })
          }
          onRemove={(account) => {
            refresh.execute({ kind: "list" })
            setDialog({
              kind: "remove",
              account: { ...account, kindId: kindOfRow(account) ?? "" },
              before: latest,
            })
          }}
        />
        {failure !== undefined && shown === undefined ? (
          <p role="alert">{failure}</p>
        ) : null}
        {shown?.kind === "add" || shown?.kind === "again" ? (
          <AddAccountDialog
            pluginName={plugin.name}
            kinds={accounts.kinds}
            initialKind={plugin.setup?.account}
            again={
              shown.kind === "again" && shown.account !== undefined
                ? { label: shown.account.label, kindId: shown.account.kindId }
                : undefined
            }
            pending={busy}
            error={failure}
            signIn={step}
            onPaste={(kindId, secret, fields) =>
              change(
                shown.kind === "again" && shown.account !== undefined
                  ? {
                      action: "replace",
                      accountId: shown.account.accountId,
                      secret,
                      ...(Object.keys(fields).length > 0 ? { fields } : {}),
                    }
                  : {
                      action: "add",
                      kindId,
                      secret,
                      ...(Object.keys(fields).length > 0 ? { fields } : {}),
                    },
              )
            }
            onSignIn={(kindId) =>
              change({
                action: "sign_in",
                kindId,
                ...(shown.kind === "again" && shown.account !== undefined
                  ? { accountId: shown.account.accountId }
                  : {}),
              })
            }
            onAnswer={(value) => {
              if (loginId !== null)
                change({ action: "sign_in_continue", loginId, value })
            }}
            onClose={close}
          />
        ) : null}
        {shown?.kind === "remove" && shown.account !== undefined ? (
          <RemoveAccountDialog
            pluginName={plugin.name}
            account={
              accounts.accounts.find(
                (account) => account.accountId === shown.account?.accountId,
              ) ?? shown.account
            }
            nextDefault={
              shown.account.default
                ? (accounts.accounts.find(
                    (account) => account.accountId !== shown.account?.accountId,
                  )?.label ?? null)
                : null
            }
            pending={busy}
            onRemove={() =>
              change({
                action: "remove",
                accountId: shown.account?.accountId ?? "",
              })
            }
            onClose={() => setDialog(undefined)}
          />
        ) : null}
        {shown?.kind === "rename" && shown.account !== undefined ? (
          <AccountLabelDialog
            label={shown.account.label}
            pending={busy}
            onSave={(label) =>
              change({
                action: "rename",
                accountId: shown.account?.accountId ?? "",
                label,
              })
            }
            onClose={() => setDialog(undefined)}
          />
        ) : null}
      </>
    )
  }

  const PluginDetails = ({
    catalog,
    plugin,
    installed,
    inSpaces,
    onBack,
  }: {
    readonly catalog: PluginsCatalog
    readonly plugin: PluginListing
    readonly installed: boolean
    readonly inSpaces: boolean
    readonly onBack?: () => void
  }) => {
    const install = services.useInstall()
    const navigation = useOuterRootViewNavigation()
    const choice = useSpacesChoiceAfterInstall(install)
    const uninstall = services.useUninstall()
    const rollback = services.useRollback()
    const update = services.useUpdate()
    const signupPolicy = useResource(OuterSignupPolicyResource, { version: 1 })
    const member =
      (signupPolicy.status === "ready" ||
        signupPolicy.status === "refreshing") &&
      signupPolicy.value.access === "not-admin"
    const setup = services.useSetup()
    const grant = services.useGrantPermissions()
    const save = services.useSettings()
    const [draft, setDraft] = useState<SettingsDraft>({})
    const [accountRequest, setAccountRequest] = useState(0)
    const [confirming, setConfirming] = useState<"uninstall" | "purge">()
    const installing = running(install.state)
    const removing = running(uninstall.state)
    const updating = running(update.state)
    const rollingBack = running(rollback.state)
    const updateOffered = installed && plugin.update !== undefined
    const settingUp = running(setup.state)
    const saving = running(save.state)
    const needsSetup = installed && plugin.setup?.state === "needed"
    const permissions = installed ? plugin.permissions : undefined
    const missingPermissions = (permissions?.items ?? [])
      .filter((item) => item.state === "missing")
      .map((item) => PERMISSION_LABELS[item.permission])
    const granting = running(grant.state)
    const fields = installed
      ? (plugin.settings ?? []).filter((field) => field.scope !== "space")
      : []
    const failure =
      install.state.latest._tag === "expected-failure"
        ? install.state.latest.presentation.label
        : uninstall.state.latest._tag === "expected-failure"
          ? "The plugin could not be uninstalled. Another installed plugin may need it."
          : setup.state.latest._tag === "expected-failure"
            ? "Setup could not start. Try again."
            : save.state.latest._tag === "expected-failure"
              ? "The settings could not be saved. Check them and try again."
              : undefined
    return (
      <PluginDetailPage
        name={plugin.name}
        description={plugin.description}
        monogram={plugin.monogram}
        image={plugin.image}
        color={identityColorValue(plugin.color)}
        onBack={onBack}
        meta={
          plugin.version === undefined
            ? undefined
            : plugin.update?.version === undefined || !installed
              ? `Version ${plugin.version}`
              : `Version ${plugin.version} · ${plugin.update.version} available`
        }
        progress={downloadProgress(plugin, installing || updating, () =>
          updateOffered
            ? update.execute({ version: 1, pluginId: plugin.id })
            : install.execute({ version: 1, pluginId: plugin.id }),
        )}
        status={
          installing || plugin.download?.state === "downloading"
            ? { label: "Installing…", tone: "neutral" }
            : updating
              ? { label: "Updating…", tone: "neutral" }
              : rollingBack
                ? { label: "Going back to the earlier build…", tone: "neutral" }
                : removing
                  ? { label: "Uninstalling…", tone: "neutral" }
                  : needsSetup
                    ? { label: "Needs setup", tone: "attention" }
                    : installed
                      ? { label: "Installed", tone: "ready" }
                      : inSpaces
                        ? {
                            label: "Not installed. A Space still has it on",
                            tone: "neutral",
                          }
                        : member
                          ? { label: "An admin installs this", tone: "neutral" }
                          : { label: "Not installed", tone: "neutral" }
        }
        action={
          <ManagedControl reason={plugin.managedReason}>
            {member ? undefined : installed ? (
              <>
                {updateOffered && !needsSetup ? (
                  <Button
                    size="settings"
                    variant="solid"
                    disabled={updating}
                    onPress={() =>
                      update.execute({ version: 1, pluginId: plugin.id })
                    }
                  >
                    {updating ? "Updating…" : "Update"}
                  </Button>
                ) : (
                  <Button
                    size="settings"
                    variant="native"
                    disabled={removing}
                    onPress={() => setConfirming("uninstall")}
                  >
                    {removing ? "Uninstalling…" : "Uninstall"}
                  </Button>
                )}
                <PopupMenu
                  label={`More for ${plugin.name}`}
                  triggerLabel="More"
                  triggerIcon="more"
                  presentation="native"
                  disabled={removing || rollingBack}
                  items={[
                    ...(plugin.rollback === undefined
                      ? []
                      : [
                          {
                            id: "rollback",
                            label: "Back to earlier build",
                            icon: "refresh" as const,
                            onPress: () =>
                              rollback.execute({
                                version: 1,
                                pluginId: plugin.id,
                              }),
                          },
                        ]),
                    ...(updateOffered && !needsSetup
                      ? [
                          {
                            id: "uninstall",
                            label: "Uninstall",
                            icon: "minus" as const,
                            onPress: () => setConfirming("uninstall"),
                          },
                        ]
                      : []),
                    {
                      id: "purge",
                      label: "Uninstall and delete data",
                      icon: "trash",
                      onPress: () => setConfirming("purge"),
                    },
                  ]}
                />
              </>
            ) : (
              <Button
                size="settings"
                variant="solid"
                disabled={installing}
                onPress={() => {
                  if (plugin.role !== "agent") choice.choose(plugin.id)
                  install.execute({ version: 1, pluginId: plugin.id })
                }}
              >
                {installing ? "Installing…" : "Install"}
              </Button>
            )}
          </ManagedControl>
        }
        notice={
          needsSetup && plugin.setup !== undefined
            ? {
                title: plugin.setup.label,
                description:
                  plugin.setup.description ??
                  `${plugin.name} needs this before it can work for you.`,
                action: (
                  <Button
                    size="settings"
                    variant="solid"
                    disabled={settingUp}
                    onPress={() =>
                      plugin.setup?.account === undefined
                        ? setup.execute({ version: 1, pluginId: plugin.id })
                        : setAccountRequest((current) => current + 1)
                    }
                  >
                    {settingUp ? "Setting up…" : "Set up"}
                  </Button>
                ),
              }
            : permissions !== undefined &&
                permissions.grantable &&
                missingPermissions.length > 0
              ? {
                  title: `macOS hasn't given ${permissions.application} ${missingPermissions.join(" or ")}`,
                  description: `${plugin.name} can't see or control apps until it has them. Grant asks macOS, which shows its own prompt.`,
                  action: (
                    <Button
                      size="settings"
                      variant="solid"
                      disabled={granting}
                      onPress={() =>
                        grant.execute({ version: 1, pluginId: plugin.id })
                      }
                    >
                      {granting ? "Asking…" : "Grant"}
                    </Button>
                  ),
                }
              : undefined
        }
        alert={failure}
        details={
          plugin.about === undefined &&
          permissions === undefined ? undefined : (
            <>
              {permissions === undefined ? null : (
                <PermissionsGroup permissions={permissions} />
              )}
              {plugin.about === undefined ? null : (
                <AboutSections
                  about={plugin.about}
                  installed={installed || inSpaces}
                />
              )}
            </>
          )
        }
        footer={
          fields.length > 0 ? (
            <>
              {Object.keys(draft).length > 0 ? (
                <Button
                  size="settings"
                  variant="ghost"
                  disabled={saving}
                  onPress={() => setDraft({})}
                >
                  Discard
                </Button>
              ) : null}
              <Button
                size="settings"
                variant="solid"
                disabled={Object.keys(draft).length === 0 || saving}
                onPress={() => {
                  save.execute({
                    version: 1,
                    pluginId: plugin.id,
                    values: draft,
                  })
                  setDraft({})
                }}
              >
                {saving ? "Saving…" : "Save"}
              </Button>
            </>
          ) : undefined
        }
      >
        {confirming !== undefined && installed ? (
          <SettingsGroup
            label={
              confirming === "purge" ? "Uninstall and delete data" : "Uninstall"
            }
            variant="page"
          >
            <SettingsRow
              title={
                confirming === "purge"
                  ? `Uninstall ${plugin.name} and delete its data?`
                  : `Uninstall ${plugin.name}?`
              }
              description={
                confirming === "purge"
                  ? "It comes off all your computers and out of every Space, and everyone's settings, sign-ins and saved data for it are deleted. This can't be undone."
                  : "It comes off all your computers and out of every Space. Its settings and sign-ins stay for a reinstall."
              }
              wrapDescription
              control={{
                kind: "custom",
                node: (
                  <>
                    <Button
                      size="settings"
                      variant="ghost"
                      disabled={removing}
                      onPress={() => setConfirming(undefined)}
                    >
                      Cancel
                    </Button>
                    <Button
                      size="settings"
                      variant="native"
                      tone="critical"
                      disabled={removing}
                      onPress={() => {
                        setConfirming(undefined)
                        uninstall.execute(
                          confirming === "purge"
                            ? { version: 1, pluginId: plugin.id, purge: true }
                            : { version: 1, pluginId: plugin.id },
                        )
                      }}
                    >
                      {confirming === "purge" ? "Delete" : "Uninstall"}
                    </Button>
                  </>
                ),
              }}
            />
          </SettingsGroup>
        ) : null}
        {plugin.role !== "agent" && (installed || inSpaces) ? (
          <SpacesSection
            catalog={catalog}
            plugin={plugin}
            installed={installed}
          />
        ) : null}
        {installed && plugin.accounts !== undefined ? (
          <AccountsSection
            plugin={plugin}
            accounts={plugin.accounts}
            addRequest={accountRequest}
          />
        ) : null}
        {installed && plugin.accounts !== undefined ? (
          <HostedComputersPluginSection
            pluginId={plugin.pluginId ?? plugin.id}
            accountLabel={
              plugin.accounts.kinds.find(
                (kind) => kind.kindId === plugin.setup?.account,
              )?.label ??
              plugin.accounts.kinds[0]?.label ??
              `${plugin.name} account`
            }
            accountHeld={plugin.accounts.accounts.length > 0}
          />
        ) : null}
        {installed ? (
          <ComputerSetupPluginSection pluginId={plugin.pluginId ?? plugin.id} />
        ) : null}
        {installed ? (
          <AppPlacesPluginSection
            pluginId={plugin.pluginId ?? plugin.id}
            spaces={(catalog.spaces ?? []).filter((space) =>
              (plugin.enabledIn ?? []).includes(space.slug),
            )}
          />
        ) : null}
        {installed &&
        plugin.setup !== undefined &&
        (plugin.setup.steps ?? []).length > 0 ? (
          <SetupSteps
            label={plugin.setup.label}
            description={plugin.setup.description}
            steps={plugin.setup.steps ?? []}
            onOpenPlugin={(pluginId) =>
              navigation.open(
                "/plugins",
                pluginPageQuery(`product:${pluginId}`),
              )
            }
          />
        ) : null}
        {fields.length > 0 ? (
          <PluginSettingFields
            fields={fields}
            draft={draft}
            onChange={(key, value) =>
              setDraft((current) => ({ ...current, [key]: value }))
            }
          />
        ) : null}
        {choice.shown === plugin.id ? (
          <SpacesChoice
            catalog={catalog}
            plugin={plugin}
            onClose={choice.close}
          />
        ) : null}
      </PluginDetailPage>
    )
  }

  const listingMatches = (
    plugin: PluginListing,
    query: string,
    category: string,
  ): boolean => {
    const needle = query.trim().toLowerCase()
    const inCategory =
      category === ALL_CATEGORY || plugin.categories.includes(category)
    const inQuery =
      needle.length === 0 ||
      plugin.name.toLowerCase().includes(needle) ||
      plugin.description.toLowerCase().includes(needle)
    return inCategory && inQuery
  }

  const Marketplace = ({
    catalog,
    onSelect,
  }: {
    readonly catalog: PluginsCatalog
    readonly onSelect?: (id: string) => void
  }) => {
    const install = services.useInstall()
    const choice = useSpacesChoiceAfterInstall(install)
    const setup = services.useSetup()
    const uninstall = services.useUninstall()
    const update = services.useUpdate()
    const [pressed, setPressed] = useState<string>()
    const installing =
      install.state.active.length > 0 || install.state.queued.length > 0
    const settingUp =
      setup.state.active.length > 0 || setup.state.queued.length > 0
    const removing = running(uninstall.state)
    const updating = running(update.state)
    const pending = installing || settingUp || removing || updating
    const [query, setQuery] = useState("")
    const [category, setCategory] = useState(ALL_CATEGORY)
    const [installedOnly, setInstalledOnly] = useState(false)
    const installedIds = installedHere(catalog)
    const chosen = catalog.sections
      .flatMap((section) => section.plugins)
      .find((plugin) => plugin.id === choice.shown)
    const sections = catalog.sections
      .map((section) => ({
        ...section,
        plugins: section.plugins.filter(
          (plugin) =>
            listingMatches(plugin, query, category) &&
            (!installedOnly || installedIds.has(plugin.id)),
        ),
      }))
      .filter((section) => section.plugins.length > 0)
    return (
      <MarketplacePage
        title="Plugins"
        trailing={{
          label: `${installedIds.size} installed`,
          selected: installedOnly,
          onPress: () => setInstalledOnly(!installedOnly),
        }}
        action={
          <>
            <UpdateAll catalog={catalog} />
            <MarketplaceSources catalog={catalog} />
            <FolderSources catalog={catalog} />
          </>
        }
        search={{
          label: "Search plugins",
          value: query,
          onValueChange: setQuery,
        }}
        categories={{
          items: [
            { id: ALL_CATEGORY, label: "All" },
            ...catalog.categories.filter(
              (item) =>
                item.id !== ALL_CATEGORY && item.id !== INSTALLED_CATEGORY,
            ),
          ],
          selected: category,
          onSelect: setCategory,
        }}
        empty={sections.length === 0 ? "No plugins match." : undefined}
      >
        <MarketplaceStatusLines catalog={catalog} />
        {install.state.latest._tag === "expected-failure" ? (
          <p role="alert">{install.state.latest.presentation.label}</p>
        ) : null}
        {update.state.latest._tag === "expected-failure" ? (
          <p role="alert">
            The plugins could not be updated. Check that the marketplace is
            reachable and try again.
          </p>
        ) : null}
        {setup.state.latest._tag === "expected-failure" ? (
          <p role="alert">The plugin could not start its setup. Try again.</p>
        ) : null}
        {uninstall.state.latest._tag === "expected-failure" ? (
          <p role="alert">
            The plugin could not be uninstalled. Another installed plugin may
            need it.
          </p>
        ) : null}
        {sections.map((section) => (
          <MarketplaceSection
            key={section.id}
            label={section.label}
            onViewAll={
              category === ALL_CATEGORY &&
              catalog.categories.some((item) => item.id === section.id)
                ? () => {
                    setCategory(section.id)
                    setQuery("")
                  }
                : undefined
            }
          >
            {section.plugins.map((plugin) => {
              const installed = installedIds.has(plugin.id)
              const busy = pending && pressed === plugin.id
              const needsSetup = installed && plugin.setup?.state === "needed"
              const updateOffered =
                installed && !needsSetup && plugin.update !== undefined
              return (
                <PluginCard
                  key={plugin.id}
                  progress={downloadProgress(plugin, busy, () => {
                    setPressed(plugin.id)
                    if (updateOffered)
                      update.execute({ version: 1, pluginId: plugin.id })
                    else install.execute({ version: 1, pluginId: plugin.id })
                  })}
                  name={plugin.name}
                  description={plugin.description}
                  monogram={plugin.monogram}
                  image={plugin.image}
                  color={identityColorValue(plugin.color)}
                  onOpen={onSelect ? () => onSelect(plugin.id) : undefined}
                  action={{
                    label:
                      plugin.download?.state === "downloading"
                        ? "Installing…"
                        : busy
                          ? installing
                            ? "Installing…"
                            : removing
                              ? "Uninstalling…"
                              : updating
                                ? "Updating…"
                                : "Setting up…"
                          : needsSetup
                            ? "Set up"
                            : updateOffered
                              ? "Update"
                              : installed
                                ? plugin.local
                                  ? "Reinstall"
                                  : "Installed"
                                : "Install",
                    disabled:
                      (!plugin.local &&
                        installed &&
                        !needsSetup &&
                        !updateOffered) ||
                      pending ||
                      plugin.download?.state === "downloading",
                    onPress: () => {
                      setPressed(plugin.id)
                      if (updateOffered)
                        update.execute({ version: 1, pluginId: plugin.id })
                      else if (needsSetup)
                        setup.execute({ version: 1, pluginId: plugin.id })
                      else {
                        if (plugin.role !== "agent") choice.choose(plugin.id)
                        install.execute({ version: 1, pluginId: plugin.id })
                      }
                    },
                    revealed:
                      installed && !plugin.local && !needsSetup && !pending
                        ? {
                            label: "Uninstall",
                            tone: "critical",
                            onPress: () => {
                              setPressed(plugin.id)
                              uninstall.execute({
                                version: 1,
                                pluginId: plugin.id,
                              })
                            },
                          }
                        : undefined,
                  }}
                />
              )
            })}
          </MarketplaceSection>
        ))}
        {chosen === undefined ? null : (
          <SpacesChoice
            catalog={catalog}
            plugin={chosen}
            onClose={choice.close}
          />
        )}
      </MarketplacePage>
    )
  }

  const Presentation = ({
    state,
    selectedId,
    onSelect,
    onBack,
  }: {
    readonly selectedId?: string
    readonly onSelect?: (id: string) => void
    readonly onBack?: () => void
    readonly state: ResourceState<
      typeof OuterPluginsResource.value,
      typeof OuterPluginsResource.failure
    >
  }) => {
    switch (state.status) {
      case "ready":
      case "refreshing":
        if (selectedId !== undefined && selectedId !== MARKETPLACE_ID) {
          const plugin = state.value.sections
            .flatMap((section) => section.plugins)
            .find((listing) => listing.id === selectedId)
          if (plugin)
            return (
              <PluginDetails
                catalog={state.value}
                plugin={plugin}
                installed={state.value.installed.includes(plugin.id)}
                inSpaces={(state.value.inSpaces ?? []).includes(plugin.id)}
                onBack={onBack}
              />
            )
          return (
            <SettingsPage
              title="Plugin unavailable"
              description="This plugin is no longer in the catalog."
            />
          )
        }
        return <Marketplace catalog={state.value} onSelect={onSelect} />
      case "failed":
        return (
          <OuterThemeRegion as="main" surface="canvas" aria-label="Plugins">
            <p role="alert" aria-label="Plugins unavailable">
              Plugins unavailable
            </p>
          </OuterThemeRegion>
        )
      case "disabled":
      case "pending":
        return (
          <OuterThemeRegion
            as="main"
            surface="canvas"
            aria-label="Plugins"
            data-testid="outer-plugins"
          >
            <LogoLoader label="Loading plugins" cover />
          </OuterThemeRegion>
        )
      default:
        return state satisfies never
    }
  }

  return Presentation
}

export const OuterPluginsPresentation = createPluginsPresentation({
  useInstall: usePluginInstall,
  useUninstall: usePluginUninstall,
  useRollback: usePluginRollback,
  useSetup: usePluginSetup,
  useSettings: usePluginSettings,
  useFolder: usePluginFolder,
  useSpaceEnabled: usePluginSpaceEnabled,
  useGrantPermissions: usePluginGrantPermissions,
  useAccounts: usePluginAccounts,
  useSignInWatch: usePluginAccountSignInWatch,
  useUpdate: usePluginUpdate,
  useMarketplacesRefresh: usePluginMarketplacesRefresh,
  useMarketplace: usePluginMarketplace,
})

export const pluginPageQuery = (listingId: string) =>
  `?detailKind=plugin&detailSource=installed&detailInstalledId=${encodeURIComponent(listingId)}`

export const OuterPlugins = ({
  input: _input,
}: {
  readonly input: OuterPluginsSurfaceInput
}) => {
  const state = useResource(OuterPluginsResource, { version: 1 })
  const selectedId = useOuterClientRoutePluginsSelection()
  const navigation = useOuterRootViewNavigation()
  return (
    <OuterPluginsPresentation
      state={state}
      selectedId={selectedId}
      onSelect={(id) => navigation.open("/plugins", pluginPageQuery(id))}
      onBack={() => navigation.open("/plugins", "")}
    />
  )
}

export const OuterPluginsSidebar = ({
  selectedId,
  onSelectMarketplace,
  onSelectInstalled,
  titlebarInset,
  width,
}: {
  readonly selectedId: string | undefined
  readonly onSelectMarketplace: () => void
  readonly onSelectInstalled: (id: string) => void
  readonly titlebarInset?: boolean
  readonly width?: number
}) => {
  const state = useResource(OuterPluginsResource, { version: 1 })
  const [filter, setFilter] = useState("")
  const catalog =
    state.status === "ready" || state.status === "refreshing"
      ? state.value
      : undefined
  const listings = catalog?.sections.flatMap((section) => section.plugins) ?? []
  const installed = [
    ...(catalog === undefined ? [] : installedHere(catalog)),
  ].flatMap((id) => listings.find((listing) => listing.id === id) ?? [])
  const itemOf = (plugin: PluginListing) => ({
    id: plugin.id,
    label: plugin.name,
    keywords: plugin.description,
    leading: (
      <PluginMark
        monogram={plugin.monogram}
        image={plugin.image}
        color={identityColorValue(plugin.color)}
        size={20}
      />
    ),
  })
  return (
    <SectionSidebar
      title="Plugins"
      groups={[
        {
          id: "browse",
          items: [{ id: MARKETPLACE_ID, label: "Browse", icon: "store" }],
        },
        ...(installed.length === 0
          ? []
          : [
              {
                id: "installed",
                label: "Installed",
                items: installed
                  .toSorted((left, right) =>
                    left.name.localeCompare(right.name),
                  )
                  .map(itemOf),
              },
            ]),
      ]}
      selectedId={selectedId ?? MARKETPLACE_ID}
      onSelect={(id) =>
        id === MARKETPLACE_ID ? onSelectMarketplace() : onSelectInstalled(id)
      }
      search={{
        label: "Search plugins",
        value: filter,
        onValueChange: setFilter,
      }}
      titlebarInset={titlebarInset}
      width={width}
    />
  )
}
