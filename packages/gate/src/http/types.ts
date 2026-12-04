import type { Effect } from "effect"
import type { GatewayFrontListener } from "#http/entrance.js"

export type GatewayHttpServerOptions = {
  readonly host?: string
  readonly port?: number
  readonly webhookPort?: number
  readonly webhooksOnly?: boolean
  readonly corsOrigins?: string | ReadonlyArray<string>
  readonly allowedHosts?: string | ReadonlyArray<string>
  readonly allowedOrigins?: string | ReadonlyArray<string>
  readonly addresses?: () => ReadonlyArray<{ readonly origin: string }>
  readonly webShellMode?: "attached" | "detached"
  readonly httpLogs?: boolean
  readonly frontEntrances?: ReadonlyArray<GatewayFrontListener>
  readonly substrate?: {
    readonly epoch: number
  }
  readonly shutdown?: {
    readonly request: (reason: string) => void
  }
}

export type GatewayHttpServer = {
  readonly host: string
  readonly port: number
  readonly url: string
  readonly close: () => Effect.Effect<void>
}
