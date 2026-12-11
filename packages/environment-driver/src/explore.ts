import * as nodePath from "node:path"
import { Clock, Effect, Schema, type Scope, type Types } from "effect"
import {
  AssertionSchema,
  CaptureSchema,
  captureValue,
  describeObserved,
  meetsExpectation,
} from "#environment-driver/assertions"
import {
  LinkChaosConfigSchema,
  ModelChaosConfigSchema,
} from "#environment-driver/chaos-contracts"
import { makeSeededRng, type SeededRng } from "#environment-driver/chaos"
import {
  DeadlineSchema,
  DriverError,
  DriverErrorCodeSchema,
  driverError,
  KnownBugSchema,
  MaskModeSchema,
  OperationSchemas,
  PointerSchema,
  StartSchema,
  type DriverCommand,
} from "#environment-driver/contracts"
import {
  DEFAULT_INVARIANTS,
  ScenarioInvariantsSchema,
} from "#environment-driver/invariants"
import { makeMaskTracker, type MaskReport } from "#environment-driver/masks"
import {
  resolveScenarioInput,
  runScenarios,
  SingleStepSchema,
  type ScenarioRunSchema,
  type SingleStep,
} from "#environment-driver/scenarios"
import { selectJson } from "#environment-driver/selection"
import { shrinkTrace, stepProducedBindings } from "#environment-driver/shrink"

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

const RandIntGeneratorSchema = Schema.Struct({
  $randInt: Schema.Struct({
    min: Schema.Int,
    max: Schema.Int,
  }),
})
const PickGeneratorSchema = Schema.Struct({
  $pick: Schema.Array(Schema.Json).check(Schema.isMinLength(1)),
})
const ChanceGeneratorSchema = Schema.Struct({
  $chance: Schema.Number.check(
    Schema.isGreaterThanOrEqualTo(0),
    Schema.isLessThanOrEqualTo(1),
  ),
})
const StepIndexGeneratorSchema = Schema.Struct({
  $stepIndex: Schema.Literal(true),
})

export function materializeGenerators(
  value: Schema.Json,
  rng: SeededRng,
  stepIndex: number,
  depth = 0,
): Schema.Json {
  if (depth > 24 || value === null || typeof value !== "object") return value
  if (Schema.is(RandIntGeneratorSchema)(value)) {
    return rng.nextInt(value.$randInt.min, value.$randInt.max)
  }
  if (Schema.is(PickGeneratorSchema)(value)) {
    const picked = rng.pick(value.$pick)
    return picked === undefined
      ? null
      : materializeGenerators(picked, rng, stepIndex, depth + 1)
  }
  if (Schema.is(ChanceGeneratorSchema)(value)) {
    return rng.chance(value.$chance)
  }
  if (Schema.is(StepIndexGeneratorSchema)(value)) {
    return stepIndex
  }
  if (Array.isArray(value)) {
    return value.map((item) =>
      materializeGenerators(item, rng, stepIndex, depth + 1),
    )
  }
  const out: Record<string, Schema.Json> = {}
  for (const [key, nested] of Object.entries(value)) {
    out[key] = materializeGenerators(nested, rng, stepIndex, depth + 1)
  }
  return out
}

export const ExploreActionSchema = Schema.Struct({
  id: Name,
  weight: Schema.optional(
    Schema.Number.check(
      Schema.isGreaterThan(0),
      Schema.isLessThanOrEqualTo(1000),
    ),
  ),
  maxTimes: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 128 })),
  ),
  requires: Schema.optional(Schema.Array(Name).check(Schema.isMaxLength(32))),
  forbids: Schema.optional(Schema.Array(Name).check(Schema.isMaxLength(32))),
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
export type ExploreAction = typeof ExploreActionSchema.Type

export const ExploreChaosSchema = Schema.Struct({
  link: Schema.optional(LinkChaosConfigSchema),
  model: Schema.optional(ModelChaosConfigSchema),
})

