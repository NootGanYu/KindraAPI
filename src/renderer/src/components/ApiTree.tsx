import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { App as AntApp, Button, Dropdown, Input, Modal, Popover, Tooltip, Tree } from 'antd'
import type { DataNode } from 'antd/es/tree'
import type { InputRef, MenuProps } from 'antd'
import {
  ApiOutlined,
  ArrowsAltOutlined,
  CloudServerOutlined,
  CodeOutlined,
  CopyOutlined,
  DeleteOutlined,
  DeploymentUnitOutlined,
  DesktopOutlined,
  DownOutlined,
  DragOutlined,
  EditOutlined,
  FileMarkdownOutlined,
  FolderAddOutlined,
  FolderOpenOutlined,
  FolderOutlined,
  ImportOutlined,
  LinkOutlined,
  MoreOutlined,
  PlusOutlined,
  ReloadOutlined,
  SearchOutlined,
  ShareAltOutlined,
  ShrinkOutlined,
  SnippetsOutlined,
  SortAscendingOutlined,
  SortDescendingOutlined,
  SwapOutlined,
  ThunderboltOutlined
} from '@ant-design/icons'
import type { TargetSummary, TargetTransferMode } from '@shared/types'
import { methodColor, methodLabel } from '@shared/httpMethods'
import { useApp } from '../store'
import { getProjectSession, setTreeExpanded, setTreeScrollTop } from '../session'
import { useRefreshFeedback } from '../useRefreshFeedback'
import ApiDescriptionDialog from './ApiDescriptionDialog'

interface Props {
  onCreate: (parentId: string, type: 'folder' | 'api') => Promise<void>
  onDelete: (id: string) => Promise<void>
  onShare: (item: TargetSummary) => void
  onTransfer: (item: TargetSummary, mode: TargetTransferMode) => void
}

interface TreeNode extends DataNode {
  item?: TargetSummary
}

type Filter = 'all' | 'api' | 'folder'
const TREE_ITEM_HEIGHT = 33 // 29px content plus Ant Tree's 4px row spacing

type DropMode = 'before' | 'inside' | 'after'

interface DropHint {
  key: string
  mode: DropMode
}

interface DropOptions {
  dragNode: DataNode
  dropNode: DataNode
  dropPosition: -1 | 0 | 1
}

interface NewEntry {
  key: string
  label: string
  color: string
  icon: React.ReactNode
  beta?: boolean
  wide?: boolean
}

const NEW_ENTRIES: NewEntry[] = [
  { key: 'http', label: 'HTTP', color: '#ff6b6b', icon: <ApiOutlined /> },
  { key: 'event-stream', label: 'Event Stream Request', color: '#5f80e9', icon: <ThunderboltOutlined /> },
  { key: 'websocket', label: 'WebSocket', color: '#ffb400', icon: <SwapOutlined /> },
  { key: 'socketio', label: 'Socket.IO', color: '#26cea4', icon: <LinkOutlined /> },
  { key: 'grpc', label: 'gRPC', color: '#fa8c16', icon: <CloudServerOutlined /> },
  { key: 'graphql', label: 'GraphQL', color: '#e2578d', icon: <DeploymentUnitOutlined /> },
  { key: 'tcp', label: 'TCP 客户端', color: '#5bbfd4', icon: <DesktopOutlined /> },
  { key: 'markdown', label: 'Markdown', color: '#4971a6', icon: <FileMarkdownOutlined /> },
  { key: 'folder', label: '目录', color: '#b083f0', icon: <FolderOutlined />, wide: true }
]

const CARD_ENTRIES: NewEntry[] = NEW_ENTRIES.map((entry) => ({
  ...entry,
  beta: entry.key === 'grpc' || entry.key === 'graphql'
}))

const IMPORT_ENTRIES: NewEntry[] = [
  { key: 'curl', label: 'cURL 导入', color: '#8e8069', icon: <CodeOutlined /> },
  { key: 'paste', label: '粘贴接口/文本', color: '#8e8069', icon: <SnippetsOutlined /> },
  { key: 'file', label: '其他文件导入', color: '#8e8069', icon: <ImportOutlined />, wide: true }
]

