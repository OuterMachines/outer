import {
  type ComputerCandidate,
  type PlaceCheckRefusal,
  type PlaceDeclaration,
  type PlaceFeature,
  type PlaceHostedTools,
  PlaceIdSchema,
  type PlaceId,
  PlaceFolderModeSchema,
  type TaskPlaceChoice,
  type TaskPlaceEntry,
  TaskEnvironmentEntrySchema,
  type TaskPlacePin,
  parsePlaceName,
  placeKey,
} from "@outer/gate/contracts/place"
import {
  SpaceToolServersOffSchema,
  SpaceVmCountSchema,
  SpaceVmDiskBytesSchema,
  PlaceGpusSchema,
  PlaceGpuIdSchema,
  SpaceVmSizeSchema,
} from "@outer/gate/contracts/place-requirements"
import {
  type ExecutionConfinementClass,
  ExecutionNetworkPostureSchema,
} from "@outer/gate/contracts/execution-host"
import type { WhoMayRun } from "@outer/gate/contracts/space-place-permission"
import type { TaskRecord } from "@outer/gate/contracts/task"
import {
  type ContextIdentityOwnerPrincipalRef,
  ContextIdentityOwnerPrincipalRefSchema,
  type OwnerPrincipalRef,
  ownerPrincipalRefsEqual,
} from "@outer/gate/contracts/owner-principal"
import { SpaceVmSetupScriptSchema } from "@outer/gate/contracts/vm-setup"
import {
  type ComputerIdentityRef,
  ComputerIdentityRefSchema,
} from "@outer/gate/contracts/computer-identity"
import { Schema } from "effect"

export const SpacePlaceAttachmentSchema = Schema.Struct({
  placeId: PlaceIdSchema,
  computer: ComputerIdentityRefSchema,
  ownedBy: Schema.NullOr(ContextIdentityOwnerPrincipalRefSchema),
  network: Schema.optional(ExecutionNetworkPostureSchema),
  jobGpu: Schema.optional(PlaceGpuIdSchema),
  vmSize: Schema.optional(SpaceVmSizeSchema),
  vmDiskBytes: Schema.optional(SpaceVmDiskBytesSchema),
  vmCount: Schema.optional(SpaceVmCountSchema),
  setupScript: Schema.optional(SpaceVmSetupScriptSchema),
  folders: Schema.optional(PlaceFolderModeSchema),
  toolServersOff: Schema.optional(SpaceToolServersOffSchema),
})
export type SpacePlaceAttachment = Schema.Schema.Type<
  typeof SpacePlaceAttachmentSchema
>

const SpacePlaceListSchema = Schema.Array(TaskEnvironmentEntrySchema).check(
  Schema.makeFilter((values) =>
    new Set(
      values.map((entry) => placeKey(entry.placeId, entry.host?.computerId)),
    ).size === values.length
      ? undefined
      : "A Space's place list names each place once.",
  ),
)

export const SpacePlacesSchema = Schema.Struct({
  attached: Schema.Array(SpacePlaceAttachmentSchema).check(
    Schema.isMinLength(1),
    Schema.makeFilter((values) =>
      values.every(
        (value, index) =>
          index === 0 ||
          placeKey(
            values[index - 1]!.placeId,
            values[index - 1]!.computer.computerId,
          ) < placeKey(value.placeId, value.computer.computerId),
      )
        ? undefined
        : "Attached places must be sorted and unique by place and computer.",
    ),
  ),
  agents: SpacePlaceListSchema,
  programs: SpacePlaceListSchema,
})
export type SpacePlaces = Schema.Schema.Type<typeof SpacePlacesSchema>

export type ProductPlaceRules = {
  readonly attachable?: ReadonlyArray<PlaceId>
  readonly defaults: ReadonlyArray<PlaceId>
}

export function sortedSpacePlaceAttachments<
  Attachment extends {
    readonly placeId: string
    readonly computer: ComputerIdentityRef
  },
>(attached: ReadonlyArray<Attachment>): ReadonlyArray<Attachment> {
  return [...attached].sort((left, right) =>
    placeKey(left.placeId, left.computer.computerId) <
    placeKey(right.placeId, right.computer.computerId)
      ? -1
      : placeKey(left.placeId, left.computer.computerId) >
          placeKey(right.placeId, right.computer.computerId)
        ? 1
        : 0,
  )
}

export function productAllowsPlace(
  product: ProductPlaceRules,
  placeId: PlaceId,
) {
  return (
    product.attachable === undefined || product.attachable.includes(placeId)
  )
}

