import {
  FolderLeadBundleRefSchema,
  type FolderLeadBundleRef,
  type FolderRemoteRef,
  type SpaceFolderVersionId,
} from "@outer/gate/contracts/space-folders"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { makeHostProcessEnvironment } from "@outer/process-environment/host"
import {
  makeProjectedCommand,
  spawnProjectedCommand,
} from "@outer/process-environment/process"
import { and, eq, isNotNull, like } from "drizzle-orm"
import { Effect, Option, Schema, Stream } from "effect"
import { ChildProcessSpawner } from "effect/process"
import {
  outerSpaceFolderHeads,
  outerSpaceFolders,
  outerSpaceFolderVersions,
} from "#outer/database/space-folder-schema"
import { outerUserSpaces } from "#outer/database/space-ownership-schema"

export const LEAD_BUNDLE_CHAIN_MAX_DEPTH = 16
const LEAD_BUNDLE_DELTA_RATIO_LIMIT = 0.5
const LEAD_BUNDLE_COMPACT_MIN_BYTES = 512 * 1024
const LEAD_BUNDLE_WALK_LIMIT = 256

const decodeBundleJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(FolderLeadBundleRefSchema),
)

export function decodeLeadBundleJson(
  json: string | null,
): FolderLeadBundleRef | null {
  if (json === null) return null
  return Option.getOrNull(decodeBundleJson(json))
}

export function isLeadBundleAddress(
  database: SqliteGatewayDatabaseService,
  address: string,
): Effect.Effect<boolean> {
  return database.db
    .select({ leadBundleJson: outerSpaceFolderVersions.leadBundleJson })
    .from(outerSpaceFolderVersions)
    .where(
      and(
        isNotNull(outerSpaceFolderVersions.leadBundleJson),
        like(outerSpaceFolderVersions.leadBundleJson, `%${address}%`),
      ),
    )
    .all()
    .pipe(
      Effect.map((rows) =>
        rows.some(
          (row) =>
            decodeLeadBundleJson(row.leadBundleJson)?.address === address,
        ),
      ),
      Effect.orElseSucceed(() => false),
    )
}

export type LeadBundleStep = {
  readonly versionId: string
  readonly bundle: FolderLeadBundleRef
}

export function leadBundleChainForVersion(
  database: SqliteGatewayDatabaseService,
  input: {
    readonly folderId: string
    readonly targetVersionId: string
    readonly heldVersionId: string | null
  },
): Effect.Effect<Option.Option<ReadonlyArray<LeadBundleStep>>> {
  return Effect.gen(function* () {
    if (
      input.heldVersionId !== null &&
      input.targetVersionId === input.heldVersionId
    )
      return Option.some<ReadonlyArray<LeadBundleStep>>([])

    const rows = yield* database.db
      .select({
        versionId: outerSpaceFolderVersions.versionId,
        parentVersionId: outerSpaceFolderVersions.parentVersionId,
        leadBundleJson: outerSpaceFolderVersions.leadBundleJson,
      })
      .from(outerSpaceFolderVersions)
      .where(eq(outerSpaceFolderVersions.folderId, input.folderId))
      .all()
      .pipe(Effect.orElseSucceed(() => []))

    const byId = new Map(rows.map((row) => [row.versionId, row]))
    const chain: Array<LeadBundleStep> = []
    const seen = new Set<string>()
    let cursor: string | null = input.targetVersionId

    for (
      let step = 0;
      step < LEAD_BUNDLE_WALK_LIMIT && cursor !== null;
      step++
    ) {
      if (input.heldVersionId !== null && cursor === input.heldVersionId) {
        chain.reverse()
        return Option.some<ReadonlyArray<LeadBundleStep>>(chain)
      }
      if (seen.has(cursor)) return Option.none()
      seen.add(cursor)
      const row = byId.get(cursor)
      if (row === undefined) return Option.none()
      const bundle = decodeLeadBundleJson(row.leadBundleJson)
      if (bundle === null) return Option.none()
      chain.push({ versionId: row.versionId, bundle })
      if (bundle.kind === "snapshot") {
        chain.reverse()
        return Option.some<ReadonlyArray<LeadBundleStep>>(chain)
      }
      cursor = bundle.baseVersionId ?? row.parentVersionId
    }
    return Option.none()
  })
}

export type NextLeadBundlePlan =
  | {
      readonly kind: "snapshot"
      readonly baseVersionId: null
      readonly snapshotVersionId: null
      readonly chainDepth: 0
    }
  | {
      readonly kind: "delta"
      readonly baseVersionId: SpaceFolderVersionId
      readonly snapshotVersionId: SpaceFolderVersionId
      readonly chainDepth: number
    }

