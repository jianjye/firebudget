export type AppEnvironment = 'dev' | 'production'

function resolveAppEnvironment(): AppEnvironment {
  if (import.meta.env.VITE_FIREBUDGET_ENV === 'dev') return 'dev'
  if (import.meta.env.VITE_FIREBUDGET_ENV === 'production') return 'production'
  return import.meta.env.DEV ? 'dev' : 'production'
}

export const APP_ENVIRONMENT: AppEnvironment = resolveAppEnvironment()

export const APP_STATE_STORAGE_KEY =
  APP_ENVIRONMENT === 'dev' ? 'firebudget-dev-app-state' : 'firebudget-app-state'
