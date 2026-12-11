import { Database } from "bun:sqlite"
import { existsSync, readdirSync, statSync } from "node:fs"
import * as nodePath from "node:path"
import { Effect, Schema } from "effect"
import { CREDENTIAL_TEXT_SPAN } from "@outer/utils/credential-text"
import {
  driverError,
  InvariantNameSchema,
  type InvariantName,
  type KnownBug,
  type MaskMode,
} from "#environment-driver/contracts"
import { makeMaskTracker, type MaskReport } from "#environment-driver/masks"
import type {
  Conversation,
  ScriptedModelServer,
} from "#environment-driver/model-server"

export const DEFAULT_INVARIANTS: ReadonlyArray<InvariantName> = [
  "no-leaked-secrets",
  "no-open-streams",
]

export const STRUCTURAL_INVARIANTS: ReadonlyArray<InvariantName> = [
  "no-leaked-secrets",
  "no-credential-patterns-in-model",
  "no-open-streams",
  "gateways-alive",
  "no-unhandled-gateway-errors",
  "no-dangling-staging-files",
  "no-stuck-active-tasks",
  "journal-sqlite-parity",
]

const CREDENTIAL_PATTERN = new RegExp(CREDENTIAL_TEXT_SPAN)
const MIN_SECRET_LENGTH = 8
const UNHANDLED_LOG_PATTERNS: ReadonlyArray<{
  readonly label: string
  readonly pattern: RegExp
}> = [
  { label: "UnhandledPromiseRejection", pattern: /UnhandledPromiseRejection/u },
  {
    label: "UncaughtException",
    pattern: /UncaughtException|uncaughtException/u,
  },
  {
    label: "SQLITE_CORRUPT",
    pattern: /SQLITE_CORRUPT|database disk image is malformed/u,
  },
  { label: "SQLITE_IOERR", pattern: /SQLITE_IOERR/u },
  { label: "FatalPanic", pattern: /\bpanic\(|\bSegmentation fault\b/u },
]
const STAGING_FILE_PATTERN = /\.tmp(?:-[^/]+)?$|\.staging(?:\.[^/]+)?$/u
const STAGING_SCAN_DIRS = ["data", "tmp"] as const
const STAGING_SCAN_LIMIT = 4_096

export type GatewayHealthSnapshot = {
  readonly name: string
  readonly running: boolean
  readonly stopped: boolean
  readonly exitCode: number | null
  readonly signalCode: string | null
  readonly root?: string | undefined
  readonly recentLogs?: string | undefined
}

type InvariantCheckResult = {
  readonly name: InvariantName
  readonly ok: boolean
  readonly violations: ReadonlyArray<string>
}

export type InvariantViolation = {
  readonly invariant: InvariantName
  readonly identity: string
  readonly message: string
  readonly maskedBy?: string | undefined
}

export type InvariantReport = {
  readonly ok: boolean
  readonly checks: ReadonlyArray<InvariantCheckResult>
  readonly violations: ReadonlyArray<InvariantViolation>
  readonly maskedViolations: ReadonlyArray<InvariantViolation>
  readonly masks?: MaskReport | undefined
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
  const seen = new Set<string>()
  const ordered: Array<InvariantName> = []
  for (const check of checks) {
    if (seen.has(check)) continue
    seen.add(check)
    ordered.push(check)
  }
  return ordered
}

function findDanglingStagingFiles(root: string): ReadonlyArray<string> {
  const found: Array<string> = []
  let visited = 0
  const stack: Array<string> = []
  for (const folder of STAGING_SCAN_DIRS) {
    const candidate = nodePath.join(root, folder)
    if (existsSync(candidate)) stack.push(candidate)
  }
  while (stack.length > 0 && visited < STAGING_SCAN_LIMIT) {
    const dir = stack.pop()!
    let entries: ReadonlyArray<string>
    try {
      entries = readdirSync(dir)
    } catch {
      continue
    }
    for (const entry of entries) {
      visited += 1
      if (visited >= STAGING_SCAN_LIMIT) break
      const fullPath = nodePath.join(dir, entry)
      let info
      try {
        info = statSync(fullPath)
      } catch {
        continue
      }
      if (info.isDirectory()) {
        stack.push(fullPath)
        continue
      }
      if (info.isFile() && STAGING_FILE_PATTERN.test(entry)) {
        found.push(nodePath.relative(root, fullPath))
      }
    }
  }
  return found
}

function openGatewaySqliteReadOnly(root: string): Database | null {
  const sqlitePath = nodePath.join(root, "gateway.sqlite")
  if (!existsSync(sqlitePath)) return null
  try {
    return new Database(sqlitePath, { readonly: true })
  } catch {
    return null
  }
}

function sqliteHasTable(db: Database, name: string): boolean {
  const row = db
    .query<{ readonly name: string }, [string]>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?",
    )
    .get(name)
  return row !== null
}

