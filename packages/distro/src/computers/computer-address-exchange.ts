import { PEER_PROTOCOL_VERSION } from "@outer/gate/contracts/computer-pairing"
import { createHash, X509Certificate } from "node:crypto"
import { connect } from "node:tls"
import {
  COMPUTER_ADDRESSES_PEER_PATH,
  COMPUTER_ADDRESSES_SCHEMA_VERSION,
  COMPUTER_ADDRESSES_SIGNED_PATH,
  COMPUTER_TLS_SERVER_NAME,
  type ComputerAddressesPayload,
  type SignedComputerAddresses,
} from "@outer/gate/contracts/computer-addresses"
import { FleetEd25519Verifier } from "@outer/gate/contracts/fleet-fact"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { getTableName } from "drizzle-orm"
import { canonicalJson } from "@outer/utils/canonical-json"
import {
  Cause,
  Clock,
  Context,
  Data,
  Effect,
  Option,
  Queue,
  Schema,
  Semaphore,
  Stream,
} from "effect"
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http"
import { NO_DUE_TIME, watchTableWrites } from "#outer/database/table-writes"
import { publishRecordsChanges } from "#outer/journal/records-admitted"
import { outerPairedComputers } from "#outer/database/identity-auth-schema"
import {
  PeerDial,
  type PeerConnectOptions,
  type PeerRecovery,
  type PeerTls,
} from "#outer/fleet/peer-dial"
import { makePeerRetries, type PeerRetries } from "#outer/fleet/peer-retry"
import {
  askPeerProtocol,
  atAgreedPeerProtocol,
  heardPeerProtocol,
  peerProtocolHeaders,
} from "#outer/fleet/peer-protocol"
import type { GatewayPairedComputer } from "#outer/gateway/http/types"
import {
  heldComputerTls,
  networkOptionsSettled,
} from "#outer/network-options/service"
import {
  ComputerAddresses,
  computerAddressEntries,
  computerAddressesDigest,
  computerAddressListDigest,
} from "#outer/computers/computer-addresses"
import { onGatewayTwinStayed } from "#outer/fleet/gateway-instance"
import { gatewayIsStopping } from "#outer/runtime/gateway-started"
import {
  ComputerKeyService,
  verifyComputerStatement,
} from "#outer/computers/computer-key"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import { pairingSettling } from "#outer/computers/pairing-settles"
import { messageFromUnknown } from "#outer/shared/message-from-unknown"
import { makeFailedOutboxDue } from "#outer/journal/command-outbox"
import {
  decodePeerAnswerText,
  decodePeerMessageTextOption,
  peerWireForOlder,
} from "@outer/gate/contracts/peer-wire"

const EXCHANGE_WITHIN = "20 seconds"
const EXCHANGE_CONCURRENCY = 4
const UNRECOGNIZED_FIRST_MS = 30_000
const UNRECOGNIZED_LAST_MS = 600_000
const EXCHANGE_SPACING_MS = 5_000
const EXCHANGE_RETRY_FIRST_MS = 5_000
const EXCHANGE_RETRY_LAST_MS = 20_000

export class ComputerAddressesRefused extends Data.TaggedError(
  "ComputerAddressesRefused",
)<{ readonly message: string }> {}

export class ComputerAddressesUnrecognized extends Data.TaggedError(
  "ComputerAddressesUnrecognized",
)<{ readonly message: string }> {}

type UnrecognizedBy = {
  readonly message: string
  readonly since: number
  readonly retryAt: number
  readonly gap: number
}

type HeldDocument = {
  readonly digest: string
  readonly floor: number
  readonly signed: SignedComputerAddresses
}

type ExchangeState = {
  document: HeldDocument | null
  floor: number
  settled: boolean
  readonly localLock: Semaphore.Semaphore
  readonly delivered: Map<string, number>
  readonly unrecognizedBy: Map<string, UnrecognizedBy>
  readonly retries: PeerRetries
}

