import { Effect, FileSystem, Path, Schema } from "effect"
import { seededLinqSteps } from "#outer-product-scenario/task-convergence/linq"
import prepare from "#outer-product-scenario-data/paired-gateways/prepare-space" with { type: "json" }

const computers = ["first", "second"] as const
type Computer = (typeof computers)[number]
const binding = (name: string) => ({ $binding: name })
const eq = (pointer: string, equals: Schema.Json) => ({
  pointer,
  expect: { equals },
})
const present = (pointer: string, exists = true) => ({
  pointer,
  expect: { present: exists },
})

function step(
  id: string,
  gateway: Computer,
  operation: string,
  input: Schema.Json,
  ...checks: Schema.Json[]
) {
  return { id, gateway, operation, input, assert: checks }
}

function link(id: string, input: Schema.Json, ...checks: Schema.Json[]) {
  return {
    id,
    operation: "env.link",
    input,
    assert: [
      ...checks,
      ...computers.map((computer) => ({
        pointer: "/relays/*/gateway",
        expect: { contains: computer },
      })),
    ],
  }
}

function wait(
  id: string,
  gateway: Computer,
  query: Schema.Json,
  check: { pointer: string; expect: Schema.Json },
  steadyForMs = 0,
) {
  return step(
    id,
    gateway,
    "wait",
    {
      kind: "api",
      query,
      ...check,
      timeoutMs: 120_000,
      retryStatuses: [404, 409, 503],
      ...(steadyForMs ? { steadyForMs } : {}),
    },
    check,
  )
}

const state = {
  operationId: "computers.pair.overview",
  select: "/data/leadConnection",
}
const taskPath = (task: string) => ({ path: { taskId: binding(task) } })
const taskRead = (task: string) => ({
  operationId: "task.get",
  input: taskPath(task),
  select: "/data/task",
})

const successfulAttempts = (task: string) => ({
  ...taskRead(task),
  select: "/data/task/attempts",
  filter: { pointer: "/status", equals: "completed" },
})

const result = (turn: number) => `turn ${turn}`

function create(task: string) {
  return step(
    task,
    "first",
    "api.invoke",
    {
      operationId: "task.create",
      input: {
        body: {
          key: task,
          space: binding("paired-space-id"),
          roots: true,
          trees: [
            {
              key: task,
              goal: {
                statement: `Count accepted turns for ${task}.`,
                details: null,
              },
              standing: true,
              place: "local-computer-sandboxed",
              executionSelection: {
                $binding: "harness",
                pointer: "/selection",
              },
              executor: {
                kind: "program",
                language: "code_mode",
                source:
                  'const n = (load("count") ?? 0) + 1\nstore("count", n)\nreturn "turn " + n',
              },
            },
          ],
        },
      },
      select: "/data/created/0/taskId",
    },
    present(""),
  )
}

function completed(task: string, gateway: Computer, count: number) {
  return wait(
    `${task}-ran-${count}-on-${gateway}`,
    gateway,
    successfulAttempts(task),
    eq(`/${count - 1}/settlement/terminalOutcome/summary`, result(count)),
  )
}

function turn(id: string, gateway: Computer) {
  return step(
    id,
    gateway,
    "api.invoke",
    {
      operationId: "task.turn",
      input: {
        ...taskPath("fault-work"),
        body: { key: id, text: id, whenBusy: "followUp" },
      },
      select: "/status",
    },
    { pointer: "", expect: { oneOf: [200, 202] } },
  )
}

function settle(task: string, gateway: Computer) {
  return step(
    task + "-settle",
    gateway,
    "api.invoke",
    {
      operationId: "task.settle",
      input: {
        ...taskPath(task),
        body: { reason: "All requested turns completed." },
      },
      select: "/status",
    },
    { pointer: "", expect: { oneOf: [200, 202] } },
  )
}

function schedule(seed: number) {
  let value = seed
  const draw = (size: number) => {
    value = (Math.imul(value, 1664525) + 1013904223) >>> 0
    return Math.floor((value / 4294967296) * size)
  }
  return {
    delayMs: 5 + draw(36),
    bytesPerSecond: (512 + draw(1537)) * 1024,
    firstWriter: computers[draw(computers.length)] ?? "first",
    restartDuringCut: draw(2) === 1,
  }
}

