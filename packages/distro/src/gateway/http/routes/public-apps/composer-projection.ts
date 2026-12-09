import {
  type AppComposerEntryAction,
  type AppComposerQueryResult,
  type ComposerEntryAction,
  type ComposerQueryResult,
} from "@outer/gate"

const HOST_PATH_PATTERN =
  /(^|[\s('"=])(?:~\/|\/(?!\/)|[A-Za-z]:[\\/]|file:\/\/)/i

function containsHostPath(value: string): boolean {
  return HOST_PATH_PATTERN.test(value)
}

function safeText(value: string, fallback: string): string {
  return containsHostPath(value) ? fallback : value
}

function unsupportedAction(actionType: string): AppComposerEntryAction {
  return {
    type: "unsupported",
    actionType: actionType.trim() || "unknown",
    reason: "paired_client_unsupported",
  }
}

function pairedAction(action: ComposerEntryAction): AppComposerEntryAction {
  switch (action.type) {
    case "insert_file":
    case "insert_mention":
      return unsupportedAction(action.type)
    case "insert_resource":
      return [action.clientName, action.uri, action.display].some(
        containsHostPath,
      ) || /^file:/i.test(action.uri)
        ? unsupportedAction(action.type)
        : action
    case "insert_text":
      return containsHostPath(action.content)
        ? unsupportedAction(action.type)
        : action
    case "invoke_command":
      return containsHostPath(action.commandName)
        ? unsupportedAction(action.type)
        : action
  }

  return unsupportedAction("unknown")
}

export function pairedComposerProjection(
  result: ComposerQueryResult,
): AppComposerQueryResult {
  return {
    spaceSlug: result.spaceSlug,
    query: result.query,
    sections: result.sections.map((section) => ({
      sectionId: section.sectionId,
      label: safeText(section.label, "Composer"),
      order: section.order,
      entries: section.entries.map((entry) => ({
        sourceId: safeText(entry.sourceId, "redacted-source"),
        entryId: safeText(entry.entryId, "redacted-entry"),
        label: safeText(entry.label, "Unavailable item"),
        ...(entry.detail && !containsHostPath(entry.detail)
          ? { detail: entry.detail }
          : {}),
        aliases: entry.aliases.filter((alias) => !containsHostPath(alias)),
        action: pairedAction(entry.action),
      })),
      failures: section.failures.map((failure) => ({
        sourceId: safeText(failure.sourceId, "redacted-source"),
        label: safeText(failure.label, "Composer source"),
        code: safeText(failure.code, "source_query_failed"),
        message: "Composer source is temporarily unavailable." as const,
        retryable: failure.retryable,
      })),
    })),
  }
}
