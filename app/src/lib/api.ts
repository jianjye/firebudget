import * as desktopApi from '@/lib/desktopApi'
import type {
  Account,
  AccountForm,
  Budget,
  BudgetSummary,
  BudgetUpdateResponse,
  BulkBudgetResult,
  Category,
  CategoryDeletionInfo,
  CategoryForm,
  CategoryGroup,
  CategoryGroupDeletionInfo,
  CsvImportResult,
  CsvPreviewResult,
  CategoryGroupForm,
  HistoricalCalculation,
  Ledger,
  MultiMonthBudgetSummary,
  VisibilityChange,
  YnabImportExecuteRequest,
  YnabImportExecuteResult,
  YnabParseError,
  YnabParseResult,
  YnabParsedAccount,
  YnabParsedCategory,
  YnabParsedTransaction,
  YnabTransferPair,
} from '@/types'
import { amountToMinor, getDefaultCurrencyMinorUnit, minorToAmount } from '@/lib/formatters'

const ledgerMinorUnitCache = new Map<string, number>()

function rememberLedgerMinorUnit(ledger: Ledger): Ledger {
  const normalized = ledgerWithDefaults(ledger)
  ledgerMinorUnitCache.set(
    normalized.id,
    normalized.currency_minor_unit ?? getDefaultCurrencyMinorUnit(normalized.currency),
  )
  return normalized
}

async function getLedgerMinorUnit(ledgerId: string): Promise<number> {
  const cached = ledgerMinorUnitCache.get(ledgerId)
  if (cached !== undefined) {
    return cached
  }

  const ledger = rememberLedgerMinorUnit(await desktopApi.ledgerGet(ledgerId))
  return ledger.currency_minor_unit
}

function ledgerWithDefaults(ledger: Ledger): Ledger {
  return {
    ...ledger,
    currency_name: ledger.currency_name || ledger.currency,
    currency_symbol: ledger.currency_symbol || ledger.currency,
    currency_minor_unit: ledger.currency_minor_unit ?? getDefaultCurrencyMinorUnit(ledger.currency),
    demo: ledger.demo ?? false,
    shared: ledger.shared ?? false,
    role: ledger.role ?? 'owner',
  }
}

function normalizeAccount(account: Account, minorUnit: number): Account {
  const currentBalanceMinor = account.current_balance_minor ?? 0

  return {
    ...account,
    transfer_category_id: account.transfer_category_id ?? null,
    current_balance_minor: currentBalanceMinor,
    current_balance: account.current_balance ?? minorToAmount(currentBalanceMinor, minorUnit),
    opening_balance_minor: account.opening_balance_minor ?? 0,
    is_closed: account.is_closed ?? !!account.closed_at,
  }
}

function normalizeCategory(category: Category): Category {
  return {
    ...category,
    is_hidden: category.is_hidden ?? false,
    is_system_category: category.is_system_category ?? false,
    system_key: category.system_key ?? null,
  }
}

function normalizeGroup(group: CategoryGroup): CategoryGroup {
  return {
    ...group,
    is_hidden: group.is_hidden ?? false,
    is_system_category_group: group.is_system_category_group ?? false,
    categories: group.categories?.map(normalizeCategory) ?? [],
  }
}

function sortGroups(groups: CategoryGroup[]): CategoryGroup[] {
  return [...groups].sort((a, b) => a.sort_order - b.sort_order)
}

function sortCategories(categories: Category[]): Category[] {
  return [...categories].sort((a, b) => a.sort_order - b.sort_order)
}

function buildGroupMap(
  groups: CategoryGroup[],
  categories: Category[],
  includeHidden: boolean,
): CategoryGroup[] {
  const groupedCategories = new Map<string, Category[]>()

  for (const category of sortCategories(categories)) {
    if (!includeHidden && category.is_hidden) continue
    const existing = groupedCategories.get(category.group_id) ?? []
    existing.push(normalizeCategory(category))
    groupedCategories.set(category.group_id, existing)
  }

  return sortGroups(groups)
    .filter((group) => includeHidden || !group.is_hidden)
    .map((group) => ({
      ...normalizeGroup(group),
      categories: groupedCategories.get(group.id) ?? [],
    }))
}

