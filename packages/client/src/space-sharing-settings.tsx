import { useAction, useResource } from "@outer/constellation/react-dom"
import type { OuterName } from "@outer/gate/contracts/addresses"
import type {
  SharedSpaceInviteCreated,
  SharedSpaceRole,
  SpaceSharedRoomSummary,
} from "@outer/gate/contracts/shared-spaces"
import {
  Button,
  ChoiceInput,
  CodeSnippet,
  DeleteConfirmation,
  EmptyState,
  FormDialog,
  FormLoading,
  Icon,
  SettingsGroup,
  SettingsPage,
  SettingsRow,
  Stack,
  StatusBadge,
  Surface,
  Text,
  TextInput,
} from "@outer/ui-react"
import { Effect } from "effect"
import { useState } from "react"
import {
  SharedSpaceAccountsResource,
  SharedSpaceJoinAction,
  SharedSpaceLeaveAction,
  SpaceInviteCreateAction,
  SpaceInviteRevokeAction,
  SpaceMemberUpdateAction,
  SpaceSharingOverviewResource,
} from "#internal/space-thread"

const roleChoices = [
  { value: "contributor", label: "Contributor" },
  { value: "viewer", label: "Viewer (read-only)" },
] as const

const actionRunning = (state: {
  readonly active: ReadonlyArray<unknown>
  readonly queued: ReadonlyArray<unknown>
}) => state.active.length + state.queued.length > 0

function formatShortDate(iso: string): string {
  const parsed = Date.parse(iso)
  if (!Number.isFinite(parsed)) return iso
  return new Date(parsed).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  })
}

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

function InviteCreatedView({
  created,
}: {
  readonly created: SharedSpaceInviteCreated
}) {
  return (
    <Stack gap="relaxed">
      <Text size="caption" tone="subtle">
        Send this one-time invite to the person you want to join{" "}
        {created.spaceName} as a{" "}
        {created.role === "viewer" ? "viewer (read-only)" : "contributor"}.
        Outer shows this code only once.
      </Text>
      {created.inviteLink !== null ? (
        <CopyLine
          label="Invite link"
          text={created.inviteLink}
          copyLabel="Copy invite link"
        />
      ) : null}
      <CopyLine
        label="One-time code"
        text={created.code}
        copyLabel="Copy code"
      />
      {created.addresses.length > 0 ? (
        <CopyLine
          label="Your Outer address"
          text={created.addresses[0] ?? ""}
          copyLabel="Copy address"
        />
      ) : null}
      <Text size="caption" tone="subtle">
        Expires {formatShortDate(created.expiresAt)} · Single use
      </Text>
    </Stack>
  )
}

