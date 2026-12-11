import { UNPLACED_PLACE_ID } from "@outer/gate/contracts/place"
import { placeRunsNothing } from "@outer/gate/contracts/space-places"
import { localComputerPlaces } from "@outer/plugin-local-computer/host-place"
import { BunRuntime } from "@effect/platform-bun"
import { Clock, Console, Effect, Schema, Stream } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import { ChildProcess } from "effect/process"
import { loadavg } from "node:os"
import * as BunServices from "@outer/utils/bun-services"
import { writeConvergenceJourneys } from "#outer-product-scenario/task-convergence/workload"

const PACKAGE_DOWNLOAD_HOSTS = [
  {
    host: "storage.googleapis.com",
    reason:
      "A sandboxed Task's session waits for the browser plugin's Chrome headless shell runtime pack, which downloads from Chrome for Testing here, and a test root holds no packs of its own.",
  },
  {
    host: "registry.npmjs.org",
    reason:
      "A sandboxed Task's session waits for the terminals plugin's ghostty-web runtime pack, which downloads from the npm registry here, and a test root holds no packs of its own.",
  },
  {
    host: "ports.ubuntu.com",
    reason:
      "An Apple Linux VM or arm64 Firecracker VM place's setup installs the packages its plugins' setup sections need, such as the browser plugin's headless shell libraries, with apt from Ubuntu's arm64 archive here.",
  },
  {
    host: "archive.ubuntu.com",
    reason:
      "An x86_64 Firecracker VM place's setup installs the packages its plugins' setup sections need with apt from Ubuntu's archive here, its security updates included.",
  },
]

const DEFAULT_MAX_LOAD = 16
const LOAD_WAIT_LIMIT_MS = 900_000
const LOAD_POLL_MS = 5_000
const SANDBOX_PLACE = "local-computer-sandboxed"
const OWN_COMPUTER_PLACES = ["local-computer", "local-computer-unsafe"]
const RUNS_NOTHING_PLACES = localComputerPlaces.flatMap(({ declaration }) =>
  placeRunsNothing(declaration) ? [declaration.placeId] : [],
)
const CLOSING_UNIT = "no-attempt-outside-the-sandbox"
const FIRST_PERSON = "first"
const CLOSING_ATTEMPTS_PER_TASK = 96
const CLOSING_ATTEMPT_MARGIN = 4
const ASSERTIONS_PER_STEP = 16
const CLOSING_TASKS_PER_PAGE = 500
const VERIFICATION_SUITE = "verification"
const VERIFICATION_HARNESS = "pi"
const USAGE =
  "Usage: scenarios [--suite <name,name>|all | --unit-file <path,path>] [--harness a,b] [--unit a,b] [--fault-seeds 1,2] [--no-build] [--keep-roots] [--gate] [--root <directory>] [--evidence <directory>] [--max-load <one-minute load>] [--release-root <directory>] [--home-from <directory>]"
const VALUE_OPTIONS = [
  "--suite",
  "--fault-seeds",
  "--unit-file",
  "--harness",
  "--unit",
  "--root",
  "--evidence",
  "--max-load",
  "--release-root",
  "--home-from",
]
const FLAG_OPTIONS = ["--no-build", "--keep-roots", "--gate"]

class ScenarioRunnerError extends Schema.TaggedError<ScenarioRunnerError>()(
  "ScenarioRunnerError",
  { message: Schema.String },
) {}

const refuse = (message: string) => new ScenarioRunnerError({ message })

const JsonRecordSchema = Schema.Record(Schema.String, Schema.Json)
const UnitIdentitySchema = Schema.Struct({
  id: Schema.NonEmptyString,
  setup: Schema.optional(
    Schema.NonEmptyString.check(Schema.isPattern(/^[a-z0-9-]+\/[a-z0-9-]+$/u)),
  ),
  freshEnvironment: Schema.optional(Schema.Boolean),
  prerequisites: Schema.Array(Schema.String),
  artifacts: JsonRecordSchema,
})
const RUNNER_ONLY_KEYS = ["setup", "freshEnvironment"]
const TemplateInstanceSchema = Schema.Struct({
  id: Schema.NonEmptyString,
  template: Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9-]*$/u)),
  substitutions: Schema.Record(Schema.NonEmptyString, Schema.String),
  requires: Schema.optional(Schema.Array(Schema.NonEmptyString)),
})
const TEMPLATE_PARAMETER = /%\{([a-z][a-z0-9_]*)\}/gu

function templateParameters(value: Schema.Json): ReadonlyArray<string> {
  if (typeof value === "string")
    return [...value.matchAll(TEMPLATE_PARAMETER)].flatMap((match) =>
      match[1] === undefined ? [] : [match[1]],
    )
  if (Array.isArray(value)) return value.flatMap(templateParameters)
  return Schema.is(JsonRecordSchema)(value)
    ? Object.values(value).flatMap(templateParameters)
    : []
}

function substituteTemplate(
  value: Schema.Json,
  substitutions: Readonly<Record<string, string>>,
): Schema.Json {
  if (typeof value === "string")
    return value.replace(
      TEMPLATE_PARAMETER,
      (parameter, name: string) => substitutions[name] ?? parameter,
    )
  if (Array.isArray(value))
    return value.map((entry) => substituteTemplate(entry, substitutions))
  return Schema.is(JsonRecordSchema)(value)
    ? Object.fromEntries(
        Object.entries(value).map(([key, entry]) => [
          key,
          substituteTemplate(entry, substitutions),
        ]),
      )
    : value
}
const HarnessFileSchema = Schema.Struct({
  harness: Schema.NonEmptyString,
  environment: JsonRecordSchema,
  prerequisites: Schema.Array(Schema.String),
  artifacts: JsonRecordSchema,
  configure: JsonRecordSchema,
  bindings: JsonRecordSchema,
  units: Schema.Record(Schema.String, Schema.Array(Schema.NonEmptyString)),
  unsupported: Schema.Record(Schema.String, Schema.NonEmptyString),
})
const UnitStepsSchema = Schema.Struct({ steps: Schema.Array(Schema.Json) })
const SpaceSlugsSchema = Schema.Array(Schema.NonEmptyString)
const JoinedPlaceIdsSchema = Schema.Array(Schema.NonEmptyString)
const AttemptPlacesSchema = Schema.Array(
  Schema.Array(Schema.NullOr(Schema.String)),
)
const GatewayListingSchema = Schema.Struct({
  gateways: Schema.Array(
    Schema.Struct({
      name: Schema.NonEmptyString,
      status: Schema.Struct({
        processes: Schema.Array(Schema.Struct({ state: Schema.String })),
        persons: Schema.Array(Schema.NonEmptyString),
        update: Schema.NullOr(Schema.Struct({ state: Schema.String })),
      }),
    }),
  ),
})
const EnvironmentHandleSchema = Schema.Struct({
  origin: Schema.NonEmptyString,
  token: Schema.NonEmptyString,
  environmentId: Schema.NonEmptyString,
})
const SpaceCreationSchema = Schema.Struct({
  operation: Schema.Literal("api.invoke"),
  input: Schema.Struct({
    operationId: Schema.Literal("users.me.spaces.create"),
    input: Schema.Struct({
      body: Schema.Struct({ slug: Schema.NonEmptyString }),
    }),
  }),
})
const SuitesFileSchema = Schema.Struct({
  schemaVersion: Schema.Literal("outer.scenario-suites.v1"),
  suites: Schema.Record(
    Schema.String,
    Schema.Struct({
      harnesses: Schema.Array(Schema.NonEmptyString),
      units: Schema.Array(Schema.NonEmptyString),
      trials: Schema.optional(
        Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 30 })),
      ),
      spans: Schema.optional(Schema.Boolean),
      backups: Schema.optional(Schema.Boolean),
      sites: Schema.optional(Schema.Array(Schema.NonEmptyString)),
      networkOptions: Schema.optional(Schema.Boolean),
      tailnet: Schema.optional(Schema.Boolean),
      configure: Schema.optional(Schema.NonEmptyString),
      manual: Schema.optional(Schema.Boolean),
      vms: Schema.optional(Schema.Array(Schema.NonEmptyString)),
      environment: Schema.optional(Schema.NonEmptyString),
      measure: Schema.optional(
        Schema.Struct({
          series: Schema.NonEmptyString,
          samples: Schema.Int.check(
            Schema.isBetween({ minimum: 1, maximum: 1000 }),
          ),
          p95LimitMs: Schema.Number,
        }),
      ),
    }),
  ),
})
type PlannedSuite = (typeof SuitesFileSchema.Type)["suites"][string]
type SuiteNetworks = {
  readonly networkOptions: boolean
  readonly tailnet: boolean
}
const suiteNetworks = (suite: PlannedSuite): SuiteNetworks => ({
  networkOptions: suite.networkOptions === true,
  tailnet: suite.tailnet === true,
})
const SUITE_BACKUP_EVERY_SECONDS = 15
const TRIAL_PLACEHOLDER = "{trial}"
const RUNNER_BINDINGS = ["harness", "run"]
const RUN_UNITS = 32
const ConfigureStepsSchema = Schema.Struct({
  steps: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      retain: Schema.optional(Schema.String),
    }),
  ),
})
const UnitStepBindingSchema = Schema.Struct({
  id: Schema.String,
  capture: Schema.optional(Schema.Array(Schema.Struct({ as: Schema.String }))),
})
const UnitBindingsSchema = Schema.Struct({
  requires: Schema.optional(Schema.Array(Schema.String)),
  steps: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      capture: Schema.optional(
        Schema.Array(Schema.Struct({ as: Schema.String })),
      ),
      parallel: Schema.optional(Schema.Array(UnitStepBindingSchema)),
    }),
  ),
})
const TimingObservationSchema = Schema.Struct({
  kind: Schema.Literal("operation_observed"),
  value: Schema.Struct({
    operation: Schema.Literal("env.timing"),
    result: Schema.Struct({
      series: Schema.String,
      reading: Schema.String,
      samples: Schema.Number,
      elapsedMs: Schema.NullOr(
        Schema.Struct({ p50: Schema.Number, p95: Schema.Number }),
      ),
      workers: Schema.Record(Schema.String, Schema.Number),
    }),
  }),
})
const RecordingFooterSchema = Schema.Struct({
  kind: Schema.Literal("footer"),
  reason: Schema.String,
  dropped: Schema.Number,
})
const UnitReportsSchema = Schema.Struct({
  reports: Schema.Array(
    Schema.Struct({
      step: Schema.NonEmptyString,
      pointer: Schema.String,
      label: Schema.NonEmptyString,
    }),
  ),
})
const ReportedObservationsSchema = Schema.Struct({
  observations: Schema.Array(
    Schema.Struct({ kind: Schema.String, value: Schema.Json }),
  ),
})
const RecordedObservationSchema = Schema.Struct({
  kind: Schema.Literal("observation"),
  event: Schema.Struct({ kind: Schema.String, value: Schema.Json }),
})
const ReachedCheckpointSchema = Schema.Struct({
  scenarioId: Schema.String,
  name: Schema.String,
})
const ObservedOperationSchema = Schema.Struct({
  operation: Schema.String,
  result: Schema.Json,
})
const RunResultSchema = Schema.Struct({
  status: Schema.Literals(["passed", "failed"]),
  completed: Schema.Array(Schema.String),
  failed: Schema.NullOr(
    Schema.Struct({
      scenarioId: Schema.String,
      checkpoint: Schema.String,
      message: Schema.String,
    }),
  ),
})
type Measure = {
  readonly harness: string
  readonly suite: string
  readonly series: string
  readonly samples: number
  readonly expected: number
  readonly reusedWorkers: number
  readonly reading: string
  readonly unavailable: string | null
  readonly lost: boolean
  readonly losses: string | null
  readonly p50Ms: number | null
  readonly p95Ms: number | null
  readonly p95LimitMs: number
  readonly verdict: "met" | "not_met" | "no_verdict"
}
type Verdict = {
  readonly harness: string
  readonly suite: string
  readonly environment: number
  readonly unit: string
  readonly verdict: "passed" | "failed" | "unsupported" | "not_run"
  readonly detail: string
  readonly notes: ReadonlyArray<string>
}
type SuitePart = {
  readonly suite: string
  readonly suiteUnits: ReadonlyArray<string>
  readonly unitFiles: ReadonlyArray<string>
  readonly trials: number | undefined
}
type RanUnit = { readonly suite: string; readonly unit: string }
type LoadedUnit = {
  readonly record: typeof JsonRecordSchema.Type
  readonly identity: typeof UnitIdentitySchema.Type
  readonly suite: string
  readonly made: ReadonlySet<string>
  readonly needs: ReadonlyArray<string>
}
type RepeatedUnit = {
  readonly harness: string
  readonly suite: string
  readonly unit: string
  readonly first: RanUnit
}