const ComputerAddressExchangeState = Context.Reference<ExchangeState>(
  "@outer/distro/ComputerAddressExchangeState",
  {
    defaultValue: () => ({
      document: null,
      floor: 0,
      settled: false,
      localLock: Semaphore.makeUnsafe(1),
      delivered: new Map(),
      unrecognizedBy: new Map(),
      retries: makePeerRetries(),
    }),
  },
)

const parsesAsCertificate = Option.liftThrowable(
  (der: string) => new X509Certificate(Buffer.from(der, "base64")),
)

export const localComputerAddresses = Effect.gen(function* () {
  const state = yield* ComputerAddressExchangeState
  return yield* Semaphore.withPermit(
    state.localLock,
    Effect.gen(function* () {
      if (!state.settled) {
        yield* networkOptionsSettled
        state.settled = true
      }
      if (state.document !== null && (yield* gatewayIsStopping))
        return state.document.signed
      const listed = computerAddressEntries(
        yield* (yield* ComputerAddresses).current,
      )
      const tls = yield* heldComputerTls
      const wantsCertificate = listed.some(
        (entry) => entry.trust === "pinned-certificate",
      )
      const certificate =
        wantsCertificate && Option.isSome(tls)
          ? yield* tls.value.certificate.pipe(Effect.option)
          : Option.none()
      const entries = Option.isSome(certificate)
        ? listed
        : listed.filter((entry) => entry.trust !== "pinned-certificate")
      const digest = computerAddressListDigest(
        entries,
        Option.match(certificate, {
          onNone: () => null,
          onSome: ({ sha256 }) => sha256,
        }),
      )
      const held = state.document
      if (held !== null && held.digest === digest && held.floor === state.floor)
        return held.signed
      const fallback =
        Math.max(
          state.floor,
          held === null ? 0 : held.signed.payload.generation,
        ) + 1
      const generation = Option.isSome(tls)
        ? yield* tls.value
            .generationFor({ digest, above: state.floor })
            .pipe(Effect.orElseSucceed(() => fallback))
        : fallback
      const keys = yield* ComputerKeyService
      const current = yield* keys.current()
      const payload: ComputerAddressesPayload = {
        schemaVersion: COMPUTER_ADDRESSES_SCHEMA_VERSION,
        computer: { computerId: current.computer.computerId },
        keyId: current.computerKey.keyId,
        generation,
        issuedAt: new Date(yield* Clock.currentTimeMillis).toISOString(),
        certificate: Option.match(certificate, {
          onNone: () => null,
          onSome: ({ der, sha256 }) => ({ der, sha256 }),
        }),
        addresses: entries,
      }
      const signed: SignedComputerAddresses = {
        payload,
        signature: yield* keys.sign(payload),
      }
      state.document = { digest, floor: state.floor, signed }
      yield* Effect.logInfo(
        `This computer's address list is at generation ${generation}: ${entries.length === 0 ? "no addresses" : entries.map((entry) => entry.url).join(", ")}.`,
      ).pipe(
        Effect.annotateLogs({
          event: "computers.addresses_signed",
          generation,
          addresses: entries.length,
        }),
      )
      return signed
    }),
  )
})

export const verifyPeerComputerAddresses = (
  pair: {
    readonly peer: { readonly computerId: string }
    readonly peerKey: GatewayPairedComputer["peerKey"]
  },
  document: SignedComputerAddresses,
) =>
  Effect.gen(function* () {
    const { payload } = document
    if (
      payload.computer.computerId !== pair.peer.computerId ||
      payload.keyId !== pair.peerKey.keyId
    )
      return false
    if (payload.certificate !== null) {
      const der = payload.certificate.der
      if (Option.isNone(parsesAsCertificate(der))) return false
      if (
        createHash("sha256")
          .update(Buffer.from(der, "base64"))
          .digest("hex") !== payload.certificate.sha256
      )
        return false
    }
    return yield* verifyComputerStatement({
      verifier: yield* FleetEd25519Verifier,
      computerKey: pair.peerKey,
      value: payload,
      signature: document.signature,
    })
  })

