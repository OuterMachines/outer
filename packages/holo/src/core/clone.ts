import { dlopen, FFIType } from "bun:ffi"
import { runCommand } from "#holo/command"
import { Effect, FileSystem, Path } from "effect"

const CLONE_NOFOLLOW = 1

const cloneOnMac = (from: string, to: string) =>
  Effect.try({
    try: () => {
      const system = dlopen("/usr/lib/libSystem.B.dylib", {
        clonefile: {
          args: [FFIType.ptr, FFIType.ptr, FFIType.u32],
          returns: FFIType.i32,
        },
      })
      const text = (value: string) => Buffer.from(`${value}\0`)
      const answered = system.symbols.clonefile(
        text(from),
        text(to),
        CLONE_NOFOLLOW,
      )
      system.close()
      return answered === 0
    },
    catch: () => false,
  }).pipe(Effect.orElseSucceed(() => false))

type Cloned = "cloned" | "copied"

export const cloneTree = (from: string, to: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fileSystem
      .makeDirectory(path.dirname(to), { recursive: true })
      .pipe(Effect.orDie)
    if (process.platform === "darwin") {
      if (yield* cloneOnMac(from, to)) return "cloned" satisfies Cloned
      yield* runCommand({
        cmd: ["/bin/cp", "-R", "-p", from, to],
        scope: "custody",
        env: {},
      })
      return "copied" satisfies Cloned
    }
    yield* runCommand({
      cmd: ["/bin/cp", "-a", "--reflink=auto", from, to],
      scope: "custody",
      env: {},
    })
    return "cloned" satisfies Cloned
  })
