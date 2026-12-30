use std::collections::HashMap;

use rusqlite::Connection;

use crate::db::repositories::{accounts, categories, transactions as txn_repo};
use crate::domain::timestamps::now_iso;
use crate::domain::transfers as transfer_domain;
use crate::errors::AppError;
use crate::types::dto::{
    BulkDeleteResultDto, BulkUpdateResultDto, CreateTransactionInput, CreateTransferInput,
    ReconciliationResultDto, ReconciliationSummaryDto, TransactionDto, UpdateTransactionInput,
};
use crate::types::enums::AccountType;
use crate::types::ids::new_id;
use crate::types::system_category::SystemCategory;

pub const STARTING_BALANCE_PAYEE: &str = "Starting Balance";

/// Starting Balance rows keep the payee, category, and account they were
/// created with; the account type alone decides their budget semantics.
/// Date, amount, and memo stay editable.
pub(crate) fn is_starting_balance(txn: &TransactionDto) -> bool {
    txn.transfer_pair_id.is_none() && txn.payee == STARTING_BALANCE_PAYEE
}

pub fn create_transaction(
    conn: &mut Connection,
    ledger_id: &str,
    input: CreateTransactionInput,
) -> Result<TransactionDto, AppError> {
    let tx = conn
        .transaction()
        .map_err(|e| AppError::StorageError(e.to_string()))?;
    let txn = insert_regular_transaction(&tx, ledger_id, input, None)?;

    crate::domain::running_balances::recalculate(&tx, &txn.account_id, Some(&txn.date))?;
    recalculate_budget_for_transaction(&tx, ledger_id, &txn)?;

    let transaction_id = txn.id.clone();
    tx.commit()
        .map_err(|e| AppError::StorageError(e.to_string()))?;

    txn_repo::get(conn, &transaction_id)
}

