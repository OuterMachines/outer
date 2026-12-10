import * as EffectContext from "effect/Context"

export type PasswordSourceKind = "login" | "token" | "aws_sigv4"

export type PasswordSourceStatusKind = "ready" | "locked" | "unavailable"

export interface RuntimePasswordSourceStatusInput {
  readonly spaceId?: string
}

export interface RuntimePasswordSourceStatusResult {
  readonly status: PasswordSourceStatusKind
  readonly writable: boolean
  readonly vault?: string
  readonly reason?: string
}

export interface RuntimePasswordSourceListInput {
  readonly spaceId?: string
}

export interface RuntimePasswordSourceEntry {
  readonly externalId: string
  readonly site: string
  readonly username: string
  readonly kind: PasswordSourceKind
  readonly fields?: ReadonlyArray<string>
  readonly vault?: string
  readonly paths?: ReadonlyArray<string>
  readonly methods?: ReadonlyArray<string>
  readonly requireApproval?: true
}

export interface RuntimePasswordSourceListResult {
  readonly entries: ReadonlyArray<RuntimePasswordSourceEntry>
}

export interface RuntimePasswordSourceOpenInput {
  readonly externalId: string
  readonly fields?: ReadonlyArray<string>
  readonly spaceId?: string
}

export interface RuntimePasswordSourceOpenResult {
  readonly secret: string
  readonly fields?: Readonly<Record<string, string>>
  readonly oneTimeCode?: string
}

export interface RuntimePasswordSourceSaveInput {
  readonly site: string
  readonly username: string
  readonly kind: PasswordSourceKind
  readonly secret: string
  readonly fields?: Readonly<Record<string, string>>
  readonly vault?: string
  readonly spaceId?: string
}

export interface RuntimePasswordSourceSaveResult {
  readonly externalId: string
  readonly site: string
  readonly username: string
  readonly kind: PasswordSourceKind
  readonly fields?: ReadonlyArray<string>
  readonly vault?: string
}

export interface RuntimePasswordSourceServiceApi {
  readonly status: (
    input: RuntimePasswordSourceStatusInput,
  ) => Promise<RuntimePasswordSourceStatusResult>
  readonly list: (
    input: RuntimePasswordSourceListInput,
  ) => Promise<RuntimePasswordSourceListResult>
  readonly open: (
    input: RuntimePasswordSourceOpenInput,
  ) => Promise<RuntimePasswordSourceOpenResult>
  readonly save?: (
    input: RuntimePasswordSourceSaveInput,
  ) => Promise<RuntimePasswordSourceSaveResult>
}

export class RuntimePasswordSourceService extends EffectContext.Service<
  RuntimePasswordSourceService,
  RuntimePasswordSourceServiceApi
>()("@outer/RuntimePasswordSourceService") {}