export function planNextLeadBundle(
  database: SqliteGatewayDatabaseService,
  input: {
    readonly folderId: string
    readonly parentVersionId: SpaceFolderVersionId | null
  },
): Effect.Effect<NextLeadBundlePlan> {
  return Effect.gen(function* () {
    const snapshotPlan: NextLeadBundlePlan = {
      kind: "snapshot",
      baseVersionId: null,
      snapshotVersionId: null,
      chainDepth: 0,
    }
    if (input.parentVersionId === null) return snapshotPlan
    const chain = yield* leadBundleChainForVersion(database, {
      folderId: input.folderId,
      targetVersionId: input.parentVersionId,
      heldVersionId: null,
    })
    if (Option.isNone(chain) || chain.value.length === 0) return snapshotPlan
    const snapshot = chain.value[0]
    const parent = chain.value.at(-1)
    if (
      snapshot === undefined ||
      parent === undefined ||
      snapshot.bundle.kind !== "snapshot"
    )
      return snapshotPlan
    const nextDepth = parent.bundle.chainDepth + 1
    if (nextDepth >= LEAD_BUNDLE_CHAIN_MAX_DEPTH) return snapshotPlan
    let deltaBytes = 0
    for (let i = 1; i < chain.value.length; i++)
      deltaBytes += chain.value[i]?.bundle.byteLength ?? 0
    const budget = Math.max(
      LEAD_BUNDLE_COMPACT_MIN_BYTES,
      Math.floor(snapshot.bundle.byteLength * LEAD_BUNDLE_DELTA_RATIO_LIMIT),
    )
    if (deltaBytes >= budget) return snapshotPlan
    return {
      kind: "delta",
      baseVersionId: input.parentVersionId,
      snapshotVersionId: parent.bundle.snapshotVersionId,
      chainDepth: nextDepth,
    }
  })
}

export function activeLeadBundleAddressesForOwner(
  database: SqliteGatewayDatabaseService,
  ownerId: string,
): Effect.Effect<
  ReadonlyArray<{ readonly folderId: string; readonly address: string }>
> {
  return Effect.gen(function* () {
    const heads = yield* database.db
      .select({
        folderId: outerSpaceFolderHeads.folderId,
        versionId: outerSpaceFolderHeads.versionId,
        leadBundleJson: outerSpaceFolderVersions.leadBundleJson,
      })
      .from(outerSpaceFolderHeads)
      .innerJoin(
        outerSpaceFolderVersions,
        eq(outerSpaceFolderVersions.versionId, outerSpaceFolderHeads.versionId),
      )
      .innerJoin(
        outerSpaceFolders,
        eq(outerSpaceFolders.folderId, outerSpaceFolderHeads.folderId),
      )
      .innerJoin(
        outerUserSpaces,
        eq(outerUserSpaces.id, outerSpaceFolders.spaceId),
      )
      .where(
        and(
          eq(outerUserSpaces.ownerPrincipalId, ownerId),
          eq(outerSpaceFolders.status, "active"),
          isNotNull(outerSpaceFolderVersions.leadBundleJson),
        ),
      )
      .all()
      .pipe(Effect.orElseSucceed(() => []))

    const entries: Array<{
      readonly folderId: string
      readonly address: string
    }> = []
    const seen = new Set<string>()
    for (const head of heads) {
      const chain = yield* leadBundleChainForVersion(database, {
        folderId: head.folderId,
        targetVersionId: head.versionId,
        heldVersionId: null,
      })
      if (Option.isNone(chain)) continue
      for (const step of chain.value) {
        const key = `${head.folderId}\0${step.bundle.address}`
        if (seen.has(key)) continue
        seen.add(key)
        entries.push({
          folderId: head.folderId,
          address: step.bundle.address,
        })
      }
    }
    return entries
  })
}

const SAFE_REMOTE_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/u
const SCP_SSH_REMOTE =
  /^([A-Za-z0-9._-]+@)?([A-Za-z0-9][A-Za-z0-9.-]*):([^\s]+)$/u
const MAX_REMOTE_LIST_STDOUT_BYTES = 1024 * 1024

