import { Schema } from "effect"

import { Protocol } from "../protocol/index.js"

/** Mirrors `RuntimeTranscriptionInput` (`./service.js`). */
export const RuntimeTranscriptionInputSchema = Schema.Struct({
  path: Schema.String,
  filename: Schema.optional(Schema.String),
  mimeType: Schema.optional(Schema.String),
  model: Schema.optional(Schema.String),
  words: Schema.optional(Schema.Array(Schema.String)),
})

/** Mirrors `RuntimeTranscriptionResult` (`./service.js`). */
export const RuntimeTranscriptionResultSchema = Schema.Struct({
  text: Schema.String,
  model: Schema.String,
  backend: Schema.String,
  language: Schema.optional(Schema.String),
  durationSeconds: Schema.Number,
})

/**
 * The transcription capability protocol (`RuntimeTranscriptionService`).
 */
export const TranscriptionProtocol = Protocol.make({
  id: "outer.transcription",
  version: "1.0.0",
  summary: "Transcribes audio files to text.",
  operations: {
    transcribeFile: {
      summary: "Transcribe one audio file.",
      request: RuntimeTranscriptionInputSchema,
      response: RuntimeTranscriptionResultSchema,
    },
  },
  authority: [
    // `transcribeFile` reads the audio file named by the request's `path`.
    {
      kind: "fs",
      access: "read",
      path: { kind: "parameter", parameter: "audioFilePath" },
    },
    // Transcription spends model capacity (local or provider-hosted).
    { kind: "model_spend" },
  ],
})

export {
  RuntimeTranscriptionService,
  type RuntimeTranscriptionServiceApi,
} from "./service.js"
