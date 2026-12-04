import { Cause, Effect, Exit, Option, Predicate } from "effect"

import type { ConstellationApplication } from "#contracts/application"
import type {
  ProductReadFamilyDefinition,
  ProductReadFamilyProjectionBinding,
} from "#contracts/product-read-family"
import type { AdmittedSurfaceInstance } from "#contracts/surface-admission"
import type { PartitionReadGraph } from "#internal/partition-read-graph"
import { inspectProductReadFamilyDefinition } from "#internal/product-read-family-definition"

export interface ApplicationProductReadFamilyInterest extends ProductReadFamilyProjectionBinding<
  ProductReadFamilyDefinition["value"]
> {
  readonly release: Effect.Effect<void>
}

export interface ApplicationProductReadFamilyInterestCustodian {
  readonly accept: (
    interest: ApplicationProductReadFamilyInterest,
  ) => Effect.Effect<void>
}

export interface ApplicationProductReadFamilyAccess {
  readonly admit: (
    definition: ProductReadFamilyDefinition,
    encodedKey: string,
    custodian: ApplicationProductReadFamilyInterestCustodian,
  ) => Effect.Effect<void>
}

const AccessMint = Object.freeze({})
const issuedAccesses = new WeakSet<object>()
const accessInspectors = new WeakMap<
  ConstellationApplication,
  (
    surface: AdmittedSurfaceInstance,
  ) => Effect.Effect<Option.Option<ApplicationProductReadFamilyAccess>>
>()

class ApplicationProductReadFamilyAccessImplementation implements ApplicationProductReadFamilyAccess {
  readonly admit: ApplicationProductReadFamilyAccess["admit"]

  constructor(
    mint: typeof AccessMint,
    options: {
      readonly assertCurrent: Effect.Effect<void>
      readonly readGraph: Option.Option<PartitionReadGraph>
    },
  ) {
    if (mint !== AccessMint) {
      throw new TypeError(
        "Application product read-family access can only be issued by the application runtime.",
      )
    }
    const releaseAfterCause = (
      interest: ApplicationProductReadFamilyInterest,
      cause: Cause.Cause<never>,
    ): Effect.Effect<never> =>
      Effect.gen(function* () {
        const releaseExit = yield* Effect.exit(interest.release)
        return yield* Exit.isFailure(releaseExit)
          ? Effect.failCause(Cause.combine(cause, releaseExit.cause))
          : Effect.failCause(cause)
      })
    this.admit = (definition, encodedKey, custodian) =>
      Effect.uninterruptibleMask((restore) =>
        restore(options.assertCurrent).pipe(
          Effect.andThen(
            Effect.suspend(() => {
              if (
                Option.isNone(options.readGraph) ||
                Option.isNone(inspectProductReadFamilyDefinition(definition))
              ) {
                return Effect.die(
                  new TypeError(
                    "Product read-family access requires a current installed family.",
                  ),
                )
              }
              return options.readGraph.value.acquireSelection(
                definition,
                encodedKey,
              )
            }),
          ),
          Effect.flatMap((interest) =>
            Effect.exit(restore(options.assertCurrent)).pipe(
              Effect.flatMap((currentExit) =>
                Exit.isFailure(currentExit)
                  ? releaseAfterCause(interest, currentExit.cause)
                  : Effect.exit(custodian.accept(interest)).pipe(
                      Effect.flatMap((acceptExit) =>
                        Exit.isFailure(acceptExit)
                          ? releaseAfterCause(interest, acceptExit.cause)
                          : Effect.void,
                      ),
                    ),
              ),
            ),
          ),
        ),
      )
    issuedAccesses.add(this)
  }
}

export const issueApplicationProductReadFamilyAccess = (options: {
  readonly assertCurrent: Effect.Effect<void>
  readonly readGraph: Option.Option<PartitionReadGraph>
}): ApplicationProductReadFamilyAccess =>
  new ApplicationProductReadFamilyAccessImplementation(AccessMint, options)

export const isIssuedApplicationProductReadFamilyAccess = (
  candidate: unknown,
): candidate is ApplicationProductReadFamilyAccess =>
  Predicate.isObject(candidate) && issuedAccesses.has(candidate)

export const registerApplicationProductReadFamilyAccessInspector = (
  application: ConstellationApplication,
  inspect: (
    surface: AdmittedSurfaceInstance,
  ) => Effect.Effect<Option.Option<ApplicationProductReadFamilyAccess>>,
): void => {
  accessInspectors.set(application, inspect)
}

export const inspectApplicationProductReadFamilyAccess = (
  application: ConstellationApplication,
  surface: AdmittedSurfaceInstance,
): Effect.Effect<Option.Option<ApplicationProductReadFamilyAccess>> =>
  accessInspectors.get(application)?.(surface) ?? Effect.succeed(Option.none())
