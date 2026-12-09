import { Journal } from "#outer/journal/journal"
import {
  computerWebhookHosts,
  configureComputerWebhooks,
  rememberObservedWebhooks,
} from "#outer/fleet/computer-webhooks"
import { InfrastructureHostProvider } from "@outer/fleet-computer-provider"
import type { ContextIdentityRef } from "@outer/gate/contracts/context-identity"
import type { ComputerPeer } from "@outer/gate/contracts/computer-pairing"
import {
  canonicalJson,
  compareCanonicalText,
} from "@outer/utils/canonical-json"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Context, Effect, Layer, Option, Predicate, Schema } from "effect"
import { ContextIdentityPersistenceRepository } from "#outer/database/context-identity-repository"
import { PersonMembers } from "#outer/fleet/person-members"
import { JournalReader } from "#outer/journal/read"
import {
  COMPUTERS_SUBJECT,
  ComputerAddedSchema,
  byComputerRevision,
  computerLeadPolicies,
  type ComputerLeadPolicy,
  ComputerRemovedSchema,
  computerAddedKind,
  computerRemovedKind,
  computerWebhooksKind,
  ComputerWebhooksSchema,
  settlePersonAddressBook,
} from "#outer/computers/computer-journal"
import { ComputerKeyService } from "#outer/computers/computer-key"
import { OuterUsersRepository } from "#outer/users/repository"

import {
  ComputerLeadOrderValueSchema,
  ComputerLeadTermValueSchema,
  computerLeadOrderKind,
  computerLeadTermKind,
} from "#outer/fleet/computer-lead-journal"
import type {
  LeadOrderEntry,
  LeadTermEntry,
} from "#outer/fleet/computer-lead-rank"

const decodeAdded = Schema.decodeUnknownEffect(ComputerAddedSchema)
const decodeLeadOrder = Schema.decodeUnknownEffect(ComputerLeadOrderValueSchema)
const decodeLeadTerm = Schema.decodeUnknownEffect(ComputerLeadTermValueSchema)
const decodeRemoved = Schema.decodeUnknownEffect(ComputerRemovedSchema)

const computerKey = (computerId: string, keyId: string) =>
  canonicalJson([computerId, keyId])

export type FleetComputers = {
  readonly members: ReadonlyMap<string, ComputerPeer>
  readonly addedAt: ReadonlyMap<string, string>
  readonly removed: ReadonlyMap<string, string>
  readonly departed: ReadonlyMap<
    string,
    { readonly name: string; readonly recordedBy: ReadonlySet<string> }
  >
  readonly hosted: ReadonlySet<string>
  readonly webhooks: ReadonlyMap<string, boolean>
  readonly webhookRevisions: ReadonlyMap<string, string>
  readonly leadPolicies: ReadonlyMap<string, ComputerLeadPolicy>
  readonly firstApprover: string | undefined
  readonly successors: ReadonlyMap<string, string>
  readonly inheritedSince: ReadonlyMap<string, string>
  readonly leadOrders: ReadonlyArray<LeadOrderEntry>
  readonly leadTerms: ReadonlyArray<LeadTermEntry>
}