function transformBudget(raw: Budget, minorUnit: number): Budget {
  return {
    ...raw,
    budgeted: raw.budgeted ?? minorToAmount(raw.budgeted_minor, minorUnit),
    activity: raw.activity ?? minorToAmount(raw.activity_minor, minorUnit),
    available: raw.available ?? minorToAmount(raw.available_minor, minorUnit),
  }
}

function transformBudgetSummary(month: any, minorUnit: number): BudgetSummary {
  return {
    month: month.month,
    year: month.year,
    total_budgeted: minorToAmount(month.budgeted_minor, minorUnit),
    total_outflows: minorToAmount(month.total_outflows_minor ?? month.activity_minor, minorUnit),
    total_balance: minorToAmount(month.total_balance_minor, minorUnit),
    available_to_budget: minorToAmount(month.available_to_budget_minor, minorUnit),
    categories: (month.groups ?? []).flatMap((group: any) =>
      (group.categories ?? []).map((category: any) => ({
        category: normalizeCategory({
          id: category.category_id,
          ledger_id: '',
          group_id: group.group_id,
          name: category.category_name,
          sort_order: 0,
          is_hidden: category.is_hidden ?? false,
          is_system_category: category.is_system ?? false,
          created_at: '',
          updated_at: '',
        }),
        budget: transformBudget({
          id: `${category.category_id}-${month.year}-${month.month}`,
          ledger_id: '',
          category_id: category.category_id,
          year: month.year,
          month: month.month,
          budgeted_minor: category.budgeted_minor ?? 0,
          activity_minor: category.activity_minor ?? 0,
          available_minor: category.available_minor ?? 0,
          created_at: '',
          updated_at: '',
        }, minorUnit),
        group_name: group.group_name,
      })),
    ),
    groups: (month.groups ?? []).map((group: any, index: number) => ({
      id: group.group_id,
      name: group.group_name,
      sort_order: index,
      totals: {
        budgeted: minorToAmount(group.budgeted_minor, minorUnit),
        activity: minorToAmount(group.activity_minor, minorUnit),
        available: minorToAmount(group.available_minor, minorUnit),
      },
    })),
    summary_stats: {
      income_this_month: minorToAmount(month.income_minor, minorUnit),
      total_budgeted: minorToAmount(month.budgeted_minor, minorUnit),
      not_budgeted_last_month: minorToAmount(month.not_budgeted_last_month_minor, minorUnit),
      overspent_last_month: minorToAmount(month.overspent_last_month_minor, minorUnit),
      available_to_budget: minorToAmount(month.available_to_budget_minor, minorUnit),
    },
    hidden_categories_summary: {
      count: month.hidden_categories_summary?.count ?? 0,
      budgeted_minor: month.hidden_categories_summary?.budgeted_minor ?? 0,
      activity_minor: month.hidden_categories_summary?.activity_minor ?? 0,
      available_minor: month.hidden_categories_summary?.available_minor ?? 0,
      totals: {
        budgeted: minorToAmount(month.hidden_categories_summary?.budgeted_minor, minorUnit),
        activity: minorToAmount(month.hidden_categories_summary?.activity_minor, minorUnit),
        available: minorToAmount(month.hidden_categories_summary?.available_minor, minorUnit),
      },
    },
  }
}

interface DesktopYnabTransaction {
  row_number: number
  account: string
  date: string
  payee: string
  category_group?: string | null
  category?: string | null
  memo?: string | null
  amount_minor: number
  is_transfer: boolean
  is_starting_balance: boolean
  is_inflow: boolean
  transfer_to_account?: string | null
}

