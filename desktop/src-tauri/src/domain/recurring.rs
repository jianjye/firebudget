use std::collections::HashMap;

use chrono::{Datelike, Days, Local, NaiveDate};
use rusqlite::Connection;

use crate::db::repositories::{
    accounts, categories, recurring_occurrences, recurring_transactions,
    transactions as transaction_repo,
};
use crate::domain::{timestamps::now_iso, transactions, transfers};
use crate::errors::AppError;
use crate::types::dto::{
    BlockedRecurringRuleDto, CreateRecurringRuleInput, CreateTransactionInput, CreateTransferInput,
    FailedRecurringRuleDto, RecurrencePreviewDto, RecurrencePreviewInput,
    RecurringMaterializationResultDto, RecurringOccurrenceDto, RecurringRuleDto,
    RecurringRuleSaveResultDto, TransactionDto, UpdateRecurringRuleInput,
};
use crate::types::enums::{RecurrenceIntervalUnit, RecurringRuleKind};
use crate::types::ids::new_id;

pub const MATERIALIZATION_LIMIT: usize = 100;

pub trait RecurringClock {
    fn today(&self) -> NaiveDate;
}

pub struct SystemRecurringClock;

impl RecurringClock for SystemRecurringClock {
    fn today(&self) -> NaiveDate {
        Local::now().date_naive()
    }
}

/// Longest cadence a user can enter; anything beyond is a typo, not a schedule.
pub const MAX_INTERVAL_COUNT: i64 = 999;

fn validate_interval_count(interval_count: i64) -> Result<(), AppError> {
    if interval_count <= 0 {
        return Err(AppError::validation(
            "Recurring interval must be greater than zero",
        ));
    }
    if interval_count > MAX_INTERVAL_COUNT {
        return Err(AppError::validation(format!(
            "Recurring interval cannot be more than {MAX_INTERVAL_COUNT}"
        )));
    }
    Ok(())
}

pub fn preview(input: RecurrencePreviewInput) -> Result<RecurrencePreviewDto, AppError> {
    validate_interval_count(input.interval_count)?;
    let first_date = parse_date(&input.start_date)?;
    let interval_unit = RecurrenceIntervalUnit::parse(&input.interval_unit)?;
    let (anchor_day, anchor_is_month_end) = anchor_for(first_date);
    let count = input.count.unwrap_or(3).clamp(1, 12) as usize;
    let end_date = validate_end_date(input.end_date, first_date)?
        .map(|value| parse_date(&value))
        .transpose()?;
    let dates = preview_dates(
        first_date,
        input.interval_count,
        interval_unit,
        anchor_day,
        anchor_is_month_end,
        count,
    )?
    .into_iter()
    .filter(|date| end_date.is_none_or(|end| *date <= end))
    .map(format_date)
    .collect();
    Ok(RecurrencePreviewDto { dates })
}

pub fn list_projected(
    conn: &Connection,
    ledger_id: &str,
    account_id: Option<&str>,
) -> Result<Vec<RecurringRuleDto>, AppError> {
    let rules = recurring_transactions::list_active(conn, ledger_id)?;
    Ok(rules
        .into_iter()
        .filter(|rule| {
            account_id.is_none_or(|account_id| {
                rule.source_account_id == account_id
                    || rule.destination_account_id.as_deref() == Some(account_id)
            })
        })
        .collect())
}

pub fn create_rule(
    conn: &mut Connection,
    ledger_id: &str,
    input: CreateRecurringRuleInput,
    today: NaiveDate,
) -> Result<RecurringRuleSaveResultDto, AppError> {
    let tx = conn
        .transaction()
        .map_err(|error| AppError::StorageError(error.to_string()))?;

    let existing_transaction_id = input.existing_transaction_id.clone();
    let mut rule = if let Some(ref transaction_id) = existing_transaction_id {
        update_existing_transaction_for_rule(&tx, ledger_id, transaction_id, &input)?;
        build_rule_from_existing(&tx, ledger_id, transaction_id, &input, today)?
    } else {
        build_rule_from_input(&tx, ledger_id, &input)?
    };
    recurring_transactions::insert(&tx, &rule)?;

    if let Some(transaction_id) = existing_transaction_id {
        attach_existing_occurrence(&tx, &rule, &transaction_id)?;
    }

    let mut materialization = RecurringMaterializationResultDto::default();
    if parse_date(&rule.next_date)? <= today {
        let outcome = materialize_rule(&tx, &mut rule, today, MATERIALIZATION_LIMIT)?;
        materialization.generated_occurrence_count = outcome.generated_occurrences;
        materialization.created_transaction_count = outcome.created_transactions;
        materialization.has_more_due = outcome.has_more_due;
    }

    tx.commit()
        .map_err(|error| AppError::StorageError(error.to_string()))?;
    Ok(RecurringRuleSaveResultDto {
        recurring_transaction: recurring_transactions::get(conn, &rule.id)?,
        materialization,
    })
}

fn update_existing_transaction_for_rule(
    conn: &Connection,
    ledger_id: &str,
    transaction_id: &str,
    input: &CreateRecurringRuleInput,
) -> Result<(), AppError> {
    let selected = transaction_repo::get(conn, transaction_id)?;
    if selected.ledger_id != ledger_id {
        return Err(AppError::validation(
            "Transaction must belong to the recurring transaction ledger",
        ));
    }
    if selected.recurring_occurrence_id.is_some() {
        return Err(AppError::conflict(
            "Transaction is already part of a recurring schedule",
        ));
    }
    if crate::domain::transactions::is_starting_balance(&selected) {
        return Err(AppError::validation(
            "Starting Balance cannot be made recurring",
        ));
    }

    let expected_kind = RecurringRuleKind::parse(&input.rule_kind)?;
    let interval_unit = RecurrenceIntervalUnit::parse(&input.interval_unit)?;
    let scheduled_date = parse_date(&input.start_date)?;

    match (selected.transfer_pair_id.as_ref(), expected_kind) {
        (None, RecurringRuleKind::Regular) => {
            validate_rule_fields(
                conn,
                ledger_id,
                RecurringRuleKind::Regular,
                &input.source_account_id,
                None,
                input.category_id.as_deref(),
                &input.payee,
                input.amount_minor,
                input.interval_count,
                interval_unit,
            )?;

            let old = selected;
            let mut updated = old.clone();
            updated.account_id = input.source_account_id.clone();
            updated.category_id = input.category_id.clone();
            updated.category_has_value = updated.category_id.is_some();
            updated.payee = input.payee.trim().to_string();
            updated.memo = normalize_optional_text(input.memo.clone());
            updated.amount_minor = input.amount_minor;
            updated.date = format_date(scheduled_date);
            updated.budget_impact = transactions::regular_budget_impact(
                conn,
                &updated.account_id,
                updated.category_id.as_deref(),
            )?;
            updated.updated_at = now_iso();
            transaction_repo::update(conn, &updated)?;

            recalculate_changed_transaction_effects(conn, ledger_id, &old, &updated)?;
        }
        (Some(pair_id), RecurringRuleKind::Transfer) => {
            let paired = transaction_repo::get_by_transfer_pair(conn, pair_id, transaction_id)?;
            if paired.recurring_occurrence_id.is_some() {
                return Err(AppError::conflict(
                    "Transfer is already part of a recurring schedule",
                ));
            }
            let (old_outflow, old_inflow) = if selected.amount_minor < 0 {
                (selected, paired)
            } else {
                (paired, selected)
            };
            let destination_account_id =
                input.destination_account_id.as_deref().ok_or_else(|| {
                    AppError::validation("Recurring transfer requires a destination account")
                })?;
            if input.source_account_id != old_outflow.account_id
                || destination_account_id != old_inflow.account_id
            {
                return Err(AppError::validation(
                    "Save transfer account changes before enabling recurring",
                ));
            }
            validate_rule_fields(
                conn,
                ledger_id,
                RecurringRuleKind::Transfer,
                &input.source_account_id,
                Some(destination_account_id),
                None,
                "",
                input.amount_minor.abs(),
                input.interval_count,
                interval_unit,
            )?;

            let now = now_iso();
            let mut updated_outflow = old_outflow.clone();
            updated_outflow.amount_minor = -input.amount_minor.abs();
            updated_outflow.date = format_date(scheduled_date);
            updated_outflow.memo = normalize_optional_text(input.memo.clone());
            updated_outflow.updated_at = now.clone();

            let mut updated_inflow = old_inflow.clone();
            updated_inflow.amount_minor = input.amount_minor.abs();
            updated_inflow.date = updated_outflow.date.clone();
            updated_inflow.memo = updated_outflow.memo.clone();
            updated_inflow.updated_at = now;

            transaction_repo::update(conn, &updated_outflow)?;
            transaction_repo::update(conn, &updated_inflow)?;
            recalculate_changed_transaction_effects(
                conn,
                ledger_id,
                &old_outflow,
                &updated_outflow,
            )?;
            recalculate_changed_transaction_effects(conn, ledger_id, &old_inflow, &updated_inflow)?;
        }
        _ => {
            return Err(AppError::validation(
                "Save transaction type changes before enabling recurring",
            ));
        }
    }

    Ok(())
}

fn recalculate_changed_transaction_effects(
    conn: &Connection,
    ledger_id: &str,
    old: &TransactionDto,
    updated: &TransactionDto,
) -> Result<(), AppError> {
    let earliest_date = if old.date <= updated.date {
        &old.date
    } else {
        &updated.date
    };
    crate::domain::running_balances::recalculate(conn, &old.account_id, Some(earliest_date))?;
    if old.account_id != updated.account_id {
        crate::domain::running_balances::recalculate(
            conn,
            &updated.account_id,
            Some(earliest_date),
        )?;
    }
    transactions::recalculate_budget_for_transaction(conn, ledger_id, old)?;
    transactions::recalculate_budget_for_transaction(conn, ledger_id, updated)?;
    Ok(())
}