function runBatches(units: ReadonlyArray<LoadedUnit>) {
  return Effect.gen(function* () {
    const split = units.length > RUN_UNITS - 1
    const batches: Array<Array<LoadedUnit>> = split ? [[], []] : [[]]
    const lastUse = new Map<string, number>()
    for (const [index, unit] of units.entries())
      for (const name of unit.needs) lastUse.set(name, index)
    let start = 0
    while (start < units.length) {
      let end = start
      for (let index = start; index <= end; index++)
        for (const name of units[index]?.made ?? [])
          end = Math.max(end, lastUse.get(name) ?? index)
      const block = units.slice(start, end + 1)
      if (block.length > RUN_UNITS)
        return yield* refuse(
          `The prerequisite chain beginning at ${block[0]?.identity.id} has ${block.length} units; the driver supports ${RUN_UNITS} per document.`,
        )
      const current = batches.at(-1)
      const capacity = split ? RUN_UNITS : RUN_UNITS - 1
      if ((current?.length ?? 0) + block.length > capacity)
        batches.push([...block])
      else current?.push(...block)
      start = end + 1
    }
    return batches.filter((batch, index) => index === 0 || batch.length > 0)
  })
}

function environmentShare(queue: ReadonlyArray<LoadedUnit>) {
  const cut = queue.findIndex(
    (unit, index) => index > 0 && unit.identity.freshEnvironment === true,
  )
  return cut === -1
    ? { now: queue, later: [] }
    : { now: queue.slice(0, cut), later: queue.slice(cut) }
}

function withSetups(input: {
  readonly units: ReadonlyArray<LoadedUnit>
  readonly setups: ReadonlyMap<string, LoadedUnit>
  readonly failed: ReadonlySet<LoadedUnit>
}) {
  const placed = new Set<LoadedUnit>()
  return input.units.flatMap((unit) => {
    const setup =
      unit.identity.setup === undefined
        ? undefined
        : input.setups.get(unit.identity.setup)
    if (setup === undefined || placed.has(setup) || input.failed.has(setup))
      return [unit]
    placed.add(setup)
    return [setup, unit]
  })
}

function bindingNames(value: Schema.Json): ReadonlyArray<string> {
  if (Array.isArray(value)) return value.flatMap(bindingNames)
  if (!Schema.is(JsonRecordSchema)(value)) return []
  const named = value["$binding"]
  return [
    ...(typeof named === "string" ? [named] : []),
    ...Object.values(value).flatMap(bindingNames),
  ]
}

function unitBindings(record: typeof JsonRecordSchema.Type) {
  const decoded = Schema.decodeUnknownOption(UnitBindingsSchema)(record)
  const made = new Set(
    decoded._tag === "None"
      ? []
      : decoded.value.steps.flatMap((step) => [
          step.id,
          ...(step.capture ?? []).map((capture) => capture.as),
          ...(step.parallel ?? []).flatMap((subStep) => [
            subStep.id,
            ...(subStep.capture ?? []).map((capture) => capture.as),
          ]),
        ]),
  )
  const needed = new Set([
    ...(decoded._tag === "None" ? [] : (decoded.value.requires ?? [])),
    ...bindingNames(record["steps"] ?? null),
  ])
  return { made, needs: [...needed].filter((name) => !made.has(name)) }
}

function parseArguments(argv: ReadonlyArray<string>) {
  return Effect.gen(function* () {
    const values = new Map<string, string>()
    const flags = new Set<string>()
    const args = argv[0] === "--" ? argv.slice(1) : argv
    for (let index = 0; index < args.length; index += 1) {
      const name = args[index] ?? ""
      if (FLAG_OPTIONS.includes(name)) {
        flags.add(name)
        continue
      }
      const value = args[index + 1]
      if (
        !VALUE_OPTIONS.includes(name) ||
        value === undefined ||
        value.startsWith("--") ||
        values.has(name)
      )
        return yield* refuse(USAGE)
      values.set(name, value)
      index += 1
    }
    const list = (name: string) =>
      values
        .get(name)
        ?.split(",")
        .filter((entry) => entry !== "")
    const maxLoad = Number(values.get("--max-load") ?? DEFAULT_MAX_LOAD)
    if (!Number.isFinite(maxLoad) || maxLoad <= 0) return yield* refuse(USAGE)
    const faultSeeds = values.get("--fault-seeds")?.split(",")
    if (
      faultSeeds !== undefined &&
      (values.get("--suite") !== "task-convergence" ||
        faultSeeds.some(
          (seed) => !/^(0|[1-9]\d*)$/u.test(seed) || Number(seed) > 0xffffffff,
        ))
    )
      return yield* refuse(
        "--fault-seeds takes unsigned 32-bit integers with --suite task-convergence.",
      )
    const unitFiles = list("--unit-file")
    if (
      unitFiles !== undefined &&
      (unitFiles.length === 0 || values.has("--suite"))
    )
      return yield* refuse(USAGE)
    return {
      suite: values.get("--suite") ?? "all",
      unitFiles,
      faultSeeds,
      harnesses: list("--harness"),
      units: list("--unit"),
      root: values.get("--root"),
      evidence: values.get("--evidence"),
      releaseRoot: values.get("--release-root"),
      homeFrom: values.get("--home-from"),
      maxLoad,
      build: !flags.has("--no-build"),
      keepRoots: flags.has("--keep-roots"),
      gate: flags.has("--gate"),
    }
  })
}

function readText(file: string) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem
    return yield* fs.readFileString(file)
  }).pipe(Effect.mapError(() => refuse(`Could not read ${file}.`)))
}

const malformed = (file: string) => () =>
  refuse(`${file} does not have the form the scenario runner expects.`)

function createdSpaces(scenarios: ReadonlyArray<unknown>) {
  return [
    ...new Set(
      scenarios.flatMap((scenario) => {
        const unit = Schema.decodeUnknownOption(UnitStepsSchema)(scenario)
        return unit._tag === "None"
          ? []
          : unit.value.steps.flatMap((step) => {
              const creation =
                Schema.decodeUnknownOption(SpaceCreationSchema)(step)
              return creation._tag === "None"
                ? []
                : [creation.value.input.input.body.slug]
            })
      }),
    ),
  ]
}

function addressedTo(input: {
  readonly gateway?: string | undefined
  readonly person: string
}) {
  const addressed: Record<string, string> = {}
  if (input.gateway !== undefined && input.gateway !== "first")
    addressed.gateway = input.gateway
  if (input.person !== FIRST_PERSON) addressed.person = input.person
  return addressed
}