export const ExploreSpecSchema = Schema.Struct({
  id: Schema.optional(Name),
  seed: Schema.optional(Schema.Int),
  runs: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 500 })),
  ),
  maxSteps: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 128 })),
  ),
  budgetMs: Schema.optional(DeadlineSchema),
  environment: Schema.optional(StartSchema),
  report: Schema.optional(Schema.NonEmptyString),
  bindings: Schema.optional(Schema.Record(Schema.String, Schema.Json)),
  setup: Schema.optional(
    Schema.Array(SingleStepSchema).check(Schema.isMaxLength(64)),
  ),
  invariants: Schema.optional(ScenarioInvariantsSchema),
  knownBugs: Schema.optional(
    Schema.Array(KnownBugSchema).check(Schema.isMaxLength(64)),
  ),
  masks: Schema.optional(MaskModeSchema),
  chaos: Schema.optional(ExploreChaosSchema),
  actions: Schema.Array(ExploreActionSchema).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(64),
  ),
  shrink: Schema.optional(Schema.Boolean),
  maxShrinkAttempts: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 })),
  ),
}).annotate({
  description:
    "Seeded model-based exploration specification driving real Outer environments via environment-driver operations, checking invariants after every step, masking known bugs, injecting optional boundary chaos, and automatically shrinking failing traces into minimal replayable scenarios.",
})
export type ExploreSpec = typeof ExploreSpecSchema.Type

export type ExploreStepSummary = {
  readonly stepId: string
  readonly actionId: string
  readonly operation: string
  readonly status: "passed" | "failed" | "masked"
  readonly elapsedMs: number
  readonly maskedBy?: string | undefined
  readonly failure?: string | undefined
}

export type ExploreRunReport = {
  readonly runIndex: number
  readonly seed: number
  readonly status: "passed" | "failed"
  readonly stepsExecuted: number
  readonly elapsedMs: number
  readonly failure: {
    readonly stepId: string
    readonly code: string
    readonly invariant: string | null
    readonly message: string
  } | null
  readonly steps: ReadonlyArray<ExploreStepSummary>
}

export type ExploreReport = {
  readonly id: string
  readonly status: "passed" | "failed"
  readonly seed: number
  readonly runsRequested: number
  readonly runsCompleted: number
  readonly totalSteps: number
  readonly elapsedMs: number
  readonly runs: ReadonlyArray<ExploreRunReport>
  readonly masks?: MaskReport | undefined
  readonly shrink?:
    | {
        readonly originalLength: number
        readonly shrunkLength: number
        readonly attempts: number
      }
    | undefined
  readonly replayScenario?: typeof ScenarioRunSchema.Type | undefined
}

export type ExploreEnvironmentSession<R> = {
  readonly invoke: (
    command: DriverCommand,
  ) => Effect.Effect<Schema.Json, Error, R>
}

function buildChaosSetupSteps(
  chaos: ExploreSpec["chaos"],
  runSeed: number,
): ReadonlyArray<SingleStep> {
  const steps: Array<SingleStep> = []
  if (chaos?.model !== undefined) {
    steps.push({
      id: "chaos-model",
      operation: "model.chaos",
      input: {
        chaos: {
          ...chaos.model,
          seed: chaos.model.seed ?? runSeed,
        },
      },
      assert: [{ pointer: "/enabled", expect: { present: true } }],
    })
  }
  if (chaos?.link !== undefined) {
    steps.push({
      id: "chaos-link",
      operation: "env.link",
      input: {
        chaos: {
          ...chaos.link,
          seed: chaos.link.seed ?? runSeed + 17,
        },
      },
      assert: [{ pointer: "/relays", expect: { present: true } }],
    })
  }
  return steps
}

function validateExploreSpec(spec: ExploreSpec) {
  return Effect.gen(function* () {
    for (const action of spec.actions) {
      if (
        !Object.hasOwn(OperationSchemas, action.operation) ||
        action.operation === "env.stop" ||
        action.operation === "scenario.checkpoint"
      ) {
        return yield* driverError(
          "invalid_input",
          `Explore action ${action.id} uses unsupported operation ${action.operation}.`,
        )
      }
      if (
        [action.expectError, action.acceptError, action.expectRefusal].filter(
          (entry) => entry !== undefined,
        ).length > 1
      ) {
        return yield* driverError(
          "invalid_input",
          `Explore action ${action.id} may declare only one of expectError, acceptError, and expectRefusal.`,
        )
      }
    }
    return yield* Effect.void
  })
}

