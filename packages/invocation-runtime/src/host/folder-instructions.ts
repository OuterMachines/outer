export type FolderInstructionsFile = {
  readonly label: string
  readonly content: string
  readonly size: number
}

type BoundedFolderInstructions = {
  readonly sections: ReadonlyArray<string>
  readonly cut: ReadonlySet<string>
}

type InstructionsHeading = {
  readonly text: string
  readonly start: number
  readonly line: number
}

const HEADINGS_NAMED = 40
const HEADING_CHARACTERS = 100

const encoder = new TextEncoder()
const decoder = new TextDecoder()

export function folderInstructionsFile(
  label: string,
  content: string,
  size?: number,
): FolderInstructionsFile {
  return { label, content, size: size ?? encoder.encode(content).byteLength }
}

function headingsOf(content: string): ReadonlyArray<InstructionsHeading> {
  const headings: Array<InstructionsHeading> = []
  let start = 0
  let fence: string | undefined
  for (const [index, line] of content.split("\n").entries()) {
    const mark = /^ {0,3}(`{3,}|~{3,})/u.exec(line)?.[1]
    if (mark !== undefined) {
      if (fence === undefined) fence = mark
      else if (
        mark.startsWith(fence) &&
        line.trim().replaceAll(mark.charAt(0), "") === ""
      )
        fence = undefined
    } else if (fence === undefined) {
      const text = /^ {0,3}#{1,6}[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*\r?$/u.exec(
        line,
      )?.[1]
      if (text !== undefined)
        headings.push({
          text:
            text.length > HEADING_CHARACTERS
              ? `${text.slice(0, HEADING_CHARACTERS)}…`
              : text,
          start,
          line: index + 1,
        })
    }
    start += encoder.encode(line).byteLength + 1
  }
  return headings
}

function cutPoint(bytes: Uint8Array, room: number) {
  const line = bytes.lastIndexOf(0x0a, room)
  if (line >= room / 2) return line
  let end = room
  while (end > 0 && ((bytes[end] ?? 0) & 0xc0) === 0x80) end -= 1
  return end
}

function quoted(headings: ReadonlyArray<InstructionsHeading>) {
  const named = headings
    .slice(0, HEADINGS_NAMED)
    .map((heading) => `"${heading.text}" (line ${heading.line})`)
    .join(", ")
  return headings.length > HEADINGS_NAMED
    ? `${named} and ${headings.length - HEADINGS_NAMED} more`
    : named
}

function leftOut(content: string, end: number) {
  const headings = headingsOf(content)
  const after = headings.filter((heading) => heading.start >= end)
  const before = headings.filter((heading) => heading.start < end).at(-1)
  const rest = decoder.decode(
    encoder.encode(content).slice(end, after[0]?.start),
  )
  const parts = [
    ...(before === undefined || rest.trim() === ""
      ? []
      : [`the rest of "${before.text}"`]),
    ...(after.length === 0
      ? []
      : [
          `${after.length === 1 ? "the section" : "the sections"} ${quoted(after)}`,
        ]),
  ]
  return {
    text: parts.length === 0 ? "" : ` Left out: ${parts.join(", and ")}.`,
    hasSections: after.length > 0,
  }
}

function folderInstructionsCutNotice(
  file: FolderInstructionsFile,
  end: number,
  maxBytes: number,
) {
  const lines = decoder
    .decode(encoder.encode(file.content).slice(0, end + 1))
    .split("\n").length
  const omitted = leftOut(file.content, end)
  const guidance = omitted.hasSections
    ? `Read only the sections relevant to your task. Use tools.files.task with action "read", path ${file.label}, the section's line number or ${lines} as offset and a small limit.`
    : `If the omitted part is relevant to your task, use tools.files.task with action "read", path ${file.label}, offset ${lines} and a small limit.`
  return `${file.label} is cut: ${file.size - end} of its ${file.size} bytes, from line ${lines} on, do not fit in the ${maxBytes} bytes of AGENTS.md files this Space gives at a time.${omitted.text} ${guidance}`
}

function leftOutWhole(files: ReadonlyArray<FolderInstructionsFile>) {
  const many = files.length > 1
  return `Not given at all, for the same reason: ${files
    .map((file) => `${file.label} (${file.size} bytes)`)
    .join(
      ", ",
    )}. Use tools.files.task with action "read" for ${many ? "each file whose folder you work in" : "this file if you work in its folder"}.`
}

export function boundedFolderInstructions(
  files: ReadonlyArray<FolderInstructionsFile>,
  maxBytes: number,
): BoundedFolderInstructions {
  const sections: Array<string> = []
  if (maxBytes === 0) return { sections, cut: new Set() }
  let used = 0
  for (const [index, file] of files.entries()) {
    const shown = file.content.trim()
    const bytes = encoder.encode(shown)
    if (used + bytes.byteLength <= maxBytes) {
      sections.push(`${file.label}:\n${shown}`)
      used += bytes.byteLength
      continue
    }
    const room = maxBytes - used
    const leading = encoder.encode(
      file.content.slice(0, file.content.indexOf(shown)),
    ).byteLength
    const end = cutPoint(bytes, room)
    const start = decoder.decode(bytes.slice(0, end)).trimEnd()
    const whole = start === ""
    const notices = whole
      ? []
      : [folderInstructionsCutNotice(file, leading + end, maxBytes)]
    const rest = files.slice(whole ? index : index + 1)
    if (!whole) sections.push(`${file.label}:\n${start}`)
    if (rest.length > 0) notices.push(leftOutWhole(rest))
    sections.push(notices.join(" "))
    return {
      sections,
      cut: new Set(files.slice(index).map((entry) => entry.label)),
    }
  }
  return { sections, cut: new Set() }
}