const commandsForReachedComputerTriedAgain = Effect.serviceOption(
  SqliteGatewayDatabase,
).pipe(
  Effect.flatMap((database) =>
    Option.isNone(database)
      ? Effect.void
      : makeFailedOutboxDue(database.value).pipe(
          Effect.catch((cause) =>
            Effect.logInfo(
              "The commands that waited for a paired computer to take this computer in are tried again at their own time.",
              { cause },
            ),
          ),
        ),
  ),
)

const recognisedBy = (state: ExchangeState, pairId: string) =>
  state.unrecognizedBy.delete(pairId)
    ? commandsForReachedComputerTriedAgain
    : Effect.void

export const holdPeerComputerAddresses = (
  pair: GatewayPairedComputer,
  document: SignedComputerAddresses,
) =>
  Effect.gen(function* () {
    const stored = pair.peerAddresses ?? null
    const generation = document.payload.generation
    if (stored !== null) {
      if (generation < stored.payload.generation)
        return stored.payload.generation
      if (
        generation === stored.payload.generation &&
        (canonicalJson({ ...stored.payload, issuedAt: null }) ===
          canonicalJson({ ...document.payload, issuedAt: null }) ||
          document.payload.issuedAt <= stored.payload.issuedAt)
      )
        return generation
    }
    const updated =
      yield* (yield* OuterComputerPairingRepository).updatePairedComputerAddresses(
        {
          pairId: pair.pairId,
          addresses: document,
          updatedAt: new Date(yield* Clock.currentTimeMillis).toISOString(),
        },
      )
    if (updated === null) return stored?.payload.generation ?? null
    if (stored === null) yield* commandsForReachedComputerTriedAgain
    yield* Effect.logInfo(
      `Outer holds ${pair.peer.displayName}'s address list at generation ${generation}: ${document.payload.addresses.length === 0 ? "no addresses" : document.payload.addresses.map((entry) => entry.url).join(", ")}.`,
    ).pipe(
      Effect.annotateLogs({
        event: "computers.peer_addresses_held",
        pairId: pair.pairId,
        generation,
        addresses: document.payload.addresses.length,
      }),
    )
    return generation
  })

const refuse = (message: string) => new ComputerAddressesRefused({ message })

const decodeReply = decodePeerAnswerText("computer-addresses.reply")

const firstContactConnection = (tls: PeerTls | undefined): PeerConnectOptions =>
  tls === undefined ? {} : { tls }

type ExchangePair = Pick<
  GatewayPairedComputer,
  "pairId" | "peer" | "peerKey" | "peerGatewayUrl" | "peerAddresses"
>

const sendComputerAddresses = (
  pair: ExchangePair,
  document: SignedComputerAddresses,
  firstContactTls: PeerTls | undefined,
) => {
  return SqliteGatewayDatabase.pipe(
    Effect.flatMap((database) =>
      atAgreedPeerProtocol(database, pair.peer.computerId, (agreed) =>
        sendComputerAddressesAt(pair, document, firstContactTls, agreed),
      ),
    ),
  )
}

const sendComputerAddressesAt = (
  pair: ExchangePair,
  document: SignedComputerAddresses,
  firstContactTls: PeerTls | undefined,
  agreed: number,
) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const keys = yield* ComputerKeyService
    yield* askPeerProtocol({
      database,
      peerComputerId: pair.peer.computerId,
      localComputerId: document.payload.computer.computerId,
    })
    const request = yield* HttpClientRequest.bodyJson(
      peerWireForOlder("computer-addresses.request", agreed, {
        publish: document,
      }),
    )(
      HttpClientRequest.post(COMPUTER_ADDRESSES_PEER_PATH, {
        headers: {
          ...peerProtocolHeaders(agreed),
          authorization: yield* keys.authorization(pair),
          "accept-encoding": "identity",
        },
      }),
    )
    const http = yield* HttpClient.HttpClient
    const response = yield* (yield* PeerDial)
      .executeFirstContact(http, pair, request)
      .pipe(
        Effect.provideService(FetchHttpClient.RequestInit, {
          redirect: "manual",
          credentials: "omit",
          cache: "no-store",
          ...firstContactConnection(firstContactTls),
        }),
        Effect.timeout(EXCHANGE_WITHIN),
      )
    const text = yield* response.text
    yield* heardPeerProtocol({
      database,
      peerComputerId: pair.peer.computerId,
      status: response.status,
      headers: response.headers,
      body: Effect.succeed(text),
    })
    if (response.status === 401)
      return yield* new ComputerAddressesUnrecognized({
        message: `${pair.peer.displayName} does not recognise this computer: it answered 401 to this computer's addresses, so the two cannot reach each other until it holds this pairing.`,
      })
    if (response.status !== 200)
      return yield* refuse(
        `${pair.peer.displayName} answered ${response.status} to this computer's addresses: ${text.slice(0, 256)}`,
      )
    const reply = (yield* decodeReply(text, agreed)).data
    if (!(yield* verifyPeerComputerAddresses(pair, reply.addresses)))
      return yield* refuse(
        `${pair.peer.displayName} answered with addresses its key did not sign.`,
      )
    return reply
  }).pipe(Effect.provide(FetchHttpClient.layer))

