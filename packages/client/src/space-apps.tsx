import { useAction, useResource } from "@outer/constellation/react-dom"
import type { OuterName } from "@outer/gate/contracts/addresses"
import {
  Button,
  EmptyState,
  Icon,
  PluginAccountsConsentDialog,
  RootRow,
  RootRowsLoading,
  SearchField,
  SettingsGroup,
  SettingsPanelFloat,
  Stack,
  ToggleListDialog,
} from "@outer/ui-react"
import { useState } from "react"
import {
  SpaceAppEnabledAction,
  SpaceAppsResource,
} from "#internal/space-thread"
import type { SpaceThreadApp } from "#internal/space-thread-contract"

const asksForAccounts = (app: SpaceThreadApp) =>
  (app.usesAccounts ?? []).some(
    (uses) => !(app.grantedAccounts ?? []).includes(uses.family),
  )

export function SpaceAppsList({
  space,
  color,
}: {
  readonly space: OuterName
  readonly color?: string
}) {
  const listed = useResource(SpaceAppsResource, { space })
  const toggle = useAction(SpaceAppEnabledAction)
  const [editing, setEditing] = useState(false)
  const [filter, setFilter] = useState("")
  const [asking, setAsking] = useState<ReadonlyArray<string>>([])
  const latest = toggle.state.latest
  const [wanted, setWanted] = useState<{
    readonly changes: ReadonlyMap<string, boolean>
    readonly after: typeof latest
  }>()
  const listedApps =
    listed.status === "ready" || listed.status === "refreshing"
      ? listed.value
      : undefined
  const [toggledOver, setToggledOver] = useState({
    latest,
    listed: listedApps,
  })
  if (toggledOver.latest !== latest)
    setToggledOver({ latest, listed: listedApps })
  const apps =
    latest._tag === "succeeded" &&
    latest.value.space === space &&
    toggledOver.listed === listedApps
      ? latest.value.apps
      : listedApps
  if (apps === undefined)
    return listed.status === "failed" ? (
      <EmptyState
        icon="store"
        title="Plugins unavailable"
        description="This space's plugins could not be loaded."
      />
    ) : (
      <RootRowsLoading label="Loading plugins" />
    )
  const enabled = apps.filter((app) => app.enabled)
  const needle = filter.trim().toLowerCase()
  const shown = enabled.filter(
    (app) =>
      needle === "" ||
      app.name.toLowerCase().includes(needle) ||
      app.description.toLowerCase().includes(needle),
  )
  const pending =
    toggle.state.active.length > 0 || toggle.state.queued.length > 0
  const changes =
    wanted !== undefined && (pending || wanted.after === latest)
      ? wanted.changes
      : undefined
  const turn = (
    pluginIds: ReadonlyArray<string>,
    on: boolean,
    accounts?: ReadonlyArray<string>,
  ) => {
    if (pluginIds.length === 0) return
    setWanted({
      changes: new Map([
        ...(changes ?? []),
        ...pluginIds.map((pluginId) => [pluginId, on] as const),
      ]),
      after: latest,
    })
    for (const pluginId of pluginIds)
      toggle.execute({
        space,
        pluginId,
        enabled: on,
        ...(accounts === undefined ? {} : { accounts }),
      })
  }
  const consenting = apps.find((app) => app.id === asking[0])
  return (
    <Stack gap="relaxed">
      {enabled.length === 0 ? (
        <EmptyState
          icon="store"
          title="No plugins yet"
          description="Plugins you add to this space will appear here."
        />
      ) : (
        <>
          <SearchField
            presentation="glass"
            label="Filter plugins"
            value={filter}
            onValueChange={setFilter}
          />
          {shown.length === 0 ? (
            <EmptyState
              icon="store"
              title="No plugins match"
              description="Try another name or description."
            />
          ) : (
            <SettingsGroup label="Plugins" plain>
              {shown.map((app) => (
                <RootRow
                  key={app.id}
                  title={app.name}
                  detail={app.description}
                  elapsed={app.default ? "Default" : "Added"}
                  icon="store"
                  image={app.image ?? "outer"}
                  iconColor={app.image === undefined ? color : undefined}
                  onPress={() => setEditing(true)}
                />
              ))}
            </SettingsGroup>
          )}
        </>
      )}
      <SettingsPanelFloat>
        <Button variant="native" onPress={() => setEditing(true)}>
          <Icon name="edit" size={14} tone="inherit" />
          Edit plugins
        </Button>
      </SettingsPanelFloat>
      <ToggleListDialog
        open={editing}
        title="Plugins"
        description="Choose which plugins this space can use."
        noun={{ one: "plugin", many: "plugins" }}
        emptyIcon="store"
        items={apps.map((app) => ({
          id: app.id,
          title: app.name,
          detail: app.description,
          icon: "store",
          enabled: changes?.get(app.id) ?? app.enabled,
          image: app.image ?? "outer",
        }))}
        pending={false}
        error={
          latest._tag === "expected-failure"
            ? latest.presentation.label
            : undefined
        }
        onToggle={(pluginIds, on) => {
          const asks = on
            ? apps
                .filter(
                  (app) => pluginIds.includes(app.id) && asksForAccounts(app),
                )
                .map((app) => app.id)
            : []
          turn(
            pluginIds.filter((pluginId) => !asks.includes(pluginId)),
            on,
          )
          setAsking([...asking, ...asks])
        }}
        onClose={() => setEditing(false)}
      />
      {consenting === undefined ? null : (
        <PluginAccountsConsentDialog
          key={consenting.id}
          pluginName={consenting.name}
          families={(consenting.usesAccounts ?? []).map((uses) => uses.name)}
          onAllow={() => {
            turn(
              [consenting.id],
              true,
              (consenting.usesAccounts ?? []).map((uses) => uses.family),
            )
            setAsking(asking.slice(1))
          }}
          onDecline={() => setAsking(asking.slice(1))}
        />
      )}
    </Stack>
  )
}
