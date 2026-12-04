import { Database } from "bun:sqlite"
import { ne } from "drizzle-orm"
import { drizzle } from "drizzle-orm/bun-sqlite"
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core"
import {
  observeLocalProcessBirth,
  observeLocalProcessCommand,
} from "@outer/services/host-process"
import { Duration, Effect, FileSystem, Option, Path, Schema } from "effect"
import { driverError, type DriverError } from "#environment-driver/contracts"

const ENDING_GRACE_CHECKS = 40
const ENDING_CHECK_EVERY = Duration.millis(250)
const WRITTEN_AFTER_START_SLACK_MILLIS = 1000
const COMMAND_CHARACTERS = 300
const DARWIN_SYSTEM_LIBRARY = "/usr/lib/libSystem.B.dylib"
const PROC_PIDTBSDINFO = 3
const PROC_BSDINFO_BYTES = 136
const PROC_BSDINFO_STATUS = 4
const PROC_BSDINFO_PARENT = 16
const PROC_BSDINFO_USER = 20
const PROC_BSDINFO_GROUP = 100
const PROC_BSDINFO_START_SECONDS = 120
const PROC_BSDINFO_START_MICROSECONDS = 128
const DARWIN_ZOMBIE_STATUS = 5
const LISTED_PROCESSES = 32_768
const LINUX_STATE_FIELD = 0
const LINUX_PARENT_FIELD = 1
const LINUX_GROUP_FIELD = 2
const LINUX_SESSION_FIELD = 3
const LINUX_START_FIELD = 19
const LINUX_CLOCK_TICKS_PER_SECOND = 100
const MILLIS_PER_SECOND = 1000
const MICROS_PER_MILLI = 1000
const GATEWAY_STORE = "gateway.sqlite"
const HELD_EGRESS_FOLDER = ["data", "held-place-servers", "egress"] as const
const HELD_EGRESS_LISTENING = "listening.json"
const HELD_EGRESS_INSIDE = "inside.json"
const KEEPERS_FOLDER = ["data", "held-place-servers", "keepers"] as const
const KEEPER_RECORD = "keeper.json"

const placeServerHolders = sqliteTable("outer_place_server_holders", {
  processId: integer("process_id").notNull(),
  birthIdentity: text("birth_identity").notNull(),
  executable: text("executable").notNull(),
})

const placeInstances = sqliteTable("outer_place_instances", {
  processId: integer("process_id"),
  birthIdentity: text("birth_identity"),
  executable: text("executable_path").notNull(),
  state: text("state").notNull(),
})

const ListeningSchema = Schema.fromJsonString(
  Schema.Struct({ pid: Schema.Int }),
)

const KeeperSchema = Schema.fromJsonString(
  Schema.Struct({ watcher: Schema.Int }),
)

type ProcessFacts = {
  readonly pid: number
  readonly parentPid: number
  readonly group: number
  readonly session: number
  readonly startedMillis: number
}

type RecordedReason = "holder" | "instance" | "forwarder" | "keeper" | "adopted"

type LeftoverReason = RecordedReason | "session" | "group"

type LeftoverProcess = {
  readonly pid: number
  readonly command: string
  readonly why: LeftoverReason
}

type Recorded = {
  readonly pid: number
  readonly why: RecordedReason
}

type Ending = ProcessFacts & {
  readonly why: LeftoverReason
  readonly command: string
}

const identityOf = (facts: {
  readonly pid: number
  readonly startedMillis: number
}) => `${String(facts.pid)}:${String(facts.startedMillis)}`

const ownUser = Effect.suspend(() => {
  const owner = process.getuid?.()
  return owner === undefined
    ? Effect.fail(
        driverError(
          "unavailable",
          "This system names no user the driver runs as, so it cannot tell its own processes.",
        ),
      )
    : Effect.succeed(owner)
})

