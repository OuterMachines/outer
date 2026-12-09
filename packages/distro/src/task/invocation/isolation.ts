import { TaskAuthorityContextSchema } from "#outer/task/authority/context"
import {
  type AttemptProviderRef,
  AttemptProviderRefSchema,
} from "@outer/gate/contracts/invocation"
import {
  type TaskEvidenceRef,
  type TaskAttemptRef,
  TaskAttemptRefSchema,
  type TaskRecord,
  TaskRecordSchema,
} from "@outer/gate/contracts/task"
import { Data, Effect, Context as EffectContext, Layer, Schema } from "effect"
import type { TaskAuthorityContext } from "#outer/task/authority/context"

const NonEmptyStringSchema = Schema.Trim.check(Schema.isMinLength(1))

export const AttemptIsolationClassSchema = Schema.Literals([
  "model",
  "tool",
  "provider_code",
])
export type AttemptIsolationClass = Schema.Schema.Type<
  typeof AttemptIsolationClassSchema
>

export const AttemptRequiredRightSchema = Schema.Struct({
  kind: Schema.Literals([
    "provider_code",
    "filesystem",
    "network",
    "secret",
    "sandbox",
  ]),
  scope: NonEmptyStringSchema,
  providerId: Schema.optional(NonEmptyStringSchema),
  description: Schema.optional(Schema.String),
})
export type AttemptRequiredRight = Schema.Schema.Type<
  typeof AttemptRequiredRightSchema
>

export const AttemptStartupIsolationInputSchema = Schema.Struct({
  task: TaskRecordSchema,
  attempt: TaskAttemptRefSchema,
  provider: AttemptProviderRefSchema,
  isolationClass: AttemptIsolationClassSchema,
  providerId: Schema.optional(NonEmptyStringSchema),
  requiredRights: Schema.Array(AttemptRequiredRightSchema),
  grantedScopes: Schema.Array(NonEmptyStringSchema),
  authorityContext: TaskAuthorityContextSchema,
})
export type AttemptStartupIsolationInput = Omit<
  Schema.Schema.Type<typeof AttemptStartupIsolationInputSchema>,
  "authorityContext" | "task" | "attempt"
> & {
  readonly authorityContext: TaskAuthorityContext
  readonly task: TaskRecord
  readonly attempt: TaskAttemptRef
}

export type AttemptIsolationInspection = {
  readonly isolationClass: AttemptIsolationClass
  readonly providerId?: string
  readonly requiredRights: ReadonlyArray<AttemptRequiredRight>
  readonly grantedScopes: ReadonlyArray<string>
  readonly missingScopes: ReadonlyArray<string>
  readonly authorityRefs: ReadonlyArray<TaskEvidenceRef>
}

export class AttemptIsolationError extends Data.TaggedError(
  "AttemptIsolationError",
)<{
  readonly reason: string
  readonly taskId?: string
  readonly attemptId?: string
  readonly providerId?: string
  readonly missingScopes?: ReadonlyArray<string>
}> {}

export type AttemptIsolationServiceApi = {
  readonly validateStartup: (
    input: AttemptStartupIsolationInput,
  ) => Effect.Effect<AttemptIsolationInspection, AttemptIsolationError>
  readonly inspectProviderRights: (input: {
    readonly providerId: string
    readonly isolationClass?: AttemptIsolationClass
    readonly declaredRights: ReadonlyArray<AttemptRequiredRight>
    readonly grantedScopes: ReadonlyArray<string>
    readonly authorityContext: TaskAuthorityContext
  }) => Effect.Effect<AttemptIsolationInspection, AttemptIsolationError>
}

export class AttemptIsolationService extends EffectContext.Service<
  AttemptIsolationService,
  AttemptIsolationServiceApi
>()("@outer/distro/AttemptIsolationService") {}

export function isolationClassForProvider(
  provider: AttemptProviderRef,
): AttemptIsolationClass {
  switch (provider.kind) {
    case "processor":
    case "task_processor":
    case "realtime":
      return "provider_code"
    default:
      return provider.kind
  }
}

function hasAttemptSubject(input: {
  readonly context: TaskAuthorityContext
  readonly taskId: string
  readonly attemptId: string
}) {
  return input.context.subjects.some(
    (subject) =>
      subject.kind === "attempt" &&
      subject.taskId === input.taskId &&
      subject.attemptId === input.attemptId,
  )
}

function hasProviderSubject(input: {
  readonly context: TaskAuthorityContext
  readonly providerId: string
}) {
  return input.context.subjects.some(
    (subject) =>
      subject.kind === "provider_code" &&
      subject.providerId === input.providerId,
  )
}

