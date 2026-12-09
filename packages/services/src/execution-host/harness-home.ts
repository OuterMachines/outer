import { Config, Context, Data, Effect, Option, Path } from "effect"

export const HARNESS_TEST_SCRATCH_ENVIRONMENT_NAME = "OUTER_TEST_SCRATCH"

export const HARNESS_HOME_ENVIRONMENT_NAMES = [
  "HOME",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "XDG_STATE_HOME",
  "XDG_CACHE_HOME",
] as const

const OWNER_PRIVATE_SEGMENTS: ReadonlySet<string> = new Set([
  ".cache",
  ".config",
  ".local",
  "library",
])

export const DeclaredRealUserHome = Context.Reference<string | null>(
  "@outer/services/execution-host/DeclaredRealUserHome",
  { defaultValue: () => null },
)

export class HarnessHomeRefused extends Data.TaggedError("HarnessHomeRefused")<{
  readonly environmentName: string
  readonly message: string
}> {}

const USER_HOME_UNREADABLE = new HarnessHomeRefused({
  environmentName: "HOME",
  message:
    "Outer could not read this computer's user home, so it cannot prove a test harness stays out of it.",
})

const ACCOUNT_RECORD_LIBRARIES = {
  darwin: { path: "/usr/lib/libSystem.B.dylib", homeOffset: 48 },
  linux: { path: "libc.so.6", homeOffset: 32 },
} as const

export const operatingSystemUserHome = Effect.gen(function* () {
  const platform = process.platform
  if (platform !== "darwin" && platform !== "linux")
    return yield* USER_HOME_UNREADABLE
  const library = ACCOUNT_RECORD_LIBRARIES[platform]
  const { dlopen, FFIType, CString, read } = yield* Effect.tryPromise({
    try: () => import("bun:ffi"),
    catch: () => USER_HOME_UNREADABLE,
  })
  return yield* Effect.acquireUseRelease(
    Effect.try({
      try: () =>
        dlopen(library.path, {
          getuid: { args: [], returns: FFIType.u32 },
          getpwuid: { args: [FFIType.u32], returns: FFIType.ptr },
        }),
      catch: () => USER_HOME_UNREADABLE,
    }),
    (loaded) =>
      Effect.try({
        try: () => {
          const record = loaded.symbols.getpwuid(loaded.symbols.getuid())
          const home =
            record === null ? 0 : read.ptr(record, library.homeOffset)
          const text: string = home === 0 ? "" : new CString(home)
          if (!text.startsWith("/")) throw USER_HOME_UNREADABLE
          return text
        },
        catch: () => USER_HOME_UNREADABLE,
      }),
    (loaded) => Effect.sync(() => loaded.close()),
  )
})

const TASK_SCRATCH_PARENTS = ["space-folders", "workspaces"] as const
const TASK_FOLDER_NAME = /^task-[0-9a-f]{64}$/u
const TASK_SCRATCH_FOLDER = "temporary"
const TASK_SCRATCH_OWN_HOME = "home"

function strictlyInside(path: Path.Path, folder: string, target: string) {
  const relative = path.relative(folder, target)
  return relative !== "" &&
    relative !== ".." &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
    ? relative
    : undefined
}

function insideTaskScratch(
  path: Path.Path,
  taskScratch: string,
  target: string,
) {
  const relative = strictlyInside(path, taskScratch, target)
  return (
    relative !== undefined &&
    relative.split(path.sep)[0]?.toLowerCase() !== TASK_SCRATCH_OWN_HOME
  )
}

function taskScratchFolderOf(path: Path.Path, testScratch: string) {
  const resolved = path.resolve(testScratch)
  const segments = resolved.split(path.sep)
  const [spaceFolders, workspaces] = TASK_SCRATCH_PARENTS
  const taskIndex = segments.reduce(
    (found, segment, index) =>
      index >= 2 &&
      segments[index - 2] === spaceFolders &&
      segments[index - 1] === workspaces &&
      TASK_FOLDER_NAME.test(segment) &&
      segments[index + 1] === TASK_SCRATCH_FOLDER
        ? index
        : found,
    -1,
  )
  if (taskIndex < 0) return undefined
  const taskScratch = segments.slice(0, taskIndex + 2).join(path.sep)
  return insideTaskScratch(path, taskScratch, resolved)
    ? taskScratch
    : undefined
}

