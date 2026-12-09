import { personRef } from "@outer/gate/contracts/context-identity"
import { FleetEd25519Verifier } from "@outer/gate/contracts/fleet-fact"
import {
  COMPUTER_PAIR_HANDOVER_DELIVERY_VERSION,
  COMPUTER_PAIR_HANDOVER_PATH,
  type ComputerPairHandoverDelivery,
  type ComputerPairHandoverRefusalReason,
  ComputerPairHandoverResultSchema,
} from "@outer/gate/contracts/computer-pairing"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { SubstrateLeaseService } from "@outer/gate/substrate"
import {
  Cause,
  Clock,
  Context,
  Effect,
  Fiber,
  Option,
  PubSub,
  Queue,
  Schema,
} from "effect"
import {
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  type HttpClientResponse,
} from "effect/http"
import { ContextIdentityPersistenceRepository } from "#outer/database/context-identity-repository"
import {
  readRestoreHandovers,
  type RestoreHandover,
  writeRestoreHandovers,
} from "#outer/database/substrate-restore-admission"
import { PeerDial } from "#outer/fleet/peer-dial"
import {
  atAgreedPeerProtocol,
  heardPeerProtocol,
  peerProtocolHeaders,
  type PeerProtocolRefused,
} from "#outer/fleet/peer-protocol"
import type { GatewayPairedComputer } from "#outer/gateway/http/types"
import { localComputerAddresses } from "#outer/computers/computer-address-exchange"
import { computerRemovedFromPerson } from "#outer/computers/computer-journal"
import {
  ComputerKeyService,
  computerStatementBytes,
  verifyComputerStatement,
} from "#outer/computers/computer-key"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import { messageFromUnknown } from "#outer/shared/message-from-unknown"

const HANDOVER_WITHIN = "20 seconds"
const HANDOVER_RETRY_FIRST_MILLIS = 5_000
const HANDOVER_RETRY_LAST_MILLIS = 120_000

export class RestoredHandoverWakes extends Context.Service<
  RestoredHandoverWakes,
  { readonly heard: PubSub.PubSub<string> }
>()("@outer/distro/RestoredHandoverWakes") {}

type Delivered =
  | {
      readonly kind: "taken"
      readonly outcome: "taken" | "already"
      readonly pairId: string
    }
  | {
      readonly kind: "refused"
      readonly reason: ComputerPairHandoverRefusalReason
    }
  | { readonly kind: "older"; readonly message: string }
  | { readonly kind: "failed"; readonly message: string }

const decodeAnswered = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      ok: Schema.Literal(true),
      data: ComputerPairHandoverResultSchema,
    }),
  ),
  { onExcessProperty: "error" },
)

const deliverAt = (
  handover: RestoreHandover,
  former: GatewayPairedComputer,
  agreed: number,
) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const identities = yield* ContextIdentityPersistenceRepository
    const keys = yield* ComputerKeyService
    const verifier = yield* FleetEd25519Verifier
    const owner = yield* identities.getIdentity(
      personRef(handover.statement.personId),
    )
    if (owner === null)
      return {
        kind: "failed",
        message: "This computer does not know the person the handover is for.",
      } satisfies Delivered
    const addresses = yield* localComputerAddresses.pipe(Effect.option)
    const delivery: ComputerPairHandoverDelivery = {
      schemaVersion: COMPUTER_PAIR_HANDOVER_DELIVERY_VERSION,
      handover,
      owner,
      addresses: Option.getOrNull(addresses),
      audience: {
        computerId: former.peer.computerId,
        keyId: former.peerKey.keyId,
      },
      issuedAt: new Date(yield* Clock.currentTimeMillis).toISOString(),
    }
    const digest = yield* verifier.sha256(computerStatementBytes(delivery))
    const request = yield* HttpClientRequest.bodyJson({
      delivery,
      signature: yield* keys.sign(delivery),
    })(
      HttpClientRequest.post(COMPUTER_PAIR_HANDOVER_PATH, {
        headers: {
          ...peerProtocolHeaders(agreed),
          "accept-encoding": "identity",
        },
      }),
    )
    const unverified: Array<number> = []
    const protocolRefusals: Array<PeerProtocolRefused> = []
    const accept = (response: HttpClientResponse.HttpClientResponse) =>
      Effect.gen(function* () {
        const text = yield* response.text.pipe(Effect.orElseSucceed(() => ""))
        yield* heardPeerProtocol({
          database,
          peerComputerId: former.peer.computerId,
          status: response.status,
          headers: response.headers,
          body: Effect.succeed(text),
        }).pipe(
          Effect.catch((refused) =>
            Effect.sync(() => {
              protocolRefusals.push(refused)
            }),
          ),
        )
        const answered = decodeAnswered(text)
        if (response.status !== 200 || Option.isNone(answered)) {
          unverified.push(response.status)
          return Option.none<Delivered>()
        }
        const { answer, signature } = answered.value.data
        if (
          answer.delivery !== digest ||
          answer.computer.computerId !== former.peer.computerId ||
          answer.computer.keyId !== former.peerKey.keyId ||
          !(yield* verifyComputerStatement({
            verifier,
            computerKey: former.peerKey,
            value: answer,
            signature,
          }))
        ) {
          unverified.push(response.status)
          return Option.none<Delivered>()
        }
        if (answer.outcome === "refused")
          return Option.some<Delivered>({
            kind: "refused",
            reason: answer.reason ?? "refused",
          })
        if (answer.pairId !== handover.statement.successorPairId)
          return Option.some<Delivered>({
            kind: "failed",
            message: `${former.peer.displayName} answered with a pair id that is not the one the two computers derive, so it is not taken.`,
          })
        return Option.some<Delivered>({
          kind: "taken",
          outcome: answer.outcome,
          pairId: answer.pairId,
        })
      })
    const dialed = yield* (yield* PeerDial)
      .executeAccepted(yield* HttpClient.HttpClient, former, request, accept)
      .pipe(
        Effect.provideService(FetchHttpClient.RequestInit, {
          redirect: "manual",
          credentials: "omit",
          cache: "no-store",
        }),
        Effect.timeout(HANDOVER_WITHIN),
      )
    if (Option.isSome(dialed.accepted)) return dialed.accepted.value
    const protocolRefused = protocolRefusals.at(0)
    if (protocolRefused !== undefined)
      return yield* Effect.fail(protocolRefused)
    if (unverified.every((status) => status === 401 || status === 404))
      return {
        kind: "older",
        message: `${former.peer.displayName} answered ${unverified.join(", ")} at every address: it runs an Outer that cannot take a restored computer's place in its pairings yet, or it could not check this computer's offer.`,
      } satisfies Delivered
    return {
      kind: "failed",
      message: `${former.peer.displayName} gave no answer its key signed at any address (${unverified.join(", ")}).`,
    } satisfies Delivered
  })

