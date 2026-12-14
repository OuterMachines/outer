import { useAction, useResource } from "@outer/constellation/react-dom"
import { ManagedNotice } from "#managed-control"
import type { OuterName } from "@outer/gate/contracts/addresses"
import type { AppPlaceInSpace } from "@outer/gate/contracts/app-place"
import type {
  PlaceProvisioning,
  SpacePlaceView,
  SpaceExecutionSetup,
  SpaceMessageActionOperationSchema,
} from "@outer/gate/contracts/space-messages"
import { SPACE_VM_DISK_DEFAULT_BYTES } from "@outer/gate/contracts/place-requirements"
import {
  VM_SETUP_SPACE_SCRIPT_MAX_BYTES,
  vmSetupScriptIssue,
  type VmSetupStatus,
} from "@outer/gate/contracts/vm-setup"
import {
  Button,
  ChoiceInput,
  CodeInput,
  CodeSnippet,
  Disclosure,
  EmptyState,
  FormLoading,
  RootRow,
  RootRowsLoading,
  RowOrder,
  SettingsGroup,
  SettingsPanelSearch,
  Sheet,
  OptionListInput,
  PluginMark,
  SegmentedControl,
  SettingsRow,
  Stack,
  StatusBadge,
  Text,
  TextInput,
  ToggleListCard,
  ToggleListDialog,
  type ToggleListItemAction,
  type ToggleListItemStatus,
} from "@outer/ui-react"
import { Effect, Redacted } from "effect"
import { useState } from "react"
import {
  type PlaceProvisioningSummary,
  placeStatusSummary,
  spaceAttachedComputers,
  spaceThreadComputerRows,
} from "#internal/space-thread-activity"
import {
  computerReadinessSummary,
  computerReadinessSummaryOf,
  type ComputerReadinessSummary,
} from "#internal/computer-readiness"
import { usePluginImages } from "#internal/plugin-images"
import { OuterSpaceAppPlacesResource } from "#app-places-data"
import { JoinedPlaceRelease, useSpaceJoinedPlaces } from "#space-joined-places"
import {
  joinedPlaceStateWords,
  joinedPlaceSubtitle,
} from "#internal/joined-places"
import { useOuterRootViewNavigation } from "#internal/root-view-navigation"
import {
  SpacePlaceAdministratorPasswordAction,
  SpaceExecutionSettingsAction,
  SpaceExecutionSettingsRefreshAction,
  SpacePlaceRunningResource,
  SpaceExecutionSettingsResource,
  SpaceVmSetupStatusResource,
} from "#internal/space-thread"
import type {
  SpacePlaceInstance,
  SpacePlaceRunning,
  SpacePlaceVm,
} from "@outer/gate/contracts/computer-setup"

type NetworkPosture = NonNullable<SpacePlaceView["network"]>
type VmSize = NonNullable<SpacePlaceView["vmSize"]>
type VmSetupSection = NonNullable<
  SpaceExecutionSetup["vmSetupSections"]
>[number]
type Operation = typeof SpaceMessageActionOperationSchema.Type
type Saving = ReadonlyArray<Operation>

const savingFor = (
  saving: Saving,
  place: Pick<SpacePlaceView, "placeId" | "computer">,
): Saving =>
  saving.filter(
    (operation) =>
      "placeId" in operation &&
      operation.placeId === place.placeId &&
      (!("computer" in operation) ||
        operation.computer === undefined ||
        operation.computer === place.computer.computerId),
  )

const savingKind = <Kind extends Operation["kind"]>(
  saving: Saving,
  kind: Kind,
): Extract<Operation, { readonly kind: Kind }> | undefined =>
  saving.findLast(
    (operation): operation is Extract<Operation, { readonly kind: Kind }> =>
      operation.kind === kind,
  )

const savingConfigure = (
  saving: Saving,
  changes: (
    operation: Extract<Operation, { readonly kind: "configure_place" }>,
  ) => boolean,
) =>
  saving.findLast(
    (
      operation,
    ): operation is Extract<Operation, { readonly kind: "configure_place" }> =>
      operation.kind === "configure_place" && changes(operation),
  )

function useSpaceExecutionSettingsSaving(space: OuterName) {
  const action = useAction(SpaceExecutionSettingsAction)
  const [sent, setSent] = useState<Saving>([])
  const outstanding = action.state.active.length + action.state.queued.length
  const [observed, setObserved] = useState(outstanding)
  if (observed !== outstanding) {
    setObserved(outstanding)
    if (outstanding === 0) setSent([])
  }
  const saving =
    outstanding === 0 ? [] : sent.slice(Math.max(0, sent.length - outstanding))
  const onOperation = (operation: Operation) => {
    setSent([...sent, operation])
    action.execute({ space, operation })
  }
  return { action, saving, onOperation }
}
type ProvisioningAdministrator = NonNullable<PlaceProvisioning["administrator"]>

const GiB = 1_073_741_824
const MiB = 1_048_576
const MINIMUM_VM_MEMORY_BYTES = GiB
const MINIMUM_VM_CPU_COUNT = 1
const VM_DISK_CHOICES_GIB = [64, 128, 192, 256] as const

const networkOptions: ReadonlyArray<{
  readonly value: NetworkPosture
  readonly label: string
  readonly description: string
}> = [
  {
    value: "open",
    label: "Open (default)",
    description:
      "Public internet through Outer's broker. Your home network and tailnet are blocked, and every connection gets a receipt.",
  },
  {
    value: "locked",
    label: "Locked",
    description: "Only destinations you explicitly grant.",
  },
  {
    value: "direct",
    label: "Direct",
    description:
      "A plain network connection. The VM can reach your home network, services on your Mac and probably your tailnet, with no record of connections.",
  },
]

const dateFormat = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
})

const formatDate = (iso: string | null) =>
  iso === null || Number.isNaN(Date.parse(iso))
    ? undefined
    : dateFormat.format(new Date(iso))

export const formatVmMemory = (bytes: number) =>
  bytes % GiB === 0 ? `${bytes / GiB} GB` : `${Math.round(bytes / MiB)} MB`

export const formatCpuCount = (count: number) =>
  count === 1 ? "1 CPU" : `${count} CPUs`

const placeSections = (setup: SpaceExecutionSetup, place: SpacePlaceView) =>
  (setup.vmSetupSections ?? []).filter(
    (section) =>
      section.runsIn !== "own-vms" || section.pluginId === place.pluginId,
  )

const sectionTitle = (section: VmSetupSection) =>
  `${section.pluginName} · ${section.sectionId}`

type PluginSetup = {
  readonly pluginId: string
  readonly pluginName: string
  readonly sections: ReadonlyArray<VmSetupSection>
}

const pluginSetups = (sections: ReadonlyArray<VmSetupSection>) => {
  const plugins = new Map<string, PluginSetup>()
  for (const section of sections) {
    const existing = plugins.get(section.pluginId)
    plugins.set(section.pluginId, {
      pluginId: section.pluginId,
      pluginName: section.pluginName,
      sections: [...(existing?.sections ?? []), section],
    })
  }
  return [...plugins.values()]
}

const lineCount = (script: string) => script.trimEnd().split("\n").length

const pluginLines = (plugin: PluginSetup) =>
  plugin.sections.reduce(
    (total, section) => total + lineCount(section.script),
    0,
  )

const runsOnBoot = (plugin: PluginSetup) =>
  plugin.sections.some((section) => section.phase === "boot")

const phaseLabel = (section: VmSetupSection) =>
  section.phase === "boot" ? "On every boot" : "When the image is built"

function PluginSetupMark({
  plugin,
  images,
  size = 24,
}: {
  readonly plugin: PluginSetup
  readonly images: ReadonlyMap<string, string>
  readonly size?: 20 | 24 | 28
}) {
  return (
    <PluginMark
      size={size}
      image={images.get(plugin.pluginId)}
      monogram={plugin.pluginName.slice(0, 1)}
    />
  )
}

const failedSectionName = (
  status: VmSetupStatus,
  sections: ReadonlyArray<VmSetupSection>,
) => {
  const failed = status.failedSection
  if (failed === null) return undefined
  if (failed.source.kind === "space") return "your setup script"
  const pluginId = failed.source.pluginId
  const plugin =
    sections.find((section) => section.pluginId === pluginId)?.pluginName ??
    pluginId
  return `${plugin} · ${failed.sectionId}`
}

const failureDetail = (status: VmSetupStatus) => {
  const failed = status.failedSection
  if (failed === null) return undefined
  if (failed.timedOut) return "It ran out of time."
  return failed.exitCode === null
    ? undefined
    : `It exited with code ${failed.exitCode}.`
}

export type VmSetupStatusSummary = {
  readonly signal: "running" | "complete" | "error" | "attention" | "unread"
  readonly label: string
  readonly detail?: string
}

