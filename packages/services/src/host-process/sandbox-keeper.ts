import { makeExplicitProcessEnvironment } from "@outer/process-environment/host"
import { PLACE_SERVER_REPLACED_ENVIRONMENT } from "@outer/gate/contracts/place-server"
import { spawn } from "@outer/process-environment/native"
import {
  observeLocalProcessBirth,
  terminateObservedLocalProcess,
} from "#services/host-process/process-identity"
import {
  Data,
  Duration,
  Effect,
  FileSystem,
  Option,
  Path,
  Schedule,
  Schema,
} from "effect"

const SANDBOX_KEEPER_NAME = "outer-sandbox-keeper"

const KEEPER_RECORD = "keeper.json"
const KEEP_MARK = "keep"
const KEEPER_INFO = "info.json"
const KEEPER_WATCHER = "watcher"
const KEEPER_INIT = "hold"
const KEEPER_JOINED = "joined"
const KEEPER_READY_CHECKS = 150
const KEEPER_GONE_CHECKS = 50
const KEEPER_CHECK_EVERY = Duration.millis(100)
const KEEPER_READ_TRIES = 5
const SYSTEM_PATH = "/usr/bin:/bin"

const OUTSIDE_THE_GATEWAY = '"$@" </dev/null >/dev/null 2>&1 &'

const WATCHER_SCRIPT =
  'folder=$1; shift; echo $$ >"$folder/watcher"; "$@" 3>"$folder/info.json" </dev/null >/dev/null 2>&1 & child=$!; while [ -e "$folder/keep" ] && kill -0 "$child" 2>/dev/null; do sleep 1; done; kill -KILL "$child" 2>/dev/null'

const JOIN_TARGET =
  'test "$(PATH=/usr/bin:/bin readlink "/proc/$1/ns/pid")" = "$2" || exit 125; target=$1; init=$3; carry=$4; shift 4; '

const JOIN_CARRY = 'set -- ${carry:+--set "$carry"} -- "$@"; '

const SAME_NETWORK_SCOPED =
  'net=--net; kept=$(PATH=/usr/bin:/bin readlink "/proc/$target/ns/net"); here=$(PATH=/usr/bin:/bin readlink /proc/self/ns/net); if [ -n "$kept" ] && [ "$kept" = "$here" ]; then net=; set -- "$init" own-sockets -- "$@"; fi; '

const RELAY_JOIN_SCRIPT = `${JOIN_TARGET}${SAME_NETWORK_SCOPED}${JOIN_CARRY}exec /usr/bin/nsenter --target "$target" --user --mount $net --pid --ipc --uts --preserve-credentials --wd="$(pwd)" -- "$init" ${KEEPER_JOINED} "$@"`

const NETWORK_JOIN_SCRIPT = `${JOIN_TARGET}${JOIN_CARRY}exec /usr/bin/nsenter --target "$target" --user --net --preserve-credentials -- "$init" ${KEEPER_JOINED} "$@"`

const KeeperRecordSchema = Schema.Struct({
  watcher: Schema.Int,
  target: Schema.Int,
  targetBirth: Schema.String,
  pidNamespace: Schema.String,
  binds: Schema.Array(Schema.String),
  bounds: Schema.String,
  needs: Schema.Array(Schema.String),
  init: Schema.String,
  scoped: Schema.optional(Schema.Boolean),
}).annotate({
  identifier: "SandboxKeeperRecord",
  description:
    "What keeps one held sandboxed server's namespaces alive outside the Gateway: the watcher process the Gateway started, the first process of the kept sandbox (Outer's exec server holding it as the pid namespace's init) with its birth and its pid namespace, every folder that sandbox binds, the rules that bound it, the folders its last launch needed, the exec server copy that holds it, and whether that first process runs under the exec server's own-sockets step, as a sandbox that shares this computer's network must.",
})
type KeeperRecord = typeof KeeperRecordSchema.Type

const KeeperInfoSchema = Schema.Struct({ "child-pid": Schema.Int })

export class SandboxKeeperFailed extends Data.TaggedError(
  "SandboxKeeperFailed",
)<{
  readonly message: string
}> {}

export class SandboxKeeperNotKnownGone extends Data.TaggedError(
  "SandboxKeeperNotKnownGone",
)<{
  readonly message: string
}> {}

export class SandboxKeeperUnrecorded extends Data.TaggedError(
  "SandboxKeeperUnrecorded",
)<{
  readonly message: string
}> {}

const unreadable = (what: string) => (cause: { readonly message: string }) =>
  new SandboxKeeperNotKnownGone({
    message: `${what} could not be read: ${cause.message}`,
  })