function closingUnit(input: {
  readonly suite: string
  readonly vms: ReadonlyArray<string>
  readonly prerequisites: ReadonlyArray<string>
  readonly artifacts: typeof JsonRecordSchema.Type
  readonly spaces: ReadonlyArray<{
    readonly slug: string
    readonly gateway?: string
    readonly person: string
    readonly listed: typeof AttemptPlacesSchema.Type | undefined
    readonly joined: ReadonlyArray<string>
  }>
}) {
  const listing = (
    space: string,
    select: string,
    page: number | undefined,
  ) => ({
    operationId: "task.list",
    input: { query: { spaceSlug: space, attempts: "all" } },
    select,
    ...(page === undefined ? {} : { from: page * CLOSING_TASKS_PER_PAGE }),
  })
  const pagesOf = (
    listed: typeof AttemptPlacesSchema.Type | undefined,
  ): ReadonlyArray<number | undefined> =>
    listed === undefined
      ? [undefined]
      : Array.from(
          {
            length: Math.max(
              1,
              Math.ceil(listed.length / CLOSING_TASKS_PER_PAGE),
            ),
          },
          (_, page) => page,
        )
  const pageTag = (page: number | undefined) =>
    page === undefined ? "" : `-page-${page + 1}`
  const placed = input.spaces.flatMap((space) =>
    (space.listed ?? []).flatMap((task) =>
      task.flatMap((place) => (place === null ? [] : [place])),
    ),
  )
  const unwantedIn = (joined: ReadonlyArray<string>) => [
    ...new Set([
      ...OWN_COMPUTER_PLACES,
      ...placed.filter(
        (place) =>
          place !== SANDBOX_PLACE &&
          place !== UNPLACED_PLACE_ID &&
          !input.vms.includes(place) &&
          !RUNS_NOTHING_PLACES.includes(place) &&
          !joined.includes(place),
      ),
    ]),
  ]
  const checks = input.spaces.flatMap((space, index) => {
    if (space.listed !== undefined && space.listed.length === 0) return []
    const unwanted = unwantedIn(space.joined)
    const ranJoined = space.joined.filter((place) =>
      (space.listed ?? []).some((task) => task.includes(place)),
    )
    const attempts =
      space.listed === undefined
        ? CLOSING_ATTEMPTS_PER_TASK
        : Math.max(0, ...space.listed.map((task) => task.length)) +
          CLOSING_ATTEMPT_MARGIN
    const assertions = Array.from({ length: attempts }, (_, attempt) =>
      unwanted.map((place) => ({
        pointer: `/*/${attempt}/placeId`,
        expect: { noneEquals: place },
      })),
    ).flat()
    return [
      ...pagesOf(space.listed).flatMap((page) => [
        ...Array.from(
          { length: Math.ceil(assertions.length / ASSERTIONS_PER_STEP) },
          (_, part) => ({
            id: `closing-space-${index + 1}${pageTag(page)}-none-outside-${part + 1}`,
            operation: "api.invoke",
            ...addressedTo(space),
            input: listing(space.slug, "/data/task/*/attempts/*/place", page),
            assert: assertions.slice(
              part * ASSERTIONS_PER_STEP,
              (part + 1) * ASSERTIONS_PER_STEP,
            ),
          }),
        ),
        {
          id: `closing-space-${index + 1}${pageTag(page)}-no-further-attempt`,
          operation: "api.invoke",
          ...addressedTo(space),
          input: listing(
            space.slug,
            `/data/task/*/attempts/${attempts}/attemptId`,
            page,
          ),
          assert: [{ pointer: "", expect: { everyEquals: null } }],
        },
      ]),
      ...(ranJoined.length === 0
        ? []
        : [
            {
              id: `closing-space-${index + 1}-joined`,
              operation: "api.invoke",
              ...addressedTo(space),
              input: {
                operationId: "users.me.spaces.joinedPlaces.list",
                input: { path: { spaceSlug: space.slug } },
                select: "/data/places/*/placeId",
              },
              assert: ranJoined.map((place) => ({
                pointer: "",
                expect: { contains: place },
              })),
            },
          ]),
    ]
  })
  const used = input.spaces.flatMap((space) =>
    (space.listed ?? []).flatMap((task, position) => {
      const attempt = task.indexOf(SANDBOX_PLACE)
      return attempt === -1
        ? []
        : [
            {
              slug: space.slug,
              attempt,
              page: Math.floor(position / CLOSING_TASKS_PER_PAGE),
              gateway: space.gateway,
              person: space.person,
            },
          ]
    }),
  )[0]
  return {
    id: CLOSING_UNIT,
    lane: "L2",
    budgetMs: 120_000,
    prerequisites: [
      ...input.prerequisites,
      "Every other unit of this environment has run or the run has ended on a failed unit",
    ],
    artifacts: {
      ...input.artifacts,
      suite: input.suite,
      shows: `Every Task of every Space in this environment is listed, ${CLOSING_TASKS_PER_PAGE} Tasks a page, programs and standing roots included, and no Attempt of any of them ran on ${OWN_COMPUTER_PLACES.join(" or ")} or in any environment but ${[SANDBOX_PLACE, ...input.vms].join(" or ")}${input.vms.length === 0 ? "" : ", the virtual machines its suite declares"}, a machine that joined that Attempt's Space with a token, which the Space's joined places list and a step reads again, or ${RUNS_NOTHING_PLACES.join(" or ")}, which declares that it runs no commands and no tools; an Attempt that was never placed, or ran as ${UNPLACED_PLACE_ID} because its Space had no place, has no environment and is passed over. Where the environment has an Attempt at all, one of them is shown to have run in ${SANDBOX_PLACE}, so the check cannot pass by reading nothing`,
      addedBy:
        "the scenario runner, as the last unit of every environment of every suite, whether or not a unit failed",
      listed: {
        spaces: input.spaces.map((space) => space.slug),
        tasks: input.spaces.reduce(
          (total, space) => total + (space.listed?.length ?? 0),
          0,
        ),
        placedAttempts: placed.length,
      },
      cannotAssert:
        "That every placed Attempt equals the sandbox in one expectation: two wildcard segments give a list of lists. The runner reads the Spaces first and writes one assertion per Attempt position, for the unconfined computer and for any other environment it saw. An environment that runs no commands and no tools is accepted by the declaration its plugin makes, which no Gateway operation shows for an environment that needs no attachment",
      notExercised:
        "The runner's handling of a driver call that gives no result (the environment is still stopped and swept, and the call is named) has not been reached by any run",
    },
    requires: ["harness"],
    steps: [
      ...checks,
      ...(used === undefined
        ? []
        : [
            {
              id: "closing-sandbox-used",
              operation: "api.invoke",
              ...addressedTo(used),
              input: listing(
                used.slug,
                `/data/task/*/attempts/${used.attempt}/place/placeId`,
                used.page,
              ),
              assert: [{ pointer: "", expect: { contains: SANDBOX_PLACE } }],
            },
          ]),
      ...(checks.length === 0 && used === undefined
        ? [
            {
              id: "closing-nothing-to-list",
              operation: "api.invoke",
              input: {
                operationId: "spaces.list",
                input: {},
                select: "/data/spaces",
              },
              assert: [{ pointer: "", expect: { present: true } }],
            },
          ]
        : []),
    ],
  }
}

function oneMinuteLoad() {
  return Math.round((loadavg()[0] ?? 0) * 100) / 100
}

function settledLoad(maxLoad: number, what: string) {
  return Effect.gen(function* () {
    const startedAt = yield* Clock.currentTimeMillis
    let load = oneMinuteLoad()
    if (load > maxLoad)
      yield* Console.log(
        `${what}: the one-minute load is ${load}, above ${maxLoad}; waiting for it to fall.`,
      )
    while (load > maxLoad) {
      if ((yield* Clock.currentTimeMillis) - startedAt > LOAD_WAIT_LIMIT_MS)
        return yield* refuse(
          `${what}: the one-minute load stayed above ${maxLoad} for ${LOAD_WAIT_LIMIT_MS / 60_000} minutes (now ${load}). Nothing was started; pass --max-load to change the limit.`,
        )
      yield* Effect.sleep(LOAD_POLL_MS)
      load = oneMinuteLoad()
    }
    return load
  })
}

function inheritedCommand(
  repoRoot: string,
  command: string,
  args: ReadonlyArray<string>,
) {
  return Effect.scoped(
    Effect.gen(function* () {
      const child = yield* ChildProcess.make(command, [...args], {
        cwd: repoRoot,
        stdin: "ignore",
        stdout: "inherit",
        stderr: "inherit",
      })
      if ((yield* child.exitCode) !== 0)
        yield* refuse(`${command} ${args.join(" ")} failed.`)
    }),
  ).pipe(
    Effect.catchTag("PlatformError", () =>
      Effect.fail(refuse(`Could not start ${command}.`)),
    ),
  )
}

function capturedCommand(input: {
  readonly cwd: string
  readonly command: string
  readonly args: ReadonlyArray<string>
  readonly environment: Readonly<Record<string, string>>
  readonly requireSuccess?: boolean
}) {
  return Effect.scoped(
    Effect.gen(function* () {
      const child = yield* ChildProcess.make(input.command, [...input.args], {
        cwd: input.cwd,
        env: input.environment,
        extendEnv: true,
        stdin: "ignore",
        stdout: "pipe",
        stderr: "inherit",
      })
      const [output, exitCode] = yield* Effect.all(
        [Stream.mkString(Stream.decodeText(child.stdout)), child.exitCode],
        { concurrency: "unbounded" },
      )
      if (input.requireSuccess && exitCode !== 0) {
        return yield* refuse(
          `${input.command} ${input.args.join(" ")} exited with code ${exitCode}.`,
        )
      }
      return output
    }),
  ).pipe(
    Effect.catchTag("PlatformError", () =>
      Effect.fail(refuse(`Could not run ${input.command}.`)),
    ),
  )
}

