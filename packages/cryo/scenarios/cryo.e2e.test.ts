import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { resumeEffect, runEffect } from "#cryo/effect"
import {
  CRYO_STATUS,
  Cryo,
  CryoPublicError,
  CryoWasmVm,
  Host,
  createFileJournal,
  createMemoryJournal,
  createMemoryValueStore,
  inspectSnapshot,
  type CryoStore,
  type PendingHostCall,
} from "#cryo/index"

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")

describe("cryo end-to-end", () => {
  it("freezes live TypeScript execution to compact bytes and resumes in a brand-new OS process", async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "cryo-xproc-"))
    try {
      const snapPath = path.join(tmpDir, "state.cryo")
      const store: CryoStore = { seed: 100 }

      const host = {
        math: Host.namespace({
          description: "Basic math operations",
          tools: {
            add: Host.fn<{ a: number; b: number }, number>({
              description: "Add two numbers",
              call: ({ a, b }) => a + b,
            }),
          },
        }),
      }

      const code = `
        interface Step { label: string; value: number }
        const history: Step[] = [];
        const seen = new Map<string, number>();
        const proxy = new Proxy({ factor: 3 }, {
          get(target, prop) { return Reflect.get(target, prop); }
        });
        const bytes = new Uint8Array([10, 20, 30]);
        let finallyRan = false;

        try {
          const initial = (load("seed") as number) ?? 0;
          const [x, y] = await Promise.all([
            tools.math.add({ a: initial, b: bytes[0]! }),
            tools.math.add({ a: bytes[1]!, b: bytes[2]! }),
          ]);
          seen.set("firstSum", x + y);
          store("progress", { afterFirst: x + y });
          history.push({ label: "before-pause", value: x + y });
          console.log("pausing at", x + y);

          const approval = (await pause({ ask: "Provide multiplier", current: x + y })) as { mult: number };
          const total = (seen.get("firstSum") ?? 0) * approval.mult * proxy.factor;
          store("finalTotal", total);
          history.push({ label: "after-resume", value: total });
          return { total, history, mapSize: seen.size };
        } finally {
          finallyRan = true;
          console.info("finallyRan=" + finallyRan);
        }
      `

      const paused = await Cryo.run(code, { host, store })
      expect(paused.status).toBe("paused")
      if (paused.status !== "paused") throw new Error("expected paused")

      expect(paused.pause.payload).toEqual({
        ask: "Provide multiplier",
        current: 160,
      })
      // Uncommitted store writes must NOT mutate host store while paused
      expect(store).toEqual({ seed: 100 })

      // Snapshot should be tiny (< 32 KiB with delta + zstd)
      const hdr = inspectSnapshot(paused.snapshot)
      expect(hdr.delta).toBe(true)
      expect(paused.snapshot.byteLength).toBeLessThan(32 * 1024)

      writeFileSync(snapPath, paused.snapshot)

      // Resume in a completely separate Bun OS subprocess!
      const helperScript = `
        import { readFileSync } from "node:fs";
        import { Cryo } from ${JSON.stringify(path.join(pkgRoot, "src", "index.ts"))};
        const snap = new Uint8Array(readFileSync(${JSON.stringify(snapPath)}));
        const store = { seed: 100 };
        const res = await Cryo.resume(snap, {
          store,
          pauseAnswer: { mult: 2 },
        });
        console.log(JSON.stringify({ res, store }));
      `
      const proc = Bun.spawnSync(["bun", "-e", helperScript], {
        cwd: pkgRoot,
        stdout: "pipe",
        stderr: "pipe",
      })
      expect(proc.exitCode, proc.stderr.toString()).toBe(0)

      const SubprocessResultSchema = Schema.Struct({
        res: Schema.Struct({
          status: Schema.String,
          value: Schema.Struct({
            total: Schema.Number,
            history: Schema.Array(
              Schema.Struct({ label: Schema.String, value: Schema.Number }),
            ),
            mapSize: Schema.Number,
          }),
          console: Schema.Array(
            Schema.Struct({ level: Schema.String, text: Schema.String }),
          ),
        }),
        store: Schema.JsonObject,
      })
      const parsed = Schema.decodeUnknownSync(
        Schema.fromJsonString(SubprocessResultSchema),
      )(proc.stdout.toString().trim())

      expect(parsed.res.status).toBe("completed")
      expect(parsed.res.value).toEqual({
        total: 960,
        history: [
          { label: "before-pause", value: 160 },
          { label: "after-resume", value: 960 },
        ],
        mapSize: 1,
      })
      expect(parsed.store).toEqual({
        seed: 100,
        progress: { afterFirst: 160 },
        finalTotal: 960,
      })
      expect(parsed.res.console.map((c) => c.text)).toContain("pausing at 160")
      expect(parsed.res.console.map((c) => c.text)).toContain("finallyRan=true")
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it("prevents duplicate side effects on crash-before-snapshot via intend/settle journal", async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "cryo-journal-"))
    try {
      const journalPath = path.join(tmpDir, "journal.json")
      let emailSendCount = 0
      let preCallSnapshot: Uint8Array | null = null

      const makeHost = () => ({
        sendEmail: Host.durableFn<
          { to: string; body: string },
          { sentId: string }
        >({
          description: "Send an email (non-idempotent side effect)",
          call: ({ to }) => {
            emailSendCount++
            return { sentId: `msg_${emailSendCount}_to_${to}` }
          },
        }),
        formatReceipt: Host.fn<{ id: string }, string>({
          description: "Format a receipt string",
          call: ({ id }) => `RECEIPT:${id}`,
        }),
      })

      const code = `
        const sent = await tools.sendEmail({ to: "jack@outer.dev", body: "hello" });
        const receipt = await tools.formatReceipt({ id: sent.sentId });
        return { sentId: sent.sentId, receipt };
      `

      // Run 1: capture pre-call snapshot, let sendEmail execute & settle in file journal,
      // then simulate a host crash BEFORE any post-call snapshot is persisted!
      const abort = new AbortController()
      const journal1 = createFileJournal(journalPath)
      const crashed = await Cryo.run(code, {
        host: makeHost(),
        journal: journal1,
        signal: abort.signal,
        onCheckpoint: (snap, info) => {
          if (info.reason === "before_durable_call") {
            preCallSnapshot = snap
          } else if (info.reason === "after_durable_call") {
            // Simulate hard crash before saving post-call snapshot
            abort.abort()
          }
        },
      })

      expect(crashed.status).toBe("error")
      expect(emailSendCount).toBe(1)
      expect(preCallSnapshot).not.toBeNull()

      // Run 2: reload journal from disk, resume from the OLD pre-call snapshot!
      // sendEmail MUST NOT fire a second time; it replays from the settled journal.
      const journal2 = createFileJournal(journalPath)
      const recovered = await Cryo.resume(preCallSnapshot!, {
        host: makeHost(),
        journal: journal2,
      })

      expect(recovered.status).toBe("completed")
      if (recovered.status !== "completed")
        throw new Error("expected completed")
      expect(emailSendCount).toBe(1) // Side effect fired EXACTLY ONCE!
      expect(recovered.value).toEqual({
        sentId: "msg_1_to_jack@outer.dev",
        receipt: "RECEIPT:msg_1_to_jack@outer.dev",
      })
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it("rolls back transactional store writes when a script throws", async () => {
    const store: CryoStore = { kept: "original" }
    const res = await Cryo.run(
      `
        store("kept", "mutated");
        store("added", 123);
        expect_nonexistent_boom();
      `,
      { store },
    )
    expect(res.status).toBe("error")
    expect(store).toEqual({ kept: "original" })
  })

  it("enforces hard WASM memory limit without harming the host", async () => {
    const res = await Cryo.run(
      `
        const chunks: string[] = [];
        for (let i = 0; i < 10000; i++) {
          chunks.push("x".repeat(65536));
        }
        return chunks.length;
      `,
      { maxMemoryBytes: 4 * 1024 * 1024, timeoutMs: 5000 },
    )
    expect(res.status).toBe("error")
    if (res.status !== "error") throw new Error("expected OOM error")
    expect(res.error.code).toBe("oom")
  })

  it("kills infinite loops on active-CPU timeout without blocking host event loop, while pausing CPU clock during slow host tools", async () => {
    // 1. Infinite loop dies fast and does NOT freeze the host event loop
    let hostTicks = 0
    const ticker = setInterval(() => {
      hostTicks++
    }, 15)
    const t0 = performance.now()
    const loopRes = await Cryo.run("while (true) {}", { timeoutMs: 120 })
    const elapsed = performance.now() - t0
    clearInterval(ticker)

    expect(loopRes.status).toBe("error")
    if (loopRes.status !== "error") throw new Error("expected timeout")
    expect(loopRes.error.code).toBe("timeout")
    expect(elapsed).toBeLessThan(1500)
    expect(hostTicks).toBeGreaterThanOrEqual(2)

    // 2. Slow host tool (250 ms wall clock) succeeds under a tight 120 ms active-CPU budget!
    const slowRes = await Cryo.run(
      `
        const a = await tools.slowOp({});
        const b = await tools.slowOp({});
        return a + ":" + b;
      `,
      {
        timeoutMs: 120,
        host: {
          slowOp: Host.fn({
            description: "Sleeps 140 ms on host",
            call: async () => {
              await new Promise((r) => setTimeout(r, 140))
              return "ok"
            },
          }),
        },
      },
    )
    expect(slowRes.status).toBe("completed")
    if (slowRes.status !== "completed") throw new Error("expected completed")
    expect(slowRes.value).toBe("ok:ok")
    expect(slowRes.activeCpuMs).toBeLessThan(120)
  })

  it("enforces confinement, two-tier private faults, external large values, and BM25 tool discovery", async () => {
    const values = createMemoryValueStore()
    const hugePayload = "A".repeat(1_500_000) // 1.5 MB

    const host = {
      github: Host.namespace({
        description: "GitHub repository tools",
        tools: {
          listIssues: Host.fn({
            description: "List open issues and pull requests in a repository",
            call: () => [{ id: 1 }],
          }),
          secretFail: Host.fn({
            description: "Fails with internal DB credentials in error message",
            call: () => {
              throw new Error(
                "postgres://admin:super_secret_pw@10.0.0.5/prod failed",
              )
            },
          }),
          publicFail: Host.fn({
            description: "Fails with explicit public error",
            call: () => {
              throw new CryoPublicError("Repository not found")
            },
          }),
        },
      }),
      fetchHuge: Host.fn({
        description: "Returns a handle to a 1.5 MB blob stored outside the VM",
        call: async () => values.put({ blob: hugePayload }),
      }),
    }

    const paused = await Cryo.run(
      `
        // Verify ambient confinement
        const blocked = {
          hasFetch: typeof (globalThis as any).fetch !== "undefined",
          hasProcess: typeof (globalThis as any).process !== "undefined",
          hasBun: typeof (globalThis as any).Bun !== "undefined",
          evalBlocked: false,
          fnCtorBlocked: false,
        };
        try { (globalThis as any).eval("1+1"); } catch { blocked.evalBlocked = true; }
        try { (function(){}).constructor("return 1")(); } catch { blocked.fnCtorBlocked = true; }

        // Verify BM25 tool search + namespace inspection
        const found = searchTools("open issues pull requests", { limit: 2 });
        const ns = describeNamespace("github");

        // Verify two-tier fault isolation
        let secretErrMsg = "";
        try { await tools.github.secretFail({}); } catch (e: any) { secretErrMsg = e.message; }
        let publicErrMsg = "";
        try { await tools.github.publicFail({}); } catch (e: any) { publicErrMsg = e.message; }

        // Store 1.5 MB handle externally, then pause — snapshot stays tiny!
        const handle = await tools.fetchHuge({});
        await pause({ handle });

        const loaded = (await values.get(handle)) as { blob: string };
        return {
          blocked,
          topSearch: found[0]?.name,
          nsTools: ns?.tools,
          secretErrMsg,
          publicErrMsg,
          blobLen: loaded.blob.length,
        };
      `,
      { host, values },
    )

    expect(paused.status).toBe("paused")
    if (paused.status !== "paused") throw new Error("expected paused")

    // Snapshot MUST stay tiny (< 32 KiB) despite 1.5 MB payload held externally!
    expect(paused.snapshot.byteLength).toBeLessThan(32 * 1024)
    // Raw secret stayed in private faults on host, NOT leaked to script
    expect(
      paused.faults.some((f) => f.message.includes("super_secret_pw")),
    ).toBe(true)

    const done = await Cryo.resume(paused.snapshot, {
      host,
      values,
      pauseAnswer: true,
    })

    expect(done.status).toBe("completed")
    if (done.status !== "completed") throw new Error("expected completed")

    const ConfinementOutputSchema = Schema.Struct({
      blocked: Schema.Struct({
        hasFetch: Schema.Boolean,
        hasProcess: Schema.Boolean,
        hasBun: Schema.Boolean,
        evalBlocked: Schema.Boolean,
        fnCtorBlocked: Schema.Boolean,
      }),
      topSearch: Schema.String,
      nsTools: Schema.Array(Schema.String),
      secretErrMsg: Schema.String,
      publicErrMsg: Schema.String,
      blobLen: Schema.Number,
    })
    const out = Schema.decodeUnknownSync(ConfinementOutputSchema)(done.value)

    expect(out.blocked).toEqual({
      hasFetch: false,
      hasProcess: false,
      hasBun: false,
      evalBlocked: true,
      fnCtorBlocked: true,
    })
    expect(out.topSearch).toBe("github.listIssues")
    expect(out.nsTools).toContain("github.listIssues")
    expect(out.secretErrMsg).not.toContain("super_secret_pw")
    expect(out.secretErrMsg).toContain("[flt_")
    expect(out.publicErrMsg).toBe("Repository not found")
    expect(out.blobLen).toBe(1_500_000)
  })

  it("works cleanly through the Effect adapter (runEffect + resumeEffect)", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const journal = createMemoryJournal()
        const host = {
          double: Host.durableFn<number, number>({
            description: "Double a number",
            call: (n) => n * 2,
          }),
        }
        const first = yield* runEffect(
          `
            const a = await tools.double(21);
            const extra = (await pause("need-extra")) as number;
            return a + extra;
          `,
          { host, journal },
        )
        expect(first.status).toBe("paused")
        if (first.status !== "paused") throw new Error("expected paused")

        const second = yield* resumeEffect(first.snapshot, {
          host,
          journal,
          pauseAnswer: 8,
        })
        expect(second.status).toBe("completed")
        if (second.status !== "completed") throw new Error("expected completed")
        expect(second.value).toBe(50)
      }),
    )
  })

  it("drives the real cryo CLI end-to-end (run -> pause -> inspect -> resume)", () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "cryo-cli-"))
    try {
      const snapPath = path.join(tmpDir, "cli.cryo")
      const cliCmd = process.env["CRYO_COMMAND"]
        ? [process.env["CRYO_COMMAND"]]
        : ["bun", path.join(pkgRoot, "src", "cli.ts")]

      const runProc = Bun.spawnSync(
        [
          ...cliCmd,
          "run",
          "-e",
          `const base = 40; const extra = await pause({ ask: "add" }); return base + Number(extra);`,
          "--snapshot",
          snapPath,
          "--json",
        ],
        { cwd: pkgRoot, stdout: "pipe", stderr: "pipe" },
      )
      expect(runProc.exitCode, runProc.stderr.toString()).toBe(0)
      const pausedOut = Schema.decodeUnknownSync(
        Schema.fromJsonString(
          Schema.Struct({
            status: Schema.Literal("paused"),
            snapshotBytes: Schema.Number,
            pause: Schema.Struct({
              callId: Schema.Number,
              payload: Schema.Json,
            }),
          }),
        ),
      )(runProc.stdout.toString().trim())
      expect(pausedOut.snapshotBytes).toBeLessThan(32 * 1024)
      expect(pausedOut.pause.payload).toEqual({ ask: "add" })

      const inspectProc = Bun.spawnSync(
        [...cliCmd, "inspect", snapPath, "--json"],
        { cwd: pkgRoot, stdout: "pipe", stderr: "pipe" },
      )
      expect(inspectProc.exitCode, inspectProc.stderr.toString()).toBe(0)
      const inspected = Schema.decodeUnknownSync(
        Schema.fromJsonString(
          Schema.Struct({
            snapshotBytes: Schema.Number,
            header: Schema.Struct({
              version: Schema.Literal(1),
              delta: Schema.Boolean,
            }),
          }),
        ),
      )(inspectProc.stdout.toString().trim())
      expect(inspected.header.delta).toBe(true)

      const resumeProc = Bun.spawnSync(
        [...cliCmd, "resume", snapPath, "--answer", "2", "--json"],
        { cwd: pkgRoot, stdout: "pipe", stderr: "pipe" },
      )
      expect(resumeProc.exitCode, resumeProc.stderr.toString()).toBe(0)
      const resumedOut = Schema.decodeUnknownSync(
        Schema.fromJsonString(
          Schema.Struct({
            status: Schema.Literal("completed"),
            value: Schema.Number,
          }),
        ),
      )(resumeProc.stdout.toString().trim())
      expect(resumedOut.value).toBe(42)
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it("supports raw VM embedders with __cryoSyncCall and raw-string resolveCallString", () => {
    const syncLogs: Array<string> = []
    const asyncCalls: Array<PendingHostCall> = []
    const vm = CryoWasmVm.createRaw({
      maxMemoryBytes: 16 * 1024 * 1024,
      maxStackBytes: 256 * 1024,
      onSyncCall(name, args) {
        if (name === "log") {
          syncLogs.push(args)
          return undefined
        }
        if (name === "echo") {
          return `echo:${args}`
        }
        if (name === "fail") {
          throw new Error(`boom:${args}`)
        }
        return undefined
      },
      onCall(call) {
        asyncCalls.push(call)
      },
    })

    const st1 = vm.eval(
      `(async () => {
        __cryoSyncCall("log", "hello");
        const echoed = __cryoSyncCall("echo", "world");
        let caught = "";
        try {
          __cryoSyncCall("fail", "bad");
        } catch (err) {
          caught = err instanceof Error ? err.message : String(err);
        }
        const raw = await __cryoCall("fetchRaw", "payload");
        return JSON.stringify({ echoed, caught, raw });
      })()`,
      "raw.js",
    )

    expect(st1).toBe(CRYO_STATUS.PENDING)
    expect(syncLogs).toEqual(["hello"])
    expect(asyncCalls).toHaveLength(1)
    expect(asyncCalls[0]?.tool).toBe("fetchRaw")

    const st2 = vm.resolveCallString(asyncCalls[0]!.callId, '{"raw":true}')
    expect(st2).toBe(CRYO_STATUS.COMPLETED)
    const parsed = Schema.decodeUnknownSync(
      Schema.fromJsonString(
        Schema.Struct({
          echoed: Schema.String,
          caught: Schema.String,
          raw: Schema.String,
        }),
      ),
    )(vm.resultText())
    expect(parsed).toEqual({
      echoed: "echo:world",
      caught: "boom:bad",
      raw: '{"raw":true}',
    })

    // Also verify raw-baseline delta snapshot -> restore across a new VM instance
    let sideEffectCount = 0
    const rawPending: Array<PendingHostCall> = []
    const vm1 = CryoWasmVm.createRaw({
      maxMemoryBytes: 16 * 1024 * 1024,
      maxStackBytes: 256 * 1024,
      onSyncCall(name) {
        if (name === "bump") {
          sideEffectCount += 1
          return String(sideEffectCount)
        }
        return undefined
      },
      onCall(call) {
        rawPending.push(call)
      },
    })
    const stStart = vm1.eval(
      `(async () => {
        const before = Number(__cryoSyncCall("bump", ""));
        const bag = new Map([["key", before * 10]]);
        const answer = await __cryoCall("wait", "step");
        return JSON.stringify({ before, mapped: bag.get("key"), answer });
      })()`,
      "raw-snap.js",
    )
    expect(stStart).toBe(CRYO_STATUS.PENDING)
    expect(sideEffectCount).toBe(1)
    expect(rawPending).toHaveLength(1)

    const rawSnap = vm1.toBytes()
    expect(rawSnap.byteLength).toBeLessThan(32 * 1024)

    const { vm: vm2, header: rawHeader } = CryoWasmVm.fromBytes(rawSnap)
    expect(rawHeader.baselineKind).toBe("raw")
    const stDone = vm2.resolveCallString(rawPending[0]!.callId, "resumed-ok")
    expect(stDone).toBe(CRYO_STATUS.COMPLETED)
    // Line 1 did NOT re-execute: sideEffectCount is still 1!
    expect(sideEffectCount).toBe(1)
    const resumedParsed = Schema.decodeUnknownSync(
      Schema.fromJsonString(
        Schema.Struct({
          before: Schema.Number,
          mapped: Schema.Number,
          answer: Schema.String,
        }),
      ),
    )(vm2.resultText())
    expect(resumedParsed).toEqual({
      before: 1,
      mapped: 10,
      answer: "resumed-ok",
    })
  })

  it("blocks AsyncGeneratorFunction dynamic code eval and host prototype pollution", async () => {
    const evalEscape = await Cryo.run(
      `
        const AGF = Object.getPrototypeOf(async function* () {}).constructor;
        const fn = AGF("yield 1337;");
        return (await fn().next()).value;
      `,
      { allowEval: false },
    )
    expect(evalEscape.status).toBe("error")
    if (evalEscape.status !== "error") throw new Error("expected error")
    expect(evalEscape.error.name).toBe("EvalError")

    const hostStore: CryoStore = {}
    const protoWrite = await Cryo.run(
      `
        store("__proto__", { pollutedBySandbox: true });
        store("safe", 123);
        return "ok";
      `,
      { store: hostStore },
    )
    expect(protoWrite.status).toBe("completed")
    expect(hostStore.safe).toBe(123)
    expect("pollutedBySandbox" in hostStore).toBe(false)
    expect(Object.getPrototypeOf(hostStore)).toBe(Object.prototype)
  })

  it("returns aborted results on pre-aborted run/resume and does not settle aborted durable calls in the journal", async () => {
    const preAborted = new AbortController()
    preAborted.abort()

    const runRes = await Cryo.run(`return 1 + 1;`, {
      signal: preAborted.signal,
    })
    expect(runRes.status).toBe("error")
    if (runRes.status !== "error") throw new Error("expected error")
    expect(runRes.error.code).toBe("aborted")

    const paused = await Cryo.run(`return await pause("hold");`)
    expect(paused.status).toBe("paused")
    if (paused.status !== "paused") throw new Error("expected paused")

    const resumeRes = await Cryo.resume(paused.snapshot, {
      pauseAnswer: "go",
      signal: preAborted.signal,
    })
    expect(resumeRes.status).toBe("error")
    if (resumeRes.status !== "error") throw new Error("expected error")
    expect(resumeRes.error.code).toBe("aborted")

    const journal = createMemoryJournal()
    const midAbort = new AbortController()
    let beforeSnap: Uint8Array | null = null
    const abortedMidDurable = await Cryo.run(
      `return await tools.charge({ amount: 50 });`,
      {
        journal,
        signal: midAbort.signal,
        onCheckpoint: (snap, info) => {
          if (info.reason === "before_durable_call") {
            beforeSnap = snap
            setTimeout(() => midAbort.abort(), 15)
          }
        },
        host: {
          charge: Host.durableFn({
            description: "Abortable durable charge",
            call: async (_input: { amount: number }, ctx) => {
              await new Promise<void>((resolve, reject) => {
                const onAbort = () => {
                  clearTimeout(timer)
                  const err = new Error("Aborted")
                  err.name = "AbortError"
                  reject(err)
                }
                if (ctx.signal.aborted) {
                  onAbort()
                  return
                }
                ctx.signal.addEventListener("abort", onAbort, { once: true })
                const timer = setTimeout(() => {
                  ctx.signal.removeEventListener("abort", onAbort)
                  resolve()
                }, 300)
              })
              return { charged: true }
            },
          }),
        },
      },
    )
    expect(abortedMidDurable.status).toBe("error")
    if (abortedMidDurable.status !== "error") throw new Error("expected error")
    expect(abortedMidDurable.error.code).toBe("aborted")
    expect(beforeSnap).not.toBeNull()
    const entries = journal.entries()
    expect(entries).toHaveLength(1)
    expect(entries[0]?.outcome).toBeUndefined()
  })
})
