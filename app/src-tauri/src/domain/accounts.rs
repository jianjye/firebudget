use std::collections::BTreeMap;

use chrono::{Datelike, NaiveDate};
use rusqlite::Connection;

use crate::db::repositories::{
    accounts as account_repo, categories, category_groups,
    recurring_transactions as recurring_rule_repo, transactions as txn_repo,
};
use crate::domain::loan_interest as loan_interest_domain;
use crate::domain::timestamps::{now_iso, today_local};
use crate::domain::transactions::STARTING_BALANCE_PAYEE;
use crate::errors::AppError;
use crate::types::dto::{
    AccountDeletionInfoDto, AccountDto, BalanceDetailsDto, CreateAccountInput, TransactionDto,
    UpdateAccountInput,
};
use crate::types::enums::{AccountType, TransferType};
use crate::types::ids::new_id;
use crate::types::system_category::SystemCategory;

pub fn create_account(
    conn: &mut Connection,
    ledger_id: &str,
    input: CreateAccountInput,
) -> Result<AccountDto, AppError> {
    let tx = conn
        .transaction()
        .map_err(|e| AppError::StorageError(e.to_string()))?;
    let (account, _) = create_account_in_tx(&tx, ledger_id, input, None)?;
    tx.commit()
        .map_err(|e| AppError::StorageError(e.to_string()))?;
    Ok(account)
}

/// Creates the account and its Starting Balance row on `conn` without
/// committing, so MCP can preview it inside a rolled-back transaction.
/// `opening_date` (YYYY-MM-DD) dates the Starting Balance row; it defaults to
/// today, which is what the app always uses. Returns the account and its
/// Starting Balance row.
pub(crate) fn create_account_in_tx(
    conn: &Connection,
    ledger_id: &str,
    input: CreateAccountInput,
    opening_date: Option<&str>,
) -> Result<(AccountDto, TransactionDto), AppError> {
    let opening_date = match opening_date {
        Some(date) => {
            crate::domain::transactions::validate_date_format(date)?;
            date.to_string()
        }
        None => today_local().format("%Y-%m-%d").to_string(),
    };
    let name = input.name.trim().to_string();
    if name.is_empty() {
        return Err(AppError::validation("Account name is required"));
    }

    let account_type = AccountType::parse(&input.account_type)?;

    if account_type.requires_transfer_category() && input.transfer_category_id.is_none() {
        return Err(AppError::validation(format!(
            "{account_type} accounts require a transfer_category_id",
        )));
    }
    if !account_type.requires_transfer_category() && input.transfer_category_id.is_some() {
        return Err(AppError::validation(format!(
            "{account_type} accounts must not have a transfer_category_id",
        )));
    }

    if let Some(ref cat_id) = input.transfer_category_id {
        let cat = categories::get(conn, cat_id)?;
        if cat.ledger_id != ledger_id {
            return Err(AppError::validation(
                "Transfer category must belong to the same ledger",
            ));
        }
        let group = category_groups::get(conn, &cat.group_id)?;
        if cat.is_system_category || group.is_system_category_group {
            return Err(AppError::validation(
                "Transfer category must be a user category",
            ));
        }
        if cat.is_hidden || group.is_hidden {
            return Err(AppError::validation("Transfer category must be visible"));
        }
    }

    let opening = input.opening_balance_minor.unwrap_or(0);
    let now = now_iso();
    let account = AccountDto {
        id: new_id(),
        ledger_id: ledger_id.to_string(),
        name,
        account_type: input.account_type.clone(),
        closed_at: None,
        transfer_category_id: input.transfer_category_id,
        current_balance_minor: Some(opening),
        created_at: now.clone(),
        updated_at: now.clone(),
    };

    account_repo::insert(conn, &account)?;
    let starting = create_starting_balance_transaction(conn, &account, opening, &opening_date, &now)?;
    // A backdated Starting Balance can fall in a month that already has
    // budget rows; the app's today-dated row recalculates the same way.
    crate::domain::transactions::recalculate_budget_for_transaction(conn, ledger_id, &starting)?;

    Ok((account, starting))
}

fn create_starting_balance_transaction(
    conn: &Connection,
    account: &AccountDto,
    amount_minor: i64,
    date: &str,
    now: &str,
) -> Result<TransactionDto, AppError> {
    let acct_type = AccountType::parse(&account.account_type)
        .expect("account_type already validated at creation");
    let system_category = if acct_type.is_budget_account() {
        SystemCategory::Inflow
    } else {
        SystemCategory::AssetAdjustment
    };
    let category = categories::find_system_category(conn, &account.ledger_id, system_category)?;

    let budget_impact = acct_type.is_budget_account();

    let txn = TransactionDto {
        id: new_id(),
        ledger_id: account.ledger_id.clone(),
        account_id: account.id.clone(),
        category_id: Some(category.id),
        category_has_value: true,
        payee: STARTING_BALANCE_PAYEE.to_string(),
        memo: Some("Initial account balance".to_string()),
        amount_minor,
        date: date.to_string(),
        transfer_pair_id: None,
        transfer_account_id: None,
        transfer_type: None,
        budget_impact,
        running_balance_minor: amount_minor,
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
        created_at: now.to_string(),
        updated_at: now.to_string(),
    };
    txn_repo::insert(conn, &txn)?;
    Ok(txn)
}

pub fn update_account(
    conn: &Connection,
    id: &str,
    input: UpdateAccountInput,
) -> Result<AccountDto, AppError> {
    let mut account = account_repo::get(conn, id)?;
    let mut name_changed = false;

    if let Some(ref name) = input.name {
        let name = name.trim().to_string();
        if name.is_empty() {
            return Err(AppError::validation("Account name is required"));
        }
        if account.name != name {
            account.name = name;
            name_changed = true;
        }
    }

    account.updated_at = now_iso();
    account_repo::update(conn, &account)?;
    if name_changed {
        refresh_transfer_payees_for_account(conn, &account.id)?;
    }
    Ok(account)
}

