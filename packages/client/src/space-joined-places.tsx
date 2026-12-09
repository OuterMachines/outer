import { useAction, useResource } from "@outer/constellation/react-dom"
import type { OuterName } from "@outer/gate/contracts/addresses"
import type {
  JoinTokenCreated,
  JoinTokenCreateInput,
} from "@outer/gate/contracts/joined-place"
import type { Mutable } from "effect/Types"
import type { JoinedPlaceFacts } from "@outer/gate/contracts/space-places"
import {
  Button,
  ChoiceInput,
  CodeSnippet,
  DeleteConfirmation,
  EmptyState,
  FormDialog,
  FormLoading,
  Icon,
  PropertyList,
  SettingsGroup,
  SettingsPage,
  SettingsRow,
  Sheet,
  Stack,
  Text,
} from "@outer/ui-react"
import { Effect } from "effect"
import { useState } from "react"
import {
  JOINED_PLACE_RELEASE_DETAIL,
  JOIN_COMMAND_DETAIL,
  JOIN_ENVIRONMENT_DETAIL,
  JOIN_INSTALL_DETAIL,
  joinAddressChoiceDetail,
  joinListenerDetail,
  joinTokenDetail,
  joinTokenEndLine,
  joinTokenEnds,
  joinTokenRevocable,
  joinTokenRevokeDetail,
  joinTokenRevokeLabel,
  joinTokenStateWords,
  joinTokenUsesLine,
  joinedPlaceDate,
  joinedPlaceLeftLine,
  joinedPlaceStateWords,
  joinedPlaceSubtitle,
  machinesThatLeft,
  preferredJoinAddress,
} from "#internal/joined-places"
import {
  SpaceJoinedPlaceReleaseAction,
  type SpaceJoinedPlaces,
  SpaceJoinedPlacesResource,
  SpaceExecutionSettingsResource,
  SpacePlaceTokenMakeAction,
  SpacePlaceTokenRevokeAction,
} from "#internal/space-thread"

const expiryChoices = [
  { value: "1", label: "1 day" },
  { value: "7", label: "7 days (default)" },
  { value: "30", label: "30 days" },
  { value: "90", label: "90 days" },
] as const

const usesChoices = [
  { value: "any", label: "Any number" },
  { value: "1", label: "One" },
  { value: "10", label: "Ten" },
] as const

const actionRunning = (state: {
  readonly active: ReadonlyArray<unknown>
  readonly queued: ReadonlyArray<unknown>
}) => state.active.length + state.queued.length > 0

export function useSpaceJoinedPlaces(space: OuterName) {
  const make = useAction(SpacePlaceTokenMakeAction)
  const revoke = useAction(SpacePlaceTokenRevokeAction)
  const release = useAction(SpaceJoinedPlaceReleaseAction)
  const [seen, setSeen] = useState({
    make: make.state.latest,
    revoke: revoke.state.latest,
    release: release.state.latest,
    count: 0,
  })
  if (
    seen.make !== make.state.latest ||
    seen.revoke !== revoke.state.latest ||
    seen.release !== release.state.latest
  )
    setSeen({
      make: make.state.latest,
      revoke: revoke.state.latest,
      release: release.state.latest,
      count: seen.count + 1,
    })
  const state = useResource(SpaceJoinedPlacesResource, {
    space,
    refreshKey: seen.count,
  })
  const read =
    state.status === "ready" || state.status === "refreshing"
      ? state.value
      : undefined
  const [shown, setShown] = useState(read)
  if (read !== undefined && read !== shown) setShown(read)
  return {
    joined: read ?? shown,
    failed: state.status === "failed",
    make,
    revoke,
    release,
  }
}

type SpaceJoinedPlacesState = ReturnType<typeof useSpaceJoinedPlaces>

function CopyLine({
  label,
  text,
  copyLabel,
}: {
  readonly label: string
  readonly text: string
  readonly copyLabel: string
}) {
  const [copied, setCopied] = useState(false)
  const copy = () =>
    Effect.runFork(
      Effect.tryPromise(() => navigator.clipboard.writeText(text)).pipe(
        Effect.andThen(Effect.sync(() => setCopied(true))),
        Effect.ignore,
      ),
    )
  return (
    <Stack gap="tight">
      <CodeSnippet label={label} bounded>
        {text}
      </CodeSnippet>
      <Stack gap="tight" align="start">
        <Button
          size="settings"
          variant="native"
          label={`Copy the ${label.toLowerCase()}`}
          onPress={copy}
        >
          {copied ? "Copied" : copyLabel}
        </Button>
      </Stack>
    </Stack>
  )
}

