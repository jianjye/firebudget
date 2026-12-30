import { useState } from 'react'
import { Check, Search } from 'lucide-react'
import { useCategoriesWithGroups } from '@/hooks/useCategories'
import { groupCategoriesForPicker } from '@/lib/categoryPickerGroups'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'

interface BulkCategorizePopoverProps {
  onCategorize: (categoryId: string) => void
  children: React.ReactNode
}

export function BulkCategorizePopover({
  onCategorize,
  children,
}: BulkCategorizePopoverProps) {
  const [open, setOpen] = useState(false)
  const [searchTerm, setSearchTerm] = useState('')
  const { categories: categoriesArray = [] } = useCategoriesWithGroups()

  const query = searchTerm.toLowerCase()
  const filteredGroups = groupCategoriesForPicker(categoriesArray.filter((category) => !category.is_hidden))
    .map((group) => ({
      ...group,
      categories: group.categories.filter(
        (category) =>
          category.name.toLowerCase().includes(query) ||
          group.groupName.toLowerCase().includes(query),
      ),
    }))
    .filter((group) => group.categories.length > 0)

  const handleCategorySelect = (categoryId: string) => {
    onCategorize(categoryId)
    setOpen(false)
    setSearchTerm('')
  }

  const handleOpenChange = (nextOpen: boolean) => {
    setOpen(nextOpen)
    if (!nextOpen) {
      setSearchTerm('')
    }
  }

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent className="w-64 p-0 border border-slate-700" align="center" side="top" sideOffset={6}>
        <div className="flex flex-col">
          <div className="p-2 border-b border-slate-700">
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
              <Input
                placeholder="Search categories..."
                value={searchTerm}
                onChange={(event) => setSearchTerm(event.target.value)}
                className="pl-9 h-8"
                autoFocus
              />
            </div>
          </div>

          <div className="max-h-64 overflow-y-auto">
            <div className="p-2 space-y-2">
              {filteredGroups.map(({ key, groupName, categories }) => (
                <div key={key}>
                  <Label className="text-xs font-medium text-slate-400 mb-1 block px-2">
                    {groupName.toUpperCase()}
                  </Label>
                  <div className="space-y-0.5">
                    {categories.map((category) => (
                      <button
                        key={category.id}
                        type="button"
                        onClick={() => handleCategorySelect(category.id)}
                        className="w-full text-left px-2 py-1 rounded text-sm text-slate-100 hover:bg-slate-800 hover:text-slate-100 transition-colors flex items-center justify-between group"
                      >
                        <span>{category.name}</span>
                        <Check className="h-3.5 w-3.5 text-purple-400 opacity-0 group-hover:opacity-100 transition-opacity" />
                      </button>
                    ))}
                  </div>
                </div>
              ))}

              {filteredGroups.length === 0 && (
                <div className="text-center py-4 text-slate-400 text-sm">
                  No categories found
                </div>
              )}
            </div>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  )
}