function failureSignature(code: string, message: string) {
  const inv = /^invariant:([a-z0-9-]+):/u.exec(message)
  return inv?.[1] !== undefined ? `invariant:${inv[1]}` : `error:${code}`
}

function makeReplayScenario(input: {
  readonly spec: ExploreSpec
  readonly runSeed: number
  readonly setupSteps: ReadonlyArray<SingleStep>
  readonly shrunkSteps: ReadonlyArray<SingleStep>
  readonly masks: typeof MaskModeSchema.Type
}): typeof ScenarioRunSchema.Type {
  const id = `${input.spec.id ?? "explore"}-replay-seed-${input.runSeed}`
  const invariants = input.spec.invariants ?? {
    checks: [...DEFAULT_INVARIANTS, "gateways-alive"],
    when: "each_step" as const,
  }
  const replay: Types.Mutable<typeof ScenarioRunSchema.Type> = {
    invariants,
    masks: input.masks,
    scenarios: [
      {
        id,
        lane: "L2",
        budgetMs: input.spec.budgetMs ?? 120_000,
        prerequisites: [],
        artifacts: {
          seed: input.runSeed,
          generatedBy: "environment-driver.explore",
        },
        steps: [...input.setupSteps, ...input.shrunkSteps],
      },
    ],
  }
  if (input.spec.environment !== undefined)
    replay.environment = input.spec.environment
  if (input.spec.bindings !== undefined) replay.bindings = input.spec.bindings
  if (input.spec.knownBugs !== undefined)
    replay.knownBugs = input.spec.knownBugs
  return replay
}

