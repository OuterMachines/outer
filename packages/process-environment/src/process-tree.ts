import { readdirSync, readFileSync } from "node:fs"
import * as Data from "effect/Data"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Result from "effect/Result"
import * as Schedule from "effect/Schedule"

const PROCESS_TREE_RETIREMENT_BOUND = Duration.seconds(2)
const PROCESS_TREE_SWEEP_SPACING_MILLIS = 25
const PROCESS_TABLE_READ_ATTEMPTS = 6
const DARWIN_PROCESS_TABLE_NAME = [1, 14, 0] as const
const DARWIN_KINFO_PROC_BYTES = 648
const DARWIN_PROCESS_STATE_OFFSET = 36
const DARWIN_PROCESS_ID_OFFSET = 40
const DARWIN_PARENT_PROCESS_ID_OFFSET = 560
const DARWIN_PROCESS_GROUP_OFFSET = 564
const DARWIN_ZOMBIE_STATE = 5

export type ProcessRow = {
  readonly pid: number
  readonly ppid: number
  readonly pgid: number
}

class ProcessTableUnavailable extends Data.TaggedError(
  "ProcessTableUnavailable",
)<{ readonly cause: unknown }> {}

export type ProcessTable = {
  readonly read: () => ReadonlyArray<ProcessRow> | undefined
  readonly close: Effect.Effect<void>
}

function darwinProcessRows(records: Uint8Array) {
  const view = new DataView(records.buffer, records.byteOffset)
  const rows: Array<ProcessRow> = []
  for (
    let offset = 0;
    offset + DARWIN_KINFO_PROC_BYTES <= records.byteLength;
    offset += DARWIN_KINFO_PROC_BYTES
  ) {
    if (records[offset + DARWIN_PROCESS_STATE_OFFSET] === DARWIN_ZOMBIE_STATE)
      continue
    rows.push({
      pid: view.getInt32(offset + DARWIN_PROCESS_ID_OFFSET, true),
      ppid: view.getInt32(offset + DARWIN_PARENT_PROCESS_ID_OFFSET, true),
      pgid: view.getInt32(offset + DARWIN_PROCESS_GROUP_OFFSET, true),
    })
  }
  return rows
}

const darwinProcessTable = Effect.gen(function* () {
  const { dlopen, FFIType, ptr } = yield* Effect.tryPromise({
    try: () => import("bun:ffi"),
    catch: (cause) => new ProcessTableUnavailable({ cause }),
  })
  const library = yield* Effect.try({
    try: () =>
      dlopen("/usr/lib/libSystem.B.dylib", {
        sysctl: {
          args: [
            FFIType.ptr,
            FFIType.u32,
            FFIType.ptr,
            FFIType.ptr,
            FFIType.ptr,
            FFIType.u64,
          ],
          returns: FFIType.i32,
        },
      }),
    catch: (cause) => new ProcessTableUnavailable({ cause }),
  })
  const name = Int32Array.from(DARWIN_PROCESS_TABLE_NAME)
  const length = new BigUint64Array(1)
  const snapshot = () => {
    length[0] = 0n
    if (
      library.symbols.sysctl(
        ptr(name),
        name.length,
        null,
        ptr(length),
        null,
        0,
      ) !== 0
    )
      return undefined
    const records = new Uint8Array(
      Number(length[0]) + 64 * DARWIN_KINFO_PROC_BYTES,
    )
    length[0] = BigInt(records.byteLength)
    return library.symbols.sysctl(
      ptr(name),
      name.length,
      ptr(records),
      ptr(length),
      null,
      0,
    ) === 0
      ? records.subarray(0, Number(length[0]))
      : undefined
  }
  const read = () => {
    for (let attempt = 0; attempt < PROCESS_TABLE_READ_ATTEMPTS; attempt += 1) {
      const records = snapshot()
      if (records !== undefined) return darwinProcessRows(records)
    }
    return undefined
  }
  return {
    read,
    close: Effect.sync(() => library.close()),
  } satisfies ProcessTable
})

function linuxProcessRow(stat: string): ReadonlyArray<ProcessRow> {
  const close = stat.lastIndexOf(")")
  const [state, ppid, pgid] = stat
    .slice(close + 2)
    .trim()
    .split(/\s+/u)
  return close < 0 || state === undefined || state === "Z" || state === "X"
    ? []
    : [
        {
          pid: Number.parseInt(stat, 10),
          ppid: Number(ppid),
          pgid: Number(pgid),
        },
      ]
}

