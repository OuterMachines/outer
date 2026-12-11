import {
  decodeUiDocumentPresentationInteractionState,
  makeUiDocumentImagePresentation,
  makeUiDocumentPresentationTarget,
  type UiDocumentImagePresentation,
  type UiDocumentPresentationIntent,
  type UiDocumentPresentationInteractionState,
  type UiDocumentPresentationTarget,
} from "@outer/design-contract"
import {
  admitUiDocumentUpdateBudget,
  decodeAdmittedUiDocument,
  decodeUiDocumentUpdateBatch,
  type AdmittedUiDocument,
  type UiDocumentActionRef,
  type UiDocumentNode,
  type UiDocumentResourceRef,
  type UiDocumentUpdateBatch,
} from "@outer/services/ui-document"
import {
  Cause,
  Clock,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Queue,
  Scope,
  Semaphore,
} from "effect"

type OuterClientUiDocumentRefusalReason =
  | "unavailable"
  | "stale"
  | "forbidden"
  | "failed"

type OuterClientUiDocumentIntentSettlement =
  | { readonly _tag: "succeeded" }
  | {
      readonly _tag: "refused"
      readonly reason: OuterClientUiDocumentRefusalReason
    }

type OuterClientUiDocumentResolvedImage = Readonly<{
  readonly mediaType: "image/gif" | "image/jpeg" | "image/png" | "image/webp"
  readonly bytes: Uint8Array
}>

interface OuterClientUiDocumentOccurrenceOperations {
  readonly current: Effect.Effect<boolean>
  readonly takeUpdate: Effect.Effect<UiDocumentUpdateBatch>
  readonly submit: (
    intent: UiDocumentPresentationIntent,
  ) => Effect.Effect<OuterClientUiDocumentIntentSettlement>
  readonly resolveImage: (resource: UiDocumentResourceRef) => Effect.Effect<
    | OuterClientUiDocumentResolvedImage
    | {
        readonly _tag: "refused"
        readonly reason: OuterClientUiDocumentRefusalReason
      }
  >
}

interface OuterClientUiDocumentOccurrenceRecord {
  readonly document: AdmittedUiDocument
  readonly admittedActions: ReadonlyArray<UiDocumentActionRef>
  readonly operations: OuterClientUiDocumentOccurrenceOperations
}

const occurrenceRecords = new WeakMap<
  OuterClientUiDocumentOccurrence,
  OuterClientUiDocumentOccurrenceRecord
>()

export class OuterClientUiDocumentOccurrence {
  private constructor() {}

  static make(record: OuterClientUiDocumentOccurrenceRecord) {
    const occurrence = new OuterClientUiDocumentOccurrence()
    occurrenceRecords.set(occurrence, record)
    return Object.freeze(occurrence)
  }
}

const requireOccurrence = (occurrence: OuterClientUiDocumentOccurrence) => {
  const record = occurrenceRecords.get(occurrence)
  if (record === undefined) {
    throw new TypeError("UI-document occurrence is not genuine.")
  }
  return record
}

type OuterClientUiDocumentSnapshot =
  | { readonly _tag: "pending" }
  | {
      readonly _tag: "ready"
      readonly document: AdmittedUiDocument
      readonly target: UiDocumentPresentationTarget
      readonly interactionState: UiDocumentPresentationInteractionState
      readonly images: ReadonlyArray<UiDocumentImagePresentation>
    }
  | {
      readonly _tag: "failed"
      readonly redacted: true
    }

const pendingSnapshot: OuterClientUiDocumentSnapshot = Object.freeze({
  _tag: "pending",
})
const failedSnapshot: OuterClientUiDocumentSnapshot = Object.freeze({
  _tag: "failed",
  redacted: true,
})

interface OuterClientUiDocumentBindingRecord {
  snapshot: OuterClientUiDocumentSnapshot
  readonly listeners: Set<() => void>
}

const bindingRecords = new WeakMap<
  OuterClientUiDocumentBinding,
  OuterClientUiDocumentBindingRecord
>()

export class OuterClientUiDocumentBinding {
  private constructor() {}