function OwnerSpaceSharingSettings({
  space,
  name,
}: {
  readonly space: OuterName
  readonly name: string
}) {
  const createInvite = useAction(SpaceInviteCreateAction)
  const revokeInvite = useAction(SpaceInviteRevokeAction)
  const updateMember = useAction(SpaceMemberUpdateAction)

  const [seen, setSeen] = useState({
    create: createInvite.state.latest,
    revoke: revokeInvite.state.latest,
    update: updateMember.state.latest,
    count: 0,
  })
  if (
    seen.create !== createInvite.state.latest ||
    seen.revoke !== revokeInvite.state.latest ||
    seen.update !== updateMember.state.latest
  ) {
    setSeen({
      create: createInvite.state.latest,
      revoke: revokeInvite.state.latest,
      update: updateMember.state.latest,
      count: seen.count + 1,
    })
  }

  const overviewState = useResource(SpaceSharingOverviewResource, {
    space,
    refreshKey: seen.count,
  })
  const overview =
    overviewState.status === "ready" || overviewState.status === "refreshing"
      ? overviewState.value
      : undefined

  const [inviteOpen, setInviteOpen] = useState(false)
  const [inviteRole, setInviteRole] = useState<SharedSpaceRole>("contributor")
  const [inviteLabel, setInviteLabel] = useState("")
  const [createdInvite, setCreatedInvite] = useState<
    SharedSpaceInviteCreated | undefined
  >(undefined)
  const [submittedCreate, setSubmittedCreate] = useState(
    createInvite.state.latest,
  )

  if (
    inviteOpen &&
    createdInvite === undefined &&
    createInvite.state.latest !== submittedCreate &&
    createInvite.state.latest._tag === "succeeded"
  ) {
    setCreatedInvite(createInvite.state.latest.value.created)
  }

  const creating = actionRunning(createInvite.state)
  const revoking = actionRunning(revokeInvite.state)
  const updating = actionRunning(updateMember.state)

  const createError =
    inviteOpen &&
    createInvite.state.latest !== submittedCreate &&
    createInvite.state.latest._tag === "expected-failure"
      ? createInvite.state.latest.presentation.label
      : undefined

  return (
    <SettingsPage
      title="Sharing"
      description={`Invite other Outer users into ${name}. The Space stays on your computers as one shared room.`}
      action={
        <Button
          size="settings"
          variant="native"
          label="Invite someone"
          onPress={() => {
            setInviteRole("contributor")
            setInviteLabel("")
            setCreatedInvite(undefined)
            setSubmittedCreate(createInvite.state.latest)
            setInviteOpen(true)
          }}
        >
          <Icon name="plus" size={14} tone="inherit" />
          Invite someone
        </Button>
      }
    >
      <Stack gap="relaxed">
        <SettingsGroup
          label="People with access"
          variant="page"
          note="Contributors can read, post, and start work on their own model accounts. Viewers can read everything live but cannot post or start work."
        >
          {overviewState.status === "pending" && overview === undefined ? (
            <FormLoading presentation="settings" />
          ) : overview === undefined ? (
            <EmptyState
              icon="person"
              title="Sharing could not be loaded"
              description="Try reopening Space settings."
            />
          ) : overview.members.length === 0 ? (
            <EmptyState
              icon="person"
              title="No one else has joined yet"
              description="Create a one-time invite link to share this Space with someone."
            />
          ) : (
            overview.members.map((member) => {
              const revoked = member.status === "revoked"
              const label = member.displayName ?? member.personId
              return (
                <SettingsRow
                  key={member.personId}
                  title={label}
                  description={
                    revoked
                      ? `Access revoked · joined ${formatShortDate(member.joinedAt)}`
                      : `${member.role === "viewer" ? "Viewer (read-only)" : "Contributor"} · joined ${formatShortDate(member.joinedAt)}`
                  }
                  wrapDescription
                  control={{
                    kind: "custom",
                    node: (
                      <Stack direction="row" gap="tight" align="center">
                        {revoked ? (
                          <StatusBadge label="Revoked" signal="error" />
                        ) : (
                          <ChoiceInput
                            presentation="glass-bare"
                            label={`Role for ${label}`}
                            value={member.role}
                            disabled={updating}
                            choices={roleChoices}
                            onValueChange={(nextRole) => {
                              if (
                                nextRole !== "contributor" &&
                                nextRole !== "viewer"
                              )
                                return
                              updateMember.execute({
                                space,
                                memberId: member.personId,
                                patch: { role: nextRole },
                              })
                            }}
                          />
                        )}
                        <Button
                          size="settings"
                          variant="native"
                          {...(revoked ? {} : { tone: "critical" as const })}
                          disabled={updating}
                          label={
                            revoked
                              ? `Restore access for ${label}`
                              : `Revoke access for ${label}`
                          }
                          onPress={() =>
                            updateMember.execute({
                              space,
                              memberId: member.personId,
                              patch: {
                                access: revoked ? "active" : "revoked",
                              },
                            })
                          }
                        >
                          {revoked ? "Restore" : "Revoke"}
                        </Button>
                      </Stack>
                    ),
                  }}
                />
              )
            })
          )}
        </SettingsGroup>

        {overview !== undefined && overview.pendingInvites.length > 0 ? (
          <SettingsGroup
            label="Pending invites"
            variant="page"
            note="Single-use invites that have not been redeemed yet."
          >
            {overview.pendingInvites.map((invite) => (
              <SettingsRow
                key={invite.inviteId}
                title={invite.label ?? "One-time invite"}
                description={`${invite.role === "viewer" ? "Viewer" : "Contributor"} · expires ${formatShortDate(invite.expiresAt)}`}
                wrapDescription
                control={{
                  kind: "custom",
                  node: (
                    <Button
                      size="settings"
                      variant="native"
                      tone="critical"
                      disabled={revoking}
                      label="Revoke invite"
                      onPress={() =>
                        revokeInvite.execute({
                          space,
                          inviteId: invite.inviteId,
                        })
                      }
                    >
                      Revoke
                    </Button>
                  ),
                }}
              />
            ))}
          </SettingsGroup>
        ) : null}

        <SettingsGroup
          label="How shared Spaces work"
          variant="page"
          note="Nothing is copied to a guest's computer. This Space's own agent runs on your model accounts; work a contributor starts runs through their own Outer models and subscriptions without sharing credentials."
        >
          <SettingsRow
            title="Room availability"
            description="While all of your computers are offline, guests see the Space as closed until one of your computers comes back."
            wrapDescription
            control={{ kind: "value", value: "Owner fleet" }}
          />
        </SettingsGroup>
      </Stack>

      {inviteOpen ? (
        <FormDialog
          title={
            createdInvite === undefined
              ? `Invite to ${name}`
              : `Invite ready for ${name}`
          }
          description={
            createdInvite === undefined
              ? "Generate a one-time invite link and code for another Outer user."
              : "Share this link or code with the person you are inviting."
          }
          busy={creating}
          pending={creating}
          ready={true}
          submitLabel={createdInvite === undefined ? "Create invite" : "Done"}
          pendingLabel="Creating"
          error={createError}
          onClose={() => setInviteOpen(false)}
          onSubmit={() => {
            if (createdInvite !== undefined) {
              setInviteOpen(false)
              return
            }
            setSubmittedCreate(createInvite.state.latest)
            createInvite.execute({
              space,
              invite: {
                role: inviteRole,
                ...(inviteLabel.trim().length > 0
                  ? { label: inviteLabel.trim() }
                  : {}),
              },
            })
          }}
        >
          {createdInvite !== undefined ? (
            <InviteCreatedView created={createdInvite} />
          ) : (
            <Stack gap="relaxed">
              <ChoiceInput
                presentation="settings"
                label="Role"
                value={inviteRole}
                choices={roleChoices}
                onValueChange={(next) => {
                  if (next === "contributor" || next === "viewer") {
                    setInviteRole(next)
                  }
                }}
              />
              <TextInput
                presentation="form"
                label="Label (optional)"
                placeholder="e.g. Alex"
                value={inviteLabel}
                onValueChange={setInviteLabel}
              />
            </Stack>
          )}
        </FormDialog>
      ) : null}
    </SettingsPage>
  )
}