export const JoinedPlaceFactsSchema = Schema.Struct({
  labels: Schema.Record(Schema.String, Schema.String),
  state: Schema.Literals(["running", "away", "gone"]),
}).annotate({
  description:
    "Present for a machine Outer did not start that joined this Space with a token: the labels it gave when it joined, such as its CI run, and whether its connection to this computer is open (running), dropped and may come back (away), or ended (gone).",
})
export type JoinedPlaceFacts = typeof JoinedPlaceFactsSchema.Type

export type OfferedJoinedPlace = JoinedPlaceFacts & {
  readonly spaceId: string
  readonly placeId: PlaceId
}

export type OfferedPlace = PlaceDeclaration & {
  readonly jobGpus?: typeof PlaceGpusSchema.Type
  readonly offeredDevices?: readonly string[]
  readonly owner: ContextIdentityOwnerPrincipalRef | null
  readonly host: ComputerIdentityRef
  readonly hostName: string
  readonly pluginId?: string
  readonly available: boolean
  readonly confinement: ExecutionConfinementClass
  readonly joined?: OfferedJoinedPlace
}

export type OfferedPlaces = ReadonlyMap<string, OfferedPlace>

export function runsAsItsOwner(place: Pick<OfferedPlace, "confinement">) {
  return place.confinement === "unconfined"
}

export type PlaceWhoMayRun = (key: {
  readonly placeId: PlaceId
  readonly computer: string
}) => WhoMayRun

export function acceptsWorkOf(input: {
  readonly owner: OwnerPrincipalRef | null
  readonly author: OwnerPrincipalRef | null
  readonly whoMayRun: WhoMayRun
  readonly authorIsMember: boolean
}) {
  return (
    input.owner !== null &&
    input.author !== null &&
    (ownerPrincipalRefsEqual(input.owner, input.author) ||
      (input.whoMayRun === "space" && input.authorIsMember))
  )
}

export function offeredFor(
  offered: OfferedPlaces,
  entry: TaskPlaceEntry,
): OfferedPlace | null {
  if (entry.host !== undefined)
    return offered.get(placeKey(entry.placeId, entry.host.computerId)) ?? null
  return (
    [...offered.values()].find(
      (candidate) => candidate.placeId === entry.placeId && candidate.unbound,
    ) ?? null
  )
}

export function initialSpacePlaces(input: {
  readonly product: ProductPlaceRules
  readonly offered: OfferedPlaces
  readonly creator: ContextIdentityOwnerPrincipalRef | null
  readonly thisComputer: string
}): SpacePlaces | null {
  const creator = input.creator
  const runsHere = (declaration: OfferedPlace) =>
    declaration.host.computerId === input.thisComputer &&
    !declaration.unbound &&
    declaration.startsDetached !== true &&
    placeCannot(declaration, ["harness"]) === undefined &&
    productAllowsPlace(input.product, declaration.placeId) &&
    (!runsAsItsOwner(declaration) ||
      (creator !== null &&
        declaration.owner !== null &&
        ownerPrincipalRefsEqual(declaration.owner, creator)))
  const born = input.product.defaults
    .flatMap((placeId) =>
      [...input.offered.values()].filter(
        (declaration) => declaration.placeId === placeId,
      ),
    )
    .find(runsHere)
  if (born === undefined) return null
  const order = [{ placeId: born.placeId, host: born.host }]
  return {
    attached: [
      {
        placeId: born.placeId,
        computer: born.host,
        ownedBy: runsAsItsOwner(born) ? creator : null,
      },
    ],
    agents: order,
    programs: order,
  }
}

function refusal(
  reason: PlaceCheckRefusal["reason"],
  placeId: PlaceId | null,
  message: string,
  candidates?: ReadonlyArray<ComputerCandidate>,
): PlaceCheckRefusal {
  return candidates === undefined
    ? { reason, placeId, message }
    : { reason, placeId, message, candidates }
}

export function executorFeature(executor: "agent" | "program"): PlaceFeature {
  return executor === "agent" ? "harness" : "program"
}

const featureWords = {
  binaries: "real programs",
  commands: "a command",
  harness: "an agent's harness",
  program: "a program",
  screen: "a screen to see and operate",
  task_folders: "a Task's folders",
  tools: "a Task with tools",
} satisfies Record<PlaceFeature, string>

export function placeCannot(
  declaration: Pick<PlaceDeclaration, "cannot"> | null,
  needs: ReadonlyArray<PlaceFeature>,
) {
  if (declaration === null) return undefined
  return declaration.cannot.find((limit) => needs.includes(limit.feature))
}

const SYSTEM_NAMES: ReadonlyArray<readonly [string, string]> = [
  ["darwin", "macOS"],
  ["linux", "Linux"],
  ["windows", "Windows"],
]

