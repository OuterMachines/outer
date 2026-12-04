import {
  SPACE_LAW_FRONTIER_SCHEMA_VERSION,
  SPACE_RECOVERY_AUTHORITY_SCHEMA_VERSION,
} from "@outer/gate/contracts/space"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { eq } from "drizzle-orm"
import { Data, Effect } from "effect"
import { sha256Hex } from "#outer/crypto/hash"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import { SpaceRepository } from "#outer/spaces/space-repository"
import { spaceLawDigestBody } from "#outer/spaces/space-fleet-rules"

const emptyRevocationFrontier: ReadonlyArray<string> = []

export class SpaceLawAuthorityError extends Data.TaggedError(
  "SpaceLawAuthorityError",
)<{
  readonly message: string
}> {}

export function resolveSpaceLawAuthority(input: { readonly taskId: string }) {
  return Effect.gen(function* () {
    const { db } = yield* SqliteGatewayDatabase
    const task = yield* db
      .select({
        rootId: taskRows.rootId,
        spaceId: taskRows.spaceId,
        createdAt: taskRows.createdAt,
      })
      .from(taskRows)
      .where(eq(taskRows.taskId, input.taskId))
      .get()
    if (task === undefined)
      return yield* Effect.fail(
        new SpaceLawAuthorityError({
          message: `Task ${input.taskId} is not recorded, so it runs under no law.`,
        }),
      )
    const law = yield* (yield* SpaceRepository).loadTaskLaw({
      taskId: input.taskId,
      spaceId: task.spaceId,
    })
    const lawDigest =
      `sha256:${yield* sha256Hex([canonicalJson(spaceLawDigestBody(law))])}` as const
    const revocationFrontierDigest =
      `sha256:${yield* sha256Hex([canonicalJson(emptyRevocationFrontier)])}` as const
    const frontierBase = {
      schemaVersion: SPACE_LAW_FRONTIER_SCHEMA_VERSION,
      space: { spaceId: task.spaceId },
      lawRevision: law.revision,
      lawDigest,
      revocationFrontierDigest,
      committedAt: task.createdAt,
    }
    const lawFrontier = {
      ...frontierBase,
      commitmentDigest:
        `sha256:${yield* sha256Hex([canonicalJson(frontierBase)])}` as const,
    }
    const recoveryBase = {
      schemaVersion: SPACE_RECOVERY_AUTHORITY_SCHEMA_VERSION,
      recoveryAuthorityId: `space-root-recovery:${input.taskId}`,
      space: { spaceId: task.spaceId },
      revision: 1,
      lawFrontierCommitmentDigest: lawFrontier.commitmentDigest,
    }
    return {
      rootId: task.rootId,
      spaceId: task.spaceId,
      law,
      lawDigest,
      lawFrontier,
      recoveryAuthority: {
        ...recoveryBase,
        authorityDigest:
          `sha256:${yield* sha256Hex([canonicalJson(recoveryBase)])}` as const,
      },
    }
  })
}