const darwinTable = Effect.gen(function* () {
  const owner = yield* ownUser
  const ffi = yield* Effect.tryPromise({
    try: () => import("bun:ffi"),
    catch: () =>
      driverError(
        "unavailable",
        "The driver could not load what reads the process table.",
      ),
  })
  const { symbols } = yield* Effect.try({
    try: () =>
      ffi.dlopen(DARWIN_SYSTEM_LIBRARY, {
        proc_listallpids: {
          args: [ffi.FFIType.ptr, ffi.FFIType.i32],
          returns: ffi.FFIType.i32,
        },
        proc_pidinfo: {
          args: [
            ffi.FFIType.i32,
            ffi.FFIType.i32,
            ffi.FFIType.u64,
            ffi.FFIType.ptr,
            ffi.FFIType.i32,
          ],
          returns: ffi.FFIType.i32,
        },
        getsid: { args: [ffi.FFIType.i32], returns: ffi.FFIType.i32 },
      }),
    catch: () =>
      driverError(
        "unavailable",
        "The driver could not open the system library that reads the process table.",
      ),
  })
  const listed = new Int32Array(LISTED_PROCESSES)
  const record = new Uint8Array(PROC_BSDINFO_BYTES)
  const view = new DataView(record.buffer)
  return Effect.sync((): Array<ProcessFacts> => {
    const count = symbols.proc_listallpids(ffi.ptr(listed), listed.byteLength)
    const rows: Array<ProcessFacts> = []
    for (const pid of listed.subarray(0, Math.max(0, count))) {
      if (pid <= 0) continue
      const written = symbols.proc_pidinfo(
        pid,
        PROC_PIDTBSDINFO,
        0n,
        ffi.ptr(record),
        record.byteLength,
      )
      if (
        written !== record.byteLength ||
        view.getUint32(PROC_BSDINFO_USER, true) !== owner ||
        view.getUint32(PROC_BSDINFO_STATUS, true) === DARWIN_ZOMBIE_STATUS
      )
        continue
      rows.push({
        pid,
        parentPid: view.getUint32(PROC_BSDINFO_PARENT, true),
        group: view.getUint32(PROC_BSDINFO_GROUP, true),
        session: symbols.getsid(pid),
        startedMillis:
          Number(view.getBigUint64(PROC_BSDINFO_START_SECONDS, true)) *
            MILLIS_PER_SECOND +
          Math.floor(
            Number(view.getBigUint64(PROC_BSDINFO_START_MICROSECONDS, true)) /
              MICROS_PER_MILLI,
          ),
      })
    }
    return rows
  })
})

const linuxFacts = (
  pid: number,
  stat: string,
  status: string,
  owner: number,
  bootMillis: number,
): ProcessFacts | undefined => {
  const user = /^Uid:\s+\d+\s+(\d+)/mu.exec(status)?.[1]
  const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ")
  const started = fields[LINUX_START_FIELD]
  if (
    user === undefined ||
    Number(user) !== owner ||
    fields[LINUX_STATE_FIELD] === "Z" ||
    started === undefined ||
    !/^\d+$/u.test(started)
  )
    return undefined
  return {
    pid,
    parentPid: Number(fields[LINUX_PARENT_FIELD]),
    group: Number(fields[LINUX_GROUP_FIELD]),
    session: Number(fields[LINUX_SESSION_FIELD]),
    startedMillis:
      bootMillis +
      Math.floor(
        (Number(started) * MILLIS_PER_SECOND) / LINUX_CLOCK_TICKS_PER_SECOND,
      ),
  }
}

const linuxTable = Effect.gen(function* () {
  const owner = yield* ownUser
  const fs = yield* FileSystem.FileSystem
  const unreadable = () =>
    driverError("unavailable", "The process table could not be read.")
  const boot = /^btime\s+(\d+)$/mu.exec(
    yield* fs.readFileString("/proc/stat").pipe(Effect.mapError(unreadable)),
  )?.[1]
  if (boot === undefined) return yield* Effect.fail(unreadable())
  const bootMillis = Number(boot) * MILLIS_PER_SECOND
  return Effect.gen(function* () {
    const names = yield* fs
      .readDirectory("/proc")
      .pipe(Effect.mapError(unreadable))
    const rows: Array<ProcessFacts> = []
    for (const name of names) {
      if (!/^\d+$/u.test(name)) continue
      const facts = yield* Effect.all([
        fs.readFileString(`/proc/${name}/stat`),
        fs.readFileString(`/proc/${name}/status`),
      ]).pipe(
        Effect.map(([stat, status]) =>
          linuxFacts(Number(name), stat, status, owner, bootMillis),
        ),
        Effect.orElseSucceed(() => undefined),
      )
      if (facts !== undefined) rows.push(facts)
    }
    return rows
  })
})

const platformTable = Effect.suspend(() =>
  process.platform === "darwin"
    ? darwinTable
    : process.platform === "linux"
      ? linuxTable
      : Effect.fail(
          driverError(
            "unavailable",
            `The driver cannot read the process table on ${process.platform}.`,
          ),
        ),
)

