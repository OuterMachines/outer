import { makeHostProcessEnvironment } from "@outer/process-environment/host"
import {
  makeProjectedCommand,
  spawnProjectedCommand,
} from "@outer/process-environment/process"
import { describe, expect, it } from "@effect/vitest"
import {
  Clock,
  Config,
  Effect,
  FileSystem,
  Option,
  Path,
  Schema,
  Stream,
} from "effect"
import { type Browser, type CDPSession, chromium, type Page } from "playwright"
import * as BunServices from "@outer/utils/bun-services"

const SPACE_OPEN_TRANSFER_CEILINGS = {
  20: {
    gatewayRequests: 30,
    gatewayServerMs: 200,
    serialDepth: 6,
    gatewayBytes: 255_000,
    reconnectRequests: 12,
    reconnectViewBytes: 24_576,
  },
  200: {
    gatewayRequests: 33,
    gatewayServerMs: 1_200,
    serialDepth: 10,
    gatewayBytes: 1_650_000,
    reconnectRequests: 12,
    reconnectViewBytes: 24_576,
  },
} as const

type TaskCount = keyof typeof SPACE_OPEN_TRANSFER_CEILINGS
type Ceilings = (typeof SPACE_OPEN_TRANSFER_CEILINGS)[TaskCount]

const ADDED_LATENCY_MS = 150
const QUIET_MS = 3_000
const MARKER_MESSAGE = "Transfer check message from the person."
const MARKER_REPLY = "Transfer check reply from the agent."
const PI_HARNESS = "capabilities/plugins/pi/scenarios/harness.json"
const RUNTIME_SOCKETS = `(() => {
  const Native = window.WebSocket
  window.__transferCheckSockets = []
  window.WebSocket = class extends Native {
    constructor(...args) {
      super(...args)
      window.__transferCheckSockets.push(this)
    }
  }
})()`
const CLOSE_RUNTIME_SOCKET = `window.__transferCheckSockets
  .filter((socket) => socket.url.includes("/runtime") && socket.readyState === 1)
  .forEach((socket) => socket.close())`

const SignInSchema = Schema.fromJsonString(
  Schema.Struct({
    url: Schema.String,
    userId: Schema.String,
    password: Schema.String,
  }),
)
const HarnessSchema = Schema.fromJsonString(
  Schema.Struct({ bindings: Schema.Struct({ selection: Schema.Json }) }),
)
const SelectedSpaceSchema = Schema.fromJsonString(
  Schema.Struct({ id: Schema.String, activeThreadId: Schema.String }),
)
const SelectedTextSchema = Schema.fromJsonString(Schema.String)
const CreatedSchema = Schema.fromJsonString(
  Schema.Array(Schema.Struct({ taskId: Schema.String })),
)
const FrameMethodSchema = Schema.fromJsonString(
  Schema.Struct({ method: Schema.optional(Schema.String) }),
)
const GatewayLogsSchema = Schema.fromJsonString(
  Schema.Struct({
    lines: Schema.Array(Schema.String),
    cursor: Schema.optional(Schema.Number),
    truncated: Schema.optional(Schema.Boolean),
  }),
)
const GATEWAY_REQUEST_LOG =
  /requestId=(\S+) method=\S+ path=\S+ statusCode=\d+ durationMs=(\d+) Gateway request$/
const SERVER_TIME_LOGGED_WITHIN_MS = 10_000
const SERVER_TIME_OPENS = 5

type Launch = {
  readonly repositoryRoot: string
  readonly releaseRoot: string
  readonly root: string
  readonly handle: string
}

type GatewayRequest = {
  readonly path: string
  readonly start: number
  end: number | undefined
  bytes: number
  requestId: string | undefined
  answeredAt: number | undefined
}

type SocketFrame = {
  readonly at: number
  readonly direction: "in" | "out"
  readonly method: string
  readonly bytes: number
}

const scenarioLog = (scenario: string, message: string) =>
  Effect.sync(() => {
    process.stdout.write(`[${scenario}] ${message}\n`)
  })

const checkpoint = <A, E, R>(
  scenario: string,
  name: string,
  effect: Effect.Effect<A, E, R>,
) =>
  effect.pipe(
    Effect.tap(() => scenarioLog(scenario, `checkpoint_reached ${name}`)),
    Effect.tapError(() => scenarioLog(scenario, `checkpoint_failed ${name}`)),
  )

