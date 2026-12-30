import { useState } from 'react'
import { Check, Plus, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useCategoryMutations } from '@/hooks/useCategories'

interface CategoryCreatePopoverProps {
  groupId: string
  groupName?: string
  onSuccess?: () => void
}

export function CategoryCreatePopover({
  groupId,
  groupName = 'Category Group',
  onSuccess,
}: CategoryCreatePopoverProps) {
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const [isLoading, setIsLoading] = useState(false)
  const { createCategory } = useCategoryMutations()

  const handleSave = async () => {
    if (name.trim() && !isLoading) {
      setIsLoading(true)
      try {
        await createCategory({
          name: name.trim(),
          group_id: groupId,
        })
        setOpen(false)
        setName('')
        onSuccess?.()
      } catch (error) {
        console.error('Failed to create category:', error)
      } finally {
        setIsLoading(false)
      }
    }
  }

  const handleCancel = () => {
    setName('')
    setOpen(false)
  }

  const handleOpen = (isOpen: boolean) => {
    setOpen(isOpen)
    if (isOpen) setName('')
  }

  const handleKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'Enter') {
      event.preventDefault()
      event.stopPropagation()
      handleSave()
    } else if (event.key === 'Escape') {
      handleCancel()
    }
  }

  return (
    <Popover open={open} onOpenChange={handleOpen}>
      <PopoverTrigger asChild>
        <button
          className="p-0.5 border border-slate-600 rounded text-slate-400 hover:bg-slate-900 hover:border-slate-500 hover:text-slate-200 transition-colors cursor-pointer"
          title="Add Category"
        >
          <Plus className="w-3 h-3" />
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-80 bg-slate-900 border shadow-xl" side="right" align="start">
        <div className="space-y-3">
          <div>
            <div className="text-sm text-slate-300 mb-2">
              Add category to {groupName}
            </div>
            <Input
              id="name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              onKeyDown={handleKeyDown}
              placeholder="Enter category name"
              autoFocus
              autoComplete="off"
              data-1p-ignore="true"
              disabled={isLoading}
            />
          </div>

          <div className="flex gap-2 justify-end">
            <Button
              size="sm"
              variant="outline"
              onClick={handleCancel}
              disabled={isLoading}
              className="flex items-center gap-1 border-slate-600 text-slate-300 hover:bg-slate-900 hover:border-slate-500"
            >
              <X className="w-3 h-3" />
              Cancel
            </Button>
            <Button
              size="sm"
              onClick={handleSave}
              disabled={!name.trim() || isLoading}
              className="flex items-center gap-1 bg-purple-700 hover:bg-purple-800 text-white"
            >
              {isLoading ? (
                <>
                  <div className="w-3 h-3 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                  Adding...
                </>
              ) : (
                <>
                  <Check className="w-3 h-3" />
                  Add Category
                </>
              )}
            </Button>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  )
}