const UNVERIFIED_READ_WITHIN_MS = 5_000
const UNVERIFIED_READ_MAXIMUM_BYTES = 256 * 1024

type UnverifiedRead =
  | { readonly kind: "same" }
  | {
      readonly kind: "read"
      readonly status: number
      readonly body: string
      readonly presentedSha256: string
    }

const HttpHeadSchema = Schema.Struct({
  status: Schema.Int,
  chunked: Schema.Boolean,
})

function httpHead(head: string) {
  const [statusLine = "", ...headers] = head.split("\r\n")
  const status = Number(statusLine.split(" ")[1])
  return Schema.decodeUnknownOption(HttpHeadSchema)({
    status,
    chunked: headers.some((line) =>
      /^transfer-encoding:\s*chunked\s*$/iu.test(line),
    ),
  })
}

function unchunked(body: Buffer) {
  const parts: Array<Buffer> = []
  let offset = 0
  while (offset < body.length) {
    const end = body.indexOf("\r\n", offset)
    if (end < 0) return Option.none<Buffer>()
    const sizeText = (
      body.subarray(offset, end).toString("latin1").split(";")[0] ?? ""
    ).trim()
    if (!/^[0-9a-f]+$/iu.test(sizeText)) return Option.none<Buffer>()
    const size = Number.parseInt(sizeText, 16)
    if (!Number.isSafeInteger(size) || size < 0) return Option.none<Buffer>()
    if (size === 0) return Option.some(Buffer.concat(parts))
    const dataStart = end + 2
    const dataEnd = dataStart + size
    if (
      dataEnd + 2 > body.length ||
      body[dataEnd] !== 0x0d ||
      body[dataEnd + 1] !== 0x0a
    )
      return Option.none<Buffer>()
    parts.push(body.subarray(dataStart, dataEnd))
    offset = dataEnd + 2
  }
  return Option.none<Buffer>()
}