const collect = <E, R>(stream: Stream.Stream<Uint8Array, E, R>) =>
  stream.pipe(
    Stream.decodeText(),
    Stream.runFold(
      () => "",
      (all, chunk) => all + chunk,
    ),
  )

const lastLine = (text: string) => text.trim().split("\n").at(-1) ?? ""

const outer = (
  launch: Omit<Launch, "handle" | "root">,
  handle: string | undefined,
  args: ReadonlyArray<string>,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const environment = yield* makeHostProcessEnvironment({
        purpose: "web_transfer_check",
        managedPlatform: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          TMPDIR: process.env.TMPDIR,
          LANG: process.env.LANG,
          USER: process.env.USER,
          LOGNAME: process.env.LOGNAME,
          SHELL: process.env.SHELL,
        },
        launchDeclaration: {
          OUTER_GATEWAY_EXECUTABLE_RELEASE_ROOT: launch.releaseRoot,
          OUTER_ENV_HANDLE: handle,
        },
      })
      const child = yield* spawnProjectedCommand(
        makeProjectedCommand(
          "bun",
          [
            "--conditions=development",
            "products/outer/src/entrypoint.ts",
            ...args,
          ],
          {
            cwd: launch.repositoryRoot,
            environmentProjection: environment,
            stdin: "ignore",
            stdout: "pipe",
            stderr: "pipe",
          },
        ),
      )
      const [stdout, stderr] = yield* Effect.all(
        [collect(child.stdout), collect(child.stderr)],
        { concurrency: 2 },
      )
      const exitCode = Number(yield* child.exitCode)
      if (exitCode !== 0)
        return yield* Effect.fail(
          new Error(
            `outer ${args.slice(0, 3).join(" ")} exited ${exitCode}: ${lastLine(stderr) || lastLine(stdout)}`,
          ),
        )
      return lastLine(stdout)
    }),
  )

const makeWritable = (
  folder: string,
): Effect.Effect<void, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs.chmod(folder, 0o755).pipe(Effect.ignore)
    const entries = yield* fs
      .readDirectory(folder)
      .pipe(Effect.orElseSucceed(() => []))
    for (const entry of entries) {
      const target = path.join(folder, entry)
      const link = yield* fs.readLink(target).pipe(Effect.option)
      if (Option.isSome(link)) continue
      const info = yield* fs.stat(target).pipe(Effect.option)
      if (Option.isSome(info) && info.value.type === "Directory")
        yield* makeWritable(target)
    }
  })

const removeWorkFolder = (work: string) =>
  makeWritable(work).pipe(
    Effect.andThen(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        yield* fs.remove(work, { recursive: true })
      }),
    ),
    Effect.ignore,
  )

const startEnvironment = (scenario: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const releaseRoot = yield* Config.String(
      "OUTER_GATEWAY_EXECUTABLE_RELEASE_ROOT",
    )
    const repositoryRoot = path.resolve(import.meta.dirname, "../../..")
    const work = yield* fs.makeTempDirectory({ prefix: "outer-transfer-" })
    yield* Effect.addFinalizer(() => removeWorkFolder(work))
    const root = path.join(work, "root")
    const handle = yield* outer({ repositoryRoot, releaseRoot }, undefined, [
      "env",
      "start",
      "--input",
      JSON.stringify({
        root,
        output: path.join(work, "recording.jsonl"),
        models: ["claude-haiku-4-5"],
        modelOrigins: ["https://api.anthropic.com"],
        onboarded: "pi",
        webApp: true,
        logLevel: "debug",
      }),
    ])
    const launch: Launch = { repositoryRoot, releaseRoot, root, handle }
    yield* Effect.addFinalizer(() =>
      outer(launch, handle, [
        "env",
        "stop",
        "--input",
        JSON.stringify({ report: path.join(work, "report.json") }),
      ]).pipe(Effect.ignore),
    )
    yield* scenarioLog(scenario, `environment ${root}`)
    return launch
  })

const driver = (launch: Launch, args: ReadonlyArray<string>) =>
  outer(launch, launch.handle, args)