function buildTree(items: TargetSummary[], ascending: boolean): TreeNode[] {
  const childrenMap = new Map<string, TargetSummary[]>()
  for (const item of items) {
    const list = childrenMap.get(item.parent_id) ?? []
    list.push(item)
    childrenMap.set(item.parent_id, list)
  }
  for (const list of childrenMap.values()) {
    list.sort((a, b) => (ascending ? a.sort - b.sort : b.sort - a.sort))
  }

  const build = (parentId: string): TreeNode[] =>
    (childrenMap.get(parentId) ?? []).map((item) => ({
      key: item.target_id,
      item,
      children: item.target_type === 'folder' ? build(item.target_id) : undefined
    }))

  return build('0')
}

export default memo(ApiTree)

function ApiTree({ onCreate, onDelete, onShare, onTransfer }: Props): JSX.Element {
  const { modal, message } = AntApp.useApp()
  const targets = useApp((s) => s.targets)
  const projectId = useApp((s) => s.project?.project_id ?? null)
  const activeId = useApp((s) => s.activeId)
  const openTarget = useApp((s) => s.openTarget)
  const reloadTargets = useApp((s) => s.reloadTargets)
  const renameTarget = useApp((s) => s.renameTarget)
  const describeTarget = useApp((s) => s.describeTarget)
  const reorderTargets = useApp((s) => s.reorderTargets)
  const [keyword, setKeyword] = useState('')
  const [filter, setFilter] = useState<Filter>('all')
  const [ascending, setAscending] = useState(true)
  const { refreshing, run: runRefreshFeedback } = useRefreshFeedback()
  const searching = keyword.trim().length > 0

  const refreshTree = (): void => {
    void runRefreshFeedback(() => reloadTargets())
  }
  const [expanded, setExpanded] = useState<React.Key[] | null>(() => {
    const saved = getProjectSession(projectId).expanded
    return saved ? saved : null
  })
  // 搜索态的展开集合只影响当前视图，不写入会话；清空搜索后恢复原目录树。
  const [searchExpanded, setSearchExpanded] = useState<React.Key[] | null>(null)
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const treeRef = useRef<React.ElementRef<typeof Tree>>(null)
  // Keep the very first render bounded, before ResizeObserver reports the panel size.
  const [treeHeight, setTreeHeight] = useState(400)
  const [newOpen, setNewOpen] = useState(false)
  const [renaming, setRenaming] = useState<TargetSummary | null>(null)
  const [renameValue, setRenameValue] = useState('')
  const renameInput = useRef<InputRef>(null)
  const [describing, setDescribing] = useState<TargetSummary | null>(null)
  const [selectedKeys, setSelectedKeys] = useState<string[]>(() => (activeId ? [activeId] : []))
  const [dropHint, setDropHint] = useState<DropHint | null>(null)
  const [dragging, setDragging] = useState(false)
  const [dragGroupSize, setDragGroupSize] = useState(0)
  const selectionAnchorRef = useRef<string | null>(activeId ?? null)
  const dragKeysRef = useRef<string[]>([])
  const dropHintRef = useRef<DropHint | null>(null)
  const dragBadgeRef = useRef<HTMLDivElement | null>(null)
  const dragPointRef = useRef({ x: 0, y: 0 })

  const targetById = useMemo(
    () => new Map(targets.map((item) => [item.target_id, item])),
    [targets]
  )
  const filtered = useMemo(() => {
    const kw = keyword.trim().toLowerCase()
    if (!kw && filter === 'all') return targets
    const keep = new Set<string>()
    for (const item of targets) {
      if (filter !== 'all' && filter !== item.target_type) continue
      if (
        !kw ||
        item.name.toLowerCase().includes(kw) ||
        (item.url ?? '').toLowerCase().includes(kw) ||
        (item.method ?? '').toLowerCase().includes(kw)
      ) {
        keep.add(item.target_id)
        // Even an API-only search needs the path from each result to the root.
        let parent = targetById.get(item.parent_id)
        while (parent && !keep.has(parent.target_id)) {
          keep.add(parent.target_id)
          parent = targetById.get(parent.parent_id)
        }
      }
    }
    return targets.filter((item) => keep.has(item.target_id))
  }, [targets, targetById, keyword, filter])

  const treeData = useMemo(() => buildTree(filtered, ascending), [filtered, ascending])
  // treeData 覆盖「当前过滤下可达」的全部节点（含折叠子项），排除被过滤掉的嵌套项。
  const treeDataIds = useMemo(() => {
    const ids = new Set<string>()
    const walk = (nodes: TreeNode[]): void => {
      for (const node of nodes) {
        ids.add(String(node.key))
        if (node.children) walk(node.children as TreeNode[])
      }
    }
    walk(treeData)
    return ids
  }, [treeData])

  const selectedItem = targets.find((item) => item.target_id === activeId)
  const preferredParent =
    selectedItem?.target_type === 'folder' ? selectedItem.target_id : selectedItem?.parent_id ?? '0'

  const allFolderKeys = useMemo(() => collectFolderKeys(treeData), [treeData])
  const allCollapsed = expanded !== null && expanded.length === 0
  const searchCollapsed = searchExpanded !== null && searchExpanded.length === 0
  const collapsed = searching ? searchCollapsed : allCollapsed
  const expandedKeys = searching
    ? searchExpanded ?? allFolderKeys
    : expanded === null
      ? allFolderKeys
      : expanded

  // 选中集合与「当前打开项」解耦：打开项变化时若不在选中集合内，则收敛为该项。
  useEffect(() => {
    setSelectedKeys((prev) => {
      if (!activeId) return prev.length === 0 ? prev : []
      return prev.includes(activeId) ? prev : [activeId]
    })
    selectionAnchorRef.current = activeId ?? null
  }, [activeId])

  // 搜索态只允许单选/打开，避免扁平化视图下整组移动造成误操作。
  useEffect(() => {
    if (!searching) return
    setSelectedKeys(activeId ? [activeId] : [])
    selectionAnchorRef.current = activeId ?? null
  }, [searching, activeId])

  const visibleKeys = useMemo(() => {
    const expandedSet = new Set(expandedKeys.map(String))
    const keys: string[] = []
    const walk = (nodes: TreeNode[]): void => {
      for (const node of nodes) {
        keys.push(String(node.key))
        if (node.children && expandedSet.has(String(node.key))) walk(node.children as TreeNode[])
      }
    }
    walk(treeData)
    return keys
  }, [treeData, expandedKeys])

  // 全量树顺序（含折叠项），用于批量拖动时保持组内相对顺序。
  const treeOrder = useMemo(() => {
    const byParent = new Map<string, TargetSummary[]>()
    for (const item of targets) {
      const list = byParent.get(item.parent_id) ?? []
      list.push(item)
      byParent.set(item.parent_id, list)
    }
    for (const list of byParent.values()) {
      list.sort((a, b) => (ascending ? a.sort - b.sort : b.sort - a.sort))
    }
    const order = new Map<string, number>()
    let position = 0
    const walk = (parentId: string): void => {
      for (const item of byParent.get(parentId) ?? []) {
        order.set(item.target_id, position)
        position += 1
        if (item.target_type === 'folder') walk(item.target_id)
      }
    }
    walk('0')
    return order
  }, [targets, ascending])

  const isInside = (nodeId: string, ancestorId: string): boolean => {
    let current = targetById.get(nodeId)
    while (current) {
      if (current.parent_id === ancestorId) return true
      current = targetById.get(current.parent_id)
    }
    return false
  }

  const sortByTreeOrder = (keys: string[]): string[] =>
    [...keys].sort((a, b) => (treeOrder.get(a) ?? 0) - (treeOrder.get(b) ?? 0))

  // 只移动当前过滤下可达的顶层选中项；后代随祖先一起移动，避免把子树拍平到目标父级。
  const selectedMoveKeys = (): string[] => {
    const visibleSelected = sortByTreeOrder(selectedKeys.filter((id) => treeDataIds.has(id)))
    const selectedSet = new Set(visibleSelected)
    return visibleSelected.filter((id) => {
      let parentId = targetById.get(id)?.parent_id
      while (parentId && parentId !== '0') {
        if (selectedSet.has(parentId)) return false
        parentId = targetById.get(parentId)?.parent_id
      }
      return true
    })
  }

  const handleSelect = (info: { node: DataNode; nativeEvent?: MouseEvent }): void => {
    const id = String(info.node.key)
    if (!id) return
    if (searching) {
      setSelectedKeys([id])
      selectionAnchorRef.current = id
      void openTarget(id)
      return
    }
    const native = info.nativeEvent
    if (native?.shiftKey && selectionAnchorRef.current) {
      const from = visibleKeys.indexOf(selectionAnchorRef.current)
      const to = visibleKeys.indexOf(id)
      if (from >= 0 && to >= 0) {
        const [start, end] = from <= to ? [from, to] : [to, from]
        setSelectedKeys(visibleKeys.slice(start, end + 1))
        return
      }
    }
    if (native?.ctrlKey || native?.metaKey) {
      setSelectedKeys((prev) =>
        prev.includes(id) ? prev.filter((key) => key !== id) : [...prev, id]
      )
      selectionAnchorRef.current = id
      return
    }
    setSelectedKeys([id])
    selectionAnchorRef.current = id
    void openTarget(id)
  }

  useEffect(() => {
    setSearchExpanded(null)
  }, [keyword])

  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const observer = new ResizeObserver(([entry]) => {
      const height = Math.floor(entry.contentRect.height)
      if (height > 0) setTreeHeight(height)
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  // The search list has its own scroll container. Its pending scroll events
  // must never overwrite the position of the unfiltered project tree.
  const hasRows = treeData.length > 0
  useLayoutEffect(() => {
    if (!hasRows) return
    treeRef.current?.scrollTo(searching ? 0 : getProjectSession(projectId).treeScrollTop)
  }, [projectId, keyword, searching, hasRows])

  const applyExpanded = (next: React.Key[] | null): void => {
    setExpanded(next)
    if (projectId) setTreeExpanded(projectId, next === null ? null : next.map(String))
  }

  const handleCreate = async (parentId: string, type: 'folder' | 'api'): Promise<void> => {
    await onCreate(parentId, type)
    if (parentId !== '0' && expanded !== null) {
      // 用会话里的最新展开集合作为基准，避免等待期间的其他展开被覆盖。
      const base = getProjectSession(projectId).expanded ?? []
      applyExpanded([...new Set([...base, parentId])])
    }
  }

  const handleNewEntry = async (entry: NewEntry, parentId: string): Promise<void> => {
    if (entry.key === 'http') {
      await handleCreate(parentId, 'api')
      return
    }
    if (entry.key === 'folder') {
      await handleCreate(parentId, 'folder')
      return
    }
    message.info(`${entry.label} 将在后续里程碑支持`)
  }

  const handleCardEntry = async (entry: NewEntry): Promise<void> => {
    setNewOpen(false)
    await handleNewEntry(entry, preferredParent)
  }

  const newMenuItems = (parentId: string): MenuProps['items'] =>
    NEW_ENTRIES.map((entry) => ({
      key: entry.key,
      label: entry.label,
      icon: (
        <span className="menu-icon" style={{ background: entry.color }}>
          {entry.icon}
        </span>
      ),
      onClick: () => void handleNewEntry(entry, parentId)
    }))

  const handleDelete = (item: TargetSummary): void => {
    modal.confirm({
      title: '删除确认',
      content: `确定删除「${item.name}」${
        item.target_type === 'folder' ? '及其下所有内容' : ''
      }？此操作不可撤销。`,
      okText: '删除',
      okButtonProps: { danger: true },
      cancelText: '取消',
      onOk: () => onDelete(item.target_id)
    })
  }

  const openRename = (item: TargetSummary): void => {
    setRenaming(item)
    setRenameValue(item.name)
  }

  const submitRename = async (): Promise<void> => {
    if (!renaming) return
    const name = renameValue.trim()
    if (!name) {
      message.warning('名称不能为空')
      return
    }
    try {
      await renameTarget(renaming.target_id, name)
      setRenaming(null)
    } catch (error) {
      message.error((error as Error).message)
    }
  }

  const toggleCollapse = (): void => {
    if (searching) {
      setSearchExpanded(searchCollapsed ? null : [])
      return
    }
    applyExpanded(allCollapsed ? null : [])
  }

  const isInDragSubtree = (nodeId: string, dragKeys: string[]): boolean =>
    dragKeys.some((dragId) => nodeId === dragId || isInside(nodeId, dragId))

  const canDropAt = (targetKey: string, dropPosition: -1 | 0 | 1): boolean => {
    const dragKeys = dragKeysRef.current
    if (dragKeys.length === 0) return false
    const target = targetById.get(targetKey)
    if (!target) return false
    if (dropPosition === 0) {
      return target.target_type === 'folder' && !isInDragSubtree(target.target_id, dragKeys)
    }
    if (target.parent_id === '0') return true
    return !isInDragSubtree(target.parent_id, dragKeys)
  }

  const applyDropHint = (next: DropHint | null): void => {
    dropHintRef.current = next
    setDropHint((prev) => (prev?.key === next?.key && prev?.mode === next?.mode ? prev : next))
  }

  const allowDrop = (options: DropOptions): boolean => {
    const key = String(options.dropNode.key)
    // rc-tree 对「拖起节点自身的间隙落点」会静默复位且不再回调，这里同步拒绝以免残留指示线。
    const selfGap = options.dropPosition !== 0 && key === String(options.dragNode.key)
    const allowed = !selfGap && canDropAt(key, options.dropPosition)
    const next: DropHint | null = allowed
      ? {
          key,
          mode:
            options.dropPosition === 0
              ? 'inside'
              : options.dropPosition < 0
                ? 'before'
                : 'after'
        }
      : null
    applyDropHint(next)
    return allowed
  }

  const moveDragBadge = (event: React.DragEvent): void => {
    dragPointRef.current = { x: event.clientX, y: event.clientY }
    const badge = dragBadgeRef.current
    if (!badge) return
    badge.style.transform = `translate(${event.clientX + 14}px, ${event.clientY + 14}px)`
  }

  const clearDrag = (): void => {
    dragKeysRef.current = []
    setDragging(false)
    setDragGroupSize(0)
    applyDropHint(null)
  }

  const moveNodes = async (
    dragKeys: string[],
    dropKey: string,
    toGap: boolean,
    relative: number
  ): Promise<void> => {
    const dragSet = new Set(dragKeys)
    const dragItems = dragKeys
      .map((id) => targetById.get(id))
      .filter((item): item is TargetSummary => Boolean(item))
    const drop = targetById.get(dropKey)
    if (!drop || dragItems.length === 0) return
    const dragIds = dragItems.map((item) => item.target_id)
    const childrenOf = (parentId: string): TargetSummary[] =>
      targets
        .filter((item) => item.parent_id === parentId)
        .sort((a, b) => (ascending ? a.sort - b.sort : b.sort - a.sort))

    let parentId: string
    let insertAt: number
    if (!toGap && drop.target_type === 'folder') {
      if (isInDragSubtree(drop.target_id, dragIds)) return
      parentId = drop.target_id
      insertAt = childrenOf(parentId).filter((item) => !dragSet.has(item.target_id)).length
    } else {
      parentId = drop.parent_id
      if (isInDragSubtree(parentId, dragIds)) return
      const all = childrenOf(parentId)
      const siblings = all.filter((item) => !dragSet.has(item.target_id))
      if (dragSet.has(dropKey)) {
        // 落点在拖动组内：删除组后，该间隙等价于组前/组后的同一位置。
        const indexAll = all.findIndex((item) => item.target_id === dropKey)
        if (indexAll < 0) return
        insertAt = all.slice(0, indexAll).filter((item) => !dragSet.has(item.target_id)).length
      } else {
        const index = siblings.findIndex((item) => item.target_id === dropKey)
        if (index < 0) return
        insertAt = index + (toGap && relative > 0 ? 1 : 0)
      }
    }

    const display = childrenOf(parentId).filter((item) => !dragSet.has(item.target_id))
    display.splice(insertAt, 0, ...dragItems)
    const orderedIds = display.map((item) => item.target_id)
    if (!ascending) orderedIds.reverse()
    try {
      await reorderTargets(parentId, orderedIds)
    } catch (error) {
      message.error((error as Error).message)
    }
  }

  const handleDragStart = (info: { event: React.DragEvent; node: DataNode }): void => {
    const id = String(info.node.key)
    const isSelected = selectedKeys.includes(id)
    const group = isSelected ? selectedMoveKeys() : [id]
    dragKeysRef.current = group.length > 0 ? group : [id]
    setDragging(true)
    setDragGroupSize(
      isSelected ? Math.max(selectedKeys.filter((key) => treeDataIds.has(key)).length, 1) : 1
    )
    applyDropHint(null)
    moveDragBadge(info.event)
  }

  const handleDragLeave = (event: React.DragEvent): void => {
    const related = event.relatedTarget
    // 仅在离开树节点且未进入另一行时清空提示；进入树内空白区也要清空。
    if (related instanceof Element && related.closest('.ant-tree-treenode')) return
    applyDropHint(null)
  }

  const handleDrop = (info: {
    node: DataNode & { pos?: string }
    dropToGap: boolean
    dropPosition: number
  }): void => {
    const dragKeys = dragKeysRef.current
    // rc-tree 在无效落点可能保留上一次有效状态；没有自定义提示时一律不落位，保证「指示=落点」。
    const hint = dropHintRef.current
    clearDrag()
    if (dragKeys.length === 0 || !hint) return
    const dropKey = String(info.node.key)
    const posParts = String(info.node.pos ?? '').split('-')
    const relative = info.dropPosition - Number(posParts[posParts.length - 1] ?? 0)
    void moveNodes(dragKeys, dropKey, info.dropToGap, relative)
  }

  const rowMenu = (item: TargetSummary): MenuProps['items'] => {
    if (item.target_type === 'folder') {
      return [
        {
          key: 'new',
          label: '新建',
          icon: <FolderAddOutlined />,
          children: newMenuItems(item.target_id)
        },
        {
          key: 'paste',
          label: '粘贴接口/文本',
          icon: <SnippetsOutlined />,
          onClick: () => message.info('粘贴接口/文本将在后续里程碑支持')
        },
        { type: 'divider' as const },
        {
          key: 'share',
          label: '分享',
          icon: <ShareAltOutlined />,
          onClick: () => onShare(item)
        },
        { type: 'divider' as const },
        {
          key: 'move',
          label: '移动到项目…',
          icon: <DragOutlined />,
          onClick: () => onTransfer(item, 'move')
        },
        {
          key: 'copy',
          label: '复制到项目…',
          icon: <CopyOutlined />,
          onClick: () => onTransfer(item, 'copy')
        },
        { key: 'edit', label: '编辑', icon: <EditOutlined />, onClick: () => openRename(item) },
        {
          key: 'describe',
          label: '编辑说明',
          icon: <FileMarkdownOutlined />,
          onClick: () => setDescribing(item)
        },
        { type: 'divider' as const },
        { key: 'delete', label: '删除', icon: <DeleteOutlined />, danger: true, onClick: () => handleDelete(item) }
      ]
    }
    return [
      {
        key: 'share',
        label: '分享',
        icon: <ShareAltOutlined />,
        onClick: () => onShare(item)
      },
      { type: 'divider' as const },
      {
        key: 'move',
        label: '移动到项目…',
        icon: <DragOutlined />,
        onClick: () => onTransfer(item, 'move')
      },
      {
        key: 'copy',
        label: '复制到项目…',
        icon: <CopyOutlined />,
        onClick: () => onTransfer(item, 'copy')
      },
      { key: 'edit', label: '编辑', icon: <EditOutlined />, onClick: () => openRename(item) },
      { type: 'divider' as const },
      { key: 'delete', label: '删除', icon: <DeleteOutlined />, danger: true, onClick: () => handleDelete(item) }
    ]
  }

  const titleRender = (node: TreeNode): React.ReactNode => {
    const item = node.item
    if (!item) return null
    const hint = dropHint?.key === item.target_id ? dropHint.mode : null
    return (
      <div
        className={`tree-node${hint ? ` is-drop-${hint}` : ''}`}
        onDoubleClick={() => openRename(item)}
      >
        {item.target_type === 'folder' ? (
          <FolderOutlined style={{ color: '#a58a58', fontSize: 14 }} />
        ) : (
          <span className="method-text" style={{ color: methodColor(item.method) }}>{methodLabel(item.method, true)}</span>
        )}
        <span className="tree-node-name" title={item.name}>{item.name}</span>
        <span className="tree-node-actions">
          {item.target_type === 'folder' ? (
            <Dropdown menu={{ items: newMenuItems(item.target_id) }} trigger={['click']}>
              <Button
                size="small"
                type="text"
                icon={<PlusOutlined />}
                onClick={(event) => event.stopPropagation()}
              />
            </Dropdown>
          ) : null}
          <Dropdown menu={{ items: rowMenu(item) }} trigger={['click']}>
            <Button
              size="small"
              type="text"
              icon={<MoreOutlined />}
              onClick={(event) => event.stopPropagation()}
            />
          </Dropdown>
        </span>
        {hint === 'before' || hint === 'after' ? (
          <span className={`tree-drop-line ${hint}`} aria-hidden="true" />
        ) : null}
        {hint === 'inside' ? (
          <span className="tree-drop-into-tag" aria-hidden="true">移入</span>
        ) : null}
      </div>
    )
  }

  const filterLabel = filter === 'all' ? '全部' : filter === 'api' ? '仅接口' : '仅目录'

  const newMenuCard = (
    <div className="new-menu-card">
      <div className="new-menu-section">新建</div>
      <div className="new-menu-grid">
        {CARD_ENTRIES.map((entry) => (
          <button
            key={entry.key}
            className={`new-menu-item${entry.wide ? ' wide' : ''}`}
            onClick={() => void handleCardEntry(entry)}
          >
            <span className="new-menu-icon" style={{ background: entry.color }}>
              {entry.icon}
            </span>
            <span>{entry.label}</span>
            {entry.beta ? <span className="new-menu-beta">Beta</span> : null}
          </button>
        ))}
      </div>
      <div className="new-menu-section">导入</div>
      <div className="new-menu-grid">
        {IMPORT_ENTRIES.map((entry) => (
          <button
            key={entry.key}
            className={`new-menu-item${entry.wide ? ' wide' : ''}`}
            onClick={() => void handleCardEntry(entry)}
          >
            <span className="new-menu-icon" style={{ background: entry.color }}>
              {entry.icon}
            </span>
            <span>{entry.label}</span>
          </button>
        ))}
      </div>
    </div>
  )

  return (
    <div className={`tree-panel${dragging ? ' is-dragging' : ''}`}>
      <div className="tree-search-row">
        <div className="tree-search">
          <SearchOutlined style={{ fontSize: 14, flex: 'none' }} />
          <Input
            variant="borderless"
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
            placeholder="关键字/URL"
          />
          <Dropdown
            trigger={['click']}
            menu={{
              items: [
                { key: 'all', label: '全部' },
                { key: 'api', label: '仅接口' },
                { key: 'folder', label: '仅目录' }
              ],
              onClick: ({ key }) => setFilter(key as Filter)
            }}
          >
            <span className="tree-search-filter">
              {filterLabel} <DownOutlined style={{ fontSize: 9 }} />
            </span>
          </Dropdown>
        </div>
        <Popover
          content={newMenuCard}
          trigger="click"
          placement="bottomLeft"
          arrow={false}
          open={newOpen}
          onOpenChange={setNewOpen}
          rootClassName="new-menu-popover"
        >
          <button className="tree-plus" title="新建">
            <PlusOutlined style={{ fontSize: 14 }} />
          </button>
        </Popover>
      </div>

      <div className="tree-all">
        <FolderOpenOutlined style={{ fontSize: 14 }} />
        <span>全部接口</span>
        <span style={{ flex: 1 }} />
        <Tooltip title="刷新">
          <button
            className={`mini${refreshing ? ' is-refreshing' : ''}`}
            aria-label="刷新接口树"
            aria-busy={refreshing}
            disabled={refreshing}
            onClick={refreshTree}
          >
            <ReloadOutlined style={{ fontSize: 13 }} />
          </button>
        </Tooltip>
        <Tooltip title={ascending ? '倒序排列' : '正序排列'}>
          <button className="mini" onClick={() => setAscending((value) => !value)}>
            {ascending ? (
              <SortAscendingOutlined style={{ fontSize: 13 }} />
            ) : (
              <SortDescendingOutlined style={{ fontSize: 13 }} />
            )}
          </button>
        </Tooltip>
        <Tooltip title={collapsed ? '展开全部' : '折叠全部'}>
          <button className="mini" onClick={toggleCollapse}>
            {collapsed ? (
              <ArrowsAltOutlined style={{ fontSize: 13 }} />
            ) : (
              <ShrinkOutlined style={{ fontSize: 13 }} />
            )}
          </button>
        </Tooltip>
      </div>

      <div className="tree-scroll" ref={scrollRef}>
        {treeData.length === 0 ? (
          <div className="muted" style={{ padding: 12, fontSize: 12 }}>
            暂无接口，点击上方按钮新建。
          </div>
        ) : (
          <Tree
            key={searching ? 'search' : 'project'}
            ref={treeRef}
            height={treeHeight}
            itemHeight={TREE_ITEM_HEIGHT}
            onScroll={(event) => {
              if (projectId && !searching) setTreeScrollTop(projectId, event.currentTarget.scrollTop)
            }}
            blockNode
            showIcon={false}
            multiple
            draggable={searching ? false : { icon: false }}
            treeData={treeData}
            titleRender={titleRender as (node: DataNode) => React.ReactNode}
            selectedKeys={selectedKeys}
            expandedKeys={expandedKeys}
            onExpand={(keys) => {
              if (searching) setSearchExpanded(keys)
              else applyExpanded(keys)
            }}
            allowDrop={allowDrop}
            onDragStart={handleDragStart}
            onDragOver={(info) => moveDragBadge(info.event)}
            onDragLeave={(info) => handleDragLeave(info.event)}
            onDragEnd={clearDrag}
            onDrop={handleDrop}
            onSelect={(_, info) => handleSelect(info)}
          />
        )}
      </div>

      <ApiDescriptionDialog
        open={describing !== null}
        value={describing?.description ?? ''}
        onClose={() => setDescribing(null)}
        onCommit={(html) => {
          if (!describing) return
          const id = describing.target_id
          setDescribing(null)
          void describeTarget(id, html).catch((error: Error) => message.error(error.message))
        }}
      />

      <Modal
        title="编辑"
        open={renaming !== null}
        okText="确定"
        cancelText="取消"
        onOk={() => void submitRename()}
        onCancel={() => setRenaming(null)}
        afterOpenChange={(open) => { if (open) renameInput.current?.focus({ cursor: 'all' }) }}
        destroyOnClose
      >
        <Input
          ref={renameInput}
          value={renameValue}
          placeholder="名称"
          onChange={(event) => setRenameValue(event.target.value)}
          onPressEnter={() => void submitRename()}
        />
      </Modal>

      {dragging && dragGroupSize > 1 ? (
        <div
          ref={dragBadgeRef}
          className="tree-drag-badge"
          style={{ transform: `translate(${dragPointRef.current.x + 14}px, ${dragPointRef.current.y + 14}px)` }}
        >
          拖动 {dragGroupSize} 项
        </div>
      ) : null}
    </div>
  )
}

function collectFolderKeys(nodes: TreeNode[]): React.Key[] {
  const keys: React.Key[] = []
  const walk = (list: TreeNode[]): void => {
    for (const node of list) {
      if (node.children && node.children.length > 0) {
        keys.push(node.key)
        walk(node.children as TreeNode[])
      }
    }
  }
  walk(nodes)
  return keys
}
