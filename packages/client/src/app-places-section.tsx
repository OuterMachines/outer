import { useAction, useResource } from "@outer/constellation/react-dom"
import type { AppPlaceSummary } from "@outer/gate/contracts/app-place"
import {
  Button,
  CopyableCode,
  SettingsGroup,
  SettingsRow,
  Sheet,
  Stack,
  Text,
  ToggleListDialog,
} from "@outer/ui-react"
import { useState } from "react"

import {
  type AppPlacesList,
  type AppPlacesPairing,
  AppPlaceAttachAction,
  AppPlacePairAction,
  OuterAppPlacesResource,
} from "#app-places-data"

export type AppPlaceSpace = {
  readonly slug: string
  readonly name: string
  readonly id?: string | undefined
  readonly avatar?: string | undefined
}

const openLink = (url: string) => {
  if (!URL.canParse(url)) return
  const parsed = new URL(url)
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return
  window.open(parsed.toString(), "_blank", "noopener,noreferrer")
}

const stateLabel = (place: AppPlaceSummary) =>
  place.state === "running" ? "Running" : "Asleep"

const attachedLine = (
  place: AppPlaceSummary,
  spaces: ReadonlyArray<AppPlaceSpace>,
) => {
  const names = spaces
    .filter(
      (space) => space.id !== undefined && place.spaces.includes(space.id),
    )
    .map((space) => space.name)
  return names.length === 0
    ? "Not attached to any Space."
    : `Attached to ${names.join(", ")}.`
}

const useList = (): AppPlacesList | undefined => {
  const state = useResource(OuterAppPlacesResource, { version: 1 })
  return state.status === "ready" || state.status === "refreshing"
    ? state.value
    : undefined
}

const PairingDetails = ({
  pairing,
  kind,
  connected,
}: {
  readonly pairing: AppPlacesPairing
  readonly kind: string
  readonly connected: AppPlaceSummary | undefined
}) => (
  <Stack direction="column" gap="normal">
    <Text size="caption" tone="subtle">
      {pairing.steps}
    </Text>
    <SettingsGroup label="Pairing" variant="page">
      <SettingsRow
        variant="page"
        title="Pairing code"
        description={`Works once, within ${String(Math.round(pairing.expiresInSeconds / 60))} minutes.`}
        control={{
          kind: "custom",
          node: (
            <CopyableCode label="Copy the pairing code">
              {pairing.code}
            </CopyableCode>
          ),
        }}
      />
      <SettingsRow
        variant="page"
        title="Relay address"
        description={`Outer's relay on ${pairing.computer}.`}
        control={{
          kind: "custom",
          node: (
            <CopyableCode label="Copy the relay address">
              {pairing.address}
            </CopyableCode>
          ),
        }}
      />
      <SettingsRow
        variant="page"
        title={connected === undefined ? "Waiting" : "Paired"}
        description={
          connected === undefined
            ? `This shows the ${kind} once its extension connects.`
            : `${connected.name} is paired and ${stateLabel(connected).toLowerCase()}.`
        }
        control={{
          kind: "value",
          value: connected === undefined ? "Not yet" : stateLabel(connected),
        }}
      />
    </SettingsGroup>
    <SettingsGroup label="The extension" variant="page">
      {pairing.links.map((link) => (
        <SettingsRow
          key={link.url}
          variant="page"
          title={link.label}
          description={link.url}
          control={{
            kind: "custom",
            node: (
              <Button
                size="settings"
                variant="native"
                onPress={() => openLink(link.url)}
              >
                Open
              </Button>
            ),
          }}
        />
      ))}
    </SettingsGroup>
  </Stack>
)

const PairSheet = ({
  pluginId,
  kind,
  open,
  places,
  onClose,
}: {
  readonly pluginId: string
  readonly kind: string
  readonly open: boolean
  readonly places: ReadonlyArray<AppPlaceSummary>
  readonly onClose: () => void
}) => {
  const pair = useAction(AppPlacePairAction)
  const [before, setBefore] = useState<ReadonlySet<string>>()
  const busy = pair.state.active.length > 0 || pair.state.queued.length > 0
  const latest = pair.state.latest
  const pairing = latest._tag === "succeeded" ? latest.value : undefined
  const start = () => {
    setBefore(new Set(places.map((place) => place.placeId)))
    pair.execute({ version: 1, pluginId })
  }
  const connected =
    before === undefined
      ? undefined
      : places.find(
          (place) => !before.has(place.placeId) && place.state === "running",
        )
  return (
    <Sheet
      title={`Pair a ${kind}`}
      description={`Pair your own ${kind} on this computer so the agents of the Spaces you attach it to can work in it.`}
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          setBefore(undefined)
          onClose()
        }
      }}
      actions={
        <Button
          size="settings"
          variant={pairing === undefined ? "solid" : "native"}
          loading={busy}
          onPress={start}
        >
          {pairing === undefined ? "Get a pairing code" : "Get a new code"}
        </Button>
      }
    >
      {latest._tag === "expected-failure" ? (
        <Text tone="critical">{latest.presentation.label}</Text>
      ) : null}
      {pairing === undefined || before === undefined ? (
        <Text size="caption" tone="subtle">
          {`Outer gives you a one-time code for the ${kind}'s extension. Pairing reaches only Outer's relay on this computer.`}
        </Text>
      ) : (
        <PairingDetails pairing={pairing} kind={kind} connected={connected} />
      )}
    </Sheet>
  )
}

