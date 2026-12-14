import { useState } from "react"
import { useAction } from "@outer/constellation/react-dom"
import {
  Button,
  ChoiceInput,
  SettingsGroup,
  SettingsPage,
  SettingsRow,
  TextInput,
} from "@outer/ui-react"
import {
  APP_SETTINGS_SECTION_COPY,
  validCollectorEndpoint,
  type AppSettingsGeneralPatch,
  type AppSettingsRecord,
} from "#internal/app-settings-contract"
import { AppSettingsGeneralUpdateAction } from "#internal/app-settings"

export const DeveloperSettingsPage = ({
  settings,
  field,
}: {
  readonly settings: AppSettingsRecord["developer"]
  readonly field: string | undefined
}) => {
  const update = useAction(AppSettingsGeneralUpdateAction)
  const copy = APP_SETTINGS_SECTION_COPY.developer
  return (
    <SettingsPage title={copy.title} description={copy.description}>
      {update.state.latest._tag === "expected-failure" ? (
        <p role="alert">
          Couldn’t apply developer settings. Check the collector details and try
          again.
        </p>
      ) : null}
      {settings ? (
        <DeveloperSettings
          key={settings.revision}
          settings={settings}
          busy={
            update.state.active.length > 0 || update.state.queued.length > 0
          }
          field={field}
          patch={(value) => update.execute({ version: 1, patch: value })}
        />
      ) : (
        <SettingsGroup label="Diagnostics" variant="page">
          <SettingsRow
            variant="page"
            title="Developer mode"
            description="Open Settings → Developer in the Outer desktop app to configure trace export."
            control={{ kind: "value", value: "Desktop app only" }}
          />
        </SettingsGroup>
      )}
    </SettingsPage>
  )
}

