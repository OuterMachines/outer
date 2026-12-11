import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"

export function writeFileEnsuringParentDir(
  filePath: string,
  content: string,
): void {
  const dir = path.dirname(filePath)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const tempPath = path.join(
    dir,
    `.${path.basename(filePath)}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`,
  )
  try {
    fs.writeFileSync(tempPath, content, { mode: 0o600 })
    try {
      fs.chmodSync(tempPath, 0o600)
    } catch {
      // Best-effort on platforms that ignore POSIX file modes
    }
    fs.renameSync(tempPath, filePath)
  } catch (error) {
    try {
      fs.rmSync(tempPath, { force: true })
    } catch {
      // ignore cleanup errors
    }
    throw error
  }
}
