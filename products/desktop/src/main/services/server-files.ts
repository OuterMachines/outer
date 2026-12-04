import fs from "node:fs"
import path from "node:path"

export function writeFileEnsuringParentDir(
  filePath: string,
  content: string,
): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, content)
}
