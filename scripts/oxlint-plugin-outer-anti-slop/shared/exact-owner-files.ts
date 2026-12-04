type ExactOwnerOptions = {
  readonly allowedFiles?: ReadonlyArray<string>
}

function normalizedPath(value: string): string {
  return value.replaceAll("\\", "/").replace(/^\.\//u, "")
}

export function exactOwnerFiles(options: ReadonlyArray<unknown> | undefined) {
  const option = options?.[0]
  if (typeof option !== "object" || option === null || Array.isArray(option)) {
    return []
  }

  const allowedFiles = (option as ExactOwnerOptions).allowedFiles
  return Array.isArray(allowedFiles)
    ? allowedFiles.filter((value): value is string => typeof value === "string")
    : []
}

export function isExactOwnerFile(
  filename: string,
  allowedFiles: ReadonlyArray<string>,
): boolean {
  const normalizedFilename = normalizedPath(filename)
  return allowedFiles.some((allowedFile) => {
    const normalizedAllowedFile = normalizedPath(allowedFile)
    return (
      normalizedFilename === normalizedAllowedFile ||
      normalizedFilename.endsWith(`/${normalizedAllowedFile}`)
    )
  })
}
