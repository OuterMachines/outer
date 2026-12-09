import {
  Action,
  Resource,
  type ResourceObserverPublisher,
} from "@outer/constellation"
import {
  CollectiveManagementSnapshotSchema,
  COLLECTIVE_MANAGEMENT_SCHEMA_VERSION,
} from "@outer/gate/contracts/collective-context"
import {
  ManagedPolicyStateSchema,
  ManagedPolicySummarySchema,
} from "@outer/gate/contracts/managed-policy"
import { Context, Effect, Layer, Ref, Schema, type Scope } from "effect"

import type { ClientGatewayFetch } from "#internal/gateway-request"

export const ManagedPolicyViewSchema = Schema.Struct({
  summary: Schema.NullOr(ManagedPolicySummarySchema),
})
export type ManagedPolicyView = typeof ManagedPolicyViewSchema.Type

export const OuterClientManagedPolicyUnavailable = Schema.TaggedStruct(
  "OuterClientManagedPolicyUnavailable",
  {
    version: Schema.Literal(1),
    reason: Schema.Literals(["managed-policy-unavailable"]),
    redacted: Schema.Literal(true),
  },
)
export type OuterClientManagedPolicyUnavailable =
  typeof OuterClientManagedPolicyUnavailable.Type

export const managedPolicyUnavailable =
  (): OuterClientManagedPolicyUnavailable => ({
    _tag: "OuterClientManagedPolicyUnavailable",
    version: 1,
    reason: "managed-policy-unavailable",
    redacted: true,
  })

export const ManagedOrganizationSchema = Schema.Struct({
  collectiveContextId: Schema.String,
  name: Schema.String,
  admin: Schema.Boolean,
  thisComputer: Schema.Struct({
    computerId: Schema.String,
    owned: Schema.Boolean,
    awaiting: Schema.NullOr(Schema.Literals(["admin", "gateway"])),
    enrolled: Schema.Boolean,
  }),
  policyText: Schema.NullOr(Schema.String),
  blocked: Schema.NullOr(Schema.String),
})
export type ManagedOrganization = typeof ManagedOrganizationSchema.Type

export const ManagedOrganizationsSchema = Schema.Struct({
  organizations: Schema.Array(ManagedOrganizationSchema),
})
export type ManagedOrganizations = typeof ManagedOrganizationsSchema.Type

export type ManagedOrganizationCommand =
  | {
      readonly kind: "set_policy"
      readonly collectiveContextId: string
      readonly policyText: string
    }
  | {
      readonly kind: "set_gateway"
      readonly collectiveContextId: string
      readonly computerId: string
      readonly enrolled: boolean
    }

export interface OuterClientManagedPolicyService {
  readonly observe: (input: {
    readonly publish: ResourceObserverPublisher<ManagedPolicyView>
  }) => Effect.Effect<void, OuterClientManagedPolicyUnavailable, Scope.Scope>
  readonly observeOrganizations: (input: {
    readonly publish: ResourceObserverPublisher<ManagedOrganizations>
  }) => Effect.Effect<void, OuterClientManagedPolicyUnavailable, Scope.Scope>
  readonly changeOrganization: (
    command: ManagedOrganizationCommand,
  ) => Effect.Effect<void, { readonly message: string }>
}

export class OuterClientManagedPolicy extends Context.Service<
  OuterClientManagedPolicy,
  OuterClientManagedPolicyService
>()("@outer/client/internal/OuterClientManagedPolicy") {}

export const OuterManagedPolicyResourceInputSchema = Schema.Struct({
  version: Schema.Literal(1),
})

const MANAGED_POLICY_KEY = "managed-policy" as const

export const OuterManagedPolicyResource = Resource.define({
  id: "outer.managed-policy",
  input: OuterManagedPolicyResourceInputSchema,
  value: ManagedPolicyViewSchema,
  failure: OuterClientManagedPolicyUnavailable,
  requires: [OuterClientManagedPolicy] as const,
  key: {
    codec: Schema.Literal(MANAGED_POLICY_KEY),
    select: () => MANAGED_POLICY_KEY,
  },
  mode: "observer",
  refreshOn: "none",
  acquire: (input: {
    readonly input: typeof OuterManagedPolicyResourceInputSchema.Type
    readonly key: typeof MANAGED_POLICY_KEY
    readonly publish: ResourceObserverPublisher<ManagedPolicyView>
  }): Effect.Effect<
    void,
    OuterClientManagedPolicyUnavailable,
    OuterClientManagedPolicy | Scope.Scope
  > =>
    Effect.gen(function* () {
      const policy = yield* OuterClientManagedPolicy
      yield* policy.observe({ publish: input.publish })
    }),
})

const MANAGED_ORGANIZATIONS_KEY = "managed-organizations" as const