function buildArtifacts(
  repoRoot: string,
  build: boolean,
  givenRelease: string | undefined,
) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem
    const path = yield* Path
    if (build) {
      yield* inheritedCommand(repoRoot, "bunx", [
        "--bun",
        "turbo",
        "run",
        "build",
        "--filter=@outer/product-outer...",
        "--filter=@outer/web",
        "--output-logs=errors-only",
      ])
      yield* inheritedCommand(repoRoot, "bun", [
        "run",
        "--cwd",
        "products/outer",
        "prepare:plugins",
      ])
    }
    if (givenRelease !== undefined) {
      const given = path.resolve(givenRelease)
      if (
        !(yield* fs
          .exists(path.join(given, "manifest/release-catalog.json"))
          .pipe(Effect.orElseSucceed(() => false)))
      )
        return yield* refuse(
          `${given} holds no compiled Gateway release: it has no manifest/release-catalog.json.`,
        )
      return given
    }
    const output = yield* capturedCommand({
      cwd: repoRoot,
      command: "bun",
      args: ["products/outer/scripts/host-runtime-release.mjs"],
      environment: {},
    })
    const releaseRoot = output.trim().split("\n").at(-1) ?? ""
    if (
      releaseRoot === "" ||
      !(yield* fs.exists(releaseRoot).pipe(Effect.orElseSucceed(() => false)))
    )
      return yield* refuse(
        "The compiled Gateway release for this computer could not be prepared.",
      )
    return releaseRoot
  })
}

function readUnit(file: string, text: string) {
  return Effect.gen(function* () {
    const path = yield* Path
    let record = yield* Schema.decodeUnknownEffect(
      Schema.fromJsonString(JsonRecordSchema),
    )(text).pipe(Effect.mapError(malformed(file)))
    if (record["template"] !== undefined) {
      const instance = yield* Schema.decodeUnknownEffect(
        TemplateInstanceSchema,
      )(record).pipe(Effect.mapError(malformed(file)))
      const templateFile = path.join(
        path.dirname(file),
        `${instance.template}.json`,
      )
      const template = yield* Schema.decodeUnknownEffect(
        Schema.fromJsonString(JsonRecordSchema),
      )(yield* readText(templateFile)).pipe(
        Effect.mapError(malformed(templateFile)),
      )
      if (template["template"] !== undefined)
        return yield* refuse(
          `${templateFile} must hold a journey, not an instance.`,
        )
      const missing = templateParameters(template).find(
        (name) => !Object.hasOwn(instance.substitutions, name),
      )
      if (missing !== undefined)
        return yield* refuse(`${file} has no substitution for ${missing}.`)
      const expanded = yield* Schema.decodeUnknownEffect(JsonRecordSchema)(
        substituteTemplate(template, instance.substitutions),
      )
      if (expanded["id"] !== instance.id)
        return yield* refuse(`${file} expands to a different unit id.`)
      const requires = yield* Schema.decodeUnknownEffect(
        Schema.Array(Schema.String),
      )(expanded["requires"] ?? [])
      record = {
        ...expanded,
        requires: [...new Set([...requires, ...(instance.requires ?? [])])],
      }
    }
    const identity = yield* Schema.decodeUnknownEffect(UnitIdentitySchema)(
      record,
    ).pipe(Effect.mapError(malformed(file)))
    return { record, identity }
  })
}

function selectPointer(value: Schema.Json, pointer: string): Schema.Json {
  let current = value
  for (const segment of pointer === "" ? [] : pointer.slice(1).split("/")) {
    if (Array.isArray(current)) current = current[Number(segment)] ?? null
    else if (Schema.is(JsonRecordSchema)(current))
      current = current[segment] ?? null
    else return null
  }
  return current
}

function reportedObservations(reportFile: string) {
  return readText(reportFile).pipe(
    Effect.orElseSucceed(() => ""),
    Effect.map((text) => {
      if (reportFile.endsWith(".recording.jsonl"))
        return text.split("\n").flatMap((line) => {
          const observation = Schema.decodeUnknownOption(
            Schema.fromJsonString(RecordedObservationSchema),
          )(line)
          return observation._tag === "Some" ? [observation.value.event] : []
        })
      const report = Schema.decodeUnknownOption(
        Schema.fromJsonString(ReportedObservationsSchema),
      )(text)
      return report._tag === "Some" ? report.value.observations : []
    }),
  )
}

function stepResult(
  observations: (typeof ReportedObservationsSchema.Type)["observations"],
  unit: string,
  step: string,
) {
  const reached = observations.findLastIndex((observation) => {
    const checkpoint = Schema.decodeUnknownOption(ReachedCheckpointSchema)(
      observation.value,
    )
    return (
      observation.kind === "checkpoint_reached" &&
      checkpoint._tag === "Some" &&
      checkpoint.value.scenarioId === unit &&
      checkpoint.value.name === step
    )
  })
  if (reached === -1) return undefined
  return observations
    .slice(0, reached)
    .flatMap((observation) => {
      const operation = Schema.decodeUnknownOption(ObservedOperationSchema)(
        observation.value,
      )
      return observation.kind === "operation_observed" &&
        operation._tag === "Some" &&
        operation.value.operation !== "scenario.checkpoint"
        ? [operation.value.result]
        : []
    })
    .at(-1)
}

function reportedValues(input: {
  readonly reportFile: string
  readonly unit: string
  readonly artifacts: typeof JsonRecordSchema.Type
}) {
  return Effect.gen(function* () {
    const wanted = Schema.decodeUnknownOption(UnitReportsSchema)(
      input.artifacts,
    )
    if (wanted._tag === "None") return []
    const observations = yield* reportedObservations(input.reportFile)
    return wanted.value.reports.map((entry) => {
      const observed = stepResult(observations, input.unit, entry.step)
      return observed === undefined
        ? `${entry.label}: not in the retained report`
        : `${entry.label}: ${JSON.stringify(selectPointer(observed, entry.pointer))}`
    })
  })
}

function leftoverProcesses(repoRoot: string, environmentRoot: string) {
  return Effect.gen(function* () {
    const commands = yield* capturedCommand({
      cwd: repoRoot,
      command: "ps",
      args: ["-axww", "-o", "pid=,command="],
      environment: {},
      requireSuccess: true,
    })
    const workingDirectories = yield* capturedCommand({
      cwd: repoRoot,
      command: "lsof",
      args: ["-d", "cwd", "-F", "pn"],
      environment: {},
      requireSuccess: true,
    }).pipe(Effect.orElseSucceed(() => ""))
    const inside = new Set<number>()
    let owner = Number.NaN
    for (const line of workingDirectories.split("\n")) {
      if (line.startsWith("p")) owner = Number(line.slice(1))
      else if (
        Number.isInteger(owner) &&
        owner > 0 &&
        (line === `n${environmentRoot}` ||
          line.startsWith(`n${environmentRoot}/`))
      ) {
        inside.add(owner)
      }
    }
    const escapedRoot = environmentRoot.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")
    const rootBoundary = new RegExp(
      `(?:^|[\\s"'=:])${escapedRoot}(?:$|[\\s"'/:])`,
      "u",
    )
    const found = commands.split("\n").flatMap((line) => {
      const trimmed = line.trim()
      if (!trimmed) return []
      const pid = Number(trimmed.split(/\s+/u)[0])
      return Number.isInteger(pid) &&
        pid > 0 &&
        pid !== process.pid &&
        (rootBoundary.test(trimmed) || inside.has(pid))
        ? [{ pid, command: trimmed.slice(0, 200) }]
        : []
    })
    for (const leftover of found)
      yield* Effect.try(() => process.kill(leftover.pid, "SIGTERM")).pipe(
        Effect.ignore,
      )
    if (found.length > 0) yield* Effect.sleep("2 seconds")
    for (const leftover of found)
      yield* Effect.try(() => process.kill(leftover.pid, "SIGKILL")).pipe(
        Effect.ignore,
      )
    return found.map((leftover) => leftover.command)
  })
}

function removeEnvironmentRoot(input: {
  readonly repoRoot: string
  readonly runRoot: string
  readonly environmentRoot: string
}) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem
    if (
      input.environmentRoot.startsWith(`${input.runRoot}/`) &&
      (yield* fs.exists(input.environmentRoot))
    ) {
      const entries = yield* fs.readDirectory(input.environmentRoot)
      yield* Console.log(
        `Removing ${input.environmentRoot} (${entries.join(", ")})`,
      )
      yield* inheritedCommand(input.repoRoot, "chmod", [
        "-R",
        "u+w",
        input.environmentRoot,
      ]).pipe(Effect.ignore)
      yield* fs.remove(input.environmentRoot, { recursive: true, force: true })
    }
  }).pipe(
    Effect.catchTag("PlatformError", () =>
      Effect.fail(refuse(`Could not remove ${input.environmentRoot}.`)),
    ),
  )
}

