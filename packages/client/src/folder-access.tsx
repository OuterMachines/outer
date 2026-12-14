import { useAction, useResource } from "@outer/constellation/react-dom"
import {
  Button,
  ChoiceInput,
  SettingsGroup,
  SettingsRow,
  Stack,
  Text,
  TextInput,
} from "@outer/ui-react"
import {
  SpaceResourceProposalSchema,
  type SpaceResourceView,
  type SpaceResourcePlan,
} from "@outer/gate/contracts/space-resources"
import { Option, Schema } from "effect"
import { useState } from "react"
import {
  AccountFoldersResource,
  FolderAccessAction,
  type AccountFolderEntry,
  type AccountFolderList,
} from "#creation-data"
import { useOuterRootViewNavigation } from "#internal/root-view-navigation"
import { VolumeMoveSettings } from "#volume-move"

type Binding = SpaceResourceView["bindings"][number]

const accessText = (binding: Binding) => {
  if (!binding.actions.includes("stage"))
    return binding.actions.includes("read") ? "Read only" : "List only"
  if (binding.actions.includes("merge")) return "Write and merge"
  if (binding.actions.includes("publish")) return "Write and publish"
  return "Write to staging"
}

export function folderUses(
  folder: AccountFolderEntry,
  list: AccountFolderList,
) {
  return list.spaces.flatMap((space) => {
    const binding = list.access
      ?.find((view) => view.spaceId === space.id)
      ?.bindings.find((item) => item.stamp.resource.id === folder.folderId)
    if (!binding && !folder.spaceIds.includes(space.id)) return []
    return [{ space, binding }]
  })
}

export function FolderAccessDetails({
  folder,
  list,
  query,
}: {
  readonly folder: AccountFolderEntry
  readonly list: AccountFolderList
  readonly query: string
}) {
  const navigation = useOuterRootViewNavigation()
  const matches = (text: string) =>
    text.toLowerCase().includes(query.trim().toLowerCase())
  const uses = folderUses(folder, list).filter(({ space, binding }) =>
    matches(space.displayName + " " + (binding?.alias ?? "")),
  )
  const locations = (folder.locations ?? []).filter((item) =>
    matches(item.displayName),
  )
  return (
    <Stack gap="tight">
      <SettingsGroup label="Used by" variant="page">
        {uses.map(({ space, binding }) => (
          <SettingsRow
            variant="page"
            key={space.id}
            title={space.displayName}
            description={
              binding
                ? binding.alias + " · " + accessText(binding)
                : "Attached to this Space"
            }
            control={{ kind: "navigate" }}
            onPress={() =>
              navigation.open(
                "/spaces/" + encodeURIComponent(space.slug) + "/settings",
                "?section=general",
              )
            }
          />
        ))}
        {uses.length === 0 ? (
          <SettingsRow
            variant="page"
            title={query ? "No matching Spaces" : "No Space uses this yet"}
            control={{ kind: "value", value: "" }}
          />
        ) : null}
      </SettingsGroup>
      <SettingsGroup label="Locations" variant="page">
        {locations.map((item) => (
          <SettingsRow
            variant="page"
            key={item.role + ":" + item.computerId}
            title={item.displayName}
            description={
              item.role === "host"
                ? "Host"
                : item.role === "mount"
                  ? "Synced copy"
                  : "Verified replica"
            }
            control={{ kind: "navigate" }}
            onPress={() =>
              navigation.open(
                "/settings",
                "?section=computers&itemKind=computer&itemId=" +
                  encodeURIComponent(item.computerId),
              )
            }
          />
        ))}
        {locations.length === 0 ? (
          <SettingsRow
            variant="page"
            title={query ? "No matching computers" : "No locations to show"}
            control={{ kind: "value", value: "" }}
          />
        ) : null}
      </SettingsGroup>
      {folder.mode === "volume" && folder.owned ? (
        <VolumeMoveSettings key={folder.folderId} folder={folder} />
      ) : null}
    </Stack>
  )
}

type EditorProps = {
  readonly folder: AccountFolderEntry
  readonly view: SpaceResourceView
  readonly binding: Binding | undefined
  readonly onClose: () => void
}

