//! Loan interest automation for the v1 monthly-opening-balance model.
//!
//! Interest is calculated from the balance immediately before the first day
//! of the month.  Payments on (for example) the 9th therefore affect the
//! following month's opening balance, not the current month's interest.

use chrono::{Datelike, Local, NaiveDate};
use rusqlite::{params, Connection};

use crate::db::repositories::{
    accounts, categories, loan_interest as loan_repo, transactions as txn_repo,
};
use crate::domain::loan_interest_calculation::{
    calculate_monthly_interest_from_dtos, LoanInterestCalculation, CALCULATION_VERSION,
};
use crate::domain::running_balances;
use crate::domain::timestamps::now_iso;
use crate::domain::transactions::STARTING_BALANCE_PAYEE;
use crate::errors::AppError;
use crate::types::dto::{
    AddLoanInterestRateInput, CreateLoanInterestSettingsInput, CreateLoanStatementAdjustmentInput,
    LoanInterestConfigurationPreviewDto, LoanInterestDetailsDto,
    LoanInterestMaterializationResultDto, LoanInterestPostingDto, LoanInterestProjectionDto,
    LoanInterestRateChangePreviewDto, LoanInterestRateDto, LoanInterestRecalculationItemDto,
    LoanInterestRecalculationPreviewDto, LoanInterestRefreshResultDto, LoanInterestSettingsDto,
    LoanStatementAdjustmentResultDto, TransactionDto, UpdateLoanInterestSettingsInput,
};
use crate::types::ids::new_id;

pub const METHOD_MONTHLY_OPENING_ACTUAL_365: &str = "monthly_opening_actual_365";
const MAX_MATERIALIZED_MONTHS: usize = 1_200;

fn date(value: &str) -> Result<NaiveDate, AppError> {
    NaiveDate::parse_from_str(value, "%Y-%m-%d")
        .map_err(|_| AppError::validation(format!("Invalid date: {value}")))
}

fn month_start(year: i32, month: i32) -> Result<NaiveDate, AppError> {
    NaiveDate::from_ymd_opt(year, month as u32, 1)
        .ok_or_else(|| AppError::validation(format!("Invalid month: {year}-{month}")))
}

fn next_month(year: i32, month: i32) -> (i32, i32) {
    if month == 12 {
        (year + 1, 1)
    } else {
        (year, month + 1)
    }
}

fn previous_month(year: i32, month: i32) -> (i32, i32) {
    if month == 1 {
        (year - 1, 12)
    } else {
        (year, month - 1)
    }
}

fn last_day(start: NaiveDate) -> NaiveDate {
    let (year, month) = next_month(start.year(), start.month() as i32);
    NaiveDate::from_ymd_opt(year, month as u32, 1)
        .expect("valid next month")
        .pred_opt()
        .expect("valid preceding day")
}

fn calculation_error(error: impl std::fmt::Display) -> AppError {
    AppError::validation(format!("Loan interest calculation failed: {error}"))
}

fn require_loan(
    conn: &Connection,
    account_id: &str,
) -> Result<crate::types::dto::AccountDto, AppError> {
    let account = accounts::get(conn, account_id)?;
    if account.account_type != "loan" {
        return Err(AppError::validation(
            "Automated interest is only available for loan accounts",
        ));
    }
    Ok(account)
}

pub fn get_settings(
    conn: &Connection,
    account_id: &str,
) -> Result<LoanInterestSettingsDto, AppError> {
    loan_repo::get_settings(conn, account_id)
}

pub fn list_settings(
    conn: &Connection,
    ledger_id: &str,
) -> Result<Vec<LoanInterestSettingsDto>, AppError> {
    loan_repo::list_settings(conn, ledger_id)
}

pub fn details(conn: &Connection, account_id: &str) -> Result<LoanInterestDetailsDto, AppError> {
    require_loan(conn, account_id)?;
    Ok(LoanInterestDetailsDto {
        settings: loan_repo::get_settings(conn, account_id).ok(),
        rates: loan_repo::list_rates(conn, account_id)?,
        postings: loan_repo::list_postings(conn, account_id)?,
    })
}

pub fn configure(
    conn: &mut Connection,
    input: CreateLoanInterestSettingsInput,
) -> Result<LoanInterestSettingsDto, AppError> {
    let account = require_loan(conn, &input.account_id)?;
    if account.ledger_id.is_empty() {
        return Err(AppError::validation("Loan account has no ledger"));
    }
    let start = date(&input.accrual_start_date)?;
    if start.day() != 1 {
        return Err(AppError::validation(
            "Accrual start date must be the first day of a month",
        ));
    }
    if input.payee.trim().is_empty() {
        return Err(AppError::validation("Interest payee is required"));
    }
    if input.initial_rate_micropct < 0 {
        return Err(AppError::validation("Interest rate cannot be negative"));
    }
    if loan_repo::get_settings(conn, &input.account_id).is_ok() {
        return Err(AppError::conflict(
            "Loan interest is already configured for this account",
        ));
    }

    let now = now_iso();
    let settings = LoanInterestSettingsDto {
        account_id: input.account_id.clone(),
        ledger_id: account.ledger_id,
        method: METHOD_MONTHLY_OPENING_ACTUAL_365.to_string(),
        accrual_start_date: input.accrual_start_date,
        payee: input.payee.trim().to_string(),
        enabled: input.enabled.unwrap_or(true),
        created_at: now.clone(),
        updated_at: now.clone(),
    };
    let rate = LoanInterestRateDto {
        account_id: input.account_id,
        effective_date: settings.accrual_start_date.clone(),
        annual_rate_micropct: input.initial_rate_micropct,
        created_at: now.clone(),
        updated_at: now,
    };
    let tx = conn
        .transaction()
        .map_err(|e| AppError::StorageError(e.to_string()))?;
    loan_repo::insert_settings(&tx, &settings)?;
    loan_repo::insert_rate(&tx, &rate)?;
    tx.commit()
        .map_err(|e| AppError::StorageError(e.to_string()))?;
    loan_repo::get_settings(conn, &settings.account_id)
}

