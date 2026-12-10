import { useAction, useResource } from "@outer/constellation/react-dom"
import {
  Avatar,
  Button,
  ChoiceInput,
  Icon,
  PlaceTag,
  SettingsGroup,
  SettingsGroupSkeleton,
  SettingsPage,
  SettingsRow,
  SettingsSkeleton,
  VaultItemDialog,
  type VaultItemDraft,
  type VaultItemKind,
  type VaultItemPlace,
} from "@outer/ui-react"
import { useState } from "react"

import { APP_SETTINGS_SECTION_COPY } from "#internal/app-settings-contract"
import { installedDesktopShellBridge } from "#internal/desktop-shell-bridge"
import {
  VaultAction,
  type VaultCommand,
  VaultResource,
  type VaultSnapshot,
  type VaultSnapshotPlace,
} from "#vault-data"

type Password = VaultSnapshotPlace["passwords"][number]

const PASSWORD_KIND_LABEL = {
  login: "Login",
  token: "Token",
  aws_sigv4: "AWS SigV4",
} as const

const placeKey = (place: VaultSnapshotPlace) =>
  place.kind === "external"
    ? `${place.kind}:${place.spaceId}:${place.sourceId ?? ""}`
    : `${place.kind}:${place.spaceId}`

const placeNote = (place: VaultSnapshotPlace) =>
  place.kind === "account"
    ? "Named secrets your account's MCP servers and plugins use, in any Space that turns them on."
    : place.kind === "keychain"
      ? "Your logins and tokens, for agents in your personal Spaces. Shared Spaces never reach it."
      : place.kind === "external"
        ? `Supplied by ${place.sourceDisplayName ?? "an external password manager"}${place.sourceVault === undefined ? "" : ` (${place.sourceVault})`} and brokered by Outer.`
        : place.shared
          ? "Every member's agents in this Space can use these."
          : "Only this Space's agents can use these."

const placeKinds = (place: VaultSnapshotPlace): ReadonlyArray<VaultItemKind> =>
  !place.available
    ? []
    : place.kind === "account"
      ? ["secret"]
      : place.kind === "keychain"
        ? ["login", "token", "aws_sigv4"]
        : place.kind === "external"
          ? place.writable === true
            ? ["login", "token", "aws_sigv4"]
            : []
          : place.owned
            ? ["login", "token", "aws_sigv4", "secret"]
            : ["login", "token", "aws_sigv4"]

const passwordDetail = (password: Password) =>
  [
    password.username,
    PASSWORD_KIND_LABEL[password.kind],
    ...(password.requireApproval === true ? ["Asks before use"] : []),
    ...(password.methods === undefined ? [] : [password.methods.join(", ")]),
    ...(password.paths === undefined
      ? []
      : [`only ${password.paths.join(", ")}`]),
  ].join(" · ")

const RemoveControl = ({
  label,
  confirming,
  disabled,
  onAsk,
  onCancel,
  onRemove,
}: {
  readonly label: string
  readonly confirming: boolean
  readonly disabled: boolean
  readonly onAsk: () => void
  readonly onCancel: () => void
  readonly onRemove: () => void
}) =>
  confirming ? (
    <>
      <Button
        size="settings"
        variant="native"
        disabled={disabled}
        onPress={onCancel}
      >
        Cancel
      </Button>
      <Button
        size="settings"
        variant="native"
        label={`Remove ${label}`}
        disabled={disabled}
        onPress={onRemove}
      >
        Remove
      </Button>
    </>
  ) : (
    <Button
      size="settings"
      variant="native"
      label={`Remove ${label}`}
      disabled={disabled}
      onPress={onAsk}
    >
      Remove
    </Button>
  )

type VaultItem = {
  readonly key: string
  readonly place: VaultSnapshotPlace
  readonly kind: VaultItemKind
  readonly title: string
  readonly detail: string
  readonly label: string
  readonly remove: VaultCommand | undefined
  readonly protectedUse?: boolean
  readonly readOnlyLabel?: string
}

