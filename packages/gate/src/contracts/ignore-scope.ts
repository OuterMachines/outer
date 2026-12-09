import { Option } from "effect"

type IgnoreRule = {
  readonly negated: boolean
  readonly directoryOnly: boolean
  readonly expression: RegExp
}

function escapedCharacter(character: string) {
  return character.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")
}

function globExpression(glob: string) {
  let expression = ""
  for (let index = 0; index < glob.length; index += 1) {
    const character = glob[index] ?? ""
    if (character === "\\" && index + 1 < glob.length) {
      index += 1
      expression += escapedCharacter(glob[index] ?? "")
      continue
    }
    if (character === "*") {
      const wholeSegment =
        glob[index + 1] === "*" &&
        (index === 0 || glob[index - 1] === "/") &&
        (index + 2 === glob.length || glob[index + 2] === "/")
      if (wholeSegment && index + 2 === glob.length) {
        expression += ".*"
        index += 1
        continue
      }
      if (wholeSegment) {
        expression += "(?:.*/)?"
        index += 2
        continue
      }
      expression += "[^/]*"
      continue
    }
    if (character === "?") {
      expression += "[^/]"
      continue
    }
    const classEnd = character === "[" ? glob.indexOf("]", index + 2) : -1
    if (classEnd !== -1) {
      const members = glob.slice(index + 1, classEnd)
      expression += members.startsWith("!")
        ? `[^${members.slice(1)}]`
        : `[${members}]`
      index = classEnd
      continue
    }
    expression += escapedCharacter(character)
  }
  return expression
}

function ignoreRules(directory: string, text: string): IgnoreRule[] {
  const prefix = directory === "" ? "" : `${escapedCharacter(directory)}/`
  return text.split("\n").flatMap((line) => {
    const trimmed = line.replace(/(?<!\\)\s+$/, "")
    if (trimmed === "" || trimmed.startsWith("#")) return []
    const negated = trimmed.startsWith("!")
    const body = negated ? trimmed.slice(1) : trimmed
    const directoryOnly = body.endsWith("/")
    const pattern = directoryOnly ? body.slice(0, -1) : body
    if (pattern === "") return []
    const anchored = pattern.includes("/")
    const glob = pattern.startsWith("/") ? pattern.slice(1) : pattern
    return Option.liftThrowable(
      () =>
        new RegExp(
          `^${prefix}${anchored ? "" : "(?:.*/)?"}${globExpression(glob)}$`,
        ),
    )().pipe(
      Option.match({
        onNone: () => [],
        onSome: (expression) => [{ negated, directoryOnly, expression }],
      }),
    )
  })
}

function matchedBy(
  rules: ReadonlyArray<IgnoreRule>,
  path: string,
  directory: boolean,
) {
  return rules.reduce(
    (ignored, rule) =>
      (directory || !rule.directoryOnly) && rule.expression.test(path)
        ? !rule.negated
        : ignored,
    false,
  )
}

export const IGNORE_FILE = ".gitignore"

export type IgnoreScope = {
  readonly ignores: (relative: string, directory: boolean) => boolean
  readonly including: (directory: string, text: string) => IgnoreScope
}

export function ignoreScope(
  rules: ReadonlyArray<IgnoreRule> = [],
): IgnoreScope {
  return {
    ignores: (relative, directory) => matchedBy(rules, relative, directory),
    including: (directory, text) =>
      ignoreScope([...rules, ...ignoreRules(directory, text)]),
  }
}
