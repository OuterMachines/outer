import {
  PEER_PROTOCOL_HEADER,
  PEER_PROTOCOL_OLDEST,
  PEER_PROTOCOL_RANGE_HEADER,
  PEER_PROTOCOL_VERSION,
  type PairedComputerUpdate,
  type PeerProtocolRefusal,
  PeerProtocolRefusalSchema,
  PeerProtocolVersionSchema,
} from "@outer/gate/contracts/computer-pairing"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { and, gt, isNotNull } from "drizzle-orm"
import { Clock, Data, Effect, Option, Schema } from "effect"
import { publishRecordsChanges } from "#outer/journal/records-admitted"
import { outerCommandOutbox } from "#outer/database/command-outbox-schema"

type PeerProtocolRange = {
  readonly oldest: number
  readonly newest: number
}

const SPOKEN: PeerProtocolRange = {
  oldest: PEER_PROTOCOL_OLDEST,
  newest: PEER_PROTOCOL_VERSION,
}

export class PeerProtocolRefused extends Data.TaggedError(
  "PeerProtocolRefused",
)<{
  readonly message: string
  readonly refusal: PeerProtocolRefusal
}> {}

type HeardProtocol = {
  readonly range: PeerProtocolRange
  readonly since: string
}

const heardProtocols = new WeakMap<object, Map<string, HeardProtocol>>()

type PeerHeardNewerListener = (
  peerComputerId: string,
  range: PeerProtocolRange,
) => Effect.Effect<void>

const heardNewerListeners = new WeakMap<object, PeerHeardNewerListener>()

export function whenPeerHeardNewer(
  database: SqliteGatewayDatabaseService,
  listener: PeerHeardNewerListener,
) {
  heardNewerListeners.set(database.db, listener)
}

function heardOn(database: SqliteGatewayDatabaseService) {
  const known = heardProtocols.get(database.db)
  if (known !== undefined) return known
  const created = new Map<string, HeardProtocol>()
  heardProtocols.set(database.db, created)
  return created
}

export function peerProtocolRefusedInCause(cause: unknown) {
  let current = cause
  for (let depth = 0; depth < 8; depth++) {
    if (current instanceof PeerProtocolRefused) return Option.some(current)
    if (!(current instanceof Error)) return Option.none<PeerProtocolRefused>()
    current = current.cause
  }
  return Option.none<PeerProtocolRefused>()
}

const decodeVersionNumber = Schema.decodeUnknownOption(
  PeerProtocolVersionSchema,
)

const decodeVersion = (stated: string | undefined) =>
  decodeVersionNumber(Number(stated))

function statedRange(
  version: number,
  range: string | undefined,
): PeerProtocolRange {
  const [oldest, newest] = (range ?? "").split("-").map(decodeVersion)
  return oldest !== undefined &&
    newest !== undefined &&
    Option.isSome(oldest) &&
    Option.isSome(newest) &&
    oldest.value <= version &&
    version <= newest.value
    ? { oldest: oldest.value, newest: newest.value }
    : { oldest: version, newest: version }
}

function commonPeerProtocol(left: PeerProtocolRange, right: PeerProtocolRange) {
  const newest = Math.min(left.newest, right.newest)
  return newest >= Math.max(left.oldest, right.oldest)
    ? Option.some(newest)
    : Option.none<number>()
}

function spokenText() {
  return SPOKEN.oldest === SPOKEN.newest
    ? `peer protocol ${SPOKEN.newest}`
    : `peer protocols ${SPOKEN.oldest} to ${SPOKEN.newest}`
}

function refusalBetween(input: {
  readonly answering: { readonly computerId: string; readonly protocol: number }
  readonly asking: { readonly computerId: string; readonly protocol: number }
  readonly shared: number | undefined
}): PeerProtocolRefusal {
  const older =
    input.asking.protocol < input.answering.protocol
      ? input.asking
      : input.answering
  return {
    code: "peer_protocol_mismatch",
    message:
      input.shared === undefined
        ? `Computer ${input.asking.computerId} speaks peer protocol ${input.asking.protocol} and computer ${input.answering.computerId} speaks peer protocol ${input.answering.protocol}, so this request needs an update on computer ${older.computerId}.`
        : `Computer ${input.asking.computerId} asked at peer protocol ${input.asking.protocol}, which computer ${input.answering.computerId} does not speak; both speak ${input.shared}, so it asks again at ${input.shared}.`,
    answering: input.answering,
    asking: input.asking,
    update: { computerId: older.computerId },
  }
}