/// Preview activation/backfill before settings exist. This deliberately uses
/// the persisted transaction balance path and the shared calculation engine,
/// while carrying simulated interest forward in memory.
pub fn configuration_preview(
    conn: &Connection,
    ledger_id: &str,
    input: &CreateLoanInterestSettingsInput,
) -> Result<LoanInterestConfigurationPreviewDto, AppError> {
    let account = require_loan(conn, &input.account_id)?;
    if account.ledger_id != ledger_id {
        return Err(AppError::validation(
            "Loan account does not belong to this ledger",
        ));
    }
    let start = date(&input.accrual_start_date)?;
    if start.day() != 1 {
        return Err(AppError::validation(
            "Accrual start date must be the first day of a month",
        ));
    }
    if input.payee.trim().is_empty() {
        return Err(AppError::validation("Interest payee is required"));
    }
    if input.initial_rate_micropct < 0 {
        return Err(AppError::validation("Interest rate cannot be negative"));
    }

    let current = Local::now().date_naive();
    configuration_preview_through(conn, ledger_id, input, start, current)
}

fn configuration_preview_through(
    conn: &Connection,
    ledger_id: &str,
    input: &CreateLoanInterestSettingsInput,
    start: NaiveDate,
    as_of: NaiveDate,
) -> Result<LoanInterestConfigurationPreviewDto, AppError> {
    let current_start = month_start(as_of.year(), as_of.month() as i32)?;
    if start > current_start {
        return Err(AppError::validation(
            "Accrual start date cannot be after the current month",
        ));
    }

    let rate = LoanInterestRateDto {
        account_id: input.account_id.clone(),
        effective_date: start.to_string(),
        annual_rate_micropct: input.initial_rate_micropct,
        created_at: String::new(),
        updated_at: String::new(),
    };
    let mut projections = Vec::new();
    let mut carry = 0_i64;
    let mut total_completed_interest_minor = 0_i64;
    for (year, month) in month_iter(start, current_start) {
        let period_start = month_start(year, month)?;
        let opening = opening_balance(conn, &input.account_id, &period_start)?
            .checked_add(carry)
            .ok_or_else(|| AppError::validation("Loan interest balance overflow"))?;
        let calculation = calculate_monthly_interest_from_dtos(
            year,
            month as u32,
            opening,
            std::slice::from_ref(&rate),
        )
        .map_err(calculation_error)?;
        let projection = LoanInterestProjectionDto {
            account_id: input.account_id.clone(),
            year,
            month,
            opening_balance_minor: opening,
            interest_amount_minor: calculation.interest_amount_minor,
            calculation: calculation.to_dto(),
        };
        if period_start < current_start {
            total_completed_interest_minor = total_completed_interest_minor
                .checked_add(calculation.interest_amount_minor)
                .ok_or_else(|| AppError::validation("Loan interest total overflow"))?;
            carry = carry
                .checked_sub(calculation.interest_amount_minor)
                .ok_or_else(|| AppError::validation("Loan interest balance overflow"))?;
        }
        projections.push(projection);
    }

    let current_projection = projections
        .last()
        .cloned()
        .ok_or_else(|| AppError::validation("No loan-interest projection is available"))?;
    let first_opening_balance_minor = projections
        .first()
        .map(|projection| projection.opening_balance_minor)
        .ok_or_else(|| AppError::validation("No loan-interest projection is available"))?;
    Ok(LoanInterestConfigurationPreviewDto {
        account_id: input.account_id.clone(),
        ledger_id: ledger_id.to_string(),
        method: METHOD_MONTHLY_OPENING_ACTUAL_365.to_string(),
        accrual_start_date: input.accrual_start_date.clone(),
        annual_rate_micropct: input.initial_rate_micropct,
        completed_month_count: projections.len().saturating_sub(1) as i64,
        total_completed_interest_minor,
        first_opening_balance_minor,
        current_projection,
        projections,
    })
}

pub fn update_settings(
    conn: &Connection,
    account_id: &str,
    input: UpdateLoanInterestSettingsInput,
) -> Result<LoanInterestSettingsDto, AppError> {
    let mut settings = loan_repo::get_settings(conn, account_id)?;
    if let Some(start) = input.accrual_start_date {
        let parsed = date(&start)?;
        if parsed.day() != 1 {
            return Err(AppError::validation(
                "Accrual start date must be the first day of a month",
            ));
        }
        if start != settings.accrual_start_date {
            return Err(AppError::validation(
                "Accrual start date cannot be changed after setup",
            ));
        }
    }
    if let Some(payee) = input.payee {
        if payee.trim().is_empty() {
            return Err(AppError::validation("Interest payee is required"));
        }
        settings.payee = payee.trim().to_string();
    }
    if let Some(enabled) = input.enabled {
        settings.enabled = enabled;
    }
    settings.updated_at = now_iso();
    loan_repo::update_settings(conn, &settings)?;
    Ok(settings)
}

pub fn list_rates(
    conn: &Connection,
    account_id: &str,
) -> Result<Vec<LoanInterestRateDto>, AppError> {
    loan_repo::list_rates(conn, account_id)
}

pub fn add_rate(
    conn: &Connection,
    input: AddLoanInterestRateInput,
) -> Result<LoanInterestRateDto, AppError> {
    let settings = loan_repo::get_settings(conn, &input.account_id)?;
    let effective = date(&input.effective_date)?;
    let start = date(&settings.accrual_start_date)?;
    if effective < start {
        return Err(AppError::validation(
            "Rate effective date cannot precede accrual start",
        ));
    }
    if input.annual_rate_micropct < 0 {
        return Err(AppError::validation("Interest rate cannot be negative"));
    }
    let now = now_iso();
    let rate = LoanInterestRateDto {
        account_id: input.account_id,
        effective_date: input.effective_date,
        annual_rate_micropct: input.annual_rate_micropct,
        created_at: now.clone(),
        updated_at: now,
    };
    if loan_repo::list_rates(conn, &rate.account_id)?
        .iter()
        .any(|existing| existing.effective_date == rate.effective_date)
    {
        return Err(AppError::conflict(format!(
            "An interest rate already exists for {}",
            rate.effective_date
        )));
    }
    loan_repo::insert_rate(conn, &rate)?;
    Ok(rate)
}

