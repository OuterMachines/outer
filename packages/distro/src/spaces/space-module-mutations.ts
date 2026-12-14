import { placeKey, placeFolderModeRefusal } from "@outer/gate/contracts/place"
import type {
  GatewayRecord,
  GatewayUnknownValue,
} from "@outer/gate/contracts/common"
import {
  type SpaceModuleMutation,
  SpaceModuleMutationSchema,
} from "@outer/gate"
import type { ContextIdentityOwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import type {
  ComputerCandidate,
  PlaceCheckRefusal,
} from "@outer/gate/contracts/place"
import {
  placeCannot,
  type OfferedPlaces,
  offeredFor,
  productAllowsPlace,
  type ProductPlaceRules,
  resolvePlaceBinding,
  runsAsItsOwner,
} from "@outer/gate/contracts/space-places"
import {
  encodeSpaceRules,
  type SpaceRules,
  type SpaceRulesPlace,
  type SpaceRulesPlaceRef,
  type SpaceRulesPlaces,
  type SpaceRulesIntent,
} from "@outer/gate/contracts/space-rules"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Schema, type Types } from "effect"

type SpacePlaceAttachmentAuthority = {
  readonly actor: ContextIdentityOwnerPrincipalRef | null
  readonly declarations: OfferedPlaces
  readonly product: ProductPlaceRules
  readonly computers: ReadonlyArray<ComputerCandidate>
  readonly localComputerId: string | null
  readonly at: string
}

type ApplySpaceRulesMutationsInput = {
  readonly rules: SpaceRules
  readonly mutations: ReadonlyArray<SpaceModuleMutation>
  readonly places?: SpacePlaceAttachmentAuthority
}

type SpaceRulesMutationDiagnostic = {
  readonly severity: "error" | "warning" | "info"
  readonly code: string
  readonly message: string
}

type SpaceRulesMutationResult = {
  readonly rules: SpaceRules
  readonly changed: boolean
  readonly diagnostics: ReadonlyArray<SpaceRulesMutationDiagnostic>
}

type MutableRules = {
  readonly base: SpaceRules
  intents: ReadonlyArray<SpaceRulesIntent>
  policies: SpaceRules["policies"]
  retention: SpaceRules["retention"]
  runtime: SpaceRules["runtime"]
  places: SpaceRules["places"]
  folderPrewarm: SpaceRules["folderPrewarm"]
  folderPrewarmPlaces: SpaceRules["folderPrewarmPlaces"]
  folderInstructions: SpaceRules["folderInstructions"]
  idleCompaction: SpaceRules["idleCompaction"]
}

const decodeMutations = Schema.decodeUnknownSync(
  Schema.Array(SpaceModuleMutationSchema),
)

function setRuntimeField(
  runtime: GatewayRecord,
  key: string,
  value: GatewayUnknownValue,
  options?: {
    readonly preserveNull?: boolean
  },
) {
  if (value === undefined || (value === null && !options?.preserveNull)) {
    delete runtime[key]
  } else {
    runtime[key] = value
  }
}

function updateRuntime(input: {
  readonly runtime: SpaceRules["runtime"] | undefined
  readonly key: string
  readonly value: GatewayUnknownValue
  readonly preserveNull?: boolean
}) {
  const runtime = { ...input.runtime }
  setRuntimeField(runtime, input.key, input.value, {
    preserveNull: input.preserveNull,
  })
  return runtime
}

function normalizedPolicy(input: {
  readonly enabled?: ReadonlyArray<string>
  readonly disabled?: ReadonlyArray<string>
}) {
  const enabled = [...new Set(input.enabled ?? [])]
  const disabled = [...new Set(input.disabled ?? [])].filter(
    (value) => !enabled.includes(value),
  )
  const policy: NonNullable<SpaceRules["policies"]["skills"]> = {}
  if (enabled.length > 0) Object.assign(policy, { enabled })
  if (disabled.length > 0) Object.assign(policy, { disabled })
  return policy
}