function updateMessage(input: {
  readonly paired: PeerProtocolRange
  readonly name: string
}) {
  return input.paired.newest < SPOKEN.oldest
    ? `Update Outer on ${input.name}: it speaks peer protocol ${input.paired.newest} and this computer speaks ${spokenText()}. They cannot use services that require a shared peer protocol until then.`
    : `Update Outer on this computer: ${input.name} speaks peer protocol ${input.paired.oldest} or newer and this computer speaks ${spokenText()}. They cannot use services that require a shared peer protocol until then.`
}

export function peerProtocolRefusalSentence(
  refused: PeerProtocolRefused,
  peer: { readonly computerId: string; readonly name: string },
) {
  const { answering, asking, update } = refused.refusal
  const theirs = answering.computerId === peer.computerId ? answering : asking
  const ours = theirs === answering ? asking : answering
  return update.computerId === peer.computerId
    ? `Update Outer on ${peer.name}: it speaks peer protocol ${theirs.protocol} and this computer speaks peer protocol ${ours.protocol}. They cannot use services that require a shared peer protocol until then.`
    : `Update Outer on this computer: ${peer.name} speaks peer protocol ${theirs.protocol} and this computer speaks peer protocol ${ours.protocol}. They cannot use services that require a shared peer protocol until then.`
}

function makeParkedCommandsDue(database: SqliteGatewayDatabaseService) {
  return Effect.gen(function* () {
    const at = new Date(yield* Clock.currentTimeMillis).toISOString()
    yield* database.db
      .update(outerCommandOutbox)
      .set({ nextAttemptAt: at })
      .where(
        and(
          gt(outerCommandOutbox.nextAttemptAt, at),
          isNotNull(outerCommandOutbox.lastError),
        ),
      )
      .run()
  }).pipe(
    Effect.catch((cause) =>
      Effect.logWarning(
        "Commands held for a paired computer's update could not be made due; each waits for its own wake.",
        { cause },
      ),
    ),
  )
}

const channelHints = new WeakMap<object, Map<string, HeardProtocol>>()

export const noteChannelGap = (
  database: SqliteGatewayDatabaseService,
  computer: string,
  range: PeerProtocolRange,
) =>
  Effect.gen(function* () {
    if (peerProtocolGap(database, computer) !== "none") return
    const hints =
      channelHints.get(database.db) ?? new Map<string, HeardProtocol>()
    const prior = hints.get(computer)
    if (
      prior?.range.oldest === range.oldest &&
      prior.range.newest === range.newest
    )
      return
    hints.set(computer, {
      range,
      since: new Date(yield* Clock.currentTimeMillis).toISOString(),
    })
    channelHints.set(database.db, hints)
    yield* publishRecordsChanges(database, [{ scope: "computers" }])
  })

export const confirmedChannelProtocol = (
  database: SqliteGatewayDatabaseService,
  computer: string,
  range: PeerProtocolRange,
) =>
  Option.isSome(commonPeerProtocol(SPOKEN, range)) &&
  (channelHints.get(database.db)?.has(computer) ||
    peerProtocolGap(database, computer) !== "none")
    ? hear(database, computer, range)
    : Effect.void

function hear(
  database: SqliteGatewayDatabaseService,
  peerComputerId: string,
  range: PeerProtocolRange,
) {
  return Effect.gen(function* () {
    const heard = heardOn(database)
    const prior = heard.get(peerComputerId)
    const compatible = Option.isSome(commonPeerProtocol(SPOKEN, range))
    const cleared =
      compatible &&
      channelHints.get(database.db)?.delete(peerComputerId) === true
    const newer =
      range.oldest > SPOKEN.newest
        ? heardNewerListeners.get(database.db)
        : undefined
    if (
      prior?.range.oldest === range.oldest &&
      prior.range.newest === range.newest
    ) {
      if (cleared)
        yield* publishRecordsChanges(database, [{ scope: "computers" }])
      if (newer !== undefined) yield* newer(peerComputerId, range)
      return
    }
    heard.set(peerComputerId, {
      range,
      since: new Date(yield* Clock.currentTimeMillis).toISOString(),
    })
    if (
      cleared ||
      !compatible ||
      (prior !== undefined &&
        Option.isNone(commonPeerProtocol(SPOKEN, prior.range)))
    )
      yield* publishRecordsChanges(database, [{ scope: "computers" }])
    if (compatible) {
      yield* makeParkedCommandsDue(database)
      return
    }
    yield* Effect.logWarning(
      updateMessage({ paired: range, name: `Computer ${peerComputerId}` }),
      { peerComputerId, oldest: range.oldest, newest: range.newest },
    )
    if (newer !== undefined) yield* newer(peerComputerId, range)
  })
}