const readAgain = <A, R>(
  read: Effect.Effect<A, SandboxKeeperNotKnownGone, R>,
) =>
  read.pipe(
    Effect.retry({
      times: KEEPER_READ_TRIES - 1,
      schedule: Schedule.spaced(KEEPER_CHECK_EVERY),
    }),
  )

type SandboxKeeperJoin = {
  readonly command: string
  readonly args: ReadonlyArray<string>
}

type KeptSandbox = {
  readonly relay: SandboxKeeperJoin
  readonly network: SandboxKeeperJoin
  readonly fresh: boolean
  readonly holder: string
}

const SANDBOX_KEEPER_RULES_CHANGED =
  "this place's sandbox rules changed, so the sandbox kept for its terminals was replaced and what ran in it ended"

const SANDBOX_KEEPER_BUILD_CHANGED =
  "the sandbox kept for this server did not hold every folder this build of it runs from, so it was replaced and what ran in it ended"

const failed = (message: string) => () => new SandboxKeeperFailed({ message })

const unrecorded = (cause: { readonly message: string }) =>
  new SandboxKeeperUnrecorded({
    message: `its record could not be written: ${cause.message}`,
  })

const writeRecord = (folder: string, record: KeeperRecord) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const file = path.join(folder, KEEPER_RECORD)
    const staged = `${file}.${String(process.pid)}.${String(Date.now())}`
    yield* fs
      .writeFileString(staged, JSON.stringify(record), { mode: 0o600 })
      .pipe(
        Effect.andThen(fs.rename(staged, file)),
        Effect.tapError(() =>
          fs.remove(staged, { force: true }).pipe(Effect.ignore),
        ),
        Effect.mapError(unrecorded),
      )
  })

function within(root: string, entry: string) {
  return (
    entry === root || entry.startsWith(root.endsWith("/") ? root : `${root}/`)
  )
}

function keeperCovers(
  binds: ReadonlyArray<string>,
  needs: ReadonlyArray<string>,
) {
  return needs.every((entry) => binds.some((bind) => within(bind, entry)))
}

function joinsOf(
  record: KeeperRecord,
  replaced: string,
  fresh: boolean,
): KeptSandbox {
  const target = [String(record.target), record.pidNamespace, record.init]
  const carry =
    replaced === "" ? "" : `${PLACE_SERVER_REPLACED_ENVIRONMENT}=${replaced}`
  return {
    fresh,
    holder: `${String(record.target)}:${record.pidNamespace}`,
    relay: {
      command: "/bin/sh",
      args: ["-c", RELAY_JOIN_SCRIPT, SANDBOX_KEEPER_NAME, ...target, carry],
    },
    network: {
      command: "/bin/sh",
      args: ["-c", NETWORK_JOIN_SCRIPT, SANDBOX_KEEPER_NAME, ...target, ""],
    },
  }
}

export function withoutPrivileges(
  join: SandboxKeeperJoin,
  execServer: string,
): SandboxKeeperJoin {
  return {
    command: join.command,
    args: [...join.args, execServer, KEEPER_JOINED, "--"],
  }
}

export function sandboxKeeperJoinOf(launch: ReadonlyArray<string>) {
  return (
    launch[0] === "/bin/sh" &&
    launch[1] === "-c" &&
    launch[2] === RELAY_JOIN_SCRIPT &&
    launch[3] === SANDBOX_KEEPER_NAME
  )
}

const readRecord = (folder: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const text = yield* readAgain(
      fs
        .readFileString(path.join(folder, KEEPER_RECORD))
        .pipe(
          Effect.catch((cause) =>
            cause.reason._tag === "NotFound"
              ? Effect.succeed("")
              : Effect.fail(unreadable("its record")(cause)),
          ),
        ),
    )
    return Schema.decodeUnknownOption(
      Schema.fromJsonString(KeeperRecordSchema),
    )(text)
  })

const pidNamespaceOf = (processId: number) =>
  FileSystem.FileSystem.use((fs) =>
    fs.readLink(`/proc/${String(processId)}/ns/pid`),
  ).pipe(
    Effect.map((link) => Option.some(link)),
    Effect.catch((cause) =>
      cause.reason._tag === "NotFound"
        ? Effect.succeed(Option.none<string>())
        : Effect.fail(unreadable("its pid namespace")(cause)),
    ),
  )

const keptNetworkOf = (processId: number) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const kept = yield* fs.readLink(`/proc/${String(processId)}/ns/net`)
    const here = yield* fs.readLink("/proc/self/ns/net")
    return kept === "" || here === ""
      ? null
      : kept === here
        ? "allowed"
        : "denied"
  }).pipe(Effect.orElseSucceed(() => null))

