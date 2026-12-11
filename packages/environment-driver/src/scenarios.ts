import { Clock, Effect, Schema, type Types } from "effect"
import {
  AssertionSchema,
  captureValue,
  CaptureSchema,
  describeObserved,
  meetsExpectation,
} from "#environment-driver/assertions"
import {
  DeadlineSchema,
  DriverError,
  DriverErrorCodeSchema,
  driverError,
  KnownBugSchema,
  MaskModeSchema,
  OperationSchemas,
  PointerSchema,
  RefusalSchema,
  StartSchema,
  type DriverCommand,
} from "#environment-driver/contracts"
import {
  DEFAULT_INVARIANTS,
  ScenarioInvariantsSchema,
} from "#environment-driver/invariants"
import { makeMaskTracker, type MaskReport } from "#environment-driver/masks"
import { selectJson } from "#environment-driver/selection"

const MaskedViolationsPayloadSchema = Schema.Struct({
  maskedViolations: Schema.optional(
    Schema.Array(
      Schema.Struct({
        invariant: Schema.String,
        message: Schema.String,
      }),
    ),
  ),
})

const Name = Schema.NonEmptyString.check(Schema.isMaxLength(100))
export const SingleStepSchema = Schema.Struct({
  id: Name,
  operation: Schema.NonEmptyString,
  gateway: Schema.optional(Name),
  person: Schema.optional(Name),
  app: Schema.optional(Name),
  input: Schema.Json,
  expectError: Schema.optional(DriverErrorCodeSchema),
  acceptError: Schema.optional(DriverErrorCodeSchema),
  expectRefusal: Schema.optional(
    Schema.NonEmptyString.check(Schema.isMaxLength(128)),
  ),
  assert: Schema.Array(AssertionSchema).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(16),
  ),
  retain: Schema.optional(PointerSchema),
  capture: Schema.optional(
    Schema.Array(CaptureSchema).check(Schema.isMaxLength(8)),
  ),
})
export type SingleStep = typeof SingleStepSchema.Type
const ParallelStepSchema = Schema.Struct({
  id: Name,
  parallel: Schema.Array(SingleStepSchema).check(
    Schema.isMinLength(2),
    Schema.isMaxLength(16),
  ),
  assert: Schema.optional(
    Schema.Array(AssertionSchema).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(16),
    ),
  ),
  retain: Schema.optional(PointerSchema),
  capture: Schema.optional(
    Schema.Array(CaptureSchema).check(Schema.isMaxLength(8)),
  ),
})
const StepSchema = Schema.Union([SingleStepSchema, ParallelStepSchema])
const ScenarioSchema = Schema.Struct({
  id: Name,
  lane: Schema.Literals(["L1", "L2"]),
  budgetMs: DeadlineSchema,
  prerequisites: Schema.Array(Schema.NonEmptyString).check(
    Schema.isMaxLength(32),
  ),
  artifacts: Schema.Record(Schema.String, Schema.Json),
  requires: Schema.optional(Schema.Array(Name).check(Schema.isMaxLength(32))),
  invariants: Schema.optional(ScenarioInvariantsSchema),
  knownBugs: Schema.optional(
    Schema.Array(KnownBugSchema).check(Schema.isMaxLength(64)),
  ),
  steps: Schema.Array(StepSchema).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(128),
  ),
})
export const ScenarioRunSchema = Schema.Struct({
  environment: Schema.optional(StartSchema),
  stop: Schema.optional(Schema.Boolean),
  report: Schema.optional(Schema.NonEmptyString),
  bindings: Schema.optional(Schema.Record(Schema.String, Schema.Json)),
  invariants: Schema.optional(ScenarioInvariantsSchema),
  knownBugs: Schema.optional(
    Schema.Array(KnownBugSchema).check(Schema.isMaxLength(64)),
  ),
  masks: Schema.optional(MaskModeSchema),
  select: Schema.optional(
    Schema.Array(Name).check(Schema.isMinLength(1), Schema.isMaxLength(32)),
  ),
  continueOnFailure: Schema.optional(Schema.Boolean),
  scenarios: Schema.Array(ScenarioSchema).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(32),
  ),
})

