import { type ReactNode } from 'react'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { YnabImportScreen } from '../YnabImportScreen'

const { navigateMock, scrollToMock } = vi.hoisted(() => ({
  navigateMock: vi.fn(),
  scrollToMock: vi.fn(),
}))

window.scrollTo = scrollToMock

vi.mock('@tanstack/react-router', async () => {
  const actual = await vi.importActual<typeof import('@tanstack/react-router')>('@tanstack/react-router')
  return {
    ...actual,
    useNavigate: () => navigateMock,
  }
})

vi.mock('@/hooks/useLedgerContext', () => ({
  useLedgerContext: () => 'ledger-1',
}))

vi.mock('@/hooks/useLedgers', () => ({
  useLedger: () => ({ ledger: { id: 'ledger-1', name: 'Family Budget' } }),
}))

vi.mock('@/components/ynab-import', () => ({
  FileUploadStep: ({ onBack, onComplete, backLabel }: { onBack: () => void; onComplete: (result: never) => void; backLabel: string }) => (
    <>
      <button onClick={onBack}>{backLabel}</button>
      <button onClick={() => onComplete({
        accounts: [],
        category_groups: [],
        categories: [],
        budgets: [],
        transactions: {
          regular: [],
          transfers: [],
          unmatched_transfers: [],
          starting_balances: [],
        },
        errors: { register: [], plan: [] },
        stats: {
          register: { total_rows: 0, error_count: 0 },
          plan: { total_rows: 0, error_count: 0 },
          transfers: { total_transfers: 0, matched_pairs: 0, unmatched: 0 },
        },
      } as never)}>
        Continue
      </button>
    </>
  ),
  AccountConfigStep: ({ children }: { children?: ReactNode }) => children,
  CategoryReviewStep: ({ children }: { children?: ReactNode }) => children,
  ImportSummaryStep: ({ children }: { children?: ReactNode }) => children,
  ImportProgressStep: ({ children }: { children?: ReactNode }) => children,
}))

describe('YnabImportScreen', () => {
  it('returns directly to the budget list from the first step', async () => {
    navigateMock.mockReset()
    scrollToMock.mockReset()
    const user = userEvent.setup()

    render(<YnabImportScreen />)

    await user.click(screen.getByRole('button', { name: 'Return to budgets' }))

    expect(navigateMock).toHaveBeenCalledWith({ to: '/budgets' })
  })

  it('scrolls to the top when the wizard step changes', async () => {
    scrollToMock.mockReset()
    const user = userEvent.setup()

    render(<YnabImportScreen />)
    scrollToMock.mockClear()

    await user.click(screen.getByRole('button', { name: 'Continue' }))

    expect(scrollToMock).toHaveBeenCalledWith({ top: 0, left: 0, behavior: 'auto' })
  })
})
