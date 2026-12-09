import { realBelow } from "#holo/places"
import { Effect, FileSystem, Path } from "effect"

type SandboxRun = {
  readonly script: string
  readonly cwd: string
  readonly writable: ReadonlyArray<string>
  readonly env: Readonly<Record<string, string>>
  readonly log: string
  readonly seconds: number
}

type SandboxResult = {
  readonly exitCode: number
  readonly tail: string
  readonly timedOut: boolean
}

type PrewarmSandbox = {
  readonly name: string
  readonly missing: Effect.Effect<string | null, never, FileSystem.FileSystem>
  readonly command: (
    run: SandboxRun,
    reads: ReadonlyArray<string>,
  ) => ReadonlyArray<string>
}

const SYSTEM_READS_MAC = [
  "/usr",
  "/bin",
  "/sbin",
  "/System",
  "/Library",
  "/private/etc",
  "/etc",
  "/private/var/db",
  "/private/var/select",
  "/opt",
  "/Applications/Xcode.app",
]

const DEVICES = [
  "/dev/null",
  "/dev/zero",
  "/dev/random",
  "/dev/urandom",
  "/dev/tty",
]

const sbpl = (value: string) => JSON.stringify(value)

const seatbeltProfile = (
  reads: ReadonlyArray<string>,
  writes: ReadonlyArray<string>,
) =>
  [
    "(version 1)",
    "(deny default)",
    "(allow process-fork process-exec)",
    "(allow signal (target same-sandbox))",
    "(allow process-info* (target same-sandbox))",
    "(allow sysctl-read mach-lookup ipc-posix-shm ipc-posix-sem system-socket pseudo-tty file-ioctl)",
    "(allow network*)",
    "(allow file-read-metadata)",
    `(allow file-read* (literal "/") ${[...SYSTEM_READS_MAC, ...reads, ...writes].map((path) => `(subpath ${sbpl(path)})`).join(" ")})`,
    `(allow file-read* file-write* ${DEVICES.map((path) => `(literal ${sbpl(path)})`).join(" ")} (regex #"^/dev/fd/") (regex #"^/dev/ttys"))`,
    `(allow file-write* ${writes.map((path) => `(subpath ${sbpl(path)})`).join(" ")})`,
  ].join("\n")

const seatbelt: PrewarmSandbox = {
  name: "macOS Seatbelt",
  missing: Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    return (yield* fileSystem
      .exists("/usr/bin/sandbox-exec")
      .pipe(Effect.orElseSucceed(() => false)))
      ? null
      : "/usr/bin/sandbox-exec is missing"
  }),
  command: (run, reads) => [
    "/usr/bin/sandbox-exec",
    "-p",
    seatbeltProfile(reads, run.writable),
    "/bin/bash",
    run.script,
  ],
}

const bubblewrap = (binary: string): PrewarmSandbox => ({
  name: "bubblewrap",
  missing: Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    return (yield* fileSystem
      .exists(binary)
      .pipe(Effect.orElseSucceed(() => false)))
      ? null
      : "bwrap is not installed: install bubblewrap and run holo prewarm again"
  }),
  command: (run, reads) => [
    binary,
    "--die-with-parent",
    "--unshare-all",
    "--share-net",
    "--ro-bind",
    "/usr",
    "/usr",
    "--ro-bind",
    "/etc",
    "/etc",
    ...["/bin", "/sbin", "/lib", "/lib64", "/opt"].flatMap((path) => [
      "--ro-bind-try",
      path,
      path,
    ]),
    "--proc",
    "/proc",
    "--dev",
    "/dev",
    "--tmpfs",
    "/tmp",
    ...reads.flatMap((path) => ["--ro-bind-try", path, path]),
    ...run.writable.flatMap((path) => ["--bind", path, path]),
    "--chdir",
    run.cwd,
    "/bin/bash",
    run.script,
  ],
})

const toolchainReads = (home: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const reads = new Set<string>()
    for (const entry of (process.env.PATH ?? "").split(":")) {
      if (entry === "" || !entry.startsWith("/")) continue
      const real = yield* fileSystem
        .realPath(entry)
        .pipe(Effect.orElseSucceed(() => null))
      if (real === null || real === home || real === "/") continue
      reads.add(real)
      const parent = path.dirname(real)
      const underHome = path.relative(home, parent)
      const inHome = underHome !== "" && !underHome.startsWith("..")
      if (
        path.basename(real) === "bin" &&
        parent !== "/" &&
        parent !== home &&
        (!inHome || underHome.split(path.sep).length >= 2)
      )
        reads.add(parent)
    }
    return [...reads]
  })

export const platformSandbox = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem
  if (process.platform === "darwin") return seatbelt
  for (const candidate of ["/usr/bin/bwrap", "/usr/sbin/bwrap", "/bin/bwrap"])
    if (
      yield* fileSystem
        .exists(candidate)
        .pipe(Effect.orElseSucceed(() => false))
    )
      return bubblewrap(candidate)
  return bubblewrap("/usr/bin/bwrap")
})

export const runSandboxed = (sandbox: PrewarmSandbox, run: SandboxRun) =>
  Effect.gen(function* () {
    const home = process.env.HOME ?? "/"
    const reads = yield* toolchainReads(home)
    const writable: Array<string> = []
    for (const folder of run.writable) writable.push(yield* realBelow(folder))
    const cmd = sandbox.command({ ...run, writable }, reads)
    return yield* Effect.promise(async (): Promise<SandboxResult> => {
      const child = Bun.spawn({
        cmd: [...cmd],
        cwd: run.cwd,
        env: { ...run.env },
        stdin: "ignore",
        stdout: Bun.file(run.log),
        stderr: "pipe",
      })
      let timedOut = false
      const timer = setTimeout(() => {
        timedOut = true
        child.kill()
      }, run.seconds * 1000)
      const [stderr, exitCode] = await Promise.all([
        new Response(child.stderr).text(),
        child.exited,
      ])
      clearTimeout(timer)
      return {
        exitCode,
        tail: stderr.trim().split("\n").slice(-8).join("\n"),
        timedOut,
      }
    })
  })