function runHarnessSuite(input: {
  readonly repoRoot: string
  readonly releaseRoot: string
  readonly runRoot: string
  readonly evidence: string
  readonly harness: string
  readonly label: string
  readonly parts: ReadonlyArray<SuitePart>
  readonly spans: boolean
  readonly backups: boolean
  readonly sites: ReadonlyArray<string>
  readonly networks: SuiteNetworks
  readonly vms: ReadonlyArray<string>
  readonly homeFrom: string | undefined
  readonly configure: string | undefined
  readonly selected: ReadonlyArray<string> | undefined
  readonly keepRoots: boolean
  readonly maxLoad: number
  readonly nextRoot: () => string
  readonly ran: Map<string, RanUnit>
}) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem
    const path = yield* Path
    const pluginScenarios = path.join(
      input.repoRoot,
      "capabilities/plugins",
      input.harness,
      "scenarios",
    )
    const harnessFile = path.join(pluginScenarios, "harness.json")
    const harness = yield* Schema.decodeUnknownEffect(
      Schema.fromJsonString(HarnessFileSchema),
    )(yield* readText(harnessFile)).pipe(
      Effect.mapError(malformed(harnessFile)),
    )
    const configure =
      input.configure === undefined
        ? harness.configure
        : (yield* readUnit(
            input.configure,
            yield* readText(
              path.join(
                input.repoRoot,
                "products/outer/scenarios",
                `${input.configure}.json`,
              ),
            ),
          )).record
    const configureIdentity = yield* Schema.decodeUnknownEffect(
      UnitIdentitySchema,
    )(configure).pipe(Effect.mapError(malformed(harnessFile)))
    const compose = (unit: {
      readonly record: typeof JsonRecordSchema.Type
      readonly identity: typeof UnitIdentitySchema.Type
    }) => ({
      ...Object.fromEntries(
        Object.entries(unit.record).filter(
          ([key]) => !RUNNER_ONLY_KEYS.includes(key),
        ),
      ),
      prerequisites: [...harness.prerequisites, ...unit.identity.prerequisites],
      artifacts: { ...harness.artifacts, ...unit.identity.artifacts },
    })
    const sources = input.parts
      .flatMap((part) => [
        ...(harness.units[part.suite] ?? []).map((id) => ({
          part,
          id,
          file: path.join(pluginScenarios, `${id}.json`),
        })),
        ...part.suiteUnits.map((entry) => {
          const borrowed = entry.includes("/")
          return {
            part,
            id: borrowed ? entry.slice(entry.indexOf("/") + 1) : entry,
            file: path.join(
              input.repoRoot,
              "products/outer/scenarios",
              borrowed
                ? `${entry}.json`
                : path.join(part.suite, `${entry}.json`),
            ),
          }
        }),
        ...part.unitFiles.map((file) => ({
          part,
          id: path.basename(file, ".json"),
          file: path.resolve(file),
        })),
      ])
      .filter(
        (source) =>
          input.selected === undefined || input.selected.includes(source.id),
      )
    const verdicts: Array<Verdict> = []
    const repeated: Array<RepeatedUnit> = []
    const leftovers: Array<string> = []
    const loads: Array<{ readonly start: number; readonly end: number }> = []
    let round = 0
    const record = (
      suite: string,
      unit: string,
      verdict: Verdict["verdict"],
      detail: string,
      notes: ReadonlyArray<string> = [],
    ) =>
      verdicts.push({
        harness: input.harness,
        suite,
        environment: round,
        unit,
        verdict,
        detail,
        notes,
      })
    const units: Array<LoadedUnit> = []
    const setups = new Map<string, LoadedUnit>()
    for (const source of sources) {
      const suite = source.part.suite
      const reason = harness.unsupported[`${suite}/${source.id}`]
      if (reason !== undefined) {
        record(suite, source.id, "unsupported", reason)
        continue
      }
      const text = yield* readText(source.file)
      const trials =
        source.part.trials === undefined || !text.includes(TRIAL_PLACEHOLDER)
          ? [undefined]
          : Array.from({ length: source.part.trials }, (_, index) =>
              String(index + 1).padStart(2, "0"),
            )
      for (const trial of trials) {
        const unit = yield* readUnit(
          source.file,
          trial === undefined
            ? text
            : text.replaceAll(TRIAL_PLACEHOLDER, trial),
        )
        if (
          unit.identity.id !==
          (trial === undefined ? source.id : `${source.id}-${trial}`)
        )
          return yield* refuse(
            `${source.file} must hold the unit ${source.id}.`,
          )
        const ranKey = `${input.harness} ${source.file} ${trial ?? ""}`
        const first = input.ran.get(ranKey)
        if (first !== undefined) {
          repeated.push({
            harness: input.harness,
            suite,
            unit: unit.identity.id,
            first,
          })
          continue
        }
        input.ran.set(ranKey, { suite, unit: unit.identity.id })
        if (
          unit.identity.setup !== undefined &&
          !setups.has(unit.identity.setup)
        ) {
          const setupFile = path.join(
            input.repoRoot,
            "products/outer/scenarios",
            `${unit.identity.setup}.json`,
          )
          const setup = yield* readUnit(setupFile, yield* readText(setupFile))
          if (setup.identity.setup !== undefined)
            return yield* refuse(
              "A scenario setup must be one named unit, without another setup.",
            )
          setups.set(unit.identity.setup, {
            ...setup,
            suite,
            ...unitBindings(setup.record),
          })
        }
        units.push({ ...unit, suite, ...unitBindings(unit.record) })
      }
    }
    const setupUnits = new Set(setups.values())
    const failedSetups = new Set<LoadedUnit>()
    const makers = new Map(
      [...setupUnits, ...units].flatMap((unit) =>
        [...unit.made].map((name) => [name, unit.identity.id] as const),
      ),
    )
    const configureMade = unitBindings(configure).made
    const configureSteps =
      Schema.decodeUnknownOption(ConfigureStepsSchema)(configure)
    const configureRetain = new Map(
      configureSteps._tag === "None"
        ? []
        : configureSteps.value.steps.flatMap((step) =>
            step.retain === undefined ? [] : [[step.id, step.retain] as const],
          ),
    )
    const outcomeOf = (unit: string) =>
      verdicts.findLast((verdict) => verdict.unit === unit)?.verdict
    const unmet = (name: string) => {
      const maker = makers.get(name)
      if (maker === undefined)
        return `it needs ${name}, which no unit of this run makes`
      const outcome = outcomeOf(maker)
      return `it needs ${name} from ${maker}, which ${
        outcome === "failed"
          ? "failed"
          : outcome === "passed"
            ? "ran in an earlier environment"
            : outcome === "not_run"
              ? "did not run"
              : "is not in this run"
      }`
    }
    const runnable = (candidates: ReadonlyArray<LoadedUnit>) => {
      const available = new Set([...RUNNER_BINDINGS, ...configureMade])
      const kept: Array<LoadedUnit> = []
      for (const unit of candidates) {
        const missing = unit.needs.find((name) => !available.has(name))
        if (missing !== undefined) {
          record(unit.suite, unit.identity.id, "not_run", unmet(missing))
          continue
        }
        kept.push(unit)
        for (const name of unit.made) available.add(name)
      }
      return kept
    }
    const home = input.parts[0]?.suite ?? input.label
    const recordings: Array<string> = []
    let queue: ReadonlyArray<LoadedUnit> = units
    while (queue.length > 0) {
      const share = environmentShare(queue)
      queue = share.later
      const remaining = runnable(
        withSetups({ units: share.now, setups, failed: failedSetups }),
      )
      if (remaining.every((unit) => setupUnits.has(unit))) continue
      round += 1
      const tag = `${input.harness}-${input.label}-${round}`
      const startLoad = yield* settledLoad(input.maxLoad, tag)
      const environmentRoot = input.nextRoot()
      const startFile = path.join(input.evidence, `${tag}.start.json`)
      const closingFile = path.join(input.evidence, `${tag}.closing.json`)
      const recordingFile = path.join(input.evidence, `${tag}.recording.jsonl`)
      const reportFile = path.join(input.evidence, `${tag}.report.json`)
      recordings.push(recordingFile)
      const batches = yield* runBatches(remaining)
      const scheduled = batches.flat()
      const configureScenario = compose({
        record: configure,
        identity: configureIdentity,
      })
      const composed = batches.map((batch, index) => [
        ...(index === 0 ? [configureScenario] : []),
        ...batch.map(compose),
      ])
      const documents = batches.map((_, index) => ({
        file: path.join(
          input.evidence,
          index === 0 ? `${tag}.run.json` : `${tag}.run-${index + 1}.json`,
        ),
        report: path.join(
          input.evidence,
          index === 0
            ? `${tag}.units.report.json`
            : `${tag}.units-${index + 1}.report.json`,
        ),
      }))
      const carriedNames = [
        ...new Set(
          batches
            .slice(1)
            .flat()
            .flatMap((unit) => unit.needs)
            .filter((name) => configureMade.has(name)),
        ),
      ]
      const closing =
        round === 1 ? CLOSING_UNIT : `${CLOSING_UNIT} (environment ${round})`
      const bindings = {
        harness: harness.bindings,
        run: { root: environmentRoot },
      }
      const written = (file: string, document: string) =>
        fs
          .writeFileString(file, `${document}\n`)
          .pipe(Effect.mapError(() => refuse(`Could not write ${file}.`)))
      yield* written(
        startFile,
        JSON.stringify(
          {
            ...harness.environment,
            spans: input.spans,
            backups: input.backups
              ? { everySeconds: SUITE_BACKUP_EVERY_SECONDS }
              : undefined,
            sites: input.sites,
            outsideHosts: PACKAGE_DOWNLOAD_HOSTS,
            networkOptions: input.networks.networkOptions,
            tailnet: input.networks.tailnet,
            homeFrom: input.homeFrom,
            root: environmentRoot,
            output: recordingFile,
          },
          null,
          2,
        ),
      )
      yield* Console.log(
        `${tag}: running ${scheduled.length} unit(s) in ${batches.length} batch(es) in ${environmentRoot} (one-minute load ${startLoad})`,
      )
      const driver = (args: ReadonlyArray<string>, handle?: string) =>
        capturedCommand({
          cwd: input.repoRoot,
          command: "bun",
          args: [
            "--conditions=development",
            "products/outer/src/entrypoint.ts",
            ...args,
          ],
          environment: {
            OUTER_GATEWAY_EXECUTABLE_RELEASE_ROOT: input.releaseRoot,
            ...(handle === undefined ? {} : { OUTER_ENV_HANDLE: handle }),
          },
        })
      const runResult = (output: string) =>
        output
          .trim()
          .split("\n")
          .flatMap((line) => {
            const result = Schema.decodeUnknownOption(
              Schema.fromJsonString(RunResultSchema),
            )(line)
            return result._tag === "Some" ? [result.value] : []
          })[0]
      const configureValues = (reportFile: string) =>
        reportedObservations(reportFile).pipe(
          Effect.map((observations) =>
            Object.fromEntries(
              carriedNames.flatMap((name) => {
                const result = stepResult(
                  observations,
                  configureIdentity.id,
                  name,
                )
                const retain = configureRetain.get(name)
                return result === undefined
                  ? []
                  : [
                      [
                        name,
                        retain === undefined
                          ? result
                          : selectPointer(result, retain),
                      ] as const,
                    ]
              }),
            ),
          ),
        )
      const started =
        (yield* driver(["env", "start", "--input", `@${startFile}`]))
          .trim()
          .split("\n")
          .at(-1) ?? ""
      const handle =
        Schema.decodeUnknownOption(
          Schema.fromJsonString(EnvironmentHandleSchema),
        )(started)._tag === "Some"
          ? started
          : undefined
      const swept = Effect.gen(function* () {
        if (handle !== undefined)
          yield* driver(
            ["env", "stop", "--input", JSON.stringify({ report: reportFile })],
            handle,
          ).pipe(Effect.ignore)
        const foundLeftovers = yield* leftoverProcesses(
          input.repoRoot,
          environmentRoot,
        ).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
        leftovers.push(...foundLeftovers)
        if (!input.keepRoots)
          yield* removeEnvironmentRoot({
            repoRoot: input.repoRoot,
            runRoot: input.runRoot,
            environmentRoot,
          }).pipe(Effect.ignore)
      })
      const environment = yield* Effect.gen(function* () {
        if (handle === undefined) {
          yield* written(
            path.join(input.evidence, `${tag}.startup-error.json`),
            started,
          )
          return {
            units: undefined,
            unrun: scheduled,
            closing: undefined,
            thrown: `The driver call env start gave no environment: ${started.slice(-300)}`,
          }
        }
        const completed: Array<string> = []
        let failed: (typeof RunResultSchema.Type)["failed"] = null
        let unrun: ReadonlyArray<LoadedUnit> = []
        let silent: string | undefined
        let carried: Record<string, Schema.Json> = {}
        for (const index of batches.keys()) {
          const document = documents[index]
          if (document === undefined) break
          yield* written(
            document.file,
            JSON.stringify(
              {
                report: document.report,
                bindings: { ...bindings, ...carried },
                scenarios: composed[index] ?? [],
              },
              null,
              2,
            ),
          )
          const output = yield* driver(
            ["scenario", "run", "--input", `@${document.file}`],
            handle,
          )
          const result = runResult(output)
          if (result === undefined) {
            silent = output
            unrun = batches.slice(index).flat()
            break
          }
          completed.push(...result.completed)
          if (result.failed !== null) {
            failed = result.failed
            break
          }
          if (index === 0 && batches.length > 1)
            carried = yield* configureValues(document.report)
        }
        const read = (
          operation: string,
          query: string,
          select: string,
          gateway: string,
          person: string,
          from?: number,
        ) =>
          driver(
            [
              "api",
              "invoke",
              operation,
              "--input",
              query,
              "--select",
              select,
              ...(from === undefined ? [] : ["--from", String(from)]),
              "--gateway",
              gateway,
              "--person",
              person,
            ],
            handle,
          ).pipe(Effect.map((output) => output.trim().split("\n").at(-1) ?? ""))
        const listedTasks = (slug: string, gateway: string, person: string) =>
          Effect.gen(function* () {
            const listed: Array<typeof AttemptPlacesSchema.Type> = []
            for (let from = 0; ; from += CLOSING_TASKS_PER_PAGE) {
              const page = Schema.decodeUnknownOption(
                Schema.fromJsonString(AttemptPlacesSchema),
              )(
                yield* read(
                  "task.list",
                  JSON.stringify({
                    query: { spaceSlug: slug, attempts: "all" },
                  }),
                  "/data/task/*/attempts/*/place/placeId",
                  gateway,
                  person,
                  from,
                ),
              )
              if (page._tag === "None") return undefined
              listed.push(page.value)
              if (page.value.length < CLOSING_TASKS_PER_PAGE)
                return listed.flat()
            }
          })
        const listing = yield* driver(["env", "gateways"], handle)
        const gateways = yield* Schema.decodeUnknownEffect(
          Schema.fromJsonString(GatewayListingSchema),
        )(listing.trim().split("\n").at(-1) ?? "").pipe(
          Effect.mapError(() =>
            refuse(
              `The closing unit could not enumerate the environment's Gateways: ${listing.trim().slice(-400)}`,
            ),
          ),
        )
        const spaces = (yield* Effect.forEach(gateways.gateways, (gateway) =>
          Effect.gen(function* () {
            yield* driver(
              [
                "env",
                "freeze",
                "--gateway",
                gateway.name,
                "--input",
                JSON.stringify({ state: "thawed" }),
              ],
              handle,
            )
            if (
              gateways.gateways.length > 1 &&
              gateway.status.processes.every(
                (process) => process.state === "exited",
              )
            )
              yield* driver(
                ["env", "restart", "--gateway", gateway.name],
                handle,
              )
            else if (gateway.status.update !== null)
              yield* driver(
                [
                  "env",
                  "restart",
                  "--gateway",
                  gateway.name,
                  "--input",
                  JSON.stringify({ update: "rolled-back" }),
                ],
                handle,
              )
            return (yield* Effect.forEach(gateway.status.persons, (person) =>
              Effect.gen(function* () {
                const slugs = Schema.decodeUnknownOption(
                  Schema.fromJsonString(SpaceSlugsSchema),
                )(
                  yield* read(
                    "spaces.list",
                    "{}",
                    "/data/spaces/*/slug",
                    gateway.name,
                    person,
                  ),
                )
                if (
                  slugs._tag === "None" &&
                  (gateways.gateways.length > 1 || person !== FIRST_PERSON)
                )
                  return yield* refuse(
                    `The closing unit could not enumerate the Spaces ${person} reads on ${gateway.name}.`,
                  )
                return yield* Effect.forEach(
                  slugs._tag === "Some"
                    ? slugs.value
                    : createdSpaces(composed.flat()),
                  (slug) =>
                    Effect.gen(function* () {
                      const listed = yield* listedTasks(
                        slug,
                        gateway.name,
                        person,
                      )
                      const joined = Schema.decodeUnknownOption(
                        Schema.fromJsonString(JoinedPlaceIdsSchema),
                      )(
                        yield* read(
                          "users.me.spaces.joinedPlaces.list",
                          JSON.stringify({ path: { spaceSlug: slug } }),
                          "/data/places/*/placeId",
                          gateway.name,
                          person,
                        ),
                      )
                      return {
                        slug,
                        gateway: gateway.name,
                        person,
                        listed,
                        joined: joined._tag === "Some" ? joined.value : [],
                      }
                    }),
                )
              }),
            )).flat()
          }),
        )).flat()
        yield* written(
          closingFile,
          JSON.stringify(
            {
              report: path.join(input.evidence, `${tag}.closing.report.json`),
              bindings,
              scenarios: [
                closingUnit({
                  suite: input.label,
                  vms: input.vms,
                  prerequisites: harness.prerequisites,
                  artifacts: harness.artifacts,
                  spaces,
                }),
              ],
            },
            null,
            2,
          ),
        )
        const closingOutput = yield* driver(
          ["scenario", "run", "--input", `@${closingFile}`],
          handle,
        )
        const closed = runResult(closingOutput)
        const nothingRan =
          silent !== undefined && unrun.length === scheduled.length
        return {
          units: nothingRan ? undefined : { completed, failed },
          unrun,
          closing: closed,
          thrown:
            silent !== undefined
              ? `The driver call scenario run for the units gave no result: ${silent.trim().slice(-300)}`
              : closed === undefined
                ? `The driver call scenario run for the closing unit gave no result: ${closingOutput.trim().slice(-300)}`
                : undefined,
        }
      }).pipe(Effect.ensuring(swept))
      loads.push({ start: startLoad, end: oneMinuteLoad() })
      const decoded = environment.units
      const closed = environment.closing
      const recordClosing = () =>
        closed === undefined
          ? record(
              home,
              closing,
              "not_run",
              environment.thrown ?? "The closing unit gave no result.",
            )
          : closed.completed.includes(CLOSING_UNIT)
            ? record(home, closing, "passed", "")
            : record(
                home,
                closing,
                "failed",
                closed.failed === null
                  ? "The closing unit did not complete."
                  : `at ${closed.failed.checkpoint}: ${closed.failed.message}`,
              )
      if (decoded === undefined) {
        for (const unit of scheduled)
          record(
            unit.suite,
            unit.identity.id,
            "not_run",
            environment.thrown ?? "The scenario run gave no result.",
          )
        recordClosing()
        continue
      }
      const completed = scheduled.filter((unit) =>
        decoded.completed.includes(unit.identity.id),
      )
      for (const unit of completed)
        record(
          unit.suite,
          unit.identity.id,
          "passed",
          "",
          yield* reportedValues({
            reportFile: recordingFile,
            unit: unit.identity.id,
            artifacts: unit.identity.artifacts,
          }),
        )
      const failed = decoded.failed
      if (failed === null) {
        for (const unit of environment.unrun)
          record(
            unit.suite,
            unit.identity.id,
            "not_run",
            environment.thrown ?? "The scenario run gave no result.",
          )
        recordClosing()
        continue
      }
      const failedAt = scheduled.findIndex(
        (unit) => unit.identity.id === failed.scenarioId,
      )
      if (failedAt === -1) {
        for (const unit of scheduled.slice(completed.length))
          record(
            unit.suite,
            unit.identity.id,
            "not_run",
            `${failed.scenarioId} failed at ${failed.checkpoint}: ${failed.message}`,
          )
        recordClosing()
        continue
      }
      const failedUnit = scheduled[failedAt]
      record(
        failedUnit?.suite ?? home,
        failed.scenarioId,
        "failed",
        `at ${failed.checkpoint}: ${failed.message}`,
        failedUnit === undefined
          ? []
          : yield* reportedValues({
              reportFile: recordingFile,
              unit: failed.scenarioId,
              artifacts: failedUnit.identity.artifacts,
            }),
      )
      if (failedUnit !== undefined && setupUnits.has(failedUnit))
        failedSetups.add(failedUnit)
      recordClosing()
      queue = [
        ...scheduled
          .slice(failedAt + 1)
          .filter((unit) => !setupUnits.has(unit)),
        ...queue,
      ]
    }
    return {
      verdicts,
      repeated,
      leftovers,
      recordings,
      selectedUnits: sources.map((source) => source.id),
      loads,
    }
  })
}

