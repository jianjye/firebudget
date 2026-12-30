import { useCallback, useMemo } from 'react'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { useRowSelectKeyboard } from '@/hooks/useRowSelectKeyboard'
import { groupCategoriesForPicker } from '@/lib/categoryPickerGroups'
import type { Category } from '@/types'

interface CategoryCellEditableProps {
  value: string
  onChange: (value: string) => void
  categories: Array<Category & { group_name?: string }>
  error?: string
  disabled?: boolean
  isTransfer?: boolean
}

export function CategoryCellEditable({
  value,
  onChange,
  categories,
  error,
  disabled = false,
  isTransfer = false,
}: CategoryCellEditableProps) {
  const { isOpen, setIsOpen, closeAfterPick, triggerProps, contentProps } = useRowSelectKeyboard(onChange)

  const groupedCategories = useMemo(() => groupCategoriesForPicker(categories), [categories])

  const handleValueChange = useCallback((newValue: string) => {
    onChange(newValue)
    closeAfterPick()
  }, [closeAfterPick, onChange])

  if (isTransfer) {
    const selectedCategory = categories.find((category) => category.id === value)
    const displayText = selectedCategory && !selectedCategory.is_system_category
      ? selectedCategory.name
      : 'Account Activity: Transfer'

    return (
      <div className="w-full min-w-0 space-y-1">
        <div
          className={`flex items-center px-1.5 py-2 text-xs h-8 w-full rounded-md border ${
            error
              ? 'border-red-500 bg-red-950 text-red-400'
              : 'border-slate-700 bg-slate-950 text-slate-400'
          }`}
          title={selectedCategory && !selectedCategory.is_system_category
            ? "Loan payments are automatically assigned to the loan's payment category from your budget"
            : 'Transfer category is automatically assigned for account-to-account transfers'}
        >
          <span className="text-slate-400">{displayText}</span>
        </div>
        {error && <div className="text-xs text-red-400">{error}</div>}
      </div>
    )
  }

  return (
    <div className="w-full min-w-0 space-y-1">
      <Select
        value={value || ''}
        onValueChange={handleValueChange}
        open={isOpen}
        onOpenChange={setIsOpen}
        disabled={disabled}
      >
        <SelectTrigger
          {...triggerProps}
          className={`text-sm h-8 w-full px-1.5 ${error ? 'border-red-500 bg-red-950 text-red-400' : ''}`}>
          <SelectValue placeholder="Select category" />
        </SelectTrigger>
        <SelectContent
          className="max-h-64 bg-slate-900 border-slate-600 data-[side=bottom]:translate-y-2"
          {...contentProps}
        >
          {groupedCategories.map(({ key, groupName, categories: groupCategories }) => (
            <div key={key} className="px-0.5">
              <div className="px-2 py-1 text-[10px] font-medium uppercase tracking-[0.08em] text-slate-400">{groupName}</div>
              {groupCategories.map((category) => (
                <SelectItem
                  key={category.id}
                  value={category.id}
                  data-value={category.id}
                  className="px-2 py-1 pr-8 text-sm text-slate-300 hover:bg-slate-700 focus:bg-slate-700 [&>span:first-child]:left-auto [&>span:first-child]:right-2"
                >
                  {category.name}
                </SelectItem>
              ))}
            </div>
          ))}
        </SelectContent>
      </Select>
      {error && <div className="text-xs text-red-400">{error}</div>}
    </div>
  )
}
