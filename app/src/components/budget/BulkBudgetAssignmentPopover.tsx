import { useState } from 'react'
import { MoreHorizontal } from 'lucide-react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { apiClient } from '@/lib/api'
import { useLedgerContext } from '@/hooks/useLedgerContext'
import type { BulkBudgetResult } from '@/types'

interface BulkBudgetAssignmentPopoverProps {
  year: number
  month: number
  onBulkUpdate?: (result: BulkBudgetResult) => void
}

export function BulkBudgetAssignmentPopover({
  year,
  month,
  onBulkUpdate,
}: BulkBudgetAssignmentPopoverProps) {
  const [isOpen, setIsOpen] = useState(false)
  const [isCalculating, setIsCalculating] = useState(false)
  const [showConfirmation, setShowConfirmation] = useState<string | null>(null)
  const ledgerId = useLedgerContext()

  const handleBulkCalculation = async (calculationType: string) => {
    if (!ledgerId) return

    setIsCalculating(true)
    try {
      const result = await apiClient.bulkCalculateHistorical(ledgerId, calculationType, year, month)
      onBulkUpdate?.(result)
      setIsOpen(false)
      setShowConfirmation(null)
    } catch (error) {
      console.error('Error in bulk budget assignment:', error)
    } finally {
      setIsCalculating(false)
    }
  }

  const getCalculationLabel = (calculationType: string) => {
    switch (calculationType) {
      case 'reset_to_zero':
        return 'Reset Budgeted Amounts'
      case 'match_spending':
        return 'Match Spending'
      case 'zero_out_balance':
        return 'Zero Out Balance'
      case 'budgeted_last_month':
        return 'Assigned Last Month'
      case 'avg_budgeted_3m':
        return 'Average Budgeted Last 3 Months'
      case 'avg_budgeted_6m':
        return 'Average Budgeted Last 6 Months'
      case 'spent_last_month':
        return 'Spent Last Month'
      case 'avg_spent_3m':
        return 'Average Spent Last 3 Months'
      case 'avg_spent_6m':
        return 'Average Spent Last 6 Months'
      default:
        return calculationType
    }
  }

  if (showConfirmation) {
    return (
      <Popover open={isOpen} onOpenChange={setIsOpen}>
        <PopoverTrigger asChild>
          <button
            className="w-4 h-4 bg-slate-900 hover:bg-slate-900 rounded-full flex items-center justify-center text-slate-400 hover:text-slate-100 transition-colors cursor-pointer -translate-y-0.5"
            disabled={isCalculating}
          >
            <MoreHorizontal className="w-2.5 h-2.5" />
          </button>
        </PopoverTrigger>
        <PopoverContent className="w-64 p-3 bg-slate-900 border-slate-700 z-50">
          <div className="space-y-3">
            <div className="text-sm font-medium text-slate-100">
              {getCalculationLabel(showConfirmation)}
            </div>
            <div className="text-xs text-slate-400 -mt-2">
              Apply to all categories for{' '}
              {new Date(year, month - 1).toLocaleDateString('en-US', { month: 'long', year: 'numeric' })}?
              {showConfirmation === 'zero_out_balance' && ' Unspent balances return to Ready to Assign.'}
            </div>
            <div className="flex gap-2">
              <button
                onClick={() => {
                  setShowConfirmation(null)
                  setIsOpen(false)
                }}
                disabled={isCalculating}
                className="flex-1 px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-100 text-xs rounded disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                onClick={() => handleBulkCalculation(showConfirmation)}
                disabled={isCalculating}
                className="flex-1 px-3 py-1.5 bg-purple-700 hover:bg-purple-600 text-white text-xs rounded disabled:opacity-50"
              >
                {isCalculating ? 'Applying...' : 'Apply'}
              </button>
            </div>
          </div>
        </PopoverContent>
      </Popover>
    )
  }

  return (
    <Popover open={isOpen} onOpenChange={setIsOpen}>
      <PopoverTrigger asChild>
        <button
          className="w-4 h-4 bg-slate-900 hover:bg-slate-900 rounded-full flex items-center justify-center text-slate-400 hover:text-slate-100 transition-colors cursor-pointer -translate-y-0.5"
          disabled={isCalculating}
        >
          <MoreHorizontal className="w-2.5 h-2.5" />
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-48 px-1 py-2 bg-slate-900 border-slate-700 z-50">
        <div className="space-y-0.5">
          <div className="px-2 text-xs font-medium text-slate-400 uppercase tracking-wide">
            Assign by Budgeted
          </div>
          <button
            onClick={() => setShowConfirmation('budgeted_last_month')}
            disabled={isCalculating}
            className="w-full text-left text-xs px-2 py-1 hover:bg-slate-800 hover:text-slate-100 rounded text-slate-100 disabled:opacity-50"
          >
            Assigned Last Month
          </button>
          <button
            onClick={() => setShowConfirmation('avg_budgeted_3m')}
            disabled={isCalculating}
            className="w-full text-left text-xs px-2 py-1 hover:bg-slate-800 hover:text-slate-100 rounded text-slate-100 disabled:opacity-50"
          >
            Average Last 3 Months
          </button>
          <button
            onClick={() => setShowConfirmation('avg_budgeted_6m')}
            disabled={isCalculating}
            className="w-full text-left text-xs px-2 py-1 hover:bg-slate-800 hover:text-slate-100 rounded text-slate-100 disabled:opacity-50"
          >
            Average Last 6 Months
          </button>

          <hr className="border-slate-700 mt-1 mb-2" />

          <div className="px-2 text-xs font-medium text-slate-400 uppercase tracking-wide">
            Assign by Spent
          </div>
          <button
            onClick={() => setShowConfirmation('spent_last_month')}
            disabled={isCalculating}
            className="w-full text-left text-xs px-2 py-1 hover:bg-slate-800 hover:text-slate-100 rounded text-slate-100 disabled:opacity-50"
          >
            Spent Last Month
          </button>
          <button
            onClick={() => setShowConfirmation('avg_spent_3m')}
            disabled={isCalculating}
            className="w-full text-left text-xs px-2 py-1 hover:bg-slate-800 hover:text-slate-100 rounded text-slate-100 disabled:opacity-50"
          >
            Average Last 3 Months
          </button>
          <button
            onClick={() => setShowConfirmation('avg_spent_6m')}
            disabled={isCalculating}
            className="w-full text-left text-xs px-2 py-1 hover:bg-slate-800 hover:text-slate-100 rounded text-slate-100 disabled:opacity-50"
          >
            Average Last 6 Months
          </button>

          <hr className="border-slate-700 mt-1 mb-1" />

          <button
            onClick={() => setShowConfirmation('match_spending')}
            disabled={isCalculating}
            className="w-full text-left text-xs px-2 py-1 hover:bg-slate-800 hover:text-slate-100 rounded text-slate-100 disabled:opacity-50"
          >
            Match Spending
          </button>
          <button
            onClick={() => setShowConfirmation('zero_out_balance')}
            disabled={isCalculating}
            className="w-full text-left text-xs px-2 py-1 hover:bg-slate-800 hover:text-slate-100 rounded text-slate-100 disabled:opacity-50"
          >
            Zero Out Balance
          </button>
          <button
            onClick={() => setShowConfirmation('reset_to_zero')}
            disabled={isCalculating}
            className="w-full text-left text-xs px-2 py-1 hover:bg-slate-800 hover:text-slate-100 rounded text-slate-100 disabled:opacity-50"
          >
            Reset Budgeted Amounts
          </button>
        </div>
      </PopoverContent>
    </Popover>
  )
}