  static make() {
    const binding = new OuterClientUiDocumentBinding()
    bindingRecords.set(binding, {
      snapshot: pendingSnapshot,
      listeners: new Set(),
    })
    return Object.freeze(binding)
  }
}

const requireBinding = (binding: OuterClientUiDocumentBinding) => {
  const record = bindingRecords.get(binding)
  if (record === undefined) {
    throw new TypeError("UI-document binding is not genuine.")
  }
  return record
}

const publishBinding = (
  binding: OuterClientUiDocumentBinding,
  snapshot: OuterClientUiDocumentSnapshot,
) => {
  const record = requireBinding(binding)
  record.snapshot = snapshot
  for (const listener of record.listeners) listener()
}

export const makeOuterClientUiDocumentBinding =
  (): OuterClientUiDocumentBinding => OuterClientUiDocumentBinding.make()

export const readOuterClientUiDocumentBinding = (
  binding: OuterClientUiDocumentBinding,
): OuterClientUiDocumentSnapshot => requireBinding(binding).snapshot

export const subscribeOuterClientUiDocumentBinding = (
  binding: OuterClientUiDocumentBinding,
  listener: () => void,
) => {
  const record = requireBinding(binding)
  record.listeners.add(listener)
  return () => {
    record.listeners.delete(listener)
  }
}

interface IntentRequest {
  readonly intent: UiDocumentPresentationIntent
}

interface ActiveBindingRecord {
  phase: "opening" | "open" | "closing" | "closed"
  terminalSignaled: boolean
  readonly occurrence: OuterClientUiDocumentOccurrenceRecord
  readonly binding: OuterClientUiDocumentBinding
  readonly scope: Scope.Closeable
  readonly intents: Queue.Queue<IntentRequest>
  readonly interaction: Map<
    string,
    | { readonly kind: "pending" }
    | {
        readonly kind: "refused"
        readonly reason: OuterClientUiDocumentRefusalReason
      }
  >
  document: AdmittedUiDocument
  images: ReadonlyArray<UiDocumentImagePresentation>
  readonly objectUrls: Set<string>
  acceptedInCurrentMinute: number
  minuteStartedAt: number
  setupWorker: Fiber.Fiber<void> | undefined
  updateWorker: Fiber.Fiber<void> | undefined
  intentWorker: Fiber.Fiber<void> | undefined
}

type HostEvent =
  | {
      readonly _tag: "attach"
      readonly occurrence: OuterClientUiDocumentOccurrence
      readonly binding: OuterClientUiDocumentBinding
    }
  | {
      readonly _tag: "detach"
      readonly binding: OuterClientUiDocumentBinding
    }
  | {
      readonly _tag: "terminal"
      readonly binding: OuterClientUiDocumentBinding
      readonly owner: ActiveBindingRecord
      readonly cause: Cause.Cause<never> | undefined
    }

interface OuterClientUiDocumentHostRecord {
  phase: "open" | "closing" | "closed"
  readonly permit: Semaphore.Semaphore
  readonly scope: Scope.Closeable
  readonly events: Queue.Queue<HostEvent>
  readonly bindings: Map<OuterClientUiDocumentBinding, ActiveBindingRecord>
  readonly closeSettlement: Deferred.Deferred<void>
  readonly causes: Array<Cause.Cause<never>>
  worker: Fiber.Fiber<void> | undefined
}

const hostRecords = new WeakMap<
  OuterClientUiDocumentHost,
  OuterClientUiDocumentHostRecord
>()

export class OuterClientUiDocumentHost {
  private constructor() {}

  static make(record: OuterClientUiDocumentHostRecord) {
    const host = new OuterClientUiDocumentHost()
    hostRecords.set(host, record)
    return Object.freeze(host)
  }
}

const requireHost = (host: OuterClientUiDocumentHost) => {
  const record = hostRecords.get(host)
  if (record === undefined) {
    throw new TypeError("UI-document Host is not genuine.")
  }
  return record
}

const sameAction = (
  left: UiDocumentActionRef,
  right: UiDocumentActionRef,
): boolean =>
  left.actionId === right.actionId &&
  left.inputSchemaFingerprint === right.inputSchemaFingerprint

