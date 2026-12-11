import {
  type McpClassifyResult,
  type McpClassifyScore,
  McpClassifyRequestSchema,
} from "@outer/gate/contracts/classifier"
import type { RuntimeClassifyInput } from "@outer/services/classifier"
import type { RunnerHostMcpRequestResult } from "@outer/services/sandbox"
import { Effect, Schema } from "effect"
import {
  LOCAL_LEXICAL_CLASSIFIER_ID,
  classifierStateOf,
  listClassifierServices,
  resolveSelectedClassifierService,
  spaceAgentClassifier,
} from "#outer/apps/services/classifier-selection"
import { listActiveGatewayPluginRuntimeSourcesForUser } from "#outer/plugins/plugin-sources"
import {
  metadataString,
  providerCapabilities,
} from "#outer/plugins/runtime-source-schema"
import { artifactClassifierRuntime } from "#outer/runtime/services/plugin-runtime/artifact-service-proxies"
import { messageFromUnknown } from "#outer/shared/message-from-unknown"

const STOP_WORDS = new Set([
  "the",
  "and",
  "for",
  "with",
  "that",
  "this",
  "from",
  "are",
  "was",
  "were",
  "have",
  "has",
  "had",
  "not",
  "but",
  "you",
  "your",
  "its",
  "into",
  "out",
  "all",
  "can",
  "will",
  "just",
  "about",
  "when",
  "what",
  "where",
  "which",
  "their",
  "them",
  "then",
  "than",
  "also",
  "only",
  "some",
  "more",
  "file",
  "files",
  "task",
])

