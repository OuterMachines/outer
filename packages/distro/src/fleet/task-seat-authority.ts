import {
  FLEET_SEAT_ENVELOPE_SCHEMA_VERSION,
  FLEET_SEAT_CHECKPOINT_SCHEMA_VERSION,
  FLEET_SEAT_TRANSITION_SCHEMA_VERSION,
  fleetSeatChainFrom,
  decodeFleetSeatEnvelope,
  decodeFleetSeatTransition,
  type FleetFactScope,
  type FleetSeatEnvelope,
  type FleetSeatTransition,
} from "@outer/gate/contracts"
import { FLEET_AUTHORITY_CLOCK_SKEW_MS } from "@outer/gate/contracts/context-identity"
import { FleetEd25519Verifier } from "@outer/gate/contracts/fleet-fact"
import {
  decodeFleetSeatCheckpoint,
  FleetSeatCheckpointSchema,
  fleetSeatCheckpointOf,
  type FleetSeatCheckpoint,
  FleetSeatEnvelopeSchema,
  FleetSeatTransitionSchema,
  fleetSeatComputerRemoved,
  isFleetSeatRecoveryTransition,
  verifyFleetSeatRecoveryTransition,
} from "@outer/gate/contracts/fleet-seat"
import {
  SEAT_DECISION_BINDING_SCHEMA_VERSION,
  decodeSeatDecisionBinding,
  type SeatDecisionBinding,
} from "@outer/fencing/contracts"
import {
  Clock,
  Data,
  Effect,
  Context as EffectContext,
  Layer,
  Option,
} from "effect"
import {
  FleetFactAdmissionRegistryError,
  type FleetFactFamilyContribution,
} from "#outer/fleet/fact-admission-registry"
import {
  FleetFactRepository,
  type FleetFactCurrentObjectProjection,
  type FleetFactProjectionInput,
  type FleetFactRepositoryApi,
} from "#outer/fleet/fact-repository"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import { validateTaskSeatRecoveryEquivocation } from "#outer/fleet/task-seat-equivocation"
import { seatBirthsForked, seatBornOnce } from "#outer/fleet/seat-births"
import { makeWeighedCache, type WeighedCache } from "#outer/util/weighed-cache"
import {
  seatFactWrittenBy,
  walkSeatChain,
  type SeatChainBreakReason,
} from "#outer/fleet/seat-chain"

type CurrentTaskFleetSeatResolverErrorCode =
  | "seat_absent"
  | "seat_ambiguous"
  | "seat_conflicted"
  | "seat_unconfirmed"
  | "seat_frontier_stale"
  | "seat_frontier_future"
  | "seat_invalid"
  | "seat_not_active"

export class CurrentTaskFleetSeatResolverError extends Data.TaggedError(
  "CurrentTaskFleetSeatResolverError",
)<{
  readonly code: CurrentTaskFleetSeatResolverErrorCode
  readonly message: string
  readonly cause?: unknown
}> {}

export type CurrentTaskFleetSeatDecision = {
  readonly seat: FleetSeatEnvelope
  readonly binding: SeatDecisionBinding
}

export type CurrentTaskFleetSeatDecisionResolverApi = {
  readonly resolve: (input: {
    readonly taskId: string
    readonly scope: FleetFactScope
    readonly lawFrontierDigest?: string
    readonly at: string
    /** Read seat identity and epoch without gating on lease liveness or
     * `active` status; placement authority never sets this. */
    readonly inspectLifecycle?: boolean
  }) => Effect.Effect<
    CurrentTaskFleetSeatDecision,
    CurrentTaskFleetSeatResolverError
  >
}

export class CurrentTaskFleetSeatDecisionResolver extends EffectContext.Service<
  CurrentTaskFleetSeatDecisionResolver,
  CurrentTaskFleetSeatDecisionResolverApi
>()("@outer/distro/CurrentTaskFleetSeatDecisionResolver") {}