function seriesTiming(input: {
  readonly harness: string
  readonly suite: string
  readonly recordings: ReadonlyArray<string>
  readonly series: string
  readonly expected: number
  readonly p95LimitMs: number
}) {
  return Effect.gen(function* () {
    const path = yield* Path
    const read = yield* Effect.forEach(input.recordings, (recording) =>
      readText(recording).pipe(
        Effect.map((text) => {
          const lines = text.split("\n")
          const timings = lines.flatMap((line) => {
            const recorded = Schema.decodeUnknownOption(
              Schema.fromJsonString(RecordedObservationSchema),
            )(line)
            if (recorded._tag === "None") return []
            const decoded = Schema.decodeUnknownOption(TimingObservationSchema)(
              recorded.value.event,
            )
            return decoded._tag === "Some" &&
              decoded.value.value.result.series === input.series
              ? [decoded.value.value.result]
              : []
          })
          const footer = lines.flatMap((line) => {
            const decoded = Schema.decodeUnknownOption(
              Schema.fromJsonString(RecordingFooterSchema),
            )(line)
            return decoded._tag === "Some" ? [decoded.value] : []
          })[0]
          const name = path.basename(recording)
          const loss =
            footer === undefined
              ? `the recording ${name} has no footer, so it did not close`
              : footer.reason === "size_limit"
                ? `the recording ${name} reached its size limit`
                : footer.dropped > 0
                  ? `the recording ${name} dropped ${footer.dropped} observation(s)`
                  : undefined
          return { timing: timings.at(-1), loss }
        }),
        Effect.orElseSucceed(() => ({
          timing: undefined,
          loss: `the recording ${path.basename(recording)} could not be read`,
        })),
      ),
    )
    const timing = read
      .flatMap((entry) => (entry.timing === undefined ? [] : [entry.timing]))
      .at(-1)
    const losses = read.flatMap((entry) =>
      entry.loss === undefined ? [] : [entry.loss],
    )
    const lost =
      timing === undefined && losses.length > 0
        ? `${losses.join("; ")}, and none of the recordings holds an env.timing result for the ${input.series} series`
        : null
    const missing =
      timing === undefined && lost === null
        ? input.recordings.length === 0
          ? "no environment ran"
          : `no unit in this run read the ${input.series} series`
        : null
    const p95Ms = timing?.elapsedMs?.p95 ?? null
    const samples = timing?.samples ?? 0
    const reusedWorkers = timing?.workers.reused ?? 0
    return {
      harness: input.harness,
      suite: input.suite,
      series: input.series,
      samples,
      expected: input.expected,
      reusedWorkers,
      reading: timing?.reading ?? "unavailable",
      unavailable: lost ?? missing,
      lost: lost !== null,
      losses: losses.length === 0 ? null : losses.join("; "),
      p50Ms: timing?.elapsedMs?.p50 ?? null,
      p95Ms,
      p95LimitMs: input.p95LimitMs,
      verdict:
        p95Ms === null ||
        samples !== input.expected ||
        reusedWorkers !== input.expected ||
        timing?.reading !== "without_trace_export"
          ? "no_verdict"
          : p95Ms <= input.p95LimitMs
            ? "met"
            : "not_met",
    } satisfies Measure
  })
}

