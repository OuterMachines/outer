import type { ModelEgressCredentialPresentation } from "@outer/services/model"
import { Data, Effect, Schema, Semaphore } from "effect"

export type BearerExchangeDeclaration = Extract<
  ModelEgressCredentialPresentation,
  { readonly kind: "bearer_exchange" }
>

export class BearerExchangeError extends Data.TaggedError(
  "BearerExchangeError",
)<{
  readonly code: "unavailable" | "refused" | "invalid_response" | "closed"
  readonly message: string
}> {}

const TokenSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(8192),
  Schema.isPattern(/^[\x21-\x7e]+$/u),
)

const decodeDocument = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json)),
)

function responseDocument(response: Response) {
  return Effect.gen(function* () {
    if (response.body === null)
      return yield* new BearerExchangeError({
        code: "invalid_response",
        message: "The credential exchange returned no document.",
      })
    const reader = yield* Effect.acquireRelease(
      Effect.sync(() => response.body!.getReader()),
      (reader) =>
        Effect.promise(() => reader.cancel()).pipe(Effect.ignoreCause),
    )
    const parts: Uint8Array[] = []
    let length = 0
    for (;;) {
      const next = yield* Effect.tryPromise(() => reader.read())
      if (next.done) break
      length += next.value.byteLength
      if (length > 16_384)
        return yield* new BearerExchangeError({
          code: "invalid_response",
          message: "The credential exchange exceeded its response limit.",
        })
      parts.push(next.value)
    }
    const body = new Uint8Array(length)
    let offset = 0
    for (const part of parts) {
      body.set(part, offset)
      offset += part.byteLength
    }
    return yield* decodeDocument(new TextDecoder().decode(body))
  }).pipe(
    Effect.scoped,
    Effect.mapError(
      () =>
        new BearerExchangeError({
          code: "invalid_response",
          message: "The credential exchange returned an invalid document.",
        }),
    ),
  )
}

const HELD_BEARER_LIMIT = 64

type HeldBearer = {
  readonly token: string
  readonly expiresAt: number
}

type BindingLine = {
  readonly gate: Semaphore.Semaphore
  generation: number
}

export function makeBearerExchangeHold() {
  const held = new Map<string, HeldBearer>()
  const lines = new Map<string, BindingLine>()
  const line = (binding: string) => {
    const known = lines.get(binding)
    if (known !== undefined) return known
    const created = { gate: Semaphore.makeUnsafe(1), generation: 0 }
    lines.set(binding, created)
    return created
  }
  return {
    line,
    current: (binding: string, now: number) => {
      const bearer = held.get(binding)
      if (bearer === undefined) return undefined
      if (bearer.expiresAt > now) return bearer.token
      held.delete(binding)
      return undefined
    },
    keep: (binding: string, bearer: HeldBearer, now: number) => {
      for (const [kept, previous] of held)
        if (previous.expiresAt <= now) held.delete(kept)
      held.delete(binding)
      held.set(binding, bearer)
      for (const oldest of held.keys()) {
        if (held.size <= HELD_BEARER_LIMIT) break
        held.delete(oldest)
      }
    },
    drop: (binding: string) => {
      line(binding).generation += 1
      held.delete(binding)
    },
  }
}

export type BearerExchangeHold = ReturnType<typeof makeBearerExchangeHold>

