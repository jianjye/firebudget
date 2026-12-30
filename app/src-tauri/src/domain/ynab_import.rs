use std::collections::{HashMap, HashSet};

use chrono::NaiveDate;
use regex::Regex;
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};

use crate::db::repositories::{
    accounts as account_repo, budgets as budget_repo, categories as cat_repo,
    transactions as txn_repo,
};
use crate::domain::money;
use crate::domain::timestamps::now_iso;
use crate::errors::AppError;
use crate::types::dto::{
    AccountDto, BudgetDto, TransactionDto, UpdateCategoryGroupInput, UpdateCategoryInput,
};
use crate::types::enums::{AccountType, CategorySource, TransferType};
use crate::types::ids::new_id;

// ---------------------------------------------------------------------------
// Structs
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct YnabTransaction {
    pub row_number: usize,
    pub account: String,
    pub date: String, // YYYY-MM-DD
    pub payee: String,
    pub category_group: Option<String>,
    pub category: Option<String>,
    pub memo: Option<String>,
    pub amount_minor: i64,
    pub is_transfer: bool,
    pub is_starting_balance: bool,
    pub is_inflow: bool,
    pub transfer_to_account: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct YnabBudgetEntry {
    pub category_group: String,
    pub category: String,
    pub year: i32,
    pub month: i32,
    pub budgeted_minor: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RegisterParseResult {
    pub accounts: Vec<String>,
    pub transactions: Vec<YnabTransaction>,
    pub errors: Vec<String>,
    pub stats: RegisterStats,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RegisterStats {
    pub total_rows: usize,
    pub parsed_rows: usize,
    pub skipped_rows: usize,
    pub transfer_count: usize,
    pub starting_balance_count: usize,
    pub account_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlanParseResult {
    pub category_groups: Vec<String>,
    pub categories: HashMap<String, Vec<String>>, // group -> [categories]
    pub budgets: Vec<YnabBudgetEntry>,
    pub errors: Vec<String>,
    pub stats: PlanStats,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlanStats {
    pub total_rows: usize,
    pub parsed_rows: usize,
    pub skipped_rows: usize,
    pub group_count: usize,
    pub category_count: usize,
    pub budget_entry_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TransferMatchResult {
    pub matched_pairs: Vec<(YnabTransaction, YnabTransaction)>,
    pub unmatched: Vec<YnabTransaction>,
    pub stats: TransferMatchStats,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TransferMatchStats {
    pub total_transfers: usize,
    pub matched_count: usize,
    pub unmatched_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct YnabAccountConfig {
    pub name: String,
    pub detected_type: String,
    pub transfer_category_key: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct YnabImportData {
    pub category_groups: Vec<String>,
    pub categories: HashMap<String, Vec<String>>,
    pub accounts: Vec<YnabAccountConfig>,
    pub transactions: Vec<YnabTransaction>,
    pub starting_balances: Vec<YnabTransaction>,
    pub transfer_pairs: Vec<(YnabTransaction, YnabTransaction)>,
    pub unmatched_transfers: Vec<YnabTransaction>,
    pub budgets: Vec<YnabBudgetEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct YnabImportResult {
    pub success: bool,
    pub stats: ImportStats,
    pub errors: Vec<String>,
    pub affected_months: Vec<AffectedMonth>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AffectedMonth {
    pub year: i32,
    pub month: i32,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ImportStats {
    pub groups_created: usize,
    pub categories_created: usize,
    pub accounts_created: usize,
    pub transactions_created: usize,
    pub transfers_created: usize,
    pub starting_balances_created: usize,
    pub budgets_set: usize,
}

// ---------------------------------------------------------------------------
// 1. Account Type Detection
// ---------------------------------------------------------------------------

pub fn detect_account_type(name: &str) -> (String, String) {
    let patterns: &[(&str, &[&str])] = &[
        (
            "credit",
            &[
                r"credit\s*card",
                r"\bvisa\b",
                r"\bmastercard\b",
                r"\bamex\b",
                r"^cc\s",
            ],
        ),
        (
            "loan",
            &[
                r"\bloan\b",
                r"\bmortgage\b",
                r"\bfinancing\b",
                r"\binstall?ment\b",
            ],
        ),
        (
            "tracking",
            &[
                r"\binvestment\b",
                r"\bretirement\b",
                r"\b401k\b",
                r"\bproperty\b",
                r"\basset\b",
                r"\bstock\b",
            ],
        ),
    ];

    let lower = name.to_lowercase();
    for (acct_type, regexes) in patterns {
        for pat in *regexes {
            if let Ok(re) = Regex::new(&format!("(?i){}", pat)) {
                if re.is_match(&lower) {
                    return (acct_type.to_string(), "high".to_string());
                }
            }
        }
    }

    ("cash".to_string(), "default".to_string())
}

/// YNAB exports tab-separated files for plans whose currency uses a decimal
/// comma, and spreadsheet apps in those regions save semicolon-separated
/// "CSV" files. Pick whichever of tab, semicolon, or comma appears most in
/// the header line, defaulting to comma.
fn detect_delimiter(content: &str) -> u8 {
    let header = content.lines().next().unwrap_or("");
    [b'\t', b';', b',']
        .into_iter()
        .map(|d| (d, header.bytes().filter(|&b| b == d).count()))
        .filter(|&(_, count)| count > 0)
        .max_by_key(|&(_, count)| count)
        .map(|(d, _)| d)
        .unwrap_or(b',')
}

// ---------------------------------------------------------------------------
// 2. Register Parser
// ---------------------------------------------------------------------------

pub fn parse_register(
    csv_content: &str,
    date_format: &str,
    minor_unit: u32,
) -> Result<RegisterParseResult, AppError> {
    // Remove UTF-8 BOM
    let content = csv_content.strip_prefix('\u{feff}').unwrap_or(csv_content);

    let mut reader = csv::ReaderBuilder::new()
        .flexible(true)
        .delimiter(detect_delimiter(content))
        .from_reader(content.as_bytes());

    // Map headers (case-insensitive)
    let headers = reader
        .headers()
        .map_err(|e| AppError::ImportError(format!("Failed to read CSV headers: {}", e)))?
        .clone();

    let header_map: HashMap<String, usize> = headers
        .iter()
        .enumerate()
        .map(|(i, h)| (h.trim().to_lowercase(), i))
        .collect();

    // Validate required columns
    let required = ["account", "date", "payee", "outflow", "inflow"];
    for col in &required {
        if !header_map.contains_key(*col) {
            return Err(AppError::ImportError(format!(
                "Missing required column: '{}'",
                col
            )));
        }
    }

    let col_account = header_map["account"];
    let col_date = header_map["date"];
    let col_payee = header_map["payee"];
    let col_outflow = header_map["outflow"];
    let col_inflow = header_map["inflow"];
    let col_category_group = header_map.get("category group").copied();
    let col_category = header_map.get("category").copied();
    let col_memo = header_map.get("memo").copied();

    let mut transactions = Vec::new();
    let mut accounts_set: HashSet<String> = HashSet::new();
    let mut errors = Vec::new();
    let mut total_rows = 0usize;
    let mut skipped_rows = 0usize;

    for (row_idx, result) in reader.records().enumerate() {
        total_rows += 1;
        let row_number = row_idx + 2; // 1-indexed, skip header

        let record = match result {
            Ok(r) => r,
            Err(e) => {
                errors.push(format!("Row {}: CSV parse error: {}", row_number, e));
                skipped_rows += 1;
                continue;
            }
        };

        let get_field = |idx: usize| -> String { record.get(idx).unwrap_or("").trim().to_string() };

        let account = get_field(col_account);
        if account.is_empty() {
            errors.push(format!("Row {}: Empty account name", row_number));
            skipped_rows += 1;
            continue;
        }

        let date_str = get_field(col_date);
        let date = match parse_ynab_date(&date_str, date_format) {
            Some(d) => d.format("%Y-%m-%d").to_string(),
            None => {
                errors.push(format!(
                    "Row {}: Invalid date '{}' for format '{}'",
                    row_number, date_str, date_format
                ));
                skipped_rows += 1;
                continue;
            }
        };

        let payee = get_field(col_payee);
        let category_group = col_category_group
            .map(|i| get_field(i))
            .filter(|s| !s.is_empty());
        let category = col_category.map(|i| get_field(i)).filter(|s| !s.is_empty());
        let memo = col_memo.map(|i| get_field(i)).filter(|s| !s.is_empty());

        let outflow = parse_currency_amount(&get_field(col_outflow), minor_unit);
        let inflow = parse_currency_amount(&get_field(col_inflow), minor_unit);
        let amount_minor = inflow - outflow;

        let is_transfer = payee.starts_with("Transfer : ");
        let is_starting_balance = payee == "Starting Balance";
        let is_inflow = category_group.as_deref() == Some("Inflow");

        let transfer_to_account = if is_transfer {
            Some(payee.trim_start_matches("Transfer : ").to_string())
        } else {
            None
        };

        accounts_set.insert(account.clone());

        transactions.push(YnabTransaction {
            row_number,
            account,
            date,
            payee,
            category_group,
            category,
            memo,
            amount_minor,
            is_transfer,
            is_starting_balance,
            is_inflow,
            transfer_to_account,
        });
    }

    let mut accounts: Vec<String> = accounts_set.into_iter().collect();
    accounts.sort();

    let transfer_count = transactions.iter().filter(|t| t.is_transfer).count();
    let starting_balance_count = transactions
        .iter()
        .filter(|t| t.is_starting_balance)
        .count();
    let parsed_rows = transactions.len();

    Ok(RegisterParseResult {
        stats: RegisterStats {
            total_rows,
            parsed_rows,
            skipped_rows,
            transfer_count,
            starting_balance_count,
            account_count: accounts.len(),
        },
        accounts,
        transactions,
        errors,
    })
}

// ---------------------------------------------------------------------------
// 3. Plan (Budget) Parser
// ---------------------------------------------------------------------------

pub fn parse_plan(csv_content: &str, minor_unit: u32) -> Result<PlanParseResult, AppError> {
    let content = csv_content.strip_prefix('\u{feff}').unwrap_or(csv_content);

    let mut reader = csv::ReaderBuilder::new()
        .flexible(true)
        .delimiter(detect_delimiter(content))
        .from_reader(content.as_bytes());

    let headers = reader
        .headers()
        .map_err(|e| AppError::ImportError(format!("Failed to read CSV headers: {}", e)))?
        .clone();

    let header_map: HashMap<String, usize> = headers
        .iter()
        .enumerate()
        .map(|(i, h)| (h.trim().to_lowercase(), i))
        .collect();

    let required = ["month", "category group", "category", "assigned"];
    for col in &required {
        if !header_map.contains_key(*col) {
            return Err(AppError::ImportError(format!(
                "Missing required column: '{}'",
                col
            )));
        }
    }

    let col_month = header_map["month"];
    let col_group = header_map["category group"];
    let col_category = header_map["category"];
    let col_assigned = header_map["assigned"];

    let mut budgets = Vec::new();
    let mut groups_set: HashSet<String> = HashSet::new();
    let mut categories_map: HashMap<String, HashSet<String>> = HashMap::new();
    let mut errors = Vec::new();
    let mut total_rows = 0usize;
    let mut skipped_rows = 0usize;

    for (row_idx, result) in reader.records().enumerate() {
        total_rows += 1;
        let row_number = row_idx + 2;

        let record = match result {
            Ok(r) => r,
            Err(e) => {
                errors.push(format!("Row {}: CSV parse error: {}", row_number, e));
                skipped_rows += 1;
                continue;
            }
        };

        let get_field = |idx: usize| -> String { record.get(idx).unwrap_or("").trim().to_string() };

        let month_str = get_field(col_month);
        let group = get_field(col_group);
        let category = get_field(col_category);
        let assigned_str = get_field(col_assigned);

        if group.is_empty() || category.is_empty() {
            skipped_rows += 1;
            continue;
        }

        // Skip "Credit Card Payments" group
        if group == "Credit Card Payments" {
            skipped_rows += 1;
            continue;
        }

        // Skip system categories
        if category == "Inflow: Ready to Assign" || group == "Internal Master Category" {
            skipped_rows += 1;
            continue;
        }

        let (year, month) = match parse_ynab_month(&month_str) {
            Some((y, m)) => (y, m),
            None => {
                errors.push(format!(
                    "Row {}: Invalid month format '{}'",
                    row_number, month_str
                ));
                skipped_rows += 1;
                continue;
            }
        };

        let budgeted_minor = parse_currency_amount(&assigned_str, minor_unit);

        // Detect hidden categories
        let is_hidden = group == "Hidden Categories";
        let effective_group = if is_hidden {
            "Hidden Categories".to_string()
        } else {
            group.clone()
        };

        groups_set.insert(effective_group.clone());
        categories_map
            .entry(effective_group.clone())
            .or_default()
            .insert(category.clone());

        budgets.push(YnabBudgetEntry {
            category_group: effective_group,
            category,
            year,
            month,
            budgeted_minor,
        });
    }

    let mut category_groups: Vec<String> = groups_set.into_iter().collect();
    category_groups.sort();

    let categories: HashMap<String, Vec<String>> = categories_map
        .into_iter()
        .map(|(k, v)| {
            let mut cats: Vec<String> = v.into_iter().collect();
            cats.sort();
            (k, cats)
        })
        .collect();

    let category_count: usize = categories.values().map(|v| v.len()).sum();
    let parsed_rows = budgets.len();

    Ok(PlanParseResult {
        stats: PlanStats {
            total_rows,
            parsed_rows,
            skipped_rows,
            group_count: category_groups.len(),
            category_count,
            budget_entry_count: budgets.len(),
        },
        category_groups,
        categories,
        budgets,
        errors,
    })
}

// ---------------------------------------------------------------------------
// 4. Transfer Matcher
// ---------------------------------------------------------------------------

pub fn match_transfers(transactions: &[YnabTransaction]) -> TransferMatchResult {
    let transfers: Vec<&YnabTransaction> = transactions.iter().filter(|t| t.is_transfer).collect();

    let mut matched_pairs: Vec<(YnabTransaction, YnabTransaction)> = Vec::new();
    let mut used: HashSet<usize> = HashSet::new(); // row_numbers already matched

    for (i, t1) in transfers.iter().enumerate() {
        if used.contains(&t1.row_number) {
            continue;
        }

        let target_account = match &t1.transfer_to_account {
            Some(a) => a,
            None => continue,
        };

        // Find complement: same date, opposite amount, accounts cross-reference
        let mut best_match: Option<usize> = None;
        for (j, t2) in transfers.iter().enumerate() {
            if i == j || used.contains(&t2.row_number) {
                continue;
            }

            let amounts_complement = (t1.amount_minor + t2.amount_minor).abs() <= 1; // allow 1 cent rounding
            let accounts_cross = t1.date == t2.date
                && *target_account == t2.account
                && t2.transfer_to_account.as_deref() == Some(&t1.account);

            if amounts_complement && accounts_cross {
                best_match = Some(j);
                break;
            }
        }

        if let Some(j) = best_match {
            used.insert(t1.row_number);
            used.insert(transfers[j].row_number);
            // Outflow first (negative amount)
            if t1.amount_minor <= 0 {
                matched_pairs.push(((*t1).clone(), transfers[j].clone()));
            } else {
                matched_pairs.push((transfers[j].clone(), (*t1).clone()));
            }
        }
    }

    let unmatched: Vec<YnabTransaction> = transfers
        .iter()
        .filter(|t| !used.contains(&t.row_number))
        .cloned()
        .cloned()
        .collect();

    let total_transfers = transfers.len();
    let matched_count = matched_pairs.len() * 2;

    TransferMatchResult {
        stats: TransferMatchStats {
            total_transfers,
            matched_count,
            unmatched_count: unmatched.len(),
        },
        matched_pairs,
        unmatched,
    }
}

// ---------------------------------------------------------------------------
// 5. Import Executor
// ---------------------------------------------------------------------------

pub fn execute_ynab_import(
    conn: &mut Connection,
    ledger_id: &str,
    data: YnabImportData,
) -> Result<YnabImportResult, AppError> {
    // Duplicate-import protection: reject if this ledger already has a
    // successful YNAB import on record.
    let prior_success: i64 = conn
        .prepare(
            "SELECT COUNT(*) FROM ynab_imports
              WHERE ledger_id = ?1 AND status = 'success'",
        )
        .map_err(|e| AppError::StorageError(e.to_string()))?
        .query_row([ledger_id], |row| row.get(0))
        .map_err(|e| AppError::StorageError(e.to_string()))?;
    if prior_success > 0 {
        return Err(AppError::ImportError(
            "This ledger already has a successful YNAB import. \
             Delete the existing data before importing again."
                .to_string(),
        ));
    }

    let ynab_id = new_id();
    let now = now_iso();

    // Persist a pending `ynab_imports` row before mutating. Uses autocommit so
    // the audit record survives even if the inner transaction rolls back.
    conn.execute(
        "INSERT INTO ynab_imports
            (id, ledger_id, status, stats, error_message, created_at, updated_at)
         VALUES (?1, ?2, 'pending', NULL, NULL, ?3, ?3)",
        params![ynab_id, ledger_id, now],
    )
    .map_err(|e| AppError::StorageError(e.to_string()))?;

    let inner_result = execute_ynab_import_inner(conn, ledger_id, data);

    let updated_at = now_iso();
    match &inner_result {
        Ok(r) if r.success => {
            let stats_json = serde_json::to_string(&r.stats).unwrap_or_default();
            let _ = conn.execute(
                "UPDATE ynab_imports
                    SET status = 'success',
                        stats = ?1,
                        updated_at = ?2
                  WHERE id = ?3",
                params![stats_json, updated_at, ynab_id],
            );
        }
        Ok(r) => {
            let err_msg = if r.errors.is_empty() {
                "Import failed with unknown errors".to_string()
            } else {
                r.errors.join("\n")
            };
            let _ = conn.execute(
                "UPDATE ynab_imports
                    SET status = 'failed',
                        error_message = ?1,
                        updated_at = ?2
                  WHERE id = ?3",
                params![err_msg, updated_at, ynab_id],
            );
        }
        Err(e) => {
            let _ = conn.execute(
                "UPDATE ynab_imports
                    SET status = 'failed',
                        error_message = ?1,
                        updated_at = ?2
                  WHERE id = ?3",
                params![e.to_string(), updated_at, ynab_id],
            );
        }
    }

    inner_result
}

fn execute_ynab_import_inner(
    conn: &mut Connection,
    ledger_id: &str,
    data: YnabImportData,
) -> Result<YnabImportResult, AppError> {
    let mut errors: Vec<String> = Vec::new();
    let mut stats = ImportStats {
        groups_created: 0,
        categories_created: 0,
        accounts_created: 0,
        transactions_created: 0,
        transfers_created: 0,
        starting_balances_created: 0,
        budgets_set: 0,
    };

    let tx = conn
        .transaction()
        .map_err(|e| AppError::StorageError(e.to_string()))?;

    // ------ Phase 1: Create category groups ------
    let mut group_id_map: HashMap<String, String> = HashMap::new();
    for group_name in &data.category_groups {
        match crate::domain::categories::create_category_group(&tx, ledger_id, group_name) {
            Ok(g) => {
                let group_id = g.id.clone();
                if group_name == "Hidden Categories" {
                    if let Err(e) = crate::domain::categories::update_category_group(
                        &tx,
                        &group_id,
                        UpdateCategoryGroupInput {
                            name: None,
                            sort_order: None,
                            is_hidden: Some(true),
                        },
                    ) {
                        errors.push(format!(
                            "Failed to mark group '{}' hidden: {}",
                            group_name, e
                        ));
                    }
                }
                group_id_map.insert(group_name.clone(), group_id);
                stats.groups_created += 1;
            }
            Err(e) => {
                errors.push(format!("Failed to create group '{}': {}", group_name, e));
            }
        }
    }

    // ------ Phase 2: Create categories ------
    let mut category_id_map: HashMap<(String, String), String> = HashMap::new(); // (group, cat) -> id
    for (group_name, cats) in &data.categories {
        let group_id = match group_id_map.get(group_name) {
            Some(id) => id.clone(),
            None => {
                errors.push(format!(
                    "Group '{}' not found, skipping its categories",
                    group_name
                ));
                continue;
            }
        };
        for cat_name in cats {
            match crate::domain::categories::create_category(&tx, ledger_id, &group_id, cat_name) {
                Ok(c) => {
                    let category_id = c.id.clone();
                    if group_name == "Hidden Categories" {
                        if let Err(e) = crate::domain::categories::update_category(
                            &tx,
                            &category_id,
                            UpdateCategoryInput {
                                name: None,
                                group_id: None,
                                sort_order: None,
                                is_hidden: Some(true),
                            },
                        ) {
                            errors.push(format!(
                                "Failed to mark category '{}/{}' hidden: {}",
                                group_name, cat_name, e
                            ));
                        }
                    }
                    category_id_map.insert((group_name.clone(), cat_name.clone()), category_id);
                    stats.categories_created += 1;
                }
                Err(e) => {
                    errors.push(format!(
                        "Failed to create category '{}/{}': {}",
                        group_name, cat_name, e
                    ));
                }
            }
        }
    }

    // ------ Phase 3: Create accounts ------
    let mut account_id_map: HashMap<String, String> = HashMap::new(); // name -> id
    let mut account_type_map: HashMap<String, String> = HashMap::new(); // name -> type

    // Lookup system categories
    let inflow_cat = cat_repo::find_system_category(
        &tx,
        ledger_id,
        crate::types::system_category::SystemCategory::Inflow,
    )?;
    let asset_adj_cat = cat_repo::find_system_category(
        &tx,
        ledger_id,
        crate::types::system_category::SystemCategory::AssetAdjustment,
    )?;
    let transfer_cat = cat_repo::find_system_category(
        &tx,
        ledger_id,
        crate::types::system_category::SystemCategory::Transfer,
    )?;

    for account_config in &data.accounts {
        let account_name = &account_config.name;
        let acct_type = account_config.detected_type.as_str();

        // For loan/tracking, we need a transfer category
        let transfer_category_id = if acct_type == "loan" || acct_type == "tracking" {
            let Some(category_key) = account_config.transfer_category_key.as_deref() else {
                errors.push(format!(
                    "Account '{}' requires a transfer category",
                    account_name
                ));
                continue;
            };

            let Some((group_name, category_name)) = category_key.split_once(':') else {
                errors.push(format!(
                    "Invalid transfer category key '{}' for account '{}'",
                    category_key, account_name
                ));
                continue;
            };

            match category_id_map.get(&(group_name.to_string(), category_name.to_string())) {
                Some(id) => Some(id.clone()),
                None => {
                    errors.push(format!(
                        "Transfer category '{}' was not found for account '{}'",
                        category_key, account_name
                    ));
                    continue;
                }
            }
        } else {
            None
        };

        // Insert account directly (skip domain create_account to avoid auto starting balance)
        let now = now_iso();
        let account = AccountDto {
            id: new_id(),
            ledger_id: ledger_id.to_string(),
            name: account_name.clone(),
            account_type: acct_type.to_string(),
            closed_at: None,
            transfer_category_id,
            current_balance_minor: Some(0),
            created_at: now.clone(),
            updated_at: now,
        };
        match account_repo::insert(&tx, &account) {
            Ok(()) => {
                account_id_map.insert(account_name.clone(), account.id.clone());
                account_type_map.insert(account_name.clone(), acct_type.to_string());
                stats.accounts_created += 1;
            }
            Err(e) => {
                errors.push(format!(
                    "Failed to create account '{}': {}",
                    account_name, e
                ));
            }
        }
    }

    // ------ Phase 4: Create regular transactions (non-transfer, non-starting-balance) ------
    let now = now_iso();
    for txn in &data.transactions {
        let account_id = match account_id_map.get(&txn.account) {
            Some(id) => id.clone(),
            None => {
                errors.push(format!(
                    "Row {}: Account '{}' not found",
                    txn.row_number, txn.account
                ));
                continue;
            }
        };

        // Resolve category
        let category_id = if txn.is_inflow {
            Some(inflow_cat.id.clone())
        } else if let (Some(ref grp), Some(ref cat)) = (&txn.category_group, &txn.category) {
            category_id_map
                .get(&(grp.clone(), cat.clone()))
                .cloned()
                .or_else(|| {
                    // Fallback: try to find by name in existing categories
                    None
                })
        } else {
            None
        };

        let budget_impact = crate::domain::transactions::regular_budget_impact(
            &tx,
            &account_id,
            category_id.as_deref(),
        )?;

        let payee = if txn.payee.is_empty() {
            "(no payee)".to_string()
        } else {
            txn.payee.clone()
        };

        let category_has_value = category_id.is_some();
        let dto = TransactionDto {
            id: new_id(),
            ledger_id: ledger_id.to_string(),
            account_id,
            category_id,
            category_has_value,
            payee,
            memo: txn.memo.clone(),
            amount_minor: txn.amount_minor,
            date: txn.date.clone(),
            transfer_pair_id: None,
            transfer_account_id: None,
            transfer_type: None,
            budget_impact,
            running_balance_minor: 0,
            import_id: None,
            recurring_occurrence_id: None,
            cleared_at: None,
            reconciled_at: None,
            account_name: None,
            category_display: None,
            display_payee: None,
            account_is_closed: None,
            transfer_account_name: None,
            transfer_account_is_closed: None,
            loan_interest_posting_id: None,
            created_at: now.clone(),
            updated_at: now.clone(),
        };

        match txn_repo::insert(&tx, &dto) {
            Ok(()) => stats.transactions_created += 1,
            Err(e) => errors.push(format!(
                "Row {}: Failed to insert transaction: {}",
                txn.row_number, e
            )),
        }
    }

    // ------ Phase 5: Create starting balance transactions ------
    for txn in &data.starting_balances {
        let account_id = match account_id_map.get(&txn.account) {
            Some(id) => id.clone(),
            None => {
                errors.push(format!(
                    "Row {}: Account '{}' not found for starting balance",
                    txn.row_number, txn.account
                ));
                continue;
            }
        };

        let acct_type = account_type_map
            .get(&txn.account)
            .map(|s| s.as_str())
            .unwrap_or("cash");
        let (cat_id, budget_impact) = if acct_type == "loan" || acct_type == "tracking" {
            (asset_adj_cat.id.clone(), false)
        } else {
            (inflow_cat.id.clone(), true)
        };

        let dto = TransactionDto {
            id: new_id(),
            ledger_id: ledger_id.to_string(),
            account_id,
            category_id: Some(cat_id),
            category_has_value: true,
            payee: crate::domain::transactions::STARTING_BALANCE_PAYEE.to_string(),
            memo: txn.memo.clone(),
            amount_minor: txn.amount_minor,
            date: txn.date.clone(),
            transfer_pair_id: None,
            transfer_account_id: None,
            transfer_type: None,
            budget_impact,
            running_balance_minor: 0,
            import_id: None,
            recurring_occurrence_id: None,
            cleared_at: None,
            reconciled_at: None,
            account_name: None,
            category_display: None,
            display_payee: None,
            account_is_closed: None,
            transfer_account_name: None,
            transfer_account_is_closed: None,
            loan_interest_posting_id: None,
            created_at: now.clone(),
            updated_at: now.clone(),
        };

        match txn_repo::insert(&tx, &dto) {
            Ok(()) => stats.starting_balances_created += 1,
            Err(e) => errors.push(format!(
                "Row {}: Failed to insert starting balance: {}",
                txn.row_number, e
            )),
        }
    }

    // ------ Phase 6: Create transfer pairs ------
    for (outflow, inflow) in &data.transfer_pairs {
        let from_account_id = match account_id_map.get(&outflow.account) {
            Some(id) => id.clone(),
            None => {
                errors.push(format!(
                    "Row {}: From account '{}' not found for transfer",
                    outflow.row_number, outflow.account
                ));
                continue;
            }
        };
        let to_account_id = match account_id_map.get(&inflow.account) {
            Some(id) => id.clone(),
            None => {
                errors.push(format!(
                    "Row {}: To account '{}' not found for transfer",
                    inflow.row_number, inflow.account
                ));
                continue;
            }
        };

        let from_type_str = account_type_map
            .get(&outflow.account)
            .map(|s| s.as_str())
            .unwrap_or("cash");
        let to_type_str = account_type_map
            .get(&inflow.account)
            .map(|s| s.as_str())
            .unwrap_or("cash");

        let from_acct_type = match AccountType::parse(from_type_str) {
            Ok(t) => t,
            Err(e) => {
                errors.push(format!("Row {}: {}", outflow.row_number, e));
                continue;
            }
        };
        let to_acct_type = match AccountType::parse(to_type_str) {
            Ok(t) => t,
            Err(e) => {
                errors.push(format!("Row {}: {}", inflow.row_number, e));
                continue;
            }
        };

        let from_account = match account_repo::get(&tx, &from_account_id) {
            Ok(a) => a,
            Err(e) => {
                errors.push(format!("Row {}: {}", outflow.row_number, e));
                continue;
            }
        };
        let to_account = match account_repo::get(&tx, &to_account_id) {
            Ok(a) => a,
            Err(e) => {
                errors.push(format!("Row {}: {}", inflow.row_number, e));
                continue;
            }
        };

        let transfer_pair_id = new_id();

        // Delegate to the shared TransferType so the import stays in sync with
        // the rest of the app (payee strings, budget impact, category routing).
        let tt = TransferType::detect(from_acct_type, to_acct_type);
        let (out_budget, in_budget) = tt.budget_impact();
        let (out_payee, in_payee) = tt.payee_format(&outflow.account, &inflow.account);
        let (out_src, in_src) = tt.category_sources();

        let out_cat_id = match resolve_transfer_category(
            &from_account,
            &to_account,
            out_src,
            &transfer_cat.id,
        ) {
            Ok(id) => id,
            Err(e) => {
                errors.push(format!("Row {}: {}", outflow.row_number, e));
                continue;
            }
        };
        let in_cat_id =
            match resolve_transfer_category(&from_account, &to_account, in_src, &transfer_cat.id) {
                Ok(id) => id,
                Err(e) => {
                    errors.push(format!("Row {}: {}", inflow.row_number, e));
                    continue;
                }
            };
        let transfer_type = tt.to_string();

        let out_dto = TransactionDto {
            id: new_id(),
            ledger_id: ledger_id.to_string(),
            account_id: from_account_id.clone(),
            category_id: Some(out_cat_id),
            category_has_value: true,
            payee: out_payee,
            memo: outflow.memo.clone(),
            amount_minor: -(outflow.amount_minor.abs().max(inflow.amount_minor.abs())),
            date: outflow.date.clone(),
            transfer_pair_id: Some(transfer_pair_id.clone()),
            transfer_account_id: Some(to_account_id.clone()),
            transfer_type: Some(transfer_type.clone()),
            budget_impact: out_budget,
            running_balance_minor: 0,
            import_id: None,
            recurring_occurrence_id: None,
            cleared_at: None,
            reconciled_at: None,
            account_name: None,
            category_display: None,
            display_payee: None,
            account_is_closed: None,
            transfer_account_name: None,
            transfer_account_is_closed: None,
            loan_interest_posting_id: None,
            created_at: now.clone(),
            updated_at: now.clone(),
        };

        let in_dto = TransactionDto {
            id: new_id(),
            ledger_id: ledger_id.to_string(),
            account_id: to_account_id.clone(),
            category_id: Some(in_cat_id),
            category_has_value: true,
            payee: in_payee,
            memo: inflow.memo.clone(),
            amount_minor: outflow.amount_minor.abs().max(inflow.amount_minor.abs()),
            date: inflow.date.clone(),
            transfer_pair_id: Some(transfer_pair_id),
            transfer_account_id: Some(from_account_id),
            transfer_type: Some(transfer_type),
            budget_impact: in_budget,
            running_balance_minor: 0,
            import_id: None,
            recurring_occurrence_id: None,
            cleared_at: None,
            reconciled_at: None,
            account_name: None,
            category_display: None,
            display_payee: None,
            account_is_closed: None,
            transfer_account_name: None,
            transfer_account_is_closed: None,
            loan_interest_posting_id: None,
            created_at: now.clone(),
            updated_at: now.clone(),
        };

        match txn_repo::insert(&tx, &out_dto) {
            Ok(()) => {}
            Err(e) => {
                errors.push(format!(
                    "Row {}: Failed to insert outflow transfer: {}",
                    outflow.row_number, e
                ));
                continue;
            }
        }
        match txn_repo::insert(&tx, &in_dto) {
            Ok(()) => {}
            Err(e) => {
                errors.push(format!(
                    "Row {}: Failed to insert inflow transfer: {}",
                    inflow.row_number, e
                ));
                continue;
            }
        }
        stats.transfers_created += 1;
    }

    // ------ Phase 6b: Insert unmatched transfers as regular transactions ------
    for txn in &data.unmatched_transfers {
        let account_id = match account_id_map.get(&txn.account) {
            Some(id) => id.clone(),
            None => continue,
        };

        let payee = if txn.payee.is_empty() {
            "(unmatched transfer)".to_string()
        } else {
            txn.payee.clone()
        };

        let dto = TransactionDto {
            id: new_id(),
            ledger_id: ledger_id.to_string(),
            account_id,
            category_id: Some(transfer_cat.id.clone()),
            category_has_value: true,
            payee,
            memo: txn.memo.clone(),
            amount_minor: txn.amount_minor,
            date: txn.date.clone(),
            transfer_pair_id: None,
            transfer_account_id: None,
            transfer_type: None,
            budget_impact: false,
            running_balance_minor: 0,
            import_id: None,
            recurring_occurrence_id: None,
            cleared_at: None,
            reconciled_at: None,
            account_name: None,
            category_display: None,
            display_payee: None,
            account_is_closed: None,
            transfer_account_name: None,
            transfer_account_is_closed: None,
            loan_interest_posting_id: None,
            created_at: now.clone(),
            updated_at: now.clone(),
        };

        match txn_repo::insert(&tx, &dto) {
            Ok(()) => stats.transactions_created += 1,
            Err(e) => errors.push(format!(
                "Row {}: Failed to insert unmatched transfer: {}",
                txn.row_number, e
            )),
        }
    }

    // ------ Phase 7: Set budgets ------
    for entry in &data.budgets {
        if entry.budgeted_minor == 0 {
            continue;
        }

        let cat_key = (entry.category_group.clone(), entry.category.clone());
        let category_id = match category_id_map.get(&cat_key) {
            Some(id) => id.clone(),
            None => continue, // Category not created (e.g. Credit Card Payments)
        };

        let budget = BudgetDto {
            id: new_id(),
            ledger_id: ledger_id.to_string(),
            category_id: category_id.clone(),
            year: entry.year,
            month: entry.month,
            budgeted_minor: entry.budgeted_minor,
            activity_minor: 0,
            available_minor: 0,
            created_at: now.clone(),
            updated_at: now.clone(),
        };

        match budget_repo::upsert(&tx, &budget) {
            Ok(()) => stats.budgets_set += 1,
            Err(e) => errors.push(format!(
                "Failed to set budget for '{}/{}' {}-{:02}: {}",
                entry.category_group, entry.category, entry.year, entry.month, e
            )),
        }
    }

    // ------ Phase 8: Recalculate running balances for all accounts ------
    for (_name, account_id) in &account_id_map {
        if let Err(e) = crate::domain::running_balances::recalculate(&tx, account_id, None) {
            errors.push(format!(
                "Failed to recalculate running balance for account: {}",
                e
            ));
        }
    }

    // ------ Phase 9: Recalculate budgets for all affected categories ------
    // Collect unique (category_id, earliest year, earliest month)
    let mut budget_recalc: HashMap<String, (i32, i32)> = HashMap::new();

    // From transactions
    for txn in &data.transactions {
        if let (Some(ref grp), Some(ref cat)) = (&txn.category_group, &txn.category) {
            if let Some(cat_id) = category_id_map.get(&(grp.clone(), cat.clone())) {
                let (y, m) = crate::domain::transactions::parse_year_month(&txn.date);
                budget_recalc
                    .entry(cat_id.clone())
                    .and_modify(|(ey, em)| {
                        if (y, m) < (*ey, *em) {
                            *ey = y;
                            *em = m;
                        }
                    })
                    .or_insert((y, m));
            }
        }
    }

    // From starting balances (inflow category)
    if !data.starting_balances.is_empty() {
        let mut earliest = (9999i32, 12i32);
        for txn in &data.starting_balances {
            let acct_type = account_type_map
                .get(&txn.account)
                .map(|s| s.as_str())
                .unwrap_or("cash");
            if acct_type == "cash" || acct_type == "credit" {
                let (y, m) = crate::domain::transactions::parse_year_month(&txn.date);
                if (y, m) < earliest {
                    earliest = (y, m);
                }
            }
        }
        if earliest.0 < 9999 {
            budget_recalc
                .entry(inflow_cat.id.clone())
                .and_modify(|(ey, em)| {
                    if earliest < (*ey, *em) {
                        *ey = earliest.0;
                        *em = earliest.1;
                    }
                })
                .or_insert(earliest);
        }
    }

    // From budgets
    for entry in &data.budgets {
        let cat_key = (entry.category_group.clone(), entry.category.clone());
        if let Some(cat_id) = category_id_map.get(&cat_key) {
            budget_recalc
                .entry(cat_id.clone())
                .and_modify(|(ey, em)| {
                    if (entry.year, entry.month) < (*ey, *em) {
                        *ey = entry.year;
                        *em = entry.month;
                    }
                })
                .or_insert((entry.year, entry.month));
        }
    }

    for (cat_id, (year, month)) in &budget_recalc {
        if let Err(e) =
            crate::domain::budgets::recalculate_from(&tx, ledger_id, cat_id, *year, *month)
        {
            errors.push(format!("Failed to recalculate budget for category: {}", e));
        }
    }

    let mut affected_months = std::collections::HashSet::new();
    for txn in &data.transactions {
        affected_months.insert(crate::domain::transactions::parse_year_month(&txn.date));
    }
    for txn in &data.starting_balances {
        affected_months.insert(crate::domain::transactions::parse_year_month(&txn.date));
    }
    for (outflow, inflow) in &data.transfer_pairs {
        affected_months.insert(crate::domain::transactions::parse_year_month(&outflow.date));
        affected_months.insert(crate::domain::transactions::parse_year_month(&inflow.date));
    }
    for txn in &data.unmatched_transfers {
        affected_months.insert(crate::domain::transactions::parse_year_month(&txn.date));
    }
    for budget in &data.budgets {
        affected_months.insert((budget.year, budget.month));
    }

    if !errors.is_empty() {
        // Atomic import: any failure rolls back the entire transaction.
        // Dropping `tx` without calling commit() rolls back automatically.
        drop(tx);
        return Ok(YnabImportResult {
            success: false,
            stats: ImportStats::default(),
            errors,
            affected_months: Vec::new(),
        });
    }

    let transitioned = tx.execute(
        "UPDATE ledgers SET setup_status = 'ready'
         WHERE id = ?1 AND setup_status = 'ynab_import_pending'",
        [ledger_id],
    )?;
    if transitioned != 1 {
        return Err(AppError::ImportError(
            "Budget setup state changed before the YNAB import could commit.".to_string(),
        ));
    }

    tx.commit()
        .map_err(|e| AppError::StorageError(e.to_string()))?;

    Ok(YnabImportResult {
        success: true,
        stats,
        errors,
        affected_months: affected_months
            .into_iter()
            .map(|(year, month)| AffectedMonth { year, month })
            .collect(),
    })
}

// ---------------------------------------------------------------------------
// Helper functions
// ---------------------------------------------------------------------------

fn ynab_date_formats_for(format: &str) -> Vec<&'static str> {
    match format {
        "MDY" => vec!["%m/%d/%Y", "%Y-%m-%d", "%m-%d-%Y"],
        "DMY" => vec!["%d/%m/%Y", "%Y-%m-%d", "%d-%m-%Y", "%d.%m.%Y"],
        "YMD" => vec!["%Y-%m-%d", "%Y/%m/%d"],
        "MM/DD/YYYY" => vec!["%m/%d/%Y"],
        "DD/MM/YYYY" => vec!["%d/%m/%Y"],
        "YYYY-MM-DD" => vec!["%Y-%m-%d"],
        _ => vec!["%m/%d/%Y", "%Y-%m-%d", "%d/%m/%Y"],
    }
}

/// Parse a date string using the configured date format preference.
fn parse_ynab_date(date_str: &str, date_format: &str) -> Option<NaiveDate> {
    let trimmed = date_str.trim();
    ynab_date_formats_for(date_format)
        .into_iter()
        .find_map(|format| NaiveDate::parse_from_str(trimmed, format).ok())
}

/// Parse YNAB month format: "Jan 2023" or "January 2023"
fn parse_ynab_month(month_str: &str) -> Option<(i32, i32)> {
    let s = month_str.trim();

    // Try "Jan 2023" (abbreviated)
    if let Ok(d) = NaiveDate::parse_from_str(&format!("01 {}", s), "%d %b %Y") {
        return Some((d.year() as i32, d.month() as i32));
    }

    // Try "January 2023" (full)
    if let Ok(d) = NaiveDate::parse_from_str(&format!("01 {}", s), "%d %B %Y") {
        return Some((d.year() as i32, d.month() as i32));
    }

    None
}

use chrono::Datelike;

/// Parse a currency string like "$1,234.56" or "1.234,56" into minor units.
fn parse_currency_amount(s: &str, minor_unit: u32) -> i64 {
    let s = s.trim();
    if s.is_empty() {
        return 0;
    }

    let mut sanitized = String::new();
    let mut last_separator_index: Option<usize> = None;

    for ch in s.chars() {
        if ch.is_ascii_digit() {
            sanitized.push(ch);
        } else if ch == '.' || ch == ',' {
            sanitized.push(ch);
            last_separator_index = Some(sanitized.len() - 1);
        } else if ch == '-' && sanitized.is_empty() {
            sanitized.push(ch);
        }
    }

    if sanitized.is_empty() || sanitized == "-" {
        return 0;
    }

    let normalized = sanitized
        .chars()
        .enumerate()
        .filter_map(|(index, ch)| {
            if ch.is_ascii_digit() || (ch == '-' && index == 0) {
                return Some(ch);
            }

            if Some(index) == last_separator_index {
                return Some('.');
            }

            None
        })
        .collect::<String>();

    money::parse_canonical_amount_to_minor(&normalized, minor_unit).unwrap_or(0)
}

/// Resolve a category id for one side of a transfer pair based on the
/// CategorySource routing in the shared TransferType.
fn resolve_transfer_category(
    from: &AccountDto,
    to: &AccountDto,
    source: CategorySource,
    system_transfer_id: &str,
) -> Result<String, AppError> {
    match source {
        CategorySource::SystemTransfer => Ok(system_transfer_id.to_string()),
        CategorySource::FromTransferCategory => {
            from.transfer_category_id.clone().ok_or_else(|| {
                AppError::ImportError(format!(
                    "Account '{}' is missing a transfer category",
                    from.name
                ))
            })
        }
        CategorySource::ToTransferCategory => to.transfer_category_id.clone().ok_or_else(|| {
            AppError::ImportError(format!(
                "Account '{}' is missing a transfer category",
                to.name
            ))
        }),
    }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::params;

    #[test]
    fn test_detect_credit_card() {
        let (t, c) = detect_account_type("Chase Credit Card");
        assert_eq!(t, "credit");
        assert_eq!(c, "high");
    }

    #[test]
    fn test_detect_visa() {
        let (t, _) = detect_account_type("My Visa");
        assert_eq!(t, "credit");
    }

    #[test]
    fn test_detect_mastercard() {
        let (t, _) = detect_account_type("MasterCard Gold");
        assert_eq!(t, "credit");
    }

    #[test]
    fn test_detect_amex() {
        let (t, _) = detect_account_type("Amex Platinum");
        assert_eq!(t, "credit");
    }

    #[test]
    fn test_detect_cc_prefix() {
        let (t, _) = detect_account_type("CC Main");
        assert_eq!(t, "credit");
    }

    #[test]
    fn test_detect_loan() {
        let (t, _) = detect_account_type("Car Loan");
        assert_eq!(t, "loan");
    }

    #[test]
    fn test_detect_mortgage() {
        let (t, _) = detect_account_type("Home Mortgage");
        assert_eq!(t, "loan");
    }

    #[test]
    fn test_detect_financing() {
        let (t, _) = detect_account_type("Furniture Financing");
        assert_eq!(t, "loan");
    }

    #[test]
    fn test_detect_installment() {
        let (t, _) = detect_account_type("Monthly Installment");
        assert_eq!(t, "loan");

        let (t2, _) = detect_account_type("Phone Instalment Plan");
        assert_eq!(t2, "loan");
    }

    #[test]
    fn test_detect_investment() {
        let (t, _) = detect_account_type("Vanguard Investment");
        assert_eq!(t, "tracking");
    }

    #[test]
    fn test_detect_retirement() {
        let (t, _) = detect_account_type("Retirement Fund");
        assert_eq!(t, "tracking");
    }

    #[test]
    fn test_detect_401k() {
        let (t, _) = detect_account_type("Company 401K");
        assert_eq!(t, "tracking");
    }

    #[test]
    fn test_detect_property() {
        let (t, _) = detect_account_type("Rental Property");
        assert_eq!(t, "tracking");
    }

    #[test]
    fn test_detect_stock() {
        let (t, _) = detect_account_type("Stock Portfolio");
        assert_eq!(t, "tracking");
    }

    #[test]
    fn test_detect_default_cash() {
        let (t, c) = detect_account_type("Checking Account");
        assert_eq!(t, "cash");
        assert_eq!(c, "default");
    }

    #[test]
    fn test_parse_register_basic() {
        let csv = "Account,Date,Payee,Category Group,Category,Memo,Outflow,Inflow\n\
                   Checking,01/15/2024,Grocery Store,Food,Groceries,,50.00,\n\
                   Checking,01/16/2024,Salary,Inflow,Ready to Assign,,,2000.00\n";

        let result = parse_register(csv, "MM/DD/YYYY", 2).unwrap();
        assert_eq!(result.transactions.len(), 2);
        assert_eq!(result.accounts.len(), 1);
        assert_eq!(result.accounts[0], "Checking");

        let t0 = &result.transactions[0];
        assert_eq!(t0.amount_minor, -5000);
        assert_eq!(t0.date, "2024-01-15");
        assert!(!t0.is_transfer);
        assert!(!t0.is_starting_balance);

        let t1 = &result.transactions[1];
        assert_eq!(t1.amount_minor, 200000);
        assert!(t1.is_inflow);
    }

    #[test]
    fn test_parse_register_accepts_ledger_style_date_format() {
        let csv = "Account,Date,Payee,Category Group,Category,Memo,Outflow,Inflow\n\
                   Checking,01/15/2024,Grocery Store,Food,Groceries,,50.00,\n";

        let result = parse_register(csv, "MDY", 2).unwrap();
        assert_eq!(result.transactions.len(), 1);
        assert_eq!(result.transactions[0].date, "2024-01-15");
        assert!(result.errors.is_empty());
    }

    #[test]
    fn test_parse_register_with_bom() {
        let csv = "\u{feff}Account,Date,Payee,Outflow,Inflow\n\
                   Checking,01/15/2024,Test,,100.00\n";
        let result = parse_register(csv, "MM/DD/YYYY", 2).unwrap();
        assert_eq!(result.transactions.len(), 1);
    }

    #[test]
    fn test_parse_register_transfer() {
        let csv = "Account,Date,Payee,Category Group,Category,Memo,Outflow,Inflow\n\
                   Checking,01/15/2024,Transfer : Savings,,,Moving money,500.00,\n\
                   Savings,01/15/2024,Transfer : Checking,,,,500.00\n";

        let result = parse_register(csv, "MM/DD/YYYY", 2).unwrap();
        assert_eq!(result.stats.transfer_count, 2);
        assert!(result.transactions[0].is_transfer);
        assert_eq!(
            result.transactions[0].transfer_to_account,
            Some("Savings".to_string())
        );
    }

    #[test]
    fn test_parse_register_starting_balance() {
        let csv = "Account,Date,Payee,Category Group,Category,Memo,Outflow,Inflow\n\
                   Checking,01/01/2024,Starting Balance,,,Initial,0.00,1000.00\n";

        let result = parse_register(csv, "MM/DD/YYYY", 2).unwrap();
        assert_eq!(result.stats.starting_balance_count, 1);
        assert!(result.transactions[0].is_starting_balance);
        assert_eq!(result.transactions[0].amount_minor, 100000);
    }

    #[test]
    fn test_parse_register_missing_column() {
        let csv = "Account,Date,Payee\nChecking,01/01/2024,Test\n";
        let result = parse_register(csv, "MM/DD/YYYY", 2);
        assert!(result.is_err());
    }

    #[test]
    fn test_parse_register_collects_errors_and_keeps_valid_rows() {
        let csv = "Account,Date,Payee,Category Group,Category,Memo,Outflow,Inflow\n\
                   ,15/01/2025,Missing Account,Daily,Groceries,,50.00,\n\
                   Cash,invalid-date,Bad Date,Daily,Groceries,,50.00,\n\
                   Cash,15/01/2025,Good Row,Daily,Groceries,,50.00,\n";

        let result = parse_register(csv, "DMY", 2).unwrap();

        assert_eq!(result.transactions.len(), 1);
        assert_eq!(result.transactions[0].payee, "Good Row");
        assert_eq!(result.errors.len(), 2);
        assert!(result
            .errors
            .iter()
            .any(|error| error.contains("Empty account name")));
        assert!(result
            .errors
            .iter()
            .any(|error| error.contains("Invalid date")));
    }

    #[test]
    fn test_parse_plan_basic() {
        let csv = "Month,Category Group,Category,Assigned\n\
                   Jan 2024,Fixed Expenses,Rent,1500.00\n\
                   Jan 2024,Fixed Expenses,Utilities,200.00\n\
                   Feb 2024,Fixed Expenses,Rent,1500.00\n";

        let result = parse_plan(csv, 2).unwrap();
        assert_eq!(result.category_groups.len(), 1);
        assert_eq!(result.budgets.len(), 3);
        assert_eq!(result.budgets[0].year, 2024);
        assert_eq!(result.budgets[0].month, 1);
        assert_eq!(result.budgets[0].budgeted_minor, 150000);
    }

    #[test]
    fn test_parse_plan_skips_credit_card_payments() {
        let csv = "Month,Category Group,Category,Assigned\n\
                   Jan 2024,Credit Card Payments,Chase Visa,500.00\n\
                   Jan 2024,Fixed Expenses,Rent,1500.00\n";

        let result = parse_plan(csv, 2).unwrap();
        assert_eq!(result.budgets.len(), 1);
        assert_eq!(result.category_groups, vec!["Fixed Expenses"]);
    }

    #[test]
    fn test_parse_plan_full_month_name() {
        let csv = "Month,Category Group,Category,Assigned\n\
                   January 2024,Bills,Electric,150.00\n";

        let result = parse_plan(csv, 2).unwrap();
        assert_eq!(result.budgets.len(), 1);
        assert_eq!(result.budgets[0].month, 1);
    }

    #[test]
    fn test_parse_plan_hidden_categories() {
        let csv = "Month,Category Group,Category,Assigned\n\
                   Jan 2024,Hidden Categories,Old Category,0.00\n";

        let result = parse_plan(csv, 2).unwrap();
        assert_eq!(result.category_groups, vec!["Hidden Categories"]);
    }

    #[test]
    fn test_detect_delimiter() {
        assert_eq!(detect_delimiter("Account,Date,Payee\n"), b',');
        assert_eq!(
            detect_delimiter("\"Account\"\t\"Date\"\t\"Payee\"\n"),
            b'\t'
        );
        assert_eq!(detect_delimiter("Account;Date;Payee\n"), b';');
        assert_eq!(detect_delimiter("Account\n"), b',');
        assert_eq!(detect_delimiter(""), b',');
    }

    #[test]
    fn test_parse_register_tab_separated_decimal_comma() {
        let tsv = "\u{feff}\"Account\"\t\"Flag\"\t\"Date\"\t\"Payee\"\t\"Category Group/Category\"\t\"Category Group\"\t\"Category\"\t\"Memo\"\t\"Outflow\"\t\"Inflow\"\t\"Cleared\"\n\
                   \"Girokonto\"\t\"\"\t\"15.01.2024\"\t\"Bäckerei Sonne\"\t\"Alltag: Lebensmittel\"\t\"Alltag\"\t\"Lebensmittel\"\t\"Brot, Kaffee\"\t\"1.234,56€\"\t\"0,00€\"\t\"Cleared\"\n\
                   \"Girokonto\"\t\"\"\t\"16.01.2024\"\t\"Beispiel GmbH\"\t\"Inflow: Ready to Assign\"\t\"Inflow\"\t\"Ready to Assign\"\t\"\"\t\"0,00€\"\t\"2.500,00€\"\t\"Cleared\"\n";

        let result = parse_register(tsv, "DMY", 2).unwrap();
        assert!(result.errors.is_empty(), "{:?}", result.errors);
        assert_eq!(result.transactions.len(), 2);
        assert_eq!(result.accounts, vec!["Girokonto"]);

        let t0 = &result.transactions[0];
        assert_eq!(t0.date, "2024-01-15");
        assert_eq!(t0.payee, "Bäckerei Sonne");
        assert_eq!(t0.memo.as_deref(), Some("Brot, Kaffee"));
        assert_eq!(t0.amount_minor, -123456);

        let t1 = &result.transactions[1];
        assert_eq!(t1.amount_minor, 250000);
        assert!(t1.is_inflow);
    }

    #[test]
    fn test_parse_register_semicolon_separated() {
        let csv = "Account;Date;Payee;Category Group;Category;Memo;Outflow;Inflow\n\
                   Girokonto;15.01.2024;Bäckerei Sonne;Alltag;Lebensmittel;;12,50;\n";

        let result = parse_register(csv, "DMY", 2).unwrap();
        assert_eq!(result.transactions.len(), 1);
        assert_eq!(result.transactions[0].amount_minor, -1250);
    }

    #[test]
    fn test_parse_plan_tab_separated_decimal_comma() {
        let tsv = "\u{feff}\"Month\"\t\"Category Group/Category\"\t\"Category Group\"\t\"Category\"\t\"Assigned\"\t\"Activity\"\t\"Available\"\n\
                   \"Jan 2024\"\t\"Fixkosten: Miete\"\t\"Fixkosten\"\t\"Miete\"\t\"1.150,00€\"\t\"-1.150,00€\"\t\"0,00€\"\n\
                   \"Jan 2024\"\t\"Alltag: Lebensmittel\"\t\"Alltag\"\t\"Lebensmittel\"\t\"320,50€\"\t\"-1.234,56€\"\t\"-914,06€\"\n";

        let result = parse_plan(tsv, 2).unwrap();
        assert_eq!(result.category_groups, vec!["Alltag", "Fixkosten"]);
        assert_eq!(result.budgets.len(), 2);
        assert_eq!(result.budgets[0].year, 2024);
        assert_eq!(result.budgets[0].month, 1);
        assert_eq!(result.budgets[0].budgeted_minor, 115000);
        assert_eq!(result.budgets[1].budgeted_minor, 32050);
    }

    #[test]
    fn test_match_transfers() {
        let t1 = YnabTransaction {
            row_number: 1,
            account: "Checking".to_string(),
            date: "2024-01-15".to_string(),
            payee: "Transfer : Savings".to_string(),
            category_group: None,
            category: None,
            memo: None,
            amount_minor: -50000,
            is_transfer: true,
            is_starting_balance: false,
            is_inflow: false,
            transfer_to_account: Some("Savings".to_string()),
        };
        let t2 = YnabTransaction {
            row_number: 2,
            account: "Savings".to_string(),
            date: "2024-01-15".to_string(),
            payee: "Transfer : Checking".to_string(),
            category_group: None,
            category: None,
            memo: None,
            amount_minor: 50000,
            is_transfer: true,
            is_starting_balance: false,
            is_inflow: false,
            transfer_to_account: Some("Checking".to_string()),
        };

        let result = match_transfers(&[t1, t2]);
        assert_eq!(result.matched_pairs.len(), 1);
        assert_eq!(result.unmatched.len(), 0);
        // Outflow should be first
        assert_eq!(result.matched_pairs[0].0.amount_minor, -50000);
        assert_eq!(result.matched_pairs[0].1.amount_minor, 50000);
    }

    #[test]
    fn test_match_transfers_unmatched() {
        let t1 = YnabTransaction {
            row_number: 1,
            account: "Checking".to_string(),
            date: "2024-01-15".to_string(),
            payee: "Transfer : Deleted Account".to_string(),
            category_group: None,
            category: None,
            memo: None,
            amount_minor: -50000,
            is_transfer: true,
            is_starting_balance: false,
            is_inflow: false,
            transfer_to_account: Some("Deleted Account".to_string()),
        };

        let result = match_transfers(&[t1]);
        assert_eq!(result.matched_pairs.len(), 0);
        assert_eq!(result.unmatched.len(), 1);
    }

    #[test]
    fn test_match_transfers_allows_one_cent_tolerance() {
        let outflow = YnabTransaction {
            row_number: 1,
            account: "Checking".to_string(),
            date: "2024-01-15".to_string(),
            payee: "Transfer : Savings".to_string(),
            category_group: None,
            category: None,
            memo: None,
            amount_minor: -10000,
            is_transfer: true,
            is_starting_balance: false,
            is_inflow: false,
            transfer_to_account: Some("Savings".to_string()),
        };
        let inflow = YnabTransaction {
            row_number: 2,
            account: "Savings".to_string(),
            date: "2024-01-15".to_string(),
            payee: "Transfer : Checking".to_string(),
            category_group: None,
            category: None,
            memo: None,
            amount_minor: 9999,
            is_transfer: true,
            is_starting_balance: false,
            is_inflow: false,
            transfer_to_account: Some("Checking".to_string()),
        };

        let result = match_transfers(&[outflow, inflow]);
        assert_eq!(result.matched_pairs.len(), 1);
        assert_eq!(result.unmatched.len(), 0);
    }

    #[test]
    fn test_parse_currency_amount() {
        assert_eq!(parse_currency_amount("1,234.56", 2), 123456);
        assert_eq!(parse_currency_amount("1.234,56", 2), 123456);
        assert_eq!(parse_currency_amount("$50.00", 2), 5000);
        assert_eq!(parse_currency_amount("", 2), 0);
        assert_eq!(parse_currency_amount("-100.50", 2), -10050);
        assert_eq!(parse_currency_amount("0.00", 2), 0);
        assert_eq!(parse_currency_amount("1500", 0), 1500);
        assert_eq!(parse_currency_amount("1.234", 3), 1234);
    }

    #[test]
    fn test_parse_ynab_month() {
        assert_eq!(parse_ynab_month("Jan 2024"), Some((2024, 1)));
        assert_eq!(parse_ynab_month("January 2024"), Some((2024, 1)));
        assert_eq!(parse_ynab_month("Dec 2023"), Some((2023, 12)));
        assert_eq!(parse_ynab_month("December 2023"), Some((2023, 12)));
        assert_eq!(parse_ynab_month("invalid"), None);
    }

    #[test]
    fn test_parse_ynab_date_supports_explicit_and_ledger_formats() {
        assert_eq!(
            parse_ynab_date("01/15/2024", "MM/DD/YYYY"),
            Some(NaiveDate::from_ymd_opt(2024, 1, 15).unwrap())
        );
        assert_eq!(
            parse_ynab_date("01/15/2024", "MDY"),
            Some(NaiveDate::from_ymd_opt(2024, 1, 15).unwrap())
        );
        assert_eq!(
            parse_ynab_date("15/01/2024", "DMY"),
            Some(NaiveDate::from_ymd_opt(2024, 1, 15).unwrap())
        );
        assert_eq!(
            parse_ynab_date("2024-01-15", "YMD"),
            Some(NaiveDate::from_ymd_opt(2024, 1, 15).unwrap())
        );
    }

    // -------- execute_ynab_import ---------------------------------------

    /// Parse a Register/Plan export pair and import it into a fresh ledger,
    /// assembling `YnabImportData` the way the frontend's
    /// `buildYnabParseResult` / `buildYnabExecuteInput` do. Returns the
    /// imported account balances and budget rows as sortable lines.
    fn import_export_files(register: &str, plan: &str, date_format: &str) -> Vec<String> {
        let register = parse_register(register, date_format, 2).unwrap();
        let plan = parse_plan(plan, 2).unwrap();
        assert!(register.errors.is_empty(), "{:?}", register.errors);
        assert!(plan.errors.is_empty(), "{:?}", plan.errors);

        let transfers: Vec<YnabTransaction> = register
            .transactions
            .iter()
            .filter(|t| t.is_transfer)
            .cloned()
            .collect();
        let matched = match_transfers(&transfers);
        let data = YnabImportData {
            category_groups: plan.category_groups.clone(),
            categories: plan.categories.clone(),
            accounts: register
                .accounts
                .iter()
                .map(|name| YnabAccountConfig {
                    name: name.clone(),
                    detected_type: detect_account_type(name).0,
                    transfer_category_key: None,
                })
                .collect(),
            transactions: register
                .transactions
                .iter()
                .filter(|t| !t.is_transfer && !t.is_starting_balance)
                .cloned()
                .collect(),
            starting_balances: register
                .transactions
                .iter()
                .filter(|t| t.is_starting_balance)
                .cloned()
                .collect(),
            transfer_pairs: matched.matched_pairs,
            unmatched_transfers: matched.unmatched,
            budgets: plan
                .budgets
                .into_iter()
                .filter(|b| b.budgeted_minor != 0)
                .collect(),
        };

        let (mut conn, ledger_id) = setup_ledger();
        let result = execute_ynab_import(&mut conn, &ledger_id, data).unwrap();
        assert!(result.success, "errors: {:?}", result.errors);

        let mut lines = Vec::new();
        let mut stmt = conn
            .prepare(
                "SELECT a.name, a.account_type, COUNT(t.id), COALESCE(SUM(t.amount_minor), 0)
                 FROM accounts a LEFT JOIN transactions t ON t.account_id = a.id
                 WHERE a.ledger_id = ?1 GROUP BY a.id",
            )
            .unwrap();
        let rows = stmt
            .query_map([&ledger_id], |r| {
                Ok(format!(
                    "account {} {} txns={} balance={}",
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, i64>(2)?,
                    r.get::<_, i64>(3)?
                ))
            })
            .unwrap();
        lines.extend(rows.map(Result::unwrap));

        let mut stmt = conn
            .prepare(
                "SELECT c.name, b.year, b.month, b.budgeted_minor, b.activity_minor, b.available_minor
                 FROM budgets b JOIN categories c ON b.category_id = c.id
                 WHERE b.ledger_id = ?1 AND b.budgeted_minor != 0",
            )
            .unwrap();
        let rows = stmt
            .query_map([&ledger_id], |r| {
                Ok(format!(
                    "budget {} {}-{:02} budgeted={} activity={} available={}",
                    r.get::<_, String>(0)?,
                    r.get::<_, i32>(1)?,
                    r.get::<_, i32>(2)?,
                    r.get::<_, i64>(3)?,
                    r.get::<_, i64>(4)?,
                    r.get::<_, i64>(5)?
                ))
            })
            .unwrap();
        lines.extend(rows.map(Result::unwrap));
        lines.sort();
        lines
    }

    #[test]
    fn test_ynab_export_files_import_end_to_end() {
        let csv = import_export_files(
            include_str!("../../../fixtures/ynab/Register.csv"),
            include_str!("../../../fixtures/ynab/Plan.csv"),
            "YMD",
        );
        assert!(
            csv.contains(&"account Checking cash txns=6 balance=432595".to_string()),
            "{csv:#?}"
        );
        assert!(
            csv.contains(&"account Savings cash txns=2 balance=1050000".to_string()),
            "{csv:#?}"
        );
        assert!(
            csv.contains(&"account Visa Card credit txns=4 balance=-101235".to_string()),
            "{csv:#?}"
        );
        assert!(
            csv.contains(
                &"budget Groceries 2026-01 budgeted=120000 activity=-8640 available=111360"
                    .to_string()
            ),
            "{csv:#?}"
        );
        assert!(
            csv.contains(
                &"budget Dining Out 2026-02 budgeted=-5000 activity=0 available=0".to_string()
            ),
            "{csv:#?}"
        );

        // YNAB exports TSV with decimal-comma amounts for euro-style plans.
        let tsv = import_export_files(
            include_str!("../../../fixtures/ynab/Register.tsv"),
            include_str!("../../../fixtures/ynab/Plan.tsv"),
            "DMY",
        );
        assert_eq!(tsv, csv);
    }

    fn setup_ledger() -> (Connection, String) {
        use crate::db::connection::open_test_connection;
        use crate::domain::ledgers::create_ledger_for_setup;
        use crate::types::dto::{CreateLedgerInput, LedgerSetupMethod};

        let mut conn = open_test_connection();
        let ledger = create_ledger_for_setup(
            &mut conn,
            CreateLedgerInput {
                name: "T".into(),
                description: None,
                currency: None,
                date_format: None,
                number_format: None,
            },
            LedgerSetupMethod::Ynab,
        )
        .unwrap();
        (conn, ledger.id)
    }

    fn minimal_import_data() -> YnabImportData {
        YnabImportData {
            category_groups: vec!["Monthly".into()],
            categories: {
                let mut m = HashMap::new();
                m.insert("Monthly".into(), vec!["Groceries".into()]);
                m
            },
            accounts: vec![YnabAccountConfig {
                name: "Checking".into(),
                detected_type: "cash".into(),
                transfer_category_key: None,
            }],
            transactions: vec![YnabTransaction {
                row_number: 1,
                account: "Checking".into(),
                date: "2026-01-15".into(),
                payee: "Store".into(),
                category_group: Some("Monthly".into()),
                category: Some("Groceries".into()),
                memo: None,
                amount_minor: -5000,
                is_transfer: false,
                is_starting_balance: false,
                is_inflow: false,
                transfer_to_account: None,
            }],
            starting_balances: vec![],
            transfer_pairs: vec![],
            unmatched_transfers: vec![],
            budgets: vec![],
        }
    }

    fn comprehensive_import_data() -> YnabImportData {
        YnabImportData {
            category_groups: vec!["Daily".into(), "Finance".into()],
            categories: HashMap::from([
                ("Daily".into(), vec!["Groceries".into(), "Transport".into()]),
                ("Finance".into(), vec!["Savings".into()]),
            ]),
            accounts: vec![
                YnabAccountConfig {
                    name: "Checking".into(),
                    detected_type: "cash".into(),
                    transfer_category_key: None,
                },
                YnabAccountConfig {
                    name: "Savings".into(),
                    detected_type: "cash".into(),
                    transfer_category_key: None,
                },
                YnabAccountConfig {
                    name: "Credit Card".into(),
                    detected_type: "credit".into(),
                    transfer_category_key: None,
                },
            ],
            transactions: vec![
                YnabTransaction {
                    row_number: 1,
                    account: "Checking".into(),
                    date: "2025-01-15".into(),
                    payee: "Grocery Store".into(),
                    category_group: Some("Daily".into()),
                    category: Some("Groceries".into()),
                    memo: None,
                    amount_minor: -5000,
                    is_transfer: false,
                    is_starting_balance: false,
                    is_inflow: false,
                    transfer_to_account: None,
                },
                YnabTransaction {
                    row_number: 2,
                    account: "Checking".into(),
                    date: "2025-01-10".into(),
                    payee: "Salary".into(),
                    category_group: Some("Inflow".into()),
                    category: Some("Ready to Assign".into()),
                    memo: None,
                    amount_minor: 300_000,
                    is_transfer: false,
                    is_starting_balance: false,
                    is_inflow: true,
                    transfer_to_account: None,
                },
            ],
            starting_balances: vec![],
            transfer_pairs: vec![],
            unmatched_transfers: vec![],
            budgets: vec![
                YnabBudgetEntry {
                    category_group: "Daily".into(),
                    category: "Groceries".into(),
                    year: 2025,
                    month: 1,
                    budgeted_minor: 50_000,
                },
                YnabBudgetEntry {
                    category_group: "Daily".into(),
                    category: "Transport".into(),
                    year: 2025,
                    month: 1,
                    budgeted_minor: 20_000,
                },
            ],
        }
    }

    #[test]
    fn test_execute_ynab_import_success_persists_record() {
        let (mut conn, ledger_id) = setup_ledger();
        let data = minimal_import_data();

        let result = execute_ynab_import(&mut conn, &ledger_id, data).unwrap();
        assert!(result.success);
        assert_eq!(result.stats.accounts_created, 1);
        assert_eq!(result.stats.transactions_created, 1);

        let (status, stats_json): (String, Option<String>) = conn
            .query_row(
                "SELECT status, stats FROM ynab_imports WHERE ledger_id = ?1",
                [&ledger_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(status, "success");
        assert!(stats_json.is_some());
        let setup_status: String = conn
            .query_row(
                "SELECT setup_status FROM ledgers WHERE id = ?1",
                [&ledger_id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(setup_status, "ready");
    }

    #[test]
    fn test_execute_ynab_import_duplicate_success_is_rejected() {
        let (mut conn, ledger_id) = setup_ledger();
        execute_ynab_import(&mut conn, &ledger_id, minimal_import_data()).unwrap();

        let err = execute_ynab_import(&mut conn, &ledger_id, minimal_import_data()).unwrap_err();
        match err {
            AppError::ImportError(msg) => {
                assert!(msg.contains("already has a successful YNAB import"))
            }
            other => panic!("expected ImportError, got {:?}", other),
        }
    }

    #[test]
    fn test_execute_ynab_import_rolls_back_on_error() {
        let (mut conn, ledger_id) = setup_ledger();
        // Reference a category that isn't declared so Phase 4 records an error
        // but Phase 3 still creates the account. Before the atomicity fix, the
        // account would stay committed; now everything must roll back.
        let data = YnabImportData {
            category_groups: vec![],
            categories: HashMap::new(),
            accounts: vec![YnabAccountConfig {
                name: "Checking".into(),
                detected_type: "cash".into(),
                transfer_category_key: None,
            }],
            transactions: vec![YnabTransaction {
                row_number: 1,
                account: "UnknownAccount".into(), // forces a "Account not found" error
                date: "2026-01-15".into(),
                payee: "Store".into(),
                category_group: None,
                category: None,
                memo: None,
                amount_minor: -5000,
                is_transfer: false,
                is_starting_balance: false,
                is_inflow: false,
                transfer_to_account: None,
            }],
            starting_balances: vec![],
            transfer_pairs: vec![],
            unmatched_transfers: vec![],
            budgets: vec![],
        };

        let result = execute_ynab_import(&mut conn, &ledger_id, data).unwrap();
        assert!(!result.success);
        assert!(!result.errors.is_empty());

        // Account Phase 3 created must have been rolled back.
        let acct_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM accounts WHERE ledger_id = ?1 AND name = 'Checking'",
                [&ledger_id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(acct_count, 0, "partial account state should not persist");

        // ynab_imports row should be marked failed
        let status: String = conn
            .query_row(
                "SELECT status FROM ynab_imports WHERE ledger_id = ?1",
                [&ledger_id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(status, "failed");

        let setup_status: String = conn
            .query_row(
                "SELECT setup_status FROM ledgers WHERE id = ?1",
                [&ledger_id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(setup_status, "ynab_import_pending");

        let retry = execute_ynab_import(&mut conn, &ledger_id, minimal_import_data()).unwrap();
        assert!(retry.success);
        let setup_status: String = conn
            .query_row(
                "SELECT setup_status FROM ledgers WHERE id = ?1",
                [&ledger_id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(setup_status, "ready");
    }

    #[test]
    fn test_execute_ynab_import_creates_core_records_and_recalculates_budgets() {
        let (mut conn, ledger_id) = setup_ledger();
        let result =
            execute_ynab_import(&mut conn, &ledger_id, comprehensive_import_data()).unwrap();

        assert!(result.success, "errors: {:?}", result.errors);
        assert_eq!(result.stats.groups_created, 2);
        assert_eq!(result.stats.categories_created, 3);
        assert_eq!(result.stats.accounts_created, 3);
        assert_eq!(result.stats.transactions_created, 2);
        assert_eq!(result.stats.budgets_set, 2);

        let credit_type: String = conn
            .query_row(
                "SELECT account_type FROM accounts WHERE ledger_id = ?1 AND name = 'Credit Card'",
                [&ledger_id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(credit_type, "credit");

        let grocery_category: String = conn
            .query_row(
                "SELECT c.name FROM transactions t
                 JOIN categories c ON t.category_id = c.id
                 WHERE t.ledger_id = ?1 AND t.payee = 'Grocery Store'",
                [&ledger_id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(grocery_category, "Groceries");

        let (salary_category, salary_is_system): (String, bool) = conn
            .query_row(
                "SELECT c.name, c.is_system_category FROM transactions t
                 JOIN categories c ON t.category_id = c.id
                 WHERE t.ledger_id = ?1 AND t.payee = 'Salary'",
                [&ledger_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(salary_category, "Available to Budget");
        assert!(salary_is_system);

        let (budgeted, activity, available): (i64, i64, i64) = conn
            .query_row(
                "SELECT b.budgeted_minor, b.activity_minor, b.available_minor
                 FROM budgets b
                 JOIN categories c ON b.category_id = c.id
                 WHERE b.ledger_id = ?1 AND c.name = 'Groceries' AND b.year = 2025 AND b.month = 1",
                [&ledger_id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!(budgeted, 50_000);
        assert_eq!(activity, -5000);
        assert_eq!(available, 45_000);
    }

    #[test]
    fn test_execute_ynab_import_starting_balances_use_correct_categories() {
        let (mut conn, ledger_id) = setup_ledger();
        let data = YnabImportData {
            category_groups: vec!["Loan Payments".into()],
            categories: HashMap::from([("Loan Payments".into(), vec!["Car Payment".into()])]),
            accounts: vec![
                YnabAccountConfig {
                    name: "Checking".into(),
                    detected_type: "cash".into(),
                    transfer_category_key: None,
                },
                YnabAccountConfig {
                    name: "Car Loan".into(),
                    detected_type: "loan".into(),
                    transfer_category_key: Some("Loan Payments:Car Payment".into()),
                },
            ],
            transactions: vec![],
            starting_balances: vec![
                YnabTransaction {
                    row_number: 1,
                    account: "Checking".into(),
                    date: "2025-01-01".into(),
                    payee: "Starting Balance".into(),
                    category_group: Some("Inflow".into()),
                    category: Some("Ready to Assign".into()),
                    memo: Some("Cash opening".into()),
                    amount_minor: 100_000,
                    is_transfer: false,
                    is_starting_balance: true,
                    is_inflow: true,
                    transfer_to_account: None,
                },
                YnabTransaction {
                    row_number: 2,
                    account: "Car Loan".into(),
                    date: "2025-01-01".into(),
                    payee: "Starting Balance".into(),
                    category_group: None,
                    category: None,
                    memo: Some("Loan opening".into()),
                    amount_minor: -2_000_000,
                    is_transfer: false,
                    is_starting_balance: true,
                    is_inflow: false,
                    transfer_to_account: None,
                },
            ],
            transfer_pairs: vec![],
            unmatched_transfers: vec![],
            budgets: vec![],
        };

        let result = execute_ynab_import(&mut conn, &ledger_id, data).unwrap();
        assert!(result.success, "errors: {:?}", result.errors);

        let rows: Vec<(String, String, bool)> = conn
            .prepare(
                "SELECT a.name, c.name, t.budget_impact
                 FROM transactions t
                 JOIN accounts a ON t.account_id = a.id
                 JOIN categories c ON t.category_id = c.id
                 WHERE t.ledger_id = ?1 AND t.payee = 'Starting Balance'
                 ORDER BY a.name",
            )
            .unwrap()
            .query_map([&ledger_id], |row| {
                Ok((row.get(0)?, row.get(1)?, row.get(2)?))
            })
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap();

        assert_eq!(
            rows,
            vec![
                (
                    "Car Loan".to_string(),
                    "Asset Adjustment".to_string(),
                    false
                ),
                (
                    "Checking".to_string(),
                    "Available to Budget".to_string(),
                    true
                ),
            ]
        );
    }

    #[test]
    fn test_execute_ynab_import_creates_transfer_pairs_with_expected_amounts() {
        let (mut conn, ledger_id) = setup_ledger();
        let data = YnabImportData {
            category_groups: vec![],
            categories: HashMap::new(),
            accounts: vec![
                YnabAccountConfig {
                    name: "Checking".into(),
                    detected_type: "cash".into(),
                    transfer_category_key: None,
                },
                YnabAccountConfig {
                    name: "Savings".into(),
                    detected_type: "cash".into(),
                    transfer_category_key: None,
                },
            ],
            transactions: vec![],
            starting_balances: vec![],
            transfer_pairs: vec![(
                YnabTransaction {
                    row_number: 1,
                    account: "Checking".into(),
                    date: "2025-01-15".into(),
                    payee: "Transfer : Savings".into(),
                    category_group: None,
                    category: None,
                    memo: Some("Move money".into()),
                    amount_minor: -10_000,
                    is_transfer: true,
                    is_starting_balance: false,
                    is_inflow: false,
                    transfer_to_account: Some("Savings".into()),
                },
                YnabTransaction {
                    row_number: 2,
                    account: "Savings".into(),
                    date: "2025-01-15".into(),
                    payee: "Transfer : Checking".into(),
                    category_group: None,
                    category: None,
                    memo: Some("Move money".into()),
                    amount_minor: 10_000,
                    is_transfer: true,
                    is_starting_balance: false,
                    is_inflow: false,
                    transfer_to_account: Some("Checking".into()),
                },
            )],
            unmatched_transfers: vec![],
            budgets: vec![],
        };

        let result = execute_ynab_import(&mut conn, &ledger_id, data).unwrap();
        assert!(result.success, "errors: {:?}", result.errors);
        assert_eq!(result.stats.transfers_created, 1);

        let rows: Vec<(i64, String, String, bool)> = conn
            .prepare(
                "SELECT t.amount_minor, c.name, t.transfer_type, t.budget_impact
                 FROM transactions t
                 JOIN categories c ON t.category_id = c.id
                 WHERE t.ledger_id = ?1 AND t.transfer_pair_id IS NOT NULL
                 ORDER BY t.amount_minor ASC",
            )
            .unwrap()
            .query_map([&ledger_id], |row| {
                Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
            })
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap();

        assert_eq!(
            rows,
            vec![
                (
                    -10_000,
                    "Transfer".to_string(),
                    "regular_transfer".to_string(),
                    false
                ),
                (
                    10_000,
                    "Transfer".to_string(),
                    "regular_transfer".to_string(),
                    false
                ),
            ]
        );
    }

    #[test]
    fn test_execute_ynab_import_inserts_unmatched_transfers_as_regular_transfer_transactions() {
        let (mut conn, ledger_id) = setup_ledger();
        let data = YnabImportData {
            category_groups: vec![],
            categories: HashMap::new(),
            accounts: vec![YnabAccountConfig {
                name: "Checking".into(),
                detected_type: "cash".into(),
                transfer_category_key: None,
            }],
            transactions: vec![],
            starting_balances: vec![],
            transfer_pairs: vec![],
            unmatched_transfers: vec![YnabTransaction {
                row_number: 1,
                account: "Checking".into(),
                date: "2025-01-15".into(),
                payee: "Transfer : Deleted Account".into(),
                category_group: None,
                category: None,
                memo: Some("Unmatched".into()),
                amount_minor: -50_000,
                is_transfer: true,
                is_starting_balance: false,
                is_inflow: false,
                transfer_to_account: Some("Deleted Account".into()),
            }],
            budgets: vec![],
        };

        let result = execute_ynab_import(&mut conn, &ledger_id, data).unwrap();
        assert!(result.success, "errors: {:?}", result.errors);

        let (category_name, budget_impact, transfer_pair_id): (String, bool, Option<String>) = conn
            .query_row(
                "SELECT c.name, t.budget_impact, t.transfer_pair_id
                 FROM transactions t
                 JOIN categories c ON t.category_id = c.id
                 WHERE t.ledger_id = ?1 AND t.payee = 'Transfer : Deleted Account'",
                [&ledger_id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();

        assert_eq!(category_name, "Transfer");
        assert!(!budget_impact);
        assert!(transfer_pair_id.is_none());
    }

    #[test]
    fn test_execute_ynab_import_marks_hidden_categories_hidden() {
        let (mut conn, ledger_id) = setup_ledger();
        let data = YnabImportData {
            category_groups: vec!["Hidden Categories".into()],
            categories: HashMap::from([("Hidden Categories".into(), vec!["Old Expense".into()])]),
            accounts: vec![],
            transactions: vec![],
            starting_balances: vec![],
            transfer_pairs: vec![],
            unmatched_transfers: vec![],
            budgets: vec![],
        };

        let result = execute_ynab_import(&mut conn, &ledger_id, data).unwrap();
        assert!(result.success, "errors: {:?}", result.errors);

        let (group_hidden, category_hidden): (bool, bool) = conn
            .query_row(
                "SELECT cg.is_hidden, c.is_hidden
                 FROM category_groups cg
                 JOIN categories c ON c.group_id = cg.id
                 WHERE cg.ledger_id = ?1 AND cg.name = 'Hidden Categories' AND c.name = 'Old Expense'",
                params![ledger_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();

        assert!(group_hidden);
        assert!(category_hidden);
    }

    #[test]
    fn test_execute_ynab_import_tracking_withdrawal_payee_matches_transfer_type() {
        // Regression guard for the previous payee drift: tracking_withdrawal
        // outflow payee should use the outflow-side account name ("Withdrawal: Investments")
        // per the shared TransferType, not the counterpart name.
        let (mut conn, ledger_id) = setup_ledger();
        let data = YnabImportData {
            category_groups: vec!["Tracking".into()],
            categories: HashMap::from([("Tracking".into(), vec!["Investments Flow".into()])]),
            accounts: vec![
                YnabAccountConfig {
                    name: "Investments".into(),
                    detected_type: "tracking".into(),
                    transfer_category_key: Some("Tracking:Investments Flow".into()),
                },
                YnabAccountConfig {
                    name: "Checking".into(),
                    detected_type: "cash".into(),
                    transfer_category_key: None,
                },
            ],
            transactions: vec![],
            starting_balances: vec![],
            transfer_pairs: vec![(
                YnabTransaction {
                    row_number: 1,
                    account: "Investments".into(),
                    date: "2026-01-10".into(),
                    payee: "Transfer".into(),
                    category_group: None,
                    category: None,
                    memo: None,
                    amount_minor: -10000,
                    is_transfer: true,
                    is_starting_balance: false,
                    is_inflow: false,
                    transfer_to_account: Some("Checking".into()),
                },
                YnabTransaction {
                    row_number: 2,
                    account: "Checking".into(),
                    date: "2026-01-10".into(),
                    payee: "Transfer".into(),
                    category_group: None,
                    category: None,
                    memo: None,
                    amount_minor: 10000,
                    is_transfer: true,
                    is_starting_balance: false,
                    is_inflow: true,
                    transfer_to_account: Some("Investments".into()),
                },
            )],
            unmatched_transfers: vec![],
            budgets: vec![],
        };

        let result = execute_ynab_import(&mut conn, &ledger_id, data).unwrap();
        assert!(result.success, "errors: {:?}", result.errors);

        let outflow_payee: String = conn
            .query_row(
                "SELECT payee FROM transactions
                  WHERE ledger_id = ?1 AND transfer_type = 'tracking_withdrawal'
                    AND amount_minor < 0",
                [&ledger_id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(outflow_payee, "Withdrawal: Checking");

        let inflow_payee: String = conn
            .query_row(
                "SELECT payee FROM transactions
                  WHERE ledger_id = ?1 AND transfer_type = 'tracking_withdrawal'
                    AND amount_minor > 0",
                [&ledger_id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(inflow_payee, "Withdrawal: Investments");
    }
}