const itemsOf = (place: VaultSnapshotPlace): ReadonlyArray<VaultItem> =>
  place.passwords.map((password): VaultItem => {
    const external = place.kind === "external"
    const remove: VaultCommand | undefined = external
      ? undefined
      : {
          kind: "remove_password",
          spaceId: place.spaceId,
          holder: place.kind === "keychain" ? "keychain" : "space",
          site: password.site,
          username: password.username,
        }
    return password.name === undefined
      ? {
          key: `${placeKey(place)}:password:${password.site}:${password.username}`,
          place,
          kind: password.kind,
          title: password.site,
          detail: passwordDetail(password),
          label: `${password.username} on ${password.site}`,
          remove,
          protectedUse: password.requireApproval === true,
          ...(external
            ? {
                readOnlyLabel: `Managed in ${place.sourceDisplayName ?? "external vault"}`,
              }
            : {}),
        }
      : {
          key: `${placeKey(place)}:secret:${password.name}`,
          place,
          kind: "secret",
          title: password.name,
          detail: `Named secret · ${password.site}`,
          label: password.name,
          remove: place.owned ? remove : undefined,
        }
  })

const KIND_GROUPS: ReadonlyArray<{
  readonly kind: VaultItemKind
  readonly label: string
  readonly empty: string
  readonly note: string
}> = [
  {
    kind: "login",
    label: "Logins",
    empty: "No logins yet.",
    note: "An agent types a login only into its own site, and never reads it.",
  },
  {
    kind: "token",
    label: "Tokens",
    empty: "No tokens yet.",
    note: "A token is swapped in only on the way to its own site, so agents never read it.",
  },
  {
    kind: "aws_sigv4",
    label: "AWS SigV4",
    empty: "No AWS SigV4 credentials yet.",
    note: "Outer signs outbound AWS4-HMAC-SHA256 requests to the credential's site so agents never read the secret key.",
  },
  {
    kind: "secret",
    label: "Named secrets",
    empty: "No named secrets yet.",
    note: "MCP servers and plugins use these by name; agents never read them.",
  },
]

const PlaceMark = ({
  place,
  size,
}: {
  readonly place: VaultSnapshotPlace
  readonly size: "tag" | "heading"
}) =>
  size === "tag" ? (
    <PlaceTag
      name={place.name}
      {...(place.avatar === undefined ? {} : { avatar: place.avatar })}
      {...(place.kind === "space"
        ? {}
        : { icon: place.kind === "account" ? "person" : "lock" })}
    />
  ) : place.kind === "space" ? (
    <Avatar name={place.name} src={place.avatar} size="navigation" decorative />
  ) : (
    <Icon
      name={place.kind === "account" ? "person" : "lock"}
      size={16}
      tone="subtle"
    />
  )

const VaultItemRow = ({
  item,
  tagged,
  busy,
  confirming,
  setConfirming,
  onCommand,
}: {
  readonly item: VaultItem
  readonly tagged: boolean
  readonly busy: boolean
  readonly confirming: string | undefined
  readonly setConfirming: (key: string | undefined) => void
  readonly onCommand: (command: VaultCommand) => void
}) => {
  const remove = item.remove
  return (
    <SettingsRow
      variant="page"
      title={item.title}
      description={item.detail}
      {...(tagged
        ? { actions: <PlaceMark place={item.place} size="tag" /> }
        : {})}
      control={
        remove === undefined
          ? { kind: "value", value: item.readOnlyLabel ?? "Owner only" }
          : {
              kind: "custom",
              node: (
                <RemoveControl
                  label={item.label}
                  confirming={confirming === item.key}
                  disabled={busy}
                  onAsk={() => setConfirming(item.key)}
                  onCancel={() => setConfirming(undefined)}
                  onRemove={() => {
                    setConfirming(undefined)
                    onCommand(remove)
                  }}
                />
              ),
            }
      }
    />
  )
}

const VaultSkeleton = () => (
  <SettingsSkeleton label="Loading vault">
    <SettingsGroupSkeleton rows={[{ control: "button" }]} />
    <SettingsGroupSkeleton
      rows={[{ control: "button" }, { control: "button" }]}
    />
    <SettingsGroupSkeleton rows={[{ control: "button" }]} />
  </SettingsSkeleton>
)

