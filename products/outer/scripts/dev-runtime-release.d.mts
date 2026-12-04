export declare function releaseSourceRevision(repositoryRoot: string): string

export declare function runtimeSourceFingerprint(
  root: string,
  toolchain: { readonly bun: string; readonly node: string },
  sourceRevision?: string,
): string

export declare function prepareDevelopmentRuntimeRelease(input: {
  readonly repoRoot: string
  readonly environment: Record<string, string | undefined>
  readonly releaseRootOverride?: string
  readonly onBuild?: () => void
  readonly holder?: number
}): Promise<string>
