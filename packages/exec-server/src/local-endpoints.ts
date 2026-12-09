import { placeErrorFromVisor, type PlaceError } from "@outer/services/place"
import {
  makeExecEndpoint,
  type ExecEndpointAddress,
  type ExecEndpointAnswer,
  type ExecEndpointDialer,
} from "@outermachines/visor/agent/endpoint"
import type { ExecServerAnswerWithin } from "@outermachines/visor/agent/socket-client"
import type * as Net from "node:net"
import { Effect } from "effect"

type LocalExecEndpoint = {
  readonly dial: Effect.Effect<Net.Socket, PlaceError>
  readonly quietForMs: Effect.Effect<number>
}

const localExecEndpoints = new Map<string, LocalExecEndpoint>()

export const holdLocalExecEndpoint = (
  path: string,
  endpoint: LocalExecEndpoint,
) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      localExecEndpoints.set(path, endpoint)
    }),
    () =>
      Effect.sync(() => {
        localExecEndpoints.delete(path)
      }),
  )

export const localExecEndpointQuietForMs = (path: string) =>
  localExecEndpoints.get(path)?.quietForMs

const withLocalExecEndpoints =
  (dialer?: ExecEndpointDialer<PlaceError>): ExecEndpointDialer<PlaceError> =>
  (endpoint) =>
    dialer?.(endpoint) ?? localExecEndpoints.get(endpoint.path)?.dial

export const makeLocalExecEndpoint = (input: {
  readonly endpoint: ExecEndpointAddress
  readonly reask: Effect.Effect<ExecEndpointAnswer, PlaceError>
  readonly gone: string
  readonly dialer?: ExecEndpointDialer<PlaceError> | undefined
  readonly answerWithin?: ExecServerAnswerWithin | undefined
}) =>
  makeExecEndpoint<PlaceError>({
    ...input,
    dialer: withLocalExecEndpoints(input.dialer),
  }).pipe(Effect.mapError(placeErrorFromVisor))
