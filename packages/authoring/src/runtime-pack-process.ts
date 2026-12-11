import { EventEmitter } from "node:events"
import { PassThrough, Writable } from "node:stream"
import type {
  PluginRuntimePackCommand,
  PluginRuntimePackCredentialBinding,
  PluginRuntimePackEntrypoint,
  PluginRuntimePackSandbox,
  PluginUserRuntimeContext,
} from "#outer-authoring/types"

export type PluginRuntimePackProcess = {
  readonly stdin: Writable
  readonly stdout: PassThrough
  readonly stderr: PassThrough
  readonly pid: number | undefined
  readonly killed: boolean
  readonly exitCode: number | null
  readonly opened: Promise<PluginRuntimePackProcessOpening>
  kill(signal?: NodeJS.Signals): boolean
  on(
    event: "exit",
    listener: (code: number | null, signal: NodeJS.Signals | null) => void,
  ): PluginRuntimePackProcess
  on(event: "error", listener: (error: Error) => void): PluginRuntimePackProcess
  once(
    event: "exit",
    listener: (code: number | null, signal: NodeJS.Signals | null) => void,
  ): PluginRuntimePackProcess
  once(
    event: "error",
    listener: (error: Error) => void,
  ): PluginRuntimePackProcess
  off(
    event: "exit",
    listener: (code: number | null, signal: NodeJS.Signals | null) => void,
  ): PluginRuntimePackProcess
  off(
    event: "error",
    listener: (error: Error) => void,
  ): PluginRuntimePackProcess
}

export type PluginRuntimePackProcessOptions = {
  readonly workingDirectory?: string
  readonly environment?: Readonly<Record<string, string | undefined>>
  readonly credentialBindings?: ReadonlyArray<PluginRuntimePackCredentialBinding>
  readonly generatedSecretNames?: ReadonlyArray<string>
  readonly sandbox?: PluginRuntimePackSandbox
  readonly pollIntervalMs?: number
}

export type PluginRuntimePackProcessOpening = {
  readonly processId: number | undefined
  readonly generatedSecrets: Readonly<Record<string, string>>
}