const seedSpace = (launch: Launch, tasks: TaskCount) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const space = yield* Schema.decodeUnknownEffect(SelectedSpaceSchema)(
      yield* driver(launch, [
        "api",
        "invoke",
        "spaces.list",
        "--select",
        "/data/spaces/0",
      ]),
    )
    const turnTask = yield* Schema.decodeUnknownEffect(SelectedTextSchema)(
      yield* driver(launch, [
        "api",
        "invoke",
        "turns.submit",
        "--input",
        JSON.stringify({
          body: {
            idempotencyKey: "transfer-check-marker",
            to: { kind: "main" },
            submission: {
              kind: "prompt",
              parts: [{ kind: "text", text: MARKER_MESSAGE }],
              metadata: { clientMessageId: "transfer-check-marker" },
            },
            requestedAt: new Date().toISOString(),
          },
        }),
        "--select",
        "/data/outcome/taskId",
      ]),
    )
    yield* driver(launch, [
      "model",
      "reply",
      "--input",
      JSON.stringify({ taskId: turnTask, text: MARKER_REPLY }),
    ])
    const harness = yield* Schema.decodeUnknownEffect(HarnessSchema)(
      yield* fs.readFileString(path.join(launch.repositoryRoot, PI_HARNESS)),
    )
    const node = (key: string) => ({
      key,
      executionSelection: harness.bindings.selection,
      places: { list: [{ placeId: "local-computer-sandboxed" }] },
      parentWaits: false,
    })
    const trees = [
      {
        ...node("gate"),
        title: "Gate of the measured Tasks",
        statusLine: "🚧 Holding",
        goal: { statement: "Hold the measured Tasks.", details: null },
      },
      ...Array.from({ length: tasks - 1 }, (_, index) => ({
        ...node(`measured-${index + 1}`),
        title: `Measured Task ${index + 1}`,
        statusLine: "⏳ Waiting",
        goal: {
          statement: `Measured Task ${index + 1} waits on the gate and never runs here.`,
          details: null,
        },
        dependsOn: [{ key: "gate" }],
      })),
    ]
    const created = yield* Schema.decodeUnknownEffect(CreatedSchema)(
      yield* driver(launch, [
        "api",
        "invoke",
        "task.create",
        "--input",
        JSON.stringify({
          body: {
            key: `transfer-check-${tasks}`,
            space: space.id,
            parent: space.activeThreadId,
            trees,
          },
        }),
        "--select",
        "/data/created",
      ]),
    )
    expect(created).toHaveLength(tasks)
    const changed = created.at(-1)
    if (changed === undefined)
      return yield* Effect.fail(new Error("space-seeded: no Task was created"))
    return changed.taskId
  })

const recordNetwork = (cdp: CDPSession) => {
  const requests = new Map<string, GatewayRequest>()
  const frames: Array<SocketFrame> = []
  const clock = { offset: Number.NaN }
  const wall = (timestamp: number) => timestamp * 1000 + clock.offset
  cdp.on("Network.requestWillBeSent", (event) => {
    if (Number.isNaN(clock.offset))
      clock.offset = event.wallTime * 1000 - event.timestamp * 1000
    const path = new URL(event.request.url).pathname
    if (!path.startsWith("/gateway/")) return
    requests.set(event.requestId, {
      path,
      start: wall(event.timestamp),
      end: undefined,
      bytes: 0,
      requestId: undefined,
      answeredAt: undefined,
    })
  })
  cdp.on("Network.responseReceived", (event) => {
    const request = requests.get(event.requestId)
    if (request === undefined) return
    request.answeredAt = wall(event.timestamp)
    request.requestId = Object.entries(event.response.headers).find(
      ([name]) => name.toLowerCase() === "x-request-id",
    )?.[1]
  })
  cdp.on("Network.loadingFinished", (event) => {
    const request = requests.get(event.requestId)
    if (request === undefined) return
    request.end = wall(event.timestamp)
    request.bytes = event.encodedDataLength
  })
  cdp.on("Network.loadingFailed", (event) => {
    const request = requests.get(event.requestId)
    if (request !== undefined) request.end = wall(event.timestamp)
  })
  const pushFrame = (
    direction: SocketFrame["direction"],
    timestamp: number,
    payload: string,
  ) => {
    if (Number.isNaN(clock.offset)) return
    frames.push({
      at: wall(timestamp),
      direction,
      method: Option.match(
        Schema.decodeUnknownOption(FrameMethodSchema)(payload),
        {
          onNone: () => "",
          onSome: (frame) => frame.method ?? "",
        },
      ),
      bytes: payload.length,
    })
  }
  cdp.on("Network.webSocketFrameReceived", (event) =>
    pushFrame("in", event.timestamp, event.response.payloadData),
  )
  cdp.on("Network.webSocketFrameSent", (event) =>
    pushFrame("out", event.timestamp, event.response.payloadData),
  )
  const lastActivity = () =>
    Math.max(
      0,
      ...[...requests.values()].map((request) => request.end ?? request.start),
      ...frames.map((frame) => frame.at),
    )
  return { requests, frames, lastActivity }
}

