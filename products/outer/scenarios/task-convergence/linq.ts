import { Schema } from "effect"
import handover from "#outer-product-scenario-data/paired-gateways/linq-text-during-a-hand-over-reaches-the-conversation-once" with { type: "json" }

const taskId = { $binding: "hl-greeting", pointer: "/0/taskId" }
const before = "Linq text before the receiver restarts."
const after = "Linq text after the receiver restarts."

function send(text: string, id: string): Schema.Json {
  return {
    id,
    operation: "env.linq",
    input: { text: { from: "+15550003333", body: text } },
    retain: "/messageId",
    assert: [
      { pointer: "/messageId", expect: { present: true } },
      { pointer: "/deliveries/*/delivered", expect: { contains: true } },
    ],
  }
}

function answer(text: string, name: string): Schema.Json[] {
  return [
    {
      id: name,
      operation: "wait",
      input: {
        kind: "model",
        taskId,
        match: { messageIncludes: [text] },
        timeoutMs: 120000,
      },
      retain: "/0/requestId",
      assert: [{ pointer: "", expect: { length: 1 } }],
    },
    {
      id: name + "-answered",
      operation: "model.respond",
      input: { requestId: { $binding: name }, actions: [{ say: "Received." }] },
      assert: [{ pointer: "/responded", expect: { equals: true } }],
    },
  ]
}

function exactlyOneTurn(gateway: string, receipt: string): Schema.Json {
  const messageId = {
    $concat: [{ $binding: "paired-space-id" }, ":", { $binding: receipt }],
  }
  return {
    id: receipt + "-once-" + gateway,
    gateway,
    operation: "wait",
    input: {
      kind: "api",
      query: {
        operationId: "task.get",
        input: { path: { taskId } },
        select: "/data/task/content/turns",
        filter: { pointer: "/origin/from/messageId", equals: messageId },
      },
      pointer: "/0/origin/from/messageId",
      expect: { equals: messageId },
      steadyForMs: 3000,
      timeoutMs: 60000,
      retryStatuses: [404, 409, 503],
    },
    assert: [
      { pointer: "", expect: { length: 1 } },
      { pointer: "/0/origin/from/channel", expect: { equals: "linq" } },
    ],
  }
}

export function seededLinqSteps() {
  const relay = handover.steps.findIndex((step) => step.id === "hl-relay")
  const greeting = handover.steps.find(
    (step) => step.id === "hl-greeting-answered",
  )
  if (relay < 0 || !greeting)
    throw new Error("Missing Linq relay or greeting in the handover scenario.")
  return {
    setup: Schema.decodeUnknownSync(Schema.Array(Schema.Json))(
      handover.steps.slice(0, relay + 1),
    ),
    deliver: [
      send(before, "linq-before"),
      Schema.decodeUnknownSync(Schema.Json)(greeting),
      ...answer(before, "linq-before-turn"),
    ],
    replay: [
      {
        id: "linq-redeliver",
        operation: "env.linq",
        input: {
          redeliver: {
            messageId: { $binding: "linq-before" },
            timeoutMs: 90000,
          },
        },
        assert: [
          {
            pointer: "/messageId",
            expect: { equals: { $binding: "linq-before" } },
          },
          { pointer: "/deliveries/*/delivered", expect: { contains: true } },
        ],
      },
      send(after, "linq-after"),
      ...answer(after, "linq-after-turn"),
    ] satisfies Schema.Json[],
    check: ["first", "second"].flatMap((gateway) => [
      exactlyOneTurn(gateway, "linq-before"),
      exactlyOneTurn(gateway, "linq-after"),
    ]),
  }
}