function FolderAccessEditor({ folder, view, binding, onClose }: EditorProps) {
  const action = useAction(FolderAccessAction)
  const attached = !binding && folder.spaceIds.includes(view.spaceId)
  const [original] = useState({
    attached,
    revision: view.revision,
    grant: binding?.stamp.grantRevision,
  })
  const [alias, setAlias] = useState(
    binding?.alias ?? (attached ? folder.mentionHandle : undefined) ?? "",
  )
  const [write, setWrite] = useState(
    binding?.actions.includes("stage") ?? false,
  )
  const volume = folder.mode === "volume"
  const final = volume ? "publish" : "merge"
  const [release, setRelease] = useState(
    binding?.actions.includes(final) ?? false,
  )
  const [submitted, setSubmitted] = useState<{
    readonly before: typeof action.state.latest
    readonly phase: "review" | "save"
  }>()
  const [review, setReview] = useState<SpaceResourcePlan>()
  const [error, setError] = useState<string>()
  const [saved, setSaved] = useState(false)
  const latest = action.state.latest
  const pending =
    action.state.active.length > 0 || action.state.queued.length > 0
  if (
    !pending &&
    submitted &&
    submitted.before !== latest &&
    latest._tag !== "none"
  ) {
    setSubmitted(undefined)
    if (latest._tag === "expected-failure") setError(latest.presentation.label)
    else if (
      latest._tag === "succeeded" &&
      latest.value.phase === submitted.phase
    ) {
      if (
        latest.value.phase === "save" &&
        latest.value.view.spaceId === view.spaceId
      )
        setSaved(true)
      if (
        latest.value.phase === "review" &&
        latest.value.plan.proposal.spaceId === view.spaceId
      ) {
        const plan = latest.value.plan
        if (
          plan.revision !== original.revision ||
          plan.changes[0]?.before?.stamp.grantRevision !== original.grant
        )
          setError(
            "Access changed. Close and reopen this Folder to review its current permissions.",
          )
        else setReview(plan)
      }
    }
  }
  const stale =
    attached !== original.attached ||
    view.revision !== original.revision ||
    binding?.stamp.grantRevision !== original.grant
  const locked = pending || stale || review !== undefined
  const unchanged =
    binding !== undefined &&
    alias === binding.alias &&
    write === binding.actions.includes("stage") &&
    (!write || release === binding.actions.includes(final))
  const makeProposal = (detach: boolean) =>
    Schema.decodeUnknownOption(SpaceResourceProposalSchema)({
      schemaVersion: "outer.resource-proposal.v1",
      spaceId: view.spaceId,
      changes: [
        detach
          ? { kind: "detach", folderId: folder.folderId }
          : {
              kind: "attach",
              folderId: folder.folderId,
              alias,
              access: write ? "write" : "read",
              merge: write && !volume && release,
              ...(volume ? { publish: write && release } : {}),
            },
      ],
    })
  const propose = (detach: boolean) => {
    setError(undefined)
    const proposal = makeProposal(detach)
    if (Option.isSome(proposal)) {
      setSubmitted({ before: latest, phase: "review" })
      action.execute({ phase: "review", proposal: proposal.value })
    }
  }
  const change = review?.changes[0]
  const affected = review?.affectedTasks?.length ?? 0
  if (saved)
    return (
      <SettingsRow
        variant="page"
        title="Folder access saved"
        control={{
          kind: "custom",
          node: (
            <Button variant="native" onPress={onClose}>
              Done
            </Button>
          ),
        }}
      />
    )
  return (
    <Stack gap="tight">
      {attached ? (
        <SettingsRow
          variant="page"
          title={"Replace direct access to " + folder.displayName}
          description="After saving, Tasks will use this alias and its permissions. Existing checkouts and Folder skills will no longer be available in this Space."
          wrapDescription
          control={{ kind: "value", value: "" }}
        />
      ) : null}
      <TextInput
        presentation="settings-page"
        label="Alias in this Space"
        value={alias}
        onValueChange={setAlias}
        disabled={locked}
        maxLength={64}
        description="Lowercase letters, numbers, hyphens and underscores."
      />
      <SettingsRow
        variant="page"
        title="Allow writing"
        description={
          binding?.shareWithMembers
            ? "Member access is read only."
            : write
              ? "Changes are staged for review."
              : "Tasks can list and read files."
        }
        control={{
          kind: "switch",
          checked: write,
          disabled: locked || Boolean(binding?.shareWithMembers),
          onChange: (on) => {
            setWrite(on)
            setRelease(false)
          },
        }}
      />
      {write ? (
        <SettingsRow
          variant="page"
          title={volume ? "Allow publishing" : "Allow merging"}
          description={
            volume
              ? "Publish reviewed outputs to this Volume."
              : "Merge reviewed changes into this Folder."
          }
          control={{
            kind: "switch",
            checked: release,
            disabled: locked,
            onChange: setRelease,
          }}
        />
      ) : null}
      <SettingsRow
        variant="page"
        title={
          change && !stale
            ? change.after === null
              ? "Remove access to " + folder.displayName + "?"
              : (change.broader ? "Grant access" : "Update access") +
                " · " +
                change.after.alias +
                " · " +
                accessText(change.after)
            : folder.displayName
        }
        {...(affected > 0 && !stale
          ? {
              description:
                affected === 1
                  ? "1 active Task will recheck access."
                  : affected + " active Tasks will recheck access.",
            }
          : {})}
        wrapDescription
        control={{
          kind: "custom",
          node: (
            <Stack gap="tight">
              {stale || error ? (
                <Text tone="critical">
                  {stale
                    ? "Access changed. Close and reopen this Folder to review its current permissions."
                    : error}
                </Text>
              ) : null}
              <Stack direction="row" gap="tight" wrap>
                {review !== undefined ? (
                  <Button
                    variant="native"
                    disabled={pending || stale}
                    onPress={() => {
                      setError(undefined)
                      setSubmitted({ before: latest, phase: "save" })
                      action.execute({ phase: "save", plan: review })
                    }}
                  >
                    {change?.after === null ? "Confirm removal" : "Save access"}
                  </Button>
                ) : (
                  <Button
                    variant="native"
                    disabled={
                      locked || unchanged || Option.isNone(makeProposal(false))
                    }
                    onPress={() => propose(false)}
                  >
                    Review access
                  </Button>
                )}
                {binding && !review ? (
                  <Button
                    variant="ghost"
                    tone="critical"
                    disabled={locked}
                    onPress={() => propose(true)}
                  >
                    Remove access
                  </Button>
                ) : null}
                <Button variant="ghost" disabled={pending} onPress={onClose}>
                  Cancel
                </Button>
              </Stack>
            </Stack>
          ),
        }}
      />
    </Stack>
  )
}

