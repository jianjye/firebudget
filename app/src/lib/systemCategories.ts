/** Keys of built-in categories; mirrors `SystemCategory::key()` in src-tauri/src/types/system_category.rs. */
export type SystemCategoryKey = 'inflow' | 'transfer' | 'asset_adjustment' | 'loan_interest_fees'

export function isSystemCategory(category: { system_key?: string | null }, key: SystemCategoryKey): boolean {
  return category.system_key === key
}

/** The built-in category whose money goes to Available to Budget. */
export function isInflowCategory(category: { system_key?: string | null }): boolean {
  return isSystemCategory(category, 'inflow')
}