class RuntimePackProcess
  extends EventEmitter
  implements PluginRuntimePackProcess
{
  readonly stdout = new PassThrough()
  readonly stderr = new PassThrough()
  readonly stdin: Writable
  private sessionId: string | null = null
  private processId: number | undefined
  private currentExitCode: number | null = null
  private currentKilled = false
  private requestedSignal: "SIGTERM" | "SIGKILL" | null = null
  private signalDispatchedOnOpen = false
  private afterSequence = -1
  private settled = false
  readonly opened: Promise<PluginRuntimePackProcessOpening>

  constructor(
    private readonly context: Pick<PluginUserRuntimeContext, "hostControl">,
    pack: PluginRuntimePackEntrypoint,
    args: ReadonlyArray<string>,
    options: PluginRuntimePackProcessOptions,
  ) {
    super()
    const environment = Object.fromEntries(
      Object.entries(options.environment ?? {}).flatMap(([name, value]) =>
        value === undefined ? [] : [[name, value] as const],
      ),
    )
    const command: PluginRuntimePackCommand = {
      grantRef: pack.grantRef,
      args: [...args],
      environment,
    }
    if (options.workingDirectory) {
      Object.assign(command, { workingDirectory: options.workingDirectory })
    }
    if (options.credentialBindings && options.credentialBindings.length > 0) {
      Object.assign(command, {
        credentialBindings: [...options.credentialBindings],
      })
    }
    if (
      options.generatedSecretNames &&
      options.generatedSecretNames.length > 0
    ) {
      Object.assign(command, {
        generatedSecretNames: [...options.generatedSecretNames],
      })
    }
    if (options.sandbox) {
      Object.assign(command, {
        sandbox: { localHttpPorts: [...options.sandbox.localHttpPorts] },
      })
    }
    this.opened = this.context.hostControl.runtimePack
      .openSession(command)
      .then(async ({ sessionId, processId, generatedSecrets }) => {
        this.sessionId = sessionId
        this.processId = processId
        if (this.requestedSignal) {
          this.signalDispatchedOnOpen = true
          await this.context.hostControl.runtimePack.signalSession({
            sessionId,
            signal: this.requestedSignal,
          })
        }
        void this.poll(Math.max(5, options.pollIntervalMs ?? 20))
        return { processId, generatedSecrets: generatedSecrets ?? {} }
      })
      .catch((cause) => {
        this.fail(cause)
        throw cause
      })
    this.stdin = new Writable({
      write: (chunk, _encoding, callback) => {
        void this.write(Buffer.from(chunk), false).then(
          () => callback(),
          (cause) => callback(this.errorFromUnknown(cause)),
        )
      },
      final: (callback) => {
        void this.write(Buffer.alloc(0), true).then(
          () => callback(),
          (cause) => callback(this.errorFromUnknown(cause)),
        )
      },
    })
  }

  get pid() {
    return this.processId
  }

  get killed() {
    return this.currentKilled
  }

  get exitCode() {
    return this.currentExitCode
  }

  kill(signal: NodeJS.Signals = "SIGTERM") {
    if (this.settled) return false
    const normalized = signal === "SIGKILL" ? "SIGKILL" : "SIGTERM"
    this.currentKilled = true
    this.requestedSignal = normalized
    const sessionAlreadyOpened = this.sessionId !== null
    void this.opened
      .then(() => {
        if (!this.sessionId || this.settled) return undefined
        if (
          !sessionAlreadyOpened &&
          this.signalDispatchedOnOpen &&
          this.requestedSignal === normalized
        ) {
          return undefined
        }
        return this.context.hostControl.runtimePack.signalSession({
          sessionId: this.sessionId,
          signal: normalized,
        })
      })
      .catch(() => undefined)
    return true
  }

  private async write(bytes: Buffer, end: boolean) {
    await this.opened
    if (!this.sessionId) throw new Error("Runtime-pack child did not open.")
    await this.context.hostControl.runtimePack.writeSession({
      sessionId: this.sessionId,
      payloadBase64: bytes.toString("base64"),
      ...(end ? { end: true } : {}),
    })
  }

  private async poll(intervalMs: number) {
    while (!this.settled && this.sessionId) {
      let result
      try {
        result = await this.context.hostControl.runtimePack.pollSession({
          sessionId: this.sessionId,
          afterSequence: this.afterSequence,
        })
      } catch (cause) {
        this.fail(cause)
        return
      }
      for (const frame of result.frames) {
        if (frame.sequence <= this.afterSequence) continue
        this.afterSequence = frame.sequence
        const bytes = Buffer.from(frame.payloadBase64, "base64")
        ;(frame.stream === "stdout" ? this.stdout : this.stderr).write(bytes)
      }
      if (result.status !== "running") {
        this.settled = true
        this.currentExitCode = result.exitCode
        this.stdout.end()
        this.stderr.end()
        this.emit("exit", result.exitCode, this.requestedSignal)
        await this.context.hostControl.runtimePack
          .closeSession({ sessionId: this.sessionId })
          .catch(() => undefined)
        return
      }
      await new Promise<void>((resolve) => setTimeout(resolve, intervalMs))
    }
  }

  private fail(cause: unknown) {
    if (this.settled) return
    this.settled = true
    const error = this.errorFromUnknown(cause)
    if (this.sessionId) {
      const sessionId = this.sessionId
      void this.context.hostControl.runtimePack
        .closeSession({ sessionId })
        .catch(() => undefined)
    }
    this.stdin.destroy(error)
    this.stdout.destroy(error)
    this.stderr.destroy(error)
    if (this.listenerCount("error") > 0) {
      this.emit("error", error)
    }
  }

  private errorFromUnknown(cause: unknown) {
    return cause instanceof Error ? cause : new Error(String(cause))
  }
}

export function spawnPluginRuntimePack(
  context: Pick<PluginUserRuntimeContext, "hostControl">,
  pack: PluginRuntimePackEntrypoint,
  args: ReadonlyArray<string>,
  options: PluginRuntimePackProcessOptions = {},
): PluginRuntimePackProcess {
  return new RuntimePackProcess(context, pack, args, options)
}
