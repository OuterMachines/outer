import {
  Context,
  Effect,
  Option,
  Predicate,
  Schema,
  Scope,
  Semaphore,
} from "effect"

import {
  type ActionDefinition,
  ActionDefinitionId,
  ActionExecutionStateSchema,
} from "#contracts/action"
import type {
  CommandDefinition,
  CommandDefinitionId,
} from "#contracts/registration"
import type { Projection } from "#contracts/projection"
import type { ConstellationApplication } from "#contracts/application"
import type { AdmittedSurfaceInstance } from "#contracts/surface-admission"
import { withCurrentApplicationSurface } from "#internal/application-resource-access"
import { inspectAdmittedSurfaceInstance } from "#internal/surface-admission"
import {
  issueCommandRegistrationActionAdmission,
  CommandRegistrationInput,
  CommandRegistrationReceipt,
} from "#internal/command-registration"
import { inspectCommandDefinition } from "#internal/command-definition"
import {
  makeSurfaceActionRuntime,
  type SurfaceActionRuntime,
} from "#internal/action-runtime"

type ContextFreeCodec = Schema.Codec<unknown, unknown>
export interface ApplicationActionBinding<
  Input extends ContextFreeCodec,
  Success extends ContextFreeCodec,
  Failure extends ContextFreeCodec,
  FailurePresentation extends ContextFreeCodec,
> {
  readonly projection: Projection<
    ReturnType<
      typeof ActionExecutionStateSchema<Success, Failure, FailurePresentation>
    >
  >
  readonly dispatch: (
    encodedInput: Schema.Codec.Encoded<Input>,
  ) => Effect.Effect<void>
}

const ApplicationActionAccessTypeId = Symbol.for(
  "@outer/constellation/internal/ApplicationActionAccess",
)

export interface ApplicationActionAccess {
  readonly [ApplicationActionAccessTypeId]: true
}

interface ApplicationActionAccessInspection {
  readonly instance: AdmittedSurfaceInstance
  readonly assertCurrent: Effect.Effect<void>
  readonly context: Context.Context<never>
  readonly actionDefinitionIds: ReadonlySet<ActionDefinitionId>
  readonly runBinding: <A, E, R>(
    effect: Effect.Effect<A, E, Scope.Scope | R>,
  ) => Effect.Effect<A, E, R>
}

interface ApplicationActionRuntimeState {
  readonly permit: Semaphore.Semaphore
  runtime?: object
}

const applicationActionAccessInspections = new WeakMap<
  object,
  ApplicationActionAccessInspection
>()
const applicationActionRuntimeStates = new WeakMap<
  object,
  ApplicationActionRuntimeState
>()
const applicationCommandDispatchers = new WeakMap<
  object,
  (commandId: CommandDefinitionId) => Effect.Effect<void>
>()

const inspectApplicationActionAccess = (
  candidate: unknown,
): ApplicationActionAccessInspection | undefined => {
  const owner = Predicate.isObject(candidate) ? candidate : undefined
  return owner === undefined
    ? undefined
    : applicationActionAccessInspections.get(owner)
}

export const assertApplicationActionAccessFor = (
  access: unknown,
  instance: AdmittedSurfaceInstance,
): Effect.Effect<void> => {
  const owner = Predicate.isObject(access) ? access : undefined
  if (
    owner === undefined ||
    inspectApplicationActionAccess(owner)?.instance !== instance
  ) {
    return Effect.die(
      "React DOM Action access requires its exact application-issued Surface instance.",
    )
  }
  return Effect.void
}

export const inspectApplicationActionAccessFor = (
  access: unknown,
  instance: AdmittedSurfaceInstance,
): Effect.Effect<ApplicationActionAccessInspection> => {
  const owner = Predicate.isObject(access) ? access : undefined
  return assertApplicationActionAccessFor(owner, instance).pipe(
    Effect.andThen(Effect.sync(() => inspectApplicationActionAccess(owner))),
    Effect.flatMap((inspection) =>
      inspection === undefined
        ? Effect.die("React DOM Action access is not currently issued.")
        : Effect.succeed(inspection),
    ),
  )
}

export const issueApplicationActionAccess = <Services>(options: {
  readonly instance: AdmittedSurfaceInstance
  readonly assertCurrent: Effect.Effect<void>
  readonly context: Context.Context<Services>
  readonly actionDefinitionIds: ReadonlySet<ActionDefinitionId>
}): ApplicationActionAccess => {
  const admitted = Option.getOrThrow(
    inspectAdmittedSurfaceInstance(options.instance),
  )
  const access: ApplicationActionAccess = Object.freeze({
    [ApplicationActionAccessTypeId]: true as const,
  })
  applicationActionAccessInspections.set(access, {
    instance: options.instance,
    assertCurrent: options.assertCurrent,
    context: options.context,
    actionDefinitionIds: options.actionDefinitionIds,
    runBinding: (effect) => admitted.owner.runBinding(effect),
  })
  return access
}

