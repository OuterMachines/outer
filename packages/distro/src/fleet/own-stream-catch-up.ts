import { FLEET_AUTHORITY_CLOCK_SKEW_MS } from "@outer/gate/contracts/context-identity"
import { fleetOwnerRefId } from "@outer/gate/contracts/fleet-fact"
import type {
  FleetGatewayInstance,
  FleetOwnStreamHead,
} from "@outer/gate/contracts/fleet-fact-sync"
import type { FleetSpaceReplicationRule } from "@outer/gate/contracts/fleet-replication-law"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  Clock,
  Duration,
  Effect,
  FiberMap,
  Layer,
  Option,
  PubSub,
} from "effect"
import { type FleetChange, openFleetChanges } from "#outer/fleet/fleet-changes"
import { ComputerAvailability } from "#outer/fleet/computer-availability"
import { FleetFactAdmissionRegistry } from "#outer/fleet/fact-admission-registry"
import {
  onGatewayTwinStayed,
  ownGatewayInstance,
} from "#outer/fleet/gateway-instance"
import { readableRulesHere } from "#outer/fleet/named-record-pull"
import {
  markOwnStreamBehind,
  openOwnStreamCheck,
  OWN_STREAM_CHECK_WAIT_MILLIS,
  ownStreamCaughtUp,
  ownStreamKey,
  settleOwnStreamCheck,
} from "#outer/fleet/own-stream-gate"
import {
  readLocalOwnFactAt,
  readLocalOwnStreamHead,
  readNewestOwnSignature,
} from "#outer/fleet/own-stream-heads"
import { PeerDial } from "#outer/fleet/peer-dial"
import { peerProtocolGap } from "#outer/fleet/peer-protocol"
import { FleetPeerSyncClient } from "#outer/fleet/peer-sync-client"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import { SpaceRepository } from "#outer/spaces/space-repository"

const SIGNED_SINCE_SLACK_MILLIS = 2 * FLEET_AUTHORITY_CLOCK_SKEW_MS
const RECHECK_FAILED_FIRST_MILLIS = 10_000
const RECHECK_FAILED_LAST_MILLIS = 60_000
const CATCH_UP_FIRST_MILLIS = 250
const CATCH_UP_LAST_MILLIS = 30_000

type Pair = Effect.Success<
  ReturnType<
    OuterComputerPairingRepository["Service"]["listActivePairedComputers"]
  >
>[number]

type Ahead = {
  readonly pair: Pair
  readonly head: FleetOwnStreamHead
  readonly key: string
}