export type PeerProtocolGap = "none" | "paired-older" | "paired-newer"

export function peerProtocolGap(
  database: SqliteGatewayDatabaseService,
  peerComputerId: string,
): PeerProtocolGap {
  const heard = heardOn(database).get(peerComputerId)
  if (
    heard === undefined ||
    Option.isSome(commonPeerProtocol(SPOKEN, heard.range))
  )
    return "none"
  return heard.range.newest < SPOKEN.oldest ? "paired-older" : "paired-newer"
}

export function peerGapSentence(
  database: SqliteGatewayDatabaseService,
  peer: { readonly computerId: string; readonly name: string },
): string | undefined {
  const gap = peerProtocolGap(database, peer.computerId)
  return gap === "paired-older"
    ? `Update Outer on ${peer.name}: it speaks an older peer protocol than this computer. They cannot use services that require a shared peer protocol until then.`
    : gap === "paired-newer"
      ? `Update Outer on this computer: ${peer.name} speaks a newer peer protocol. They cannot use services that require a shared peer protocol until then.`
      : undefined
}

export function peerHeard(
  database: SqliteGatewayDatabaseService,
  peerComputerId: string,
) {
  const heard = heardOn(database).get(peerComputerId)
  return (
    heard !== undefined &&
    Option.isSome(commonPeerProtocol(SPOKEN, heard.range))
  )
}

export function peerRefused(
  database: SqliteGatewayDatabaseService,
  peerComputerId: string,
) {
  const heard = heardOn(database).get(peerComputerId)
  return (
    heard !== undefined &&
    Option.isNone(commonPeerProtocol(SPOKEN, heard.range))
  )
}

function agreedOn(
  database: SqliteGatewayDatabaseService,
  peerComputerId: string,
): number {
  const heard = heardOn(database).get(peerComputerId)
  return heard === undefined
    ? SPOKEN.newest
    : Option.getOrElse(
        commonPeerProtocol(SPOKEN, heard.range),
        () => SPOKEN.newest,
      )
}

export function peerProtocolInUse(
  database: SqliteGatewayDatabaseService,
  peerComputerId: string,
): number {
  return agreedOn(database, peerComputerId)
}

export function atAgreedPeerProtocol<A, E, R>(
  database: SqliteGatewayDatabaseService,
  peerComputerId: string,
  exchange: (agreed: number) => Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> {
  return Effect.suspend(() => {
    const agreed = agreedOn(database, peerComputerId)
    return exchange(agreed).pipe(
      Effect.catchIf(
        (cause) =>
          Option.isSome(peerProtocolRefusedInCause(cause)) &&
          peerHeard(database, peerComputerId) &&
          agreedOn(database, peerComputerId) !== agreed,
        () => exchange(agreedOn(database, peerComputerId)),
      ),
    )
  })
}

export function askedPeerProtocol(
  headers: Readonly<Record<string, string | undefined>>,
): number {
  return Option.getOrElse(
    Option.filter(
      decodeVersion(headers[PEER_PROTOCOL_HEADER]),
      (version) => SPOKEN.oldest <= version && version <= SPOKEN.newest,
    ),
    () => SPOKEN.newest,
  )
}

export function peerProtocolHeaders(agreed: number) {
  return {
    [PEER_PROTOCOL_HEADER]: String(agreed),
    [PEER_PROTOCOL_RANGE_HEADER]: `${SPOKEN.oldest}-${SPOKEN.newest}`,
  }
}

export function answerPeerProtocol<E, R>(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly headers: Readonly<Record<string, string | undefined>>
  readonly asking: string
  readonly answering: Effect.Effect<string, E, R>
}) {
  return Effect.gen(function* () {
    const decodedVersion = decodeVersion(input.headers[PEER_PROTOCOL_HEADER])
    const version = Option.getOrElse(decodedVersion, () => 0)
    const rangeHeader = answeredRange(input.headers[PEER_PROTOCOL_RANGE_HEADER])
    const stated = statedRange(
      version,
      input.headers[PEER_PROTOCOL_RANGE_HEADER],
    )
    if (Option.isSome(decodedVersion) || rangeHeader !== undefined)
      yield* hear(input.database, input.asking, stated)
    if (SPOKEN.oldest <= version && version <= SPOKEN.newest) return null
    const shared = Option.getOrUndefined(commonPeerProtocol(SPOKEN, stated))
    return refusalBetween({
      answering: {
        computerId: yield* input.answering,
        protocol: SPOKEN.newest,
      },
      asking: { computerId: input.asking, protocol: version },
      shared,
    })
  })
}

