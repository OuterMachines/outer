import fs from "node:fs"
import path from "node:path"

export const LEGAL_FILE_NAMES = Object.freeze(["LICENSE", "NOTICE"])

export function copyLegalFiles(input) {
  fs.mkdirSync(input.targetRoot, { recursive: true })

  for (const fileName of LEGAL_FILE_NAMES) {
    const sourcePath = path.join(input.sourceRoot, fileName)
    const targetPath = path.join(input.targetRoot, fileName)
    if (!fs.existsSync(sourcePath)) {
      throw new Error(`Required legal file is missing at ${sourcePath}.`)
    }
    const stat = fs.statSync(sourcePath)
    if (!stat.isFile() || stat.size === 0) {
      throw new Error(
        `Required legal file is empty or invalid at ${sourcePath}.`,
      )
    }
    fs.copyFileSync(sourcePath, targetPath)
  }
}
