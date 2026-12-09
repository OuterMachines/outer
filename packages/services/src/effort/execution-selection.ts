import {
  canonicalJson,
  compareCanonicalText,
} from "@outer/utils/canonical-json"
import {
  RESOLVED_ATTEMPT_EXECUTION_SCHEMA_VERSION,
  AttemptExecutionBasisSchema,
  decodeExecutionSelectionResolution,
  decodeResolvedAttemptExecutionDecision,
  EXECUTION_SELECTION_RESOLUTION_SCHEMA_VERSION,
  SpaceExecutionCatalogEntrySchema,
  SpaceExecutionCatalogSchema,
  SpaceExecutionDefaultsSchema,
  spaceExecutionRefusal,
  type AttemptExecutionBasis,
  type ExecutionSelectionTuple,
  type SpaceExecutionCatalog,
  type SpaceExecutionCatalogEntry,
  type SpaceExecutionDefaults,
} from "@outer/gate/contracts/execution-selection"
import { Data, Effect, Predicate, Schema } from "effect"
import * as Crypto from "@outer/utils/crypto"
import * as Hex from "effect/encoding/Hex"

export class ExecutionSelectionFailure extends Data.TaggedError(
  "ExecutionSelectionFailure",
)<{
  readonly code:
    | "invalid_policy"
    | "digest_mismatch"
    | "catalog_ambiguous"
    | "harness_not_allowed"
    | "model_not_allowed"
    | "agent_not_allowed"
    | "default_unavailable"
    | "combination_unavailable"
    | "catalog_empty"
    | "invalid_basis"
    | "budget_exhausted"
    | "decision_mismatch"
    | "voice_off"
  readonly message: string
}> {}

function failure(code: ExecutionSelectionFailure["code"], message: string) {
  return new ExecutionSelectionFailure({ code, message })
}

function canonicalTextDigest(text: string) {
  return Effect.gen(function* () {
    const crypto = yield* Crypto.Crypto
    const digest = yield* crypto.digest(
      "SHA-256",
      new TextEncoder().encode(text),
    )
    return `sha256:${Hex.encode(digest)}`
  })
}

const CONTENT_DIGEST_KEY_LIMIT = 16 * 1024
const CONTENT_DIGESTS_KEPT_BYTES = 4 * 1024 * 1024
const contentDigests = new Map<string, string>()
let contentDigestsBytes = 0

function keepContentDigest(key: string, digest: string) {
  if (key.length > CONTENT_DIGEST_KEY_LIMIT || contentDigests.has(key)) return
  contentDigests.set(key, digest)
  contentDigestsBytes += key.length
  for (const [oldest] of contentDigests) {
    if (contentDigestsBytes <= CONTENT_DIGESTS_KEPT_BYTES) break
    contentDigests.delete(oldest)
    contentDigestsBytes -= oldest.length
  }
}

export function executionSelectionContentDigest(value: Schema.Json) {
  const key = JSON.stringify(value)
  const kept = contentDigests.get(key)
  if (kept !== undefined) return Effect.succeed(kept)
  return canonicalTextDigest(canonicalJson(value)).pipe(
    Effect.tap((digest) => Effect.sync(() => keepContentDigest(key, digest))),
  )
}

type CatalogEntries = SpaceExecutionCatalog["entries"]

type SharedCatalogEntries = {
  readonly entries: CatalogEntries
  readonly text: string
}

const SHARED_CATALOG_ENTRIES_KEPT = 8
const CATALOG_ENTRIES_PER_SLICE = 500
const CATALOG_ENTRIES_LIMIT = 16384
const CATALOG_ENTRIES_PLACEHOLDER = "outer-catalog-entries"

const sharedEntriesByDigest = new Map<string, SharedCatalogEntries>()
const sharedEntriesOf = new WeakMap<object, SharedCatalogEntries>()