function resolverFailure(
  code: CurrentTaskFleetSeatResolverErrorCode,
  message: string,
  cause?: unknown,
) {
  return new CurrentTaskFleetSeatResolverError({
    code,
    message,
    ...(cause === undefined ? {} : { cause }),
  })
}

function contributionFailure(message: string, cause?: unknown) {
  return new FleetFactAdmissionRegistryError({
    code: "identity_divergence",
    message,
    ...(cause === undefined ? {} : { cause }),
  })
}

function decodeInlineRecord<A>(input: {
  readonly name: string
  readonly projection: FleetFactProjectionInput
  readonly decode: (value: unknown) => A
}): Effect.Effect<A, CurrentTaskFleetSeatResolverError> {
  const payload = input.projection.envelope.payload.payload
  if (payload.kind !== "inline") {
    return Effect.fail(
      resolverFailure("seat_invalid", `${input.name} must be retained inline.`),
    )
  }
  return Effect.try({
    try: () => input.decode(payload.value),
    catch: (cause) =>
      resolverFailure(
        "seat_invalid",
        `${input.name} is not an exact current contract.`,
        cause,
      ),
  })
}

function validateSeatRecord(input: {
  readonly envelope: Parameters<
    FleetFactFamilyContribution["validate"]
  >[0]["envelope"]
  readonly frontier: Parameters<
    FleetFactFamilyContribution["validate"]
  >[0]["frontier"]
  readonly decode: (
    value: unknown,
  ) => FleetSeatEnvelope | FleetSeatTransition | FleetSeatCheckpoint
}) {
  return Effect.gen(function* () {
    const payload = input.envelope.payload.payload
    if (payload.kind !== "inline") {
      return yield* Effect.fail(
        contributionFailure("Fleet seat authority records must be inline."),
      )
    }
    const record = yield* Effect.try({
      try: () => input.decode(payload.value),
      catch: (cause) =>
        contributionFailure(
          "The fleet seat record is not an exact current Task-seat authority record.",
          cause,
        ),
    })
    const bytes = new TextEncoder().encode(canonicalJson(record))
    const crypto = yield* FleetEd25519Verifier
    const digest = yield* crypto
      .sha256(bytes)
      .pipe(
        Effect.mapError((cause) =>
          contributionFailure(
            "The fleet seat record digest could not be recomputed.",
            cause,
          ),
        ),
      )
    if (
      payload.canonicalBytes !== bytes.byteLength ||
      payload.contentDigest !== digest ||
      input.envelope.payload.recordRef !== record.object.objectId ||
      canonicalJson(input.envelope.payload.scope) !==
        canonicalJson(record.object.scope)
    ) {
      return yield* Effect.fail(
        contributionFailure(
          "Fleet seat authority must bind exact canonical bytes, Task identity, and scope.",
        ),
      )
    }
    if (
      record.schemaVersion === FLEET_SEAT_ENVELOPE_SCHEMA_VERSION &&
      (record.lawFrontier.lawFrontierDigest !==
        input.frontier.lawFrontierDigest ||
        canonicalJson(record.lawFrontier.scope) !==
          canonicalJson(record.object.scope))
    ) {
      return yield* Effect.fail(
        contributionFailure(
          "The initial Task seat must bind the exact admitted law frontier.",
        ),
      )
    }
    return undefined
  })
}