interface DesktopYnabParseResponse {
  register: {
    accounts: string[]
    transactions: DesktopYnabTransaction[]
    errors: string[]
    stats: { total_rows: number }
  }
  plan?: {
    category_groups: string[]
    categories: Record<string, string[]>
    budgets: Array<{
      category_group: string
      category: string
      year: number
      month: number
      budgeted_minor: number
    }>
    errors: string[]
    stats: { total_rows: number }
  } | null
}

const HIDDEN_YNAB_GROUP_NAME = 'Hidden Categories'

function compareYnabNames(a: string, b: string): number {
  return a.localeCompare(b, undefined, { sensitivity: 'base' })
}

function compareYnabGroups(a: string, b: string): number {
  const hiddenOrder = Number(a === HIDDEN_YNAB_GROUP_NAME) - Number(b === HIDDEN_YNAB_GROUP_NAME)
  if (hiddenOrder !== 0) return hiddenOrder
  return compareYnabNames(a, b)
}

function parseYnabError(message: string): YnabParseError {
  const match = message.match(/^Row (\d+):\s*(.*)$/)
  if (!match) {
    return { row_number: 0, error: message }
  }

  return {
    row_number: Number(match[1]),
    error: match[2] || 'Unknown error',
  }
}

function normalizeYnabTransaction(
  transaction: DesktopYnabTransaction,
): YnabParsedTransaction {
  return {
    row_number: transaction.row_number,
    account: transaction.account,
    date: transaction.date,
    payee: transaction.payee,
    category_group: transaction.category_group ?? '',
    category: transaction.category ?? '',
    memo: transaction.memo ?? '',
    amount_minor: transaction.amount_minor,
    is_transfer: transaction.is_transfer,
    is_starting_balance: transaction.is_starting_balance,
    is_inflow: transaction.is_inflow,
    transfer_to_account: transaction.transfer_to_account ?? undefined,
  }
}

function detectYnabAccount(accountName: string): YnabParsedAccount {
  const normalized = accountName.trim()
  const patterns = {
    credit: [
      /^cc\s/i,
      /credit\s*card/i,
      /\bvisa\b/i,
      /\bmastercard\b/i,
      /\bamex\b/i,
      /\bdiners\b/i,
      /\bdiscover\b/i,
    ],
    loan: [
      /\bloan\b/i,
      /\bmortgage\b/i,
      /\bfinancing\b/i,
      /\binstalment\b/i,
      /\binstallment\b/i,
      /\bhire\s*purchase\b/i,
      /\bcar\s*loan\b/i,
      /\bhome\s*loan\b/i,
      /\bpersonal\s*loan\b/i,
      /\bstudent\s*loan\b/i,
    ],
    tracking: [
      /\binvestment\b/i,
      /\bretirement\b/i,
      /\b401k\b/i,
      /\bira\b/i,
      /\bproperty\b/i,
      /\basset\b/i,
      /\bstock\b/i,
      /\bbroker/i,
      /\bepf\b/i,
      /\bkwsp\b/i,
      /\bfpx\b/i,
    ],
  } as const

  const exactPatterns = {
    credit: [/^cc\s/i, /credit\s*card/i],
    loan: [/\bloan\b/i, /\bmortgage\b/i],
    tracking: [/\binvestment\b/i, /\bretirement\b/i],
  } as const

  const detectedType =
    patterns.credit.some((pattern) => pattern.test(normalized)) ? 'credit'
      : patterns.loan.some((pattern) => pattern.test(normalized)) ? 'loan'
        : patterns.tracking.some((pattern) => pattern.test(normalized)) ? 'tracking'
          : 'cash'

  const confidence =
    detectedType === 'cash' ? 'low'
      : exactPatterns[detectedType].some((pattern) => pattern.test(normalized)) ? 'high'
        : 'medium'

  return {
    name: normalized,
    detected_type: detectedType,
    confidence,
  }
}

