import { useState, type SVGProps } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, RotateCcw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { AgentAccessCard } from '@/components/settings/AgentAccessCard'
import { Modal } from '@/components/ui/Modal'
import * as api from '@/lib/desktopApi'
import { APP_STATE_STORAGE_KEY } from '@/lib/appEnvironment'
import { reloadWindow } from '@/lib/window'
import { toast } from 'sonner'
import type { BackupInfo } from '@/types'

export function AppSettingsScreen() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()

  const [restoreTarget, setRestoreTarget] = useState<BackupInfo | null>(null)
  const [showResetConfirm, setShowResetConfirm] = useState(false)
  const [showLicense, setShowLicense] = useState(false)

  const { data: appInfo } = useQuery({
    queryKey: ['app-info'],
    queryFn: api.appGetInfo,
  })
  const { data: storagePaths } = useQuery({
    queryKey: ['storage-paths'],
    queryFn: api.appGetStoragePaths,
  })
  const backupsQuery = useQuery({
    queryKey: ['app-backups'],
    queryFn: api.appListBackups,
  })

  const backupNow = useMutation({
    mutationFn: () => api.appBackupNow(),
    onSuccess: async (result) => {
      toast.success(`Backup created at ${result.path}`)
      await backupsQuery.refetch()
    },
    onError: (err) => {
      toast.error(errorMessage(err, 'Failed to create backup.'))
    },
  })

  const resetLocalData = useMutation({
    mutationFn: api.appResetLocalData,
    onSuccess: () => {
      toast.success('Local desktop data reset. Reloading app…')
      setShowResetConfirm(false)
      queryClient.clear()
      localStorage.removeItem(APP_STATE_STORAGE_KEY)
      reloadWindow()
    },
    onError: (err) => {
      toast.error(errorMessage(err, 'Failed to reset local data.'))
    },
  })

  const restoreBackup = useMutation({
    mutationFn: (backupPath: string) => api.appRestoreFromBackup(backupPath),
    onSuccess: async () => {
      toast.success('Backup restored. Reloading desktop app…')
      setRestoreTarget(null)
      queryClient.clear()
      localStorage.removeItem(APP_STATE_STORAGE_KEY)
      reloadWindow()
    },
    onError: (err) => {
      toast.error(errorMessage(err, 'Failed to restore backup.'))
    },
  })

  return (
    <div className="min-h-screen surface-gradient-warm px-6 py-6 lg:px-10 lg:py-8">
      <div className="mx-auto max-w-5xl space-y-6">
        <header className="flex flex-col gap-4 border-b border-slate-800 pb-5 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h1 className="text-3xl font-semibold tracking-tight text-slate-50">
              App Settings
            </h1>
            <p className="mt-2 max-w-2xl text-sm leading-6 text-slate-400">
              Manage desktop storage, backups, and app diagnostics.
            </p>
          </div>
          <Button
            type="button"
            variant="outline"
            onClick={() => navigate({ to: '/budgets' })}
            className="h-9 w-fit cursor-pointer border-slate-800 bg-transparent text-sm text-slate-200 hover:bg-slate-800"
          >
            <ArrowLeft className="h-4 w-4" />
            Back to Budgets
          </Button>
        </header>

        <div className="space-y-6">
          <AgentAccessCard />

          <Card className="border-slate-800 bg-slate-900">
            <CardHeader>
              <CardTitle className="text-lg text-slate-100">Data tools</CardTitle>
              <CardDescription>
                Create full-data backups, restore from existing backups, and reset this desktop install.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-6">
              <div className="flex flex-wrap gap-3">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => backupNow.mutate()}
                  disabled={backupNow.isPending}
                  className="border-slate-800 text-slate-200 hover:bg-slate-800"
                >
                  <DatabaseArrowUpIcon className="h-4 w-4" />
                  {backupNow.isPending ? 'Backing up…' : 'Full data backup'}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setShowResetConfirm(true)}
                  disabled={resetLocalData.isPending}
                  className="border-slate-800 text-slate-200 hover:bg-slate-800"
                >
                  <DatabaseXIcon className="h-4 w-4" />
                  Reset local data
                </Button>
              </div>

              <div>
                <div className="mb-3 flex items-center justify-between">
                  <h3 className="text-sm font-semibold uppercase tracking-wide text-slate-400">Backups</h3>
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => backupsQuery.refetch()}
                    className="h-8 px-2 text-xs text-slate-400 hover:text-slate-200"
                  >
                    Refresh
                  </Button>
                </div>

                {backupsQuery.isLoading ? (
                  <div className="rounded-lg border border-slate-800 bg-slate-950 p-4 text-sm text-slate-400">
                    Loading backups…
                  </div>
                ) : backupsQuery.data?.length ? (
                  <div className="space-y-3">
                    {backupsQuery.data.map((backup) => (
                      <div key={backup.path} className="rounded-lg border border-slate-800 bg-slate-950 p-4">
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div>
                            <div className="text-sm font-medium text-slate-100">{backup.ledger_name}</div>
                            <div className="mt-1 text-xs text-slate-500">{backup.path}</div>
                            <div className="mt-2 text-xs text-slate-400">
                              Created {formatDateTime(backup.created_at)} • {formatBytes(backup.size_bytes)} • app {backup.app_version}
                            </div>
                          </div>
                          <Button
                            type="button"
                            variant="outline"
                            onClick={() => setRestoreTarget(backup)}
                            className="h-8 px-3 border-slate-800 text-slate-200 hover:bg-slate-800 text-xs"
                          >
                            <RotateCcw className="h-3.5 w-3.5" />
                            Restore
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="rounded-lg border border-slate-800 bg-slate-950 p-4 text-sm text-slate-400">
                    No backups found yet.
                  </div>
                )}
              </div>
            </CardContent>
          </Card>

          <div className="grid gap-4 md:grid-cols-2">
            <Card className="border-slate-800 bg-slate-900">
              <CardHeader>
                <CardTitle className="text-sm font-semibold uppercase tracking-wide text-slate-400">Storage paths</CardTitle>
              </CardHeader>
              <CardContent>
                <dl className="space-y-3 text-sm">
                  <PathRow label="Data directory" value={storagePaths?.data_dir} />
                  <PathRow label="Database" value={storagePaths?.db_path} />
                  <PathRow label="Backups" value={storagePaths?.backup_dir} />
                  <PathRow label="Exports" value={storagePaths?.export_dir} />
                </dl>
              </CardContent>
            </Card>

            <Card className="border-slate-800 bg-slate-900">
              <CardHeader>
                <CardTitle className="text-sm font-semibold uppercase tracking-wide text-slate-400">Desktop app</CardTitle>
              </CardHeader>
              <CardContent>
                <dl className="space-y-3 text-sm">
                  <PathRow label="Version" value={appInfo?.version} />
                  <PathRow label="Environment" value={appInfo?.environment} />
                  <PathRow label="Identifier" value={appInfo?.identifier} />
                  <PathRow label="Data directory" value={appInfo?.data_dir} />
                  <PathRow label="Database path" value={appInfo?.db_path} />
                  <PathRow label="Source code" value="https://github.com/jianjye/firebudget" />
                </dl>
                <div className="mt-4 space-y-2 border-t border-slate-800 pt-4 text-xs leading-5 text-slate-400">
                  <p>Copyright (C) 2025-2026 Jian Jye</p>
                  <p>
                    FireBudget is free software, licensed under the GNU Affero General Public License
                    version 3. It comes with no warranty, to the extent permitted by law.
                  </p>
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => setShowLicense(true)}
                    className="h-8 px-2 text-xs text-slate-400 hover:text-slate-200"
                  >
                    View license
                  </Button>
                </div>
              </CardContent>
            </Card>
          </div>
        </div>
      </div>

      <LicenseDialog open={showLicense} onClose={() => setShowLicense(false)} />
      <ResetLocalDataModal
        open={showResetConfirm}
        onClose={() => {
          if (!resetLocalData.isPending) {
            setShowResetConfirm(false)
          }
        }}
        onConfirm={() => resetLocalData.mutate()}
        isResetting={resetLocalData.isPending}
      />
      <RestoreBackupModal
        backup={restoreTarget}
        open={!!restoreTarget}
        onClose={() => setRestoreTarget(null)}
        onConfirm={() => {
          if (restoreTarget) {
            restoreBackup.mutate(restoreTarget.path)
          }
        }}
        isRestoring={restoreBackup.isPending}
      />
    </div>
  )
}