export const fleetSeatFactFamilyContributions: ReadonlyArray<FleetFactFamilyContribution> =
  [
    {
      recordFamily: "seat",
      recordSchemaVersion: FLEET_SEAT_ENVELOPE_SCHEMA_VERSION,
      payloadSchema: FleetSeatEnvelopeSchema,
      validate: ({ envelope, frontier }) =>
        validateSeatRecord({
          envelope,
          frontier,
          decode: decodeFleetSeatEnvelope,
        }),
    },
    {
      recordFamily: "seat",
      recordSchemaVersion: FLEET_SEAT_CHECKPOINT_SCHEMA_VERSION,
      payloadSchema: FleetSeatCheckpointSchema,
      validate: ({ envelope, frontier }) =>
        Effect.gen(function* () {
          yield* validateSeatRecord({
            envelope,
            frontier,
            decode: decodeFleetSeatCheckpoint,
          })
          if (fleetSeatCheckpointOf(envelope) === undefined)
            return yield* Effect.fail(
              contributionFailure(
                "A seat checkpoint must be signed by the holder its seat names.",
              ),
            )
          return yield* Effect.void
        }),
    },
    {
      recordFamily: "seat",
      recordSchemaVersion: FLEET_SEAT_TRANSITION_SCHEMA_VERSION,
      payloadSchema: FleetSeatTransitionSchema,
      validateQuarantineCoverage: (input) =>
        Effect.gen(function* () {
          for (const evidence of input.evidence) {
            const checked = yield* validateTaskSeatRecoveryEquivocation(
              evidence,
              {
                evidenceId: evidence.evidenceId,
                taskId: input.recordRef,
                scope: input.scope,
                owner: evidence.claims[0].payload.author.owner,
              },
            ).pipe(
              Effect.mapError((cause) =>
                contributionFailure(
                  "Only retained exact Task recovery equivocation can be resolved by Task seat authority.",
                  cause,
                ),
              ),
            )
            const left = checked.claims[0]
            const right = checked.claims[1]
            const expected = left.transition
            const prefix = input.objectFacts.find(
              (fact) =>
                fact.factId === checked.previousFact.factId &&
                fact.payloadDigest === checked.previousFact.payloadDigest,
            )
            const conflict = input.objectFacts.find((fact) => {
              if (
                fact.payload.recordSchemaVersion !==
                  FLEET_SEAT_TRANSITION_SCHEMA_VERSION ||
                fact.payload.payload.kind !== "inline"
              )
                return false
              const transition = decodeFleetSeatTransition(
                fact.payload.payload.value,
              )
              return (
                transition.kind === "record_conflict" &&
                transition.object.family === "task" &&
                transition.expectedRecoveryGeneration ===
                  expected.expectedRecoveryGeneration &&
                transition.expectedEpoch === expected.expectedEpoch &&
                transition.conflict.conflictId ===
                  `fleet-recovery-conflict:${evidence.evidenceId.slice(7)}` &&
                transition.conflict.leftFact.factId === left.envelope.factId &&
                transition.conflict.leftFact.payloadDigest ===
                  left.envelope.payloadDigest &&
                transition.conflict.rightFact.factId ===
                  right.envelope.factId &&
                transition.conflict.rightFact.payloadDigest ===
                  right.envelope.payloadDigest &&
                transition.conflict.externalEffectUncertain &&
                transition.conflict.recordedAt === transition.occurredAt &&
                transition.occurredAt >= evidence.detectedAt &&
                transition.occurredAt >= left.transition.occurredAt &&
                transition.occurredAt >= right.transition.occurredAt
              )
            })
            if (!prefix || !conflict)
              return yield* Effect.fail(
                contributionFailure(
                  "The Task seat requires its exact surviving prefix and an owner-signed conflict record covering every retained recovery assertion.",
                ),
              )
          }
          return yield* Effect.void
        }),
      validate: ({
        envelope,
        frontier,
        certifyingKey,
        certifiedAuthor,
        expectedContext,
        ownerMembers,
      }) =>
        Effect.gen(function* () {
          yield* validateSeatRecord({
            envelope,
            frontier,
            decode: decodeFleetSeatTransition,
          })
          const payload = envelope.payload.payload
          if (payload.kind !== "inline")
            return yield* Effect.fail(
              contributionFailure("Seat transition must be retained inline."),
            )
          const transition = decodeFleetSeatTransition(payload.value)
          const removed =
            transition.kind === "begin_recovery"
              ? (transition.successorRemoved ?? transition.holderRemoved)
              : undefined
          if (removed !== undefined) {
            const members = yield* ownerMembers
            const now = new Date(yield* Clock.currentTimeMillis).toISOString()
            if (
              members === undefined ||
              !fleetSeatComputerRemoved(
                members,
                removed.computer.computerId,
                now,
              )
            )
              return yield* Effect.fail(
                new FleetFactAdmissionRegistryError({
                  code: "signature_invalid",
                  message:
                    "A seat recovered from a removed computer must name a computer the owner's member list on this computer shows removed.",
                }),
              )
          }
          if (isFleetSeatRecoveryTransition(transition)) {
            if (
              !verifyFleetSeatRecoveryTransition({
                transition,
                author: certifiedAuthor,
                expectedContext,
                certifyingKey: certifyingKey,
              })
            )
              return yield* Effect.fail(
                new FleetFactAdmissionRegistryError({
                  code: "signature_invalid",
                  message:
                    "A seat recovery must be authored by a computer that was one of the owner's members when it recorded it, under the seat's exact recovery authority.",
                }),
              )
          }
          return yield* Effect.void
        }),
    },
  ]

