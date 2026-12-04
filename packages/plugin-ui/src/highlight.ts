type OuterPluginUiRuntime = {
  pluginUi?: {
    highlightCodeToHtml?: (code: string, lang: string) => Promise<string>
  }
}

function runtime(): OuterPluginUiRuntime | undefined {
  // SAFETY: This is the single browser-host boundary for the optional Outer-owned runtime injected on globalThis.
  return (
    globalThis as typeof globalThis & {
      __OUTER_PLUGIN_UI_RUNTIME__?: OuterPluginUiRuntime
    }
  ).__OUTER_PLUGIN_UI_RUNTIME__
}

export async function highlightCodeToHtml(
  code: string,
  lang: string,
): Promise<string> {
  const highlight = runtime()?.pluginUi?.highlightCodeToHtml
  if (!highlight) {
    throw new Error("Outer plugin UI highlight runtime is unavailable.")
  }
  return highlight(code, lang)
}