function GuestSpaceSharingSettings({
  spaceId,
  name,
  sharedRoom,
  onLeft,
}: {
  readonly spaceId: string
  readonly name: string
  readonly sharedRoom: SpaceSharedRoomSummary
  readonly onLeft: () => void
}) {
  const leaveAction = useAction(SharedSpaceLeaveAction)

  const [submittedLeave, setSubmittedLeave] = useState(leaveAction.state.latest)
  const [confirmLeave, setConfirmLeave] = useState(false)
  if (
    leaveAction.state.latest !== submittedLeave &&
    leaveAction.state.latest._tag === "succeeded"
  ) {
    setSubmittedLeave(leaveAction.state.latest)
    onLeft()
  }

  const accountsState = useResource(SharedSpaceAccountsResource, {
    spaceId,
    refreshKey: 0,
  })
  const accounts =
    accountsState.status === "ready" || accountsState.status === "refreshing"
      ? accountsState.value
      : undefined

  const ownerDisplay = sharedRoom.ownerName ?? "the Space owner"
  const roleLabel =
    sharedRoom.role === "viewer" ? "Viewer (read-only)" : "Contributor"
  const statusBadge =
    sharedRoom.status === "connected" ? (
      <StatusBadge label="Connected" signal="complete" />
    ) : sharedRoom.status === "revoked" ? (
      <StatusBadge label="Revoked" signal="error" />
    ) : (
      <StatusBadge label="Offline" signal="attention" />
    )

  const leaving = actionRunning(leaveAction.state)

  return (
    <SettingsPage
      title="Shared Space"
      description={`${name} is hosted on ${ownerDisplay}'s Outer computers.`}
    >
      <Stack gap="relaxed">
        <SettingsGroup label="Room status" variant="page">
          <SettingsRow
            title="Hosted by"
            description={ownerDisplay}
            control={{ kind: "custom", node: statusBadge }}
          />
          <SettingsRow
            title="Your role"
            description={
              sharedRoom.role === "viewer"
                ? "You can read conversations and Tasks live, but cannot post or start work."
                : "You can read, post in the room, and start your own Tasks."
            }
            wrapDescription
            control={{ kind: "value", value: roleLabel }}
          />
        </SettingsGroup>

        {sharedRoom.role === "contributor" ? (
          <SettingsGroup
            label="Your models & agents"
            variant="page"
            note="The Space's own agent runs on the owner's accounts. Work you start in this Space runs through your own Outer models, subscriptions, and agents — your credentials never leave your computer."
          >
            {sharedRoom.status !== "connected" ? (
              <EmptyState
                icon="link"
                title={
                  sharedRoom.status === "revoked"
                    ? "Access revoked"
                    : "Space is offline"
                }
                description="Your Outer models bridge automatically while the owner's computer is online."
              />
            ) : accountsState.status === "pending" && accounts === undefined ? (
              <FormLoading presentation="settings" />
            ) : accounts === undefined || accounts.accounts.length === 0 ? (
              <EmptyState
                icon="link"
                title="No Outer model account connected"
                description="Sign in to a subscription or connect a provider in your Outer settings to start Tasks in shared Spaces."
              />
            ) : (
              <>
                <SettingsRow
                  title="Live model bridge"
                  description="Streams your Tasks' model calls through your own Outer while you are connected."
                  wrapDescription
                  control={{
                    kind: "custom",
                    node: accounts.bridgeConnected ? (
                      <StatusBadge label="Bridged" signal="complete" />
                    ) : (
                      <StatusBadge label="Connecting" signal="attention" />
                    ),
                  }}
                />
                {accounts.accounts.map((account) => (
                  <SettingsRow
                    key={account.accountId}
                    title={account.label}
                    description={`${account.providerId} · ${account.kind === "oauth" ? "Subscription" : account.kind === "api_key" ? "API key" : account.kind}`}
                    control={{
                      kind: "value",
                      value: account.isDefault ? "Default" : "Available",
                    }}
                  />
                ))}
              </>
            )}
          </SettingsGroup>
        ) : null}

        <SettingsGroup label="Leave Space" variant="page">
          {confirmLeave ? (
            <DeleteConfirmation
              message={`Leave ${name}?`}
              detail="You will no longer see this shared Space in your Outer until the owner invites you again."
              confirmLabel="Leave Space"
              pending={leaving}
              onCancel={() => setConfirmLeave(false)}
              onConfirm={() => {
                setSubmittedLeave(leaveAction.state.latest)
                leaveAction.execute({ spaceId })
              }}
            />
          ) : (
            <SettingsRow
              title={`Leave ${name}`}
              description="Removes this shared Space from your Outer. You will need a new invite to rejoin."
              wrapDescription
              control={{
                kind: "custom",
                node: (
                  <Button
                    size="settings"
                    variant="native"
                    tone="critical"
                    disabled={leaving}
                    label={`Leave ${name}`}
                    onPress={() => setConfirmLeave(true)}
                  >
                    Leave Space
                  </Button>
                ),
              }}
            />
          )}
        </SettingsGroup>
      </Stack>
    </SettingsPage>
  )
}

