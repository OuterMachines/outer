import type {
  ScriptedModelArrival,
  ScriptedModelServer,
} from "#environment-driver/model-server"
import { Effect, type Schema } from "effect"
import { MAX_RESULT_BYTES } from "#environment-driver/contracts"
import { asJson } from "#environment-driver/json"
import { withoutBody } from "#environment-driver/model-requests"
import { redactObservation } from "#environment-driver/observations"

const ANSWER_MARGIN_BYTES = 65_536
const LISTED_WITHOUT_BODY_BYTES = 1_024

const bytesOf = (value: Schema.Json) =>
  new TextEncoder().encode(JSON.stringify(value)).byteLength

function listedWithoutBody(
  arrival: ScriptedModelArrival,
  body: "evicted" | "too_large_to_list",
) {
  return asJson({
    api: arrival.api,
    method: arrival.method,
    path: arrival.path,
    requestId: arrival.requestId,
    receivedAt: arrival.receivedAt,
    gateway: arrival.gateway,
    taskId: arrival.taskId,
    model: arrival.model,
    stream: arrival.stream,
    status: arrival.status,
    conversation: { messages: [], tools: [] },
    toolNames: [],
    deferredToolNames: [],
    reply: [],
    body,
  })
}

export function listModelRequests(
  model: Pick<ScriptedModelServer, "requests" | "arrivals">,
  secrets: ReadonlyArray<string>,
) {
  return Effect.gen(function* () {
    const answered = yield* model.requests
    const evicted = yield* Effect.forEach(
      withoutBody({ arrivals: yield* model.arrivals, answered }),
      (arrival) => listedWithoutBody(arrival, "evicted"),
    )
    const listed: Array<Schema.Json> = []
    let bytes =
      ANSWER_MARGIN_BYTES +
      bytesOf(evicted) +
      answered.length * LISTED_WITHOUT_BODY_BYTES
    for (const request of answered.toReversed()) {
      const whole = redactObservation(
        yield* asJson({ ...request, body: "listed" }),
        secrets,
        Number.POSITIVE_INFINITY,
      )
      bytes += bytesOf(whole)
      listed.push(
        bytes <= MAX_RESULT_BYTES
          ? whole
          : yield* listedWithoutBody(request, "too_large_to_list"),
      )
    }
    return [...evicted, ...listed.toReversed()]
  })
}
