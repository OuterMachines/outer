import type { MessageDiffFile } from "@outer/gate/contracts/task-files"

type DiffSection = {
  readonly start: number
  readonly end: number
  readonly file: Omit<MessageDiffFile, "sizeBytes">
}

type OpenSection = {
  start: number
  end: number
  hunked: boolean
  gitPaths?: { readonly old: string; readonly new: string }
  oldPath?: string | null
  newPath?: string | null
  renameFrom?: string
  renameTo?: string
  added: boolean
  deleted: boolean
  binary: boolean
  additions: number
  deletions: number
  lines: number
}

const hunkHeader = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/u

const escapes = new Map([
  ["a", 7],
  ["b", 8],
  ["t", 9],
  ["n", 10],
  ["v", 11],
  ["f", 12],
  ["r", 13],
  ['"', 34],
  ["\\", 92],
])

const unquoted = (quoted: string) => {
  const bytes: Array<number> = []
  const encoder = new TextEncoder()
  for (let index = 1; index < quoted.length - 1; index += 1) {
    const character = quoted[index] ?? ""
    if (character !== "\\") {
      bytes.push(...encoder.encode(character))
      continue
    }
    const next = quoted[index + 1] ?? ""
    const octal = /^[0-7]{3}/u.exec(quoted.slice(index + 1))
    if (octal !== null) {
      bytes.push(Number.parseInt(octal[0], 8))
      index += 3
      continue
    }
    bytes.push(escapes.get(next) ?? next.charCodeAt(0))
    index += 1
  }
  return new TextDecoder().decode(new Uint8Array(bytes))
}

const quotedPrefix = (text: string) => {
  for (let index = 1; index < text.length; index += 1) {
    if (text[index] === "\\") index += 1
    else if (text[index] === '"') return text.slice(0, index + 1)
  }
  return undefined
}

const withoutSide = (path: string, side: "a/" | "b/") =>
  path.startsWith(side) ? path.slice(side.length) : path

const headerPath = (rest: string, side: "a/" | "b/") => {
  const quoted = rest.startsWith('"') ? quotedPrefix(rest) : undefined
  const raw =
    quoted === undefined ? (rest.split("\t")[0] ?? rest) : unquoted(quoted)
  const path = raw.trimEnd()
  return path === "/dev/null" ? null : withoutSide(path, side)
}

const gitPaths = (rest: string) => {
  if (rest.startsWith('"')) {
    const first = quotedPrefix(rest)
    if (first === undefined) return undefined
    const second = rest.slice(first.length + 1)
    return {
      old: withoutSide(unquoted(first), "a/"),
      new: withoutSide(
        second.startsWith('"') ? unquoted(second) : second,
        "b/",
      ),
    }
  }
  const half = (rest.length - 1) / 2
  if (
    Number.isInteger(half) &&
    rest.startsWith("a/") &&
    rest.slice(half + 1).startsWith("b/") &&
    rest.slice(2, half) === rest.slice(half + 3)
  )
    return { old: rest.slice(2, half), new: rest.slice(half + 3) }
  const split = rest.indexOf(" b/")
  if (split < 0) return undefined
  const second = rest.slice(split + 1)
  return {
    old: withoutSide(rest.slice(0, split), "a/"),
    new: withoutSide(second.startsWith('"') ? unquoted(second) : second, "b/"),
  }
}

const opened = (start: number): OpenSection => ({
  start,
  end: start + 1,
  hunked: false,
  added: false,
  deleted: false,
  binary: false,
  additions: 0,
  deletions: 0,
  lines: 0,
})

const headerLine = (section: OpenSection, line: string) => {
  if (line.startsWith("diff --git "))
    section.gitPaths = gitPaths(line.slice(11))
  else if (line.startsWith("new file mode")) section.added = true
  else if (line.startsWith("deleted file mode")) section.deleted = true
  else if (line.startsWith("rename from ") || line.startsWith("copy from "))
    section.renameFrom =
      headerPath(line.slice(line.indexOf(" from ") + 6), "a/") ?? undefined
  else if (line.startsWith("rename to ") || line.startsWith("copy to "))
    section.renameTo =
      headerPath(line.slice(line.indexOf(" to ") + 4), "b/") ?? undefined
  else if (line.startsWith("--- "))
    section.oldPath = headerPath(line.slice(4), "a/")
  else if (line.startsWith("+++ "))
    section.newPath = headerPath(line.slice(4), "b/")
  else if (line.startsWith("Binary files ") || line === "GIT binary patch")
    section.binary = true
}