export const vmSetupStatusSummary = (
  status: VmSetupStatus,
  sections: ReadonlyArray<VmSetupSection>,
  buildable = true,
): VmSetupStatusSummary => {
  switch (status.state) {
    case "building":
      return { signal: "running", label: "Building the VM image" }
    case "ready": {
      const built = formatDate(status.builtAt)
      const expires = formatDate(status.expiresAt)
      return {
        signal: "complete",
        label: "Ready",
        ...(built === undefined && expires === undefined
          ? {}
          : {
              detail: [
                built === undefined ? undefined : `Built ${built}`,
                expires === undefined ? undefined : `expires ${expires}`,
              ]
                .filter((part) => part !== undefined)
                .join(", "),
            }),
      }
    }
    case "failed": {
      const name = failedSectionName(status, sections)
      const detail = failureDetail(status)
      return {
        signal: "error",
        label: name === undefined ? "Setup failed" : `Setup failed in ${name}`,
        ...(detail === undefined ? {} : { detail }),
      }
    }
    case "expired":
      return {
        signal: "attention",
        label: "Out of date",
        detail: "It rebuilds on its own in the background.",
      }
    case "none":
      return buildable
        ? {
            signal: "unread",
            label: "Not built yet",
            detail: "It builds the next time a VM starts.",
          }
        : {
            signal: "unread",
            label: "Nothing to build",
            detail: "Add a setup script to build a VM image.",
          }
  }
  return status.state satisfies never
}

type SizeRange = { readonly minimum: number; readonly maximum: number }

const withinRange = (range: SizeRange, value: number) =>
  value >= range.minimum && value <= range.maximum

const clampToRange = (range: SizeRange, value: number) =>
  Math.min(Math.max(value, range.minimum), range.maximum)

const memoryChoices = (
  range: SizeRange,
  input: { readonly selected: number; readonly preferred: number | null },
) => {
  const values = new Set<number>([input.selected])
  const first = Math.ceil(range.minimum / GiB) * GiB
  for (let bytes = first; bytes <= range.maximum; bytes += GiB)
    values.add(bytes)
  if (input.preferred !== null && withinRange(range, input.preferred))
    values.add(input.preferred)
  return [...values].sort((left, right) => left - right)
}

const cpuChoices = (range: SizeRange, selected: number) => {
  const values = new Set<number>([selected])
  for (let count = range.minimum; count <= range.maximum; count += 1)
    values.add(count)
  return [...values].sort((left, right) => left - right)
}

export function SpaceVmNetworkFields({
  setup,
  place,
  saving,
  onOperation,
}: {
  readonly setup: SpaceExecutionSetup
  readonly place: SpacePlaceView
  readonly saving: Saving
  readonly onOperation: (operation: Operation) => void
}) {
  const savingNetwork = savingConfigure(
    savingFor(saving, place),
    (operation) => operation.network !== undefined,
  )?.network
  const posture = savingNetwork ?? place.network ?? "open"
  const placeUnread = place.vm === undefined
  const directOffered = place.vm?.directNetwork === true || posture === "direct"
  const stranded = setup.warnings?.find(
    (warning) => warning.code === "network_posture_strands_suspended_task",
  )
  return (
    <Stack gap="tight">
      <OptionListInput
        label="Network"
        value={posture}
        busy={savingNetwork}
        onValueChange={(value) => {
          const next = networkOptions.find((option) => option.value === value)
          if (next !== undefined)
            onOperation({
              kind: "configure_place",
              placeId: place.placeId,
              computer: place.computer.computerId,
              network: next.value,
            })
        }}
        options={networkOptions.filter(
          (option) => option.value !== "direct" || directOffered,
        )}
      />
      {placeUnread && !directOffered ? (
        <Text size="caption" tone="subtle">
          Direct isn't listed because this place didn't report its VM options in
          time.
        </Text>
      ) : null}
      {stranded === undefined ? null : (
        <Text size="caption" tone="attention">
          {stranded.placeCount === 1
            ? "1 paused VM started with the previous setting and can't resume until you switch back."
            : `${stranded.placeCount} paused VMs started with the previous setting and can't resume until you switch back.`}
        </Text>
      )}
    </Stack>
  )
}

type StandingVms = NonNullable<SpacePlaceView["standing"]>

const standingVmStates = {
  starting: "Starting",
  running: "Running",
  stopped: "Stopped",
  failed: "Can't start",
} as const satisfies Record<StandingVms["vms"][number]["state"], string>

const standingCountOptions: ReadonlyArray<{
  readonly value: string
  readonly count: number
  readonly label: string
  readonly description: string
}> = [
  {
    value: "1",
    count: 1,
    label: "One VM (default)",
    description:
      "This Space's Tasks share one VM that stays on while the Space keeps this place. Going back to one sends new Tasks to the first VM and shuts the second down once the Tasks running in it finish.",
  },
  {
    value: "2",
    count: 2,
    label: "Two VMs",
    description:
      "Tasks spread over two VMs. A Mac runs two macOS VMs at most, across every app, so this takes both.",
  },
]

const standingTasksWords = (tasks: number) =>
  tasks === 0 ? "no Tasks" : tasks === 1 ? "1 Task" : `${tasks} Tasks`

export function SpaceStandingVmFields({
  place,
  standing,
  saving,
  onOperation,
}: {
  readonly place: SpacePlaceView
  readonly standing: StandingVms
  readonly saving: Saving
  readonly onOperation: (operation: Operation) => void
}) {
  const [confirmingReset, setConfirmingReset] = useState(false)
  const placeSaving = savingFor(saving, place)
  const savingCount = savingConfigure(
    placeSaving,
    (operation) => operation.vmCount !== undefined,
  )
  const count =
    savingCount === undefined ? standing.count : (savingCount.vmCount ?? 1)
  const resetting = savingKind(placeSaving, "reset_place") !== undefined
  return (
    <Stack gap="relaxed">
      <OptionListInput
        label="VMs for this Space"
        value={String(count)}
        busy={savingCount === undefined ? undefined : String(count)}
        onValueChange={(value) => {
          const next = standingCountOptions.find(
            (option) => option.value === value,
          )
          if (next !== undefined)
            onOperation({
              kind: "configure_place",
              placeId: place.placeId,
              computer: place.computer.computerId,
              vmCount: next.count === 1 ? null : 2,
            })
        }}
        options={standingCountOptions.filter(
          (option) => option.count <= standing.maximum,
        )}
      />
      <Stack gap="tight">
        {standing.vms.length === 0 ? (
          <Text size="caption" tone="subtle">
            No VM is made for this Space yet. It starts once this Mac's macOS VM
            image is set up.
          </Text>
        ) : (
          standing.vms.map((vm, index) => (
            <Stack key={String(index)} gap="tight">
              <SettingsRow
                title={standing.vms.length === 1 ? "VM" : `VM ${index + 1}`}
                control={{
                  kind: "value",
                  value:
                    vm.state === "running"
                      ? `Running · ${standingTasksWords(vm.tasks)}`
                      : standingVmStates[vm.state],
                }}
              />
              {vm.statement === undefined ? null : (
                <Text
                  size="caption"
                  tone={vm.state === "failed" ? "attention" : "subtle"}
                >
                  {vm.statement}
                </Text>
              )}
            </Stack>
          ))
        )}
      </Stack>
      <Stack gap="tight" align="start">
        {confirmingReset ? (
          <Stack gap="tight">
            <Text size="caption" tone="attention">
              Reset shuts this Space's VM down, deletes its disk and makes it
              fresh from the image, then runs the Space's setup again.
              Everything Tasks installed or left in it is lost, and Tasks
              running in it now stop.
            </Text>
            <Stack gap="tight" align="start">
              <Button
                size="settings"
                variant="native"
                tone="critical"
                loading={resetting}
                onPress={() => {
                  setConfirmingReset(false)
                  onOperation({
                    kind: "reset_place",
                    placeId: place.placeId,
                    computer: place.computer.computerId,
                  })
                }}
              >
                Reset
              </Button>
              <Button
                size="settings"
                variant="ghost"
                onPress={() => setConfirmingReset(false)}
              >
                Cancel
              </Button>
            </Stack>
          </Stack>
        ) : (
          <Button
            size="settings"
            variant="native"
            loading={resetting}
            onPress={() => setConfirmingReset(true)}
          >
            Reset this VM
          </Button>
        )}
      </Stack>
    </Stack>
  )
}