type Network = ReturnType<typeof recordNetwork>

const quiet = (scenario: string, name: string, network: Network) =>
  checkpoint(
    scenario,
    name,
    Effect.gen(function* () {
      const started = yield* Clock.currentTimeMillis
      for (;;) {
        const now = yield* Clock.currentTimeMillis
        if (now - network.lastActivity() >= QUIET_MS) return yield* Effect.void
        if (now - started > 30_000)
          return yield* Effect.fail(
            new Error(`${name}: the app was still loading after 30 s`),
          )
        yield* Effect.sleep("100 millis")
      }
    }),
  )

const serialDepth = (requests: ReadonlyArray<GatewayRequest>) => {
  const ended = requests
    .flatMap((request) =>
      request.end === undefined ? [] : [{ ...request, end: request.end }],
    )
    .toSorted((left, right) => left.start - right.start)
  const depth = ended.map(() => 1)
  ended.forEach((request, index) => {
    for (let earlier = 0; earlier < index; earlier += 1) {
      const before = ended[earlier]
      const chain = depth[earlier]
      if (
        before !== undefined &&
        chain !== undefined &&
        before.end <= request.start
      )
        depth[index] = Math.max(depth[index] ?? 1, chain + 1)
    }
  })
  return Math.max(0, ...depth)
}

const firstViewAfterFollow = (
  frames: ReadonlyArray<SocketFrame>,
  from: number,
  until: number,
) => {
  const follow = frames.find(
    (frame) =>
      frame.direction === "out" &&
      frame.method === "space.follow" &&
      frame.at >= from &&
      frame.at < until,
  )
  if (follow === undefined) return 0
  return (
    frames.find(
      (frame) =>
        frame.direction === "in" &&
        frame.method === "space.view" &&
        frame.at >= follow.at &&
        frame.at < until,
    )?.bytes ?? 0
  )
}

const gatewayDurations = (launch: Launch) =>
  Effect.gen(function* () {
    const durations = new Map<string, number>()
    let cursor = 0
    for (;;) {
      const page = yield* Schema.decodeUnknownEffect(GatewayLogsSchema)(
        yield* driver(launch, [
          "env",
          "logs",
          "--input",
          JSON.stringify({ cursor, match: "Gateway request" }),
        ]),
      )
      for (const line of page.lines) {
        const logged = GATEWAY_REQUEST_LOG.exec(line.trim())
        if (logged?.[1] !== undefined && logged[2] !== undefined)
          durations.set(logged[1], Number(logged[2]))
      }
      if (
        page.truncated !== true ||
        page.cursor === undefined ||
        page.cursor === cursor
      )
        return durations
      cursor = page.cursor
    }
  })

const servedMs = (
  spans: ReadonlyArray<{ readonly start: number; readonly end: number }>,
) =>
  spans
    .toSorted((left, right) => left.start - right.start)
    .reduce(
      (served, span) => ({
        total:
          served.total +
          Math.max(0, span.end - Math.max(span.start, served.until)),
        until: Math.max(served.until, span.end),
      }),
      { total: 0, until: Number.NEGATIVE_INFINITY },
    ).total

const gatewayServerMs = (
  scenario: string,
  launch: Launch,
  requests: ReadonlyArray<GatewayRequest>,
) =>
  checkpoint(
    scenario,
    "server-time-read",
    Effect.gen(function* () {
      const answered = requests.flatMap((request) =>
        request.requestId === undefined || request.answeredAt === undefined
          ? []
          : [{ requestId: request.requestId, answeredAt: request.answeredAt }],
      )
      if (answered.length !== requests.length)
        return yield* Effect.fail(
          new Error(
            `server-time-read: ${requests.length - answered.length} of the open's ${requests.length} Gateway requests carried no x-request-id`,
          ),
        )
      const started = yield* Clock.currentTimeMillis
      for (;;) {
        const durations = yield* gatewayDurations(launch)
        const spans = answered.flatMap((request) => {
          const duration = durations.get(request.requestId)
          return duration === undefined
            ? []
            : [
                {
                  start: request.answeredAt - duration,
                  end: request.answeredAt,
                },
              ]
        })
        if (spans.length === answered.length) return Math.round(servedMs(spans))
        if (
          (yield* Clock.currentTimeMillis) - started >
          SERVER_TIME_LOGGED_WITHIN_MS
        )
          return yield* Effect.fail(
            new Error(
              `server-time-read: the Gateway logged ${spans.length} of the open's ${answered.length} requests`,
            ),
          )
        yield* Effect.sleep("500 millis")
      }
    }),
  )

