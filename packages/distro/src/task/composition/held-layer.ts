import type { Layer } from "@outermachines/holo/layers"
import type { HeldPath } from "#outer/folders/copy-on-edit/held-paths"
import type { HeldBranch } from "#outer/folders/service/held"

export type HeldLayer = {
  readonly folderId: string
  readonly files: string
  readonly real: string
  readonly changed: Layer<HeldPath>
}

export function heldLayerOf(branch: HeldBranch): HeldLayer {
  return {
    folderId: branch.folderId,
    files: branch.files,
    real: branch.files,
    changed: new Map(branch.paths.map((held) => [held.path, held])),
  }
}
