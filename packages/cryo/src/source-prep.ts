import ts from "typescript"

export class CryoSyntaxError extends Error {
  readonly diagnostics: ReadonlyArray<string>

  constructor(message: string, diagnostics: ReadonlyArray<string>) {
    super(message)
    this.name = "CryoSyntaxError"
    this.diagnostics = diagnostics
  }
}

function formatDiagnostic(
  diagnostic: ts.Diagnostic,
  sourceFile: ts.SourceFile,
  filename: string,
): string {
  const text = ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n")
  const file = diagnostic.file ?? sourceFile
  if (file && typeof diagnostic.start === "number") {
    const pos = file.getLineAndCharacterOfPosition(diagnostic.start)
    return `${filename}:${pos.line + 1}:${pos.character + 1} - ${text}`
  }
  return text
}

function hasExportModifier(statement: ts.Statement): boolean {
  if (!ts.canHaveModifiers(statement)) return false
  return (
    ts
      .getModifiers(statement)
      ?.some((mod) => mod.kind === ts.SyntaxKind.ExportKeyword) ?? false
  )
}

function isModuleSyntax(statement: ts.Statement): boolean {
  return (
    ts.isImportDeclaration(statement) ||
    ts.isImportEqualsDeclaration(statement) ||
    ts.isExportDeclaration(statement) ||
    ts.isExportAssignment(statement) ||
    hasExportModifier(statement)
  )
}

export function prepareCryoSource(
  code: string,
  filename = "program.ts",
): string {
  const sourceFile = ts.createSourceFile(
    filename,
    code,
    ts.ScriptTarget.ESNext,
    true,
    ts.ScriptKind.TS,
  )

  const result = ts.transpileModule(code, {
    fileName: filename,
    reportDiagnostics: true,
    compilerOptions: {
      isolatedModules: true,
      module: ts.ModuleKind.Preserve,
      target: ts.ScriptTarget.ES2023,
      verbatimModuleSyntax: true,
    },
  })

  const errors =
    result.diagnostics?.filter(
      (d) => d.category === ts.DiagnosticCategory.Error,
    ) ?? []

  if (errors.length > 0) {
    const formatted = errors.map((d) =>
      formatDiagnostic(d, sourceFile, filename),
    )
    throw new CryoSyntaxError(
      `Invalid program syntax:\n${formatted.join("\n")}`,
      formatted,
    )
  }

  const modStmt = sourceFile.statements.find(isModuleSyntax)
  if (modStmt) {
    const pos = sourceFile.getLineAndCharacterOfPosition(
      modStmt.getStart(sourceFile),
    )
    const msg = `${filename}:${pos.line + 1}:${pos.character + 1} - import/export declarations are not supported in Cryo programs. Use injected globals (tools, searchTools, describeTool, store, load, pause) instead.`
    throw new CryoSyntaxError(msg, [msg])
  }

  return result.outputText
}