const URGENT_PATTERN =
  /\b(?:urgent|blocking|blocker|contradict(?:s|ion)?|broken|breaks|regression|revert|stop|do not merge|don't merge|conflict)\b/iu

const PATH_PATTERN = /(?:[a-zA-Z0-9_.-]+\/)+[a-zA-Z0-9_.-]+/gu

function tokenize(text: string): ReadonlyArray<string> {
  return (text.toLowerCase().match(/[a-z0-9_.-]{2,}/gu) ?? []).filter(
    (token) => !STOP_WORDS.has(token),
  )
}

function extractPaths(text: string): ReadonlySet<string> {
  return new Set(
    (text.match(PATH_PATTERN) ?? []).map((found) => found.toLowerCase()),
  )
}

export function scoreCandidatesLexically(
  input: RuntimeClassifyInput,
): ReadonlyArray<McpClassifyScore> {
  const subjectTokens = tokenize(input.subject)
  const subjectPaths = extractPaths(input.subject)
  const subjectCounts = new Map<string, number>()
  for (const token of subjectTokens)
    subjectCounts.set(token, (subjectCounts.get(token) ?? 0) + 1)
  const candidateTokenSets = input.candidates.map((candidate) => ({
    candidate,
    tokens: new Set(tokenize(candidate.context)),
    paths: extractPaths(candidate.context),
  }))
  const docFreq = new Map<string, number>()
  for (const entry of candidateTokenSets)
    for (const token of entry.tokens)
      docFreq.set(token, (docFreq.get(token) ?? 0) + 1)
  const totalDocs = Math.max(1, candidateTokenSets.length)
  const subjectUrgent = URGENT_PATTERN.test(input.subject)
  return candidateTokenSets.map(({ candidate, tokens, paths }) => {
    let matchedWeight = 0
    let totalWeight = 0
    for (const [token, count] of subjectCounts) {
      const df = docFreq.get(token) ?? 0
      const idf = Math.log(1 + (totalDocs + 1) / (df + 1))
      const weight = (1 + Math.log(count)) * idf
      totalWeight += weight
      if (tokens.has(token)) matchedWeight += weight
    }
    const lexical = totalWeight === 0 ? 0 : matchedWeight / totalWeight
    let pathOverlap = 0
    if (subjectPaths.size > 0 && paths.size > 0) {
      let shared = 0
      for (const path of subjectPaths)
        if (
          paths.has(path) ||
          [...paths].some(
            (other) => other.endsWith(`/${path}`) || path.endsWith(`/${other}`),
          )
        )
          shared += 1
      pathOverlap = shared / Math.min(subjectPaths.size, paths.size)
    }
    const combined = Math.min(
      1,
      Math.max(0, lexical * 0.75 + pathOverlap * 0.65),
    )
    const rounded = Math.round(combined * 1000) / 1000
    const urgent = subjectUrgent && (pathOverlap > 0 || rounded >= 0.65)
    const reason =
      pathOverlap > 0
        ? "Overlaps with active files and topic terms."
        : rounded >= 0.4
          ? "Matches active task terms."
          : "Low overlap with current task."
    return {
      id: candidate.id,
      score: rounded,
      ...(urgent ? { urgent: true } : {}),
      reason,
    }
  })
}

function runtimeFor(input: {
  readonly personId: string
  readonly spaceId: string
  readonly classifierServiceId: string
}) {
  return Effect.gen(function* () {
    const source = (yield* listActiveGatewayPluginRuntimeSourcesForUser(
      input.personId,
    )).find((candidate) =>
      providerCapabilities(candidate.providers, "classifier_service").some(
        (provide) =>
          metadataString(provide.classifierServiceId) ===
          input.classifierServiceId,
      ),
    )
    if (source === undefined)
      return yield* Effect.fail(
        new Error(
          `Classifier service "${input.classifierServiceId}" is not installed here.`,
        ),
      )
    return yield* artifactClassifierRuntime({ ...input, source })
  })
}

export function answerClassifyRequest(input: {
  readonly personId: string
  readonly spaceId: string
  readonly callId?: string | undefined
  readonly authorizedHandleId?: string | undefined
  readonly params: unknown
}) {
  return Effect.gen(function* () {
    const request = yield* Schema.decodeUnknownEffect(McpClassifyRequestSchema)(
      input.params,
      { onExcessProperty: "error" },
    ).pipe(
      Effect.mapError(
        () =>
          new Error(
            "A classify request names its callId or handleId, rubric, subject, candidates, and optional service or model override.",
          ),
      ),
    )
    if (input.callId !== undefined && request.callId !== input.callId)
      return yield* Effect.fail(
        new Error("A classify request answers only its own call."),
      )
    if (
      input.authorizedHandleId !== undefined &&
      request.handleId !== input.authorizedHandleId
    )
      return yield* Effect.fail(
        new Error("A classify request answers only its own handle."),
      )
    const agent = yield* spaceAgentClassifier({
      personId: input.personId,
      spaceId: input.spaceId,
    })
    const serviceChanged =
      request.service !== undefined &&
      request.service !== (agent.classifier?.service ?? undefined)
    const effective =
      request.service !== undefined || request.model !== undefined
        ? {
            service:
              request.service !== undefined
                ? request.service
                : agent.classifier?.service,
            model:
              request.model ??
              (serviceChanged ? undefined : agent.classifier?.model),
          }
        : agent.classifier
    const state = classifierStateOf(effective)
    if (state.selectionMode === "none")
      return yield* Effect.fail(
        new Error(
          "Classification is disabled for this Space or plugin setting.",
        ),
      )
    if (request.candidates.length === 0) {
      const empty: McpClassifyResult = {
        scores: [],
        model: effective?.model ?? "lexical-v1",
        classifierServiceId: state.service ?? LOCAL_LEXICAL_CLASSIFIER_ID,
      }
      return { ok: true, result: empty } satisfies RunnerHostMcpRequestResult
    }
    if (state.service === LOCAL_LEXICAL_CLASSIFIER_ID) {
      const localResult: McpClassifyResult = {
        scores: scoreCandidatesLexically({
          rubric: request.rubric,
          subject: request.subject,
          candidates: request.candidates,
        }),
        model: "lexical-v1",
        classifierServiceId: LOCAL_LEXICAL_CLASSIFIER_ID,
      }
      return {
        ok: true,
        result: localResult,
      } satisfies RunnerHostMcpRequestResult
    }
    const availableServices = yield* listClassifierServices({
      personId: input.personId,
    })
    const service = resolveSelectedClassifierService({
      state,
      services: availableServices,
    })
    if (service === null) {
      const localResult: McpClassifyResult = {
        scores: scoreCandidatesLexically({
          rubric: request.rubric,
          subject: request.subject,
          candidates: request.candidates,
        }),
        model: "lexical-v1",
        classifierServiceId: LOCAL_LEXICAL_CLASSIFIER_ID,
      }
      return {
        ok: true,
        result: localResult,
      } satisfies RunnerHostMcpRequestResult
    }
    const runtime = yield* runtimeFor({
      personId: input.personId,
      spaceId: input.spaceId,
      classifierServiceId: service.classifierServiceId,
    })
    const scoring: RuntimeClassifyInput = {
      rubric: request.rubric,
      subject: request.subject,
      candidates: request.candidates,
      ...(effective?.model === undefined ? {} : { model: effective.model }),
    }
    const scored = yield* Effect.tryPromise({
      try: () => runtime.score(scoring),
      catch: (cause) => new Error(messageFromUnknown(cause)),
    })
    const sanitizedScores: ReadonlyArray<McpClassifyScore> = scored.scores.map(
      (entry) => ({
        ...entry,
        score: Number.isFinite(entry.score)
          ? Math.min(1, Math.max(0, entry.score))
          : 0,
      }),
    )
    const answer: McpClassifyResult = {
      scores: sanitizedScores,
      model: scored.model,
      classifierServiceId: service.classifierServiceId,
    }
    return { ok: true, result: answer } satisfies RunnerHostMcpRequestResult
  }).pipe(
    Effect.catch((cause) =>
      Effect.succeed<RunnerHostMcpRequestResult>({
        ok: false,
        code: "classifier_refused",
        message: messageFromUnknown(cause),
      }),
    ),
  )
}
