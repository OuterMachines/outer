import { useState, type ReactNode } from "react"
import { Button } from "#components/button/button"
import { Icon } from "#components/icon/icon"
import { Markdown } from "#components/markdown/markdown"
import { NavigationRow } from "#components/navigation-row/navigation-row"
import { SettingsDialog } from "#components/settings-dialog/settings-dialog"
import { SettingsGroup } from "#components/settings-group/settings-group"
import { SettingsPage } from "#components/settings-page/settings-page"
import { Sidebar } from "#components/sidebar/sidebar"
import { StatusBadge } from "#components/status-badge/status-badge"
import { Text } from "#components/text/text"
import type { UiSignal } from "#internal/presentation/types"

const taskSignal = (status: string): UiSignal =>
  status === "finished" || status === "up_to_date"
    ? "complete"
    : status === "failed"
      ? "error"
      : status === "running" || status === "finishing"
        ? "running"
        : "attention"

export function TaskActivitySheet({
  title,
  detail,
  summary,
  status,
  statusLabel,
  time,
  steps,
  sectionLabel,
  onClose,
  onBack,
  onOpenTask,
  children,
}: {
  readonly title: string
  readonly detail: string
  readonly summary?: string
  readonly status: string
  readonly statusLabel: string
  readonly time?: string
  readonly sectionLabel: string
  readonly steps: ReadonlyArray<{
    readonly id: string
    readonly taskId?: string
    readonly title: string
    readonly detail?: string
    readonly time?: string
    readonly status: string
  }>
  readonly onClose: () => void
  readonly onBack?: () => void
  readonly onOpenTask: (id: string) => void
  readonly children?: ReactNode
}) {
  const [selectedStepId, setSelectedStepId] = useState<string>()
  const selectedStep = steps.find((step) => step.id === selectedStepId)
  return (
    <SettingsDialog
      label="Task details"
      onClose={onClose}
      sidebar={
        <Sidebar
          label="Task activity"
          width={280}
          headerPresentation="title"
          header={
            <Text size="label" tone="subtle">
              {sectionLabel} activity
            </Text>
          }
        >
          <NavigationRow
            label="Summary"
            icon="root-list"
            selected={!selectedStep}
            onPress={() => setSelectedStepId(undefined)}
          />
          {steps.map((step) => (
            <NavigationRow
              key={step.id}
              label={step.title}
              description={step.time}
              icon={
                step.status === "finished"
                  ? "check"
                  : step.status === "failed"
                    ? "alert"
                    : step.status === "running" || step.status === "finishing"
                      ? "running"
                      : "clock"
              }
              selected={selectedStep?.id === step.id}
              onPress={() => setSelectedStepId(step.id)}
            />
          ))}
        </Sidebar>
      }
    >
      <SettingsPage
        title={selectedStep?.title ?? title}
        description={selectedStep?.time ?? time ?? ""}
        action={
          <StatusBadge
            signal={taskSignal(selectedStep?.status ?? status)}
            label={
              selectedStep
                ? selectedStep.status === "finished"
                  ? "Complete"
                  : selectedStep.status === "running"
                    ? "Running"
                    : selectedStep.status === "failed"
                      ? "Failed"
                      : selectedStep.status === "waiting"
                        ? "Waiting"
                        : selectedStep.status === "finishing"
                          ? "Finishing"
                          : selectedStep.status === "done"
                            ? "Done"
                            : selectedStep.status === "watching"
                              ? "Watching"
                              : selectedStep.status === "canceled"
                                ? "Canceled"
                                : selectedStep.status === "stopped"
                                  ? "Stopped"
                                  : "Up to date"
                : statusLabel
            }
          />
        }
        back={
          onBack ? (
            <Button variant="ghost" onPress={onBack}>
              <Icon name="back" size={14} /> Back to task
            </Button>
          ) : undefined
        }
      >
        <SettingsGroup
          label={selectedStep ? "Activity" : "Summary"}
          variant="page"
          plain
        >
          <Markdown
            source={
              selectedStep
                ? (selectedStep.detail ?? selectedStep.title)
                : (summary ?? detail)
            }
          />
        </SettingsGroup>
        {selectedStep?.taskId ? (
          <Button
            variant="native"
            onPress={() => {
              if (selectedStep.taskId) onOpenTask(selectedStep.taskId)
            }}
          >
            Open task details <Icon name="chevron" size={16} />
          </Button>
        ) : null}
        {!selectedStep ? children : null}
      </SettingsPage>
    </SettingsDialog>
  )
}