const readUnverifiedComputerAddresses = (input: {
  readonly origin: string
  readonly heldSha256: string | null
}) =>
  Effect.callback<UnverifiedRead, ComputerAddressesRefused>((resume) => {
    const url = new URL(input.origin)
    const chunks: Array<Buffer> = []
    let received = 0
    let presentedSha256: string | null = null
    const socket = connect({
      host: url.hostname.replace(/^\[|\]$/gu, ""),
      port: Number(url.port === "" ? 443 : url.port),
      servername: COMPUTER_TLS_SERVER_NAME,
      rejectUnauthorized: false,
    })
    const fail = (message: string) => {
      clearTimeout(timer)
      socket.destroy()
      resume(Effect.fail(refuse(message)))
    }
    const timer = setTimeout(
      () =>
        fail(
          `${input.origin} did not answer within ${UNVERIFIED_READ_WITHIN_MS} ms`,
        ),
      UNVERIFIED_READ_WITHIN_MS,
    )
    socket.once("secureConnect", () => {
      const rawCert = socket.getPeerCertificate().raw
      if (!Buffer.isBuffer(rawCert) || rawCert.length === 0) {
        fail(`${input.origin} presented no TLS certificate`)
        return
      }
      const presented = createHash("sha256").update(rawCert).digest("hex")
      if (presented === input.heldSha256) {
        clearTimeout(timer)
        socket.end()
        resume(Effect.succeed({ kind: "same" }))
        return
      }
      presentedSha256 = presented
      socket.write(
        `GET ${COMPUTER_ADDRESSES_SIGNED_PATH} HTTP/1.1\r\nHost: ${url.host}\r\nAccept: application/json\r\nAccept-Encoding: identity\r\nConnection: close\r\n\r\n`,
      )
    })
    socket.on("data", (chunk: Buffer) => {
      received += chunk.length
      if (received > UNVERIFIED_READ_MAXIMUM_BYTES) {
        fail(`${input.origin} answered with more than an address list`)
        return
      }
      chunks.push(chunk)
    })
    socket.once("error", (error: Error) => fail(error.message))
    socket.once("end", () => {
      clearTimeout(timer)
      const response = Buffer.concat(chunks)
      const split = response.indexOf("\r\n\r\n")
      const head =
        split < 0
          ? Option.none()
          : httpHead(response.subarray(0, split).toString("latin1"))
      if (presentedSha256 === null || Option.isNone(head)) {
        resume(Effect.fail(refuse(`${input.origin} did not answer in HTTP`)))
        return
      }
      const raw = response.subarray(split + 4)
      const body = head.value.chunked ? unchunked(raw) : Option.some(raw)
      if (Option.isNone(body)) {
        resume(Effect.fail(refuse(`${input.origin} did not answer in HTTP`)))
        return
      }
      resume(
        Effect.succeed({
          kind: "read",
          status: head.value.status,
          body: body.value.toString("utf8"),
          presentedSha256,
        }),
      )
    })
    return Effect.sync(() => {
      clearTimeout(timer)
      socket.destroy()
    })
  })

const decodeSignedAddresses = decodePeerMessageTextOption(
  "computer-addresses.signed",
)

const shortSha = (sha256: string) => `${sha256.slice(0, 16)}…`

const judgeRecoveredAddresses = (input: {
  readonly pair: GatewayPairedComputer
  readonly read: Extract<UnverifiedRead, { readonly kind: "read" }>
}) =>
  Effect.gen(function* () {
    const { pair, read } = input
    const name = pair.peer.displayName
    if (read.status !== 200)
      return {
        refused: `it answered ${read.status} when asked for its address list`,
      } as const
    const decoded = decodeSignedAddresses(read.body, PEER_PROTOCOL_VERSION)
    if (Option.isNone(decoded))
      return {
        refused: "what it gave as its address list could not be read",
      } as const
    const document = decoded.value
    const held = pair.peerAddresses ?? null
    if (
      document.payload.computer.computerId !== pair.peer.computerId ||
      document.payload.keyId !== pair.peerKey.keyId
    )
      return {
        refused: "the address list it gave is for another computer",
      } as const
    if (!(yield* verifyPeerComputerAddresses(pair, document)))
      return {
        refused: `the address list it gave was not signed by ${name}'s key`,
      } as const
    if (
      held !== null &&
      (document.payload.generation < held.payload.generation ||
        (document.payload.generation === held.payload.generation &&
          document.payload.issuedAt <= held.payload.issuedAt))
    )
      return {
        refused:
          "the address list it gave is older than the one this computer holds",
      } as const
    if (document.payload.certificate?.sha256 !== read.presentedSha256)
      return {
        refused:
          "the certificate it presents is not the one its address list names",
      } as const
    return { document } as const
  })