type SeatChain = {
  readonly initialFact: FleetFactProjectionInput
  readonly head: FleetFactProjectionInput
  readonly seat: FleetSeatEnvelope
  readonly currentTransition: FleetSeatTransition | null
  readonly recovered: TaskSeatRecovery | null
  readonly frontier: Pick<
    FleetFactCurrentObjectProjection["frontier"],
    "lawFrontierDigest" | "observedAt" | "scope"
  >
}

type SeatReadInput = Parameters<
  CurrentTaskFleetSeatDecisionResolverApi["resolve"]
>[0] & {
  readonly objectFamily?: "task" | "folder"
}

type SeatFactReader = Pick<
  FleetFactRepositoryApi,
  | "readSeatFactsFrom"
  | "resolveCurrentObjectProjection"
  | "resolveCurrentObjectFrontier"
>

const SEAT_CHAINS_KEPT = 512

const seatChains = new WeakMap<
  SeatFactReader,
  WeighedCache<string, SeatChain>
>()

function seatChainsOf(repository: SeatFactReader) {
  const known = seatChains.get(repository)
  if (known !== undefined) return known
  const created = makeWeighedCache<string, SeatChain>({
    entries: SEAT_CHAINS_KEPT,
    bytes: Number.POSITIVE_INFINITY,
    weigh: () => 0,
  })
  seatChains.set(repository, created)
  return created
}

function checkSeatRead(frontier: SeatChain["frontier"], input: SeatReadInput) {
  const at = Date.parse(input.at)
  if (canonicalJson(frontier.scope) !== canonicalJson(input.scope))
    return Effect.fail(
      resolverFailure(
        "seat_frontier_stale",
        "The current Task seat requires one exact gap-free frontier for its requested scope.",
      ),
    )
  if (!Number.isFinite(at))
    return Effect.fail(
      resolverFailure(
        "seat_frontier_stale",
        "The current Task seat frontier chronology is invalid.",
      ),
    )
  if (Date.parse(frontier.observedAt) > at + FLEET_AUTHORITY_CLOCK_SKEW_MS)
    return Effect.fail(
      resolverFailure(
        "seat_frontier_future",
        "The Task seat frontier was observed after its evaluation time.",
      ),
    )
  return Effect.void
}

