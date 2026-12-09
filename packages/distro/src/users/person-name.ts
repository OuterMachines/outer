import type { SpaceOperationContext } from "@outer/gate"
import {
  accountSpaceIdOf,
  type PersonName,
} from "@outer/gate/contracts/space-rules"
import { Data, Effect } from "effect"
import { SpaceRulesService } from "#outer/spaces/services/space-rules-service"
import { SpaceRulesStore } from "#outer/spaces/space-rules"

export class PersonNameError extends Data.TaggedError("PersonNameError")<{
  readonly code:
    | "account_missing"
    | "not_authorized"
    | "base_changed"
    | "rules_invalid"
    | "storage_failed"
  readonly message: string
  readonly cause?: unknown
}> {}

function accountRules(context: SpaceOperationContext) {
  const spaceId = accountSpaceIdOf(context.actingPrincipal)
  return SpaceRulesStore.use((rules) => rules.current(spaceId)).pipe(
    Effect.map((view) => ({ spaceId, view })),
    Effect.mapError((cause) =>
      cause.code === "space_missing" || cause.code === "rules_missing"
        ? new PersonNameError({
            code: "account_missing",
            message: "This person has no account Space yet.",
            cause,
          })
        : new PersonNameError({
            code: "storage_failed",
            message: "The account Space's rules could not be read.",
            cause,
          }),
    ),
  )
}

export function readPersonName(context: SpaceOperationContext) {
  return accountRules(context).pipe(
    Effect.map(
      ({ view }): PersonName => ({ name: view.file.person?.name ?? null }),
    ),
  )
}

export function changePersonName(input: {
  readonly context: SpaceOperationContext
  readonly name: string
}) {
  return Effect.gen(function* () {
    const { spaceId, view } = yield* accountRules(input.context)
    if (view.file.person?.name === input.name)
      return { name: input.name } satisfies PersonName
    const committed = yield* (yield* SpaceRulesService)
      .commit({
        personId: input.context.actingPrincipal.contextIdentityId,
        spaceId,
        rules: { ...view.file, person: { name: input.name } },
        author: { kind: "person" },
        madeFrom: view.pin,
        skipAmbientDiagnostics: true,
        refreshRuntime: false,
        declarationsInBackground: true,
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new PersonNameError({
              code:
                cause.code === "changed_elsewhere"
                  ? "base_changed"
                  : cause.code === "not_authorized" ||
                      cause.code === "base_changed" ||
                      cause.code === "rules_invalid"
                    ? cause.code
                    : cause.code === "secret_in_rules"
                      ? "rules_invalid"
                      : "storage_failed",
              message: cause.message,
              cause,
            }),
        ),
      )
    if (!committed.applied)
      return yield* new PersonNameError({
        code: "rules_invalid",
        message:
          committed.diagnostics
            .map((diagnostic) => diagnostic.message)
            .join(" ") || "Your name could not be changed.",
      })
    return { name: input.name } satisfies PersonName
  })
}
