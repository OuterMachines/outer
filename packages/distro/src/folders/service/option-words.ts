import type { FolderKindProviderCall } from "#outer/folders/kind-registry"
import {
  type GatewayJsonObject,
  GatewayJsonObjectSchema,
  type GatewayJsonValue,
} from "@outer/gate/contracts/common"
import { Effect, Option, Schema } from "effect"

const OPTION_WORDS = [
  { word: "branch", sample: "main", spokenAs: ["bookmark"] },
  { word: "message", sample: "Outer", spokenAs: ["description"] },
] as const

const TakesSchema = Schema.Struct({ takes: Schema.Boolean })

const decodeOptions = Schema.decodeUnknownOption(GatewayJsonObjectSchema)

function isJsonObject(value: GatewayJsonValue): value is GatewayJsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

type Spoken = { readonly word: string; readonly spoken: string }

export function makeOptionWords<E, R>(input: {
  readonly checkOptions: (
    call: FolderKindProviderCall,
  ) => Effect.Effect<GatewayJsonValue, E, R>
}) {
  const known = new Map<string, string>()

  const takes = (
    call: FolderKindProviderCall,
    context: GatewayJsonValue,
    options: GatewayJsonObject,
  ) =>
    input
      .checkOptions({
        kindId: call.kindId,
        spaceId: call.spaceId,
        operation: "checkMergeOptions",
        payload: { context, options },
      })
      .pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(TakesSchema)),
        Effect.map((answer) => answer.takes),
      )

  const spokenOf = (
    call: FolderKindProviderCall,
    kindKey: string,
    context: GatewayJsonValue,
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

  return (
    call: FolderKindProviderCall,
    kindKey: string,
  ): Effect.Effect<FolderKindProviderCall, never, R> => {
    const whole = call.payload
    if (!isJsonObject(whole)) return Effect.succeed(call)
    const context = whole["context"]
    const decoded = decodeOptions(whole["options"])
    if (context === undefined || Option.isNone(decoded))
      return Effect.succeed(call)
    const options = decoded.value
    const asked = OPTION_WORDS.filter(
      ({ word, spokenAs }) =>
        word in options && !spokenAs.some((spoken) => spoken in options),
    )
    if (asked.length === 0) return Effect.succeed(call)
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
              payload: {
                ...whole,
                options: Object.fromEntries(
                  Object.entries(options).map(([key, value]) => [
                    words.get(key) ?? key,
                    value,
                  ]),
                ),
              },
            }
      }),
    )
  }
}