function checkSeatIdentity(chain: SeatChain, input: SeatReadInput) {
  const seat = chain.seat
  return seat.object.family !== (input.objectFamily ?? "task") ||
    seat.object.objectId !== input.taskId ||
    canonicalJson(seat.object.scope) !== canonicalJson(input.scope) ||
    seat.lawFrontier.lawFrontierDigest !==
      (input.lawFrontierDigest ?? chain.frontier.lawFrontierDigest) ||
    chain.frontier.lawFrontierDigest !== seat.lawFrontier.lawFrontierDigest ||
    canonicalJson(chain.frontier.scope) !==
      canonicalJson(seat.lawFrontier.scope) ||
    chain.initialFact.recordRef !== input.taskId
    ? Effect.fail(
        resolverFailure(
          "seat_invalid",
          "The FleetSeatEnvelope does not identify the exact requested Task and scope.",
        ),
      )
    : Effect.void
}

const seatChainBreaks = {
  disconnected: [
    "seat_frontier_stale",
    "The Task seat transition chain is disconnected or stale.",
  ],
  diverged: [
    "seat_ambiguous",
    "The Task seat transition chain diverges at the current frontier.",
  ],
  not_inline: ["seat_invalid", "FleetSeatTransition must be retained inline."],
  not_contract: [
    "seat_invalid",
    "FleetSeatTransition is not an exact current contract.",
  ],
  wrong_writer: [
    "seat_invalid",
    "Fleet seat lifecycle transitions require their exact owner-certified holder or admitted successor.",
  ],
  regressed: [
    "seat_frontier_stale",
    "The Task seat transition chronology regresses.",
  ],
  refused: ["seat_invalid", "The Task seat transition was refused."],
} as const satisfies Record<
  SeatChainBreakReason,
  readonly [CurrentTaskFleetSeatResolverErrorCode, string]
>

function advanceSeatChain(
  chain: SeatChain,
  transitionFacts: ReadonlyArray<FleetFactProjectionInput>,
): Effect.Effect<SeatChain, CurrentTaskFleetSeatResolverError> {
  return walkSeatChain({
    fromFactId: chain.head.factId,
    from: chain.seat,
    transitions: transitionFacts,
    envelopeOf: ({ envelope }) => envelope,
  }).pipe(
    Effect.mapError((broken) => {
      const [code, message] = seatChainBreaks[broken.reason]
      return resolverFailure(
        code,
        broken.refusal === undefined
          ? message
          : `The Task seat transition was refused: ${broken.refusal}.`,
        broken.cause,
      )
    }),
    Effect.map(({ factId, links }) => {
      const linked = links.reduce(
        (current, link) => ({
          ...current,
          head: link.fact,
          seat: link.seat,
          currentTransition: link.transition,
          recovered:
            link.transition.kind === "begin_recovery"
              ? { prior: link.prior, transition: link.transition }
              : current.recovered,
          frontier: {
            ...current.frontier,
            observedAt: link.fact.envelope.payload.observedAt,
          },
        }),
        chain,
      )
      const sealedAt =
        factId === linked.head.factId
          ? undefined
          : transitionFacts.find((fact) => fact.factId === factId)
      return sealedAt === undefined
        ? linked
        : {
            ...linked,
            head: sealedAt,
            frontier: {
              ...linked.frontier,
              observedAt: sealedAt.envelope.payload.observedAt,
            },
          }
    }),
  )
}

