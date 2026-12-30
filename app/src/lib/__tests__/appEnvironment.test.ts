import { describe, expect, it } from 'vitest'
import { APP_ENVIRONMENT, APP_STATE_STORAGE_KEY } from '../appEnvironment'

describe('appEnvironment', () => {
  it('uses the dev persisted store key under test/dev builds', () => {
    expect(APP_ENVIRONMENT).toBe('dev')
    expect(APP_STATE_STORAGE_KEY).toBe('firebudget-dev-app-state')
  })
})