const linuxProcessTable: ProcessTable = {
  read: () =>
    Result.getOrUndefined(
      Result.try(() =>
        readdirSync("/proc")
          .filter((entry) => /^\d+$/u.test(entry))
          .map((entry) =>
            Result.getOrElse(
              Result.try(() => readFileSync(`/proc/${entry}/stat`, "utf8")),
              () => "",
            ),
          )
          .flatMap(linuxProcessRow),
      ),
    ),
  close: Effect.void,
}

const emptyProcessTable: ProcessTable = {
  read: () => [],
  close: Effect.void,
}

const processTableWorkerSource = `
const take = process.platform === "darwin"
  ? (() => {
      const { dlopen, FFIType, ptr } = require("bun:ffi")
      const library = dlopen("/usr/lib/libSystem.B.dylib", {
        sysctl: {
          args: [FFIType.ptr, FFIType.u32, FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.u64],
          returns: FFIType.i32,
        },
      })
      const name = Int32Array.from([${DARWIN_PROCESS_TABLE_NAME.join(", ")}])
      const length = new BigUint64Array(1)
      return () => {
        length[0] = 0n
        if (library.symbols.sysctl(ptr(name), name.length, null, ptr(length), null, 0) !== 0) return null
        const records = new Uint8Array(Number(length[0]) + ${64 * DARWIN_KINFO_PROC_BYTES})
        length[0] = BigInt(records.byteLength)
        if (library.symbols.sysctl(ptr(name), name.length, ptr(records), ptr(length), null, 0) !== 0) return null
        return records.slice(0, Number(length[0]))
      }
    })()
  : (() => {
      const { readdirSync, readFileSync } = require("node:fs")
      const stat = (entry) => {
        try {
          return readFileSync("/proc/" + entry + "/stat", "utf8")
        } catch {
          return ""
        }
      }
      return () => readdirSync("/proc").filter((entry) => /^[0-9]+$/u.test(entry)).map(stat)
    })()
self.onmessage = (event) => {
  let table = null
  for (let attempt = 0; attempt < ${PROCESS_TABLE_READ_ATTEMPTS} && table === null; attempt += 1) {
    try {
      table = take()
    } catch {
      table = null
    }
  }
  postMessage({ id: event.data, table }, table instanceof Uint8Array ? [table.buffer] : [])
}
`

type TakenProcessTable = {
  readonly id: number
  readonly table: Uint8Array | ReadonlyArray<string> | null
}

const rowsOfTakenTable = (table: TakenProcessTable["table"]) =>
  table === null
    ? undefined
    : table instanceof Uint8Array
      ? darwinProcessRows(table)
      : table.flatMap(linuxProcessRow)

const tableReads = new Map<
  number,
  (rows: ReadonlyArray<ProcessRow> | undefined) => void
>()
let nextTableRead = 0
let tableWorker: Worker | undefined

const unreferenced = (worker: Worker & { readonly unref?: () => void }) => {
  worker.unref?.()
  return worker
}

const processTableWorker = () => {
  if (tableWorker !== undefined) return tableWorker
  const worker = unreferenced(
    new Worker(
      URL.createObjectURL(
        new Blob([processTableWorkerSource], {
          type: "application/javascript",
        }),
      ),
    ),
  )
  worker.onmessage = (event: MessageEvent<TakenProcessTable>) => {
    const answer = tableReads.get(event.data.id)
    tableReads.delete(event.data.id)
    answer?.(rowsOfTakenTable(event.data.table))
  }
  worker.onerror = () => {
    tableWorker = undefined
    worker.terminate()
    const answers = [...tableReads.values()]
    tableReads.clear()
    for (const answer of answers) answer(undefined)
  }
  tableWorker = worker
  return worker
}

export const readProcessTableOffThread: Effect.Effect<
  ReadonlyArray<ProcessRow> | undefined
> =
  process.platform === "darwin" || process.platform === "linux"
    ? Effect.callback((resume) => {
        const id = nextTableRead
        nextTableRead += 1
        tableReads.set(id, (rows) => resume(Effect.succeed(rows)))
        const posted = Result.try(() => processTableWorker().postMessage(id))
        if (Result.isFailure(posted)) {
          tableReads.delete(id)
          resume(Effect.succeed(undefined))
        }
        return Effect.sync(() => {
          tableReads.delete(id)
        })
      })
    : Effect.succeed([])