export function placeSystemOf(target: string) {
  const system = target.split("-")[0] ?? target
  return SYSTEM_NAMES.find(([prefix]) => prefix === system)?.[1] ?? system
}

export function noBuildSentence(
  targets: ReadonlyArray<string>,
  place: Pick<PlaceDeclaration, "target" | "displayName"> | undefined,
) {
  if (place === undefined)
    return "its plugin has no build for this place's system."
  const systems = [...new Set(targets.map(placeSystemOf))]
  const own = placeSystemOf(place.target)
  if (systems.length === 0 || systems.includes(own))
    return `its plugin has no build for ${place.displayName}'s system (${place.target}).`
  return `it runs only on ${systems.join(" and ")}, and ${place.displayName} runs ${own}.`
}

export function placeHostRefusal(
  hosted: Pick<PlaceHostedTools, "targets" | "needs">,
  place: Pick<PlaceDeclaration, "target" | "cannot" | "displayName"> | null,
) {
  if (place === null) return undefined
  const cannot = placeCannot(place, hosted.needs)
  if (cannot !== undefined) return cannot.sentence
  return hosted.targets.includes(place.target)
    ? undefined
    : noBuildSentence(hosted.targets, place)
}

export function placeRunsNothing(
  declaration: Pick<PlaceDeclaration, "cannot"> | null,
) {
  return (
    placeCannot(declaration, ["commands"]) !== undefined &&
    placeCannot(declaration, ["tools"]) !== undefined
  )
}

export const SPACE_HAS_NO_PLACE_LINE =
  "This Space has no place, so your commands are refused and nothing runs; you can still read, write and merge files with task_files."

function notOpenRefusal(input: {
  readonly placeId: PlaceId
  readonly hostName: string | undefined
}): PlaceCheckRefusal {
  return refusal(
    "place_not_open_to_author",
    input.placeId,
    `The ${input.placeId} place${input.hostName === undefined ? "" : ` on ${input.hostName}`} runs only the work of the person it belongs to. Attach a computer of your own to this Space, or ask that person to let people in this Space run work there.`,
  )
}

function runsUnattached(
  candidate: OfferedPlace,
  needs: ReadonlyArray<PlaceFeature>,
  thisComputer: string,
  prewarm: boolean | undefined,
) {
  return (
    candidate.unbound ||
    (needs.includes("program") &&
      (candidate.host.computerId === thisComputer || prewarm === true) &&
      candidate.confinement === "kernel_confined")
  )
}

export function checkPlaceChoice(input: {
  readonly places: SpacePlaces | null
  readonly product: ProductPlaceRules
  readonly placeId: PlaceId
  readonly host?: ComputerIdentityRef | undefined
  readonly declaration?: OfferedPlace | null
  readonly author: OwnerPrincipalRef | null
  readonly authorIsMember?: boolean
  readonly isolatedOnly?: boolean | undefined
  readonly needs?: ReadonlyArray<PlaceFeature> | undefined
  readonly thisComputer: string
  readonly whoMayRun?: PlaceWhoMayRun | undefined
  readonly mayHost?: ((computerId: string) => boolean) | undefined
  readonly managedPlaceDenial?:
    | ((placeId: string) => string | undefined)
    | undefined
  readonly prewarm?: boolean | undefined
}): PlaceCheckRefusal | null {
  const placeId = input.placeId
  const denied = input.managedPlaceDenial?.(placeId)
  if (denied !== undefined)
    return refusal("place_not_allowed_by_policy", placeId, denied)
  if (!productAllowsPlace(input.product, placeId))
    return refusal(
      "place_not_allowed_by_product",
      placeId,
      `This product does not allow the ${placeId} place.`,
    )
  const declaration = input.declaration ?? null
  const attachment =
    input.places?.attached.find(
      (candidate) =>
        candidate.placeId === placeId &&
        (input.host === undefined ||
          candidate.computer.computerId === input.host.computerId),
    ) ??
    (declaration !== null &&
    runsUnattached(
      declaration,
      input.needs ?? [],
      input.thisComputer,
      input.prewarm,
    )
      ? null
      : undefined)
  const computer =
    attachment?.computer.computerId ??
    input.host?.computerId ??
    declaration?.host.computerId
  if (
    computer !== undefined &&
    declaration?.unbound !== true &&
    input.mayHost?.(computer) === false
  )
    return refusal(
      "place_not_on_collective_computer",
      placeId,
      `This Space's work runs only on the computers its collective owns, and the ${placeId} place${declaration?.hostName === undefined ? "" : ` on ${declaration.hostName}`} is not on one of them. It starts once one of them offers it.`,
    )
  if (attachment === undefined)
    return refusal(
      "place_not_attached",
      placeId,
      `The ${placeId} place is not attached to this Space.`,
    )
  const attachedBy = attachment?.ownedBy ?? null
  const owner = declaration?.owner ?? attachedBy
  const asOwner =
    declaration === null ? attachedBy !== null : runsAsItsOwner(declaration)
  if (
    asOwner &&
    declaration?.unbound !== true &&
    (owner === null ||
      attachedBy === null ||
      !ownerPrincipalRefsEqual(attachedBy, owner))
  )
    return refusal(
      "place_not_attached_by_its_owner",
      placeId,
      `The ${placeId} place runs as the person it belongs to, and only that person can attach it.`,
    )
  if (asOwner && input.isolatedOnly === true)
    return refusal(
      "isolated_place_required",
      placeId,
      `A Task without a workspace runs isolated, and the ${placeId} place runs as the person it belongs to.`,
    )
  if (
    input.whoMayRun !== undefined &&
    computer !== undefined &&
    !placeRunsNothing(declaration) &&
    !acceptsWorkOf({
      owner,
      author: input.author,
      whoMayRun: input.whoMayRun({ placeId, computer }),
      authorIsMember: input.authorIsMember === true,
    })
  )
    return declaration === null && owner === null
      ? refusal(
          "place_not_offered_yet",
          placeId,
          `The ${placeId} place is attached to this Space, and the computer it runs on has not offered it yet. The Task starts once it does.`,
        )
      : notOpenRefusal({ placeId, hostName: declaration?.hostName })
  const limit = placeCannot(declaration, input.needs ?? [])
  if (limit !== undefined)
    return refusal("place_cannot_run", placeId, limit.sentence)
  return null
}

