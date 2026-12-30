import { memo, useRef } from 'react'
import { Clock, Loader2 } from 'lucide-react'
import { flexRender, type Row } from '@tanstack/react-table'
import type { BudgetTableRow } from './BudgetTableTransform'
import { isValidDrop } from './BudgetTableTransform'
import { getBudgetTableRowClass } from './BudgetTableRowStyles'

const BUDGET_GRID_STYLE = {
  gridTemplateColumns: 'var(--budget-grid-columns)',
} as const

interface DraggableTableRowProps {
  row: Row<BudgetTableRow>
  renderVersion: unknown
  isDragDisabled?: boolean
  onPressStart?: (index: number) => { primary: number; all: number[] } | void
  onHoverTarget?: (index: number, side: 'top' | 'bottom') => void
  onRelease?: () => void
  isBeingDragged?: boolean
  isPrimaryDragged?: boolean
  isValidDropTarget?: boolean
  activeDropSide?: 'top' | 'bottom' | null
  draggedItems?: { primary: number; all: number[] } | null
  data?: BudgetTableRow[]
  queueState?: {
    processing: string | null
    queued: string[]
  }
  categoryIndex?: number
}

function DraggableTableRowComponent({
  row,
  renderVersion: _renderVersion,
  isDragDisabled = false,
  onPressStart,
  onHoverTarget,
  onRelease,
  isBeingDragged = false,
  isPrimaryDragged = false,
  isValidDropTarget = false,
  activeDropSide = null,
  draggedItems,
  data = [],
  queueState,
  categoryIndex = 0,
}: DraggableTableRowProps) {
  const rowData = row.original as BudgetTableRow
  const canDrag = !isDragDisabled &&
    (rowData.type === 'group' || rowData.type === 'category') &&
    !(rowData.type === 'group' && rowData.group?.is_system_category_group) &&
    !(rowData.type === 'group' && rowData.group?.id === 'hidden-categories')

  const dragFromHandle = useRef(false)

  const getPointerSide = (element: HTMLElement, clientY?: number) => {
    const rect = element.getBoundingClientRect()
    if (clientY == null) return 'bottom' as const
    if (rect.height <= 0) return clientY < 0 ? 'top' as const : 'bottom' as const
    return clientY < rect.top + rect.height / 2 ? 'top' as const : 'bottom' as const
  }

  const handleMouseDown = (event: React.MouseEvent) => {
    if (event.button !== 0) return
    const target = event.target as HTMLElement
    dragFromHandle.current = !!target.closest('[data-drag-handle]')
    if (!dragFromHandle.current) {
      return
    }

    event.preventDefault()

    let currentDraggedItems = draggedItems
    if (onPressStart) {
      const result = onPressStart(row.index)
      if (result) currentDraggedItems = result
    }

    if (rowData.type === 'group' && currentDraggedItems) {
      const dragCount = currentDraggedItems.all.length
      if (dragCount > 1) {
        const dragImage = document.createElement('div')
        dragImage.textContent = `Moving ${dragCount} items`
        dragImage.style.cssText = `
          position: absolute;
          top: -1000px;
          background: #a855f7;
          color: white;
          padding: 8px 16px;
          border-radius: 8px;
          font-size: 14px;
          font-weight: 600;
          box-shadow: 0 4px 12px rgba(0,0,0,0.4);
        `
        document.body.appendChild(dragImage)
        setTimeout(() => document.body.removeChild(dragImage), 250)
      }
    }
  }

  const handleMouseEnter = (event: React.MouseEvent<HTMLDivElement>) => {
    if (draggedItems) {
      onHoverTarget?.(row.index, getPointerSide(event.currentTarget, event.clientY))
    }
  }

  const handleMouseMove = (event: React.MouseEvent<HTMLDivElement>) => {
    if (draggedItems) {
      onHoverTarget?.(row.index, getPointerSide(event.currentTarget, event.clientY))
    }
  }

  const handleMouseUp = () => {
    if (draggedItems) {
      onRelease?.()
    }
  }

  const canBeDropTarget = draggedItems && data.length > 0 && !isBeingDragged
  const draggedRow = canBeDropTarget && draggedItems ? data[draggedItems.primary] : null
  const isValidTarget = draggedRow
    ? isValidDrop(draggedRow, rowData)
    : false
  const isGroupReorderTarget = isValidTarget && draggedRow?.type === 'group' && rowData.type === 'group'
  const isCategoryToGroupTarget =
    isValidTarget &&
    draggedRow?.type === 'category' &&
    rowData.type === 'group'
  const isCategoryInsertionTarget =
    isValidTarget &&
    draggedRow?.type === 'category' &&
    (rowData.type === 'group' || rowData.type === 'category')
  const showInsertionLine = isValidDropTarget && isValidTarget
    ? isCategoryToGroupTarget
      ? 'bottom'
      : activeDropSide
    : null

  const isHidden = (rowData.type === 'group' && rowData.group?.is_hidden) ||
    (rowData.type === 'category' && rowData.category?.is_hidden)

  const categoryId = rowData.type === 'category' ? rowData.category?.id : undefined
  const isProcessing = queueState?.processing === categoryId
  const isQueued = !!categoryId && !!queueState?.queued.includes(categoryId)
  const queuePosition = categoryId ? (queueState?.queued.indexOf(categoryId) || 0) + 1 : 0

  return (
    <div
      role="row"
      key={row.id}
      data-state={row.getIsSelected() && 'selected'}
      onMouseDown={canDrag ? handleMouseDown : undefined}
      onMouseEnter={canDrag ? handleMouseEnter : undefined}
      onMouseMove={canDrag ? handleMouseMove : undefined}
      onMouseUp={canDrag ? handleMouseUp : undefined}
      style={BUDGET_GRID_STYLE}
      className={getBudgetTableRowClass({
        rowData,
        categoryIndex,
        isHidden,
        isBeingDragged,
        isPrimaryDragged,
        canHover: !isBeingDragged,
        isProcessing,
        isQueued,
      })}
    >
      {row.getVisibleCells().map((cell) => {
        const isMonthColumn = cell.column.id.startsWith('month-')
        const isCategoryColumn = cell.column.id === 'category'
        const lineClass =
          isValidDropTarget && showInsertionLine === 'top'
            ? isGroupReorderTarget
              ? 'border-t-4 border-t-purple-400'
              : isCategoryInsertionTarget
                ? 'border-t-2 border-t-purple-400'
                : ''
            : isValidDropTarget && showInsertionLine === 'bottom'
              ? isGroupReorderTarget
                ? 'border-b-4 border-b-purple-400'
                : isCategoryInsertionTarget
                  ? 'border-b-2 border-b-purple-400'
                  : ''
              : ''

        return (
          <div
            role="cell"
            key={cell.id}
            className={`flex min-w-0 items-center overflow-hidden ${isMonthColumn ? 'border-l border-slate-700 px-0' : 'px-3'} py-1.5 ${lineClass}`}
          >
            {isCategoryColumn && rowData.type === 'category' && (isProcessing || isQueued) ? (
              <div className="flex items-center gap-2">
                {flexRender(cell.column.columnDef.cell, cell.getContext())}
                {isProcessing && (
                  <div className="flex items-center gap-1 text-xs text-sky-400">
                    <Loader2 className="h-3 w-3 animate-spin" />
                    <span>Saving...</span>
                  </div>
                )}
                {isQueued && !isProcessing && (
                  <div className="flex items-center gap-1 text-xs text-amber-400">
                    <Clock className="h-3 w-3" />
                    <span>Queued ({queuePosition})</span>
                  </div>
                )}
              </div>
            ) : (
              flexRender(cell.column.columnDef.cell, cell.getContext())
            )}
          </div>
        )
      })}
    </div>
  )
}

function areDraggableTableRowPropsEqual(
  previousProps: DraggableTableRowProps,
  nextProps: DraggableTableRowProps,
) {
  return (
    previousProps.renderVersion === nextProps.renderVersion &&
    previousProps.row.id === nextProps.row.id &&
    previousProps.row.index === nextProps.row.index &&
    previousProps.row.original === nextProps.row.original &&
    previousProps.isDragDisabled === nextProps.isDragDisabled &&
    previousProps.isBeingDragged === nextProps.isBeingDragged &&
    previousProps.isPrimaryDragged === nextProps.isPrimaryDragged &&
    previousProps.isValidDropTarget === nextProps.isValidDropTarget &&
    previousProps.activeDropSide === nextProps.activeDropSide &&
    previousProps.draggedItems === nextProps.draggedItems &&
    previousProps.data === nextProps.data &&
    previousProps.queueState === nextProps.queueState &&
    previousProps.categoryIndex === nextProps.categoryIndex
  )
}

export const DraggableTableRow = memo(DraggableTableRowComponent, areDraggableTableRowPropsEqual)