/// Add a rate and refresh the loan as one transaction. A rate must not remain
/// persisted when refreshing a later month fails, because that would leave
/// projections using a rate history that was never fully materialized.
pub fn add_rate_and_refresh(
    conn: &mut Connection,
    input: AddLoanInterestRateInput,
) -> Result<LoanInterestRefreshResultDto, AppError> {
    let tx = conn
        .transaction()
        .map_err(|e| AppError::StorageError(e.to_string()))?;
    add_rate(&tx, input.clone())?;
    let preview_before = recalculation_preview(&tx, &input.account_id, None).ok();
    let result = materialize_account_in_transaction(&tx, &input.account_id, None)?;
    if let Some(error) = result.failed {
        return Err(AppError::validation(error));
    }
    let affected_periods = result
        .postings
        .iter()
        .map(|posting| project(&tx, &input.account_id, posting.year, posting.month))
        .collect::<Result<Vec<_>, _>>()?;
    let created_posting_count = result.created_posting_count;
    let updated_posting_count = preview_before
        .as_ref()
        .map(|preview| {
            preview
                .items
                .iter()
                .filter(|item| {
                    item.mutable
                        && item.old_interest_amount_minor.is_some()
                        && (item.old_interest_amount_minor != Some(item.new_interest_amount_minor)
                            || item.old_opening_balance_minor
                                != Some(item.new_opening_balance_minor))
                })
                .count() as i64
        })
        .unwrap_or(result.updated_count);
    let refresh = LoanInterestRefreshResultDto {
        account_id: input.account_id,
        affected_periods,
        created_posting_count,
        updated_posting_count,
        skipped_reconciled_count: result.skipped_count,
    };
    tx.commit()
        .map_err(|e| AppError::StorageError(e.to_string()))?;
    Ok(refresh)
}

pub fn rate_change_preview(
    conn: &Connection,
    input: &AddLoanInterestRateInput,
    as_of: Option<NaiveDate>,
) -> Result<LoanInterestRateChangePreviewDto, AppError> {
    let settings = loan_repo::get_settings(conn, &input.account_id)?;
    let effective = date(&input.effective_date)?;
    let start = date(&settings.accrual_start_date)?;
    if effective < start || input.annual_rate_micropct < 0 {
        return Err(AppError::validation("Invalid loan interest rate change"));
    }
    let mut rates = loan_repo::list_rates(conn, &input.account_id)?;
    if rates
        .iter()
        .any(|rate| rate.effective_date == input.effective_date)
    {
        return Err(AppError::conflict(format!(
            "An interest rate already exists for {}",
            input.effective_date
        )));
    }
    rates.push(LoanInterestRateDto {
        account_id: input.account_id.clone(),
        effective_date: input.effective_date.clone(),
        annual_rate_micropct: input.annual_rate_micropct,
        created_at: String::new(),
        updated_at: String::new(),
    });
    let end = due_end_date(as_of.unwrap_or_else(|| Local::now().date_naive()));
    let mut affected_periods = Vec::new();
    let mut reconciled_period_count = 0;
    let mut carry = 0_i64;
    if end >= start {
        for (year, month) in month_iter(start, end) {
            let period_start = month_start(year, month)?;
            let period_end = last_day(period_start);
            if period_end < effective {
                continue;
            }
            let opening = opening_balance(conn, &input.account_id, &period_start)?
                .checked_add(carry)
                .ok_or_else(|| AppError::validation("Loan interest balance overflow"))?;
            let calculation =
                calculate_monthly_interest_from_dtos(year, month as u32, opening, &rates)
                    .map_err(calculation_error)?;
            let posting = loan_repo::get_posting_for_period(conn, &input.account_id, year, month)?;
            let immutable = is_immutable(
                conn,
                &input.account_id,
                &period_end.to_string(),
                posting.as_ref(),
            )?;
            if immutable.is_some() {
                reconciled_period_count += 1;
            }
            affected_periods.push(LoanInterestProjectionDto {
                account_id: input.account_id.clone(),
                year,
                month,
                opening_balance_minor: opening,
                interest_amount_minor: calculation.interest_amount_minor,
                calculation: calculation.to_dto(),
            });
            if immutable.is_none() {
                let old_amount = posting
                    .as_ref()
                    .map(|value| -value.interest_amount_minor)
                    .unwrap_or(0);
                let new_amount = -calculation.interest_amount_minor;
                carry = carry
                    .checked_add(new_amount - old_amount)
                    .ok_or_else(|| AppError::validation("Loan interest balance overflow"))?;
            }
        }
    }
    // A rate change in the current month has no completed posting to list,
    // but it still changes the user's next interest charge. Calculate that
    // projection from the authoritative opening balance immediately before
    // the current month. This deliberately does not carry hypothetical
    // historical interest forward: the current opening balance is the ledger
    // authority, while the hypothetical rate history only
    // determines this month's accrual breakdown.
    let as_of_date = as_of.unwrap_or_else(|| Local::now().date_naive());
    let current_start = month_start(as_of_date.year(), as_of_date.month() as i32)?;
    let current_projection = if current_start >= start {
        let opening = opening_balance(conn, &input.account_id, &current_start)?;
        let calculation = calculate_monthly_interest_from_dtos(
            current_start.year(),
            current_start.month(),
            opening,
            &rates,
        )
        .map_err(calculation_error)?;
        Some(LoanInterestProjectionDto {
            account_id: input.account_id.clone(),
            year: current_start.year(),
            month: current_start.month() as i32,
            opening_balance_minor: opening,
            interest_amount_minor: calculation.interest_amount_minor,
            calculation: calculation.to_dto(),
        })
    } else {
        None
    };
    Ok(LoanInterestRateChangePreviewDto {
        account_id: input.account_id.clone(),
        effective_date: input.effective_date.clone(),
        annual_rate_micropct: input.annual_rate_micropct,
        current_projection,
        recalculates_through: affected_periods
            .last()
            .map(|period| period.calculation.period_end.clone()),
        affected_periods,
        reconciled_period_count,
    })
}

fn opening_balance(
    conn: &Connection,
    account_id: &str,
    start: &NaiveDate,
) -> Result<i64, AppError> {
    // The opening balance is the balance immediately before the first day of
    // the month. In particular, a payment dated on day 1 belongs to the
    // following month's opening balance, just like a payment on the 9th.
    // A Starting Balance is the exception: it states the balance as the day
    // begins, so one dated on day 1 is part of that month's opening balance.
    let start_string = start.to_string();
    let sum: i64 = conn.query_row(
        "SELECT COALESCE(SUM(amount_minor), 0)
         FROM transactions
         WHERE account_id = ?1
           AND (date < ?2
                OR (date = ?2 AND payee = ?3 AND transfer_pair_id IS NULL))",
        params![account_id, start_string, STARTING_BALANCE_PAYEE],
        |row| row.get(0),
    )?;
    Ok(sum)
}