export const openProcessTable = Effect.suspend(() =>
  process.platform === "darwin"
    ? darwinProcessTable
    : Effect.succeed(
        process.platform === "linux" ? linuxProcessTable : emptyProcessTable,
      ),
)

const keptAtExit = new Set<number>()

export const keepProcessTreeAtExit = (processId: number) =>
  Effect.sync(() => {
    keptAtExit.add(processId)
  })

export const releaseProcessTreeAtExit = (processId: number) =>
  Effect.sync(() => {
    keptAtExit.delete(processId)
  })

export function descendantsOf(
  table: ReadonlyArray<ProcessRow>,
  root: number,
  kept: ReadonlySet<number> = new Set(),
) {
  const tree: Array<ProcessRow> = []
  const visited = new Set<number>([root])
  const frontier = [root]
  for (let parent = frontier.pop(); parent !== undefined; ) {
    for (const row of table) {
      if (
        row.ppid === parent &&
        row.pid > 1 &&
        !visited.has(row.pid) &&
        !kept.has(row.pid)
      ) {
        visited.add(row.pid)
        tree.push(row)
        frontier.push(row.pid)
      }
    }
    parent = frontier.pop()
  }
  return tree
}

function kill(target: number) {
  Result.try(() => process.kill(target, "SIGKILL"))
}

function retireDescendantsOnce(
  processTable: ProcessTable,
  root: number,
  groups: Set<number>,
) {
  const table = processTable.read()
  if (table === undefined) return 0
  const keptSubtree = new Set<number>(keptAtExit)
  for (const keptPid of keptAtExit) {
    for (const row of descendantsOf(table, keptPid)) {
      keptSubtree.add(row.pid)
    }
  }
  const tree = descendantsOf(table, root, keptSubtree)
  for (const row of tree) {
    if (row.pgid === row.pid && !keptSubtree.has(row.pgid)) {
      groups.add(row.pgid)
    }
  }
  const leadsOwnGroup = table.some(
    (row) => row.pid === root && row.pgid === root,
  )
  const strays = table.filter(
    (row) =>
      row.pid !== root &&
      row.pid > 1 &&
      !keptSubtree.has(row.pid) &&
      !keptSubtree.has(row.pgid) &&
      (groups.has(row.pgid) || (leadsOwnGroup && row.pgid === root)),
  )
  for (const group of groups) kill(-group)
  for (const row of [...tree, ...strays]) kill(row.pid)
  return tree.length + strays.length
}

export function endDescendantsOf(
  root: number,
  afterEachSweep: () => void = () => undefined,
) {
  return Effect.acquireUseRelease(
    openProcessTable,
    (processTable) => {
      const groups = new Set<number>()
      return Effect.sync(() => {
        const remaining = retireDescendantsOnce(processTable, root, groups)
        afterEachSweep()
        return remaining
      }).pipe(
        Effect.repeat({
          schedule: Schedule.spaced(
            Duration.millis(PROCESS_TREE_SWEEP_SPACING_MILLIS),
          ),
          until: (remaining) => remaining === 0,
        }),
      )
    },
    (processTable) => processTable.close,
  ).pipe(Effect.timeout(PROCESS_TREE_RETIREMENT_BOUND), Effect.ignore)
}

export const endDescendants = endDescendantsOf(process.pid)

function endDescendantsSynchronously(processTable: ProcessTable) {
  const groups = new Set<number>()
  const deadline = Date.now() + Duration.toMillis(PROCESS_TREE_RETIREMENT_BOUND)
  for (;;) {
    const remaining = retireDescendantsOnce(processTable, process.pid, groups)
    if (remaining === 0 || Date.now() >= deadline) return
    Bun.sleepSync(PROCESS_TREE_SWEEP_SPACING_MILLIS)
  }
}

export const endDescendantsBeforeExit = openProcessTable.pipe(
  Effect.map((processTable) => {
    const exitProcess = process.exit.bind(process)
    const exit = (code?: number | string | null): never => {
      endDescendantsSynchronously(processTable)
      return exitProcess(code)
    }
    Object.defineProperty(process, "exit", { value: exit })
  }),
  Effect.ignore,
)
