import { Effect, Schema } from "effect"
import { CREDENTIAL_TEXT_SPAN } from "@outer/utils/credential-text"
import {
  driverError,
  InvariantNameSchema,
  type InvariantName,
} from "#environment-driver/contracts"
import type {
  Conversation,
  ScriptedModelServer,
} from "#environment-driver/model-server"

export const DEFAULT_INVARIANTS: ReadonlyArray<InvariantName> = [
  "no-leaked-secrets",
  "no-open-streams",
]

const CREDENTIAL_PATTERN = new RegExp(CREDENTIAL_TEXT_SPAN)
const MIN_SECRET_LENGTH = 8

export type GatewayHealthSnapshot = {
  readonly name: string
  readonly running: boolean
  readonly stopped: boolean
  readonly exitCode: number | null
  readonly signalCode: string | null
}

type InvariantCheckResult = {
  readonly name: InvariantName
  readonly ok: boolean
  readonly violations: ReadonlyArray<string>
}

export type InvariantReport = {
  readonly ok: boolean
  readonly checks: ReadonlyArray<InvariantCheckResult>
  readonly violations: ReadonlyArray<{
    readonly invariant: InvariantName
    readonly identity: string
    readonly message: string
  }>
}

function conversationTextSpans(conversation: Conversation) {
  const spans: Array<{ readonly location: string; readonly text: string }> = []
  if (conversation.system !== undefined && conversation.system.length > 0)
    spans.push({ location: "system", text: conversation.system })
  conversation.messages.forEach((message, messageIndex) => {
    message.parts.forEach((part, partIndex) => {
      if (part.kind === "text" || part.kind === "tool_result")
        spans.push({
          location: `messages[${messageIndex}].parts[${partIndex}](${part.kind})`,
          text: part.text,
        })
    })
  })
  return spans
}

function uniqueChecks(checks: ReadonlyArray<InvariantName>) {
  const seen = new Set<InvariantName>()
  const ordered: Array<InvariantName> = []
  for (const check of checks) {
    if (seen.has(check)) continue
    seen.add(check)
    ordered.push(check)
  }
  return ordered
}

export const ScenarioInvariantsSchema = Schema.Struct({
  checks: Schema.Array(InvariantNameSchema).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(16),
  ),
  when: Schema.optional(Schema.Literals(["each_unit", "each_step"])),
})
export type ScenarioInvariants = typeof ScenarioInvariantsSchema.Type

export function evaluateInvariants(input: {
  readonly checks?: ReadonlyArray<InvariantName>
  readonly failOnViolation?: boolean
  readonly model: ScriptedModelServer
  readonly nonModelSecrets: ReadonlyArray<string>
  readonly gateways: ReadonlyArray<GatewayHealthSnapshot>
}) {
  return Effect.gen(function* () {
    const selected = uniqueChecks(input.checks ?? DEFAULT_INVARIANTS)
    const needsModelRequests =
      selected.includes("no-leaked-secrets") ||
      selected.includes("no-credential-patterns-in-model")
    const needsPending =
      needsModelRequests || selected.includes("no-pending-model-requests")
    const recorded = needsModelRequests ? yield* input.model.requests : []
    const pending = needsPending ? yield* input.model.pending : []
    const openStreams = selected.includes("no-open-streams")
      ? yield* input.model.streams
      : []

    const activeSecrets = [
      ...new Set(
        input.nonModelSecrets.filter(
          (secret) => secret.length >= MIN_SECRET_LENGTH,
        ),
      ),
    ]
    const allModelConversations = [
      ...recorded.map((entry) => ({
        requestId: entry.requestId,
        conversation: entry.conversation,
      })),
      ...pending.map((entry) => ({
        requestId: entry.requestId,
        conversation: entry.conversation,
      })),
    ]

    const checks: Array<InvariantCheckResult> = []
    const violations: Array<{
      readonly invariant: InvariantName
      readonly identity: string
      readonly message: string
    }> = []

    const pushCheck = (name: InvariantName, found: ReadonlyArray<string>) => {
      checks.push({ name, ok: found.length === 0, violations: found })
      for (const message of found)
        violations.push({
          invariant: name,
          identity: `invariant:${name}`,
          message,
        })
    }

    for (const check of selected) {
      switch (check) {
        case "no-leaked-secrets": {
          const found: Array<string> = []
          for (const entry of allModelConversations) {
            for (const span of conversationTextSpans(entry.conversation)) {
              if (activeSecrets.some((secret) => span.text.includes(secret)))
                found.push(
                  `Model request ${entry.requestId} contained an environment secret in ${span.location}.`,
                )
            }
          }
          pushCheck(check, found)
          break
        }
        case "no-credential-patterns-in-model": {
          const found: Array<string> = []
          for (const entry of allModelConversations) {
            for (const span of conversationTextSpans(entry.conversation)) {
              if (CREDENTIAL_PATTERN.test(span.text))
                found.push(
                  `Model request ${entry.requestId} contained credential-shaped text in ${span.location}.`,
                )
            }
          }
          pushCheck(check, found)
          break
        }
        case "no-open-streams": {
          const dangling = openStreams.filter((stream) => !stream.closed)
          const found = dangling.map(
            (stream) =>
              `Model stream ${stream.requestId} (${stream.api}) is still open with ${stream.remainingEvents} event(s) unsent.`,
          )
          pushCheck(check, found)
          break
        }
        case "no-pending-model-requests": {
          const found = pending.map(
            (entry) =>
              `Model request ${entry.requestId} is still held pending.`,
          )
          pushCheck(check, found)
          break
        }
        case "gateways-alive": {
          const found = input.gateways
            .filter((gateway) => !gateway.stopped && !gateway.running)
            .map(
              (gateway) =>
                `Gateway ${gateway.name} exited unexpectedly (code=${gateway.exitCode ?? "null"}, signal=${gateway.signalCode ?? "null"}).`,
            )
          pushCheck(check, found)
          break
        }
      }
    }

    const report: InvariantReport = {
      ok: violations.length === 0,
      checks,
      violations,
    }
    if (input.failOnViolation === true && violations.length > 0) {
      const first = violations[0]!
      return yield* driverError(
        "verification_failed",
        `${first.identity}: ${first.message}`,
      )
    }
    return report
  })
}
