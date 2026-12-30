import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { renderWithQuery } from '@/test/renderWithProviders'
import { mockInvoke } from '@/test/mockInvoke'
import * as fileDialogs from '@/lib/fileDialogs'
import { FileUploadStep } from '../FileUploadStep'

vi.mock('@/lib/fileDialogs', () => ({
  pickYnabRegisterFile: vi.fn(),
  pickYnabPlanFile: vi.fn(),
}))

describe('FileUploadStep', () => {
  beforeEach(() => {
    const pickYnabRegisterFile = vi.mocked(fileDialogs.pickYnabRegisterFile)
    const pickYnabPlanFile = vi.mocked(fileDialogs.pickYnabPlanFile)
    pickYnabRegisterFile.mockReset()
    pickYnabPlanFile.mockReset()

    mockInvoke('ledger_get', () => ({
      id: 'ledger-1',
      name: 'Main',
      currency: 'USD',
      date_format: 'MDY',
      number_format: 'comma_dot',
      setup_status: 'ynab_import_pending',
      created_at: '',
      updated_at: '',
    }))
  })

  it('picks both files, parses them, and continues with the result', async () => {
    const user = userEvent.setup()
    const onComplete = vi.fn()
    const pickYnabRegisterFile = vi.mocked(fileDialogs.pickYnabRegisterFile)
    const pickYnabPlanFile = vi.mocked(fileDialogs.pickYnabPlanFile)

    pickYnabRegisterFile.mockResolvedValue({
      path: '/tmp/Register.csv',
      name: 'Register.csv',
    })
    pickYnabPlanFile.mockResolvedValue({
      path: '/tmp/Plan.csv',
      name: 'Plan.csv',
    })

    mockInvoke('import_ynab_parse', () => ({
      register: {
        accounts: ['Checking'],
        transactions: [],
        errors: [],
        stats: { total_rows: 10 },
      },
      plan: {
        category_groups: ['Food'],
        categories: { Food: ['Groceries'] },
        budgets: [],
        errors: [],
        stats: { total_rows: 5 },
      },
    }))

    renderWithQuery(
      <FileUploadStep
        ledgerId="ledger-1"
        onComplete={onComplete}
        onBack={() => {}}
        backLabel="Return to budgets"
      />,
    )

    await user.click(screen.getByRole('button', { name: /register\.csv/i }))
    await user.click(screen.getByRole('button', { name: /plan\.csv/i }))

    expect(screen.getByText('Register.csv')).toBeInTheDocument()
    expect(screen.getByText('Plan.csv')).toBeInTheDocument()
    expect(screen.queryByText('/tmp/Register.csv')).not.toBeInTheDocument()
    expect(screen.queryByText('/tmp/Plan.csv')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Return to budgets' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Parse Files' }))

    expect(await screen.findByText('Register.csv parsed')).toBeInTheDocument()
    expect(screen.getByText('Plan.csv parsed')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Continue' }))

    expect(onComplete).toHaveBeenCalledWith(
      expect.objectContaining({
        accounts: [{ name: 'Checking', detected_type: 'cash', confidence: 'low' }],
        category_groups: [{ name: 'Food', is_hidden: false }],
      }),
    )
  })

  it('accepts tab-separated .tsv exports', async () => {
    const user = userEvent.setup()
    vi.mocked(fileDialogs.pickYnabRegisterFile).mockResolvedValue({
      path: '/tmp/Register.tsv',
      name: 'Register.tsv',
    })
    vi.mocked(fileDialogs.pickYnabPlanFile).mockResolvedValue({
      path: '/tmp/Plan.txt',
      name: 'Plan.txt',
    })

    renderWithQuery(
      <FileUploadStep ledgerId="ledger-1" onComplete={() => {}} onBack={() => {}} />,
    )

    await user.click(screen.getByRole('button', { name: /register\.csv/i }))
    await user.click(screen.getByRole('button', { name: /plan\.csv/i }))

    expect(screen.getByText('Register.tsv')).toBeInTheDocument()
    expect(screen.getAllByText('File must be a .csv or .tsv file')).toHaveLength(1)
  })
})
