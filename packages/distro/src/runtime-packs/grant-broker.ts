import type { TaskPlaceBinding } from "@outer/gate/contracts/place"
import { RuntimePackAttemptPlaceAuthority } from "#outer/runtime-packs/invocation-place-authority"
import { takenLease } from "@outer/fencing/lease"
import type { RuntimePackGrantOwner } from "@outer/gate"
import { Context, Data, Effect, Layer, Option } from "effect"
import { Path } from "effect/Path"
import {
  RuntimePackAmbientWitnessError,
  RuntimePackAmbientWitnessService,
  type RuntimePackWitnessedClosureMember,
} from "#outer/runtime-packs/ambient-witness"
import {
  RuntimePackRepository,
  RuntimePackRepositoryError,
  type RuntimePackGrantAuthorityRecord,
} from "#outer/runtime-packs/repository"
import {
  RuntimePackError,
  RuntimePackService,
} from "#outer/runtime-packs/service"

type RuntimePackPrivateRealization = {
  readonly readPaths?: ReadonlyArray<string>
  readonly executablePaths?: ReadonlyArray<string>
  readonly command: string
  readonly environment: Readonly<Record<string, string>>
  readonly witnessFingerprint: string
}

type RuntimePackPrivateRealizationResolverApi = {
  readonly resolveClosureMember?: (input: {
    readonly selectedComputerId: string
    readonly authority: RuntimePackGrantAuthorityRecord
    readonly closureId: string
    readonly relativePath: string
  }) => Effect.Effect<
    RuntimePackWitnessedClosureMember,
    RuntimePackPrivateRealizationError
  >
  readonly resolve: (input: {
    readonly selectedComputerId: string
    readonly authority: RuntimePackGrantAuthorityRecord
    readonly entrypoint: string
  }) => Effect.Effect<
    RuntimePackPrivateRealization,
    RuntimePackPrivateRealizationError
  >
}

export class RuntimePackPrivateRealizationResolver extends Context.Service<
  RuntimePackPrivateRealizationResolver,
  RuntimePackPrivateRealizationResolverApi
>()("@outer/distro/RuntimePackPrivateRealizationResolver") {}

export class RuntimePackPrivateRealizationError extends Data.TaggedError(
  "RuntimePackPrivateRealizationError",
)<{
  readonly code: "missing" | "changed" | "unsafe" | "revoked" | "io"
  readonly message: string
  readonly cause?: unknown
}> {}

function privateResolutionError(
  code: RuntimePackPrivateRealizationError["code"],
  message: string,
  cause?: unknown,
) {
  return new RuntimePackPrivateRealizationError({
    code,
    message,
    ...(cause === undefined ? {} : { cause }),
  })
}

function managedResolutionFailure(error: RuntimePackError) {
  const code: RuntimePackPrivateRealizationError["code"] =
    error.code === "quarantined"
      ? "revoked"
      : error.code === "integrity_failed" || error.code === "invalid_document"
        ? "unsafe"
        : error.code === "incompatible"
          ? "changed"
          : error.code === "io"
            ? "io"
            : "missing"
  return privateResolutionError(code, error.message, error)
}

function ambientResolutionFailure(error: RuntimePackAmbientWitnessError) {
  const code: RuntimePackPrivateRealizationError["code"] =
    error.code === "revoked"
      ? "revoked"
      : error.code === "changed" || error.code === "incompatible"
        ? "changed"
        : error.code === "unsafe"
          ? "unsafe"
          : error.code === "storage_failed"
            ? "io"
            : "missing"
  return privateResolutionError(code, error.message, error)
}

