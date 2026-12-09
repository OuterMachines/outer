import { readFileSync, writeFileSync } from "node:fs"
import {
  Cryo,
  inspectSnapshot,
  type CryoResumeOptions,
  type CryoRunOptions,
} from "#cryo/index"
import { decodeJsonValue } from "#cryo/json"
import { COMMAND, VERSION } from "#cryo/name"

function printHelp(): void {
  process.stdout.write(
    `${COMMAND} ${VERSION} — confined, resumable QuickJS-NG WebAssembly sandbox

Usage:
  ${COMMAND} run [-e <code> | <file>] [--snapshot <out.cryo>] [--timeout <ms>] [--max-memory <bytes>] [--json]
  ${COMMAND} resume <snapshot.cryo> [--answer <json>] [--error <message>] [--snapshot <out.cryo>] [--timeout <ms>] [--json]
  ${COMMAND} inspect <snapshot.cryo> [--json]
  ${COMMAND} --version
`,
  )
}

function readFlag(
  args: ReadonlyArray<string>,
  flag: string,
): string | undefined {
  const idx = args.indexOf(flag)
  if (idx === -1) return undefined
  return args[idx + 1]
}

function hasFlag(args: ReadonlyArray<string>, flag: string): boolean {
  return args.includes(flag)
}

function positionalArgs(
  args: ReadonlyArray<string>,
  valueFlags: ReadonlySet<string>,
): ReadonlyArray<string> {
  const out: Array<string> = []
  for (let i = 0; i < args.length; i++) {
    const token = args[i]!
    if (valueFlags.has(token)) {
      i++
      continue
    }
    if (token.startsWith("-")) continue
    out.push(token)
  }
  return out
}

const VALUE_FLAGS = new Set([
  "-e",
  "--eval",
  "--snapshot",
  "--timeout",
  "--max-memory",
  "--answer",
  "--error",
])

