import { BunRuntime } from "@effect/platform-bun"
import { Data, Effect, FileSystem, Path, Stream } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import * as BunServices from "@outer/utils/bun-services"

const HERMES_READ = "260318099.0.5"

type Lacking = {
  readonly builtIn: string
  readonly use: RegExp
  readonly instead: string
}

const LACKING: ReadonlyArray<Lacking> = [
  {
    builtIn: "Array.prototype.toSorted",
    use: /\.toSorted\(/u,
    instead:
      "sort a copy instead, [...items].sort(compare), or sort the new array a filter or map returns",
  },
  {
    builtIn: "Array.fromAsync",
    use: /\bArray\.fromAsync\b/u,
    instead: "collect the iterable with for await instead",
  },
  {
    builtIn: "RegExp.escape",
    use: /\bRegExp\.escape\b/u,
    instead: "escape the pattern text yourself",
  },
  {
    builtIn: "Symbol.dispose and Symbol.asyncDispose",
    use: /\bSymbol\.(?:asyncDispose|dispose)\b/u,
    instead:
      "release the resource with an explicit call or Effect's acquireRelease",
  },
  {
    builtIn: "DisposableStack, AsyncDisposableStack and SuppressedError",
    use: /\b(?:AsyncDisposableStack|DisposableStack|SuppressedError)\b/u,
    instead: "release the resources with Effect's Scope",
  },
  {
    builtIn: "Atomics.waitAsync",
    use: /\bAtomics\.waitAsync\b/u,
    instead: "wait on a Promise instead",
  },
  {
    builtIn: "Float16Array and Math.f16round",
    use: /\bFloat16Array\b|\bMath\.f16round\b/u,
    instead: "use Float32Array",
  },
  {
    builtIn:
      "Intl.DisplayNames, ListFormat, Locale, PluralRules, RelativeTimeFormat, Segmenter and supportedValuesOf",
    use: /\bIntl\.(?:DisplayNames|ListFormat|Locale|PluralRules|RelativeTimeFormat|Segmenter|supportedValuesOf)\b/u,
    instead:
      "write the text in the phone's own localization, as formatMobileRelativeDate does; the phone has Intl.DateTimeFormat, NumberFormat and Collator only",
  },
  {
    builtIn: "Intl formatRange and formatRangeToParts",
    use: /\.formatRange(?:ToParts)?\(/u,
    instead: "format both ends and join them",
  },
  {
    builtIn: "SharedArrayBuffer",
    use: /\bSharedArrayBuffer\b/u,
    instead: "use ArrayBuffer",
  },
  {
    builtIn: "Temporal",
    use: /\bTemporal\.[A-Z]/u,
    instead: "use Date or Effect's DateTime",
  },
  {
    builtIn: "Uint8Array base64 and hex methods",
    use: /\bUint8Array\.(?:fromBase64|fromHex)\b|\.(?:fromBase64|fromHex|setFromBase64|setFromHex|toBase64|toHex)\b/u,
    instead: "use effect/encoding/Base64 or effect/encoding/Hex",
  },
  {
    builtIn: "the RegExp v flag",
    use: /\bRegExp\([^()]*,\s*["'`][dgimsuy]*v/u,
    instead: "use the u flag",
  },
]

const UNSAFE_ONLY_IN_APPEARANCE: ReadonlyArray<{
  readonly module: string
  readonly builtIn: string
  readonly reason: string
}> = [
  {
    module: "effect/dist/internal/equal.js",
    builtIn: "SharedArrayBuffer",
    reason: "it tests typeof SharedArrayBuffer first",
  },
  ...[
    "effect/dist/encoding/Hex.js",
    "effect/dist/encoding/Base64.js",
    "effect/dist/encoding/Base64Url.js",
    "effect/dist/internal/base64.js",
    "@noble/hashes/utils.js",
    "@noble/hashes/esm/utils.js",
  ].map((module) => ({
    module,
    builtIn: "Uint8Array base64 and hex methods",
    reason:
      "it uses the native method only after testing that it is a function",
  })),
  ...[
    "@noble/curves/abstract/curve.js",
    "@noble/curves/abstract/edwards.js",
  ].map((module) => ({
    module,
    builtIn: "Uint8Array base64 and hex methods",
    reason: "its fromHex and toHex are its own point methods",
  })),
  {
    module: "whatwg-url-minimum/dist/whatwg-url-minimum.mjs",
    builtIn: "Symbol.dispose and Symbol.asyncDispose",
    reason:
      'it falls back to Symbol.for("dispose") when Symbol.dispose is missing',
  },
  {
    module: "effect/dist/internal/effect.js",
    builtIn: "Symbol.dispose and Symbol.asyncDispose",
    reason:
      "only acquireDisposable reads them, and nothing the phone bundles calls acquireDisposable",
  },
  {
    module: "effect/dist/ManagedRuntime.js",
    builtIn: "Symbol.dispose and Symbol.asyncDispose",
    reason:
      "it only names a method [Symbol.asyncDispose], which becomes a property named undefined that nothing calls",
  },
  {
    module: "@shikijs/core/dist/index.mjs",
    builtIn: "Symbol.dispose and Symbol.asyncDispose",
    reason:
      "it only names the highlighter's [Symbol.dispose] method, which becomes a property named undefined that nothing calls",
  },
]

class HermesRefusesBundle extends Data.TaggedError("HermesRefusesBundle")<{
  readonly message: string
}> {}

const moduleEnd = /^\},\d+,\[[\d,]*\],"([^"]+)"\);$/gmu

const run = (command: ChildProcess.Command) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const handle = yield* spawner.spawn(command)
      const [output, exitCode] = yield* Effect.all(
        [
          handle.all.pipe(Stream.decodeText(), Stream.mkString),
          handle.exitCode,
        ],
        { concurrency: 2 },
      )
      return { output, exitCode: Number(exitCode) }
    }),
  )