export function SpaceSharingSettings({
  space,
  spaceId,
  name,
  sharedRoom,
  onLeft,
}: {
  readonly space: OuterName
  readonly spaceId: string | undefined
  readonly name: string
  readonly sharedRoom: SpaceSharedRoomSummary | undefined
  readonly onLeft: () => void
}) {
  if (sharedRoom?.remote === true && spaceId !== undefined) {
    return (
      <GuestSpaceSharingSettings
        spaceId={spaceId}
        name={name}
        sharedRoom={sharedRoom}
        onLeft={onLeft}
      />
    )
  }
  return <OwnerSpaceSharingSettings space={space} name={name} />
}

export function JoinSharedSpaceDialog({
  onClose,
  onJoined,
}: {
  readonly onClose: () => void
  readonly onJoined: (localSlug: string) => void
}) {
  const joinAction = useAction(SharedSpaceJoinAction)
  const [mode, setMode] = useState<"link" | "manual">("link")
  const [inviteLink, setInviteLink] = useState("")
  const [address, setAddress] = useState("")
  const [code, setCode] = useState("")
  const [submitted, setSubmitted] = useState(joinAction.state.latest)

  if (
    joinAction.state.latest !== submitted &&
    joinAction.state.latest._tag === "succeeded"
  ) {
    setSubmitted(joinAction.state.latest)
    onJoined(joinAction.state.latest.value.space.localSlug)
  }

  const joining = actionRunning(joinAction.state)
  const error =
    joinAction.state.latest !== submitted &&
    joinAction.state.latest._tag === "expected-failure"
      ? joinAction.state.latest.presentation.label
      : undefined
  const ready =
    mode === "link"
      ? inviteLink.trim().length > 0
      : address.trim().length > 0 && code.trim().length > 0

  return (
    <FormDialog
      title="Join a shared Space"
      description="Paste an invite link from the Space's owner, or enter their Outer address and one-time code."
      busy={joining}
      pending={joining}
      ready={ready}
      submitLabel="Join Space"
      pendingLabel="Joining"
      error={error}
      onClose={onClose}
      onSubmit={() => {
        setSubmitted(joinAction.state.latest)
        joinAction.execute({
          join:
            mode === "link"
              ? { inviteLink: inviteLink.trim() }
              : { address: address.trim(), code: code.trim() },
        })
      }}
    >
      <Stack gap="relaxed">
        <ChoiceInput
          presentation="settings"
          label="Join method"
          value={mode}
          choices={[
            { value: "link", label: "Invite link" },
            { value: "manual", label: "Address and code" },
          ]}
          onValueChange={(next) => {
            if (next === "link" || next === "manual") setMode(next)
          }}
        />
        {mode === "link" ? (
          <TextInput
            presentation="form"
            label="Invite link"
            placeholder="outer://join-space?address=...&code=..."
            required
            value={inviteLink}
            onValueChange={setInviteLink}
          />
        ) : (
          <Stack gap="normal">
            <TextInput
              presentation="form"
              label="Owner's Outer address"
              placeholder="http://host:port or https://..."
              required
              value={address}
              onValueChange={setAddress}
            />
            <TextInput
              presentation="form"
              label="One-time invite code"
              placeholder="XXXX-XXXX"
              required
              value={code}
              onValueChange={setCode}
            />
          </Stack>
        )}
      </Stack>
    </FormDialog>
  )
}

