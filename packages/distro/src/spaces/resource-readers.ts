import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, eq, inArray } from "drizzle-orm"
import { outerSpaceFolderVersions } from "#outer/database/space-folder-schema"
import {
  descendsFrom,
  headObjectHere,
} from "#outer/folders/folder-head-objects"
import type { SpaceRulesRevision } from "#outer/spaces/space-rules-read"
import type { ContextIdentityRef } from "@outer/gate/contracts/context-identity"
import {
  LeadComputerServicesValueSchema,
  leadComputerServicesKey,
} from "@outer/gate/contracts/lead-computer-services"
import {
  leadOwnerId,
  leadFolderHeadKey,
  LeadSpaceRulesValueSchema,
  leadSpaceRulesKey,
} from "@outer/gate/contracts/lead"
import { ownerPrincipalRefsEqual } from "@outer/gate/contracts/owner-principal"
import type { PeerWireType } from "@outer/gate/contracts/peer-wire"
import { Duration, Effect, Option, Schema } from "effect"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import { ComputerServiceCalls } from "#outer/fleet/computer-services"
import { LeadClients } from "#outer/lead/lead-client"
import { LeadConnections } from "#outer/lead/lead-connections"
import { leadGrantedOfflineAccess } from "#outer/lead/offline-grants"
import { resourceFailure } from "#outer/spaces/resource-failure"

const unavailable = () =>
  resourceFailure(
    "unavailable",
    "Wait for this computer to reach the lead and confirm the current Space permissions.",
  )
const upgrade = () =>
  resourceFailure(
    "unsupported",
    "Update the Space’s computers before using restricted Folders. A participating reader cannot enforce the current permissions.",
  )
export function askResourceReader(
  actor: ContextIdentityRef,
  computerId: string,
  value: PeerWireType<"resource-bindings.request">,
) {
  return Effect.gen(function* () {
    const calls = yield* Effect.serviceOption(ComputerServiceCalls)
    if (Option.isNone(calls))
      return yield* Effect.fail(
        resourceFailure(
          "unavailable",
          "The service for checking permissions on another computer is still starting.",
        ),
      )
    const answer = yield* calls.value
      .ask({
        service: "resource-bindings-v1",
        name: "resource-bindings.request",
        personId: actor.contextIdentityId,
        computerId,
        computerName: computerId,
        value,
        what: "Checking Folder permissions",
        cannot: "verify Space binding permissions",
        changes: false,
        within: Duration.seconds(5),
      })
      .pipe(
        Effect.mapError((failure) =>
          failure.older
            ? upgrade()
            : resourceFailure("unavailable", failure.message),
        ),
      )
    if ("_tag" in answer) return yield* Effect.fail(answer)
    return answer
  })
}

export function confirmsSpaceRules(
  actor: ContextIdentityRef,
  revision: SpaceRulesRevision,
  approvedVersion: string,
  leadHead: string | null | undefined,
) {
  if (approvedVersion === revision.versionId) return Effect.succeed(true)
  return Effect.gen(function* () {
    if (!leadHead || !revision.digest) return false
    const db = yield* SqliteGatewayDatabase
    const { folderId, versionId } = revision
    const head = yield* headObjectHere(db, {
      owner: leadOwnerId(actor),
      folderId,
    })
    if (
      Option.isNone(head) ||
      head.value.queuedHere ||
      head.value.version !== leadHead ||
      head.value.state.kind !== "version" ||
      head.value.state.versionId !== versionId
    )
      return false
    const rows = yield* db.db
      .select({
        id: outerSpaceFolderVersions.versionId,
        digest: outerSpaceFolderVersions.rulesDigest,
        revision: outerSpaceFolderVersions.rulesRevision,
        text: outerSpaceFolderVersions.rulesText,
      })
      .from(outerSpaceFolderVersions)
      .where(
        and(
          eq(outerSpaceFolderVersions.folderId, folderId),
          inArray(outerSpaceFolderVersions.versionId, [
            versionId,
            approvedVersion,
          ]),
        ),
      )
      .all()
    const approved = rows.find((row) => row.id === approvedVersion)
    const active = rows.find((row) => row.id === versionId)
    if (
      !approved ||
      !active ||
      !approved.text ||
      active.text !== approved.text ||
      approved.digest !== revision.digest ||
      active.digest !== revision.digest ||
      approved.revision !== revision.revision ||
      active.revision !== revision.revision
    )
      return false
    return yield* descendsFrom(db, { versionId, ancestor: approvedVersion })
  }).pipe(Effect.mapError(unavailable))
}