function mutatePolicy(input: {
  readonly current: SpaceRules["policies"]["skills"]
  readonly mutation: SpaceModuleMutation
}) {
  if (input.mutation.type === "skill.policy.replace") {
    return normalizedPolicy(input.mutation.policy)
  }
  const id =
    input.mutation.type === "skill.policy.set" ||
    input.mutation.type === "skill.policy.clear"
      ? input.mutation.skillId
      : null
  if (!id) return normalizedPolicy(input.current ?? {})
  const enabled = new Set(input.current?.enabled ?? [])
  const disabled = new Set(input.current?.disabled ?? [])
  if (input.mutation.type === "skill.policy.clear") {
    enabled.delete(id)
    disabled.delete(id)
  } else if (input.mutation.type === "skill.policy.set") {
    if (input.mutation.enabled) {
      enabled.add(id)
      disabled.delete(id)
    } else {
      disabled.add(id)
      enabled.delete(id)
    }
  }
  return normalizedPolicy({
    enabled: [...enabled],
    disabled: [...disabled],
  })
}

function workflowIntentFromMutation(
  mutation: Extract<
    SpaceModuleMutation,
    { readonly type: "workflow.intent.set" }
  >,
): SpaceRulesIntent {
  const target = { kind: "workflow" as const, workflowId: mutation.workflowId }
  if (mutation.inputTemplate)
    Object.assign(target, { inputTemplate: mutation.inputTemplate })
  const intent: SpaceRulesIntent = {
    name: mutation.intentName,
    effects: "mutating",
    consequence: "consequential",
    inputSchema: { type: "object", additionalProperties: true },
    target,
    metadata: { source: "workflow.intent.set" },
  }
  if (mutation.displayName)
    Object.assign(intent, { displayName: mutation.displayName })
  if (mutation.description)
    Object.assign(intent, { description: mutation.description })
  return intent
}

function upsertIntent(input: {
  readonly intents: ReadonlyArray<SpaceRulesIntent>
  readonly intent: SpaceRulesIntent
}) {
  const index = input.intents.findIndex(
    ({ name }) => name === input.intent.name,
  )
  return index < 0
    ? [...input.intents, input.intent]
    : input.intents.map((intent, candidateIndex) =>
        candidateIndex === index ? input.intent : intent,
      )
}

function joinedPlaceNamed(
  authority: SpacePlaceAttachmentAuthority,
  placeIds: ReadonlyArray<string>,
) {
  for (const declaration of authority.declarations.values())
    if (
      declaration.joined !== undefined &&
      placeIds.includes(declaration.placeId)
    )
      return declaration
  return undefined
}

