import fs from "node:fs"
import path from "node:path"

import type { ServiceAccessRoot } from "./types.js"

export type ServiceAccessCoverage =
  | {
      state: "unknown"
    }
  | {
      state: "covered"
      root: ServiceAccessRoot
    }
  | {
      state: "uncovered"
    }

function resolveRealPathIfExists(candidatePath: string): string | undefined {
  try {
    return fs.realpathSync.native(candidatePath)
  } catch {
    try {
      return fs.realpathSync(candidatePath)
    } catch {
      return undefined
    }
  }
}

function resolveCanonicalPath(candidatePath: string): string {
  const resolved = path.resolve(candidatePath)
  const direct = resolveRealPathIfExists(resolved)
  if (direct !== undefined) return direct

  const trailingSegments: string[] = []
  let current = resolved
  while (true) {
    const parent = path.dirname(current)
    if (parent === current) break
    trailingSegments.push(path.basename(current))
    current = parent
    const canonicalAncestor = resolveRealPathIfExists(current)
    if (canonicalAncestor !== undefined) {
      return path.join(canonicalAncestor, ...trailingSegments.reverse())
    }
  }
  return resolved
}

function containsPath(rootPath: string, targetPath: string): boolean {
  const relative = path.relative(rootPath, targetPath)
  return (
    relative === "" ||
    (!relative.startsWith("..") && !path.isAbsolute(relative))
  )
}

export function resolveServiceAccessCoverage(input: {
  targetPath: string
  accessRoots: ServiceAccessRoot[] | null
}): ServiceAccessCoverage {
  if (input.accessRoots === null) {
    return { state: "unknown" }
  }

  const canonicalTargetPath = resolveCanonicalPath(input.targetPath)
  for (const root of input.accessRoots) {
    if (!root.hostPath?.trim()) continue
    const canonicalRootPath = resolveCanonicalPath(root.hostPath)
    if (containsPath(canonicalRootPath, canonicalTargetPath)) {
      return {
        state: "covered",
        root,
      }
    }
  }

  return { state: "uncovered" }
}