fn calculation_for(
    conn: &Connection,
    account_id: &str,
    year: i32,
    month: i32,
    opening_override: Option<i64>,
) -> Result<(LoanInterestSettingsDto, LoanInterestCalculation), AppError> {
    let settings = loan_repo::get_settings(conn, account_id)?;
    let start = month_start(year, month)?;
    let opening = match opening_override {
        Some(value) => value,
        None => opening_balance(conn, account_id, &start)?,
    };
    let rates = loan_repo::list_rates(conn, account_id)?;
    let calculation = calculate_monthly_interest_from_dtos(year, month as u32, opening, &rates)
        .map_err(calculation_error)?;
    Ok((settings, calculation))
}

pub fn project(
    conn: &Connection,
    account_id: &str,
    year: i32,
    month: i32,
) -> Result<LoanInterestProjectionDto, AppError> {
    let settings = loan_repo::get_settings(conn, account_id)?;
    let accrual_start = date(&settings.accrual_start_date)?;
    let start = month_start(year, month)?;
    if start < accrual_start {
        return Err(AppError::validation(
            "Requested month precedes loan interest start",
        ));
    }
    let (_, calculation) = calculation_for(conn, account_id, year, month, None)?;
    Ok(LoanInterestProjectionDto {
        account_id: account_id.to_string(),
        year,
        month,
        opening_balance_minor: calculation.opening_balance_minor,
        interest_amount_minor: calculation.interest_amount_minor,
        calculation: calculation.to_dto(),
    })
}

pub fn get_posting(
    conn: &Connection,
    posting_id: &str,
) -> Result<LoanInterestPostingDto, AppError> {
    loan_repo::get_posting(conn, posting_id)
}

pub fn list_postings(
    conn: &Connection,
    account_id: &str,
) -> Result<Vec<LoanInterestPostingDto>, AppError> {
    loan_repo::list_postings(conn, account_id)
}

fn posting_transaction(
    conn: &Connection,
    posting: &LoanInterestPostingDto,
) -> Result<Option<TransactionDto>, AppError> {
    match posting.transaction_id.as_deref() {
        Some(id) => Ok(txn_repo::get(conn, id).ok()),
        None => Ok(None),
    }
}

fn interest_fees_category_id(conn: &Connection, ledger_id: &str) -> Result<String, AppError> {
    use crate::types::system_category::SystemCategory;
    Ok(categories::find_system_category(conn, ledger_id, SystemCategory::LoanInterestFees)?.id)
}

fn generated_transaction(
    settings: &LoanInterestSettingsDto,
    calculation: &LoanInterestCalculation,
    category_id: String,
) -> TransactionDto {
    let now = now_iso();
    TransactionDto {
        id: new_id(),
        ledger_id: settings.ledger_id.clone(),
        account_id: settings.account_id.clone(),
        category_id: Some(category_id),
        category_has_value: true,
        payee: settings.payee.clone(),
        memo: Some(format!(
            "Automatically calculated interest for {:04}-{:02}",
            calculation.year, calculation.month
        )),
        amount_minor: -calculation.interest_amount_minor,
        date: calculation.period_end.to_string(),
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
        updated_at: now,
    }
}

fn posting_from_calculation(
    posting: Option<LoanInterestPostingDto>,
    calculation: &LoanInterestCalculation,
    settings: &LoanInterestSettingsDto,
    transaction_id: Option<String>,
) -> LoanInterestPostingDto {
    let now = now_iso();
    LoanInterestPostingDto {
        id: posting
            .as_ref()
            .map(|p| p.id.clone())
            .unwrap_or_else(new_id),
        account_id: settings.account_id.clone(),
        ledger_id: settings.ledger_id.clone(),
        year: calculation.year,
        month: calculation.month as i32,
        period_start: calculation.period_start.to_string(),
        period_end: calculation.period_end.to_string(),
        opening_balance_minor: calculation.opening_balance_minor,
        interest_amount_minor: calculation.interest_amount_minor,
        calculation_json: serde_json::to_string(&calculation.to_dto())
            .unwrap_or_else(|_| "{}".to_string()),
        calculation_version: CALCULATION_VERSION,
        transaction_id,
        created_at: posting
            .as_ref()
            .map(|p| p.created_at.clone())
            .unwrap_or_else(|| now.clone()),
        updated_at: now,
    }
}

fn is_immutable(
    conn: &Connection,
    _account_id: &str,
    _period_end: &str,
    posting: Option<&LoanInterestPostingDto>,
) -> Result<Option<String>, AppError> {
    if let Some(posting) = posting {
        if let Some(txn) = posting_transaction(conn, posting)? {
            if txn.reconciled_at.is_some() {
                return Ok(Some("Interest transaction is reconciled".to_string()));
            }
        }
    }
    Ok(None)
}

fn month_iter(start: NaiveDate, end: NaiveDate) -> Vec<(i32, i32)> {
    let mut year = start.year();
    let mut month = start.month() as i32;
    let mut result = Vec::new();
    while year < end.year() || (year == end.year() && month <= end.month() as i32) {
        result.push((year, month));
        (year, month) = next_month(year, month);
    }
    result
}

fn due_end_date(as_of: NaiveDate) -> NaiveDate {
    let (year, month) = previous_month(as_of.year(), as_of.month() as i32);
    last_day(month_start(year, month).expect("valid previous month"))
}

pub fn recalculation_preview(
    conn: &Connection,
    account_id: &str,
    as_of: Option<NaiveDate>,
) -> Result<LoanInterestRecalculationPreviewDto, AppError> {
    let settings = loan_repo::get_settings(conn, account_id)?;
    let start = date(&settings.accrual_start_date)?;
    let end = due_end_date(as_of.unwrap_or_else(|| Local::now().date_naive()));
    if end < start {
        return Ok(LoanInterestRecalculationPreviewDto {
            account_id: account_id.to_string(),
            items: Vec::new(),
            has_changes: false,
        });
    }
    let mut carry = 0_i64;
    let mut items = Vec::new();
    for (year, month) in month_iter(start, end) {
        let period_start = month_start(year, month)?;
        let period_end = last_day(period_start);
        let actual_opening = opening_balance(conn, account_id, &period_start)?;
        let opening = actual_opening
            .checked_add(carry)
            .ok_or_else(|| AppError::validation("Loan interest balance overflow"))?;
        let (_, calculation) = calculation_for(conn, account_id, year, month, Some(opening))?;
        let existing = loan_repo::get_posting_for_period(conn, account_id, year, month)?;
        let immutable = is_immutable(conn, account_id, &period_end.to_string(), existing.as_ref())?;
        let old_interest = existing
            .as_ref()
            .map(|posting| posting.interest_amount_minor);
        let old_opening = existing
            .as_ref()
            .map(|posting| posting.opening_balance_minor);
        let mutable = immutable.is_none();
        items.push(LoanInterestRecalculationItemDto {
            year,
            month,
            old_interest_amount_minor: old_interest,
            new_interest_amount_minor: calculation.interest_amount_minor,
            old_opening_balance_minor: old_opening,
            new_opening_balance_minor: opening,
            mutable,
            blocked_reason: immutable,
        });
        if mutable {
            let old_amount = old_interest.map(|value| -value).unwrap_or(0);
            let new_amount = -calculation.interest_amount_minor;
            carry = carry
                .checked_add(new_amount - old_amount)
                .ok_or_else(|| AppError::validation("Loan interest balance overflow"))?;
        }
    }
    let has_changes = items.iter().any(|item| {
        item.mutable
            && (item.old_interest_amount_minor != Some(item.new_interest_amount_minor)
                || item.old_opening_balance_minor != Some(item.new_opening_balance_minor))
    });
    Ok(LoanInterestRecalculationPreviewDto {
        account_id: account_id.to_string(),
        items,
        has_changes,
    })
}

