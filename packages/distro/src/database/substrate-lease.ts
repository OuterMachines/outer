import { refuseRestoreAsItsSourceComputer } from "#outer/database/substrate-restore-admission"
import {
  DISK_FULL_AT_START,
  diskIsFull,
  storeCouldNotUseItsFiles,
  volumeIsNearlyFull,
} from "#outer/database/disk-full"
import type { GatewayUnknownValue } from "@outer/gate"
import {
  acquireCheckedSubstrateLease,
  SubstrateLeaseService,
  substrateLeaseError,
} from "@outer/gate/substrate"
import { BunFileSystem, BunPath } from "@effect/platform-bun"
import { Effect, Layer, Option } from "effect"
import { Path } from "effect/Path"
import { resolveSqliteGatewayDatabasePath } from "@outer/gate-adapters/sqlite"
import {
  type OuterRuntimeRootLocation,
  outerRuntimeRoots,
} from "#outer/runtime/storage-roots"
import {
  preflightDistroCurrentSchemaPath,
  removeDistroCurrentSchemaUpdateCopy,
  upgradeDistroCurrentSchemaPath,
} from "#outer/database/current-schema-lifecycle"

function refusedStart<C extends GatewayUnknownValue, E>(
  root: string,
  refusal: (cause: C) => E,
) {
  return (cause: C) =>
    Effect.gen(function* () {
      const full =
        diskIsFull(cause) ||
        (storeCouldNotUseItsFiles(cause) && (yield* volumeIsNearlyFull(root)))
      return yield* Effect.fail(
        full
          ? substrateLeaseError("substrate_disk_full", DISK_FULL_AT_START)
          : refusal(cause),
      )
    })
}

export function outerSubstrateLeaseLayer(options?: {
  readonly location?: OuterRuntimeRootLocation
  readonly databasePath?: string
}) {
  return Layer.effect(
    SubstrateLeaseService,
    Effect.gen(function* () {
      const path = yield* Path
      const roots = outerRuntimeRoots(path, options?.location)
      const databasePath = yield* resolveSqliteGatewayDatabasePath(
        options?.databasePath === undefined
          ? {}
          : { path: options.databasePath },
      )
      const preflight = preflightDistroCurrentSchemaPath({
        path: databasePath,
        allowEmpty: true,
        check: "catalog_only",
      }).pipe(
        Effect.catch(
          refusedStart(databasePath, (cause) =>
            substrateLeaseError(
              "substrate_current_schema_refused",
              `The Gateway did not open its data: ${cause.message}`,
              { databasePath, cause: String(cause) },
            ),
          ),
        ),
      )
      const { lease, checked: inspection } =
        yield* acquireCheckedSubstrateLease(
          {
            substrateRoot: roots.root,
            identityRoot: roots.dataRoot,
          },
          preflight,
        ).pipe(Effect.catch(refusedStart(roots.root, (error) => error)))
      const restored = yield* refuseRestoreAsItsSourceComputer({
        substrateRoot: roots.root,
        identityRoot: roots.dataRoot,
        computerId: lease.hold.computerId,
      }).pipe(
        Effect.mapError((cause) =>
          substrateLeaseError(cause.code, cause.message),
        ),
      )
      if (Option.isSome(restored))
        yield* Effect.logInfo(
          "The Gateway starts on data restored from a backup, as a new computer",
          restored.value,
        )
      if (inspection.disposition === "older") {
        const updated = yield* upgradeDistroCurrentSchemaPath(
          databasePath,
        ).pipe(
          Effect.catch(
            refusedStart(databasePath, (cause) =>
              substrateLeaseError(
                "substrate_current_schema_update_failed",
                `The Gateway did not open its data: ${cause.message}`,
                {
                  databasePath,
                  ...(cause.step === undefined ? {} : { step: cause.step }),
                },
              ),
            ),
          ),
        )
        yield* Effect.logInfo("The Gateway updated its data", updated)
      }
      if (inspection.disposition === "exact") {
        yield* removeDistroCurrentSchemaUpdateCopy(databasePath).pipe(
          Effect.catch(
            refusedStart(databasePath, (cause) =>
              substrateLeaseError(
                "substrate_current_schema_update_failed",
                `The Gateway did not open its data: the copy an earlier update left beside it could not be removed: ${cause.message}`,
                { databasePath },
              ),
            ),
          ),
        )
      }
      return lease
    }),
  ).pipe(Layer.provide(BunFileSystem.layer), Layer.provide(BunPath.layer))
}