function foldSeatChain(repository: SeatFactReader, input: SeatReadInput) {
  return Effect.gen(function* () {
    const projection = yield* repository
      .resolveCurrentObjectProjection({
        scope: input.scope,
        lawFrontierDigest: input.lawFrontierDigest,
        recordFamily: "seat",
        recordRef: input.taskId,
      })
      .pipe(
        Effect.mapError((cause) =>
          resolverFailure(
            cause.code === "projection_missing"
              ? "seat_absent"
              : cause.code === "projection_ambiguous"
                ? "seat_ambiguous"
                : "seat_frontier_stale",
            "The exact current Task-seat projection is unavailable.",
            cause,
          ),
        ),
      )
    if (projection.gaps.length > 0) {
      return yield* Effect.fail(
        resolverFailure(
          "seat_frontier_stale",
          "The current Task seat requires one exact gap-free frontier for its requested scope.",
        ),
      )
    }
    yield* checkSeatRead(projection.frontier, input)
    const initialFacts = projection.objectFacts.filter(
      ({ recordSchemaVersion }) =>
        recordSchemaVersion === FLEET_SEAT_ENVELOPE_SCHEMA_VERSION,
    )
    if (initialFacts.length === 0) {
      return yield* Effect.fail(
        resolverFailure(
          "seat_absent",
          "No initial FleetSeatEnvelope exists for the exact Task.",
        ),
      )
    }
    const initialFact = initialFacts[0]
    if (initialFacts.length !== 1 || initialFact === undefined) {
      return yield* Effect.fail(
        resolverFailure(
          "seat_ambiguous",
          "Multiple initial FleetSeatEnvelope records exist for the exact Task.",
        ),
      )
    }
    const seat = yield* decodeInlineRecord({
      name: "Initial FleetSeatEnvelope",
      projection: initialFact,
      decode: decodeFleetSeatEnvelope,
    })
    if (
      !seatFactWrittenBy(
        initialFact.envelope,
        seat,
        seat.holderComputer.computerId,
      )
    ) {
      return yield* Effect.fail(
        resolverFailure(
          "seat_invalid",
          "Fleet seat birth must be signed by its owner-certified holder.",
        ),
      )
    }
    const birth: SeatChain = {
      initialFact,
      head: initialFact,
      seat,
      currentTransition: null,
      recovered: null,
      frontier: projection.frontier,
    }
    yield* checkSeatIdentity(birth, input)
    const sealed = fleetSeatChainFrom(
      projection.objectFacts.map(({ envelope }) => envelope),
      initialFact.factId,
    )
    const startFact =
      sealed === null
        ? undefined
        : projection.objectFacts.find(
            ({ factId }) => factId === sealed.start.fact.factId,
          )
    const from =
      sealed === null || startFact === undefined
        ? birth
        : { ...birth, head: startFact, seat: sealed.start.checkpoint.seat }
    return yield* advanceSeatChain(
      from,
      projection.objectFacts.filter(
        ({ factId, recordSchemaVersion }) =>
          (recordSchemaVersion === FLEET_SEAT_TRANSITION_SCHEMA_VERSION ||
            recordSchemaVersion === FLEET_SEAT_CHECKPOINT_SCHEMA_VERSION) &&
          (from === birth ||
            (sealed?.built.has(factId) === true &&
              factId !== from.head.factId)),
      ),
    )
  })
}

function extendSeatChain(
  repository: SeatFactReader,
  chain: SeatChain,
  input: SeatReadInput,
) {
  return repository
    .readSeatFactsFrom({
      scope: input.scope,
      recordRef: input.taskId,
      fromFactId: chain.head.factId,
    })
    .pipe(
      Effect.mapError((cause) =>
        resolverFailure(
          "seat_frontier_stale",
          "The Task seat facts admitted since the last read are unavailable.",
          cause,
        ),
      ),
      Effect.flatMap(({ facts, quarantined, foreign }) => {
        const [head, ...later] = facts
        const added = later.filter(
          ({ lawFrontierDigest }) =>
            input.lawFrontierDigest === undefined ||
            lawFrontierDigest === input.lawFrontierDigest,
        )
        if (
          quarantined ||
          head?.factId !== chain.head.factId ||
          added.some(
            (fact) =>
              fact.lawFrontierDigest !== chain.frontier.lawFrontierDigest ||
              fact.recordSchemaVersion !== FLEET_SEAT_TRANSITION_SCHEMA_VERSION,
          )
        )
          return Effect.succeed(Option.none<SeatChain>())
        const advanced =
          added.length === 0
            ? Effect.succeed(Option.some(chain))
            : advanceSeatChain(chain, added).pipe(Effect.option)
        return foreign
          ? advanced.pipe(
              Effect.flatMap((next) =>
                Option.isNone(next)
                  ? Effect.succeed(next)
                  : confirmSeatChain(repository, next.value, input),
              ),
            )
          : advanced
      }),
    )
}