type SavePasswordVaultCommand = Extract<
  VaultCommand,
  { readonly kind: "save_password" }
>

type MutableSavePasswordVaultCommand = {
  -readonly [K in keyof SavePasswordVaultCommand]: SavePasswordVaultCommand[K]
}

const commandOf = (
  place: VaultSnapshotPlace,
  draft: VaultItemDraft,
): VaultCommand => {
  if (draft.kind === "secret")
    return {
      kind: "save_password",
      spaceId: place.spaceId,
      holder: place.kind === "keychain" ? "keychain" : "space",
      site: draft.site,
      username: draft.name,
      passwordKind: "token",
      password: draft.secret,
      name: draft.name,
    }
  const command: MutableSavePasswordVaultCommand = {
    kind: "save_password",
    spaceId: place.spaceId,
    holder:
      place.kind === "keychain"
        ? "keychain"
        : place.kind === "external"
          ? "external"
          : "space",
    site: draft.site,
    username: draft.username,
    passwordKind: draft.kind,
    password: draft.secret,
  }
  if (draft.requireApproval === true) command.requireApproval = true
  if (place.kind === "external" && place.sourceId !== undefined)
    command.sourceId = place.sourceId
  if (draft.sessionToken !== undefined)
    command.fieldValues = { session_token: draft.sessionToken }
  return command
}

const ALL = "all"

const VaultContent = ({
  snapshot,
  busy,
  onCommand,
}: {
  readonly snapshot: VaultSnapshot
  readonly busy: boolean
  readonly onCommand: (command: VaultCommand) => void
}) => {
  const [confirming, setConfirming] = useState<string>()
  const [filter, setFilter] = useState(ALL)
  const chosen = snapshot.places.find((place) => placeKey(place) === filter)
  const places = chosen === undefined ? snapshot.places : [chosen]
  const reachable = places.filter((place) => place.available)
  const unreachable = places.filter((place) => !place.available)
  const items = reachable.flatMap(itemsOf)
  const row = (item: VaultItem, tagged: boolean) => (
    <VaultItemRow
      key={item.key}
      item={item}
      tagged={tagged}
      busy={busy}
      confirming={confirming}
      setConfirming={setConfirming}
      onCommand={onCommand}
    />
  )
  const countOf = (place: VaultSnapshotPlace) => place.passwords.length
  return (
    <>
      <SettingsGroup label="Show" variant="page">
        <ChoiceInput
          presentation="settings-page"
          label="Space"
          description="See everything, or only what one place keeps."
          value={chosen === undefined ? ALL : filter}
          choices={[
            { value: ALL, label: "All Spaces" },
            ...snapshot.places.map((place) => ({
              value: placeKey(place),
              label: `${place.name} (${countOf(place)})`,
            })),
          ]}
          onValueChange={setFilter}
        />
      </SettingsGroup>
      {KIND_GROUPS.filter(
        (group) =>
          chosen === undefined ||
          placeKinds(chosen).includes(group.kind) ||
          items.some((item) => item.kind === group.kind),
      ).map((group) => {
        const grouped = items.filter((item) => item.kind === group.kind)
        return (
          <SettingsGroup
            key={group.kind}
            label={group.label}
            note={group.note}
            variant="page"
          >
            {grouped.length === 0 ? (
              <SettingsRow
                variant="page"
                title={group.empty}
                control={{ kind: "value", value: "" }}
              />
            ) : (
              grouped.map((item) => row(item, chosen === undefined))
            )}
          </SettingsGroup>
        )
      })}
      {unreachable.length > 0 ? (
        <SettingsGroup
          label="Not reachable on this computer"
          note="These places' computers have not set up their custody keys here yet."
          variant="page"
        >
          {unreachable.map((place) => (
            <SettingsRow
              key={placeKey(place)}
              variant="page"
              title={place.name}
              {...(place.sourceReason === undefined
                ? {}
                : { description: place.sourceReason })}
              leading={<PlaceMark place={place} size="heading" />}
              control={{
                kind: "value",
                value:
                  place.sourceStatus === "locked"
                    ? "Locked"
                    : place.kind === "external"
                      ? "Unavailable"
                      : "",
              }}
            />
          ))}
        </SettingsGroup>
      ) : null}
    </>
  )
}