const AttachDialog = ({
  pluginId,
  kind,
  place,
  spaces,
  onClose,
}: {
  readonly pluginId: string
  readonly kind: string
  readonly place: AppPlaceSummary | undefined
  readonly spaces: ReadonlyArray<AppPlaceSpace>
  readonly onClose: () => void
}) => {
  const attach = useAction(AppPlaceAttachAction)
  const busy = attach.state.active.length > 0 || attach.state.queued.length > 0
  const latest = attach.state.latest
  return (
    <ToggleListDialog
      open={place !== undefined}
      title={place === undefined ? "Spaces" : `Spaces for ${place.name}`}
      description={`Choose the Spaces whose agents may use this ${kind}. It is attached to none until you turn one on.`}
      noun={{ one: "Space", many: "Spaces" }}
      emptyIcon="spaces"
      items={spaces.map((space) => ({
        id: space.slug,
        title: space.name,
        icon: "spaces" as const,
        avatar: { src: space.avatar },
        enabled:
          place !== undefined &&
          space.id !== undefined &&
          place.spaces.includes(space.id),
      }))}
      pending={busy}
      {...(latest._tag === "expected-failure"
        ? { error: latest.presentation.label }
        : {})}
      onToggle={(ids, enabled) => {
        if (place === undefined) return
        for (const space of ids)
          attach.execute({
            version: 1,
            pluginId,
            placeId: place.placeId,
            computerId: place.computerId,
            space,
            attached: enabled,
          })
      }}
      onClose={onClose}
    />
  )
}

export const AppPlacesPluginSection = ({
  pluginId,
  spaces,
}: {
  readonly pluginId: string
  readonly spaces: ReadonlyArray<AppPlaceSpace>
}) => {
  const list = useList()
  const [pairing, setPairing] = useState(false)
  const [choosing, setChoosing] = useState<string>()
  const offer = list?.offers.find(
    (candidate) => candidate.pluginId === pluginId,
  )
  if (list === undefined || offer === undefined) return null
  const kind = offer.kind
  const places = list.places.filter((place) => place.pluginId === pluginId)
  return (
    <SettingsGroup
      label={
        offer.pairs
          ? `Paired ${kind}s`
          : `${kind.charAt(0).toUpperCase()}${kind.slice(1)}s on this computer`
      }
      variant="page"
      {...(offer.pairs
        ? {
            action: (
              <Button
                size="settings"
                variant="native"
                onPress={() => setPairing(true)}
              >
                {`Pair a ${kind}`}
              </Button>
            ),
          }
        : {})}
    >
      {places.length === 0 ? (
        <SettingsRow
          variant="page"
          title={offer.pairs ? `No ${kind} paired yet` : `No ${kind} found`}
          description={
            offer.pairs
              ? `Pair a ${kind} on this computer, then attach it to the Spaces whose agents may use it.`
              : `This computer has no ${kind} to offer yet.`
          }
          control={{ kind: "value", value: "None" }}
        />
      ) : (
        places.map((place) => (
          <SettingsRow
            key={place.placeId}
            variant="page"
            title={place.name}
            description={
              place.state === "running"
                ? `Running on ${place.computer}. ${attachedLine(place, spaces)}`
                : `${place.detail ?? `Asleep on ${place.computer}.`} ${attachedLine(place, spaces)}`
            }
            wrapDescription
            actions={
              <Text size="caption" tone="subtle">
                {stateLabel(place)}
              </Text>
            }
            control={{
              kind: "custom",
              node: (
                <Button
                  size="settings"
                  variant="native"
                  onPress={() => setChoosing(place.placeId)}
                >
                  Spaces
                </Button>
              ),
            }}
          />
        ))
      )}
      {offer.pairs ? (
        <PairSheet
          pluginId={pluginId}
          kind={kind}
          open={pairing}
          places={places}
          onClose={() => setPairing(false)}
        />
      ) : null}
      <AttachDialog
        pluginId={pluginId}
        kind={kind}
        place={places.find((place) => place.placeId === choosing)}
        spaces={spaces}
        onClose={() => setChoosing(undefined)}
      />
    </SettingsGroup>
  )
}