fn materialize_account_in_transaction(
    conn: &Connection,
    account_id: &str,
    as_of: Option<NaiveDate>,
) -> Result<LoanInterestMaterializationResultDto, AppError> {
    let settings = loan_repo::get_settings(conn, account_id)?;
    if !settings.enabled {
        return Ok(LoanInterestMaterializationResultDto {
            account_id: account_id.to_string(),
            created_posting_count: 0,
            created_count: 0,
            updated_count: 0,
            skipped_count: 0,
            failed: None,
            has_more_due: false,
            postings: Vec::new(),
        });
    }
    let start = date(&settings.accrual_start_date)?;
    let end = due_end_date(as_of.unwrap_or_else(|| Local::now().date_naive()));
    if end < start {
        return Ok(LoanInterestMaterializationResultDto {
            account_id: account_id.to_string(),
            created_posting_count: 0,
            created_count: 0,
            updated_count: 0,
            skipped_count: 0,
            failed: None,
            has_more_due: false,
            postings: Vec::new(),
        });
    }
    let all_months = month_iter(start, end);
    let has_more_due = all_months.len() > MAX_MATERIALIZED_MONTHS;
    let months = all_months.into_iter().take(MAX_MATERIALIZED_MONTHS);
    let mut created_count = 0_i64;
    let mut created_posting_count = 0_i64;
    let mut updated_count = 0_i64;
    let mut skipped_count = 0_i64;
    let mut result_postings = Vec::new();

    for (year, month) in months {
        let period_start = month_start(year, month)?;
        let period_end = last_day(period_start);
        let existing = loan_repo::get_posting_for_period(conn, account_id, year, month)?;
        if is_immutable(conn, account_id, &period_end.to_string(), existing.as_ref())?.is_some() {
            skipped_count += 1;
            if let Some(posting) = existing {
                result_postings.push(posting);
            }
            continue;
        }
        let calculation = match calculation_for(conn, account_id, year, month, None) {
            Ok((_, calculation)) => calculation,
            Err(error) => {
                return Ok(LoanInterestMaterializationResultDto {
                    account_id: account_id.to_string(),
                    created_posting_count,
                    created_count,
                    updated_count,
                    skipped_count,
                    failed: Some(error.to_string()),
                    has_more_due,
                    postings: result_postings,
                });
            }
        };
        let existing_txn = existing
            .as_ref()
            .and_then(|posting| posting.transaction_id.as_deref())
            .and_then(|id| txn_repo::get(conn, id).ok());
        let mut balance_changed = false;
        let transaction_id = if let Some(mut txn) = existing_txn {
            let expected_memo = Some(format!(
                "Automatically calculated interest for {:04}-{:02}",
                year, month
            ));
            let changed = txn.amount_minor != -calculation.interest_amount_minor
                || txn.date != calculation.period_end.to_string()
                || txn.payee != settings.payee
                || txn.memo != expected_memo
                || txn.budget_impact;
            if calculation.interest_amount_minor == 0 {
                txn_repo::delete(conn, &txn.id)?;
                updated_count += 1;
                balance_changed = true;
                None
            } else if changed {
                txn.amount_minor = -calculation.interest_amount_minor;
                txn.date = calculation.period_end.to_string();
                txn.payee = settings.payee.clone();
                txn.memo = expected_memo;
                txn.budget_impact = false;
                txn.updated_at = now_iso();
                if txn.category_id.is_none() {
                    txn.category_id = Some(interest_fees_category_id(conn, &settings.ledger_id)?);
                    txn.category_has_value = true;
                }
                txn_repo::update(conn, &txn)?;
                updated_count += 1;
                balance_changed = true;
                Some(txn.id)
            } else {
                Some(txn.id)
            }
        } else if calculation.interest_amount_minor == 0 {
            None
        } else {
            let txn = generated_transaction(
                &settings,
                &calculation,
                interest_fees_category_id(conn, &settings.ledger_id)?,
            );
            let id = txn.id.clone();
            txn_repo::insert(conn, &txn)?;
            created_count += 1;
            balance_changed = true;
            Some(id)
        };
        if balance_changed {
            running_balances::recalculate(conn, account_id, Some(&period_end.to_string()))?;
        }
        let is_new_posting = existing.is_none();
        let posting = posting_from_calculation(existing, &calculation, &settings, transaction_id);
        if is_new_posting {
            created_posting_count += 1;
        }
        loan_repo::upsert_posting(conn, &posting)?;
        result_postings.push(posting);
    }
    Ok(LoanInterestMaterializationResultDto {
        account_id: account_id.to_string(),
        created_posting_count,
        created_count,
        updated_count,
        skipped_count,
        failed: None,
        has_more_due,
        postings: result_postings,
    })
}

pub fn materialize_account(
    conn: &mut Connection,
    account_id: &str,
    as_of: Option<NaiveDate>,
) -> Result<LoanInterestMaterializationResultDto, AppError> {
    // Refreshing a loan is one logical operation. Keep all generated rows and
    // their transactions in one SQLite transaction so a calculation failure
    // in a later month cannot leave earlier months half-refreshed.
    let tx = conn
        .transaction()
        .map_err(|e| AppError::StorageError(e.to_string()))?;
    let result = materialize_account_in_transaction(&tx, account_id, as_of)?;
    if result.failed.is_some() {
        // Dropping `tx` rolls back all writes from earlier months.
        return Ok(result);
    }
    tx.commit()
        .map_err(|e| AppError::StorageError(e.to_string()))?;
    Ok(result)
}