const deliver = (handover: RestoreHandover, former: GatewayPairedComputer) =>
  SqliteGatewayDatabase.pipe(
    Effect.flatMap((database) =>
      atAgreedPeerProtocol(database, former.peer.computerId, (agreed) =>
        deliverAt(handover, former, agreed),
      ),
    ),
    Effect.provide(FetchHttpClient.layer),
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.succeed<Delivered>({
            kind: "failed",
            message: messageFromUnknown(Cause.squash(cause)),
          }),
    ),
  )

const holdPairing = (former: GatewayPairedComputer, pairId: string) =>
  Effect.gen(function* () {
    const pairings = yield* OuterComputerPairingRepository
    const at = new Date(yield* Clock.currentTimeMillis).toISOString()
    const held = yield* pairings.getPairedComputerByPairId(pairId)
    if (held !== null && held.status === "active") return held
    return yield* pairings.upsertPairedComputer({
      pairId,
      personId: former.personId,
      peer: former.peer,
      peerKey: former.peerKey,
      peerRecipientKey: former.peerRecipientKey,
      peerGatewayUrl: former.peerGatewayUrl,
      peerPointer: null,
      peerAddresses: former.peerAddresses ?? null,
      machineIdHash: former.machineIdHash,
      approval: former.approval,
      status: "active",
      createdAt: at,
      updatedAt: at,
      revokedAt: null,
    })
  })

type Waiting = { readonly retryAt: number; readonly gap: number }

