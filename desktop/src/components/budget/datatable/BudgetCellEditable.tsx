import { useState } from 'react'
import { MoreHorizontal } from 'lucide-react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { CurrencyInput } from '@/components/ui/currency-input'
import { FinancialValueDisplay } from '@/components/ui/financial-value-display'
import { apiClient } from '@/lib/api'
import { formatAmount } from '@/lib/formatters'
import { useLedgerFormat } from '@/hooks/useLedgerFormat'
import { useLedgerContext } from '@/hooks/useLedgerContext'
import type { BudgetRowData, BudgetTableRow } from './BudgetTableTransform'

interface BudgetCellEditableProps {
  rowData: BudgetTableRow
  budgetData: BudgetRowData
  formatCurrency?: (amount: number) => string
  isFirstMonth: boolean
  onBudgetUpdate?: (categoryId: string, year: number, month: number, amount: number) => void
  isUpdating?: boolean
  onStartUpdating?: () => void
  onStopUpdating?: () => void
}

export function BudgetCellEditable({
  rowData,
  budgetData,
  formatCurrency: _formatCurrency,
  onBudgetUpdate,
  isUpdating = false,
  onStartUpdating,
  onStopUpdating,
}: BudgetCellEditableProps) {
  const [isEditing, setIsEditing] = useState(false)
  const [budgetedInput, setBudgetedInput] = useState('')
  const [originalValue, setOriginalValue] = useState(0)
  const [isCalculating, setIsCalculating] = useState(false)
  const [showHistoricalMenu, setShowHistoricalMenu] = useState(false)

  const ledgerId = useLedgerContext()
  const { numberFormat } = useLedgerFormat()

  const handleEditClick = () => {
    if (rowData.type === 'category' && rowData.category) {
      setIsEditing(true)
      setOriginalValue(budgetData.budgeted)
      setBudgetedInput(budgetData.budgeted !== 0 ? budgetData.budgeted.toString() : '')
    }
  }

  const handleSave = () => {
    const amount = parseFloat(budgetedInput) || 0

    if (amount !== originalValue && rowData.category && onBudgetUpdate) {
      onBudgetUpdate(rowData.category.id, budgetData.year, budgetData.month, amount)
    }

    setIsEditing(false)
    setBudgetedInput('')
  }

  const handleCancel = () => {
    setIsEditing(false)
    setBudgetedInput('')
  }

  const handleKeyPress = (event: React.KeyboardEvent) => {
    if (event.key === 'Enter') {
      handleSave()
    } else if (event.key === 'Escape') {
      handleCancel()
    }
  }

  const handleHistoricalCalculation = async (calculationType: string) => {
    if (!rowData.category || !ledgerId) return

    setIsCalculating(true)
    onStartUpdating?.()

    try {
      const data = await apiClient.calculateHistoricalBudget(
        ledgerId,
        rowData.category.id,
        calculationType,
        budgetData.year,
        budgetData.month,
      )

      if (onBudgetUpdate && data.calculated_amount !== budgetData.budgeted) {
        onBudgetUpdate(rowData.category.id, budgetData.year, budgetData.month, data.calculated_amount ?? 0)
      } else {
        onStopUpdating?.()
      }

      setShowHistoricalMenu(false)
    } catch (error) {
      console.error('Error calculating historical value:', error)
      onStopUpdating?.()
    } finally {
      setIsCalculating(false)
    }
  }

  return (
    <div className="min-w-0 w-full overflow-hidden text-right">
      <div className="px-1 grid grid-cols-3 gap-0.5">
        <div className="flex items-center justify-end relative group/budgeted">
          {rowData.type === 'category' ? (
            isEditing ? (
              <CurrencyInput
                value={isCalculating ? 'Loading...' : budgetedInput}
                onValueChange={setBudgetedInput}
                onKeyDown={handleKeyPress}
                onBlur={handleSave}
                className="w-full h-6 text-right text-xs text-slate-100 font-extralight focus-visible:ring-1 focus-visible:ring-purple-600 focus-visible:ring-offset-0"
                disabled={isCalculating}
                autoFocus
              />
            ) : (
              <>
                <button
                  onClick={handleEditClick}
                  className="hover:bg-slate-800 py-0.5 rounded transition-colors w-full text-xs text-right"
                >
                  <span className="text-slate-300 font-extralight font-mono tabular-nums">
                    {formatAmount(budgetData.budgeted, numberFormat)}
                  </span>
                </button>

                <Popover open={showHistoricalMenu} onOpenChange={setShowHistoricalMenu}>
                  <PopoverTrigger asChild>
                    <button
                      className={`absolute top-1/2 -translate-y-1/2 left-0 w-4 h-4 bg-slate-900 hover:bg-slate-900 rounded-full flex items-center justify-center text-slate-400 hover:text-slate-100 transition-colors cursor-pointer ${showHistoricalMenu ? 'opacity-100' : 'opacity-0 group-hover/budgeted:opacity-100'}`}
                      onClick={(event) => event.stopPropagation()}
                    >
                      <MoreHorizontal className="w-2.5 h-2.5" />
                    </button>
                  </PopoverTrigger>
                  <PopoverContent className="w-48 px-1 py-2 z-50">
                    <div className="space-y-0.5">
                      <div className="px-2 text-xs font-medium text-slate-400 uppercase tracking-wide">
                        Assign by Budget
                      </div>
                      <button onClick={() => handleHistoricalCalculation('budgeted_last_month')} disabled={isCalculating} className="w-full text-left text-xs px-2 py-1 hover:bg-slate-800 hover:text-slate-100 rounded text-slate-100 disabled:opacity-50">Assigned Last Month</button>
                      <button onClick={() => handleHistoricalCalculation('avg_budgeted_3m')} disabled={isCalculating} className="w-full text-left text-xs px-2 py-1 hover:bg-slate-800 hover:text-slate-100 rounded text-slate-100 disabled:opacity-50">Average Last 3 Months</button>
                      <button onClick={() => handleHistoricalCalculation('avg_budgeted_6m')} disabled={isCalculating} className="w-full text-left text-xs px-2 py-1 hover:bg-slate-800 hover:text-slate-100 rounded text-slate-100 disabled:opacity-50">Average Last 6 Months</button>
                      <hr className="border-slate-700 mt-1 mb-2" />
                      <div className="px-2 text-xs font-medium text-slate-400 uppercase tracking-wide">
                        Assign by Spent
                      </div>
                      <button onClick={() => handleHistoricalCalculation('spent_last_month')} disabled={isCalculating} className="w-full text-left text-xs px-2 py-1 hover:bg-slate-800 hover:text-slate-100 rounded text-slate-100 disabled:opacity-50">Spent Last Month</button>
                      <button onClick={() => handleHistoricalCalculation('avg_spent_3m')} disabled={isCalculating} className="w-full text-left text-xs px-2 py-1 hover:bg-slate-800 hover:text-slate-100 rounded text-slate-100 disabled:opacity-50">Average Last 3 Months</button>
                      <button onClick={() => handleHistoricalCalculation('avg_spent_6m')} disabled={isCalculating} className="w-full text-left text-xs px-2 py-1 hover:bg-slate-800 hover:text-slate-100 rounded text-slate-100 disabled:opacity-50">Average Last 6 Months</button>
                      <hr className="border-slate-700 mt-1 mb-1" />
                      <button onClick={() => handleHistoricalCalculation('match_spending')} disabled={isCalculating} className="w-full text-left text-xs px-2 py-1 hover:bg-slate-800 hover:text-slate-100 rounded text-slate-100 disabled:opacity-50">Match Spending</button>
                      <button onClick={() => handleHistoricalCalculation('zero_out_balance')} disabled={isCalculating} className="w-full text-left text-xs px-2 py-1 hover:bg-slate-800 hover:text-slate-100 rounded text-slate-100 disabled:opacity-50">Zero Out Balance</button>
                      <button onClick={() => handleHistoricalCalculation('reset_to_zero')} disabled={isCalculating} className="w-full text-left text-xs px-2 py-1 hover:bg-slate-800 hover:text-slate-100 rounded text-slate-100 disabled:opacity-50">Reset Budgeted Amount</button>
                    </div>
                  </PopoverContent>
                </Popover>
              </>
            )
          ) : (
            <div className="py-0.5 w-full text-right text-xs">
              <FinancialValueDisplay value={budgetData.budgeted} showSymbol={false} className="font-extralight" />
            </div>
          )}
        </div>

        <div className="py-0.5 text-right text-xs font-mono tabular-nums font-extralight text-slate-300">
          {formatAmount(budgetData.activity, numberFormat)}
        </div>

        <div className="py-0.5 pr-px text-right text-xs">
          <FinancialValueDisplay
            value={budgetData.available}
            showSymbol={false}
            className={isUpdating ? 'font-extralight animate-pulse opacity-70' : 'font-extralight'}
          />
        </div>
      </div>
    </div>
  )
}