export function askPeerProtocol(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly peerComputerId: string
  readonly localComputerId: string
}) {
  return Effect.suspend(() => {
    const heard = heardOn(input.database).get(input.peerComputerId)
    if (
      heard === undefined ||
      Option.isSome(commonPeerProtocol(SPOKEN, heard.range))
    )
      return Effect.void
    const refusal = refusalBetween({
      answering: {
        computerId: input.peerComputerId,
        protocol: heard.range.newest,
      },
      asking: { computerId: input.localComputerId, protocol: SPOKEN.newest },
      shared: undefined,
    })
    return Effect.fail(
      new PeerProtocolRefused({ message: refusal.message, refusal }),
    )
  })
}

export const PEER_PROTOCOL_ANSWERED_RANGE = `${SPOKEN.oldest}-${SPOKEN.newest}`

export function heardOnPairing(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly peerComputerId: string
  readonly headers: Readonly<Record<string, string | undefined>>
}) {
  const range = answeredRange(input.headers[PEER_PROTOCOL_RANGE_HEADER])
  return range === undefined
    ? Effect.void
    : hear(input.database, input.peerComputerId, range)
}

function answeredRange(
  stated: string | undefined,
): PeerProtocolRange | undefined {
  const [oldest, newest] = (stated ?? "").split("-").map(decodeVersion)
  return oldest !== undefined &&
    newest !== undefined &&
    Option.isSome(oldest) &&
    Option.isSome(newest) &&
    oldest.value <= newest.value
    ? { oldest: oldest.value, newest: newest.value }
    : undefined
}

export function heardPeerProtocol(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly peerComputerId: string
  readonly status: number
  readonly headers?: Readonly<Record<string, string | undefined>>
  readonly body: Effect.Effect<string, unknown>
}) {
  return Effect.gen(function* () {
    if (input.status !== 426) {
      const range = answeredRange(input.headers?.[PEER_PROTOCOL_RANGE_HEADER])
      if (range !== undefined)
        yield* hear(input.database, input.peerComputerId, range)
      return
    }
    const refusal = yield* input.body.pipe(
      Effect.flatMap(
        Schema.decodeUnknownEffect(
          Schema.fromJsonString(PeerProtocolRefusalSchema),
        ),
      ),
      Effect.option,
    )
    if (Option.isNone(refusal)) return
    const answered = refusal.value.answering.protocol
    const asked = refusal.value.asking.protocol
    const known = heardOn(input.database).get(input.peerComputerId)
    const stated = answeredRange(input.headers?.[PEER_PROTOCOL_RANGE_HEADER])
    yield* hear(
      input.database,
      input.peerComputerId,
      stated ??
        (known !== undefined &&
        known.range.newest === answered &&
        (asked < known.range.oldest || asked > known.range.newest)
          ? known.range
          : { oldest: answered, newest: answered }),
    )
    yield* Effect.fail(
      new PeerProtocolRefused({
        message: refusal.value.message,
        refusal: refusal.value,
      }),
    )
  })
}

export function pairedComputerUpdate(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly peer: { readonly computerId: string; readonly displayName: string }
}): PairedComputerUpdate | undefined {
  const confirmed = heardOn(input.database).get(input.peer.computerId)
  const heard =
    confirmed !== undefined &&
    Option.isNone(commonPeerProtocol(SPOKEN, confirmed.range))
      ? confirmed
      : channelHints.get(input.database.db)?.get(input.peer.computerId)
  if (heard === undefined) return undefined
  return {
    computer: heard.range.newest < SPOKEN.oldest ? "paired" : "this",
    thisProtocol: SPOKEN.newest,
    pairedProtocol: heard.range.newest,
    message: updateMessage({
      paired: heard.range,
      name: input.peer.displayName,
    }),
    since: heard.since,
  }
}