const sameResource = (
  left: UiDocumentResourceRef,
  right: UiDocumentResourceRef,
): boolean => {
  if (left.kind !== right.kind) return false
  if (left.kind === "artifact" && right.kind === "artifact") {
    return (
      left.artifactId === right.artifactId &&
      left.contentAddress === right.contentAddress
    )
  }
  if (left.kind === "folder_version" && right.kind === "folder_version") {
    return (
      left.folderId === right.folderId &&
      left.version === right.version &&
      left.contentAddress === right.contentAddress
    )
  }
  return false
}

const allNodes = (root: UiDocumentNode): ReadonlyArray<UiDocumentNode> => {
  const nodes: Array<UiDocumentNode> = []
  const visit = (node: UiDocumentNode) => {
    nodes.push(node)
    if (
      node.kind === "stack" ||
      node.kind === "row" ||
      node.kind === "group" ||
      node.kind === "grid"
    ) {
      for (const child of node.children) visit(child)
    }
  }
  visit(root)
  return nodes
}

const intentMatches = (
  document: AdmittedUiDocument,
  intent: UiDocumentPresentationIntent,
): boolean => {
  const node = allNodes(document.root).find(
    (candidate) => candidate.nodeId === intent.nodeId,
  )
  if (node === undefined) return false
  if (intent.kind === "open_resource") {
    return (
      node.kind === "artifact_link" &&
      sameResource(node.resource, intent.resource)
    )
  }
  if (intent.kind === "submit_form") {
    return node.kind === "form" && sameAction(node.action, intent.action)
  }
  if (node.kind === "button" || node.kind === "action_link") {
    return sameAction(node.action, intent.action)
  }
  if (node.kind !== "rich_text") return false
  return node.runs.some(
    (run) =>
      run.kind === "action_link" && sameAction(run.action, intent.action),
  )
}

const interactionState = (
  record: ActiveBindingRecord,
): UiDocumentPresentationInteractionState =>
  decodeUiDocumentPresentationInteractionState(
    [...record.interaction.entries()].map(([nodeId, status]) => ({
      nodeId,
      status,
    })),
  )

const publishReady = (record: ActiveBindingRecord) => {
  if (record.phase !== "open") return
  publishBinding(
    record.binding,
    Object.freeze({
      _tag: "ready",
      document: record.document,
      target: makeUiDocumentPresentationTarget((intent) => {
        if (
          record.phase !== "open" ||
          !intentMatches(record.document, intent)
        ) {
          return
        }
        if (record.interaction.get(intent.nodeId)?.kind === "pending") return
        record.interaction.set(intent.nodeId, { kind: "pending" })
        publishReady(record)
        if (!Queue.offerUnsafe(record.intents, { intent })) {
          record.interaction.set(intent.nodeId, {
            kind: "refused",
            reason: "unavailable",
          })
          publishReady(record)
        }
      }),
      interactionState: interactionState(record),
      images: record.images,
    }),
  )
}

const sameOrderedStrings = (
  left: ReadonlyArray<string>,
  right: ReadonlyArray<string>,
): boolean =>
  left.length === right.length &&
  left.every((value, index) => value === right[index])

const updateBasisChanged = (
  base: AdmittedUiDocument,
  update: AdmittedUiDocument,
): boolean =>
  update.projectionSchemaFingerprint !== base.projectionSchemaFingerprint ||
  !sameOrderedStrings(update.projectionBasisRefs, base.projectionBasisRefs) ||
  update.actionManifestFingerprint !== base.actionManifestFingerprint ||
  update.visibilityBasisFingerprint !== base.visibilityBasisFingerprint