function inspect(input: {
  readonly isolationClass: AttemptIsolationClass
  readonly providerId?: string
  readonly requiredRights: ReadonlyArray<AttemptRequiredRight>
  readonly grantedScopes: ReadonlyArray<string>
  readonly authorityContext: TaskAuthorityContext
}): AttemptIsolationInspection {
  const granted = new Set(input.grantedScopes)
  const missingScopes = input.requiredRights
    .map((right) => right.scope)
    .filter((scope) => !granted.has(scope))
  return {
    isolationClass: input.isolationClass,
    ...(input.providerId ? { providerId: input.providerId } : {}),
    requiredRights: [...input.requiredRights],
    grantedScopes: [...input.grantedScopes],
    missingScopes,
    authorityRefs: [...input.authorityContext.grantRefs],
  }
}

function isolationSchemaError(error: Schema.SchemaError) {
  return new AttemptIsolationError({
    reason: error.message,
  })
}

function validateProviderRights(input: {
  readonly providerId?: string
  readonly isolationClass: AttemptIsolationClass
  readonly requiredRights: ReadonlyArray<AttemptRequiredRight>
  readonly authorityContext: TaskAuthorityContext
}) {
  const providerRight = input.requiredRights.find(
    (right) => right.kind === "provider_code",
  )
  const providerId = input.providerId ?? providerRight?.providerId
  if (input.isolationClass !== "provider_code" && !providerRight) {
    return Effect.succeed(providerId)
  }
  if (!providerId) {
    return Effect.fail(
      new AttemptIsolationError({
        reason: "Provider-code isolation requires an explicit provider id.",
      }),
    )
  }
  if (!hasProviderSubject({ context: input.authorityContext, providerId })) {
    return Effect.fail(
      new AttemptIsolationError({
        reason: "Invocation authority does not include provider-code rights.",
        providerId,
      }),
    )
  }
  return Effect.succeed(providerId)
}

export const attemptIsolationServiceLayer = Layer.succeed(
  AttemptIsolationService,
  AttemptIsolationService.of({
    validateStartup: (rawInput) =>
      Effect.gen(function* () {
        const input = yield* Schema.decodeUnknownEffect(
          AttemptStartupIsolationInputSchema,
        )(rawInput).pipe(Effect.mapError(isolationSchemaError))
        if (input.task.taskId !== input.attempt.taskId) {
          return yield* Effect.fail(
            new AttemptIsolationError({
              reason: "Invocation startup requires matching Task identity.",
              taskId: input.task.taskId,
              attemptId: input.attempt.execution.attemptRef.attemptId,
            }),
          )
        }
        if (
          input.authorityContext.taskId !== input.task.taskId ||
          input.authorityContext.attemptId !==
            input.attempt.execution.attemptRef.attemptId ||
          !hasAttemptSubject({
            context: input.authorityContext,
            taskId: input.task.taskId,
            attemptId: input.attempt.execution.attemptRef.attemptId,
          })
        ) {
          return yield* Effect.fail(
            new AttemptIsolationError({
              reason:
                "Invocation startup requires matching invocation authority.",
              taskId: input.task.taskId,
              attemptId: input.attempt.execution.attemptRef.attemptId,
            }),
          )
        }
        const expectedIsolation = isolationClassForProvider(input.provider)
        if (
          input.isolationClass !== "provider_code" &&
          input.isolationClass !== expectedIsolation
        ) {
          return yield* Effect.fail(
            new AttemptIsolationError({
              reason: `Invocation provider requires ${expectedIsolation} isolation.`,
              taskId: input.task.taskId,
              attemptId: input.attempt.execution.attemptRef.attemptId,
            }),
          )
        }
        const providerId = yield* validateProviderRights(input)
        const result = inspect({ ...input, providerId })
        if (result.missingScopes.length > 0) {
          return yield* Effect.fail(
            new AttemptIsolationError({
              reason: "Invocation startup is missing required rights.",
              taskId: input.task.taskId,
              attemptId: input.attempt.execution.attemptRef.attemptId,
              providerId,
              missingScopes: result.missingScopes,
            }),
          )
        }
        return result
      }),
    inspectProviderRights: (rawInput) =>
      Effect.gen(function* () {
        const input = yield* Schema.decodeUnknownEffect(
          Schema.Struct({
            providerId: NonEmptyStringSchema,
            isolationClass: Schema.optional(AttemptIsolationClassSchema),
            declaredRights: Schema.Array(AttemptRequiredRightSchema),
            grantedScopes: Schema.Array(NonEmptyStringSchema),
            authorityContext: TaskAuthorityContextSchema,
          }),
        )(rawInput).pipe(Effect.mapError(isolationSchemaError))
        const providerId = yield* validateProviderRights({
          providerId: input.providerId,
          isolationClass: input.isolationClass ?? "provider_code",
          requiredRights: input.declaredRights,
          authorityContext: input.authorityContext,
        })
        return inspect({
          isolationClass: input.isolationClass ?? "provider_code",
          providerId,
          requiredRights: input.declaredRights,
          grantedScopes: input.grantedScopes,
          authorityContext: input.authorityContext,
        })
      }),
  }),
)