const BindingSchema = Schema.Struct({
  $binding: Name,
  pointer: Schema.optional(PointerSchema),
  encode: Schema.optional(Schema.Literal("uri")),
})
const ConcatSchema = Schema.Struct({
  $concat: Schema.Array(Schema.Json).check(Schema.isMaxLength(32)),
})
const SecondsFromNowSchema = Schema.Struct({
  $secondsFromNow: Schema.Int.check(
    Schema.isBetween({ minimum: -86_400, maximum: 366 * 86_400 }),
  ),
})
export function resolveScenarioInput(
  value: Schema.Json,
  bindings: ReadonlyMap<string, Schema.Json>,
  depth = 0,
): Effect.Effect<Schema.Json, ReturnType<typeof driverError>> {
  return Effect.gen(function* () {
    if (depth > 24)
      return yield* driverError(
        "limit_exceeded",
        "Scenario input nesting exceeds its limit.",
      )
    if (Schema.is(BindingSchema)(value)) {
      const selected = bindings.get(value.$binding)
      if (selected === undefined)
        return yield* driverError(
          "invalid_input",
          `Scenario binding ${value.$binding} is unavailable.`,
        )
      const found = yield* selectJson(selected, value.pointer ?? "")
      if (found === null)
        return yield* driverError(
          "invalid_input",
          `Scenario binding ${value.$binding} has no value at the selected pointer.`,
        )
      if (value.encode === undefined) return found
      if (typeof found !== "string")
        return yield* driverError(
          "invalid_input",
          "URI encoding requires a string binding.",
        )
      return encodeURIComponent(found)
    }
    if (Schema.is(SecondsFromNowSchema)(value))
      return new Date(
        (yield* Clock.currentTimeMillis) + value.$secondsFromNow * 1_000,
      ).toISOString()
    if (Schema.is(ConcatSchema)(value)) {
      const parts = yield* Effect.forEach(value.$concat, (part) =>
        resolveScenarioInput(part, bindings, depth + 1),
      )
      if (!parts.every((part) => typeof part === "string"))
        return yield* driverError(
          "invalid_input",
          "Concatenated scenario values must all be strings.",
        )
      return parts.join("")
    }
    if (Array.isArray(value))
      return yield* Effect.forEach(value, (part) =>
        resolveScenarioInput(part, bindings, depth + 1),
      )
    if (value !== null && typeof value === "object")
      return Object.fromEntries(
        yield* Effect.forEach(Object.entries(value), ([key, part]) =>
          resolveScenarioInput(part, bindings, depth + 1).pipe(
            Effect.map((resolved) => [key, resolved]),
          ),
        ),
      )
    return value
  })
}

type Failure = {
  readonly code: string
  readonly message: string
  readonly refusal: typeof RefusalSchema.Type | null
}
type StepReport = {
  readonly id: string
  readonly operation: string
  readonly status: "passed" | "failed" | "not_run"
  readonly elapsedMs: number
  readonly failure: Failure | null
  readonly parallel?: ReadonlyArray<StepReport>
}
type RunningStep = {
  readonly id: string
  readonly operation: string
  readonly startedAt: number
}
type UnitProgress = { running: RunningStep | null }
type UnitReport = {
  readonly id: string
  readonly lane: "L1" | "L2"
  readonly status: "passed" | "failed" | "masked" | "skipped" | "not_run"
  readonly elapsedMs: number
  readonly failure: (Failure & { readonly checkpoint: string }) | null
  readonly maskedBy?: string | undefined
  readonly steps: ReadonlyArray<StepReport>
}

function failureOf(error: Error): Failure {
  return {
    code: error instanceof DriverError ? error.code : "operation_failed",
    message: error.message,
    refusal:
      error instanceof DriverError && error.refusal !== undefined
        ? error.refusal
        : null,
  }
}