export function harnessHomeExposes(input: {
  readonly path: Path.Path
  readonly candidate: string
  readonly realHomes: ReadonlyArray<string>
  readonly privateDirectories?: ReadonlyArray<string>
  readonly taskScratch?: string | undefined
}) {
  const resolved = input.path.resolve(input.candidate)
  const target = resolved.toLowerCase()
  const taskScratch = input.taskScratch
  return input.realHomes.some((home) => {
    const root = input.path.resolve(home).toLowerCase()
    if (target === root) return true
    const relative = strictlyInside(input.path, root, target)
    if (relative === undefined) return false
    if (
      taskScratch !== undefined &&
      strictlyInside(input.path, root, taskScratch.toLowerCase()) !==
        undefined &&
      insideTaskScratch(input.path, taskScratch, resolved)
    )
      return false
    return relative
      .split(input.path.sep)
      .some(
        (segment) =>
          segment.startsWith(".") ||
          OWNER_PRIVATE_SEGMENTS.has(segment) ||
          input.privateDirectories?.includes(segment),
      )
  })
}

const harnessTestScratch = Effect.gen(function* () {
  return yield* Config.option(
    Config.NonEmptyString(HARNESS_TEST_SCRATCH_ENVIRONMENT_NAME),
  )
})

export const harnessLaunchUnderTest = harnessTestScratch.pipe(
  Effect.map(Option.isSome),
  Effect.orElseSucceed(() => true),
)

export const harnessTestScratchEnvironment = Effect.gen(function* () {
  const scratch = yield* harnessTestScratch
  return Option.match(scratch, {
    onNone: () => ({}),
    onSome: (value) => ({ [HARNESS_TEST_SCRATCH_ENVIRONMENT_NAME]: value }),
  })
}).pipe(Effect.orElseSucceed(() => ({})))

export function harnessHostEnvironment(names: ReadonlyArray<string>) {
  return Effect.forEach(names, (name) =>
    Effect.gen(function* () {
      const value = yield* Config.option(Config.String(name))
      return [name, Option.getOrUndefined(value)] as const
    }).pipe(Effect.orElseSucceed(() => [name, undefined] as const)),
  ).pipe(
    Effect.map(
      (entries): Readonly<Record<string, string | undefined>> =>
        Object.fromEntries(entries.filter(([, value]) => value !== undefined)),
    ),
  )
}

export function refuseRealHarnessHome(input: {
  readonly environment: Readonly<Record<string, string | undefined>>
  readonly homeRequired: boolean
  readonly names?: ReadonlyArray<string>
  readonly privateDirectories?: ReadonlyArray<string>
}): Effect.Effect<void, HarnessHomeRefused> {
  return Effect.gen(function* () {
    if (!(yield* harnessLaunchUnderTest)) return yield* Effect.void
    const path = yield* Path.Path
    const testScratch = yield* harnessTestScratch.pipe(
      Effect.orElseSucceed(() => Option.none<string>()),
    )
    const taskScratch = Option.getOrUndefined(
      Option.flatMapNullishOr(testScratch, (scratch) =>
        taskScratchFolderOf(path, scratch),
      ),
    )
    const declared = yield* DeclaredRealUserHome
    const realHomes = [
      yield* operatingSystemUserHome,
      ...(declared === null ? [] : [declared]),
    ]
    const home = input.environment.HOME?.trim()
    if (input.homeRequired && !home)
      return yield* new HarnessHomeRefused({
        environmentName: "HOME",
        message:
          "A harness launched under a test must be given a scratch home; without HOME it would use the real user's home.",
      })
    for (const name of [
      ...HARNESS_HOME_ENVIRONMENT_NAMES,
      ...(input.names ?? []),
    ]) {
      const value = input.environment[name]?.trim()
      if (!value) continue
      if (
        harnessHomeExposes({
          path,
          candidate: value,
          realHomes,
          privateDirectories: input.privateDirectories,
          taskScratch,
        })
      )
        return yield* new HarnessHomeRefused({
          environmentName: name,
          message: `A harness launched under a test was given the real user's home in ${name}; Outer refused it before the process started.`,
        })
    }
    return yield* Effect.void
  }).pipe(Effect.provide(Path.layer))
}