function namesOf(places: ReadonlyArray<OfferedPlace>) {
  return [
    ...new Set(
      places.map((place) =>
        place.unbound
          ? place.displayName
          : `${place.displayName} on ${place.hostName}`,
      ),
    ),
  ]
    .sort()
    .join(" or ")
}

export function nothingCanRun(input: {
  readonly needs: ReadonlyArray<PlaceFeature>
  readonly refusals: ReadonlyArray<PlaceCheckRefusal>
  readonly offered: OfferedPlaces
  readonly places: SpacePlaces | null
  readonly author: OwnerPrincipalRef | null
  readonly authorIsMember?: boolean
  readonly isolatedOnly?: boolean | undefined
  readonly thisComputer: string
  readonly whoMayRun?: PlaceWhoMayRun | undefined
}): PlaceCheckRefusal {
  const need = input.needs.at(-1) ?? "program"
  const said = [
    ...new Set(
      input.refusals
        .filter((refused) => refused.reason === "place_cannot_run")
        .map((refused) => refused.message),
    ),
  ]
  const capable = [...input.offered.values()].filter(
    (candidate) =>
      placeCannot(candidate, input.needs) === undefined &&
      (!runsAsItsOwner(candidate) ||
        (input.isolatedOnly !== true &&
          candidate.owner !== null &&
          input.author !== null &&
          ownerPrincipalRefsEqual(candidate.owner, input.author))) &&
      (input.whoMayRun === undefined ||
        placeRunsNothing(candidate) ||
        acceptsWorkOf({
          owner: candidate.owner,
          author: input.author,
          whoMayRun: input.whoMayRun({
            placeId: candidate.placeId,
            computer: candidate.host.computerId,
          }),
          authorIsMember: input.authorIsMember === true,
        })),
  )
  const bound = (candidate: OfferedPlace) =>
    runsUnattached(candidate, input.needs, input.thisComputer, false) ||
    (input.places?.attached.some(
      (attached) =>
        attached.placeId === candidate.placeId &&
        attached.computer.computerId === candidate.host.computerId,
    ) ??
      false)
  const listable = capable.filter(bound)
  const attachable = capable.filter((candidate) => !bound(candidate))
  const addedBy =
    listable.length > 0
      ? ` ${namesOf(listable)} can; add it to this Task's list.`
      : attachable.length > 0
        ? ` ${namesOf(attachable)} can; attach it to this Space.`
        : ""
  const first = input.refusals[0]
  const why =
    said.length > 0
      ? ` ${said.join(" ")}`
      : first === undefined
        ? ""
        : ` ${first.message}`
  return refusal(
    "nothing_can_run",
    null,
    `Nothing in this list can run ${featureWords[need]}.${why}${addedBy}`,
  )
}