export const acquireApplicationActionRuntime = <Runtime extends object>(
  access: ApplicationActionAccess,
  create: Effect.Effect<Runtime>,
): Effect.Effect<Runtime> => {
  let state = applicationActionRuntimeStates.get(access)
  if (state === undefined) {
    state = { permit: Semaphore.makeUnsafe(1) }
    applicationActionRuntimeStates.set(access, state)
  }
  const currentState = state
  return currentState.permit.withPermit(
    Effect.suspend(() => {
      if (currentState.runtime !== undefined) {
        // SAFETY: each issued access owns one runtime slot, and every binder for that access shares this Runtime parameter.
        // oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion -- the ApplicationActionAccess has exactly one package-private Action runtime type shared by its binders.
        return Effect.succeed(currentState.runtime as Runtime)
      }
      return create.pipe(
        Effect.tap((runtime) =>
          Effect.sync(() => {
            currentState.runtime = runtime
          }),
        ),
      )
    }),
  )
}

export const inspectCurrentApplicationActionAccess = (
  application: ConstellationApplication,
  candidate: AdmittedSurfaceInstance,
): Effect.Effect<Option.Option<ApplicationActionAccess>> =>
  withCurrentApplicationSurface(
    application,
    candidate,
    (_inspection, generation) =>
      generation.actionAccessFor(
        candidate,
        withCurrentApplicationSurface(
          application,
          candidate,
          () => Effect.void,
        ).pipe(
          Effect.flatMap(
            Option.match({
              onNone: () =>
                Effect.die(
                  "Action access requires this application's current admitted Surface instance.",
                ),
              onSome: Effect.succeed,
            }),
          ),
        ),
      ),
  )

export const issueApplicationCommandDispatcher = (
  application: ConstellationApplication,
  dispatch: (commandId: CommandDefinitionId) => Effect.Effect<void>,
): void => {
  applicationCommandDispatchers.set(application, dispatch)
}

export const retireApplicationCommandDispatcher = (
  application: ConstellationApplication,
): void => {
  applicationCommandDispatchers.delete(application)
}

export const dispatchApplicationCommand = (
  application: ConstellationApplication,
  commandId: CommandDefinitionId,
): Effect.Effect<void> =>
  Effect.suspend(() => {
    const dispatch = applicationCommandDispatchers.get(application)
    return dispatch === undefined
      ? Effect.die(
          "React DOM Command dispatch requires a genuine open application.",
        )
      : dispatch(commandId)
  })

export const registerApplicationCommand = <Action extends ActionDefinition>(
  access: ApplicationActionAccess,
  instance: AdmittedSurfaceInstance,
  definition: CommandDefinition<Action>,
  input: CommandRegistrationInput<Action>,
): Effect.Effect<CommandRegistrationReceipt<Action>> =>
  inspectApplicationActionAccessFor(access, instance).pipe(
    Effect.flatMap((inspection) => {
      const command = Option.getOrUndefined(
        inspectCommandDefinition(definition),
      )
      if (
        command === undefined ||
        !inspection.actionDefinitionIds.has(command.action.id)
      ) {
        return Effect.die(
          "React DOM Command Registration requires a genuine Command whose Action is declared by its admitted Surface.",
        )
      }
      const admitted = Option.getOrThrow(
        inspectAdmittedSurfaceInstance(instance),
      )
      return inspection.assertCurrent.pipe(
        Effect.andThen(
          Effect.suspend(() =>
            admitted.owner.registerCommand(
              definition,
              input,
              issueCommandRegistrationActionAdmission((encodedInput) =>
                inspection.assertCurrent.pipe(
                  Effect.andThen(
                    acquireApplicationActionRuntime<SurfaceActionRuntime>(
                      access,
                      inspection.assertCurrent.pipe(
                        Effect.andThen(makeSurfaceActionRuntime({ instance })),
                      ),
                    ),
                  ),
                  Effect.flatMap((runtime) => runtime.bind(command.action)),
                  Effect.flatMap((binding) =>
                    binding.admit(encodedInput, inspection.context),
                  ),
                ),
              ),
            ),
          ),
        ),
      )
    }),
  )
