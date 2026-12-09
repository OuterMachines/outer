import {
  type FolderKindOperationName,
  type FolderKindOperationRequest,
  type FolderKindOperationResponse,
  type FolderKindProviderCall,
} from "#outer/folders/kind-registry"
import { builtinOptionWords } from "#outer/folders/providers/builtin"
import type { GatewayJsonObject } from "@outer/gate/contracts/common"
import type { FolderKindProviderContextSchema } from "@outer/services/folder-kind"
import { Effect, type Schema } from "effect"

const OPTION_WORDS = [
  { word: "branch", sample: "main", spokenAs: ["bookmark"] },
  { word: "message", sample: "Outer", spokenAs: ["description"] },
] as const

type ProviderContext = Schema.Schema.Type<
  typeof FolderKindProviderContextSchema
>

type Spoken = { readonly word: string; readonly spoken: string }

function rewriteOptions(
  options: GatewayJsonObject,
  words: ReadonlyMap<string, string>,
): GatewayJsonObject {
  return Object.fromEntries(
    Object.entries(options).map(([key, value]) => [
      words.get(key) ?? key,
      value,
    ]),
  )
}

type OptionsPayloadHandler<Op extends FolderKindOperationName> = {
  readonly read: (payload: FolderKindOperationRequest<Op>) => {
    readonly context: ProviderContext
    readonly options: GatewayJsonObject
  } | null
  readonly write: (
    payload: FolderKindOperationRequest<Op>,
    options: GatewayJsonObject,
  ) => FolderKindOperationRequest<Op>
}

type OptionsPayloadHandlers = {
  readonly [K in FolderKindOperationName]?: OptionsPayloadHandler<K>
}

const OPTIONS_PAYLOAD_HANDLERS: OptionsPayloadHandlers = {
  prepareIntegration: {
    read: (payload) =>
      payload.options === undefined
        ? null
        : { context: payload.context, options: payload.options },
    write: (payload, options) => ({ ...payload, options }),
  },
  mergeOnto: {
    read: (payload) => ({ context: payload.context, options: payload.options }),
    write: (payload, options) => ({ ...payload, options }),
  },
  checkMergeOptions: {
    read: (payload) => ({ context: payload.context, options: payload.options }),
    write: (payload, options) => ({ ...payload, options }),
  },
  fetchIntoCopy: {
    read: (payload) =>
      payload.options === undefined
        ? null
        : { context: payload.context, options: payload.options },
    write: (payload, options) => ({ ...payload, options }),
  },
  pullLineChanges: {
    read: (payload) => ({ context: payload.context, options: payload.options }),
    write: (payload, options) => ({ ...payload, options }),
  },
  readLineVersion: {
    read: (payload) => ({ context: payload.context, options: payload.options }),
    write: (payload, options) => ({ ...payload, options }),
  },
  deleteLine: {
    read: (payload) => ({ context: payload.context, options: payload.options }),
    write: (payload, options) => ({ ...payload, options }),
  },
}

export function makeOptionWords<E, R>(input: {
  readonly checkOptions: (
    call: FolderKindProviderCall<"checkMergeOptions">,
  ) => Effect.Effect<FolderKindOperationResponse<"checkMergeOptions">, E, R>
}) {
  const known = new Map<string, string>()

  const takes = (
    call: Pick<FolderKindProviderCall, "kindId" | "spaceId">,
    context: ProviderContext,
    options: GatewayJsonObject,
  ) =>
    input
      .checkOptions({
        kindId: call.kindId,
        spaceId: call.spaceId,
        operation: "checkMergeOptions",
        payload: { context, options },
      })
      .pipe(Effect.map((answer) => answer.takes))

  const spokenOf = (
    call: Pick<FolderKindProviderCall, "kindId" | "spaceId">,
    kindKey: string,
    context: ProviderContext,
    asked: (typeof OPTION_WORDS)[number],
  ): Effect.Effect<Spoken, never, R> =>
    Effect.gen(function* () {
      const key = `${kindKey}\0${asked.word}`
      const held = known.get(key)
      if (held !== undefined) return { word: asked.word, spoken: held }
      let spoken: string = asked.word
      if (!(yield* takes(call, context, { [asked.word]: asked.sample })))
        for (const other of asked.spokenAs)
          if (yield* takes(call, context, { [other]: asked.sample })) {
            spoken = other
            break
          }
      known.set(key, spoken)
      return { word: asked.word, spoken }
    }).pipe(
      Effect.orElseSucceed(() => ({ word: asked.word, spoken: asked.word })),
    )

  return <Op extends FolderKindOperationName>(
    call: FolderKindProviderCall<Op>,
    kindKey: string,
  ): Effect.Effect<FolderKindProviderCall<Op>, never, R> => {
    const handler = OPTIONS_PAYLOAD_HANDLERS[call.operation]
    if (handler === undefined) return Effect.succeed(call)
    const found = handler.read(call.payload)
    if (found === null) return Effect.succeed(call)
    const { context, options } = found
    const asked = OPTION_WORDS.filter(
      ({ word, spokenAs }) =>
        word in options && !spokenAs.some((spoken) => spoken in options),
    )
    if (asked.length === 0) return Effect.succeed(call)
    const builtinWords = builtinOptionWords(call.kindId)
    if (builtinWords !== null) {
      if (builtinWords.size === 0) return Effect.succeed(call)
      const rewritten = new Map(
        asked.flatMap(({ word }) => {
          const spoken = builtinWords.get(word)
          return spoken === undefined ? [] : [[word, spoken] as const]
        }),
      )
      return Effect.succeed(
        rewritten.size === 0
          ? call
          : {
              ...call,
              payload: handler.write(
                call.payload,
                rewriteOptions(options, rewritten),
              ),
            },
      )
    }
    return Effect.forEach(
      asked,
      (word) => spokenOf(call, kindKey, context, word),
      { concurrency: "unbounded" },
    ).pipe(
      Effect.map((spoken) => {
        const words = new Map(
          spoken.flatMap((each) =>
            each.spoken === each.word ? [] : [[each.word, each.spoken]],
          ),
        )
        return words.size === 0
          ? call
          : {
              ...call,
              payload: handler.write(
                call.payload,
                rewriteOptions(options, words),
              ),
            }
      }),
    )
  }
}