const decodeCatalogEntrySlice = Schema.decodeUnknownEffect(
  Schema.Array(SpaceExecutionCatalogEntrySchema),
)
const refuseOversizedCatalogEntries = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Unknown).check(Schema.isMaxLength(CATALOG_ENTRIES_LIMIT)),
)

function inSlices(entries: CatalogEntries) {
  const slices: Array<CatalogEntries> = []
  for (
    let start = 0;
    start < entries.length;
    start += CATALOG_ENTRIES_PER_SLICE
  )
    slices.push(entries.slice(start, start + CATALOG_ENTRIES_PER_SLICE))
  return slices
}

function denseCatalogEntries(entries: CatalogEntries) {
  return (
    Array.isArray(entries) &&
    Object.getOwnPropertyNames(entries).length === entries.length + 1
  )
}

function canonicalEntriesText(entries: CatalogEntries) {
  return Effect.gen(function* () {
    if (!denseCatalogEntries(entries)) return canonicalJson(entries)
    const parts: Array<string> = []
    for (const [index, slice] of inSlices(entries).entries()) {
      if (index > 0) yield* Effect.yieldNow
      for (const entry of slice) parts.push(canonicalJson(entry))
    }
    return `[${parts.join(",")}]`
  })
}

function decodedCatalogEntries(entries: CatalogEntries) {
  return Effect.gen(function* () {
    if (!denseCatalogEntries(entries))
      return yield* Schema.decodeUnknownEffect(
        SpaceExecutionCatalogSchema.fields.entries,
      )(entries)
    const decoded: Array<SpaceExecutionCatalogEntry> = []
    for (const [index, slice] of inSlices(entries).entries()) {
      if (index > 0) yield* Effect.yieldNow
      decoded.push(...(yield* decodeCatalogEntrySlice(slice)))
    }
    return decoded
  })
}

function sharedCatalogEntries(candidate: CatalogEntries) {
  return Effect.gen(function* () {
    const shared = sharedEntriesOf.get(candidate)
    if (shared !== undefined) return shared
    if (candidate.length > CATALOG_ENTRIES_LIMIT)
      yield* refuseOversizedCatalogEntries(candidate)
    const text = yield* canonicalEntriesText(candidate)
    const digest = yield* canonicalTextDigest(text)
    const known = sharedEntriesByDigest.get(digest)
    if (known !== undefined) {
      sharedEntriesByDigest.delete(digest)
      sharedEntriesByDigest.set(digest, known)
      sharedEntriesOf.set(candidate, known)
      return known
    }
    const entries = yield* decodedCatalogEntries(candidate)
    const decoded: SharedCatalogEntries = { entries, text }
    sharedEntriesOf.set(candidate, decoded)
    sharedEntriesOf.set(entries, decoded)
    sharedEntriesByDigest.set(digest, decoded)
    if (sharedEntriesByDigest.size > SHARED_CATALOG_ENTRIES_KEPT) {
      const oldest = sharedEntriesByDigest.keys().next()
      if (oldest.done !== true) sharedEntriesByDigest.delete(oldest.value)
    }
    return decoded
  })
}

function catalogContentDigest(
  content: Omit<SpaceExecutionCatalog, "digest">,
  entriesText: string,
) {
  return canonicalTextDigest(
    canonicalJson({
      ...content,
      entries: CATALOG_ENTRIES_PLACEHOLDER,
    }).replace(
      `"entries":"${CATALOG_ENTRIES_PLACEHOLDER}"`,
      () => `"entries":${entriesText}`,
    ),
  )
}

const sealedCatalogs = new WeakMap<
  SharedCatalogEntries,
  Map<string, SpaceExecutionCatalog>
>()

