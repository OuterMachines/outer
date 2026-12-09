import { FleetEd25519Verifier } from "@outer/gate/contracts/fleet-fact"
import type { FleetInstancePresence } from "@outer/gate/contracts/fleet-fact-sync"
import * as Crypto from "@outer/utils/crypto"
import { Effect } from "effect"
import * as Hex from "effect/encoding/Hex"
import {
  ComputerKeyService,
  verifyComputerStatement,
  type InstanceProof,
} from "#outer/computers/computer-key"
import type { GatewayPairedComputer } from "#outer/gateway/http/types"
import {
  gatewayAwakeMillis,
  heardGatewayInstance,
  toldGatewayTwins,
  watchedByPeer,
} from "#outer/fleet/gateway-instance"

const NONCE = "x-outer-instance-nonce"
const CHALLENGE = "x-outer-instance-challenge"
const SIGNATURE = "x-outer-instance-signature"
const fresh = Effect.gen(function* () {
  return Hex.encode(
    yield* (yield* Crypto.Crypto).randomBytes(16).pipe(Effect.orDie),
  )
})
const valid = (value: string | undefined): value is string =>
  value !== undefined && /^[0-9a-f]{32}$/u.test(value)

type Headers = Readonly<Record<string, string | undefined>>
type Pair = Pick<GatewayPairedComputer, "pairId" | "peer" | "peerKey">
type Statement = Omit<InstanceProof, "author" | "pairId">

const signed = (pair: Pair, statement: Statement) =>
  Effect.gen(function* () {
    const keys = yield* ComputerKeyService
    const author = (yield* keys.current()).computer.computerId
    return {
      [NONCE]: statement.nonce,
      [CHALLENGE]: statement.challenge,
      [SIGNATURE]: yield* keys.sign({
        ...statement,
        author,
        pairId: pair.pairId,
      }),
    }
  })

const verified = (pair: Pair, headers: Headers, statement: Statement) =>
  Effect.gen(function* () {
    const signature = headers[SIGNATURE]
    if (!signature) return false
    return yield* verifyComputerStatement({
      verifier: yield* FleetEd25519Verifier,
      computerKey: pair.peerKey,
      value: {
        ...statement,
        author: pair.peer.computerId,
        pairId: pair.pairId,
      },
      signature,
    })
  })

const heard = (
  pair: Pair,
  presence: FleetInstancePresence,
  answeringCallFrom: number,
) =>
  heardGatewayInstance({
    computerId: pair.peer.computerId,
    name: pair.peer.displayName,
    instance: presence.instance,
    answeringCallFrom,
  })

const received = new Map<string, string>()
const issued = new Map<string, Map<string, { challenge: string; at: number }>>()
const MAX_PENDING_PER_PAIR = 16
const ANSWER_WITHIN_MS = 60_000

export const answerInstance = (
  pair: Pair,
  headers: Headers,
  notice: FleetInstancePresence,
) =>
  Effect.gen(function* () {
    const nonce = headers[NONCE]
    const echo = headers[CHALLENGE]
    if (
      !valid(nonce) ||
      !(echo === "first" || valid(echo)) ||
      !(yield* verified(pair, headers, {
        domain: "outer.instance.ask.v1",
        nonce,
        challenge: echo,
        presence: notice,
      }))
    )
      return undefined
    const challenge = yield* fresh
    const now = yield* gatewayAwakeMillis
    const pending =
      issued.get(pair.pairId) ??
      new Map<string, { challenge: string; at: number }>()
    issued.set(pair.pairId, pending)
    const id = notice.instance.instanceId
    const previous = pending.get(id)
    pending.delete(id)
    pending.set(id, { challenge, at: now })
    for (const key of pending.keys()) {
      if (pending.size <= MAX_PENDING_PER_PAIR) break
      pending.delete(key)
    }
    if (previous?.challenge === echo && now - previous.at <= ANSWER_WITHIN_MS)
      yield* heard(pair, notice, previous.at)
    return (presence: FleetInstancePresence) =>
      signed(pair, {
        domain: "outer.instance.answer.v1",
        nonce,
        challenge,
        presence,
      })
  })

export const askInstance = (pair: Pair, presence: FleetInstancePresence) =>
  Effect.gen(function* () {
    const nonce = yield* fresh
    const at = yield* gatewayAwakeMillis
    const headers = yield* signed(pair, {
      domain: "outer.instance.ask.v1",
      nonce,
      challenge: received.get(pair.pairId) ?? "first",
      presence,
    })
    const accept = (answer: Headers, reply: FleetInstancePresence) =>
      Effect.gen(function* () {
        const challenge = answer[CHALLENGE]
        if (
          answer[NONCE] !== nonce ||
          !valid(challenge) ||
          !(yield* verified(pair, answer, {
            domain: "outer.instance.answer.v1",
            nonce,
            challenge,
            presence: reply,
          }))
        )
          return false
        received.set(pair.pairId, challenge)
        yield* heard(pair, reply, at)
        yield* watchedByPeer(pair.peer.computerId, reply.watch)
        yield* toldGatewayTwins({
          pairId: pair.pairId,
          witness: pair.peer.displayName,
          twins: reply.twins,
        })
        return true
      })
    return { headers, accept }
  })
