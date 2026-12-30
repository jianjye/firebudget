import { useMemo, useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import {
  ArrowLeftRight,
  ArrowRight,
  ArrowUp,
  BookOpenCheck,
  Check,
  ExternalLink,
  Landmark,
  LoaderCircle,
  MoreVertical,
  Plus,
  RefreshCw,
  Settings,
  Tag,
  Trash2,
  WalletCards,
} from 'lucide-react'
import { toast } from 'sonner'
import type { AppUpdateStatus, Ledger, LedgerStats } from '@/types'
import { useAppUpdates } from '@/hooks/useAppUpdates'
import { useLedgerStats, useLedgers } from '@/hooks/useLedgers'
import { useAppStore } from '@/stores/appStore'
import { DOWNLOAD_PAGE_URL, openExternalUrl } from '@/lib/externalLinks'
import { sortLedgersByRecentUse } from '@/lib/ledgerOrdering'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import * as api from '@/lib/desktopApi'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { NewLedgerDialog } from '@/components/ledgers/NewLedgerDialog'
import { DeleteLedgerDialog } from '@/components/ledgers/DeleteLedgerDialog'

const DEFAULT_SAMPLE_LEDGER = {
  currency: 'USD',
  date_format: 'MDY' as const,
  number_format: 'comma_dot' as const,
}

export function BudgetsScreen() {
  const navigate = useNavigate()
  const { ledgers, isLoading, createSampleLedgerAsync, isCreatingSample } = useLedgers()
  const { updateStatus, isCheckingForUpdates } = useAppUpdates()
  const { statsByLedgerId } = useLedgerStats()
  const { data: appInfo } = useQuery({
    queryKey: ['app', 'info'],
    queryFn: api.appGetInfo,
  })
  const activeLedgerId = useAppStore((state) => state.activeLedgerId)
  const ledgerLastUsedAt = useAppStore((state) => state.ledgerLastUsedAt)
  const setActiveLedger = useAppStore((state) => state.setActiveLedger)

  const [showNewLedgerDialog, setShowNewLedgerDialog] = useState(false)
  const [ledgerToDelete, setLedgerToDelete] = useState<Ledger | null>(null)

  const { activeLedger, otherLedgers, sampleCount } = useMemo(() => {
    const active = ledgers.find((ledger) => ledger.id === activeLedgerId) ?? null
    return {
      activeLedger: active,
      otherLedgers: active
        ? sortLedgersByRecentUse(
            ledgers.filter((ledger) => ledger.id !== active.id),
            ledgerLastUsedAt,
          )
        : ledgers,
      sampleCount: ledgers.filter((ledger) => ledger.demo).length,
    }
  }, [activeLedgerId, ledgerLastUsedAt, ledgers])

  const openLedger = (ledger: Ledger) => {
    setActiveLedger(ledger.id)
    navigate({ to: '/budget' })
  }

  const openLedgerSettings = (ledger: Ledger) => {
    setActiveLedger(ledger.id)
    navigate({ to: '/budget/settings' })
  }

  const createSampleLedger = async () => {
    try {
      const sampleNumber = sampleCount + 1
      const ledger = await createSampleLedgerAsync({
        name: sampleNumber === 1 ? 'Sample Budget' : `Sample Budget ${sampleNumber}`,
        description: 'Preloaded sample budget for exploring FireBudget.',
        ...DEFAULT_SAMPLE_LEDGER,
      })
      navigate({ to: '/budget' })
      toast.success('Sample budget created', {
        description: `"${ledger.name}" is ready to explore.`,
      })
    } catch (error) {
      toast.error('Failed to create sample budget', {
        description: error instanceof Error ? error.message : 'Please try again.',
      })
    }
  }

  if (isLoading) {
    return (
      <div className="min-h-screen surface-gradient-warm flex items-center justify-center">
        <div className="text-sm text-slate-400">
          Loading your budgets...
        </div>
      </div>
    )
  }

  const hasLedgers = ledgers.length > 0

  return (
    <div className="min-h-screen surface-gradient-warm">
      <div className="mx-auto flex min-h-screen w-full max-w-3xl flex-col px-6 py-8 lg:py-10">
        <header className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-slate-50">
              Budgets
            </h1>
            <p className="mt-1 text-sm text-slate-400">
              Open an existing budget or start a new one.
            </p>
          </div>

          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="icon"
              aria-label="App Settings"
              className="h-9 w-9 cursor-pointer border-slate-700 bg-transparent text-slate-300 hover:bg-slate-800 hover:text-slate-100"
              onClick={() => navigate({ to: '/settings' })}
            >
              <Settings className="h-4 w-4" />
            </Button>
            <Button
              aria-label="Create Sample"
              variant="outline"
              className={cn(
                'h-9 border-slate-700 bg-transparent px-3 text-sm text-slate-200 hover:bg-slate-800',
                !isCreatingSample && 'cursor-pointer',
              )}
              disabled={isCreatingSample}
              onClick={() => void createSampleLedger()}
            >
              {isCreatingSample ? (
                <LoaderCircle className="h-4 w-4 animate-spin" />
              ) : (
                <BookOpenCheck className="h-4 w-4" />
              )}
              {isCreatingSample ? 'Creating...' : 'New Sample Budget'}
            </Button>
            <Button
              aria-label="Create Budget"
              variant="outline"
              className="h-9 cursor-pointer border-slate-700 bg-transparent px-3 text-sm text-slate-100 hover:bg-slate-800"
              onClick={() => setShowNewLedgerDialog(true)}
            >
              <Plus className="h-4 w-4" strokeWidth={2.5} />
              New Budget
            </Button>
          </div>
        </header>

        <main className="mt-8 flex-1">
          {activeLedger ? (
            <section aria-labelledby="continue-heading" className="mb-8">
              <h2
                id="continue-heading"
                className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-500"
              >
                Pick up where you left off
              </h2>
              <ContinueCard
                ledger={activeLedger}
                stats={statsByLedgerId.get(activeLedger.id)}
                onOpen={openLedger}
                onOpenSettings={openLedgerSettings}
                onDelete={setLedgerToDelete}
              />
            </section>
          ) : null}

          {hasLedgers ? (
            otherLedgers.length > 0 || !activeLedger ? (
              <section aria-labelledby="budgets-heading">
                <div className="mb-3 flex items-center justify-between">
                  <h2
                    id="budgets-heading"
                    className="text-sm font-semibold text-slate-200"
                  >
                    {activeLedger ? 'Other budgets' : 'All budgets'}
                  </h2>
                  <span className="text-xs text-slate-500">
                    {formatCount(ledgers.length, 'budget')}
                  </span>
                </div>

                <div className="space-y-2">
                  {otherLedgers.map((ledger) => (
                    <LedgerRow
                      key={ledger.id}
                      ledger={ledger}
                      stats={statsByLedgerId.get(ledger.id)}
                      onOpen={openLedger}
                      onOpenSettings={openLedgerSettings}
                      onDelete={setLedgerToDelete}
                    />
                  ))}
                </div>
              </section>
            ) : null
          ) : (
            <div className="flex flex-col items-center rounded-xl border border-dashed border-slate-700 px-6 py-14 text-center">
              <div className="flex h-12 w-12 items-center justify-center rounded-xl border border-slate-700 bg-slate-900 text-slate-300">
                <WalletCards className="h-6 w-6" />
              </div>
              <h2 className="mt-4 text-base font-semibold text-slate-100">
                No budgets yet
              </h2>
              <p className="mt-1 max-w-sm text-sm leading-6 text-slate-400">
                Create your first budget, or explore FireBudget with a
                preloaded sample budget.
              </p>
            </div>
          )}
        </main>

        <footer className="mt-auto space-y-2 pt-10">
          <UpdatesStrip
            version={appInfo?.version}
            updateStatus={updateStatus}
            isCheckingForUpdates={isCheckingForUpdates}
            downloadUrl={updateStatus?.download_url ?? DOWNLOAD_PAGE_URL}
          />
        </footer>
      </div>

      <NewLedgerDialog
        open={showNewLedgerDialog}
        onOpenChange={setShowNewLedgerDialog}
      />
      <DeleteLedgerDialog
        ledger={ledgerToDelete}
        open={ledgerToDelete !== null}
        onOpenChange={(open) => {
          if (!open) setLedgerToDelete(null)
        }}
      />
    </div>
  )
}

interface LedgerActionProps {
  ledger: Ledger
  stats: LedgerStats | undefined
  onOpen: (ledger: Ledger) => void
  onOpenSettings: (ledger: Ledger) => void
  onDelete: (ledger: Ledger) => void
}

function ContinueCard({
  ledger,
  stats,
  onOpen,
  onOpenSettings,
  onDelete,
}: LedgerActionProps) {
  return (
    <div className="rounded-xl border border-slate-700 bg-slate-900 p-5">
      <div className="flex flex-wrap items-center gap-4">
        <div className="flex h-12 w-12 flex-shrink-0 items-center justify-center rounded-lg border border-slate-700 bg-slate-950 text-slate-300">
          {ledger.demo ? (
            <BookOpenCheck className="h-6 w-6" />
          ) : (
            <WalletCards className="h-6 w-6" />
          )}
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <h3 className="truncate text-lg font-semibold text-slate-50">
              {ledger.name}
            </h3>
            <Badge className="border-pink-800 bg-pink-950 px-2 py-0 text-[11px] text-pink-300">
              Last Opened
            </Badge>
            {ledger.demo ? (
              <Badge className="border-sky-800 bg-sky-950 px-2 py-0 text-[11px] text-sky-300">
                Sample
              </Badge>
            ) : null}
          </div>
          <StatsLine stats={stats} className="mt-1.5" />
        </div>

        <div className="flex items-center gap-2">
          <Badge
            variant="outline"
            className="rounded-full border-slate-700 px-2.5 py-0 text-[11px] text-slate-300"
          >
            {ledger.currency}
          </Badge>
          <LedgerCardMenu
            ledger={ledger}
            onOpenSettings={onOpenSettings}
            onDelete={onDelete}
          />
          <Button
            className="h-9 cursor-pointer bg-purple-700 px-4 text-sm text-white hover:bg-purple-600"
            onClick={() => onOpen(ledger)}
          >
            Continue
            <ArrowRight className="h-4 w-4" />
          </Button>
        </div>
      </div>
    </div>
  )
}

function LedgerRow({
  ledger,
  stats,
  onOpen,
  onOpenSettings,
  onDelete,
}: LedgerActionProps) {
  return (
    <div
      className="group flex cursor-pointer flex-wrap items-center gap-4 rounded-lg border border-slate-800 bg-slate-900 px-4 py-3 transition-colors hover:border-slate-700"
      onClick={() => onOpen(ledger)}
    >
      <div className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-md border border-slate-800 bg-slate-950 text-slate-300">
        {ledger.demo ? (
          <BookOpenCheck className="h-5 w-5" />
        ) : (
          <WalletCards className="h-5 w-5" />
        )}
      </div>

      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-2">
          <h3 className="truncate text-sm font-medium text-slate-100">
            {ledger.name}
          </h3>
          {ledger.demo ? (
            <Badge className="border-sky-800 bg-sky-950 px-2 py-0 text-[11px] text-sky-300">
              Sample
            </Badge>
          ) : null}
        </div>
        <StatsLine stats={stats} className="mt-1" />
      </div>

      <div className="flex items-center gap-2">
        <Badge
          variant="outline"
          className="rounded-full border-slate-700 px-2.5 py-0 text-[11px] text-slate-300"
        >
          {ledger.currency}
        </Badge>
        <LedgerCardMenu
          ledger={ledger}
          onOpenSettings={onOpenSettings}
          onDelete={onDelete}
        />
        <Button
          size="sm"
          variant="outline"
          className="h-8 w-20 cursor-pointer border-slate-700 bg-transparent text-xs text-slate-200 hover:bg-slate-800"
          onClick={(event) => {
            event.stopPropagation()
            onOpen(ledger)
          }}
        >
          Open
        </Button>
      </div>
    </div>
  )
}

function StatsLine({
  stats,
  className,
}: {
  stats: LedgerStats | undefined
  className?: string
}) {
  if (!stats) {
    return (
      <div
        className={cn(
          'flex items-center gap-2 text-xs text-slate-500',
          className,
        )}
      >
        <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
        Loading stats...
      </div>
    )
  }

  const statsItems = [
    {
      icon: Landmark,
      label: formatCount(stats.account_count, 'account'),
    },
    {
      icon: ArrowLeftRight,
      label: formatCount(stats.transaction_count, 'transaction'),
    },
    {
      icon: Tag,
      label: formatCount(stats.category_count, 'category'),
    },
  ]

  return (
    <div
      className={cn(
        'flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-400',
        className,
      )}
    >
      {statsItems.map((item) => (
        <span key={item.label} className="inline-flex items-center gap-1.5">
          <item.icon className="h-3.5 w-3.5 text-slate-500" />
          {item.label}
        </span>
      ))}
    </div>
  )
}

function formatCount(count: number, noun: string) {
  const plural = noun.endsWith('y') ? `${noun.slice(0, -1)}ies` : `${noun}s`
  return `${count.toLocaleString()} ${count === 1 ? noun : plural}`
}

interface LedgerCardMenuProps {
  ledger: Ledger
  onOpenSettings: (ledger: Ledger) => void
  onDelete: (ledger: Ledger) => void
}

function LedgerCardMenu({ ledger, onOpenSettings, onDelete }: LedgerCardMenuProps) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="h-8 w-8 cursor-pointer rounded-md text-slate-400 transition-colors hover:bg-slate-800 hover:text-slate-100"
          onClick={(event) => event.stopPropagation()}
        >
          <MoreVertical className="h-4 w-4" />
          <span className="sr-only">Open menu</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-[160px] border-slate-600 bg-slate-800 shadow-xl">
        <DropdownMenuItem
          className="cursor-pointer text-slate-200 focus:bg-slate-700 focus:text-slate-100"
          onClick={(event) => {
            event.stopPropagation()
            onOpenSettings(ledger)
          }}
        >
          <div className="mr-2 flex h-6 w-6 items-center justify-center rounded bg-slate-700">
            <Settings className="h-3.5 w-3.5" />
          </div>
          Settings
        </DropdownMenuItem>
        <DropdownMenuItem
          className="cursor-pointer text-red-400 focus:bg-red-950 focus:text-red-400"
          onClick={(event) => {
            event.stopPropagation()
            onDelete(ledger)
          }}
        >
          <div className="mr-2 flex h-6 w-6 items-center justify-center rounded bg-red-950">
            <Trash2 className="h-3.5 w-3.5" />
          </div>
          Delete Budget
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

interface UpdatesStripProps {
  version?: string
  updateStatus: AppUpdateStatus | undefined
  isCheckingForUpdates: boolean
  downloadUrl: string
}

function UpdatesStrip({
  version,
  updateStatus,
  isCheckingForUpdates,
  downloadUrl,
}: UpdatesStripProps) {
  const updateAvailable = updateStatus?.status === 'update_available'

  return (
    <section
      aria-labelledby="updates-heading"
      className={cn(
        'flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border px-4 py-3',
        updateAvailable
          ? 'border-sky-800 bg-sky-950'
          : 'border-slate-800 bg-slate-900',
      )}
    >
      <div className="flex w-24 flex-shrink-0 items-center gap-2 text-xs font-semibold uppercase tracking-wider text-slate-500">
        <RefreshCw className="h-3.5 w-3.5" />
        <h2 id="updates-heading">Updates</h2>
      </div>

      {isCheckingForUpdates ? (
        <div className="flex flex-1 items-center gap-2 text-sm font-medium text-slate-400">
          <LoaderCircle className="h-4 w-4 animate-spin" />
          Checking for updates...
        </div>
      ) : updateAvailable ? (
        <>
          <div className="flex min-w-0 flex-1 items-center gap-2 text-sm font-medium text-sky-200">
            <span className="flex h-5 w-5 flex-shrink-0 items-center justify-center rounded-full bg-sky-500 text-slate-950">
              <ArrowUp className="h-3 w-3" />
            </span>
            Version {updateStatus.latest_version} is available
          </div>
          <Button
            size="sm"
            variant="outline"
            className="h-8 w-44 cursor-pointer justify-center border-sky-700 bg-transparent text-xs text-sky-200 hover:bg-sky-900"
            onClick={() => void openExternalUrl(downloadUrl)}
          >
            <ExternalLink className="h-3.5 w-3.5" />
            Download Update
          </Button>
        </>
      ) : updateStatus?.status === 'error' ? (
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 text-sm font-medium text-slate-300">
          <span className="flex items-center gap-2">
            <RefreshCw className="h-3.5 w-3.5 text-slate-500" />
            Couldn't check for updates
          </span>
          {version && (
            <span className="text-xs font-normal text-slate-500">
              You're on version {version}
            </span>
          )}
        </div>
      ) : (
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span className="flex h-5 w-5 flex-shrink-0 items-center justify-center rounded-full bg-emerald-500 text-slate-950">
            <Check className="h-3 w-3" />
          </span>
          <span className="text-sm font-medium text-slate-300">Up to date</span>
          {version && <span className="text-xs text-slate-500">Version {version}</span>}
        </div>
      )}
    </section>
  )
}
