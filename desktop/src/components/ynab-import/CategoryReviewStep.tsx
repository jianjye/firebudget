import { useMemo } from 'react'
import { Eye, EyeOff, Info } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { cn } from '@/lib/utils'
import type { YnabParsedCategoryGroup, YnabParsedCategory } from '@/types'

interface CategoryReviewStepProps {
  categoryGroups: YnabParsedCategoryGroup[]
  categories: YnabParsedCategory[]
  onComplete: () => void
  onBack: () => void
}

interface GroupedCategories {
  group: YnabParsedCategoryGroup
  categories: YnabParsedCategory[]
}

function sortHiddenLast<T extends { is_hidden: boolean }>(items: T[]): T[] {
  return [...items].sort((a, b) => Number(a.is_hidden) - Number(b.is_hidden))
}

export function CategoryReviewStep({
  categoryGroups,
  categories,
  onComplete,
  onBack,
}: CategoryReviewStepProps) {
  const groupedCategories = useMemo(() => {
    const groups: GroupedCategories[] = []

    for (const group of sortHiddenLast(categoryGroups)) {
      groups.push({
        group,
        categories: sortHiddenLast(
          categories.filter((category) => category.group_name === group.name),
        ),
      })
    }

    return groups
  }, [categoryGroups, categories])

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-semibold text-slate-100 mb-2">
          Review Categories
        </h2>
        <p className="text-slate-400 text-sm">
          Your YNAB categories will be imported as shown below. Hidden categories
          are indicated with a muted style.
        </p>
      </div>

      <Alert className="bg-slate-800 border-slate-700">
        <Info className="h-4 w-4 text-sky-400" />
        <AlertDescription className="text-slate-300 text-sm">
          Credit Card Payments category group will be skipped (handled automatically
          by account transfers).
        </AlertDescription>
      </Alert>

      <div className="space-y-4">
        {groupedCategories.map(({ group, categories: groupCategories }) => (
          <CategoryGroupCard
            key={group.name}
            group={group}
            categories={groupCategories}
          />
        ))}
      </div>

      <div className="flex justify-between">
        <Button variant="ghost" onClick={onBack}>
          Back
        </Button>
        <Button onClick={onComplete}>Continue</Button>
      </div>
    </div>
  )
}

function CategoryGroupCard({
  group,
  categories,
}: {
  group: YnabParsedCategoryGroup
  categories: YnabParsedCategory[]
}) {
  return (
    <div
      className={cn(
        'bg-slate-800 rounded-lg p-3',
        group.is_hidden && 'opacity-90',
      )}
    >
      <div className="flex items-center gap-2 mb-2">
        {group.is_hidden ? (
          <EyeOff className="h-3.5 w-3.5 text-slate-500" />
        ) : (
          <Eye className="h-3.5 w-3.5 text-slate-400" />
        )}
        <h3
          className={cn(
            'text-sm font-medium',
            group.is_hidden ? 'text-slate-500' : 'text-slate-100',
          )}
        >
          {group.name}
        </h3>
        <span className="text-xs text-slate-500">
          ({categories.length} categories)
        </span>
      </div>

      <div className="flex flex-wrap gap-1.5 pl-5">
        {categories.map((category) => (
          <span
            key={`${category.group_name}:${category.name}`}
            className={cn(
              'text-xs px-2 py-0.5 rounded',
              category.is_hidden
                ? 'bg-slate-700 text-slate-500'
                : 'bg-slate-700 text-slate-300',
            )}
          >
            {category.name}
            {category.is_hidden && (
              <EyeOff className="h-2.5 w-2.5 inline ml-1 opacity-90" />
            )}
          </span>
        ))}
      </div>
    </div>
  )
}
