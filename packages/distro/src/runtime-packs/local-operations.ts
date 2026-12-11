import type { RuntimePackEnvironment } from "@outer/services/runtime-executable"
import { taskOfPlaceSlot } from "#outer/place/place-slot"
import {
  ownerPrincipalRefsEqual,
  type RuntimePackGrantOwner,
} from "@outer/gate"
import type { RuntimePackSurfaceOperation } from "@outer/gate/contracts/execution-surface-runtime-pack"
import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import {
  Cause,
  Context,
  Data,
  Effect,
  Exit,
  Layer,
  Option,
  Predicate,
  Ref,
  Schema,
} from "effect"
import {
  RuntimePackOperationAuthority,
  RuntimePackOperationAuthorityError,
  type RuntimePackOperationAuthorityApi,
  type RuntimePackOperationLaunch,
  runtimePackHostEnvironment,
} from "#outer/runtime-packs/operation-authority"
import {
  makeRuntimePackPluginCellBroker,
  type RuntimePackPluginCellBrokerApi,
} from "#outer/runtime-packs/plugin-cell-broker"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import {
  registerRuntimePackOperationBroker,
  RuntimePackOperationChildren,
  runtimePackOperationChildrenLayer,
} from "#outer/runtime-packs/operation-children"
import * as Crypto from "@outer/utils/crypto"
import * as Base64Url from "effect/encoding/Base64Url"

export class RuntimePackLocalOperationError extends Data.TaggedError(
  "RuntimePackLocalOperationError",
)<{
  readonly code:
    | "invalid_request"
    | "foreign_authority"
    | "response_substitution"
    | "storage_failed"
  readonly message: string
  readonly cause?: unknown
}> {}

type RuntimePackLocalOperationsApi = {
  readonly projectLocalEntrypoint: (input: {
    readonly offerId: string
    readonly principal: OwnerPrincipalRef
    readonly owner: RuntimePackGrantOwner
    readonly operationLeaseRef: string
    readonly request: Parameters<
      NonNullable<RuntimePackPluginCellBrokerApi["projectEntrypoint"]>
    >[0]
  }) => Effect.Effect<
    RuntimePackOperationLaunch,
    RuntimePackLocalOperationError
  >
  readonly releaseHeld: (input: {
    readonly offerId: string
    readonly principal: OwnerPrincipalRef
    readonly owner: RuntimePackGrantOwner
    readonly operationLeaseRef: string
  }) => Effect.Effect<void>
  readonly handleOperation: (input: {
    readonly offerId: string
    readonly principal: OwnerPrincipalRef
    readonly allSpaces: boolean
    readonly allowedSpaceIds: ReadonlyArray<string>
    readonly operation: Extract<
      RuntimePackSurfaceOperation,
      {
        readonly kind:
          | "runtime_pack_operation_open"
          | "runtime_pack_operation_call"
          | "runtime_pack_operation_release"
      }
    >
  }) => Effect.Effect<Schema.Json | undefined, RuntimePackLocalOperationError>
}

export class RuntimePackLocalOperations extends Context.Service<
  RuntimePackLocalOperations,
  RuntimePackLocalOperationsApi
>()("@outer/distro/RuntimePackLocalOperations") {}

function handlerError(
  code: RuntimePackLocalOperationError["code"],
  message: string,
  cause?: unknown,
) {
  return new RuntimePackLocalOperationError({
    code,
    message,
    ...(cause === undefined ? {} : { cause }),
  })
}

function canonicalValue(value: Schema.Json): Schema.Json {
  if (Array.isArray(value)) return value.map(canonicalValue)
  if (!Predicate.isObjectKeyword(value)) return value
  return Object.fromEntries(
    Object.entries(value)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, entry]) => [key, canonicalValue(entry)]),
  )
}

function canonicalRuntimePackComputerBytes(value: unknown) {
  const json = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Json))(
    JSON.stringify(value === undefined ? null : value),
  )
  return JSON.stringify(canonicalValue(json))
}

