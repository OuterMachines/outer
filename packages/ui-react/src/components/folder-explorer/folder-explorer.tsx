import { styles as s0 } from "#components/folder-explorer/folder-explorer.stylex"
import * as stylex from "@stylexjs/stylex"
import { type DragEvent, type ReactNode, useState } from "react"
import { Button } from "#components/button/button"
import { DeleteConfirmation } from "#components/delete-confirmation/delete-confirmation"
import { EmptyState } from "#components/empty-state/empty-state"
import { Icon } from "#components/icon/icon"
import {
  PopupMenu,
  type PopupMenuItem,
} from "#components/popup-menu/popup-menu"
import {
  SettingsPanelSearch,
  type SettingsPanelSearchAction,
} from "#components/settings-panel/settings-panel"
import { type UiIconName } from "#icons/types"

const INTERNAL_DRAG_TYPE = "application/x-outer-folder-explorer-entry"

export type FolderExplorerTileTone =
  | "default"
  | "positive"
  | "attention"
  | "info"

export interface FolderExplorerBreadcrumb {
  readonly id: string
  readonly label: string
  readonly canDrop?: boolean
}

export interface FolderExplorerEntry {
  readonly id: string
  readonly name: string
  readonly kind: "folder" | "file"
  readonly icon: UiIconName
  readonly tileTone?: FolderExplorerTileTone
  readonly badge?: string | undefined
  readonly detail?: string | undefined
  readonly kindLabel?: string | undefined
  readonly sizeLabel?: string | undefined
  readonly modifiedLabel?: string | undefined
  readonly canDropInto?: boolean
  readonly draggable?: boolean
  readonly menu: ReadonlyArray<PopupMenuItem>
  readonly confirmation?: {
    readonly message: string
    readonly detail: string
    readonly confirmLabel: string
    readonly onConfirm: () => void
    readonly onCancel: () => void
  }
}

export type FolderExplorerSortField = "name" | "modified" | "size"

const carriesExternalFiles = (event: DragEvent) =>
  Array.from(event.dataTransfer.types).includes("Files")

const carriesInternalEntry = (event: DragEvent) =>
  Array.from(event.dataTransfer.types).includes(INTERNAL_DRAG_TYPE)

const tileToneStyle = (tone: FolderExplorerTileTone | undefined) => {
  switch (tone) {
    case "positive":
      return s0.tilePositive
    case "attention":
      return s0.tileAttention
    case "info":
      return s0.tileInfo
    default:
      return undefined
  }
}