function matchYnabTransfers(
  transactions: YnabParsedTransaction[],
): { matchedPairs: YnabTransferPair[]; unmatched: YnabParsedTransaction[] } {
  const transfers = transactions.filter((transaction) => transaction.is_transfer)
  const matchedPairs: YnabTransferPair[] = []
  const matchedIndices = new Set<number>()
  const transfersByDate = new Map<string, YnabParsedTransaction[]>()

  for (const transaction of transfers) {
    const existing = transfersByDate.get(transaction.date) ?? []
    existing.push(transaction)
    transfersByDate.set(transaction.date, existing)
  }

  transfers.forEach((transaction, index) => {
    if (matchedIndices.has(index)) return

    const candidates = transfersByDate.get(transaction.date) ?? []
    const matchIndex = candidates.findIndex((candidate) => {
      if (candidate === transaction) return false
      const candidateIndex = transfers.indexOf(candidate)
      if (candidateIndex < 0 || matchedIndices.has(candidateIndex)) return false

      const amountsMatch = Math.abs(transaction.amount_minor + candidate.amount_minor) <= 1
      const accountsMatch =
        transaction.transfer_to_account === candidate.account &&
        candidate.transfer_to_account === transaction.account

      return amountsMatch && accountsMatch
    })

    if (matchIndex === -1) return

    const candidate = candidates[matchIndex]
    const candidateIndex = transfers.indexOf(candidate)
    if (candidateIndex < 0) return

    matchedIndices.add(index)
    matchedIndices.add(candidateIndex)

    if (transaction.amount_minor < 0) {
      matchedPairs.push({ outflow: transaction, inflow: candidate })
    } else {
      matchedPairs.push({ outflow: candidate, inflow: transaction })
    }
  })

  const unmatched = transfers.filter((_, index) => !matchedIndices.has(index))
  return { matchedPairs, unmatched }
}

function buildYnabParseResult(raw: DesktopYnabParseResponse): YnabParseResult {
  const plan = raw.plan ?? {
    category_groups: [],
    categories: {},
    budgets: [],
    errors: [],
    stats: { total_rows: 0 },
  }

  const normalizedTransactions = raw.register.transactions.map(normalizeYnabTransaction)
  const transfers = matchYnabTransfers(normalizedTransactions)
  const categoryGroupNames = Array.from(
    new Set([...plan.category_groups, ...Object.keys(plan.categories)]),
  ).sort(compareYnabGroups)
  const categories: YnabParsedCategory[] = categoryGroupNames.flatMap(
    (groupName) =>
      [...(plan.categories[groupName] ?? [])].sort(compareYnabNames).map((name) => ({
        name,
        group_name: groupName,
        is_hidden: groupName === HIDDEN_YNAB_GROUP_NAME,
      })),
  )

  return {
    accounts: raw.register.accounts.map(detectYnabAccount),
    category_groups: categoryGroupNames.map((name) => ({
      name,
      is_hidden: name === HIDDEN_YNAB_GROUP_NAME,
    })),
    categories,
    budgets: plan.budgets.filter((budget) => budget.budgeted_minor !== 0),
    transactions: {
      regular: normalizedTransactions.filter(
        (transaction) => !transaction.is_transfer && !transaction.is_starting_balance,
      ),
      transfers: transfers.matchedPairs,
      unmatched_transfers: transfers.unmatched,
      starting_balances: normalizedTransactions.filter(
        (transaction) => transaction.is_starting_balance,
      ),
    },
    errors: {
      register: raw.register.errors.map(parseYnabError),
      plan: plan.errors.map(parseYnabError),
    },
    stats: {
      register: {
        total_rows: raw.register.stats.total_rows,
        error_count: raw.register.errors.length,
      },
      plan: {
        total_rows: plan.stats.total_rows,
        error_count: plan.errors.length,
      },
      transfers: {
        total_transfers: normalizedTransactions.filter((transaction) => transaction.is_transfer).length,
        matched_pairs: transfers.matchedPairs.length,
        unmatched: transfers.unmatched.length,
      },
    },
  }
}