function applyPlaceMutation(input: {
  readonly state: MutableRules
  readonly mutation: Extract<
    SpaceModuleMutation,
    {
      readonly type:
        | "runtime.places.attach"
        | "runtime.places.detach"
        | "runtime.places.order.set"
    }
  >
  readonly authority: SpacePlaceAttachmentAuthority | undefined
  readonly diagnostics: Array<SpaceRulesMutationDiagnostic>
}) {
  const authority = input.authority
  const refuse = (code: string, message: string) => {
    input.diagnostics.push({
      severity: "error",
      code: `space_module.place_${code}`,
      message,
    })
  }
  if (authority === undefined)
    return refuse(
      "authority_unavailable",
      "Binding a place requires the known places.",
    )
  const current = input.state.places
  const attached = current?.attached ?? []
  const joined = joinedPlaceNamed(
    authority,
    input.mutation.type === "runtime.places.order.set"
      ? [
          ...(input.mutation.agents ?? []),
          ...(input.mutation.programs ?? []),
        ].map((entry) => entry.placeId)
      : input.mutation.type === "runtime.places.attach"
        ? [input.mutation.placeId]
        : [],
  )
  if (joined !== undefined)
    return refuse(
      "joined_named_only",
      `${joined.displayName} joined Outer with a token, so a Task runs there only when it names it; it is never attached to a Space or one of its default places.`,
    )
  if (input.mutation.type === "runtime.places.order.set") {
    const ordered = orderPlaceEntries({
      mutation: input.mutation,
      attached,
      current,
      authority,
    })
    if (ordered.kind === "refused")
      return refuse(
        ordered.refusal.reason.replace(/^place_/, ""),
        ordered.refusal.message,
      )
    const next: SpaceRulesPlacesDraft = { attached }
    const agents = ordered.lists.agents ?? current?.agents
    const programs = ordered.lists.programs ?? current?.programs
    if (agents !== undefined) next.agents = agents
    if (programs !== undefined) next.programs = programs
    input.state.places = next
    return
  }
  const placeId = input.mutation.placeId
  const bound = bindPlaceMutation({
    mutation: input.mutation,
    attached,
    authority,
  })
  if (bound.kind === "refused")
    return refuse(
      bound.refusal.reason.replace(/^place_/, ""),
      bound.refusal.message,
    )
  const computer = bound.computer.computerId
  const key = placeKey(placeId, computer)
  const declaration = authority.declarations.get(placeKey(placeId, computer))
  if (declaration !== undefined && runsAsItsOwner(declaration))
    return refuse(
      "own_is_personal",
      `The ${placeId} place runs as the person it belongs to; that person binds it with their own entry, never through the Space's rules.`,
    )
  const others = attached.filter(
    (candidate) => placeKey(candidate.placeId, candidate.computer) !== key,
  )
  if (input.mutation.type === "runtime.places.attach") {
    if (!productAllowsPlace(authority.product, placeId))
      return refuse(
        "not_allowed_by_product",
        `This product does not allow the ${placeId} place.`,
      )
    const folders = input.mutation.folders
    const stored = attached.find(
      (candidate) => placeKey(candidate.placeId, candidate.computer) === key,
    )?.folders
    const foldersRefused =
      folders === undefined || folders === stored || declaration === undefined
        ? undefined
        : placeFolderModeRefusal({
            placeId,
            folders: declaration.folders,
            mode: folders,
          })
    if (foldersRefused !== undefined)
      return refuse("folders_not_offered", foldersRefused)
    const jobGpu = input.mutation.jobGpu
    const currentGpu = attached.find(
      (item) => placeKey(item.placeId, item.computer) === key,
    )?.jobGpu
    if (
      jobGpu &&
      currentGpu !== jobGpu &&
      (authority.actor === null ||
        declaration?.owner?.contextIdentityId !==
          authority.actor.contextIdentityId ||
        declaration.confinement === "unconfined" ||
        !declaration.jobGpus?.some((gpu) => gpu.device === jobGpu))
    )
      return refuse(
        "gpu_not_offered",
        "Choose a GPU offered by your own isolated Place for independent commands.",
      )
    const attachment: SpaceRulesPlaceDraft = { placeId, computer }
    if (jobGpu !== undefined) attachment.jobGpu = jobGpu
    if (folders !== undefined) attachment.folders = folders
    if (input.mutation.network !== undefined)
      attachment.network = input.mutation.network
    if (input.mutation.vmSize !== undefined)
      attachment.vmSize = input.mutation.vmSize
    if (input.mutation.vmDiskBytes !== undefined)
      attachment.vmDiskBytes = input.mutation.vmDiskBytes
    if (input.mutation.vmCount !== undefined)
      attachment.vmCount = input.mutation.vmCount
    if (input.mutation.setupScript !== undefined)
      attachment.setupScript = input.mutation.setupScript
    if (
      input.mutation.toolServersOff !== undefined &&
      input.mutation.toolServersOff.length > 0
    )
      attachment.toolServersOff = input.mutation.toolServersOff
    input.state.places = {
      ...current,
      attached: [...others, attachment].sort((left, right) =>
        placeKey(left.placeId, left.computer) <
        placeKey(right.placeId, right.computer)
          ? -1
          : 1,
      ),
    }
    return
  }
  const keep = (list: ReadonlyArray<SpaceRulesPlaceRef> | undefined) =>
    list?.filter((entry) => placeKey(entry.placeId, entry.computer) !== key)
  const agents = keep(current?.agents)
  const programs = keep(current?.programs)
  const next: SpaceRulesPlacesDraft = { attached: others }
  if (agents !== undefined) next.agents = agents
  if (programs !== undefined) next.programs = programs
  input.state.places = next
}

function everyAttachmentOrdered(
  places: SpaceRules["places"],
): SpaceRules["places"] {
  if (places === undefined) return places
  const attached = places.attached
  const withEveryAttachment = (
    list: ReadonlyArray<SpaceRulesPlaceRef> | undefined,
  ) => {
    if (list === undefined) return undefined
    const missing = attached.filter(
      (attachment) =>
        !list.some(
          (entry) =>
            entry.placeId === attachment.placeId &&
            (entry.computer === undefined ||
              entry.computer === attachment.computer),
        ),
    )
    return missing.length === 0
      ? list
      : [
          ...list,
          ...missing.map((attachment) => ({
            placeId: attachment.placeId,
            computer: attachment.computer,
          })),
        ]
  }
  const next: SpaceRulesPlacesDraft = { attached }
  const agents = withEveryAttachment(places.agents)
  const programs = withEveryAttachment(places.programs)
  if (agents !== undefined) next.agents = agents
  if (programs !== undefined) next.programs = programs
  return next
}

