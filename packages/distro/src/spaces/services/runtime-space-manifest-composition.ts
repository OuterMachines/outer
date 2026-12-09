import { type ResolvedSpaceComposition } from "#outer/spaces/space-composition"

export type RuntimeSpaceManifestComposition = Pick<
  ResolvedSpaceComposition,
  | "workspace"
  | "runtime"
  | "skills"
  | "skillPolicy"
  | "mcpServers"
  | "permissions"
  | "capabilities"
  | "metadata"
>
