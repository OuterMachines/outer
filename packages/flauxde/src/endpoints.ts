export const CONTROL_PATH = "/_flauxde"

const FLAUXDE_API_KEY = "flauxde"

export const harnessEnvironment = (baseUrl: string) => ({
  ANTHROPIC_BASE_URL: baseUrl,
  ANTHROPIC_API_KEY: FLAUXDE_API_KEY,
  OPENAI_BASE_URL: `${baseUrl}/v1`,
  OPENAI_API_KEY: FLAUXDE_API_KEY,
  FLAUXDE_URL: baseUrl,
})