pub fn update_rule(
    conn: &mut Connection,
    ledger_id: &str,
    id: &str,
    input: UpdateRecurringRuleInput,
    today: NaiveDate,
) -> Result<RecurringRuleSaveResultDto, AppError> {
    let tx = conn
        .transaction()
        .map_err(|error| AppError::StorageError(error.to_string()))?;
    let current = recurring_transactions::get(&tx, id)?;
    ensure_rule_ledger(&current, ledger_id)?;
    if current.stopped_at.is_some() {
        return Err(AppError::conflict(
            "Stopped recurring transactions cannot be edited",
        ));
    }

    let start_date = parse_date(&input.start_date)?;
    if let Some(latest_date) = recurring_occurrences::latest_scheduled_date(&tx, id)? {
        if start_date <= parse_date(&latest_date)? {
            return Err(AppError::validation(
                "The next recurring date must be after all generated occurrences",
            ));
        }
    }
    let interval_unit = RecurrenceIntervalUnit::parse(&input.interval_unit)?;
    let (anchor_day, anchor_is_month_end) = anchor_for(start_date);
    let end_date = validate_end_date(input.end_date, start_date)?;
    validate_rule_fields(
        &tx,
        ledger_id,
        RecurringRuleKind::parse(&current.rule_kind)?,
        &input.source_account_id,
        input.destination_account_id.as_deref(),
        input.category_id.as_deref(),
        &input.payee,
        input.amount_minor,
        input.interval_count,
        interval_unit,
    )?;

    let mut updated = current;
    updated.source_account_id = input.source_account_id;
    updated.destination_account_id = input.destination_account_id;
    updated.category_id = input.category_id;
    updated.payee = input.payee.trim().to_string();
    updated.memo = normalize_optional_text(input.memo);
    updated.amount_minor = input.amount_minor;
    updated.start_date = format_date(start_date);
    updated.next_date = updated.start_date.clone();
    updated.interval_count = input.interval_count;
    updated.interval_unit = interval_unit.to_string();
    updated.anchor_day = anchor_day;
    updated.anchor_is_month_end = anchor_is_month_end;
    updated.end_date = end_date;
    updated.updated_at = now_iso();
    updated = recurring_transactions::update(&tx, &updated, input.expected_revision)?;

    let mut materialization = RecurringMaterializationResultDto::default();
    if start_date <= today {
        let outcome = materialize_rule(&tx, &mut updated, today, MATERIALIZATION_LIMIT)?;
        materialization.generated_occurrence_count = outcome.generated_occurrences;
        materialization.created_transaction_count = outcome.created_transactions;
        materialization.has_more_due = outcome.has_more_due;
    }

    tx.commit()
        .map_err(|error| AppError::StorageError(error.to_string()))?;
    Ok(RecurringRuleSaveResultDto {
        recurring_transaction: recurring_transactions::get(conn, id)?,
        materialization,
    })
}

pub fn stop_rule(
    conn: &Connection,
    ledger_id: &str,
    id: &str,
    expected_revision: i64,
) -> Result<RecurringRuleDto, AppError> {
    let rule = recurring_transactions::get(conn, id)?;
    ensure_rule_ledger(&rule, ledger_id)?;
    recurring_transactions::stop(conn, id, expected_revision, &now_iso())
}

pub fn enter_next_occurrence(
    conn: &mut Connection,
    ledger_id: &str,
    id: &str,
) -> Result<RecurringMaterializationResultDto, AppError> {
    let tx = conn
        .transaction()
        .map_err(|error| AppError::StorageError(error.to_string()))?;
    let mut rule = recurring_transactions::get(&tx, id)?;
    ensure_rule_ledger(&rule, ledger_id)?;
    if rule.stopped_at.is_some() {
        return Err(AppError::conflict(
            "Stopped recurring transactions cannot be entered",
        ));
    }
    let blocked = blocked_account_ids(&tx, &rule)?;
    if !blocked.is_empty() {
        return Err(AppError::validation(
            "Reopen or change the closed account before entering this recurring transaction",
        ));
    }

    let through_date = parse_date(&rule.next_date)?;
    if !is_on_or_before_end(&rule, through_date)? {
        return Err(AppError::validation(
            "This recurring transaction has ended; change or clear its end date first",
        ));
    }
    let outcome = materialize_rule(&tx, &mut rule, through_date, 1)?;
    tx.commit()
        .map_err(|error| AppError::StorageError(error.to_string()))?;
    Ok(RecurringMaterializationResultDto {
        generated_occurrence_count: outcome.generated_occurrences,
        created_transaction_count: outcome.created_transactions,
        blocked_rules: Vec::new(),
        failed_rules: Vec::new(),
        has_more_due: false,
    })
}

pub fn materialize_due(
    conn: &mut Connection,
    ledger_id: &str,
    today: NaiveDate,
) -> Result<RecurringMaterializationResultDto, AppError> {
    let through_date = format_date(today);
    let due_rules = recurring_transactions::list_due(conn, ledger_id, &through_date)?;
    let mut result = RecurringMaterializationResultDto::default();
    let mut remaining = MATERIALIZATION_LIMIT;

    for due_rule in due_rules {
        if remaining == 0 {
            break;
        }
        let blocked = blocked_account_ids(conn, &due_rule)?;
        if !blocked.is_empty() {
            result.blocked_rules.push(BlockedRecurringRuleDto {
                recurring_transaction_id: due_rule.id,
                account_ids: blocked,
            });
            continue;
        }

        let tx = conn
            .transaction()
            .map_err(|error| AppError::StorageError(error.to_string()))?;
        let attempt = (|| {
            let mut current = recurring_transactions::get(&tx, &due_rule.id)?;
            ensure_rule_ledger(&current, ledger_id)?;
            materialize_rule(&tx, &mut current, today, remaining)
        })();

        match attempt {
            Ok(outcome) => {
                tx.commit()
                    .map_err(|error| AppError::StorageError(error.to_string()))?;
                result.generated_occurrence_count += outcome.generated_occurrences;
                result.created_transaction_count += outcome.created_transactions;
                remaining = remaining.saturating_sub(outcome.generated_occurrences as usize);
            }
            Err(error) => {
                result.failed_rules.push(failed_rule(&due_rule.id, &error));
            }
        }
    }

    result.has_more_due = remaining == 0
        && recurring_transactions::list_due(conn, ledger_id, &through_date)?
            .into_iter()
            .any(|rule| blocked_account_ids(conn, &rule).is_ok_and(|ids| ids.is_empty()));
    Ok(result)
}

fn build_rule_from_input(
    conn: &Connection,
    ledger_id: &str,
    input: &CreateRecurringRuleInput,
) -> Result<RecurringRuleDto, AppError> {
    let kind = RecurringRuleKind::parse(&input.rule_kind)?;
    let interval_unit = RecurrenceIntervalUnit::parse(&input.interval_unit)?;
    let start_date = parse_date(&input.start_date)?;
    validate_rule_fields(
        conn,
        ledger_id,
        kind,
        &input.source_account_id,
        input.destination_account_id.as_deref(),
        input.category_id.as_deref(),
        &input.payee,
        input.amount_minor,
        input.interval_count,
        interval_unit,
    )?;
    let (anchor_day, anchor_is_month_end) = anchor_for(start_date);
    let end_date = validate_end_date(input.end_date.clone(), start_date)?;
    let now = now_iso();
    Ok(RecurringRuleDto {
        id: new_id(),
        ledger_id: ledger_id.to_string(),
        rule_kind: kind.to_string(),
        source_account_id: input.source_account_id.clone(),
        destination_account_id: input.destination_account_id.clone(),
        category_id: input.category_id.clone(),
        payee: input.payee.trim().to_string(),
        memo: normalize_optional_text(input.memo.clone()),
        amount_minor: input.amount_minor,
        start_date: format_date(start_date),
        next_date: format_date(start_date),
        interval_count: input.interval_count,
        interval_unit: interval_unit.to_string(),
        anchor_day,
        anchor_is_month_end,
        end_date,
        stopped_at: None,
        revision: 1,
        source_account_name: None,
        destination_account_name: None,
        category_display: None,
        source_account_is_closed: None,
        destination_account_is_closed: None,
        created_at: now.clone(),
        updated_at: now,
    })
}

fn build_rule_from_existing(
    conn: &Connection,
    ledger_id: &str,
    transaction_id: &str,
    input: &CreateRecurringRuleInput,
    today: NaiveDate,
) -> Result<RecurringRuleDto, AppError> {
    let selected = transaction_repo::get(conn, transaction_id)?;
    if selected.ledger_id != ledger_id {
        return Err(AppError::validation(
            "Transaction must belong to the recurring transaction ledger",
        ));
    }
    if selected.recurring_occurrence_id.is_some() {
        return Err(AppError::conflict(
            "Transaction is already part of a recurring schedule",
        ));
    }

    let expected_kind = RecurringRuleKind::parse(&input.rule_kind)?;
    let interval_unit = RecurrenceIntervalUnit::parse(&input.interval_unit)?;
    let scheduled_date = parse_date(&selected.date)?;
    let (anchor_day, anchor_is_month_end) = anchor_for(scheduled_date);
    let end_date = validate_end_date(input.end_date.clone(), scheduled_date)?;
    let (kind, source_account_id, destination_account_id, category_id, payee, memo, amount_minor) =
        if let Some(pair_id) = selected.transfer_pair_id.as_ref() {
            if expected_kind != RecurringRuleKind::Transfer {
                return Err(AppError::validation(
                    "Transfer transactions require a recurring transfer schedule",
                ));
            }
            let paired = transaction_repo::get_by_transfer_pair(conn, pair_id, &selected.id)?;
            if paired.recurring_occurrence_id.is_some() {
                return Err(AppError::conflict(
                    "Transfer is already part of a recurring schedule",
                ));
            }
            let (outflow, inflow) = if selected.amount_minor < 0 {
                (&selected, &paired)
            } else {
                (&paired, &selected)
            };
            (
                RecurringRuleKind::Transfer,
                outflow.account_id.clone(),
                Some(inflow.account_id.clone()),
                None,
                String::new(),
                outflow.memo.clone(),
                outflow.amount_minor.abs(),
            )
        } else {
            if expected_kind != RecurringRuleKind::Regular {
                return Err(AppError::validation(
                    "Regular transactions require a regular recurring schedule",
                ));
            }
            (
                RecurringRuleKind::Regular,
                selected.account_id.clone(),
                None,
                selected.category_id.clone(),
                selected.payee.clone(),
                selected.memo.clone(),
                selected.amount_minor,
            )
        };

    validate_rule_fields(
        conn,
        ledger_id,
        kind,
        &source_account_id,
        destination_account_id.as_deref(),
        category_id.as_deref(),
        &payee,
        amount_minor,
        input.interval_count,
        interval_unit,
    )?;

    let mut following_date = next_date(
        scheduled_date,
        input.interval_count,
        interval_unit,
        anchor_day,
        anchor_is_month_end,
    )?;
    while following_date < today {
        following_date = next_date(
            following_date,
            input.interval_count,
            interval_unit,
            anchor_day,
            anchor_is_month_end,
        )?;
    }

    let now = now_iso();
    Ok(RecurringRuleDto {
        id: new_id(),
        ledger_id: ledger_id.to_string(),
        rule_kind: kind.to_string(),
        source_account_id,
        destination_account_id,
        category_id,
        payee,
        memo,
        amount_minor,
        start_date: format_date(scheduled_date),
        next_date: format_date(following_date),
        interval_count: input.interval_count,
        interval_unit: interval_unit.to_string(),
        anchor_day,
        anchor_is_month_end,
        end_date,
        stopped_at: None,
        revision: 1,
        source_account_name: None,
        destination_account_name: None,
        category_display: None,
        source_account_is_closed: None,
        destination_account_is_closed: None,
        created_at: now.clone(),
        updated_at: now,
    })
}