fn refresh_transfer_payees_for_account(
    conn: &Connection,
    account_id: &str,
) -> Result<(), AppError> {
    let mut stmt = conn.prepare(
        "SELECT id FROM transactions
         WHERE transfer_pair_id IS NOT NULL
           AND (account_id = ?1 OR transfer_account_id = ?1)",
    )?;
    let txn_ids: Vec<String> = stmt
        .query_map([account_id], |row| row.get(0))?
        .collect::<Result<Vec<_>, _>>()?;

    for txn_id in txn_ids {
        let mut txn = txn_repo::get(conn, &txn_id)?;
        let transfer_type = match txn.transfer_type.as_deref() {
            Some(value) => TransferType::parse(value)?,
            None => continue,
        };
        let transfer_account_id = match txn.transfer_account_id.as_deref() {
            Some(value) => value,
            None => continue,
        };

        let account = account_repo::get(conn, &txn.account_id)?;
        let transfer_account = account_repo::get(conn, transfer_account_id)?;

        txn.payee = if txn.amount_minor < 0 {
            let (outflow_payee, _) =
                transfer_type.payee_format(&account.name, &transfer_account.name);
            outflow_payee
        } else {
            let (_, inflow_payee) =
                transfer_type.payee_format(&transfer_account.name, &account.name);
            inflow_payee
        };
        txn.updated_at = now_iso();
        txn_repo::update(conn, &txn)?;
    }

    Ok(())
}

pub fn balance_details(conn: &Connection, id: &str) -> Result<BalanceDetailsDto, AppError> {
    // Verify account exists
    account_repo::get(conn, id)?;
    let balance = txn_repo::account_balance(conn, id)?;
    Ok(BalanceDetailsDto {
        balance_minor: balance,
    })
}

pub fn account_deletion_info(
    conn: &Connection,
    id: &str,
) -> Result<AccountDeletionInfoDto, AppError> {
    account_repo::get(conn, id)?;
    let (transaction_count, paired_transaction_count) =
        txn_repo::account_deletion_counts(conn, id)?;
    let recurring_rule_count = recurring_rule_repo::count_for_account(conn, id)?;

    Ok(AccountDeletionInfoDto {
        transaction_count,
        paired_transaction_count,
        recurring_rule_count,
    })
}

pub fn delete_account(conn: &mut Connection, id: &str) -> Result<(), AppError> {
    let tx = conn
        .transaction()
        .map_err(|error| AppError::StorageError(error.to_string()))?;

    // Resolve the account and its dependencies inside the transaction. The
    // preview is intentionally informative only and must not authorize a
    // stale deletion set.
    account_repo::get(&tx, id)?;
    let effects = txn_repo::account_deletion_effects(&tx, id)?;
    let (affected_account_dates, affected_category_months) =
        reduce_account_deletion_effects(id, &effects)?;

    // Removing a recurring rule cascades to its occurrences and clears links
    // from any unexpected surviving historical transactions.
    recurring_rule_repo::delete_for_account(&tx, id)?;
    txn_repo::delete_account_transaction_set(&tx, id)?;

    for (account_id, date) in affected_account_dates {
        let from_date = date.format("%Y-%m-%d").to_string();
        crate::domain::running_balances::recalculate(&tx, &account_id, Some(&from_date))?;
    }
    for ((ledger_id, category_id), (year, month)) in affected_category_months {
        crate::domain::budgets::recalculate_from(&tx, &ledger_id, &category_id, year, month)?;
    }

    account_repo::delete(&tx, id)?;
    tx.commit()
        .map_err(|error| AppError::StorageError(error.to_string()))?;
    Ok(())
}

type AffectedAccountDates = BTreeMap<String, NaiveDate>;
type AffectedCategoryMonths = BTreeMap<(String, String), (i32, i32)>;

fn reduce_account_deletion_effects(
    deleted_account_id: &str,
    effects: &[txn_repo::AccountDeletionEffect],
) -> Result<(AffectedAccountDates, AffectedCategoryMonths), AppError> {
    let mut affected_account_dates = BTreeMap::new();
    let mut affected_category_months = BTreeMap::new();

    for effect in effects {
        let date = NaiveDate::parse_from_str(&effect.date, "%Y-%m-%d").map_err(|_| {
            AppError::validation(
                "Cannot permanently delete this account because a transaction has an invalid date",
            )
        })?;

        if effect.account_id != deleted_account_id {
            let earliest_date = affected_account_dates
                .entry(effect.account_id.clone())
                .or_insert(date);
            if date < *earliest_date {
                *earliest_date = date;
            }
        }

        if effect.budget_impact {
            if let Some(category_id) = effect.category_id.as_ref() {
                let period = (date.year(), date.month() as i32);
                let earliest_month = affected_category_months
                    .entry((effect.ledger_id.clone(), category_id.clone()))
                    .or_insert(period);
                if period < *earliest_month {
                    *earliest_month = period;
                }
            }
        }
    }

    Ok((affected_account_dates, affected_category_months))
}

pub fn close_account(conn: &Connection, id: &str) -> Result<AccountDto, AppError> {
    let mut account = account_repo::get(conn, id)?;
    if account.closed_at.is_some() {
        return Err(AppError::conflict("Account is already closed"));
    }
    let now = now_iso();
    account.closed_at = Some(now.clone());
    account.updated_at = now;
    account_repo::update(conn, &account)?;
    // Closing a loan is an explicit automation boundary. Keep its settings
    // and generated history for audit, but stop future materialization; a
    // later reopen requires the user to enable automation deliberately.
    if account.account_type == "loan" && loan_interest_domain::get_settings(conn, id).is_ok() {
        let _ = loan_interest_domain::update_settings(
            conn,
            id,
            crate::types::dto::UpdateLoanInterestSettingsInput {
                accrual_start_date: None,
                payee: None,
                enabled: Some(false),
            },
        )?;
    }
    Ok(account)
}