export const OuterManagedOrganizationsResource = Resource.define({
  id: "outer.managed-organizations",
  input: OuterManagedPolicyResourceInputSchema,
  value: ManagedOrganizationsSchema,
  failure: OuterClientManagedPolicyUnavailable,
  requires: [OuterClientManagedPolicy] as const,
  key: {
    codec: Schema.Literal(MANAGED_ORGANIZATIONS_KEY),
    select: () => MANAGED_ORGANIZATIONS_KEY,
  },
  mode: "observer",
  refreshOn: "none",
  acquire: (input: {
    readonly input: typeof OuterManagedPolicyResourceInputSchema.Type
    readonly key: typeof MANAGED_ORGANIZATIONS_KEY
    readonly publish: ResourceObserverPublisher<ManagedOrganizations>
  }): Effect.Effect<
    void,
    OuterClientManagedPolicyUnavailable,
    OuterClientManagedPolicy | Scope.Scope
  > =>
    Effect.gen(function* () {
      const policy = yield* OuterClientManagedPolicy
      yield* policy.observeOrganizations({ publish: input.publish })
    }),
})

const ManagedOrganizationFailureSchema = Schema.Struct({
  version: Schema.Literal(1),
  _tag: Schema.Literal("managed-organization-failure"),
  message: Schema.String,
})

const ManagedOrganizationSuccessSchema = Schema.Struct({
  version: Schema.Literal(1),
})

const runOrganizationChange = (command: ManagedOrganizationCommand) =>
  Effect.gen(function* () {
    const policy = yield* OuterClientManagedPolicy
    yield* policy.changeOrganization(command).pipe(
      Effect.mapError(
        (failure) =>
          ({
            version: 1,
            _tag: "managed-organization-failure",
            message: failure.message,
          }) as const,
      ),
    )
    return { version: 1 as const }
  })

export const ManagedOrganizationPolicyAction = Action.define({
  id: "managed-organization.policy",
  input: Schema.Struct({
    version: Schema.Literal(1),
    collectiveContextId: Schema.String,
    policyText: Schema.String,
  }),
  success: ManagedOrganizationSuccessSchema,
  failure: ManagedOrganizationFailureSchema,
  requires: [OuterClientManagedPolicy],
  concurrency: { policy: "serialize" },
  diagnostics: {
    codec: Schema.Struct({ redacted: Schema.Literal(true) }),
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: Schema.Struct({ label: Schema.String }),
    map: (failure) => ({ label: failure.message }),
  },
  run: ({ input }) =>
    runOrganizationChange({
      kind: "set_policy",
      collectiveContextId: input.collectiveContextId,
      policyText: input.policyText,
    }),
})

export const ManagedOrganizationGatewayAction = Action.define({
  id: "managed-organization.gateway",
  input: Schema.Struct({
    version: Schema.Literal(1),
    collectiveContextId: Schema.String,
    computerId: Schema.String,
    enrolled: Schema.Boolean,
  }),
  success: ManagedOrganizationSuccessSchema,
  failure: ManagedOrganizationFailureSchema,
  requires: [OuterClientManagedPolicy],
  concurrency: { policy: "serialize" },
  diagnostics: {
    codec: Schema.Struct({ redacted: Schema.Literal(true) }),
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: Schema.Struct({ label: Schema.String }),
    map: (failure) => ({ label: failure.message }),
  },
  run: ({ input }) =>
    runOrganizationChange({
      kind: "set_gateway",
      collectiveContextId: input.collectiveContextId,
      computerId: input.computerId,
      enrolled: input.enrolled,
    }),
})

export type ManagedPolicyGatewayCommands = {
  readonly read: () => Effect.Effect<
    ManagedPolicyView,
    OuterClientManagedPolicyUnavailable
  >
  readonly organizations: () => Effect.Effect<
    ManagedOrganizations,
    OuterClientManagedPolicyUnavailable
  >
  readonly change: (
    command: ManagedOrganizationCommand,
  ) => Effect.Effect<void, { readonly message: string }>
}

export const makeManagedPolicyLayer = (
  commands: ManagedPolicyGatewayCommands,
) =>
  Layer.effect(
    OuterClientManagedPolicy,
    Effect.gen(function* () {
      const organizations = yield* Ref.make(
        new Set<ResourceObserverPublisher<ManagedOrganizations>>(),
      )
      return {
        observe: ({ publish }) =>
          Effect.gen(function* () {
            yield* publish.initial(yield* commands.read())
            yield* publish.drain
            yield* Effect.never
          }),
        observeOrganizations: ({ publish }) =>
          Effect.gen(function* () {
            yield* publish.initial(yield* commands.organizations())
            yield* publish.drain
            yield* Ref.update(organizations, (held) =>
              new Set(held).add(publish),
            )
            yield* Effect.addFinalizer(() =>
              Ref.update(organizations, (held) => {
                const next = new Set(held)
                next.delete(publish)
                return next
              }),
            )
            yield* Effect.never
          }),
        changeOrganization: (command) =>
          Effect.gen(function* () {
            yield* commands.change(command)
            const fresh = yield* commands.organizations().pipe(
              Effect.mapError(() => ({
                message: "The organization could not be read back.",
              })),
            )
            yield* Effect.forEach(
              yield* Ref.get(organizations),
              (publish) => publish.live(fresh),
              { discard: true },
            )
          }),
      }
    }),
  )

