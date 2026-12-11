import * as nodeCrypto from "node:crypto"
import * as nodeFs from "node:fs"
import { outerComputerLabel } from "@outer/gate/contracts/private-network"
import { Effect, FileSystem, Option, Path, Schema } from "effect"
import { localGateways } from "#cli/gateways"
import { cliError, type OuterCliError, writeJson, writeOut } from "#cli/output"
import { decodeData, loadSession, type SessionOptions } from "#cli/session"

type CliEnvironment = Readonly<Record<string, string | undefined>>

const HOSTED_SETTINGS_FILE = "/etc/outer/gateway.env"
const HOSTED_RUNTIME_ROOT = "/var/lib/outer"
const UPDATE_SPOOL_FOLDER = "update-spool"
const UPDATE_NOW_REQUEST = "update-now.request"
const UPDATE_NOW_ANSWER = "update-now.answer"
const SPOOL_ANSWER_POLLS = 240
const SPOOL_ANSWER_POLL_EVERY = "250 millis"
const MAX_SPOOL_FILE_BYTES = 65_536
const THIS_COMPUTER = "this"

const ComputerSchema = Schema.Struct({
  identity: Schema.Struct({
    computerId: Schema.String,
    displayName: Schema.String,
  }),
})

const OverviewSchema = Schema.Struct({
  computer: ComputerSchema,
  computers: Schema.Array(
    Schema.Struct({
      status: Schema.String,
      computer: ComputerSchema,
    }),
  ),
  outerNames: Schema.Record(Schema.String, Schema.String),
})

const UpdateAnswerSchema = Schema.Struct({ requested: Schema.Boolean })

const SpoolAnswerSchema = Schema.Struct({
  requested: Schema.Boolean,
  message: Schema.optional(Schema.String),
  computerId: Schema.String,
  name: Schema.String,
})

type Computer = {
  readonly computerId: string
  readonly name: string
  readonly outerName: string | undefined
  readonly self: boolean
}

type HostedComputer = {
  readonly spool: string
  readonly computerId: string | undefined
  readonly name: string | undefined
}

const settingsValue = (text: string, name: string) => {
  const line = text
    .split("\n")
    .map((entry) => entry.trim())
    .find((entry) => entry.startsWith(`${name}=`))
  if (line === undefined) return undefined
  const value = line.slice(name.length + 1).trim()
  const unquoted =
    value.length >= 2 &&
    (value.startsWith('"') || value.startsWith("'")) &&
    value.endsWith(value[0]!)
      ? value.slice(1, -1)
      : value
  return unquoted === "" ? undefined : unquoted
}

const isFolder = (path: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const symlink = yield* fs.readLink(path).pipe(Effect.option)
    if (Option.isSome(symlink)) return false
    return yield* fs.stat(path).pipe(
      Effect.map((info) => info.type === "Directory"),
      Effect.orElseSucceed(() => false),
    )
  })

const hostedComputer = (environment: CliEnvironment) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const settings = yield* fs
      .readFileString(HOSTED_SETTINGS_FILE)
      .pipe(Effect.orElseSucceed(() => ""))
    const runtimeRoots = [
      environment.OUTER_RUNTIME_ROOT,
      settingsValue(settings, "OUTER_RUNTIME_ROOT"),
      HOSTED_RUNTIME_ROOT,
    ].filter((root): root is string => root !== undefined && root !== "")
    const candidates = [
      environment.OUTER_UPDATE_SPOOL,
      ...runtimeRoots.map((root) => path.join(root, UPDATE_SPOOL_FOLDER)),
    ].filter((spool): spool is string => spool !== undefined && spool !== "")
    for (const spool of candidates)
      if (yield* isFolder(spool))
        return Option.some({
          spool,
          computerId:
            environment.OUTER_COMPUTER_ID ??
            settingsValue(settings, "OUTER_COMPUTER_ID"),
          name:
            environment.OUTER_COMPUTER_DISPLAY_NAME ??
            settingsValue(settings, "OUTER_COMPUTER_DISPLAY_NAME"),
        })
    return Option.none<HostedComputer>()
  })

const sameName = (wanted: string, name: string) =>
  wanted.toLowerCase() === name.toLowerCase()

const namesOf = (computer: {
  readonly computerId: string
  readonly name: string | undefined
  readonly outerName: string | undefined
}) =>
  [
    computer.computerId,
    computer.name,
    computer.name === undefined ? undefined : outerComputerLabel(computer.name),
    computer.outerName,
    computer.outerName === undefined
      ? undefined
      : `${computer.outerName}.outer`,
  ].filter((name): name is string => name !== undefined && name !== "")

