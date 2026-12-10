import type { PasswordScope } from "@outer/gate/contracts/passwords"
import { Context, Effect, Layer, type Redacted, type Types } from "effect"
import * as Crypto from "@outer/utils/crypto"
import {
  type AwsSigV4SecretEntry,
  placeholderOf,
  type SecretTable,
} from "@outermachines/visor/swap/secret-table"
import {
  awsPlaceholderAccessKeyId,
  awsPlaceholderSecretKey,
  awsPlaceholderSessionToken,
} from "@outermachines/visor/swap/sigv4"

export const OUTER_PLACEHOLDER_PREFIX = "outersecret"

type CellEgressSecretSwap = PasswordScope & {
  readonly site: string
  readonly secret: Redacted.Redacted
}

type CellEgressAwsSigV4Swap = PasswordScope & {
  readonly site: string
  readonly accessKeyId: string
  readonly secretAccessKey: Redacted.Redacted
  readonly sessionToken?: Redacted.Redacted
}

type CellEgressAwsSigV4Placeholders = {
  readonly accessKeyId: string
  readonly secretAccessKey: string
  readonly sessionToken?: string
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
  readonly swapInAwsSigV4: (
    input: CellEgressAwsSigV4Swap & { readonly taskId: string },
  ) => Effect.Effect<CellEgressAwsSigV4Placeholders | null>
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
      swapInAwsSigV4: ({ taskId, ...swap }) =>
        Effect.gen(function* () {
          const live = launchesOf(taskId)
          if (live.length === 0) return null
          const accessBytes = yield* crypto.randomBytes(16).pipe(Effect.orDie)
          const secretBytes = yield* crypto.randomBytes(40).pipe(Effect.orDie)
          const accessKeyId = awsPlaceholderAccessKeyId(accessBytes)
          const secretAccessKey = awsPlaceholderSecretKey(secretBytes)
          const sessionToken =
            swap.sessionToken === undefined
              ? undefined
              : awsPlaceholderSessionToken(
                  OUTER_PLACEHOLDER_PREFIX,
                  yield* crypto.randomBytes(16).pipe(Effect.orDie),
                )
          const entry: Types.Mutable<AwsSigV4SecretEntry> = {
            kind: "aws_sigv4",
            site: swap.site,
            accessKeyId: swap.accessKeyId,
            secretAccessKey: swap.secretAccessKey,
            secretPlaceholder: secretAccessKey,
          }
          if (swap.paths !== undefined) entry.paths = swap.paths
          if (swap.methods !== undefined) entry.methods = swap.methods
          if (swap.sessionToken !== undefined)
            entry.sessionToken = swap.sessionToken
          if (sessionToken !== undefined)
            entry.sessionTokenPlaceholder = sessionToken
          for (const launch of live) yield* launch.table.add(entry, accessKeyId)
          const placeholders: Types.Mutable<CellEgressAwsSigV4Placeholders> = {
            accessKeyId,
            secretAccessKey,
          }
          if (sessionToken !== undefined)
            placeholders.sessionToken = sessionToken
          return placeholders
        }),
    })
  }),
)