const applyUpdate = (
  record: ActiveBindingRecord,
  encoded: UiDocumentUpdateBatch,
  now: number,
) => {
  if (now - record.minuteStartedAt >= 60_000) {
    record.minuteStartedAt = now
    record.acceptedInCurrentMinute = 0
  }
  const batch = decodeUiDocumentUpdateBatch(encoded)
  admitUiDocumentUpdateBudget({
    acceptedInCurrentMinute: record.acceptedInCurrentMinute,
    proposedBatchSize: batch.updates.length,
  })
  if (
    batch.documentId !== record.document.documentId ||
    batch.presentationInstanceId !== record.document.presentationInstanceId ||
    batch.updates[0]?.revision !== record.document.revision + 1
  ) {
    throw new Error(
      "UI-document update is stale or belongs to another occurrence.",
    )
  }
  const updates = batch.updates.map((update) =>
    decodeAdmittedUiDocument({
      document: update,
      admittedActions: record.occurrence.admittedActions,
    }),
  )
  for (const [index, update] of updates.entries()) {
    if (updateBasisChanged(record.document, update)) {
      throw new Error("UI-document update changed its admitted basis.")
    }
    if (update.status === "terminal" && index !== updates.length - 1) {
      throw new Error("A terminal UI-document revision must end its batch.")
    }
  }
  const next = updates.at(-1)
  if (next === undefined) throw new Error("UI-document update batch was empty.")
  record.acceptedInCurrentMinute += updates.length
  record.document = next
  const retainedNodeIds = new Set(
    allNodes(next.root).map((node) => node.nodeId),
  )
  for (const nodeId of record.interaction.keys()) {
    if (!retainedNodeIds.has(nodeId)) record.interaction.delete(nodeId)
  }
  return next.status === "terminal"
}

const terminalEvent = (
  host: OuterClientUiDocumentHostRecord,
  record: ActiveBindingRecord,
  cause: Cause.Cause<never> | undefined,
) =>
  Effect.sync(() => {
    if (record.terminalSignaled) return
    record.terminalSignaled = true
    record.phase = "closing"
    if (cause !== undefined && !Cause.hasInterruptsOnly(cause)) {
      host.causes.push(cause)
    }
    Queue.offerUnsafe(host.events, {
      _tag: "terminal",
      binding: record.binding,
      owner: record,
      cause,
    })
  })

const runUpdateWorker = (
  host: OuterClientUiDocumentHostRecord,
  record: ActiveBindingRecord,
) =>
  Effect.gen(function* () {
    while (record.phase === "open") {
      const update = yield* record.occurrence.operations.takeUpdate
      if (!(yield* record.occurrence.operations.current)) {
        yield* Effect.die(new Error("UI-document update is stale."))
      }
      const now = yield* Clock.currentTimeMillis
      const terminal = yield* Effect.sync(() =>
        applyUpdate(record, update, now),
      )
      yield* resolveImages(record)
      if (!(yield* record.occurrence.operations.current)) {
        yield* Effect.die(new Error("UI-document update lost currentness."))
      }
      publishReady(record)
      if (terminal) {
        break
      }
    }
    record.updateWorker = undefined
    yield* Effect.void
  }).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : terminalEvent(host, record, cause),
    ),
  )

const runIntentWorker = (
  host: OuterClientUiDocumentHostRecord,
  record: ActiveBindingRecord,
) =>
  Effect.gen(function* () {
    while (record.phase === "open") {
      const request = yield* Queue.take(record.intents)
      if (!(yield* record.occurrence.operations.current)) {
        record.interaction.set(request.intent.nodeId, {
          kind: "refused",
          reason: "stale",
        })
        publishReady(record)
        return
      }
      if (!intentMatches(record.document, request.intent)) {
        record.interaction.set(request.intent.nodeId, {
          kind: "refused",
          reason: "stale",
        })
        publishReady(record)
        continue
      }
      const settlement = yield* record.occurrence.operations.submit(
        request.intent,
      )
      if (!(yield* record.occurrence.operations.current)) {
        record.interaction.set(request.intent.nodeId, {
          kind: "refused",
          reason: "stale",
        })
      } else if (settlement._tag === "succeeded") {
        record.interaction.delete(request.intent.nodeId)
      } else {
        record.interaction.set(request.intent.nodeId, {
          kind: "refused",
          reason: settlement.reason,
        })
      }
      publishReady(record)
    }
  }).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : terminalEvent(host, record, cause),
    ),
  )

