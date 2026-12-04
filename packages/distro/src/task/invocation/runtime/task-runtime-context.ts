import { personRef } from "@outer/gate/contracts/context-identity"
import {
  type OwnerPrincipalRef,
  ownerPrincipalRefsEqual,
} from "@outer/gate/contracts/owner-principal"
import { Effect } from "effect"
import { type SpaceRulesPin, taskRulesPin } from "#outer/spaces/space-rules"
import {
  type SpaceRuntimeContext,
  SpaceRuntimeContextError,
  type SpaceRuntimeContextRequest,
} from "#outer/task/invocation/runtime/space-runtime-context-map-contract"

type TaskRuntimeTenancyInput = {
  readonly task: {
    readonly taskId: string
    readonly identity: { readonly personId: string; readonly spaceId: string }
    readonly rules?: SpaceRulesPin | undefined
    readonly standing?: boolean | undefined
  }
  readonly ownerPrincipal: OwnerPrincipalRef
}

type TaskRuntimeContextRequest = SpaceRuntimeContextRequest

type TaskRuntimeTenancy = {
  readonly request: TaskRuntimeContextRequest
  readonly memberOf: OwnerPrincipalRef | null
  readonly actingMember: OwnerPrincipalRef | null
}

export function taskRuntimeTenancy(input: TaskRuntimeTenancyInput) {
  return Effect.sync(() => {
    const { identity } = input.task
    const rules = taskRulesPin(input.task)
    const pinned = rules === undefined ? {} : { rules }
    if (input.ownerPrincipal.kind === "collective")
      return {
        request: {
          personId: identity.personId,
          spaceId: identity.spaceId,
          collectiveTaskId: input.task.taskId,
          ...pinned,
        },
        memberOf: null,
        actingMember: null,
      } satisfies TaskRuntimeTenancy
    const author = personRef(identity.personId)
    if (ownerPrincipalRefsEqual(author, input.ownerPrincipal))
      return {
        request: {
          personId: identity.personId,
          spaceId: identity.spaceId,
          ...pinned,
        },
        memberOf: null,
        actingMember: null,
      } satisfies TaskRuntimeTenancy
    return {
      request: {
        personId: input.ownerPrincipal.contextIdentityId,
        spaceId: identity.spaceId,
        ...pinned,
      },
      memberOf: input.ownerPrincipal,
      actingMember: author,
    } satisfies TaskRuntimeTenancy
  })
}

export function taskSpaceTenancyPersonId<E>(input: {
  readonly task: TaskRuntimeTenancyInput["task"]
  readonly ownerBinding: (
    taskId: string,
  ) => Effect.Effect<{ readonly ownerPrincipal: OwnerPrincipalRef } | null, E>
}) {
  return Effect.gen(function* () {
    const binding = yield* input.ownerBinding(input.task.taskId)
    if (!binding) return input.task.identity.personId
    return (yield* taskRuntimeTenancy({
      task: input.task,
      ownerPrincipal: binding.ownerPrincipal,
    })).request.personId
  })
}

export function assertTaskRuntimeSpace(input: {
  readonly task: {
    readonly taskId: string
    readonly spaceRef: { readonly spaceId: string }
  }
  readonly runtimeContext: SpaceRuntimeContext
}) {
  const expected = input.task.spaceRef.spaceId
  const resolved = input.runtimeContext.space.space.id
  return resolved === expected
    ? Effect.succeed(input.runtimeContext)
    : Effect.fail(
        new SpaceRuntimeContextError({
          reason: "foreign_space",
          message: `Task ${input.task.taskId} belongs to Space ${expected} but its runtime resolved to Space ${resolved}; a Task never runs under another Space's rules.`,
        }),
      )
}

export function resolveTaskRuntimeContext<R>(
  input: TaskRuntimeTenancyInput & {
    readonly task: TaskRuntimeTenancyInput["task"] & {
      readonly spaceRef: { readonly spaceId: string }
    }
    readonly resolve: (
      request: TaskRuntimeContextRequest,
    ) => Effect.Effect<SpaceRuntimeContext, SpaceRuntimeContextError, R>
  },
) {
  return Effect.gen(function* () {
    const tenancy = yield* taskRuntimeTenancy(input)
    const runtimeContext = yield* input.resolve(tenancy.request)
    return tenancy.memberOf === null
      ? runtimeContext
      : yield* assertTaskRuntimeSpace({ task: input.task, runtimeContext })
  })
}