export function sealExecutionCatalog(
  content: Omit<SpaceExecutionCatalog, "digest">,
) {
  return Effect.gen(function* () {
    const shared = yield* sharedCatalogEntries(content.entries)
    const { entries: _entries, ...envelopeContent } = content
    const key = canonicalJson(envelopeContent)
    const held = sealedCatalogs.get(shared) ?? new Map()
    sealedCatalogs.set(shared, held)
    const known = held.get(key)
    if (known !== undefined) return known
    const envelope = yield* Schema.decodeUnknownEffect(
      SpaceExecutionCatalogSchema,
    )({
      ...content,
      digest: yield* catalogContentDigest(content, shared.text),
      entries: [],
    })
    const sealed: SpaceExecutionCatalog = {
      ...envelope,
      entries: shared.entries,
    }
    held.set(key, sealed)
    return sealed
  })
}

function tupleIdentity(tuple: ExecutionSelectionTuple) {
  const { agentId: _agent, ...execution } = tuple
  return canonicalJson(execution)
}

function mayBeDefault(entry: SpaceExecutionCatalogEntry) {
  return (
    entry.eligible && entry.permissionOnly !== true && entry.liveCall !== true
  )
}

function defaultCandidates(entries: ReadonlyArray<SpaceExecutionCatalogEntry>) {
  return entries
    .filter(
      (entry) =>
        mayBeDefault(entry) &&
        entry.execution.speed.kind === "standard" &&
        entry.execution.reasoning.kind === "omit",
    )
    .map((entry) => ({
      execution: entry.execution,
      identity: tupleIdentity(entry.execution),
    }))
    .sort((left, right) => compareCanonicalText(left.identity, right.identity))
    .map((candidate) => candidate.execution)
}

export type HeldExecutionCatalog = {
  readonly catalog: SpaceExecutionCatalog
  readonly entryOf: (
    execution: ExecutionSelectionTuple,
  ) => SpaceExecutionCatalogEntry | undefined
  readonly defaultCandidates: ReadonlyArray<ExecutionSelectionTuple>
}

const heldCatalogs = new WeakSet<object>()
const heldByCatalog = new WeakMap<object, HeldExecutionCatalog>()

function isHeld(value: unknown): value is HeldExecutionCatalog {
  return Predicate.isObject(value) && heldCatalogs.has(value)
}

const invalidCatalog = () =>
  failure(
    "invalid_basis",
    "A decision requires the Space's complete pinned execution catalog.",
  )

function decodedCatalog(unknownCatalog: unknown) {
  return Effect.gen(function* () {
    const shared =
      Predicate.hasProperty(unknownCatalog, "entries") &&
      Array.isArray(unknownCatalog.entries)
        ? sharedEntriesOf.get(unknownCatalog.entries)
        : undefined
    const decode = Schema.decodeUnknownEffect(SpaceExecutionCatalogSchema, {
      onExcessProperty: "error",
    })
    if (shared === undefined) {
      const catalog = yield* decode(unknownCatalog).pipe(
        Effect.mapError(invalidCatalog),
      )
      const entries = yield* sharedCatalogEntries(catalog.entries).pipe(
        Effect.mapError(invalidCatalog),
      )
      return { catalog, text: entries.text }
    }
    const envelope = yield* decode({
      ...Object(unknownCatalog),
      entries: [],
    }).pipe(Effect.mapError(invalidCatalog))
    const catalog: SpaceExecutionCatalog = {
      ...envelope,
      entries: shared.entries,
    }
    return { catalog, text: shared.text }
  })
}

type CatalogIndex = Pick<HeldExecutionCatalog, "entryOf" | "defaultCandidates">

const catalogIndexes = new WeakMap<object, CatalogIndex>()