const between = (network: Network, from: number, until: number) =>
  [...network.requests.values()].filter(
    (request) => request.start >= from && request.start < until,
  )

type SignIn = typeof SignInSchema.Type

type Open = { readonly submitted: number; readonly shown: number }

const openInNewContext = (
  scenario: string,
  name: string,
  browser: Browser,
  signIn: SignIn,
) =>
  Effect.gen(function* () {
    const context = yield* Effect.acquireRelease(
      Effect.promise(() =>
        browser.newContext({ viewport: { width: 1440, height: 900 } }),
      ),
      (opened) => Effect.promise(() => opened.close()),
    )
    yield* Effect.promise(() =>
      context.addInitScript({ content: RUNTIME_SOCKETS }),
    )
    const page: Page = yield* Effect.promise(() => context.newPage())
    const cdp = yield* Effect.promise(() => context.newCDPSession(page))
    yield* Effect.promise(() => cdp.send("Network.enable"))
    yield* Effect.promise(() =>
      cdp.send("Network.emulateNetworkConditions", {
        offline: false,
        latency: ADDED_LATENCY_MS,
        downloadThroughput: -1,
        uploadThroughput: -1,
      }),
    )
    const network = recordNetwork(cdp)
    const offline = (state: boolean) =>
      Effect.promise(() =>
        cdp.send("Network.emulateNetworkConditions", {
          offline: state,
          latency: ADDED_LATENCY_MS,
          downloadThroughput: -1,
          uploadThroughput: -1,
        }),
      )
    yield* Effect.promise(() => page.goto(signIn.url))
    yield* Effect.promise(() =>
      page.locator('button:has-text("Sign in")').click(),
    )
    const username = page.locator("input[name=username]")
    yield* Effect.promise(() => username.click())
    yield* Effect.promise(() => username.fill(signIn.userId))
    yield* Effect.promise(() =>
      page.locator("input[name=password]").fill(signIn.password),
    )
    const submitted = yield* Clock.currentTimeMillis
    yield* Effect.promise(() =>
      page.locator("input[name=password]").press("Enter"),
    )
    yield* checkpoint(
      scenario,
      name,
      Effect.tryPromise(() =>
        page
          .locator(`text="${MARKER_REPLY}"`)
          .first()
          .waitFor({ timeout: 60_000 }),
      ),
    )
    const shown = yield* Clock.currentTimeMillis
    return {
      page,
      network,
      offline,
      open: { submitted, shown } satisfies Open,
    }
  })

const answeredBeforeShown = (network: Network, open: Open) =>
  between(network, open.submitted, open.shown).filter(
    (request) => request.end !== undefined && request.end <= open.shown,
  )

const median = (values: ReadonlyArray<number>) => {
  const sorted = values.toSorted((left, right) => left - right)
  return sorted[Math.floor(sorted.length / 2)] ?? 0
}

const cancelWhileOffline = (launch: Launch, taskId: string) =>
  driver(launch, [
    "api",
    "invoke",
    "task.cancel",
    "--input",
    JSON.stringify({
      path: { taskId },
      body: {
        reason: "Transfer check: a change while the app is offline",
        key: "transfer-check-offline-cancel",
      },
    }),
    "--select",
    "/ok",
  ])