export const runtimePackPrivateRealizationResolverLayer = Layer.effect(
  RuntimePackPrivateRealizationResolver,
  Effect.gen(function* () {
    const managed = yield* RuntimePackService
    const ambient = yield* RuntimePackAmbientWitnessService
    return RuntimePackPrivateRealizationResolver.of({
      resolveClosureMember: (input) =>
        Effect.gen(function* () {
          if (
            input.authority.mode !== "ambient" ||
            !ambient.resolveClosureMember
          )
            return yield* Effect.fail(
              privateResolutionError(
                "missing",
                "The admitted realization has no witnessed closure member resolver.",
              ),
            )
          if (
            input.selectedComputerId !== input.authority.selectedComputerId ||
            input.authority.packId !== input.authority.provision.packId ||
            input.authority.version !== input.authority.provision.version ||
            input.authority.provisionFingerprint !==
              input.authority.provision.provisionFingerprint
          )
            return yield* Effect.fail(
              privateResolutionError(
                "changed",
                "Witnessed closure member authority changed computer or provision identity.",
              ),
            )
          const member = yield* ambient
            .resolveClosureMember({
              selectedComputerId: input.selectedComputerId,
              provision: input.authority.provision,
              privateRealizationRef: input.authority.privateRealizationRef,
              closureId: input.closureId,
              relativePath: input.relativePath,
            })
            .pipe(Effect.mapError(ambientResolutionFailure))
          if (member.witnessFingerprint !== input.authority.witnessFingerprint)
            return yield* Effect.fail(
              privateResolutionError(
                "changed",
                "Witnessed closure member no longer matches its admitted realization.",
              ),
            )
          return member
        }),
      resolve: (input) =>
        input.authority.mode === "managed"
          ? managed
              .resolveManagedPrivate({
                provision: input.authority.provision,
                privateRealizationRef: input.authority.privateRealizationRef,
                entrypoint: input.entrypoint,
              })
              .pipe(Effect.mapError(managedResolutionFailure))
          : ambient
              .resolvePrivate({
                selectedComputerId: input.selectedComputerId,
                provision: input.authority.provision,
                privateRealizationRef: input.authority.privateRealizationRef,
                entrypoint: input.entrypoint,
              })
              .pipe(Effect.mapError(ambientResolutionFailure)),
    })
  }),
)

type RuntimePackLaunchInput = {
  readonly selectedComputerId: string
  readonly owner: RuntimePackGrantOwner
  readonly resolutionSetFingerprint: string
  readonly packId: string
  readonly entrypoint: string
  readonly redeemedAt: number
  readonly taskPlaceBinding?: TaskPlaceBinding
}

type RuntimePackRedeemedCommand = {
  readonly readPaths?: ReadonlyArray<string>
  readonly executablePaths?: ReadonlyArray<string>
  readonly launchRef: string
  readonly command: string
  readonly environment: Readonly<Record<string, string>>
  readonly release: Effect.Effect<void>
}

type RuntimePackGrantBrokerApi = {
  readonly redeem: (
    input: RuntimePackLaunchInput,
  ) => Effect.Effect<RuntimePackRedeemedCommand, RuntimePackGrantBrokerError>
}

export class RuntimePackGrantBroker extends Context.Service<
  RuntimePackGrantBroker,
  RuntimePackGrantBrokerApi
>()("@outer/distro/RuntimePackGrantBroker") {}

export class RuntimePackGrantBrokerError extends Data.TaggedError(
  "RuntimePackGrantBrokerError",
)<{
  readonly code:
    | "wrong_computer"
    | "grant_refused"
    | "witness_changed"
    | "unsafe_command"
    | "storage_failed"
  readonly message: string
  readonly cause?: unknown
}> {}

const runtimePackLaunchLeaseTiming = {
  termMs: 5 * 60_000,
  renewWithinMs: 0,
  clockAllowanceMs: 0,
} as const

function brokerError(
  code: RuntimePackGrantBrokerError["code"],
  message: string,
  cause?: unknown,
) {
  return new RuntimePackGrantBrokerError({
    code,
    message,
    ...(cause === undefined ? {} : { cause }),
  })
}

function repositoryFailure(
  error: RuntimePackRepositoryError,
): RuntimePackGrantBrokerError {
  return brokerError(
    error.code === "storage_failed" || error.code === "corrupt"
      ? "storage_failed"
      : "grant_refused",
    error.message,
    error,
  )
}

type RuntimePackRealizationFailure = {
  readonly selectedComputerId: string
  readonly resolutionSetFingerprint: string
  readonly severity: "benign" | "security"
  readonly reason: string
}