function plannedRuns(input: {
  readonly repoRoot: string
  readonly suite: string
  readonly harnesses: ReadonlyArray<string> | undefined
}) {
  return Effect.gen(function* () {
    const path = yield* Path
    const suitesFile = path.join(
      input.repoRoot,
      "products/outer/scenarios/suites.json",
    )
    const declared = yield* Schema.decodeUnknownEffect(
      Schema.fromJsonString(SuitesFileSchema),
    )(yield* readText(suitesFile)).pipe(Effect.mapError(malformed(suitesFile)))
    const every = input.suite === "all"
    const plan = []
    for (const name of every
      ? Object.keys(declared.suites)
      : input.suite.split(",").filter((entry) => entry !== "")) {
      const suite = declared.suites[name]
      if (suite === undefined)
        return yield* refuse(`${suitesFile} declares no suite named ${name}.`)
      if (input.suite === "all" && suite.manual === true) continue
      if (suite.environment !== undefined && suite.measure !== undefined)
        return yield* refuse(
          `The ${name} suite measures a series, so it cannot share the ${suite.environment} environment.`,
        )
      const harnesses = (input.harnesses ?? suite.harnesses).filter(
        (harness) => !every || suite.harnesses.includes(harness),
      )
      const unlisted = harnesses.find(
        (harness) => !suite.harnesses.includes(harness),
      )
      if (unlisted !== undefined)
        return yield* refuse(
          `The ${name} suite does not list the harness ${unlisted}.`,
        )
      for (const harness of harnesses) plan.push({ name, harness, suite })
    }
    return plan
  })
}

function environmentGroups(
  plan: ReadonlyArray<{
    readonly name: string
    readonly harness: string
    readonly suite: PlannedSuite
  }>,
) {
  return Effect.gen(function* () {
    const groups: Array<{
      readonly harness: string
      readonly environment: string | undefined
      readonly label: string
      readonly spans: boolean
      readonly backups: boolean
      readonly sites: ReadonlyArray<string>
      readonly networks: SuiteNetworks
      readonly vms: ReadonlyArray<string>
      readonly entries: Array<(typeof plan)[number]>
    }> = []
    for (const entry of plan) {
      const shared = entry.suite.environment
      const spans = entry.suite.spans === true
      const backups = entry.suite.backups === true
      const sites = entry.suite.sites ?? []
      const networks = suiteNetworks(entry.suite)
      const vms = entry.suite.vms ?? []
      const group =
        shared === undefined
          ? undefined
          : groups.find(
              (candidate) =>
                candidate.harness === entry.harness &&
                candidate.environment === shared,
            )
      if (group === undefined) {
        groups.push({
          harness: entry.harness,
          environment: shared,
          label: shared ?? entry.name,
          spans,
          backups,
          sites,
          networks,
          vms,
          entries: [entry],
        })
        continue
      }
      if (group.spans !== spans)
        return yield* refuse(
          `The suites of the ${group.label} environment must all export spans or none: ${entry.name} differs.`,
        )
      if (group.backups !== backups)
        return yield* refuse(
          `The suites of the ${group.label} environment must all take backups or none: ${entry.name} differs.`,
        )
      if (group.sites.join(",") !== sites.join(","))
        return yield* refuse(
          `The suites of the ${group.label} environment must all serve the same sites: ${entry.name} differs.`,
        )
      if (
        group.networks.networkOptions !== networks.networkOptions ||
        group.networks.tailnet !== networks.tailnet
      )
        return yield* refuse(
          `The suites of the ${group.label} environment must all start with the same network options and tailnet: ${entry.name} differs.`,
        )
      if (group.vms.join(",") !== vms.join(","))
        return yield* refuse(
          `The suites of the ${group.label} environment must all run in the same virtual machines: ${entry.name} differs.`,
        )
      if (group.entries[0]?.suite.configure !== entry.suite.configure)
        return yield* refuse(
          `The suites of the ${group.label} environment must use the same configure unit: ${entry.name} differs.`,
        )
      group.entries.push(entry)
    }
    return groups
  })
}

