use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};

use crate::db::repositories::transactions as txn_repo;
use crate::domain::money;
use crate::domain::timestamps::now_iso;
use crate::errors::AppError;
use crate::types::dto::TransactionDto;
use crate::types::ids::new_id;

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ColumnMapping {
    pub date: Option<usize>,
    pub payee: Option<usize>,
    pub amount: Option<usize>,
    pub inflow: Option<usize>,
    pub outflow: Option<usize>,
    pub memo: Option<usize>,
    pub valid: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CsvPreviewRow {
    pub date: String,
    pub payee: String,
    pub memo: String,
    pub amount_minor: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CsvPreviewResult {
    pub transactions: Vec<CsvPreviewRow>,
    pub total_count: usize,
    pub column_mapping: ColumnMapping,
    pub corrections: CsvCorrections,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CsvCorrections {
    pub invalid_dates: usize,
    pub invalid_amounts: usize,
    pub empty_payees: usize,
    #[serde(default)]
    pub empty_rows: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CsvImportResult {
    pub imported_count: usize,
    pub skipped_count: usize,
    pub corrected_count: usize,
    pub corrections: CsvCorrections,
    pub import_id: String,
    #[serde(default)]
    pub correction_summary: Vec<String>,
    pub affected_months: Vec<AffectedMonth>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AffectedMonth {
    pub year: i32,
    pub month: i32,
}

// ---------------------------------------------------------------------------
// Column detection
// ---------------------------------------------------------------------------

const DATE_PATTERNS: &[&str] = &["date", "transaction date", "trans date", "posted date"];
const PAYEE_PATTERNS: &[&str] = &["payee", "description", "merchant"];
const AMOUNT_PATTERNS: &[&str] = &["amount"];
const INFLOW_PATTERNS: &[&str] = &["inflow", "credit", "deposit", "income"];
const OUTFLOW_PATTERNS: &[&str] = &["outflow", "debit", "withdrawal", "expense"];
const MEMO_PATTERNS: &[&str] = &["memo", "note", "reference"];

fn header_matches(header: &str, patterns: &[&str]) -> bool {
    let lower = header.trim().to_lowercase();
    patterns.iter().any(|p| lower.contains(p))
}

pub fn detect_columns(headers: &[String]) -> ColumnMapping {
    let mut mapping = ColumnMapping {
        date: None,
        payee: None,
        amount: None,
        inflow: None,
        outflow: None,
        memo: None,
        valid: false,
    };

    for (i, header) in headers.iter().enumerate() {
        if mapping.date.is_none() && header_matches(header, DATE_PATTERNS) {
            mapping.date = Some(i);
        } else if mapping.payee.is_none() && header_matches(header, PAYEE_PATTERNS) {
            mapping.payee = Some(i);
        } else if mapping.amount.is_none() && header_matches(header, AMOUNT_PATTERNS) {
            mapping.amount = Some(i);
        } else if mapping.inflow.is_none() && header_matches(header, INFLOW_PATTERNS) {
            mapping.inflow = Some(i);
        } else if mapping.outflow.is_none() && header_matches(header, OUTFLOW_PATTERNS) {
            mapping.outflow = Some(i);
        } else if mapping.memo.is_none() && header_matches(header, MEMO_PATTERNS) {
            mapping.memo = Some(i);
        }
    }

    // Fallback: date → first col, payee → second col
    if mapping.date.is_none() && !headers.is_empty() {
        mapping.date = Some(0);
    }
    if mapping.payee.is_none() && headers.len() > 1 {
        mapping.payee = Some(1);
    }

    // Valid if we have date + payee + (amount OR inflow/outflow)
    mapping.valid = mapping.date.is_some()
        && mapping.payee.is_some()
        && (mapping.amount.is_some() || mapping.inflow.is_some() || mapping.outflow.is_some());

    mapping
}

// ---------------------------------------------------------------------------
// Date parsing
// ---------------------------------------------------------------------------

fn date_formats_for(preference: &str) -> Vec<&'static str> {
    match preference.to_uppercase().as_str() {
        "MDY" => vec!["%m/%d/%Y", "%Y-%m-%d", "%m-%d-%Y", "%d/%m/%Y", "%Y/%m/%d"],
        "DMY" => vec!["%d/%m/%Y", "%Y-%m-%d", "%d-%m-%Y", "%m/%d/%Y", "%Y/%m/%d"],
        "YMD" => vec!["%Y-%m-%d", "%Y/%m/%d", "%m/%d/%Y", "%d/%m/%Y"],
        _ => vec!["%Y-%m-%d", "%m/%d/%Y", "%d/%m/%Y", "%Y/%m/%d"],
    }
}

/// Try to parse a date string into YYYY-MM-DD, returning None on failure.
fn parse_date(raw: &str, date_format: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }

    for fmt in date_formats_for(date_format) {
        if let Ok(d) = chrono::NaiveDate::parse_from_str(trimmed, fmt) {
            return Some(d.format("%Y-%m-%d").to_string());
        }
    }

    // Flexible fallback: try common 2-digit year variants
    for fmt in &["%m/%d/%y", "%d/%m/%y", "%Y-%m-%d"] {
        if let Ok(d) = chrono::NaiveDate::parse_from_str(trimmed, fmt) {
            return Some(d.format("%Y-%m-%d").to_string());
        }
    }

    None
}

fn today_str() -> String {
    crate::domain::timestamps::today_local().format("%Y-%m-%d").to_string()
}

fn validate_headers_and_mapping(
    headers: &[String],
    mapping: &ColumnMapping,
) -> Result<(), AppError> {
    if headers.is_empty() {
        return Err(AppError::ImportError(
            "CSV file appears to be empty or invalid".to_string(),
        ));
    }

    if !mapping.valid {
        return Err(AppError::ImportError(
            "Cannot detect required columns (date, payee, amount) in CSV".to_string(),
        ));
    }

    Ok(())
}

fn build_correction_summary(corrections: &CsvCorrections) -> Vec<String> {
    let mut summary = Vec::new();

    if corrections.empty_payees > 0 {
        summary.push(format!(
            "{} transaction{} corrected with payee 'Unknown'",
            corrections.empty_payees,
            if corrections.empty_payees == 1 {
                ""
            } else {
                "s"
            }
        ));
    }

    if corrections.invalid_dates > 0 {
        summary.push(format!(
            "{} transaction{} corrected with today's date",
            corrections.invalid_dates,
            if corrections.invalid_dates == 1 {
                ""
            } else {
                "s"
            }
        ));
    }

    if corrections.invalid_amounts > 0 {
        summary.push(format!(
            "{} transaction{} corrected with 0 amount",
            corrections.invalid_amounts,
            if corrections.invalid_amounts == 1 {
                ""
            } else {
                "s"
            }
        ));
    }

    if corrections.empty_rows > 0 {
        summary.push(format!(
            "{} empty row{} skipped",
            corrections.empty_rows,
            if corrections.empty_rows == 1 { "" } else { "s" }
        ));
    }

    summary
}

fn build_corrected_memo(memo: Option<String>, auto_tags: &[&str]) -> Option<String> {
    let mut parts = Vec::new();

    if let Some(existing) = memo
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        parts.push(existing.to_string());
    }

    for tag in auto_tags {
        parts.push(format!("[Auto: {tag}]"));
    }

    if parts.is_empty() {
        None
    } else {
        Some(parts.join(" "))
    }
}

// ---------------------------------------------------------------------------
// Amount parsing
// ---------------------------------------------------------------------------

enum ParsedAmountField {
    Missing,
    Valid(i64),
    Invalid,
}

fn parse_amount_minor(raw: &str, minor_unit: u32) -> Option<i64> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }

    let is_parens_negative = trimmed.starts_with('(') && trimmed.ends_with(')');
    let unsigned = if is_parens_negative {
        &trimmed[1..trimmed.len() - 1]
    } else {
        trimmed
    };

    let mut sanitized = String::new();
    let mut last_separator_index: Option<usize> = None;

    for ch in unsigned.chars() {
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
        return None;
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

    let amount_minor = money::parse_canonical_amount_to_minor(&normalized, minor_unit).ok()?;

    if is_parens_negative {
        Some(-amount_minor.abs())
    } else {
        Some(amount_minor)
    }
}

fn parse_amount_field(raw: Option<&str>, minor_unit: u32) -> ParsedAmountField {
    match raw.map(str::trim) {
        Some(value) if !value.is_empty() => match parse_amount_minor(value, minor_unit) {
            Some(amount_minor) => ParsedAmountField::Valid(amount_minor),
            None => ParsedAmountField::Invalid,
        },
        _ => ParsedAmountField::Missing,
    }
}

fn resolve_amount_minor(
    record: &csv::StringRecord,
    mapping: &ColumnMapping,
    minor_unit: u32,
) -> Result<Option<i64>, ()> {
    // Single amount column
    if let Some(idx) = mapping.amount {
        return match parse_amount_field(record.get(idx), minor_unit) {
            ParsedAmountField::Missing => Ok(None),
            ParsedAmountField::Valid(amount_minor) => Ok(Some(amount_minor)),
            ParsedAmountField::Invalid => Err(()),
        };
    }

    // Inflow/outflow split
    let inflow = parse_amount_field(mapping.inflow.and_then(|idx| record.get(idx)), minor_unit);
    let outflow = parse_amount_field(mapping.outflow.and_then(|idx| record.get(idx)), minor_unit);

    if matches!(inflow, ParsedAmountField::Invalid) || matches!(outflow, ParsedAmountField::Invalid)
    {
        return Err(());
    }

    if matches!(inflow, ParsedAmountField::Missing) && matches!(outflow, ParsedAmountField::Missing)
    {
        return Ok(None);
    }

    let inflow_minor = match inflow {
        ParsedAmountField::Valid(amount_minor) => amount_minor,
        ParsedAmountField::Missing => 0,
        ParsedAmountField::Invalid => unreachable!("handled above"),
    };
    let outflow_minor = match outflow {
        ParsedAmountField::Valid(amount_minor) => amount_minor,
        ParsedAmountField::Missing => 0,
        ParsedAmountField::Invalid => unreachable!("handled above"),
    };

    // net = inflow - outflow (inflow is positive money in, outflow is money out)
    Ok(Some(inflow_minor - outflow_minor))
}

// ---------------------------------------------------------------------------
// Preview
// ---------------------------------------------------------------------------

pub fn preview_csv(
    file_path: &str,
    date_format: &str,
    preview_limit: usize,
    minor_unit: u32,
) -> Result<CsvPreviewResult, AppError> {
    let mut reader = csv::Reader::from_path(file_path)
        .map_err(|e| AppError::ImportError(format!("Cannot open CSV file: {e}")))?;

    let headers: Vec<String> = reader
        .headers()
        .map_err(|e| AppError::ImportError(format!("Cannot read CSV headers: {e}")))?
        .iter()
        .map(|h| h.to_string())
        .collect();

    let mapping = detect_columns(&headers);
    validate_headers_and_mapping(&headers, &mapping)?;

    let mut transactions = Vec::new();
    let mut total_count: usize = 0;
    let mut corrections = CsvCorrections {
        invalid_dates: 0,
        invalid_amounts: 0,
        empty_payees: 0,
        empty_rows: 0,
    };

    for result in reader.records() {
        let record = match result {
            Ok(r) => r,
            Err(e) => {
                return Err(AppError::ImportError(format!("Invalid CSV format: {e}")));
            }
        };

        // Skip blank rows
        if record.iter().all(|f| f.trim().is_empty()) {
            corrections.empty_rows += 1;
            continue;
        }

        total_count += 1;

        let raw_date = mapping
            .date
            .and_then(|i| record.get(i))
            .unwrap_or("")
            .to_string();
        let date = match parse_date(&raw_date, date_format) {
            Some(d) => d,
            None => {
                corrections.invalid_dates += 1;
                today_str()
            }
        };

        let payee = mapping
            .payee
            .and_then(|i| record.get(i))
            .unwrap_or("")
            .trim()
            .to_string();
        if payee.is_empty() {
            corrections.empty_payees += 1;
        }

        let memo = mapping
            .memo
            .and_then(|i| record.get(i))
            .unwrap_or("")
            .trim()
            .to_string();

        let amount_minor = match resolve_amount_minor(&record, &mapping, minor_unit) {
            Ok(Some(c)) => c,
            Ok(None) | Err(()) => {
                corrections.invalid_amounts += 1;
                0
            }
        };

        if transactions.len() < preview_limit {
            transactions.push(CsvPreviewRow {
                date,
                payee: if payee.is_empty() {
                    "Unknown".to_string()
                } else {
                    payee
                },
                memo,
                amount_minor,
            });
        }
    }

    if total_count == 0 {
        return Err(AppError::ImportError(
            "CSV file appears to be empty or invalid".to_string(),
        ));
    }

    Ok(CsvPreviewResult {
        transactions,
        total_count,
        column_mapping: mapping,
        corrections,
    })
}

// ---------------------------------------------------------------------------
// Import execution
// ---------------------------------------------------------------------------

pub fn execute_csv_import(
    conn: &mut Connection,
    ledger_id: &str,
    account_id: &str,
    file_path: &str,
    date_format: &str,
) -> Result<CsvImportResult, AppError> {
    let import_id = new_id();
    let filename = std::path::Path::new(file_path)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or(file_path)
        .to_string();
    let now = now_iso();

    // Persist a pending `imports` row before touching the data. Uses autocommit
    // so the record survives even if the inner import transaction rolls back.
    conn.execute(
        "INSERT INTO imports
            (id, ledger_id, filename, status, total_rows, imported_count,
             skipped_count, corrected_count, correction_details, error_message,
             created_at, updated_at)
         VALUES (?1, ?2, ?3, 'pending', 0, 0, 0, 0, NULL, NULL, ?4, ?4)",
        params![import_id, ledger_id, filename, now],
    )
    .map_err(|e| AppError::StorageError(e.to_string()))?;

    let inner_result = execute_csv_import_inner(
        conn,
        ledger_id,
        account_id,
        file_path,
        date_format,
        &import_id,
    );

    let now_update = now_iso();
    match &inner_result {
        Ok(r) => {
            let details_json = serde_json::to_string(&r.corrections).ok();
            let _ = conn.execute(
                "UPDATE imports
                    SET status = 'success',
                        total_rows = ?1,
                        imported_count = ?2,
                        skipped_count = ?3,
                        corrected_count = ?4,
                        correction_details = ?5,
                        updated_at = ?6
                  WHERE id = ?7",
                params![
                    (r.imported_count + r.skipped_count) as i64,
                    r.imported_count as i64,
                    r.skipped_count as i64,
                    r.corrected_count as i64,
                    details_json,
                    now_update,
                    import_id,
                ],
            );
        }
        Err(e) => {
            let _ = conn.execute(
                "UPDATE imports
                    SET status = 'failed',
                        error_message = ?1,
                        updated_at = ?2
                  WHERE id = ?3",
                params![e.to_string(), now_update, import_id],
            );
        }
    }

    inner_result
}

fn execute_csv_import_inner(
    conn: &mut Connection,
    ledger_id: &str,
    account_id: &str,
    file_path: &str,
    date_format: &str,
    import_id: &str,
) -> Result<CsvImportResult, AppError> {
    let minor_unit = ledger_minor_unit(conn, ledger_id)?;

    // Validate account belongs to ledger
    let account = crate::db::repositories::accounts::get(conn, account_id)?;
    if account.ledger_id != ledger_id {
        return Err(AppError::validation(
            "Account does not belong to this ledger",
        ));
    }

    let mut reader = csv::Reader::from_path(file_path)
        .map_err(|e| AppError::ImportError(format!("Cannot open CSV file: {e}")))?;

    let headers: Vec<String> = reader
        .headers()
        .map_err(|e| AppError::ImportError(format!("Cannot read CSV headers: {e}")))?
        .iter()
        .map(|h| h.to_string())
        .collect();

    let mapping = detect_columns(&headers);
    validate_headers_and_mapping(&headers, &mapping)?;

    // Collect parsed rows first
    let mut rows: Vec<(String, String, Option<String>, i64)> = Vec::new();
    let mut skipped_count: usize = 0;
    let mut corrections = CsvCorrections {
        invalid_dates: 0,
        invalid_amounts: 0,
        empty_payees: 0,
        empty_rows: 0,
    };

    for result in reader.records() {
        let record = match result {
            Ok(r) => r,
            Err(e) => {
                return Err(AppError::ImportError(format!("Invalid CSV format: {e}")));
            }
        };

        // Skip blank rows
        if record.iter().all(|f| f.trim().is_empty()) {
            corrections.empty_rows += 1;
            skipped_count += 1;
            continue;
        }

        let raw_date = mapping
            .date
            .and_then(|i| record.get(i))
            .unwrap_or("")
            .to_string();
        let mut auto_tags = Vec::new();
        let date = match parse_date(&raw_date, date_format) {
            Some(d) => d,
            None => {
                corrections.invalid_dates += 1;
                auto_tags.push("date");
                today_str()
            }
        };

        let payee = {
            let raw = mapping
                .payee
                .and_then(|i| record.get(i))
                .unwrap_or("")
                .trim()
                .to_string();
            if raw.is_empty() {
                corrections.empty_payees += 1;
                auto_tags.push("payee");
                "Unknown".to_string()
            } else {
                raw
            }
        };

        let raw_memo = mapping
            .memo
            .and_then(|i| record.get(i))
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        let amount_minor = match resolve_amount_minor(&record, &mapping, minor_unit) {
            Ok(Some(c)) => c,
            Ok(None) | Err(()) => {
                corrections.invalid_amounts += 1;
                auto_tags.push("amount");
                0
            }
        };

        let memo = build_corrected_memo(raw_memo, &auto_tags);

        rows.push((date, payee, memo, amount_minor));
    }

    let corrected_count =
        corrections.invalid_dates + corrections.invalid_amounts + corrections.empty_payees;
    let affected_months_set: std::collections::HashSet<(i32, i32)> = rows
        .iter()
        .map(|(date, _, _, _)| crate::domain::transactions::parse_year_month(date))
        .collect();

    if rows.is_empty() {
        return Err(AppError::ImportError(
            "CSV file appears to be empty or invalid".to_string(),
        ));
    }

    // Find earliest date for running-balance recalculation
    let earliest_date = rows
        .iter()
        .map(|(d, _, _, _)| d.as_str())
        .min()
        .unwrap_or("9999-12-31")
        .to_string();

    // Insert all inside a single transaction
    let tx = conn
        .transaction()
        .map_err(|e| AppError::StorageError(e.to_string()))?;

    let now = now_iso();
    let budget_impact = crate::domain::transactions::regular_budget_impact(&tx, account_id, None)?;

    // Collect distinct (category_id, year, month) pairs for budget recalc
    let budget_months: std::collections::HashSet<(String, i32, i32)> =
        std::collections::HashSet::new();

    for (date, payee, memo, amount_minor) in &rows {
        let imported_date = chrono::NaiveDate::parse_from_str(date, "%Y-%m-%d")
            .map_err(|_| AppError::ImportError(format!("Invalid normalized date: {date}")))?;
        let match_start = imported_date
            .checked_sub_days(chrono::Days::new(3))
            .unwrap_or(imported_date)
            .format("%Y-%m-%d")
            .to_string();
        let match_end = imported_date
            .checked_add_days(chrono::Days::new(3))
            .unwrap_or(imported_date)
            .format("%Y-%m-%d")
            .to_string();
        let matches = txn_repo::find_import_match_candidates(
            &tx,
            ledger_id,
            account_id,
            *amount_minor,
            &match_start,
            &match_end,
        )?;
        if matches.len() == 1 {
            let mut matched = matches.into_iter().next().expect("one import match");
            matched.import_id = Some(import_id.to_string());
            matched.updated_at = now.clone();
            txn_repo::update(&tx, &matched)?;
            continue;
        }

        let txn = TransactionDto {
            id: new_id(),
            ledger_id: ledger_id.to_string(),
            account_id: account_id.to_string(),
            category_id: None,
            category_has_value: false,
            payee: payee.clone(),
            memo: memo.clone(),
            amount_minor: *amount_minor,
            date: date.clone(),
            transfer_pair_id: None,
            transfer_account_id: None,
            transfer_type: None,
            budget_impact,
            running_balance_minor: 0,
            import_id: Some(import_id.to_string()),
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

        txn_repo::insert(&tx, &txn)?;

        // Imported transactions have no category, so no budget recalc needed
        // per-transaction. If they did, we'd collect months here.
    }

    // Recalculate running balances from earliest imported date
    crate::domain::running_balances::recalculate(&tx, account_id, Some(&earliest_date))?;

    // Recalculate budgets for any affected months (none for uncategorised imports,
    // but handle it in case we add category detection later)
    for (cat_id, year, month) in &budget_months {
        crate::domain::budgets::recalculate_from(&tx, ledger_id, cat_id, *year, *month)?;
    }

    tx.commit()
        .map_err(|e| AppError::StorageError(e.to_string()))?;

    Ok(CsvImportResult {
        imported_count: rows.len(),
        skipped_count,
        corrected_count,
        correction_summary: build_correction_summary(&corrections),
        corrections,
        import_id: import_id.to_string(),
        affected_months: affected_months_set
            .into_iter()
            .map(|(year, month)| AffectedMonth { year, month })
            .collect(),
    })
}

fn ledger_minor_unit(conn: &Connection, ledger_id: &str) -> Result<u32, AppError> {
    let currency: String = conn
        .prepare("SELECT currency FROM ledgers WHERE id = ?1")?
        .query_row([ledger_id], |row| row.get(0))
        .map_err(|_| AppError::not_found(format!("Ledger not found: {ledger_id}")))?;

    money::minor_unit_for(&currency)
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_detect_columns_standard_headers() {
        let headers: Vec<String> = vec![
            "Date".into(),
            "Description".into(),
            "Amount".into(),
            "Memo".into(),
        ];
        let m = detect_columns(&headers);
        assert_eq!(m.date, Some(0));
        assert_eq!(m.payee, Some(1));
        assert_eq!(m.amount, Some(2));
        assert_eq!(m.memo, Some(3));
        assert!(m.valid);
    }

    #[test]
    fn test_detect_columns_inflow_outflow() {
        let headers: Vec<String> = vec![
            "Transaction Date".into(),
            "Payee".into(),
            "Inflow".into(),
            "Outflow".into(),
        ];
        let m = detect_columns(&headers);
        assert_eq!(m.date, Some(0));
        assert_eq!(m.payee, Some(1));
        assert_eq!(m.inflow, Some(2));
        assert_eq!(m.outflow, Some(3));
        assert!(m.amount.is_none());
        assert!(m.valid);
    }

    #[test]
    fn test_detect_columns_fallback() {
        let headers: Vec<String> = vec!["Col A".into(), "Col B".into(), "Amount".into()];
        let m = detect_columns(&headers);
        assert_eq!(m.date, Some(0)); // fallback first col
        assert_eq!(m.payee, Some(1)); // fallback second col
        assert_eq!(m.amount, Some(2));
        assert!(m.valid);
    }

    #[test]
    fn test_parse_amount_minor_basic() {
        assert_eq!(parse_amount_minor("100.50", 2), Some(10050));
        assert_eq!(parse_amount_minor("-42.00", 2), Some(-4200));
        assert_eq!(parse_amount_minor("$1,234.56", 2), Some(123456));
        assert_eq!(parse_amount_minor("1.234,56", 2), Some(123456));
        assert_eq!(parse_amount_minor("(100.50)", 2), Some(-10050));
        assert_eq!(parse_amount_minor("RM50.00", 2), Some(5000));
        assert_eq!(parse_amount_minor("€1 000.50", 2), Some(100050));
        assert_eq!(parse_amount_minor("", 2), None);
    }

    #[test]
    fn test_parse_amount_minor_respects_currency_precision() {
        assert_eq!(parse_amount_minor("1500", 0), Some(1500));
        assert_eq!(parse_amount_minor("12.345", 3), Some(12345));
        assert_eq!(parse_amount_minor("12.34", 3), Some(12340));
        assert_eq!(parse_amount_minor("12.3", 0), None);
    }

    #[test]
    fn test_parse_date_mdy() {
        assert_eq!(
            parse_date("01/15/2024", "MDY"),
            Some("2024-01-15".to_string())
        );
        assert_eq!(
            parse_date("2024-01-15", "MDY"),
            Some("2024-01-15".to_string())
        );
    }

    #[test]
    fn test_parse_date_dmy() {
        assert_eq!(
            parse_date("15/01/2024", "DMY"),
            Some("2024-01-15".to_string())
        );
    }

    #[test]
    fn test_parse_date_ymd() {
        assert_eq!(
            parse_date("2024-01-15", "YMD"),
            Some("2024-01-15".to_string())
        );
        assert_eq!(
            parse_date("2024/01/15", "YMD"),
            Some("2024-01-15".to_string())
        );
    }

    #[test]
    fn test_parse_date_invalid() {
        assert_eq!(parse_date("not a date", "MDY"), None);
        assert_eq!(parse_date("", "MDY"), None);
    }

    #[test]
    fn test_resolve_amount_from_inflow_outflow() {
        let mapping = ColumnMapping {
            date: Some(0),
            payee: Some(1),
            amount: None,
            inflow: Some(2),
            outflow: Some(3),
            memo: None,
            valid: true,
        };
        let record = csv::StringRecord::from(vec!["2024-01-01", "Store", "100.00", "0"]);
        assert_eq!(resolve_amount_minor(&record, &mapping, 2), Ok(Some(10000)));

        let record2 = csv::StringRecord::from(vec!["2024-01-01", "Store", "0", "50.00"]);
        assert_eq!(resolve_amount_minor(&record2, &mapping, 2), Ok(Some(-5000)));

        let record3 = csv::StringRecord::from(vec!["2024-01-01", "Store", "0.00", "0.00"]);
        assert_eq!(resolve_amount_minor(&record3, &mapping, 2), Ok(Some(0)));
    }

    #[test]
    fn test_preview_csv_with_tempfile() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test.csv");
        std::fs::write(
            &path,
            "Date,Description,Amount,Memo\n\
             01/15/2024,Grocery Store,-50.00,Weekly groceries\n\
             01/16/2024,Gas Station,-30.00,\n\
             01/17/2024,Paycheck,2000.00,January salary\n",
        )
        .unwrap();

        let result = preview_csv(path.to_str().unwrap(), "MDY", 10, 2).unwrap();
        assert_eq!(result.total_count, 3);
        assert_eq!(result.transactions.len(), 3);
        assert_eq!(result.transactions[0].date, "2024-01-15");
        assert_eq!(result.transactions[0].payee, "Grocery Store");
        assert_eq!(result.transactions[0].amount_minor, -5000);
        assert_eq!(result.transactions[2].amount_minor, 200000);
        assert_eq!(result.corrections.invalid_dates, 0);
    }

    #[test]
    fn test_preview_csv_with_limit() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test.csv");
        std::fs::write(
            &path,
            "Date,Description,Amount\n\
             01/01/2024,A,10\n\
             01/02/2024,B,20\n\
             01/03/2024,C,30\n",
        )
        .unwrap();

        let result = preview_csv(path.to_str().unwrap(), "MDY", 2, 2).unwrap();
        assert_eq!(result.total_count, 3);
        assert_eq!(result.transactions.len(), 2);
    }

    #[test]
    fn test_preview_csv_corrections() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test.csv");
        std::fs::write(
            &path,
            "Date,Description,Amount\n\
             bad-date,Store,100\n\
             01/01/2024,,50\n\
             01/02/2024,Shop,abc\n",
        )
        .unwrap();

        let result = preview_csv(path.to_str().unwrap(), "MDY", 10, 2).unwrap();
        assert_eq!(result.corrections.invalid_dates, 1);
        assert_eq!(result.corrections.empty_payees, 1);
        assert_eq!(result.corrections.invalid_amounts, 1);
        assert_eq!(result.corrections.empty_rows, 0);
    }

    #[test]
    fn test_preview_csv_parses_ynab_style_rm_inflow_outflow() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("ynab.csv");
        std::fs::write(
            &path,
            "Account,Flag,Date,Payee,Category Group/Category,Category Group,Category,Memo,Outflow,Inflow,Cleared\n\
             Checking,,2025-01-15,STARBUCKS,Everyday: Coffee,Everyday,Coffee,Morning coffee,RM4.50,RM0.00,Uncleared\n\
             Checking,,2025-01-14,SALARY DEPOSIT,Inflow: Ready to Assign,Inflow,Ready to Assign,Monthly salary,RM0.00,RM2500.00,Cleared\n\
             Checking,,2025-01-13,ELECTRIC BILL,Bills: Utilities,Bills,Utilities,Utility bill,RM120.50,RM0.00,Cleared\n",
        )
        .unwrap();

        let result = preview_csv(path.to_str().unwrap(), "YMD", 10, 2).unwrap();

        assert_eq!(result.total_count, 3);
        assert_eq!(result.transactions.len(), 3);
        assert_eq!(result.transactions[0].amount_minor, -450);
        assert_eq!(result.transactions[1].amount_minor, 250000);
        assert_eq!(result.transactions[2].amount_minor, -12050);
        assert_eq!(result.column_mapping.date, Some(2));
        assert_eq!(result.column_mapping.payee, Some(3));
        assert_eq!(result.column_mapping.outflow, Some(8));
        assert_eq!(result.column_mapping.inflow, Some(9));
    }

    #[test]
    fn test_preview_csv_rejects_empty_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("empty.csv");
        std::fs::write(&path, "").unwrap();

        let err = preview_csv(path.to_str().unwrap(), "MDY", 10, 2).unwrap_err();
        assert!(err.to_string().contains("empty or invalid"));
    }

    #[test]
    fn test_preview_csv_rejects_malformed_csv() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("malformed.csv");
        std::fs::write(&path, "Date,Amount\n\"Unclosed quote,123.45\n").unwrap();

        let err = preview_csv(path.to_str().unwrap(), "MDY", 10, 2).unwrap_err();
        assert!(err.to_string().contains("Invalid CSV format"));
    }

    #[test]
    fn test_preview_csv_treats_zero_inflow_outflow_as_valid_zero_amount() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("zero.csv");
        std::fs::write(
            &path,
            "Date,Payee,Memo,Outflow,Inflow\n\
             07/15/2026,Zero Amount,YNAB zero row,0.00,0.00\n",
        )
        .unwrap();

        let result = preview_csv(path.to_str().unwrap(), "MDY", 10, 2).unwrap();
        assert_eq!(result.transactions.len(), 1);
        assert_eq!(result.transactions[0].payee, "Zero Amount");
        assert_eq!(result.transactions[0].amount_minor, 0);
        assert_eq!(result.corrections.invalid_amounts, 0);
    }

    // -------- execute_csv_import ----------------------------------------

    fn setup_ledger_with_account() -> (Connection, String, String) {
        use crate::db::connection::open_test_connection;
        use crate::domain::accounts::create_account;
        use crate::domain::ledgers::create_ledger;
        use crate::types::dto::{CreateAccountInput, CreateLedgerInput};

        let mut conn = open_test_connection();
        let ledger = create_ledger(
            &mut conn,
            CreateLedgerInput {
                name: "T".into(),
                description: None,
                currency: None,
                date_format: None,
                number_format: None,
            },
        )
        .unwrap();
        let account = create_account(
            &mut conn,
            &ledger.id,
            CreateAccountInput {
                name: "Checking".into(),
                account_type: "cash".into(),
                transfer_category_id: None,
                opening_balance_minor: Some(0),
            },
        )
        .unwrap();
        (conn, ledger.id, account.id)
    }

    #[test]
    fn test_execute_csv_import_inserts_rows_and_imports_record() {
        let (mut conn, ledger_id, account_id) = setup_ledger_with_account();
        let dir = tempfile::tempdir().unwrap();
        let csv_path = dir.path().join("in.csv");
        std::fs::write(
            &csv_path,
            "Date,Description,Amount\n\
             01/15/2026,Grocery Store,-50.00\n\
             01/16/2026,Paycheck,2000.00\n",
        )
        .unwrap();

        let result = execute_csv_import(
            &mut conn,
            &ledger_id,
            &account_id,
            csv_path.to_str().unwrap(),
            "MDY",
        )
        .unwrap();

        assert_eq!(result.imported_count, 2);
        assert_eq!(result.skipped_count, 0);

        let txn_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM transactions WHERE ledger_id = ?1 AND import_id = ?2",
                params![ledger_id, result.import_id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(txn_count, 2);

        // imports record is persisted with status = success
        let (status, imported_count, filename): (String, i64, String) = conn
            .query_row(
                "SELECT status, imported_count, filename FROM imports WHERE id = ?1",
                params![result.import_id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!(status, "success");
        assert_eq!(imported_count, 2);
        assert_eq!(filename, "in.csv");
    }

    #[test]
    fn test_execute_csv_import_matches_one_generated_recurring_transaction() {
        let (mut conn, ledger_id, account_id) = setup_ledger_with_account();
        let category = crate::db::repositories::categories::find_system_category(
            &conn,
            &ledger_id,
            crate::types::system_category::SystemCategory::Inflow,
        )
        .unwrap();
        let recurring = crate::domain::recurring::create_rule(
            &mut conn,
            &ledger_id,
            crate::types::dto::CreateRecurringRuleInput {
                end_date: None,
                rule_kind: "regular".into(),
                source_account_id: account_id.clone(),
                destination_account_id: None,
                category_id: Some(category.id),
                payee: "Paycheck".into(),
                memo: None,
                amount_minor: 200_000,
                start_date: "2026-01-15".into(),
                interval_count: 1,
                interval_unit: "month".into(),
                existing_transaction_id: None,
            },
            crate::domain::recurring::parse_date("2026-01-15").unwrap(),
        )
        .unwrap();
        assert_eq!(recurring.materialization.generated_occurrence_count, 1);

        let dir = tempfile::tempdir().unwrap();
        let csv_path = dir.path().join("match.csv");
        std::fs::write(
            &csv_path,
            "Date,Description,Amount\n01/17/2026,Employer,2000.00\n",
        )
        .unwrap();
        let imported = execute_csv_import(
            &mut conn,
            &ledger_id,
            &account_id,
            csv_path.to_str().unwrap(),
            "MDY",
        )
        .unwrap();

        let matched: (i64, Option<String>) = conn
            .query_row(
                "SELECT COUNT(*), MAX(import_id)
                 FROM transactions
                 WHERE recurring_occurrence_id IS NOT NULL AND amount_minor = 200000",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(matched.0, 1);
        assert_eq!(matched.1.as_deref(), Some(imported.import_id.as_str()));
    }

    #[test]
    fn test_execute_csv_import_keeps_ambiguous_recurring_matches_separate() {
        let (mut conn, ledger_id, account_id) = setup_ledger_with_account();
        let category = crate::db::repositories::categories::find_system_category(
            &conn,
            &ledger_id,
            crate::types::system_category::SystemCategory::Inflow,
        )
        .unwrap();
        for (start_date, payee) in [("2026-01-14", "Paycheck A"), ("2026-01-18", "Paycheck B")] {
            let recurring = crate::domain::recurring::create_rule(
                &mut conn,
                &ledger_id,
                crate::types::dto::CreateRecurringRuleInput {
                    end_date: None,
                    rule_kind: "regular".into(),
                    source_account_id: account_id.clone(),
                    destination_account_id: None,
                    category_id: Some(category.id.clone()),
                    payee: payee.into(),
                    memo: None,
                    amount_minor: 200_000,
                    start_date: start_date.into(),
                    interval_count: 1,
                    interval_unit: "month".into(),
                    existing_transaction_id: None,
                },
                crate::domain::recurring::parse_date(start_date).unwrap(),
            )
            .unwrap();
            assert_eq!(recurring.materialization.generated_occurrence_count, 1);
        }

        let dir = tempfile::tempdir().unwrap();
        let csv_path = dir.path().join("ambiguous-match.csv");
        std::fs::write(
            &csv_path,
            "Date,Description,Amount\n01/16/2026,Employer,2000.00\n",
        )
        .unwrap();
        let imported = execute_csv_import(
            &mut conn,
            &ledger_id,
            &account_id,
            csv_path.to_str().unwrap(),
            "MDY",
        )
        .unwrap();

        let (total, unmatched_generated, separate_import): (i64, i64, i64) = conn
            .query_row(
                "SELECT
                   COUNT(*),
                   SUM(CASE
                     WHEN recurring_occurrence_id IS NOT NULL AND import_id IS NULL THEN 1
                     ELSE 0
                   END),
                   SUM(CASE
                     WHEN recurring_occurrence_id IS NULL AND import_id = ?1 THEN 1
                     ELSE 0
                   END)
                 FROM transactions
                 WHERE ledger_id = ?2 AND account_id = ?3 AND amount_minor = 200000",
                params![imported.import_id, ledger_id, account_id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!(total, 3);
        assert_eq!(unmatched_generated, 2);
        assert_eq!(separate_import, 1);
    }

    #[test]
    fn test_execute_csv_import_persists_correction_details() {
        let (mut conn, ledger_id, account_id) = setup_ledger_with_account();
        let dir = tempfile::tempdir().unwrap();
        let csv_path = dir.path().join("dirty.csv");
        // One bad date, one empty payee, one bad amount — three correction types.
        std::fs::write(
            &csv_path,
            "Date,Description,Amount\n\
             not-a-date,Shop,-10.00\n\
             01/02/2026,,5.00\n\
             01/03/2026,Store,not-a-number\n",
        )
        .unwrap();

        let result = execute_csv_import(
            &mut conn,
            &ledger_id,
            &account_id,
            csv_path.to_str().unwrap(),
            "MDY",
        )
        .unwrap();

        assert_eq!(result.corrections.invalid_dates, 1);
        assert_eq!(result.corrections.empty_payees, 1);
        assert_eq!(result.corrections.invalid_amounts, 1);
        assert_eq!(result.corrected_count, 3);

        // correction_details persisted as JSON on the imports row.
        let details_json: Option<String> = conn
            .query_row(
                "SELECT correction_details FROM imports WHERE id = ?1",
                params![result.import_id],
                |row| row.get(0),
            )
            .unwrap();
        let details_json = details_json.expect("correction_details must be set on success");
        let parsed: CsvCorrections = serde_json::from_str(&details_json).unwrap();
        assert_eq!(parsed.invalid_dates, 1);
        assert_eq!(parsed.empty_payees, 1);
        assert_eq!(parsed.invalid_amounts, 1);
        assert_eq!(parsed.empty_rows, 0);
    }

    #[test]
    fn test_execute_csv_import_rejects_account_from_other_ledger() {
        use crate::domain::accounts::create_account;
        use crate::domain::ledgers::create_ledger;
        use crate::types::dto::{CreateAccountInput, CreateLedgerInput};

        let (mut conn, ledger_a, _) = setup_ledger_with_account();
        let ledger_b = create_ledger(
            &mut conn,
            CreateLedgerInput {
                name: "B".into(),
                description: None,
                currency: None,
                date_format: None,
                number_format: None,
            },
        )
        .unwrap();
        let acct_b = create_account(
            &mut conn,
            &ledger_b.id,
            CreateAccountInput {
                name: "Other".into(),
                account_type: "cash".into(),
                transfer_category_id: None,
                opening_balance_minor: Some(0),
            },
        )
        .unwrap();

        let dir = tempfile::tempdir().unwrap();
        let csv_path = dir.path().join("in.csv");
        std::fs::write(&csv_path, "Date,Description,Amount\n01/01/2026,X,-10.00\n").unwrap();

        let result = execute_csv_import(
            &mut conn,
            &ledger_a,
            &acct_b.id,
            csv_path.to_str().unwrap(),
            "MDY",
        );
        assert!(result.is_err());

        // imports record should exist with status = failed
        let count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM imports WHERE ledger_id = ?1 AND status = 'failed'",
                params![ledger_a],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(count, 1);
    }

    #[test]
    fn test_execute_csv_import_preserves_precision_and_matches_preview() {
        let (mut conn, ledger_id, account_id) = setup_ledger_with_account();
        let dir = tempfile::tempdir().unwrap();
        let csv_path = dir.path().join("precision.csv");
        std::fs::write(
            &csv_path,
            "Date,Description,Amount\n\
             07/15/2025,Test Merchant RM,RM35498.77\n\
             07/16/2025,Test Merchant USD,$35498.77\n\
             07/17/2025,Test Merchant Plain,35498.77\n\
             07/18/2025,Test Small Amount,0.01\n\
             07/19/2025,Test Large Amount,999999.99\n",
        )
        .unwrap();

        let preview = preview_csv(csv_path.to_str().unwrap(), "MDY", 10, 2).unwrap();
        let result = execute_csv_import(
            &mut conn,
            &ledger_id,
            &account_id,
            csv_path.to_str().unwrap(),
            "MDY",
        )
        .unwrap();

        assert_eq!(result.imported_count, 5);

        let imported: std::collections::HashMap<String, i64> = conn
            .prepare(
                "SELECT payee, amount_minor FROM transactions
                 WHERE ledger_id = ?1 AND import_id = ?2",
            )
            .unwrap()
            .query_map(params![ledger_id, result.import_id], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
            })
            .unwrap()
            .collect::<Result<std::collections::HashMap<_, _>, _>>()
            .unwrap();

        assert_eq!(imported.get("Test Merchant RM"), Some(&3_549_877));
        assert_eq!(imported.get("Test Merchant USD"), Some(&3_549_877));
        assert_eq!(imported.get("Test Merchant Plain"), Some(&3_549_877));
        assert_eq!(imported.get("Test Small Amount"), Some(&1));
        assert_eq!(imported.get("Test Large Amount"), Some(&99_999_999));

        for row in preview.transactions {
            assert_eq!(imported.get(&row.payee), Some(&row.amount_minor));
        }
    }

    #[test]
    fn test_execute_csv_import_tracks_affected_months_across_multiple_periods() {
        let (mut conn, ledger_id, account_id) = setup_ledger_with_account();
        let dir = tempfile::tempdir().unwrap();
        let csv_path = dir.path().join("months.csv");
        std::fs::write(
            &csv_path,
            "Date,Description,Amount\n\
             01/15/2025,January Expense,-10.00\n\
             03/01/2025,March Income,100.00\n\
             03/20/2025,March Expense,-5.00\n",
        )
        .unwrap();

        let result = execute_csv_import(
            &mut conn,
            &ledger_id,
            &account_id,
            csv_path.to_str().unwrap(),
            "MDY",
        )
        .unwrap();

        let months: std::collections::BTreeSet<(i32, i32)> = result
            .affected_months
            .into_iter()
            .map(|m| (m.year, m.month))
            .collect();

        assert_eq!(months.len(), 2);
        assert!(months.contains(&(2025, 1)));
        assert!(months.contains(&(2025, 3)));
    }

    #[test]
    fn test_execute_csv_import_inflow_outflow_keeps_memos_and_zero_amounts() {
        let (mut conn, ledger_id, account_id) = setup_ledger_with_account();
        let dir = tempfile::tempdir().unwrap();
        let csv_path = dir.path().join("split.csv");
        std::fs::write(
            &csv_path,
            "Date,Payee,Memo,Outflow,Inflow\n\
             07/15/2026,Starbucks Coffee,Morning coffee,4.50,\n\
             07/16/2026,Zero Amount,Zero transaction,0.00,0.00\n\
             07/17/2026,Employer,Salary deposit,,2500.00\n",
        )
        .unwrap();

        let result = execute_csv_import(
            &mut conn,
            &ledger_id,
            &account_id,
            csv_path.to_str().unwrap(),
            "MDY",
        )
        .unwrap();

        assert_eq!(result.imported_count, 3);
        assert_eq!(result.corrections.invalid_amounts, 0);

        let imported: std::collections::HashMap<String, (i64, Option<String>)> = conn
            .prepare(
                "SELECT payee, amount_minor, memo FROM transactions
                 WHERE ledger_id = ?1 AND import_id = ?2",
            )
            .unwrap()
            .query_map(params![ledger_id, result.import_id], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    (row.get::<_, i64>(1)?, row.get::<_, Option<String>>(2)?),
                ))
            })
            .unwrap()
            .collect::<Result<std::collections::HashMap<_, _>, _>>()
            .unwrap();

        assert_eq!(
            imported.get("Starbucks Coffee"),
            Some(&(-450, Some("Morning coffee".to_string())))
        );
        assert_eq!(
            imported.get("Zero Amount"),
            Some(&(0, Some("Zero transaction".to_string())))
        );
        assert_eq!(
            imported.get("Employer"),
            Some(&(250000, Some("Salary deposit".to_string())))
        );
    }

    #[test]
    fn test_execute_csv_import_applies_unknown_payee_tags_and_summary() {
        let (mut conn, ledger_id, account_id) = setup_ledger_with_account();
        let dir = tempfile::tempdir().unwrap();
        let csv_path = dir.path().join("corrections.csv");
        std::fs::write(
            &csv_path,
            "Date,Description,Amount,Memo\n\
             07/15/2026,Starbucks Coffee,-4.50,\n\
             07/16/2026,,-2500.00,Missing payee memo\n\
             invalid-date,Electric Bill,-120.50,Needs date fix\n\
             07/18/2026,Bad Amount,not-a-number,Needs amount fix\n",
        )
        .unwrap();

        let result = execute_csv_import(
            &mut conn,
            &ledger_id,
            &account_id,
            csv_path.to_str().unwrap(),
            "MDY",
        )
        .unwrap();

        assert_eq!(result.imported_count, 4);
        assert_eq!(result.corrected_count, 3);
        assert_eq!(result.corrections.empty_payees, 1);
        assert_eq!(result.corrections.invalid_dates, 1);
        assert_eq!(result.corrections.invalid_amounts, 1);
        assert!(result
            .correction_summary
            .contains(&"1 transaction corrected with payee 'Unknown'".to_string()));
        assert!(result
            .correction_summary
            .contains(&"1 transaction corrected with today's date".to_string()));
        assert!(result
            .correction_summary
            .contains(&"1 transaction corrected with 0 amount".to_string()));

        let unknown_tx: (String, Option<String>) = conn
            .query_row(
                "SELECT payee, memo FROM transactions WHERE ledger_id = ?1 AND import_id = ?2 AND payee = 'Unknown'",
                params![ledger_id, result.import_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(unknown_tx.0, "Unknown");
        assert!(unknown_tx.1.unwrap().contains("[Auto: payee]"));

        let (date, memo): (String, Option<String>) = conn
            .query_row(
                "SELECT date, memo FROM transactions WHERE ledger_id = ?1 AND import_id = ?2 AND payee = 'Electric Bill'",
                params![ledger_id, result.import_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(date, today_str());
        assert!(memo.unwrap().contains("[Auto: date]"));

        let (amount, memo): (i64, Option<String>) = conn
            .query_row(
                "SELECT amount_minor, memo FROM transactions WHERE ledger_id = ?1 AND import_id = ?2 AND payee = 'Bad Amount'",
                params![ledger_id, result.import_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(amount, 0);
        assert!(memo.unwrap().contains("[Auto: amount]"));
    }

    #[test]
    fn test_execute_csv_import_rejects_empty_file_and_marks_import_failed() {
        let (mut conn, ledger_id, account_id) = setup_ledger_with_account();
        let dir = tempfile::tempdir().unwrap();
        let csv_path = dir.path().join("empty.csv");
        std::fs::write(&csv_path, "").unwrap();

        let err = execute_csv_import(
            &mut conn,
            &ledger_id,
            &account_id,
            csv_path.to_str().unwrap(),
            "MDY",
        )
        .unwrap_err();
        assert!(err.to_string().contains("empty or invalid"));

        let status: String = conn
            .query_row(
                "SELECT status FROM imports WHERE ledger_id = ?1 ORDER BY created_at DESC LIMIT 1",
                params![ledger_id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(status, "failed");
    }

    #[test]
    fn test_execute_csv_import_rejects_malformed_csv_and_marks_import_failed() {
        let (mut conn, ledger_id, account_id) = setup_ledger_with_account();
        let dir = tempfile::tempdir().unwrap();
        let csv_path = dir.path().join("malformed.csv");
        std::fs::write(&csv_path, "Date,Amount\n\"Unclosed quote,123.45\n").unwrap();

        let err = execute_csv_import(
            &mut conn,
            &ledger_id,
            &account_id,
            csv_path.to_str().unwrap(),
            "MDY",
        )
        .unwrap_err();
        assert!(err.to_string().contains("Invalid CSV format"));

        let (status, error_message): (String, Option<String>) = conn
            .query_row(
                "SELECT status, error_message FROM imports WHERE ledger_id = ?1 ORDER BY created_at DESC LIMIT 1",
                params![ledger_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(status, "failed");
        assert!(error_message.unwrap().contains("Invalid CSV format"));
    }
}