function buildYnabExecuteInput(request: YnabImportExecuteRequest) {
  const categoriesByGroup = request.categories.reduce<Record<string, string[]>>((acc, category) => {
    const existing = acc[category.group_name] ?? []
    if (!existing.includes(category.name)) {
      existing.push(category.name)
    }
    acc[category.group_name] = existing
    return acc
  }, {})

  const matchedTransfers = matchYnabTransfers(request.transfer_transactions)

  return {
    ledger_id: request.ledger_id,
    category_groups: request.category_groups.map((group) => group.name),
    categories: categoriesByGroup,
    accounts: request.accounts.map((account) => ({
      name: account.name,
      detected_type: account.type,
      transfer_category_key: account.transfer_category_key,
    })),
    transactions: request.transactions.filter(
      (transaction) => !transaction.is_transfer && !transaction.is_starting_balance,
    ),
    starting_balances: request.starting_balances,
    transfer_pairs: matchedTransfers.matchedPairs.map((pair) => [pair.outflow, pair.inflow]),
    unmatched_transfers: request.transactions.filter((transaction) => transaction.is_transfer),
    budgets: request.budgets,
  }
}

class ApiClient {
  async getLedgers(): Promise<Ledger[]> {
    const ledgers = await desktopApi.ledgerList()
    return ledgers.map(rememberLedgerMinorUnit)
  }

  async getLedger(id: string): Promise<Ledger> {
    const ledger = await desktopApi.ledgerGet(id)
    return rememberLedgerMinorUnit(ledger)
  }

  async createLedger(data: {
    name: string
    description?: string
    currency?: string
    date_format?: string
    number_format?: string
    setup_method: 'template' | 'ynab'
  }): Promise<Ledger> {
    const { setup_method, ...input } = data
    const ledger = await desktopApi.ledgerCreate(input, setup_method)
    return rememberLedgerMinorUnit(ledger)
  }

  async updateLedger(
    id: string,
    data: {
      name?: string
      description?: string
      currency?: string
      date_format?: string
      number_format?: string
    },
  ): Promise<Ledger> {
    const ledger = await desktopApi.ledgerUpdatePreferences(id, data)
    return rememberLedgerMinorUnit(ledger)
  }

  async getAllAccounts(ledgerId: string): Promise<{ open: Account[]; closed: Account[] }> {
    const minorUnit = await getLedgerMinorUnit(ledgerId)
    const accounts = (await desktopApi.accountList(ledgerId)).map((account) =>
      normalizeAccount(account, minorUnit),
    )

    return {
      open: accounts.filter((account) => !account.is_closed),
      closed: accounts.filter((account) => account.is_closed),
    }
  }

  async getAccounts(ledgerId: string): Promise<Account[]> {
    const { open } = await this.getAllAccounts(ledgerId)
    return open
  }

  async getAccount(ledgerId: string, id: string): Promise<Account> {
    const minorUnit = await getLedgerMinorUnit(ledgerId)
    const account = await desktopApi.accountGet(id)
    return normalizeAccount(account, minorUnit)
  }

  async createAccount(ledgerId: string, data: AccountForm): Promise<Account> {
    const minorUnit = await getLedgerMinorUnit(ledgerId)
    const account = await desktopApi.accountCreate(ledgerId, {
      name: data.name,
      account_type: data.account_type,
      transfer_category_id: data.transfer_category_id,
      opening_balance_minor: amountToMinor(data.balance, minorUnit),
    })
    return normalizeAccount(account, minorUnit)
  }

  async updateAccount(ledgerId: string, id: string, data: Partial<AccountForm>): Promise<Account> {
    const minorUnit = await getLedgerMinorUnit(ledgerId)
    const account = await desktopApi.accountUpdate(id, { name: data.name })
    return normalizeAccount(account, minorUnit)
  }

  async closeAccount(ledgerId: string, id: string): Promise<Account> {
    const minorUnit = await getLedgerMinorUnit(ledgerId)
    const account = await desktopApi.accountClose(id)
    return normalizeAccount(account, minorUnit)
  }

  async reopenAccount(ledgerId: string, id: string): Promise<Account> {
    const minorUnit = await getLedgerMinorUnit(ledgerId)
    const account = await desktopApi.accountReopen(id)
    return normalizeAccount(account, minorUnit)
  }