function confirmSeatChain(
  repository: SeatFactReader,
  chain: SeatChain,
  input: SeatReadInput,
) {
  return repository
    .resolveCurrentObjectFrontier({
      scope: input.scope,
      lawFrontierDigest: chain.frontier.lawFrontierDigest,
      recordFamily: "seat",
      recordRef: input.taskId,
      factId: chain.head.factId,
    })
    .pipe(
      Effect.map((current) =>
        current.gaps.length === 0 &&
        current.fact !== null &&
        current.chainHead === chain.head.factId &&
        Date.parse(current.frontier.observedAt) <= Date.parse(input.at)
          ? Option.some<SeatChain>({
              ...chain,
              frontier: {
                ...current.frontier,
                observedAt:
                  chain.head.factId === chain.initialFact.factId
                    ? current.frontier.observedAt
                    : chain.head.envelope.payload.observedAt,
              },
            })
          : Option.none<SeatChain>(),
      ),
      Effect.catch(() => Effect.succeed(Option.none<SeatChain>())),
    )
}

function decideCurrentSeat(chain: SeatChain, input: SeatReadInput) {
  return Effect.gen(function* () {
    yield* checkSeatRead(chain.frontier, input)
    yield* checkSeatIdentity(chain, input)
    const seat = chain.seat
    if (seat.status === "conflicted" && !input.inspectLifecycle) {
      return yield* Effect.fail(
        resolverFailure(
          "seat_conflicted",
          "The exact Task seat is conflicted and cannot authorize placement.",
        ),
      )
    }
    if (!input.inspectLifecycle && seat.status !== "active") {
      return yield* Effect.fail(
        resolverFailure(
          "seat_not_active",
          "The exact Task seat is not active.",
        ),
      )
    }
    const binding = yield* decodeSeatDecisionBinding({
      schemaVersion: SEAT_DECISION_BINDING_SCHEMA_VERSION,
      objectRef: seat.object.objectId,
      recoveryGeneration: seat.recoveryGeneration,
      seatEpoch: seat.epoch,
      authorStreamHead: {
        streamId: chain.head.envelope.payload.stream.streamId,
        authorRef: chain.head.envelope.payload.author.principalId,
        sequence: chain.head.envelope.payload.stream.sequence,
        factRef: chain.head.factId,
      },
      idempotencyIdentity: seat.lastTransitionId,
    }).pipe(
      Effect.mapError((cause) =>
        resolverFailure(
          "seat_invalid",
          "The current Task seat cannot form one exact seat-decision binding.",
          cause,
        ),
      ),
    )
    return {
      seat,
      binding,
      currentTransition: chain.currentTransition,
      recovered: chain.recovered,
    }
  })
}

export function resolveCurrentTaskFleetSeatDecision(
  repository: SeatFactReader,
  input: SeatReadInput,
) {
  return Effect.gen(function* () {
    const chains = seatChainsOf(repository)
    const key = canonicalJson([
      input.scope,
      input.taskId,
      input.lawFrontierDigest ?? null,
    ])
    const known = seatBirthsForked(input.taskId) ? undefined : chains.get(key)
    const extended =
      known === undefined
        ? Option.none<SeatChain>()
        : yield* extendSeatChain(repository, known, input)
    const chain = Option.isSome(extended)
      ? extended.value
      : yield* foldSeatChain(repository, input).pipe(
          Effect.tapError(() => Effect.sync(() => chains.delete(key))),
        )
    chains.set(key, chain)
    return yield* decideCurrentSeat(chain, input)
  })
}