fn attach_existing_occurrence(
    conn: &Connection,
    rule: &RecurringRuleDto,
    transaction_id: &str,
) -> Result<(), AppError> {
    let selected = transaction_repo::get(conn, transaction_id)?;
    let occurrence = RecurringOccurrenceDto {
        id: new_id(),
        ledger_id: rule.ledger_id.clone(),
        recurring_transaction_id: rule.id.clone(),
        scheduled_date: selected.date.clone(),
        created_at: now_iso(),
    };
    if !recurring_occurrences::insert_if_absent(conn, &occurrence)? {
        return Err(AppError::conflict(
            "A recurring occurrence already exists for this date",
        ));
    }

    let mut transactions = vec![selected];
    if let Some(pair_id) = transactions[0].transfer_pair_id.clone() {
        transactions.push(transaction_repo::get_by_transfer_pair(
            conn,
            &pair_id,
            &transactions[0].id,
        )?);
    }
    for mut transaction in transactions {
        if transaction.recurring_occurrence_id.is_some() {
            return Err(AppError::conflict(
                "Transaction is already part of a recurring schedule",
            ));
        }
        transaction.recurring_occurrence_id = Some(occurrence.id.clone());
        transaction.updated_at = now_iso();
        transaction_repo::update(conn, &transaction)?;
    }
    verify_occurrence_integrity(conn, rule, &occurrence.id)
}

fn validate_rule_fields(
    conn: &Connection,
    ledger_id: &str,
    kind: RecurringRuleKind,
    source_account_id: &str,
    destination_account_id: Option<&str>,
    category_id: Option<&str>,
    payee: &str,
    amount_minor: i64,
    interval_count: i64,
    interval_unit: RecurrenceIntervalUnit,
) -> Result<(), AppError> {
    validate_interval_count(interval_count)?;
    let source = accounts::get(conn, source_account_id)?;
    if source.ledger_id != ledger_id {
        return Err(AppError::validation("Account must belong to this ledger"));
    }
    if source.closed_at.is_some() {
        return Err(AppError::validation(
            "Cannot create or move a recurring transaction to a closed account",
        ));
    }

    match kind {
        RecurringRuleKind::Regular => {
            if destination_account_id.is_some() {
                return Err(AppError::validation(
                    "Regular recurring transactions cannot have a destination account",
                ));
            }
            if payee.trim().is_empty() {
                return Err(AppError::validation("Payee is required"));
            }
            if let Some(category_id) = category_id {
                let category = categories::get(conn, category_id)?;
                if category.ledger_id != ledger_id {
                    return Err(AppError::validation("Category must belong to this ledger"));
                }
            }
        }
        RecurringRuleKind::Transfer => {
            let destination_account_id = destination_account_id.ok_or_else(|| {
                AppError::validation("Recurring transfers require a destination account")
            })?;
            let destination = accounts::get(conn, destination_account_id)?;
            if destination.ledger_id != ledger_id {
                return Err(AppError::validation("Accounts must belong to this ledger"));
            }
            if destination.closed_at.is_some() {
                return Err(AppError::validation(
                    "Cannot create or move a recurring transfer to a closed account",
                ));
            }
            if destination.id == source.id {
                return Err(AppError::validation("Cannot transfer to the same account"));
            }
            if category_id.is_some() {
                return Err(AppError::validation(
                    "Recurring transfers derive their categories from the accounts",
                ));
            }
            if amount_minor <= 0 {
                return Err(AppError::validation("Transfer amount must be positive"));
            }
        }
    }

    // Exercise the cadence function so overflow and invalid anchors are rejected before insert.
    let sample = NaiveDate::from_ymd_opt(2024, 1, 1).expect("valid sample date");
    next_date(sample, interval_count, interval_unit, 1, false)?;
    Ok(())
}

fn blocked_account_ids(
    conn: &Connection,
    rule: &RecurringRuleDto,
) -> Result<Vec<String>, AppError> {
    let mut blocked = Vec::new();
    let source = accounts::get(conn, &rule.source_account_id)?;
    if source.closed_at.is_some() {
        blocked.push(source.id);
    }
    if let Some(destination_id) = rule.destination_account_id.as_ref() {
        let destination = accounts::get(conn, destination_id)?;
        if destination.closed_at.is_some() {
            blocked.push(destination.id);
        }
    }
    Ok(blocked)
}

struct MaterializationOutcome {
    generated_occurrences: i64,
    created_transactions: i64,
    has_more_due: bool,
}

fn materialize_rule(
    conn: &Connection,
    rule: &mut RecurringRuleDto,
    through_date: NaiveDate,
    limit: usize,
) -> Result<MaterializationOutcome, AppError> {
    let blocked = blocked_account_ids(conn, rule)?;
    if !blocked.is_empty() {
        return Err(AppError::validation(
            "Recurring transaction is blocked by a closed account",
        ));
    }

    let kind = RecurringRuleKind::parse(&rule.rule_kind)?;
    let interval_unit = RecurrenceIntervalUnit::parse(&rule.interval_unit)?;
    let mut generated_occurrences = 0_i64;
    let mut created_transactions = Vec::new();

    let through_date = match rule.end_date.as_deref() {
        Some(end) => through_date.min(parse_date(end)?),
        None => through_date,
    };
    while parse_date(&rule.next_date)? <= through_date && (generated_occurrences as usize) < limit {
        let scheduled_date = rule.next_date.clone();
        let occurrence =
            match recurring_occurrences::get_by_rule_and_date(conn, &rule.id, &scheduled_date)? {
                Some(existing) => {
                    verify_occurrence_integrity(conn, rule, &existing.id)?;
                    existing
                }
                None => {
                    let occurrence = RecurringOccurrenceDto {
                        id: new_id(),
                        ledger_id: rule.ledger_id.clone(),
                        recurring_transaction_id: rule.id.clone(),
                        scheduled_date: scheduled_date.clone(),
                        created_at: now_iso(),
                    };
                    if !recurring_occurrences::insert_if_absent(conn, &occurrence)? {
                        return Err(AppError::conflict(
                            "Recurring occurrence was created concurrently",
                        ));
                    }
                    match kind {
                        RecurringRuleKind::Regular => {
                            let transaction = transactions::insert_regular_transaction(
                                conn,
                                &rule.ledger_id,
                                CreateTransactionInput {
                                    account_id: rule.source_account_id.clone(),
                                    category_id: rule.category_id.clone(),
                                    payee: rule.payee.clone(),
                                    memo: rule.memo.clone(),
                                    amount_minor: rule.amount_minor,
                                    date: scheduled_date.clone(),
                                },
                                Some(occurrence.id.clone()),
                            )?;
                            created_transactions.push(transaction);
                        }
                        RecurringRuleKind::Transfer => {
                            let transfer = transfers::insert_transfer(
                                conn,
                                &rule.ledger_id,
                                &CreateTransferInput {
                                    from_account_id: rule.source_account_id.clone(),
                                    to_account_id: rule.destination_account_id.clone().ok_or_else(
                                        || {
                                            AppError::validation(
                                            "Recurring transfer is missing a destination account",
                                        )
                                        },
                                    )?,
                                    amount_minor: rule.amount_minor,
                                    date: scheduled_date.clone(),
                                    memo: rule.memo.clone(),
                                },
                                Some(occurrence.id.clone()),
                            )?;
                            created_transactions.push(transfer.outflow_transaction);
                            created_transactions.push(transfer.inflow_transaction);
                        }
                    }
                    generated_occurrences += 1;
                    occurrence
                }
            };

        verify_occurrence_integrity(conn, rule, &occurrence.id)?;
        let current = parse_date(&scheduled_date)?;
        let following = next_date(
            current,
            rule.interval_count,
            interval_unit,
            rule.anchor_day,
            rule.anchor_is_month_end,
        )?;
        let following = format_date(following);
        recurring_transactions::advance_next_date(
            conn,
            &rule.id,
            &scheduled_date,
            &following,
            &now_iso(),
        )?;
        rule.next_date = following;
        rule.revision += 1;
    }

    recalculate_generated_effects(conn, &rule.ledger_id, &created_transactions)?;
    Ok(MaterializationOutcome {
        generated_occurrences,
        created_transactions: created_transactions.len() as i64,
        has_more_due: parse_date(&rule.next_date)? <= through_date,
    })
}