const recoverPeerComputerAddresses = (input: {
  readonly pairId: string
  readonly origins: ReadonlyArray<string>
}) =>
  Effect.gen(function* () {
    const repository = yield* OuterComputerPairingRepository
    const pair = yield* repository.getPairedComputerByPairId(input.pairId)
    if (pair === null || pair.status !== "active")
      return { kind: "unchanged" } satisfies PeerRecovery
    const heldSha256 = pair.peerAddresses?.payload.certificate?.sha256 ?? null
    let refusal: PeerRecovery = { kind: "unreached" }
    for (const origin of input.origins) {
      const read = yield* readUnverifiedComputerAddresses({
        origin,
        heldSha256,
      }).pipe(Effect.option)
      if (Option.isNone(read)) continue
      if (read.value.kind === "same")
        return { kind: "unchanged" } satisfies PeerRecovery
      const judged = yield* judgeRecoveredAddresses({ pair, read: read.value })
      const presented = shortSha(read.value.presentedSha256)
      if ("refused" in judged) {
        const reason = `it presents a certificate this computer has not seen (sha256 ${presented}) and ${judged.refused}, so nothing else was sent to it`
        yield* Effect.logWarning(
          `${pair.peer.displayName} at ${origin}: ${reason}.`,
        ).pipe(
          Effect.annotateLogs({
            event: "computers.peer_addresses_recovery_refused",
            pairId: pair.pairId,
            origin,
          }),
        )
        refusal = { kind: "refused", origin, reason }
        continue
      }
      yield* holdPeerComputerAddresses(pair, judged.document)
      const stored = yield* repository.getPairedComputerByPairId(pair.pairId)
      if (
        stored?.peerAddresses?.payload.certificate?.sha256 !==
        read.value.presentedSha256
      )
        continue
      yield* Effect.logInfo(
        `${pair.peer.displayName} presents a new certificate, sha256 ${presented}; Outer read its address list at ${origin} without trusting that certificate, checked the list with ${pair.peer.displayName}'s key and now holds it at generation ${judged.document.payload.generation}.`,
      ).pipe(
        Effect.annotateLogs({
          event: "computers.peer_addresses_recovered",
          pairId: pair.pairId,
          origin,
          generation: judged.document.payload.generation,
        }),
      )
      return {
        kind: "held",
        addresses: judged.document,
      } satisfies PeerRecovery
    }
    return refusal
  })

const exchangeComputerAddresses = (
  pair: GatewayPairedComputer,
  document: SignedComputerAddresses,
) =>
  sendComputerAddresses(pair, document, undefined).pipe(
    Effect.tap((reply) => holdPeerComputerAddresses(pair, reply.addresses)),
    Effect.map((reply) => reply.holds),
  )

export const firstContactComputerAddresses = (
  pair: ExchangePair,
  document: SignedComputerAddresses,
  tls: PeerTls,
) =>
  sendComputerAddresses(pair, document, tls).pipe(
    Effect.map((reply) => reply.addresses),
  )

const unrecognizedBackoff = (
  state: ExchangeState,
  pair: GatewayPairedComputer,
  refusal: ComputerAddressesUnrecognized,
) =>
  Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis
    const prior = state.unrecognizedBy.get(pair.pairId)
    const gap =
      prior === undefined
        ? UNRECOGNIZED_FIRST_MS
        : Math.min(prior.gap * 2, UNRECOGNIZED_LAST_MS)
    state.unrecognizedBy.set(pair.pairId, {
      message: refusal.message,
      since: prior?.since ?? now,
      retryAt: now + gap,
      gap,
    })
    if (prior === undefined || prior.gap !== gap)
      yield* (
        pairingSettling(pair.createdAt, now)
          ? Effect.logInfo
          : Effect.logWarning
      )(
        `${refusal.message} This computer offers its addresses again in ${Math.round(gap / 1_000)} s.`,
      ).pipe(
        Effect.annotateLogs({
          event: "computers.addresses_unrecognized",
          pairId: pair.pairId,
          retryInMs: gap,
        }),
      )
    return "unrecognized" as const
  })