interface ResetLocalDataModalProps {
  open: boolean
  onClose: () => void
  onConfirm: () => void
  isResetting: boolean
}

function ResetLocalDataModal({
  open,
  onClose,
  onConfirm,
  isResetting,
}: ResetLocalDataModalProps) {
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Reset local data"
      dismissOnEscape={!isResetting}
    >
      <div className="space-y-4">
        <p className="text-sm text-slate-400">
          This removes the local desktop database and reloads the app with a fresh empty database.
        </p>
        <div className="rounded-md border border-amber-900 bg-amber-950 p-3 text-sm text-amber-100">
          Create a backup first if you may need this data again. This cannot be undone from the current install.
        </div>
        <div className="flex justify-end gap-2">
          <Button
            type="button"
            variant="ghost"
            onClick={onClose}
            disabled={isResetting}
            className="text-slate-300 hover:bg-slate-800"
          >
            Cancel
          </Button>
          <Button type="button" variant="destructive" onClick={onConfirm} disabled={isResetting}>
            {isResetting ? 'Resetting…' : 'Reset local data'}
          </Button>
        </div>
      </div>
    </Modal>
  )
}

function LicenseDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const licenseQuery = useQuery({
    queryKey: ['app-license'],
    queryFn: api.appGetLicense,
    enabled: open,
    staleTime: Infinity,
  })

  return (
    <Dialog open={open} onOpenChange={(nextOpen) => !nextOpen && onClose()}>
      <DialogContent className="max-w-3xl border bg-slate-800 p-6 text-slate-100 sm:rounded-xl">
        <DialogHeader className="text-left">
          <DialogTitle className="text-lg font-semibold text-slate-100">License</DialogTitle>
          <DialogDescription>GNU Affero General Public License, version 3</DialogDescription>
        </DialogHeader>
        {licenseQuery.data ? (
          <pre className="max-h-[60vh] overflow-auto whitespace-pre-wrap rounded-lg border border-slate-700 bg-slate-950 p-4 font-mono text-xs leading-5 text-slate-300">
            {licenseQuery.data}
          </pre>
        ) : licenseQuery.isError ? (
          <div className="rounded-lg border border-slate-700 bg-slate-950 p-4 text-sm text-red-400">
            {errorMessage(licenseQuery.error, 'Failed to load the license text.')}
          </div>
        ) : (
          <div className="rounded-lg border border-slate-700 bg-slate-950 p-4 text-sm text-slate-400">
            Loading license…
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}

function PathRow({ label, value }: { label: string; value?: string }) {
  return (
    <div>
      <dt className="text-slate-500">{label}</dt>
      <dd className="mt-1 break-all font-mono text-xs text-slate-200">{value ?? '—'}</dd>
    </div>
  )
}

interface RestoreBackupModalProps {
  backup: BackupInfo | null
  open: boolean
  onClose: () => void
  onConfirm: () => void
  isRestoring: boolean
}

function RestoreBackupModal({
  backup,
  open,
  onClose,
  onConfirm,
  isRestoring,
}: RestoreBackupModalProps) {
  if (!backup) return null

  return (
    <Modal open={open} onClose={onClose} title="Restore backup">
      <div className="space-y-4">
        <p className="text-sm text-slate-400">
          Restore <span className="text-slate-100">{backup.ledger_name}</span> from{' '}
          <span className="text-slate-100">{formatDateTime(backup.created_at)}</span>.
        </p>
        <div className="rounded-md border border-amber-900 bg-amber-950 p-3 text-sm text-amber-100">
          Restoring replaces the current desktop database and reloads the app immediately after success.
        </div>
        <div className="rounded-md border border-slate-800 bg-slate-950 p-3 text-xs text-slate-400">
          <div>{backup.path}</div>
          <div className="mt-2">App version in backup: {backup.app_version}</div>
          <div>Backup size: {formatBytes(backup.size_bytes)}</div>
        </div>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose} className="text-slate-300 hover:bg-slate-800">
            Cancel
          </Button>
          <Button type="button" variant="destructive" onClick={onConfirm} disabled={isRestoring}>
            {isRestoring ? 'Restoring…' : 'Restore backup'}
          </Button>
        </div>
      </div>
    </Modal>
  )
}

function formatBytes(bytes?: number) {
  if (!bytes && bytes !== 0) return '—'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function formatDateTime(value?: string) {
  if (!value) return '—'
  return new Date(value).toLocaleString()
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

function DatabaseArrowUpIcon({ className, ...props }: SVGProps<SVGSVGElement>) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={['lucide lucide-database-arrow-up', className].filter(Boolean).join(' ')}
      {...props}
    >
      <path d="M19 22v-6" />
      <path d="M21 12.536V5" />
      <path d="m22 19-3-3-3 3" />
      <path d="M3 12A9 3 0 0 0 14.457 14.886" />
      <path d="M3 5V19A9 3 0 0 0 13.318 21.968" />
      <ellipse cx="12" cy="5" rx="9" ry="3" />
    </svg>
  )
}

function DatabaseXIcon({ className, ...props }: SVGProps<SVGSVGElement>) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={['lucide lucide-database-x', className].filter(Boolean).join(' ')}
      {...props}
    >
      <path d="m17 17 5 5" />
      <path d="M19.323 13.744A9 3 0 0 0 21 12" />
      <path d="M21 13.127V5" />
      <path d="m22 17-5 5" />
      <path d="M3 12A9 3 0 0 0 13.563 14.954" />
      <path d="M3 5V19A9 3 0 0 0 13 21.981" />
      <ellipse cx="12" cy="5" rx="9" ry="3" />
    </svg>
  )
}