function checkStuckActiveTasks(
  gateway: GatewayHealthSnapshot,
): ReadonlyArray<string> {
  if (gateway.root === undefined) return []
  const db = openGatewaySqliteReadOnly(gateway.root)
  if (db === null) return []
  try {
    if (
      !sqliteHasTable(db, "outer_tasks") ||
      !sqliteHasTable(db, "outer_execution_attempts")
    )
      return []
    const violations: Array<string> = []
    const terminalWithLiveAttempt = db
      .query<{ readonly task_id: string; readonly attempt_id: string }, []>(
        `SELECT a.task_id, a.attempt_id
         FROM outer_execution_attempts a
         INNER JOIN outer_tasks t ON t.task_id = a.task_id
         WHERE a.outcome IS NULL AND t.settlement_json IS NOT NULL
         LIMIT 10`,
      )
      .all()
    for (const row of terminalWithLiveAttempt) {
      violations.push(
        `Gateway ${gateway.name} has terminal Task ${row.task_id} with live attempt ${row.attempt_id} (outcome IS NULL).`,
      )
    }
    const runningWithoutAttempt = db
      .query<{ readonly task_id: string }, []>(
        `SELECT t.task_id
         FROM outer_tasks t
         WHERE t.status = 'running'
           AND NOT EXISTS (
             SELECT 1 FROM outer_execution_attempts a
             WHERE a.task_id = t.task_id AND a.outcome IS NULL
           )
         LIMIT 10`,
      )
      .all()
    for (const row of runningWithoutAttempt) {
      violations.push(
        `Gateway ${gateway.name} marks Task ${row.task_id} as status='running' with no live execution attempt.`,
      )
    }
    return violations
  } catch (error) {
    return [
      `Gateway ${gateway.name} failed no-stuck-active-tasks SQLite inspection: ${String(error)}`,
    ]
  } finally {
    db.close()
  }
}