pub fn materialize_all(
    conn: &mut Connection,
    ledger_id: &str,
    as_of: Option<NaiveDate>,
) -> Result<Vec<LoanInterestMaterializationResultDto>, AppError> {
    let settings = loan_repo::list_settings(conn, ledger_id)?;
    let mut results = Vec::with_capacity(settings.len());
    for setting in settings {
        // A calculation failure in one loan is isolated and returned with the
        // result instead of preventing other loans in the same ledger from
        // materializing.
        match materialize_account(conn, &setting.account_id, as_of) {
            Ok(result) => results.push(result),
            Err(error) => results.push(LoanInterestMaterializationResultDto {
                account_id: setting.account_id,
                created_posting_count: 0,
                created_count: 0,
                updated_count: 0,
                skipped_count: 0,
                failed: Some(error.to_string()),
                has_more_due: false,
                postings: Vec::new(),
            }),
        }
    }
    Ok(results)
}

/// Create the balance adjustment that aligns the ledger with a statement.
/// This is convenience bookkeeping only: the resulting row is a plain,
/// editable transaction, and future interest accrues from the corrected
/// running balance like any other transaction.
pub fn match_statement(
    conn: &mut Connection,
    input: CreateLoanStatementAdjustmentInput,
) -> Result<LoanStatementAdjustmentResultDto, AppError> {
    let account = require_loan(conn, &input.account_id)?;
    let statement_date = date(&input.statement_date)?;
    let current_balance: i64 = conn.query_row(
        "SELECT COALESCE(SUM(amount_minor), 0) FROM transactions WHERE account_id = ?1 AND date <= ?2",
        params![input.account_id, input.statement_date],
        |row| row.get(0),
    )?;
    let delta = input
        .target_balance_minor
        .checked_sub(current_balance)
        .ok_or_else(|| AppError::validation("Loan balance adjustment overflow"))?;

    if delta == 0 {
        return Ok(LoanStatementAdjustmentResultDto {
            transaction: None,
            adjustment_amount_minor: 0,
        });
    }

    let now = now_iso();
    let txn = TransactionDto {
        id: new_id(),
        ledger_id: account.ledger_id.clone(),
        account_id: input.account_id.clone(),
        category_id: Some(interest_fees_category_id(conn, &account.ledger_id)?),
        category_has_value: true,
        payee: "Statement balance adjustment".to_string(),
        memo: Some(format!(
            "Balance matched to statement on {}",
            input.statement_date
        )),
        amount_minor: delta,
        date: input.statement_date.clone(),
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
        updated_at: now,
    };
    let tx = conn
        .transaction()
        .map_err(|e| AppError::StorageError(e.to_string()))?;
    txn_repo::insert(&tx, &txn)?;
    running_balances::recalculate(&tx, &input.account_id, Some(&statement_date.to_string()))?;
    tx.commit()
        .map_err(|e| AppError::StorageError(e.to_string()))?;

    Ok(LoanStatementAdjustmentResultDto {
        transaction: Some(txn),
        adjustment_amount_minor: delta,
    })
}