export function SharedSpaceComposerNotice({
  sharedRoom,
  onOpenSettings,
}: {
  readonly sharedRoom: SpaceSharedRoomSummary
  readonly onOpenSettings: () => void
}) {
  const owner = sharedRoom.ownerName ?? "the owner"
  const heading =
    sharedRoom.status === "revoked"
      ? "Access revoked"
      : sharedRoom.status === "offline"
        ? "Space is closed right now"
        : "Read-only viewer"
  const body =
    sharedRoom.status === "revoked"
      ? `${owner} revoked your access to this shared Space.`
      : sharedRoom.status === "offline"
        ? `This Space stays on ${owner}'s computers and will reopen when one of them is online.`
        : `You have view-only access to ${owner}'s shared Space. You can read messages and Tasks live.`
  return (
    <div data-testid="shared-space-composer-notice">
      <Surface tone="raised" padding="normal" outlined>
        <Stack direction="row" gap="normal" align="center" justify="between">
          <Stack direction="row" gap="tight" align="center">
            <Icon
              name={sharedRoom.status === "connected" ? "person" : "link"}
              size={16}
              tone="subtle"
            />
            <Stack gap="none">
              <Text size="caption" strong>
                {heading}
              </Text>
              <Text size="caption" tone="subtle">
                {body}
              </Text>
            </Stack>
          </Stack>
          <Button
            size="settings"
            variant="native"
            label="Open shared Space settings"
            onPress={onOpenSettings}
          >
            Space settings
          </Button>
        </Stack>
      </Surface>
    </div>
  )
}
