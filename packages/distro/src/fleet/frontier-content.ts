import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  FLEET_FRONTIER_CONTENT_OBSERVATION_VERSION,
  FleetFrontierContentObservationSchema,
  FleetFrontierContentCopyEvidenceSchema,
} from "@outer/gate/contracts/fleet-frontier-content"
import {
  FLEET_FACT_FRONTIER_ACKNOWLEDGEMENT_SCHEMA_VERSION,
  FleetEd25519Verifier,
  FleetFactFrontierAcknowledgementSchema,
  FleetFactRetentionPolicyRefSchema,
  type FleetOwnerRef,
} from "@outer/gate/contracts/fleet-fact"
import { Clock, Context, Data, Effect, Layer, Schema } from "effect"
import { FleetFactRepository } from "#outer/fleet/fact-repository"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { SpaceRepository } from "#outer/spaces/space-repository"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import { compareCanonicalText } from "@outer/utils/canonical-json"
import {
  currentFolderCustodyFacts,
  currentFolderVersionFacts,
} from "#outer/folders/folder-entry"
import { SpaceFolderRuntimeService } from "#outer/folders/service"
import { spaceLawDigestBody } from "#outer/spaces/space-fleet-rules"

const RequiredContentSchema = Schema.Struct({
  factId: Schema.NonEmptyString,
  recordFamily: Schema.NonEmptyString,
  recordSchemaVersion: Schema.NonEmptyString,
  contentDigest: Schema.NonEmptyString,
  contentBytes: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  retention: FleetFactRetentionPolicyRefSchema,
  durableAuthorityRefs: Schema.Array(Schema.NonEmptyString),
  copyEvidence: Schema.Array(FleetFrontierContentCopyEvidenceSchema),
})

const FLEET_FRONTIER_CONTENT_ACKNOWLEDGEMENT_SCHEMA_VERSION =
  "fleet-frontier-content-acknowledgement.v1" as const

const FleetFrontierContentAcknowledgementSchema = Schema.Struct({
  schemaVersion: Schema.Literal(
    FLEET_FRONTIER_CONTENT_ACKNOWLEDGEMENT_SCHEMA_VERSION,
  ),
  policyDigest: Schema.NonEmptyString,
  policyRevision: Schema.Int,
  requiredContent: Schema.Array(RequiredContentSchema),
  acknowledgement: FleetFactFrontierAcknowledgementSchema,
})

export class FleetFrontierContentError extends Data.TaggedError(
  "FleetFrontierContentError",
)<{
  readonly code:
    | "frontier_incomplete"
    | "not_entitled"
    | "unsupported"
    | "content_unverified"
    | "insufficient_copies"
    | "authority_changed"
    | "limit_exceeded"
  readonly message: string
  readonly factId?: string
  readonly cause?: unknown
}> {}

const refuse = (
  code: FleetFrontierContentError["code"],
  message: string,
  factId?: string,
) => Effect.fail(new FleetFrontierContentError({ code, message, factId }))