async function main(): Promise<void> {
  const argv = process.argv.slice(2)
  const sub = argv[0]

  if (!sub || sub === "-h" || sub === "--help" || sub === "help") {
    printHelp()
    return
  }

  if (sub === "-v" || sub === "--version" || sub === "version") {
    process.stdout.write(`${VERSION}\n`)
    return
  }

  const rest = argv.slice(1)
  const asJson = hasFlag(rest, "--json")

  if (sub === "inspect") {
    const pos = positionalArgs(rest, VALUE_FLAGS)
    const snapPath = pos[0]
    if (!snapPath) {
      process.stderr.write(`${COMMAND} inspect: missing <snapshot.cryo>\n`)
      process.exitCode = 2
      return
    }
    const bytes = new Uint8Array(readFileSync(snapPath))
    const header = inspectSnapshot(bytes)
    if (asJson) {
      process.stdout.write(
        `${JSON.stringify({ snapshotBytes: bytes.byteLength, header }, null, 2)}\n`,
      )
    } else {
      process.stdout.write(
        [
          `snapshot: ${snapPath} (${bytes.byteLength} bytes, ${header.codec}${header.delta ? "+delta" : ""})`,
          `wasm:     sha256:${header.wasmSha256.slice(0, 16)}`,
          `memory:   ${header.memoryPages} pages (${header.rawMemoryBytes} bytes raw, cap ${header.maxMemoryBytes} bytes)`,
          `cpu:      ${header.activeCpuMs.toFixed(2)} ms active`,
          `pending:  ${header.pendingCalls.length} call(s)`,
        ].join("\n") + "\n",
      )
    }
    return
  }

  if (sub === "run") {
    const inlineCode = readFlag(rest, "-e") ?? readFlag(rest, "--eval")
    const pos = positionalArgs(rest, VALUE_FLAGS)
    const filePath = pos[0]
    const code =
      inlineCode !== undefined
        ? inlineCode
        : filePath !== undefined
          ? readFileSync(filePath, "utf8")
          : readFileSync(0, "utf8")

    const snapshotOut = readFlag(rest, "--snapshot")
    const timeoutStr = readFlag(rest, "--timeout")
    const maxMemStr = readFlag(rest, "--max-memory")

    const runOptions: CryoRunOptions = {
      filename: filePath ?? "<eval>",
      ...(timeoutStr !== undefined
        ? { timeoutMs: Number(timeoutStr) }
        : undefined),
      ...(maxMemStr !== undefined
        ? { maxMemoryBytes: Number(maxMemStr) }
        : undefined),
    }
    const result = await Cryo.run(code, runOptions)

    if (result.status === "paused") {
      if (snapshotOut) {
        writeFileSync(snapshotOut, result.snapshot)
      }
      if (asJson) {
        process.stdout.write(
          `${JSON.stringify(
            {
              status: "paused",
              pause: result.pause,
              snapshotBytes: result.snapshot.byteLength,
              ...(snapshotOut ? { snapshotPath: snapshotOut } : {}),
              console: result.console,
              activeCpuMs: result.activeCpuMs,
            },
            null,
            2,
          )}\n`,
        )
      } else {
        for (const c of result.console) process.stderr.write(`${c.text}\n`)
        process.stdout.write(
          `paused (${result.snapshot.byteLength} bytes${snapshotOut ? ` -> ${snapshotOut}` : ""}): ${JSON.stringify(result.pause.payload)}\n`,
        )
      }
      return
    }

    if (result.status === "completed") {
      if (asJson) {
        process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
      } else {
        for (const c of result.console) process.stderr.write(`${c.text}\n`)
        if (result.hasValue) {
          process.stdout.write(`${JSON.stringify(result.value)}\n`)
        }
      }
      return
    }

    if (asJson) {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
    } else {
      for (const c of result.console) process.stderr.write(`${c.text}\n`)
      process.stderr.write(`${result.error.name}: ${result.error.message}\n`)
    }
    process.exitCode = 1
    return
  }

  if (sub === "resume") {
    const pos = positionalArgs(rest, VALUE_FLAGS)
    const snapPath = pos[0]
    if (!snapPath) {
      process.stderr.write(`${COMMAND} resume: missing <snapshot.cryo>\n`)
      process.exitCode = 2
      return
    }
    const bytes = new Uint8Array(readFileSync(snapPath))
    const answerStr = readFlag(rest, "--answer")
    const pauseError = readFlag(rest, "--error")
    const snapshotOut = readFlag(rest, "--snapshot")
    const timeoutStr = readFlag(rest, "--timeout")

    const resumeOptions: CryoResumeOptions = {
      ...(answerStr !== undefined
        ? { hasPauseAnswer: true, pauseAnswer: decodeJsonValue(answerStr) }
        : undefined),
      ...(pauseError !== undefined ? { pauseError } : undefined),
      ...(timeoutStr !== undefined
        ? { timeoutMs: Number(timeoutStr) }
        : undefined),
    }
    const result = await Cryo.resume(bytes, resumeOptions)

    if (result.status === "paused") {
      if (snapshotOut) {
        writeFileSync(snapshotOut, result.snapshot)
      }
      if (asJson) {
        process.stdout.write(
          `${JSON.stringify(
            {
              status: "paused",
              pause: result.pause,
              snapshotBytes: result.snapshot.byteLength,
              ...(snapshotOut ? { snapshotPath: snapshotOut } : {}),
              console: result.console,
              activeCpuMs: result.activeCpuMs,
            },
            null,
            2,
          )}\n`,
        )
      } else {
        process.stdout.write(
          `paused (${result.snapshot.byteLength} bytes${snapshotOut ? ` -> ${snapshotOut}` : ""}): ${JSON.stringify(result.pause.payload)}\n`,
        )
      }
      return
    }

    if (result.status === "completed") {
      if (asJson) {
        process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
      } else {
        for (const c of result.console) process.stderr.write(`${c.text}\n`)
        if (result.hasValue) {
          process.stdout.write(`${JSON.stringify(result.value)}\n`)
        }
      }
      return
    }

    if (asJson) {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
    } else {
      for (const c of result.console) process.stderr.write(`${c.text}\n`)
      process.stderr.write(`${result.error.name}: ${result.error.message}\n`)
    }
    process.exitCode = 1
    return
  }

  process.stderr.write(`${COMMAND}: unknown command "${sub}"\n`)
  process.exitCode = 2
}

try {
  await main()
} catch (err) {
  process.stderr.write(
    `${COMMAND}: ${err instanceof Error ? err.message : String(err)}\n`,
  )
  process.exitCode = 1
}
