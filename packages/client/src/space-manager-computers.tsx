import type {
  ManagerComputerEntry,
  SpaceManagerComputerView,
} from "@outer/gate/contracts/manager-computers"
import type {
  SpaceExecutionSetup,
  SpaceMessageActionOperationSchema,
} from "@outer/gate/contracts/space-messages"
import {
  Button,
  Icon,
  RootRow,
  RowOrder,
  SettingsGroup,
  Stack,
  StatusBadge,
  ToggleListDialog,
  type ToggleListItem,
} from "@outer/ui-react"
import { useState } from "react"

type Operation = typeof SpaceMessageActionOperationSchema.Type

const LEAD_KEY = "lead"

const LAST_ENTRY =
  "A space keeps at least one manager computer, so the last one stays on until you turn on another."

const entryKey = (entry: ManagerComputerEntry) =>
  entry.kind === "lead" ? LEAD_KEY : entry.computer

const entryOf = (key: string): ManagerComputerEntry =>
  key === LEAD_KEY ? { kind: "lead" } : { kind: "computer", computer: key }

const personComputers = (setup: SpaceExecutionSetup) => {
  const found = new Map<string, string>()
  for (const place of setup.places ?? [])
    if (!found.has(place.computer.computerId))
      found.set(place.computer.computerId, place.computer.name)
  for (const view of setup.managerComputers ?? [])
    if (
      view.entry.kind === "computer" &&
      view.computer !== null &&
      !found.has(view.computer.computerId)
    )
      found.set(view.computer.computerId, view.computer.name)
  return found
}

const titleOf = (view: SpaceManagerComputerView) =>
  view.entry.kind === "lead"
    ? "Lead computer"
    : (view.computer?.name ?? view.entry.computer)

const detailOf = (view: SpaceManagerComputerView) => {
  if (view.skipped !== undefined) return view.skipped
  if (view.entry.kind === "lead")
    return view.computer === null
      ? "Follows whichever computer leads yours"
      : `Now ${view.computer.name}`
  return view.reachable ? "Reachable" : "No access now"
}

const badgeOf = (view: SpaceManagerComputerView) =>
  view.thinksHere ? (
    <StatusBadge signal="complete" label="In use" />
  ) : !view.reachable && view.skipped === undefined ? (
    <StatusBadge signal="attention" label="Unreachable" />
  ) : undefined

export function SpaceManagerComputers({
  setup,
  saving,
  color,
  onOperation,
}: {
  readonly setup: SpaceExecutionSetup
  readonly saving: ReadonlyArray<Operation>
  readonly color?: string
  readonly onOperation: (operation: Operation) => void
}) {
  const [editing, setEditing] = useState(false)
  const views = setup.managerComputers
  if (views === undefined) return null
  const mayChange = setup.mayChange.agent
  const pending = saving.some(
    (operation) => operation.kind === "set_manager_computers",
  )
  const keys = views.map((view) => entryKey(view.entry))
  const save = (next: ReadonlyArray<string>) => {
    if (next.length === 0) return
    onOperation({
      kind: "set_manager_computers",
      managerComputers: next.map(entryOf),
    })
  }
  const computers = personComputers(setup)
  const rows = views.map((view) => {
    const badge = badgeOf(view)
    return {
      id: entryKey(view.entry),
      content: (
        <RootRow
          title={titleOf(view)}
          detail={detailOf(view)}
          elapsed=""
          icon={view.entry.kind === "lead" ? "computers" : "laptop"}
          iconColor={color}
          dimmed={!view.reachable && view.skipped === undefined}
          {...(badge === undefined ? {} : { badge })}
        />
      ),
    }
  })
  const items: ReadonlyArray<ToggleListItem> = [
    ...views.map((view) => ({
      id: entryKey(view.entry),
      title: titleOf(view),
      detail: detailOf(view),
      icon:
        view.entry.kind === "lead"
          ? ("computers" as const)
          : ("laptop" as const),
      enabled: true,
      ...(views.length === 1 ? { locked: LAST_ENTRY } : {}),
    })),
    ...(keys.includes(LEAD_KEY)
      ? []
      : [
          {
            id: LEAD_KEY,
            title: "Lead computer",
            detail: "Follows whichever computer leads yours",
            icon: "computers" as const,
            enabled: false,
          },
        ]),
    ...[...computers]
      .filter(([computerId]) => !keys.includes(computerId))
      .map(([computerId, name]) => ({
        id: computerId,
        title: name,
        icon: "laptop" as const,
        enabled: false,
      })),
  ]
  return (
    <SettingsGroup label="Manager computers" plain>
      {mayChange ? (
        <RowOrder
          label="Manager computers in order"
          pending={pending}
          items={rows}
          onReorder={save}
        />
      ) : (
        rows.map((row) => <div key={row.id}>{row.content}</div>)
      )}
      {mayChange ? (
        <Stack direction="row" justify="center">
          <Button variant="native" onPress={() => setEditing(true)}>
            <Icon name="edit" size={14} tone="inherit" />
            Edit manager computers
          </Button>
        </Stack>
      ) : null}
      <ToggleListDialog
        open={editing}
        title="Manager computers"
        description="The first manager computer that can be reached holds this space's Tasks; the rest take over in order when it fails. Lead computer can sit anywhere in the list, or be left out."
        {...(views.length === 1 ? { hint: LAST_ENTRY } : {})}
        noun={{ one: "computer", many: "computers" }}
        emptyIcon="laptop"
        items={items}
        pending={false}
        reordering={pending}
        onToggle={(changed, on) =>
          save(
            on
              ? [...keys, ...changed.filter((key) => !keys.includes(key))]
              : keys.filter((key) => !changed.includes(key)),
          )
        }
        onReorder={save}
        onClose={() => setEditing(false)}
      />
    </SettingsGroup>
  )
}
