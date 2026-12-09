import * as stylex from "@stylexjs/stylex"
import { useState } from "react"
import { Icon } from "#components/icon/icon"
import { SearchField } from "#components/search-field/search-field"
import {
  DiffChangeMark,
  DiffCounts,
  fileChangeLabel,
  type DiffFileSummary,
} from "#components/document-preview/document-diff-change"
import { styles as s } from "#components/document-preview/document-diff.stylex"
import {
  scrollEdgeFade,
  useScrollEdges,
} from "#hooks/use-scroll-edges/use-scroll-edges"

type DiffTreeFolder = {
  readonly kind: "folder"
  readonly name: string
  readonly path: string
  readonly children: ReadonlyArray<DiffTreeNode>
}
type DiffTreeFile = {
  readonly kind: "file"
  readonly name: string
  readonly path: string
  readonly index: number
}
type DiffTreeNode = DiffTreeFolder | DiffTreeFile

type MutableFolder = {
  readonly folders: Map<string, MutableFolder>
  readonly files: Array<{ readonly name: string; readonly index: number }>
}

const emptyFolder = (): MutableFolder => ({ folders: new Map(), files: [] })

const byName = (
  left: { readonly name: string },
  right: { readonly name: string },
) => left.name.localeCompare(right.name)

const folderNodes = (
  folder: MutableFolder,
  prefix: string,
): ReadonlyArray<DiffTreeNode> => [
  ...[...folder.folders.entries()]
    .map(([name, child]) => compactFolder(name, child, prefix))
    .toSorted(byName),
  ...folder.files
    .map(
      (file): DiffTreeFile => ({
        kind: "file",
        name: file.name,
        path: `${prefix}${file.name}`,
        index: file.index,
      }),
    )
    .toSorted(byName),
]

const compactFolder = (
  name: string,
  folder: MutableFolder,
  prefix: string,
): DiffTreeFolder => {
  const only = folder.folders.size === 1 && folder.files.length === 0
  const next = only ? [...folder.folders.entries()][0] : undefined
  if (next !== undefined)
    return compactFolder(`${name}/${next[0]}`, next[1], prefix)
  const path = `${prefix}${name}`
  return {
    kind: "folder",
    name,
    path,
    children: folderNodes(folder, `${path}/`),
  }
}

export const diffFileMatches = (file: DiffFileSummary, filter: string) => {
  const needle = filter.trim().toLowerCase()
  return (
    needle.length === 0 ||
    file.path.toLowerCase().includes(needle) ||
    file.previousPath?.toLowerCase().includes(needle) === true
  )
}

const diffTree = (files: ReadonlyArray<DiffFileSummary>, filter: string) => {
  const root = emptyFolder()
  files.forEach((file, index) => {
    if (!diffFileMatches(file, filter)) return
    const parts = file.path.split("/").filter((part) => part.length > 0)
    const fileName = parts.pop() ?? file.path
    const folder = parts.reduce((parent, part) => {
      const existing = parent.folders.get(part)
      if (existing !== undefined) return existing
      const created = emptyFolder()
      parent.folders.set(part, created)
      return created
    }, root)
    folder.files.push({ name: fileName, index })
  })
  return folderNodes(root, "")
}

function DiffTreeRows({
  nodes,
  depth,
  files,
  selected,
  collapsed,
  onToggle,
  onSelect,
}: {
  readonly nodes: ReadonlyArray<DiffTreeNode>
  readonly depth: number
  readonly files: ReadonlyArray<DiffFileSummary>
  readonly selected: number | undefined
  readonly collapsed: ReadonlySet<string>
  readonly onToggle: (path: string) => void
  readonly onSelect: (index: number) => void
}) {
  return nodes.map((node) => {
    if (node.kind === "folder") {
      const open = !collapsed.has(node.path)
      return (
        <li
          key={node.path}
          role="treeitem"
          aria-expanded={open}
          {...stylex.props(s.treeBranch)}
        >
          <button
            type="button"
            title={node.path}
            {...stylex.props(s.treeRow, s.treeFolder, s.treeIndent(depth))}
            onClick={() => onToggle(node.path)}
          >
            <span {...stylex.props(s.treeChevron, open && s.treeChevronOpen)}>
              <Icon name="chevron" size={12} tone="inherit" />
            </span>
            <span {...stylex.props(s.treeName)}>{node.name}</span>
          </button>
          {open ? (
            <ul role="group" {...stylex.props(s.treeList)}>
              <DiffTreeRows
                nodes={node.children}
                depth={depth + 1}
                files={files}
                selected={selected}
                collapsed={collapsed}
                onToggle={onToggle}
                onSelect={onSelect}
              />
            </ul>
          ) : null}
        </li>
      )
    }
    const file = files[node.index]
    if (file === undefined) return null
    return (
      <li
        key={node.path}
        role="treeitem"
        aria-selected={selected === node.index}
      >
        <button
          type="button"
          title={node.path}
          aria-label={`${node.path}, ${fileChangeLabel(file).toLowerCase()}`}
          {...stylex.props(
            s.treeRow,
            s.treeIndent(depth),
            selected === node.index && s.treeRowSelected,
          )}
          onClick={() => onSelect(node.index)}
        >
          <DiffChangeMark change={file.change} />
          <span {...stylex.props(s.treeName)}>{node.name}</span>
          <DiffCounts added={file.additions} removed={file.deletions} />
        </button>
      </li>
    )
  })
}

export function DiffFileTree({
  files,
  filter,
  onFilterChange,
  selected,
  onSelect,
}: {
  readonly files: ReadonlyArray<DiffFileSummary>
  readonly filter: string
  readonly onFilterChange: (filter: string) => void
  readonly selected: number | undefined
  readonly onSelect: (index: number) => void
}) {
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set())
  const nodes = diffTree(files, filter)
  const filtering = filter.trim().length > 0
  const [scrollerRef, edges] = useScrollEdges<HTMLDivElement>()
  return (
    <nav aria-label="Changed files" {...stylex.props(s.tree)}>
      <SearchField
        label="Filter files"
        value={filter}
        onValueChange={onFilterChange}
      />
      <div
        ref={scrollerRef}
        {...stylex.props(s.treeScroller, scrollEdgeFade(edges))}
      >
        {nodes.length === 0 ? (
          <p {...stylex.props(s.treeEmpty)} role="status">
            No files match.
          </p>
        ) : null}
        <ul role="tree" {...stylex.props(s.treeList)}>
          <DiffTreeRows
            nodes={nodes}
            depth={0}
            files={files}
            selected={selected}
            collapsed={filtering ? new Set() : collapsed}
            onToggle={(path) =>
              setCollapsed((current) => {
                const next = new Set(current)
                if (!next.delete(path)) next.add(path)
                return next
              })
            }
            onSelect={onSelect}
          />
        </ul>
      </div>
    </nav>
  )
}
