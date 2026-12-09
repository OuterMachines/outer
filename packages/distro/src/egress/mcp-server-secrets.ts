import { Context, Effect, Layer, type Redacted } from "effect"
import * as Crypto from "@outer/utils/crypto"

export type McpServerSecretSwap = {
  readonly serverId: string
  readonly name: string
  readonly placeholder: string
  readonly secret: Redacted.Redacted
  readonly hosts: ReadonlyArray<string>
}

type Holder = {
  readonly personId: string
  readonly spaceId: string
}

type McpServerSecretsApi = {
  readonly hold: (
    input: Holder & {
      readonly swaps: ReadonlyArray<Omit<McpServerSecretSwap, "placeholder">>
    },
  ) => Effect.Effect<ReadonlyArray<McpServerSecretSwap>>
  readonly swaps: (
    holder: Holder,
  ) => Effect.Effect<ReadonlyArray<McpServerSecretSwap>>
}

export class McpServerSecrets extends Context.Service<
  McpServerSecrets,
  McpServerSecretsApi
>()("@outer/distro/McpServerSecrets") {}

const holderKey = (holder: Holder) =>
  JSON.stringify([holder.personId, holder.spaceId])

const swapKey = (swap: Pick<McpServerSecretSwap, "serverId" | "name">) =>
  JSON.stringify([swap.serverId, swap.name])

export const mcpServerSecretsLayer = Layer.effect(
  McpServerSecrets,
  Effect.gen(function* () {
    const crypto = yield* Crypto.Crypto
    const held = new Map<string, ReadonlyMap<string, McpServerSecretSwap>>()
    return McpServerSecrets.of({
      hold: ({ swaps, ...holder }) =>
        Effect.gen(function* () {
          const key = holderKey(holder)
          const before = held.get(key)
          const next = new Map<string, McpServerSecretSwap>()
          for (const swap of swaps) {
            const placeholder =
              before?.get(swapKey(swap))?.placeholder ??
              `outersecret${Array.from(
                yield* crypto.randomBytes(16).pipe(Effect.orDie),
                (byte) => byte.toString(16).padStart(2, "0"),
              ).join("")}`
            next.set(swapKey(swap), { ...swap, placeholder })
          }
          if (next.size === 0) held.delete(key)
          else held.set(key, next)
          return [...next.values()]
        }),
      swaps: (holder) =>
        Effect.sync(() => [...(held.get(holderKey(holder))?.values() ?? [])]),
    })
  }),
)