const resolveImages = (record: ActiveBindingRecord) => {
  const created = new Set<string>()
  return Effect.gen(function* () {
    const images: Array<UiDocumentImagePresentation> = []
    for (const node of allNodes(record.document.root)) {
      if (node.kind !== "image") continue
      if (!(yield* record.occurrence.operations.current)) {
        return yield* Effect.die(new Error("UI-document image is stale."))
      }
      const resolved = yield* record.occurrence.operations.resolveImage(
        node.resource,
      )
      if ("_tag" in resolved) {
        record.interaction.set(node.nodeId, {
          kind: "refused",
          reason: resolved.reason,
        })
        continue
      }
      const bytes = Uint8Array.from(resolved.bytes).buffer
      const source = URL.createObjectURL(
        new Blob([bytes], { type: resolved.mediaType }),
      )
      if (!(yield* record.occurrence.operations.current)) {
        URL.revokeObjectURL(source)
        return yield* Effect.die(
          new Error("UI-document image lost currentness."),
        )
      }
      created.add(source)
      images.push(
        makeUiDocumentImagePresentation({
          nodeId: node.nodeId,
          resource: node.resource,
          source,
        }),
      )
    }
    for (const source of record.objectUrls) {
      if (!created.has(source)) URL.revokeObjectURL(source)
    }
    record.objectUrls.clear()
    for (const source of created) record.objectUrls.add(source)
    record.images = Object.freeze(images)
    return yield* Effect.void
  }).pipe(
    Effect.onExit((exit) =>
      Exit.isFailure(exit)
        ? Effect.sync(() => {
            for (const source of created) URL.revokeObjectURL(source)
          })
        : Effect.void,
    ),
  )
}

const closeActiveBinding = (record: ActiveBindingRecord) =>
  Effect.uninterruptible(
    Effect.gen(function* () {
      if (record.phase === "closed") return
      record.phase = "closing"
      const scopeExit = yield* Effect.exit(Scope.close(record.scope, Exit.void))
      yield* Queue.shutdown(record.intents)
      for (const source of record.objectUrls) URL.revokeObjectURL(source)
      record.objectUrls.clear()
      record.images = Object.freeze([])
      record.interaction.clear()
      record.setupWorker = undefined
      record.updateWorker = undefined
      record.intentWorker = undefined
      record.phase = "closed"
      publishBinding(record.binding, failedSnapshot)
      if (Exit.isFailure(scopeExit)) {
        yield* Effect.failCause(scopeExit.cause)
      }
      yield* Effect.void
    }),
  )

const openBinding = (
  host: OuterClientUiDocumentHostRecord,
  occurrence: OuterClientUiDocumentOccurrence,
  binding: OuterClientUiDocumentBinding,
) =>
  Effect.uninterruptible(
    Effect.gen(function* () {
      const occurrenceRecord = requireOccurrence(occurrence)
      const scope = yield* Scope.make("sequential")
      const intents = yield* Queue.bounded<IntentRequest>(64)
      const now = yield* Clock.currentTimeMillis
      const record: ActiveBindingRecord = {
        phase: "opening",
        terminalSignaled: false,
        occurrence: occurrenceRecord,
        binding,
        scope,
        intents,
        interaction: new Map(),
        document: occurrenceRecord.document,
        images: Object.freeze([]),
        objectUrls: new Set(),
        acceptedInCurrentMinute: 0,
        minuteStartedAt: now,
        setupWorker: undefined,
        updateWorker: undefined,
        intentWorker: undefined,
      }
      host.bindings.set(binding, record)
      record.setupWorker = yield* Effect.forkIn(
        Effect.gen(function* () {
          if (!(yield* occurrenceRecord.operations.current)) {
            yield* Effect.die(
              new Error("UI-document occurrence is stale before setup."),
            )
          }
          yield* resolveImages(record)
          if (record.phase === "opening") {
            record.phase = "open"
            if (record.document.status !== "terminal") {
              record.updateWorker = yield* Effect.forkIn(
                runUpdateWorker(host, record),
                scope,
              )
            }
            record.intentWorker = yield* Effect.forkIn(
              runIntentWorker(host, record),
              scope,
            )
            record.setupWorker = undefined
            publishReady(record)
          }
          yield* Effect.void
        }).pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.interrupt
              : terminalEvent(host, record, cause),
          ),
        ),
        scope,
      )
    }),
  )

