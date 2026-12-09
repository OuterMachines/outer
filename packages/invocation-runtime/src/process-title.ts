const DEFAULT_RUNNER_PROCESS_TITLE = "Outer Processor Runner"

export function applyRunnerProcessTitle(
  env: NodeJS.ProcessEnv = process.env,
): string {
  const configuredTitle = env.OUTER_PROCESS_NAME?.trim()
  const nextTitle =
    configuredTitle && configuredTitle.length > 0
      ? configuredTitle
      : DEFAULT_RUNNER_PROCESS_TITLE

  process.title = nextTitle
  return nextTitle
}