export function SpaceVmSizeFields({
  place: attached,
  saving,
  onOperation,
}: {
  readonly place: SpacePlaceView
  readonly saving: Saving
  readonly onOperation: (operation: Operation) => void
}) {
  const place = attached.vm
  const sizes = place?.sizes ?? null
  const providerDefault = place?.defaultSize ?? null
  const savingSize = savingConfigure(
    savingFor(saving, attached),
    (operation) => operation.vmSize !== undefined,
  )
  const stored = attached.vmSize ?? null
  const saved = savingSize === undefined ? stored : (savingSize.vmSize ?? null)
  if (sizes === null)
    return (
      <Stack gap="tight">
        <SettingsRow
          title="Size"
          control={{
            kind: "value",
            value:
              saved === null
                ? "Provider default"
                : `${formatVmMemory(saved.memoryBytes)}, ${formatCpuCount(saved.cpuCount)}`,
          }}
        />
        <Text size="caption" tone="subtle">
          {place === undefined
            ? "This place didn't report its VM sizes in time. They appear once it does."
            : !place.available
              ? "No VM is set up yet. Sizes appear once one is."
              : "The VM provider doesn't offer other sizes."}
        </Text>
      </Stack>
    )
  const memoryRange = {
    minimum: Math.max(sizes.memoryBytes.minimum, MINIMUM_VM_MEMORY_BYTES),
    maximum: sizes.memoryBytes.maximum,
  }
  const cpuRange = {
    minimum: Math.max(sizes.cpuCount.minimum, MINIMUM_VM_CPU_COUNT),
    maximum: sizes.cpuCount.maximum,
  }
  const defaultSize =
    providerDefault !== null &&
    providerDefault.memoryBytes >= memoryRange.minimum &&
    providerDefault.cpuCount >= cpuRange.minimum
      ? providerDefault
      : null
  const fallback: VmSize = defaultSize ?? {
    memoryBytes: memoryRange.minimum,
    cpuCount: cpuRange.minimum,
  }
  const current = saved ?? fallback
  const before = stored ?? fallback
  const memorySaving =
    savingSize !== undefined && current.memoryBytes !== before.memoryBytes
  const cpuSaving =
    savingSize !== undefined && current.cpuCount !== before.cpuCount
  const savedUnavailable =
    saved !== null &&
    (!withinRange(memoryRange, saved.memoryBytes) ||
      !withinRange(cpuRange, saved.cpuCount))
  const choose = (next: VmSize) =>
    onOperation({
      kind: "configure_place",
      placeId: attached.placeId,
      computer: attached.computer.computerId,
      vmSize:
        defaultSize !== null &&
        next.memoryBytes === defaultSize.memoryBytes &&
        next.cpuCount === defaultSize.cpuCount
          ? null
          : next,
    })
  const marked = (
    value: number,
    label: string,
    marks: { readonly isDefault: boolean; readonly unavailable: boolean },
  ) => ({
    value: String(value),
    label: marks.unavailable
      ? `${label} (unavailable)`
      : marks.isDefault
        ? `${label} (default)`
        : label,
  })
  return (
    <Stack gap="tight">
      <ChoiceInput
        presentation="settings"
        label="Memory"
        value={String(current.memoryBytes)}
        busy={memorySaving}
        onValueChange={(value) =>
          choose({
            memoryBytes: Number(value),
            cpuCount: clampToRange(cpuRange, current.cpuCount),
          })
        }
        choices={memoryChoices(memoryRange, {
          selected: current.memoryBytes,
          preferred: defaultSize?.memoryBytes ?? null,
        }).map((bytes) =>
          marked(bytes, formatVmMemory(bytes), {
            isDefault: defaultSize?.memoryBytes === bytes,
            unavailable: !withinRange(memoryRange, bytes),
          }),
        )}
      />
      <ChoiceInput
        presentation="settings"
        label="CPUs"
        value={String(current.cpuCount)}
        busy={cpuSaving}
        onValueChange={(value) =>
          choose({
            memoryBytes: clampToRange(memoryRange, current.memoryBytes),
            cpuCount: Number(value),
          })
        }
        choices={cpuChoices(cpuRange, current.cpuCount).map((count) =>
          marked(count, String(count), {
            isDefault: defaultSize?.cpuCount === count,
            unavailable: !withinRange(cpuRange, count),
          }),
        )}
      />
      {savedUnavailable ? (
        <Text size="caption" tone="attention">
          The saved size isn't available on this computer, so new VMs can't
          start at it. Choose another size.
        </Text>
      ) : null}
      <Text size="caption" tone="subtle">
        {defaultSize === null
          ? "New VMs start at this size."
          : `The default is ${formatVmMemory(defaultSize.memoryBytes)} and ${formatCpuCount(defaultSize.cpuCount)}. New VMs start at this size.`}
      </Text>
      {saved === null && savingSize?.vmSize !== null ? null : (
        <Stack gap="tight" align="start">
          <Button
            size="settings"
            variant="native"
            loading={savingSize?.vmSize === null}
            onPress={() =>
              onOperation({
                kind: "configure_place",
                placeId: attached.placeId,
                computer: attached.computer.computerId,
                vmSize: null,
              })
            }
          >
            Use the default size
          </Button>
        </Stack>
      )}
    </Stack>
  )
}

export function SpaceVmDiskField({
  place: attached,
  saving,
  onOperation,
}: {
  readonly place: SpacePlaceView
  readonly saving: Saving
  readonly onOperation: (operation: Operation) => void
}) {
  const savingDisk = savingConfigure(
    savingFor(saving, attached),
    (operation) => operation.vmDiskBytes !== undefined,
  )
  const stored = attached.vmDiskBytes ?? null
  const saved =
    savingDisk === undefined ? stored : (savingDisk.vmDiskBytes ?? null)
  const current = saved ?? SPACE_VM_DISK_DEFAULT_BYTES
  const choices = [
    ...new Set([...VM_DISK_CHOICES_GIB.map((gib) => gib * GiB), current]),
  ].toSorted((left, right) => left - right)
  return (
    <Stack gap="tight">
      <ChoiceInput
        presentation="settings"
        label="Disk"
        value={String(current)}
        busy={
          savingDisk !== undefined &&
          current !== (stored ?? SPACE_VM_DISK_DEFAULT_BYTES)
        }
        onValueChange={(value) =>
          onOperation({
            kind: "configure_place",
            placeId: attached.placeId,
            computer: attached.computer.computerId,
            vmDiskBytes:
              Number(value) === SPACE_VM_DISK_DEFAULT_BYTES
                ? null
                : Number(value),
          })
        }
        choices={choices.map((bytes) => ({
          value: String(bytes),
          label:
            bytes === SPACE_VM_DISK_DEFAULT_BYTES
              ? `${formatVmMemory(bytes)} (default)`
              : formatVmMemory(bytes),
        }))}
      />
      <Text size="caption" tone="subtle">
        The most each new VM can store. It takes room on this computer only as
        the VM writes, and a VM keeps the size it started with.
      </Text>
    </Stack>
  )
}

export function SpaceVmSetupStatusView({
  placeId,
  computer,
  status,
  statusUnavailable,
  sections,
  buildable,
  rebuilding,
  onOperation,
}: {
  readonly placeId: string
  readonly computer: string
  readonly status?: VmSetupStatus
  readonly statusUnavailable: boolean
  readonly sections: ReadonlyArray<VmSetupSection>
  readonly buildable: boolean
  readonly rebuilding: boolean
  readonly onOperation: (operation: Operation) => void
}) {
  const [logOpen, setLogOpen] = useState(false)
  if (status === undefined)
    return statusUnavailable ? (
      <Text size="caption" tone="subtle">
        Setup status is unavailable right now.
      </Text>
    ) : (
      <Text size="caption" tone="subtle">
        Checking setup status…
      </Text>
    )
  if (status.unreadable !== undefined)
    return (
      <Text size="caption" tone="subtle">
        {status.unreadable}
      </Text>
    )
  const summary = vmSetupStatusSummary(status, sections, buildable)
  return (
    <Stack gap="tight">
      <Stack gap="tight" align="start">
        <StatusBadge signal={summary.signal} label={summary.label} />
      </Stack>
      {summary.detail === undefined ? null : (
        <Text size="caption" tone="subtle">
          {summary.detail}
        </Text>
      )}
      {status.log === "" ? null : (
        <Disclosure
          label={status.state === "failed" ? "Setup log" : "Last setup log"}
          open={logOpen}
          onOpenChange={setLogOpen}
          icon="terminal"
        >
          <Stack gap="tight">
            <CodeSnippet label="Setup log" bounded>
              {status.log}
            </CodeSnippet>
            {status.logTruncated ? (
              <Text size="caption" tone="subtle">
                Only the end of the log is kept.
              </Text>
            ) : null}
          </Stack>
        </Disclosure>
      )}
      {status.state === "building" || !buildable ? null : (
        <Stack gap="tight" align="start">
          <Button
            size="settings"
            variant="native"
            loading={rebuilding}
            onPress={() =>
              onOperation({ kind: "retry_vm_setup", placeId, computer })
            }
          >
            Rebuild
          </Button>
        </Stack>
      )}
    </Stack>
  )
}

