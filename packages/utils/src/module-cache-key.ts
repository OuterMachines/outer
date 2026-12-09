import { createHash } from "node:crypto"
import fs from "node:fs"
import path from "node:path"

export function readModuleCacheKey(entryPath: string): string {
  const resolvedEntryPath = path.resolve(entryPath)
  const contents = fs.readFileSync(resolvedEntryPath)
  return createHash("sha1").update(contents).digest("hex").slice(0, 16)
}
