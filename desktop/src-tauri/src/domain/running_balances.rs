use rusqlite::Connection;

use crate::db::repositories::transactions as txn_repo;
use crate::errors::AppError;

/// Recalculate running_balance_minor for an account from a given date forward.
/// Mirrors Rails RunningBalanceRecalculationJob behavior.
pub fn recalculate(
    conn: &Connection,
    account_id: &str,
    from_date: Option<&str>,
) -> Result<Vec<(String, i64)>, AppError> {
    // Get starting balance from transactions before from_date
    let starting_balance = match from_date {
        Some(date) => txn_repo::sum_before_date(conn, account_id, date)?,
        None => 0,
    };

    // Get all transactions from from_date forward, ordered (date, created_at, id)
    let transactions = txn_repo::list_for_running_balance(conn, account_id, from_date)?;

    let mut running_balance = starting_balance;
    let mut updated = Vec::new();

    for txn in &transactions {
        running_balance = running_balance.checked_add(txn.amount_minor)
            .ok_or_else(|| AppError::validation("Running balance is out of range"))?;

        if txn.running_balance_minor != running_balance {
            conn.execute(
                "UPDATE transactions SET running_balance_minor = ?1 WHERE id = ?2",
                rusqlite::params![running_balance, txn.id],
            )?;
            updated.push((txn.id.clone(), running_balance));
        }
    }

    Ok(updated)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::connection::open_test_connection;
    use crate::db::repositories::transactions as txn_repo;
    use crate::domain::accounts::create_account;
    use crate::domain::ledgers::create_ledger;
    use crate::domain::transactions::create_transaction;
    use crate::types::dto::{CreateAccountInput, CreateLedgerInput, CreateTransactionInput};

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

    #[test]
    fn test_running_balance_after_creates() {
        let (mut conn, lid, aid) = setup();

        create_transaction(
            &mut conn,
            &lid,
            CreateTransactionInput {
                account_id: aid.clone(),
                category_id: None,
                payee: "A".into(),
                memo: None,
                amount_minor: 1000,
                date: "2024-01-01".into(),
            },
        )
        .unwrap();

        create_transaction(
            &mut conn,
            &lid,
            CreateTransactionInput {
                account_id: aid.clone(),
                category_id: None,
                payee: "B".into(),
                memo: None,
                amount_minor: -300,
                date: "2024-01-02".into(),
            },
        )
        .unwrap();

        create_transaction(
            &mut conn,
            &lid,
            CreateTransactionInput {
                account_id: aid.clone(),
                category_id: None,
                payee: "C".into(),
                memo: None,
                amount_minor: 500,
                date: "2024-01-03".into(),
            },
        )
        .unwrap();

        let txns = txn_repo::list_for_running_balance(&conn, &aid, None).unwrap();
        assert_eq!(txns.len(), 4); // 3 created + starting balance (sorted last by date)
        assert_eq!(txns[0].running_balance_minor, 1000);
        assert_eq!(txns[1].running_balance_minor, 700);
        assert_eq!(txns[2].running_balance_minor, 1200);
        assert_eq!(txns[3].running_balance_minor, 1200); // starting balance (0 amount, no change)
    }

    #[test]
    fn test_running_balance_after_delete() {
        let (mut conn, lid, aid) = setup();

        create_transaction(
            &mut conn,
            &lid,
            CreateTransactionInput {
                account_id: aid.clone(),
                category_id: None,
                payee: "A".into(),
                memo: None,
                amount_minor: 1000,
                date: "2024-01-01".into(),
            },
        )
        .unwrap();

        let txn_b = create_transaction(
            &mut conn,
            &lid,
            CreateTransactionInput {
                account_id: aid.clone(),
                category_id: None,
                payee: "B".into(),
                memo: None,
                amount_minor: -300,
                date: "2024-01-02".into(),
            },
        )
        .unwrap();

        create_transaction(
            &mut conn,
            &lid,
            CreateTransactionInput {
                account_id: aid.clone(),
                category_id: None,
                payee: "C".into(),
                memo: None,
                amount_minor: 500,
                date: "2024-01-03".into(),
            },
        )
        .unwrap();

        // Delete B
        crate::domain::transactions::delete_transaction(&mut conn, &lid, &txn_b.id).unwrap();

        let txns = txn_repo::list_for_running_balance(&conn, &aid, None).unwrap();
        assert_eq!(txns.len(), 3); // A + C + starting balance (B deleted)
        assert_eq!(txns[0].running_balance_minor, 1000);
        assert_eq!(txns[1].running_balance_minor, 1500); // 1000 + 500
        assert_eq!(txns[2].running_balance_minor, 1500); // starting balance (0 amount)
    }

    #[test]
    fn test_running_balance_recalculate_from_specific_date_uses_prior_balance() {
        let (mut conn, lid, aid) = setup();

        let _t1 = create_transaction(
            &mut conn,
            &lid,
            CreateTransactionInput {
                account_id: aid.clone(),
                category_id: None,
                payee: "A".into(),
                memo: None,
                amount_minor: 1000,
                date: "2025-01-01".into(),
            },
        )
        .unwrap();
        let _t2 = create_transaction(
            &mut conn,
            &lid,
            CreateTransactionInput {
                account_id: aid.clone(),
                category_id: None,
                payee: "B".into(),
                memo: None,
                amount_minor: 500,
                date: "2025-01-02".into(),
            },
        )
        .unwrap();
        let t3 = create_transaction(
            &mut conn,
            &lid,
            CreateTransactionInput {
                account_id: aid.clone(),
                category_id: None,
                payee: "C".into(),
                memo: None,
                amount_minor: 200,
                date: "2025-01-03".into(),
            },
        )
        .unwrap();
        let t4 = create_transaction(
            &mut conn,
            &lid,
            CreateTransactionInput {
                account_id: aid.clone(),
                category_id: None,
                payee: "D".into(),
                memo: None,
                amount_minor: 300,
                date: "2025-01-04".into(),
            },
        )
        .unwrap();

        conn.execute(
            "UPDATE transactions SET running_balance_minor = 0 WHERE id IN (?1, ?2)",
            rusqlite::params![t3.id, t4.id],
        )
        .unwrap();

        recalculate(&conn, &aid, Some("2025-01-03")).unwrap();

        let txns = txn_repo::list_for_running_balance(&conn, &aid, None).unwrap();
        assert_eq!(txns[0].running_balance_minor, 1000);
        assert_eq!(txns[1].running_balance_minor, 1500);
        assert_eq!(txns[2].running_balance_minor, 1700);
        assert_eq!(txns[3].running_balance_minor, 2000);
    }

    #[test]
    fn test_running_balance_same_date_transactions_follow_stable_ordering() {
        let (mut conn, lid, aid) = setup();

        create_transaction(
            &mut conn,
            &lid,
            CreateTransactionInput {
                account_id: aid.clone(),
                category_id: None,
                payee: "A".into(),
                memo: None,
                amount_minor: 1000,
                date: "2025-01-01".into(),
            },
        )
        .unwrap();
        create_transaction(
            &mut conn,
            &lid,
            CreateTransactionInput {
                account_id: aid.clone(),
                category_id: None,
                payee: "B".into(),
                memo: None,
                amount_minor: 500,
                date: "2025-01-01".into(),
            },
        )
        .unwrap();
        create_transaction(
            &mut conn,
            &lid,
            CreateTransactionInput {
                account_id: aid.clone(),
                category_id: None,
                payee: "C".into(),
                memo: None,
                amount_minor: -300,
                date: "2025-01-01".into(),
            },
        )
        .unwrap();

        conn.execute(
            "UPDATE transactions SET running_balance_minor = 0 WHERE account_id = ?1",
            rusqlite::params![aid],
        )
        .unwrap();

        recalculate(&conn, &aid, None).unwrap();

        let txns = txn_repo::list_for_running_balance(&conn, &aid, None).unwrap();
        let mut running = 0;
        for txn in txns {
            running += txn.amount_minor;
            assert_eq!(txn.running_balance_minor, running);
        }
    }
}