function catalogIndexOf(catalogEntries: CatalogEntries) {
  return Effect.gen(function* () {
    const known = catalogIndexes.get(catalogEntries)
    if (known !== undefined) return known
    const entries = new Map<string, SpaceExecutionCatalogEntry>()
    const processorVersions = new Map<string, string>()
    const routeModels = new Map<string, string>()
    for (const entry of catalogEntries) {
      const identity = tupleIdentity(entry.execution)
      const version = processorVersions.get(entry.execution.processorId)
      const routeIdentity = canonicalJson(entry.execution.modelRouteRef)
      const model = routeModels.get(routeIdentity)
      if (
        entries.has(identity) ||
        (version !== undefined && version !== entry.processorVersion) ||
        (model !== undefined && model !== entry.modelId)
      )
        return yield* failure(
          "catalog_ambiguous",
          "The execution catalog must name one version per harness, one model per route, and one entry per complete tuple.",
        )
      entries.set(identity, entry)
      processorVersions.set(entry.execution.processorId, entry.processorVersion)
      routeModels.set(routeIdentity, entry.modelId)
    }
    const index: CatalogIndex = {
      entryOf: (execution) => entries.get(tupleIdentity(execution)),
      defaultCandidates: defaultCandidates(catalogEntries),
    }
    catalogIndexes.set(catalogEntries, index)
    return index
  })
}

export function holdExecutionCatalog(unknownCatalog: unknown) {
  return Effect.gen(function* () {
    if (isHeld(unknownCatalog)) return unknownCatalog
    const known = Predicate.isObject(unknownCatalog)
      ? heldByCatalog.get(unknownCatalog)
      : undefined
    if (known !== undefined) return known
    const { catalog, text } = yield* decodedCatalog(unknownCatalog)
    const { digest, ...content } = catalog
    const actual = yield* catalogContentDigest(content, text)
    if (actual !== digest)
      return yield* failure(
        "digest_mismatch",
        "The execution catalog does not match its committed digest.",
      )
    const held: HeldExecutionCatalog = {
      catalog,
      ...(yield* catalogIndexOf(catalog.entries)),
    }
    heldCatalogs.add(held)
    heldByCatalog.set(catalog, held)
    if (Predicate.isObject(unknownCatalog))
      heldByCatalog.set(unknownCatalog, held)
    return held
  })
}

function refusal(
  defaults: SpaceExecutionDefaults | undefined,
  execution: ExecutionSelectionTuple,
) {
  return Effect.gen(function* () {
    const refused = spaceExecutionRefusal(defaults, execution)
    if (refused !== undefined)
      return yield* failure(refused.code, refused.message)
    return yield* Effect.void
  })
}

export function spaceDefaultExecution(input: {
  readonly defaults: SpaceExecutionDefaults | undefined
  readonly catalog: SpaceExecutionCatalog | HeldExecutionCatalog
}) {
  return Effect.gen(function* () {
    const catalog = input.catalog
    const entries = isHeld(catalog) ? catalog.catalog.entries : catalog.entries
    const index = isHeld(catalog) ? catalog : catalogIndexes.get(entries)
    const named = input.defaults?.default
    if (named !== undefined) {
      yield* refusal(input.defaults, named).pipe(
        Effect.mapError(() =>
          failure(
            "default_unavailable",
            "The Space's default harness and model are outside its own allowed lists.",
          ),
        ),
      )
      const entry =
        index !== undefined
          ? index.entryOf(named)
          : entries.find(
              (candidate) =>
                mayBeDefault(candidate) &&
                tupleIdentity(candidate.execution) === tupleIdentity(named),
            )
      if (entry === undefined || !mayBeDefault(entry))
        return yield* failure(
          "default_unavailable",
          "The Space's default harness, model, thinking level and speed are not connected here.",
        )
      return named.agentId === undefined
        ? entry.execution
        : { ...entry.execution, agentId: named.agentId }
    }
    const allowed = (execution: ExecutionSelectionTuple) =>
      spaceExecutionRefusal(input.defaults, execution) === undefined
    const first =
      index !== undefined
        ? index.defaultCandidates.find(allowed)
        : defaultCandidates(
            entries.filter((entry) => allowed(entry.execution)),
          )[0]
    if (first === undefined)
      return yield* failure(
        "catalog_empty",
        "No harness and model this Space allows is connected here.",
      )
    return first
  })
}

