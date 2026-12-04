import type { IncomingHttpHeaders } from "node:http"
import type { PasswordScope } from "@outer/gate/contracts/passwords"
import { Context, Effect, Layer, Redacted } from "effect"
import * as Crypto from "@outer/utils/crypto"

export type CellEgressSecretSwap = PasswordScope & {
  readonly site: string
  readonly secret: Redacted.Redacted
}

type LiveLaunch = {
  readonly taskId: string
  readonly swaps: Map<string, CellEgressSecretSwap>
  readonly closeUninspected: Effect.Effect<void>
}

type CellEgressSecretSwapsApi = {
  readonly attach: (input: {
    readonly launchId: string
    readonly taskId: string
    readonly closeUninspected: Effect.Effect<void>
  }) => Effect.Effect<ReadonlyMap<string, CellEgressSecretSwap>>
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

export type CarriedSecret = {
  readonly placeholder: string
  readonly swap: CellEgressSecretSwap
}

const BASIC_CREDENTIAL = /^(basic)\s+([A-Za-z0-9+/]+={0,2})\s*$/iu

const UNSWAPPED_HEADERS = new Set(["host", "proxy-authorization"])

const headerValues = (headers: IncomingHttpHeaders) =>
  Object.entries(headers).flatMap(([name, value]) =>
    value === undefined || UNSWAPPED_HEADERS.has(name)
      ? []
      : [[name, Array.isArray(value) ? value.join(", ") : value] as const],
  )

const basicCredential = (value: string) => {
  const match = BASIC_CREDENTIAL.exec(value)
  return match?.[1] === undefined || match[2] === undefined
    ? undefined
    : {
        scheme: match[1],
        decoded: Buffer.from(match[2], "base64").toString("utf8"),
      }
}

export const carriedSecrets = (input: {
  readonly swaps: ReadonlyMap<string, CellEgressSecretSwap>
  readonly url: URL
  readonly headers: IncomingHttpHeaders
  readonly body: Buffer | undefined
}): ReadonlyArray<CarriedSecret> => {
  const texts = [
    input.url.hostname,
    input.url.pathname,
    input.url.search,
    ...headerValues(input.headers).flatMap(([, value]) => [
      value,
      basicCredential(value)?.decoded ?? "",
    ]),
    input.body?.toString("utf8") ?? "",
  ]
  return [...input.swaps]
    .filter(([placeholder]) => texts.some((text) => text.includes(placeholder)))
    .map(([placeholder, swap]) => ({ placeholder, swap }))
}

export const swappedHeaders = (
  headers: IncomingHttpHeaders,
  carried: ReadonlyArray<CarriedSecret>,
): Readonly<Record<string, string>> => {
  const swapped = (text: string) =>
    carried.reduce(
      (value, { placeholder, swap }) =>
        value.split(placeholder).join(Redacted.value(swap.secret)),
      text,
    )
  return Object.fromEntries(
    headerValues(headers).flatMap(([name, value]) => {
      const basic = basicCredential(value)
      if (basic !== undefined && swapped(basic.decoded) !== basic.decoded)
        return [
          [
            name,
            `${basic.scheme} ${Buffer.from(swapped(basic.decoded), "utf8").toString("base64")}`,
          ],
        ]
      const next = swapped(value)
      return next === value ? [] : [[name, next]]
    }),
  )
}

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
          const swaps = new Map<string, CellEgressSecretSwap>()
          launches.set(input.launchId, {
            taskId: input.taskId,
            swaps,
            closeUninspected: input.closeUninspected,
          })
          return swaps
        }),
      detach: (launchId) =>
        Effect.sync(() => {
          launches.get(launchId)?.swaps.clear()
          launches.delete(launchId)
        }),
      hasLaunch: (taskId) => Effect.sync(() => launchesOf(taskId).length > 0),
      swapIn: ({ taskId, ...swap }) =>
        Effect.gen(function* () {
          const live = launchesOf(taskId)
          if (live.length === 0) return null
          const bytes = yield* crypto.randomBytes(16).pipe(Effect.orDie)
          const placeholder = `outersecret${Array.from(bytes, (byte) =>
            byte.toString(16).padStart(2, "0"),
          ).join("")}`
          for (const launch of live) {
            yield* launch.closeUninspected
            launch.swaps.set(placeholder, swap)
          }
          return { placeholder }
        }),
    })
  }),
)