const signal = (pid: number, name: "SIGTERM" | "SIGKILL") =>
  Effect.try(() => process.kill(pid, name)).pipe(Effect.ignore)

const commandOf = (pid: number) =>
  observeLocalProcessCommand(pid).pipe(
    Effect.map((look) =>
      look.kind === "observed"
        ? look.words.join(" ").slice(0, COMMAND_CHARACTERS)
        : "",
    ),
    Effect.orElseSucceed(() => ""),
  )

const sparedBy = (table: ReadonlyArray<ProcessFacts>) => {
  const byPid = new Map(table.map((facts) => [facts.pid, facts]))
  const driver = byPid.get(process.pid)
  const spared = new Set<number>([0, 1, process.pid])
  for (
    let at = driver;
    at !== undefined && !spared.has(at.parentPid);
    at = byPid.get(at.parentPid)
  )
    spared.add(at.parentPid)
  for (const facts of table)
    if (facts.session === driver?.session || facts.group === driver?.group)
      spared.add(facts.pid)
  return spared
}

const recordedHolders = (root: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const store = path.join(root, GATEWAY_STORE)
    if (!(yield* fs.exists(store).pipe(Effect.orElseSucceed(() => false))))
      return []
    const rows = yield* Effect.acquireUseRelease(
      Effect.try(() => new Database(store, { readonly: true })),
      (client) =>
        Effect.gen(function* () {
          const database = drizzle({ client })
          const holders = yield* Effect.try(() =>
            database
              .select()
              .from(placeServerHolders)
              .all()
              .map((row) => ({ ...row, why: "holder" as const })),
          )
          const instances = yield* Effect.try(() =>
            database
              .select()
              .from(placeInstances)
              .where(ne(placeInstances.state, "gone"))
              .all(),
          ).pipe(Effect.orElseSucceed(() => []))
          return [
            ...holders,
            ...instances.flatMap((row) =>
              row.processId === null || row.birthIdentity === null
                ? []
                : [
                    {
                      processId: row.processId,
                      birthIdentity: row.birthIdentity,
                      executable: row.executable,
                      why: "instance" as const,
                    },
                  ],
            ),
          ]
        }),
      (client) => Effect.sync(() => client.close()),
    ).pipe(
      Effect.mapError(() =>
        driverError(
          "unavailable",
          `The environment's store at ${store} could not be read for the place servers and place instances its Gateway left running.`,
        ),
      ),
    )
    const verified: Array<Recorded> = []
    for (const row of rows) {
      const birth = yield* observeLocalProcessBirth(row.processId).pipe(
        Effect.orElseSucceed(() => null),
      )
      if (birth === null || birth !== row.birthIdentity) continue
      const look = yield* observeLocalProcessCommand(row.processId).pipe(
        Effect.orElseSucceed(() => null),
      )
      if (look?.kind !== "observed" || look.executable !== row.executable)
        continue
      verified.push({ pid: row.processId, why: row.why })
    }
    return verified
  })

const recordedIn = (input: {
  readonly folders: ReadonlyArray<string>
  readonly byPid: ReadonlyMap<number, ProcessFacts>
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const verified: Array<Recorded> = []
    for (const folder of input.folders)
      for (const [file, why, pidOf] of [
        [
          HELD_EGRESS_LISTENING,
          "forwarder",
          Schema.decodeUnknownEffect(ListeningSchema),
        ],
        [
          HELD_EGRESS_INSIDE,
          "forwarder",
          Schema.decodeUnknownEffect(ListeningSchema),
        ],
        [
          KEEPER_RECORD,
          "keeper",
          (text: string) =>
            Schema.decodeUnknownEffect(KeeperSchema)(text).pipe(
              Effect.map((kept) => ({ pid: kept.watcher })),
            ),
        ],
      ] as const) {
        const at = path.join(folder, file)
        const written = yield* fs.stat(at).pipe(
          Effect.map((info) => Option.getOrUndefined(info.mtime)),
          Effect.orElseSucceed(() => undefined),
        )
        if (written === undefined) continue
        const recorded = yield* fs.readFileString(at).pipe(
          Effect.flatMap(pidOf),
          Effect.orElseSucceed(() => undefined),
        )
        const facts =
          recorded === undefined ? undefined : input.byPid.get(recorded.pid)
        if (
          facts === undefined ||
          facts.startedMillis >
            written.getTime() + WRITTEN_AFTER_START_SLACK_MILLIS
        )
          continue
        const look = yield* observeLocalProcessCommand(facts.pid).pipe(
          Effect.orElseSucceed(() => null),
        )
        if (look?.kind !== "observed" || !look.words.includes(folder)) continue
        verified.push({ pid: facts.pid, why })
      }
    return verified
  })