const installedPackageRoot = (specifier: string, from: string) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    return path.dirname(Bun.resolveSync(`${specifier}/package.json`, from))
  })

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const mobile = path.resolve(import.meta.dirname, "../products/mobile")
  const failures: Array<string> = []

  const reactNative = yield* installedPackageRoot("react-native", mobile)
  const compiler = yield* installedPackageRoot("hermes-compiler", reactNative)
  const compilerVersion = String(
    (yield* fs.readFileString(path.join(compiler, "package.json"))).match(
      /"version":\s*"([^"]+)"/u,
    )?.[1],
  )
  const hermesc = path.join(
    compiler,
    "hermesc",
    process.platform === "darwin"
      ? "osx-bin"
      : process.platform === "win32"
        ? "win64-bin"
        : "linux64-bin",
    process.platform === "win32" ? "hermesc.exe" : "hermesc",
  )

  const folder = yield* fs.makeTempDirectoryScoped({
    prefix: "outer-mobile-hermes-",
  })
  const bundle = path.join(folder, "main.jsbundle")
  const exported = yield* run(
    ChildProcess.make(
      "bun",
      [
        "--conditions=development",
        "node_modules/expo/bin/cli",
        "export:embed",
        "--platform",
        "ios",
        "--dev",
        "true",
        "--minify",
        "false",
        "--entry-file",
        "index.ts",
        "--bundle-output",
        bundle,
        "--assets-dest",
        path.join(folder, "assets"),
      ],
      {
        cwd: mobile,
        env: { APP_VARIANT: "development", CI: "1", EXPO_NO_GIT_STATUS: "1" },
        extendEnv: true,
        stdin: "ignore",
      },
    ),
  )
  if (exported.exitCode !== 0)
    return yield* new HermesRefusesBundle({
      message: `Metro could not bundle the phone app:\n${exported.output}`,
    })

  const compiled = yield* run(
    ChildProcess.make(
      hermesc,
      [
        "-emit-binary",
        "-w",
        "-Og",
        "-out",
        path.join(folder, "main.hbc"),
        bundle,
      ],
      { stdin: "ignore" },
    ),
  )
  if (compiled.exitCode !== 0)
    failures.push(
      `Hermes ${compilerVersion}, the phone's compiler and engine, cannot compile the phone's bundle, so the dev client fails where it runs this code and the release build stops at its bundle step:\n${compiled.output.trim()}`,
    )

  const text = yield* fs.readFileString(bundle)
  const findings = new Set<string>()
  const exceptionsSeen = new Set<string>()
  const transpiler = new Bun.Transpiler({
    loader: "js",
    deadCodeElimination: false,
  })
  let start = 0
  for (const match of text.matchAll(moduleEnd)) {
    const end = match.index + match[0].length
    const modulePath = match[1] ?? ""
    const source = transpiler.transformSync(text.slice(start, end))
    start = end + 1
    const shortPath = modulePath.replace(/^.*node_modules\//u, "")
    for (const lacking of LACKING) {
      const use = lacking.use.exec(source)
      if (use === null) continue
      const exception = UNSAFE_ONLY_IN_APPEARANCE.find(
        (entry) =>
          entry.module === shortPath && entry.builtIn === lacking.builtIn,
      )
      if (exception !== undefined) {
        exceptionsSeen.add(`${exception.module} ${exception.builtIn}`)
        continue
      }
      findings.add(
        `${shortPath} uses ${use[0]}, from ${lacking.builtIn}, which Hermes ${HERMES_READ} on the phone lacks: ${lacking.instead}.`,
      )
    }
  }
  failures.push(...findings)
  for (const entry of UNSAFE_ONLY_IN_APPEARANCE)
    if (!exceptionsSeen.has(`${entry.module} ${entry.builtIn}`))
      failures.push(
        `${entry.module} no longer seems to use ${entry.builtIn} (${entry.reason}); remove its exception from scripts/check-mobile-hermes.ts.`,
      )

  if (failures.length > 0)
    return yield* new HermesRefusesBundle({ message: failures.join("\n\n") })
  return yield* Effect.log(
    `The phone's bundle compiles with Hermes ${compilerVersion} and uses no built-in Hermes ${HERMES_READ} lacks.`,
  )
})

BunRuntime.runMain(
  Effect.scoped(program).pipe(Effect.provide(BunServices.layer)),
)
