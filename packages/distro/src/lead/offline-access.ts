import { grantsKey, schemaGrant, signedGrant } from "#outer/lead/offline-grants"
import {
  ComputerOfflineInputSchema,
  type ComputerOfflineInput,
  type ComputerOfflineView,
} from "@outer/gate/contracts/computer-lead"
import { ComputerIdSchema } from "@outer/gate/contracts/computer-identity"
import {
  ContextIdentityIdSchema,
  personRef,
} from "@outer/gate/contracts/context-identity"
import { FleetEd25519Verifier } from "@outer/gate/contracts/fleet-fact"
import {
  LEAD_WRITE_SCHEMA,
  LeadVersionSchema,
  leadOwnerId,
  leadSpaceRulesKey,
  type LeadJson,
  type LeadOwner,
} from "@outer/gate/contracts/lead"
import {
  LeadChannelIdSchema,
  type LeadChannelOffer,
} from "@outer/gate/contracts/lead-channel"
import {
  LeadComputerStatusValueSchema,
  leadComputerStatusKey,
} from "@outer/gate/contracts/lead-computer-status"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, eq, like } from "drizzle-orm"
import { Clock, Config, Effect, Equal, Option, Schema, Semaphore } from "effect"
import * as Base64Url from "effect/encoding/Base64Url"
import {
  ComputerKeyService,
  computerStatementBytes,
} from "#outer/computers/computer-key"
import { LeadClients, LeadSigner } from "#outer/lead/lead-client"
import { LeadConnections } from "#outer/lead/lead-connections"
import { LeadMembers } from "#outer/lead/lead-members"
import { LeadReplica } from "#outer/lead/lead-replica"
import { offlineGuardState } from "#outer/lead/offline-guard-state"
import { outerLeadObjects } from "#outer/lead/lead-schema"

const HOUR = 3_600_000
const VALID_FOR = 8 * HOUR
const CLOCK_MARGIN = 30_000
const OPEN_WITHIN = 15_000
const OPEN_PREFIX = "offline1."
const POLICY_KEY = /^computer\/([^/]+)\/offline-policy$/u
const policyKey = (host: string) => `computer/${host}/offline-policy`
const schemaPolicy = Schema.Struct({
  hostKey: Schema.NonEmptyString,
  entries: Schema.Array(
    Schema.Struct({
      request: ComputerOfflineInputSchema,
      peerKey: Schema.NonEmptyString,
    }),
  ).check(Schema.isMaxLength(128)),
})
const schemaOpen = Schema.Struct({
  domain: Schema.Literal("outer.offline-open.v1"),
  owner: ContextIdentityIdSchema,
  opener: ComputerIdSchema,
  target: ComputerIdSchema,
  host: ComputerIdSchema,
  policy: LeadVersionSchema,
  channel: LeadChannelIdSchema,
  pendingFolderId: Schema.NullOr(
    Schema.NonEmptyString.check(Schema.isMaxLength(256)),
  ),
  offer: Schema.Literals(["content", "places"]),
  issuedAt: Schema.Int,
})
export type OfflineStatement = typeof schemaGrant.Type | typeof schemaOpen.Type

const decodeOpen = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({ value: schemaOpen, signature: Schema.NonEmptyString }),
  ),
)
const decodePolicy = Schema.decodeUnknownOption(
  Schema.fromJsonString(schemaPolicy),
)
const decodeGrant = Schema.decodeUnknownOption(
  Schema.fromJsonString(signedGrant),
)
const decodeStatus = Schema.decodeUnknownOption(
  Schema.fromJsonString(LeadComputerStatusValueSchema),
)

type Grant = typeof schemaGrant.Type
type Proposed = Grant["grants"][number]
type Open = typeof schemaOpen.Type

export type OfflineScope = {
  readonly host: string
  readonly spaces: ReadonlyArray<
    Pick<ComputerOfflineInput, "spaceId" | "folderIds" | "placeIds">
  >
  readonly expiresAt: number
  readonly noticesOnly: boolean
  readonly pendingFolderId?: string | undefined
  readonly valid: Effect.Effect<boolean>
}