function JoinCommand({ made }: { readonly made: JoinTokenCreated }) {
  return (
    <Stack gap="relaxed">
      <Stack gap="tight">
        <Text size="caption" tone="subtle">
          {JOIN_INSTALL_DETAIL}
        </Text>
        <CopyLine
          label="Install command"
          text={made.installCommand}
          copyLabel="Copy command"
        />
      </Stack>
      <Stack gap="tight">
        <Text size="caption" tone="subtle">
          {JOIN_COMMAND_DETAIL}
        </Text>
        <CopyLine
          label="Join command"
          text={made.joinCommand}
          copyLabel="Copy command"
        />
        <Text size="caption" tone="attention">
          {JOIN_ENVIRONMENT_DETAIL}
        </Text>
      </Stack>
      <Stack gap="tight">
        <Text size="caption" strong>
          Token secret
        </Text>
        <CopyLine
          label="Token secret"
          text={made.secret}
          copyLabel="Copy secret"
        />
        <Text size="caption" tone="attention">
          Copy it now. Outer shows this secret only once.
        </Text>
      </Stack>
      <Text size="caption" tone="subtle">
        {`${joinTokenUsesLine(made.token)} · ${joinTokenEndLine(made.token)}`}
      </Text>
    </Stack>
  )
}

function JoinTokenDialog({
  joined,
  making,
  error,
  onClose,
  onMake,
}: {
  readonly joined: SpaceJoinedPlaces
  readonly making: boolean
  readonly error: string | undefined
  readonly onClose: () => void
  readonly onMake: (token: JoinTokenCreateInput) => void
}) {
  const [expiry, setExpiry] = useState("7")
  const [uses, setUses] = useState("any")
  const [address, setAddress] = useState(preferredJoinAddress(joined.addresses))
  return (
    <FormDialog
      title="Add a machine"
      description="A machine Outer did not start, such as a CI runner or a server, runs Outer's exec server with this token and becomes one of this Space's places."
      busy={making}
      pending={making}
      ready={address !== undefined}
      submitLabel="Make token"
      pendingLabel="Making"
      error={error}
      onClose={onClose}
      onSubmit={() => {
        const token: Mutable<JoinTokenCreateInput> = {
          expiresInDays: Number(expiry),
        }
        if (uses !== "any") token.uses = Number(uses)
        if (address !== undefined) token.address = address
        onMake(token)
      }}
    >
      <Stack gap="relaxed">
        <Stack gap="tight">
          <ChoiceInput
            presentation="settings"
            label="Expires after"
            value={expiry}
            onValueChange={setExpiry}
            choices={expiryChoices}
          />
          <ChoiceInput
            presentation="settings"
            label="Machines it can add"
            value={uses}
            onValueChange={setUses}
            choices={usesChoices}
          />
          {joined.addresses.length === 0 ? null : (
            <ChoiceInput
              presentation="settings"
              label="Address it dials"
              description={joinAddressChoiceDetail(
                joined.addresses.find((choice) => choice.address === address),
              )}
              wrap
              value={address ?? ""}
              onValueChange={setAddress}
              choices={joined.addresses.map((choice) => ({
                value: choice.address,
                label: choice.label,
              }))}
            />
          )}
        </Stack>
        {address === undefined ? (
          <Text size="caption" tone="attention">
            This computer has no address a machine can dial yet.
          </Text>
        ) : (
          <Text size="caption" tone="subtle">
            {`The machine dials ${address}.`}
          </Text>
        )}
        {joined.installCommand === null ? null : (
          <Stack gap="tight">
            <Text size="caption" tone="subtle">
              {JOIN_INSTALL_DETAIL}
            </Text>
            <CodeSnippet label="Install command" bounded>
              {joined.installCommand}
            </CodeSnippet>
          </Stack>
        )}
        <Text size="caption" tone="subtle">
          {JOIN_ENVIRONMENT_DETAIL}
        </Text>
      </Stack>
    </FormDialog>
  )
}