type SpaceRulesPlacesDraft = {
  -readonly [Key in keyof SpaceRulesPlaces]: SpaceRulesPlaces[Key]
}

type SpaceRulesPlaceDraft = {
  -readonly [Key in keyof SpaceRulesPlace]: SpaceRulesPlace[Key]
}

type OrderedPlaceLists = Pick<SpaceRulesPlacesDraft, "agents" | "programs">

function offeringComputers(input: {
  readonly placeId: string
  readonly authority: SpacePlaceAttachmentAuthority
  readonly asOwner?: boolean
}) {
  return [...input.authority.declarations.values()]
    .filter(
      (declaration) =>
        declaration.placeId === input.placeId &&
        !declaration.unbound &&
        (input.asOwner === undefined ||
          runsAsItsOwner(declaration) === input.asOwner),
    )
    .map((declaration) => declaration.host.computerId)
}

export function bindPlaceMutation(input: {
  readonly mutation: {
    readonly type: string
    readonly placeId: string
    readonly computer?: string | undefined
  }
  readonly attached: ReadonlyArray<SpaceRulesPlace>
  readonly authority: SpacePlaceAttachmentAuthority
}) {
  const placeId = input.mutation.placeId
  return resolvePlaceBinding({
    placeId,
    computer: input.mutation.computer,
    computerIds:
      input.mutation.type === "runtime.places.attach"
        ? offeringComputers({ placeId, authority: input.authority })
        : [
            ...input.attached
              .filter((candidate) => candidate.placeId === placeId)
              .map((candidate) => candidate.computer),
            ...offeringComputers({
              placeId,
              authority: input.authority,
              asOwner: true,
            }),
          ],
    computers: input.authority.computers,
    localComputerId: input.authority.localComputerId,
  })
}

function withHeadNamedAt(input: {
  readonly refs: ReadonlyArray<SpaceRulesPlaceRef>
  readonly namesComputer: boolean
  readonly before: SpaceRulesPlaceRef | undefined
  readonly at: string
}): ReadonlyArray<SpaceRulesPlaceRef> {
  const [head, ...rest] = input.refs
  if (head?.computer === undefined) return input.refs
  const before = input.before
  const namedAt =
    before?.placeId === head.placeId && before.computer === head.computer
      ? before.namedAt
      : input.namesComputer
        ? input.at
        : undefined
  return namedAt === undefined ? input.refs : [{ ...head, namedAt }, ...rest]
}

function orderPlaceEntries(input: {
  readonly mutation: Extract<
    SpaceModuleMutation,
    { readonly type: "runtime.places.order.set" }
  >
  readonly attached: ReadonlyArray<SpaceRulesPlace>
  readonly current: SpaceRules["places"]
  readonly authority: SpacePlaceAttachmentAuthority
}):
  | {
      readonly kind: "ordered"
      readonly lists: OrderedPlaceLists
    }
  | { readonly kind: "refused"; readonly refusal: PlaceCheckRefusal } {
  const lists: OrderedPlaceLists = {}
  for (const name of ["agents", "programs"] as const) {
    const entries = input.mutation[name]
    if (entries === undefined) continue
    const refs: Array<SpaceRulesPlaceRef> = []
    for (const entry of entries) {
      const unbound = [...input.authority.declarations.values()].some(
        (declaration) =>
          declaration.placeId === entry.placeId && declaration.unbound,
      )
      if (unbound && entry.computer === undefined) {
        refs.push({ placeId: entry.placeId })
        continue
      }
      const bound = bindPlaceMutation({
        mutation: { type: "runtime.places.order.set", ...entry },
        attached: input.attached,
        authority: input.authority,
      })
      if (bound.kind === "refused") return bound
      refs.push({ placeId: entry.placeId, computer: bound.computer.computerId })
    }
    const head = refs[0]
    const headCannot =
      name === "agents" && head !== undefined
        ? placeCannot(
            offeredFor(
              input.authority.declarations,
              head.computer === undefined
                ? { placeId: head.placeId }
                : {
                    placeId: head.placeId,
                    host: { computerId: head.computer },
                  },
            ),
            ["harness"],
          )
        : undefined
    if (head !== undefined && headCannot !== undefined)
      return {
        kind: "refused",
        refusal: {
          reason: "place_cannot_run",
          placeId: head.placeId,
          message: headCannot.sentence,
        },
      }
    if (
      new Set(refs.map((ref) => placeKey(ref.placeId, ref.computer))).size !==
      refs.length
    )
      return {
        kind: "refused",
        refusal: {
          reason: "place_not_attached",
          placeId: null,
          message: `The ${name} list names a place more than once.`,
        },
      }
    lists[name] = withHeadNamedAt({
      refs,
      namesComputer: entries[0]?.computer !== undefined,
      before: input.current?.[name]?.[0],
      at: input.authority.at,
    })
  }
  return { kind: "ordered", lists }
}