pub fn reopen_account(conn: &Connection, id: &str) -> Result<AccountDto, AppError> {
    let mut account = account_repo::get(conn, id)?;
    if account.closed_at.is_none() {
        return Err(AppError::conflict("Account is not closed"));
    }
    let now = now_iso();
    account.closed_at = None;
    account.updated_at = now;
    account_repo::update(conn, &account)?;
    Ok(account)
}

#[cfg(test)]
#[allow(clippy::inconsistent_digit_grouping)]
mod tests {
    use super::*;
    use crate::db::connection::open_test_connection;
    use crate::db::repositories::{
        budgets as budget_repo, recurring_occurrences, recurring_transactions,
    };
    use crate::domain::ledgers::create_ledger;
    use crate::domain::{budgets as budget_domain, transactions as transaction_domain, transfers};
    use crate::types::dto::{
        CreateLedgerInput, CreateTransactionInput, CreateTransferInput, RecurringOccurrenceDto,
        RecurringRuleDto,
    };

    fn setup() -> (rusqlite::Connection, String) {
        let mut conn = open_test_connection();
        let ledger = create_ledger(
            &mut conn,
            CreateLedgerInput {
                name: "Test".to_string(),
                description: None,
                currency: None,
                date_format: None,
                number_format: None,
            },
        )
        .unwrap();
        (conn, ledger.id)
    }

    fn user_category_id(conn: &Connection, ledger_id: &str, name: &str) -> String {
        categories::list(conn, ledger_id)
            .unwrap()
            .into_iter()
            .find(|category| category.name == name && !category.is_system_category)
            .unwrap_or_else(|| panic!("expected user category {name}"))
            .id
    }

    fn recurring_rule(
        id: &str,
        ledger_id: &str,
        rule_kind: &str,
        source_account_id: &str,
        destination_account_id: Option<&str>,
        stopped_at: Option<&str>,
    ) -> RecurringRuleDto {
        let is_transfer = rule_kind == "transfer";
        RecurringRuleDto {
            id: id.to_string(),
            ledger_id: ledger_id.to_string(),
            rule_kind: rule_kind.to_string(),
            source_account_id: source_account_id.to_string(),
            destination_account_id: destination_account_id.map(str::to_string),
            category_id: None,
            payee: if is_transfer {
                String::new()
            } else {
                "Recurring test".to_string()
            },
            memo: None,
            amount_minor: if is_transfer { 1_000 } else { -1_000 },
            start_date: "2026-01-10".to_string(),
            next_date: "2026-01-10".to_string(),
            interval_count: 1,
            interval_unit: "month".to_string(),
            anchor_day: 10,
            anchor_is_month_end: false,
            end_date: None,
            stopped_at: stopped_at.map(str::to_string),
            revision: 1,
            source_account_name: None,
            destination_account_name: None,
            category_display: None,
            source_account_is_closed: None,
            destination_account_is_closed: None,
            created_at: "2026-01-01T00:00:00Z".to_string(),
            updated_at: "2026-01-01T00:00:00Z".to_string(),
        }
    }

