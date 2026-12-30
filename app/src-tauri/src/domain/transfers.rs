use rusqlite::Connection;

use crate::db::repositories::{accounts, categories, transactions as txn_repo};
use crate::domain::timestamps::now_iso;
use crate::errors::AppError;
use crate::types::dto::{AccountDto, CreateTransferInput, TransactionDto};
use crate::types::enums::{AccountType, CategorySource, TransferType};
use crate::types::ids::new_id;

pub struct TransferResult {
    pub outflow_transaction: TransactionDto,
    pub inflow_transaction: TransactionDto,
    pub transfer_pair_id: String,
    pub transfer_type: String,
}

pub fn build_transfer_transactions(
    conn: &Connection,
    ledger_id: &str,
    input: &CreateTransferInput,
) -> Result<TransferResult, AppError> {
    let from_account = accounts::get(conn, &input.from_account_id)?;
    let to_account = accounts::get(conn, &input.to_account_id)?;

    // Validations
    if from_account.ledger_id != ledger_id || to_account.ledger_id != ledger_id {
        return Err(AppError::validation("Accounts must belong to this ledger"));
    }
    if input.amount_minor <= 0 {
        return Err(AppError::validation("Amount must be positive"));
    }
    if from_account.id == to_account.id {
        return Err(AppError::validation("Cannot transfer to the same account"));
    }
    if from_account.closed_at.is_some() {
        return Err(AppError::validation("Cannot transfer from closed account"));
    }
    if to_account.closed_at.is_some() {
        return Err(AppError::validation("Cannot transfer to closed account"));
    }

    if input.date.is_empty() {
        return Err(AppError::validation("Date is required"));
    }
    chrono::NaiveDate::parse_from_str(&input.date, "%Y-%m-%d").map_err(|_| {
        AppError::validation(format!(
            "Invalid date format: '{}'. Expected YYYY-MM-DD",
            input.date
        ))
    })?;

    let from_type = AccountType::parse(&from_account.account_type)?;
    let to_type = AccountType::parse(&to_account.account_type)?;
    let transfer_type = TransferType::detect(from_type, to_type);

    // Validate transfer category requirements based on category_sources
    let (out_src, in_src) = transfer_type.category_sources();
    validate_category_source(conn, ledger_id, &from_account, &to_account, out_src)?;
    validate_category_source(conn, ledger_id, &from_account, &to_account, in_src)?;

    let transfer_pair_id = new_id();
    let now = now_iso();
    let date = &input.date;
    let amount = input.amount_minor;

    // Resolve categories
    let transfer_cat = categories::find_system_category(
        conn,
        ledger_id,
        crate::types::system_category::SystemCategory::Transfer,
    )?;
    let out_cat = resolve_category(&from_account, &to_account, out_src, &transfer_cat.id);
    let in_cat = resolve_category(&from_account, &to_account, in_src, &transfer_cat.id);

    // Get behavior from the enum
    let (out_budget, in_budget) = transfer_type.budget_impact();
    let (out_payee, in_payee) = transfer_type.payee_format(&from_account.name, &to_account.name);
    let tt_str = transfer_type.to_string();

    let outflow = TransactionDto {
        id: new_id(),
        ledger_id: ledger_id.to_string(),
        account_id: from_account.id.clone(),
        category_id: Some(out_cat),
        category_has_value: true,
        payee: out_payee,
        memo: input.memo.clone(),
        amount_minor: -amount.abs(),
        date: date.to_string(),
        transfer_pair_id: Some(transfer_pair_id.clone()),
        transfer_account_id: Some(to_account.id.clone()),
        transfer_type: Some(tt_str.clone()),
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

    let inflow = TransactionDto {
        id: new_id(),
        ledger_id: ledger_id.to_string(),
        account_id: to_account.id.clone(),
        category_id: Some(in_cat),
        category_has_value: true,
        payee: in_payee,
        memo: input.memo.clone(),
        amount_minor: amount.abs(),
        date: date.to_string(),
        transfer_pair_id: Some(transfer_pair_id.clone()),
        transfer_account_id: Some(from_account.id.clone()),
        transfer_type: Some(tt_str),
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
        updated_at: now,
    };

    Ok(TransferResult {
        outflow_transaction: outflow,
        inflow_transaction: inflow,
        transfer_pair_id,
        transfer_type: transfer_type.to_string(),
    })
}

pub fn create_transfer(
    conn: &mut Connection,
    ledger_id: &str,
    input: CreateTransferInput,
) -> Result<TransferResult, AppError> {
    let tx = conn
        .transaction()
        .map_err(|e| AppError::StorageError(e.to_string()))?;
    let result = insert_transfer(&tx, ledger_id, &input, None)?;
    let date = result.outflow_transaction.date.clone();

    crate::domain::running_balances::recalculate(
        &tx,
        &result.outflow_transaction.account_id,
        Some(&date),
    )?;
    crate::domain::running_balances::recalculate(
        &tx,
        &result.inflow_transaction.account_id,
        Some(&date),
    )?;

    let (y, m) = crate::domain::transactions::parse_year_month(&date);
    if result.outflow_transaction.budget_impact {
        if let Some(ref cat_id) = result.outflow_transaction.category_id {
            crate::domain::budgets::recalculate_from(&tx, ledger_id, cat_id, y, m)?;
        }
    }
    if result.inflow_transaction.budget_impact {
        if let Some(ref cat_id) = result.inflow_transaction.category_id {
            crate::domain::budgets::recalculate_from(&tx, ledger_id, cat_id, y, m)?;
        }
    }

    let outflow_id = result.outflow_transaction.id.clone();
    let inflow_id = result.inflow_transaction.id.clone();
    let transfer_pair_id = result.transfer_pair_id;
    let transfer_type = result.transfer_type;

    tx.commit()
        .map_err(|e| AppError::StorageError(e.to_string()))?;

    Ok(TransferResult {
        outflow_transaction: txn_repo::get(conn, &outflow_id)?,
        inflow_transaction: txn_repo::get(conn, &inflow_id)?,
        transfer_pair_id,
        transfer_type,
    })
}

pub(crate) fn insert_transfer(
    conn: &Connection,
    ledger_id: &str,
    input: &CreateTransferInput,
    recurring_occurrence_id: Option<String>,
) -> Result<TransferResult, AppError> {
    let mut result = build_transfer_transactions(conn, ledger_id, input)?;
    result.outflow_transaction.recurring_occurrence_id = recurring_occurrence_id.clone();
    result.inflow_transaction.recurring_occurrence_id = recurring_occurrence_id;
    txn_repo::insert(conn, &result.outflow_transaction)?;
    txn_repo::insert(conn, &result.inflow_transaction)?;
    Ok(result)
}

fn resolve_category(
    from: &AccountDto,
    to: &AccountDto,
    source: CategorySource,
    system_transfer_id: &str,
) -> String {
    match source {
        CategorySource::SystemTransfer => system_transfer_id.to_string(),
        CategorySource::FromTransferCategory => from
            .transfer_category_id
            .as_ref()
            .expect("validated")
            .clone(),
        CategorySource::ToTransferCategory => {
            to.transfer_category_id.as_ref().expect("validated").clone()
        }
    }
}

fn validate_category_source(
    conn: &Connection,
    ledger_id: &str,
    from: &AccountDto,
    to: &AccountDto,
    source: CategorySource,
) -> Result<(), AppError> {
    let account = match source {
        CategorySource::SystemTransfer => return Ok(()),
        CategorySource::FromTransferCategory => from,
        CategorySource::ToTransferCategory => to,
    };
    let cat_id = account.transfer_category_id.as_ref().ok_or_else(|| {
        AppError::validation(format!(
            "{} account '{}' must have a transfer category",
            account.account_type, account.name
        ))
    })?;
    let cat = categories::get(conn, cat_id)?;
    if cat.ledger_id != ledger_id {
        return Err(AppError::validation(
            "Transfer category does not belong to this ledger",
        ));
    }
    Ok(())
}

#[cfg(test)]
pub(crate) mod tests_support {
    use crate::domain::accounts::create_account;
    use crate::domain::categories::{create_category, create_category_group};
    use crate::types::dto::CreateAccountInput;
    use rusqlite::Connection;

    /// Create a `loan` or `tracking` account (these require a transfer category).
    pub(crate) fn create_account_with_transfer_category(
        conn: &mut Connection, ledger_id: &str, account_type: &str,
    ) -> String {
        let group = create_category_group(conn, ledger_id, "Support Group").unwrap();
        let cat = create_category(conn, ledger_id, &group.id, "Support Fund").unwrap();
        create_account(conn, ledger_id, CreateAccountInput {
            name: format!("Support {account_type}"),
            account_type: account_type.into(),
            transfer_category_id: Some(cat.id),
            opening_balance_minor: None,
        }).unwrap().id
    }
}

#[cfg(test)]
#[allow(clippy::inconsistent_digit_grouping)]
mod tests {
    use super::*;
    use crate::db::connection::open_test_connection;
    use crate::domain::accounts::create_account;
    use crate::domain::categories::create_category;
    use crate::domain::categories::create_category_group;
    use crate::domain::ledgers::create_ledger;
    use crate::types::dto::{CreateAccountInput, CreateLedgerInput};

    fn setup() -> (Connection, String) {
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
        (conn, ledger.id)
    }

    fn make_cash(conn: &mut Connection, lid: &str, name: &str) -> String {
        create_account(
            conn,
            lid,
            CreateAccountInput {
                name: name.into(),
                account_type: "cash".into(),
                transfer_category_id: None,
                opening_balance_minor: None,
            },
        )
        .unwrap()
        .id
    }

    fn make_credit(conn: &mut Connection, lid: &str, name: &str) -> String {
        create_account(
            conn,
            lid,
            CreateAccountInput {
                name: name.into(),
                account_type: "credit".into(),
                transfer_category_id: None,
                opening_balance_minor: None,
            },
        )
        .unwrap()
        .id
    }

    fn make_loan(conn: &mut Connection, lid: &str, name: &str) -> String {
        let group = create_category_group(conn, lid, "Loan Payments").unwrap();
        let cat = create_category(conn, lid, &group.id, &format!("{name} Fund")).unwrap();
        create_account(
            conn,
            lid,
            CreateAccountInput {
                name: name.into(),
                account_type: "loan".into(),
                transfer_category_id: Some(cat.id),
                opening_balance_minor: None,
            },
        )
        .unwrap()
        .id
    }

    fn make_tracking(conn: &mut Connection, lid: &str, name: &str) -> String {
        let group = create_category_group(conn, lid, "Investments").unwrap();
        let cat = create_category(conn, lid, &group.id, &format!("{name} Fund")).unwrap();
        create_account(
            conn,
            lid,
            CreateAccountInput {
                name: name.into(),
                account_type: "tracking".into(),
                transfer_category_id: Some(cat.id),
                opening_balance_minor: None,
            },
        )
        .unwrap()
        .id
    }

    #[test]
    fn test_regular_transfer() {
        let (mut conn, lid) = setup();
        let a1 = make_cash(&mut conn, &lid, "Checking");
        let a2 = make_cash(&mut conn, &lid, "Savings");

        let r = create_transfer(
            &mut conn,
            &lid,
            CreateTransferInput {
                from_account_id: a1,
                to_account_id: a2,
                amount_minor: 500_00,
                date: "2024-06-15".into(),
                memo: None,
            },
        )
        .unwrap();

        assert_eq!(r.transfer_type, "regular_transfer");
        assert!(!r.outflow_transaction.budget_impact);
        assert!(!r.inflow_transaction.budget_impact);
        assert_eq!(r.outflow_transaction.amount_minor, -500_00);
        assert_eq!(r.inflow_transaction.amount_minor, 500_00);
    }

    #[test]
    fn test_loan_payment() {
        let (mut conn, lid) = setup();
        let cash = make_cash(&mut conn, &lid, "Checking");
        let loan = make_loan(&mut conn, &lid, "Mortgage");

        let r = create_transfer(
            &mut conn,
            &lid,
            CreateTransferInput {
                from_account_id: cash,
                to_account_id: loan,
                amount_minor: 1500_00,
                date: "2024-06-01".into(),
                memo: None,
            },
        )
        .unwrap();

        assert_eq!(r.transfer_type, "loan_payment");
        assert!(r.outflow_transaction.budget_impact); // cash side: true
        assert!(!r.inflow_transaction.budget_impact); // loan side: false
    }

    #[test]
    fn test_loan_draw() {
        let (mut conn, lid) = setup();
        let loan = make_loan(&mut conn, &lid, "HELOC");
        let cash = make_cash(&mut conn, &lid, "Checking");

        let r = create_transfer(
            &mut conn,
            &lid,
            CreateTransferInput {
                from_account_id: loan,
                to_account_id: cash,
                amount_minor: 5000_00,
                date: "2024-06-01".into(),
                memo: None,
            },
        )
        .unwrap();

        assert_eq!(r.transfer_type, "loan_draw");
        assert!(!r.outflow_transaction.budget_impact); // loan side: false
        assert!(r.inflow_transaction.budget_impact); // cash side: true
    }

    #[test]
    fn test_loan_to_loan() {
        let (mut conn, lid) = setup();
        let l1 = make_loan(&mut conn, &lid, "Loan A");
        let l2 = make_loan(&mut conn, &lid, "Loan B");

        let r = create_transfer(
            &mut conn,
            &lid,
            CreateTransferInput {
                from_account_id: l1,
                to_account_id: l2,
                amount_minor: 1000_00,
                date: "2024-06-01".into(),
                memo: None,
            },
        )
        .unwrap();

        assert_eq!(r.transfer_type, "loan_to_loan");
        assert!(r.outflow_transaction.budget_impact);
        assert!(r.inflow_transaction.budget_impact);
    }

    #[test]
    fn test_tracking_deposit() {
        let (mut conn, lid) = setup();
        let cash = make_cash(&mut conn, &lid, "Checking");
        let track = make_tracking(&mut conn, &lid, "Stocks");

        let r = create_transfer(
            &mut conn,
            &lid,
            CreateTransferInput {
                from_account_id: cash,
                to_account_id: track,
                amount_minor: 2000_00,
                date: "2024-06-01".into(),
                memo: None,
            },
        )
        .unwrap();

        assert_eq!(r.transfer_type, "tracking_deposit");
        assert!(r.outflow_transaction.budget_impact); // cash side: true
        assert!(!r.inflow_transaction.budget_impact); // tracking side: false
    }

    #[test]
    fn test_tracking_withdrawal() {
        let (mut conn, lid) = setup();
        let track = make_tracking(&mut conn, &lid, "Stocks");
        let cash = make_cash(&mut conn, &lid, "Checking");

        let r = create_transfer(
            &mut conn,
            &lid,
            CreateTransferInput {
                from_account_id: track,
                to_account_id: cash,
                amount_minor: 1000_00,
                date: "2024-06-01".into(),
                memo: None,
            },
        )
        .unwrap();

        assert_eq!(r.transfer_type, "tracking_withdrawal");
        assert!(r.outflow_transaction.budget_impact); // tracking side: true
        assert!(!r.inflow_transaction.budget_impact); // cash side: false
    }

    #[test]
    fn test_tracking_to_tracking() {
        let (mut conn, lid) = setup();
        let t1 = make_tracking(&mut conn, &lid, "Stocks");
        let t2 = make_tracking(&mut conn, &lid, "Bonds");

        let r = create_transfer(
            &mut conn,
            &lid,
            CreateTransferInput {
                from_account_id: t1,
                to_account_id: t2,
                amount_minor: 500_00,
                date: "2024-06-01".into(),
                memo: None,
            },
        )
        .unwrap();

        assert_eq!(r.transfer_type, "tracking_to_tracking");
        assert!(r.outflow_transaction.budget_impact);
        assert!(r.inflow_transaction.budget_impact);
    }

    #[test]
    fn test_cannot_transfer_to_same_account() {
        let (mut conn, lid) = setup();
        let a = make_cash(&mut conn, &lid, "Checking");
        let r = create_transfer(
            &mut conn,
            &lid,
            CreateTransferInput {
                from_account_id: a.clone(),
                to_account_id: a,
                amount_minor: 100,
                date: "2024-06-01".into(),
                memo: None,
            },
        );
        assert!(r.is_err());
    }

    #[test]
    fn test_cannot_transfer_negative_amount() {
        let (mut conn, lid) = setup();
        let a1 = make_cash(&mut conn, &lid, "A");
        let a2 = make_cash(&mut conn, &lid, "B");
        let r = create_transfer(
            &mut conn,
            &lid,
            CreateTransferInput {
                from_account_id: a1,
                to_account_id: a2,
                amount_minor: -100,
                date: "2024-06-01".into(),
                memo: None,
            },
        );
        assert!(r.is_err());
    }

    #[test]
    fn test_cannot_transfer_zero_amount() {
        let (mut conn, lid) = setup();
        let a1 = make_cash(&mut conn, &lid, "A");
        let a2 = make_cash(&mut conn, &lid, "B");
        let r = create_transfer(
            &mut conn,
            &lid,
            CreateTransferInput {
                from_account_id: a1,
                to_account_id: a2,
                amount_minor: 0,
                date: "2024-06-01".into(),
                memo: None,
            },
        );
        assert!(r.is_err());
    }

    #[test]
    fn test_cannot_transfer_from_closed_account() {
        let (mut conn, lid) = setup();
        let from_id = make_cash(&mut conn, &lid, "Checking");
        let to_id = make_cash(&mut conn, &lid, "Savings");
        crate::domain::accounts::close_account(&conn, &from_id).unwrap();

        let r = create_transfer(
            &mut conn,
            &lid,
            CreateTransferInput {
                from_account_id: from_id,
                to_account_id: to_id,
                amount_minor: 100_00,
                date: "2024-06-01".into(),
                memo: None,
            },
        );
        assert!(r.is_err());
    }

    #[test]
    fn test_cannot_transfer_to_closed_account() {
        let (mut conn, lid) = setup();
        let from_id = make_cash(&mut conn, &lid, "Checking");
        let to_id = make_cash(&mut conn, &lid, "Savings");
        crate::domain::accounts::close_account(&conn, &to_id).unwrap();

        let r = create_transfer(
            &mut conn,
            &lid,
            CreateTransferInput {
                from_account_id: from_id,
                to_account_id: to_id,
                amount_minor: 100_00,
                date: "2024-06-01".into(),
                memo: None,
            },
        );
        assert!(r.is_err());
    }

    #[test]
    fn test_cross_ledger_accounts_are_rejected() {
        let (mut conn, lid) = setup();
        let from_id = make_cash(&mut conn, &lid, "Checking");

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
        let foreign_id = make_cash(&mut conn, &other_ledger.id, "Foreign");

        let r = create_transfer(
            &mut conn,
            &lid,
            CreateTransferInput {
                from_account_id: from_id,
                to_account_id: foreign_id,
                amount_minor: 100_00,
                date: "2024-06-01".into(),
                memo: None,
            },
        );
        assert!(r.is_err());
    }

    #[test]
    fn test_loan_payment_uses_expected_categories_and_payees() {
        let (mut conn, lid) = setup();
        let checking_id = make_cash(&mut conn, &lid, "Checking");
        let loan_id = make_loan(&mut conn, &lid, "Mortgage");

        let r = create_transfer(
            &mut conn,
            &lid,
            CreateTransferInput {
                from_account_id: checking_id.clone(),
                to_account_id: loan_id.clone(),
                amount_minor: 1500_00,
                date: "2024-06-01".into(),
                memo: Some("Mortgage payment".into()),
            },
        )
        .unwrap();

        let loan = crate::db::repositories::accounts::get(&conn, &loan_id).unwrap();
        let transfer_category = categories::find_system_category(
            &conn,
            &lid,
            crate::types::system_category::SystemCategory::Transfer,
        )
        .unwrap();

        assert_eq!(
            r.outflow_transaction.category_id.as_deref(),
            loan.transfer_category_id.as_deref()
        );
        assert_eq!(
            r.inflow_transaction.category_id.as_deref(),
            Some(transfer_category.id.as_str())
        );
        assert_eq!(r.outflow_transaction.payee, "Payment: Mortgage");
        assert_eq!(r.inflow_transaction.payee, "Payment: Checking");
    }

    #[test]
    fn test_tracking_withdrawal_uses_expected_categories_and_payees() {
        let (mut conn, lid) = setup();
        let tracking_id = make_tracking(&mut conn, &lid, "Brokerage");
        let cash_id = make_cash(&mut conn, &lid, "Checking");

        let r = create_transfer(
            &mut conn,
            &lid,
            CreateTransferInput {
                from_account_id: tracking_id.clone(),
                to_account_id: cash_id,
                amount_minor: 300_00,
                date: "2024-06-01".into(),
                memo: Some("Sell investments".into()),
            },
        )
        .unwrap();

        let tracking = crate::db::repositories::accounts::get(&conn, &tracking_id).unwrap();
        let transfer_category = categories::find_system_category(
            &conn,
            &lid,
            crate::types::system_category::SystemCategory::Transfer,
        )
        .unwrap();

        assert_eq!(
            r.outflow_transaction.category_id.as_deref(),
            tracking.transfer_category_id.as_deref()
        );
        assert_eq!(
            r.inflow_transaction.category_id.as_deref(),
            Some(transfer_category.id.as_str())
        );
        assert_eq!(r.outflow_transaction.payee, "Withdrawal: Checking");
        assert_eq!(r.inflow_transaction.payee, "Withdrawal: Brokerage");
    }

    #[test]
    fn test_credit_to_loan_is_loan_payment() {
        let (mut conn, lid) = setup();
        let credit_id = make_credit(&mut conn, &lid, "Credit Card");
        let loan_id = make_loan(&mut conn, &lid, "Car Loan");

        let r = create_transfer(
            &mut conn,
            &lid,
            CreateTransferInput {
                from_account_id: credit_id,
                to_account_id: loan_id.clone(),
                amount_minor: 100_00,
                date: "2024-06-01".into(),
                memo: None,
            },
        )
        .unwrap();

        let loan = crate::db::repositories::accounts::get(&conn, &loan_id).unwrap();
        assert_eq!(r.transfer_type, "loan_payment");
        assert_eq!(
            r.outflow_transaction.category_id.as_deref(),
            loan.transfer_category_id.as_deref()
        );
        assert!(r.outflow_transaction.budget_impact);
        assert!(!r.inflow_transaction.budget_impact);
    }

    #[test]
    fn test_transfer_update_syncs_both_sides() {
        let (mut conn, lid) = setup();
        let a1 = make_cash(&mut conn, &lid, "Checking");
        let a2 = make_cash(&mut conn, &lid, "Savings");

        let r = create_transfer(
            &mut conn,
            &lid,
            CreateTransferInput {
                from_account_id: a1,
                to_account_id: a2,
                amount_minor: 500_00,
                date: "2024-06-15".into(),
                memo: Some("Original".into()),
            },
        )
        .unwrap();

        // Update amount and memo on the outflow side
        let updated = crate::domain::transactions::update_transaction(
            &mut conn,
            &lid,
            &r.outflow_transaction.id,
            crate::types::dto::UpdateTransactionInput {
                amount_minor: Some(-800_00),
                memo: Some("Updated".into()),
                category_id: None,
                payee: None,
                date: None,
                account_id: None,
            },
        )
        .unwrap();

        assert_eq!(updated.amount_minor, -800_00);

        // The paired inflow should also be updated
        let pair = crate::db::repositories::transactions::get_by_transfer_pair(
            &conn,
            r.transfer_pair_id.as_str(),
            &updated.id,
        )
        .unwrap();
        assert_eq!(pair.amount_minor, 800_00); // mirrored
        assert_eq!(pair.memo, Some("Updated".to_string()));
    }
}