function applyMutation(input: {
  readonly state: MutableRules
  readonly mutation: SpaceModuleMutation
  readonly places: SpacePlaceAttachmentAuthority | undefined
  readonly diagnostics: Array<SpaceRulesMutationDiagnostic>
}) {
  switch (input.mutation.type) {
    case "service.upsert":
    case "service.settings.set": {
      const mutation = input.mutation
      input.diagnostics.push({
        severity: "error",
        code: "space_module.service_graph_retired",
        message: `Declaration service mutation "${mutation.serviceId}" is retired. Mutate requirements, bindings, or first-class declaration fields instead.`,
      })
      return
    }
    case "service.remove": {
      input.diagnostics.push({
        severity: "error",
        code: "space_module.service_graph_retired",
        message: `Declaration service mutation "${input.mutation.serviceId}" is retired. Mutate requirements, bindings, or first-class declaration fields instead.`,
      })
      return
    }
    case "workflow.intent.set": {
      input.state.intents = upsertIntent({
        intents: input.state.intents,
        intent: workflowIntentFromMutation(input.mutation),
      })
      return
    }
    case "runtime.model.set": {
      input.state.runtime = updateRuntime({
        runtime: input.state.runtime,
        key: "model",
        value: input.mutation.model,
      })
      return
    }
    case "runtime.modelBindings.set": {
      input.state.runtime = updateRuntime({
        runtime: input.state.runtime,
        key: "modelBindings",
        value: input.mutation.modelBindings,
      })
      return
    }
    case "runtime.processor.set": {
      input.state.runtime = updateRuntime({
        runtime: input.state.runtime,
        key: "processorId",
        value: input.mutation.processorId,
        preserveNull: true,
      })
      return
    }
    case "runtime.processors.set": {
      input.state.runtime = updateRuntime({
        runtime: input.state.runtime,
        key: "processors",
        value: input.mutation.processors,
      })
      return
    }
    case "runtime.workspaceProvider.set": {
      input.state.runtime = updateRuntime({
        runtime: input.state.runtime,
        key: "workspaceProviderId",
        value: input.mutation.workspaceProviderId,
        preserveNull: true,
      })
      return
    }
    case "runtime.places.attach":
    case "runtime.places.detach":
    case "runtime.places.order.set": {
      applyPlaceMutation({
        state: input.state,
        mutation: input.mutation,
        authority: input.places,
        diagnostics: input.diagnostics,
      })
      input.state.places = everyAttachmentOrdered(input.state.places)
      return
    }
    case "folders.prewarm.set": {
      const { folderId, prewarm, placeId, computer } = input.mutation
      if (placeId !== undefined && computer !== undefined) {
        const key = `${folderId}\u0000${placeKey(placeId, computer)}`
        const others = (input.state.folderPrewarmPlaces ?? []).filter(
          (setting) =>
            `${setting.folderId}\u0000${placeKey(setting.placeId, setting.computer)}` !==
            key,
        )
        const settings =
          prewarm === null
            ? others
            : [...others, { folderId, placeId, computer, prewarm }]
        input.state.folderPrewarmPlaces = settings.sort((left, right) => {
          const leftKey = `${left.folderId}\u0000${placeKey(left.placeId, left.computer)}`
          const rightKey = `${right.folderId}\u0000${placeKey(right.placeId, right.computer)}`
          return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0
        })
        return
      }
      const others = (input.state.folderPrewarm ?? []).filter(
        (setting) => setting.folderId !== folderId,
      )
      const settings =
        prewarm === null ? others : [...others, { folderId, prewarm }]
      input.state.folderPrewarm = settings.sort((left, right) =>
        left.folderId < right.folderId ? -1 : 1,
      )
      const otherPlaces = (input.state.folderPrewarmPlaces ?? []).filter(
        (setting) => setting.folderId !== folderId,
      )
      if (
        input.state.folderPrewarmPlaces !== undefined &&
        otherPlaces.length !== input.state.folderPrewarmPlaces.length
      )
        input.state.folderPrewarmPlaces = otherPlaces
      return
    }
    case "folders.instructions.set": {
      const { maxBytes } = input.mutation
      const { maxBytes: _maxBytes, ...others } =
        input.state.folderInstructions ?? {}
      input.state.folderInstructions =
        maxBytes === null ? others : { ...others, maxBytes }
      return
    }
    case "conversations.idle_compaction.set": {
      const { enabled } = input.mutation
      const { enabled: _enabled, ...others } = input.state.idleCompaction ?? {}
      input.state.idleCompaction =
        enabled === null ? others : { ...others, enabled }
      return
    }
    case "runtime.evidenceSearchProvider.set": {
      input.state.runtime = updateRuntime({
        runtime: input.state.runtime,
        key: "evidenceSearchProviderId",
        value: input.mutation.evidenceSearchProviderId,
        preserveNull: true,
      })
      return
    }
    case "callable.admission.replace": {
      input.state.policies = {
        ...input.state.policies,
        callableAdmission: input.mutation.policy,
      }
      return
    }
    case "execution.defaults.set": {
      input.state.policies = {
        ...input.state.policies,
        executionDefaults: input.mutation.defaults,
      }
      return
    }
    case "execution.defaults.clear": {
      const { executionDefaults: _executionDefaults, ...policies } =
        input.state.policies
      input.state.policies = policies
      return
    }
    case "skill.policy.set":
    case "skill.policy.clear":
    case "skill.policy.replace": {
      input.state.policies = {
        ...input.state.policies,
        skills: mutatePolicy({
          current: input.state.policies.skills,
          mutation: input.mutation,
        }),
      }
      return
    }
    case "retention.set": {
      input.state.retention = input.mutation.policy
      return
    }
  }
}

