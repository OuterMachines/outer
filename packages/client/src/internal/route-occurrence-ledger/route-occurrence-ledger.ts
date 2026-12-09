import { Effect, Option, Schema } from "effect"

import type { OuterClientRouteHostFailure } from "#router-host"
import * as Base64Url from "effect/encoding/Base64Url"

const NonNegativeSafeIntegerSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
  Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER),
)

const RouteOccurrenceReceiptSchema = Schema.Struct({
  version: Schema.Literal(1),
  sequence: NonNegativeSafeIntegerSchema,
})

const RouteOccurrenceHistoryStateSchema = Schema.Record(
  Schema.String,
  Schema.Json,
)
type RouteOccurrenceHistoryState = Schema.Schema.Type<
  typeof RouteOccurrenceHistoryStateSchema
>

const RouteOccurrenceLedgerSchema = Schema.Struct({
  version: Schema.Literal(1),
  nextSequence: Schema.Union([
    NonNegativeSafeIntegerSchema,
    Schema.Literal("exhausted"),
  ]),
})

const OUTER_CLIENT_ROUTE_OCCURRENCE_HISTORY_MEMBER = "__outerSurfaceOccurrence"
const OUTER_CLIENT_ROUTE_OCCURRENCE_LEDGER_KEY =
  "outer.client.route-occurrence-ledger.v1"

interface RouteOccurrenceHistoryPort {
  readonly state: Schema.Json
  readonly replaceState: (
    state: RouteOccurrenceHistoryState,
    unused: string,
    url: string,
  ) => void
  readonly pushState: (
    state: RouteOccurrenceHistoryState,
    unused: string,
    url: string,
  ) => void
}

interface RouteOccurrenceStoragePort {
  readonly getItem: (key: string) => string | null
  readonly setItem: (key: string, value: string) => void
}

interface RouteOccurrenceLedger {
  readonly currentSequence: Effect.Effect<number, RouteOccurrenceLedgerError>
  readonly allocateForPush: (
    url: string,
  ) => Effect.Effect<number, RouteOccurrenceLedgerError>
  readonly allocateForReplace: (
    url: string,
  ) => Effect.Effect<number, RouteOccurrenceLedgerError>
  readonly validatePop: Effect.Effect<number, RouteOccurrenceLedgerError>
  readonly sequenceForNavigation: (
    action: "push" | "replace" | "pop",
    url: string,
  ) => Effect.Effect<number, RouteOccurrenceLedgerError>
  readonly preparePushState: (state: Schema.Json) => RouteOccurrenceHistoryState
  readonly prepareReplaceState: (
    state: Schema.Json,
    preserveCurrentReceipt: boolean,
  ) => RouteOccurrenceHistoryState
  readonly occurrenceKey: (sequence: number) => string
}

export class RouteOccurrenceInvalid {
  readonly _tag = "RouteOccurrenceInvalid"
}

type RouteOccurrenceLedgerError =
  | OuterClientRouteHostFailure
  | RouteOccurrenceInvalid

const invalid = (): RouteOccurrenceInvalid => new RouteOccurrenceInvalid()

const failure = (
  reason: OuterClientRouteHostFailure["reason"],
): OuterClientRouteHostFailure =>
  Object.freeze({
    version: 1,
    _tag: "route-host-failure",
    reason,
    redacted: true,
  })

const decodeReceipt = Schema.decodeUnknownSync(RouteOccurrenceReceiptSchema, {
  onExcessProperty: "error",
})
const decodeLedger = Schema.decodeUnknownSync(RouteOccurrenceLedgerSchema, {
  onExcessProperty: "error",
})

const parseState = (state: unknown): RouteOccurrenceHistoryState => {
  const decoded = Schema.decodeUnknownOption(RouteOccurrenceHistoryStateSchema)(
    state,
  )
  return Option.getOrElse(decoded, () => Object.freeze({}))
}

const withReceipt = (
  state: Schema.Json,
  sequence: number,
): RouteOccurrenceHistoryState =>
  Object.freeze({
    ...parseState(state),
    [OUTER_CLIENT_ROUTE_OCCURRENCE_HISTORY_MEMBER]: Object.freeze({
      version: 1,
      sequence,
    }),
  })

const encodeOccurrenceKey = (sequence: number): string => {
  const bytes = new Uint8Array(8)
  bytes[0] = 1
  let remaining = BigInt(sequence)
  for (let index = 7; index >= 1; index -= 1) {
    bytes[index] = Number(remaining & 0xffn)
    remaining >>= 8n
  }
  return Base64Url.encode(bytes)
}