export function rememberSeatBirth(
  repository: SeatFactReader,
  input: {
    readonly fact: FleetFactProjectionInput
    readonly seat: FleetSeatEnvelope
    readonly frontier: SeatChain["frontier"]
  },
) {
  return Effect.sync(() => {
    seatBornOnce(input.seat.object.scope, input.seat.object.objectId)
    const chain: SeatChain = {
      initialFact: input.fact,
      head: input.fact,
      seat: input.seat,
      currentTransition: null,
      recovered: null,
      frontier: input.frontier,
    }
    const chains = seatChainsOf(repository)
    for (const lawFrontierDigest of [null, input.frontier.lawFrontierDigest])
      chains.set(
        canonicalJson([
          input.seat.object.scope,
          input.seat.object.objectId,
          lawFrontierDigest,
        ]),
        chain,
      )
  })
}

function makeCurrentTaskFleetSeatDecisionResolver(
  repository: SeatFactReader,
): CurrentTaskFleetSeatDecisionResolverApi {
  return CurrentTaskFleetSeatDecisionResolver.of({
    resolve: (input) =>
      resolveCurrentTaskFleetSeatDecision(repository, input).pipe(
        Effect.map(({ seat, binding }) => ({ seat, binding })),
      ),
  })
}

const currentTaskFleetSeatDecisionResolverLayer = Layer.effect(
  CurrentTaskFleetSeatDecisionResolver,
  Effect.gen(function* () {
    const repository = yield* FleetFactRepository
    return makeCurrentTaskFleetSeatDecisionResolver(repository)
  }),
)

export type TaskSeatRecovery = {
  readonly prior: FleetSeatEnvelope
  readonly transition: Extract<
    FleetSeatTransition,
    { readonly kind: "begin_recovery" }
  >
}

export type CurrentSeatedObjectFleetDecision = CurrentTaskFleetSeatDecision & {
  readonly currentTransition: FleetSeatTransition | null
  readonly recovered: TaskSeatRecovery | null
}

export function currentRecovery(decision: CurrentSeatedObjectFleetDecision) {
  const recovered = decision.recovered
  return recovered === null ||
    decision.seat.holderComputer.computerId !==
      recovered.transition.targetComputer.computerId ||
    decision.seat.recoveryGeneration <
      recovered.transition.nextRecoveryGeneration
    ? undefined
    : recovered
}

export function setAsideBy(
  decision: CurrentSeatedObjectFleetDecision,
  computerId: string,
) {
  const recovered = currentRecovery(decision)
  return recovered === undefined ||
    decision.seat.holderComputer.computerId === computerId ||
    (recovered.transition.holderRemoved !== undefined &&
      recovered.prior.holderComputer.computerId === computerId)
    ? undefined
    : recovered
}

export function seatTakenOver(decision: CurrentSeatedObjectFleetDecision) {
  const recovered = decision.recovered
  return recovered === null ||
    recovered.prior.status !== "active" ||
    recovered.transition.holderRemoved !== undefined ||
    recovered.prior.holderComputer.computerId ===
      recovered.transition.targetComputer.computerId ||
    decision.seat.holderComputer.computerId !==
      recovered.transition.targetComputer.computerId ||
    decision.seat.recoveryGeneration !==
      recovered.transition.nextRecoveryGeneration
    ? undefined
    : recovered
}

export function seatRecoveredFromRemoved(
  decision: CurrentSeatedObjectFleetDecision,
) {
  const recovered = decision.recovered
  return recovered === null ||
    (recovered.prior.status === "parked"
      ? recovered.transition.successorRemoved === undefined
      : recovered.transition.holderRemoved === undefined) ||
    decision.seat.holderComputer.computerId !==
      recovered.transition.targetComputer.computerId ||
    decision.seat.recoveryGeneration !==
      recovered.transition.nextRecoveryGeneration
    ? undefined
    : recovered
}

export const currentTaskFleetSeatResolverLayer =
  currentTaskFleetSeatDecisionResolverLayer