export function runScenarios<R>(input: {
  readonly specification: typeof ScenarioRunSchema.Type
  readonly invoke: (
    command: DriverCommand,
  ) => Effect.Effect<Schema.Json, Error, R>
}) {
  return Effect.gen(function* () {
    const selected = input.specification.select
    const units = input.specification.scenarios.filter(
      (unit) => selected === undefined || selected.includes(unit.id),
    )
    if (selected !== undefined && units.length !== new Set(selected).size)
      return yield* driverError(
        "invalid_input",
        "A selected scenario does not exist or has a duplicate name.",
      )
    const ids = new Set<string>()
    const names = new Set<string>()
    for (const unit of input.specification.scenarios) {
      if (ids.has(unit.id) || (unit.lane === "L1" && unit.budgetMs > 30_000))
        return yield* driverError(
          "invalid_input",
          "Scenario names must be unique and L1 budgets must not exceed 30 seconds.",
        )
      ids.add(unit.id)
      const validateSingleStep = (step: SingleStep) =>
        Effect.gen(function* () {
          if (
            [step.expectError, step.acceptError, step.expectRefusal].filter(
              (expected) => expected !== undefined,
            ).length > 1
          )
            return yield* driverError(
              "invalid_input",
              `Step ${step.id} may declare only one of expectError, acceptError and expectRefusal.`,
            )
          if (
            !Object.hasOwn(OperationSchemas, step.operation) ||
            step.operation === "env.stop" ||
            step.operation === "scenario.checkpoint"
          )
            return yield* driverError(
              "invalid_input",
              "Scenario steps and captures require unique binding names and public operations; shutdown is selected with stop.",
            )
          for (const name of [
            step.id,
            ...(step.capture ?? []).map((capture) => capture.as),
          ]) {
            if (
              names.has(name) ||
              (units.includes(unit) &&
                Object.hasOwn(input.specification.bindings ?? {}, name))
            )
              return yield* driverError(
                "invalid_input",
                "Scenario steps and captures require unique binding names and public operations; shutdown is selected with stop.",
              )
            names.add(name)
          }
          return yield* Effect.void
        })
      for (const step of unit.steps) {
        if ("parallel" in step) {
          for (const name of [
            step.id,
            ...(step.capture ?? []).map((capture) => capture.as),
          ]) {
            if (
              names.has(name) ||
              (units.includes(unit) &&
                Object.hasOwn(input.specification.bindings ?? {}, name))
            )
              return yield* driverError(
                "invalid_input",
                "Scenario steps and captures require unique binding names and public operations; shutdown is selected with stop.",
              )
            names.add(name)
          }
          for (const subStep of step.parallel)
            yield* validateSingleStep(subStep)
        } else {
          yield* validateSingleStep(step)
        }
      }
    }
    const bindings = new Map(Object.entries(input.specification.bindings ?? {}))
    const measured = (value: Schema.Json) =>
      new TextEncoder().encode(JSON.stringify(value)).byteLength
    const held = new Map(
      [...bindings].map(([name, value]) => [name, measured(value)] as const),
    )
    let bytes = measured([...bindings])
    const bind = (name: string, value: Schema.Json) =>
      Effect.gen(function* () {
        const size = measured(value)
        bytes += size
        held.set(name, size)
        if (bytes > 2_097_152) {
          const largest = [...held]
            .toSorted((left, right) => right[1] - left[1])
            .slice(0, 5)
            .map(([holder, holding]) => `${holder} (${holding} bytes)`)
            .join(", ")
          return yield* driverError(
            "limit_exceeded",
            `Scenario bindings reached ${bytes} bytes when ${name} added ${size}, over the two MiB one run holds across all its units. The largest are ${largest}; retain a smaller result projection on those.`,
          )
        }
        bindings.set(name, value)
        return yield* Effect.void
      })
    const resolve = (value: Schema.Json) =>
      resolveScenarioInput(value, bindings)
    const completed: string[] = []
    const reports: UnitReport[] = []
    const maskMode = input.specification.masks ?? "mask"
    const globalKnownBugs = input.specification.knownBugs ?? []
    const allDeclaredKnownBugs = [
      ...globalKnownBugs,
      ...units.flatMap((unit) => unit.knownBugs ?? []),
    ]
    const maskTracker =
      allDeclaredKnownBugs.length > 0
        ? makeMaskTracker({
            knownBugs: allDeclaredKnownBugs,
            mode: maskMode,
          })
        : undefined
    let first: {
      readonly scenarioId: string
      readonly checkpoint: string
      readonly message: string
    } | null = null
    const checkpoint = (
      scenarioId: string,
      kind: (typeof OperationSchemas)["scenario.checkpoint"]["Type"]["kind"],
      name: string,
      details: Schema.Json,
    ) =>
      input.invoke({
        operation: "scenario.checkpoint",
        input: { scenarioId, kind, name, details },
      })
    for (const unit of units) {
      const untouched = unit.steps.map(
        (step): StepReport => ({
          id: step.id,
          operation: "parallel" in step ? "parallel" : step.operation,
          status: "not_run",
          elapsedMs: 0,
          failure: null,
        }),
      )
      if (first !== null && input.specification.continueOnFailure !== true) {
        reports.push({
          id: unit.id,
          lane: unit.lane,
          status: "not_run",
          elapsedMs: 0,
          failure: null,
          steps: untouched,
        })
        continue
      }
      const started = yield* Clock.currentTimeMillis
      yield* checkpoint(unit.id, "scenario_started", unit.id, {
        lane: unit.lane,
        budgetMs: unit.budgetMs,
        prerequisites: unit.prerequisites,
        artifacts: unit.artifacts,
      })
      const missing = (unit.requires ?? []).filter(
        (required) => !bindings.has(required),
      )
      if (missing.length > 0 && first !== null) {
        const message = `Scenario ${unit.id} was skipped: it requires ${missing.join(", ")}, which no completed step produced.`
        yield* checkpoint(unit.id, "checkpoint_failed", "prerequisites", {
          message,
          skipped: true,
        })
        reports.push({
          id: unit.id,
          lane: unit.lane,
          status: "skipped",
          elapsedMs: 0,
          failure: {
            checkpoint: "prerequisites",
            code: "invalid_input",
            message,
            refusal: null,
          },
          steps: untouched,
        })
        continue
      }
      const steps: StepReport[] = []
      const progress: UnitProgress = { running: null }
      const effectiveInvariants =
        unit.invariants ?? input.specification.invariants
      const invariantChecks = effectiveInvariants?.checks ?? DEFAULT_INVARIANTS
      const unitKnownBugs = [...globalKnownBugs, ...(unit.knownBugs ?? [])]
      const checkInvariants = (checkpointName: string) =>
        Effect.gen(function* () {
          const startedAt = yield* Clock.currentTimeMillis
          progress.running = {
            id: checkpointName,
            operation: "env.invariants",
            startedAt,
          }
          const invariantInput: Types.Mutable<
            (typeof OperationSchemas)["env.invariants"]["Type"]
          > = {
            checks: [...invariantChecks],
            failOnViolation: true,
          }
          if (unitKnownBugs.length > 0) {
            invariantInput.knownBugs = unitKnownBugs
            invariantInput.masks = maskMode
          }
          const observed = yield* input.invoke({
            operation: "env.invariants",
            input: invariantInput,
          })
          if (maskTracker !== undefined) {
            const decoded = Schema.decodeUnknownOption(
              MaskedViolationsPayloadSchema,
            )(observed)
            if (
              decoded._tag === "Some" &&
              decoded.value.maskedViolations !== undefined
            ) {
              for (const entry of decoded.value.maskedViolations) {
                maskTracker.evaluate({
                  invariant: entry.invariant,
                  stepId: checkpointName,
                  errorCode: "verification_failed",
                  message: `invariant:${entry.invariant}: ${entry.message}`,
                })
              }
            }
          }
          progress.running = null
          yield* checkpoint(unit.id, "checkpoint_reached", checkpointName, {
            operation: "env.invariants",
            checks: invariantChecks,
          })
        })
      const outcome = yield* Effect.gen(function* () {
        if (missing.length > 0)
          return yield* driverError(
            "invalid_input",
            `Scenario ${unit.id} requires binding ${missing[0]}.`,
          )
        const executeSingleStep = (
          step: SingleStep,
          resolvedInput: Schema.Json,
        ) =>
          Effect.gen(function* () {
            const startedAt = yield* Clock.currentTimeMillis
            const command: DriverCommand = {
              operation: step.operation,
              input: resolvedInput,
              gateway: step.gateway,
              person: step.person,
              app: step.app,
            }
            const invoked = yield* input.invoke(command).pipe(Effect.result)
            const failure =
              invoked._tag === "Failure" ? failureOf(invoked.failure) : null
            if (step.expectRefusal !== undefined) {
              if (failure?.refusal?.code !== step.expectRefusal)
                return yield* driverError(
                  "verification_failed",
                  `Scenario ${unit.id} expected the refusal ${step.expectRefusal} at ${step.id} but observed ${failure === null ? "success" : describeObserved(failure)}.`,
                )
            } else if (step.expectError !== undefined) {
              if (
                invoked._tag !== "Failure" ||
                !(invoked.failure instanceof DriverError) ||
                invoked.failure.code !== step.expectError
              )
                return yield* driverError(
                  "verification_failed",
                  `Scenario ${unit.id} expected ${step.expectError} at ${step.id}.`,
                )
            } else if (
              invoked._tag === "Failure" &&
              (!(invoked.failure instanceof DriverError) ||
                invoked.failure.code !== step.acceptError)
            )
              return yield* Effect.fail(invoked.failure)
            const value: Schema.Json =
              invoked._tag === "Success" ? invoked.success : { error: failure }
            for (const assertion of step.assert) {
              const observed = yield* selectJson(value, assertion.pointer)
              if (
                !(yield* meetsExpectation(observed, assertion.expect, resolve))
              )
                return yield* driverError(
                  "verification_failed",
                  `Scenario ${unit.id} failed ${step.id} at ${assertion.pointer === "" ? "the result" : assertion.pointer}: expected ${describeObserved(assertion.expect)} but observed ${describeObserved(observed)}.`,
                )
            }
            const retained = yield* selectJson(value, step.retain ?? "")
            const captures: Array<readonly [string, Schema.Json]> = []
            for (const capture of step.capture ?? [])
              captures.push([capture.as, yield* captureValue(value, capture)])
            return {
              id: step.id,
              value,
              retained,
              captures,
              report: {
                id: step.id,
                operation: step.operation,
                status: "passed" as const,
                elapsedMs: (yield* Clock.currentTimeMillis) - startedAt,
                failure: null,
              },
            }
          })
        for (const step of unit.steps) {
          const current = {
            id: step.id,
            operation: "parallel" in step ? "parallel" : step.operation,
            startedAt: yield* Clock.currentTimeMillis,
          }
          progress.running = current
          if ("parallel" in step) {
            const prepared = yield* Effect.forEach(step.parallel, (subStep) =>
              resolveScenarioInput(subStep.input, bindings).pipe(
                Effect.map((resolvedInput) => ({ subStep, resolvedInput })),
              ),
            )
            const settled = yield* Effect.forEach(
              prepared,
              ({ subStep, resolvedInput }) =>
                executeSingleStep(subStep, resolvedInput),
              { concurrency: "unbounded" },
            )
            const roundValue: Schema.Json = Object.fromEntries(
              settled.map((entry) => [entry.id, entry.value]),
            )
            for (const assertion of step.assert ?? []) {
              const observed = yield* selectJson(roundValue, assertion.pointer)
              if (
                !(yield* meetsExpectation(observed, assertion.expect, resolve))
              )
                return yield* driverError(
                  "verification_failed",
                  `Scenario ${unit.id} failed ${step.id} at ${assertion.pointer === "" ? "the result" : assertion.pointer}: expected ${describeObserved(assertion.expect)} but observed ${describeObserved(observed)}.`,
                )
            }
            for (const entry of settled) {
              yield* bind(entry.id, entry.retained)
              for (const [name, captured] of entry.captures)
                yield* bind(name, captured)
            }
            yield* bind(
              step.id,
              yield* selectJson(roundValue, step.retain ?? ""),
            )
            for (const capture of step.capture ?? [])
              yield* bind(capture.as, yield* captureValue(roundValue, capture))
            steps.push({
              id: step.id,
              operation: "parallel",
              status: "passed",
              elapsedMs: (yield* Clock.currentTimeMillis) - current.startedAt,
              failure: null,
              parallel: settled.map((entry) => entry.report),
            })
            progress.running = null
            yield* checkpoint(unit.id, "checkpoint_reached", step.id, {
              operation: "parallel",
              parallel: settled.map((entry) => entry.id),
              assertions:
                (step.assert?.length ?? 0) +
                step.parallel.reduce(
                  (total, subStep) => total + subStep.assert.length,
                  0,
                ),
            })
            if (effectiveInvariants?.when === "each_step")
              yield* checkInvariants(`invariants:${step.id}`)
          } else {
            const resolvedInput = yield* resolveScenarioInput(
              step.input,
              bindings,
            )
            const done = yield* executeSingleStep(step, resolvedInput)
            yield* bind(done.id, done.retained)
            for (const [name, captured] of done.captures)
              yield* bind(name, captured)
            steps.push(done.report)
            progress.running = null
            yield* checkpoint(unit.id, "checkpoint_reached", step.id, {
              operation: step.operation,
              assertions: step.assert.length,
            })
            if (effectiveInvariants?.when === "each_step")
              yield* checkInvariants(`invariants:${step.id}`)
          }
        }
        if (effectiveInvariants?.when !== "each_step")
          yield* checkInvariants(`invariants:${unit.id}`)
        return yield* Effect.void
      }).pipe(
        Effect.timeoutOrElse({
          duration: `${unit.budgetMs} millis`,
          orElse: () =>
            Effect.fail(
              driverError(
                "deadline_exceeded",
                `Scenario ${unit.id} exceeded its ${unit.lane} deadline.`,
              ),
            ),
        }),
        Effect.result,
      )
      const ended = yield* Clock.currentTimeMillis
      if (outcome._tag === "Failure") {
        const failure = failureOf(outcome.failure)
        const stopped = progress.running
        const active = stopped?.id ?? "prerequisites"
        const invariantMatch = /^invariant:([a-z0-9-]+):/u.exec(failure.message)
        const maskDecision =
          maskTracker === undefined
            ? { masked: false as const, bugId: null }
            : maskTracker.evaluate({
                stepId: active,
                errorCode: failure.code,
                invariant: invariantMatch?.[1],
                message: failure.message,
              })
        if (stopped !== null)
          steps.push({
            id: stopped.id,
            operation: stopped.operation,
            status: "failed",
            elapsedMs: ended - stopped.startedAt,
            failure,
          })
        yield* checkpoint(unit.id, "checkpoint_failed", active, {
          message: failure.message,
          ...(maskDecision.masked ? { maskedBy: maskDecision.bugId } : {}),
        })
        if (maskDecision.masked) {
          reports.push({
            id: unit.id,
            lane: unit.lane,
            status: "masked",
            elapsedMs: ended - started,
            failure: { ...failure, checkpoint: active },
            maskedBy: maskDecision.bugId,
            steps: [...steps, ...untouched.slice(steps.length)],
          })
          continue
        }
        reports.push({
          id: unit.id,
          lane: unit.lane,
          status: "failed",
          elapsedMs: ended - started,
          failure: { ...failure, checkpoint: active },
          steps: [...steps, ...untouched.slice(steps.length)],
        })
        first ??= {
          scenarioId: unit.id,
          checkpoint: active,
          message: failure.message,
        }
        continue
      }
      completed.push(unit.id)
      reports.push({
        id: unit.id,
        lane: unit.lane,
        status: "passed",
        elapsedMs: ended - started,
        failure: null,
        steps,
      })
      yield* checkpoint(unit.id, "scenario_completed", unit.id, {
        elapsedMs: ended - started,
      })
    }
    const masks: MaskReport | undefined = maskTracker?.summary()
    return {
      status: first === null ? "passed" : "failed",
      completed,
      failed: first,
      units: reports,
      ...(masks === undefined ? {} : { masks }),
    }
  })
}
