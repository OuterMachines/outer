import { collectiveRoleAt } from "@outer/gate/contracts/collective-authority"
import { contextMemberAt } from "@outer/gate/contracts/context-identity"
import { contextMemberView } from "@outer/gate/contracts/context-members"
import { journalReadableRecordSchemaVersions } from "#outer/journal/entry"
import type { CollectiveContextRef } from "@outer/gate/contracts/collective-context"
import { FleetEd25519Verifier } from "@outer/gate/contracts/fleet-fact"
import {
  CollectiveSpaceConfigurationProofSchema,
  type CollectiveSpaceConfigurationProof,
} from "@outer/gate/contracts/collective-space-commands"
import { ownerPrincipalRefsEqual } from "@outer/gate/contracts/owner-principal"
import { spaceRulesText } from "@outer/gate/contracts/space-rules"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Effect, Option, Schema } from "effect"
import type { CollectiveState } from "#outer/collectives/collective-identity-lifecycle"
import {
  collectiveSpaceCreationDecisionBytes,
  CollectiveSpaceManagementError,
} from "#outer/collectives/collective-space-service"
import {
  COLLECTIVE_KIND_VERSION,
  COLLECTIVE_SPACE_CREATED,
  COLLECTIVE_STREAM_SUBJECT,
  CollectiveSpaceCreatedSchema,
  decodeCollectiveSpaceCreation,
} from "#outer/collectives/collective-stream"
import { readAuthorEntries } from "#outer/journal/seated-stream"
import { OuterSpacesRepository } from "#outer/spaces/repository"
import { SpaceRulesStore, type SpaceRulesPin } from "#outer/spaces/space-rules"

const fail = (message: string) =>
  Effect.fail(new CollectiveSpaceManagementError({ message }))
const decodeCreated = Schema.decodeUnknownEffect(CollectiveSpaceCreatedSchema)

export const readCollectiveSpaceConfigurationProof = (
  owner: CollectiveContextRef,
  spaceId: string,
  task?: {
    readonly rules?: SpaceRulesPin | undefined
    readonly standing?: boolean | undefined
  },
) =>
  Effect.gen(function* () {
    const spaces = yield* OuterSpacesRepository
    const database = yield* SqliteGatewayDatabase
    const ownedSpace = yield* spaces.getUserSpaceById(owner, spaceId)
    if (!ownedSpace)
      return yield* fail("Collective Space requires its actual owned rules.")
    const store = yield* SpaceRulesStore
    const view = yield* task === undefined
      ? store.current(ownedSpace.id)
      : store.forTask({
          spaceId: ownedSpace.id,
          pin: task.rules,
          standing: task.standing === true,
        })
    if (view.revision.digest === null)
      return yield* fail("Collective Space requires its actual owned rules.")
    const entries = yield* readAuthorEntries({
      database,
      scope: { kind: "collective", collective: owner },
      group: "configuration",
      recordSchemaVersions: journalReadableRecordSchemaVersions(
        COLLECTIVE_SPACE_CREATED,
        COLLECTIVE_KIND_VERSION,
      ),
      subject: COLLECTIVE_STREAM_SUBJECT,
    })
    for (const entry of entries) {
      const created = yield* decodeCreated(entry.value)
      if (created.spaceId !== ownedSpace.id) continue
      return yield* Schema.decodeUnknownEffect(
        CollectiveSpaceConfigurationProofSchema,
      )({
        spaceId: ownedSpace.id,
        spaceSlug: ownedSpace.slug,
        rules: view.file,
        rulesDigest: view.revision.digest,
        creation: yield* decodeCollectiveSpaceCreation(created.creation),
      })
    }
    return yield* fail(
      "Collective Space has no admin-signed creation entry on its collective's stream.",
    )
  })

export const verifyCollectiveSpaceConfigurationProof = (input: {
  readonly owner: CollectiveContextRef
  readonly proof: CollectiveSpaceConfigurationProof
  readonly state: CollectiveState
}) =>
  Effect.gen(function* () {
    const verifier = yield* FleetEd25519Verifier
    const { owner, proof } = input
    const { signature, ...decision } = proof.creation
    const rulesDigest = (rules: typeof proof.rules) =>
      verifier.sha256(new TextEncoder().encode(spaceRulesText(rules)))
    if (
      !ownerPrincipalRefsEqual(decision.command.owner, owner) ||
      !ownerPrincipalRefsEqual(decision.result.owner, owner) ||
      decision.result.spaceId !== proof.spaceId ||
      decision.result.spaceSlug !== proof.spaceSlug ||
      decision.command.spaceSlug !== proof.spaceSlug ||
      decision.result.rulesDigest !== (yield* rulesDigest(decision.rules)) ||
      proof.rulesDigest !== (yield* rulesDigest(proof.rules))
    )
      return yield* fail(
        "Collective configuration does not match its exact owner, Space and rules.",
      )
    const actor = decision.command.actor.contextIdentityId
    const identity = input.state.identity.persons.find(
      (person) => person.contextIdentityId === actor,
    )
    const members =
      identity === undefined
        ? Option.none()
        : yield* contextMemberView(identity).pipe(Effect.option)
    const device = Option.isNone(members)
      ? undefined
      : contextMemberAt(members.value, signature.keyId, decision.issuedAt)
    if (
      collectiveRoleAt(input.state.people, actor, decision.issuedAt) !==
        "admin" ||
      device === undefined ||
      !(yield* verifier.verifyEd25519({
        payload: collectiveSpaceCreationDecisionBytes(decision),
        publicKeyMultibase: device.key.publicKeyMultibase,
        signature: signature.signatureMultibase,
      }))
    )
      return yield* fail(
        "Collective configuration is not signed by a device of a person who was the collective's admin when it was created.",
      )
    return { rulesDigest: proof.rulesDigest, rules: proof.rules }
  })