fn verify_occurrence_integrity(
    conn: &Connection,
    rule: &RecurringRuleDto,
    occurrence_id: &str,
) -> Result<(), AppError> {
    let linked = transaction_repo::list_by_recurring_occurrence(conn, occurrence_id)?;
    match RecurringRuleKind::parse(&rule.rule_kind)? {
        RecurringRuleKind::Regular if linked.len() == 1 && linked[0].transfer_pair_id.is_none() => {
            Ok(())
        }
        RecurringRuleKind::Transfer if linked.len() == 2 => {
            let pair_id = linked[0].transfer_pair_id.as_ref();
            if pair_id.is_some() && linked[1].transfer_pair_id.as_ref() == pair_id {
                Ok(())
            } else {
                Err(AppError::conflict(
                    "Recurring transfer occurrence has an invalid transfer pair",
                ))
            }
        }
        RecurringRuleKind::Regular => Err(AppError::conflict(
            "Recurring occurrence must link to exactly one regular transaction",
        )),
        RecurringRuleKind::Transfer => Err(AppError::conflict(
            "Recurring occurrence must link to exactly one transfer pair",
        )),
    }
}

fn recalculate_generated_effects(
    conn: &Connection,
    ledger_id: &str,
    generated: &[TransactionDto],
) -> Result<(), AppError> {
    let mut account_dates: HashMap<String, String> = HashMap::new();
    let mut category_months: HashMap<String, (i32, i32)> = HashMap::new();
    for transaction in generated {
        account_dates
            .entry(transaction.account_id.clone())
            .and_modify(|date| {
                if transaction.date < *date {
                    *date = transaction.date.clone();
                }
            })
            .or_insert_with(|| transaction.date.clone());
        if transaction.budget_impact {
            if let Some(category_id) = transaction.category_id.as_ref() {
                let month = transactions::parse_year_month(&transaction.date);
                category_months
                    .entry(category_id.clone())
                    .and_modify(|current| {
                        if month < *current {
                            *current = month;
                        }
                    })
                    .or_insert(month);
            }
        }
    }
    for (account_id, date) in account_dates {
        crate::domain::running_balances::recalculate(conn, &account_id, Some(&date))?;
    }
    for (category_id, (year, month)) in category_months {
        crate::domain::budgets::recalculate_from(conn, ledger_id, &category_id, year, month)?;
    }
    Ok(())
}

fn ensure_rule_ledger(rule: &RecurringRuleDto, ledger_id: &str) -> Result<(), AppError> {
    if rule.ledger_id != ledger_id {
        return Err(AppError::validation(
            "Recurring transaction must belong to this ledger",
        ));
    }
    Ok(())
}

fn normalize_optional_text(value: Option<String>) -> Option<String> {
    value.and_then(|value| {
        let trimmed = value.trim();
        (!trimmed.is_empty()).then(|| trimmed.to_string())
    })
}

fn failed_rule(id: &str, error: &AppError) -> FailedRecurringRuleDto {
    let code = match error {
        AppError::Validation { .. } => "validation",
        AppError::NotFound(_) => "not_found",
        AppError::Conflict(_) => "conflict",
        AppError::ImportError(_) => "import_error",
        AppError::StorageError(_) => "storage_error",
        AppError::Internal(_) => "internal",
    };
    FailedRecurringRuleDto {
        recurring_transaction_id: id.to_string(),
        code: code.to_string(),
        message: error.to_string(),
    }
}

/// Normalizes an optional end date: blank clears it; otherwise it must be a
/// valid date on or after `first_date`, the first occurrence it would bound.
fn validate_end_date(
    end_date: Option<String>,
    first_date: NaiveDate,
) -> Result<Option<String>, AppError> {
    let Some(value) = normalize_optional_text(end_date) else {
        return Ok(None);
    };
    let end = parse_date(&value)?;
    if end < first_date {
        return Err(AppError::validation(
            "End date must be on or after the first recurring date",
        ));
    }
    Ok(Some(format_date(end)))
}

/// Whether `date` may still occur under the rule's end date (inclusive).
fn is_on_or_before_end(rule: &RecurringRuleDto, date: NaiveDate) -> Result<bool, AppError> {
    match rule.end_date.as_deref() {
        Some(end) => Ok(date <= parse_date(end)?),
        None => Ok(true),
    }
}

/// A rule whose next date is past its end date generates nothing more.
fn has_ended(rule: &RecurringRuleDto) -> Result<bool, AppError> {
    Ok(!is_on_or_before_end(rule, parse_date(&rule.next_date)?)?)
}

/// Upcoming dates listed per side of an end-date change at most.
const END_DATE_CHANGE_LIST_LIMIT: usize = 24;
/// Cadence steps walked at most while listing them (daily rules far ahead).
const END_DATE_CHANGE_STEP_LIMIT: usize = 50_000;

/// Upcoming (not yet entered) dates of `rule` after `after` (exclusive) and
/// through `through` (inclusive; None = unbounded), from its next date.
/// Returns at most `limit` dates and whether more exist.
fn upcoming_dates_between(
    rule: &RecurringRuleDto,
    after: NaiveDate,
    through: Option<NaiveDate>,
    limit: usize,
) -> Result<(Vec<String>, bool), AppError> {
    let unit = RecurrenceIntervalUnit::parse(&rule.interval_unit)?;
    let mut date = parse_date(&rule.next_date)?;
    let mut dates = Vec::new();
    for _ in 0..END_DATE_CHANGE_STEP_LIMIT {
        if through.is_some_and(|through| date > through) {
            return Ok((dates, false));
        }
        if date > after {
            if dates.len() == limit {
                return Ok((dates, true));
            }
            dates.push(format_date(date));
        }
        date = match next_date(
            date,
            rule.interval_count,
            unit,
            rule.anchor_day,
            rule.anchor_is_month_end,
        ) {
            Ok(next) => next,
            // Past the calendar's range: nothing later can occur.
            Err(_) => return Ok((dates, false)),
        };
    }
    Ok((dates, true))
}

/// Before/after of setting or clearing a rule's end date. Entered rows are
/// never touched; only upcoming dates appear or disappear.
#[derive(Debug, Clone, serde::Serialize)]
pub struct EndDateChange {
    pub rule: RecurringRuleDto,
    pub end_date_before: Option<String>,
    pub end_date_after: Option<String>,
    /// Upcoming dates the change removes (at most END_DATE_CHANGE_LIST_LIMIT).
    pub removed_upcoming: Vec<String>,
    pub removed_more: bool,
    /// Upcoming dates the change brings back (at most END_DATE_CHANGE_LIST_LIMIT).
    pub added_upcoming: Vec<String>,
    pub added_more: bool,
    /// True when no upcoming date is left under the new end date.
    pub ended_after: bool,
    pub changed: bool,
}

/// Previews (`dry_run`) or sets a rule's end date. `end_date` None clears it.
/// The end date is inclusive and may be before the next date, which ends the rule.
pub fn set_end_date(
    conn: &mut Connection,
    ledger_id: &str,
    id: &str,
    end_date: Option<&str>,
    dry_run: bool,
) -> Result<EndDateChange, AppError> {
    let tx = conn
        .transaction()
        .map_err(|error| AppError::StorageError(error.to_string()))?;
    let current = recurring_transactions::get(&tx, id)?;
    ensure_rule_ledger(&current, ledger_id)?;
    if current.stopped_at.is_some() {
        return Err(AppError::conflict(
            "Stopped recurring transactions cannot be edited",
        ));
    }
    let new_end = end_date.map(parse_date).transpose()?;
    let old_end = current.end_date.as_deref().map(parse_date).transpose()?;

    let (removed_upcoming, removed_more) = match (old_end, new_end) {
        (_, None) => (Vec::new(), false),
        (Some(old), Some(new)) if new >= old => (Vec::new(), false),
        (old, Some(new)) => {
            upcoming_dates_between(&current, new, old, END_DATE_CHANGE_LIST_LIMIT)?
        }
    };
    let (added_upcoming, added_more) = match (old_end, new_end) {
        (None, _) => (Vec::new(), false),
        (Some(old), Some(new)) if new <= old => (Vec::new(), false),
        (Some(old), new) => {
            upcoming_dates_between(&current, old, new, END_DATE_CHANGE_LIST_LIMIT)?
        }
    };

    let end_date_after = new_end.map(format_date);
    let changed = end_date_after != current.end_date;
    let mut after = current.clone();
    after.end_date = end_date_after.clone();
    let ended_after = has_ended(&after)?;

    let rule = if changed && !dry_run {
        let saved = recurring_transactions::set_end_date(
            &tx,
            id,
            current.revision,
            end_date_after.as_deref(),
            &now_iso(),
        )?;
        tx.commit()
            .map_err(|error| AppError::StorageError(error.to_string()))?;
        saved
    } else {
        after
    };

    Ok(EndDateChange {
        rule,
        end_date_before: current.end_date,
        end_date_after,
        removed_upcoming,
        removed_more,
        added_upcoming,
        added_more,
        ended_after,
        changed,
    })
}

fn format_date(date: NaiveDate) -> String {
    date.format("%Y-%m-%d").to_string()
}

pub fn parse_date(value: &str) -> Result<NaiveDate, AppError> {
    NaiveDate::parse_from_str(value, "%Y-%m-%d")
        .map_err(|_| AppError::validation(format!("Invalid date: '{value}'")))
}

pub fn anchor_for(date: NaiveDate) -> (i64, bool) {
    (
        date.day() as i64,
        last_day_of_month(date.year(), date.month()) == Some(date.day()),
    )
}

