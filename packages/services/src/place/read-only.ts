export function readOnlyShellArguments(command: string) {
  return ["/bin/sh", "-c", command]
}
