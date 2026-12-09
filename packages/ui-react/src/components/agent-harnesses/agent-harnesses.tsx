import { styles as p0 } from "#internal/presentation/primitives.stylex"
import * as stylex from "@stylexjs/stylex"
import { type ReactNode, useId, useState } from "react"
import { Button } from "#components/button/button"
import {
  FormDialog,
  FormDialogField,
  FormDialogSelect,
} from "#components/form-dialog/form-dialog"
import { styles as fd } from "#components/form-dialog/form-dialog.stylex"
import { Icon } from "#components/icon/icon"
import { IconButton } from "#components/icon-button/icon-button"
import { PluginMark } from "#components/plugin-mark/plugin-mark"
import { RunningIcon } from "#icons/running/running"
import { SearchField } from "#components/search-field/search-field"
import { ToggleSwitch } from "#components/toggle-list/toggle-list"
import { styles as s } from "#components/agent-harnesses/agent-harnesses.stylex"

export type AgentHarnessEntry = {
  readonly id: string
  readonly name: string
  readonly monogram: string
  readonly image?: string
  readonly version?: string
  readonly status: string
}

export function AgentHarnessPanes({
  harnesses,
  selectedId,
  footer,
  children,
  onSelect,
  onRemove,
  removingId,
}: {
  readonly harnesses: ReadonlyArray<AgentHarnessEntry>
  readonly selectedId: string | undefined
  readonly footer?: ReactNode
  readonly children: ReactNode
  readonly onSelect: (id: string) => void
  readonly onRemove?: (id: string) => void
  readonly removingId?: string | undefined
}) {
  const [hovered, setHovered] = useState<string>()
  return (
    <div {...stylex.props(s.panes)}>
      <div {...stylex.props(s.list)} role="tablist" aria-label="Harnesses">
        {harnesses.map((harness) => (
          <div
            key={harness.id}
            {...stylex.props(s.harnessRow)}
            onPointerEnter={() => setHovered(harness.id)}
            onPointerLeave={() => setHovered(undefined)}
            onFocus={() => setHovered(harness.id)}
            onBlur={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget))
                setHovered(undefined)
            }}
          >
            <button
              type="button"
              role="tab"
              aria-selected={harness.id === selectedId}
              {...stylex.props(
                s.harness,
                harness.id === selectedId && s.selected,
                onRemove !== undefined && s.removable,
              )}
              onClick={() => onSelect(harness.id)}
            >
              <PluginMark
                size={24}
                image={harness.image}
                monogram={harness.monogram}
              />
              <span {...stylex.props(s.harnessCopy)}>
                <span {...stylex.props(s.harnessTitle)}>
                  <span {...stylex.props(s.harnessName)}>{harness.name}</span>
                  {harness.version === undefined ? null : (
                    <span {...stylex.props(s.version)}>{harness.version}</span>
                  )}
                </span>
                <span {...stylex.props(s.status)}>{harness.status}</span>
              </span>
            </button>
            {removingId === harness.id ? (
              <span
                {...stylex.props(s.remove, s.removing)}
                role="status"
                aria-label={`Removing ${harness.name}`}
              >
                <RunningIcon size={14} tone="muted" />
              </span>
            ) : onRemove !== undefined &&
              removingId === undefined &&
              hovered === harness.id ? (
              <span {...stylex.props(s.remove)}>
                <IconButton
                  icon="trash"
                  label={`Remove ${harness.name} from this agent`}
                  size="compact"
                  native
                  onPress={() => onRemove(harness.id)}
                />
              </span>
            ) : null}
          </div>
        ))}
        {footer === undefined ? null : (
          <div {...stylex.props(s.listFooter)}>{footer}</div>
        )}
      </div>
      <div {...stylex.props(s.detail)} role="tabpanel">
        {children}
      </div>
    </div>
  )
}

export type AgentModelEntry = {
  readonly key: string
  readonly name: string
  readonly id: string
  readonly capabilities?: string
  readonly connectable?: boolean
  readonly connectLabel?: string
  readonly enabled: boolean
}

const MODEL_PAGE = 100