const ManagedPolicyResponseSchema = Schema.Struct({
  ok: Schema.Literal(true),
  data: ManagedPolicyStateSchema,
})

const CollectivesResponseSchema = Schema.Struct({
  ok: Schema.Literal(true),
  data: CollectiveManagementSnapshotSchema,
})

const PairInfoResponseSchema = Schema.Struct({
  ok: Schema.Literal(true),
  data: Schema.Struct({
    computer: Schema.Struct({
      identity: Schema.Struct({ computerId: Schema.String }),
    }),
  }),
})

const RefusalSchema = Schema.Union([
  Schema.Struct({ error: Schema.Struct({ message: Schema.String }) }),
  Schema.Struct({ data: Schema.Struct({ message: Schema.String }) }),
])

const newCommandId = (prefix: string) => `${prefix}-${crypto.randomUUID()}`

export const makeManagedPolicyGatewayCommands = (input: {
  readonly request: ClientGatewayFetch
}): ManagedPolicyGatewayCommands => {
  const get = (path: string) =>
    Effect.tryPromise((signal) =>
      input.request({ method: "GET", path, signal }),
    ).pipe(
      Effect.flatMap((response) =>
        response.status < 200 || response.status >= 300
          ? Effect.fail(managedPolicyUnavailable())
          : Effect.succeed(response.body),
      ),
    )
  const unavailable = <A, E, R>(
    effect: Effect.Effect<A, E, R>,
  ): Effect.Effect<A, OuterClientManagedPolicyUnavailable, R> =>
    effect.pipe(
      Effect.timeout("25 seconds"),
      Effect.mapError(() => managedPolicyUnavailable()),
    )
  const state = get("/gateway/v1/internal/managed-policy").pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(ManagedPolicyResponseSchema)),
    Effect.map((response) => response.data),
  )
  return {
    read: () =>
      unavailable(state.pipe(Effect.map(({ summary }) => ({ summary })))),
    organizations: () =>
      unavailable(
        Effect.gen(function* () {
          const held = yield* state
          const snapshot = yield* get("/gateway/v1/internal/collectives").pipe(
            Effect.flatMap(
              Schema.decodeUnknownEffect(CollectivesResponseSchema),
            ),
            Effect.map((response) => response.data),
          )
          const computer = yield* get("/gateway/v1/computers/pair/info").pipe(
            Effect.flatMap(Schema.decodeUnknownEffect(PairInfoResponseSchema)),
            Effect.map(
              (response) => response.data.computer.identity.computerId,
            ),
          )
          return {
            organizations: snapshot.collectives.map((view) => {
              const id = view.collective.collectiveContextId
              const gateway = view.gateways.find(
                (candidate) => candidate.computerId === computer,
              )
              return {
                collectiveContextId: id,
                name: view.display.displayName,
                admin: view.members.some(
                  (member) =>
                    member.memberContext.contextIdentityId ===
                      snapshot.currentContextIdentityId && member.admin,
                ),
                thisComputer: {
                  computerId: computer,
                  owned: gateway?.owned ?? false,
                  awaiting: gateway?.awaiting ?? null,
                  enrolled: gateway !== undefined,
                },
                policyText: view.policyText ?? null,
                blocked:
                  held.collectives.find((entry) => entry.collective === id)
                    ?.blocked ?? null,
              }
            }),
          }
        }),
      ),
    change: (command) =>
      Effect.gen(function* () {
        const path =
          command.kind === "set_policy"
            ? `/gateway/v1/internal/collectives/${encodeURIComponent(command.collectiveContextId)}/policy`
            : `/gateway/v1/internal/collectives/${encodeURIComponent(command.collectiveContextId)}/gateways/${encodeURIComponent(command.computerId)}`
        const body =
          command.kind === "set_policy"
            ? {
                schemaVersion: COLLECTIVE_MANAGEMENT_SCHEMA_VERSION,
                commandId: newCommandId("policy"),
                policy: yield* Schema.decodeUnknownEffect(
                  Schema.fromJsonString(Schema.Unknown),
                )(command.policyText).pipe(
                  Effect.mapError(() => ({
                    message: "The policy is not valid JSON.",
                  })),
                ),
              }
            : {
                schemaVersion: COLLECTIVE_MANAGEMENT_SCHEMA_VERSION,
                commandId: newCommandId("gateway"),
                enrolled: command.enrolled,
              }
        const response = yield* Effect.tryPromise({
          try: (signal) =>
            input.request({ method: "POST", path, body, signal }),
          catch: () => ({ message: "This Outer could not be reached." }),
        })
        if (response.status < 200 || response.status >= 300) {
          const refusal = Schema.decodeUnknownOption(RefusalSchema)(
            response.body,
          )
          yield* Effect.fail({
            message:
              refusal._tag === "None"
                ? "The change was refused."
                : "error" in refusal.value
                  ? refusal.value.error.message
                  : refusal.value.data.message,
          })
        }
      }),
  }
}