function checkJournalSqliteParity(
  gateway: GatewayHealthSnapshot,
): ReadonlyArray<string> {
  if (gateway.root === undefined) return []
  const db = openGatewaySqliteReadOnly(gateway.root)
  if (db === null) return []
  try {
    const violations: Array<string> = []
    const integrity = db
      .query<{ readonly quick_check: string }, []>("PRAGMA quick_check(1)")
      .get()
    if (integrity !== null && integrity.quick_check !== "ok") {
      violations.push(
        `Gateway ${gateway.name} SQLite PRAGMA quick_check reported: ${integrity.quick_check}`,
      )
    }
    if (
      sqliteHasTable(db, "outer_tasks") &&
      sqliteHasTable(db, "outer_execution_attempts")
    ) {
      const orphanedAttempts = db
        .query<{ readonly attempt_id: string; readonly task_id: string }, []>(
          `SELECT a.attempt_id, a.task_id
           FROM outer_execution_attempts a
           LEFT JOIN outer_tasks t ON t.task_id = a.task_id
           WHERE t.task_id IS NULL
           LIMIT 10`,
        )
        .all()
      for (const row of orphanedAttempts) {
        violations.push(
          `Gateway ${gateway.name} has orphaned execution attempt ${row.attempt_id} referencing missing Task ${row.task_id}.`,
        )
      }
    }
    if (
      sqliteHasTable(db, "outer_tasks") &&
      sqliteHasTable(db, "outer_records")
    ) {
      const tasksMissingJournal = db
        .query<{ readonly task_id: string }, []>(
          `SELECT t.task_id
           FROM outer_tasks t
           WHERE NOT EXISTS (
             SELECT 1 FROM outer_records r
             WHERE r.record_ref = t.task_id
           )
           LIMIT 10`,
        )
        .all()
      for (const row of tasksMissingJournal) {
        violations.push(
          `Gateway ${gateway.name} has Task row ${row.task_id} with no corresponding record in outer_records.`,
        )
      }
    }
    return violations
  } catch (error) {
    return [
      `Gateway ${gateway.name} failed journal-sqlite-parity SQLite inspection: ${String(error)}`,
    ]
  } finally {
    db.close()
  }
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
  readonly knownBugs?: ReadonlyArray<KnownBug>
  readonly masks?: MaskMode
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

    const tracker =
      input.knownBugs !== undefined && input.knownBugs.length > 0
        ? makeMaskTracker({
            knownBugs: input.knownBugs,
            mode: input.masks ?? "mask",
          })
        : undefined

    const checks: Array<InvariantCheckResult> = []
    const violations: Array<InvariantViolation> = []
    const maskedViolations: Array<InvariantViolation> = []

    const pushCheck = (name: InvariantName, found: ReadonlyArray<string>) => {
      const unmaskedMessages: Array<string> = []
      for (const message of found) {
        const identity = `invariant:${name}`
        const maskDecision = tracker?.evaluate({
          invariant: name,
          errorCode: "verification_failed",
          message: `${identity}: ${message}`,
        })
        if (maskDecision?.masked === true) {
          maskedViolations.push({
            invariant: name,
            identity,
            message,
            maskedBy: maskDecision.bugId,
          })
        } else {
          unmaskedMessages.push(message)
          violations.push({
            invariant: name,
            identity,
            message,
            ...(maskDecision?.bugId ? { maskedBy: maskDecision.bugId } : {}),
          })
        }
      }
      checks.push({
        name,
        ok: unmaskedMessages.length === 0,
        violations: unmaskedMessages,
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
        case "no-unhandled-gateway-errors": {
          const found: Array<string> = []
          for (const gateway of input.gateways) {
            const logs = gateway.recentLogs ?? ""
            if (logs.length === 0) continue
            for (const { label, pattern } of UNHANDLED_LOG_PATTERNS) {
              if (pattern.test(logs)) {
                found.push(`Gateway ${gateway.name} logged ${label}.`)
              }
            }
          }
          pushCheck(check, found)
          break
        }
        case "no-dangling-staging-files": {
          const found: Array<string> = []
          for (const gateway of input.gateways) {
            if (gateway.root === undefined) continue
            for (const relativePath of findDanglingStagingFiles(gateway.root)) {
              found.push(
                `Gateway ${gateway.name} left dangling staging file ${relativePath}.`,
              )
            }
          }
          pushCheck(check, found)
          break
        }
        case "no-stuck-active-tasks": {
          const found: Array<string> = []
          for (const gateway of input.gateways) {
            found.push(...checkStuckActiveTasks(gateway))
          }
          pushCheck(check, found)
          break
        }
        case "journal-sqlite-parity": {
          const found: Array<string> = []
          for (const gateway of input.gateways) {
            found.push(...checkJournalSqliteParity(gateway))
          }
          pushCheck(check, found)
          break
        }
      }
    }

    const report: InvariantReport = {
      ok: violations.length === 0,
      checks,
      violations,
      maskedViolations,
      ...(tracker === undefined ? {} : { masks: tracker.summary() }),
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
