import { useState, useEffect } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { Download } from 'lucide-react'
import {
  FileUploadStep,
  AccountConfigStep,
  CategoryReviewStep,
  ImportSummaryStep,
  ImportProgressStep,
} from '@/components/ynab-import'
import type { YnabParseResult, YnabAccountConfig } from '@/types'
import { useLedgerContext } from '@/hooks/useLedgerContext'
import { useLedger } from '@/hooks/useLedgers'

type WizardStep =
  | 'upload'
  | 'categories'
  | 'accounts'
  | 'summary'
  | 'importing'

interface WizardState {
  parseResult: YnabParseResult | null
  accountConfigs: YnabAccountConfig[]
}

export function YnabImportScreen() {
  const ledgerId = useLedgerContext()
  const navigate = useNavigate()
  const { ledger } = useLedger(ledgerId)

  const [step, setStep] = useState<WizardStep>('upload')
  const [wizardState, setWizardState] = useState<WizardState>({
    parseResult: null,
    accountConfigs: [],
  })
  const [ledgerName, setLedgerName] = useState<string | null>(null)

  useEffect(() => {
    if (ledger?.name) {
      setLedgerName(ledger.name)
    }
  }, [ledger])

  useEffect(() => {
    window.scrollTo({ top: 0, left: 0, behavior: 'auto' })
  }, [step])

  const steps: { key: WizardStep; label: string }[] = [
    { key: 'upload', label: 'Upload' },
    { key: 'categories', label: 'Categories' },
    { key: 'accounts', label: 'Accounts' },
    { key: 'summary', label: 'Summary' },
    { key: 'importing', label: 'Import' },
  ]

  const currentStepIndex = steps.findIndex((item) => item.key === step)

  return (
    <div className="min-h-screen space-y-4 px-6 py-8 surface-gradient-warm lg:py-10">
      <div className="page-header mx-auto max-w-4xl px-6 pb-4 pt-5">
        <div className="flex items-center gap-2">
          <Download className="h-5 w-5 text-slate-300" />
          <h1 className="text-2xl font-semibold text-slate-50 tracking-tight" style={{ fontFamily: 'Outfit Variable, Outfit, system-ui, sans-serif' }}>
            Import from YNAB
          </h1>
        </div>
      </div>

      <div className="mx-auto max-w-4xl">
        <div className="sticky top-4 z-20 -mx-1 mb-4 flex items-center rounded-lg border border-slate-700 bg-slate-950/95 px-4 py-3 shadow-lg backdrop-blur sm:px-6">
          {steps.map((item, index) => (
            <div key={item.key} className="contents">
              <div className="flex min-w-0 shrink items-center">
                <div
                  className={`
                    flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-xs font-medium
                    ${
                      index < currentStepIndex
                        ? 'bg-purple-500 text-white'
                        : index === currentStepIndex
                          ? 'bg-purple-900 text-purple-400 border-2 border-purple-500'
                          : 'border border-slate-600 bg-slate-800 text-slate-300'
                    }
                  `}
                >
                  {index + 1}
                </div>
                <span
                  className={`
                    ml-2 hidden min-w-0 max-w-20 truncate text-xs sm:inline md:max-w-none
                    ${index <= currentStepIndex ? 'text-slate-100' : 'text-slate-400'}
                  `}
                >
                  {item.label}
                </span>
              </div>
              {index < steps.length - 1 && (
                <div
                  className={`
                    mx-2 h-0.5 min-w-3 flex-1 sm:mx-4
                    ${index < currentStepIndex ? 'bg-purple-500' : 'bg-slate-600'}
                  `}
                />
              )}
            </div>
          ))}
        </div>

        <div className="rounded-xl border border-slate-600 bg-slate-900 p-6">
          {step === 'upload' && (
            <FileUploadStep
              ledgerId={ledgerId}
              onComplete={(parseResult) => {
                setWizardState((prev) => ({ ...prev, parseResult }))
                setStep('categories')
              }}
              onBack={() => navigate({ to: '/budgets' })}
              backLabel="Return to budgets"
            />
          )}

          {step === 'categories' && wizardState.parseResult && (
            <CategoryReviewStep
              categoryGroups={wizardState.parseResult.category_groups}
              categories={wizardState.parseResult.categories}
              onComplete={() => setStep('accounts')}
              onBack={() => setStep('upload')}
            />
          )}

          {step === 'accounts' && wizardState.parseResult && (
            <AccountConfigStep
              accounts={wizardState.parseResult.accounts}
              categories={wizardState.parseResult.categories}
              onComplete={(configs) => {
                setWizardState((prev) => ({ ...prev, accountConfigs: configs }))
                setStep('summary')
              }}
              onBack={() => setStep('categories')}
            />
          )}

          {step === 'summary' && wizardState.parseResult && ledgerName && (
            <ImportSummaryStep
              ledgerName={ledgerName}
              parseResult={wizardState.parseResult}
              accountConfigs={wizardState.accountConfigs}
              onConfirm={() => setStep('importing')}
              onBack={() => setStep('accounts')}
            />
          )}

          {step === 'importing' && wizardState.parseResult && ledgerName && (
            <ImportProgressStep
              ledgerId={ledgerId}
              ledgerName={ledgerName}
              parseResult={wizardState.parseResult}
              accountConfigs={wizardState.accountConfigs}
              onRetry={() => {
                setStep('upload')
                setWizardState({ parseResult: null, accountConfigs: [] })
              }}
            />
          )}
        </div>
      </div>
    </div>
  )
}
