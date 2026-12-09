import type {
  PlaceError,
  PlacePortDial,
  PlaceProcessOwner,
} from "#services/place/service"
import { Context, type Effect, type Option, type Scope } from "effect"

export type HostExecCommandRules =
  | { readonly profile: string }
  | {
      readonly readViews: ReadonlyArray<string>
      readonly writablePaths: ReadonlyArray<string>
    }

export type HostExecMcpServers = {
  readonly boundary: ReadonlyArray<string>
  readonly packStore: string
}

export type HostExecLaunch = {
  readonly command: string
  readonly args: ReadonlyArray<string>
  readonly cwd: string
  readonly env: Readonly<Record<string, string>>
  readonly admission: Uint8Array
  readonly input?: Uint8Array
  readonly commandRules?: HostExecCommandRules
  readonly mcpServers?: HostExecMcpServers
  readonly backgroundJobs?: "kept"
  readonly owner?: PlaceProcessOwner
  readonly role?: "runner" | "bridge"
  readonly toolServer?: { readonly key: string }
}

export type HostExecHostedLaunch = {
  readonly argv: ReadonlyArray<string>
  readonly cwd: string
  readonly env: Readonly<Record<string, string>>
  readonly admission: Uint8Array
  readonly backgroundJobs?: "kept"
  readonly owner?: PlaceProcessOwner
  readonly toolServer?: { readonly key: string }
}

export type HostExecOutput =
  | {
      readonly kind: "stdout" | "stderr"
      readonly payload: Uint8Array
    }
  | {
      readonly kind: "exit"
      readonly exitCode: number | null
      readonly exitSignal?: string
      readonly jobs?: true
      readonly timedOut?: true
    }

export type HostExecProcess = {
  readonly processId: number
  readonly output: Effect.Effect<HostExecOutput, PlaceError>
  readonly write: (payload: Uint8Array) => Effect.Effect<void, PlaceError>
  readonly closeInput: Effect.Effect<void, PlaceError>
  readonly stop: Effect.Effect<void, PlaceError>
  readonly jobsRunning: Effect.Effect<boolean, PlaceError>
  readonly reown?: (owner: PlaceProcessOwner) => Effect.Effect<void>
  readonly sample: Effect.Effect<
    { readonly rssBytes: number; readonly cpuTimeMs: number },
    PlaceError
  >
}

export type HostExecCommandHost = HostExecProcess & {
  readonly spawn: (
    launch: HostExecHostedLaunch,
  ) => Effect.Effect<HostExecProcess, PlaceError, Scope.Scope>
}

export const HOST_EXEC_COMMAND_HOST = "command-host"

export type HostExecServer = {
  readonly processId: number
  readonly birthIdentity: string
  readonly executablePath: string
  readonly instanceId?: string
  readonly processTools?: string
  readonly quietForMs?: Effect.Effect<number>
  readonly keptToolServer?: (
    key: string,
  ) => Effect.Effect<Option.Option<HostExecProcess>, PlaceError, Scope.Scope>
  readonly spawn: (
    launch: HostExecLaunch,
  ) => Effect.Effect<HostExecProcess, PlaceError, Scope.Scope>
  readonly spawnCommandHost: (
    launch: HostExecLaunch,
  ) => Effect.Effect<HostExecCommandHost, PlaceError, Scope.Scope>
  readonly connectPort?: PlacePortDial
  readonly relay?: (input: HostExecRelay) => Effect.Effect<void, PlaceError>
}

export type HostExecRelay = {
  readonly relayId: string
  readonly port: number
  readonly socketPath: string | null
}

export class HostExecServers extends Context.Service<
  HostExecServers,
  {
    readonly open: Effect.Effect<HostExecServer, PlaceError, Scope.Scope>
    readonly openFor: (input: {
      readonly key: string
    }) => Effect.Effect<HostExecServer, PlaceError, Scope.Scope>
  }
>()("@outer/services/HostExecServers") {}
