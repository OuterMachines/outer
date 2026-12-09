import { Effect, Option } from "effect"

export type PermitsInTurn = {
  readonly take: (permits: number) => Effect.Effect<void>
  readonly takeIfAvailable: (permits: number) => Effect.Effect<boolean>
  readonly release: (permits: number) => Effect.Effect<void>
  readonly withPermits: (
    permits: number,
  ) => <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>
  readonly withPermit: <A, E, R>(
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E, R>
  readonly withPermitsIfAvailable: (
    permits: number,
  ) => <A, E, R>(
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<Option.Option<A>, E, R>
}

type Turn = {
  readonly permits: number
  readonly resumeNow: () => void
  readonly resumeLater: () => void
  granted: boolean
  before: Turn | undefined
  after: Turn | undefined
}

type Line = {
  free: number
  first: Turn | undefined
  last: Turn | undefined
}

const HANDED_ON_AT_ONCE = 8

const handedOn: Array<Turn> = []
const handing = { now: false }

const resumeInTurn = (turn: Turn) => {
  handedOn.push(turn)
  if (handing.now) return
  handing.now = true
  try {
    for (let index = 0; index < handedOn.length; index += 1) {
      const next = handedOn[index]
      if (next === undefined) continue
      if (index < HANDED_ON_AT_ONCE) next.resumeNow()
      else next.resumeLater()
    }
  } finally {
    handedOn.length = 0
    handing.now = false
  }
}

export const makePermitsInTurnUnsafe = (total: number): PermitsInTurn => {
  const line: Line = { free: total, first: undefined, last: undefined }
  const leave = (turn: Turn) => {
    if (turn.before === undefined) line.first = turn.after
    else turn.before.after = turn.after
    if (turn.after === undefined) line.last = turn.before
    else turn.after.before = turn.before
    turn.before = undefined
    turn.after = undefined
  }
  const handOn = () => {
    for (
      let next = line.first;
      next !== undefined && next.permits <= line.free;
      next = line.first
    ) {
      leave(next)
      line.free -= next.permits
      next.granted = true
      resumeInTurn(next)
    }
  }
  const take = (permits: number) =>
    Effect.withFiber((fiber) =>
      Effect.callback<void>((resume) => {
        if (line.first === undefined && line.free >= permits) {
          line.free -= permits
          resume(Effect.void)
          return Effect.void
        }
        const turn: Turn = {
          permits,
          granted: false,
          before: line.last,
          after: undefined,
          resumeNow: () => resume(Effect.void),
          resumeLater: () =>
            fiber.currentDispatcher.scheduleTask(() => resume(Effect.void), 0),
        }
        if (line.last === undefined) line.first = turn
        else line.last.after = turn
        line.last = turn
        return Effect.sync(() => {
          if (turn.granted) line.free += permits
          else leave(turn)
          handOn()
        })
      }),
    )
  const takeIfAvailable = (permits: number) =>
    Effect.sync(() => {
      if (line.first !== undefined || line.free < permits) return false
      line.free -= permits
      return true
    })
  const release = (permits: number) =>
    Effect.sync(() => {
      line.free += permits
      handOn()
    })
  const withPermits =
    (permits: number) =>
    <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      Effect.uninterruptibleMask((restore) =>
        restore(take(permits)).pipe(
          Effect.andThen(
            restore(effect).pipe(Effect.ensuring(release(permits))),
          ),
        ),
      )
  const withPermitsIfAvailable =
    (permits: number) =>
    <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      Effect.uninterruptibleMask((restore) =>
        takeIfAvailable(permits).pipe(
          Effect.flatMap((taken) =>
            taken
              ? restore(effect).pipe(
                  Effect.map(Option.some),
                  Effect.ensuring(release(permits)),
                )
              : Effect.succeed(Option.none<A>()),
          ),
        ),
      )
  return {
    take,
    takeIfAvailable,
    release,
    withPermits,
    withPermit: withPermits(1),
    withPermitsIfAvailable,
  }
}

export const makePermitsInTurn = (total: number) =>
  Effect.sync(() => makePermitsInTurnUnsafe(total))