function SpaceVmPluginSetupList({
  sections,
}: {
  readonly sections: ReadonlyArray<VmSetupSection>
}) {
  const images = usePluginImages()
  const [opened, setOpened] = useState<string>()
  const plugins = pluginSetups(sections)
  if (plugins.length === 0) return null
  return (
    <SettingsGroup label="Plugins">
      {plugins.map((plugin) => (
        <Stack key={plugin.pluginId} gap="none">
          <SettingsRow
            title={plugin.pluginName}
            description={`${runsOnBoot(plugin) ? "At build and on every boot" : "At build"} · ${pluginLines(plugin)} lines`}
            leading={<PluginSetupMark plugin={plugin} images={images} />}
            control={{
              kind: "custom",
              node: (
                <Button
                  size="settings"
                  variant="ghost"
                  label={`Show the ${plugin.pluginName} setup script`}
                  onPress={() =>
                    setOpened(
                      opened === plugin.pluginId ? undefined : plugin.pluginId,
                    )
                  }
                >
                  {opened === plugin.pluginId ? "Hide script" : "Show script"}
                </Button>
              ),
            }}
          />
          {opened === plugin.pluginId
            ? plugin.sections.map((section) => (
                <Stack
                  key={`${section.phase}:${section.sectionId}`}
                  gap="tight"
                >
                  <Text size="micro" tone="subtle">
                    {phaseLabel(section)}
                  </Text>
                  <CodeSnippet
                    label={`${sectionTitle(section)} ${section.phase}`}
                    bounded
                  >
                    {section.script}
                  </CodeSnippet>
                </Stack>
              ))
            : null}
        </Stack>
      ))}
    </SettingsGroup>
  )
}

const vmTabs = [
  { id: "general", label: "General" },
  { id: "network", label: "Network" },
  { id: "setup", label: "Setup" },
]

export function SpaceVmSetupScriptFields({
  setup,
  place,
  saving,
  onOperation,
}: {
  readonly setup: SpaceExecutionSetup
  readonly place: SpacePlaceView
  readonly saving: Saving
  readonly onOperation: (operation: Operation) => void
}) {
  const saved = place.setupScript ?? ""
  const [draft, setDraft] = useState<string>()
  const [observed, setObserved] = useState(saved)
  if (saved !== observed) {
    setObserved(saved)
    if (draft === saved) setDraft(undefined)
  }
  const sections = placeSections(setup, place)
  const value = draft ?? saved
  const issue = vmSetupScriptIssue(value, VM_SETUP_SPACE_SCRIPT_MAX_BYTES)
  const changed = value !== saved
  const savingScript =
    savingConfigure(
      savingFor(saving, place),
      (operation) => operation.setupScript !== undefined,
    ) !== undefined
  return (
    <Stack gap="tight">
      <SpaceVmPluginSetupList sections={sections} />
      <Text size="micro" tone="subtle">
        This Space
      </Text>
      <CodeInput
        label="Space setup script"
        value={value}
        placeholder="apt-get install -y ripgrep"
        onValueChange={setDraft}
      />
      {issue === undefined ? null : (
        <Text size="caption" tone="critical">
          {issue}
        </Text>
      )}
      <Stack gap="tight" align="start">
        <Button
          size="settings"
          variant="native"
          disabled={!savingScript && (!changed || issue !== undefined)}
          loading={savingScript}
          onPress={() =>
            onOperation({
              kind: "configure_place",
              placeId: place.placeId,
              computer: place.computer.computerId,
              setupScript: value,
            })
          }
        >
          Save
        </Button>
      </Stack>
    </Stack>
  )
}

const placeDetail = (place: SpacePlaceView) =>
  [
    place.isDefault ? "Default" : undefined,
    place.joined === undefined
      ? place.computer.name
      : joinedPlaceStateWords[place.joined.state],
  ]
    .filter((part) => part !== undefined)
    .join(" · ")

function SpaceVmPlaceSetupStatus({
  space,
  setup,
  place,
  saving,
  onOperation,
}: {
  readonly space: OuterName
  readonly setup: SpaceExecutionSetup
  readonly place: SpacePlaceView
  readonly saving: Saving
  readonly onOperation: (operation: Operation) => void
}) {
  const status = useResource(SpaceVmSetupStatusResource, {
    space,
    placeId: place.placeId,
    computer: place.computer.computerId,
  })
  const statusValue =
    status.status === "ready" || status.status === "refreshing"
      ? status.value
      : undefined
  return (
    <SpaceVmSetupStatusView
      placeId={place.placeId}
      computer={place.computer.computerId}
      status={statusValue ?? undefined}
      statusUnavailable={status.status === "failed" || statusValue === null}
      sections={placeSections(setup, place)}
      buildable={
        placeSections(setup, place).some(
          (section) => section.phase === "setup",
        ) || (place.setupScript ?? "").trim() !== ""
      }
      rebuilding={
        savingKind(savingFor(saving, place), "retry_vm_setup") !== undefined
      }
      onOperation={onOperation}
    />
  )
}

const megabytes = (bytes: number) => `${Math.round(bytes / 1_000_000)} MB`

const provisionOperation = (place: SpacePlaceView): Operation => ({
  kind: "provision_place",
  placeId: place.placeId,
  computer: place.computer.computerId,
})

const provisioningDetail = (
  place: SpacePlaceView,
  provisioning: PlaceProvisioning,
) => {
  if (provisioning.message !== undefined) return provisioning.message
  if (provisioning.stage === "administrator")
    return `Running the administrator step on ${place.computer.name}`
  if (provisioning.stage === "start") return "Starting it for the first time"
  const download = provisioning.download
  if (download === undefined) return "Starting the download"
  return download.expectedBytes === null
    ? `${megabytes(download.receivedBytes)} downloaded`
    : `${megabytes(download.receivedBytes)} of ${megabytes(download.expectedBytes)}`
}

function PlaceAdministratorCommand({
  administrator,
}: {
  readonly administrator: ProvisioningAdministrator
}) {
  const [copied, setCopied] = useState(false)
  const copy = () =>
    Effect.runFork(
      Effect.tryPromise(() =>
        navigator.clipboard.writeText(administrator.command),
      ).pipe(Effect.andThen(Effect.sync(() => setCopied(true))), Effect.ignore),
    )
  return (
    <Stack gap="tight">
      <Text size="caption" tone="subtle">
        {`Run this as root on ${administrator.computerName}:`}
      </Text>
      <CodeSnippet label="Setup command" bounded>
        {administrator.command}
      </CodeSnippet>
      <Stack gap="tight" align="start">
        <Button
          size="settings"
          variant="native"
          label="Copy the setup command"
          onPress={copy}
        >
          {copied ? "Copied" : "Copy command"}
        </Button>
      </Stack>
    </Stack>
  )
}

function PlaceAdministratorPasswordForm({
  space,
  place,
  administrator,
  onCancel,
}: {
  readonly space: OuterName
  readonly place: SpacePlaceView
  readonly administrator: ProvisioningAdministrator
  readonly onCancel: () => void
}) {
  const action = useAction(SpacePlaceAdministratorPasswordAction)
  const [password, setPassword] = useState("")
  const submitting =
    action.state.active.length > 0 || action.state.queued.length > 0
  const latest = action.state.latest
  const submit = () => {
    if (password === "" || submitting) return
    action.execute({
      space,
      placeId: place.placeId,
      computer: place.computer.computerId,
      password: Redacted.make(password),
    })
    setPassword("")
  }
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        submit()
      }}
    >
      <Stack gap="tight">
        <TextInput
          label={`Administrator password for ${administrator.computerName}`}
          value={password}
          secret
          disabled={submitting}
          onValueChange={setPassword}
        />
        {submitting ? null : administrator.passwordRefused ? (
          <Text size="caption" tone="critical">
            That password was not accepted.
          </Text>
        ) : latest._tag === "expected-failure" ? (
          <Text size="caption" tone="critical">
            {latest.presentation.label}
          </Text>
        ) : (
          <Text size="caption" tone="subtle">
            It is used once for this setup and never kept.
          </Text>
        )}
        <Stack direction="row" gap="tight">
          <Button
            type="submit"
            size="settings"
            variant="native"
            disabled={password === ""}
            loading={submitting}
          >
            Submit
          </Button>
          <Button
            size="settings"
            variant="ghost"
            disabled={submitting}
            onPress={() => {
              setPassword("")
              onCancel()
            }}
          >
            Cancel
          </Button>
        </Stack>
      </Stack>
    </form>
  )
}

const needsSetupMessage = (
  place: SpacePlaceView,
  provisioning: PlaceProvisioning,
) =>
  provisioning.message ??
  (provisioning.administrator === undefined
    ? `${place.displayName} needs something set up before it can be used.`
    : `${place.displayName} needs ${provisioning.administrator.computerName}'s administrator to finish setting it up.`)

const passwordFormOpen = (
  administrator: ProvisioningAdministrator | undefined,
  entering: boolean,
) =>
  administrator?.canEnterPassword === true &&
  (entering || administrator.passwordRefused)