function checkTask(task: string, count: number) {
  const checks: Schema.Json[] = []
  for (const gateway of computers) {
    checks.push(
      wait(
        `${task}-settled-on-${gateway}`,
        gateway,
        taskRead(task),
        eq("/status", "settled"),
      ),
      step(
        `${task}-attempts-on-${gateway}`,
        gateway,
        "api.invoke",
        successfulAttempts(task),
        { pointer: "", expect: { length: count } },
        ...Array.from({ length: count }, (_, index) =>
          eq(`/${index}/settlement/terminalOutcome/summary`, result(index + 1)),
        ),
      ),
      step(
        `${task}-accepted-turns-on-${gateway}`,
        gateway,
        "api.invoke",
        {
          ...taskRead(task),
          select: "/data/task/content/turns/*/metadata/steering/commandKey",
        },
        { pointer: "", expect: { length: count } },
        ...(task === "fault-work"
          ? ["fault-isolated-first-turn", "fault-isolated-second-turn"].map(
              (key) => ({ pointer: "", expect: { contains: key } }),
            )
          : []),
      ),
      step(
        `${task}-one-settlement-on-${gateway}`,
        gateway,
        "api.invoke",
        {
          operationId: "task.inspection.history",
          input: { ...taskPath(task), query: { limit: 100 } },
          select: "/data/items",
          filter: { pointer: "/kind", equals: "task.settled" },
        },
        { pointer: "", expect: { length: 1 } },
        present("/0/heldVersion", false),
      ),
    )
    if (task === "fault-work")
      checks.push(
        step(
          task + "-current-body-on-" + gateway,
          gateway,
          "api.invoke",
          {
            ...taskRead(task),
            select: "/data/task/content/outputs",
            filter: { pointer: "/status", equals: "current" },
          },
          { pointer: "", expect: { length: 1 } },
          eq("/0/body", result(count)),
        ),
      )
  }
  checks.push(
    step(
      task + "-superseded-outputs",
      "first",
      "api.invoke",
      {
        ...taskRead(task),
        select: "/data/task/content/outputs",
        filter: { pointer: "/status", equals: "superseded" },
      },
      present(""),
    ),

    step(
      task + "-journal-agrees",
      "first",
      "env.compare",
      {
        taskId: binding(task),
        target: "second",
        exact: true,
        collectibleBodies: {
          $binding: task + "-superseded-outputs",
          pointer: "/*/bodyRef",
        },
        timeoutMs: 120_000,
      },
      eq("/status", "complete"),
      { pointer: "/entries/additional", expect: { length: 0 } },
      { pointer: "/entries/held", expect: { length: 0 } },
    ),
  )
  return checks
}

function convergenceJourney(seed: number) {
  return Effect.gen(function* () {
    const setup = yield* Schema.decodeUnknownEffect(
      Schema.Struct({
        steps: Schema.Array(Schema.Record(Schema.String, Schema.Json)),
      }),
    )(prepare)
    const linq = seededLinqSteps()
    const chosen = schedule(seed)
    const other = chosen.firstWriter === "first" ? "second" : "first"
    const restart = step(
      "fault-restart-receiver",
      "second",
      "env.restart",
      { timeoutMs: 90_000 },
      eq("/restarted", true),
    )
    const heal = link(
      "fault-link-restored",
      { state: "restored", delayMs: 0, bytesPerSecond: 0 },
      eq("/state", "restored"),
    )
    return {
      id: `seed-${seed}`,
      lane: "L2",
      budgetMs: 1_200_000,
      freshEnvironment: true,
      requires: ["harness"],
      prerequisites: [
        "One isolated Gateway, its scripted model server, and the Linq stand-in.",
      ],
      artifacts: {
        suite: "task-convergence",
        seed,
        schedule: chosen,
        guards:
          "A stale takeover left paired computers with conflicting Task histories after a partition.",
      },
      steps: [
        ...setup.steps.filter((s) => s["gateway"] !== "second"),
        create("fault-finished"),
        completed("fault-finished", "first", 1),
        settle("fault-finished", "first"),
        create("fault-work"),
        completed("fault-work", "first", 1),
        step(
          "fault-join-during-work",
          "first",
          "env.pair",
          { name: "second", timeoutMs: 120_000 },
          eq("/paired", true),
        ),
        link(
          "fault-slow-link",
          { delayMs: chosen.delayMs, bytesPerSecond: chosen.bytesPerSecond },
          eq("/delayMs", chosen.delayMs),
          eq("/bytesPerSecond", chosen.bytesPerSecond),
        ),
        ...setup.steps.filter((s) => s["gateway"] === "second"),
        completed("fault-work", "second", 1),
        ...linq.setup,
        ...linq.deliver,
        link("fault-cut-link", { state: "cut" }, eq("/state", "cut")),
        wait("fault-follower-away", "first", state, eq("/state", "away")),
        turn("fault-isolated-first-turn", chosen.firstWriter),
        turn("fault-isolated-second-turn", other),
        ...(chosen.restartDuringCut ? [restart, heal] : [heal, restart]),
        ...linq.replay,
        completed("fault-work", "first", 3),
        settle("fault-work", "first"),
        ...computers.map((gateway) =>
          step(
            "claim-check-" + gateway,
            gateway,
            "env.logs",
            { match: "stale_basis", maxCharacters: 4096 },
            present("/cursor"),
          ),
        ),
        ...linq.check,
        ...checkTask("fault-finished", 1),
        ...checkTask("fault-work", 3),
        ...computers.flatMap((gateway) => [
          wait(
            "caught-up-" + gateway,
            gateway,
            state,
            eq("/caughtUp", true),
            2_000,
          ),
          wait(
            "no-untaken-" + gateway,
            gateway,
            state,
            present("/behind", false),
            2_000,
          ),

          wait(
            "no-sync-fault-" + gateway,
            gateway,
            state,
            present("/syncFaults", false),
            2_000,
          ),
          wait(
            "no-outbox-" + gateway,
            gateway,
            state,
            present("/waitingRecords", false),
            2_000,
          ),
        ]),
      ],
    }
  })
}

export function writeConvergenceJourneys(
  evidence: string,
  seeds: ReadonlyArray<number>,
) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const folder = path.join(evidence, "fault-schedules")
    yield* fs.makeDirectory(folder, { recursive: true })
    return yield* Effect.forEach([...new Set(seeds)], (seed) =>
      Effect.gen(function* () {
        const journey = yield* convergenceJourney(seed)
        const file = path.join(folder, journey.id + ".json")
        yield* fs.writeFileString(file, JSON.stringify(journey, null, 2))
        return file
      }),
    )
  })
}