    fn insert_raw_transfer_row(
        conn: &Connection,
        id: &str,
        ledger_id: &str,
        account_id: &str,
        transfer_account_id: &str,
        transfer_pair_id: &str,
    ) {
        conn.execute(
            "INSERT INTO transactions (
                id, ledger_id, account_id, payee, amount_minor, date,
                transfer_pair_id, transfer_account_id, transfer_type,
                budget_impact, running_balance_minor, created_at, updated_at
             ) VALUES (?1, ?2, ?3, 'Malformed transfer', 1000, '2026-01-15',
                ?4, ?5, 'regular_transfer', 0, 0, '2026-01-01T00:00:00Z',
                '2026-01-01T00:00:00Z')",
            rusqlite::params![
                id,
                ledger_id,
                account_id,
                transfer_pair_id,
                transfer_account_id,
            ],
        )
        .unwrap();
    }

    #[test]
    fn test_create_cash_account() {
        let (mut conn, ledger_id) = setup();
        let account = create_account(
            &mut conn,
            &ledger_id,
            CreateAccountInput {
                name: "Checking".to_string(),
                account_type: "cash".to_string(),
                transfer_category_id: None,
                opening_balance_minor: Some(100_00),
            },
        )
        .unwrap();

        assert_eq!(account.name, "Checking");
        assert_eq!(account.account_type, "cash");
        assert!(account.transfer_category_id.is_none());

        let txns = txn_repo::list_by_account(&conn, &ledger_id, &account.id).unwrap();
        assert_eq!(txns.len(), 1);
        assert_eq!(txns[0].amount_minor, 100_00);
        assert!(txns[0].budget_impact);
        assert_eq!(txns[0].payee, "Starting Balance");
        // Local day, like the rows the user adds next (not the UTC timestamp's day).
        assert_eq!(txns[0].date, today_local().format("%Y-%m-%d").to_string());
    }

    #[test]
    fn test_create_loan_account_requires_transfer_category() {
        let (mut conn, ledger_id) = setup();
        let result = create_account(
            &mut conn,
            &ledger_id,
            CreateAccountInput {
                name: "Mortgage".to_string(),
                account_type: "loan".to_string(),
                transfer_category_id: None,
                opening_balance_minor: None,
            },
        );
        assert!(result.is_err());
    }

    #[test]
    fn test_create_tracking_account_requires_transfer_category() {
        let (mut conn, ledger_id) = setup();
        let result = create_account(
            &mut conn,
            &ledger_id,
            CreateAccountInput {
                name: "Brokerage".to_string(),
                account_type: "tracking".to_string(),
                transfer_category_id: None,
                opening_balance_minor: None,
            },
        );
        assert!(result.is_err());
    }

    #[test]
    fn test_create_loan_account_with_transfer_category() {
        let (mut conn, ledger_id) = setup();
        let loan_payment_id = user_category_id(&conn, &ledger_id, "Loan Payment");

        let account = create_account(
            &mut conn,
            &ledger_id,
            CreateAccountInput {
                name: "Car Loan".to_string(),
                account_type: "loan".to_string(),
                transfer_category_id: Some(loan_payment_id),
                opening_balance_minor: Some(-15000_00),
            },
        )
        .unwrap();

        assert_eq!(account.account_type, "loan");
        assert!(account.transfer_category_id.is_some());

        let txns = txn_repo::list_by_account(&conn, &ledger_id, &account.id).unwrap();
        assert_eq!(txns.len(), 1);
        assert!(!txns[0].budget_impact); // loan starting balance does NOT affect budget
    }

    #[test]
    fn test_loan_account_rejects_system_transfer_category() {
        let (mut conn, ledger_id) = setup();
        let inflow = categories::find_system_category(
            &conn,
            &ledger_id,
            crate::types::system_category::SystemCategory::Inflow,
        )
        .unwrap();

        let result = create_account(
            &mut conn,
            &ledger_id,
            CreateAccountInput {
                name: "Mortgage".to_string(),
                account_type: "loan".to_string(),
                transfer_category_id: Some(inflow.id),
                opening_balance_minor: None,
            },
        );

        assert!(result.is_err());
        assert!(result
            .unwrap_err()
            .to_string()
            .contains("Transfer category must be a user category"));
    }

    #[test]
    fn test_tracking_account_rejects_hidden_transfer_category() {
        let (mut conn, ledger_id) = setup();
        let group =
            crate::domain::categories::create_category_group(&conn, &ledger_id, "Hidden").unwrap();
        let category = crate::domain::categories::create_category(
            &conn,
            &ledger_id,
            &group.id,
            "Hidden Activity",
        )
        .unwrap();
        let hidden_category = crate::domain::categories::update_category(
            &conn,
            &category.id,
            crate::types::dto::UpdateCategoryInput {
                name: None,
                group_id: None,
                sort_order: None,
                is_hidden: Some(true),
            },
        )
        .unwrap();

        let result = create_account(
            &mut conn,
            &ledger_id,
            CreateAccountInput {
                name: "Brokerage".to_string(),
                account_type: "tracking".to_string(),
                transfer_category_id: Some(hidden_category.id),
                opening_balance_minor: None,
            },
        );

        assert!(result.is_err());
        assert!(result
            .unwrap_err()
            .to_string()
            .contains("Transfer category must be visible"));
    }

    #[test]
    fn test_loan_account_rejects_category_in_system_group() {
        let (mut conn, ledger_id) = setup();
        let groups = category_groups::list(&conn, &ledger_id).unwrap();
        let system_group = groups
            .iter()
            .find(|group| group.is_system_category_group)
            .unwrap();
        let category = crate::domain::categories::create_category(
            &conn,
            &ledger_id,
            &system_group.id,
            "System Group User Category",
        )
        .unwrap();

        let result = create_account(
            &mut conn,
            &ledger_id,
            CreateAccountInput {
                name: "Mortgage".to_string(),
                account_type: "loan".to_string(),
                transfer_category_id: Some(category.id),
                opening_balance_minor: None,
            },
        );

        assert!(result.is_err());
        assert!(result
            .unwrap_err()
            .to_string()
            .contains("Transfer category must be a user category"));
    }

    #[test]
    fn test_tracking_account_rejects_category_in_hidden_group() {
        let (mut conn, ledger_id) = setup();
        let group =
            crate::domain::categories::create_category_group(&conn, &ledger_id, "Hidden").unwrap();
        let category =
            crate::domain::categories::create_category(&conn, &ledger_id, &group.id, "Assets")
                .unwrap();
        crate::domain::categories::update_category_group(
            &conn,
            &group.id,
            crate::types::dto::UpdateCategoryGroupInput {
                name: None,
                sort_order: None,
                is_hidden: Some(true),
            },
        )
        .unwrap();

        let result = create_account(
            &mut conn,
            &ledger_id,
            CreateAccountInput {
                name: "Brokerage".to_string(),
                account_type: "tracking".to_string(),
                transfer_category_id: Some(category.id),
                opening_balance_minor: None,
            },
        );

        assert!(result.is_err());
        assert!(result
            .unwrap_err()
            .to_string()
            .contains("Transfer category must be visible"));
    }

    #[test]
    fn test_cash_account_rejects_transfer_category() {
        let (mut conn, ledger_id) = setup();
        let cats = categories::list(&conn, &ledger_id).unwrap();
        let result = create_account(
            &mut conn,
            &ledger_id,
            CreateAccountInput {
                name: "Checking".to_string(),
                account_type: "cash".to_string(),
                transfer_category_id: Some(cats[0].id.clone()),
                opening_balance_minor: None,
            },
        );
        assert!(result.is_err());
    }

    #[test]
    fn test_close_and_reopen_account() {
        let (mut conn, ledger_id) = setup();
        let account = create_account(
            &mut conn,
            &ledger_id,
            CreateAccountInput {
                name: "Savings".to_string(),
                account_type: "cash".to_string(),
                transfer_category_id: None,
                opening_balance_minor: None,
            },
        )
        .unwrap();

        let closed = close_account(&conn, &account.id).unwrap();
        assert!(closed.closed_at.is_some());

        let reopened = reopen_account(&conn, &closed.id).unwrap();
        assert!(reopened.closed_at.is_none());
    }

    #[test]
    fn test_update_account_refreshes_transfer_payees() {
        let (mut conn, ledger_id) = setup();
        let checking = create_account(
            &mut conn,
            &ledger_id,
            CreateAccountInput {
                name: "Checking".to_string(),
                account_type: "cash".to_string(),
                transfer_category_id: None,
                opening_balance_minor: None,
            },
        )
        .unwrap();
        let savings = create_account(
            &mut conn,
            &ledger_id,
            CreateAccountInput {
                name: "Savings".to_string(),
                account_type: "cash".to_string(),
                transfer_category_id: None,
                opening_balance_minor: None,
            },
        )
        .unwrap();

        let transfer = crate::domain::transfers::create_transfer(
            &mut conn,
            &ledger_id,
            crate::types::dto::CreateTransferInput {
                from_account_id: checking.id.clone(),
                to_account_id: savings.id.clone(),
                amount_minor: 100_00,
                date: "2025-01-15".to_string(),
                memo: None,
            },
        )
        .unwrap();

        assert_eq!(transfer.outflow_transaction.payee, "Transfer: Savings");
        assert_eq!(transfer.inflow_transaction.payee, "Transfer: Checking");

        update_account(
            &conn,
            &savings.id,
            UpdateAccountInput {
                name: Some("Emergency Fund".to_string()),
            },
        )
        .unwrap();

        let outflow = txn_repo::get(&conn, &transfer.outflow_transaction.id).unwrap();
        let inflow = txn_repo::get(&conn, &transfer.inflow_transaction.id).unwrap();
        assert_eq!(outflow.payee, "Transfer: Emergency Fund");
        assert_eq!(inflow.payee, "Transfer: Checking");
    }

    #[test]
    fn test_zero_balance_still_creates_starting_transaction() {
        let (mut conn, ledger_id) = setup();
        let account = create_account(
            &mut conn,
            &ledger_id,
            CreateAccountInput {
                name: "Empty".to_string(),
                account_type: "cash".to_string(),
                transfer_category_id: None,
                opening_balance_minor: None,
            },
        )
        .unwrap();

        let txns = txn_repo::list_by_account(&conn, &ledger_id, &account.id).unwrap();
        assert_eq!(txns.len(), 1);
        assert_eq!(txns[0].amount_minor, 0);
        assert_eq!(txns[0].payee, "Starting Balance");
    }

    #[test]
    fn test_credit_account_starting_balance_uses_inflow_category() {
        let (mut conn, ledger_id) = setup();
        let account = create_account(
            &mut conn,
            &ledger_id,
            CreateAccountInput {
                name: "Visa".to_string(),
                account_type: "credit".to_string(),
                transfer_category_id: None,
                opening_balance_minor: Some(-2000_00),
            },
        )
        .unwrap();

        let inflow = categories::find_system_category(
            &conn,
            &ledger_id,
            crate::types::system_category::SystemCategory::Inflow,
        )
        .unwrap();
        let txns = txn_repo::list_by_account(&conn, &ledger_id, &account.id).unwrap();
        assert_eq!(txns.len(), 1);
        assert_eq!(txns[0].category_id.as_deref(), Some(inflow.id.as_str()));
        assert!(txns[0].budget_impact);
        assert_eq!(txns[0].amount_minor, -2000_00);
    }

    #[test]
    fn test_tracking_account_starting_balance_uses_asset_adjustment_category() {
        let (mut conn, ledger_id) = setup();
        let group =
            crate::domain::categories::create_category_group(&conn, &ledger_id, "Assets").unwrap();
        let transfer_category = crate::domain::categories::create_category(
            &conn,
            &ledger_id,
            &group.id,
            "Brokerage Activity",
        )
        .unwrap();

        let account = create_account(
            &mut conn,
            &ledger_id,
            CreateAccountInput {
                name: "Brokerage".to_string(),
                account_type: "tracking".to_string(),
                transfer_category_id: Some(transfer_category.id),
                opening_balance_minor: Some(1300_00),
            },
        )
        .unwrap();

        let adjustment = categories::find_system_category(
            &conn,
            &ledger_id,
            crate::types::system_category::SystemCategory::AssetAdjustment,
        )
        .unwrap();
        let txns = txn_repo::list_by_account(&conn, &ledger_id, &account.id).unwrap();
        assert_eq!(txns.len(), 1);
        assert_eq!(txns[0].category_id.as_deref(), Some(adjustment.id.as_str()));
        assert!(!txns[0].budget_impact);
        assert_eq!(txns[0].amount_minor, 1300_00);
    }

    #[test]
    fn test_invalid_account_type() {
        let (mut conn, ledger_id) = setup();
        let result = create_account(
            &mut conn,
            &ledger_id,
            CreateAccountInput {
                name: "Bad".to_string(),
                account_type: "savings".to_string(),
                transfer_category_id: None,
                opening_balance_minor: None,
            },
        );
        assert!(result.is_err());
    }

    #[test]
    fn account_deletion_preview_and_delete_remove_starting_balance_transaction() {
        let (mut conn, ledger_id) = setup();
        let account = create_account(
            &mut conn,
            &ledger_id,
            CreateAccountInput {
                name: "Disposable".to_string(),
                account_type: "cash".to_string(),
                transfer_category_id: None,
                opening_balance_minor: None,
            },
        )
        .unwrap();

        let info = account_deletion_info(&conn, &account.id).unwrap();
        assert_eq!(info.transaction_count, 1);
        assert_eq!(info.paired_transaction_count, 0);
        assert_eq!(info.recurring_rule_count, 0);

        delete_account(&mut conn, &account.id).unwrap();

        assert!(account_repo::get(&conn, &account.id).is_err());
        let transaction_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM transactions WHERE account_id = ?1",
                [&account.id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(transaction_count, 0);
    }

    #[test]
    fn account_deletion_removes_transfer_pair_and_recalculates_survivors() {
        let (mut conn, ledger_id) = setup();
        let group =
            crate::domain::categories::create_category_group(&conn, &ledger_id, "Living").unwrap();
        let category =
            crate::domain::categories::create_category(&conn, &ledger_id, &group.id, "Groceries")
                .unwrap();
        let deleted_account = create_account(
            &mut conn,
            &ledger_id,
            CreateAccountInput {
                name: "Closing checking".to_string(),
                account_type: "cash".to_string(),
                transfer_category_id: None,
                opening_balance_minor: None,
            },
        )
        .unwrap();
        let surviving_account = create_account(
            &mut conn,
            &ledger_id,
            CreateAccountInput {
                name: "Savings".to_string(),
                account_type: "cash".to_string(),
                transfer_category_id: None,
                opening_balance_minor: None,
            },
        )
        .unwrap();

        let deleted_regular = transaction_domain::create_transaction(
            &mut conn,
            &ledger_id,
            CreateTransactionInput {
                account_id: deleted_account.id.clone(),
                category_id: Some(category.id.clone()),
                payee: "Groceries".to_string(),
                memo: None,
                amount_minor: -5_000,
                date: "2026-01-15".to_string(),
            },
        )
        .unwrap();
        let transfer = transfers::create_transfer(
            &mut conn,
            &ledger_id,
            CreateTransferInput {
                from_account_id: deleted_account.id.clone(),
                to_account_id: surviving_account.id.clone(),
                amount_minor: 10_000,
                date: "2026-01-10".to_string(),
                memo: None,
            },
        )
        .unwrap();
        let surviving_regular = transaction_domain::create_transaction(
            &mut conn,
            &ledger_id,
            CreateTransactionInput {
                account_id: surviving_account.id.clone(),
                category_id: None,
                payee: "Withdrawal".to_string(),
                memo: None,
                amount_minor: -2_500,
                date: "2026-01-20".to_string(),
            },
        )
        .unwrap();

        budget_domain::set_budget_amount(&mut conn, &ledger_id, &category.id, 2026, 1, 100_000)
            .unwrap();
        budget_domain::set_budget_amount(&mut conn, &ledger_id, &category.id, 2026, 2, 0).unwrap();

        let info = account_deletion_info(&conn, &deleted_account.id).unwrap();
        assert_eq!(info.transaction_count, 3);
        assert_eq!(info.paired_transaction_count, 1);

        delete_account(&mut conn, &deleted_account.id).unwrap();

        assert!(txn_repo::get(&conn, &deleted_regular.id).is_err());
        assert!(txn_repo::get(&conn, &transfer.outflow_transaction.id).is_err());
        assert!(txn_repo::get(&conn, &transfer.inflow_transaction.id).is_err());
        assert_eq!(
            txn_repo::get(&conn, &surviving_regular.id)
                .unwrap()
                .running_balance_minor,
            -2_500
        );

        let january =
            budget_repo::get_or_default(&conn, &ledger_id, &category.id, 2026, 1).unwrap();
        let february =
            budget_repo::get_or_default(&conn, &ledger_id, &category.id, 2026, 2).unwrap();
        assert_eq!(january.activity_minor, 0);
        assert_eq!(january.available_minor, 100_000);
        assert_eq!(february.available_minor, 100_000);

        let remaining_references: i64 = conn
            .query_row(
                "SELECT COUNT(*)
                 FROM transactions
                 WHERE account_id = ?1 OR transfer_account_id = ?1",
                [&deleted_account.id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(remaining_references, 0);
    }

    #[test]
    fn account_deletion_retains_loan_transfer_category() {
        let (mut conn, ledger_id) = setup();
        let group =
            crate::domain::categories::create_category_group(&conn, &ledger_id, "Loan payments")
                .unwrap();
        let transfer_category =
            crate::domain::categories::create_category(&conn, &ledger_id, &group.id, "Car payment")
                .unwrap();
        let loan = create_account(
            &mut conn,
            &ledger_id,
            CreateAccountInput {
                name: "Car loan".to_string(),
                account_type: "loan".to_string(),
                transfer_category_id: Some(transfer_category.id.clone()),
                opening_balance_minor: Some(-25_000),
            },
        )
        .unwrap();

        delete_account(&mut conn, &loan.id).unwrap();

        assert!(account_repo::get(&conn, &loan.id).is_err());
        assert_eq!(
            categories::get(&conn, &transfer_category.id).unwrap().id,
            transfer_category.id
        );
    }

    #[test]
    fn account_deletion_removes_active_and_stopped_recurring_rules_and_occurrences() {
        let (mut conn, ledger_id) = setup();
        let deleted_account = create_account(
            &mut conn,
            &ledger_id,
            CreateAccountInput {
                name: "Old checking".to_string(),
                account_type: "cash".to_string(),
                transfer_category_id: None,
                opening_balance_minor: None,
            },
        )
        .unwrap();
        let surviving_account = create_account(
            &mut conn,
            &ledger_id,
            CreateAccountInput {
                name: "New checking".to_string(),
                account_type: "cash".to_string(),
                transfer_category_id: None,
                opening_balance_minor: None,
            },
        )
        .unwrap();
        let active_rule = recurring_rule(
            "active-rule",
            &ledger_id,
            "regular",
            &deleted_account.id,
            None,
            None,
        );
        let stopped_rule = recurring_rule(
            "stopped-rule",
            &ledger_id,
            "transfer",
            &surviving_account.id,
            Some(&deleted_account.id),
            Some("2026-02-01T00:00:00Z"),
        );
        recurring_transactions::insert(&conn, &active_rule).unwrap();
        recurring_transactions::insert(&conn, &stopped_rule).unwrap();

        let active_occurrence = RecurringOccurrenceDto {
            id: "active-occurrence".to_string(),
            ledger_id: ledger_id.clone(),
            recurring_transaction_id: active_rule.id.clone(),
            scheduled_date: "2026-01-10".to_string(),
            created_at: "2026-01-01T00:00:00Z".to_string(),
        };
        let stopped_occurrence = RecurringOccurrenceDto {
            id: "stopped-occurrence".to_string(),
            ledger_id: ledger_id.clone(),
            recurring_transaction_id: stopped_rule.id.clone(),
            scheduled_date: "2026-01-10".to_string(),
            created_at: "2026-01-01T00:00:00Z".to_string(),
        };
        assert!(recurring_occurrences::insert_if_absent(&conn, &active_occurrence).unwrap());
        assert!(recurring_occurrences::insert_if_absent(&conn, &stopped_occurrence).unwrap());

        let surviving_transaction = transaction_domain::create_transaction(
            &mut conn,
            &ledger_id,
            CreateTransactionInput {
                account_id: surviving_account.id.clone(),
                category_id: None,
                payee: "Unexpected linked history".to_string(),
                memo: None,
                amount_minor: -500,
                date: "2026-01-12".to_string(),
            },
        )
        .unwrap();
        conn.execute(
            "UPDATE transactions SET recurring_occurrence_id = ?1 WHERE id = ?2",
            rusqlite::params![stopped_occurrence.id, surviving_transaction.id],
        )
        .unwrap();

        let info = account_deletion_info(&conn, &deleted_account.id).unwrap();
        assert_eq!(info.transaction_count, 1);
        assert_eq!(info.paired_transaction_count, 0);
        assert_eq!(info.recurring_rule_count, 2);

        delete_account(&mut conn, &deleted_account.id).unwrap();

        let recurring_references: i64 = conn
            .query_row(
                "SELECT COUNT(*)
                 FROM recurring_transactions
                 WHERE source_account_id = ?1 OR destination_account_id = ?1",
                [&deleted_account.id],
                |row| row.get(0),
            )
            .unwrap();
        let occurrence_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM recurring_occurrences", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(recurring_references, 0);
        assert_eq!(occurrence_count, 0);
        assert!(txn_repo::get(&conn, &surviving_transaction.id)
            .unwrap()
            .recurring_occurrence_id
            .is_none());
    }

    #[test]
    fn account_deletion_cleans_cross_ledger_reference_without_crossing_pair_id_ledgers() {
        let (mut conn, ledger_id) = setup();
        let deleted_account = create_account(
            &mut conn,
            &ledger_id,
            CreateAccountInput {
                name: "Target".to_string(),
                account_type: "cash".to_string(),
                transfer_category_id: None,
                opening_balance_minor: None,
            },
        )
        .unwrap();
        let same_ledger_account = create_account(
            &mut conn,
            &ledger_id,
            CreateAccountInput {
                name: "Untouched".to_string(),
                account_type: "cash".to_string(),
                transfer_category_id: None,
                opening_balance_minor: None,
            },
        )
        .unwrap();
        let other_ledger = create_ledger(
            &mut conn,
            CreateLedgerInput {
                name: "Other ledger".to_string(),
                description: None,
                currency: None,
                date_format: None,
                number_format: None,
            },
        )
        .unwrap();
        let external_account = create_account(
            &mut conn,
            &other_ledger.id,
            CreateAccountInput {
                name: "External source".to_string(),
                account_type: "cash".to_string(),
                transfer_category_id: None,
                opening_balance_minor: None,
            },
        )
        .unwrap();
        let external_pair_account = create_account(
            &mut conn,
            &other_ledger.id,
            CreateAccountInput {
                name: "External pair".to_string(),
                account_type: "cash".to_string(),
                transfer_category_id: None,
                opening_balance_minor: None,
            },
        )
        .unwrap();

        let pair_id = "duplicated-pair-id";
        insert_raw_transfer_row(
            &conn,
            "external-seed",
            &other_ledger.id,
            &external_account.id,
            &deleted_account.id,
            pair_id,
        );
        insert_raw_transfer_row(
            &conn,
            "external-pair",
            &other_ledger.id,
            &external_pair_account.id,
            &external_account.id,
            pair_id,
        );
        insert_raw_transfer_row(
            &conn,
            "same-pair-id-other-ledger",
            &ledger_id,
            &same_ledger_account.id,
            &same_ledger_account.id,
            pair_id,
        );

        let info = account_deletion_info(&conn, &deleted_account.id).unwrap();
        assert_eq!(info.transaction_count, 1);
        assert_eq!(info.paired_transaction_count, 2);

        delete_account(&mut conn, &deleted_account.id).unwrap();

        let external_rows: i64 = conn
            .query_row(
                "SELECT COUNT(*)
                 FROM transactions
                 WHERE id IN ('external-seed', 'external-pair')",
                [],
                |row| row.get(0),
            )
            .unwrap();
        let unrelated_row: i64 = conn
            .query_row(
                "SELECT COUNT(*)
                 FROM transactions
                 WHERE id = 'same-pair-id-other-ledger'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(external_rows, 0);
        assert_eq!(unrelated_row, 1);
    }

    #[test]
    fn account_deletion_rejects_malformed_dates_without_mutating_data() {
        let (mut conn, ledger_id) = setup();
        let account = create_account(
            &mut conn,
            &ledger_id,
            CreateAccountInput {
                name: "Malformed history".to_string(),
                account_type: "cash".to_string(),
                transfer_category_id: None,
                opening_balance_minor: None,
            },
        )
        .unwrap();
        conn.execute(
            "UPDATE transactions SET date = 'not-a-date' WHERE account_id = ?1",
            [&account.id],
        )
        .unwrap();

        let error = delete_account(&mut conn, &account.id).unwrap_err();
        assert!(error.to_string().contains("invalid date"));
        assert!(account_repo::get(&conn, &account.id).is_ok());
        let transaction_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM transactions WHERE account_id = ?1",
                [&account.id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(transaction_count, 1);
    }

    #[test]
    fn account_deletion_rolls_back_dependencies_and_recalculations_on_late_failure() {
        let (mut conn, ledger_id) = setup();
        let group = crate::domain::categories::create_category_group(
            &conn,
            &ledger_id,
            "Rollback category group",
        )
        .unwrap();
        let category = crate::domain::categories::create_category(
            &conn,
            &ledger_id,
            &group.id,
            "Rollback category",
        )
        .unwrap();
        let deleted_account = create_account(
            &mut conn,
            &ledger_id,
            CreateAccountInput {
                name: "Delete later".to_string(),
                account_type: "cash".to_string(),
                transfer_category_id: None,
                opening_balance_minor: None,
            },
        )
        .unwrap();
        let surviving_account = create_account(
            &mut conn,
            &ledger_id,
            CreateAccountInput {
                name: "Keep".to_string(),
                account_type: "cash".to_string(),
                transfer_category_id: None,
                opening_balance_minor: None,
            },
        )
        .unwrap();
        transaction_domain::create_transaction(
            &mut conn,
            &ledger_id,
            CreateTransactionInput {
                account_id: deleted_account.id.clone(),
                category_id: Some(category.id.clone()),
                payee: "Rollback spend".to_string(),
                memo: None,
                amount_minor: -4_000,
                date: "2026-01-15".to_string(),
            },
        )
        .unwrap();
        transfers::create_transfer(
            &mut conn,
            &ledger_id,
            CreateTransferInput {
                from_account_id: deleted_account.id.clone(),
                to_account_id: surviving_account.id.clone(),
                amount_minor: 8_000,
                date: "2026-01-10".to_string(),
                memo: None,
            },
        )
        .unwrap();
        let surviving_transaction = transaction_domain::create_transaction(
            &mut conn,
            &ledger_id,
            CreateTransactionInput {
                account_id: surviving_account.id.clone(),
                category_id: None,
                payee: "Keep history".to_string(),
                memo: None,
                amount_minor: -500,
                date: "2026-01-20".to_string(),
            },
        )
        .unwrap();
        budget_domain::set_budget_amount(&mut conn, &ledger_id, &category.id, 2026, 1, 50_000)
            .unwrap();

        let rule = recurring_rule(
            "rollback-rule",
            &ledger_id,
            "regular",
            &deleted_account.id,
            None,
            None,
        );
        recurring_transactions::insert(&conn, &rule).unwrap();
        let occurrence = RecurringOccurrenceDto {
            id: "rollback-occurrence".to_string(),
            ledger_id: ledger_id.clone(),
            recurring_transaction_id: rule.id.clone(),
            scheduled_date: "2026-01-10".to_string(),
            created_at: "2026-01-01T00:00:00Z".to_string(),
        };
        assert!(recurring_occurrences::insert_if_absent(&conn, &occurrence).unwrap());

        let deleted_transaction_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM transactions WHERE account_id = ?1",
                [&deleted_account.id],
                |row| row.get(0),
            )
            .unwrap();
        let total_transaction_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM transactions", [], |row| row.get(0))
            .unwrap();
        let recurring_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM recurring_transactions", [], |row| {
                row.get(0)
            })
            .unwrap();
        let occurrence_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM recurring_occurrences", [], |row| {
                row.get(0)
            })
            .unwrap();
        let budget_before =
            budget_repo::get_or_default(&conn, &ledger_id, &category.id, 2026, 1).unwrap();
        let survivor_balance_before =
            txn_repo::account_balance(&conn, &surviving_account.id).unwrap();
        let survivor_running_balance_before = txn_repo::get(&conn, &surviving_transaction.id)
            .unwrap()
            .running_balance_minor;

        conn.execute_batch(&format!(
            "CREATE TRIGGER fail_account_delete
             BEFORE DELETE ON accounts
             WHEN OLD.id = '{}'
             BEGIN
                 SELECT RAISE(ABORT, 'forced account deletion failure');
             END;",
            deleted_account.id
        ))
        .unwrap();

        let error = delete_account(&mut conn, &deleted_account.id).unwrap_err();
        assert!(error
            .to_string()
            .contains("forced account deletion failure"));

        assert!(account_repo::get(&conn, &deleted_account.id).is_ok());
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM transactions WHERE account_id = ?1",
                [&deleted_account.id],
                |row| row.get::<_, i64>(0),
            )
            .unwrap(),
            deleted_transaction_count
        );
        assert_eq!(
            conn.query_row("SELECT COUNT(*) FROM transactions", [], |row| row
                .get::<_, i64>(0))
                .unwrap(),
            total_transaction_count
        );
        assert_eq!(
            conn.query_row("SELECT COUNT(*) FROM recurring_transactions", [], |row| row
                .get::<_, i64>(0),)
                .unwrap(),
            recurring_count
        );
        assert_eq!(
            conn.query_row("SELECT COUNT(*) FROM recurring_occurrences", [], |row| {
                row.get::<_, i64>(0)
            })
            .unwrap(),
            occurrence_count
        );

        let budget_after =
            budget_repo::get_or_default(&conn, &ledger_id, &category.id, 2026, 1).unwrap();
        assert_eq!(budget_after.activity_minor, budget_before.activity_minor);
        assert_eq!(budget_after.available_minor, budget_before.available_minor);
        assert_eq!(
            txn_repo::account_balance(&conn, &surviving_account.id).unwrap(),
            survivor_balance_before
        );
        assert_eq!(
            txn_repo::get(&conn, &surviving_transaction.id)
                .unwrap()
                .running_balance_minor,
            survivor_running_balance_before
        );
    }
}
