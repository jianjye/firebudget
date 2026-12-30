import { useEffect, useMemo, useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { Loader2, Save, Upload } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  CurrencyCombobox,
  DATE_FORMAT_OPTIONS,
  NUMBER_FORMAT_OPTIONS,
} from '@/components/ledgers/LedgerFormFields'
import { useCurrencies } from '@/hooks/useCurrencies'
import { useLedgerContext } from '@/hooks/useLedgerContext'
import { useLedgers } from '@/hooks/useLedgers'
import { formatCurrency } from '@/lib/formatters'
import * as api from '@/lib/desktopApi'
import type { Ledger, NumberFormat } from '@/types'

type DateFormat = Ledger['date_format']

export function BudgetSettingsScreen() {
  const ledgerId = useLedgerContext()
  const { ledgers, isLoading, updateLedger, isUpdating } = useLedgers()
  const { currencies } = useCurrencies()
  const ledger = useMemo(
    () => ledgers.find((item) => item.id === ledgerId) ?? null,
    [ledgerId, ledgers],
  )

  const [name, setName] = useState('')
  const [currency, setCurrency] = useState('USD')
  const [dateFormat, setDateFormat] = useState<DateFormat>('MDY')
  const [numberFormat, setNumberFormat] = useState<NumberFormat>('comma_dot')
  const [isDirty, setIsDirty] = useState(false)

  useEffect(() => {
    if (!ledger) return
    setName(ledger.name)
    setCurrency(ledger.currency)
    setDateFormat(ledger.date_format)
    setNumberFormat(ledger.number_format)
    setIsDirty(false)
  }, [ledger])

  const exportData = useMutation({
    mutationFn: () => api.appExportData(ledgerId),
    onSuccess: (path) => toast.success(`Budget data exported to ${path}`),
    onError: (error) => {
      toast.error(errorMessage(error, 'Failed to export budget data.'))
    },
  })

  const selectedCurrency = currencies.find((item) => item.code === currency)
  const previewMinorUnit = selectedCurrency?.minor_unit ?? ledger?.currency_minor_unit ?? 2
  const previewFormatted = formatCurrency(
    1234.56,
    currency,
    numberFormat,
    previewMinorUnit,
  )

  const markDirty = <T,>(setter: (value: T) => void, value: T) => {
    setter(value)
    setIsDirty(true)
  }

  const handleSave = async () => {
    if (!ledger || !isDirty || !name.trim()) return

    try {
      await updateLedger({
        id: ledger.id,
        name: name.trim(),
        currency,
        date_format: dateFormat,
        number_format: numberFormat,
      })
      setIsDirty(false)
      toast.success('Budget settings saved')
    } catch (error) {
      toast.error('Failed to save settings', {
        description: errorMessage(error, 'Please try again.'),
      })
    }
  }

  if (isLoading || !ledger) {
    return (
      <div className="flex min-h-[320px] items-center justify-center text-sm text-slate-400">
        Loading budget settings...
      </div>
    )
  }

  return (
    <div className="mx-auto w-full max-w-5xl space-y-4">
      <header className="page-header px-6 pt-5 pb-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-50">
            Budget Settings
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            Manage settings and data tools for {ledger.name}.
          </p>
        </div>
      </header>

      <Card className="border-slate-800 bg-slate-900">
        <CardContent className="space-y-6 p-6">
          <section className="space-y-4" aria-labelledby="budget-settings-general">
            <div>
              <h2 id="budget-settings-general" className="text-lg font-semibold text-slate-100">
                General
              </h2>
              <p className="mt-1 text-sm leading-6 text-slate-400">
                Update the name shown in budget lists and navigation.
              </p>
            </div>

            <div className="grid gap-4 lg:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="budget-settings-name">Budget Name</Label>
                <Input
                  id="budget-settings-name"
                  value={name}
                  onChange={(event) => markDirty(setName, event.target.value)}
                  placeholder="e.g., My Budget"
                />
              </div>
            </div>
          </section>

          <div className="border-t border-slate-800" />

          <section className="space-y-4" aria-labelledby="budget-settings-display">
            <div>
              <h2 id="budget-settings-display" className="text-lg font-semibold text-slate-100">
                Display
              </h2>
              <p className="mt-1 text-sm leading-6 text-slate-400">
                Choose how dates, currency, and numbers are shown in this budget.
              </p>
            </div>

            <div className="space-y-5">
              <div className="grid gap-4 lg:grid-cols-2">
                <div className="space-y-2">
                  <div>
                    <Label>Date Input Format</Label>
                    <p className="mt-0.5 text-[11px] text-slate-400">
                      Used when typing dates and importing CSV files
                    </p>
                  </div>
                  <Select
                    value={dateFormat}
                    onValueChange={(value) => markDirty(setDateFormat, value as DateFormat)}
                  >
                    <SelectTrigger>
                      <SelectValue placeholder="Select date format" />
                    </SelectTrigger>
                    <SelectContent>
                      {DATE_FORMAT_OPTIONS.map((option) => (
                        <SelectItem key={option.value} value={option.value}>
                          {option.label}
                          <span className="ml-2 text-slate-400">{option.example}</span>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <div className="border-t border-slate-800" />

              <div className="space-y-4">
                <div>
                  <h3 className="text-sm font-semibold text-slate-200">
                    Currency and number format
                  </h3>
                  <p className="mt-1 text-xs text-slate-400">
                    These settings control displayed amounts and the preview below.
                  </p>
                </div>

                <div className="grid gap-4 lg:grid-cols-2">
                  <div className="space-y-2">
                    <Label>Currency</Label>
                    <CurrencyCombobox
                      value={currency}
                      onChange={(value) => markDirty(setCurrency, value)}
                      currencies={currencies}
                    />
                    <p className="text-xs text-slate-400">
                      Changing currency updates the display symbol. It does not convert existing amounts.
                    </p>
                  </div>

                  <div className="space-y-2">
                    <Label>Number Format</Label>
                    <Select
                      value={numberFormat}
                      onValueChange={(value) => markDirty(setNumberFormat, value as NumberFormat)}
                    >
                      <SelectTrigger className="font-mono">
                        <SelectValue placeholder="Select number format" />
                      </SelectTrigger>
                      <SelectContent>
                        {NUMBER_FORMAT_OPTIONS.map((option) => (
                          <SelectItem key={option.value} value={option.value} className="font-mono">
                            {option.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="rounded-lg bg-slate-950 p-4">
                    <p className="mb-2 text-xs uppercase tracking-wider text-slate-400">
                      Preview
                    </p>
                    <p className="font-mono text-lg text-slate-100">{previewFormatted}</p>
                  </div>
                </div>
              </div>
            </div>

            <Button
              type="button"
              onClick={() => void handleSave()}
              disabled={isUpdating || !isDirty || !name.trim()}
              className="h-9 cursor-pointer bg-purple-700 text-white hover:bg-purple-800"
            >
              {isUpdating ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Saving...
                </>
              ) : (
                <>
                  <Save className="h-4 w-4" />
                  Save Changes
                </>
              )}
            </Button>
          </section>
        </CardContent>
      </Card>

      <Card className="border-slate-800 bg-slate-900">
        <CardContent className="p-6">
          <section className="space-y-4" aria-labelledby="budget-settings-data">
            <div>
              <h2 id="budget-settings-data" className="text-lg font-semibold text-slate-100">
                Budget data
              </h2>
              <p className="mt-1 text-sm leading-6 text-slate-400">
                Export this budget for safekeeping.
              </p>
            </div>

            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="outline"
                className="h-9 cursor-pointer border-slate-700 bg-transparent text-sm text-slate-100 hover:bg-slate-800"
                disabled={exportData.isPending}
                onClick={() => exportData.mutate()}
              >
                <Upload className="h-4 w-4" />
                {exportData.isPending ? 'Exporting...' : 'Export budget data'}
              </Button>
            </div>
          </section>
        </CardContent>
      </Card>
    </div>
  )
}

function errorMessage(error: unknown, fallback: string) {
  if (error instanceof Error && error.message) {
    return error.message
  }
  if (typeof error === 'string' && error.trim()) {
    return error
  }
  return fallback
}