export function VaultSettingsPage() {
  const resource = useResource(VaultResource, { version: 1 })
  const action = useAction(VaultAction)
  const latest = action.state.latest
  const [adding, setAdding] = useState<{ readonly seen: unknown }>()
  const [touchIdError, setTouchIdError] = useState<string>()
  const snapshot =
    latest._tag === "succeeded"
      ? latest.value
      : resource.status === "ready" || resource.status === "refreshing"
        ? resource.value
        : undefined
  const busy = action.state.active.length > 0 || action.state.queued.length > 0
  if (
    adding !== undefined &&
    latest !== adding.seen &&
    latest._tag === "succeeded" &&
    !busy
  )
    setAdding(undefined)
  const executeCommand = (command: VaultCommand, promptReason?: string) => {
    setTouchIdError(undefined)
    const verifyTouchId =
      promptReason === undefined
        ? undefined
        : installedDesktopShellBridge()?.verifyTouchId
    if (promptReason === undefined || verifyTouchId === undefined) {
      action.execute(command)
      return
    }
    void verifyTouchId(promptReason)
      .then((result) => {
        if (result.status === "cancelled") {
          setTouchIdError(
            result.message ?? "Touch ID verification was cancelled.",
          )
          return
        }
        action.execute(command)
      })
      .catch(() => {
        setTouchIdError("Touch ID verification could not finish.")
      })
  }
  const places: ReadonlyArray<VaultItemPlace> =
    snapshot?.places.flatMap((place) => {
      const kinds = placeKinds(place)
      return kinds.length === 0
        ? []
        : [
            {
              id: placeKey(place),
              label: place.name,
              note: placeNote(place),
              kinds,
              supportsApproval: place.kind !== "external",
            },
          ]
    }) ?? []
  const copy = APP_SETTINGS_SECTION_COPY.vault
  return (
    <SettingsPage
      title={copy.title}
      description={copy.description}
      action={
        <Button
          size="settings"
          variant="native"
          disabled={places.length === 0 || busy}
          onPress={() => {
            setTouchIdError(undefined)
            setAdding({ seen: latest })
          }}
        >
          New item
        </Button>
      }
    >
      {touchIdError !== undefined && adding === undefined ? (
        <p role="alert">{touchIdError}</p>
      ) : null}
      {latest._tag === "expected-failure" && adding === undefined ? (
        <p role="alert">{latest.presentation.label}</p>
      ) : null}
      {snapshot !== undefined ? (
        <VaultContent
          snapshot={snapshot}
          busy={busy}
          onCommand={(command) =>
            executeCommand(
              command,
              command.kind === "remove_password"
                ? `remove saved password for ${command.site}`
                : undefined,
            )
          }
        />
      ) : resource.status === "pending" ? (
        <VaultSkeleton />
      ) : (
        <p role="alert">
          The vault is unavailable. Reopen this page to try again.
        </p>
      )}
      {adding !== undefined && snapshot !== undefined ? (
        <VaultItemDialog
          places={places}
          busy={busy}
          error={
            touchIdError ??
            (latest !== adding.seen && latest._tag === "expected-failure"
              ? latest.presentation.label
              : undefined)
          }
          onClose={() => {
            setTouchIdError(undefined)
            setAdding(undefined)
          }}
          onSubmit={(draft) => {
            const place = snapshot.places.find(
              (candidate) => placeKey(candidate) === draft.placeId,
            )
            if (place)
              executeCommand(
                commandOf(place, draft),
                draft.kind !== "secret" && draft.requireApproval === true
                  ? `save a protected password for ${draft.site}`
                  : undefined,
              )
          }}
        />
      ) : null}
    </SettingsPage>
  )
}