export function makeBearerExchange(
  hold: BearerExchangeHold = makeBearerExchangeHold(),
) {
  let closed = false
  const presented = new Set<string>()
  const closedError = () =>
    new BearerExchangeError({
      code: "closed",
      message: "The credential exchange belongs to a closed Attempt.",
    })
  const present = (binding: string, token: string) => {
    presented.add(binding)
    return token
  }
  return {
    acquire: (input: {
      readonly declaration: BearerExchangeDeclaration
      readonly binding: string
      readonly now: () => number
      readonly request: (signal: AbortSignal) => Promise<Response>
    }) => {
      const line = hold.line(input.binding)
      const exchange = Effect.gen(function* () {
        if (closed) return yield* closedError()
        const kept = hold.current(input.binding, input.now())
        if (kept !== undefined) return present(input.binding, kept)
        const admittedGeneration = line.generation
        const response = yield* Effect.tryPromise({
          try: input.request,
          catch: () =>
            new BearerExchangeError({
              code: "unavailable",
              message: "The credential exchange could not be completed.",
            }),
        })
        if (!response.ok) {
          yield* Effect.promise(async () => {
            await response.body?.cancel()
          }).pipe(Effect.ignore)
          return yield* new BearerExchangeError({
            code: "refused",
            message: "The credential exchange refused the selected account.",
          })
        }
        const document = yield* responseDocument(response)
        const token = yield* Schema.decodeUnknownEffect(TokenSchema)(
          document[input.declaration.responseTokenField],
        ).pipe(
          Effect.mapError(
            () =>
              new BearerExchangeError({
                code: "invalid_response",
                message: "The credential exchange returned no valid token.",
              }),
          ),
        )
        if (admittedGeneration !== line.generation)
          return yield* new BearerExchangeError({
            code: "refused",
            message:
              "The credential exchange was invalidated while it was in flight.",
          })
        const now = input.now()
        hold.keep(
          input.binding,
          {
            token,
            expiresAt: now + input.declaration.maximumAgeSeconds * 1000,
          },
          now,
        )
        if (closed) return yield* closedError()
        return present(input.binding, token)
      }).pipe(Semaphore.withPermit(line.gate), Effect.timeout("10 seconds"))
      return Effect.suspend(() => {
        if (closed) return Effect.fail(closedError())
        const kept = hold.current(input.binding, input.now())
        return kept === undefined
          ? exchange
          : Effect.succeed(present(input.binding, kept))
      })
    },
    invalidate: () => {
      for (const binding of presented) hold.drop(binding)
      presented.clear()
    },
    close: () => {
      closed = true
      presented.clear()
    },
  }
}

export function protectExchangedCredentials(
  response: Response,
  credentials: ReadonlyArray<string>,
): Response {
  const secrets = [
    ...new Set(
      credentials.flatMap((value) => [
        value,
        encodeURIComponent(value),
        JSON.stringify(value).slice(1, -1),
      ]),
    ),
  ]
    .filter((value) => value.length > 0)
    .map((value) => Buffer.from(value))
  const refused = () =>
    new BearerExchangeError({
      code: "invalid_response",
      message: "The provider response exposed a broker-held credential.",
    })
  for (const [name, value] of response.headers)
    if (
      secrets.some((secret) => Buffer.from(`${name}:${value}`).includes(secret))
    ) {
      void response.body?.cancel()
      throw refused()
    }
  if (response.body === null) return response
  const reader = response.body.getReader()
  let pending = Buffer.alloc(0)
  const body = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        try {
          while (true) {
            const next = await reader.read()
            if (next.done) {
              if (pending.length > 0) controller.enqueue(pending)
              pending = Buffer.alloc(0)
              controller.close()
              return
            }
            const bytes = Buffer.concat([pending, next.value])
            if (secrets.some((secret) => bytes.includes(secret)))
              throw refused()
            let withheld = 0
            for (const secret of secrets)
              for (
                let length = Math.min(secret.length - 1, bytes.length);
                length > withheld;
                length -= 1
              )
                if (
                  bytes
                    .subarray(bytes.length - length)
                    .equals(secret.subarray(0, length))
                ) {
                  withheld = length
                  break
                }
            const safeLength = bytes.length - withheld
            pending = Buffer.from(bytes.subarray(safeLength))
            if (safeLength > 0) {
              controller.enqueue(bytes.subarray(0, safeLength))
              return
            }
          }
        } catch (cause) {
          pending = Buffer.alloc(0)
          await reader.cancel().catch(() => undefined)
          controller.error(cause)
        }
      },
      cancel: (reason) => reader.cancel(reason),
    },
    { highWaterMark: 0 },
  )
  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  })
}