export function AgentModelList({
  models,
  pending,
  emptyMessage,
  onToggle,
  onToggleAll,
  onConnect,
}: {
  readonly models: ReadonlyArray<AgentModelEntry>
  readonly pending: boolean
  readonly emptyMessage: string
  readonly onConnect?: (key: string) => void
  readonly onToggle: (key: string, enabled: boolean) => void
  readonly onToggleAll: (enabled: boolean) => void
}) {
  const [query, setQuery] = useState("")
  const [limit, setLimit] = useState(MODEL_PAGE)
  const needle = query.trim().toLocaleLowerCase()
  const matching = models.filter(
    (model) =>
      needle === "" ||
      model.name.toLocaleLowerCase().includes(needle) ||
      model.id.toLocaleLowerCase().includes(needle),
  )
  const shown = matching.slice(0, limit)
  const allOn = models.length > 0 && models.every((model) => model.enabled)
  return (
    <div {...stylex.props(s.models)}>
      <div {...stylex.props(s.modelsBar)}>
        <div {...stylex.props(s.filter)}>
          <SearchField
            label="Filter models"
            value={query}
            presentation="glass"
            onValueChange={(value) => {
              setQuery(value)
              setLimit(MODEL_PAGE)
            }}
          />
        </div>
        <div {...stylex.props(s.modelsBarEnd)}>
          <Button
            variant="ghost"
            size="settings"
            disabled={pending || models.length === 0}
            onPress={() => onToggleAll(!allOn)}
          >
            {allOn ? "Disable all" : "Enable all"}
          </Button>
          <span {...stylex.props(s.count)}>
            {`${models.length} ${models.length === 1 ? "model" : "models"}`}
          </span>
        </div>
      </div>
      <div {...stylex.props(s.modelRows)}>
        {shown.length === 0 ? (
          <div {...stylex.props(s.emptyModels)}>
            {models.length === 0 ? emptyMessage : "No models match."}
          </div>
        ) : (
          shown.map((model) => (
            <div key={model.key} {...stylex.props(s.model)}>
              <span {...stylex.props(s.modelNames)}>
                <span {...stylex.props(s.modelName)}>{model.name}</span>
                <span {...stylex.props(s.modelId)}>{model.id}</span>
              </span>
              <span {...stylex.props(s.capabilities)}>
                {model.capabilities ?? ""}
                {model.connectable === true && onConnect !== undefined ? (
                  <Button
                    variant="native"
                    size="settings"
                    disabled={pending}
                    onPress={() => onConnect(model.key)}
                  >
                    {model.connectLabel ?? "Connect"}
                  </Button>
                ) : null}
              </span>
              <ToggleSwitch
                label={`${model.enabled ? "Turn off" : "Turn on"} ${model.name}`}
                checked={model.enabled}
                disabled={pending}
                onChange={(enabled) => onToggle(model.key, enabled)}
              />
            </div>
          ))
        )}
        {matching.length > shown.length ? (
          <div {...stylex.props(s.more)}>
            <Button
              variant="ghost"
              size="settings"
              onPress={() => setLimit((previous) => previous + MODEL_PAGE)}
            >
              {`Show ${Math.min(MODEL_PAGE, matching.length - shown.length)} more`}
            </Button>
          </div>
        ) : null}
      </div>
    </div>
  )
}

export type HarnessTile = {
  readonly id: string
  readonly name: string
  readonly monogram: string
  readonly image?: string
  readonly detail?: string
}

export function HarnessTiles({
  label,
  tiles,
  selectedIds,
  onToggle,
}: {
  readonly label: string
  readonly tiles: ReadonlyArray<HarnessTile>
  readonly selectedIds: ReadonlyArray<string>
  readonly onToggle: (id: string) => void
}) {
  return (
    <div {...stylex.props(s.tiles)} role="group" aria-label={label}>
      {tiles.map((tile) => (
        <button
          key={tile.id}
          type="button"
          role="checkbox"
          aria-checked={selectedIds.includes(tile.id)}
          {...stylex.props(
            s.tile,
            selectedIds.includes(tile.id) && s.tileSelected,
          )}
          onClick={() => onToggle(tile.id)}
        >
          <PluginMark size={24} image={tile.image} monogram={tile.monogram} />
          <span {...stylex.props(s.tileCopy)}>
            <span {...stylex.props(s.harnessName)}>{tile.name}</span>
            {tile.detail === undefined ? null : (
              <span {...stylex.props(s.version)}>{tile.detail}</span>
            )}
          </span>
          {selectedIds.includes(tile.id) ? (
            <Icon name="check" size={14} tone="inherit" />
          ) : null}
        </button>
      ))}
    </div>
  )
}

