import { beforeEach, describe, expect, it } from 'vitest'
import { ledgerList } from '@/lib/desktopApi'
import { mockInvoke, resetMockInvoke } from '@/test/mockInvoke'

const validLedger = {
  id: 'ledger-1',
  name: 'Household',
  currency: 'USD',
  setup_status: 'ready',
}

describe('desktopApi ledger validation', () => {
  beforeEach(() => resetMockInvoke())

  it('rejects a ledger response with missing setup_status', async () => {
    const { setup_status: _setupStatus, ...missingStatus } = validLedger
    mockInvoke('ledger_list', () => [missingStatus])

    await expect(ledgerList()).rejects.toThrow('missing string field "setup_status"')
  })

  it('rejects a ledger response with an unknown setup_status', async () => {
    mockInvoke('ledger_list', () => [{ ...validLedger, setup_status: 'unknown' }])

    await expect(ledgerList()).rejects.toThrow('invalid setup_status')
  })
})