pub fn next_date(
    current: NaiveDate,
    interval_count: i64,
    interval_unit: RecurrenceIntervalUnit,
    anchor_day: i64,
    anchor_is_month_end: bool,
) -> Result<NaiveDate, AppError> {
    validate_cadence(interval_count, anchor_day)?;

    match interval_unit {
        RecurrenceIntervalUnit::Day => current
            .checked_add_days(Days::new(interval_count as u64))
            .ok_or_else(|| AppError::validation("Recurring date is out of range")),
        RecurrenceIntervalUnit::Week => {
            let day_count = interval_count
                .checked_mul(7)
                .ok_or_else(|| AppError::validation("Recurring interval is too large"))?;
            current
                .checked_add_days(Days::new(day_count as u64))
                .ok_or_else(|| AppError::validation("Recurring date is out of range"))
        }
        RecurrenceIntervalUnit::Month => date_after_months(
            current,
            interval_count,
            anchor_day as u32,
            anchor_is_month_end,
        ),
        RecurrenceIntervalUnit::Year => {
            let months = interval_count
                .checked_mul(12)
                .ok_or_else(|| AppError::validation("Recurring interval is too large"))?;
            date_after_months(current, months, anchor_day as u32, anchor_is_month_end)
        }
    }
}

pub fn preview_dates(
    first_date: NaiveDate,
    interval_count: i64,
    interval_unit: RecurrenceIntervalUnit,
    anchor_day: i64,
    anchor_is_month_end: bool,
    count: usize,
) -> Result<Vec<NaiveDate>, AppError> {
    let mut dates = Vec::with_capacity(count);
    let mut date = first_date;
    for index in 0..count {
        dates.push(date);
        if index + 1 == count {
            break;
        }
        date = next_date(
            date,
            interval_count,
            interval_unit,
            anchor_day,
            anchor_is_month_end,
        )?;
    }
    Ok(dates)
}

fn validate_cadence(interval_count: i64, anchor_day: i64) -> Result<(), AppError> {
    if interval_count <= 0 {
        return Err(AppError::validation(
            "Recurring interval must be greater than zero",
        ));
    }
    if !(1..=31).contains(&anchor_day) {
        return Err(AppError::validation(
            "Recurring anchor day must be between 1 and 31",
        ));
    }
    Ok(())
}

fn date_after_months(
    current: NaiveDate,
    months_to_add: i64,
    anchor_day: u32,
    anchor_is_month_end: bool,
) -> Result<NaiveDate, AppError> {
    let current_month_index = i64::from(current.year())
        .checked_mul(12)
        .and_then(|value| value.checked_add(i64::from(current.month0())))
        .ok_or_else(|| AppError::validation("Recurring date is out of range"))?;
    let target_month_index = current_month_index
        .checked_add(months_to_add)
        .ok_or_else(|| AppError::validation("Recurring date is out of range"))?;
    let target_year = i32::try_from(target_month_index.div_euclid(12))
        .map_err(|_| AppError::validation("Recurring date is out of range"))?;
    let target_month = u32::try_from(target_month_index.rem_euclid(12) + 1)
        .map_err(|_| AppError::validation("Recurring date is out of range"))?;
    let last_day = last_day_of_month(target_year, target_month)
        .ok_or_else(|| AppError::validation("Recurring date is out of range"))?;
    let target_day = if anchor_is_month_end {
        last_day
    } else {
        anchor_day.min(last_day)
    };

    NaiveDate::from_ymd_opt(target_year, target_month, target_day)
        .ok_or_else(|| AppError::validation("Recurring date is out of range"))
}