export type HarnessSetupSignIn = {
  readonly id: string
  readonly label: string
  readonly description: string
  readonly value: string
  readonly choices: ReadonlyArray<{
    readonly value: string
    readonly label: string
  }>
}

export function HarnessSetupDialog({
  title,
  description,
  name,
  tiles,
  selectedIds,
  step,
  signIns,
  submitLabel,
  pending,
  onToggle,
  onSignInChange,
  onBrowse,
  onBack,
  onClose,
  onSubmit,
}: {
  readonly title: string
  readonly description: string
  readonly name?: {
    readonly value: string
    readonly onChange: (value: string) => void
  }
  readonly tiles: ReadonlyArray<HarnessTile>
  readonly selectedIds: ReadonlyArray<string>
  readonly step: "harness" | "sign-in"
  readonly signIns: ReadonlyArray<HarnessSetupSignIn>
  readonly submitLabel: string
  readonly pending: boolean
  readonly onToggle: (id: string) => void
  readonly onSignInChange: (id: string, value: string) => void
  readonly onBrowse: () => void
  readonly onBack: () => void
  readonly onClose: () => void
  readonly onSubmit: () => void
}) {
  const id = useId()
  const selected = tiles.filter((tile) => selectedIds.includes(tile.id))
  const named = name === undefined || name.value.trim().length > 0
  return (
    <FormDialog
      title={title}
      description={description}
      busy={pending}
      pending={pending}
      pendingLabel="Saving"
      ready={named && selected.length > 0}
      submitLabel={submitLabel}
      secondaryAction={
        step === "sign-in" ? (
          <Button size="card" disabled={pending} onPress={onBack}>
            Back
          </Button>
        ) : undefined
      }
      onClose={onClose}
      onSubmit={onSubmit}
    >
      {step === "harness" ? (
        <>
          {name === undefined ? null : (
            <FormDialogField label="Name" htmlFor={`${id}-name`}>
              <input
                id={`${id}-name`}
                {...stylex.props(fd.input, p0.glassField)}
                value={name.value}
                placeholder="Personal"
                required
                onChange={(event) => name.onChange(event.target.value)}
              />
            </FormDialogField>
          )}
          <FormDialogField label="Harness">
            {tiles.length === 0 ? (
              <span {...stylex.props(fd.hint)}>
                Every installed harness is already in this agent.
              </span>
            ) : (
              <HarnessTiles
                label="Harness"
                tiles={tiles}
                selectedIds={selectedIds}
                onToggle={onToggle}
              />
            )}
            <span {...stylex.props(s.more)}>
              <Button variant="ghost" onPress={onBrowse}>
                Get another harness from Plugins
              </Button>
            </span>
          </FormDialogField>
        </>
      ) : (
        <>
          {selected.map((tile) => {
            const signIn = signIns.find((candidate) => candidate.id === tile.id)
            return (
              <div key={tile.id} {...stylex.props(s.setupHarness)}>
                <div {...stylex.props(s.tile, s.tileSelected, s.tileStatic)}>
                  <PluginMark
                    size={24}
                    image={tile.image}
                    monogram={tile.monogram}
                  />
                  <span {...stylex.props(s.tileCopy)}>
                    <span {...stylex.props(s.harnessName)}>{tile.name}</span>
                    <span {...stylex.props(s.version)}>
                      {signIn === undefined
                        ? "Needs no sign-in"
                        : (tile.detail ?? "")}
                    </span>
                  </span>
                </div>
                {signIn === undefined ? null : (
                  <FormDialogField
                    label={signIn.label}
                    description={signIn.description}
                  >
                    <FormDialogSelect
                      label={`${tile.name}: ${signIn.label}`}
                      value={signIn.value}
                      choices={signIn.choices}
                      disabled={pending}
                      onValueChange={(value) =>
                        onSignInChange(signIn.id, value)
                      }
                    />
                  </FormDialogField>
                )}
              </div>
            )
          })}
        </>
      )}
    </FormDialog>
  )
}