function PlaceNeedsSetup({
  space,
  place,
  provisioning,
  entering,
  checking,
  onCancel,
  onOperation,
}: {
  readonly space: OuterName
  readonly place: SpacePlaceView
  readonly provisioning: PlaceProvisioning
  readonly entering: boolean
  readonly checking: boolean
  readonly onCancel: () => void
  readonly onOperation: (operation: Operation) => void
}) {
  const administrator = provisioning.administrator
  return (
    <>
      <Text size="caption" tone="subtle">
        {needsSetupMessage(place, provisioning)}
      </Text>
      {administrator === undefined ? null : !administrator.canEnterPassword ? (
        <>
          <PlaceAdministratorCommand administrator={administrator} />
          <Button
            size="settings"
            variant="native"
            loading={checking}
            onPress={() => onOperation(provisionOperation(place))}
          >
            Check again
          </Button>
        </>
      ) : passwordFormOpen(administrator, entering) ? (
        <PlaceAdministratorPasswordForm
          space={space}
          place={place}
          administrator={administrator}
          onCancel={onCancel}
        />
      ) : null}
    </>
  )
}

function PlaceProvisioningDetail({
  space,
  place,
  provisioning,
  entering,
  checking,
  onCancel,
  onOperation,
}: {
  readonly space: OuterName
  readonly place: SpacePlaceView
  readonly provisioning: PlaceProvisioning
  readonly entering: boolean
  readonly checking: boolean
  readonly onCancel: () => void
  readonly onOperation: (operation: Operation) => void
}) {
  switch (provisioning.state) {
    case "ready":
      return null
    case "needs_setup":
      return (
        <PlaceNeedsSetup
          space={space}
          place={place}
          provisioning={provisioning}
          entering={entering}
          checking={checking}
          onCancel={onCancel}
          onOperation={onOperation}
        />
      )
    case "provisioning":
      return (
        <Text size="caption" tone="subtle">
          {provisioningDetail(place, provisioning)}
        </Text>
      )
    case "failed":
      return (
        <Text size="caption" tone="critical">
          {provisioning.message ?? "Provisioning stopped before it finished."}
        </Text>
      )
  }
  return provisioning.state satisfies never
}

const setupAction = (
  place: SpacePlaceView,
  provisioning: PlaceProvisioning | undefined,
  entering: boolean,
  onEnter: () => void,
  onOperation: (operation: Operation) => void,
): ToggleListItemAction | undefined => {
  if (provisioning?.state === "failed")
    return {
      label: "Retry",
      onPress: () => onOperation(provisionOperation(place)),
    }
  if (provisioning?.state !== "needs_setup") return undefined
  const administrator = provisioning.administrator
  if (administrator === undefined)
    return {
      label: "Set up",
      onPress: () => onOperation(provisionOperation(place)),
    }
  return !administrator.canEnterPassword ||
    passwordFormOpen(administrator, entering)
    ? undefined
    : { label: "Set up", onPress: onEnter }
}

const unattachedNote = (place: SpacePlaceView) =>
  place.managedDenial ??
  (place.attached || place.attachable
    ? undefined
    : place.vm === undefined
      ? "Only its owner can attach their own computer to a Space."
      : "This product doesn't allow attaching this place.")

const provisioningBadge = (summary: PlaceProvisioningSummary) => (
  <StatusBadge
    signal={
      summary.state === "provisioning"
        ? "running"
        : summary.state === "failed"
          ? "error"
          : "attention"
    }
    label={summary.label}
  />
)

const readinessItemStatus = (
  summary: ComputerReadinessSummary,
): ToggleListItemStatus => ({
  label: summary.label,
  tone: summary.transitional ? "subtle" : "attention",
  busy: summary.transitional,
})

const readinessBadge = (summary: ComputerReadinessSummary) => (
  <StatusBadge signal={summary.signal} label={summary.label} />
)

const provisioningItemStatus = (
  summary: PlaceProvisioningSummary,
): ToggleListItemStatus => ({
  label: summary.label,
  tone:
    summary.state === "failed"
      ? "critical"
      : summary.state === "needs_setup"
        ? "attention"
        : "subtle",
  ...(summary.percent === undefined ? {} : { progress: summary.percent }),
})

const attachedItemStatus = (
  place: SpacePlaceView,
): ToggleListItemStatus | undefined => {
  const readiness = computerReadinessSummary(place.computerReadiness?.state)
  if (readiness !== undefined) return readinessItemStatus(readiness)
  const summary = placeStatusSummary(place)
  if (summary !== undefined) return provisioningItemStatus(summary)
  return place.unplaced === undefined
    ? undefined
    : { label: "Not used", tone: "attention" }
}

const unplacedBadge = () => <StatusBadge signal="attention" label="Not used" />

const toolServerDescription = (
  server: NonNullable<SpacePlaceView["toolServers"]>[number],
) =>
  server.cannot !== undefined
    ? `Can't run here: ${server.cannot.charAt(0).toLowerCase()}${server.cannot.slice(1)}`
    : server.tools === null
      ? "Its tools are listed the first time a Task uses it here"
      : server.tools === 1
        ? "1 tool"
        : `${server.tools} tools`

function SpaceJobGpu({
  place,
  saving,
  onOperation,
}: {
  readonly place: SpacePlaceView
  readonly saving: Saving
  readonly onOperation: (operation: Operation) => void
}) {
  const pending = savingConfigure(
    savingFor(saving, place),
    (operation) => operation.jobGpu !== undefined,
  )
  const current = pending === undefined ? place.jobGpu : pending.jobGpu
  const devices = place.jobGpus ?? []
  if (!devices.length && !current) return null
  const options = [
    {
      value: "off",
      label: "Off",
      description: "Independent commands in this Place run without GPU access.",
    },
    ...devices.map((gpu) => ({
      value: gpu.device,
      label:
        gpu.name +
        (gpu.memoryBytes ? " · " + formatVmMemory(gpu.memoryBytes) : "") +
        (devices.length > 1 ? " · " + gpu.device.slice(4, 12) : ""),
      description:
        "Independent commands that request a GPU can use this device in this Space.",
    })),
  ]
  if (current && !devices.some((gpu) => gpu.device === current))
    options.push({
      value: current,
      label: "Unavailable GPU",
      description:
        "The selected device is no longer offered here. Choose another device or switch access off.",
    })
  const label = "GPU for independent commands"
  return (
    <SettingsGroup label={label} plain>
      <OptionListInput
        label={label}
        value={current ?? "off"}
        busy={pending === undefined ? undefined : (current ?? "off")}
        options={options}
        onValueChange={(value) => {
          if (
            value === (current ?? "off") ||
            (value !== "off" && !devices.some((gpu) => gpu.device === value))
          )
            return
          onOperation({
            kind: "configure_place",
            placeId: place.placeId,
            computer: place.computer.computerId,
            jobGpu: value === "off" ? null : value,
          })
        }}
      />
    </SettingsGroup>
  )
}

export function SpacePlaceToolServers({
  place,
  saving,
  onOperation,
}: {
  readonly place: SpacePlaceView
  readonly saving: Saving
  readonly onOperation: (operation: Operation) => void
}) {
  const servers = place.toolServers ?? []
  if (servers.length === 0) return null
  const pending = savingConfigure(
    savingFor(saving, place),
    (operation) => operation.toolServersOff !== undefined,
  )?.toolServersOff
  const off = new Set(
    pending ??
      servers.flatMap((server) => (server.off ? [server.serverId] : [])),
  )
  return (
    <Stack gap="tight">
      <SettingsGroup label="Tools">
        {servers.map((server) => (
          <SettingsRow
            key={server.serverId}
            title={server.name}
            description={toolServerDescription(server)}
            wrapDescription={server.cannot !== undefined}
            control={{
              kind: "switch",
              checked: server.cannot === undefined && !off.has(server.serverId),
              disabled: server.cannot !== undefined || pending !== undefined,
              onChange: (checked) => {
                const next = new Set(off)
                if (checked) next.delete(server.serverId)
                else next.add(server.serverId)
                onOperation({
                  kind: "configure_place",
                  placeId: place.placeId,
                  computer: place.computer.computerId,
                  toolServersOff: [...next].sort((left, right) =>
                    left < right ? -1 : left > right ? 1 : 0,
                  ),
                })
              },
            }}
          />
        ))}
      </SettingsGroup>
      <Text size="caption" tone="subtle">
        Plugin tools this Space's Tasks can use here. A tool switched off here
        stays on in this Space's other places.
      </Text>
    </Stack>
  )
}