fn last_day_of_month(year: i32, month: u32) -> Option<u32> {
    // Returns None when the year is beyond chrono's supported range.
    (28..=31)
        .rev()
        .find(|&day| NaiveDate::from_ymd_opt(year, month, day).is_some())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::connection::open_test_connection;
    use crate::domain::accounts::{close_account, create_account, reopen_account};
    use crate::domain::ledgers::create_ledger;
    use crate::types::dto::{CreateAccountInput, CreateLedgerInput};

    fn date(value: &str) -> NaiveDate {
        parse_date(value).unwrap()
    }

    fn setup() -> (Connection, String, String, String) {
        let mut conn = open_test_connection();
        let ledger = create_ledger(
            &mut conn,
            CreateLedgerInput {
                name: "Recurring Test".into(),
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
                opening_balance_minor: None,
            },
        )
        .unwrap();
        let category = categories::find_system_category(
            &conn,
            &ledger.id,
            crate::types::system_category::SystemCategory::Inflow,
        )
        .unwrap();
        (conn, ledger.id, account.id, category.id)
    }

    fn regular_input(
        account_id: &str,
        category_id: &str,
        start_date: &str,
    ) -> CreateRecurringRuleInput {
        CreateRecurringRuleInput {
            end_date: None,
            rule_kind: "regular".into(),
            source_account_id: account_id.into(),
            destination_account_id: None,
            category_id: Some(category_id.into()),
            payee: "Salary".into(),
            memo: Some("Monthly payroll".into()),
            amount_minor: 500_000,
            start_date: start_date.into(),
            interval_count: 1,
            interval_unit: "month".into(),
            existing_transaction_id: None,
        }
    }

    fn create_typed_account(
        conn: &mut Connection,
        ledger_id: &str,
        name: &str,
        account_type: &str,
    ) -> String {
        let transfer_category_id = match account_type {
            "loan" | "tracking" => {
                let group = crate::domain::categories::create_category_group(
                    conn,
                    ledger_id,
                    &format!("{name} Transfers"),
                )
                .unwrap();
                Some(
                    crate::domain::categories::create_category(
                        conn,
                        ledger_id,
                        &group.id,
                        &format!("{name} Transfer"),
                    )
                    .unwrap()
                    .id,
                )
            }
            _ => None,
        };
        create_account(
            conn,
            ledger_id,
            CreateAccountInput {
                name: name.into(),
                account_type: account_type.into(),
                transfer_category_id,
                opening_balance_minor: None,
            },
        )
        .unwrap()
        .id
    }

    #[test]
    fn month_end_anchor_returns_to_month_end_after_february() {
        let january = date("2025-01-31");
        let (anchor_day, month_end) = anchor_for(january);
        let february = next_date(
            january,
            1,
            RecurrenceIntervalUnit::Month,
            anchor_day,
            month_end,
        )
        .unwrap();
        let march = next_date(
            february,
            1,
            RecurrenceIntervalUnit::Month,
            anchor_day,
            month_end,
        )
        .unwrap();

        assert_eq!(february, date("2025-02-28"));
        assert_eq!(march, date("2025-03-31"));
    }

    #[test]
    fn non_month_end_anchor_restores_original_day_after_clamping() {
        let january = date("2025-01-30");
        let (anchor_day, month_end) = anchor_for(january);
        let february = next_date(
            january,
            1,
            RecurrenceIntervalUnit::Month,
            anchor_day,
            month_end,
        )
        .unwrap();
        let march = next_date(
            february,
            1,
            RecurrenceIntervalUnit::Month,
            anchor_day,
            month_end,
        )
        .unwrap();

        assert_eq!(february, date("2025-02-28"));
        assert_eq!(march, date("2025-03-30"));
    }

    #[test]
    fn leap_day_yearly_returns_to_february_29() {
        let leap_day = date("2024-02-29");
        let (anchor_day, month_end) = anchor_for(leap_day);
        let next_year = next_date(
            leap_day,
            1,
            RecurrenceIntervalUnit::Year,
            anchor_day,
            month_end,
        )
        .unwrap();
        let next_leap_year = next_date(
            next_date(
                next_date(
                    next_year,
                    1,
                    RecurrenceIntervalUnit::Year,
                    anchor_day,
                    month_end,
                )
                .unwrap(),
                1,
                RecurrenceIntervalUnit::Year,
                anchor_day,
                month_end,
            )
            .unwrap(),
            1,
            RecurrenceIntervalUnit::Year,
            anchor_day,
            month_end,
        )
        .unwrap();

        assert_eq!(next_year, date("2025-02-28"));
        assert_eq!(next_leap_year, date("2028-02-29"));
    }

    #[test]
    fn preview_rejects_intervals_above_the_cap() {
        let input = |interval_count| RecurrencePreviewInput {
            end_date: None,
            start_date: "2026-09-27".into(),
            interval_count,
            interval_unit: "year".into(),
            count: Some(3),
        };
        assert!(preview(input(MAX_INTERVAL_COUNT)).is_ok());
        assert!(preview(input(MAX_INTERVAL_COUNT + 1)).is_err());
    }

    #[test]
    fn out_of_range_month_math_returns_validation_errors_instead_of_panicking() {
        for (interval_count, interval_unit) in [
            (12_222_222, RecurrenceIntervalUnit::Month),
            (1_222_222, RecurrenceIntervalUnit::Year),
        ] {
            let result = preview_dates(
                date("2026-09-27"),
                interval_count,
                interval_unit,
                27,
                false,
                3,
            );
            assert!(result.is_err(), "{interval_count} should be rejected");
        }
    }

    #[test]
    fn daily_and_weekly_intervals_advance_exactly() {
        assert_eq!(
            next_date(date("2026-06-06"), 2, RecurrenceIntervalUnit::Day, 6, false,).unwrap(),
            date("2026-06-08")
        );
        assert_eq!(
            next_date(
                date("2026-06-06"),
                2,
                RecurrenceIntervalUnit::Week,
                6,
                false,
            )
            .unwrap(),
            date("2026-06-20")
        );
    }

    #[test]
    fn preview_includes_first_date() {
        let dates = preview_dates(
            date("2026-06-10"),
            1,
            RecurrenceIntervalUnit::Month,
            10,
            false,
            3,
        )
        .unwrap();

        assert_eq!(
            dates,
            vec![date("2026-06-10"), date("2026-07-10"), date("2026-08-10")]
        );
    }

    #[test]
    fn future_rule_projects_without_creating_a_transaction() {
        let (mut conn, ledger_id, account_id, category_id) = setup();
        let result = create_rule(
            &mut conn,
            &ledger_id,
            regular_input(&account_id, &category_id, "2026-07-10"),
            date("2026-06-06"),
        )
        .unwrap();

        assert_eq!(result.materialization.generated_occurrence_count, 0);
        assert_eq!(result.recurring_transaction.next_date, "2026-07-10");
        assert_eq!(list_projected(&conn, &ledger_id, None).unwrap().len(), 1);
    }

    #[test]
    fn due_rule_creates_every_due_occurrence_and_advances() {
        let (mut conn, ledger_id, account_id, category_id) = setup();
        let result = create_rule(
            &mut conn,
            &ledger_id,
            regular_input(&account_id, &category_id, "2026-01-10"),
            date("2026-03-20"),
        )
        .unwrap();

        assert_eq!(result.materialization.generated_occurrence_count, 3);
        assert_eq!(result.materialization.created_transaction_count, 3);
        assert_eq!(result.recurring_transaction.next_date, "2026-04-10");
        let count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM transactions WHERE recurring_occurrence_id IS NOT NULL",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(count, 3);
    }

    #[test]
    fn recurring_transfer_creates_one_linked_pair_per_occurrence() {
        let (mut conn, ledger_id, source_id, _) = setup();
        let destination = create_account(
            &mut conn,
            &ledger_id,
            CreateAccountInput {
                name: "Savings".into(),
                account_type: "cash".into(),
                transfer_category_id: None,
                opening_balance_minor: None,
            },
        )
        .unwrap();
        let result = create_rule(
            &mut conn,
            &ledger_id,
            CreateRecurringRuleInput {
                end_date: None,
                rule_kind: "transfer".into(),
                source_account_id: source_id,
                destination_account_id: Some(destination.id),
                category_id: None,
                payee: String::new(),
                memo: Some("Monthly savings".into()),
                amount_minor: 25_000,
                start_date: "2026-06-10".into(),
                interval_count: 1,
                interval_unit: "month".into(),
                existing_transaction_id: None,
            },
            date("2026-06-10"),
        )
        .unwrap();

        assert_eq!(result.materialization.generated_occurrence_count, 1);
        assert_eq!(result.materialization.created_transaction_count, 2);
        let occurrence_id: String = conn
            .query_row(
                "SELECT id FROM recurring_occurrences WHERE recurring_transaction_id = ?1",
                [&result.recurring_transaction.id],
                |row| row.get(0),
            )
            .unwrap();
        let linked = transaction_repo::list_by_recurring_occurrence(&conn, &occurrence_id).unwrap();
        assert_eq!(linked.len(), 2);
        assert_eq!(linked[0].transfer_pair_id, linked[1].transfer_pair_id);
    }

    #[test]
    fn recurring_transfer_reuses_loan_payment_budget_rules() {
        let (mut conn, ledger_id, source_id, _) = setup();
        let group =
            crate::domain::categories::create_category_group(&conn, &ledger_id, "Loan Payments")
                .unwrap();
        let payment_category = crate::domain::categories::create_category(
            &conn,
            &ledger_id,
            &group.id,
            "Mortgage Payment",
        )
        .unwrap();
        let loan = create_account(
            &mut conn,
            &ledger_id,
            CreateAccountInput {
                name: "Mortgage".into(),
                account_type: "loan".into(),
                transfer_category_id: Some(payment_category.id.clone()),
                opening_balance_minor: None,
            },
        )
        .unwrap();

        let result = create_rule(
            &mut conn,
            &ledger_id,
            CreateRecurringRuleInput {
                end_date: None,
                rule_kind: "transfer".into(),
                source_account_id: source_id,
                destination_account_id: Some(loan.id.clone()),
                category_id: None,
                payee: String::new(),
                memo: Some("Mortgage payment".into()),
                amount_minor: 150_000,
                start_date: "2026-06-10".into(),
                interval_count: 1,
                interval_unit: "month".into(),
                existing_transaction_id: None,
            },
            date("2026-06-10"),
        )
        .unwrap();

        let occurrence_id: String = conn
            .query_row(
                "SELECT id FROM recurring_occurrences WHERE recurring_transaction_id = ?1",
                [&result.recurring_transaction.id],
                |row| row.get(0),
            )
            .unwrap();
        let linked = transaction_repo::list_by_recurring_occurrence(&conn, &occurrence_id).unwrap();
        let outflow = linked
            .iter()
            .find(|transaction| transaction.amount_minor < 0)
            .unwrap();
        let inflow = linked
            .iter()
            .find(|transaction| transaction.amount_minor > 0)
            .unwrap();

        assert_eq!(outflow.transfer_type.as_deref(), Some("loan_payment"));
        assert_eq!(inflow.transfer_type.as_deref(), Some("loan_payment"));
        assert_eq!(
            outflow.category_id.as_deref(),
            Some(payment_category.id.as_str())
        );
        assert!(outflow.budget_impact);
        assert!(!inflow.budget_impact);
    }

    #[test]
    fn recurring_transfers_reuse_every_account_type_combination() {
        let (mut conn, ledger_id, cash_a, _) = setup();
        let cash_b = create_typed_account(&mut conn, &ledger_id, "Cash B", "cash");
        let credit_a = create_typed_account(&mut conn, &ledger_id, "Credit A", "credit");
        let credit_b = create_typed_account(&mut conn, &ledger_id, "Credit B", "credit");
        let loan_a = create_typed_account(&mut conn, &ledger_id, "Loan A", "loan");
        let loan_b = create_typed_account(&mut conn, &ledger_id, "Loan B", "loan");
        let tracking_a = create_typed_account(&mut conn, &ledger_id, "Tracking A", "tracking");
        let tracking_b = create_typed_account(&mut conn, &ledger_id, "Tracking B", "tracking");

        let cases = [
            (
                "cash to cash",
                &cash_a,
                &cash_b,
                "regular_transfer",
                false,
                false,
            ),
            (
                "cash to credit",
                &cash_a,
                &credit_a,
                "regular_transfer",
                false,
                false,
            ),
            (
                "credit to cash",
                &credit_a,
                &cash_a,
                "regular_transfer",
                false,
                false,
            ),
            (
                "credit to credit",
                &credit_a,
                &credit_b,
                "regular_transfer",
                false,
                false,
            ),
            (
                "cash to loan",
                &cash_a,
                &loan_a,
                "loan_payment",
                true,
                false,
            ),
            (
                "credit to loan",
                &credit_a,
                &loan_a,
                "loan_payment",
                true,
                false,
            ),
            ("loan to cash", &loan_a, &cash_a, "loan_draw", false, true),
            (
                "loan to credit",
                &loan_a,
                &credit_a,
                "loan_draw",
                false,
                true,
            ),
            ("loan to loan", &loan_a, &loan_b, "loan_to_loan", true, true),
            (
                "cash to tracking",
                &cash_a,
                &tracking_a,
                "tracking_deposit",
                true,
                false,
            ),
            (
                "credit to tracking",
                &credit_a,
                &tracking_a,
                "tracking_deposit",
                true,
                false,
            ),
            (
                "tracking to cash",
                &tracking_a,
                &cash_a,
                "tracking_withdrawal",
                true,
                false,
            ),
            (
                "tracking to credit",
                &tracking_a,
                &credit_a,
                "tracking_withdrawal",
                true,
                false,
            ),
            (
                "tracking to loan",
                &tracking_a,
                &loan_a,
                "loan_payment",
                true,
                false,
            ),
            (
                "loan to tracking",
                &loan_a,
                &tracking_a,
                "loan_draw",
                false,
                true,
            ),
            (
                "tracking to tracking",
                &tracking_a,
                &tracking_b,
                "tracking_to_tracking",
                true,
                true,
            ),
        ];

        for (
            index,
            (label, source_id, destination_id, transfer_type, outflow_budget, inflow_budget),
        ) in cases.into_iter().enumerate()
        {
            let start_date = format!("2026-06-{:02}", index + 1);
            let result = create_rule(
                &mut conn,
                &ledger_id,
                CreateRecurringRuleInput {
                    end_date: None,
                    rule_kind: "transfer".into(),
                    source_account_id: source_id.clone(),
                    destination_account_id: Some(destination_id.clone()),
                    category_id: None,
                    payee: String::new(),
                    memo: Some(label.into()),
                    amount_minor: 10_000 + index as i64,
                    start_date: start_date.clone(),
                    interval_count: 1,
                    interval_unit: "month".into(),
                    existing_transaction_id: None,
                },
                date(&start_date),
            )
            .unwrap();

            let occurrence_id: String = conn
                .query_row(
                    "SELECT id FROM recurring_occurrences
                     WHERE recurring_transaction_id = ?1",
                    [&result.recurring_transaction.id],
                    |row| row.get(0),
                )
                .unwrap();
            let linked =
                transaction_repo::list_by_recurring_occurrence(&conn, &occurrence_id).unwrap();
            let outflow = linked
                .iter()
                .find(|transaction| transaction.amount_minor < 0)
                .unwrap();
            let inflow = linked
                .iter()
                .find(|transaction| transaction.amount_minor > 0)
                .unwrap();

            assert_eq!(linked.len(), 2, "{label}");
            assert_eq!(outflow.transfer_pair_id, inflow.transfer_pair_id, "{label}");
            assert_eq!(
                outflow.transfer_type.as_deref(),
                Some(transfer_type),
                "{label}"
            );
            assert_eq!(
                inflow.transfer_type.as_deref(),
                Some(transfer_type),
                "{label}"
            );
            assert_eq!(outflow.budget_impact, outflow_budget, "{label}");
            assert_eq!(inflow.budget_impact, inflow_budget, "{label}");
        }
    }

    #[test]
    fn existing_transaction_becomes_first_occurrence_without_backfill() {
        let (mut conn, ledger_id, account_id, category_id) = setup();
        let existing = transactions::create_transaction(
            &mut conn,
            &ledger_id,
            CreateTransactionInput {
                account_id: account_id.clone(),
                category_id: Some(category_id.clone()),
                payee: "Salary".into(),
                memo: None,
                amount_minor: 500_000,
                date: "2025-01-10".into(),
            },
        )
        .unwrap();
        let mut input = regular_input(&account_id, &category_id, "2025-01-10");
        input.payee = "Updated salary".into();
        input.memo = Some("Monthly payroll".into());
        input.amount_minor = 525_000;
        input.existing_transaction_id = Some(existing.id.clone());
        let result = create_rule(&mut conn, &ledger_id, input, date("2026-06-06")).unwrap();

        assert_eq!(result.materialization.generated_occurrence_count, 0);
        assert_eq!(result.recurring_transaction.next_date, "2026-06-10");
        let linked = transaction_repo::get(&conn, &existing.id).unwrap();
        assert!(linked.recurring_occurrence_id.is_some());
        assert_eq!(linked.payee, "Updated salary");
        assert_eq!(linked.memo.as_deref(), Some("Monthly payroll"));
        assert_eq!(linked.amount_minor, 525_000);
        let occurrence_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM recurring_occurrences", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(occurrence_count, 1);
    }

    #[test]
    fn existing_transfer_pair_becomes_one_occurrence_without_duplication() {
        let (mut conn, ledger_id, source_id, _) = setup();
        let destination = create_account(
            &mut conn,
            &ledger_id,
            CreateAccountInput {
                name: "Savings".into(),
                account_type: "cash".into(),
                transfer_category_id: None,
                opening_balance_minor: None,
            },
        )
        .unwrap();
        let transfer = transfers::create_transfer(
            &mut conn,
            &ledger_id,
            CreateTransferInput {
                from_account_id: source_id,
                to_account_id: destination.id,
                amount_minor: 20_000,
                date: "2026-05-10".into(),
                memo: Some("Savings".into()),
            },
        )
        .unwrap();
        let result = create_rule(
            &mut conn,
            &ledger_id,
            CreateRecurringRuleInput {
                end_date: None,
                rule_kind: "transfer".into(),
                source_account_id: transfer.outflow_transaction.account_id.clone(),
                destination_account_id: Some(transfer.inflow_transaction.account_id.clone()),
                category_id: None,
                payee: String::new(),
                memo: Some("Savings".into()),
                amount_minor: 20_000,
                start_date: "2026-05-10".into(),
                interval_count: 1,
                interval_unit: "month".into(),
                existing_transaction_id: Some(transfer.inflow_transaction.id.clone()),
            },
            date("2026-06-06"),
        )
        .unwrap();

        assert_eq!(result.materialization.generated_occurrence_count, 0);
        assert_eq!(result.recurring_transaction.next_date, "2026-06-10");
        let outflow = transaction_repo::get(&conn, &transfer.outflow_transaction.id).unwrap();
        let inflow = transaction_repo::get(&conn, &transfer.inflow_transaction.id).unwrap();
        assert_eq!(
            outflow.recurring_occurrence_id,
            inflow.recurring_occurrence_id
        );
        assert!(outflow.recurring_occurrence_id.is_some());
        assert_eq!(outflow.amount_minor, -20_000);
        assert_eq!(inflow.amount_minor, 20_000);
        assert_eq!(outflow.memo.as_deref(), Some("Savings"));
    }

    #[test]
    fn schedule_edits_change_future_only_and_reject_stale_revisions() {
        let (mut conn, ledger_id, account_id, category_id) = setup();
        let saved = create_rule(
            &mut conn,
            &ledger_id,
            regular_input(&account_id, &category_id, "2026-06-10"),
            date("2026-06-10"),
        )
        .unwrap();
        let generated_id: String = conn
            .query_row(
                "SELECT id FROM transactions WHERE recurring_occurrence_id IS NOT NULL",
                [],
                |row| row.get(0),
            )
            .unwrap();
        let updated = update_rule(
            &mut conn,
            &ledger_id,
            &saved.recurring_transaction.id,
            UpdateRecurringRuleInput {
                end_date: None,
                source_account_id: account_id,
                destination_account_id: None,
                category_id: Some(category_id),
                payee: "New salary".into(),
                memo: None,
                amount_minor: 600_000,
                start_date: "2026-07-15".into(),
                interval_count: 1,
                interval_unit: "month".into(),
                expected_revision: saved.recurring_transaction.revision,
            },
            date("2026-06-10"),
        )
        .unwrap();
        assert_eq!(updated.recurring_transaction.next_date, "2026-07-15");
        assert_eq!(
            transaction_repo::get(&conn, &generated_id)
                .unwrap()
                .amount_minor,
            500_000
        );

        let stale = update_rule(
            &mut conn,
            &ledger_id,
            &saved.recurring_transaction.id,
            UpdateRecurringRuleInput {
                end_date: None,
                source_account_id: updated.recurring_transaction.source_account_id.clone(),
                destination_account_id: None,
                category_id: updated.recurring_transaction.category_id.clone(),
                payee: "Stale".into(),
                memo: None,
                amount_minor: 1,
                start_date: "2026-08-15".into(),
                interval_count: 1,
                interval_unit: "month".into(),
                expected_revision: saved.recurring_transaction.revision,
            },
            date("2026-06-10"),
        );
        assert!(matches!(stale, Err(AppError::Conflict(_))));
    }

    #[test]
    fn sweep_skips_closed_accounts_without_advancing() {
        let (mut conn, ledger_id, account_id, category_id) = setup();
        let result = create_rule(
            &mut conn,
            &ledger_id,
            regular_input(&account_id, &category_id, "2026-07-10"),
            date("2026-06-06"),
        )
        .unwrap();
        close_account(&conn, &account_id).unwrap();

        let sweep = materialize_due(&mut conn, &ledger_id, date("2026-07-10")).unwrap();
        assert_eq!(sweep.generated_occurrence_count, 0);
        assert_eq!(sweep.blocked_rules.len(), 1);
        assert_eq!(
            recurring_transactions::get(&conn, &result.recurring_transaction.id)
                .unwrap()
                .next_date,
            "2026-07-10"
        );

        reopen_account(&conn, &account_id).unwrap();
        let resumed = materialize_due(&mut conn, &ledger_id, date("2026-07-10")).unwrap();
        assert_eq!(resumed.generated_occurrence_count, 1);
        assert_eq!(
            recurring_transactions::get(&conn, &result.recurring_transaction.id)
                .unwrap()
                .next_date,
            "2026-08-10"
        );
    }

    #[test]
    fn reopening_an_account_catches_up_every_missed_occurrence() {
        let (mut conn, ledger_id, account_id, category_id) = setup();
        let saved = create_rule(
            &mut conn,
            &ledger_id,
            regular_input(&account_id, &category_id, "2026-01-10"),
            date("2026-01-01"),
        )
        .unwrap();
        close_account(&conn, &account_id).unwrap();

        let blocked = materialize_due(&mut conn, &ledger_id, date("2026-04-20")).unwrap();
        assert_eq!(blocked.generated_occurrence_count, 0);
        assert_eq!(blocked.blocked_rules.len(), 1);
        assert_eq!(
            recurring_transactions::get(&conn, &saved.recurring_transaction.id)
                .unwrap()
                .next_date,
            "2026-01-10"
        );

        reopen_account(&conn, &account_id).unwrap();
        let resumed = materialize_due(&mut conn, &ledger_id, date("2026-04-20")).unwrap();
        assert_eq!(resumed.generated_occurrence_count, 4);
        assert_eq!(resumed.created_transaction_count, 4);
        assert_eq!(
            recurring_transactions::get(&conn, &saved.recurring_transaction.id)
                .unwrap()
                .next_date,
            "2026-05-10"
        );

        let dates = conn
            .prepare(
                "SELECT scheduled_date FROM recurring_occurrences
                 WHERE recurring_transaction_id = ?1
                 ORDER BY scheduled_date",
            )
            .unwrap()
            .query_map([&saved.recurring_transaction.id], |row| {
                row.get::<_, String>(0)
            })
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap();
        assert_eq!(
            dates,
            ["2026-01-10", "2026-02-10", "2026-03-10", "2026-04-10"]
        );
    }

    #[test]
    fn failed_materialization_rolls_back_occurrence_transaction_and_date_advance() {
        let (mut conn, ledger_id, account_id, category_id) = setup();
        let saved = create_rule(
            &mut conn,
            &ledger_id,
            regular_input(&account_id, &category_id, "2026-07-10"),
            date("2026-06-06"),
        )
        .unwrap();
        conn.execute_batch(
            "CREATE TRIGGER fail_recurring_balance_recalculation
             BEFORE UPDATE OF running_balance_minor ON transactions
             WHEN NEW.recurring_occurrence_id IS NOT NULL
             BEGIN
               SELECT RAISE(ABORT, 'forced recurring recalculation failure');
             END;",
        )
        .unwrap();

        let failed = materialize_due(&mut conn, &ledger_id, date("2026-07-10")).unwrap();
        assert_eq!(failed.generated_occurrence_count, 0);
        assert_eq!(failed.created_transaction_count, 0);
        assert_eq!(failed.failed_rules.len(), 1);
        assert_eq!(failed.failed_rules[0].code, "storage_error");
        assert_eq!(
            recurring_transactions::get(&conn, &saved.recurring_transaction.id)
                .unwrap()
                .next_date,
            "2026-07-10"
        );
        let occurrence_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM recurring_occurrences
                 WHERE recurring_transaction_id = ?1",
                [&saved.recurring_transaction.id],
                |row| row.get(0),
            )
            .unwrap();
        let generated_transaction_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM transactions
                 WHERE recurring_occurrence_id IS NOT NULL",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(occurrence_count, 0);
        assert_eq!(generated_transaction_count, 0);

        conn.execute_batch("DROP TRIGGER fail_recurring_balance_recalculation")
            .unwrap();
        let retried = materialize_due(&mut conn, &ledger_id, date("2026-07-10")).unwrap();
        assert_eq!(retried.generated_occurrence_count, 1);
        assert_eq!(retried.created_transaction_count, 1);
        assert!(retried.failed_rules.is_empty());
    }

    #[test]
    fn sweep_caps_generated_occurrences_and_is_idempotent() {
        let (mut conn, ledger_id, account_id, category_id) = setup();
        let mut input = regular_input(&account_id, &category_id, "2026-01-02");
        input.interval_unit = "day".into();
        create_rule(&mut conn, &ledger_id, input, date("2026-01-01")).unwrap();

        let first = materialize_due(&mut conn, &ledger_id, date("2026-06-01")).unwrap();
        assert_eq!(first.generated_occurrence_count, 100);
        assert!(first.has_more_due);
        let second = materialize_due(&mut conn, &ledger_id, date("2026-06-01")).unwrap();
        assert_eq!(second.generated_occurrence_count, 51);
        assert!(!second.has_more_due);
        let third = materialize_due(&mut conn, &ledger_id, date("2026-06-01")).unwrap();
        assert_eq!(third.generated_occurrence_count, 0);
    }

    #[test]
    fn enter_next_posts_one_future_occurrence() {
        let (mut conn, ledger_id, account_id, category_id) = setup();
        let saved = create_rule(
            &mut conn,
            &ledger_id,
            regular_input(&account_id, &category_id, "2026-07-10"),
            date("2026-06-06"),
        )
        .unwrap();
        let entered =
            enter_next_occurrence(&mut conn, &ledger_id, &saved.recurring_transaction.id).unwrap();

        assert_eq!(entered.generated_occurrence_count, 1);
        assert_eq!(entered.created_transaction_count, 1);
        assert_eq!(
            recurring_transactions::get(&conn, &saved.recurring_transaction.id)
                .unwrap()
                .next_date,
            "2026-08-10"
        );
    }

    fn generated_dates(conn: &Connection) -> Vec<String> {
        let mut stmt = conn
            .prepare(
                "SELECT date FROM transactions WHERE recurring_occurrence_id IS NOT NULL ORDER BY date",
            )
            .unwrap();
        stmt.query_map([], |row| row.get(0))
            .unwrap()
            .collect::<Result<Vec<String>, _>>()
            .unwrap()
    }

    fn ending_input(
        account_id: &str,
        category_id: &str,
        start_date: &str,
        end_date: &str,
    ) -> CreateRecurringRuleInput {
        CreateRecurringRuleInput {
            end_date: Some(end_date.into()),
            ..regular_input(account_id, category_id, start_date)
        }
    }

    #[test]
    fn generation_stops_on_the_inclusive_end_date() {
        let (mut conn, ledger_id, account_id, category_id) = setup();
        let saved = create_rule(
            &mut conn,
            &ledger_id,
            ending_input(&account_id, &category_id, "2026-02-05", "2026-04-05"),
            date("2026-09-30"),
        )
        .unwrap();

        // The occurrence on the end date still happens; nothing after it.
        assert_eq!(
            generated_dates(&conn),
            ["2026-02-05", "2026-03-05", "2026-04-05"]
        );
        assert_eq!(saved.materialization.generated_occurrence_count, 3);
        assert!(!saved.materialization.has_more_due);
        assert_eq!(
            saved.recurring_transaction.end_date.as_deref(),
            Some("2026-04-05")
        );
        assert!(has_ended(&saved.recurring_transaction).unwrap());

        // Later sweeps and the list of due rules leave an ended rule alone.
        let swept = materialize_due(&mut conn, &ledger_id, date("2027-06-01")).unwrap();
        assert_eq!(swept.generated_occurrence_count, 0);
        assert_eq!(generated_dates(&conn).len(), 3);
        let entered = enter_next_occurrence(&mut conn, &ledger_id, &saved.recurring_transaction.id);
        assert!(matches!(entered, Err(AppError::Validation { .. })));
    }

    #[test]
    fn end_date_between_occurrences_ends_on_the_earlier_one() {
        let (mut conn, ledger_id, account_id, category_id) = setup();
        create_rule(
            &mut conn,
            &ledger_id,
            ending_input(&account_id, &category_id, "2026-01-05", "2026-02-20"),
            date("2026-12-31"),
        )
        .unwrap();
        assert_eq!(generated_dates(&conn), ["2026-01-05", "2026-02-05"]);
    }

    #[test]
    fn end_date_before_the_first_date_is_rejected() {
        let (mut conn, ledger_id, account_id, category_id) = setup();
        let result = create_rule(
            &mut conn,
            &ledger_id,
            ending_input(&account_id, &category_id, "2026-03-05", "2026-03-04"),
            date("2026-01-01"),
        );
        assert!(matches!(result, Err(AppError::Validation { .. })));
        let blank = create_rule(
            &mut conn,
            &ledger_id,
            CreateRecurringRuleInput {
                end_date: Some("  ".into()),
                ..regular_input(&account_id, &category_id, "2026-03-05")
            },
            date("2026-01-01"),
        )
        .unwrap();
        assert_eq!(blank.recurring_transaction.end_date, None);
    }

    #[test]
    fn preview_omits_dates_after_the_end_date() {
        let dates = preview(RecurrencePreviewInput {
            start_date: "2026-11-05".into(),
            interval_count: 1,
            interval_unit: "month".into(),
            count: Some(5),
            end_date: Some("2027-01-05".into()),
        })
        .unwrap()
        .dates;
        assert_eq!(dates, ["2026-11-05", "2026-12-05", "2027-01-05"]);
    }

    #[test]
    fn editing_a_rule_sets_and_clears_its_end_date() {
        let (mut conn, ledger_id, account_id, category_id) = setup();
        let saved = create_rule(
            &mut conn,
            &ledger_id,
            regular_input(&account_id, &category_id, "2026-07-10"),
            date("2026-06-01"),
        )
        .unwrap();
        let edit = |end_date: Option<&str>, revision: i64| UpdateRecurringRuleInput {
            end_date: end_date.map(str::to_string),
            source_account_id: account_id.clone(),
            destination_account_id: None,
            category_id: Some(category_id.clone()),
            payee: "Salary".into(),
            memo: None,
            amount_minor: 500_000,
            start_date: "2026-07-10".into(),
            interval_count: 1,
            interval_unit: "month".into(),
            expected_revision: revision,
        };
        let id = saved.recurring_transaction.id.clone();
        let ended = update_rule(
            &mut conn,
            &ledger_id,
            &id,
            edit(Some("2026-08-10"), saved.recurring_transaction.revision),
            date("2026-06-01"),
        )
        .unwrap()
        .recurring_transaction;
        assert_eq!(ended.end_date.as_deref(), Some("2026-08-10"));

        let too_early = update_rule(
            &mut conn,
            &ledger_id,
            &id,
            edit(Some("2026-07-09"), ended.revision),
            date("2026-06-01"),
        );
        assert!(matches!(too_early, Err(AppError::Validation { .. })));

        let cleared = update_rule(
            &mut conn,
            &ledger_id,
            &id,
            edit(None, ended.revision),
            date("2026-06-01"),
        )
        .unwrap()
        .recurring_transaction;
        assert_eq!(cleared.end_date, None);
    }

    #[test]
    fn shortening_an_existing_rule_keeps_entered_rows_and_drops_upcoming() {
        let (mut conn, ledger_id, account_id, category_id) = setup();
        // Personal-loan shape: monthly from Feb, already entered through Jun.
        let saved = create_rule(
            &mut conn,
            &ledger_id,
            regular_input(&account_id, &category_id, "2026-02-05"),
            date("2026-06-30"),
        )
        .unwrap();
        let id = saved.recurring_transaction.id;
        assert_eq!(generated_dates(&conn).len(), 5);

        let preview = set_end_date(&mut conn, &ledger_id, &id, Some("2026-09-05"), true).unwrap();
        assert!(preview.changed);
        assert_eq!(preview.end_date_before, None);
        assert_eq!(
            preview.removed_upcoming.first().map(String::as_str),
            Some("2026-10-05")
        );
        assert_eq!(preview.removed_upcoming.len(), END_DATE_CHANGE_LIST_LIMIT);
        assert!(preview.removed_more);
        assert!(preview.added_upcoming.is_empty());
        assert!(!preview.ended_after);
        // A dry run writes nothing.
        assert_eq!(
            recurring_transactions::get(&conn, &id).unwrap().end_date,
            None
        );

        let committed =
            set_end_date(&mut conn, &ledger_id, &id, Some("2026-09-05"), false).unwrap();
        assert_eq!(committed.rule.end_date.as_deref(), Some("2026-09-05"));

        // Shortening further reports exactly the dates in between.
        let shorter = set_end_date(&mut conn, &ledger_id, &id, Some("2026-07-31"), true).unwrap();
        assert_eq!(shorter.removed_upcoming, ["2026-08-05", "2026-09-05"]);
        assert!(!shorter.removed_more);

        // Ending before the next date ends the rule; entered rows stay.
        let ended = set_end_date(&mut conn, &ledger_id, &id, Some("2026-03-01"), false).unwrap();
        assert!(ended.ended_after);
        materialize_due(&mut conn, &ledger_id, date("2026-12-31")).unwrap();
        assert_eq!(
            generated_dates(&conn),
            [
                "2026-02-05",
                "2026-03-05",
                "2026-04-05",
                "2026-05-05",
                "2026-06-05"
            ]
        );

        // Clearing brings the upcoming dates back and generation resumes.
        let cleared = set_end_date(&mut conn, &ledger_id, &id, None, false).unwrap();
        assert_eq!(cleared.end_date_after, None);
        assert_eq!(
            cleared.added_upcoming.first().map(String::as_str),
            Some("2026-07-05")
        );
        assert!(cleared.added_more);
        materialize_due(&mut conn, &ledger_id, date("2026-07-05")).unwrap();
        assert_eq!(generated_dates(&conn).len(), 6);

        // Setting the same value again is a no-op.
        let again = set_end_date(&mut conn, &ledger_id, &id, None, false).unwrap();
        assert!(!again.changed);
    }

    #[test]
    fn stopped_rules_cannot_take_an_end_date() {
        let (mut conn, ledger_id, account_id, category_id) = setup();
        let saved = create_rule(
            &mut conn,
            &ledger_id,
            regular_input(&account_id, &category_id, "2026-07-10"),
            date("2026-06-01"),
        )
        .unwrap()
        .recurring_transaction;
        stop_rule(&conn, &ledger_id, &saved.id, saved.revision).unwrap();
        let result = set_end_date(&mut conn, &ledger_id, &saved.id, Some("2026-12-10"), true);
        assert!(matches!(result, Err(AppError::Conflict(_))));
    }
}