pub(crate) fn insert_regular_transaction(
    conn: &Connection,
    ledger_id: &str,
    input: CreateTransactionInput,
    recurring_occurrence_id: Option<String>,
) -> Result<TransactionDto, AppError> {
    let account = accounts::get(conn, &input.account_id)?;
    if account.ledger_id != ledger_id {
        return Err(AppError::validation(
            "Account does not belong to this ledger",
        ));
    }
    if account.closed_at.is_some() {
        return Err(AppError::validation(
            "Cannot add new transactions to closed account",
        ));
    }

    if let Some(ref cat_id) = input.category_id {
        let cat = categories::get(conn, cat_id)?;
        if cat.ledger_id != ledger_id {
            return Err(AppError::validation(
                "Category does not belong to this ledger",
            ));
        }
    }

    if input.payee.trim().is_empty() {
        return Err(AppError::validation("Payee is required"));
    }
    if input.date.is_empty() {
        return Err(AppError::validation("Date is required"));
    }
    validate_date_format(&input.date)?;

    let budget_impact = regular_budget_impact(conn, &account.id, input.category_id.as_deref())?;

    let now = now_iso();
    let category_has_value = input.category_id.is_some();
    let txn = TransactionDto {
        id: new_id(),
        ledger_id: ledger_id.to_string(),
        account_id: input.account_id,
        category_id: input.category_id,
        category_has_value,
        payee: input.payee.trim().to_string(),
        memo: input.memo,
        amount_minor: input.amount_minor,
        date: input.date,
        transfer_pair_id: None,
        transfer_account_id: None,
        transfer_type: None,
        budget_impact,
        running_balance_minor: 0, // Will be recalculated
        import_id: None,
        recurring_occurrence_id,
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

    txn_repo::insert(conn, &txn)?;
    Ok(txn)
}

pub fn update_transaction(
    conn: &mut Connection,
    ledger_id: &str,
    txn_id: &str,
    input: UpdateTransactionInput,
) -> Result<TransactionDto, AppError> {
    let tx = conn.transaction()?;
    update_transaction_in_tx(&tx, ledger_id, txn_id, input, false)?;
    tx.commit()?;
    txn_repo::get(conn, txn_id)
}

/// Shared mutation path; the caller owns the transaction and commits or rolls
/// back the entire operation. MCP batches also support clearing a category.
pub(crate) fn update_transaction_in_tx(
    conn: &Connection,
    ledger_id: &str,
    txn_id: &str,
    input: UpdateTransactionInput,
    clear_category: bool,
) -> Result<TransactionDto, AppError> {
    let mut txn = txn_repo::get(conn, txn_id)?;
    if txn.ledger_id != ledger_id {
        return Err(AppError::not_found("Transaction not found"));
    }
    if txn_repo::is_loan_interest_generated(conn, txn_id)? {
        return Err(AppError::validation(
            "Automatically generated loan transactions cannot be edited",
        ));
    }
    if is_starting_balance(&txn) {
        let changes_payee = input
            .payee
            .as_deref()
            .is_some_and(|payee| payee.trim() != txn.payee);
        let changes_category = (input.category_id.is_some() && input.category_id != txn.category_id)
            || (clear_category && txn.category_id.is_some());
        let changes_account = input
            .account_id
            .as_ref()
            .is_some_and(|account_id| *account_id != txn.account_id);
        if changes_payee || changes_category || changes_account {
            return Err(AppError::validation(
                "Starting Balance payee, category, and account cannot be changed",
            ));
        }
    }

    // Block account/category changes on transfer transactions — must delete+recreate
    if txn.transfer_pair_id.is_some() && input.account_id.is_some() {
        return Err(AppError::validation(
            "Cannot change account on transfer transactions. Delete and recreate the transfer instead.",
        ));
    }
    if txn.transfer_pair_id.is_some() && (input.category_id.is_some() || clear_category) {
        return Err(AppError::validation(
            "Cannot change category on transfer transactions. Delete and recreate the transfer instead.",
        ));
    }

    let old_account_id = txn.account_id.clone();
    let old_date = txn.date.clone();
    let old_category_id = txn.category_id.clone();
    let old_amount = txn.amount_minor;
    let old_budget_impact = txn.budget_impact;

    // Validate account changes
    if let Some(ref new_account_id) = input.account_id {
        let old_account = accounts::get(conn, &old_account_id)?;
        if old_account.closed_at.is_some() {
            return Err(AppError::validation(
                "Cannot edit transactions on closed account",
            ));
        }
        let new_account = accounts::get(conn, new_account_id)?;
        if new_account.ledger_id != ledger_id {
            return Err(AppError::validation(
                "Account does not belong to this ledger",
            ));
        }
        if new_account.closed_at.is_some() {
            return Err(AppError::validation(
                "Cannot move transactions to closed account",
            ));
        }
        txn.account_id = new_account_id.clone();
    } else {
        let account = accounts::get(conn, &old_account_id)?;
        if account.closed_at.is_some() && txn.transfer_pair_id.is_none() {
            return Err(AppError::validation(
                "Cannot edit transactions on closed account",
            ));
        }
    }

    if let Some(ref cat_id) = input.category_id {
        let cat = categories::get(conn, cat_id)?;
        if cat.ledger_id != ledger_id {
            return Err(AppError::validation(
                "Category does not belong to this ledger",
            ));
        }
        txn.category_id = Some(cat_id.clone());
        txn.category_has_value = true;
    }

    if clear_category {
        txn.category_id = None;
        txn.category_has_value = false;
    }

    if let Some(ref payee) = input.payee {
        if payee.trim().is_empty() {
            return Err(AppError::validation("Payee is required"));
        }
        txn.payee = payee.trim().to_string();
    }
    if let Some(ref memo) = input.memo {
        txn.memo = Some(memo.clone());
    }
    if let Some(amount) = input.amount_minor {
        txn.amount_minor = amount;
    }
    if let Some(ref date) = input.date {
        validate_date_format(date)?;
        txn.date = date.clone();
    }

    if txn.transfer_pair_id.is_none() {
        txn.budget_impact =
            regular_budget_impact(conn, &txn.account_id, txn.category_id.as_deref())?;
    }

    txn.updated_at = now_iso();

    txn_repo::update(conn, &txn)?;

    // If this is a transfer, sync amount/date/memo to the paired transaction
    if let Some(ref pair_id) = txn.transfer_pair_id {
        let mut pair = txn_repo::get_by_transfer_pair(conn, pair_id, txn_id)?;
        let old_pair_date = pair.date.clone();
        let mut pair_changed = false;

        if input.amount_minor.is_some() {
            // Mirror: if outflow became -X, inflow becomes +X (and vice versa)
            pair.amount_minor = txn.amount_minor
                .checked_neg()
                .ok_or_else(|| AppError::validation("Transfer amount is out of range"))?;
            pair_changed = true;
        }
        if input.date.is_some() {
            pair.date = txn.date.clone();
            pair_changed = true;
        }
        if input.memo.is_some() {
            pair.memo = txn.memo.clone();
            pair_changed = true;
        }
        if pair_changed {
            pair.updated_at = txn.updated_at.clone();
            txn_repo::update(conn, &pair)?;
        }

        // Recalculate running balances for pair's account from earliest affected date
        let earliest_pair_date = if pair.date < old_pair_date {
            &pair.date
        } else {
            &old_pair_date
        };
        crate::domain::running_balances::recalculate(
            conn,
            &pair.account_id,
            Some(earliest_pair_date),
        )?;

        // Budget recalculation for pair — must cover both old and new months
        if pair.budget_impact {
            if let Some(ref cat_id) = pair.category_id {
                let (old_y, old_m) = parse_year_month(&old_pair_date);
                let (new_y, new_m) = parse_year_month(&pair.date);
                let (y, m) = if (old_y, old_m) < (new_y, new_m) {
                    (old_y, old_m)
                } else {
                    (new_y, new_m)
                };
                crate::domain::budgets::recalculate_from(conn, ledger_id, cat_id, y, m)?;
            }
        }
    }

    // Recalculate running balances
    let amount_or_date_changed =
        txn.amount_minor != old_amount || txn.date != old_date || txn.account_id != old_account_id;

    if amount_or_date_changed {
        let earliest_date = if txn.date < old_date {
            &txn.date
        } else {
            &old_date
        };
        crate::domain::running_balances::recalculate(conn, &txn.account_id, Some(earliest_date))?;
        if txn.account_id != old_account_id {
            crate::domain::running_balances::recalculate(conn, &old_account_id, Some(&old_date))?;
        }
    }

    // Budget recalculation for old and new category/date
    let budget_relevant = amount_or_date_changed
        || txn.category_id != old_category_id
        || txn.budget_impact != old_budget_impact;
    if budget_relevant {
        if old_budget_impact {
            if let Some(ref cat_id) = old_category_id {
                let (y, m) = parse_year_month(&old_date);
                crate::domain::budgets::recalculate_from(conn, ledger_id, cat_id, y, m)?;
            }
        }
        if txn.budget_impact {
            if let Some(ref cat_id) = txn.category_id {
                let (y, m) = parse_year_month(&txn.date);
                crate::domain::budgets::recalculate_from(conn, ledger_id, cat_id, y, m)?;
            }
        }
    }

    txn_repo::get(conn, txn_id)
}

/// Convert `txn` (a regular row) into one side of a new transfer pair inside an
/// existing SQLite transaction. Does not recalculate balances or budgets; the
/// caller must.
pub(crate) fn convert_regular_to_transfer_in_tx(
    tx: &Connection,
    ledger_id: &str,
    txn: &TransactionDto,
    input: &CreateTransferInput,
) -> Result<transfer_domain::TransferResult, AppError> {
    if txn.ledger_id != ledger_id {
        return Err(AppError::not_found("Transaction not found"));
    }
    if txn_repo::is_loan_interest_generated(tx, &txn.id)? {
        return Err(AppError::validation(
            "Automatically generated loan transactions cannot be converted",
        ));
    }
    if txn.transfer_pair_id.is_some() {
        return Err(AppError::validation("Transaction is already a transfer"));
    }
    if is_starting_balance(txn) {
        return Err(AppError::validation(
            "Starting Balance cannot be converted to a transfer",
        ));
    }

    let mut transfer = transfer_domain::build_transfer_transactions(tx, ledger_id, input)?;
    transfer.outflow_transaction.recurring_occurrence_id = txn.recurring_occurrence_id.clone();
    transfer.inflow_transaction.recurring_occurrence_id = txn.recurring_occurrence_id.clone();

    txn_repo::delete(tx, &txn.id)?;
    txn_repo::insert(tx, &transfer.outflow_transaction)?;
    txn_repo::insert(tx, &transfer.inflow_transaction)?;
    Ok(transfer)
}

pub fn convert_regular_to_transfer(
    conn: &mut Connection,
    ledger_id: &str,
    txn_id: &str,
    input: CreateTransferInput,
) -> Result<transfer_domain::TransferResult, AppError> {
    let txn = txn_repo::get(conn, txn_id)?;

    let tx = conn
        .transaction()
        .map_err(|e| AppError::StorageError(e.to_string()))?;

    let transfer = convert_regular_to_transfer_in_tx(&tx, ledger_id, &txn, &input)?;

    let mut running_balance_dates: HashMap<String, String> = HashMap::new();
    remember_earliest_date(&mut running_balance_dates, &txn.account_id, &txn.date);
    remember_earliest_date(
        &mut running_balance_dates,
        &transfer.outflow_transaction.account_id,
        &transfer.outflow_transaction.date,
    );
    remember_earliest_date(
        &mut running_balance_dates,
        &transfer.inflow_transaction.account_id,
        &transfer.inflow_transaction.date,
    );

    for (account_id, from_date) in running_balance_dates {
        crate::domain::running_balances::recalculate(&tx, &account_id, Some(&from_date))?;
    }

    recalculate_budget_for_transaction(&tx, ledger_id, &txn)?;
    recalculate_budget_for_transaction(&tx, ledger_id, &transfer.outflow_transaction)?;
    recalculate_budget_for_transaction(&tx, ledger_id, &transfer.inflow_transaction)?;

    let outflow_id = transfer.outflow_transaction.id.clone();
    let inflow_id = transfer.inflow_transaction.id.clone();
    let transfer_pair_id = transfer.transfer_pair_id;
    let transfer_type = transfer.transfer_type;

    tx.commit()
        .map_err(|e| AppError::StorageError(e.to_string()))?;

    Ok(transfer_domain::TransferResult {
        outflow_transaction: txn_repo::get(conn, &outflow_id)?,
        inflow_transaction: txn_repo::get(conn, &inflow_id)?,
        transfer_pair_id,
        transfer_type,
    })
}

pub fn convert_transfer_to_regular(
    conn: &mut Connection,
    ledger_id: &str,
    txn_id: &str,
    input: UpdateTransactionInput,
) -> Result<TransactionDto, AppError> {
    let txn = txn_repo::get(conn, txn_id)?;
    if txn.ledger_id != ledger_id {
        return Err(AppError::not_found("Transaction not found"));
    }
    if txn_repo::is_loan_interest_generated(conn, txn_id)? {
        return Err(AppError::validation(
            "Automatically generated loan transactions cannot be converted",
        ));
    }
    if txn.transfer_pair_id.is_none() {
        return Err(AppError::validation("Transaction is not a transfer"));
    }

    let pair = txn
        .transfer_pair_id
        .as_ref()
        .and_then(|pair_id| txn_repo::get_by_transfer_pair(conn, pair_id, txn_id).ok());

    let account_id = input
        .account_id
        .clone()
        .unwrap_or_else(|| txn.account_id.clone());
    let account = accounts::get(conn, &account_id)?;
    if account.ledger_id != ledger_id {
        return Err(AppError::validation(
            "Account does not belong to this ledger",
        ));
    }
    if account.closed_at.is_some() {
        return Err(AppError::validation(
            "Cannot convert transfer to a transaction on a closed account",
        ));
    }

    let category_id = input
        .category_id
        .clone()
        .ok_or_else(|| AppError::validation("convert_to_regular requires category_id"))?;
    let cat = categories::get(conn, &category_id)?;
    if cat.ledger_id != ledger_id {
        return Err(AppError::validation(
            "Category does not belong to this ledger",
        ));
    }

    let payee = input.payee.clone().unwrap_or_else(|| txn.payee.clone());
    if payee.trim().is_empty() {
        return Err(AppError::validation("Payee is required"));
    }

    let date = input.date.clone().unwrap_or_else(|| txn.date.clone());
    if date.is_empty() {
        return Err(AppError::validation("Date is required"));
    }
    validate_date_format(&date)?;

    let amount_minor = input.amount_minor.unwrap_or(txn.amount_minor);
    let budget_impact = regular_budget_impact(conn, &account_id, Some(&category_id))?;
    let now = now_iso();
    let new_txn = TransactionDto {
        id: new_id(),
        ledger_id: ledger_id.to_string(),
        account_id,
        category_id: Some(category_id),
        category_has_value: true,
        payee: payee.trim().to_string(),
        memo: input.memo.clone().or_else(|| txn.memo.clone()),
        amount_minor,
        date,
        transfer_pair_id: None,
        transfer_account_id: None,
        transfer_type: None,
        budget_impact,
        running_balance_minor: 0,
        import_id: None,
        recurring_occurrence_id: txn.recurring_occurrence_id.clone(),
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

    let mut running_balance_dates: HashMap<String, String> = HashMap::new();
    remember_earliest_date(&mut running_balance_dates, &txn.account_id, &txn.date);
    remember_earliest_date(
        &mut running_balance_dates,
        &new_txn.account_id,
        &new_txn.date,
    );
    if let Some(ref pair_txn) = pair {
        remember_earliest_date(
            &mut running_balance_dates,
            &pair_txn.account_id,
            &pair_txn.date,
        );
    }

    let tx = conn
        .transaction()
        .map_err(|e| AppError::StorageError(e.to_string()))?;

    if let Some(ref pair_txn) = pair {
        txn_repo::delete(&tx, &pair_txn.id)?;
    }
    txn_repo::delete(&tx, txn_id)?;
    txn_repo::insert(&tx, &new_txn)?;

    for (account_id, from_date) in running_balance_dates {
        crate::domain::running_balances::recalculate(&tx, &account_id, Some(&from_date))?;
    }

    recalculate_budget_for_transaction(&tx, ledger_id, &txn)?;
    if let Some(ref pair_txn) = pair {
        recalculate_budget_for_transaction(&tx, ledger_id, pair_txn)?;
    }
    recalculate_budget_for_transaction(&tx, ledger_id, &new_txn)?;

    let new_id = new_txn.id.clone();
    tx.commit()
        .map_err(|e| AppError::StorageError(e.to_string()))?;

    txn_repo::get(conn, &new_id)
}

pub fn delete_transaction(
    conn: &mut Connection,
    ledger_id: &str,
    txn_id: &str,
) -> Result<(), AppError> {
    let txn = txn_repo::get(conn, txn_id)?;
    if txn.ledger_id != ledger_id {
        return Err(AppError::not_found("Transaction not found"));
    }
    if txn_repo::is_loan_interest_generated(conn, txn_id)? {
        return Err(AppError::validation(
            "Automatically generated loan transactions cannot be deleted",
        ));
    }

    let date = txn.date.clone();
    let account_id = txn.account_id.clone();
    let category_id = txn.category_id.clone();
    let budget_impact = txn.budget_impact;

    let tx = conn
        .transaction()
        .map_err(|e| AppError::StorageError(e.to_string()))?;

    // If this is a transfer, also delete the paired transaction
    if let Some(ref pair_id) = txn.transfer_pair_id {
        if let Ok(pair) = txn_repo::get_by_transfer_pair(&tx, pair_id, txn_id) {
            let pair_date = pair.date.clone();
            let pair_account_id = pair.account_id.clone();
            let pair_category_id = pair.category_id.clone();
            let pair_budget_impact = pair.budget_impact;
            txn_repo::delete(&tx, &pair.id)?;

            crate::domain::running_balances::recalculate(&tx, &pair_account_id, Some(&pair_date))?;
            if pair_budget_impact {
                if let Some(ref cat_id) = pair_category_id {
                    let (y, m) = parse_year_month(&pair_date);
                    let _ = crate::domain::budgets::recalculate_from(&tx, ledger_id, cat_id, y, m);
                }
            }
        }
    }

    txn_repo::delete(&tx, txn_id)?;

    crate::domain::running_balances::recalculate(&tx, &account_id, Some(&date))?;
    if budget_impact {
        if let Some(ref cat_id) = category_id {
            let (y, m) = parse_year_month(&date);
            let _ = crate::domain::budgets::recalculate_from(&tx, ledger_id, cat_id, y, m);
        }
    }

    tx.commit()
        .map_err(|e| AppError::StorageError(e.to_string()))?;

    Ok(())
}

pub fn bulk_update(
    conn: &mut Connection,
    ledger_id: &str,
    transaction_ids: Vec<String>,
    category_id: Option<String>,
    account_id: Option<String>,
    payee: Option<String>,
    memo: Option<String>,
) -> Result<BulkUpdateResultDto, AppError> {
    let mut updated = Vec::new();

    let tx = conn
        .transaction()
        .map_err(|e| AppError::StorageError(e.to_string()))?;

    for txn_id in &transaction_ids {
        let txn = txn_repo::get(&tx, txn_id)?;
        if txn.ledger_id != ledger_id {
            continue;
        }
        if txn_repo::is_loan_interest_generated(&tx, txn_id)? {
            continue;
        }

        // Skip transfer transactions for category/account changes
        if txn.transfer_pair_id.is_some() && (category_id.is_some() || account_id.is_some()) {
            continue;
        }
        if is_starting_balance(&txn)
            && (category_id.is_some() || account_id.is_some() || payee.is_some())
        {
            continue;
        }

        let old_account_id = txn.account_id.clone();
        let old_date = txn.date.clone();
        let old_category_id = txn.category_id.clone();
        let old_budget_impact = txn.budget_impact;

        let mut txn = txn;

        if let Some(ref cat_id) = category_id {
            let cat = categories::get(&tx, cat_id)?;
            if cat.ledger_id != ledger_id {
                continue;
            }
            txn.category_id = Some(cat_id.clone());
        }
        if let Some(ref aid) = account_id {
            let acc = accounts::get(&tx, aid)?;
            if acc.ledger_id != ledger_id || acc.closed_at.is_some() {
                continue;
            }
            txn.account_id = aid.clone();
        }
        if txn.transfer_pair_id.is_none() {
            txn.budget_impact =
                regular_budget_impact(&tx, &txn.account_id, txn.category_id.as_deref())?;
        }
        if let Some(ref p) = payee {
            if !p.trim().is_empty() {
                txn.payee = p.trim().to_string();
            }
        }
        if let Some(ref m) = memo {
            txn.memo = Some(m.clone());
        }

        txn.updated_at = now_iso();
        txn_repo::update(&tx, &txn)?;

        // Recalculate running balances if account changed
        if txn.account_id != old_account_id {
            crate::domain::running_balances::recalculate(&tx, &txn.account_id, Some(&txn.date))?;
            crate::domain::running_balances::recalculate(&tx, &old_account_id, Some(&old_date))?;
        }

        // Budget recalculation
        if old_budget_impact {
            if let Some(ref cat_id) = old_category_id {
                let (y, m) = parse_year_month(&old_date);
                let _ = crate::domain::budgets::recalculate_from(&tx, ledger_id, cat_id, y, m);
            }
        }
        if txn.budget_impact {
            if let Some(ref cat_id) = txn.category_id {
                let (y, m) = parse_year_month(&txn.date);
                let _ = crate::domain::budgets::recalculate_from(&tx, ledger_id, cat_id, y, m);
            }
        }

        // Re-read to get updated running balance
        updated.push(txn_repo::get(&tx, txn_id)?);
    }

    tx.commit()
        .map_err(|e| AppError::StorageError(e.to_string()))?;

    Ok(BulkUpdateResultDto {
        success_count: updated.len() as i64,
        updated_transactions: updated,
    })
}

pub fn set_cleared(
    conn: &mut Connection,
    ledger_id: &str,
    txn_id: &str,
    cleared: bool,
) -> Result<TransactionDto, AppError> {
    let txn = txn_repo::get(conn, txn_id)?;
    if txn.ledger_id != ledger_id {
        return Err(AppError::not_found("Transaction not found"));
    }
    if txn_repo::is_loan_interest_generated(conn, txn_id)? {
        return Err(AppError::validation(
            "Automatically generated loan transactions cannot be cleared",
        ));
    }
    if txn.reconciled_at.is_some() {
        return Err(AppError::validation(
            "Reconciled transactions cannot be marked uncleared",
        ));
    }

    let now = now_iso();
    let cleared_at = cleared.then_some(now.as_str());
    txn_repo::set_cleared_at(conn, ledger_id, txn_id, cleared_at, &now)
}

pub fn bulk_set_cleared(
    conn: &mut Connection,
    ledger_id: &str,
    transaction_ids: Vec<String>,
) -> Result<BulkUpdateResultDto, AppError> {
    let now = now_iso();
    let tx = conn
        .transaction()
        .map_err(|e| AppError::StorageError(e.to_string()))?;
    let updated = txn_repo::bulk_set_cleared_at(&tx, ledger_id, &transaction_ids, &now, &now)?;
    tx.commit()
        .map_err(|e| AppError::StorageError(e.to_string()))?;

    Ok(BulkUpdateResultDto {
        success_count: updated.len() as i64,
        updated_transactions: updated,
    })
}

fn ensure_account_in_ledger(
    conn: &Connection,
    ledger_id: &str,
    account_id: &str,
) -> Result<(), AppError> {
    let account = accounts::get(conn, account_id)?;
    if account.ledger_id != ledger_id {
        return Err(AppError::validation(
            "Account does not belong to this ledger",
        ));
    }
    Ok(())
}

/// Cleared balance and the not-yet-reconciled rows that `reconcile_cleared`
/// would lock. Read-only; shared by the Reconcile dialog and any
/// statement-balance comparison.
pub fn reconciliation_summary(
    conn: &Connection,
    ledger_id: &str,
    account_id: Option<&str>,
) -> Result<ReconciliationSummaryDto, AppError> {
    if let Some(account_id) = account_id {
        ensure_account_in_ledger(conn, ledger_id, account_id)?;
    }

    let (cleared_balance_minor, ready_to_lock_minor, ready_to_lock_count) =
        txn_repo::cleared_totals(conn, ledger_id, account_id)?;

    Ok(ReconciliationSummaryDto {
        cleared_balance_minor,
        ready_to_lock_minor,
        ready_to_lock_count,
    })
}

pub fn reconcile_cleared(
    conn: &mut Connection,
    ledger_id: &str,
    account_id: Option<&str>,
) -> Result<(ReconciliationResultDto, Vec<TransactionDto>), AppError> {
    if let Some(account_id) = account_id {
        ensure_account_in_ledger(conn, ledger_id, account_id)?;
    }

    let now = now_iso();
    let tx = conn
        .transaction()
        .map_err(|e| AppError::StorageError(e.to_string()))?;
    let updated = txn_repo::reconcile_cleared(&tx, ledger_id, account_id, &now)?;
    tx.commit()
        .map_err(|e| AppError::StorageError(e.to_string()))?;

    Ok((
        ReconciliationResultDto {
            locked_count: updated.len() as i64,
        },
        updated,
    ))
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct IdProblem {
    pub id: String,
    pub problem: String,
}

#[derive(Debug)]
pub enum ClearError {
    Offenders(Vec<IdProblem>),
    App(AppError),
}

impl From<AppError> for ClearError {
    fn from(e: AppError) -> Self {
        Self::App(e)
    }
}

/// All-or-nothing set/clear of the cleared flag. Reconciled and generated
/// loan-interest rows are rejected up front, so nothing is ever unlocked.
pub fn set_cleared_checked(
    conn: &mut Connection,
    ledger_id: &str,
    ids: &[String],
    cleared: bool,
) -> Result<Vec<TransactionDto>, ClearError> {
    set_cleared_preview_checked(conn, ledger_id, ids, cleared, false).map(|(_, updated)| updated)
}

#[derive(Debug, serde::Serialize)]
pub struct ClearedState {
    pub cleared: bool,
}

#[derive(Debug, serde::Serialize)]
pub struct ClearedChange {
    pub id: String,
    pub account_id: String,
    pub before: ClearedState,
    pub after: ClearedState,
}

#[derive(Debug, serde::Serialize)]
pub struct ClearPreviewResult {
    pub dry_run: bool,
    pub updated: usize,
    pub would_update_count: usize,
    pub transactions: Vec<ClearedChange>,
}

/// Preview and commit share validation under one SQLite transaction. Preview
/// performs reads only; unchanged rows never have their timestamps rewritten.
pub fn set_cleared_preview_checked(
    conn: &mut Connection,
    ledger_id: &str,
    ids: &[String],
    cleared: bool,
    dry_run: bool,
) -> Result<(ClearPreviewResult, Vec<TransactionDto>), ClearError> {
    let tx = conn.transaction().map_err(AppError::from)?;
    let mut offenders = Vec::new();
    let mut transactions = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for id in ids {
        if !seen.insert(id) {
            continue;
        }
        let found = txn_repo::get(&tx, id);
        let problem = match &found {
            Err(AppError::NotFound(_)) => Some("transaction not found"),
            Err(_) => return Err(ClearError::App(found.unwrap_err())),
            Ok(t) if t.ledger_id != ledger_id => Some("transaction not found"),
            Ok(t) if t.reconciled_at.is_some() => Some("transaction is reconciled and locked"),
            Ok(_) if txn_repo::is_loan_interest_generated(&tx, id)? => {
                Some("generated loan interest rows cannot be cleared")
            }
            Ok(_) => None,
        };
        if let Some(p) = problem {
            offenders.push(IdProblem {
                id: id.clone(),
                problem: p.into(),
            });
        } else {
            let t = found.unwrap();
            if t.cleared_at.is_some() != cleared {
                transactions.push(ClearedChange {
                    id: t.id,
                    account_id: t.account_id,
                    before: ClearedState {
                        cleared: t.cleared_at.is_some(),
                    },
                    after: ClearedState { cleared },
                });
            }
        }
    }
    if !offenders.is_empty() {
        return Err(ClearError::Offenders(offenders));
    }
    let mut updated = Vec::new();
    if !dry_run {
        let now = now_iso();
        for change in &transactions {
            updated.push(txn_repo::set_cleared_at(
                &tx,
                ledger_id,
                &change.id,
                cleared.then_some(now.as_str()),
                &now,
            )?);
        }
        tx.commit().map_err(AppError::from)?;
    }
    Ok((
        ClearPreviewResult {
            dry_run,
            updated: updated.len(),
            would_update_count: transactions.len(),
            transactions,
        },
        updated,
    ))
}

#[derive(Debug)]
pub enum ReconcileOutcome {
    Mismatch {
        cleared_balance_minor: i64,
        statement_balance_minor: i64,
        difference_minor: i64,
    },
    Locked {
        locked_count: i64,
        cleared_balance_minor: i64,
        updated: Vec<TransactionDto>,
    },
}

/// Locks cleared rows only when the account's cleared balance equals the
/// statement closing balance.
pub fn reconcile_to_statement(
    conn: &mut Connection,
    ledger_id: &str,
    account_id: &str,
    statement_balance_minor: i64,
) -> Result<ReconcileOutcome, AppError> {
    let (result, updated) = reconcile_to_statement_preview(
        conn,
        ledger_id,
        account_id,
        statement_balance_minor,
        false,
    )?;
    if !result.balances_match {
        return Ok(ReconcileOutcome::Mismatch {
            cleared_balance_minor: result.cleared_balance_minor,
            statement_balance_minor,
            difference_minor: result.difference_minor,
        });
    }
    Ok(ReconcileOutcome::Locked {
        locked_count: result.locked_count,
        cleared_balance_minor: result.cleared_balance_minor,
        updated,
    })
}

#[derive(Debug, serde::Serialize)]
pub struct ReconcilePreviewResult {
    pub dry_run: bool,
    pub balances_match: bool,
    pub cleared_balance_minor: i64,
    pub statement_balance_minor: i64,
    pub difference_minor: i64,
    pub would_lock_count: usize,
    pub locked_count: i64,
    pub transaction_ids: Vec<String>,
}

/// Compare and select under the same transaction used for locking. No rows
/// are written during preview or when the statement balance does not match.
pub fn reconcile_to_statement_preview(
    conn: &mut Connection,
    ledger_id: &str,
    account_id: &str,
    statement_balance_minor: i64,
    dry_run: bool,
) -> Result<(ReconcilePreviewResult, Vec<TransactionDto>), AppError> {
    let tx = conn.transaction()?;
    ensure_account_in_ledger(&tx, ledger_id, account_id)?;
    let cleared = reconciliation_summary(&tx, ledger_id, Some(account_id))?.cleared_balance_minor;
    let difference_minor = statement_balance_minor
        .checked_sub(cleared)
        .ok_or_else(|| AppError::validation("Statement balance is out of range"))?;
    let balances_match = difference_minor == 0;
    let transaction_ids = if balances_match {
        txn_repo::reconciliation_candidates(&tx, ledger_id, Some(account_id))?
    } else {
        Vec::new()
    };
    let mut updated = Vec::new();
    if !dry_run && balances_match {
        updated = txn_repo::reconcile_cleared(&tx, ledger_id, Some(account_id), &now_iso())?;
        tx.commit()?;
    }
    Ok((
        ReconcilePreviewResult {
            dry_run,
            balances_match,
            cleared_balance_minor: cleared,
            statement_balance_minor,
            difference_minor,
            would_lock_count: transaction_ids.len(),
            locked_count: updated.len() as i64,
            transaction_ids,
        },
        updated,
    ))
}

pub fn bulk_delete(
    conn: &mut Connection,
    ledger_id: &str,
    transaction_ids: Vec<String>,
) -> Result<BulkDeleteResultDto, AppError> {
    let mut deleted_count = 0i64;
    let mut paired_deleted_count = 0i64;

    let tx = conn
        .transaction()
        .map_err(|e| AppError::StorageError(e.to_string()))?;

    // Collect all IDs to delete first (including pairs)
    let mut to_delete: Vec<(String, String, Option<String>, bool, String)> = Vec::new();
    let mut already_queued = std::collections::HashSet::new();

    for txn_id in &transaction_ids {
        if already_queued.contains(txn_id) {
            continue;
        }
        let txn = match txn_repo::get(&tx, txn_id) {
            Ok(t) => t,
            Err(_) => continue,
        };
        if txn.ledger_id != ledger_id {
            continue;
        }
        if txn_repo::is_loan_interest_generated(&tx, txn_id)? {
            continue;
        }

        already_queued.insert(txn_id.clone());
        to_delete.push((
            txn.id.clone(),
            txn.account_id.clone(),
            txn.category_id.clone(),
            txn.budget_impact,
            txn.date.clone(),
        ));
        deleted_count += 1;

        // Handle paired transfer transaction
        if let Some(ref pair_id) = txn.transfer_pair_id {
            if let Ok(pair) = txn_repo::get_by_transfer_pair(&tx, pair_id, txn_id) {
                if !already_queued.contains(&pair.id) {
                    already_queued.insert(pair.id.clone());
                    to_delete.push((
                        pair.id.clone(),
                        pair.account_id.clone(),
                        pair.category_id.clone(),
                        pair.budget_impact,
                        pair.date.clone(),
                    ));
                    paired_deleted_count += 1;
                }
            }
        }
    }

    // Delete and recalculate
    let mut affected_accounts = std::collections::HashSet::new();
    for (id, account_id, category_id, budget_impact, date) in &to_delete {
        txn_repo::delete(&tx, id)?;
        affected_accounts.insert((account_id.clone(), date.clone()));

        if *budget_impact {
            if let Some(ref cat_id) = category_id {
                let (y, m) = parse_year_month(date);
                let _ = crate::domain::budgets::recalculate_from(&tx, ledger_id, cat_id, y, m);
            }
        }
    }

    for (account_id, date) in &affected_accounts {
        crate::domain::running_balances::recalculate(&tx, account_id, Some(date))?;
    }

    tx.commit()
        .map_err(|e| AppError::StorageError(e.to_string()))?;

    Ok(BulkDeleteResultDto {
        deleted_count,
        paired_deleted_count,
        total_deleted: deleted_count + paired_deleted_count,
    })
}

/// Validate that a date string is in YYYY-MM-DD format and represents a valid date.
pub(crate) fn regular_budget_impact(
    conn: &Connection,
    account_id: &str,
    category_id: Option<&str>,
) -> Result<bool, AppError> {
    let account = accounts::get(conn, account_id)?;
    let account_type = AccountType::parse(&account.account_type)?;
    if !account_type.is_budget_account() {
        return Ok(false);
    }

    if let Some(category_id) = category_id {
        let category = categories::get(conn, category_id)?;
        return Ok(category.system_key.as_deref() != Some(SystemCategory::AssetAdjustment.key()));
    }

    Ok(true)
}

pub(crate) fn validate_date_format(date_str: &str) -> Result<(), AppError> {
    let bytes = date_str.as_bytes();
    if bytes.len() != 10
        || !bytes.iter().enumerate().all(|(i, b)| {
            if i == 4 || i == 7 { *b == b'-' } else { b.is_ascii_digit() }
        })
    {
        return Err(AppError::validation("Invalid date format. Expected YYYY-MM-DD"));
    }
    chrono::NaiveDate::parse_from_str(date_str, "%Y-%m-%d").map_err(|_| {
        AppError::validation(format!(
            "Invalid date format: '{}'. Expected YYYY-MM-DD",
            date_str
        ))
    })?;
    Ok(())
}

fn remember_earliest_date(dates: &mut HashMap<String, String>, account_id: &str, date: &str) {
    dates
        .entry(account_id.to_string())
        .and_modify(|existing| {
            if date < existing.as_str() {
                *existing = date.to_string();
            }
        })
        .or_insert_with(|| date.to_string());
}

pub(crate) fn recalculate_budget_for_transaction(
    conn: &Connection,
    ledger_id: &str,
    txn: &TransactionDto,
) -> Result<(), AppError> {
    if let (true, Some(cat_id)) = (txn.budget_impact, txn.category_id.as_ref()) {
        let (year, month) = parse_year_month(&txn.date);
        crate::domain::budgets::recalculate_from(conn, ledger_id, cat_id, year, month)?;
    }
    Ok(())
}

pub fn parse_year_month(date_str: &str) -> (i32, i32) {
    let parts: Vec<&str> = date_str.split('-').collect();
    let year: i32 = parts
        .first()
        .and_then(|s| s.parse().ok())
        .expect("date already validated");
    let month: i32 = parts
        .get(1)
        .and_then(|s| s.parse().ok())
        .expect("date already validated");
    (year, month)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::connection::open_test_connection;
    use crate::domain::accounts::create_account;
    use crate::domain::categories::{create_category, create_category_group};
    use crate::domain::ledgers::create_ledger;
    use crate::types::dto::{CreateAccountInput, CreateLedgerInput};

    fn setup() -> (Connection, String, String) {
        let mut conn = open_test_connection();
        let ledger = create_ledger(
            &mut conn,
            CreateLedgerInput {
                name: "Test".into(),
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
        (conn, ledger.id, account.id)
    }

    fn get_inflow_id(conn: &Connection, ledger_id: &str) -> String {
        categories::find_system_category(
            conn,
            ledger_id,
            crate::types::system_category::SystemCategory::Inflow,
        )
        .unwrap()
        .id
    }

    fn get_asset_adjustment_id(conn: &Connection, ledger_id: &str) -> String {
        categories::find_system_category(
            conn,
            ledger_id,
            crate::types::system_category::SystemCategory::AssetAdjustment,
        )
        .unwrap()
        .id
    }

    #[test]
    fn test_create_regular_transaction() {
        let (mut conn, ledger_id, account_id) = setup();
        let cat_id = get_inflow_id(&conn, &ledger_id);
        let txn = create_transaction(
            &mut conn,
            &ledger_id,
            CreateTransactionInput {
                account_id: account_id.clone(),
                category_id: Some(cat_id),
                payee: "Grocery Store".into(),
                memo: None,
                amount_minor: -5000,
                date: "2024-06-15".into(),
            },
        )
        .unwrap();

        assert_eq!(txn.payee, "Grocery Store");
        assert_eq!(txn.amount_minor, -5000);
        assert!(txn.budget_impact);
        assert!(txn.transfer_pair_id.is_none());
    }

    #[test]
    fn test_regular_loan_and_tracking_transactions_do_not_affect_budget() {
        let (mut conn, ledger_id, _) = setup();
        let category_id = get_inflow_id(&conn, &ledger_id);
        let group = create_category_group(&conn, &ledger_id, "Transfers").unwrap();
        let transfer_category_id = create_category(&conn, &ledger_id, &group.id, "Debt and Assets")
            .unwrap()
            .id;

        for account_type in ["loan", "tracking"] {
            let account = create_account(
                &mut conn,
                &ledger_id,
                CreateAccountInput {
                    name: format!("{account_type} account"),
                    account_type: account_type.to_string(),
                    transfer_category_id: Some(transfer_category_id.clone()),
                    opening_balance_minor: None,
                },
            )
            .unwrap();
            let transaction = create_transaction(
                &mut conn,
                &ledger_id,
                CreateTransactionInput {
                    account_id: account.id,
                    category_id: Some(category_id.clone()),
                    payee: "Adjustment".into(),
                    memo: None,
                    amount_minor: 1_000,
                    date: "2024-06-15".into(),
                },
            )
            .unwrap();

            assert!(!transaction.budget_impact, "{account_type}");
        }
    }

    #[test]
    fn test_cannot_create_on_closed_account() {
        let (mut conn, ledger_id, account_id) = setup();
        crate::domain::accounts::close_account(&conn, &account_id).unwrap();

        let result = create_transaction(
            &mut conn,
            &ledger_id,
            CreateTransactionInput {
                account_id,
                category_id: None,
                payee: "Test".into(),
                memo: None,
                amount_minor: -100,
                date: "2024-06-15".into(),
            },
        );
        assert!(result.is_err());
    }

    #[test]
    fn test_update_transaction() {
        let (mut conn, ledger_id, account_id) = setup();
        let cat_id = get_inflow_id(&conn, &ledger_id);
        let txn = create_transaction(
            &mut conn,
            &ledger_id,
            CreateTransactionInput {
                account_id,
                category_id: Some(cat_id),
                payee: "Original".into(),
                memo: None,
                amount_minor: -1000,
                date: "2024-06-10".into(),
            },
        )
        .unwrap();

        let updated = update_transaction(
            &mut conn,
            &ledger_id,
            &txn.id,
            UpdateTransactionInput {
                payee: Some("Updated".into()),
                amount_minor: Some(-2000),
                category_id: None,
                memo: None,
                date: None,
                account_id: None,
            },
        )
        .unwrap();

        assert_eq!(updated.payee, "Updated");
        assert_eq!(updated.amount_minor, -2000);
    }

    #[test]
    fn test_set_cleared_toggles_cleared_at() {
        let (mut conn, ledger_id, account_id) = setup();
        let txn = create_transaction(
            &mut conn,
            &ledger_id,
            CreateTransactionInput {
                account_id,
                category_id: None,
                payee: "Statement Row".into(),
                memo: None,
                amount_minor: -1000,
                date: "2024-06-10".into(),
            },
        )
        .unwrap();

        let cleared = set_cleared(&mut conn, &ledger_id, &txn.id, true).unwrap();
        assert!(cleared.cleared_at.is_some());
        assert!(cleared.reconciled_at.is_none());

        let uncleared = set_cleared(&mut conn, &ledger_id, &txn.id, false).unwrap();
        assert!(uncleared.cleared_at.is_none());
        assert!(uncleared.reconciled_at.is_none());
    }

    #[test]
    fn test_reconcile_cleared_locks_only_cleared_transactions() {
        let (mut conn, ledger_id, account_id) = setup();
        let cleared_txn = create_transaction(
            &mut conn,
            &ledger_id,
            CreateTransactionInput {
                account_id: account_id.clone(),
                category_id: None,
                payee: "Cleared".into(),
                memo: None,
                amount_minor: -1000,
                date: "2024-06-10".into(),
            },
        )
        .unwrap();
        let uncleared_txn = create_transaction(
            &mut conn,
            &ledger_id,
            CreateTransactionInput {
                account_id,
                category_id: None,
                payee: "Uncleared".into(),
                memo: None,
                amount_minor: -2000,
                date: "2024-06-11".into(),
            },
        )
        .unwrap();

        set_cleared(&mut conn, &ledger_id, &cleared_txn.id, true).unwrap();
        let (result, updated) = reconcile_cleared(&mut conn, &ledger_id, None).unwrap();

        assert_eq!(result.locked_count, 1);
        assert_eq!(updated.len(), 1);
        assert!(txn_repo::get(&conn, &cleared_txn.id)
            .unwrap()
            .reconciled_at
            .is_some());
        assert!(txn_repo::get(&conn, &uncleared_txn.id)
            .unwrap()
            .reconciled_at
            .is_none());
    }

    fn create_simple(
        conn: &mut Connection,
        ledger_id: &str,
        account_id: &str,
        payee: &str,
        amount_minor: i64,
    ) -> TransactionDto {
        create_transaction(
            conn,
            ledger_id,
            CreateTransactionInput {
                account_id: account_id.to_string(),
                category_id: None,
                payee: payee.into(),
                memo: None,
                amount_minor,
                date: "2024-06-10".into(),
            },
        )
        .unwrap()
    }

    #[test]
    fn test_reconciliation_summary_uses_total_cleared_balance() {
        let (mut conn, ledger_id, account_id) = setup();

        // First statement: two rows cleared and reconciled.
        let paycheck = create_simple(&mut conn, &ledger_id, &account_id, "Paycheck", 500_000);
        let rent = create_simple(&mut conn, &ledger_id, &account_id, "Rent", -150_000);
        set_cleared(&mut conn, &ledger_id, &paycheck.id, true).unwrap();
        set_cleared(&mut conn, &ledger_id, &rent.id, true).unwrap();
        reconcile_cleared(&mut conn, &ledger_id, Some(&account_id)).unwrap();

        // Second statement period: one cleared, one still uncleared.
        let groceries = create_simple(&mut conn, &ledger_id, &account_id, "Groceries", -12_345);
        create_simple(&mut conn, &ledger_id, &account_id, "Pending", -999);
        set_cleared(&mut conn, &ledger_id, &groceries.id, true).unwrap();

        // A cleared loan-interest-generated row counts toward the cleared
        // balance but is never locked by reconciliation.
        let interest = create_simple(&mut conn, &ledger_id, &account_id, "Loan interest", -1_000);
        conn.execute(
            "INSERT INTO loan_interest_settings
             (account_id, ledger_id, method, accrual_start_date, payee, enabled, created_at, updated_at)
             VALUES (?1, ?2, 'monthly_opening_actual_365', '2024-01-01', 'Loan interest', 1, ?3, ?3)",
            rusqlite::params![account_id, ledger_id, "2024-01-01T00:00:00Z"],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO loan_interest_postings
             (id, account_id, ledger_id, year, month, period_start, period_end,
              opening_balance_minor, interest_amount_minor, calculation_json, calculation_version,
              transaction_id, created_at, updated_at)
             VALUES ('posting-1', ?1, ?2, 2024, 6, '2024-06-01', '2024-06-30',
                     0, 1000, '{}', 1, ?3, ?4, ?4)",
            rusqlite::params![account_id, ledger_id, interest.id, "2024-07-01T00:00:00Z"],
        )
        .unwrap();
        conn.execute(
            "UPDATE transactions SET cleared_at = '2024-07-01T00:00:00Z' WHERE id = ?1",
            rusqlite::params![interest.id],
        )
        .unwrap();

        // Cleared rows in another account must not leak into this account.
        let savings = create_account(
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
        let other = create_simple(&mut conn, &ledger_id, &savings.id, "Deposit", 70_000);
        set_cleared(&mut conn, &ledger_id, &other.id, true).unwrap();

        let summary = reconciliation_summary(&conn, &ledger_id, Some(&account_id)).unwrap();
        assert_eq!(
            summary,
            ReconciliationSummaryDto {
                cleared_balance_minor: 500_000 - 150_000 - 12_345 - 1_000,
                ready_to_lock_minor: -12_345,
                ready_to_lock_count: 1,
            }
        );

        let ledger_summary = reconciliation_summary(&conn, &ledger_id, None).unwrap();
        assert_eq!(
            ledger_summary.cleared_balance_minor,
            summary.cleared_balance_minor + 70_000
        );
        assert_eq!(ledger_summary.ready_to_lock_count, 2);

        // The ready-to-lock set is exactly what reconcile_cleared locks.
        let (result, _) = reconcile_cleared(&mut conn, &ledger_id, Some(&account_id)).unwrap();
        assert_eq!(result.locked_count, summary.ready_to_lock_count);

        let after = reconciliation_summary(&conn, &ledger_id, Some(&account_id)).unwrap();
        assert_eq!(after.cleared_balance_minor, summary.cleared_balance_minor);
        assert_eq!(after.ready_to_lock_minor, 0);
        assert_eq!(after.ready_to_lock_count, 0);
    }

    #[test]
    fn test_reconciliation_summary_empty_account_and_wrong_ledger() {
        let (mut conn, ledger_id, account_id) = setup();
        let summary = reconciliation_summary(&conn, &ledger_id, Some(&account_id)).unwrap();
        assert_eq!(summary.cleared_balance_minor, 0);
        assert_eq!(summary.ready_to_lock_minor, 0);
        assert_eq!(summary.ready_to_lock_count, 0);

        let other_ledger = create_ledger(
            &mut conn,
            CreateLedgerInput {
                name: "Other".into(),
                description: None,
                currency: None,
                date_format: None,
                number_format: None,
            },
        )
        .unwrap();
        assert!(reconciliation_summary(&conn, &other_ledger.id, Some(&account_id)).is_err());
    }

    #[test]
    fn test_delete_transaction() {
        let (mut conn, ledger_id, account_id) = setup();
        let txn = create_transaction(
            &mut conn,
            &ledger_id,
            CreateTransactionInput {
                account_id,
                category_id: None,
                payee: "To Delete".into(),
                memo: None,
                amount_minor: -500,
                date: "2024-06-10".into(),
            },
        )
        .unwrap();

        delete_transaction(&mut conn, &ledger_id, &txn.id).unwrap();
        assert!(txn_repo::get(&conn, &txn.id).is_err());
    }

    #[test]
    fn test_ledger_mismatch_rejected() {
        let (mut conn, ledger_id, _) = setup();
        // Create second ledger with account
        let ledger2 = create_ledger(
            &mut conn,
            CreateLedgerInput {
                name: "Other".into(),
                description: None,
                currency: None,
                date_format: None,
                number_format: None,
            },
        )
        .unwrap();
        let account2 = create_account(
            &mut conn,
            &ledger2.id,
            CreateAccountInput {
                name: "Other Account".into(),
                account_type: "cash".into(),
                transfer_category_id: None,
                opening_balance_minor: None,
            },
        )
        .unwrap();

        let result = create_transaction(
            &mut conn,
            &ledger_id,
            CreateTransactionInput {
                account_id: account2.id,
                category_id: None,
                payee: "Cross-ledger".into(),
                memo: None,
                amount_minor: -100,
                date: "2024-06-10".into(),
            },
        );
        assert!(result.is_err());
    }

    #[test]
    fn test_create_transaction_rejects_cross_ledger_category() {
        let (mut conn, ledger_id, account_id) = setup();
        let ledger2 = create_ledger(
            &mut conn,
            CreateLedgerInput {
                name: "Other".into(),
                description: None,
                currency: None,
                date_format: None,
                number_format: None,
            },
        )
        .unwrap();
        let other_cat_id = get_inflow_id(&conn, &ledger2.id);

        let result = create_transaction(
            &mut conn,
            &ledger_id,
            CreateTransactionInput {
                account_id,
                category_id: Some(other_cat_id),
                payee: "Cross-ledger category".into(),
                memo: None,
                amount_minor: -100,
                date: "2024-06-10".into(),
            },
        );
        assert!(result.is_err());
    }

    #[test]
    fn test_update_transaction_rejects_cross_ledger_account() {
        let (mut conn, ledger_id, account_id) = setup();
        let cat_id = get_inflow_id(&conn, &ledger_id);
        let txn = create_transaction(
            &mut conn,
            &ledger_id,
            CreateTransactionInput {
                account_id,
                category_id: Some(cat_id),
                payee: "Original".into(),
                memo: None,
                amount_minor: -1000,
                date: "2024-06-10".into(),
            },
        )
        .unwrap();

        let ledger2 = create_ledger(
            &mut conn,
            CreateLedgerInput {
                name: "Other".into(),
                description: None,
                currency: None,
                date_format: None,
                number_format: None,
            },
        )
        .unwrap();
        let account2 = create_account(
            &mut conn,
            &ledger2.id,
            CreateAccountInput {
                name: "Other Account".into(),
                account_type: "cash".into(),
                transfer_category_id: None,
                opening_balance_minor: None,
            },
        )
        .unwrap();

        let err = update_transaction(
            &mut conn,
            &ledger_id,
            &txn.id,
            UpdateTransactionInput {
                payee: Some("Renamed".into()),
                amount_minor: None,
                category_id: None,
                memo: None,
                date: None,
                account_id: Some(account2.id),
            },
        )
        .unwrap_err();
        assert!(err
            .to_string()
            .contains("Account does not belong to this ledger"));

        let reloaded = txn_repo::get(&conn, &txn.id).unwrap();
        assert_eq!(reloaded.account_id, txn.account_id);
        assert_eq!(reloaded.payee, txn.payee);
    }

    #[test]
    fn test_update_transaction_rejects_cross_ledger_category() {
        let (mut conn, ledger_id, account_id) = setup();
        let cat_id = get_inflow_id(&conn, &ledger_id);
        let txn = create_transaction(
            &mut conn,
            &ledger_id,
            CreateTransactionInput {
                account_id,
                category_id: Some(cat_id),
                payee: "Original".into(),
                memo: None,
                amount_minor: -1000,
                date: "2024-06-10".into(),
            },
        )
        .unwrap();

        let ledger2 = create_ledger(
            &mut conn,
            CreateLedgerInput {
                name: "Other".into(),
                description: None,
                currency: None,
                date_format: None,
                number_format: None,
            },
        )
        .unwrap();
        let other_cat_id = get_inflow_id(&conn, &ledger2.id);

        let err = update_transaction(
            &mut conn,
            &ledger_id,
            &txn.id,
            UpdateTransactionInput {
                payee: Some("Renamed".into()),
                amount_minor: None,
                category_id: Some(other_cat_id),
                memo: None,
                date: None,
                account_id: None,
            },
        )
        .unwrap_err();
        assert!(err
            .to_string()
            .contains("Category does not belong to this ledger"));

        let reloaded = txn_repo::get(&conn, &txn.id).unwrap();
        assert_eq!(reloaded.category_id, txn.category_id);
        assert_eq!(reloaded.payee, txn.payee);
    }

    #[test]
    fn test_asset_adjustment_transactions_do_not_affect_budget() {
        let (mut conn, ledger_id, account_id) = setup();
        let adjustment_id = get_asset_adjustment_id(&conn, &ledger_id);

        let txn = create_transaction(
            &mut conn,
            &ledger_id,
            CreateTransactionInput {
                account_id,
                category_id: Some(adjustment_id),
                payee: "Asset revaluation".into(),
                memo: None,
                amount_minor: 1000_00,
                date: "2024-06-10".into(),
            },
        )
        .unwrap();

        assert!(!txn.budget_impact);
    }

    #[test]
    fn test_update_transaction_away_from_asset_adjustment_restores_budget_impact() {
        let (mut conn, ledger_id, account_id) = setup();
        let adjustment_id = get_asset_adjustment_id(&conn, &ledger_id);
        let inflow_id = get_inflow_id(&conn, &ledger_id);

        let txn = create_transaction(
            &mut conn,
            &ledger_id,
            CreateTransactionInput {
                account_id,
                category_id: Some(adjustment_id),
                payee: "Asset revaluation".into(),
                memo: None,
                amount_minor: 1000_00,
                date: "2024-06-10".into(),
            },
        )
        .unwrap();

        assert!(!txn.budget_impact);

        let updated = update_transaction(
            &mut conn,
            &ledger_id,
            &txn.id,
            UpdateTransactionInput {
                category_id: Some(inflow_id),
                payee: None,
                memo: None,
                amount_minor: None,
                date: None,
                account_id: None,
            },
        )
        .unwrap();

        assert!(updated.budget_impact);
    }

    #[test]
    fn test_bulk_delete_removes_transfer_pairs() {
        let (mut conn, ledger_id, account_id) = setup();
        let account2 = create_account(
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

        // Create a transfer
        let result = crate::domain::transfers::create_transfer(
            &mut conn,
            &ledger_id,
            crate::types::dto::CreateTransferInput {
                from_account_id: account_id.clone(),
                to_account_id: account2.id.clone(),
                amount_minor: 500,
                date: "2024-06-15".into(),
                memo: None,
            },
        )
        .unwrap();

        // Bulk delete just the outflow side — should also delete the paired inflow
        let del = bulk_delete(
            &mut conn,
            &ledger_id,
            vec![result.outflow_transaction.id.clone()],
        )
        .unwrap();

        assert_eq!(del.deleted_count, 1);
        assert_eq!(del.paired_deleted_count, 1);
        assert_eq!(del.total_deleted, 2);

        // Both sides should be gone
        assert!(txn_repo::get(&conn, &result.outflow_transaction.id).is_err());
        assert!(txn_repo::get(&conn, &result.inflow_transaction.id).is_err());
    }

    #[test]
    fn test_convert_transfer_to_regular_applies_full_update_payload() {
        let (mut conn, ledger_id, account_id) = setup();
        let account2 = create_account(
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
        let category_id = get_inflow_id(&conn, &ledger_id);

        let transfer = crate::domain::transfers::create_transfer(
            &mut conn,
            &ledger_id,
            crate::types::dto::CreateTransferInput {
                from_account_id: account_id.clone(),
                to_account_id: account2.id.clone(),
                amount_minor: 500,
                date: "2024-06-15".into(),
                memo: Some("Original transfer memo".into()),
            },
        )
        .unwrap();
        let recurring = crate::domain::recurring::create_rule(
            &mut conn,
            &ledger_id,
            crate::types::dto::CreateRecurringRuleInput {
                end_date: None,
                rule_kind: "transfer".into(),
                source_account_id: account_id.clone(),
                destination_account_id: Some(account2.id.clone()),
                category_id: None,
                payee: String::new(),
                memo: Some("Original transfer memo".into()),
                amount_minor: 500,
                start_date: "2024-06-15".into(),
                interval_count: 1,
                interval_unit: "month".into(),
                existing_transaction_id: Some(transfer.outflow_transaction.id.clone()),
            },
            chrono::NaiveDate::from_ymd_opt(2024, 6, 15).unwrap(),
        )
        .unwrap();
        let occurrence_id = txn_repo::get(&conn, &transfer.outflow_transaction.id)
            .unwrap()
            .recurring_occurrence_id
            .unwrap();

        let converted = convert_transfer_to_regular(
            &mut conn,
            &ledger_id,
            &transfer.outflow_transaction.id,
            UpdateTransactionInput {
                account_id: Some(account_id),
                category_id: Some(category_id.clone()),
                payee: Some("Coffee Shop".into()),
                memo: Some("Actual purchase".into()),
                amount_minor: Some(-725),
                date: Some("2024-06-20".into()),
            },
        )
        .unwrap();

        assert_eq!(converted.category_id.as_deref(), Some(category_id.as_str()));
        assert_eq!(converted.payee, "Coffee Shop");
        assert_eq!(converted.memo, Some("Actual purchase".to_string()));
        assert_eq!(converted.amount_minor, -725);
        assert_eq!(converted.date, "2024-06-20");
        assert!(converted.transfer_pair_id.is_none());
        assert!(converted.transfer_account_id.is_none());
        assert!(converted.transfer_type.is_none());
        assert_eq!(
            converted.recurring_occurrence_id.as_deref(),
            Some(occurrence_id.as_str())
        );
        assert_eq!(recurring.recurring_transaction.next_date, "2024-07-15");

        assert!(txn_repo::get(&conn, &transfer.outflow_transaction.id).is_err());
        assert!(txn_repo::get(&conn, &transfer.inflow_transaction.id).is_err());
        assert_eq!(
            txn_repo::get(&conn, &converted.id).unwrap().payee,
            "Coffee Shop"
        );
    }

    #[test]
    fn test_convert_regular_to_transfer_applies_full_transfer_payload() {
        let (mut conn, ledger_id, account_id) = setup();
        let account2 = create_account(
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
        let category_id = get_inflow_id(&conn, &ledger_id);
        let regular = create_transaction(
            &mut conn,
            &ledger_id,
            CreateTransactionInput {
                account_id: account_id.clone(),
                category_id: Some(category_id.clone()),
                payee: "Coffee Shop".into(),
                memo: Some("Original purchase".into()),
                amount_minor: -725,
                date: "2024-06-15".into(),
            },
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
                category_id: Some(category_id.clone()),
                payee: "Coffee Shop".into(),
                memo: Some("Original purchase".into()),
                amount_minor: -725,
                start_date: "2024-06-15".into(),
                interval_count: 1,
                interval_unit: "month".into(),
                existing_transaction_id: Some(regular.id.clone()),
            },
            chrono::NaiveDate::from_ymd_opt(2024, 6, 15).unwrap(),
        )
        .unwrap();
        let occurrence_id = txn_repo::get(&conn, &regular.id)
            .unwrap()
            .recurring_occurrence_id
            .unwrap();

        let converted = convert_regular_to_transfer(
            &mut conn,
            &ledger_id,
            &regular.id,
            crate::types::dto::CreateTransferInput {
                from_account_id: account_id,
                to_account_id: account2.id,
                amount_minor: 500,
                date: "2024-06-20".into(),
                memo: Some("Actual transfer".into()),
            },
        )
        .unwrap();

        assert!(txn_repo::get(&conn, &regular.id).is_err());
        assert_eq!(converted.outflow_transaction.amount_minor, -500);
        assert_eq!(converted.inflow_transaction.amount_minor, 500);
        assert_eq!(converted.outflow_transaction.date, "2024-06-20");
        assert_eq!(
            converted.outflow_transaction.memo,
            Some("Actual transfer".to_string())
        );
        assert_eq!(converted.outflow_transaction.payee, "Transfer: Savings");
        assert_eq!(converted.inflow_transaction.payee, "Transfer: Checking");
        assert_eq!(
            converted.outflow_transaction.transfer_pair_id,
            Some(converted.transfer_pair_id)
        );
        assert_eq!(
            converted
                .outflow_transaction
                .recurring_occurrence_id
                .as_deref(),
            Some(occurrence_id.as_str())
        );
        assert_eq!(
            converted
                .inflow_transaction
                .recurring_occurrence_id
                .as_deref(),
            Some(occurrence_id.as_str())
        );
        assert_eq!(recurring.recurring_transaction.next_date, "2024-07-15");
    }

    #[test]
    fn test_bulk_update_skips_transfers() {
        let (mut conn, ledger_id, account_id) = setup();
        let cat_id = get_inflow_id(&conn, &ledger_id);
        let account2 = create_account(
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

        // Create a regular transaction
        let regular = create_transaction(
            &mut conn,
            &ledger_id,
            CreateTransactionInput {
                account_id: account_id.clone(),
                category_id: Some(cat_id.clone()),
                payee: "Store".into(),
                memo: None,
                amount_minor: -1000,
                date: "2024-06-15".into(),
            },
        )
        .unwrap();

        // Create a transfer
        let transfer = crate::domain::transfers::create_transfer(
            &mut conn,
            &ledger_id,
            crate::types::dto::CreateTransferInput {
                from_account_id: account_id.clone(),
                to_account_id: account2.id.clone(),
                amount_minor: 500,
                date: "2024-06-15".into(),
                memo: None,
            },
        )
        .unwrap();

        // Bulk update both — transfer's category should NOT change
        let result = bulk_update(
            &mut conn,
            &ledger_id,
            vec![regular.id.clone(), transfer.outflow_transaction.id.clone()],
            Some(cat_id.clone()),
            None,
            None,
            None,
        )
        .unwrap();

        // Only the regular transaction should be updated
        assert_eq!(result.success_count, 1);
    }

    fn starting_balance_for(
        conn: &mut Connection,
        ledger_id: &str,
        account_type: &str,
    ) -> TransactionDto {
        let transfer_category_id = if AccountType::parse(account_type)
            .unwrap()
            .requires_transfer_category()
        {
            let group =
                create_category_group(conn, ledger_id, &format!("{account_type} group")).unwrap();
            Some(
                create_category(
                    conn,
                    ledger_id,
                    &group.id,
                    &format!("{account_type} payments"),
                )
                .unwrap()
                .id,
            )
        } else {
            None
        };
        let account = create_account(
            conn,
            ledger_id,
            CreateAccountInput {
                name: format!("{account_type} account"),
                account_type: account_type.into(),
                transfer_category_id,
                opening_balance_minor: Some(-10_000),
            },
        )
        .unwrap();
        txn_repo::list_by_account(conn, ledger_id, &account.id)
            .unwrap()
            .into_iter()
            .find(is_starting_balance)
            .unwrap()
    }

    fn full_edit(txn: &TransactionDto) -> UpdateTransactionInput {
        // Mirrors the inline editor, which always sends every field.
        UpdateTransactionInput {
            category_id: txn.category_id.clone(),
            payee: Some(txn.payee.clone()),
            memo: txn.memo.clone(),
            amount_minor: Some(txn.amount_minor),
            date: Some(txn.date.clone()),
            account_id: Some(txn.account_id.clone()),
        }
    }

    #[test]
    fn test_starting_balance_locks_payee_category_and_account_for_every_account_type() {
        let (mut conn, ledger_id, other_account_id) = setup();
        let other_category_id = get_asset_adjustment_id(&conn, &ledger_id);
        let inflow_id = get_inflow_id(&conn, &ledger_id);

        for account_type in ["cash", "credit", "loan", "tracking"] {
            let starting = starting_balance_for(&mut conn, &ledger_id, account_type);
            let replacement_category =
                if starting.category_id.as_deref() == Some(inflow_id.as_str()) {
                    other_category_id.clone()
                } else {
                    inflow_id.clone()
                };

            let attempts = [
                UpdateTransactionInput {
                    category_id: Some(replacement_category),
                    ..full_edit(&starting)
                },
                UpdateTransactionInput {
                    payee: Some("Opening".into()),
                    ..full_edit(&starting)
                },
                UpdateTransactionInput {
                    account_id: Some(other_account_id.clone()),
                    ..full_edit(&starting)
                },
            ];
            for input in attempts {
                let error =
                    update_transaction(&mut conn, &ledger_id, &starting.id, input).unwrap_err();
                assert!(
                    error.to_string().contains("Starting Balance"),
                    "{account_type}: {error}"
                );
            }

            let updated = update_transaction(
                &mut conn,
                &ledger_id,
                &starting.id,
                UpdateTransactionInput {
                    date: Some("2024-01-01".into()),
                    amount_minor: Some(-12_345),
                    memo: Some("Backdated".into()),
                    ..full_edit(&starting)
                },
            )
            .unwrap();
            assert_eq!(updated.date, "2024-01-01", "{account_type}");
            assert_eq!(updated.amount_minor, -12_345, "{account_type}");
            assert_eq!(updated.category_id, starting.category_id, "{account_type}");
            assert_eq!(
                updated.budget_impact, starting.budget_impact,
                "{account_type}"
            );
        }
    }

    #[test]
    fn test_bulk_update_skips_starting_balance_category_account_and_payee_changes() {
        let (mut conn, ledger_id, other_account_id) = setup();
        let starting = starting_balance_for(&mut conn, &ledger_id, "loan");
        let inflow_id = get_inflow_id(&conn, &ledger_id);

        for (category_id, account_id, payee) in [
            (Some(inflow_id.clone()), None, None),
            (None, Some(other_account_id.clone()), None),
            (None, None, Some("Opening".to_string())),
        ] {
            let result = bulk_update(
                &mut conn,
                &ledger_id,
                vec![starting.id.clone()],
                category_id,
                account_id,
                payee,
                None,
            )
            .unwrap();
            assert_eq!(result.success_count, 0);
        }

        let result = bulk_update(
            &mut conn,
            &ledger_id,
            vec![starting.id.clone()],
            None,
            None,
            None,
            Some("Memo only".into()),
        )
        .unwrap();
        assert_eq!(result.success_count, 1);
        let stored = txn_repo::get(&conn, &starting.id).unwrap();
        assert_eq!(stored.category_id, starting.category_id);
        assert_eq!(stored.account_id, starting.account_id);
        assert_eq!(stored.memo.as_deref(), Some("Memo only"));
    }

    #[test]
    fn test_starting_balance_cannot_be_converted_to_transfer() {
        let (mut conn, ledger_id, other_account_id) = setup();
        let starting = starting_balance_for(&mut conn, &ledger_id, "cash");

        let Err(error) = convert_regular_to_transfer(
            &mut conn,
            &ledger_id,
            &starting.id,
            crate::types::dto::CreateTransferInput {
                from_account_id: starting.account_id.clone(),
                to_account_id: other_account_id,
                amount_minor: 500,
                date: starting.date.clone(),
                memo: None,
            },
        ) else {
            panic!("Starting Balance conversion should be rejected");
        };
        assert!(error.to_string().contains("Starting Balance"));
        assert!(txn_repo::get(&conn, &starting.id).is_ok());
    }

    #[test]
    fn test_starting_balance_cannot_be_made_recurring() {
        let (mut conn, ledger_id, _) = setup();
        let starting = starting_balance_for(&mut conn, &ledger_id, "cash");

        let Err(error) = crate::domain::recurring::create_rule(
            &mut conn,
            &ledger_id,
            crate::types::dto::CreateRecurringRuleInput {
                end_date: None,
                rule_kind: "regular".into(),
                source_account_id: starting.account_id.clone(),
                destination_account_id: None,
                category_id: starting.category_id.clone(),
                payee: starting.payee.clone(),
                memo: starting.memo.clone(),
                amount_minor: starting.amount_minor,
                start_date: starting.date.clone(),
                interval_count: 1,
                interval_unit: "month".into(),
                existing_transaction_id: Some(starting.id.clone()),
            },
            chrono::NaiveDate::parse_from_str(&starting.date, "%Y-%m-%d").unwrap(),
        ) else {
            panic!("Starting Balance recurrence should be rejected");
        };
        assert!(error.to_string().contains("Starting Balance"));
    }

    fn add(conn: &mut Connection, ledger: &str, account: &str, amount: i64, date: &str) -> String {
        create_transaction(
            conn,
            ledger,
            CreateTransactionInput {
                account_id: account.into(),
                category_id: None,
                payee: "P".into(),
                memo: None,
                amount_minor: amount,
                date: date.into(),
            },
        )
        .unwrap()
        .id
    }

    #[test]
    fn reconcile_to_statement_locks_on_match_counting_previous_reconciles() {
        let (mut conn, ledger, acct) = setup();
        let a = add(&mut conn, &ledger, &acct, -1000, "2026-08-10");
        set_cleared_checked(&mut conn, &ledger, &[a.clone()], true).unwrap();
        reconcile_cleared(&mut conn, &ledger, Some(&acct)).unwrap();
        let b = add(&mut conn, &ledger, &acct, -2500, "2026-09-10");
        set_cleared_checked(&mut conn, &ledger, &[b.clone()], true).unwrap();
        match reconcile_to_statement(&mut conn, &ledger, &acct, -3500).unwrap() {
            ReconcileOutcome::Locked {
                locked_count,
                cleared_balance_minor,
                ..
            } => {
                assert_eq!(locked_count, 1);
                assert_eq!(cleared_balance_minor, -3500);
            }
            other => panic!("{other:?}"),
        }
        assert!(txn_repo::get(&conn, &b).unwrap().reconciled_at.is_some());
    }

    #[test]
    fn reconcile_to_statement_mismatch_locks_nothing() {
        let (mut conn, ledger, acct) = setup();
        let a = add(&mut conn, &ledger, &acct, -1000, "2026-09-10");
        set_cleared_checked(&mut conn, &ledger, &[a.clone()], true).unwrap();
        match reconcile_to_statement(&mut conn, &ledger, &acct, -1200).unwrap() {
            ReconcileOutcome::Mismatch {
                cleared_balance_minor,
                statement_balance_minor,
                difference_minor,
            } => {
                assert_eq!(
                    (cleared_balance_minor, statement_balance_minor, difference_minor),
                    (-1000, -1200, -200)
                );
            }
            other => panic!("{other:?}"),
        }
        assert!(txn_repo::get(&conn, &a).unwrap().reconciled_at.is_none());
    }

    #[test]
    fn reconcile_to_statement_rejects_overflowing_difference() {
        let (mut conn, ledger, acct) = setup();
        let a = add(&mut conn, &ledger, &acct, -1000, "2026-09-10");
        set_cleared_checked(&mut conn, &ledger, &[a.clone()], true).unwrap();
        let err = reconcile_to_statement(&mut conn, &ledger, &acct, i64::MAX).unwrap_err();
        assert!(matches!(err, AppError::Validation { .. }), "{err:?}");

        let b = add(&mut conn, &ledger, &acct, 2000, "2026-09-11");
        set_cleared_checked(&mut conn, &ledger, &[b], true).unwrap();
        let err = reconcile_to_statement(&mut conn, &ledger, &acct, i64::MIN).unwrap_err();
        assert!(matches!(err, AppError::Validation { .. }), "{err:?}");
        assert!(txn_repo::get(&conn, &a).unwrap().reconciled_at.is_none());
    }

    #[test]
    fn set_cleared_checked_is_all_or_nothing() {
        let (mut conn, ledger, acct) = setup();
        let a = add(&mut conn, &ledger, &acct, -1000, "2026-09-10");
        let b = add(&mut conn, &ledger, &acct, -2000, "2026-09-11");
        set_cleared_checked(&mut conn, &ledger, &[b.clone()], true).unwrap();
        reconcile_cleared(&mut conn, &ledger, Some(&acct)).unwrap();
        let err = set_cleared_checked(
            &mut conn,
            &ledger,
            &[a.clone(), b.clone(), "missing".into()],
            false,
        )
        .unwrap_err();
        let ClearError::Offenders(o) = err else { panic!() };
        assert_eq!(
            o.iter().map(|x| x.id.as_str()).collect::<Vec<_>>(),
            vec![b.as_str(), "missing"]
        );
        let ok = set_cleared_checked(&mut conn, &ledger, &[a.clone()], true).unwrap();
        assert_eq!(ok.len(), 1);
        assert!(txn_repo::get(&conn, &a).unwrap().cleared_at.is_some());
    }

    #[test]
    fn generated_loan_interest_rows_are_excluded_from_clearing_and_locking() {
        let (mut conn, ledger, acct) = setup();
        let interest = add(&mut conn, &ledger, &acct, -1234, "2026-09-30");
        conn.execute(
            "INSERT INTO loan_interest_settings
             (account_id, ledger_id, method, accrual_start_date, payee, enabled, created_at, updated_at)
             VALUES (?1, ?2, 'monthly_opening_actual_365', '2026-01-01', 'Loan interest', 1, ?3, ?3)",
            rusqlite::params![acct, ledger, "2026-01-01T00:00:00Z"],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO loan_interest_postings
             (id, account_id, ledger_id, year, month, period_start, period_end,
              opening_balance_minor, interest_amount_minor, calculation_json, calculation_version,
              transaction_id, created_at, updated_at)
             VALUES ('posting-1', ?1, ?2, 2026, 9, '2026-09-01', '2026-09-30',
                     100000, 1234, '{}', 1, ?3, ?4, ?4)",
            rusqlite::params![acct, ledger, interest, "2026-10-01T00:00:00Z"],
        )
        .unwrap();

        assert!(matches!(set_cleared_preview_checked(&mut conn, &ledger, &[interest.clone()], true, true), Err(ClearError::Offenders(_))));
        match set_cleared_checked(&mut conn, &ledger, &[interest.clone()], true).unwrap_err() {
            ClearError::Offenders(o) => {
                assert_eq!(o.len(), 1);
                assert_eq!(o[0].id, interest);
                assert_eq!(o[0].problem, "generated loan interest rows cannot be cleared");
            }
            other => panic!("{other:?}"),
        }

        // The repo guard also refuses, so force the cleared flag with raw SQL
        // to prove reconcile_to_statement never locks a generated row.
        conn.execute(
            "UPDATE transactions SET cleared_at = '2026-10-01T00:00:00Z' WHERE id = ?1",
            rusqlite::params![interest],
        )
        .unwrap();
        let other = add(&mut conn, &ledger, &acct, -500, "2026-09-12");
        set_cleared_checked(&mut conn, &ledger, &[other.clone()], true).unwrap();

        let (preview, _) = reconcile_to_statement_preview(&mut conn, &ledger, &acct, -1734, true).unwrap();
        assert_eq!(preview.transaction_ids, vec![other.clone()]);
        assert_eq!(preview.cleared_balance_minor, -1734);
        assert!(txn_repo::get(&conn, &other).unwrap().reconciled_at.is_none());
        match reconcile_to_statement(&mut conn, &ledger, &acct, -1734).unwrap() {
            ReconcileOutcome::Locked { locked_count, .. } => assert_eq!(locked_count, 1),
            o => panic!("{o:?}"),
        }
        assert!(txn_repo::get(&conn, &other).unwrap().reconciled_at.is_some());
        assert!(txn_repo::get(&conn, &interest).unwrap().reconciled_at.is_none());
    }
}
