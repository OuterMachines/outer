import { execFileSync } from "@outer/process-environment/native"
import { makeHostProcessEnvironment } from "@outer/process-environment/host"
import { Effect } from "effect"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

/**
 * A source file containing a raw control byte is invisible to ripgrep, which
 * classifies it as binary and skips it in directory searches WITHOUT SAYING SO.
 *
 * This is not a style rule. On 2026-07-27 one NUL byte in
 * packages/distro/src/task/composition/workspace-boundary.ts -- a delimiter in a
 * tree fingerprint, written as a raw byte instead of an escape -- caused two
 * independent audits to conclude that a load-bearing admission rule "does not
 * exist in production source". It was there the whole time. The same searches
 * against the explicit file path found it; only the directory sweeps were blind.
 * A file no search can see is a file no reviewer and no agent can audit.
 *
 * The remedy is never to avoid the byte. NUL and the ASCII separators are good
 * delimiters precisely because text cannot contain them. Write them as escapes
 * -- `\u0000`, `\u001f` -- which are the identical code points at run time and
 * leave the file searchable.
 *
 * Tab, newline and carriage return are exempt: they are what text is made of.
 */

const repositoryRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
)

/** Extensions we assert are text. Anything else may legitimately be binary. */
const sourceExtensions = new Set([
  ".cjs",
  ".css",
  ".html",
  ".js",
  ".json",
  ".jsx",
  ".md",
  ".mjs",
  ".sh",
  ".sql",
  ".toml",
  ".ts",
  ".tsx",
  ".yaml",
  ".yml",
])

/**
 * Paths exempted with a reason. Keep this list short and justified: every entry
 * is a file that agents and reviewers cannot grep. Build output is the only
 * defensible case, because nobody audits it by reading it.
 */
const allowedPaths = new Map()

const isExemptControlByte = (byte) => byte === 9 || byte === 10 || byte === 13

const trackedFiles = execFileSync("git", ["ls-files", "-z"], {
  env: Effect.runSync(
    makeHostProcessEnvironment({
      purpose: "artifact_builder",
      managedPlatform: process.env,
    }),
  ),
  cwd: repositoryRoot,
  encoding: "utf8",
})
  .split("\0")
  .filter(Boolean)

const violations = []
let inspectedCount = 0

for (const relativePath of trackedFiles) {
  if (!sourceExtensions.has(path.extname(relativePath))) continue
  if (allowedPaths.has(relativePath)) continue

  const absolutePath = path.join(repositoryRoot, relativePath)
  if (!fs.existsSync(absolutePath)) continue

  const contents = fs.readFileSync(absolutePath)
  inspectedCount += 1

  for (let offset = 0; offset < contents.length; offset += 1) {
    const byte = contents[offset]
    if (byte >= 0x20 && byte !== 0x7f) continue
    if (isExemptControlByte(byte)) continue

    let line = 1
    for (let scan = 0; scan < offset; scan += 1) {
      if (contents[scan] === 10) line += 1
    }
    const codePoint = `\\u${byte.toString(16).padStart(4, "0")}`
    violations.push(
      `${relativePath}:${line} contains raw control byte 0x${byte
        .toString(16)
        .padStart(
          2,
          "0",
        )} — write it as ${codePoint} instead, which is the same code point and keeps the file searchable`,
    )
    break
  }
}

if (violations.length > 0) {
  process.stderr.write(
    `Source control-byte check failed:\n${violations
      .map((violation) => `- ${violation}`)
      .join("\n")}\n`,
  )
  process.exitCode = 1
} else {
  process.stdout.write(
    `Source control-byte check passed (${inspectedCount} source files inspected).\n`,
  )
}