const closed = (section: OpenSection): DiffSection | undefined => {
  const added = section.added || section.oldPath === null
  const deleted = section.deleted || section.newPath === null
  const newPath =
    section.renameTo ?? section.newPath ?? section.gitPaths?.new ?? undefined
  const oldPath =
    section.renameFrom ?? section.oldPath ?? section.gitPaths?.old ?? undefined
  const path = deleted ? (oldPath ?? newPath) : (newPath ?? oldPath)
  if (path === undefined || path.length === 0) return undefined
  const previousPath =
    !added &&
    !deleted &&
    oldPath !== undefined &&
    oldPath.length > 0 &&
    oldPath !== path
      ? oldPath
      : undefined
  return {
    start: section.start,
    end: section.end,
    file: {
      path,
      ...(previousPath === undefined ? {} : { previousPath }),
      change: added
        ? "added"
        : deleted
          ? "deleted"
          : previousPath === undefined
            ? "modified"
            : "renamed",
      binary: section.binary,
      additions: section.additions,
      deletions: section.deletions,
      lines: section.lines,
    },
  }
}

const hunkBodyLine = (line: string) => {
  const mark = line[0]
  return (
    mark === "+" ||
    mark === "-" ||
    mark === " " ||
    mark === "\\" ||
    line === "" ||
    line === "\r"
  )
}

const diffSections = (lines: ReadonlyArray<string>) => {
  const sections: Array<DiffSection> = []
  let current: OpenSection | undefined
  const close = () => {
    const section = current === undefined ? undefined : closed(current)
    if (section !== undefined) sections.push(section)
    current = undefined
  }
  let index = 0
  while (index < lines.length) {
    const line = lines[index] ?? ""
    const unifiedStart =
      line.startsWith("--- ") &&
      (lines[index + 1] ?? "").startsWith("+++ ") &&
      (current === undefined || current.hunked)
    if (line.startsWith("diff ") || unifiedStart) {
      close()
      current = opened(index)
    }
    if (current === undefined) {
      index += 1
      continue
    }
    if (!line.startsWith("@@")) {
      if (!current.hunked) {
        headerLine(current, line)
        current.end = index + 1
      }
      index += 1
      continue
    }
    const section = current
    section.hunked = true
    const counts = hunkHeader.exec(line)
    let oldLeft = counts === null ? Infinity : Number(counts[1] ?? 1)
    let newLeft = counts === null ? Infinity : Number(counts[2] ?? 1)
    index += 1
    while (index < lines.length && (oldLeft > 0 || newLeft > 0)) {
      const body = lines[index] ?? ""
      if (!hunkBodyLine(body)) break
      const mark = body[0]
      if (mark === "+") {
        section.additions += 1
        newLeft -= 1
      } else if (mark === "-") {
        section.deletions += 1
        oldLeft -= 1
      } else if (mark !== "\\") {
        oldLeft -= 1
        newLeft -= 1
      }
      if (mark !== "\\") section.lines += 1
      index += 1
    }
    while ((lines[index] ?? "").startsWith("\\")) index += 1
    section.end = index
  }
  close()
  return sections
}

type MessageDiff = {
  readonly files: ReadonlyArray<MessageDiffFile>
  readonly part: (index: number) => string | undefined
}

export const messageDiff = (bytes: Uint8Array): MessageDiff => {
  const lines = new TextDecoder().decode(bytes).split("\n")
  const sections = diffSections(lines)
  const encoder = new TextEncoder()
  const text = (section: DiffSection) =>
    `${lines.slice(section.start, section.end).join("\n")}\n`
  return {
    files: sections.map((section) => ({
      ...section.file,
      sizeBytes: encoder.encode(text(section)).byteLength,
    })),
    part: (index) => {
      const section = sections[index]
      return section === undefined ? undefined : text(section)
    },
  }
}
