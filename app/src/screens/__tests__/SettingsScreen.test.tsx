import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { renderWithQuery } from '@/test/renderWithProviders'
import { mockInvoke } from '@/test/mockInvoke'
import { AppSettingsScreen } from '../SettingsScreen'

const reloadWindow = vi.fn()
const navigateMock = vi.fn()

vi.mock('@tanstack/react-router', async () => {
  const actual = await vi.importActual<typeof import('@tanstack/react-router')>('@tanstack/react-router')
  return {
    ...actual,
    useNavigate: () => navigateMock,
  }
})

vi.mock('@/lib/window', () => ({
  reloadWindow: () => reloadWindow(),
}))

beforeEach(() => {
  localStorage.clear()
  navigateMock.mockReset()

  mockInvoke('mcp_status', () => ({
    enabled: false,
    state: 'off',
    port: 37542,
    endpoint_url: 'http://127.0.0.1:37542/mcp',
    error: null,
    last_request_at: null,
  }))
  mockInvoke('mcp_get_token', () => null)
  mockInvoke('app_get_info', () => ({
    version: '0.1.0',
    environment: 'dev',
    identifier: 'org.firebudget.app.dev',
    data_dir: '/tmp/firebudget',
    db_path: '/tmp/firebudget/firebudget.db',
  }))
  mockInvoke('app_get_storage_paths', () => ({
    environment: 'dev',
    data_dir: '/tmp/firebudget',
    db_path: '/tmp/firebudget/firebudget.db',
    backup_dir: '/tmp/firebudget/backups',
    export_dir: '/tmp/firebudget/exports',
  }))
  mockInvoke('app_list_backups', () => [
    {
      path: '/tmp/firebudget/backups/backup.firebudget-backup',
      ledger_name: 'Main Ledger',
      created_at: '2026-04-18T02:00:00Z',
      app_version: '0.1.0',
      size_bytes: 1024,
    },
  ])
})

describe('AppSettingsScreen', () => {
  it('does not render budget-scoped controls on the app settings page', async () => {
    renderWithQuery(<AppSettingsScreen />)

    expect(await screen.findByText('Data tools')).toBeInTheDocument()
    expect(screen.queryByText('Ledger preferences')).not.toBeInTheDocument()
    expect(screen.queryByLabelText(/ledger name/i)).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /import from ynab/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /export budget data/i })).not.toBeInTheDocument()
  })

  it('renders app data tools and triggers a full data backup', async () => {
    const backupCalls: Array<{ ledgerName?: string }> = []

    mockInvoke('app_backup_now', (args) => {
      backupCalls.push(args as { ledgerName?: string })
      return {
        path: '/tmp/firebudget/backups/new.firebudget-backup',
        size_bytes: 2048,
      }
    })

    const user = userEvent.setup()
    renderWithQuery(<AppSettingsScreen />)

    expect(await screen.findByText('Data tools')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /export transactions csv/i })).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /full data backup/i }))

    await waitFor(() => expect(backupCalls).toHaveLength(1))
    expect(backupCalls[0]).toEqual({ ledgerName: undefined })
  })

  it('confirms before resetting local data', async () => {
    const resetCalls: Array<Record<string, never>> = []
    reloadWindow.mockReset()

    mockInvoke('app_reset_local_data', (args) => {
      resetCalls.push(args as Record<string, never>)
      return null
    })

    const user = userEvent.setup()
    renderWithQuery(<AppSettingsScreen />)

    await user.click(await screen.findByRole('button', { name: /reset local data/i }))

    expect(resetCalls).toHaveLength(0)
    expect(await screen.findByText(/this removes the local desktop database/i)).toBeInTheDocument()

    const dialog = screen.getByRole('dialog', { name: /reset local data/i })
    await user.click(within(dialog).getByRole('button', { name: /reset local data/i }))

    await waitFor(() => expect(resetCalls).toHaveLength(1))
    await waitFor(() => expect(reloadWindow).toHaveBeenCalled())
  })

  it('states the AGPL license and shows its full text on request', async () => {
    const licenseCalls: unknown[] = []
    mockInvoke('app_get_license', (args) => {
      licenseCalls.push(args)
      return 'GNU AFFERO GENERAL PUBLIC LICENSE\nVersion 3, 19 November 2007\n'
    })

    const user = userEvent.setup()
    renderWithQuery(<AppSettingsScreen />)

    expect(
      await screen.findByText(/licensed under the GNU Affero General Public License\s+version 3\. It comes with no warranty, to the extent permitted by law\./),
    ).toBeInTheDocument()
    expect(screen.getByText('Copyright (C) 2025-2026 Jian Jye')).toBeInTheDocument()
    expect(licenseCalls).toHaveLength(0)

    await user.click(screen.getByRole('button', { name: /view license/i }))

    const dialog = await screen.findByRole('dialog', { name: /license/i })
    expect(await within(dialog).findByText(/Version 3, 19 November 2007/)).toBeInTheDocument()
    expect(licenseCalls).toHaveLength(1)
  })

  it('shows an error when the license text cannot be loaded', async () => {
    mockInvoke('app_get_license', () => {
      throw new Error('license unavailable')
    })

    const user = userEvent.setup()
    renderWithQuery(<AppSettingsScreen />)

    await user.click(await screen.findByRole('button', { name: /view license/i }))

    const dialog = await screen.findByRole('dialog', { name: /license/i })
    expect(await within(dialog).findByText('license unavailable')).toBeInTheDocument()
  })

  it('restores a selected backup and reloads the app', async () => {
    const restoreCalls: Array<{ backupPath: string }> = []
    reloadWindow.mockReset()

    mockInvoke('app_backup_now', () => ({
      path: '/tmp/firebudget/backups/new.firebudget-backup',
      size_bytes: 2048,
    }))
    mockInvoke('app_export_transactions_csv', () => '/tmp/firebudget/exports/transactions.csv')
    mockInvoke('app_export_data', () => '/tmp/firebudget/exports/full.zip')
    mockInvoke('app_restore_from_backup', (args) => {
      restoreCalls.push(args as { backupPath: string })
      return null
    })

    const user = userEvent.setup()
    renderWithQuery(<AppSettingsScreen />)

    await user.click(await screen.findByRole('button', { name: /restore/i }))
    expect(await screen.findByText(/restoring replaces the current desktop database/i)).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /restore backup/i }))

    await waitFor(() => expect(restoreCalls).toHaveLength(1))
    expect(restoreCalls[0]).toMatchObject({
      backupPath: '/tmp/firebudget/backups/backup.firebudget-backup',
    })
    await waitFor(() => expect(reloadWindow).toHaveBeenCalled())
  })
})