export const makeRouteOccurrenceLedger = (input: {
  readonly history: RouteOccurrenceHistoryPort
  readonly storage: RouteOccurrenceStoragePort
  readonly currentUrl: () => string
}): Effect.Effect<RouteOccurrenceLedger, RouteOccurrenceLedgerError> =>
  Effect.gen(function* () {
    const readStored = Effect.try({
      try: () =>
        input.storage.getItem(OUTER_CLIENT_ROUTE_OCCURRENCE_LEDGER_KEY),
      catch: () => failure("storage-failed"),
    }).pipe(
      Effect.flatMap((encoded) =>
        encoded === null
          ? Effect.succeed(undefined)
          : Effect.try({
              try: () => decodeLedger(JSON.parse(encoded)),
              catch: invalid,
            }),
      ),
    )

    const currentReceipt = (): Effect.Effect<
      number | undefined,
      RouteOccurrenceLedgerError
    > =>
      Effect.try({
        try: () => {
          const state = parseState(input.history.state)
          const encoded = state[OUTER_CLIENT_ROUTE_OCCURRENCE_HISTORY_MEMBER]
          return encoded === undefined
            ? undefined
            : decodeReceipt(encoded).sequence
        },
        catch: invalid,
      })

    const stored = yield* readStored
    const receipt = yield* currentReceipt()
    let nextSequence: number | "exhausted"

    if (stored === undefined) {
      if (receipt !== undefined) return yield* Effect.fail(invalid())
      yield* Effect.try({
        try: () =>
          input.storage.setItem(
            OUTER_CLIENT_ROUTE_OCCURRENCE_LEDGER_KEY,
            JSON.stringify({ version: 1, nextSequence: 1 }),
          ),
        catch: () => failure("storage-failed"),
      })
      yield* Effect.try({
        try: () =>
          input.history.replaceState(
            withReceipt(input.history.state, 0),
            "",
            input.currentUrl(),
          ),
        catch: () => failure("history-failed"),
      })
      nextSequence = 1
    } else {
      nextSequence = stored.nextSequence
      if (
        receipt !== undefined &&
        nextSequence !== "exhausted" &&
        receipt >= nextSequence
      ) {
        return yield* Effect.fail(invalid())
      }
    }

    const allocate = (
      url: string,
      install: (state: RouteOccurrenceHistoryState, url: string) => void,
    ): Effect.Effect<number, RouteOccurrenceLedgerError> =>
      Effect.gen(function* () {
        if (nextSequence === "exhausted") {
          return yield* Effect.fail(invalid())
        }
        const allocated = nextSequence
        const successor =
          allocated === Number.MAX_SAFE_INTEGER
            ? ("exhausted" as const)
            : allocated + 1
        yield* Effect.try({
          try: () =>
            input.storage.setItem(
              OUTER_CLIENT_ROUTE_OCCURRENCE_LEDGER_KEY,
              JSON.stringify({ version: 1, nextSequence: successor }),
            ),
          catch: () => failure("storage-failed"),
        })
        nextSequence = successor
        yield* Effect.try({
          try: () => install(withReceipt(input.history.state, allocated), url),
          catch: () => failure("history-failed"),
        })
        return allocated
      })

    const reserveState = (state: Schema.Json): RouteOccurrenceHistoryState => {
      if (nextSequence === "exhausted") throw invalid()
      const allocated = nextSequence
      const successor =
        allocated === Number.MAX_SAFE_INTEGER
          ? ("exhausted" as const)
          : allocated + 1
      try {
        input.storage.setItem(
          OUTER_CLIENT_ROUTE_OCCURRENCE_LEDGER_KEY,
          JSON.stringify({ version: 1, nextSequence: successor }),
        )
      } catch {
        throw failure("storage-failed")
      }
      nextSequence = successor
      return withReceipt(state, allocated)
    }

    const retainReceipt = (state: Schema.Json): RouteOccurrenceHistoryState => {
      const currentState = parseState(input.history.state)
      const encoded = currentState[OUTER_CLIENT_ROUTE_OCCURRENCE_HISTORY_MEMBER]
      if (encoded === undefined) return reserveState(state)
      let current: number
      try {
        current = decodeReceipt(encoded).sequence
      } catch {
        throw invalid()
      }
      if (nextSequence !== "exhausted" && current >= nextSequence) {
        throw invalid()
      }
      return withReceipt(state, current)
    }

    const validate = currentReceipt().pipe(
      Effect.flatMap((current) =>
        current === undefined ||
        (nextSequence !== "exhausted" && current >= nextSequence)
          ? Effect.fail(invalid())
          : Effect.succeed(current),
      ),
    )

    const allocateForPush = (url: string) =>
      allocate(url, (state, nextUrl) =>
        input.history.pushState(state, "", nextUrl),
      )
    const allocateForReplace = (url: string) =>
      allocate(url, (state, nextUrl) =>
        input.history.replaceState(state, "", nextUrl),
      )

    if (stored !== undefined && receipt === undefined) {
      yield* allocateForReplace(input.currentUrl())
    }

    return Object.freeze({
      currentSequence: validate,
      allocateForPush,
      allocateForReplace,
      validatePop: validate,
      sequenceForNavigation: (
        action: "push" | "replace" | "pop",
        url: string,
      ) =>
        currentReceipt().pipe(
          Effect.flatMap((current) => {
            if (current !== undefined) {
              return nextSequence !== "exhausted" && current >= nextSequence
                ? Effect.fail(invalid())
                : Effect.succeed(current)
            }
            return action === "push"
              ? allocateForPush(url)
              : action === "replace"
                ? allocateForReplace(url)
                : allocateForReplace(input.currentUrl())
          }),
        ),
      preparePushState: reserveState,
      prepareReplaceState: (
        state: Schema.Json,
        preserveCurrentReceipt: boolean,
      ) =>
        preserveCurrentReceipt ? retainReceipt(state) : reserveState(state),
      occurrenceKey: encodeOccurrenceKey,
    })
  })