const handleHostEvent = (
  host: OuterClientUiDocumentHostRecord,
  event: HostEvent,
) =>
  Effect.gen(function* () {
    if (event._tag === "attach") {
      if (host.phase !== "open" || host.bindings.has(event.binding)) return
      yield* openBinding(host, event.occurrence, event.binding)
      return
    }
    const current = host.bindings.get(event.binding)
    if (current === undefined) return
    if (event._tag === "terminal" && current !== event.owner) return
    host.bindings.delete(event.binding)
    if (event._tag === "terminal") {
      const closed = yield* Effect.exit(closeActiveBinding(current))
      if (Exit.isFailure(closed)) host.causes.push(closed.cause)
      yield* Effect.void
    } else {
      yield* closeActiveBinding(current)
    }
    yield* Effect.void
  })

export const makeOuterClientUiDocumentHost = Effect.gen(function* () {
  const permit = yield* Semaphore.make(1)
  const scope = yield* Scope.make("sequential")
  const events = yield* Queue.bounded<HostEvent>(64)
  const closeSettlement = yield* Deferred.make<void>()
  const record: OuterClientUiDocumentHostRecord = {
    phase: "open",
    permit,
    scope,
    events,
    bindings: new Map(),
    closeSettlement,
    causes: [],
    worker: undefined,
  }
  const host = OuterClientUiDocumentHost.make(record)
  record.worker = yield* Effect.forkIn(
    Effect.forever(
      Queue.take(events).pipe(
        Effect.flatMap((event) => handleHostEvent(record, event)),
      ),
    ),
    scope,
  )
  yield* Effect.addFinalizer(() =>
    closeOuterClientUiDocumentHost(host).pipe(Effect.orDie),
  )
  return host
})

export const activateOuterClientUiDocumentBinding = (
  host: OuterClientUiDocumentHost,
  occurrence: OuterClientUiDocumentOccurrence,
  binding: OuterClientUiDocumentBinding,
) => {
  const record = requireHost(host)
  if (
    record.phase !== "open" ||
    !Queue.offerUnsafe(record.events, { _tag: "attach", occurrence, binding })
  ) {
    publishBinding(binding, failedSnapshot)
  }
}

export const releaseOuterClientUiDocumentBinding = (
  host: OuterClientUiDocumentHost,
  binding: OuterClientUiDocumentBinding,
) => {
  const record = requireHost(host)
  if (record.phase === "open") {
    Queue.offerUnsafe(record.events, { _tag: "detach", binding })
  }
}

const closeOuterClientUiDocumentHost = (
  host: OuterClientUiDocumentHost,
): Effect.Effect<void> => {
  const record = requireHost(host)
  return record.permit.withPermit(
    Effect.gen(function* () {
      if (record.phase !== "open") {
        return yield* Deferred.await(record.closeSettlement)
      }
      record.phase = "closing"
      if (record.worker !== undefined) yield* Fiber.interrupt(record.worker)
      record.worker = undefined
      const exits = []
      for (const binding of record.bindings.values()) {
        exits.push(yield* Effect.exit(closeActiveBinding(binding)))
      }
      record.bindings.clear()
      yield* Queue.shutdown(record.events)
      const scopeExit = yield* Effect.exit(Scope.close(record.scope, Exit.void))
      const causes = [
        ...record.causes,
        ...exits.flatMap((exit) => (Exit.isFailure(exit) ? [exit.cause] : [])),
        ...(Exit.isFailure(scopeExit) ? [scopeExit.cause] : []),
      ]
      record.causes.length = 0
      record.phase = "closed"
      const [firstCause, ...laterCauses] = causes
      const combined =
        firstCause === undefined
          ? undefined
          : laterCauses.reduce(
              (prior, cause) => Cause.combine(prior, cause),
              firstCause,
            )
      const settlement =
        combined === undefined ? Exit.void : Exit.failCause(combined)
      yield* Deferred.done(record.closeSettlement, settlement)
      if (Exit.isFailure(settlement)) {
        return yield* Effect.failCause(settlement.cause)
      }
      return yield* Effect.void
    }),
  )
}
