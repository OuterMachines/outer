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

function resolveCanonicalPath(candidatePath: string): string {
  try {
    return fs.realpathSync.native(candidatePath)
  } catch {
    try {
      return fs.realpathSync(candidatePath)
    } catch {
      return path.resolve(candidatePath)
    }
  }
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