const exchangeRound = Effect.gen(function* () {
  if (yield* gatewayIsStopping) return { unsettled: false, dueAt: null }
  const state = yield* ComputerAddressExchangeState
  const pairs =
    yield* (yield* OuterComputerPairingRepository).listActivePairedComputers()
  const peerDial = yield* PeerDial
  const now = yield* Clock.currentTimeMillis
  for (const pairId of state.unrecognizedBy.keys())
    if (!pairs.some((pair) => pair.pairId === pairId))
      state.unrecognizedBy.delete(pairId)
  state.retries.keepOnly(new Set(pairs.map((pair) => pair.pairId)))
  const waiting = (pair: GatewayPairedComputer) =>
    (state.unrecognizedBy.get(pair.pairId)?.retryAt ?? 0) > now ||
    !state.retries.due(
      pair.pairId,
      now,
      peerDial.standing(pair.pairId).answeredAt,
    )
  const waitingDue = () => {
    const due = Math.min(
      ...[...state.unrecognizedBy.values()].map((entry) => entry.retryAt),
      state.retries.dueAt() ?? Number.POSITIVE_INFINITY,
    )
    return Number.isFinite(due) ? due : null
  }
  const notTaken = (pair: GatewayPairedComputer, reason: string) =>
    Effect.gen(function* () {
      const held = state.retries.failed(pair.pairId, now)
      if (held.widened)
        yield* Effect.logWarning(
          `${pair.peer.displayName} did not take this computer's addresses: ${reason} This computer offers them again in ${Math.round(held.gap / 1_000)} s, or as soon as ${pair.peer.displayName} answers it.`,
        ).pipe(
          Effect.annotateLogs({
            event: "computers.addresses_not_taken",
            pairId: pair.pairId,
            retryInMs: held.gap,
          }),
        )
      return "failed" as const
    })
  for (let pass = 0; pass < 2; pass += 1) {
    const document = yield* localComputerAddresses
    const generation = document.payload.generation
    const due = pairs.filter(
      (pair) =>
        !waiting(pair) &&
        (state.delivered.get(pair.pairId) !== generation ||
          (pair.peerAddresses ?? null) === null),
    )
    const outcomes = yield* Effect.forEach(
      due,
      (pair) =>
        Effect.gen(function* () {
          if (!peerDial.known(pair) && pair.peerGatewayUrl === null)
            return "unreachable" as const
          const held = yield* exchangeComputerAddresses(pair, document)
          yield* recognisedBy(state, pair.pairId)
          state.retries.succeeded(pair.pairId)
          if (held === generation) {
            state.delivered.set(pair.pairId, generation)
            return "delivered" as const
          }
          if (held !== null && held > generation) {
            state.floor = Math.max(state.floor, held)
            return "raised" as const
          }
          return yield* notTaken(
            pair,
            "it did not say it holds the newest list this computer sent.",
          )
        }).pipe(
          Effect.catchTag("ComputerAddressesUnrecognized", (refusal) =>
            unrecognizedBackoff(state, pair, refusal),
          ),
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.interrupt
              : notTaken(pair, messageFromUnknown(cause)),
          ),
        ),
      { concurrency: EXCHANGE_CONCURRENCY },
    )
    const count = (outcome: (typeof outcomes)[number]) =>
      outcomes.filter((held) => held === outcome).length
    if (outcomes.length > 0)
      yield* Effect.logInfo(
        `Address exchange at generation ${generation}: ${count("delivered")} delivered, ${count("failed")} failed, ${count("unrecognized")} not recognising this computer, ${count("unreachable")} with no address, ${count("raised")} ahead.`,
      ).pipe(
        Effect.annotateLogs({
          event: "computers.addresses_exchanged",
          generation,
          delivered: count("delivered"),
          failed: count("failed"),
        }),
      )
    if (count("raised") === 0)
      return {
        unsettled: count("unreachable") > 0,
        dueAt: waitingDue(),
      }
  }
  return { unsettled: true, dueAt: waitingDue() }
})