function SpaceVmTabs({
  space,
  setup,
  place,
  saving,
  onOperation,
}: {
  readonly space: OuterName
  readonly setup: SpaceExecutionSetup
  readonly place: SpacePlaceView
  readonly saving: Saving
  readonly onOperation: (operation: Operation) => void
}) {
  const [tab, setTab] = useState("general")
  return (
    <Stack gap="relaxed">
      <SegmentedControl
        label="Linux VM settings"
        segments={vmTabs}
        selected={tab}
        onSelect={setTab}
      />
      {place.computerReadiness?.state === "unreachable" ? (
        <Text size="caption" tone="subtle">
          {`Changes you make here are saved and take effect on ${place.computer.name} once it's back.`}
        </Text>
      ) : null}
      {tab === "general" ? (
        <Stack gap="relaxed">
          <Stack gap="tight">
            <Text size="caption" strong>
              Image
            </Text>
            <SpaceVmPlaceSetupStatus
              space={space}
              setup={setup}
              place={place}
              saving={saving}
              onOperation={onOperation}
            />
          </Stack>
          {place.standing === undefined ? null : (
            <Stack gap="tight">
              <Text size="caption" strong>
                Running VMs
              </Text>
              <SpaceStandingVmFields
                place={place}
                standing={place.standing}
                saving={saving}
                onOperation={onOperation}
              />
            </Stack>
          )}
          <Stack gap="tight">
            <Text size="caption" strong>
              Size
            </Text>
            <SpaceVmSizeFields
              place={place}
              saving={saving}
              onOperation={onOperation}
            />
            {place.standing === undefined ? (
              <SpaceVmDiskField
                place={place}
                saving={saving}
                onOperation={onOperation}
              />
            ) : null}
          </Stack>
        </Stack>
      ) : tab === "network" ? (
        <SpaceVmNetworkFields
          setup={setup}
          place={place}
          saving={saving}
          onOperation={onOperation}
        />
      ) : (
        <Stack gap="tight">
          <Text size="caption" tone="subtle">
            Runs once when the VM image is built. Plugins go first, then this
            Space's script.
          </Text>
          <SpaceVmSetupScriptFields
            setup={setup}
            place={place}
            saving={saving}
            onOperation={onOperation}
          />
        </Stack>
      )}
    </Stack>
  )
}

const instanceStates = {
  in_use: "in use",
  prewarmed: "prewarmed",
  waiting: "waiting",
  starting: "starting",
} as const satisfies Record<SpacePlaceInstance["state"], string>

const instanceOrder: ReadonlyArray<SpacePlaceInstance["state"]> = [
  "in_use",
  "starting",
  "prewarmed",
  "waiting",
]

const spanWords = (milliseconds: number) => {
  const minutes = Math.max(0, Math.round(milliseconds / 60_000))
  if (minutes < 1) return "under a minute"
  if (minutes < 60) return minutes === 1 ? "1 minute" : `${minutes} minutes`
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`
}

const runningSummary = (running: SpacePlaceRunning) => {
  const count = running.instances.length
  if (count === 0) return "None running"
  const parts = instanceOrder.flatMap((state) => {
    const matching = running.instances.filter(
      (instance) => instance.state === state,
    ).length
    return matching === 0 ? [] : [`${matching} ${instanceStates[state]}`]
  })
  return `${count} running · ${parts.join(", ")}`
}

const instanceDetail = (instance: SpacePlaceInstance, now: number) => {
  const up = `up ${spanWords(now - Date.parse(instance.since))}`
  const stops =
    instance.stopsAt === undefined
      ? undefined
      : `stops in ${spanWords(Date.parse(instance.stopsAt) - now)}`
  return stops === undefined ? up : `${up} · ${stops}`
}

const holdWords = { use: "its life", claim: "claim" } as const satisfies Record<
  SpacePlaceVm["holders"][number]["kind"],
  string
>

const vmDetail = (vm: SpacePlaceVm) =>
  vm.holders.length === 0
    ? "Held by nobody · thrown away once nothing runs in it"
    : `Held by ${vm.holders
        .map(
          (holder) =>
            `${holder.title ?? "Untitled Task"} (${holdWords[holder.kind]})`,
        )
        .join(", ")}`

function PlaceVmHolds({
  place,
  vms,
  saving,
  onOperation,
}: {
  readonly place: SpacePlaceView
  readonly vms: ReadonlyArray<SpacePlaceVm>
  readonly saving: Saving
  readonly onOperation: (operation: Operation) => void
}) {
  const letting = savingFor(saving, place).filter(
    (operation) => operation.kind === "release_vm_hold",
  )
  return (
    <SettingsGroup
      label={vms.length === 1 ? "1 VM" : `${vms.length} VMs`}
      plain
    >
      {vms.map((vm) => (
        <RootRow
          key={vm.vm}
          title={vm.vm}
          detail={vmDetail(vm)}
          elapsed={vm.state}
          icon="cloud"
          pending={letting.some(
            (operation) =>
              operation.kind === "release_vm_hold" && operation.vm === vm.vm,
          )}
          menu={
            vm.holders.length === 0
              ? undefined
              : {
                  label: `Holds on ${vm.vm}`,
                  items: vm.holders.map((holder) => ({
                    id: holder.taskId,
                    label: `Let go for ${holder.title ?? "Untitled Task"}`,
                    icon: "close",
                    onPress: () =>
                      onOperation({
                        kind: "release_vm_hold",
                        placeId: place.placeId,
                        computer: place.computer.computerId,
                        vm: vm.vm,
                        taskId: holder.taskId,
                      }),
                  })),
                }
          }
        />
      ))}
    </SettingsGroup>
  )
}

function PlaceRunningNow({
  space,
  place,
  saving,
  onOperation,
}: {
  readonly space: OuterName
  readonly place: SpacePlaceView
  readonly saving: Saving
  readonly onOperation: (operation: Operation) => void
}) {
  const navigation = useOuterRootViewNavigation()
  const state = useResource(SpacePlaceRunningResource, {
    space,
    placeId: place.placeId,
    computer: place.computer.computerId,
  })
  const running =
    state.status === "ready" || state.status === "refreshing"
      ? state.value
      : undefined
  const now = Date.now()
  return (
    <Stack gap="tight">
      <Text size="caption" strong>
        Running now
      </Text>
      {running === undefined ? (
        <Text size="caption" tone="subtle">
          {state.status === "failed"
            ? "What runs here could not be read."
            : "Checking what runs here…"}
        </Text>
      ) : running === null ? (
        <Text size="caption" tone="subtle">
          What runs here could not be read.
        </Text>
      ) : running.unreadable !== undefined ? (
        <Text size="caption" tone="subtle">
          {`${place.computer.name} could not say what runs there now: ${running.unreadable}`}
        </Text>
      ) : (
        <>
          {running.instances.length === 0 ? (
            <Text size="caption" tone="subtle">
              {runningSummary(running)}
            </Text>
          ) : (
            <SettingsGroup label={runningSummary(running)} plain>
              {running.instances.map((instance) => (
                <RootRow
                  key={instance.taskId}
                  title={instance.title ?? "Untitled Task"}
                  detail={instanceDetail(instance, now)}
                  elapsed={instanceStates[instance.state]}
                  icon={instance.state === "in_use" ? "terminal" : "laptop"}
                  onPress={() =>
                    navigation.open(
                      `/spaces/${encodeURIComponent(space)}/tasks/${encodeURIComponent(instance.taskId)}`,
                      "",
                    )
                  }
                />
              ))}
            </SettingsGroup>
          )}
          {running.vms === undefined || running.vms.length === 0 ? null : (
            <PlaceVmHolds
              place={place}
              vms={running.vms}
              saving={saving}
              onOperation={onOperation}
            />
          )}
          {running.elsewhere === 0 ? null : (
            <Text size="caption" tone="subtle">
              {running.elsewhere === 1
                ? "1 more runs for your other Spaces."
                : `${running.elsewhere} more run for your other Spaces.`}
            </Text>
          )}
        </>
      )}
    </Stack>
  )
}

export function SpacePlaceFields({
  space,
  setup,
  place,
  saving,
  onOperation,
}: {
  readonly space: OuterName
  readonly setup: SpaceExecutionSetup
  readonly place: SpacePlaceView
  readonly saving: Saving
  readonly onOperation: (operation: Operation) => void
}) {
  const [entering, setEntering] = useState(false)
  const mine = savingFor(saving, place)
  const switching =
    savingKind(mine, "attach_place") !== undefined ||
    savingKind(mine, "detach_place") !== undefined
  const joined = place.joined !== undefined
  const inSpace = place.attached || joined
  const vm = place.attached && place.vm !== undefined && !joined
  const provisioning = inSpace ? place.provisioning : undefined
  const readiness = inSpace ? place.computerReadiness : undefined
  const action = setupAction(
    place,
    provisioning,
    entering,
    () => setEntering(true),
    onOperation,
  )
  const unplaced = inSpace ? place.unplaced : undefined
  const note =
    unplaced === undefined && !joined ? unattachedNote(place) : undefined
  const settingUp =
    provisioning !== undefined && provisioning.state !== "ready"
      ? provisioning
      : undefined
  const directUnavailable = inSpace ? place.directNetworkUnavailable : undefined
  const hasBody =
    readiness !== undefined ||
    unplaced !== undefined ||
    directUnavailable !== undefined ||
    settingUp !== undefined ||
    note !== undefined
  return (
    <Stack gap="relaxed">
      <ToggleListCard
        item={{
          id: place.placeId,
          title: place.displayName,
          detail: placeDetail(place),
          icon: place.vm === undefined ? "laptop" : "cloud",
          enabled: inSpace,
          image: place.image,
          status: inSpace ? attachedItemStatus(place) : undefined,
          action,
          unavailable: inSpace ? undefined : note,
        }}
        pending={false}
        busy={switching}
        {...(joined
          ? {}
          : {
              onToggle: (checked: boolean) =>
                onOperation({
                  kind: checked ? "attach_place" : "detach_place",
                  placeId: place.placeId,
                  computer: place.computer.computerId,
                }),
            })}
      >
        {hasBody ? (
          <>
            {readiness === undefined ? null : (
              <Text size="caption" tone="subtle">
                {readiness.message}
              </Text>
            )}
            {unplaced === undefined ? null : (
              <Text size="caption" tone="attention">
                {`This Space's Tasks aren't placed here: ${unplaced}`}
              </Text>
            )}
            {directUnavailable === undefined ? null : (
              <Text size="caption" tone="subtle">
                {`Direct network isn't offered here: ${directUnavailable}`}
              </Text>
            )}
            {settingUp !== undefined ? (
              <PlaceProvisioningDetail
                space={space}
                place={place}
                provisioning={settingUp}
                entering={entering}
                checking={savingKind(mine, "provision_place") !== undefined}
                onCancel={() => setEntering(false)}
                onOperation={onOperation}
              />
            ) : note === undefined ? null : (
              <Text size="caption" tone="subtle">
                {note}
              </Text>
            )}
          </>
        ) : null}
      </ToggleListCard>
      {place.joined !== undefined && setup.mayChange.agent ? (
        <JoinedPlaceRelease
          space={space}
          placeId={place.placeId}
          name={place.displayName}
          joined={place.joined}
        />
      ) : null}
      {inSpace ? (
        <PlaceRunningNow
          space={space}
          place={place}
          saving={saving}
          onOperation={onOperation}
        />
      ) : null}
      {place.attached && !joined ? (
        <SpaceJobGpu place={place} saving={saving} onOperation={onOperation} />
      ) : null}
      {inSpace ? (
        <SpacePlaceToolServers
          place={place}
          saving={saving}
          onOperation={onOperation}
        />
      ) : null}
      {vm ? (
        <SpaceVmTabs
          space={space}
          setup={setup}
          place={place}
          saving={saving}
          onOperation={onOperation}
        />
      ) : null}
    </Stack>
  )
}

