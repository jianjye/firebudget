import { useEffect, useMemo, useState } from 'react'
import { Eye, EyeOff, Search } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { useCategoryMutations, useHiddenCategoriesManagement } from '@/hooks/useCategories'
import type { CategoryGroup } from '@/types'

interface HiddenCategoriesModalProps {
  isOpen: boolean
  onClose: () => void
  year?: number
  month?: number
  categoryGroups?: CategoryGroup[]
}

export function HiddenCategoriesModal({ isOpen, onClose, categoryGroups }: HiddenCategoriesModalProps) {
  const [searchQuery, setSearchQuery] = useState('')
  const [localChanges, setLocalChanges] = useState<Record<string, boolean>>({})
  const [selectedItems, setSelectedItems] = useState<Set<string>>(new Set())
  const [isSaving, setIsSaving] = useState(false)

  const { hiddenGroups: hiddenDataGroups, hiddenCategories, isLoading } = useHiddenCategoriesManagement()

  const hiddenData = useMemo(
    () => ({
      hidden_groups: hiddenDataGroups || [],
      individual_categories: hiddenCategories || [],
    }),
    [hiddenDataGroups, hiddenCategories],
  )

  const preloadedHiddenData = useMemo(() => {
    if (!categoryGroups?.length) return null

    const groupMap = new Map(categoryGroups.map((group) => [group.id, group]))
    const allCategories = categoryGroups.flatMap((group) => group.categories || [])

    const hiddenGroups = categoryGroups
      .filter((group) => group.is_hidden)
      .map((group) => ({
        ...group,
        categories: group.categories || [],
      }))

    const individualHiddenCategories = allCategories
      .filter((category) => {
        const parentGroup = groupMap.get(category.group_id)
        return category.is_hidden && !parentGroup?.is_hidden
      })
      .map((category) => {
        const parentGroup = groupMap.get(category.group_id)
        return {
          ...category,
          group_name: parentGroup?.name || 'Unknown Group',
        }
      })

    return {
      hidden_groups: hiddenGroups,
      individual_categories: individualHiddenCategories,
    }
  }, [categoryGroups])

  const { updateCategoriesVisibility } = useCategoryMutations()

  useEffect(() => {
    if (!isOpen) {
      setLocalChanges({})
      setSelectedItems(new Set())
      setSearchQuery('')
    }
  }, [isOpen])

  const handleSwitchChange = (id: string, type: 'category' | 'group', currentlyHidden: boolean) => {
    setLocalChanges((prev) => ({
      ...prev,
      [`${type}_${id}`]: !currentlyHidden,
    }))
  }

  const getEffectiveHiddenState = (id: string, type: 'category' | 'group', originalState: boolean | undefined) => {
    const key = `${type}_${id}`
    return Object.prototype.hasOwnProperty.call(localChanges, key) ? localChanges[key] : (originalState ?? false)
  }

  const handleSelectItem = (id: string, type: 'category' | 'group', checked: boolean) => {
    const key = `${type}_${id}`
    const next = new Set(selectedItems)
    if (checked) next.add(key)
    else next.delete(key)
    setSelectedItems(next)
  }

  const handleSelectAll = () => {
    if (!effectiveHiddenData) return
    const allItems = new Set<string>()
    effectiveHiddenData.hidden_groups.forEach((group) => {
      allItems.add(`group_${group.id}`)
      group.categories.forEach((category) => allItems.add(`category_${category.id}`))
    })
    effectiveHiddenData.individual_categories.forEach((category) => allItems.add(`category_${category.id}`))
    setSelectedItems(allItems)
  }

  const handleDeselectAll = () => setSelectedItems(new Set())

  const handleMakeSelectedVisible = () => {
    const changes: Record<string, boolean> = {}
    selectedItems.forEach((item) => {
      changes[item] = false
    })
    setLocalChanges((prev) => ({ ...prev, ...changes }))
    setSelectedItems(new Set())
  }

  const handleMakeSelectedHidden = () => {
    const changes: Record<string, boolean> = {}
    selectedItems.forEach((item) => {
      changes[item] = true
    })
    setLocalChanges((prev) => ({ ...prev, ...changes }))
    setSelectedItems(new Set())
  }

  const handleSave = async () => {
    if (isSaving) return

    const changes: Array<{ id: string; type: 'category' | 'group'; is_hidden: boolean }> = []
    Object.entries(localChanges).forEach(([key, isHidden]) => {
      const [type, id] = key.split('_')
      changes.push({
        id,
        type: type as 'category' | 'group',
        is_hidden: isHidden,
      })
    })

    if (changes.length > 0) {
      setIsSaving(true)
      try {
        await updateCategoriesVisibility(changes)
        setLocalChanges({})
        setSelectedItems(new Set())
        onClose()
      } catch (error) {
        console.error('Failed to save visibility changes:', error)
      } finally {
        setIsSaving(false)
      }
    } else {
      onClose()
    }
  }

  const hasChanges = Object.keys(localChanges).length > 0
  const hasSelections = selectedItems.size > 0
  const effectiveHiddenData = preloadedHiddenData || hiddenData
  const finalIsLoading = !effectiveHiddenData && isLoading

  const filterBySearch = (name: string) => {
    if (!searchQuery.trim()) return true
    return name.toLowerCase().includes(searchQuery.toLowerCase())
  }

  if (finalIsLoading) {
    return (
      <Dialog open={isOpen} onOpenChange={onClose}>
        <DialogContent className="sm:max-w-[600px] bg-slate-800 border">
          <DialogHeader>
            <DialogTitle className="text-slate-100">Hidden Categories Management</DialogTitle>
            <DialogDescription className="text-slate-400">
              Loading hidden categories data...
            </DialogDescription>
          </DialogHeader>
          <div className="flex justify-center items-center p-8">
            <div className="flex items-center gap-3">
              <div className="w-6 h-6 border-2 border-purple-800 border-t-purple-500 rounded-full animate-spin" />
              <span className="text-slate-400">Loading hidden categories...</span>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    )
  }

  return (
    <Dialog open={isOpen} onOpenChange={onClose}>
      <DialogContent className="sm:max-w-[700px] max-h-[80vh] bg-slate-800 border">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-slate-100">
            <EyeOff className="w-5 h-5" />
            Hidden Categories
          </DialogTitle>
          <DialogDescription className="text-slate-400">
            Manage visibility of your hidden categories and groups
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 w-4 h-4 text-slate-400" />
            <Input
              placeholder="Search hidden categories..."
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              className="pl-10"
            />
          </div>

          {effectiveHiddenData && (effectiveHiddenData.hidden_groups.length > 0 || effectiveHiddenData.individual_categories.length > 0) && (
            <div className="flex items-center justify-between p-3 bg-slate-900 rounded-lg">
              <div className="flex items-center gap-2">
                <Button variant="outline" size="sm" onClick={handleSelectAll}>Select All</Button>
                <Button variant="outline" size="sm" onClick={handleDeselectAll} disabled={!hasSelections}>Deselect All</Button>
              </div>
              {hasSelections && (
                <div className="flex items-center gap-2">
                  <Button variant="outline" size="sm" onClick={handleMakeSelectedHidden}>
                    <EyeOff className="w-4 h-4" />
                    Hide Selected
                  </Button>
                  <Button size="sm" onClick={handleMakeSelectedVisible}>
                    <Eye className="w-4 h-4" />
                    Show Selected
                  </Button>
                </div>
              )}
            </div>
          )}

          <div className="max-h-[400px] overflow-y-auto space-y-4 pr-2">
            {effectiveHiddenData?.hidden_groups && effectiveHiddenData.hidden_groups.length > 0 && (
              <div className="space-y-3">
                <h3 className="text-sm font-medium text-slate-100">Hidden Groups:</h3>
                {effectiveHiddenData.hidden_groups
                  .filter((group) => filterBySearch(group.name))
                  .map((group) => {
                    const groupKey = `group_${group.id}`
                    const isGroupSelected = selectedItems.has(groupKey)
                    const effectiveHiddenState = getEffectiveHiddenState(group.id, 'group', group.is_hidden)
                    return (
                      <div key={group.id} className="border border-slate-700 rounded-lg p-4 space-y-3">
                        <div className="flex items-center justify-between">
                          <div className="flex items-center gap-3">
                            <Checkbox
                              checked={isGroupSelected}
                              onCheckedChange={(checked) => handleSelectItem(group.id, 'group', checked === true)}
                              className="border-slate-700"
                            />
                            <div>
                              <h4 className="font-medium text-slate-100">{group.name}</h4>
                              <p className="text-sm text-slate-400">{group.categories.length} categories</p>
                            </div>
                          </div>
                          <div className="flex items-center gap-2">
                            <span className="text-sm text-slate-400">{effectiveHiddenState ? 'Hidden' : 'Visible'}</span>
                            <Switch
                              checked={effectiveHiddenState}
                              onCheckedChange={() => handleSwitchChange(group.id, 'group', effectiveHiddenState)}
                              aria-label={`Toggle visibility for ${group.name}`}
                            />
                          </div>
                        </div>

                        <div className="ml-6 space-y-2 border-l-2 border-slate-700 pl-4">
                          {group.categories.map((category) => {
                            const categoryKey = `category_${category.id}`
                            const isCategorySelected = selectedItems.has(categoryKey)
                            const effectiveCategoryHiddenState = getEffectiveHiddenState(category.id, 'category', category.is_hidden)

                            return (
                              <div key={category.id} className="flex items-center justify-between py-1">
                                <div className="flex items-center gap-3">
                                  <Checkbox
                                    checked={isCategorySelected}
                                    onCheckedChange={(checked) => handleSelectItem(category.id, 'category', checked === true)}
                                    className="border-slate-700"
                                  />
                                  <span className="text-slate-400">{category.name}</span>
                                </div>
                                <div className="flex items-center gap-2">
                                  <span className="text-sm text-slate-400">{effectiveCategoryHiddenState ? 'Hidden' : 'Visible'}</span>
                                  <Switch
                                    checked={effectiveCategoryHiddenState}
                                    onCheckedChange={() => handleSwitchChange(category.id, 'category', effectiveCategoryHiddenState)}
                                    aria-label={`Toggle visibility for ${category.name}`}
                                  />
                                </div>
                              </div>
                            )
                          })}
                        </div>
                      </div>
                    )
                  })}
              </div>
            )}

            {effectiveHiddenData?.individual_categories && effectiveHiddenData.individual_categories.length > 0 && (
              <div className="space-y-3">
                <h3 className="text-sm font-medium text-slate-100">Individual Hidden Categories:</h3>
                {effectiveHiddenData.individual_categories
                  .filter((category) => filterBySearch(category.name))
                  .map((category) => {
                    const categoryKey = `category_${category.id}`
                    const isCategorySelected = selectedItems.has(categoryKey)
                    const effectiveHiddenState = getEffectiveHiddenState(category.id, 'category', category.is_hidden)

                    return (
                      <div key={category.id} className="flex items-center justify-between p-3 border border-slate-700 rounded-lg">
                        <div className="flex items-center gap-3">
                          <Checkbox
                            checked={isCategorySelected}
                            onCheckedChange={(checked) => handleSelectItem(category.id, 'category', checked === true)}
                            className="border-slate-700"
                          />
                          <div>
                            <span className="text-slate-100 font-medium">{category.name}</span>
                            <p className="text-sm text-slate-400">from {category.group_name}</p>
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          <span className="text-sm text-slate-400">{effectiveHiddenState ? 'Hidden' : 'Visible'}</span>
                          <Switch
                            checked={effectiveHiddenState}
                            onCheckedChange={() => handleSwitchChange(category.id, 'category', effectiveHiddenState)}
                            aria-label={`Toggle visibility for ${category.name}`}
                          />
                        </div>
                      </div>
                    )
                  })}
              </div>
            )}

            {effectiveHiddenData && effectiveHiddenData.hidden_groups.length === 0 && effectiveHiddenData.individual_categories.length === 0 && (
              <div className="text-center py-8">
                <EyeOff className="w-12 h-12 text-slate-600 mx-auto mb-3" />
                <h3 className="text-slate-400 font-medium">No Hidden Categories</h3>
                <p className="text-slate-400 text-sm">All your categories are currently visible</p>
              </div>
            )}
          </div>

          <div className="flex justify-between items-center pt-4 border-t border-slate-700">
            <div className="text-sm text-slate-400">
              {hasChanges && `${Object.keys(localChanges).length} unsaved changes`}
            </div>
            <div className="flex gap-3">
              <Button variant="outline" onClick={onClose} disabled={isSaving}>
                Cancel
              </Button>
              <Button onClick={handleSave} disabled={isSaving}>
                {isSaving ? 'Saving...' : 'Save Changes'}
              </Button>
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
