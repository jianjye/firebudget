import { useState, useCallback, useMemo, memo } from 'react'
import { Banknote, CreditCard, Handshake, Gem, AlertCircle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { cn } from '@/lib/utils'
import type { YnabParsedAccount, YnabParsedCategory, YnabAccountConfig } from '@/types'

interface AccountConfigStepProps {
  accounts: YnabParsedAccount[]
  categories: YnabParsedCategory[]
  onComplete: (configs: YnabAccountConfig[]) => void
  onBack: () => void
}

type AccountType = 'cash' | 'credit' | 'loan' | 'tracking'

interface AccountConfigState extends YnabParsedAccount {
  confirmedType: AccountType
  transferCategoryKey?: string
}

const ACCOUNT_TYPE_INFO: Record<
  AccountType,
  { label: string; icon: React.ReactNode; description: string }
> = {
  cash: {
    label: 'Cash',
    icon: <Banknote className="h-4 w-4" />,
    description: 'Checking, savings, money market accounts',
  },
  credit: {
    label: 'Credit',
    icon: <CreditCard className="h-4 w-4" />,
    description: 'Credit cards, lines of credit',
  },
  loan: {
    label: 'Loan',
    icon: <Handshake className="h-4 w-4" />,
    description: 'Mortgages, car loans, personal loans',
  },
  tracking: {
    label: 'Tracking',
    icon: <Gem className="h-4 w-4" />,
    description: 'Investment accounts, property values',
  },
}

function suggestCategoryKey(
  accountName: string,
  categories: YnabParsedCategory[],
): string | undefined {
  const lowerName = accountName.toLowerCase()
  const nameParts = lowerName.split(/\s+/)

  const match = categories.find(
    (category) =>
      lowerName.includes(category.name.toLowerCase()) ||
      category.name.toLowerCase().includes(nameParts[0]),
  )

  return match ? `${match.group_name}:${match.name}` : undefined
}

export function AccountConfigStep({
  accounts,
  categories,
  onComplete,
  onBack,
}: AccountConfigStepProps) {
  const [accountConfigs, setAccountConfigs] = useState<AccountConfigState[]>(() =>
    accounts.map((account) => ({
      ...account,
      confirmedType: account.detected_type,
      transferCategoryKey:
        account.detected_type === 'loan' || account.detected_type === 'tracking'
          ? suggestCategoryKey(account.name, categories)
          : undefined,
    })),
  )

  const handleTypeChange = useCallback((accountName: string, type: AccountType) => {
    setAccountConfigs((prev) =>
      prev.map((config) =>
        config.name === accountName
          ? {
              ...config,
              confirmedType: type,
              transferCategoryKey:
                type === 'loan' || type === 'tracking'
                  ? config.transferCategoryKey
                  : undefined,
            }
          : config,
      ),
    )
  }, [])

  const handleCategoryChange = useCallback((accountName: string, categoryKey: string) => {
    setAccountConfigs((prev) =>
      prev.map((config) =>
        config.name === accountName
          ? { ...config, transferCategoryKey: categoryKey }
          : config,
      ),
    )
  }, [])

  const incompleteAccounts = accountConfigs.filter(
    (config) =>
      (config.confirmedType === 'loan' || config.confirmedType === 'tracking') &&
      !config.transferCategoryKey,
  )

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-xl font-semibold text-slate-100 mb-2">
          Configure Accounts
        </h2>
        <p className="text-sm text-slate-300">
          Review the detected account types and make any corrections. Loan and
          tracking accounts require a payment category.
        </p>
      </div>

      <div className="space-y-2">
        {accountConfigs.map((config) => (
          <AccountRow
            key={config.name}
            config={config}
            categories={categories}
            onTypeChange={handleTypeChange}
            onCategoryChange={handleCategoryChange}
          />
        ))}
      </div>

      {incompleteAccounts.length > 0 && (
        <Alert className="bg-amber-950 border-amber-800">
          <AlertCircle className="h-4 w-4 text-amber-500" />
          <AlertDescription className="text-amber-200 text-sm">
            {incompleteAccounts.length} account(s) need a payment category
            assigned before continuing.
          </AlertDescription>
        </Alert>
      )}

      <div className="sticky bottom-0 z-10 -mx-6 -mb-6 flex justify-between rounded-b-xl border-t border-slate-700 bg-slate-900/95 px-6 py-4 shadow-[0_-8px_18px_rgba(2,6,23,0.45)] backdrop-blur">
        <Button variant="ghost" onClick={onBack}>
          Back
        </Button>
        <Button
          onClick={() =>
            onComplete(
              accountConfigs.map((config) => ({
                name: config.name,
                type: config.confirmedType,
                transfer_category_key: config.transferCategoryKey,
              })),
            )
          }
          disabled={incompleteAccounts.length > 0}
        >
          Continue
        </Button>
      </div>
    </div>
  )
}