type ObjectRow = typeof outerLeadObjects.$inferSelect

export const makeOfflineAccess = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  const issueGrants = yield* Config.Boolean("OUTER_OFFLINE_GRANTS").pipe(
    Config.withDefault(true),
    Effect.orElseSucceed(() => false),
  )
  const guard = yield* offlineGuardState(database)
  const editing = yield* Semaphore.make(1)
  const clients = yield* LeadClients
  const signer = yield* LeadSigner
  const connections = yield* LeadConnections
  const members = yield* LeadMembers
  const replica = yield* LeadReplica
  const keys = yield* ComputerKeyService
  const verifier = yield* FleetEd25519Verifier
  const read = (owner: LeadOwner, key: string) =>
    database.db
      .select()
      .from(outerLeadObjects)
      .where(
        and(
          eq(outerLeadObjects.owner, leadOwnerId(owner)),
          eq(outerLeadObjects.key, key),
        ),
      )
      .get()
  const policies = (owner?: LeadOwner) =>
    database.db
      .select()
      .from(outerLeadObjects)
      .where(
        and(
          like(outerLeadObjects.key, "computer/%/offline-policy"),
          owner ? eq(outerLeadObjects.owner, leadOwnerId(owner)) : undefined,
        ),
      )
      .orderBy(outerLeadObjects.owner, outerLeadObjects.key)
      .all()
  const write = (
    owner: LeadOwner,
    key: string,
    expected: string | null,
    value: LeadJson,
  ) =>
    Effect.gen(function* () {
      const message = yield* signer.write({
        schema: LEAD_WRITE_SCHEMA,
        owner,
        author: yield* clients.computer,
        key,
        expected,
        value,
        content: [],
        writtenAt: new Date(yield* Clock.currentTimeMillis).toISOString(),
      })
      const answer = yield* clients.of(owner).write({ write: message })
      return answer.outcome === "written"
    })
  const keyOf = (owner: LeadOwner, computer: string) =>
    Effect.gen(function* () {
      if (yield* members.removed({ owner, computer })) return undefined
      return Option.getOrUndefined(yield* members.keyOf({ owner, computer }))
    })
  const status = (owner: LeadOwner, computer: string) =>
    read(owner, leadComputerStatusKey(computer)).pipe(
      Effect.map((row) =>
        row ? Option.getOrUndefined(decodeStatus(row.valueJson)) : undefined,
      ),
    )
  const eligible = (owner: LeadOwner, computer: string) =>
    Effect.gen(function* () {
      const current = yield* status(owner, computer)
      if (current?.offlineProtocol !== 1) return undefined
      return (yield* keyOf(owner, computer))?.keyId
    })
  const verify = (
    owner: LeadOwner,
    computer: string,
    value: OfflineStatement,
    signature: string,
  ) =>
    Effect.gen(function* () {
      const key = yield* keyOf(owner, computer)
      if (!key) return false
      return yield* verifier
        .verifyEd25519({
          publicKeyMultibase: key.publicKeyMultibase,
          payload: computerStatementBytes(value),
          signature,
        })
        .pipe(Effect.orElseSucceed(() => false))
    })
  const termOf = (owner: LeadOwner) =>
    replica.held(owner).pipe(Effect.map((cursor) => cursor.term))
  const publish = (owner: LeadOwner, request: ComputerOfflineInput) =>
    Effect.gen(function* () {
      const host = yield* clients.computer
      if (!issueGrants && request.enabled)
        return "New offline access is disabled on this computer."
      if (owner.kind !== "context_identity" || request.peer === host)
        return "Choose another computer of this account."
      const link = yield* connections.linkOf(owner)
      if (
        !(yield* connections.leads(owner)) &&
        (Option.isNone(link) || link.value.welcome.protocol < 7)
      )
        return "Reconnect to an updated lead to change offline access."
      const view = yield* connections.view(owner)
      if (!view.caughtUp || view.provisionalUntil !== undefined)
        return "Wait for the current lead to finish syncing."
      const hostKey = yield* eligible(owner, host)
      const peerKey = yield* eligible(owner, request.peer)
      const term = yield* termOf(owner)
      if (
        !term ||
        !(yield* eligible(owner, term.lead)) ||
        !hostKey ||
        (!peerKey && request.enabled)
      )
        return "Update and connect both computers and the lead before enabling offline access."
      const key = policyKey(host)
      const row = yield* read(owner, key)
      const held = row
        ? Option.getOrUndefined(decodePolicy(row.valueJson))
        : undefined
      if (row && !held) return "The existing offline policy could not be read."
      const entries =
        held?.hostKey === hostKey
          ? held.entries.filter(
              (entry) =>
                entry.request.peer !== request.peer ||
                entry.request.spaceId !== request.spaceId,
            )
          : []
      if (!request.enabled && entries.length === held?.entries.length)
        return undefined
      if (request.enabled && peerKey) entries.push({ request, peerKey })
      if (entries.length > 128)
        return "Remove an existing offline permission before adding another."
      if (
        !(yield* write(owner, key, row?.version ?? null, { hostKey, entries }))
      )
        return "The policy changed. Refresh the computer list and try again."
      return undefined
    }).pipe(
      Effect.orElseSucceed(
        () =>
          "The lead could not save the offline permission. Reconnect and try again.",
      ),
    )

  const configure = (owner: LeadOwner, request: ComputerOfflineInput) =>
    editing
      .withPermits(1)(
        Effect.gen(function* () {
          const host = yield* clients.computer
          const { peer, spaceId } = request
          const withdrawal = { owner: leadOwnerId(owner), host, peer, spaceId }
          if (!request.enabled) {
            const saved = yield* read(owner, policyKey(host))
            const policy = saved
              ? Option.getOrUndefined(decodePolicy(saved.valueJson))
              : undefined
            if (
              policy?.entries.some(
                (entry) =>
                  entry.request.peer === peer &&
                  entry.request.spaceId === spaceId,
              )
            )
              yield* guard.revoke(withdrawal)
            return undefined
          }
          const error = yield* publish(owner, request)
          if (!error) yield* guard.clear(withdrawal)
          return error
        }),
      )
      .pipe(
        Effect.orElseSucceed(
          () => "This computer could not save the offline permission.",
        ),
      )
  const withdraw = editing.withPermits(1)(
    Effect.gen(function* () {
      for (const where of yield* guard.pending) {
        const owner = personRef(where.owner)
        const row = yield* read(owner, policyKey(where.host))
        if (!row) continue
        const entries = Option.getOrUndefined(
          decodePolicy(row.valueJson),
        )?.entries
        if (!entries) continue
        const held = entries.find(
          ({ request }) =>
            request.peer === where.peer && request.spaceId === where.spaceId,
        )
        if (!held) yield* guard.clear(where)
        else if (where.host === (yield* clients.computer))
          yield* publish(owner, { ...held.request, enabled: false })
      }
    }),
  )

  const issue = (owner: LeadOwner, rows: ReadonlyArray<ObjectRow>) =>
    Effect.gen(function* () {
      if (
        owner.kind !== "context_identity" ||
        !(yield* connections.leads(owner))
      )
        return
      const lead = yield* clients.computer
      const term = yield* termOf(owner)
      if (
        !term ||
        term.lead !== lead ||
        (yield* connections.aloneSinceStart(owner))
      )
        return
      const standing = yield* connections.standingOf(owner)
      if (
        standing.provisionalAlone ||
        standing.provisionalUntil > (yield* Clock.currentTimeMillis)
      )
        return
      const key = grantsKey(lead)
      const current = yield* read(owner, key)
      const previous = current
        ? Option.getOrUndefined(decodeGrant(current.valueJson))?.value
        : undefined
      const clock = yield* guard.observe(owner)
      if (!clock) return
      const { now } = clock
      const sameTerm =
        previous?.term.term === term.term && previous.term.lead === term.lead
      const present = new Set(
        (yield* connections.present(owner)).map((item) => item.computer),
      )
      present.add(lead)
      const grants: Proposed[] = []
      for (const row of rows) {
        const host = POLICY_KEY.exec(row.key)?.[1]
        const policy = Option.getOrUndefined(decodePolicy(row.valueJson))
        if (
          !host ||
          !policy ||
          !policy.entries.length ||
          policy.hostKey !== (yield* eligible(owner, host))
        )
          continue
        for (const { request, peerKey } of policy.entries) {
          if (
            !request.enabled ||
            request.peer === host ||
            peerKey !== (yield* eligible(owner, request.peer))
          )
            continue
          const rules =
            (yield* read(owner, leadSpaceRulesKey(request.spaceId)))?.version ??
            null
          const entry = {
            host,
            peer: request.peer,
            policy: row.version,
            spaceId: request.spaceId,
            rules,
          }
          const old = sameTerm
            ? previous.grants.find(
                (g) =>
                  g.host === host &&
                  g.peer === entry.peer &&
                  g.policy === entry.policy &&
                  g.spaceId === entry.spaceId &&
                  g.rules === rules,
              )
            : undefined
          const both = present.has(host) && present.has(request.peer)
          if (
            old &&
            (!both ||
              (now < old.issuedAt + HOUR &&
                (clock.invalidBefore === null ||
                  old.issuedAt > clock.invalidBefore)))
          )
            grants.push(old)
          else if (both)
            grants.push({ ...entry, issuedAt: now, expiresAt: now + VALID_FOR })
        }
      }
      if (grants.length > 512) return
      if (!grants.length && !previous?.grants.length) return
      if (sameTerm && Equal.equals(previous.grants, grants)) return
      const value: Grant = {
        domain: "outer.offline-access.v1",
        owner: owner.contextIdentityId,
        term: { lead, term: term.term },
        grants,
      }
      const signature = yield* keys.sign(value)
      yield* write(owner, key, current?.version ?? null, { value, signature })
    })
  const refresh = Effect.gen(function* () {
    yield* withdraw
    const byOwner = new Map<string, ObjectRow[]>()
    for (const row of yield* policies()) {
      if (!row.owner.startsWith("ctx_")) continue
      const rows = byOwner.get(row.owner) ?? []
      rows.push(row)
      byOwner.set(row.owner, rows)
    }
    for (const [owner, rows] of byOwner)
      yield* issue(personRef(owner), issueGrants ? rows : [])
  }).pipe(
    Effect.catch(() =>
      Effect.logWarning(
        "The lead will retry refreshing offline collaboration permissions.",
      ),
    ),
  )
  yield* Effect.forkScoped(
    Effect.forever(refresh.pipe(Effect.andThen(Effect.sleep("3 seconds")))),
  )

  const latest = (owner: LeadOwner) =>
    Effect.gen(function* () {
      const term = yield* termOf(owner)
      if (!term) return undefined
      const current = yield* read(owner, grantsKey(term.lead))
      if (!current) return undefined
      const signed = Option.getOrUndefined(decodeGrant(current.valueJson))
      if (!signed) return undefined
      const { value, signature } = signed
      if (
        value.owner !== leadOwnerId(owner) ||
        value.term.lead !== term.lead ||
        value.term.term !== term.term ||
        !(yield* verify(owner, term.lead, value, signature))
      )
        return undefined
      return value
    })
  const within = (
    clock: Effect.Success<ReturnType<typeof guard.observe>>,
    grant: Proposed,
  ) =>
    clock !== undefined &&
    grant.expiresAt - grant.issuedAt === VALID_FOR &&
    clock.now + CLOCK_MARGIN >= grant.issuedAt &&
    clock.now < grant.expiresAt &&
    (clock.invalidBefore === null || grant.issuedAt > clock.invalidBefore)
  const permitted = (owner: LeadOwner, host: string, peer: string) =>
    Effect.gen(function* () {
      const grant = yield* latest(owner)
      if (!grant) return undefined
      const clock = yield* guard.observe(owner)
      let expiresAt = Infinity
      const row = yield* read(owner, policyKey(host))
      if (!row) return undefined
      const policy = Option.getOrUndefined(decodePolicy(row.valueJson))
      if (!policy || policy.hostKey !== (yield* eligible(owner, host)))
        return undefined
      const key = yield* eligible(owner, peer)
      const spaces: ComputerOfflineInput[] = []
      for (const { request, peerKey } of policy.entries) {
        if (!request.enabled || request.peer !== peer || peerKey !== key)
          continue
        const entry = grant.grants.find(
          (g) =>
            g.host === host &&
            g.peer === peer &&
            g.policy === row.version &&
            g.spaceId === request.spaceId,
        )
        if (
          !entry ||
          !within(clock, entry) ||
          entry.rules !==
            ((yield* read(owner, leadSpaceRulesKey(request.spaceId)))
              ?.version ?? null)
        )
          continue
        if (
          yield* guard.revoked({
            owner: leadOwnerId(owner),
            host,
            peer,
            spaceId: request.spaceId,
          })
        )
          continue
        spaces.push(request)
        expiresAt = Math.min(expiresAt, entry.expiresAt)
      }
      return spaces.length
        ? { spaces, policy: row.version, expiresAt }
        : undefined
    })
  const view = (owner: LeadOwner) =>
    Effect.gen(function* () {
      const result: ComputerOfflineView[] = []
      const here = yield* clients.computer
      const grant = yield* latest(owner)
      const clock = grant && (yield* guard.observe(owner))
      for (const row of yield* policies(owner)) {
        const host = POLICY_KEY.exec(row.key)?.[1]
        const policy = Option.getOrUndefined(decodePolicy(row.valueJson))
        if (!host || !policy) continue
        for (const { request, peerKey } of policy.entries) {
          const { peer, spaceId, folderIds, placeIds } = request
          if (host !== here && peer !== here) continue
          const issued = grant?.grants.find(
            (g) =>
              g.host === host &&
              g.peer === peer &&
              g.policy === row.version &&
              g.spaceId === spaceId,
          )
          const withdrawn =
            (yield* guard.revoked({
              owner: leadOwnerId(owner),
              host,
              peer,
              spaceId,
            })) ||
            peerKey !== (yield* eligible(owner, peer)) ||
            policy.hostKey !== (yield* eligible(owner, host))
          const matches =
            issued &&
            issued.rules ===
              ((yield* read(owner, leadSpaceRulesKey(spaceId)))?.version ??
                null)
          result.push({
            host,
            peer,
            spaceId,
            folderIds,
            placeIds,
            expiresAt: issued?.expiresAt ?? null,
            state: withdrawn
              ? "withdrawn"
              : !matches
                ? "pending"
                : within(clock, issued)
                  ? "active"
                  : "expired",
          })
        }
      }
      return result
    }).pipe(Effect.orElseSucceed((): ComputerOfflineView[] => []))
  const scopeFor = (
    input: Pick<
      Open,
      "owner" | "host" | "opener" | "target" | "offer" | "pendingFolderId"
    >,
  ) =>
    Effect.gen(function* () {
      const owner = personRef(input.owner)
      const { host, opener, target, offer } = input
      const noticesOnly = host === opener
      if (
        opener === target ||
        (!noticesOnly && host !== target) ||
        (noticesOnly && offer !== "places")
      )
        return undefined
      const peer = noticesOnly ? target : opener
      const permission = yield* permitted(owner, host, peer)
      if (!permission) return undefined
      const spaces = permission.spaces.filter((rule) =>
        offer === "content"
          ? rule.folderIds.length > 0
          : rule.placeIds.length > 0,
      )
      if (!spaces.length) return undefined
      const pendingFolderId = input.pendingFolderId ?? undefined
      if (
        pendingFolderId !== undefined &&
        (offer !== "content" ||
          !spaces.some((s) => s.folderIds.includes(pendingFolderId)))
      )
        return undefined
      const valid = Effect.gen(function* () {
        if ((yield* Clock.currentTimeMillis) >= permission.expiresAt)
          return false
        const current = yield* permitted(owner, host, peer)
        return (
          !!current &&
          current.policy === permission.policy &&
          spaces.every((s) =>
            current.spaces.some((g) => g.spaceId === s.spaceId),
          )
        )
      }).pipe(Effect.orElseSucceed(() => false))
      return {
        policy: permission.policy,
        scope: {
          host,
          spaces,
          noticesOnly,
          pendingFolderId,
          valid,
          expiresAt: permission.expiresAt,
        } satisfies OfflineScope,
      }
    })
  const outgoing = (
    owner: LeadOwner,
    target: string,
    offer: LeadChannelOffer,
    noticesOnly = false,
    pendingFolderId?: string,
  ) =>
    Effect.gen(function* () {
      if (
        owner.kind !== "context_identity" ||
        (offer !== "content" && offer !== "places")
      )
        return undefined
      if (
        Option.isSome(yield* connections.linkOf(owner)) ||
        (yield* connections.leads(owner))
      )
        return undefined
      const opener = yield* clients.computer
      const host = noticesOnly ? opener : target
      const request = {
        owner: owner.contextIdentityId,
        target,
        host,
        opener,
        offer,
        pendingFolderId: pendingFolderId ?? null,
      }
      const permission = yield* scopeFor(request)
      if (!permission) return undefined
      const remote = yield* status(owner, target)
      if (!remote?.addresses || !remote.offers.includes(offer)) return undefined
      const value: Open = {
        ...request,
        domain: "outer.offline-open.v1",
        policy: permission.policy,
        channel: `ch_${Base64Url.encode(crypto.getRandomValues(new Uint8Array(16)))}`,
        issuedAt: yield* Clock.currentTimeMillis,
      }
      const signature = yield* keys.sign(value)
      const token =
        OPEN_PREFIX +
        Base64Url.encode(
          new TextEncoder().encode(JSON.stringify({ value, signature })),
        )
      return {
        owner,
        peer: target,
        offer,
        opener,
        channel: value.channel,
        ticket: token,
        offline: permission.scope,
        addresses: remote.addresses,
      }
    }).pipe(Effect.orElseSucceed(() => undefined))
  const used = new Map<string, number>()
  const accept = (token: string) =>
    Effect.gen(function* () {
      if (!token.startsWith(OPEN_PREFIX) || token.length > 3072)
        return undefined
      const decoded = yield* Effect.fromResult(
        Base64Url.decode(token.slice(OPEN_PREFIX.length)),
      )
      const signed = Option.getOrUndefined(
        decodeOpen(new TextDecoder().decode(decoded), {
          onExcessProperty: "error",
        }),
      )
      if (!signed) return undefined
      const { value, signature } = signed
      const now = yield* Clock.currentTimeMillis
      if (
        Math.abs(now - value.issuedAt) > OPEN_WITHIN ||
        value.target !== (yield* clients.computer)
      )
        return undefined
      const owner = personRef(value.owner)
      if (!(yield* verify(owner, value.opener, value, signature)))
        return undefined
      const permission = yield* scopeFor(value)
      if (!permission || permission.policy !== value.policy) return undefined
      for (const [id, until] of used) if (until < now) used.delete(id)
      if (used.has(value.channel) || used.size >= 4096) return undefined
      used.set(value.channel, value.issuedAt + OPEN_WITHIN)
      return {
        owner,
        peer: value.opener,
        opener: value.opener,
        offer: value.offer,
        channel: value.channel,
        ticket: token,
        offline: permission.scope,
      }
    }).pipe(Effect.orElseSucceed(() => undefined))
  return { configure, view, outgoing, accept }
})