const DeveloperSettings = ({
  settings,
  busy,
  field,
  patch,
}: {
  readonly settings: NonNullable<AppSettingsRecord["developer"]>
  readonly busy: boolean
  readonly field: string | undefined
  readonly patch: (value: AppSettingsGeneralPatch) => void
}) => {
  const [enabled, setEnabled] = useState(settings.enabled)
  const [exportTraces, setExportTraces] = useState(settings.exportTraces)
  const [traceScope, setTraceScope] = useState(settings.traceScope ?? "agents")
  const [endpoint, setEndpoint] = useState(settings.endpoint)
  const [protocol, setProtocol] = useState(settings.protocol)
  const [token, setToken] = useState("")
  const [removeToken, setRemoveToken] = useState(false)
  const workspace = settings.host === "workspace"
  const managed = settings.host === "environment"
  const address = endpoint.trim()
  const destinationChanged = settings.endpoint !== address
  const clear = removeToken || destinationChanged
  const dirty =
    enabled !== settings.enabled ||
    exportTraces !== settings.exportTraces ||
    traceScope !== (settings.traceScope ?? "agents") ||
    destinationChanged ||
    protocol !== settings.protocol ||
    token !== "" ||
    removeToken
  const restarts = settings.exportTraces || exportTraces
  const invalidAddress =
    (address !== "" || exportTraces) && !validCollectorEndpoint(address)
  const invalidToken = token !== "" && !/^[!-~]+$/u.test(token)
  const save = () =>
    patch({
      developer: {
        revision: settings.revision,
        enabled,
        exportTraces,
        traceScope,
        endpoint: address,
        protocol,
        bearerToken: token || (clear ? null : undefined),
      },
    })
  return (
    <>
      <SettingsGroup label="Diagnostics" variant="page">
        <SettingsRow
          variant="page"
          title="Developer mode"
          highlighted={field === "developer-mode"}
          description={
            managed
              ? "The launch environment controls tracing on this computer."
              : "Enable OpenTelemetry settings for the local Gateway."
          }
          control={{
            kind: "switch",
            checked: enabled,
            disabled: busy || managed,
            onChange: (value) => {
              setEnabled(value)
              if (!value) {
                setExportTraces(false)
                setEndpoint(settings.endpoint)
                setToken("")
                setProtocol(settings.protocol)
                setTraceScope(settings.traceScope ?? "agents")
                setRemoveToken(false)
              }
            },
          }}
        />
      </SettingsGroup>
      {enabled && !managed ? (
        <SettingsGroup
          label="OpenTelemetry"
          variant="page"
          note={
            workspace
              ? "Restart bun run dev:desktop to apply changes. Configure authentication in the launch environment."
              : undefined
          }
        >
          <SettingsRow
            variant="page"
            title="Export traces"
            highlighted={field === "trace-export"}
            description={
              traceScope === "all"
                ? "Include HTTP, database and other Gateway activity. Traces can contain private application data."
                : "Send agent turns, model usage and tool calls to a trusted OpenTelemetry collector."
            }
            control={{
              kind: "switch",
              checked: exportTraces,
              disabled: busy,
              onChange: setExportTraces,
            }}
          />
          {exportTraces || settings.endpoint !== "" ? (
            <>
              <ChoiceInput
                presentation="settings-page"
                label="Trace scope"
                value={traceScope}
                choices={[
                  { value: "agents", label: "Agent traces only" },
                  { value: "all", label: "All Gateway traces" },
                ]}
                onValueChange={(choice) => {
                  if (choice === "agents" || choice === "all")
                    setTraceScope(choice)
                }}
                disabled={busy}
              />
              <TextInput
                presentation="settings-page"
                label="Collector URL"
                description={
                  invalidAddress && address !== ""
                    ? "Use HTTPS or local HTTP. Omit credentials, query parameters and fragments."
                    : "Enter the full OTLP traces URL, including its path."
                }
                value={endpoint}
                placeholder="http://127.0.0.1:4318/v1/traces"
                maxLength={2048}
                onValueChange={(value) => {
                  setEndpoint(value)
                  setToken("")
                }}
                disabled={busy}
              />
              <ChoiceInput
                presentation="settings-page"
                label="Protocol"
                value={protocol}
                choices={[
                  { value: "http/protobuf", label: "HTTP / Protobuf" },
                  { value: "http/json", label: "HTTP / JSON" },
                ]}
                onValueChange={(choice) => {
                  if (choice === "http/json" || choice === "http/protobuf")
                    setProtocol(choice)
                }}
                disabled={busy}
              />
              {!workspace ? (
                <TextInput
                  presentation="settings-page"
                  label="Bearer token"
                  secret
                  value={token}
                  placeholder={
                    settings.hasToken && !clear
                      ? "Saved on this computer"
                      : "Optional"
                  }
                  description={
                    invalidToken
                      ? "Enter the token alone, without spaces."
                      : settings.hasToken && clear && !token
                        ? "Saving will remove the previous token."
                        : "Enter only the token, without the Bearer prefix."
                  }
                  maxLength={8192}
                  disabled={busy}
                  onValueChange={setToken}
                  trailingControl={
                    settings.hasToken && !destinationChanged && !token ? (
                      <Button
                        variant="native"
                        size="settings"
                        disabled={busy}
                        onPress={() => setRemoveToken(!removeToken)}
                      >
                        {removeToken ? "Undo" : "Remove"}
                      </Button>
                    ) : undefined
                  }
                />
              ) : null}
            </>
          ) : null}
        </SettingsGroup>
      ) : null}
      {dirty ? (
        <SettingsGroup label="Unsaved changes" variant="page">
          <SettingsRow
            variant="page"
            title={
              restarts && !workspace ? "Restart required" : "Apply changes"
            }
            description={
              workspace
                ? "Changes take effect at the next workspace Gateway start."
                : restarts
                  ? "Restarting the local Gateway can interrupt running Tasks."
                  : "Save this preference on this computer."
            }
            control={{
              kind: "custom",
              node: (
                <>
                  <Button
                    variant="native"
                    size="settings"
                    disabled={busy}
                    onPress={() => {
                      setEnabled(settings.enabled)
                      setExportTraces(settings.exportTraces)
                      setEndpoint(settings.endpoint)
                      setProtocol(settings.protocol)
                      setTraceScope(settings.traceScope ?? "agents")
                      setToken("")
                      setRemoveToken(false)
                    }}
                  >
                    Cancel
                  </Button>
                  <Button
                    variant="native"
                    size="settings"
                    loading={busy}
                    disabled={
                      busy ||
                      invalidAddress ||
                      invalidToken ||
                      (token !== "" && !address)
                    }
                    onPress={save}
                  >
                    {restarts && !workspace
                      ? "Save and restart Gateway"
                      : "Save"}
                  </Button>
                </>
              ),
            }}
          />
        </SettingsGroup>
      ) : null}
    </>
  )
}