const keeperAlive = (folder: string, record: KeeperRecord) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const marked = yield* readAgain(
      fs
        .exists(path.join(folder, KEEP_MARK))
        .pipe(Effect.mapError(unreadable("its mark"))),
    )
    if (!marked) return false
    const birth = yield* readAgain(
      observeLocalProcessBirth(record.target).pipe(
        Effect.mapError((cause) =>
          unreadable("its first process")({ message: String(cause) }),
        ),
      ),
    )
    if (birth !== record.targetBirth) return false
    const namespace = yield* readAgain(pidNamespaceOf(record.target))
    return Option.isSome(namespace) && namespace.value === record.pidNamespace
  })

const birthOf = (processId: number) =>
  readAgain(
    observeLocalProcessBirth(processId).pipe(
      Effect.mapError((cause) =>
        unreadable("its first process")({ message: String(cause) }),
      ),
    ),
  )

const awaitGone = (record: KeeperRecord) =>
  Effect.gen(function* () {
    for (let check = 0; check < KEEPER_GONE_CHECKS; check += 1) {
      const birth = yield* birthOf(record.target)
      if (birth !== record.targetBirth) return true
      yield* Effect.sleep(KEEPER_CHECK_EVERY)
    }
    return false
  })

const endUnheeded = (record: KeeperRecord) =>
  Effect.gen(function* () {
    yield* Effect.logWarning(
      "A held server's kept sandbox did not end when its mark was removed, so the Gateway ended its first process itself.",
      { target: record.target },
    )
    yield* terminateObservedLocalProcess({
      processId: record.target,
      birthIdentity: record.targetBirth,
    }).pipe(
      Effect.mapError(
        (cause) =>
          new SandboxKeeperNotKnownGone({
            message: `the sandbox an earlier Gateway kept for this server did not end when asked, and ending its first process failed: ${cause.message}`,
          }),
      ),
    )
    if (!(yield* awaitGone(record)))
      yield* new SandboxKeeperNotKnownGone({
        message:
          "the sandbox an earlier Gateway kept for this server did not end when asked or when the Gateway ended its first process",
      })
  })

const endKeeper = (folder: string, record: Option.Option<KeeperRecord>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs.remove(path.join(folder, KEEP_MARK), { force: true })
    if (Option.isSome(record) && !(yield* awaitGone(record.value)))
      yield* endUnheeded(record.value)
  })

const startKeeper = (input: {
  readonly folder: string
  readonly launch: ReadonlyArray<string>
  readonly binds: ReadonlyArray<string>
  readonly bounds: string
  readonly needs: ReadonlyArray<string>
  readonly init: string
  readonly compare: boolean
  readonly scoped: boolean
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs
      .makeDirectory(input.folder, { recursive: true, mode: 0o700 })
      .pipe(Effect.mapError(failed("its folder could not be made")))
    const info = path.join(input.folder, KEEPER_INFO)
    const watcherFile = path.join(input.folder, KEEPER_WATCHER)
    yield* fs.remove(info, { force: true }).pipe(Effect.ignore)
    yield* fs.remove(watcherFile, { force: true }).pipe(Effect.ignore)
    yield* fs
      .writeFileString(path.join(input.folder, KEEP_MARK), "", { mode: 0o600 })
      .pipe(Effect.mapError(failed("its mark could not be written")))
    const environment = yield* makeExplicitProcessEnvironment({
      purpose: "what keeps a held sandboxed server's namespaces alive",
      environment: { PATH: SYSTEM_PATH },
    }).pipe(Effect.mapError(failed("its environment could not be made")))
    yield* Effect.try({
      try: () =>
        spawn(
          "/bin/sh",
          [
            "-c",
            OUTSIDE_THE_GATEWAY,
            SANDBOX_KEEPER_NAME,
            "/bin/sh",
            "-c",
            WATCHER_SCRIPT,
            SANDBOX_KEEPER_NAME,
            input.folder,
            ...input.launch,
            input.init,
            KEEPER_INIT,
          ],
          { cwd: "/", detached: true, stdio: "ignore", env: environment },
        ).unref(),
      catch: (cause) =>
        new SandboxKeeperFailed({
          message: `its watcher could not start: ${String(cause)}`,
        }),
    })
    let target: number | undefined
    let watcher: number | undefined
    for (
      let check = 0;
      check < KEEPER_READY_CHECKS &&
      (target === undefined || watcher === undefined);
      check += 1
    ) {
      yield* Effect.sleep(KEEPER_CHECK_EVERY)
      const text = yield* fs
        .readFileString(info)
        .pipe(Effect.orElseSucceed(() => ""))
      target = Option.getOrUndefined(
        Schema.decodeUnknownOption(Schema.fromJsonString(KeeperInfoSchema))(
          text,
        ),
      )?.["child-pid"]
      const watcherText = yield* fs
        .readFileString(watcherFile)
        .pipe(Effect.orElseSucceed(() => ""))
      watcher = /^\d+\n$/u.test(watcherText)
        ? Number.parseInt(watcherText, 10)
        : undefined
    }
    if (target === undefined || watcher === undefined)
      return yield* endKeeper(input.folder, Option.none()).pipe(
        Effect.andThen(
          Effect.fail(
            new SandboxKeeperFailed({
              message: "its sandbox did not start within 15 seconds",
            }),
          ),
        ),
      )
    const started = target
    const startedWatcher = watcher
    return yield* Effect.gen(function* () {
      const birth = yield* birthOf(started)
      const namespace = Option.getOrUndefined(
        yield* readAgain(pidNamespaceOf(started)),
      )
      if (birth === null || namespace === undefined)
        return yield* new SandboxKeeperFailed({
          message: "its sandbox ended as it started",
        })
      const record: KeeperRecord = {
        watcher: startedWatcher,
        target: started,
        targetBirth: birth,
        pidNamespace: namespace,
        binds: [...input.binds],
        bounds: input.compare ? input.bounds : "",
        needs: [...input.needs],
        init: input.init,
        scoped: input.scoped,
      }
      yield* writeRecord(input.folder, record).pipe(
        Effect.tapError(() =>
          endKeeper(input.folder, Option.some(record)).pipe(Effect.ignore),
        ),
      )
      return record
    }).pipe(
      Effect.tapError(() =>
        fs
          .remove(path.join(input.folder, KEEP_MARK), { force: true })
          .pipe(Effect.ignore),
      ),
    )
  })