function environmentHome(
  groups: ReadonlyArray<{
    readonly label: string
    readonly vms: ReadonlyArray<string>
  }>,
  options: {
    readonly homeFrom: string | undefined
    readonly releaseRoot: string | undefined
  },
) {
  return Effect.gen(function* () {
    const path = yield* Path
    const needsVm = groups.find((group) => group.vms.length > 0)
    if (
      needsVm !== undefined &&
      (options.homeFrom === undefined || options.releaseRoot === undefined)
    )
      return yield* refuse(
        `The ${needsVm.label} suite runs Tasks in ${needsVm.vms.join(" and ")}, so it needs --release-root, a compiled Gateway release that carries a Linux runtime, and --home-from, a home holding that virtual machine's installed release; bun run --cwd products/outer apple-vm-rig -- --output <empty folder in /private/tmp> makes both, as docs/verification/features/places.md says.`,
      )
    return options.homeFrom === undefined
      ? undefined
      : path.resolve(options.homeFrom)
  })
}

const main = Effect.gen(function* () {
  const fs = yield* FileSystem
  const path = yield* Path
  const options = yield* parseArguments(process.argv.slice(2))
  const repoRoot = path.resolve(
    path.dirname(yield* path.fromFileUrl(new URL(import.meta.url))),
    "../../..",
  )
  const verification: PlannedSuite = { harnesses: [], units: [] }
  const plan =
    options.unitFiles === undefined
      ? yield* plannedRuns({
          repoRoot,
          suite: options.suite,
          harnesses: options.harnesses,
        })
      : (options.harnesses ?? [VERIFICATION_HARNESS]).map((harness) => ({
          name: VERIFICATION_SUITE,
          harness,
          suite: verification,
        }))
  const startedAt = yield* Clock.currentTimeMillis
  const runId = `${new Date(startedAt)
    .toISOString()
    .replace(/[-:]/gu, "")
    .replace("T", "-")
    .slice(2, 15)}-${process.pid}`
  const evidence = path.join(
    options.evidence === undefined
      ? path.join(repoRoot, ".cache/outer/harness-scenarios")
      : path.resolve(options.evidence),
    runId,
  )
  const groups = yield* environmentGroups(plan)
  const homeFrom = yield* environmentHome(groups, options)
  const releaseRoot = yield* buildArtifacts(
    repoRoot,
    options.build,
    options.releaseRoot,
  )
  const base =
    options.root !== undefined
      ? path.resolve(options.root)
      : yield* fs.makeTempDirectory({ prefix: "he2e-" })
  if (options.root !== undefined) {
    yield* fs.makeDirectory(base, { recursive: true, mode: 0o700 })
  }
  const runRoot = path.join(yield* fs.realPath(base), runId)
  yield* fs.makeDirectory(runRoot, { mode: 0o700 })
  yield* fs.makeDirectory(evidence, { recursive: true })
  const createdRoots: Array<string> = []
  const cleanupRunRoot = Effect.gen(function* () {
    if (options.keepRoots) return
    for (const environmentRoot of createdRoots)
      yield* removeEnvironmentRoot({ repoRoot, runRoot, environmentRoot }).pipe(
        Effect.ignore,
      )
    const remaining = yield* fs
      .readDirectory(runRoot)
      .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
    if (remaining.length === 0)
      yield* fs.remove(runRoot, { recursive: true }).pipe(Effect.ignore)
    else
      yield* Console.log(
        `Left in ${runRoot}, not created by this run: ${remaining.join(", ")}`,
      )
    if (options.root === undefined) {
      const baseRemaining = yield* fs
        .readDirectory(base)
        .pipe(Effect.orElseSucceed(() => ["keep"]))
      if (baseRemaining.length === 0)
        yield* fs.remove(base, { recursive: true }).pipe(Effect.ignore)
    }
  })
  const nextRoot = () => {
    const root = path.join(
      runRoot,
      String(createdRoots.length + 1).padStart(3, "0"),
    )
    createdRoots.push(root)
    return root
  }
  const verdicts: Array<Verdict> = []
  const measures: Array<Measure> = []
  const leftoverCommands: Array<string> = []
  const selectedUnits = new Set<string>()
  const loads = new Map<string, string>()
  const repeated: Array<RepeatedUnit> = []
  yield* Effect.gen(function* () {
    for (const group of groups) {
      const outcome = yield* runHarnessSuite({
        repoRoot,
        releaseRoot,
        runRoot,
        evidence,
        harness: group.harness,
        label: group.label,
        parts: yield* Effect.forEach(group.entries, (entry) =>
          Effect.gen(function* () {
            const part = {
              suite: entry.name,
              suiteUnits: entry.suite.units,
              unitFiles: options.unitFiles ?? [],
              trials: entry.suite.trials,
            }
            if (entry.name !== "task-convergence") return part
            const seeds =
              options.faultSeeds?.map(Number) ??
              entry.suite.units.map((name) => Number(name.replace("seed-", "")))
            const unitFiles = yield* writeConvergenceJourneys(evidence, seeds)
            return { ...part, suiteUnits: [], unitFiles }
          }),
        ),
        spans: group.spans,
        backups: group.backups,
        sites: group.sites,
        networks: group.networks,
        vms: group.vms,
        homeFrom,
        configure: group.entries[0]?.suite.configure,
        selected: options.units,
        keepRoots: options.keepRoots,
        maxLoad: options.maxLoad,
        nextRoot,
        ran: new Map<string, RanUnit>(),
      })
      verdicts.push(...outcome.verdicts)
      repeated.push(...outcome.repeated)
      leftoverCommands.push(...outcome.leftovers)
      for (const unit of outcome.selectedUnits) selectedUnits.add(unit)
      for (const entry of group.entries) {
        loads.set(
          `${entry.harness} ${entry.name}`,
          outcome.loads
            .map((load) => `${load.start} to ${load.end}`)
            .join(", "),
        )
        if (entry.suite.measure !== undefined)
          measures.push(
            yield* seriesTiming({
              harness: entry.harness,
              suite: entry.name,
              recordings: outcome.recordings,
              series: entry.suite.measure.series,
              expected: entry.suite.measure.samples,
              p95LimitMs: entry.suite.measure.p95LimitMs,
            }),
          )
      }
    }
  }).pipe(Effect.ensuring(cleanupRunRoot))
  for (const repeat of repeated) {
    const first = verdicts.findLast(
      (verdict) =>
        verdict.harness === repeat.harness &&
        verdict.suite === repeat.first.suite &&
        verdict.unit === repeat.first.unit,
    )
    verdicts.push({
      harness: repeat.harness,
      suite: repeat.suite,
      environment: first?.environment ?? 0,
      unit: repeat.unit,
      verdict: first?.verdict ?? "not_run",
      detail: `run once in this invocation, in ${repeat.first.suite}${first === undefined || first.detail === "" ? "" : `: ${first.detail}`}`,
      notes: [],
    })
  }
  const elapsedMs = (yield* Clock.currentTimeMillis) - startedAt
  yield* fs.writeFileString(
    path.join(evidence, "summary.json"),
    `${JSON.stringify(
      {
        runId,
        evidence,
        elapsedMs,
        verdicts,
        measures,
        leftoverProcesses: leftoverCommands,
        oneMinuteLoads: Object.fromEntries(loads),
      },
      null,
      2,
    )}\n`,
  )
  const unknown = (options.units ?? []).find((id) => !selectedUnits.has(id))
  if (unknown !== undefined)
    yield* refuse(`No selected suite holds a unit named ${unknown}.`)
  for (const entry of plan) {
    const own = verdicts.filter(
      (verdict) =>
        verdict.harness === entry.harness && verdict.suite === entry.name,
    )
    const count = (kind: Verdict["verdict"]) =>
      own.filter((verdict) => verdict.verdict === kind).length
    yield* Console.log(
      `\n${entry.harness} ${entry.name}: ${count("passed")} passed, ${count("failed")} failed, ${count("not_run")} not run, ${count("unsupported")} unsupported; one-minute load from start to end of each environment: ${loads.get(`${entry.harness} ${entry.name}`) || "none run"}`,
    )
    for (const verdict of own)
      yield* Console.log(
        [
          `  ${verdict.verdict.padEnd(11)} ${verdict.unit}${verdict.detail === "" ? "" : `: ${verdict.detail}`}`,
          ...verdict.notes.map((note) => `              ${note}`),
        ].join("\n"),
      )
  }
  for (const measure of measures)
    yield* Console.log(
      `\n${measure.harness} ${measure.suite}: ${measure.samples} of ${measure.expected} samples in the ${measure.series} series, ${measure.reusedWorkers} on a reused worker, reading ${measure.reading}${measure.unavailable === null ? "" : ` (${measure.unavailable})`}; 50th percentile ${measure.p50Ms ?? "none"} ms, 95th percentile ${measure.p95Ms ?? "none"} ms; requirement ${measure.p95LimitMs} ms at the 95th percentile: ${measure.verdict.replace("_", " ")}${measure.losses === null || measure.lost ? "" : `; ${measure.losses}`}`,
    )
  if (leftoverCommands.length > 0)
    yield* Console.log(
      `\nProcesses left alive after a run, now ended:\n${leftoverCommands.map((command) => `  ${command}`).join("\n")}`,
    )
  yield* Console.log(
    `\nEvidence: ${evidence}\nElapsed: ${Math.round(elapsedMs / 1000)} s`,
  )
  if (
    verdicts.some(
      (verdict) =>
        verdict.verdict === "failed" || verdict.verdict === "not_run",
    )
  )
    yield* refuse("At least one unit failed or did not run.")
  const lost = measures.find((measure) => measure.lost)
  if (lost !== undefined)
    yield* refuse(
      `The ${lost.harness} ${lost.suite} run lost its ${lost.series} reading: ${lost.unavailable}.`,
    )
  if (options.gate && measures.some((measure) => measure.verdict !== "met"))
    yield* refuse(
      "A warm-latency requirement was not met or had too few samples for a verdict.",
    )
}).pipe(Effect.provide(BunServices.layer))

if (import.meta.main) BunRuntime.runMain(main)
