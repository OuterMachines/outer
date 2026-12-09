import type {
  NetworkOptionForwardedPort,
  NetworkOptionForwardedPortAnswer,
  NetworkOptionHost,
} from "@outer/services/network-option"
import { Effect, Ref, Stream, SubscriptionRef } from "effect"

const forwardKey = (host: string, port: number) => JSON.stringify([host, port])

type Applied = {
  readonly sent: string
  readonly atMillis: number
  readonly answers: ReadonlyMap<string, NetworkOptionForwardedPortAnswer>
}

type State = {
  readonly wanted: ReadonlyMap<
    string,
    ReadonlyArray<NetworkOptionForwardedPort>
  >
  readonly hosts: ReadonlyMap<string, ReadonlyArray<NetworkOptionHost>>
  readonly labels: ReadonlyMap<string, string>
  readonly applied: ReadonlyMap<string, Applied>
}

export type ForwardedPortHost = NetworkOptionHost & {
  readonly optionId: string
}

export type ForwardedPortListening = {
  readonly listening: boolean
  readonly reason: string | null
}

export type ForwardedPortsApi = {
  readonly want: (
    owner: string,
    forwards: ReadonlyArray<NetworkOptionForwardedPort>,
  ) => Effect.Effect<void>
  readonly hosts: Effect.Effect<ReadonlyArray<ForwardedPortHost>>
  readonly listening: (
    host: string,
    port: number,
  ) => Effect.Effect<ForwardedPortListening>
  readonly changes: Stream.Stream<number>
  readonly optionHolds: (input: {
    readonly optionId: string
    readonly optionLabel: string
    readonly hosts: ReadonlyArray<NetworkOptionHost>
  }) => Effect.Effect<{
    readonly forwards: ReadonlyArray<NetworkOptionForwardedPort>
    readonly sent: string
    readonly applied: Applied | undefined
  }>
  readonly optionAnswered: (input: {
    readonly optionId: string
    readonly sent: string
    readonly atMillis: number
    readonly answers: ReadonlyArray<NetworkOptionForwardedPortAnswer>
  }) => Effect.Effect<void>
  readonly optionGone: (optionId: string) => Effect.Effect<void>
}

const without = <V>(map: ReadonlyMap<string, V>, key: string) => {
  const next = new Map(map)
  next.delete(key)
  return next
}

export const makeForwardedPorts = Effect.gen(function* () {
  const state = yield* Ref.make<State>({
    wanted: new Map(),
    hosts: new Map(),
    labels: new Map(),
    applied: new Map(),
  })
  const changed = yield* SubscriptionRef.make(0)
  const noteChange = (before: State, after: State) =>
    before.hosts === after.hosts && before.applied === after.applied
      ? Effect.void
      : SubscriptionRef.update(changed, (count) => count + 1)
  const sameHosts = (
    left: ReadonlyArray<NetworkOptionHost> | undefined,
    right: ReadonlyArray<NetworkOptionHost>,
  ) => left !== undefined && JSON.stringify(left) === JSON.stringify(right)
  const everyWanted = (current: State) => [...current.wanted.values()].flat()
  const holderOf = (current: State, host: string) =>
    [...current.hosts.entries()].find(([, held]) =>
      held.some((candidate) => candidate.address === host),
    )?.[0]
  return {
    changes: SubscriptionRef.changes(changed),
    want: (owner, forwards) =>
      Ref.update(state, (current) => ({
        ...current,
        wanted: new Map(current.wanted).set(owner, [...forwards]),
      })),
    hosts: Ref.get(state).pipe(
      Effect.map((current) =>
        [...current.hosts.entries()].flatMap(([optionId, held]) =>
          held.map((host) => ({ ...host, optionId })),
        ),
      ),
    ),
    listening: (host, port) =>
      Ref.get(state).pipe(
        Effect.map((current): ForwardedPortListening => {
          const holder = holderOf(current, host)
          if (holder === undefined)
            return {
              listening: false,
              reason: `Nothing listens at ${host} now: this computer has no such address, and none of its network options holds it at the moment, as when the option that gave it is starting again, signed out or turned off.`,
            }
          const answer = current.applied
            .get(holder)
            ?.answers.get(forwardKey(host, port))
          if (answer === undefined)
            return {
              listening: false,
              reason: `${current.labels.get(holder) ?? holder} holds ${host} and is still taking the change to listen there.`,
            }
          return { listening: answer.listening, reason: answer.reason }
        }),
      ),
    optionHolds: (input) =>
      Ref.modify(
        state,
        (
          current,
        ): [
          {
            readonly forwards: ReadonlyArray<NetworkOptionForwardedPort>
            readonly sent: string
            readonly applied: Applied | undefined
            readonly before: State
            readonly after: State
          },
          State,
        ] => {
          const held = new Set(input.hosts.map((host) => host.address))
          const forwards = everyWanted(current)
            .filter((forward) => held.has(forward.host))
            .toSorted(
              (left, right) =>
                left.host.localeCompare(right.host) || left.port - right.port,
            )
          const hosts =
            input.hosts.length === 0
              ? current.hosts.has(input.optionId)
                ? without(current.hosts, input.optionId)
                : current.hosts
              : sameHosts(current.hosts.get(input.optionId), input.hosts)
                ? current.hosts
                : new Map(current.hosts).set(input.optionId, input.hosts)
          const after: State = {
            ...current,
            hosts,
            labels:
              current.labels.get(input.optionId) === input.optionLabel
                ? current.labels
                : new Map(current.labels).set(
                    input.optionId,
                    input.optionLabel,
                  ),
          }
          return [
            {
              forwards,
              sent: JSON.stringify(forwards),
              applied: current.applied.get(input.optionId),
              before: current,
              after,
            },
            after,
          ]
        },
      ).pipe(
        Effect.tap((held) => noteChange(held.before, held.after)),
        Effect.map(({ forwards, sent, applied }) => ({
          forwards,
          sent,
          applied,
        })),
      ),
    optionAnswered: (input) =>
      Ref.modify(state, (current): [boolean, State] => {
        const held = current.applied.get(input.optionId)
        const answers = new Map(
          input.answers.map((answer) => [
            forwardKey(answer.host, answer.port),
            answer,
          ]),
        )
        const unchanged =
          held !== undefined &&
          held.sent === input.sent &&
          JSON.stringify([...held.answers]) === JSON.stringify([...answers])
        return [
          unchanged,
          {
            ...current,
            applied: new Map(current.applied).set(input.optionId, {
              sent: input.sent,
              atMillis: input.atMillis,
              answers,
            }),
          },
        ]
      }).pipe(
        Effect.flatMap((unchanged) =>
          unchanged
            ? Effect.void
            : SubscriptionRef.update(changed, (count) => count + 1),
        ),
      ),
    optionGone: (optionId) =>
      Ref.update(state, (current) => ({
        ...current,
        hosts: without(current.hosts, optionId),
        applied: without(current.applied, optionId),
      })).pipe(
        Effect.andThen(SubscriptionRef.update(changed, (count) => count + 1)),
      ),
  } satisfies ForwardedPortsApi
})
