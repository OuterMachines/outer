import * as EffectContext from "effect/Context"

export interface RuntimeImageReference {
  readonly path: string
  readonly mimeType: string
}

export interface RuntimeImageInput {
  readonly prompt: string
  readonly transparentBackground?: boolean
  readonly references?: ReadonlyArray<RuntimeImageReference>
  readonly model?: string
  readonly outputDirectory: string
}

export interface RuntimeImageResult {
  readonly path: string
  readonly mimeType: string
  readonly model: string
  readonly backend: string
  readonly revisedPrompt?: string
}

export interface RuntimeImageServiceApi {
  readonly makeImage: (input: RuntimeImageInput) => Promise<RuntimeImageResult>
}

export class RuntimeImageService extends EffectContext.Service<
  RuntimeImageService,
  RuntimeImageServiceApi
>()("@outer/RuntimeImageService") {}