type TaskPlaceChoiceDraft = {
  -readonly [Key in keyof TaskPlaceChoice]: TaskPlaceChoice[Key]
}

function choiceOf(input: {
  readonly entries: ReadonlyArray<TaskPlaceEntry>
  readonly source: TaskPlaceChoice["source"]
}): TaskPlaceChoice {
  const [head, ...fallbacks] = input.entries
  const choice: TaskPlaceChoiceDraft = {
    placeId: head!.placeId,
    source: input.source,
  }
  if (head!.host !== undefined) choice.host = head!.host
  if (fallbacks.length > 0) choice.fallbacks = fallbacks
  return choice
}

export function taskPlaceEntries(
  choice: TaskPlaceChoice,
): ReadonlyArray<TaskPlaceEntry> {
  return [
    choice.host === undefined
      ? { placeId: choice.placeId }
      : { placeId: choice.placeId, host: choice.host },
    ...(choice.fallbacks ?? []),
  ]
}

export function taskPlacePin(input: {
  readonly choice: TaskPlaceChoice | undefined
  readonly withoutWorkspace?: boolean | undefined
  readonly parentWorkspace?: string | undefined
}): TaskPlacePin | undefined {
  const pin: TaskPlacePinDraft = {}
  if (input.choice?.source === "chosen")
    pin.list = taskPlaceEntries(input.choice)
  if (input.withoutWorkspace === true) pin.withoutWorkspace = true
  if (input.parentWorkspace !== undefined)
    pin.parentWorkspace = input.parentWorkspace
  return Object.keys(pin).length === 0 ? undefined : pin
}

export const TASK_ALWAYS_ON_KEY = "alwaysOn"

export function taskAlwaysOn(task: Pick<TaskRecord, "metadata">): boolean {
  return task.metadata?.[TASK_ALWAYS_ON_KEY] === true
}

export function alwaysOnTaskMetadata(metadata: TaskRecord["metadata"]) {
  return {
    ...metadata,
    [TASK_ALWAYS_ON_KEY]: true,
  } satisfies TaskRecord["metadata"]
}

export function chosenPlaceChoice(
  pin: TaskPlacePin | undefined,
): TaskPlaceChoice | undefined {
  return pin?.list === undefined
    ? undefined
    : choiceOf({ entries: pin.list, source: "chosen" })
}

export function inheritedTaskEnvironment(
  pin: TaskPlacePin | undefined,
): TaskPlacePin | undefined {
  return pin?.list === undefined ? undefined : { list: pin.list }
}

type TaskPlacePinDraft = {
  -readonly [Key in keyof TaskPlacePin]: TaskPlacePin[Key]
}

export function attemptPlaceChoice(
  choice: TaskPlaceChoice,
  entry: TaskPlaceEntry,
): TaskPlaceChoice {
  return choiceOf({ entries: [entry], source: choice.source })
}