function requireBudget(basis: AttemptExecutionBasis) {
  return basis.budget.remaining === null ||
    basis.budget.remaining - basis.budget.reserved > 0
    ? Effect.void
    : Effect.fail(
        failure(
          "budget_exhausted",
          "The Attempt has no unreserved model allowance remaining.",
        ),
      )
}

function runsAsSpaceAgent(
  defaults: SpaceExecutionDefaults | undefined,
  execution: ExecutionSelectionTuple,
): ExecutionSelectionTuple {
  return execution.agentId !== undefined || defaults?.agentId === undefined
    ? execution
    : { ...execution, agentId: defaults.agentId }
}

const AttemptResolutionInputSchema = Schema.Struct({
  basis: AttemptExecutionBasisSchema,
  defaults: Schema.optional(SpaceExecutionDefaultsSchema),
})

export function resolveAttemptExecutionDecision(input: {
  readonly basis: unknown
  readonly catalog: unknown
  readonly defaults?: unknown
}) {
  return Effect.gen(function* () {
    const { basis, defaults } = yield* Schema.decodeUnknownEffect(
      AttemptResolutionInputSchema,
      { onExcessProperty: "error" },
    )(
      input.defaults === undefined
        ? { basis: input.basis }
        : { basis: input.basis, defaults: input.defaults },
    ).pipe(
      Effect.mapError(() =>
        failure(
          "invalid_basis",
          "Attempt resolution requires a complete bounded host basis and the Space's execution rules.",
        ),
      ),
    )
    const held = yield* holdExecutionCatalog(input.catalog)
    const catalog = held.catalog
    if (
      basis.authority.spaceId !== catalog.spaceId ||
      basis.authority.rulesVersionId !== catalog.rulesVersionId ||
      basis.authority.catalogRevision !== catalog.revision ||
      basis.authority.catalogDigest !== catalog.digest
    )
      return yield* failure(
        "invalid_basis",
        "The host basis must bind the exact supplied catalog and Space rules version.",
      )
    const named = basis.authored.selection
    if (named !== undefined) yield* refusal(defaults, named)
    const execution = runsAsSpaceAgent(
      defaults,
      named ?? (yield* spaceDefaultExecution({ defaults, catalog: held })),
    )
    const entry = held.entryOf(execution)
    if (entry === undefined || !entry.eligible)
      return yield* failure(
        "combination_unavailable",
        "The exact harness, model route, thinking level and speed are not connected in this Space.",
      )
    if (entry.liveCall === true && defaults?.voice === undefined)
      return yield* failure(
        "voice_off",
        "Voice calls are off in this Space: it has not chosen a voice model.",
      )
    yield* requireBudget(basis)
    const resolution = {
      schemaVersion: EXECUTION_SELECTION_RESOLUTION_SCHEMA_VERSION,
      authored: basis.authored,
      spaceId: catalog.spaceId,
      rulesVersionId: catalog.rulesVersionId,
      catalogRevision: catalog.revision,
      catalogDigest: catalog.digest,
      execution,
      processorVersion: entry.processorVersion,
      modelId: entry.modelId,
    }
    if (entry.listPrice !== undefined)
      Object.assign(resolution, { listPrice: entry.listPrice })
    const selection = yield* decodeExecutionSelectionResolution({
      ...resolution,
      resolutionDigest: yield* executionSelectionContentDigest(resolution),
    }).pipe(
      Effect.mapError(() =>
        failure(
          "decision_mismatch",
          "Execution selection resolution violated its committed contract.",
        ),
      ),
    )
    const content = {
      schemaVersion: RESOLVED_ATTEMPT_EXECUTION_SCHEMA_VERSION,
      basis,
      basisDigest: yield* executionSelectionContentDigest(basis),
      selection,
    }
    return yield* decodeResolvedAttemptExecutionDecision({
      ...content,
      decisionDigest: yield* executionSelectionContentDigest(content),
    }).pipe(
      Effect.mapError(() =>
        failure(
          "decision_mismatch",
          "Resolved execution decision violates its target contract.",
        ),
      ),
    )
  })
}