export function SpaceFolderAccessSettings({
  space,
}: {
  readonly space: string
}) {
  const result = useResource(AccountFoldersResource, {
    version: 1,
    details: true,
  })
  const [editing, setEditing] = useState<string>()
  if (result.status !== "ready" && result.status !== "refreshing") return null
  const list = result.value
  const id = list.spaces.find((entry) => entry.slug === space)?.id
  const view = list.access?.find((entry) => entry.spaceId === id)
  if (!view) return null
  const choices = list.folders.filter(
    (folder) =>
      folder.mode !== undefined && folder.owned && !folder.preparation,
  )
  const unbound = choices.filter(
    (folder) =>
      !view.bindings.some((b) => b.stamp.resource.id === folder.folderId),
  )
  const attached = unbound.filter((folder) =>
    folder.spaceIds.includes(view.spaceId),
  )
  const available = unbound.filter(
    (folder) => !folder.spaceIds.includes(view.spaceId),
  )
  const selected = choices.find((folder) => folder.folderId === editing)
  const current = view.bindings.find((b) => b.stamp.resource.id === editing)
  if (!view.bindings.length && (!view.mayManage || !unbound.length)) return null
  return (
    <SettingsGroup label="Folder access" variant="page">
      {view.mayManage && selected ? (
        <FolderAccessEditor
          key={selected.folderId}
          folder={selected}
          view={view}
          binding={current}
          onClose={() => setEditing(undefined)}
        />
      ) : (
        <>
          {view.bindings.map((binding) => {
            const editable =
              view.mayManage &&
              choices.some(
                (folder) => folder.folderId === binding.stamp.resource.id,
              )
            return (
              <SettingsRow
                variant="page"
                key={binding.stamp.resource.id}
                title={binding.descriptor.displayName}
                description={binding.alias + " · " + accessText(binding)}
                control={
                  editable ? { kind: "navigate" } : { kind: "value", value: "" }
                }
                {...(editable
                  ? { onPress: () => setEditing(binding.stamp.resource.id) }
                  : {})}
              />
            )
          })}
          {view.mayManage
            ? attached.map((folder) => (
                <SettingsRow
                  variant="page"
                  key={folder.folderId}
                  title={folder.displayName}
                  description="Set an alias and access limits"
                  control={{ kind: "navigate" }}
                  onPress={() => setEditing(folder.folderId)}
                />
              ))
            : null}
          {view.mayManage && available.length ? (
            <ChoiceInput
              label="Add Folder"
              presentation="settings-page"
              value=""
              onValueChange={setEditing}
              choices={available.map((folder) => ({
                label:
                  folder.displayName +
                  (folder.mode === "volume" ? " · Volume" : ""),
                value: folder.folderId,
              }))}
            />
          ) : null}
        </>
      )}
    </SettingsGroup>
  )
}