export function pinTaskPlace(input: {
  readonly places: SpacePlaces | null
  readonly product: ProductPlaceRules
  readonly requested: ReadonlyArray<TaskPlaceEntry> | undefined
  readonly offered: OfferedPlaces
  readonly executor: "agent" | "program"
  readonly author: OwnerPrincipalRef | null
  readonly authorIsMember?: boolean
  readonly isolatedOnly?: boolean | undefined
  readonly listChosen?: boolean | undefined
  readonly declaredByPlugin?: boolean | undefined
  readonly prewarm?: boolean | undefined
  readonly thisComputer: string
  readonly mayHost?: ((computerId: string) => boolean) | undefined
  readonly managedPlaceDenial?:
    | ((placeId: string) => string | undefined)
    | undefined
}):
  | { readonly kind: "pinned"; readonly choice: TaskPlaceChoice }
  | { readonly kind: "refused"; readonly refusal: PlaceCheckRefusal } {
  const needs = [executorFeature(input.executor)]
  const refusalFor = (entry: TaskPlaceEntry) =>
    checkPlaceChoice({
      places: input.places,
      product: input.product,
      placeId: entry.placeId,
      host: entry.host,
      declaration: offeredFor(input.offered, entry),
      author: input.author,
      authorIsMember: input.authorIsMember,
      isolatedOnly: input.isolatedOnly,
      needs,
      thisComputer: input.thisComputer,
      mayHost: input.mayHost,
      managedPlaceDenial: input.managedPlaceDenial,
      prewarm: input.prewarm,
    })
  const refusedAll = (refusals: ReadonlyArray<PlaceCheckRefusal>) =>
    refusals.length === 1 && refusals[0]!.reason !== "place_cannot_run"
      ? refusals[0]!
      : nothingCanRun({
          needs,
          refusals,
          offered: input.offered,
          places: input.places,
          author: input.author,
          authorIsMember: input.authorIsMember,
          isolatedOnly: input.isolatedOnly,
          thisComputer: input.thisComputer,
        })
  const requested = input.requested
  if (requested !== undefined && requested.length > 0) {
    const refusals = requested.flatMap((entry) => {
      const refused = refusalFor(entry)
      return refused === null ? [] : [refused]
    })
    if (refusals.length === requested.length)
      return { kind: "refused", refusal: refusedAll(refusals) }
    if (refusals[0] !== undefined)
      return { kind: "refused", refusal: refusals[0] }
    return {
      kind: "pinned",
      choice: choiceOf({ entries: requested, source: "chosen" }),
    }
  }
  const unattached =
    input.executor === "program" &&
    (input.declaredByPlugin === true || input.listChosen !== true)
      ? [...input.offered.values()]
          .filter(
            (candidate) =>
              runsUnattached(candidate, needs, input.thisComputer, false) &&
              placeCannot(candidate, needs) === undefined,
          )
          .sort((left, right) => Number(right.unbound) - Number(left.unbound))
          .map((candidate) =>
            candidate.unbound
              ? { placeId: candidate.placeId }
              : {
                  placeId: candidate.placeId,
                  host: candidate.host,
                },
          )
      : []
  const listed =
    input.executor === "agent"
      ? (input.places?.agents ?? [])
      : (input.places?.programs ?? [])
  if (
    listed.length === 0 &&
    (unattached.length === 0 || input.listChosen === true)
  )
    return {
      kind: "refused",
      refusal: refusal(
        "no_place_attached",
        null,
        "This Space attaches no place for Tasks to run in.",
      ),
    }
  const candidates = [
    ...new Map(
      [...unattached, ...listed].map((entry: TaskPlaceEntry) => [
        placeKey(entry.placeId, entry.host?.computerId),
        entry,
      ]),
    ).values(),
  ]
  const refusals: Array<PlaceCheckRefusal> = []
  const kept = candidates.filter((entry) => {
    const refused = refusalFor(entry)
    if (refused !== null) refusals.push(refused)
    return refused === null
  })
  if (kept.length === 0)
    return { kind: "refused", refusal: refusedAll(refusals) }
  return {
    kind: "pinned",
    choice: choiceOf({ entries: kept, source: "default" }),
  }
}

function words(text: string) {
  return text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length > 0)
}

export function resolveComputer(input: {
  readonly name: string
  readonly computers: ReadonlyArray<ComputerCandidate>
}):
  | { readonly kind: "found"; readonly computer: ComputerCandidate }
  | {
      readonly kind: "ambiguous" | "unknown"
      readonly candidates: ReadonlyArray<ComputerCandidate>
    } {
  const query = input.name.trim()
  const byId = input.computers.find((computer) => computer.computerId === query)
  if (byId !== undefined) return { kind: "found", computer: byId }
  const lowered = query.toLowerCase()
  const exact = input.computers.filter(
    (computer) => computer.name.trim().toLowerCase() === lowered,
  )
  if (exact.length === 1) return { kind: "found", computer: exact[0]! }
  if (exact.length > 1) return { kind: "ambiguous", candidates: exact }
  const labeled = input.computers.filter(
    (computer) =>
      computerLabel(computer.computerId, input.computers).toLowerCase() ===
        lowered || labelWithId(computer, lowered),
  )
  if (labeled.length === 1) return { kind: "found", computer: labeled[0]! }
  const asked = words(query)
  const loose =
    asked.length === 0
      ? []
      : input.computers.filter((computer) => {
          const named = words(computer.name)
          return asked.every((word) =>
            named.some((candidate) => candidate.startsWith(word)),
          )
        })
  if (loose.length === 1) return { kind: "found", computer: loose[0]! }
  if (loose.length > 1) return { kind: "ambiguous", candidates: loose }
  return { kind: "unknown", candidates: input.computers }
}

export type PlaceAt = {
  readonly placeId: string
  readonly computerId: string
}

const COMPUTER_LABEL_ID_LENGTH = 4