export const startComputerAddressExchange = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  const context = yield* Effect.context<
    | FleetEd25519Verifier
    | ComputerKeyService
    | OuterComputerPairingRepository
    | SqliteGatewayDatabase
  >()
  const wake = yield* Queue.sliding<void>(1)
  const computersChanged = publishRecordsChanges(database, [
    { scope: "computers" },
  ])
  const wakeNow = Queue.offer(wake, undefined).pipe(
    Effect.andThen(computersChanged),
  )
  const peerDial = yield* PeerDial
  yield* peerDial.setRecover((input) =>
    recoverPeerComputerAddresses(input).pipe(
      Effect.provide(context),
      Effect.catchCause((cause) =>
        Effect.logWarning(
          "A paired computer's new address list could not be read.",
          cause,
        ).pipe(Effect.as({ kind: "unchanged" } satisfies PeerRecovery)),
      ),
    ),
  )
  yield* Effect.addFinalizer(() => peerDial.setRecover(null))
  const state = yield* ComputerAddressExchangeState
  yield* peerDial.setStandingHooks({
    refused: (pairId) =>
      Effect.suspend(() => {
        if (state.unrecognizedBy.has(pairId)) return Effect.void
        state.delivered.delete(pairId)
        return wakeNow
      }),
    recognized: () => computersChanged,
  })
  yield* Effect.addFinalizer(() => peerDial.setStandingHooks(null))
  yield* onGatewayTwinStayed(({ pairId }) =>
    Effect.suspend(() => {
      state.delivered.delete(pairId)
      return wakeNow
    }),
  )
  const addresses = yield* ComputerAddresses
  yield* addresses.changes.pipe(
    Stream.map(computerAddressesDigest),
    Stream.changes,
    Stream.drop(1),
    Stream.runForEach(() => wakeNow),
    Effect.forkScoped,
  )
  const round = exchangeRound.pipe(
    Effect.provide(context),
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logWarning(
            "This computer's addresses were not exchanged with its other computers; it tries again.",
            cause,
          ).pipe(Effect.as({ unsettled: true, dueAt: null })),
    ),
    Effect.withSpan("computers.address-exchange"),
  )
  yield* Effect.scoped(
    Effect.gen(function* () {
      yield* localComputerAddresses.pipe(Effect.provide(context), Effect.ignore)
      const pairings = yield* watchTableWrites(database, [
        getTableName(outerPairedComputers),
      ])
      let retryIn = EXCHANGE_RETRY_FIRST_MS
      for (;;) {
        const next = yield* round
        const spacedAt = (yield* Clock.currentTimeMillis) + EXCHANGE_SPACING_MS
        const dueAt = Math.min(
          next.unsettled ? spacedAt + retryIn : NO_DUE_TIME,
          Math.max(spacedAt, next.dueAt ?? NO_DUE_TIME),
        )
        retryIn = next.unsettled
          ? Math.min(retryIn * 2, EXCHANGE_RETRY_LAST_MS)
          : EXCHANGE_RETRY_FIRST_MS
        yield* Effect.raceFirst(
          pairings.wait(dueAt - (yield* Clock.currentTimeMillis)),
          Queue.take(wake),
        )
      }
    }),
  ).pipe(Effect.forkScoped)
})

export const unrecognizedByPair = (pairId: string) =>
  Effect.map(ComputerAddressExchangeState, (state) =>
    Option.fromNullishOr(state.unrecognizedBy.get(pairId)),
  )

export const holdRefusedComputerAddresses = (input: {
  readonly pair: GatewayPairedComputer
  readonly publish: SignedComputerAddresses | null
}) =>
  Effect.gen(function* () {
    const { pair, publish } = input
    if (
      publish === null ||
      !(yield* verifyPeerComputerAddresses(pair, publish))
    )
      return
    yield* holdPeerComputerAddresses(pair, publish)
  })

export const answerComputerAddresses = (input: {
  readonly pair: GatewayPairedComputer
  readonly publish: SignedComputerAddresses | null
}) =>
  Effect.gen(function* () {
    const { pair, publish } = input
    if (
      publish !== null &&
      !(yield* verifyPeerComputerAddresses(pair, publish))
    )
      return yield* refuse(
        `These addresses were not signed by ${pair.peer.displayName}'s key.`,
      )
    const holds =
      publish === null
        ? (pair.peerAddresses?.payload.generation ?? null)
        : yield* holdPeerComputerAddresses(pair, publish)
    const document = yield* localComputerAddresses
    const state = yield* ComputerAddressExchangeState
    state.delivered.set(pair.pairId, document.payload.generation)
    yield* recognisedBy(state, pair.pairId)
    return { addresses: document, holds }
  })
