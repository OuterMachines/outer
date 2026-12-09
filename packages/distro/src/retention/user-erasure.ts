import { personRef } from "@outer/gate/contracts/context-identity"
import { SpaceRetentionService } from "@outer/gate"
import {
  RetentionContractError,
  RetentionJobSchema,
  SPACE_RETENTION_JOB_SCHEMA_VERSION,
} from "@outer/gate/contracts/retention"
import { RetentionParticipantRegistryService } from "@outer/services/retention"
import { Clock, Effect, Schema } from "effect"
import { sha256Hex } from "#outer/crypto/hash"
import {
  RetentionJobPlanSchema,
  RetentionRepository,
  RETENTION_JOB_PLAN_SCHEMA_VERSION,
} from "#outer/retention/repository"
import { OuterSpacesRepository } from "#outer/spaces/repository"
import * as Crypto from "@outer/utils/crypto"

export const eraseStoppedUserTaskGraphs = (personId: string) =>
  Effect.gen(function* () {
    const owner = personRef(personId)
    const spaces = yield* (yield* OuterSpacesRepository).listUserSpaces(owner)
    const orderedSpaces = [...spaces].sort((left, right) =>
      left.id.localeCompare(right.id),
    )
    const primary = orderedSpaces[0]
    if (!primary) return yield* Effect.void
    const repository = yield* RetentionRepository
    const participants = yield* RetentionParticipantRegistryService
    const retention = yield* SpaceRetentionService
    const descriptors = [...(yield* participants.descriptors())].sort(
      (left, right) => {
        const leftAuthority = left.retentionClasses.includes("authority")
          ? 1
          : 0
        const rightAuthority = right.retentionClasses.includes("authority")
          ? 1
          : 0
        return (
          leftAuthority - rightAuthority ||
          left.participantId.localeCompare(right.participantId)
        )
      },
    )
    const identity = `sha256:${yield* sha256Hex([JSON.stringify({ kind: "user_delete", personId, owner, spaceIds: orderedSpaces.map((space) => space.id) })])}`
    const now = new Date(yield* Clock.currentTimeMillis).toISOString()
    const scope = { kind: "user" as const, personId }
    const persisted = yield* repository.enqueueJob({
      job: yield* Schema.decodeUnknownEffect(RetentionJobSchema)({
        schemaVersion: SPACE_RETENTION_JOB_SCHEMA_VERSION,
        jobId: `retention-job:${yield* (yield* Crypto.Crypto).randomUUIDv7}`,
        scope,
        trigger: "user_delete",
        status: "queued",
        policyHash: identity,
        attempt: 0,
        createdAt: now,
        updatedAt: now,
        blockers: [],
        participantReceipts: [],
      }),
      idempotencyKey: identity,
      personId,
      spaceId: primary.id,
      inventoryWatermark: identity,
      plan: yield* Schema.decodeUnknownEffect(RetentionJobPlanSchema)({
        schemaVersion: RETENTION_JOB_PLAN_SCHEMA_VERSION,
        scope,
        dataClass: "user_delete",
        inventoryWatermark: identity,
        declarationHash: identity,
        requiredParticipants: descriptors,
      }),
    })
    const result = yield* retention.runJob(persisted.job.jobId)
    if (result.status !== "completed")
      return yield* Effect.fail(
        new RetentionContractError({
          code: "user_delete_incomplete",
          message:
            "User deletion must complete every durable retention participant before authentication or Space ownership is removed.",
          details: {
            jobId: result.jobId,
            status: result.status,
            blockers: result.blockers,
          },
        }),
      )
    return yield* Effect.void
  })
