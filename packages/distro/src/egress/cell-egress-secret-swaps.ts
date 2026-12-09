import type { PasswordScope } from "@outer/gate/contracts/passwords"
import { Context, Effect, Layer, type Redacted } from "effect"
import * as Crypto from "@outer/utils/crypto"
import {
  placeholderOf,
  type SecretTable,
} from "@outermachines/visor/swap/secret-table"

export const OUTER_PLACEHOLDER_PREFIX = "outersecret"

type CellEgressSecretSwap = PasswordScope & {
  readonly site: string
  readonly secret: Redacted.Redacted
}

type LiveLaunch = {
  readonly taskId: string
  readonly table: SecretTable
}

type CellEgressSecretSwapsApi = {
  readonly attach: (input: {
    readonly launchId: string
    readonly taskId: string
    readonly table: SecretTable
  }) => Effect.Effect<void>
  readonly detach: (launchId: string) => Effect.Effect<void>
  readonly hasLaunch: (taskId: string) => Effect.Effect<boolean>
  readonly swapIn: (
    input: CellEgressSecretSwap & { readonly taskId: string },
  ) => Effect.Effect<{ readonly placeholder: string } | null>
}

export class CellEgressSecretSwaps extends Context.Service<
  CellEgressSecretSwaps,
  CellEgressSecretSwapsApi
>()("@outer/distro/CellEgressSecretSwaps") {}

export const cellEgressSecretSwapsLayer = Layer.effect(
  CellEgressSecretSwaps,
  Effect.gen(function* () {
    const crypto = yield* Crypto.Crypto
    const launches = new Map<string, LiveLaunch>()
    const launchesOf = (taskId: string) =>
      [...launches.values()].filter((launch) => launch.taskId === taskId)
    return CellEgressSecretSwaps.of({
      attach: (input) =>
        Effect.sync(() => {
          launches.set(input.launchId, {
            taskId: input.taskId,
            table: input.table,
          })
        }),
      detach: (launchId) =>
        Effect.sync(() => {
          launches.get(launchId)?.table.clear()
          launches.delete(launchId)
        }),
      hasLaunch: (taskId) => Effect.sync(() => launchesOf(taskId).length > 0),
      swapIn: ({ taskId, ...swap }) =>
        Effect.gen(function* () {
          const live = launchesOf(taskId)
          if (live.length === 0) return null
          const bytes = yield* crypto.randomBytes(16).pipe(Effect.orDie)
          const placeholder = placeholderOf(OUTER_PLACEHOLDER_PREFIX, bytes)
          for (const launch of live) yield* launch.table.add(swap, placeholder)
          return { placeholder }
        }),
    })
  }),
)