export const keptSandboxProcesses = (folder: string) =>
  Effect.gen(function* () {
    const record = yield* readRecord(folder)
    if (Option.isNone(record)) return []
    const alive = yield* keeperAlive(folder, record.value)
    return alive ? [record.value.watcher, record.value.target] : []
  }).pipe(Effect.orElseSucceed((): Array<number> => []))

export const keptSandbox = (input: {
  readonly folder: string
  readonly launch: ReadonlyArray<string>
  readonly binds: ReadonlyArray<string>
  readonly needs: ReadonlyArray<string>
  readonly bounds: string
  readonly init: string
  readonly compare: boolean
  readonly network: "allowed" | "denied"
  readonly scoped: boolean
}) =>
  Effect.gen(function* () {
    const recorded = yield* readRecord(input.folder)
    let replaced = ""
    if (Option.isSome(recorded)) {
      const alive = yield* keeperAlive(input.folder, recorded.value)
      const kept = alive ? yield* keptNetworkOf(recorded.value.target) : null
      const same =
        kept === input.network &&
        (kept === "denied" || recorded.value.scoped === true) &&
        (!input.compare ||
          recorded.value.bounds === "" ||
          recorded.value.bounds === input.bounds)
      if (alive && same && keeperCovers(recorded.value.binds, input.needs))
        return joinsOf(
          yield* rememberNeeds(
            input.folder,
            recorded.value,
            input.needs,
            input.compare ? input.bounds : recorded.value.bounds,
          ),
          "",
          false,
        )
      if (alive) {
        replaced = same
          ? SANDBOX_KEEPER_BUILD_CHANGED
          : SANDBOX_KEEPER_RULES_CHANGED
        yield* Effect.logWarning(
          same
            ? "A held server's kept sandbox does not hold every folder this build of the server runs from, so it was ended with what ran in it and a new one kept."
            : "A held server's kept sandbox was bound by other rules than this place has now, so it was ended with what ran in it and a new one kept.",
          {
            folder: input.folder,
            missing: input.needs.filter(
              (entry) => !keeperCovers(recorded.value.binds, [entry]),
            ),
            kept: same ? undefined : recorded.value.bounds,
            now: same ? undefined : input.bounds,
            keptNetwork: same ? undefined : (kept ?? "unknown"),
            keptScoped: same ? undefined : recorded.value.scoped === true,
            network: same ? undefined : input.network,
          },
        )
      }
      yield* endKeeper(input.folder, recorded)
    }
    return joinsOf(yield* startKeeper(input), replaced, true)
  })

const rememberNeeds = (
  folder: string,
  record: KeeperRecord,
  needs: ReadonlyArray<string>,
  bounds: string,
) =>
  Effect.gen(function* () {
    if (
      bounds === record.bounds &&
      needs.every((entry) => record.needs.includes(entry))
    )
      return record
    const kept: KeeperRecord = {
      ...record,
      bounds,
      needs: [...new Set([...record.needs, ...needs])],
    }
    yield* writeRecord(folder, kept)
    return kept
  })