const openAndReconnect = (
  scenario: string,
  launch: Launch,
  changedTaskId: string,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const signIn = yield* Schema.decodeUnknownEffect(SignInSchema)(
      yield* fs.readFileString(path.join(launch.root, "sign-in.json")),
    )
    const browser = yield* Effect.acquireRelease(
      Effect.promise(() => chromium.launch({ headless: true })),
      (opened) => Effect.promise(() => opened.close()),
    )
    const first = yield* openInNewContext(
      scenario,
      "messages-shown",
      browser,
      signIn,
    )
    const { page, network } = first
    const { submitted, shown } = first.open
    yield* quiet(scenario, "open-settled", network)
    const reconnecting = yield* Clock.currentTimeMillis
    yield* Effect.promise(() => page.evaluate(CLOSE_RUNTIME_SOCKET))
    yield* Effect.sleep("1500 millis")
    yield* quiet(scenario, "reconnect-settled", network)
    const reconnected = yield* Clock.currentTimeMillis
    yield* first.offline(true)
    yield* Effect.promise(() => page.evaluate(CLOSE_RUNTIME_SOCKET))
    yield* checkpoint(
      scenario,
      "changed-while-offline",
      cancelWhileOffline(launch, changedTaskId),
    )
    const online = yield* Clock.currentTimeMillis
    yield* first.offline(false)
    yield* Effect.sleep("1500 millis")
    yield* quiet(scenario, "changed-reconnect-settled", network)
    const changedReconnected = yield* Clock.currentTimeMillis
    const reopened = yield* Effect.forEach(
      Array.from({ length: SERVER_TIME_OPENS - 1 }, (_, index) => index + 1),
      (index) =>
        Effect.scoped(
          Effect.gen(function* () {
            const again = yield* openInNewContext(
              scenario,
              `reopen-${index}-messages-shown`,
              browser,
              signIn,
            )
            yield* quiet(scenario, `reopen-${index}-settled`, again.network)
            return answeredBeforeShown(again.network, again.open)
          }),
        ),
    )
    const servedPerOpen = yield* Effect.forEach(
      [answeredBeforeShown(network, first.open), ...reopened],
      (requests) => gatewayServerMs(scenario, launch, requests),
    )
    const opening = between(network, submitted, shown)
    const answered = answeredBeforeShown(network, { submitted, shown })
    const measured = {
      gatewayRequests: opening.length,
      gatewayServerMs: median(servedPerOpen),
      serialDepth: serialDepth(answered),
      gatewayBytes: opening.reduce((sum, request) => sum + request.bytes, 0),
      reconnectRequests: between(network, reconnecting, reconnected).length,
      reconnectViewBytes: firstViewAfterFollow(
        network.frames,
        online,
        changedReconnected,
      ),
    } satisfies Record<keyof Ceilings, number>
    yield* scenarioLog(
      scenario,
      `measured ${JSON.stringify({
        ...measured,
        openViewBytes: firstViewAfterFollow(
          network.frames,
          submitted,
          reconnecting,
        ),
        quietReconnectViewBytes: firstViewAfterFollow(
          network.frames,
          reconnecting,
          reconnected,
        ),
        changedReconnectRequests: between(network, online, changedReconnected)
          .length,
        gatewayServerMsPerOpen: servedPerOpen,
        signInToMessagesMs: shown - submitted,
      })}`,
    )
    return measured
  })

const spaceOpenAndReconnect = (tasks: TaskCount) => {
  const scenario = `space-open-and-reconnect-${tasks}-tasks`
  return Effect.gen(function* () {
    yield* scenarioLog(
      scenario,
      `scenario_started lane L2, ${tasks} Tasks, ${ADDED_LATENCY_MS} ms added latency`,
    )
    const launch = yield* checkpoint(
      scenario,
      "environment-started",
      startEnvironment(scenario),
    )
    const changedTaskId = yield* checkpoint(
      scenario,
      "space-seeded",
      seedSpace(launch, tasks),
    )
    const measured = yield* openAndReconnect(scenario, launch, changedTaskId)
    const ceilings = SPACE_OPEN_TRANSFER_CEILINGS[tasks]
    const unseen =
      measured.reconnectViewBytes === 0
        ? [
            "reconnectViewBytes 0: no space.view followed the re-follow after a change made while the app was offline",
          ]
        : []
    const over = Object.entries(ceilings).flatMap(([name, ceiling]) => {
      const value = Object.entries(measured).find(
        ([measuredName]) => measuredName === name,
      )?.[1]
      return value === undefined || value <= ceiling
        ? []
        : [`${name} ${value} > ${ceiling}`]
    })
    expect([...unseen, ...over]).toEqual([])
    yield* scenarioLog(scenario, "scenario_completed")
  }).pipe(Effect.scoped, Effect.provide(BunServices.layer))
}

describe("Space open and reconnect transfer", () => {
  it.live(
    "space-open-and-reconnect-20-tasks",
    () => spaceOpenAndReconnect(20),
    300_000,
  )
  it.live(
    "space-open-and-reconnect-200-tasks",
    () => spaceOpenAndReconnect(200),
    600_000,
  )
})
