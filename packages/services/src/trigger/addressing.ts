import { Data, Effect } from "effect"
import * as EffectContext from "effect/Context"
import type {
  TriggerJsonValue,
  TriggerMatchScalar,
} from "#services/trigger/protocol"
import type { TurnTriggerSource } from "#services/trigger/surface-shape"
import { extractTriggerPayloadPath } from "#services/trigger/value-path"

export class TriggerAddressingError extends Data.TaggedError(
  "TriggerAddressingError",
)<{
  readonly code:
    | "resolver_failed"
    | "invalid_resolved_handle"
    | "missing_addressing_value"
    | "invalid_addressing_cardinality"
    | "addressing_type_mismatch"
    | "ambiguous_reply_owner"
    | "unaddressed_reply_owner"
  readonly message: string
  readonly cause?: unknown
}> {}

export interface TriggerAddressingHandleResolverServiceApi {
  readonly resolveHandle: (input: {
    readonly connectionRef: string
    readonly resolverRef: string
  }) => Effect.Effect<string, TriggerAddressingError>
}

export class TriggerAddressingHandleResolverService extends EffectContext.Service<
  TriggerAddressingHandleResolverService,
  TriggerAddressingHandleResolverServiceApi
>()("@outer/services/TriggerAddressingHandleResolverService") {}

export type TriggerAddressingEvaluation = {
  readonly addressed: boolean
  readonly mode: TurnTriggerSource["addressing"]["mode"]
}

export function evaluateTriggerAddressing(input: {
  readonly source: TurnTriggerSource
  readonly payload: TriggerJsonValue
  readonly connectionRef: string
}): Effect.Effect<
  TriggerAddressingEvaluation,
  TriggerAddressingError,
  TriggerAddressingHandleResolverService
> {
  return Effect.gen(function* () {
    const addressing = input.source.addressing
    if (addressing.mode === "always") {
      return { addressed: true, mode: "always" as const }
    }
    if (addressing.mode === "direct_only") {
      const conversationKind = yield* extractAddressingScalar({
        payload: input.payload,
        path: addressing.conversationKind.path,
        type: addressing.conversationKind.type,
      })
      return {
        addressed: addressing.directValues.some((directValue) =>
          addressingScalarEquals(conversationKind, directValue),
        ),
        mode: "direct_only" as const,
      }
    }

    const text = yield* extractAddressingScalar({
      payload: input.payload,
      path: addressing.text.path,
      type: "string",
    })
    const resolver = yield* TriggerAddressingHandleResolverService
    const handle = yield* resolver
      .resolveHandle({
        connectionRef: input.connectionRef,
        resolverRef: addressing.handle.resolver,
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new TriggerAddressingError({
              code: "resolver_failed",
              message: `Connection-scoped handle resolution failed for ${addressing.handle.resolver}.`,
              cause,
            }),
        ),
      )
    if (handle.length < 1 || handle.length > 192) {
      return yield* new TriggerAddressingError({
        code: "invalid_resolved_handle",
        message: "A resolved addressing handle must contain 1..192 characters.",
      })
    }
    if (typeof text !== "string") {
      return yield* new TriggerAddressingError({
        code: "addressing_type_mismatch",
        message: `Published addressing path did not produce string: ${addressing.text.path}`,
      })
    }
    return {
      addressed: containsIdentifierToken(text, handle),
      mode: "mention" as const,
    }
  })
}

export type TriggerAddressingDecision =
  | {
      readonly kind: "addressed"
      readonly replyOwnerRef: string
    }
  | {
      readonly kind: "observer"
    }
  | {
      readonly kind: "no_delivery"
    }

export function compileTriggerAddressingDecision(input: {
  readonly addressed: boolean
  readonly declaredObserverDelivery: boolean
  readonly replyOwnerRefs: ReadonlyArray<string>
}): Effect.Effect<TriggerAddressingDecision, TriggerAddressingError> {
  const uniqueReplyOwners = [...new Set(input.replyOwnerRefs)]
  const replyOwnerRef = uniqueReplyOwners[0]
  if (input.addressed) {
    return uniqueReplyOwners.length === 1 && replyOwnerRef !== undefined
      ? Effect.succeed({
          kind: "addressed" as const,
          replyOwnerRef,
        })
      : Effect.fail(
          new TriggerAddressingError({
            code: "ambiguous_reply_owner",
            message:
              "An addressed reply-capable turn requires exactly one reply owner.",
          }),
        )
  }
  if (uniqueReplyOwners.length > 0) {
    return Effect.fail(
      new TriggerAddressingError({
        code: "unaddressed_reply_owner",
        message: "An unaddressed turn cannot acquire a reply owner.",
      }),
    )
  }
  return Effect.succeed(
    input.declaredObserverDelivery
      ? { kind: "observer" as const }
      : { kind: "no_delivery" as const },
  )
}

function extractAddressingScalar(input: {
  readonly payload: TriggerJsonValue
  readonly path: string
  readonly type: "string" | "integer" | "number" | "boolean"
}): Effect.Effect<Exclude<TriggerMatchScalar, null>, TriggerAddressingError> {
  const extracted = extractTriggerPayloadPath(input.payload, input.path)
  if (!extracted.present) {
    return Effect.fail(
      new TriggerAddressingError({
        code: "missing_addressing_value",
        message: `Published addressing path is missing: ${input.path}`,
      }),
    )
  }
  if (extracted.values.length !== 1) {
    return Effect.fail(
      new TriggerAddressingError({
        code: "invalid_addressing_cardinality",
        message: `Published addressing path must extract exactly one value: ${input.path}`,
      }),
    )
  }
  const value = extracted.values[0]
  if (
    input.type === "integer" &&
    typeof value === "number" &&
    Number.isFinite(value) &&
    Number.isInteger(value)
  ) {
    return Effect.succeed(value)
  }
  if (input.type === "number" && typeof value === "number") {
    return Effect.succeed(value)
  }
  if (input.type === "string" && typeof value === "string") {
    return Effect.succeed(value)
  }
  if (input.type === "boolean" && typeof value === "boolean") {
    return Effect.succeed(value)
  }
  return Effect.fail(
    new TriggerAddressingError({
      code: "addressing_type_mismatch",
      message: `Published addressing path did not produce ${input.type}: ${input.path}`,
    }),
  )
}

function addressingScalarEquals(
  left: Exclude<TriggerMatchScalar, null>,
  right: TriggerMatchScalar,
): boolean {
  return typeof left === typeof right && left === right
}

function containsIdentifierToken(text: string, handle: string): boolean {
  let offset = text.indexOf(handle)
  while (offset >= 0) {
    const before = offset > 0 ? text[offset - 1] : undefined
    const after =
      offset + handle.length < text.length
        ? text[offset + handle.length]
        : undefined
    if (!isIdentifierCharacter(before) && !isIdentifierCharacter(after)) {
      return true
    }
    offset = text.indexOf(handle, offset + handle.length)
  }
  return false
}

function isIdentifierCharacter(character: string | undefined): boolean {
  return character !== undefined && /[\p{L}\p{N}_]/u.test(character)
}