export function runExploration<R, EnvE, EnvR>(input: {
  readonly specification: ExploreSpec
  readonly withEnvironment: <A, E, UseR>(
    label: string,
    config: typeof StartSchema.Type | undefined,
    use: (session: ExploreEnvironmentSession<R>) => Effect.Effect<A, E, UseR>,
  ) => Effect.Effect<A, E | EnvE, EnvR | Exclude<UseR, Scope.Scope>>
}) {
  return Effect.gen(function* () {
    const spec = input.specification
    yield* validateExploreSpec(spec)
    const exploreId = spec.id ?? "explore"
    const baseSeed = spec.seed ?? 1
    const runsRequested = spec.runs ?? 5
    const maxSteps = spec.maxSteps ?? 16
    const budgetMs = spec.budgetMs ?? 120_000
    const maskMode = spec.masks ?? "mask"
    const knownBugs = spec.knownBugs ?? []
    const invariants = spec.invariants ?? {
      checks: [...DEFAULT_INVARIANTS, "gateways-alive"],
      when: "each_step" as const,
    }
    const checkWhen = invariants.when ?? "each_step"
    const maskTracker =
      knownBugs.length > 0
        ? makeMaskTracker({ knownBugs, mode: maskMode })
        : undefined

    const startedAll = yield* Clock.currentTimeMillis
    const runReports: Array<ExploreRunReport> = []
    let totalSteps = 0
    let failingRun:
      | {
          readonly runSeed: number
          readonly setupSteps: ReadonlyArray<SingleStep>
          readonly concreteSteps: ReadonlyArray<SingleStep>
          readonly signature: string
        }
      | undefined

    const envForRun = (label: string): typeof StartSchema.Type | undefined => {
      if (spec.environment === undefined) return undefined
      return {
        ...spec.environment,
        root: nodePath.join(spec.environment.root, label),
      }
    }

    for (let runIndex = 0; runIndex < runsRequested; runIndex += 1) {
      const runSeed = baseSeed + runIndex * 7_919
      const rng = makeSeededRng(runSeed)
      const chaosSteps = buildChaosSetupSteps(spec.chaos, runSeed)
      const setupSteps: ReadonlyArray<SingleStep> = [
        ...(spec.setup ?? []),
        ...chaosSteps,
      ]
      const runStartedAt = yield* Clock.currentTimeMillis

      const runOutcome = yield* input.withEnvironment(
        `run-${runIndex}-seed-${runSeed}`,
        envForRun(`run-${runIndex}-seed-${runSeed}`),
        (session) =>
          Effect.gen(function* () {
            const bindings = new Map<string, Schema.Json>(
              Object.entries(spec.bindings ?? {}),
            )
            const resolve = (value: Schema.Json) =>
              resolveScenarioInput(value, bindings)

            const executeConcreteStep = (step: SingleStep) =>
              Effect.gen(function* () {
                const resolvedInput = yield* resolveScenarioInput(
                  step.input,
                  bindings,
                )
                const command: DriverCommand = {
                  operation: step.operation,
                  input: resolvedInput,
                  gateway: step.gateway,
                  person: step.person,
                  app: step.app,
                }
                const invoked = yield* session
                  .invoke(command)
                  .pipe(Effect.result)
                const failure =
                  invoked._tag === "Failure"
                    ? {
                        code:
                          invoked.failure instanceof DriverError
                            ? invoked.failure.code
                            : "operation_failed",
                        message: invoked.failure.message,
                        refusal:
                          invoked.failure instanceof DriverError &&
                          invoked.failure.refusal !== undefined
                            ? invoked.failure.refusal
                            : null,
                      }
                    : null
                if (step.expectRefusal !== undefined) {
                  if (failure?.refusal?.code !== step.expectRefusal)
                    return yield* driverError(
                      "verification_failed",
                      `Explore step ${step.id} expected refusal ${step.expectRefusal} but observed ${failure === null ? "success" : describeObserved(failure)}.`,
                    )
                } else if (step.expectError !== undefined) {
                  if (
                    invoked._tag !== "Failure" ||
                    !(invoked.failure instanceof DriverError) ||
                    invoked.failure.code !== step.expectError
                  )
                    return yield* driverError(
                      "verification_failed",
                      `Explore step ${step.id} expected error ${step.expectError}.`,
                    )
                } else if (
                  invoked._tag === "Failure" &&
                  (!(invoked.failure instanceof DriverError) ||
                    invoked.failure.code !== step.acceptError)
                ) {
                  return yield* Effect.fail(invoked.failure)
                }
                const value: Schema.Json =
                  invoked._tag === "Success"
                    ? invoked.success
                    : { error: failure }
                for (const assertion of step.assert) {
                  const observed = yield* selectJson(value, assertion.pointer)
                  if (
                    !(yield* meetsExpectation(
                      observed,
                      assertion.expect,
                      resolve,
                    ))
                  ) {
                    return yield* driverError(
                      "verification_failed",
                      `Explore step ${step.id} failed at ${assertion.pointer === "" ? "the result" : assertion.pointer}: expected ${describeObserved(assertion.expect)} but observed ${describeObserved(observed)}.`,
                    )
                  }
                }
                const retained = yield* selectJson(value, step.retain ?? "")
                bindings.set(step.id, retained)
                for (const capture of step.capture ?? []) {
                  bindings.set(capture.as, yield* captureValue(value, capture))
                }
                return value
              })

            const runInvariants = (checkpointName: string) =>
              Effect.gen(function* () {
                const invariantInput: Types.Mutable<
                  (typeof OperationSchemas)["env.invariants"]["Type"]
                > = {
                  checks: [...invariants.checks],
                  failOnViolation: true,
                }
                if (knownBugs.length > 0) {
                  invariantInput.knownBugs = knownBugs
                  invariantInput.masks = maskMode
                }
                const observed = yield* session.invoke({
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
              })

            for (const step of setupSteps) {
              yield* executeConcreteStep(step)
            }

            const actionCounts = new Map<string, number>()
            const concreteSteps: Array<SingleStep> = []
            const stepSummaries: Array<ExploreStepSummary> = []

            for (let stepNumber = 1; stepNumber <= maxSteps; stepNumber += 1) {
              const eligible = spec.actions.filter((action) => {
                const used = actionCounts.get(action.id) ?? 0
                if (action.maxTimes !== undefined && used >= action.maxTimes)
                  return false
                if (
                  action.requires !== undefined &&
                  action.requires.some((name) => !bindings.has(name))
                )
                  return false
                if (
                  action.forbids !== undefined &&
                  action.forbids.some((name) => bindings.has(name))
                )
                  return false
                return true
              })
              if (eligible.length === 0) break

              const chosen = rng.pickWeighted(
                eligible.map((action) => ({
                  item: action,
                  weight: action.weight ?? 1,
                })),
              )
              if (chosen === undefined) break

              const used = (actionCounts.get(chosen.id) ?? 0) + 1
              actionCounts.set(chosen.id, used)

              const concreteId = `s${stepNumber}_${chosen.id}`
              const materializedInput = materializeGenerators(
                chosen.input,
                rng,
                stepNumber,
              )
              const concreteStep: Types.Mutable<SingleStep> = {
                id: concreteId,
                operation: chosen.operation,
                input: materializedInput,
                assert: chosen.assert,
              }
              if (chosen.gateway !== undefined)
                concreteStep.gateway = chosen.gateway
              if (chosen.person !== undefined)
                concreteStep.person = chosen.person
              if (chosen.app !== undefined) concreteStep.app = chosen.app
              if (chosen.expectError !== undefined)
                concreteStep.expectError = chosen.expectError
              if (chosen.acceptError !== undefined)
                concreteStep.acceptError = chosen.acceptError
              if (chosen.expectRefusal !== undefined)
                concreteStep.expectRefusal = chosen.expectRefusal
              if (chosen.retain !== undefined)
                concreteStep.retain = chosen.retain
              if (chosen.capture !== undefined)
                concreteStep.capture = chosen.capture
              concreteSteps.push(concreteStep)
              const stepStartedAt = yield* Clock.currentTimeMillis
              const stepResult = yield* executeConcreteStep(concreteStep).pipe(
                Effect.andThen(
                  checkWhen === "each_step"
                    ? runInvariants(`invariants:${concreteId}`)
                    : Effect.void,
                ),
                Effect.result,
              )
              const stepElapsedMs =
                (yield* Clock.currentTimeMillis) - stepStartedAt
              if (stepResult._tag === "Success") {
                stepSummaries.push({
                  stepId: concreteId,
                  actionId: chosen.id,
                  operation: chosen.operation,
                  status: "passed",
                  elapsedMs: stepElapsedMs,
                })
                continue
              }

              const code =
                stepResult.failure instanceof DriverError
                  ? stepResult.failure.code
                  : "operation_failed"
              const message = stepResult.failure.message
              const invariantMatch = /^invariant:([a-z0-9-]+):/u.exec(message)
              const maskDecision =
                maskTracker === undefined
                  ? { masked: false as const, bugId: null }
                  : maskTracker.evaluate({
                      stepId: chosen.id,
                      errorCode: code,
                      invariant: invariantMatch?.[1],
                      message,
                    })

              if (maskDecision.masked) {
                stepSummaries.push({
                  stepId: concreteId,
                  actionId: chosen.id,
                  operation: chosen.operation,
                  status: "masked",
                  elapsedMs: stepElapsedMs,
                  maskedBy: maskDecision.bugId,
                  failure: message,
                })
                continue
              }

              stepSummaries.push({
                stepId: concreteId,
                actionId: chosen.id,
                operation: chosen.operation,
                status: "failed",
                elapsedMs: stepElapsedMs,
                failure: message,
              })
              return {
                failed: true as const,
                concreteSteps,
                stepSummaries,
                failure: {
                  stepId: concreteId,
                  code,
                  invariant: invariantMatch?.[1] ?? null,
                  message,
                },
              }
            }

            if (checkWhen !== "each_step") {
              const finalInv = yield* runInvariants(
                `invariants:run-${runIndex}`,
              ).pipe(Effect.result)
              if (finalInv._tag === "Failure") {
                const code =
                  finalInv.failure instanceof DriverError
                    ? finalInv.failure.code
                    : "operation_failed"
                const message = finalInv.failure.message
                const invariantMatch = /^invariant:([a-z0-9-]+):/u.exec(message)
                return {
                  failed: true as const,
                  concreteSteps,
                  stepSummaries,
                  failure: {
                    stepId: `invariants:run-${runIndex}`,
                    code,
                    invariant: invariantMatch?.[1] ?? null,
                    message,
                  },
                }
              }
            }

            return {
              failed: false as const,
              concreteSteps,
              stepSummaries,
              failure: null,
            }
          }).pipe(
            Effect.timeoutOrElse({
              duration: `${budgetMs} millis`,
              orElse: () =>
                Effect.fail(
                  driverError(
                    "deadline_exceeded",
                    `Explore run ${runIndex} (seed ${runSeed}) exceeded its ${budgetMs} ms budget.`,
                  ),
                ),
            }),
          ),
      )

      const runElapsedMs = (yield* Clock.currentTimeMillis) - runStartedAt
      totalSteps += runOutcome.stepSummaries.length
      runReports.push({
        runIndex,
        seed: runSeed,
        status: runOutcome.failed ? "failed" : "passed",
        stepsExecuted: runOutcome.stepSummaries.length,
        elapsedMs: runElapsedMs,
        failure: runOutcome.failure,
        steps: runOutcome.stepSummaries,
      })

      if (runOutcome.failed) {
        failingRun = {
          runSeed,
          setupSteps,
          concreteSteps: runOutcome.concreteSteps,
          signature: failureSignature(
            runOutcome.failure.code,
            runOutcome.failure.message,
          ),
        }
        break
      }
    }

    let shrinkSummary: ExploreReport["shrink"]
    let replayScenario: typeof ScenarioRunSchema.Type | undefined

    if (failingRun !== undefined) {
      let finalSteps = failingRun.concreteSteps
      if (
        spec.shrink !== false &&
        spec.environment !== undefined &&
        failingRun.concreteSteps.length > 1
      ) {
        const initialBindings = new Set<string>(
          Object.keys(spec.bindings ?? {}),
        )
        for (const step of failingRun.setupSteps) {
          for (const produced of stepProducedBindings(step)) {
            initialBindings.add(produced)
          }
        }
        const shrunk = yield* shrinkTrace({
          steps: failingRun.concreteSteps,
          initialBindings,
          targetSignature: failingRun.signature,
          maxAttempts: spec.maxShrinkAttempts ?? 32,
          reproduce: (candidate, attempt) =>
            input.withEnvironment(
              `shrink-${attempt}-seed-${failingRun.runSeed}`,
              envForRun(`shrink-${attempt}-seed-${failingRun.runSeed}`),
              (session) =>
                Effect.gen(function* () {
                  const candidateScenario = makeReplayScenario({
                    spec,
                    runSeed: failingRun.runSeed,
                    setupSteps: failingRun.setupSteps,
                    shrunkSteps: candidate,
                    masks: maskMode,
                  })
                  const result = yield* runScenarios({
                    specification: {
                      ...candidateScenario,
                      environment: undefined,
                    },
                    invoke: session.invoke,
                  })
                  if (result.status === "passed") {
                    return { failed: false }
                  }
                  const failedUnit = result.units.find(
                    (unit) => unit.status === "failed",
                  )
                  const code =
                    failedUnit?.failure?.code ?? "verification_failed"
                  const message =
                    result.failed?.message ??
                    failedUnit?.failure?.message ??
                    "candidate failed"
                  return {
                    failed: true,
                    signature: failureSignature(code, message),
                    message,
                  }
                }),
            ),
        })
        finalSteps = shrunk.steps
        shrinkSummary = {
          originalLength: shrunk.originalLength,
          shrunkLength: shrunk.shrunkLength,
          attempts: shrunk.attempts,
        }
      }
      replayScenario = makeReplayScenario({
        spec,
        runSeed: failingRun.runSeed,
        setupSteps: failingRun.setupSteps,
        shrunkSteps: finalSteps,
        masks: maskMode,
      })
    }

    const report: Types.Mutable<ExploreReport> = {
      id: exploreId,
      status: failingRun === undefined ? "passed" : "failed",
      seed: baseSeed,
      runsRequested,
      runsCompleted: runReports.length,
      totalSteps,
      elapsedMs: (yield* Clock.currentTimeMillis) - startedAll,
      runs: runReports,
    }
    if (maskTracker !== undefined) report.masks = maskTracker.summary()
    if (shrinkSummary !== undefined) report.shrink = shrinkSummary
    if (replayScenario !== undefined) report.replayScenario = replayScenario
    return report
  })
}
