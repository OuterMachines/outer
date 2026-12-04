import { spawn } from "node:child_process"
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem"
import { Effect, FileSystem } from "effect"

const RELAUNCH_SCRIPT = [
  "cd /",
  "pid=$1",
  "app=$2",
  "shift 2",
  'for fd in /proc/$$/fd/*; do n=${fd##*/}; if [ "$n" -gt 2 ] 2>/dev/null; then eval "exec $n>&-" 2>/dev/null; fi; done',
  'for _ in $(seq 1 600); do kill -0 "$pid" 2>/dev/null || break; sleep 0.2; done',
  'exec "$app" "$@"',
].join("\n")

export const relaunchAppImageAfterExit = (appImage: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const shell = (yield* fileSystem
      .exists("/bin/bash")
      .pipe(Effect.orElseSucceed(() => false)))
      ? "/bin/bash"
      : "/bin/sh"
    yield* Effect.sync(() =>
      spawn(
        shell,
        [
          "-c",
          RELAUNCH_SCRIPT,
          "outer-relaunch",
          String(process.pid),
          appImage,
          ...process.argv.slice(1),
        ],
        { detached: true, stdio: "ignore" },
      ).unref(),
    )
  }).pipe(Effect.provide(NodeFileSystem.layer))