function TokenRows({
  space,
  joined,
  state,
}: {
  readonly space: OuterName
  readonly joined: SpaceJoinedPlaces
  readonly state: SpaceJoinedPlacesState
}) {
  const [confirming, setConfirming] = useState<string>()
  const [revoking, setRevoking] = useState<string>()
  const running = actionRunning(state.revoke.state)
  const chosen = joined.tokens.find((token) => token.tokenId === confirming)
  return (
    <SettingsGroup label="Join tokens" variant="page">
      {joined.tokens.map((token) => {
        const ends = joinTokenEnds(token, joined.places)
        return (
          <SettingsRow
            key={token.tokenId}
            title={`Made ${joinedPlaceDate(token.madeAt)}`}
            description={joinTokenDetail(token)}
            wrapDescription
            control={{ kind: "value", value: joinTokenStateWords[token.state] }}
            actions={
              joinTokenRevocable(token, ends) ? (
                <Button
                  size="settings"
                  variant="native"
                  loading={running && revoking === token.tokenId}
                  onPress={() => setConfirming(token.tokenId)}
                >
                  {joinTokenRevokeLabel(ends)}
                </Button>
              ) : null
            }
          />
        )
      })}
      {chosen === undefined ? null : (
        <DeleteConfirmation
          message={`Revoke the token made ${joinedPlaceDate(chosen.madeAt)}?`}
          detail={joinTokenRevokeDetail(joinTokenEnds(chosen, joined.places))}
          confirmLabel="Revoke"
          pending={running}
          onCancel={() => setConfirming(undefined)}
          onConfirm={() => {
            setConfirming(undefined)
            setRevoking(chosen.tokenId)
            state.revoke.execute({ space, tokenId: chosen.tokenId })
          }}
        />
      )}
    </SettingsGroup>
  )
}

function ListenerRows({ joined }: { readonly joined: SpaceJoinedPlaces }) {
  if (joined.listeners.length === 0) return null
  return (
    <SettingsGroup label="Addresses machines dial" variant="page">
      {joined.listeners.map((listener) => (
        <SettingsRow
          key={listener.address}
          title={listener.address}
          description={joinListenerDetail(listener, joined)}
          wrapDescription
          control={{
            kind: "value",
            value: listener.listening ? "Listening" : "Not listening",
          }}
        />
      ))}
    </SettingsGroup>
  )
}

function JoinedMachineRows({
  space,
  joined,
}: {
  readonly space: OuterName
  readonly joined: SpaceJoinedPlaces
}) {
  const [opened, setOpened] = useState<string>()
  const now = Date.now()
  const active = joined.places.filter((place) => place.state !== "gone")
  const left = machinesThatLeft(joined.places)
  const shown = joined.places.find((place) => place.placeId === opened)
  return (
    <>
      {active.length === 0 ? null : (
        <SettingsGroup label="Joined machines" variant="page">
          {active.map((place) => (
            <SettingsRow
              key={place.placeId}
              title={place.name}
              description={`${joinedPlaceStateWords[place.state]} · ${joinedPlaceSubtitle(place.joinedAt, now)}`}
              wrapDescription
              control={{ kind: "navigate" }}
              onPress={() => setOpened(place.placeId)}
            />
          ))}
        </SettingsGroup>
      )}
      {left.length === 0 ? null : (
        <SettingsGroup label="Machines that left" variant="page">
          {left.map((place) => (
            <SettingsRow
              key={place.placeId}
              title={place.name}
              description={joinedPlaceLeftLine(place, now)}
              wrapDescription
              control={{ kind: "custom", node: null }}
            />
          ))}
        </SettingsGroup>
      )}
      <Sheet
        title={shown?.name ?? "Joined machine"}
        open={shown !== undefined}
        onOpenChange={(next) => {
          if (!next) setOpened(undefined)
        }}
      >
        {shown === undefined ? null : (
          <Stack gap="relaxed">
            <Text size="caption" tone="subtle">
              {`${joinedPlaceStateWords[shown.state]} · ${joinedPlaceSubtitle(shown.joinedAt, now)}`}
            </Text>
            <JoinedPlaceRelease
              space={space}
              placeId={shown.placeId}
              name={shown.name}
              joined={shown}
            />
          </Stack>
        )}
      </Sheet>
    </>
  )
}