function tidiedComputerName(name: string) {
  return name
    .trim()
    .replace(/['\u2019]/gu, "")
    .replace(/[^\p{L}\p{N}._-]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
}

function plainComputerId(computerId: string) {
  return computerId.slice(computerId.lastIndexOf("_") + 1)
}

function labelWithId(computer: ComputerCandidate, lowered: string) {
  const label = `${tidiedComputerName(computer.name).toLowerCase()}-`
  const id = lowered.slice(label.length)
  return (
    lowered.startsWith(label) &&
    id.length >= COMPUTER_LABEL_ID_LENGTH &&
    plainComputerId(computer.computerId).toLowerCase().startsWith(id)
  )
}

export function computerLabel(
  computerId: string,
  computers: ReadonlyArray<ComputerCandidate>,
) {
  const computer = computers.find(
    (candidate) => candidate.computerId === computerId,
  )
  const label = computer === undefined ? "" : tidiedComputerName(computer.name)
  if (label.length === 0) return computerId
  const others = computers.filter(
    (candidate) =>
      candidate.computerId !== computerId &&
      tidiedComputerName(candidate.name).toLowerCase() === label.toLowerCase(),
  )
  if (others.length === 0) return label
  const own = plainComputerId(computerId)
  let length = COMPUTER_LABEL_ID_LENGTH
  while (
    length < own.length &&
    others.some((other) =>
      plainComputerId(other.computerId).startsWith(own.slice(0, length)),
    )
  )
    length += 1
  return `${label}-${own.slice(0, length)}`
}

export function placeNameOf(input: {
  readonly place: PlaceAt
  readonly places: ReadonlyArray<PlaceAt>
  readonly computers: ReadonlyArray<ComputerCandidate>
}) {
  const { placeId, computerId } = input.place
  return input.places.some(
    (other) => other.placeId === placeId && other.computerId !== computerId,
  )
    ? `${placeId}@${computerLabel(computerId, input.computers)}`
    : placeId
}

function plainlySpelled(name: string) {
  return name.replace(/[^A-Za-z0-9_-]/gu, "-").slice(0, 64)
}

type PlaceNameQuery = {
  readonly named: string
  readonly places: ReadonlyArray<PlaceAt>
  readonly computers: ReadonlyArray<ComputerCandidate>
}

export type ResolvedPlaceName =
  | {
      readonly kind: "found"
      readonly place: PlaceAt
      readonly vm?: string | undefined
    }
  | {
      readonly kind: "shared"
      readonly places: ReadonlyArray<PlaceAt>
      readonly names: ReadonlyArray<string>
    }
  | {
      readonly kind: "computer_ambiguous" | "computer_unknown"
      readonly asked: string
      readonly placeId: string
      readonly candidates: ReadonlyArray<ComputerCandidate>
      readonly names: ReadonlyArray<string>
    }
  | { readonly kind: "unknown"; readonly names: ReadonlyArray<string> }

export function resolvePlaceName(input: PlaceNameQuery): ResolvedPlaceName {
  const { place: named, vm } = parsePlaceName(input.named)
  const resolved = resolveOwnPlaceName({ ...input, named })
  return vm === undefined || resolved.kind !== "found"
    ? resolved
    : { ...resolved, vm }
}

function resolveOwnPlaceName(input: PlaceNameQuery): ResolvedPlaceName {
  const { computers } = input
  const named = input.named.trim()
  const places = [
    ...new Map(
      input.places.map((place) => [
        placeKey(place.placeId, place.computerId),
        place,
      ]),
    ).values(),
  ]
  const nameOf = (place: PlaceAt) => placeNameOf({ place, places, computers })
  const same = places.filter(
    (place) => nameOf(place).toLowerCase() === named.toLowerCase(),
  )
  if (same.length === 1) return { kind: "found", place: same[0]! }
  const at = named.lastIndexOf("@")
  if (at > 0) {
    const asked = named.slice(at + 1)
    const placeId = named.slice(0, at)
    const resolved = resolveComputer({ name: asked, computers })
    if (resolved.kind === "found")
      return {
        kind: "found",
        place: { placeId, computerId: resolved.computer.computerId },
      }
    return places.some((place) => placeKey(placeId, place.computerId) === named)
      ? { kind: "found", place: { placeId, computerId: asked } }
      : {
          kind:
            resolved.kind === "ambiguous"
              ? "computer_ambiguous"
              : "computer_unknown",
          asked,
          placeId,
          candidates: resolved.candidates,
          names: places.map(nameOf),
        }
  }
  const bare = places.filter((place) => place.placeId === named)
  if (bare.length === 1) return { kind: "found", place: bare[0]! }
  if (bare.length > 1)
    return { kind: "shared", places: bare, names: bare.map(nameOf) }
  const spelled = places.filter((place) =>
    [nameOf(place), placeKey(place.placeId, place.computerId)].some(
      (name) => plainlySpelled(name) === named,
    ),
  )
  return spelled.length === 1
    ? { kind: "found", place: spelled[0]! }
    : { kind: "unknown", names: places.map(nameOf) }
}

export function sharedPlaceRefusal(
  named: string,
  names: ReadonlyArray<string>,
) {
  return `${named} is the name of more than one of this Task's places: name one of ${names.join(", ")}.`
}

export function unknownPlaceRefusal(
  named: string,
  names: ReadonlyArray<string>,
) {
  return `${named} is not one of this Task's places${names.length === 0 ? "" : `: name one of ${names.join(", ")}`}.`
}

export function computerRefusal(input: {
  readonly name: string
  readonly placeId: PlaceId | null
  readonly resolved: {
    readonly kind: "ambiguous" | "unknown"
    readonly candidates: ReadonlyArray<ComputerCandidate>
  }
}): PlaceCheckRefusal {
  const named = input.resolved.candidates
    .map((computer) => `${computer.name} (${computer.computerId})`)
    .join(", ")
  return input.resolved.kind === "ambiguous"
    ? refusal(
        "computer_ambiguous",
        input.placeId,
        `"${input.name}" could be any of ${named}; ask the person which computer they meant.`,
        input.resolved.candidates,
      )
    : refusal(
        "computer_unknown",
        input.placeId,
        input.resolved.candidates.length === 0
          ? `No computer is called "${input.name}".`
          : `No computer is called "${input.name}"; the computers are ${named}.`,
        input.resolved.candidates,
      )
}

export function resolvePlaceBinding(input: {
  readonly placeId: PlaceId
  readonly computer?: string | undefined
  readonly computerIds: ReadonlyArray<string>
  readonly computers: ReadonlyArray<ComputerCandidate>
  readonly localComputerId: string | null
}):
  | { readonly kind: "bound"; readonly computer: ComputerIdentityRef }
  | { readonly kind: "refused"; readonly refusal: PlaceCheckRefusal } {
  const placeId = input.placeId
  const nameOf = (computerId: string) =>
    input.computers.find((computer) => computer.computerId === computerId) ?? {
      computerId,
      name: computerId,
    }
  if (input.computer !== undefined) {
    const resolved = resolveComputer({
      name: input.computer,
      computers: input.computers,
    })
    if (resolved.kind !== "found")
      return {
        kind: "refused",
        refusal: computerRefusal({
          name: input.computer,
          placeId,
          resolved,
        }),
      }
    return input.computerIds.includes(resolved.computer.computerId)
      ? {
          kind: "bound",
          computer: { computerId: resolved.computer.computerId },
        }
      : {
          kind: "refused",
          refusal: refusal(
            "place_not_offered",
            placeId,
            `${resolved.computer.name} does not offer the ${placeId} place.`,
          ),
        }
  }
  const offering = [...new Set(input.computerIds)]
  const chosen =
    offering.find((computerId) => computerId === input.localComputerId) ??
    (offering.length === 1 ? offering[0] : undefined)
  if (chosen !== undefined)
    return { kind: "bound", computer: { computerId: chosen } }
  if (offering.length === 0)
    return {
      kind: "refused",
      refusal: refusal(
        "place_not_offered",
        placeId,
        `No computer offers the ${placeId} place.`,
      ),
    }
  return {
    kind: "refused",
    refusal: computerRefusal({
      name: placeId,
      placeId,
      resolved: { kind: "ambiguous", candidates: offering.map(nameOf) },
    }),
  }
}

export function resolveRequestedEntries(input: {
  readonly requested: ReadonlyArray<{
    readonly placeId: PlaceId
    readonly computer?: string | undefined
  }>
  readonly computers: ReadonlyArray<ComputerCandidate>
}):
  | {
      readonly kind: "resolved"
      readonly entries: ReadonlyArray<TaskPlaceEntry>
    }
  | { readonly kind: "refused"; readonly refusal: PlaceCheckRefusal } {
  const entries: Array<TaskPlaceEntry> = []
  for (const request of input.requested) {
    const placeId = request.placeId
    if (request.computer === undefined) {
      entries.push({ placeId })
      continue
    }
    const resolved = resolveComputer({
      name: request.computer,
      computers: input.computers,
    })
    if (resolved.kind !== "found")
      return {
        kind: "refused",
        refusal: computerRefusal({
          name: request.computer,
          placeId,
          resolved,
        }),
      }
    entries.push({
      placeId,
      host: { computerId: resolved.computer.computerId },
    })
  }
  return { kind: "resolved", entries }
}

export function entryOnHolder(
  offered: OfferedPlaces,
  entry: TaskPlaceEntry,
  holder: string,
): TaskPlaceEntry {
  return entry.host !== undefined || offeredFor(offered, entry) !== null
    ? entry
    : { placeId: entry.placeId, host: { computerId: holder } }
}
