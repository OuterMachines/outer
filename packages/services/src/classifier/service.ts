import * as EffectContext from "effect/Context"

export interface RuntimeClassifierCandidate {
  readonly id: string
  readonly context: string
}

export interface RuntimeClassifyInput {
  readonly rubric: string
  readonly subject: string
  readonly candidates: ReadonlyArray<RuntimeClassifierCandidate>
  readonly model?: string
}

export interface RuntimeClassifyScore {
  readonly id: string
  readonly score: number
  readonly urgent?: boolean
  readonly reason?: string
}

export interface RuntimeClassifyResult {
  readonly scores: ReadonlyArray<RuntimeClassifyScore>
  readonly model: string
  readonly backend: string
}

export interface RuntimeClassifierServiceApi {
  readonly score: (
    input: RuntimeClassifyInput,
  ) => Promise<RuntimeClassifyResult>
}

export class RuntimeClassifierService extends EffectContext.Service<
  RuntimeClassifierService,
  RuntimeClassifierServiceApi
>()("@outer/RuntimeClassifierService") {}
