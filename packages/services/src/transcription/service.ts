import * as EffectContext from "effect/Context"

export interface RuntimeTranscriptionInput {
  readonly path: string
  readonly filename?: string
  readonly mimeType?: string
  readonly model?: string
  readonly words?: ReadonlyArray<string>
}

export interface RuntimeTranscriptionResult {
  readonly text: string
  readonly model: string
  readonly backend: string
  readonly language?: string
  readonly durationSeconds: number
}

export interface RuntimeTranscriptionServiceApi {
  readonly transcribeFile: (
    input: RuntimeTranscriptionInput,
  ) => Promise<RuntimeTranscriptionResult>
}

export class RuntimeTranscriptionService extends EffectContext.Service<
  RuntimeTranscriptionService,
  RuntimeTranscriptionServiceApi
>()("@outer/RuntimeTranscriptionService") {}
