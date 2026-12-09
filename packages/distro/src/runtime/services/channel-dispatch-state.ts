import { Effect, Context as EffectContext, Layer, Ref } from "effect"

type ChannelDispatchRunResult = {
  readonly ran: boolean
  readonly reran: boolean
}

type ChannelDispatchStateApi = {
  readonly runExclusive: <E, R>(
    chatJid: string,
    effect: Effect.Effect<void, E, R>,
  ) => Effect.Effect<ChannelDispatchRunResult, E | Error, R>
}

function cloneSet(values: ReadonlySet<string>): Set<string> {
  return new Set(values)
}

export class OuterChannelDispatchState extends EffectContext.Service<
  OuterChannelDispatchState,
  ChannelDispatchStateApi
>()("@outer/distro/OuterChannelDispatchState") {}

export const outerChannelDispatchStateLayer = Layer.effect(
  OuterChannelDispatchState,
  Effect.gen(function* () {
    const inFlight = yield* Ref.make(new Set<string>())
    const pending = yield* Ref.make(new Set<string>())

    const begin = (chatJid: string) =>
      Ref.modify(inFlight, (current) => {
        if (current.has(chatJid)) {
          return [false, current] as const
        }
        const next = cloneSet(current)
        next.add(chatJid)
        return [true, next] as const
      })

    const markPending = (chatJid: string) =>
      Ref.update(pending, (current) => {
        const next = cloneSet(current)
        next.add(chatJid)
        return next
      })

    const finish = (chatJid: string) =>
      Effect.gen(function* () {
        yield* Ref.update(inFlight, (current) => {
          const next = cloneSet(current)
          next.delete(chatJid)
          return next
        })
        return yield* Ref.modify(pending, (current) => {
          const next = cloneSet(current)
          const rerun = next.delete(chatJid)
          return [rerun, next] as const
        })
      })

    return OuterChannelDispatchState.of({
      runExclusive: (chatJid, effect) =>
        Effect.gen(function* () {
          const key = chatJid.trim()
          if (!key) {
            yield* effect
            return { ran: true, reran: false }
          }
          if (!(yield* begin(key))) {
            yield* markPending(key)
            return { ran: false, reran: true }
          }

          let reran = false
          try {
            for (;;) {
              yield* effect
              const shouldRerun = yield* finish(key)
              reran = shouldRerun || reran
              if (!shouldRerun) break
              if (!(yield* begin(key))) break
            }
            return { ran: true, reran }
          } catch (error) {
            yield* finish(key)
            return yield* Effect.fail(
              error instanceof Error ? error : new Error(String(error)),
            )
          }
        }),
    })
  }),
)