interface AccountRowProps {
  config: AccountConfigState
  categories: YnabParsedCategory[]
  onTypeChange: (accountName: string, type: AccountType) => void
  onCategoryChange: (accountName: string, category: string) => void
}

const accountTypeItems = Object.entries(ACCOUNT_TYPE_INFO).map(([type, info]) => (
  <SelectItem
    key={type}
    value={type}
    className="text-slate-100 focus:bg-slate-700 focus:text-slate-100"
  >
    <div className="flex items-center gap-2">
      {info.icon}
      <span>{info.label}</span>
    </div>
  </SelectItem>
))

const AccountRow = memo(function AccountRow({
  config,
  categories,
  onTypeChange,
  onCategoryChange,
}: AccountRowProps) {
  const needsCategory =
    config.confirmedType === 'loan' || config.confirmedType === 'tracking'
  const hasCategory = !!config.transferCategoryKey

  const categoryItems = useMemo(
    () =>
      categories.map((category) => {
        const categoryKey = `${category.group_name}:${category.name}`
        return (
          <SelectItem
            key={categoryKey}
            value={categoryKey}
            className="text-slate-100 focus:bg-slate-700 focus:text-slate-100"
          >
            <span className="text-slate-400">{category.group_name} / </span>
            {category.name}
          </SelectItem>
        )
      }),
    [categories],
  )

  return (
    <div
      className={cn(
        'rounded-lg border border-slate-700 bg-slate-800 p-3',
        needsCategory && !hasCategory && 'border border-amber-800',
      )}
    >
      <div className="grid items-center gap-3 md:grid-cols-[minmax(0,1fr)_180px]">
        <div className="min-w-0">
          <h3 className="text-sm font-medium text-slate-100">{config.name}</h3>
          <p className="mt-0.5 text-xs text-slate-300">
            {ACCOUNT_TYPE_INFO[config.confirmedType].description}
          </p>
          {config.detected_type !== config.confirmedType && (
            <p className="mt-0.5 text-xs text-slate-400">
              Originally detected as: {ACCOUNT_TYPE_INFO[config.detected_type].label}
            </p>
          )}
        </div>

        <div className="w-full md:w-[180px]">
          <Select
            value={config.confirmedType}
            onValueChange={(value) => onTypeChange(config.name, value as AccountType)}
          >
            <SelectTrigger className="bg-slate-900 border-slate-700 text-slate-100">
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="bg-slate-800 border-slate-700">
              {accountTypeItems}
            </SelectContent>
          </Select>
        </div>
      </div>

      {needsCategory && (
        <div className="mt-3 grid items-center gap-2 border-t border-slate-700 pt-3 md:grid-cols-[minmax(0,1fr)_minmax(240px,360px)]">
          <label className="text-xs font-medium text-slate-300">
            Payment category
          </label>
          <Select
            value={config.transferCategoryKey}
            onValueChange={(value) => onCategoryChange(config.name, value)}
          >
            <SelectTrigger className="bg-slate-900 border-slate-700 text-slate-100">
              <SelectValue placeholder="Select a category" />
            </SelectTrigger>
            <SelectContent className="bg-slate-800 border-slate-700 max-h-[280px]">
              {categoryItems}
            </SelectContent>
          </Select>
        </div>
      )}
    </div>
  )
})