  async getCategories(ledgerId: string): Promise<Category[]> {
    const groups = await this.getCategoryGroups(ledgerId, true)
    return sortCategories(
      groups.flatMap((group) => group.categories?.map(normalizeCategory) ?? []),
    )
  }

  async getCategoryGroups(ledgerId: string, includeHidden = false): Promise<CategoryGroup[]> {
    const groups = await desktopApi.categoryGroupList(ledgerId)
    const hasNestedCategories = groups.some((group) => Array.isArray(group.categories))

    if (!hasNestedCategories) {
      const categories = await desktopApi.categoryList(ledgerId)
      return buildGroupMap(groups, categories, includeHidden)
    }

    return sortGroups(groups.map(normalizeGroup))
      .filter((group) => includeHidden || !group.is_hidden)
      .map((group) => ({
        ...group,
        categories: sortCategories(group.categories ?? [])
          .filter((category) => includeHidden || !category.is_hidden),
      }))
  }

  async createCategoryGroup(ledgerId: string, data: CategoryGroupForm): Promise<CategoryGroup> {
    const group = await desktopApi.categoryGroupCreate(ledgerId, data.name)
    return normalizeGroup(group)
  }

  async updateCategoryGroup(
    _ledgerId: string,
    id: string,
    data: Partial<CategoryGroupForm & Pick<CategoryGroup, 'is_hidden'>>,
  ): Promise<CategoryGroup> {
    const group = await desktopApi.categoryGroupUpdate(id, {
      name: data.name,
      sort_order: data.sort_order,
      is_hidden: data.is_hidden,
    })
    return normalizeGroup(group)
  }

  async deleteCategoryGroup(
    _ledgerId: string,
    id: string,
    reassignToGroupId?: string | null,
  ): Promise<void> {
    return desktopApi.categoryGroupDelete(id, reassignToGroupId)
  }

  async batchUpdateCategoryGroupSortOrders(
    _ledgerId: string,
    updates: { id: string; sort_order: number }[],
  ): Promise<number> {
    return desktopApi.categoryGroupBatchUpdateSortOrders(updates)
  }

  async reorderCategoryGroupCategories(
    _ledgerId: string,
    groupId: string,
    categoryIds: string[],
  ): Promise<void> {
    return desktopApi.categoryGroupReorderCategories(groupId, categoryIds)
  }

  async getCategoryGroupDeletionInfo(
    _ledgerId: string,
    groupId: string,
  ): Promise<CategoryGroupDeletionInfo> {
    return desktopApi.categoryGroupDeletionInfo(groupId)
  }

  async createCategory(ledgerId: string, data: CategoryForm): Promise<Category> {
    const category = await desktopApi.categoryCreate(ledgerId, data.group_id, data.name)
    return normalizeCategory(category)
  }

  async updateCategory(
    _ledgerId: string,
    id: string,
    data: Partial<CategoryForm & Pick<Category, 'is_hidden'>>,
  ): Promise<Category> {
    const category = await desktopApi.categoryUpdate(id, {
      name: data.name,
      group_id: data.group_id,
      sort_order: data.sort_order,
      is_hidden: data.is_hidden,
    })
    return normalizeCategory(category)
  }

  async deleteCategory(
    _ledgerId: string,
    id: string,
    reassignToCategoryId?: string | null,
  ): Promise<void> {
    return desktopApi.categoryDelete(id, reassignToCategoryId)
  }

  async updateCategoriesVisibility(_ledgerId: string, updates: VisibilityChange[]): Promise<number> {
    return desktopApi.categoryVisibilityBulk(
      updates.map((update) => ({
        ...update,
        type: update.type === 'group' ? 'category_group' : update.type,
      })),
    )
  }

  async getCategoryDeletionInfo(
    _ledgerId: string,
    categoryId: string,
  ): Promise<CategoryDeletionInfo> {
    return desktopApi.categoryDeletionInfo(categoryId)
  }