export function FolderExplorer({
  variant = "compact",
  breadcrumbs,
  onNavigateBreadcrumb,
  entries,
  query,
  onQueryChange,
  searchLabel = "Filter files and folders",
  searchAction,
  showSearch = true,
  headerActions,
  readOnlyNote,
  statusNotice,
  dropLabel,
  dropHint,
  empty,
  creatingFolder,
  renaming,
  sort,
  onOpenEntry,
  onDropExternalFiles,
  onMoveEntry,
}: {
  readonly variant?: "compact" | "full"
  readonly breadcrumbs: ReadonlyArray<FolderExplorerBreadcrumb>
  readonly onNavigateBreadcrumb: (index: number) => void
  readonly entries: ReadonlyArray<FolderExplorerEntry>
  readonly query: string
  readonly onQueryChange: (value: string) => void
  readonly searchLabel?: string
  readonly searchAction?: SettingsPanelSearchAction
  readonly showSearch?: boolean
  readonly headerActions?: ReactNode
  readonly readOnlyNote?: string | undefined
  readonly statusNotice?: string | undefined
  readonly dropLabel?: string | undefined
  readonly dropHint?: string | undefined
  readonly empty?: {
    readonly icon?: UiIconName
    readonly title: string
    readonly description: string
  }
  readonly creatingFolder?: {
    readonly value: string
    readonly error?: string | undefined
    readonly onChange: (value: string) => void
    readonly onSubmit: () => void
    readonly onCancel: () => void
  }
  readonly renaming?: {
    readonly id: string
    readonly value: string
    readonly error?: string | undefined
    readonly onChange: (value: string) => void
    readonly onSubmit: () => void
    readonly onCancel: () => void
  }
  readonly sort?: {
    readonly field: FolderExplorerSortField
    readonly direction: "asc" | "desc"
    readonly onChange: (field: FolderExplorerSortField) => void
  }
  readonly onOpenEntry: (
    entry: FolderExplorerEntry,
    element?: HTMLElement,
  ) => void
  readonly onDropExternalFiles?: (
    transfer: DataTransfer,
    targetEntryId?: string,
  ) => void
  readonly onMoveEntry?: (
    sourceEntryId: string,
    target:
      | { readonly kind: "entry"; readonly entryId: string }
      | { readonly kind: "breadcrumb"; readonly index: number },
  ) => void
}) {
  const [droppingRoot, setDroppingRoot] = useState(false)
  const [dropTargetRowId, setDropTargetRowId] = useState<string>()
  const [dropTargetCrumbIndex, setDropTargetCrumbIndex] = useState<number>()
  const [draggingId, setDraggingId] = useState<string>()

  const canGoBack = breadcrumbs.length > 1
  const canAcceptRootDrop = onDropExternalFiles !== undefined

  const clearDragStates = () => {
    setDroppingRoot(false)
    setDropTargetRowId(undefined)
    setDropTargetCrumbIndex(undefined)
    setDraggingId(undefined)
  }

  const handleRootDragOver = (event: DragEvent) => {
    if (!canAcceptRootDrop || !carriesExternalFiles(event)) return
    event.preventDefault()
    event.dataTransfer.dropEffect = "copy"
    if (!droppingRoot) setDroppingRoot(true)
  }

  const handleRootDragLeave = (event: DragEvent) => {
    const next = event.relatedTarget
    if (next instanceof Node && event.currentTarget.contains(next)) return
    setDroppingRoot(false)
    setDropTargetRowId(undefined)
    setDropTargetCrumbIndex(undefined)
  }

  const handleRootDrop = (event: DragEvent) => {
    if (!canAcceptRootDrop || !carriesExternalFiles(event)) {
      clearDragStates()
      return
    }
    event.preventDefault()
    clearDragStates()
    onDropExternalFiles(event.dataTransfer)
  }

  const renderInlineEditor = (editor: {
    readonly icon: UiIconName
    readonly placeholder: string
    readonly submitLabel: string
    readonly value: string
    readonly error?: string | undefined
    readonly onChange: (value: string) => void
    readonly onSubmit: () => void
    readonly onCancel: () => void
  }) => (
    <form
      {...stylex.props(s0.inlineEditorRow)}
      onSubmit={(event) => {
        event.preventDefault()
        editor.onSubmit()
      }}
    >
      <div {...stylex.props(s0.inlineEditorMain)}>
        <span {...stylex.props(s0.tile)} aria-hidden="true">
          <Icon name={editor.icon} size={14} tone="inherit" />
        </span>
        <input
          {...stylex.props(s0.inlineInput)}
          type="text"
          autoFocus
          aria-label={editor.placeholder}
          placeholder={editor.placeholder}
          value={editor.value}
          onChange={(event) => editor.onChange(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault()
              editor.onCancel()
            }
          }}
        />
        <Button type="submit" size="card" variant="native">
          {editor.submitLabel}
        </Button>
        <Button
          type="button"
          size="card"
          variant="ghost"
          onPress={editor.onCancel}
        >
          Cancel
        </Button>
      </div>
      {editor.error === undefined ? null : (
        <p {...stylex.props(s0.inlineError)} role="alert">
          {editor.error}
        </p>
      )}
    </form>
  )

  const renderRow = (entry: FolderExplorerEntry) => {
    const confirming = entry.confirmation !== undefined
    const isRenaming = renaming !== undefined && renaming.id === entry.id
    const isDropTarget = dropTargetRowId === entry.id
    const isDragging = draggingId === entry.id

    if (isRenaming) {
      return (
        <div key={entry.id}>
          {renderInlineEditor({
            icon: entry.icon,
            placeholder: "New name",
            submitLabel: "Save",
            value: renaming.value,
            error: renaming.error,
            onChange: renaming.onChange,
            onSubmit: renaming.onSubmit,
            onCancel: renaming.onCancel,
          })}
        </div>
      )
    }

    const rowDragProps = {
      draggable:
        entry.draggable === true && !confirming && onMoveEntry !== undefined,
      onDragStart: (event: DragEvent) => {
        if (entry.draggable !== true || onMoveEntry === undefined) return
        event.dataTransfer.setData(INTERNAL_DRAG_TYPE, entry.id)
        event.dataTransfer.effectAllowed = "move"
        setDraggingId(entry.id)
      },
      onDragEnd: () => {
        clearDragStates()
      },
      onDragOver: (event: DragEvent) => {
        if (entry.canDropInto !== true || confirming) return
        const external =
          onDropExternalFiles !== undefined && carriesExternalFiles(event)
        const internal =
          onMoveEntry !== undefined &&
          carriesInternalEntry(event) &&
          draggingId !== entry.id
        if (!external && !internal) return
        event.preventDefault()
        event.stopPropagation()
        event.dataTransfer.dropEffect = external ? "copy" : "move"
        if (dropTargetRowId !== entry.id) setDropTargetRowId(entry.id)
        if (droppingRoot) setDroppingRoot(false)
      },
      onDragLeave: (event: DragEvent) => {
        const next = event.relatedTarget
        if (next instanceof Node && event.currentTarget.contains(next)) return
        if (dropTargetRowId === entry.id) setDropTargetRowId(undefined)
      },
      onDrop: (event: DragEvent) => {
        if (entry.canDropInto !== true || confirming) return
        const external =
          onDropExternalFiles !== undefined && carriesExternalFiles(event)
        const internalSource =
          onMoveEntry !== undefined
            ? event.dataTransfer.getData(INTERNAL_DRAG_TYPE)
            : ""
        if (external) {
          event.preventDefault()
          event.stopPropagation()
          clearDragStates()
          onDropExternalFiles(event.dataTransfer, entry.id)
          return
        }
        if (internalSource !== "" && internalSource !== entry.id) {
          event.preventDefault()
          event.stopPropagation()
          clearDragStates()
          onMoveEntry?.(internalSource, { kind: "entry", entryId: entry.id })
        }
      },
    }

    const nameBlock = (
      <span {...stylex.props(s0.nameCell)}>
        <span
          {...stylex.props(s0.tile, tileToneStyle(entry.tileTone))}
          aria-hidden="true"
        >
          <Icon name={entry.icon} size={14} tone="inherit" />
        </span>
        <span {...stylex.props(s0.nameStack)}>
          <span {...stylex.props(s0.nameLine)}>
            <button
              type="button"
              {...stylex.props(s0.nameButton)}
              onClick={(event) => {
                event.stopPropagation()
                if (!confirming) onOpenEntry(entry, event.currentTarget)
              }}
            >
              {entry.name}
            </button>
            {entry.badge === undefined ? null : (
              <span {...stylex.props(s0.badge)}>{entry.badge}</span>
            )}
          </span>
          {entry.detail === undefined ? null : (
            <span {...stylex.props(s0.detail)}>{entry.detail}</span>
          )}
        </span>
      </span>
    )

    const actionsBlock = (
      <span
        {...stylex.props(s0.actions)}
        onClick={(event) => event.stopPropagation()}
      >
        {confirming || entry.menu.length === 0 ? null : (
          <PopupMenu
            label={`${entry.name} actions`}
            triggerIcon="more"
            presentation="row"
            items={entry.menu}
          />
        )}
      </span>
    )

    if (variant === "compact") {
      return (
        <div
          key={entry.id}
          {...rowDragProps}
          {...stylex.props(
            s0.compactRow,
            isDropTarget && s0.rowDropTarget,
            isDragging && s0.rowDragging,
            confirming && s0.confirmRow,
          )}
          onClick={(event) => {
            if (!confirming) onOpenEntry(entry, event.currentTarget)
          }}
        >
          {confirming ? (
            <div {...stylex.props(s0.confirmLine)}>
              <DeleteConfirmation {...entry.confirmation} />
            </div>
          ) : (
            <>
              {nameBlock}
              {actionsBlock}
            </>
          )}
        </div>
      )
    }

    return (
      <div
        key={entry.id}
        role="row"
        {...rowDragProps}
        {...stylex.props(
          s0.tableRow,
          s0.tableBodyRow,
          isDropTarget && s0.rowDropTarget,
          isDragging && s0.rowDragging,
          confirming && s0.confirmRow,
        )}
        onClick={(event) => {
          if (!confirming) onOpenEntry(entry, event.currentTarget)
        }}
      >
        <span role="cell" {...stylex.props(s0.nameCell)}>
          <span
            {...stylex.props(s0.tile, tileToneStyle(entry.tileTone))}
            aria-hidden="true"
          >
            <Icon name={entry.icon} size={14} tone="inherit" />
          </span>
          <span {...stylex.props(s0.nameStack)}>
            <span {...stylex.props(s0.nameLine)}>
              <button
                type="button"
                {...stylex.props(s0.nameButton)}
                onClick={(event) => {
                  event.stopPropagation()
                  if (!confirming) onOpenEntry(entry, event.currentTarget)
                }}
              >
                {entry.name}
              </button>
              {entry.badge === undefined ? null : (
                <span {...stylex.props(s0.badge)}>{entry.badge}</span>
              )}
            </span>
            {entry.detail === undefined ? null : (
              <span {...stylex.props(s0.detail)}>{entry.detail}</span>
            )}
          </span>
        </span>
        <span role="cell" {...stylex.props(s0.cell)}>
          {entry.kindLabel ?? (entry.kind === "folder" ? "Folder" : "File")}
        </span>
        <span role="cell" {...stylex.props(s0.cell, s0.wideOnly)}>
          {entry.sizeLabel ?? "—"}
        </span>
        <span role="cell" {...stylex.props(s0.cell, s0.wideOnly)}>
          {entry.modifiedLabel ?? "—"}
        </span>
        <span role="cell">{actionsBlock}</span>
        {entry.confirmation === undefined ? null : (
          <span {...stylex.props(s0.confirmLine)}>
            <DeleteConfirmation {...entry.confirmation} />
          </span>
        )}
      </div>
    )
  }

  const sortArrow = (field: FolderExplorerSortField) =>
    sort?.field === field ? (
      <Icon
        name={sort.direction === "asc" ? "chevron-up" : "chevron-down"}
        size={12}
        tone="inherit"
      />
    ) : null

  return (
    <div
      {...stylex.props(
        s0.root,
        canAcceptRootDrop && s0.rootDropSurface,
        droppingRoot && s0.rootDropping,
      )}
      onDragOver={handleRootDragOver}
      onDragLeave={handleRootDragLeave}
      onDrop={handleRootDrop}
    >
      {breadcrumbs.length > 0 || headerActions !== undefined ? (
        <div {...stylex.props(s0.headerBar)}>
          <nav aria-label="Folder path" {...stylex.props(s0.breadcrumbsWrap)}>
            {canGoBack ? (
              <button
                type="button"
                aria-label="Back"
                {...stylex.props(s0.backButton)}
                onClick={() => onNavigateBreadcrumb(breadcrumbs.length - 2)}
              >
                <Icon name="back" size={14} tone="inherit" />
              </button>
            ) : null}
            {breadcrumbs.map((crumb, index) => {
              const isCurrent = index === breadcrumbs.length - 1
              const isCrumbDrop = dropTargetCrumbIndex === index
              return (
                <span key={crumb.id} {...stylex.props(s0.crumbItem)}>
                  {index > 0 ? (
                    <span
                      {...stylex.props(s0.crumbSeparator)}
                      aria-hidden="true"
                    >
                      <Icon name="chevron" size={10} tone="inherit" />
                    </span>
                  ) : null}
                  <button
                    type="button"
                    disabled={isCurrent}
                    aria-current={isCurrent ? "location" : undefined}
                    {...stylex.props(
                      s0.crumbButton,
                      isCurrent && s0.crumbCurrent,
                      isCrumbDrop && s0.crumbDropTarget,
                    )}
                    onClick={() => {
                      if (!isCurrent) onNavigateBreadcrumb(index)
                    }}
                    onDragOver={(event) => {
                      if (
                        isCurrent ||
                        crumb.canDrop !== true ||
                        onMoveEntry === undefined ||
                        !carriesInternalEntry(event)
                      )
                        return
                      event.preventDefault()
                      event.stopPropagation()
                      event.dataTransfer.dropEffect = "move"
                      if (dropTargetCrumbIndex !== index)
                        setDropTargetCrumbIndex(index)
                    }}
                    onDragLeave={() => {
                      if (dropTargetCrumbIndex === index)
                        setDropTargetCrumbIndex(undefined)
                    }}
                    onDrop={(event) => {
                      if (
                        isCurrent ||
                        crumb.canDrop !== true ||
                        onMoveEntry === undefined
                      )
                        return
                      const sourceId =
                        event.dataTransfer.getData(INTERNAL_DRAG_TYPE)
                      if (sourceId === "") return
                      event.preventDefault()
                      event.stopPropagation()
                      clearDragStates()
                      onMoveEntry(sourceId, { kind: "breadcrumb", index })
                    }}
                  >
                    {crumb.label}
                  </button>
                </span>
              )
            })}
          </nav>
          {headerActions === undefined ? null : (
            <div {...stylex.props(s0.headerActions)}>{headerActions}</div>
          )}
        </div>
      ) : null}

      {showSearch ? (
        <SettingsPanelSearch
          label={searchLabel}
          value={query}
          onValueChange={onQueryChange}
          action={searchAction}
        />
      ) : null}

      {readOnlyNote === undefined ? null : (
        <div {...stylex.props(s0.statusRow)}>
          <span {...stylex.props(s0.statusMeta)}>
            <Icon name="lock" size={12} tone="inherit" />
            <span>{readOnlyNote}</span>
          </span>
        </div>
      )}

      {statusNotice === undefined ? null : (
        <div {...stylex.props(s0.statusNotice)} role="status">
          <span>{statusNotice}</span>
        </div>
      )}

      {droppingRoot && dropLabel !== undefined ? (
        <div {...stylex.props(s0.dropBanner)}>
          <Icon name="folder-filled" size={14} tone="inherit" />
          <span>{dropLabel}</span>
        </div>
      ) : null}

      {creatingFolder === undefined
        ? null
        : renderInlineEditor({
            icon: "folder-filled",
            placeholder: "Folder name",
            submitLabel: "Create",
            value: creatingFolder.value,
            error: creatingFolder.error,
            onChange: creatingFolder.onChange,
            onSubmit: creatingFolder.onSubmit,
            onCancel: creatingFolder.onCancel,
          })}

      {entries.length === 0 ? (
        empty === undefined ? null : (
          <EmptyState
            icon={empty.icon ?? "folder"}
            title={empty.title}
            description={empty.description}
          />
        )
      ) : variant === "compact" ? (
        <div {...stylex.props(s0.compactList)}>{entries.map(renderRow)}</div>
      ) : (
        <div
          {...stylex.props(s0.table)}
          role="table"
          aria-label="Folder contents"
        >
          <div {...stylex.props(s0.tableRow, s0.tableHeaderRow)} role="row">
            {sort === undefined ? (
              <span {...stylex.props(s0.tableHeading)} role="columnheader">
                Name
              </span>
            ) : (
              <button
                type="button"
                role="columnheader"
                {...stylex.props(s0.tableHeadingButton)}
                onClick={() => sort.onChange("name")}
              >
                <span>Name</span>
                {sortArrow("name")}
              </button>
            )}
            <span {...stylex.props(s0.tableHeading)} role="columnheader">
              Kind
            </span>
            {sort === undefined ? (
              <span
                {...stylex.props(s0.tableHeading, s0.wideOnly)}
                role="columnheader"
              >
                Size
              </span>
            ) : (
              <button
                type="button"
                role="columnheader"
                {...stylex.props(s0.tableHeadingButton, s0.wideOnly)}
                onClick={() => sort.onChange("size")}
              >
                <span>Size</span>
                {sortArrow("size")}
              </button>
            )}
            {sort === undefined ? (
              <span
                {...stylex.props(s0.tableHeading, s0.wideOnly)}
                role="columnheader"
              >
                Modified
              </span>
            ) : (
              <button
                type="button"
                role="columnheader"
                {...stylex.props(s0.tableHeadingButton, s0.wideOnly)}
                onClick={() => sort.onChange("modified")}
              >
                <span>Modified</span>
                {sortArrow("modified")}
              </button>
            )}
            <span role="columnheader" aria-label="Actions" />
          </div>
          {entries.map(renderRow)}
        </div>
      )}

      {dropHint !== undefined && !droppingRoot ? (
        <div {...stylex.props(s0.dropHintFooter)}>
          <Icon name="folder" size={12} tone="inherit" />
          <span>{dropHint}</span>
        </div>
      ) : null}
    </div>
  )
}
