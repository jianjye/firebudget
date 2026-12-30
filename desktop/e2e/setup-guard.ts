// Mocha root hook: fails a spec whose per-spec setup failed in the launcher
// (e2e/wdio.conf.ts onWorkerStart). Errors thrown from WDIO's own hooks are
// only logged, so the guard has to live in Mocha.
export const mochaHooks = {
  beforeAll() {
    const error = process.env.FIREBUDGET_E2E_SPEC_SETUP_ERROR
    if (error) throw new Error(`Per-spec setup failed: ${error}`)
  },
}