  async getMultiMonthBudget(
    ledgerId: string,
    startYear: number,
    startMonth: number,
    endYear: number,
    endMonth: number,
  ): Promise<MultiMonthBudgetSummary> {
    const minorUnit = await getLedgerMinorUnit(ledgerId)
    const months = await desktopApi.budgetGetMonthRange(ledgerId, {
      start_year: startYear,
      start_month: startMonth,
      end_year: endYear,
      end_month: endMonth,
    })
    const requestedMonths = months.map((month) => transformBudgetSummary(month, minorUnit))

    return {
      months: requestedMonths,
      start_year: startYear,
      start_month: startMonth,
      month_count: requestedMonths.length,
    }
  }

  async updateBudgetAmount(
    ledgerId: string,
    year: number,
    month: number,
    categoryId: string,
    amount: number,
  ): Promise<BudgetUpdateResponse> {
    const minorUnit = await getLedgerMinorUnit(ledgerId)
    const budget = await desktopApi.budgetUpdateAmount(
      ledgerId,
      categoryId,
      year,
      month,
      amountToMinor(amount, minorUnit),
    )

    return {
      budget: transformBudget(budget, minorUnit),
    }
  }

  async copyBudgetFromPrevious(
    ledgerId: string,
    year: number,
    month: number,
  ): Promise<{ copied_count: number; budgets: Budget[] }> {
    const minorUnit = await getLedgerMinorUnit(ledgerId)
    const budgets = await desktopApi.budgetCopyFromPrevious(ledgerId, year, month)
    return {
      copied_count: budgets.length,
      budgets: budgets.map((budget) => transformBudget(budget, minorUnit)),
    }
  }

  async calculateHistoricalBudget(
    ledgerId: string,
    categoryId: string,
    calculationType: string,
    year: number,
    month: number,
  ): Promise<HistoricalCalculation> {
    const minorUnit = await getLedgerMinorUnit(ledgerId)
    const result = await desktopApi.budgetCalculateHistorical(
      ledgerId,
      categoryId,
      calculationType,
      year,
      month,
    )

    return {
      ...result,
      result_value: minorToAmount(result.result_value, minorUnit),
      calculated_amount: minorToAmount(result.result_value, minorUnit),
      month_breakdown: result.month_breakdown.map((entry) => ({
        ...entry,
        value: minorToAmount(entry.value, minorUnit),
      })),
    }
  }

  async bulkCalculateHistorical(
    ledgerId: string,
    calculationType: string,
    year: number,
    month: number,
  ): Promise<BulkBudgetResult> {
    const minorUnit = await getLedgerMinorUnit(ledgerId)
    const result = await desktopApi.budgetBulkCalculateHistorical(
      ledgerId,
      calculationType,
      year,
      month,
    )

    return {
      ...result,
      success: result.failed_count === 0,
      total_categories: result.results.length,
      successful_updates: result.updated_count,
      failed_updates: result.failed_count,
      calculation_type: calculationType,
      target_period: `${year}-${String(month).padStart(2, '0')}`,
      results: result.results.map((item) => ({
        ...item,
        budgeted_minor: item.budgeted_minor,
        new_amount: minorToAmount(item.budgeted_minor ?? 0, minorUnit),
        error: item.error ?? null,
      })),
    }
  }