export function SpacePlacesSettings({
  space,
  name,
}: {
  readonly space: OuterName
  readonly name: string
}) {
  const settings = useResource(SpaceExecutionSettingsResource, { space })
  const setup =
    settings.status === "ready" || settings.status === "refreshing"
      ? settings.value
      : undefined
  const owner = setup?.mayChange.agent === true
  const state = useSpaceJoinedPlaces(space)
  const { joined, make, revoke, release } = state
  const [adding, setAdding] = useState(false)
  const [openedOver, setOpenedOver] = useState({
    adding,
    latest: make.state.latest,
  })
  if (openedOver.adding !== adding)
    setOpenedOver({ adding, latest: make.state.latest })
  const latestMade = make.state.latest
  const made =
    adding &&
    latestMade !== openedOver.latest &&
    latestMade._tag === "succeeded" &&
    latestMade.value.space === space
      ? latestMade.value.made
      : undefined
  const makeError =
    adding &&
    latestMade !== openedOver.latest &&
    latestMade._tag === "expected-failure"
      ? latestMade.presentation.label
      : undefined
  const listError =
    revoke.state.latest._tag === "expected-failure"
      ? revoke.state.latest.presentation.label
      : release.state.latest._tag === "expected-failure"
        ? release.state.latest.presentation.label
        : undefined
  return (
    <SettingsPage
      title="Places"
      description={`Machines Outer did not start, such as CI runners and servers, that join ${name} as places.`}
      action={
        owner && joined !== undefined ? (
          <Button
            size="settings"
            variant="native"
            onPress={() => setAdding(true)}
          >
            <Icon name="plus" size={14} tone="inherit" />
            Add a machine
          </Button>
        ) : null
      }
    >
      {setup === undefined ? (
        settings.status === "failed" ? (
          <Text tone="critical">This Space's places could not be read.</Text>
        ) : (
          <FormLoading presentation="settings" />
        )
      ) : !owner ? (
        <Text size="caption" tone="subtle">
          {`Only ${setup.owner}, the Space's owner, adds machines to it.`}
        </Text>
      ) : joined === undefined ? (
        state.failed ? (
          <Text tone="critical">
            This Space's join tokens could not be read.
          </Text>
        ) : (
          <FormLoading presentation="settings" />
        )
      ) : (
        <Stack gap="relaxed">
          {joined.tokens.length === 0 && joined.places.length === 0 ? (
            <EmptyState
              icon="cloud"
              title="No machines joined"
              description="A CI runner or a server can join this Space as a place with a token you make here."
            />
          ) : (
            <>
              <JoinedMachineRows space={space} joined={joined} />
              {joined.tokens.length === 0 ? null : (
                <TokenRows space={space} joined={joined} state={state} />
              )}
            </>
          )}
          <ListenerRows joined={joined} />
          {listError === undefined ? null : (
            <Text tone="critical">{listError}</Text>
          )}
          {adding && made === undefined ? (
            <JoinTokenDialog
              joined={joined}
              making={actionRunning(make.state)}
              error={makeError}
              onClose={() => setAdding(false)}
              onMake={(token) => make.execute({ space, token })}
            />
          ) : null}
          <Sheet
            title="Token made"
            open={adding && made !== undefined}
            onOpenChange={(next) => {
              if (!next) setAdding(false)
            }}
          >
            {made === undefined ? null : <JoinCommand made={made} />}
          </Sheet>
        </Stack>
      )}
    </SettingsPage>
  )
}

export function JoinedPlaceRelease({
  space,
  placeId,
  name,
  joined,
}: {
  readonly space: OuterName
  readonly placeId: string
  readonly name: string
  readonly joined: JoinedPlaceFacts
}) {
  const release = useAction(SpaceJoinedPlaceReleaseAction)
  const [confirming, setConfirming] = useState(false)
  const latest = release.state.latest
  const labels = Object.entries(joined.labels)
  return (
    <Stack gap="relaxed">
      <Stack gap="tight">
        <Text size="caption" strong>
          Joined with a token
        </Text>
        {labels.length === 0 ? null : (
          <PropertyList
            entries={labels.map(([label, value]) => ({
              label,
              value,
              mono: true,
            }))}
          />
        )}
      </Stack>
      {joined.state === "gone" ? null : confirming ? (
        <DeleteConfirmation
          message={`Release ${name}?`}
          detail={JOINED_PLACE_RELEASE_DETAIL}
          confirmLabel="Release"
          pending={actionRunning(release.state)}
          onCancel={() => setConfirming(false)}
          onConfirm={() => {
            setConfirming(false)
            release.execute({ space, placeId })
          }}
        />
      ) : (
        <Stack gap="tight" align="start">
          <Button
            size="settings"
            variant="native"
            loading={actionRunning(release.state)}
            onPress={() => setConfirming(true)}
          >
            Release
          </Button>
        </Stack>
      )}
      {latest._tag === "expected-failure" ? (
        <Text size="caption" tone="critical">
          {latest.presentation.label}
        </Text>
      ) : null}
    </Stack>
  )
}