export function checkResourceReaders(
  actor: ContextIdentityRef,
  spaceId: string,
  revision: SpaceRulesRevision,
) {
  return Effect.gen(function* () {
    const connections = yield* Effect.serviceOption(LeadConnections)
    const clients = yield* Effect.serviceOption(LeadClients)
    if (
      Option.isNone(connections) ||
      Option.isNone(clients) ||
      !(yield* connections.value.leads(actor))
    )
      return yield* Effect.fail(unavailable())
    const { term } = yield* connections.value.view(actor)
    if (
      term &&
      (yield* leadGrantedOfflineAccess(actor.contextIdentityId, term, spaceId))
    )
      return yield* Effect.fail(
        resourceFailure(
          "unsupported",
          "Wait for this Space’s offline permissions to expire or revoke them before using restricted Folders.",
        ),
      )
    const paired = yield* (yield* OuterComputerPairingRepository)
      .listActivePairedComputers({ personId: actor.contextIdentityId })
      .pipe(Effect.mapError(unavailable))
    const present = yield* connections.value.present(actor)
    const peers = new Set([
      ...paired.map(({ peer }) => peer.computerId),
      ...present.map(({ computer }) => computer),
    ])
    const here = yield* clients.value.computer.pipe(
      Effect.mapError(unavailable),
    )
    peers.delete(here)
    const key = leadSpaceRulesKey(spaceId)
    const headKey = leadFolderHeadKey(revision.folderId)
    const answer = yield* clients.value
      .of(actor)
      .read({
        keys: [key, headKey, ...Array.from(peers, leadComputerServicesKey)],
      })
      .pipe(Effect.mapError(unavailable))
    if (answer.outcome !== "read")
      return yield* Effect.fail(
        resourceFailure(
          "unavailable",
          "The lead could not confirm the current Space and computer revisions.",
        ),
      )
    const value = (k: string) => answer.objects.find((o) => o.key === k)?.value
    const rules = Schema.decodeUnknownOption(LeadSpaceRulesValueSchema)(
      value(key),
    )
    if (
      Option.isNone(rules) ||
      !ownerPrincipalRefsEqual(rules.value.access.owner, actor) ||
      !(yield* confirmsSpaceRules(
        actor,
        revision,
        rules.value.versionId,
        answer.objects.find((object) => object.key === headKey)?.version,
      ))
    )
      return yield* Effect.fail(
        resourceFailure(
          "unavailable",
          Option.isNone(rules)
            ? "Wait for the Space’s first approved rules to reach the lead."
            : "Wait for these Space rules to match the lead’s approved revision.",
        ),
      )
    for (const computer of peers) {
      const services = Schema.decodeUnknownOption(
        LeadComputerServicesValueSchema,
      )(value(leadComputerServicesKey(computer)))
      if (
        Option.isNone(services) ||
        !services.value.services.includes("resource-bindings-v1")
      )
        return yield* Effect.fail(upgrade())
    }
    yield* Effect.forEach(
      present.filter(({ computer }) => peers.has(computer)),
      ({ computer }) =>
        connections.value.confirmPeerService(
          actor,
          computer,
          "resource-bindings-v1",
          Effect.gen(function* () {
            const reply = yield* askResourceReader(actor, computer, {
              protocol: 1,
              kind: "support",
            })
            if (reply.kind !== "supported") return yield* Effect.fail(upgrade())
            return yield* Effect.void
          }),
        ),
      { concurrency: 4, discard: true },
    )
    if (!(yield* connections.value.leads(actor)))
      return yield* Effect.fail(unavailable())
    return yield* Effect.void
  })
}