const namesItself = (wanted: string | undefined, computer: HostedComputer) =>
  wanted === undefined ||
  sameName(wanted, THIS_COMPUTER) ||
  (computer.computerId !== undefined &&
    namesOf({
      computerId: computer.computerId,
      name: computer.name,
      outerName: undefined,
    }).some((name) => sameName(wanted, name)))

const readBoundedRegularFile = (filePath: string) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const symlink = yield* fs.readLink(filePath).pipe(Effect.option)
      if (Option.isSome(symlink)) return undefined
      const handle = yield* fs.open(filePath, { flag: "r" })
      const stat = yield* handle.stat
      if (stat.type !== "File" || stat.size > BigInt(MAX_SPOOL_FILE_BYTES))
        return undefined
      const bytes = yield* handle.readAlloc(MAX_SPOOL_FILE_BYTES)
      return Option.match(bytes, {
        onNone: () => "",
        onSome: (chunk) => new TextDecoder().decode(chunk),
      })
    }),
  ).pipe(Effect.orElseSucceed(() => undefined))

const answerIn = (answer: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    for (let poll = 0; poll < SPOOL_ANSWER_POLLS; poll += 1) {
      yield* Effect.sleep(SPOOL_ANSWER_POLL_EVERY)
      const text = yield* readBoundedRegularFile(answer)
      if (text === undefined) continue
      yield* fs.remove(answer).pipe(Effect.ignore)
      return Option.getOrUndefined(
        Schema.decodeUnknownOption(Schema.fromJsonString(SpoolAnswerSchema))(
          text,
        ),
      )
    }
    return undefined
  })

const localSpool = (environment: CliEnvironment) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const [gateway] = yield* localGateways(environment)
    if (gateway === undefined) return undefined
    const spool = path.join(gateway.runtimeRoot, UPDATE_SPOOL_FOLDER)
    return (yield* isFolder(spool)) ? spool : undefined
  })

const askThroughSpool = (spool: string, json: boolean) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const request = path.join(spool, UPDATE_NOW_REQUEST)
    const answer = path.join(spool, UPDATE_NOW_ANSWER)
    const partial = `${request}.${String(process.pid)}.${nodeCrypto.randomUUID()}.partial`
    const payload = `${JSON.stringify({ requestedAt: new Date().toISOString() })}\n`
    const refused = (cause: { readonly message: string }) =>
      cliError(
        "refused",
        `Could not ask this computer's Gateway to update through ${spool}: ${cause.message} Run outer update as the Gateway's user, or as root.`,
      )
    if (!(yield* isFolder(spool)))
      return yield* refused({
        message: "The update spool is not a regular directory.",
      })
    yield* fs.remove(answer).pipe(Effect.ignore)
    yield* Effect.try({
      try: () => {
        const flags =
          nodeFs.constants.O_WRONLY |
          nodeFs.constants.O_CREAT |
          nodeFs.constants.O_EXCL |
          (nodeFs.constants.O_NOFOLLOW ?? 0)
        const fd = nodeFs.openSync(partial, flags, 0o600)
        try {
          nodeFs.writeFileSync(fd, payload, "utf8")
          if (process.getuid?.() === 0) {
            const owner = nodeFs.lstatSync(spool)
            if (!owner.isDirectory() || owner.isSymbolicLink())
              throw new Error("The update spool is not a regular directory.")
            nodeFs.fchownSync(fd, owner.uid, owner.gid)
          }
        } finally {
          nodeFs.closeSync(fd)
        }
      },
      catch: (cause) =>
        refused({
          message: cause instanceof Error ? cause.message : String(cause),
        }),
    }).pipe(
      Effect.tapError(() => fs.remove(partial).pipe(Effect.ignore)),
      Effect.onInterrupt(() => fs.remove(partial).pipe(Effect.ignore)),
    )
    yield* fs.rename(partial, request).pipe(
      Effect.mapError(refused),
      Effect.tapError(() => fs.remove(partial).pipe(Effect.ignore)),
      Effect.onInterrupt(() => fs.remove(partial).pipe(Effect.ignore)),
    )
    const answered = yield* answerIn(answer)
    if (answered === undefined) {
      const currentRequest = yield* readBoundedRegularFile(request)
      const untaken = currentRequest === payload
      if (untaken) yield* fs.remove(request).pipe(Effect.ignore)
      return yield* cliError(
        "failed",
        untaken
          ? "This computer's Gateway did not take the update request within a minute. Check that Outer is running with outer status."
          : "This computer's Gateway took the update request but did not answer within a minute. The Computers page shows whether it is updating.",
      )
    }
    if (!answered.requested)
      return yield* cliError(
        "refused",
        answered.message ?? `${answered.name} was not asked to update.`,
      )
    return yield* json
      ? writeJson({
          computer: answered.computerId,
          name: answered.name,
          requested: true,
          through: "update-spool",
        })
      : writeOut(
          `Updating ${answered.name}. The Computers page shows the progress, and Outer may restart here.`,
        )
  })