const makeOwnStreamCatchUp = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  const client = yield* FleetPeerSyncClient
  const pairings = yield* OuterComputerPairingRepository
  const local = yield* LocalComputerIdentity
  const availability = yield* ComputerAvailability
  const policies = yield* SpaceRepository
  const admissions = yield* FleetFactAdmissionRegistry
  const catchingUp = yield* FiberMap.make<string>()
  const startedAt = yield* Clock.currentTimeMillis
  yield* ownGatewayInstance
  const here = (yield* local.current()).computerId
  const newest = yield* readNewestOwnSignature(database, here)
  yield* openOwnStreamCheck(database)
  const since = new Date(
    newest === null ? 0 : Date.parse(newest) - SIGNED_SINCE_SLACK_MILLIS,
  ).toISOString()
  const forksNamed = new Set<string>()

  const spacePull = (ahead: Ahead, spaceId: string) =>
    Effect.gen(function* () {
      const { head, pair } = ahead
      const law = yield* policies.loadCurrentLaw(spaceId)
      const at = new Date(yield* Clock.currentTimeMillis).toISOString()
      const sameOwner = (
        owner: FleetSpaceReplicationRule["subject"]["owner"],
      ) => canonicalJson(owner) === canonicalJson(head.owner)
      const peerReads = (recordSchemaVersion: string) =>
        law.replication.some(
          (rule) =>
            rule.subject.computer.computerId === pair.peer.computerId &&
            sameOwner(rule.subject.owner) &&
            rule.recordFamily === head.recordFamily &&
            rule.recordSchemaVersion === recordSchemaVersion &&
            rule.actions.includes("read") &&
            rule.expiresAt > at,
        )
      const readable = (yield* readableRulesHere(admissions, {
        replication: law.replication,
        computerId: here,
        at,
      }))
        .filter(
          (rule) =>
            rule.recordFamily === head.recordFamily &&
            sameOwner(rule.subject.owner) &&
            peerReads(rule.recordSchemaVersion),
        )
        .toSorted((left, right) =>
          left.recordSchemaVersion < right.recordSchemaVersion ? -1 : 1,
        )
      const [rule, ...siblings] = readable
      if (rule === undefined) return Option.none()
      return Option.some({
        pairId: pair.pairId,
        owner: head.owner,
        spaceId,
        ruleId: rule.ruleId,
        authorComputerId: here,
        ...(siblings.length === 0
          ? {}
          : {
              additionalVersions: siblings.map((sibling) => ({
                ruleId: sibling.ruleId,
                recordSchemaVersion: sibling.recordSchemaVersion,
              })),
            }),
      })
    })

  const pullOnce = (ahead: Ahead) =>
    Effect.gen(function* () {
      const { head, pair } = ahead
      if (head.scope.kind !== "space") {
        const pulled = yield* client.owner({
          pairId: pair.pairId,
          owner: head.owner,
        })
        return pulled.status === "refused"
          ? `owner pull refused: ${pulled.reason}`
          : `owner pull ${pulled.status}, ${pulled.admitted} admitted`
      }
      const pull = yield* spacePull(ahead, head.scope.space.spaceId)
      if (Option.isNone(pull))
        return "no rule lets both computers read this family"
      const outcomes = yield* client.pullStreams({
        ...pull.value,
        streams: [{ streamId: head.streamId, throughSequence: head.sequence }],
      })
      const outcome = outcomes.get(head.streamId)
      return outcome === undefined
        ? "no outcome"
        : outcome.status === "refused"
          ? `refused: ${outcome.reason}`
          : outcome.status === "awaiting_predecessor"
            ? `awaiting ${outcome.missing.length} predecessor(s)`
            : `${outcome.status}, ${outcome.admitted} admitted`
    })

  const heldHere = (head: FleetOwnStreamHead) =>
    readLocalOwnStreamHead(database, {
      contextIdentityId: fleetOwnerRefId(head.owner),
      authorComputerId: here,
      streamId: head.streamId,
    })

  const pairedNow = (peerComputerId: string) =>
    Effect.map(pairings.listActivePairedComputers(), (pairs) =>
      pairs.find(
        (pair) =>
          pair.peer.computerId === peerComputerId &&
          pair.status === "active" &&
          pair.revokedAt === null,
      ),
    )

  const catchUp = (first: Ahead) =>
    Effect.gen(function* () {
      let ahead = first
      let waitMillis = CATCH_UP_FIRST_MILLIS
      let tries = 0
      while (
        ((yield* heldHere(ahead.head))?.sequence ?? 0) < ahead.head.sequence
      ) {
        if (tries > 0) {
          yield* Effect.sleep(Duration.millis(waitMillis))
          waitMillis = Math.min(waitMillis * 2, CATCH_UP_LAST_MILLIS)
        }
        const pair = yield* pairedNow(ahead.pair.peer.computerId)
        if (pair === undefined) {
          yield* ownStreamCaughtUp(database, ahead.key)
          yield* Effect.logWarning(
            "The paired computer that holds entries this computer signed on one of its own streams is no longer paired, so this computer signs on that stream again without them.",
            {
              peerComputerId: ahead.pair.peer.computerId,
              streamId: ahead.head.streamId,
              heldThere: ahead.head.sequence,
            },
          )
          return
        }
        ahead = { ...ahead, pair }
        tries += 1
        const pulled = yield* pullOnce(ahead).pipe(
          Effect.catch((cause) =>
            Effect.logInfo(
              "This computer could not take back its own entries from a paired computer yet, so it asks again.",
              {
                peerComputerId: ahead.pair.peer.computerId,
                streamId: ahead.head.streamId,
                retryInMillis: waitMillis,
              },
              cause,
            ).pipe(Effect.as("failed")),
          ),
        )
        if (
          ((yield* heldHere(ahead.head))?.sequence ?? 0) < ahead.head.sequence
        )
          yield* Effect.logInfo(
            "This computer has not taken back all its own entries from a paired computer yet, so it asks again.",
            {
              peerComputerId: ahead.pair.peer.computerId,
              streamId: ahead.head.streamId,
              pulled,
              retryInMillis: waitMillis,
            },
          )
      }
      yield* ownStreamCaughtUp(database, ahead.key)
      yield* Effect.logInfo(
        "This computer took back its own entries from a paired computer and signs on after them.",
        {
          peerComputerId: ahead.pair.peer.computerId,
          streamId: ahead.head.streamId,
          heldThrough: ahead.head.sequence,
          pulls: tries,
        },
      )
    })

  const nameFork = (pair: Pair, head: FleetOwnStreamHead, key: string) =>
    forksNamed.has(key)
      ? Effect.void
      : Effect.sync(() => forksNamed.add(key)).pipe(
          Effect.andThen(
            Effect.logWarning(
              "A paired computer holds an entry this computer signed on one of its own streams that differs from the one this computer holds at that position, so that stream stays as the paired computers decide about two versions.",
              {
                peerComputerId: pair.peer.computerId,
                streamId: head.streamId,
                heldThere: head.sequence,
              },
            ),
          ),
        )

  const compare = (
    pair: Pair,
    heads: ReadonlyArray<FleetOwnStreamHead>,
    signedAfter: number,
  ) =>
    Effect.gen(function* () {
      const ahead: Array<Ahead> = []
      for (const head of heads) {
        const key = ownStreamKey(fleetOwnerRefId(head.owner), head.streamId)
        const held = yield* heldHere(head)
        const heldSequence = held?.sequence ?? 0
        if (held !== null && heldSequence >= head.sequence) {
          const mine = yield* readLocalOwnFactAt(database, {
            contextIdentityId: fleetOwnerRefId(head.owner),
            authorComputerId: here,
            principalId: held.principalId,
            streamId: head.streamId,
            sequence: head.sequence,
          })
          if (mine !== null && mine !== head.factId)
            yield* nameFork(pair, head, key)
          continue
        }
        if (held !== null && Date.parse(held.updatedAt) >= signedAfter) {
          yield* nameFork(pair, head, key)
          continue
        }
        if (yield* markOwnStreamBehind(database, key, head.sequence))
          yield* Effect.logWarning(
            "This computer started on an older copy of its own records: a paired computer holds entries this computer signed and no longer holds, so it takes them back before it signs on that stream again.",
            {
              peerComputerId: pair.peer.computerId,
              streamId: head.streamId,
              heldHere: heldSequence,
              heldThere: head.sequence,
            },
          )
        ahead.push({ pair, head, key })
      }
      return ahead
    })

  const ask = (pair: Pair, from = since, signedAfter = startedAt) =>
    client.ownHeads(pair.pairId, from).pipe(
      Effect.timeoutOption(OWN_STREAM_CHECK_WAIT_MILLIS),
      Effect.flatMap((answer) =>
        Option.isNone(answer)
          ? Effect.succeed(Option.none<ReadonlyArray<Ahead>>())
          : compare(pair, answer.value, signedAfter).pipe(
              Effect.map(Option.some),
            ),
      ),
      Effect.catch((cause) =>
        Effect.logInfo(
          "A paired computer did not say how far it holds this computer's own streams, so this computer asks again once it hears from it.",
          { peerComputerId: pair.peer.computerId },
          cause,
        ).pipe(Effect.as(Option.none<ReadonlyArray<Ahead>>())),
      ),
    )

  const startCatchingUp = (ahead: ReadonlyArray<Ahead>) =>
    Effect.forEach(
      ahead,
      (entry) =>
        FiberMap.run(catchingUp, entry.key, catchUp(entry), {
          onlyIfMissing: true,
        }),
      { discard: true },
    )

  const checkable = (pair: Pair) =>
    peerProtocolGap(database, pair.peer.computerId) === "none"

  const startCheck = Effect.gen(function* () {
    const peerDial = yield* PeerDial
    const pairs = (yield* pairings.listActivePairedComputers()).filter(
      (pair) =>
        pair.status === "active" &&
        pair.revokedAt === null &&
        pair.peer.computerId !== here &&
        peerDial.known(pair),
    )
    const away = yield* availability.unanswering(
      pairs.map((pair) => pair.peer.computerId),
    )
    const answers = yield* Effect.forEach(
      pairs.filter(
        (pair) => !away.has(pair.peer.computerId) && checkable(pair),
      ),
      (pair) => ask(pair).pipe(Effect.map((answer) => ({ pair, answer }))),
      { concurrency: "unbounded" },
    )
    yield* settleOwnStreamCheck(database)
    const behind = answers.flatMap(({ answer }) =>
      Option.isSome(answer) ? answer.value : [],
    )
    yield* Effect.logInfo(
      "This computer asked its paired computers how far they hold the streams it signed before it signs again.",
      {
        asked: answers.length,
        answered: answers.filter(({ answer }) => Option.isSome(answer)).length,
        behind: behind.length,
        tookMillis: (yield* Clock.currentTimeMillis) - startedAt,
      },
    )
    yield* startCatchingUp(behind)
    const answered = new Set(
      answers.flatMap(({ pair, answer }) =>
        Option.isSome(answer) ? [pair.pairId] : [],
      ),
    )
    return pairs.filter((pair) => !answered.has(pair.pairId))
  }).pipe(Effect.ensuring(settleOwnStreamCheck(database)))

  const recheck = (
    missed: ReadonlyArray<Pair>,
    changes: PubSub.Subscription<FleetChange>,
  ) =>
    Effect.gen(function* () {
      let waiting = missed
      let failedMillis: number | null = null
      while (waiting.length > 0) {
        yield* Effect.raceFirst(
          PubSub.take(changes).pipe(
            Effect.repeat({
              until: (change) =>
                change === "reachability" || change === "paired",
            }),
            Effect.asVoid,
          ),
          failedMillis === null
            ? Effect.never
            : Effect.sleep(Duration.millis(failedMillis)),
        )
        const active = new Set(
          (yield* pairings.listActivePairedComputers())
            .filter(
              (pair) => pair.status === "active" && pair.revokedAt === null,
            )
            .map((pair) => pair.pairId),
        )
        waiting = waiting.filter((pair) => active.has(pair.pairId))
        const heard = yield* availability.reachable(
          waiting.map((pair) => pair.peer.computerId),
        )
        const answered = new Set<string>()
        let failed = false
        for (const pair of waiting) {
          if (!heard.has(pair.peer.computerId) || !checkable(pair)) continue
          const answer = yield* ask(pair)
          if (Option.isNone(answer)) {
            failed = true
            continue
          }
          answered.add(pair.pairId)
          yield* startCatchingUp(answer.value)
        }
        failedMillis = failed
          ? Math.min(
              RECHECK_FAILED_LAST_MILLIS,
              failedMillis === null
                ? RECHECK_FAILED_FIRST_MILLIS
                : failedMillis * 2,
            )
          : null
        waiting = waiting.filter((pair) => !answered.has(pair.pairId))
      }
    })

  const checkAfterTwin = (standsDown: ReadonlyArray<FleetGatewayInstance>) =>
    Effect.gen(function* () {
      const twinSince = Math.min(
        ...standsDown.map((instance) => Date.parse(instance.since)),
      )
      const from = new Date(twinSince - SIGNED_SINCE_SLACK_MILLIS).toISOString()
      yield* openOwnStreamCheck(database)
      const peerDial = yield* PeerDial
      const pairs = (yield* pairings.listActivePairedComputers()).filter(
        (pair) =>
          pair.status === "active" &&
          pair.revokedAt === null &&
          pair.peer.computerId !== here &&
          peerDial.known(pair) &&
          checkable(pair),
      )
      const answers = yield* Effect.forEach(
        pairs,
        (pair) => ask(pair, from, twinSince),
        { concurrency: "unbounded" },
      )
      yield* settleOwnStreamCheck(database)
      const behind = answers.flatMap((answer) =>
        Option.isSome(answer) ? answer.value : [],
      )
      yield* Effect.logInfo(
        "Another running copy of this computer stood down, so this computer asked its paired computers how far they hold its own streams and takes back what that copy signed before it signs on those streams again.",
        {
          asked: answers.length,
          answered: answers.filter(Option.isSome).length,
          behind: behind.length,
          standsDown,
        },
      )
      yield* startCatchingUp(behind)
    }).pipe(
      Effect.ensuring(settleOwnStreamCheck(database)),
      Effect.catch((cause) =>
        Effect.logInfo(
          "This computer could not ask its paired computers how far they hold its own streams after another copy of it stood down.",
          cause,
        ),
      ),
    )

  const scope = yield* Effect.scope
  yield* onGatewayTwinStayed(({ standsDown, firstTold }) =>
    firstTold
      ? checkAfterTwin(standsDown).pipe(Effect.forkIn(scope), Effect.asVoid)
      : Effect.void,
  )

  const hub = yield* openFleetChanges(database)
  yield* Effect.scoped(
    Effect.gen(function* () {
      const changes = yield* PubSub.subscribe(hub)
      const missed = yield* startCheck.pipe(
        Effect.catch((cause) =>
          Effect.logInfo(
            "This computer could not ask its paired computers how far they hold its own streams.",
            cause,
          ).pipe(Effect.as<ReadonlyArray<Pair>>([])),
        ),
      )
      yield* recheck(missed, changes)
    }),
  ).pipe(
    Effect.catch((cause) =>
      Effect.logInfo(
        "This computer stopped asking away paired computers how far they hold its own streams.",
        cause,
      ),
    ),
    Effect.forkScoped,
  )
})

export const ownStreamCatchUpLayer = Layer.effectDiscard(makeOwnStreamCatchUp)