const makeFleetFrontierContent = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  const facts = yield* FleetFactRepository
  const folders = yield* SpaceFolderRuntimeService
  const policies = yield* SpaceRepository
  const local = yield* LocalComputerIdentity
  const verifier = yield* FleetEd25519Verifier
  return {
    acknowledge: (input: {
      readonly owner: FleetOwnerRef
      readonly spaceId: string
      readonly frontierId: string
    }) =>
      Effect.gen(function* () {
        const resolve = () =>
          Effect.gen(function* () {
            const computer = yield* local.current()
            const policy = yield* policies.loadCurrentLaw(input.spaceId)
            const owner = yield* policies.loadSpaceOwner(input.spaceId)
            if (
              policy.replication.length === 0 ||
              canonicalJson(owner) !== canonicalJson(input.owner)
            )
              return yield* refuse(
                "not_entitled",
                "The exact current owner and signed Space replication policy are required.",
              )
            const certified =
              yield* facts.resolveCurrentCertifiedComputerAuthor({
                context: input.owner,
                computer,
              })
            const view = yield* facts.resolveFrontier({
              frontierId: input.frontierId,
            })
            if (
              view.gaps.length !== 0 ||
              view.frontier.gaps.length !== 0 ||
              view.frontier.scope.kind !== "space" ||
              view.frontier.scope.space.spaceId !== input.spaceId ||
              view.frontier.frontierId !== input.frontierId
            )
              return yield* refuse(
                "frontier_incomplete",
                "Content acknowledgement requires the exact gap-free requested Space frontier.",
              )
            return {
              view,
              policy,
              computer,
              certified,
              policyDigest: yield* verifier.sha256(
                new TextEncoder().encode(
                  canonicalJson(spaceLawDigestBody(policy)),
                ),
              ),
            }
          })
        const initial = yield* resolve()
        const binding = (value: typeof initial) =>
          canonicalJson({
            frontier: value.view.frontier,
            facts: value.view.facts.map((fact) => fact.factId).sort(),
            policyDigest: value.policyDigest,
            computer: value.computer,
            certified: value.certified.identity,
          })
        const assertCurrent = () =>
          resolve().pipe(
            Effect.flatMap((current) =>
              binding(current) === binding(initial)
                ? Effect.void
                : refuse(
                    "authority_changed",
                    "The exact frontier, signed policy or computer authority changed before acknowledgement.",
                  ),
            ),
          )
        const requiredContent: Array<
          Schema.Schema.Type<typeof RequiredContentSchema>
        > = []
        const folderHeads = yield* currentFolderVersionFacts(
          initial.view.facts,
          database,
        ).pipe(
          Effect.mapError(
            (cause) =>
              new FleetFrontierContentError({
                code: "content_unverified",
                message:
                  "A Folder entry in the frontier is not an exact entry.",
                cause,
              }),
          ),
        )
        const custodyHeads = yield* currentFolderCustodyFacts(
          initial.view.facts,
          database,
        ).pipe(
          Effect.mapError(
            (cause) =>
              new FleetFrontierContentError({
                code: "content_unverified",
                message:
                  "A Folder entry in the frontier is not an exact entry.",
                cause,
              }),
          ),
        )
        for (const fact of initial.view.facts) {
          const envelope = fact.envelope
          const payload = envelope.payload.payload
          if (envelope.payload.recordFamily === "folder") {
            const head = folderHeads.get(fact.factId)
            const custody = custodyHeads.get(fact.factId)
            if (head === undefined && custody === undefined) continue
            const author = envelope.payload.author
            if (
              custody !== undefined &&
              !(author.computer.computerId === initial.computer.computerId) &&
              !(yield* folders.holdsVersion(custody))
            )
              continue
            if (requiredContent.length >= 128)
              return yield* refuse(
                "limit_exceeded",
                "The requested frontier exceeds its bounded 128-content verification budget.",
              )
            yield* assertCurrent()
            const at = new Date(yield* Clock.currentTimeMillis).toISOString()
            const rule = initial.policy.replication.find(
              (entry) =>
                entry.subject.computer.computerId ===
                  initial.computer.computerId &&
                canonicalJson(entry.subject.owner) ===
                  canonicalJson(input.owner) &&
                entry.recordFamily === "folder" &&
                entry.recordSchemaVersion ===
                  envelope.payload.recordSchemaVersion &&
                entry.actions.includes("read") &&
                entry.expiresAt > at,
            )
            if (!rule)
              return yield* refuse(
                "not_entitled",
                "A Folder version has no current signed disclosure rule.",
                fact.factId,
              )
            const localAuthority = `fleet-member:full-computer:${initial.computer.computerId}`
            if (head === undefined) {
              if (custody === undefined) continue
              if (rule.retention.requiredDurableCopies > 1)
                return yield* refuse(
                  "insufficient_copies",
                  "Every Folder version Outer holds must have its policy count of independently verified durable copies.",
                  fact.factId,
                )
              const copy = {
                durableAuthorityRef: localAuthority,
                kind: "local_blob" as const,
                evidenceRef: custody.versionId,
                evidenceDigest: fact.factId,
              }
              requiredContent.push({
                factId: fact.factId,
                recordFamily: envelope.payload.recordFamily,
                recordSchemaVersion: envelope.payload.recordSchemaVersion,
                contentDigest: fact.factId,
                contentBytes: 0,
                retention: envelope.payload.retention,
                durableAuthorityRefs: [localAuthority],
                copyEvidence: [copy],
              })
              continue
            }
            const contentBytes = yield* folders
              .manifestBytesHere(head.manifestAddress)
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new FleetFrontierContentError({
                      code: "content_unverified",
                      message:
                        "The Folder version's objects could not be read back.",
                      factId: fact.factId,
                      cause,
                    }),
                ),
              )
            if (contentBytes === null)
              return yield* refuse(
                "content_unverified",
                "This computer does not hold every object of the Folder's current version.",
                fact.factId,
              )
            const evidenceDigest = yield* verifier.sha256(
              new TextEncoder().encode(head.manifestAddress),
            )
            const copyEvidence = new Map<
              string,
              Schema.Schema.Type<typeof FleetFrontierContentCopyEvidenceSchema>
            >([
              [
                localAuthority,
                {
                  durableAuthorityRef: localAuthority,
                  kind: "local_blob",
                  evidenceRef: head.manifestAddress,
                  evidenceDigest,
                },
              ],
            ])
            if (copyEvidence.size < rule.retention.requiredDurableCopies)
              return yield* refuse(
                "insufficient_copies",
                "Every Folder version Outer holds must have its policy count of independently verified durable copies.",
                fact.factId,
              )
            const copies = [...copyEvidence.values()].sort((left, right) =>
              compareCanonicalText(
                left.durableAuthorityRef,
                right.durableAuthorityRef,
              ),
            )
            requiredContent.push({
              factId: fact.factId,
              recordFamily: envelope.payload.recordFamily,
              recordSchemaVersion: envelope.payload.recordSchemaVersion,
              contentDigest: head.manifestAddress,
              contentBytes,
              retention: envelope.payload.retention,
              durableAuthorityRefs: copies.map(
                (copy) => copy.durableAuthorityRef,
              ),
              copyEvidence: copies,
            })
            continue
          }
          if (
            envelope.payload.recordSchemaVersion ===
            FLEET_FRONTIER_CONTENT_OBSERVATION_VERSION
          ) {
            if (
              envelope.payload.recordFamily !== "retention" ||
              payload.kind !== "inline" ||
              envelope.payload.retention.class !== "standard"
            )
              return yield* refuse(
                "unsupported",
                "A content observation must remain exact-version standard-retention inline metadata.",
                fact.factId,
              )
            yield* Schema.decodeUnknownEffect(
              FleetFrontierContentObservationSchema,
              { onExcessProperty: "error" },
            )(payload.value)
            continue
          }
        }
        yield* assertCurrent()
        requiredContent.sort((left, right) =>
          left.factId.localeCompare(right.factId),
        )
        const achievedDurableCopies =
          requiredContent.length === 0
            ? 1
            : Math.min(
                ...requiredContent.map(
                  (entry) => entry.durableAuthorityRefs.length,
                ),
              )
        const acknowledgedAt = new Date(
          yield* Clock.currentTimeMillis,
        ).toISOString()
        const acknowledgement = {
          schemaVersion: FLEET_FACT_FRONTIER_ACKNOWLEDGEMENT_SCHEMA_VERSION,
          frontier: initial.view.frontier,
          acknowledgingComputer: initial.computer,
          factComplete: true,
          contentComplete: true,
          achievedDurableCopies,
          acknowledgedAt,
        }
        const result = {
          schemaVersion: FLEET_FRONTIER_CONTENT_ACKNOWLEDGEMENT_SCHEMA_VERSION,
          policyDigest: initial.policyDigest,
          policyRevision: initial.policy.revision,
          requiredContent,
          acknowledgement,
        }
        const acknowledgementId = yield* verifier.sha256(
          new TextEncoder().encode(canonicalJson(result)),
        )
        return yield* Schema.decodeUnknownEffect(
          FleetFrontierContentAcknowledgementSchema,
        )({
          ...result,
          acknowledgement: { ...acknowledgement, acknowledgementId },
        })
      }).pipe(
        Effect.provideService(FleetEd25519Verifier, verifier),
        Effect.timeout("60 seconds"),
      ),
  }
})

export class FleetFrontierContent extends Context.Service<
  FleetFrontierContent,
  Effect.Success<typeof makeFleetFrontierContent>
>()("@outer/distro/FleetFrontierContent") {}

export const fleetFrontierContentLayer = Layer.effect(
  FleetFrontierContent,
  makeFleetFrontierContent,
)