const computersOf = (overview: typeof OverviewSchema.Type) => {
  const self = overview.computer.identity.computerId
  const of = (computerId: string, name: string, isSelf: boolean): Computer => ({
    computerId,
    name,
    outerName: overview.outerNames[computerId] || undefined,
    self: isSelf,
  })
  return [
    of(self, overview.computer.identity.displayName, true),
    ...overview.computers
      .filter(
        (computer) =>
          computer.status === "active" &&
          computer.computer.identity.computerId !== self,
      )
      .map((computer) =>
        of(
          computer.computer.identity.computerId,
          computer.computer.identity.displayName,
          false,
        ),
      ),
  ]
}

const chosenComputer = (
  computers: ReadonlyArray<Computer>,
  wanted: string | undefined,
): Effect.Effect<Computer, OuterCliError> => {
  if (wanted === undefined || sameName(wanted, THIS_COMPUTER)) {
    const self = computers.find((computer) => computer.self)
    return self === undefined
      ? Effect.fail(
          cliError("failed", "The Gateway did not name this computer."),
        )
      : Effect.succeed(self)
  }
  const matching = computers.filter((computer) =>
    namesOf(computer).some((name) => sameName(wanted, name)),
  )
  const listed = computers
    .map((computer) =>
      computer.self ? `${computer.name} (this computer)` : computer.name,
    )
    .join(", ")
  if (matching.length === 1) return Effect.succeed(matching[0]!)
  if (matching.length === 0)
    return Effect.fail(
      cliError(
        "invalid_arguments",
        `No computer of yours is called ${wanted}. Your computers: ${listed}.`,
      ),
    )
  return Effect.fail(
    cliError(
      "invalid_arguments",
      `More than one computer is called ${wanted}: ${matching.map((computer) => `${computer.name} (${computer.outerName === undefined ? computer.computerId : `${computer.outerName}.outer`})`).join(", ")}. Name it by its .outer name.`,
    ),
  )
}

const requestThroughGateway = (input: {
  readonly session: SessionOptions
  readonly json: boolean
  readonly environment: CliEnvironment
  readonly computer: string | undefined
}) =>
  Effect.gen(function* () {
    const active = yield* loadSession({
      options: input.session,
      environment: input.environment,
    })
    const overview = yield* decodeData(
      OverviewSchema,
      yield* active.call("computers.pair.overview"),
    )
    const computer = yield* chosenComputer(
      computersOf(overview),
      input.computer,
    )
    const answer = yield* decodeData(
      UpdateAnswerSchema,
      yield* active.call("computers.pair.update", {
        body: { computerId: computer.computerId },
      }),
    )
    if (input.json) {
      yield* writeJson({
        computer: computer.computerId,
        name: computer.name,
        requested: answer.requested,
        through: "gateway",
      })
      return
    }
    if (!answer.requested) {
      yield* writeOut(`${computer.name} was not asked to update.`)
      return
    }
    yield* writeOut(
      computer.self
        ? `Updating ${computer.name}. The Computers page shows the progress, and Outer may restart here.`
        : `Updating ${computer.name}. The Computers page shows the progress, and Outer may restart there.`,
    )
  })

const SIGNED_OUT_ELSEWHERE =
  "No one is signed in to Outer here, so outer update can update only this computer: run it with no computer named. To update another computer, run outer login first, or run outer update <computer> on one of your computers you are signed in to."

export function update(input: {
  readonly session: SessionOptions
  readonly json: boolean
  readonly environment: CliEnvironment
  readonly computer: string | undefined
}) {
  return Effect.gen(function* () {
    const hosted = yield* hostedComputer(input.environment)
    if (Option.isSome(hosted) && namesItself(input.computer, hosted.value))
      return yield* askThroughSpool(hosted.value.spool, input.json)
    return yield* requestThroughGateway(input).pipe(
      Effect.catchIf(
        (error) => error.code === "not_signed_in",
        (signedOut) =>
          Effect.gen(function* () {
            if (
              input.computer !== undefined &&
              !sameName(input.computer, THIS_COMPUTER)
            )
              return yield* cliError("not_signed_in", SIGNED_OUT_ELSEWHERE)
            const spool = yield* localSpool(input.environment)
            if (spool === undefined) return yield* signedOut
            return yield* askThroughSpool(spool, input.json)
          }),
      ),
    )
  })
}
