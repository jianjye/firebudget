import { cn } from '@/lib/utils'
import type { BudgetTableRow } from './BudgetTableTransform'

interface BudgetTableRowClassOptions {
  rowData: BudgetTableRow
  categoryIndex: number
  isHidden?: boolean
  isBeingDragged?: boolean
  isPrimaryDragged?: boolean
  canHover?: boolean
  isProcessing?: boolean
  isQueued?: boolean
}

export function getBudgetTableRowClass({
  rowData,
  categoryIndex,
  isHidden = false,
  isBeingDragged = false,
  isPrimaryDragged = false,
  canHover = true,
  isProcessing = false,
  isQueued = false,
}: BudgetTableRowClassOptions) {
  return cn(
    'grid border-b border-slate-800 transition-colors duration-150 bg-slate-900/30',
    rowData.type === 'group' && 'bg-slate-800/80 border-slate-700/50',
    rowData.type === 'category' && categoryIndex % 2 === 0 && 'bg-slate-900',
    canHover && 'hover:bg-slate-800',
    isBeingDragged && 'opacity-40',
    isPrimaryDragged && 'ring-2 ring-purple-500',
    isHidden && 'opacity-50',
    isProcessing && 'bg-sky-950 border-l-2 border-l-sky-500',
    isQueued && 'bg-amber-950 border-l-2 border-l-amber-500',
  )
}