pub fn delete_settings(conn: &Connection, account_id: &str) -> Result<(), AppError> {
    if !loan_repo::list_postings(conn, account_id)?.is_empty() {
        return Err(AppError::validation(
            "Loan interest with generated history cannot be deleted",
        ));
    }
    loan_repo::delete_settings(conn, account_id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::connection::open_test_connection;

    fn seed(conn: &Connection) {
        conn.execute_batch("INSERT INTO ledgers (id,name,currency,date_format,number_format,created_at,updated_at) VALUES ('l','Test','USD','MDY','comma_dot','now','now'); INSERT INTO accounts (id,ledger_id,name,account_type,created_at,updated_at) VALUES ('a','l','Loan','loan','now','now'); INSERT INTO category_groups (id,ledger_id,name,sort_order,is_hidden,is_system_category_group,created_at,updated_at) VALUES ('lg','l','Account Activity',0,0,1,'now','now'); INSERT INTO categories (id,ledger_id,group_id,name,sort_order,is_hidden,is_system_category,system_key,created_at,updated_at) VALUES ('cat-interest-fees','l','lg','Loan Interest & Fees',4,0,1,'loan_interest_fees','now','now');").unwrap();
    }

    fn transaction(conn: &Connection, id: &str, amount_minor: i64, date: &str) {
        conn.execute(
            "INSERT INTO transactions
             (id, ledger_id, account_id, payee, amount_minor, date, budget_impact,
              running_balance_minor, created_at, updated_at)
             VALUES (?1, 'l', 'a', 'Loan movement', ?2, ?3, 0, 0, 'now', 'now')",
            params![id, amount_minor, date],
        )
        .unwrap();
    }

    fn configure_for_tests(conn: &mut Connection, start: &str) {
        configure(
            conn,
            CreateLoanInterestSettingsInput {
                account_id: "a".into(),
                accrual_start_date: start.into(),
                payee: "Loan Interest".into(),
                enabled: Some(true),
                initial_rate_micropct: 4_850_000,
            },
        )
        .unwrap();
    }

    #[test]
    fn configures_and_projects_actual_365_loan() {
        let mut conn = open_test_connection();
        seed(&conn);
        conn.execute("INSERT INTO transactions (id,ledger_id,account_id,payee,amount_minor,date,budget_impact,running_balance_minor,created_at,updated_at) VALUES ('opening','l','a','Starting Balance',-2500000,'2025-03-01',0,-2500000,'now','now')", []).unwrap();
        configure(
            &mut conn,
            CreateLoanInterestSettingsInput {
                account_id: "a".into(),
                accrual_start_date: "2025-03-01".into(),
                payee: "Loan Interest".into(),
                enabled: Some(true),
                initial_rate_micropct: 5_350_000,
            },
        )
        .unwrap();
        add_rate(
            &conn,
            AddLoanInterestRateInput {
                account_id: "a".into(),
                effective_date: "2025-09-18".into(),
                annual_rate_micropct: 4_850_000,
            },
        )
        .unwrap();
        let projection = project(&conn, "a", 2025, 9).unwrap();
        assert_eq!(projection.interest_amount_minor, 10_548);
        assert_eq!(projection.calculation.segments.len(), 2);
    }

    #[test]
    fn starting_balance_on_first_of_month_counts_toward_that_months_opening_balance() {
        let mut conn = open_test_connection();
        seed(&conn);
        conn.execute("INSERT INTO transactions (id,ledger_id,account_id,payee,amount_minor,date,budget_impact,running_balance_minor,created_at,updated_at) VALUES ('opening','l','a','Starting Balance',-100000,'2026-01-01',0,-100000,'now','now')", []).unwrap();
        // An ordinary payment on day 1 still only affects the next month.
        transaction(&conn, "payment", 10_000, "2026-02-01");
        let input = CreateLoanInterestSettingsInput {
            account_id: "a".into(),
            accrual_start_date: "2026-01-01".into(),
            payee: "Loan Interest".into(),
            enabled: Some(true),
            initial_rate_micropct: 4_850_000,
        };

        let preview = configuration_preview(&conn, "l", &input).unwrap();
        assert_eq!(preview.first_opening_balance_minor, -100_000);

        configure(&mut conn, input).unwrap();
        let january = project(&conn, "a", 2026, 1).unwrap();
        assert_eq!(january.opening_balance_minor, -100_000);
        assert_eq!(january.interest_amount_minor, 412);

        let february = project(&conn, "a", 2026, 2).unwrap();
        assert_eq!(february.opening_balance_minor, -100_000);
    }

    #[test]
    fn rate_change_preview_includes_current_month_hypothetical_split() {
        let mut conn = open_test_connection();
        seed(&conn);
        transaction(&conn, "opening", -100_000, "2025-12-31");
        configure_for_tests(&mut conn, "2026-01-01");

        let preview = rate_change_preview(
            &conn,
            &AddLoanInterestRateInput {
                account_id: "a".into(),
                effective_date: "2026-08-18".into(),
                annual_rate_micropct: 5_350_000,
            },
            Some(NaiveDate::from_ymd_opt(2026, 8, 20).unwrap()),
        )
        .unwrap();

        // August is not a completed posting yet, so it is absent from the
        // historical list but still needs a hypothetical current projection.
        assert!(!preview
            .affected_periods
            .iter()
            .any(|period| period.year == 2026 && period.month == 8));
        let current = preview.current_projection.expect("current projection");
        assert_eq!((current.year, current.month), (2026, 8));
        assert_eq!(current.opening_balance_minor, -100_000);
        assert_eq!(current.interest_amount_minor, 431);
        assert_eq!(current.calculation.segments.len(), 2);
        assert_eq!(current.calculation.segments[0].period_start, "2026-08-01");
        assert_eq!(current.calculation.segments[0].period_end, "2026-08-17");
        assert_eq!(current.calculation.segments[0].days, 17);
        assert_eq!(
            current.calculation.segments[0].annual_rate_micropct,
            4_850_000
        );
        assert_eq!(current.calculation.segments[1].period_start, "2026-08-18");
        assert_eq!(current.calculation.segments[1].period_end, "2026-08-31");
        assert_eq!(current.calculation.segments[1].days, 14);
        assert_eq!(
            current.calculation.segments[1].annual_rate_micropct,
            5_350_000
        );
    }

    #[test]
    fn materialization_is_idempotent_and_keeps_interest_out_of_budget() {
        let mut conn = open_test_connection();
        seed(&conn);
        conn.execute("INSERT INTO transactions (id,ledger_id,account_id,payee,amount_minor,date,budget_impact,running_balance_minor,created_at,updated_at) VALUES ('opening','l','a','Starting Balance',-100000,'2024-12-31',0,-100000,'now','now')", []).unwrap();
        configure(
            &mut conn,
            CreateLoanInterestSettingsInput {
                account_id: "a".into(),
                accrual_start_date: "2025-01-01".into(),
                payee: "Loan Interest".into(),
                enabled: Some(true),
                initial_rate_micropct: 4_850_000,
            },
        )
        .unwrap();

        let first = materialize_account(
            &mut conn,
            "a",
            Some(NaiveDate::from_ymd_opt(2025, 2, 10).unwrap()),
        )
        .unwrap();
        assert_eq!(first.created_count, 1);
        assert_eq!(first.postings.len(), 1);
        let interest_txn_id = first.postings[0].transaction_id.clone().unwrap();
        let interest_txn = txn_repo::get(&conn, &interest_txn_id).unwrap();
        assert!(!interest_txn.budget_impact);
        assert!(interest_txn.amount_minor < 0);

        let second = materialize_account(
            &mut conn,
            "a",
            Some(NaiveDate::from_ymd_opt(2025, 2, 10).unwrap()),
        )
        .unwrap();
        assert_eq!(second.created_count, 0);
        assert_eq!(second.updated_count, 0);
        assert_eq!(txn_repo::list_by_account(&conn, "l", "a").unwrap().len(), 2);
    }

    #[test]
    fn update_settings_keeps_original_accrual_start_immutable() {
        let mut conn = open_test_connection();
        seed(&conn);
        configure_for_tests(&mut conn, "2025-01-01");

        let error = update_settings(
            &conn,
            "a",
            UpdateLoanInterestSettingsInput {
                accrual_start_date: Some("2025-02-01".into()),
                payee: None,
                enabled: None,
            },
        )
        .unwrap_err();

        assert!(error.to_string().contains("cannot be changed"));
        assert_eq!(
            loan_repo::get_settings(&conn, "a")
                .unwrap()
                .accrual_start_date,
            "2025-01-01"
        );
    }

    #[test]
    fn duplicate_rate_date_is_rejected() {
        let mut conn = open_test_connection();
        seed(&conn);
        configure_for_tests(&mut conn, "2025-01-01");

        let error = add_rate(
            &conn,
            AddLoanInterestRateInput {
                account_id: "a".into(),
                effective_date: "2025-01-01".into(),
                annual_rate_micropct: 5_350_000,
            },
        )
        .unwrap_err();

        assert!(error.to_string().contains("already exists"));
        assert_eq!(loan_repo::list_rates(&conn, "a").unwrap().len(), 1);

        let preview_error = rate_change_preview(
            &conn,
            &AddLoanInterestRateInput {
                account_id: "a".into(),
                effective_date: "2025-01-01".into(),
                annual_rate_micropct: 5_350_000,
            },
            Some(NaiveDate::from_ymd_opt(2025, 2, 15).unwrap()),
        )
        .unwrap_err();
        assert!(preview_error.to_string().contains("already exists"));
    }

    #[test]
    fn zero_interest_refresh_removes_generated_transaction_but_keeps_posting() {
        let mut conn = open_test_connection();
        seed(&conn);
        transaction(&conn, "opening", -100_000, "2024-12-31");
        configure_for_tests(&mut conn, "2025-01-01");
        let first = materialize_account(
            &mut conn,
            "a",
            Some(NaiveDate::from_ymd_opt(2025, 2, 15).unwrap()),
        )
        .unwrap();
        let transaction_id = first.postings[0].transaction_id.clone().unwrap();
        conn.execute(
            "UPDATE loan_interest_rates
             SET annual_rate_micropct = 0, updated_at = 'test'
             WHERE account_id = 'a' AND effective_date = '2025-01-01'",
            [],
        )
        .unwrap();

        let refreshed = materialize_account(
            &mut conn,
            "a",
            Some(NaiveDate::from_ymd_opt(2025, 2, 15).unwrap()),
        )
        .unwrap();

        assert_eq!(refreshed.updated_count, 1);
        assert!(txn_repo::get(&conn, &transaction_id).is_err());
        let posting = loan_repo::get_posting_for_period(&conn, "a", 2025, 1)
            .unwrap()
            .unwrap();
        assert_eq!(posting.interest_amount_minor, 0);
        assert!(posting.transaction_id.is_none());
    }

    #[test]
    fn zero_and_positive_opening_balances_do_not_generate_interest_transactions() {
        for opening_balance_minor in [0, 100_000] {
            let mut conn = open_test_connection();
            seed(&conn);
            transaction(&conn, "opening", opening_balance_minor, "2024-12-31");
            configure_for_tests(&mut conn, "2025-01-01");

            let result = materialize_account(
                &mut conn,
                "a",
                Some(NaiveDate::from_ymd_opt(2025, 2, 15).unwrap()),
            )
            .unwrap();

            assert_eq!(result.created_count, 0);
            assert_eq!(result.created_posting_count, 1);
            assert_eq!(
                result.postings[0].opening_balance_minor,
                opening_balance_minor
            );
            assert_eq!(result.postings[0].interest_amount_minor, 0);
            assert!(result.postings[0].transaction_id.is_none());
        }
    }

    #[test]
    fn settings_with_generated_history_cannot_be_deleted() {
        let mut conn = open_test_connection();
        seed(&conn);
        transaction(&conn, "opening", -100_000, "2024-12-31");
        configure_for_tests(&mut conn, "2025-01-01");
        materialize_account(
            &mut conn,
            "a",
            Some(NaiveDate::from_ymd_opt(2025, 2, 15).unwrap()),
        )
        .unwrap();

        let error = delete_settings(&conn, "a").unwrap_err();

        assert!(error.to_string().contains("cannot be deleted"));
        assert!(loan_repo::get_settings(&conn, "a").is_ok());
        assert_eq!(loan_repo::list_postings(&conn, "a").unwrap().len(), 1);
    }

    #[test]
    fn payment_on_first_day_is_excluded_from_current_month_opening() {
        let mut conn = open_test_connection();
        seed(&conn);
        transaction(&conn, "opening", -100_000, "2024-12-31");
        transaction(&conn, "payment", 10_000, "2025-01-01");
        configure_for_tests(&mut conn, "2025-01-01");

        assert_eq!(
            project(&conn, "a", 2025, 1).unwrap().opening_balance_minor,
            -100_000
        );
        assert_eq!(
            project(&conn, "a", 2025, 2).unwrap().opening_balance_minor,
            -90_000
        );
    }

    #[test]
    fn statement_match_creates_plain_editable_adjustment() {
        let mut conn = open_test_connection();
        seed(&conn);
        transaction(&conn, "opening", -100_000, "2024-12-31");
        configure_for_tests(&mut conn, "2025-01-01");

        let first = match_statement(
            &mut conn,
            CreateLoanStatementAdjustmentInput {
                account_id: "a".into(),
                statement_date: "2025-01-31".into(),
                target_balance_minor: -90_000,
            },
        )
        .unwrap();
        assert_eq!(first.adjustment_amount_minor, 10_000);
        let first_id = first.transaction.as_ref().unwrap().id.clone();
        assert_eq!(first.transaction.unwrap().amount_minor, 10_000);

        // Adjustments are plain transactions: a second match stacks another
        // row on top rather than replacing anything.
        let second = match_statement(
            &mut conn,
            CreateLoanStatementAdjustmentInput {
                account_id: "a".into(),
                statement_date: "2025-02-28".into(),
                target_balance_minor: -95_000,
            },
        )
        .unwrap();
        assert_eq!(second.adjustment_amount_minor, -5_000);
        assert_ne!(second.transaction.as_ref().unwrap().id, first_id);
        assert_eq!(second.transaction.unwrap().amount_minor, -5_000);

        // A zero-delta match creates no transaction at all.
        let none = match_statement(
            &mut conn,
            CreateLoanStatementAdjustmentInput {
                account_id: "a".into(),
                statement_date: "2025-02-28".into(),
                target_balance_minor: -95_000,
            },
        )
        .unwrap();
        assert!(none.transaction.is_none());
        assert_eq!(none.adjustment_amount_minor, 0);

        // The row is not system-owned: it can be deleted like any other
        // transaction, and nothing else in the engine references it.
        assert!(
            !crate::db::repositories::transactions::is_loan_interest_generated(&conn, &first_id)
                .unwrap()
        );
        crate::domain::transactions::delete_transaction(&mut conn, "l", &first_id).unwrap();
        assert!(crate::db::repositories::transactions::get(&conn, &first_id).is_err());
    }

    #[test]
    fn configuration_preview_simulates_completed_months_without_writes() {
        let conn = open_test_connection();
        seed(&conn);
        transaction(&conn, "opening", -100_000, "2024-12-31");
        let input = CreateLoanInterestSettingsInput {
            account_id: "a".into(),
            accrual_start_date: "2025-01-01".into(),
            payee: "Loan Interest".into(),
            enabled: Some(true),
            initial_rate_micropct: 4_850_000,
        };

        let preview = configuration_preview_through(
            &conn,
            "l",
            &input,
            NaiveDate::from_ymd_opt(2025, 1, 1).unwrap(),
            NaiveDate::from_ymd_opt(2025, 3, 15).unwrap(),
        )
        .unwrap();
        assert_eq!(preview.projections.len(), 3);
        assert_eq!(preview.completed_month_count, 2);
        assert_eq!(preview.first_opening_balance_minor, -100_000);
        assert_eq!(preview.total_completed_interest_minor, 786);
        assert_eq!(preview.current_projection.year, 2025);
        assert_eq!(preview.current_projection.month, 3);
        assert!(loan_repo::get_settings(&conn, "a").is_err());
        assert!(loan_repo::list_postings(&conn, "a").unwrap().is_empty());
    }
}