export function SpacePlacesFields({
  space,
  setup,
  saving,
  loadingFailed,
  error,
  onOperation,
}: {
  readonly space: OuterName
  readonly setup?: SpaceExecutionSetup
  readonly saving: Saving
  readonly loadingFailed: boolean
  readonly error?: string
  readonly onOperation: (operation: Operation) => void
}) {
  if (setup === undefined)
    return loadingFailed ? (
      <Text tone="critical">Place settings are unavailable.</Text>
    ) : (
      <FormLoading presentation="settings" />
    )
  const places = setup.places ?? []
  return (
    <Stack gap="relaxed">
      <ManagedNotice summary={setup.managed} />
      {places.length === 0 ? (
        <Text size="caption" tone="subtle">
          No place is offered yet. Places appear once a plugin offers one.
        </Text>
      ) : (
        places.map((place) => (
          <SpacePlaceFields
            key={place.placeId}
            space={space}
            setup={setup}
            place={place}
            saving={saving}
            onOperation={onOperation}
          />
        ))
      )}
      {error === undefined ? null : <Text tone="critical">{error}</Text>}
      {saving.length > 0 ? (
        <Text size="caption" tone="subtle">
          Saving…
        </Text>
      ) : null}
    </Stack>
  )
}

export function SpacePlaceSettings({ space }: { readonly space: OuterName }) {
  const { action, saving, onOperation } = useSpaceExecutionSettingsSaving(space)
  const initial = useResource(SpaceExecutionSettingsResource, { space })
  const latest = action.state.latest
  const setup =
    initial.status === "ready" || initial.status === "refreshing"
      ? initial.value
      : latest._tag === "succeeded" && latest.value.space === space
        ? latest.value.setup
        : undefined
  return (
    <SpacePlacesFields
      key={space}
      space={space}
      setup={setup}
      saving={saving}
      loadingFailed={initial.status === "failed"}
      error={
        latest._tag === "expected-failure"
          ? latest.presentation.label
          : undefined
      }
      onOperation={onOperation}
    />
  )
}

const computerFirstLines = (
  place: {
    readonly displayName: string
    readonly computer: { readonly name: string }
    readonly joined?: SpacePlaceView["joined"]
  },
  leading: ReadonlyArray<string> = [],
  trailing: ReadonlyArray<string> = [],
) => {
  const computer = place.joined === undefined ? place.computer.name.trim() : ""
  const detail = (
    computer === ""
      ? [...leading, ...trailing]
      : [...leading, place.displayName, ...trailing]
  ).join(" · ")
  return {
    title: computer === "" ? place.displayName : computer,
    ...(detail === "" ? {} : { detail }),
  }
}

const computerKey = (place: SpacePlaceView) =>
  `${place.placeId}@${place.computer?.computerId ?? ""}`

const appPlaceStateWords = {
  running: "Running",
  asleep: "Asleep",
  unreachable: "",
} satisfies Record<NonNullable<AppPlaceInSpace["state"]>, string>

const appPlaceKind = (place: AppPlaceInSpace) =>
  `${place.kind.charAt(0).toUpperCase()}${place.kind.slice(1)}`

const appPlaceLines = (place: AppPlaceInSpace) =>
  place.name === undefined
    ? { title: appPlaceKind(place), detail: place.computer }
    : {
        title: place.name,
        detail: `${appPlaceKind(place)} · ${place.computer}`,
      }

function SpaceAppPlaceRows({
  space,
  places,
  color,
}: {
  readonly space: OuterName
  readonly places: ReadonlyArray<AppPlaceInSpace>
  readonly color: string | undefined
}) {
  const navigation = useOuterRootViewNavigation()
  const images = usePluginImages()
  return (
    <SettingsGroup label="Apps" plain>
      {places.map((place) => {
        const image = images.get(place.pluginId)
        return (
          <RootRow
            key={`${place.pluginId}:${place.placeId}@${place.computerId}`}
            {...appPlaceLines(place)}
            elapsed={
              place.state === undefined ? "" : appPlaceStateWords[place.state]
            }
            icon="plugins"
            image={image}
            iconColor={image === undefined ? color : undefined}
            dimmed={place.state === "unreachable"}
            {...(place.state === "unreachable"
              ? {
                  badge: (
                    <StatusBadge
                      signal="attention"
                      label={computerReadinessSummaryOf("unreachable").label}
                    />
                  ),
                }
              : {})}
            onPress={() =>
              navigation.open(
                `/spaces/${encodeURIComponent(space)}/settings`,
                `?section=plugins&plugin=${encodeURIComponent(place.pluginId)}`,
              )
            }
          />
        )
      })}
    </SettingsGroup>
  )
}