const makeFleetMembership = Effect.gen(function* () {
  const journal = yield* Journal
  const infrastructure = yield* Effect.serviceOption(InfrastructureHostProvider)
  const reader = yield* JournalReader
  const identities = yield* ContextIdentityPersistenceRepository
  const users = yield* OuterUsersRepository
  const keys = yield* ComputerKeyService
  const personMembers = yield* PersonMembers
  const database = yield* SqliteGatewayDatabase
  const settledAtStart = new Set<string>()

  const removedFromMembers = (
    owner: ContextIdentityRef,
    self: {
      readonly computer: { readonly computerId: string }
      readonly computerKey: { readonly keyId: string }
    },
  ) =>
    personMembers.view(owner).pipe(
      Effect.map((view) => {
        const own = view.standings.filter(
          (standing) =>
            standing.member.kind === "computer" &&
            standing.member.computerId === self.computer.computerId &&
            standing.key.keyId === self.computerKey.keyId,
        )
        return own.length === 0 ||
          own.some((standing) => standing.until === null)
          ? undefined
          : own
              .map((standing) => standing.until!)
              .toSorted(compareCanonicalText)
              .at(-1)
      }),
      Effect.catch(() => Effect.succeed(undefined)),
    )

  const computersOf = (input: {
    readonly personId: string
    readonly owner: ContextIdentityRef
  }) =>
    Effect.gen(function* () {
      const history = yield* reader.history({
        reader: { kind: "person", personId: input.personId },
        scope: { kind: "context", context: input.owner },
        group: computerAddedKind.group,
        subject: COMPUTERS_SUBJECT,
      })
      const standings = (yield* personMembers.view(input.owner)).standings
      const memberKeys = (live: boolean) =>
        new Set(
          standings.flatMap((standing) =>
            standing.member.kind === "computer" &&
            (!live || standing.until === null)
              ? [computerKey(standing.member.computerId, standing.key.keyId)]
              : [],
          ),
        )
      const everMember = memberKeys(false)
      const liveMember = memberKeys(true)
      const members = new Map<string, ComputerPeer>()
      const addedAt = new Map<string, string>()
      const removed = new Map<string, string>()
      const departed = new Map<
        string,
        { readonly name: string; readonly recordedBy: Set<string> }
      >()
      const provisioned = new Set<string>()
      const webhooks = new Map<string, boolean>()
      const webhookRevisions = new Map<string, string>()
      const leadOrders: Array<LeadOrderEntry> = []
      let firstApprover: string | undefined
      const firstAdded = new Map<string, string>()
      const successors = new Map<string, string>()
      const inheritedSince = new Map<string, string>()
      const earliest = (
        values: ReadonlyArray<string | undefined>,
      ): string | undefined =>
        values
          .filter((value): value is string => value !== undefined)
          .toSorted(compareCanonicalText)[0]
      const standingSince = (computerId: string) =>
        computerId === firstApprover
          ? ""
          : earliest([
              firstAdded.get(computerId),
              inheritedSince.get(computerId),
            ])
      const leadTerms: Array<LeadTermEntry> = []
      const entries = history
        .flatMap((item) => (item.status === "read" ? [item.entry] : []))
        .toSorted(byComputerRevision)
      for (const entry of entries) {
        if (
          entry.kind === computerLeadOrderKind.kind &&
          entry.version === computerLeadOrderKind.version
        )
          leadOrders.push({
            entryId: entry.entryId,
            author: entry.writtenBy.computer.computerId,
            value: yield* decodeLeadOrder(entry.value),
          })
        if (
          entry.kind === computerLeadTermKind.kind &&
          entry.version === computerLeadTermKind.version
        )
          leadTerms.push({
            entryId: entry.entryId,
            authoredAt: entry.authoredAt,
            value: yield* decodeLeadTerm(entry.value),
          })
        if (entry.kind === computerWebhooksKind.kind) {
          const value = yield* Schema.decodeUnknownEffect(
            ComputerWebhooksSchema,
          )(entry.value)
          webhooks.set(value.computerId, value.enabled)
          webhookRevisions.set(value.computerId, value.revision)
        }
        if (
          entry.kind === computerAddedKind.kind &&
          entry.version === computerAddedKind.version
        ) {
          const added = yield* decodeAdded(entry.value)
          const approver = computerKey(
            added.approver.identity.computerId,
            added.approver.computerKey.keyId,
          )
          if (everMember.has(approver))
            firstApprover ??= added.approver.identity.computerId
          const computer = computerKey(
            added.computer.identity.computerId,
            added.computer.computerKey.keyId,
          )
          for (const [computerId, key] of [
            [added.approver.identity.computerId, approver],
            [added.computer.identity.computerId, computer],
          ] as const)
            if (everMember.has(key) && !firstAdded.has(computerId))
              firstAdded.set(computerId, entry.authoredAt)
          if (!removed.has(approver) && liveMember.has(approver)) {
            members.set(approver, added.approver)
            if (!addedAt.has(approver)) addedAt.set(approver, entry.authoredAt)
          }
          if (!everMember.has(computer)) continue
          removed.delete(computer)
          departed.delete(added.computer.identity.computerId)
          if (liveMember.has(computer)) {
            members.set(computer, added.computer)
            addedAt.set(computer, entry.authoredAt)
          }
          const successor = added.computer.identity.computerId
          if (added.replaces !== null && added.replaces !== successor) {
            successors.set(added.replaces, successor)
            const since = earliest([
              standingSince(added.replaces),
              inheritedSince.get(successor),
            ])
            if (since !== undefined) inheritedSince.set(successor, since)
          }
          if (added.approval === "provisioning") provisioned.add(computer)
        }
        if (
          entry.kind === computerRemovedKind.kind &&
          entry.version === computerRemovedKind.version
        ) {
          const gone = yield* decodeRemoved(entry.value)
          const key = computerKey(gone.computer.computerId, gone.keyId)
          members.delete(key)
          webhooks.delete(gone.computer.computerId)
          webhookRevisions.delete(gone.computer.computerId)
          removed.set(key, entry.authoredAt)
          const recordedBy =
            departed.get(gone.computer.computerId)?.recordedBy ??
            new Set<string>()
          recordedBy.add(entry.writtenBy.computer.computerId)
          departed.set(gone.computer.computerId, {
            name: gone.computer.displayName,
            recordedBy,
          })
        }
      }
      const hosted = new Set(
        [...members].flatMap(([key, peer]) =>
          provisioned.has(key) ? [peer.identity.computerId] : [],
        ),
      )
      return {
        members,
        addedAt,
        removed,
        departed,
        hosted,
        webhooks,
        webhookRevisions,
        leadPolicies: yield* computerLeadPolicies(entries),
        firstApprover,
        successors,
        inheritedSince,
        leadOrders,
        leadTerms,
      } satisfies FleetComputers
    })

  const reconcilePerson = (input: {
    readonly personId: string
    readonly owner: ContextIdentityRef
  }) =>
    Effect.gen(function* () {
      const computers = yield* computersOf(input)
      const self = yield* keys.current()
      if (!settledAtStart.has(input.personId))
        yield* settlePersonAddressBook(
          database,
          input.personId,
          self.computer.computerId,
        ).pipe(
          Effect.tap(() =>
            Effect.sync(() => settledAtStart.add(input.personId)),
          ),
          Effect.catch((cause) =>
            Effect.logWarning(
              "The person's paired computers could not be settled when this computer started; the next convergence tries again.",
              { cause },
            ),
          ),
        )
      const removedAt = [
        computers.removed.get(
          computerKey(self.computer.computerId, self.computerKey.keyId),
        ),
        yield* removedFromMembers(input.owner, self),
      ]
        .filter(Predicate.isNotUndefined)
        .toSorted(compareCanonicalText)
        .at(-1)
      if (removedAt !== undefined)
        yield* users.forgetProviderLogins({
          personId: input.personId,
          before: removedAt,
        })
      return computers
    })

  const people = Effect.gen(function* () {
    const found: Array<{
      readonly personId: string
      readonly owner: ContextIdentityRef
    }> = []
    for (const user of yield* users.listUsers()) {
      if (user.status !== "active") continue
      const binding = yield* identities.getActiveLocalAuthContextBinding(
        user.id,
      )
      if (binding !== null)
        found.push({
          personId: binding.identity.contextIdentityId,
          owner: binding.identity,
        })
    }
    return found
  })

  return {
    reconcile: () =>
      Effect.gen(function* () {
        for (const person of yield* people) {
          const fleet = yield* reconcilePerson(person)
          if (Option.isSome(infrastructure))
            yield* Effect.gen(function* () {
              const hosts = yield* computerWebhookHosts(person.personId)
              for (const host of hosts) {
                const computerId = host.labels["outer-computer"]
                if (computerId === undefined) continue
                if (!fleet.hosted.has(computerId)) {
                  if (
                    host.webhooks?.enabled &&
                    infrastructure.value.configureWebhooks !== undefined
                  )
                    yield* infrastructure.value
                      .configureWebhooks({
                        hostId: host.hostId,
                        enabled: false,
                        requestId: `removed-webhook-receiver:${computerId}`,
                      })
                      .pipe(Effect.catch(() => Effect.void))
                  continue
                }
                const enabled = fleet.webhooks.get(computerId)
                const observed = host.webhooks
                if (observed !== undefined)
                  rememberObservedWebhooks(database, computerId, observed)
                if (
                  enabled === undefined ||
                  (observed?.enabled === enabled &&
                    (observed.status === "ready" ||
                      observed.status === "disabled"))
                )
                  continue
                yield* configureComputerWebhooks({
                  personId: person.personId,
                  computerId,
                  enabled,
                  requestId: fleet.webhookRevisions.get(computerId)!,
                }).pipe(Effect.catch(() => Effect.void))
              }
            }).pipe(
              Effect.provideService(
                InfrastructureHostProvider,
                infrastructure.value,
              ),
              Effect.provideService(Journal, journal),
            )
        }
      }),
    computers: computersOf,
    people,
  }
})

export class FleetMembership extends Context.Service<
  FleetMembership,
  Effect.Success<typeof makeFleetMembership>
>()("@outer/distro/FleetMembership") {}

export const fleetMembershipLayer = Layer.effect(
  FleetMembership,
  makeFleetMembership,
)
