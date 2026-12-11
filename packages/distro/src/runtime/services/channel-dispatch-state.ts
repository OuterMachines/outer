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
    type State = {
      readonly inFlight: ReadonlySet<string>
      readonly pending: ReadonlySet<string>
    }
    const state = yield* Ref.make<State>({
      inFlight: new Set<string>(),
      pending: new Set<string>(),
    })

    const enter = (chatJid: string) =>
      Ref.modify(state, (current) => {
        if (current.inFlight.has(chatJid)) {
          const nextPending = cloneSet(current.pending)
          nextPending.add(chatJid)
          return [
            false,
            { inFlight: current.inFlight, pending: nextPending },
          ] as const
        }
        const nextInFlight = cloneSet(current.inFlight)
        nextInFlight.add(chatJid)
        return [
          true,
          { inFlight: nextInFlight, pending: current.pending },
        ] as const
      })

    const finishOrContinue = (chatJid: string) =>
      Ref.modify(state, (current) => {
        if (current.pending.has(chatJid)) {
          const nextPending = cloneSet(current.pending)
          nextPending.delete(chatJid)
          return [
            true,
            { inFlight: current.inFlight, pending: nextPending },
          ] as const
        }
        const nextInFlight = cloneSet(current.inFlight)
        nextInFlight.delete(chatJid)
        return [
          false,
          { inFlight: nextInFlight, pending: current.pending },
        ] as const
      })

    const release = (chatJid: string) =>
      Ref.update(state, (current) => {
        const nextInFlight = cloneSet(current.inFlight)
        const nextPending = cloneSet(current.pending)
        nextInFlight.delete(chatJid)
        nextPending.delete(chatJid)
        return { inFlight: nextInFlight, pending: nextPending }
      })

    return OuterChannelDispatchState.of({
      runExclusive: (chatJid, effect) =>
        Effect.gen(function* () {
          const key = chatJid.trim()
          if (!key) {
            yield* effect
            return { ran: true, reran: false }
          }
          if (!(yield* enter(key))) {
            return { ran: false, reran: true }
          }

          let reran = false
          let releasedNormally = false
          return yield* Effect.gen(function* () {
            for (;;) {
              yield* effect
              const shouldRerun = yield* finishOrContinue(key)
              reran = shouldRerun || reran
              if (!shouldRerun) {
                releasedNormally = true
                break
              }
            }
            return { ran: true, reran }
          }).pipe(
            Effect.ensuring(releasedNormally ? Effect.void : release(key)),
          )
        }),
    })
  }),
)