export function SpaceComputersList({
  space,
  color,
}: {
  readonly space: OuterName
  readonly color?: string
}) {
  const { action, saving, onOperation } = useSpaceExecutionSettingsSaving(space)
  const refresh = useAction(SpaceExecutionSettingsRefreshAction)
  const initial = useResource(SpaceExecutionSettingsResource, { space })
  const navigation = useOuterRootViewNavigation()
  const [selected, setSelected] = useState<string>()
  const [adding, setAdding] = useState(false)
  const [filter, setFilter] = useState("")
  const joinedState = useSpaceJoinedPlaces(space)
  const appPlacesState = useResource(OuterSpaceAppPlacesResource, {
    version: 1,
    space,
  })
  const latest = action.state.latest
  const setup =
    initial.status === "ready" || initial.status === "refreshing"
      ? initial.value
      : latest._tag === "succeeded" && latest.value.space === space
        ? latest.value.setup
        : undefined
  const appPlaces =
    appPlacesState.status === "ready" || appPlacesState.status === "refreshing"
      ? appPlacesState.value
      : []
  const reordering = savingKind(saving, "set_place_order") !== undefined
  const switching = new Set(
    saving.flatMap((operation) =>
      (operation.kind === "attach_place" ||
        operation.kind === "detach_place") &&
      operation.computer !== undefined
        ? [`${operation.placeId}@${operation.computer}`]
        : [],
    ),
  )
  const refreshing =
    refresh.state.active.length > 0 || refresh.state.queued.length > 0
  const error =
    latest._tag === "expected-failure"
      ? latest.presentation.label
      : refresh.state.latest._tag === "expected-failure"
        ? refresh.state.latest.presentation.label
        : undefined
  const setOrder = (keys: ReadonlyArray<string>) =>
    onOperation({
      kind: "set_place_order",
      places: keys.flatMap((key) => {
        const place = setup?.places?.find(
          (candidate) => computerKey(candidate) === key,
        )
        return place === undefined
          ? []
          : [
              {
                placeId: place.placeId,
                ...(place.computer === undefined
                  ? {}
                  : { computer: place.computer.computerId }),
              },
            ]
      }),
    })
  if (setup === undefined)
    return initial.status === "failed" ? (
      <EmptyState
        icon="laptop"
        title="Places unavailable"
        description="This space's places could not be loaded."
      />
    ) : (
      <RootRowsLoading label="Loading places" />
    )
  const places = setup.places ?? []
  const rows = spaceThreadComputerRows(setup)
  const available = places.filter(
    (place) => !place.attached && place.attachable,
  )
  const disallowed = places.filter(
    (place) => !place.attached && place.managedDenial !== undefined,
  )
  const opened = places.find((place) => computerKey(place) === selected)
  const now = Date.now()
  const rowKey = (row: (typeof rows)[number]) =>
    `${row.id}@${row.computer ?? ""}`
  const orderedRows = rows.filter((row) => row.joined !== true)
  const joinedRows = rows.filter((row) => row.joined === true)
  const needle = filter.trim().toLowerCase()
  const matches = (texts: ReadonlyArray<string>) =>
    needle === "" || texts.some((text) => text.toLowerCase().includes(needle))
  const shownRows = rows.filter((row) =>
    matches([row.title, row.detail, row.caption]),
  )
  const shownAppPlaces = appPlaces.filter((place) => {
    const lines = appPlaceLines(place)
    return matches([
      lines.title,
      lines.detail,
      place.state === undefined ? "" : appPlaceStateWords[place.state],
    ])
  })
  const placeRow = (row: (typeof rows)[number]) => (
    <RootRow
      title={row.title}
      detail={
        row.joined === true
          ? joinedPlaceSubtitle(
              joinedState.joined?.places.find(
                (place) => place.placeId === row.id,
              )?.joinedAt,
              now,
            )
          : row.detail
      }
      elapsed={row.caption}
      icon={row.remote ? "cloud" : "laptop"}
      image={row.image}
      iconColor={row.image === undefined ? color : undefined}
      dimmed={row.readiness?.state === "unreachable"}
      {...(row.readiness !== undefined
        ? { badge: readinessBadge(row.readiness) }
        : row.provisioning !== undefined
          ? { badge: provisioningBadge(row.provisioning) }
          : row.unplaced === undefined
            ? {}
            : { badge: unplacedBadge() })}
      onPress={() => setSelected(rowKey(row))}
    />
  )
  const itemAction = (
    place: SpacePlaceView,
  ): ToggleListItemAction | undefined => {
    const state = place.provisioning?.state
    if (state === "failed")
      return {
        label: "Retry",
        onPress: () => onOperation(provisionOperation(place)),
      }
    if (state !== "needs_setup") return undefined
    return {
      label: "Set up",
      onPress: () => {
        if (place.provisioning?.administrator === undefined) {
          onOperation(provisionOperation(place))
          return
        }
        setAdding(false)
        setSelected(computerKey(place))
      },
    }
  }
  return (
    <Stack gap="relaxed">
      <SettingsPanelSearch
        label="Filter places"
        value={filter}
        onValueChange={setFilter}
        action={{
          icon: "edit",
          label: "Edit places",
          onPress: () => setAdding(true),
        }}
      />
      {rows.length === 0 && appPlaces.length === 0 ? (
        <EmptyState
          icon="laptop"
          title="No places yet"
          description="Places this Space's work runs in will appear here."
        />
      ) : shownRows.length === 0 && shownAppPlaces.length === 0 ? (
        <EmptyState
          icon="laptop"
          title="No places match"
          description="Try another name or computer."
        />
      ) : null}
      {needle === "" ? (
        rows.length === 0 ? null : (
          <SettingsGroup label="Places" plain>
            {orderedRows.length === 0 ? null : (
              <RowOrder
                label="Places in order, the default first"
                pending={reordering}
                items={orderedRows.map((row) => ({
                  id: rowKey(row),
                  content: placeRow(row),
                }))}
                onReorder={(keys) =>
                  setOrder([...keys, ...joinedRows.map(rowKey)])
                }
              />
            )}
            {joinedRows.map((row) => (
              <div key={rowKey(row)}>{placeRow(row)}</div>
            ))}
          </SettingsGroup>
        )
      ) : shownRows.length === 0 ? null : (
        <SettingsGroup label="Places" plain>
          {shownRows.map((row) => (
            <div key={rowKey(row)}>{placeRow(row)}</div>
          ))}
        </SettingsGroup>
      )}
      {shownAppPlaces.length === 0 ? null : (
        <SpaceAppPlaceRows
          space={space}
          places={shownAppPlaces}
          color={color}
        />
      )}
      {error === undefined ? null : <Text tone="critical">{error}</Text>}
      <Sheet
        title={opened?.displayName ?? "Place"}
        actions={
          opened === undefined ||
          !opened.attached ||
          opened.isDefault ||
          opened.joined !== undefined ? null : (
            <Button
              size="settings"
              variant="native"
              loading={
                savingKind(savingFor(saving, opened), "set_default_place") !==
                undefined
              }
              onPress={() =>
                onOperation({
                  kind: "set_default_place",
                  placeId: opened.placeId,
                  computer: opened.computer.computerId,
                })
              }
            >
              Make default
            </Button>
          )
        }
        open={opened !== undefined}
        onOpenChange={(open) => {
          if (!open) setSelected(undefined)
        }}
      >
        {opened === undefined ? null : (
          <SpacePlaceFields
            key={computerKey(opened)}
            space={space}
            setup={setup}
            place={opened}
            saving={saving}
            onOperation={onOperation}
          />
        )}
      </Sheet>
      <ToggleListDialog
        open={adding}
        title="Places"
        description="Choose the places this Space's Tasks can work in. A Task's tools act in the first enabled one that can take it unless a call names another, so the top one is the default."
        notice={<ManagedNotice summary={setup.managed} />}
        noun={{ one: "place", many: "places" }}
        emptyIcon="laptop"
        items={[
          ...spaceAttachedComputers(setup).map((place, index) => ({
            id: computerKey(place),
            ...computerFirstLines(place, index === 0 ? ["Default"] : []),
            icon:
              place.vm === undefined ? ("laptop" as const) : ("cloud" as const),
            image: place.image,
            enabled: true,
            status: attachedItemStatus(place),
            action: itemAction(place),
          })),
          ...available.map((place) => ({
            id: computerKey(place),
            ...computerFirstLines(place),
            icon:
              place.vm === undefined ? ("laptop" as const) : ("cloud" as const),
            enabled: false,
            ...(place.image === undefined ? {} : { image: place.image }),
          })),
          ...disallowed.map((place) => ({
            id: computerKey(place),
            ...computerFirstLines(place),
            icon:
              place.vm === undefined ? ("laptop" as const) : ("cloud" as const),
            enabled: false,
            unavailable: place.managedDenial,
            ...(place.image === undefined ? {} : { image: place.image }),
          })),
          ...(setup.pendingPlaces ?? []).map((place) => ({
            id: `pending:${place.pluginId}@${place.computer.computerId}`,
            ...computerFirstLines(
              place,
              [],
              [
                place.reason === undefined
                  ? "Getting ready"
                  : `Not ready: ${place.reason}`,
              ],
            ),
            icon: "cloud" as const,
            enabled: false,
            unavailable:
              "Not ready yet. You can turn it on once it offers a place.",
            ...(place.image === undefined ? {} : { image: place.image }),
          })),
        ]}
        pending={false}
        busy={switching}
        reordering={reordering}
        error={error}
        refresh={{
          label: "Refresh places",
          refreshing,
          onPress: () => refresh.execute({ space }),
        }}
        create={{
          label: "Pair another computer",
          onPress: () => {
            setAdding(false)
            navigation.open("/settings", "?section=computers")
          },
        }}
        onToggle={(keys, on) => {
          for (const key of keys) {
            const place = places.find(
              (candidate) => computerKey(candidate) === key,
            )
            if (place !== undefined)
              onOperation({
                kind: on ? "attach_place" : "detach_place",
                placeId: place.placeId,
                ...(place.computer === undefined
                  ? {}
                  : { computer: place.computer.computerId }),
              })
          }
        }}
        onReorder={setOrder}
        onClose={() => setAdding(false)}
      />
    </Stack>
  )
}