const recordedForwarders = (
  root: string,
  byPid: ReadonlyMap<number, ProcessFacts>,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const foldersIn = (parts: ReadonlyArray<string>) =>
      fs.readDirectory(path.join(root, ...parts)).pipe(
        Effect.map((names) =>
          names.map((name) => path.join(root, ...parts, name)),
        ),
        Effect.orElseSucceed((): ReadonlyArray<string> => []),
      )
    return yield* recordedIn({
      folders: [
        ...(yield* foldersIn(HELD_EGRESS_FOLDER)),
        ...(yield* foldersIn(KEEPERS_FOLDER)),
      ],
      byPid,
    })
  })

const adoptedFromRoots = (
  roots: ReadonlyArray<string>,
  rows: ReadonlyArray<ProcessFacts>,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const folders = new Set<string>()
    for (const root of roots) {
      folders.add(path.resolve(root))
      folders.add(
        yield* fs
          .realPath(root)
          .pipe(Effect.orElseSucceed(() => path.resolve(root))),
      )
    }
    const found: Array<Recorded> = []
    for (const facts of rows) {
      if (facts.parentPid !== 1 || facts.pid === process.pid) continue
      const look = yield* observeLocalProcessCommand(facts.pid).pipe(
        Effect.orElseSucceed(() => null),
      )
      if (
        look?.kind === "observed" &&
        [...folders].some(
          (folder) =>
            look.executable.startsWith(`${folder}${path.sep}`) ||
            look.words.some((word) => word.includes(`${folder}${path.sep}`)),
        )
      )
        found.push({ pid: facts.pid, why: "adopted" })
    }
    return found
  })

const membersOf = (
  recorded: Recorded,
  rows: ReadonlyArray<ProcessFacts>,
  spared: ReadonlySet<number>,
) => {
  const leader = rows.find((facts) => facts.pid === recorded.pid)
  if (leader === undefined || spared.has(leader.pid)) return []
  const members: Array<ProcessFacts & { readonly why: LeftoverReason }> = [
    { ...leader, why: recorded.why },
  ]
  for (const facts of rows) {
    if (
      facts.pid === leader.pid ||
      spared.has(facts.pid) ||
      facts.startedMillis < leader.startedMillis
    )
      continue
    if (leader.session === leader.pid && facts.session === leader.pid)
      members.push({ ...facts, why: "session" })
    else if (leader.group === leader.pid && facts.group === leader.pid)
      members.push({ ...facts, why: "group" })
  }
  return members
}

export const endRecordedLeftovers = (
  roots: ReadonlyArray<string>,
): Effect.Effect<
  ReadonlyArray<LeftoverProcess>,
  DriverError,
  FileSystem.FileSystem | Path.Path
> =>
  Effect.gen(function* () {
    const table = yield* platformTable
    const rows = yield* table
    const byPid = new Map(rows.map((facts) => [facts.pid, facts]))
    const spared = sparedBy(rows)
    const recorded = new Map<number, Recorded>()
    for (const found of yield* adoptedFromRoots(roots, rows))
      recorded.set(found.pid, found)
    for (const root of new Set(roots)) {
      for (const found of yield* recordedHolders(root))
        recorded.set(found.pid, found)
      for (const found of yield* recordedForwarders(root, byPid))
        recorded.set(found.pid, found)
    }
    const ending = new Map<string, Ending>()
    for (const found of recorded.values())
      for (const member of membersOf(found, rows, spared))
        if (!ending.has(identityOf(member)))
          ending.set(identityOf(member), {
            ...member,
            command: yield* commandOf(member.pid),
          })
    if (ending.size === 0) return []
    for (const member of ending.values())
      if (recorded.has(member.pid)) yield* signal(member.pid, "SIGTERM")
    const stillThere = Effect.map(table, (now) =>
      now.filter((facts) => ending.has(identityOf(facts))),
    )
    for (let check = 0; check < ENDING_GRACE_CHECKS; check += 1) {
      const left = yield* stillThere
      if (!left.some((facts) => recorded.has(facts.pid))) break
      yield* Effect.sleep(ENDING_CHECK_EVERY)
    }
    for (const left of yield* stillThere) yield* signal(left.pid, "SIGKILL")
    return [...ending.values()].map(({ pid, command, why }) => ({
      pid,
      command,
      why,
    }))
  })
