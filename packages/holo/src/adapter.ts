import type { CommandFailed } from "#holo/command"
import type { DiffEntry, Identity } from "#holo/git"
import type { ReaderFailed } from "#holo/blob-reader"
import type { RepositoryKind } from "#holo/store/schema"
import {
  Data,
  type Effect,
  type FileSystem,
  type Path,
  type PlatformError,
} from "effect"

export class AdapterRefused extends Data.TaggedError("AdapterRefused")<{
  readonly message: string
}> {}

export type AdapterFailure =
  | AdapterRefused
  | CommandFailed
  | ReaderFailed
  | PlatformError.PlatformError

export type AdapterContext = {
  readonly root: string
  readonly custody: string
  readonly ownsCustody: boolean
  readonly scratch: string
  readonly identity: Identity
}

export type Detected = {
  readonly root: string
  readonly kind: RepositoryKind
}

export type Captured = {
  readonly commit: string
  readonly folder: string
  readonly line: string | null
}

export type FileState = {
  readonly mode: string
  readonly object: string
}

export type Change = {
  readonly path: string
  readonly base: FileState | null
  readonly next: FileState | null
}

export type Resolution = "branch" | "onto"

export type PreparedMerge =
  | {
      readonly kind: "clean"
      readonly tree: string
      readonly merged: ReadonlyArray<Change>
    }
  | {
      readonly kind: "conflict"
      readonly paths: ReadonlyArray<{
        readonly path: string
        readonly reason: string
      }>
    }
  | { readonly kind: "unsupported"; readonly reason: string }

export type Published =
  | {
      readonly kind: "published"
      readonly said: string
      readonly kept: ReadonlyArray<string>
    }
  | { readonly kind: "clean" }
  | { readonly kind: "moved"; readonly now: string }
  | {
      readonly kind: "clash"
      readonly paths: ReadonlyArray<{
        readonly path: string
        readonly reason: string
      }>
    }

export type Advanced = "advanced" | "moved" | "already" | "checked_out"

export type Sealed = {
  readonly head: string
  readonly tree: string
}

type Io<A> = Effect.Effect<A, AdapterFailure, FileSystem.FileSystem | Path.Path>

export type MergeOptionNames = {
  readonly message: string
  readonly line: string
}

export type FolderAdapter = {
  readonly kind: RepositoryKind
  readonly title: string
  readonly words: MergeOptionNames
  readonly detect: (dir: string) => Io<Detected | null>
  readonly attach: (
    context: AdapterContext,
  ) => Io<{ readonly line: string | null }>
  readonly capture: (context: AdapterContext) => Io<Captured>
  readonly publish: (
    context: AdapterContext,
    input: {
      readonly expected: string
      readonly next: string
      readonly dryRun: boolean
    },
  ) => Io<Published>
  readonly advance: (
    context: AdapterContext,
    input: {
      readonly line: string
      readonly expected: string
      readonly next: string
    },
  ) => Io<Advanced>
  readonly checkout: (
    context: AdapterContext,
    input: {
      readonly dir: string
      readonly head: string
      readonly patterns: ReadonlyArray<string> | null
    },
  ) => Io<void>
  readonly release: (context: AdapterContext, dir: string) => Io<void>
  readonly seal: (context: AdapterContext, dir: string) => Io<Sealed>
  readonly prepareMerge: (
    context: AdapterContext,
    input: {
      readonly onto: string
      readonly changes: ReadonlyArray<Change>
      readonly resolutions: ReadonlyMap<string, Resolution>
    },
  ) => Io<PreparedMerge>
  readonly materialize: (
    context: AdapterContext,
    input: {
      readonly commit: string
      readonly dir: string
      readonly paths: ReadonlyArray<string> | null
    },
  ) => Io<void>
  readonly changes: (
    context: AdapterContext,
    input: {
      readonly from: string
      readonly to: string
      readonly paths: ReadonlyArray<string>
    },
  ) => Io<ReadonlyArray<DiffEntry>>
  readonly widen?: (
    context: AdapterContext,
    input: {
      readonly dir: string
      readonly patterns: ReadonlyArray<string> | null
    },
  ) => Io<void>
  readonly lines?: {
    readonly tip: (context: AdapterContext, name: string) => Io<string | null>
  }
}

export type { DiffEntry }

export type Files = Readonly<Record<string, string | null>>

export type AdapterFixtureFailure = { readonly message: string }

type FixtureIo = Effect.Effect<
  void,
  AdapterFixtureFailure,
  FileSystem.FileSystem | Path.Path
>

export type AdapterFixture = {
  readonly create: (dir: string, files: Files) => FixtureIo
  readonly commit: (dir: string, files: Files, message: string) => FixtureIo
  readonly line?: (dir: string, name: string) => FixtureIo
}

export type AdapterPackage = {
  readonly adapter: FolderAdapter
  readonly fixture: AdapterFixture
}