const makeRuntimePackLocalOperations = Effect.gen(function* () {
  const children = yield* RuntimePackOperationChildren
  const localComputer = yield* LocalComputerIdentity
  const authority = yield* Effect.serviceOption(RuntimePackOperationAuthority)
  const operations = yield* Ref.make(
    new Map<
      string,
      {
        readonly offerId: string
        readonly broker: RuntimePackPluginCellBrokerApi
        readonly release: Effect.Effect<void, unknown>
        readonly selectedComputerId: string
        readonly owner: RuntimePackGrantOwner
        readonly principal: OwnerPrincipalRef
        readonly resolutionSetFingerprint: string
        readonly environment: RuntimePackEnvironment
      }
    >(),
  )
  const released = yield* Ref.make(new Set<string>())
  const crypto = yield* Crypto.Crypto
  const sha256 = (text: string) =>
    crypto.digest("SHA-256", new TextEncoder().encode(text))

  const closeOperation = (operation: {
    readonly broker: RuntimePackPluginCellBrokerApi
    readonly release: Effect.Effect<void, unknown>
  }) =>
    Effect.all([operation.broker.closeAll, operation.release], {
      discard: true,
    })

  const releaseOperation = (offerId: string, operationLeaseRef: string) =>
    Effect.gen(function* () {
      const active = yield* Ref.modify(operations, (current) => {
        const found = current.get(operationLeaseRef)
        if (!found || found.offerId !== offerId) return [null, current] as const
        const next = new Map(current)
        next.delete(operationLeaseRef)
        return [found, next] as const
      })
      if (!active) {
        if ((yield* Ref.get(released)).has(operationLeaseRef)) {
          return { released: true as const, replayed: true as const }
        }
        return yield* Effect.fail(
          handlerError(
            "foreign_authority",
            "Runtime-pack operation lease is absent or foreign to this offer.",
          ),
        )
      }
      const closed = yield* Effect.exit(closeOperation(active))
      if (Exit.isFailure(closed)) {
        if (Cause.hasInterruptsOnly(closed.cause)) {
          return yield* Effect.failCause(closed.cause)
        }
        yield* Ref.update(operations, (current) => {
          const next = new Map(current)
          next.set(operationLeaseRef, active)
          return next
        })
        return yield* Effect.fail(
          handlerError(
            "storage_failed",
            "Runtime-pack operation could not be released.",
            closed.cause,
          ),
        )
      }
      yield* Ref.update(released, (current) => {
        const next = new Set(current)
        next.add(operationLeaseRef)
        while (next.size > 4_096) {
          const oldest = next.values().next().value
          if (oldest === undefined) break
          next.delete(oldest)
        }
        return next
      })
      return { released: true as const, replayed: false as const }
    })

  return RuntimePackLocalOperations.of({
    projectLocalEntrypoint: (input) =>
      Effect.gen(function* () {
        const selectedComputerId = (yield* localComputer
          .current()
          .pipe(
            Effect.mapError((cause) =>
              handlerError(
                "storage_failed",
                "This computer's identity could not be read.",
                cause,
              ),
            ),
          )).computerId
        const active = (yield* Ref.get(operations)).get(input.operationLeaseRef)
        if (
          !active ||
          active.offerId !== input.offerId ||
          active.selectedComputerId !== selectedComputerId ||
          !ownerPrincipalRefsEqual(active.principal, input.principal) ||
          canonicalRuntimePackComputerBytes(active.owner) !==
            canonicalRuntimePackComputerBytes(input.owner) ||
          (active.owner.operationKind !== "attempt" &&
            active.owner.operationKind !== "processor-session") ||
          active.owner.taskId !==
            (taskOfPlaceSlot(input.request.taskPlaceBinding.taskId)?.taskId ??
              input.request.taskPlaceBinding.taskId) ||
          !active.broker.projectEntrypoint
        )
          return yield* Effect.fail(
            handlerError(
              "foreign_authority",
              "Executable projection requires the exact live local Attempt operation.",
            ),
          )
        return yield* active.broker
          .projectEntrypoint(input.request)
          .pipe(
            Effect.mapError((cause) =>
              handlerError(
                "foreign_authority",
                "The local Attempt operation refused executable projection.",
                cause,
              ),
            ),
          )
      }),
    releaseHeld: (input) =>
      Effect.gen(function* () {
        const active = (yield* Ref.get(operations)).get(input.operationLeaseRef)
        if (
          !active ||
          active.offerId !== input.offerId ||
          !ownerPrincipalRefsEqual(active.principal, input.principal) ||
          canonicalRuntimePackComputerBytes(active.owner) !==
            canonicalRuntimePackComputerBytes(input.owner)
        )
          return
        yield* active.broker.releaseHeld
      }),
    handleOperation: (input) =>
      Effect.gen(function* () {
        const selectedComputerId = (yield* localComputer.current()).computerId
        const operation = input.operation
        if (
          !ownerPrincipalRefsEqual(operation.ownerPrincipal, input.principal) ||
          (!input.allSpaces &&
            !input.allowedSpaceIds.includes(operation.owner.spaceId))
        ) {
          return yield* Effect.fail(
            handlerError(
              "foreign_authority",
              "Runtime-pack operation is outside the authenticated computer offer authority.",
            ),
          )
        }
        if (operation.kind === "runtime_pack_operation_open") {
          if (Option.isNone(authority)) {
            return yield* Effect.fail(
              handlerError(
                "invalid_request",
                "Runtime-pack operation authority is unavailable on this computer.",
              ),
            )
          }
          const environment = yield* runtimePackHostEnvironment
          const leaseInput: Parameters<
            RuntimePackOperationAuthorityApi["open"]
          >[0] = {
            owner: operation.owner,
            selectedComputerId,
            requirements: operation.requirements,
            environment,
            trigger: operation.trigger,
          }
          const lease = yield* authority.value.open({
            ...leaseInput,
            ...(operation.state ? { state: operation.state } : {}),
          })
          if (
            lease.selectedComputerId !== selectedComputerId ||
            canonicalRuntimePackComputerBytes(lease.owner) !==
              canonicalRuntimePackComputerBytes(operation.owner)
          ) {
            yield* lease.release.pipe(Effect.ignore)
            return yield* Effect.fail(
              handlerError(
                "response_substitution",
                "Runtime-pack authority changed the computer or owner.",
              ),
            )
          }
          const operationLeaseRef = `rpk_${Base64Url.encode(
            yield* sha256(
              canonicalRuntimePackComputerBytes({
                offerId: input.offerId,
                principal: input.principal,
                owner: operation.owner,
                selectedComputerId,
                requirements: operation.requirements,
                environment,
                trigger: operation.trigger,
                state: operation.state ?? "live",
                resolutionSetFingerprint:
                  lease.resolutionSet.resolutionSetFingerprint,
              }),
            ),
          )}`
          const broker = yield* makeRuntimePackPluginCellBroker({
            scopeKey: operation.owner.operationId,
            principalFingerprint: operationLeaseRef,
            operationLease: lease,
            ...(operation.childEnvironment
              ? { childEnvironment: operation.childEnvironment }
              : {}),
          }).pipe(
            Effect.flatMap((broker) =>
              registerRuntimePackOperationBroker(
                children,
                {
                  selectedComputerId: lease.selectedComputerId,
                  resolutionSetFingerprint:
                    lease.resolutionSet.resolutionSetFingerprint,
                },
                broker,
              ),
            ),
            Effect.onError(() => lease.release.pipe(Effect.ignore)),
          )
          const existing = yield* Ref.modify(operations, (current) => {
            const prior = current.get(operationLeaseRef)
            if (prior) return [prior, current] as const
            const next = new Map(current)
            next.set(operationLeaseRef, {
              offerId: input.offerId,
              broker,
              release: lease.release,
              selectedComputerId: lease.selectedComputerId,
              owner: operation.owner,
              principal: input.principal,
              resolutionSetFingerprint:
                lease.resolutionSet.resolutionSetFingerprint,
              environment,
            })
            return [null, next] as const
          })
          if (existing) {
            yield* broker.closeAll
          }
          const active = existing ?? {
            offerId: input.offerId,
            broker,
            release: lease.release,
            selectedComputerId: lease.selectedComputerId,
            owner: operation.owner,
            principal: input.principal,
            resolutionSetFingerprint:
              lease.resolutionSet.resolutionSetFingerprint,
            environment,
          }
          return {
            operationLeaseRef,
            selectedComputerId: active.selectedComputerId,
            resolutionSetFingerprint: active.resolutionSetFingerprint,
            grants: active.broker.grants,
          }
        }
        const active = (yield* Ref.get(operations)).get(
          operation.operationLeaseRef,
        )
        if (
          active &&
          (active.offerId !== input.offerId ||
            active.selectedComputerId !== selectedComputerId ||
            !ownerPrincipalRefsEqual(active.principal, input.principal) ||
            canonicalRuntimePackComputerBytes(active.owner) !==
              canonicalRuntimePackComputerBytes(operation.owner))
        ) {
          return yield* Effect.fail(
            handlerError(
              "foreign_authority",
              "Runtime-pack operation substituted its immutable owner, principal, computer, or offer.",
            ),
          )
        }
        if (operation.kind === "runtime_pack_operation_call") {
          if (!active) {
            return yield* Effect.fail(
              handlerError(
                "foreign_authority",
                "Runtime-pack operation lease is absent or foreign to this offer.",
              ),
            )
          }
          return yield* active.broker
            .handle({
              requestId: operation.brokerRequestId,
              operation: operation.operation,
              request: operation.request,
              taskPlaceBinding: operation.taskPlaceBinding,
            })
            .pipe(
              Effect.flatMap(
                Schema.decodeUnknownEffect(Schema.UndefinedOr(Schema.Json)),
              ),
            )
        }
        return yield* releaseOperation(
          input.offerId,
          operation.operationLeaseRef,
        )
      }).pipe(
        Effect.onError((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.logDebug(
                "A local runtime-pack operation was stopped before it finished.",
                { kind: input.operation.kind },
              )
            : Cause.findErrorOption(cause).pipe(
                Option.filter(
                  (error): error is RuntimePackOperationAuthorityError =>
                    error instanceof RuntimePackOperationAuthorityError &&
                    error.code === "acquiring",
                ),
                Option.match({
                  onNone: () =>
                    Effect.logError(
                      "A local runtime-pack operation failed.",
                      Cause.pretty(cause),
                    ),
                  onSome: (error) =>
                    Effect.logDebug(
                      "A local runtime-pack operation waits for its download.",
                      error.message,
                    ),
                }),
              ),
        ),
        Effect.mapError((cause) =>
          cause instanceof RuntimePackLocalOperationError
            ? cause
            : handlerError(
                "invalid_request",
                cause instanceof Error
                  ? `Runtime-pack operation handler failed: ${cause.message}`
                  : "Runtime-pack operation handler failed.",
                cause,
              ),
        ),
      ),
  })
})

export const runtimePackLocalOperationsLayer = Layer.effect(
  RuntimePackLocalOperations,
  makeRuntimePackLocalOperations,
).pipe(Layer.provideMerge(runtimePackOperationChildrenLayer))