export function runtimePackGrantBrokerLayer(options?: {
  readonly onRealizationFailure?: (
    failure: RuntimePackRealizationFailure,
  ) => Effect.Effect<void, Error>
}) {
  return Layer.effect(
    RuntimePackGrantBroker,
    Effect.gen(function* () {
      const repository = yield* RuntimePackRepository
      const resolver = yield* RuntimePackPrivateRealizationResolver
      const path = yield* Path
      const placeAuthority = yield* Effect.serviceOption(
        RuntimePackAttemptPlaceAuthority,
      )
      const reportFailure = (
        input: RuntimePackLaunchInput,
        code: RuntimePackPrivateRealizationError["code"],
      ) =>
        options?.onRealizationFailure &&
        (code === "changed" || code === "unsafe" || code === "revoked")
          ? options
              .onRealizationFailure({
                selectedComputerId: input.selectedComputerId,
                resolutionSetFingerprint: input.resolutionSetFingerprint,
                severity: code === "changed" ? "benign" : "security",
                reason:
                  code === "changed"
                    ? "Runtime-pack realization changed."
                    : "Runtime-pack realization is unsafe or revoked.",
              })
              .pipe(
                Effect.mapError((cause) =>
                  brokerError(
                    "grant_refused",
                    "Runtime-pack consumer retirement failed.",
                    cause,
                  ),
                ),
              )
          : Effect.void

      const redeem: RuntimePackGrantBrokerApi["redeem"] = (input) =>
        Effect.gen(function* () {
          const authority = yield* repository
            .loadGrantAuthority({
              resolutionSetFingerprint: input.resolutionSetFingerprint,
              packId: input.packId,
              entrypoint: input.entrypoint,
            })
            .pipe(Effect.mapError(repositoryFailure))
          if (authority.selectedComputerId !== input.selectedComputerId) {
            return yield* Effect.fail(
              brokerError(
                "wrong_computer",
                "Runtime-pack resolution belongs to another computer.",
              ),
            )
          }
          if (
            input.owner.operationKind === "attempt" ||
            input.owner.operationKind === "processor-session"
          ) {
            if (Option.isNone(placeAuthority))
              return yield* Effect.fail(
                brokerError(
                  "grant_refused",
                  "Attempt runtime-pack place authority is unavailable.",
                ),
              )
            yield* placeAuthority.value
              .validate(input)
              .pipe(
                Effect.mapError((cause) =>
                  brokerError("grant_refused", cause.message, cause),
                ),
              )
          }
          const realized = yield* resolver
            .resolve({
              selectedComputerId: input.selectedComputerId,
              authority,
              entrypoint: input.entrypoint,
            })
            .pipe(
              Effect.withSpan("runtime_pack.resolve_realization"),
              Effect.tapError((cause) => reportFailure(input, cause.code)),
              Effect.mapError((cause) =>
                brokerError(
                  cause.code === "changed"
                    ? "witness_changed"
                    : "grant_refused",
                  cause.message,
                  cause,
                ),
              ),
            )
          if (realized.witnessFingerprint !== authority.witnessFingerprint) {
            yield* reportFailure(input, "changed")
            return yield* Effect.fail(
              brokerError(
                "witness_changed",
                "Runtime-pack realization changed before redemption.",
              ),
            )
          }
          if (!path.isAbsolute(realized.command)) {
            yield* reportFailure(input, "unsafe")
            return yield* Effect.fail(
              brokerError(
                "unsafe_command",
                "Runtime-pack broker resolved a non-absolute command.",
              ),
            )
          }
          const launchRef = `rpl_${crypto.randomUUID()}`
          yield* repository.holdLaunch({
            launchRef,
            selectedComputerId: input.selectedComputerId,
            resolutionSetId: authority.resolutionSetId,
            packId: authority.packId,
            providerId: authority.provision.provider.providerId,
            spaceId: input.owner.spaceId,
            taskId: input.owner.taskId ?? null,
            folderOperationId: input.owner.folderOperationId ?? null,
            lease: takenLease({
              current: null,
              holder: input.owner.operationId,
              at: input.redeemedAt,
              timing: runtimePackLaunchLeaseTiming,
              advance: "generation",
            }),
          })
          return {
            launchRef,
            command: realized.command,
            readPaths: realized.readPaths ?? [realized.command],
            executablePaths: realized.executablePaths ?? [realized.command],
            environment: realized.environment,
            release: repository.releaseLaunch(launchRef),
          }
        })

      return RuntimePackGrantBroker.of({
        redeem: (input) =>
          redeem(input).pipe(Effect.withSpan("runtime_pack.grant_redeem")),
      })
    }),
  )
}