const round = (waiting: Map<string, Waiting>, woken: ReadonlySet<string>) =>
  Effect.gen(function* () {
    const lease = yield* SubstrateLeaseService
    const database = yield* SqliteGatewayDatabase
    const pairings = yield* OuterComputerPairingRepository
    const self = (yield* (yield* ComputerKeyService).current()).computer
      .computerId
    const held = yield* readRestoreHandovers(lease.hold.substrateRoot)
    if (Option.isNone(held)) return { done: true, dueAt: null }
    const now = yield* Clock.currentTimeMillis
    const kept: Array<RestoreHandover> = []
    for (const handover of held.value) {
      const { statement } = handover
      if (statement.successor.identity.computerId !== self) continue
      const former = yield* pairings.getPairedComputerByPairId(statement.pairId)
      if (former === null) continue
      const already = (yield* pairings.listActivePairedComputers({
        personId: statement.personId,
      })).some(
        (pair) =>
          pair.peer.computerId === former.peer.computerId &&
          pair.peerKey.keyId === former.peerKey.keyId,
      )
      if (already) continue
      if (
        yield* computerRemovedFromPerson(database, {
          personId: statement.personId,
          self,
          computerId: former.peer.computerId,
          keyId: former.peerKey.keyId,
        })
      ) {
        yield* Effect.logInfo(
          `${former.peer.displayName} was removed from the person's computers, so this computer no longer offers it the handover of ${statement.replaced.computerId}'s pairing.`,
        )
        continue
      }
      const prior = waiting.get(statement.pairId)
      if (
        prior !== undefined &&
        prior.retryAt > now &&
        !woken.has(statement.pairId)
      ) {
        kept.push(handover)
        continue
      }
      const delivered = yield* deliver(handover, former)
      if (delivered.kind === "taken") {
        const pair = yield* holdPairing(former, delivered.pairId)
        waiting.delete(statement.pairId)
        yield* Effect.logInfo(
          `${former.peer.displayName} took this computer in place of ${statement.replaced.computerId}, the computer its restored data was backed up from: the two are paired again as ${pair.pairId}.`,
        ).pipe(
          Effect.annotateLogs({
            event: "computers.pair_handover_delivered",
            outcome: delivered.outcome,
            pairId: pair.pairId,
            replacedPairId: statement.pairId,
          }),
        )
        continue
      }
      if (delivered.kind === "refused") {
        waiting.delete(statement.pairId)
        yield* Effect.logWarning(
          `${former.peer.displayName} refused, in an answer its key signed, to take this computer in place of ${statement.replaced.computerId} (${delivered.reason}); the person pairs the two again by hand.`,
        ).pipe(
          Effect.annotateLogs({
            event: "computers.pair_handover_refused",
            reason: delivered.reason,
            replacedPairId: statement.pairId,
          }),
        )
        continue
      }
      const gap =
        prior === undefined
          ? HANDOVER_RETRY_FIRST_MILLIS
          : Math.min(prior.gap * 2, HANDOVER_RETRY_LAST_MILLIS)
      waiting.set(statement.pairId, { retryAt: now + gap, gap })
      if (prior?.gap !== gap)
        yield* Effect.logInfo(
          `${delivered.message} This computer offers ${former.peer.displayName} its place in ${statement.replaced.computerId}'s pairing again in ${Math.round(gap / 1_000)} s, or as soon as ${former.peer.displayName} reaches it.`,
        ).pipe(
          Effect.annotateLogs({
            event: "computers.pair_handover_waiting",
            older: delivered.kind === "older",
            replacedPairId: statement.pairId,
            retryInMs: gap,
          }),
        )
      kept.push(handover)
    }
    if (kept.length !== held.value.length)
      yield* writeRestoreHandovers({
        substrateRoot: lease.hold.substrateRoot,
        handovers: kept,
      })
    if (kept.length === 0) return { done: true, dueAt: null }
    const due = Math.min(
      ...kept.map(
        (handover) => waiting.get(handover.statement.pairId)?.retryAt ?? now,
      ),
    )
    return { done: false, dueAt: due }
  })

export const startRestoredComputerRejoin = Effect.gen(function* () {
  const context = yield* Effect.context<
    | ContextIdentityPersistenceRepository
    | FleetEd25519Verifier
    | ComputerKeyService
    | OuterComputerPairingRepository
    | SqliteGatewayDatabase
    | SubstrateLeaseService
  >()
  const lease = yield* SubstrateLeaseService
  const pending = yield* readRestoreHandovers(lease.hold.substrateRoot).pipe(
    Effect.orElseSucceed(() => Option.none()),
  )
  if (Option.isNone(pending)) return
  const wakes = yield* Effect.serviceOption(RestoredHandoverWakes)
  const woken = yield* Queue.unbounded<string>()
  const listening = Option.isSome(wakes)
    ? Option.some(
        yield* Effect.scoped(
          Effect.gen(function* () {
            const heard = yield* PubSub.subscribe(wakes.value.heard)
            return yield* Effect.forever(
              PubSub.take(heard).pipe(
                Effect.flatMap((pairId) => Queue.offer(woken, pairId)),
              ),
            )
          }),
        ).pipe(Effect.forkScoped),
      )
    : Option.none()
  const waiting = new Map<string, Waiting>()
  yield* Effect.gen(function* () {
    let wokenFor = new Set<string>()
    for (;;) {
      const outcome = yield* round(waiting, wokenFor).pipe(
        Effect.provide(context),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning(
                "This computer could not offer its former paired computers its place in the restored computer's pairings; it tries again.",
                { cause: Cause.pretty(cause) },
              ).pipe(
                Effect.andThen(Clock.currentTimeMillis),
                Effect.map((now) => ({
                  done: false,
                  dueAt: now + HANDOVER_RETRY_FIRST_MILLIS,
                })),
              ),
        ),
      )
      if (outcome.done) {
        if (Option.isSome(listening)) yield* Fiber.interrupt(listening.value)
        yield* Queue.shutdown(woken)
        return
      }
      const now = yield* Clock.currentTimeMillis
      const waitMillis = Math.max(0, (outcome.dueAt ?? now) - now)
      const first = yield* Queue.take(woken).pipe(
        Effect.timeoutOption(`${waitMillis} millis`),
      )
      const drained = yield* Queue.clear(woken)
      wokenFor = new Set([...Option.toArray(first), ...drained])
    }
  }).pipe(Effect.forkScoped)
})
