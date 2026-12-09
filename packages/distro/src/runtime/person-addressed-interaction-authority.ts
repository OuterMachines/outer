import {
  AdmittedInteractionAddressingSchema,
  InteractionAddresseeProposalSchema,
  type AdmittedInteractionAddressing,
  ADMITTED_INTERACTION_ADDRESSING_SCHEMA_VERSION,
} from "@outer/gate/contracts/person-addressed-interaction"
import {
  ownerPrincipalRefsEqual,
  type ContextIdentityOwnerPrincipalRef,
} from "@outer/gate/contracts/owner-principal"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { eq } from "drizzle-orm"
import { Effect, Option, Schema } from "effect"
import { EvidenceVisibilitySchema } from "@outer/gate/contracts/evidence"
import {
  deriveSpaceVisibility,
  fenceSpaceVisibility,
} from "#outer/spaces/space-visibility-authority"
import { readTaskSpaceLaw } from "#outer/spaces/space-law"
import { readTaskSpaceId } from "#outer/roots/root-space"
import { outerRequestTaskProjection } from "#outer/database/task-schema"

import {
  InteractionAddressingRefusal,
  requirePersonSpaceStanding,
} from "#outer/runtime/person-space-standing"

const PluginVersionSpaceSchema = Schema.Struct({
  requester: Schema.Literal("plugin-version"),
  scope: Schema.Struct({ attemptId: Schema.Null }),
  pluginVersion: Schema.Struct({
    spaceId: Schema.String,
    pluginId: Schema.String,
    folderId: Schema.String,
    fromVersion: Schema.String,
    checksum: Schema.String,
  }),
})

const pluginVersionSpace = (payload: unknown) =>
  Option.map(
    Schema.decodeUnknownOption(PluginVersionSpaceSchema)(payload),
    (held) => ({ spaceId: held.pluginVersion.spaceId }),
  )

export { requirePersonSpaceStanding } from "#outer/runtime/person-space-standing"

export function admitInteractionAddressees(input: {
  readonly proposal: unknown
  readonly space: { readonly spaceId: string }
  readonly admittedAt: string
  readonly payload?: unknown
}) {
  return Effect.gen(function* () {
    const proposal = yield* Schema.decodeUnknownEffect(
      InteractionAddresseeProposalSchema,
    )(input.proposal, { onExcessProperty: "error" }).pipe(
      Effect.mapError(
        (cause) =>
          new InteractionAddressingRefusal({
            code: "invalid_proposal",
            message:
              "A waiting interaction requires an explicit bounded set of person addressees.",
            cause,
          }),
      ),
    )
    const addressees = yield* Effect.forEach(proposal.principals, (principal) =>
      requirePersonSpaceStanding({
        space: Option.getOrElse(
          pluginVersionSpace(input.payload),
          () => input.space,
        ),
        principal,
      }).pipe(
        Effect.map((membership) => ({
          principal,
          membershipId: membership.membershipId,
          membershipRevision: membership.revision,
        })),
      ),
    )
    return yield* Schema.decodeUnknownEffect(
      AdmittedInteractionAddressingSchema,
    )({
      schemaVersion: ADMITTED_INTERACTION_ADDRESSING_SCHEMA_VERSION,
      kind: "person",
      addressees,
      bodyDisclosure: "addressee_only",
      admittedAt: input.admittedAt,
    }).pipe(
      Effect.mapError(
        (cause) =>
          new InteractionAddressingRefusal({
            code: "invalid_proposal",
            message:
              "The kernel could not admit the interaction addressing record.",
            cause,
          }),
      ),
    )
  })
}

function readAskingTaskSpace(taskId: string) {
  return Effect.gen(function* () {
    const held = yield* readTaskSpaceId({ taskId })
    if (held) return held
    const { db } = yield* SqliteGatewayDatabase
    return yield* db
      .select({ spaceId: outerRequestTaskProjection.spaceId })
      .from(outerRequestTaskProjection)
      .where(eq(outerRequestTaskProjection.taskId, taskId))
      .limit(1)
      .get()
  })
}

type InteractionAddresseeCheck = {
  readonly addressing: AdmittedInteractionAddressing
  readonly taskId: string
  readonly viewer: ContextIdentityOwnerPrincipalRef
  readonly payload?: unknown
}

export function authorizeInteractionAnswerer(input: InteractionAddresseeCheck) {
  return Effect.gen(function* () {
    const admitted = input.addressing.addressees.find((addressee) =>
      ownerPrincipalRefsEqual(addressee.principal, input.viewer),
    )
    if (!admitted) {
      return yield* Effect.fail(
        new InteractionAddressingRefusal({
          code: "not_addressed",
          message:
            "This interaction body and reply authority belong only to its admitted addressees.",
        }),
      )
    }
    const taskSpace =
      Option.getOrUndefined(pluginVersionSpace(input.payload)) ??
      (yield* readAskingTaskSpace(input.taskId))
    if (!taskSpace)
      return yield* Effect.fail(
        new InteractionAddressingRefusal({
          code: "standing_required",
          message:
            "The interaction's Task and its root Task Space are unavailable.",
        }),
      )
    const current = yield* requirePersonSpaceStanding({
      space: taskSpace,
      principal: input.viewer,
    })
    if (
      current.membershipId !== admitted.membershipId ||
      (current.revision ?? 0) < (admitted.membershipRevision ?? 0)
    ) {
      return yield* Effect.fail(
        new InteractionAddressingRefusal({
          code: "admission_changed",
          message:
            "The admitted interaction membership no longer matches current standing.",
        }),
      )
    }
    return { admitted, spaceId: taskSpace.spaceId }
  })
}

export function authorizeInteractionAddressee(
  input: InteractionAddresseeCheck,
) {
  return Effect.gen(function* () {
    const { admitted, spaceId } = yield* authorizeInteractionAnswerer(input)
    yield* authorizeInteractionDisclosure({ taskId: input.taskId, spaceId })
    return admitted
  })
}

export function authorizeInteractionDisclosure(input: {
  readonly taskId: string
  readonly spaceId: string
}) {
  return Effect.gen(function* () {
    const spaceId = input.spaceId
    const law = yield* readTaskSpaceLaw({
      database: yield* SqliteGatewayDatabase,
      taskId: input.taskId,
      spaceId,
    }).pipe(Effect.option)
    const lawCeiling = yield* Schema.decodeUnknownEffect(
      EvidenceVisibilitySchema,
    )(Option.getOrUndefined(law)?.visibilityCeiling).pipe(
      Effect.mapError(
        (cause) =>
          new InteractionAddressingRefusal({
            code: "disclosure_refused",
            message:
              "Interaction disclosure requires the owning Space's current law ceiling.",
            cause,
          }),
      ),
    )
    const intersection = yield* deriveSpaceVisibility([
      {
        source: "root",
        visibility: "task",
        ref: spaceId,
      },
      {
        source: "law_ceiling",
        visibility: lawCeiling,
        ref: spaceId,
      },
      {
        source: "evidence_policy",
        visibility: "private",
        ref: "admitted-interaction:addressee-only",
      },
    ]).pipe(
      Effect.mapError(
        (cause) =>
          new InteractionAddressingRefusal({
            code: "disclosure_refused",
            message:
              "The interaction body failed its space visibility intersection.",
            cause,
          }),
      ),
    )
    yield* fenceSpaceVisibility({
      intersection,
      requested: "private",
    }).pipe(
      Effect.mapError(
        (cause) =>
          new InteractionAddressingRefusal({
            code: "disclosure_refused",
            message: "The interaction body exceeds its admitted disclosure.",
            cause,
          }),
      ),
    )
  })
}