function rulesJson(rules: SpaceRules) {
  return canonicalJson(encodeSpaceRules(rules))
}

export function applySpaceRulesMutations(
  input: ApplySpaceRulesMutationsInput,
): SpaceRulesMutationResult {
  const mutations = decodeMutations(input.mutations)
  const rules = input.rules
  const state: MutableRules = {
    base: rules,
    intents: rules.intents,
    policies: rules.policies,
    retention: rules.retention,
    runtime: rules.runtime,
    places: rules.places,
    folderPrewarm: rules.folderPrewarm,
    folderPrewarmPlaces: rules.folderPrewarmPlaces,
    folderInstructions: rules.folderInstructions,
    idleCompaction: rules.idleCompaction,
  }
  const diagnostics: SpaceRulesMutationDiagnostic[] = []
  for (const mutation of mutations)
    applyMutation({
      state,
      mutation,
      places: input.places,
      diagnostics,
    })
  if (diagnostics.some((diagnostic) => diagnostic.severity === "error"))
    return { rules, changed: false, diagnostics }
  const next: Types.Mutable<SpaceRules> = {
    ...rules,
    intents: state.intents,
    policies: state.policies,
  }
  const retention = state.retention ?? rules.retention
  const runtime = state.runtime ?? rules.runtime
  const places = state.places ?? rules.places
  if (retention !== undefined) next.retention = retention
  if (runtime !== undefined) next.runtime = runtime
  if (places !== undefined) next.places = places
  if (state.folderPrewarm !== undefined)
    if (state.folderPrewarm.length === 0) delete next.folderPrewarm
    else next.folderPrewarm = state.folderPrewarm
  if (state.folderPrewarmPlaces !== undefined)
    if (state.folderPrewarmPlaces.length === 0) delete next.folderPrewarmPlaces
    else next.folderPrewarmPlaces = state.folderPrewarmPlaces
  if (state.folderInstructions !== undefined)
    if (Object.keys(state.folderInstructions).length === 0)
      delete next.folderInstructions
    else next.folderInstructions = state.folderInstructions
  if (state.idleCompaction !== undefined)
    if (Object.keys(state.idleCompaction).length === 0)
      delete next.idleCompaction
    else next.idleCompaction = state.idleCompaction
  return {
    rules: next,
    changed: rulesJson(next) !== rulesJson(rules),
    diagnostics,
  }
}