  async previewCsvImport(
    _ledgerId: string,
    filePath: string,
    dateFormat?: string,
  ): Promise<{
    success: boolean
    transactions: Array<{ date: string; payee: string; memo: string; amount: number }>
    total_count: number
    parsed_count: number
    skipped_count: number
    column_mapping: CsvPreviewResult['column_mapping']
    earliest_transaction_date: string | null
    total_rows_processed: number
    warnings: string[]
    corrections: CsvPreviewResult['corrections']
    date_range: { oldest: string | null; newest: string | null }
  }> {
    const minorUnit = await getLedgerMinorUnit(_ledgerId)
    const result = await desktopApi.importCsvPreview(_ledgerId, filePath, dateFormat)
    const previewTransactions = result.transactions.map((transaction) => ({
      date: transaction.date,
      payee: transaction.payee,
      memo: transaction.memo,
      amount: minorToAmount(transaction.amount_minor, minorUnit),
    }))

    const dates = previewTransactions
      .map((transaction) => transaction.date)
      .filter((value) => value && value.trim().length > 0)
      .sort()

    const warnings: string[] = []
    if (result.corrections.empty_payees > 0) {
      warnings.push(`${result.corrections.empty_payees} transaction${result.corrections.empty_payees === 1 ? ' has' : 's have'} empty payee (will use 'Unknown')`)
    }
    if (result.corrections.invalid_dates > 0) {
      warnings.push(`${result.corrections.invalid_dates} transaction${result.corrections.invalid_dates === 1 ? ' has' : 's have'} invalid date (will use today's date)`)
    }
    if (result.corrections.invalid_amounts > 0) {
      warnings.push(`${result.corrections.invalid_amounts} transaction${result.corrections.invalid_amounts === 1 ? ' has' : 's have'} invalid amount (will use 0)`)
    }
    const emptyRows = result.corrections.empty_rows ?? 0
    if (emptyRows > 0) {
      warnings.push(`${emptyRows} empty row${emptyRows === 1 ? '' : 's'} will be skipped`)
    }

    return {
      success: true,
      transactions: previewTransactions,
      total_count: result.total_count,
      parsed_count: result.total_count,
      skipped_count: 0,
      column_mapping: result.column_mapping,
      earliest_transaction_date: dates[0] ?? null,
      total_rows_processed: result.total_count,
      warnings,
      corrections: result.corrections,
      date_range: {
        oldest: dates[0] ?? null,
        newest: dates[dates.length - 1] ?? null,
      },
    }
  }

  async importTransactionsFromCsv(
    ledgerId: string,
    filePath: string,
    accountId: string,
    dateFormat?: string,
  ): Promise<{
    success: boolean
    imported_count: number
    skipped_count: number
    corrected_count?: number
    correction_summary?: string[]
    import_id?: string
    affected_months: Array<{ year: number; month: number }>
  }> {
    const result: CsvImportResult = await desktopApi.importCsvExecute(
      ledgerId,
      accountId,
      filePath,
      dateFormat,
    )

    const correctionSummary = result.correction_summary ?? []

    return {
      success: true,
      imported_count: result.imported_count,
      skipped_count: result.skipped_count,
      corrected_count: result.corrected_count,
      correction_summary: correctionSummary,
      import_id: result.import_id,
      affected_months: result.affected_months,
    }
  }

  async parseYnabFiles(
    registerCsvPath: string,
    planCsvPath: string,
    ledgerId: string,
  ): Promise<YnabParseResult> {
    const ledger = await desktopApi.ledgerGet(ledgerId)
    const raw = await desktopApi.importYnabParse(
      ledgerId,
      registerCsvPath,
      planCsvPath,
      ledger.date_format,
    ) as DesktopYnabParseResponse

    return buildYnabParseResult(raw)
  }

  async executeYnabImport(
    request: YnabImportExecuteRequest,
  ): Promise<YnabImportExecuteResult> {
    const raw = await desktopApi.importYnabExecute(
      buildYnabExecuteInput(request),
    ) as {
      success: boolean
      errors?: string[]
      affected_months?: Array<{ year: number; month: number }>
      stats?: {
        groups_created: number
        categories_created: number
        accounts_created: number
        transactions_created: number
        budgets_set: number
      }
    }

    return {
      success: raw.success,
      ledger_id: raw.success ? request.ledger_id : undefined,
      stats: raw.stats ? {
        accounts_created: raw.stats.accounts_created,
        category_groups_created: raw.stats.groups_created,
        categories_created: raw.stats.categories_created,
        transactions_created: raw.stats.transactions_created,
        budgets_created: raw.stats.budgets_set,
      } : undefined,
      errors: raw.errors ?? [],
      affected_months: raw.affected_months ?? [],
    }
  }
}

export const apiClient = new ApiClient()