export function sanitizeFolderRemoteUrl(raw: string): string | null {
  const trimmed = raw.trim()
  if (trimmed.length === 0) return null
  if (
    trimmed.startsWith("/") ||
    trimmed.startsWith("./") ||
    trimmed.startsWith("../") ||
    trimmed.startsWith("~") ||
    trimmed.startsWith("file:")
  )
    return null
  const parsed = URL.parse(trimmed)
  if (parsed !== null) {
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      if (
        parsed.protocol === "http:" &&
        parsed.hostname !== "localhost" &&
        parsed.hostname !== "127.0.0.1" &&
        parsed.hostname !== "::1" &&
        parsed.hostname !== "[::1]"
      )
        return null
      parsed.username = ""
      parsed.password = ""
      return parsed.toString()
    }
    if (parsed.protocol === "ssh:") {
      if (parsed.hostname.length === 0 || parsed.hostname.startsWith("-"))
        return null
      parsed.password = ""
      return parsed.toString()
    }
    return null
  }
  const scp = SCP_SSH_REMOTE.exec(trimmed)
  if (scp !== null) return trimmed
  return null
}

export function sanitizeFolderRemotes(
  remotes: ReadonlyArray<{ readonly name: string; readonly url: string }>,
): ReadonlyArray<FolderRemoteRef> {
  const byName = new Map<string, string>()
  for (const remote of remotes) {
    const name = remote.name.trim()
    if (
      name.length === 0 ||
      name === "." ||
      name === ".." ||
      !SAFE_REMOTE_NAME.test(name) ||
      name === "outer" ||
      name.startsWith("outer-")
    )
      continue
    const clean = sanitizeFolderRemoteUrl(remote.url)
    if (clean === null) continue
    byName.set(name, clean)
  }
  return [...byName.entries()]
    .sort(([a], [b]) => {
      if (a === "origin" && b !== "origin") return -1
      if (b === "origin" && a !== "origin") return 1
      return a.localeCompare(b)
    })
    .map(([name, url]) => ({ name, url }))
}

const REMOTE_CONFIG_LINE = /^remote\.(.+)\.url\s+(.+)$/u

export function parseGitRemoteConfigLines(
  output: string,
): ReadonlyArray<{ readonly name: string; readonly url: string }> {
  return output.split(/\r?\n/u).flatMap((line) => {
    const match = REMOTE_CONFIG_LINE.exec(line.trim())
    return match?.[1] && match[2]
      ? [{ name: match[1], url: match[2].trim() }]
      : []
  })
}

const EMPTY_REMOTES: ReadonlyArray<FolderRemoteRef> = []

export function readHostedRemotesFromLocalFolder(folderPath: string) {
  return Effect.gen(function* () {
    const spawner = yield* Effect.serviceOption(
      ChildProcessSpawner.ChildProcessSpawner,
    )
    if (Option.isNone(spawner)) return EMPTY_REMOTES
    const run = (cmd: string, args: ReadonlyArray<string>) =>
      Effect.scoped(
        Effect.gen(function* () {
          const environmentProjection = yield* makeHostProcessEnvironment({
            purpose: "platform_observation",
            launchDeclaration: {
              PATH: `${process.env.PATH ?? ""}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin`,
              HOME: process.env.HOME,
              TMPDIR: process.env.TMPDIR,
            },
          })
          const handle = yield* spawnProjectedCommand(
            makeProjectedCommand(cmd, args, {
              environmentProjection,
              cwd: folderPath,
              stdin: "ignore",
              stderr: "ignore",
            }),
          )
          let totalBytes = 0
          const stdout = yield* handle.stdout.pipe(
            Stream.takeUntil((chunk) => {
              totalBytes += chunk.byteLength
              return totalBytes > MAX_REMOTE_LIST_STDOUT_BYTES
            }),
            Stream.decodeText(),
            Stream.mkString,
          )
          if (totalBytes > MAX_REMOTE_LIST_STDOUT_BYTES)
            return yield* Effect.fail("output_limit")
          const code = yield* handle.exitCode
          return Number(code) === 0 ? stdout : yield* Effect.fail("nonzero")
        }),
      ).pipe(
        Effect.timeout("10 seconds"),
        Effect.provideService(
          ChildProcessSpawner.ChildProcessSpawner,
          spawner.value,
        ),
        Effect.option,
      )
    const gitOut = yield* run("git", [
      "config",
      "--get-regexp",
      "^remote\\..*\\.url$",
    ])
    const fromGit = Option.isSome(gitOut)
      ? parseGitRemoteConfigLines(gitOut.value)
      : []
    if (fromGit.length > 0) return sanitizeFolderRemotes(fromGit)
    const jjOut = yield* run("jj", [
      "--ignore-working-copy",
      "git",
      "remote",
      "list",
    ])
    const fromJj = Option.isSome(jjOut)
      ? jjOut.value.split(/\r?\n/u).flatMap((line) => {
          const space = line.indexOf(" ")
          return space > 0
            ? [{ name: line.slice(0, space), url: line.slice(space + 1) }]
            : []
        })
      : []
    return sanitizeFolderRemotes(fromJj)
  }).pipe(Effect.orElseSucceed(() => EMPTY_REMOTES))
}
