use rusqlite::{params, Connection, OptionalExtension};

use crate::errors::AppError;
use crate::types::dto::{PayeeSuggestionDto, TransactionDto};

const TRANSACTION_SELECT: &str = "SELECT
    t.id,
    t.ledger_id,
    t.account_id,
    t.category_id,
    t.payee,
    t.memo,
    t.amount_minor,
    t.date,
    t.transfer_pair_id,
    t.transfer_account_id,
    t.transfer_type,
    t.budget_impact,
    t.running_balance_minor,
    t.import_id,
    t.recurring_occurrence_id,
    t.cleared_at,
    t.reconciled_at,
    a.name AS account_name,
    CASE
      WHEN c.name IS NOT NULL THEN c.name
      WHEN t.category_id IS NULL THEN 'Uncategorized'
      ELSE 'Unknown category'
    END AS category_display,
    t.payee AS display_payee,
    CASE WHEN a.closed_at IS NULL THEN 0 ELSE 1 END AS account_is_closed,
    ta.name AS transfer_account_name,
    CASE
      WHEN ta.id IS NULL THEN NULL
      WHEN ta.closed_at IS NULL THEN 0
      ELSE 1
    END AS transfer_account_is_closed,
    lip.id AS loan_interest_posting_id,
    t.created_at,
    t.updated_at
  FROM transactions t
  JOIN accounts a ON a.id = t.account_id
  LEFT JOIN categories c ON c.id = t.category_id
  LEFT JOIN accounts ta ON ta.id = t.transfer_account_id
  LEFT JOIN loan_interest_postings lip ON lip.transaction_id = t.id";

// Keep account-deletion discovery set-based. A transfer pair is only meaningful
// inside its ledger, while the seed deliberately includes malformed references
// from another ledger so they cannot block deletion of the selected account.
const ACCOUNT_DELETION_SET_CTE: &str = "
WITH seed_rows AS (
    SELECT id, ledger_id, transfer_pair_id
    FROM transactions
    WHERE account_id = ?1 OR transfer_account_id = ?1
),
transfer_pair_keys AS (
    SELECT DISTINCT ledger_id, transfer_pair_id
    FROM seed_rows
    WHERE transfer_pair_id IS NOT NULL
),
deletion_set AS (
    SELECT id
    FROM seed_rows
    UNION
    SELECT paired.id
    FROM transactions paired
    INNER JOIN transfer_pair_keys pair_keys
        ON pair_keys.ledger_id = paired.ledger_id
       AND pair_keys.transfer_pair_id = paired.transfer_pair_id
)
";

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct AccountDeletionEffect {
    pub ledger_id: String,
    pub account_id: String,
    pub category_id: Option<String>,
    pub budget_impact: bool,
    pub date: String,
}

pub fn list_by_account(
    conn: &Connection,
    ledger_id: &str,
    account_id: &str,
) -> Result<Vec<TransactionDto>, AppError> {
    let mut stmt = conn.prepare(&format!(
        "{TRANSACTION_SELECT}
             WHERE t.ledger_id = ?1 AND t.account_id = ?2
             ORDER BY t.date DESC, t.created_at DESC, t.id DESC"
    ))?;
    let rows = stmt
        .query_map(params![ledger_id, account_id], map_row)?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

pub fn get(conn: &Connection, id: &str) -> Result<TransactionDto, AppError> {
    conn.prepare(&format!("{TRANSACTION_SELECT} WHERE t.id = ?1"))?
        .query_row(params![id], map_row)
        .map_err(|e| match e {
            rusqlite::Error::QueryReturnedNoRows => {
                AppError::not_found(format!("Transaction not found: {id}"))
            }
            other => AppError::from(other),
        })
}

pub fn get_by_transfer_pair(
    conn: &Connection,
    transfer_pair_id: &str,
    exclude_id: &str,
) -> Result<TransactionDto, AppError> {
    conn.prepare(&format!(
        "{TRANSACTION_SELECT} WHERE t.transfer_pair_id = ?1 AND t.id != ?2"
    ))?
    .query_row(params![transfer_pair_id, exclude_id], map_row)
    .map_err(|e| match e {
        rusqlite::Error::QueryReturnedNoRows => {
            AppError::not_found(format!("Transfer pair not found: {transfer_pair_id}"))
        }
        other => AppError::from(other),
    })
}

pub fn list_by_recurring_occurrence(
    conn: &Connection,
    recurring_occurrence_id: &str,
) -> Result<Vec<TransactionDto>, AppError> {
    let mut stmt = conn.prepare(&format!(
        "{TRANSACTION_SELECT}
         WHERE t.recurring_occurrence_id = ?1
         ORDER BY t.id ASC"
    ))?;
    let rows = stmt
        .query_map(params![recurring_occurrence_id], map_row)?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

/// Existing rows that could be the same real-world transaction as a
/// statement row: same account and amount within [start, end]. Excludes
/// generated loan-interest rows. Callers filter further (transfer vs regular,
/// consumed, starting balance).
pub fn find_statement_match_candidates(
    conn: &Connection,
    ledger_id: &str,
    account_id: &str,
    amount_minor: i64,
    start_date: &str,
    end_date: &str,
) -> Result<Vec<TransactionDto>, AppError> {
    let mut stmt = conn.prepare(&format!(
        "{TRANSACTION_SELECT}
         WHERE t.ledger_id = ?1
           AND t.account_id = ?2
           AND t.amount_minor = ?3
           AND t.date BETWEEN ?4 AND ?5
           AND NOT EXISTS (SELECT 1 FROM loan_interest_postings p WHERE p.transaction_id = t.id)
         ORDER BY t.date ASC, t.id ASC"
    ))?;
    let rows = stmt
        .query_map(
            params![ledger_id, account_id, amount_minor, start_date, end_date],
            map_row,
        )?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

pub fn find_import_match_candidates(
    conn: &Connection,
    ledger_id: &str,
    account_id: &str,
    amount_minor: i64,
    start_date: &str,
    end_date: &str,
) -> Result<Vec<TransactionDto>, AppError> {
    let mut stmt = conn.prepare(&format!(
        "{TRANSACTION_SELECT}
         WHERE t.ledger_id = ?1
           AND t.account_id = ?2
           AND t.amount_minor = ?3
           AND t.date BETWEEN ?4 AND ?5
           AND t.recurring_occurrence_id IS NOT NULL
           AND t.import_id IS NULL
           AND t.cleared_at IS NULL
         ORDER BY t.date ASC, t.id ASC"
    ))?;
    let rows = stmt
        .query_map(
            params![ledger_id, account_id, amount_minor, start_date, end_date],
            map_row,
        )?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

pub fn insert(conn: &Connection, txn: &TransactionDto) -> Result<(), AppError> {
    conn.execute(
        "INSERT INTO transactions (id, ledger_id, account_id, category_id, payee, memo, amount_minor, date,
         transfer_pair_id, transfer_account_id, transfer_type, budget_impact,
         running_balance_minor, import_id, recurring_occurrence_id, cleared_at, reconciled_at,
         created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14,
                 ?15, ?16, ?17, ?18, ?19)",
        params![
            txn.id,
            txn.ledger_id,
            txn.account_id,
            txn.category_id,
            txn.payee,
            txn.memo,
            txn.amount_minor,
            txn.date,
            txn.transfer_pair_id,
            txn.transfer_account_id,
            txn.transfer_type,
            txn.budget_impact as i32,
            txn.running_balance_minor,
            txn.import_id,
            txn.recurring_occurrence_id,
            txn.cleared_at,
            txn.reconciled_at,
            txn.created_at,
            txn.updated_at,
        ],
    )?;
    Ok(())
}

pub fn update(conn: &Connection, txn: &TransactionDto) -> Result<(), AppError> {
    let rows = conn.execute(
        "UPDATE transactions SET account_id = ?2, category_id = ?3, payee = ?4, memo = ?5,
         amount_minor = ?6, date = ?7, transfer_pair_id = ?8, transfer_account_id = ?9,
         transfer_type = ?10, budget_impact = ?11, running_balance_minor = ?12,
         import_id = ?13, recurring_occurrence_id = ?14, cleared_at = ?15,
         reconciled_at = ?16, updated_at = ?17 WHERE id = ?1",
        params![
            txn.id,
            txn.account_id,
            txn.category_id,
            txn.payee,
            txn.memo,
            txn.amount_minor,
            txn.date,
            txn.transfer_pair_id,
            txn.transfer_account_id,
            txn.transfer_type,
            txn.budget_impact as i32,
            txn.running_balance_minor,
            txn.import_id,
            txn.recurring_occurrence_id,
            txn.cleared_at,
            txn.reconciled_at,
            txn.updated_at,
        ],
    )?;
    if rows == 0 {
        return Err(AppError::not_found(format!(
            "Transaction not found: {}",
            txn.id
        )));
    }
    Ok(())
}

pub fn delete(conn: &Connection, id: &str) -> Result<(), AppError> {
    let rows = conn.execute("DELETE FROM transactions WHERE id = ?1", params![id])?;
    if rows == 0 {
        return Err(AppError::not_found(format!("Transaction not found: {id}")));
    }
    Ok(())
}

/// Returns true for transactions owned by the automated loan-interest
/// materializer. Generic transaction commands use this guard so a refresh can
/// safely replace its own rows without allowing normal edits or deletes to
/// orphan a posting.
pub fn is_loan_interest_generated(conn: &Connection, id: &str) -> Result<bool, AppError> {
    let found: i64 = conn.query_row(
        "SELECT EXISTS(
            SELECT 1 FROM loan_interest_postings WHERE transaction_id = ?1
        )",
        params![id],
        |row| row.get(0),
    )?;
    Ok(found != 0)
}

pub(crate) fn account_deletion_counts(
    conn: &Connection,
    account_id: &str,
) -> Result<(i64, i64), AppError> {
    let sql = format!(
        "{ACCOUNT_DELETION_SET_CTE}
         SELECT
             COALESCE(SUM(CASE WHEN t.account_id = ?1 THEN 1 ELSE 0 END), 0),
             COALESCE(SUM(CASE WHEN t.account_id != ?1 THEN 1 ELSE 0 END), 0)
         FROM transactions t
         INNER JOIN deletion_set ON deletion_set.id = t.id"
    );
    conn.prepare(&sql)?
        .query_row(params![account_id], |row| Ok((row.get(0)?, row.get(1)?)))
        .map_err(AppError::from)
}

pub(crate) fn account_deletion_effects(
    conn: &Connection,
    account_id: &str,
) -> Result<Vec<AccountDeletionEffect>, AppError> {
    let sql = format!(
        "{ACCOUNT_DELETION_SET_CTE}
         SELECT t.ledger_id, t.account_id, t.category_id, t.budget_impact, t.date
         FROM transactions t
         INNER JOIN deletion_set ON deletion_set.id = t.id
         ORDER BY t.ledger_id ASC, t.account_id ASC, t.date ASC, t.id ASC"
    );
    let mut stmt = conn.prepare(&sql)?;
    let effects = stmt
        .query_map(params![account_id], |row| {
            Ok(AccountDeletionEffect {
                ledger_id: row.get(0)?,
                account_id: row.get(1)?,
                category_id: row.get(2)?,
                budget_impact: row.get::<_, i32>(3)? != 0,
                date: row.get(4)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(effects)
}

pub(crate) fn delete_account_transaction_set(
    conn: &Connection,
    account_id: &str,
) -> Result<usize, AppError> {
    // The revert journal holds copies of these rows, so permanent deletion
    // removes it too. Those imports then report `not_revertible`.
    let journal_sql = format!(
        "{ACCOUNT_DELETION_SET_CTE}
         DELETE FROM statement_import_journal
         WHERE import_id IN (
             SELECT import_id FROM statement_import_journal
             WHERE transaction_id IN (SELECT id FROM deletion_set)
                OR pair_transaction_id IN (SELECT id FROM deletion_set)
                OR ?1 IN (json_extract(after_json, '$.account_id'),
                          json_extract(after_json, '$.transfer_account_id'),
                          json_extract(pair_after_json, '$.account_id'),
                          json_extract(pair_after_json, '$.transfer_account_id'),
                          json_extract(original_json, '$.account_id'))
         )"
    );
    conn.execute(&journal_sql, params![account_id])?;
    let sql = format!(
        "{ACCOUNT_DELETION_SET_CTE}
         DELETE FROM transactions
         WHERE id IN (SELECT id FROM deletion_set)"
    );
    Ok(conn.execute(&sql, params![account_id])?)
}

pub fn list_for_running_balance(
    conn: &Connection,
    account_id: &str,
    from_date: Option<&str>,
) -> Result<Vec<TransactionDto>, AppError> {
    let (sql, p): (String, Vec<Box<dyn rusqlite::types::ToSql>>) = match from_date {
        Some(date) => (
            format!(
                "{TRANSACTION_SELECT}
                 WHERE t.account_id = ?1 AND t.date >= ?2
                 ORDER BY t.date ASC, t.created_at ASC, t.id ASC"
            ),
            vec![Box::new(account_id.to_string()), Box::new(date.to_string())],
        ),
        None => (
            format!(
                "{TRANSACTION_SELECT}
                 WHERE t.account_id = ?1
                 ORDER BY t.date ASC, t.created_at ASC, t.id ASC"
            ),
            vec![Box::new(account_id.to_string())],
        ),
    };
    let mut stmt = conn.prepare(&sql)?;
    let params_refs: Vec<&dyn rusqlite::types::ToSql> = p.iter().map(|b| b.as_ref()).collect();
    let rows = stmt
        .query_map(params_refs.as_slice(), map_row)?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

pub fn sum_before_date(conn: &Connection, account_id: &str, date: &str) -> Result<i64, AppError> {
    let sum: i64 = conn
        .prepare(
            "SELECT COALESCE(SUM(amount_minor), 0) FROM transactions
             WHERE account_id = ?1 AND date < ?2",
        )?
        .query_row(params![account_id, date], |row| row.get(0))?;
    Ok(sum)
}

pub fn activity_for_month(
    conn: &Connection,
    ledger_id: &str,
    category_id: &str,
    year: i32,
    month: i32,
) -> Result<i64, AppError> {
    let start = format!("{year:04}-{month:02}-01");
    let (end_year, end_month) = if month == 12 {
        (year + 1, 1)
    } else {
        (year, month + 1)
    };
    let end = format!("{end_year:04}-{end_month:02}-01");

    let sum: i64 = conn
        .prepare(
            "SELECT COALESCE(SUM(amount_minor), 0) FROM transactions
             WHERE ledger_id = ?1 AND category_id = ?2 AND budget_impact = 1
             AND date >= ?3 AND date < ?4",
        )?
        .query_row(params![ledger_id, category_id, start, end], |row| {
            row.get(0)
        })?;
    Ok(sum)
}

pub fn list_filtered(
    conn: &Connection,
    ledger_id: &str,
    account_id: Option<&str>,
    category_id: Option<&str>,
    search: Option<&str>,
    page: i64,
    per_page: i64,
) -> Result<(Vec<TransactionDto>, i64), AppError> {
    let mut where_clauses = vec!["t.ledger_id = ?1".to_string()];
    let mut count_params: Vec<Box<dyn rusqlite::types::ToSql>> =
        vec![Box::new(ledger_id.to_string())];
    let mut idx = 2;

    if let Some(aid) = account_id {
        where_clauses.push(format!("t.account_id = ?{idx}"));
        count_params.push(Box::new(aid.to_string()));
        idx += 1;
    }
    if let Some(cid) = category_id {
        where_clauses.push(format!("t.category_id = ?{idx}"));
        count_params.push(Box::new(cid.to_string()));
        idx += 1;
    }
    if let Some(s) = search {
        if !s.is_empty() {
            where_clauses.push(format!("t.payee LIKE ?{idx}"));
            count_params.push(Box::new(format!("%{s}%")));
            idx += 1;
        }
    }

    let where_sql = where_clauses.join(" AND ");

    // Count total
    let count_sql = format!("SELECT COUNT(*) FROM transactions t WHERE {where_sql}");
    let count_refs: Vec<&dyn rusqlite::types::ToSql> =
        count_params.iter().map(|b| b.as_ref()).collect();
    let total_count: i64 = conn
        .prepare(&count_sql)?
        .query_row(count_refs.as_slice(), |row| row.get(0))?;

    // Fetch page
    let offset = (page - 1).saturating_mul(per_page);
    let select_sql = format!(
        "SELECT t.id, t.ledger_id, t.account_id, t.category_id, t.payee, t.memo, t.amount_minor, t.date,
                t.transfer_pair_id, t.transfer_account_id, t.transfer_type, t.budget_impact,
                t.running_balance_minor, t.import_id, t.recurring_occurrence_id, t.cleared_at,
                t.reconciled_at, a.name AS account_name,
                CASE
                  WHEN c.name IS NOT NULL THEN c.name
                  WHEN t.category_id IS NULL THEN 'Uncategorized'
                  ELSE 'Unknown category'
                END AS category_display,
                t.payee AS display_payee,
                CASE WHEN a.closed_at IS NULL THEN 0 ELSE 1 END AS account_is_closed,
                ta.name AS transfer_account_name,
                CASE
                  WHEN ta.id IS NULL THEN NULL
                  WHEN ta.closed_at IS NULL THEN 0
                  ELSE 1
                END AS transfer_account_is_closed,
                lip.id AS loan_interest_posting_id,
                t.created_at, t.updated_at
         FROM transactions t
         JOIN accounts a ON a.id = t.account_id
         LEFT JOIN categories c ON c.id = t.category_id
         LEFT JOIN accounts ta ON ta.id = t.transfer_account_id
         LEFT JOIN loan_interest_postings lip ON lip.transaction_id = t.id
         WHERE {where_sql}
         ORDER BY t.date DESC, t.created_at DESC, t.id DESC
         LIMIT ?{idx} OFFSET ?{}",
        idx + 1
    );
    let mut query_params = count_params;
    query_params.push(Box::new(per_page));
    query_params.push(Box::new(offset));
    let query_refs: Vec<&dyn rusqlite::types::ToSql> =
        query_params.iter().map(|b| b.as_ref()).collect();

    let mut stmt = conn.prepare(&select_sql)?;
    let rows = stmt
        .query_map(query_refs.as_slice(), map_row)?
        .collect::<Result<Vec<_>, _>>()?;

    Ok((rows, total_count))
}

pub fn payee_suggestions(
    conn: &Connection,
    ledger_id: &str,
    search: Option<&str>,
    limit: i64,
) -> Result<Vec<PayeeSuggestionDto>, AppError> {
    let mut where_clauses = vec![
        "t.ledger_id = ?1".to_string(),
        "t.transfer_pair_id IS NULL".to_string(),
        "TRIM(t.payee) <> ''".to_string(),
        // Opening balances are created with the account, not typed, so never suggest them.
        "t.payee <> ?2".to_string(),
        // Skip generated transfer-style payees ("Transfer: Savings", "Payment : Visa", ...): the
        // word before the first colon, checked once per row rather than with one LIKE per prefix.
        "NOT (instr(t.payee, ':') > 0 AND LOWER(TRIM(substr(t.payee, 1, instr(t.payee, ':') - 1))) \
         IN ('transfer', 'payment', 'draw', 'deposit', 'withdrawal'))"
            .to_string(),
    ];
    let mut query_params: Vec<Box<dyn rusqlite::types::ToSql>> = vec![
        Box::new(ledger_id.to_string()),
        Box::new(crate::domain::transactions::STARTING_BALANCE_PAYEE),
    ];
    let mut idx = 3;

    let search = search.map(str::trim).filter(|value| !value.is_empty());
    let searching = search.is_some();
    if let Some(search) = search {
        where_clauses.push(format!(
            "(LOWER(TRIM(t.payee)) LIKE ?{idx} OR LOWER(TRIM(t.payee)) LIKE ?{})",
            idx + 1
        ));
        let normalized_search = search.to_lowercase();
        query_params.push(Box::new(format!("{normalized_search}%")));
        query_params.push(Box::new(format!("% {normalized_search}%")));
        idx += 2;
    }

    let where_sql = where_clauses.join(" AND ");
    let limit = limit.clamp(1, 100);
    // Recency is when the payee was last *entered* (created_at), so back-dated entries rank as
    // recent and future-dated ones don't stick to the top. Rows generated by recurring rules are
    // ignored for this, so materialising them doesn't bump their payees; a payee that only comes
    // from recurring rules falls back to its latest date. Imports share one created_at, so the
    // transaction date then breaks the tie. While searching, frequently used payees come first.
    let order_by = if searching {
        "transaction_count DESC, last_entered DESC, last_used_on DESC, normalized_payee ASC"
    } else {
        "last_entered DESC, last_used_on DESC, normalized_payee ASC"
    };
    // One pass with GROUP BY (window functions sorted and emitted every row, ~60% slower on
    // 50k transactions). The display spelling is the one from the payee's latest row: MAX over
    // "date + created_at + <US> + payee" picks that row, and the text after the separator is the payee.
    let sql = format!(
        "WITH payees AS (
            SELECT
                MAX(t.date || t.created_at || char(31) || TRIM(t.payee)) AS latest_key,
                LOWER(TRIM(t.payee)) AS normalized_payee,
                COUNT(*) AS transaction_count,
                MAX(t.date) AS last_used_on,
                COALESCE(
                    MAX(CASE WHEN t.recurring_occurrence_id IS NULL THEN t.created_at END),
                    MAX(t.date)
                ) AS last_entered
            FROM transactions t
            WHERE {where_sql}
            GROUP BY LOWER(TRIM(t.payee))
        )
        SELECT substr(latest_key, instr(latest_key, char(31)) + 1) AS payee, last_used_on, transaction_count
        FROM payees
        ORDER BY {order_by}
        LIMIT ?{idx}"
    );
    query_params.push(Box::new(limit));
    let query_refs: Vec<&dyn rusqlite::types::ToSql> =
        query_params.iter().map(|b| b.as_ref()).collect();

    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt
        .query_map(query_refs.as_slice(), |row| {
            Ok(PayeeSuggestionDto {
                payee: row.get(0)?,
                last_used_on: row.get(1)?,
                transaction_count: row.get(2)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;

    Ok(rows)
}

pub fn account_balance(conn: &Connection, account_id: &str) -> Result<i64, AppError> {
    let sum: i64 = conn
        .prepare("SELECT COALESCE(SUM(amount_minor), 0) FROM transactions WHERE account_id = ?1")?
        .query_row(params![account_id], |row| row.get(0))?;
    Ok(sum)
}

pub fn set_cleared_at(
    conn: &Connection,
    ledger_id: &str,
    transaction_id: &str,
    cleared_at: Option<&str>,
    updated_at: &str,
) -> Result<TransactionDto, AppError> {
    let rows = conn.execute(
        "UPDATE transactions
             SET cleared_at = ?3,
             reconciled_at = CASE WHEN ?3 IS NULL THEN NULL ELSE reconciled_at END,
             updated_at = ?4
         WHERE ledger_id = ?1 AND id = ?2 AND reconciled_at IS NULL
           AND NOT EXISTS (SELECT 1 FROM loan_interest_postings WHERE transaction_id = ?2)",
        params![ledger_id, transaction_id, cleared_at, updated_at],
    )?;

    if rows == 0 {
        return Err(AppError::validation(
            "Transaction is reconciled and cannot be marked uncleared",
        ));
    }

    get(conn, transaction_id)
}

pub fn bulk_set_cleared_at(
    conn: &Connection,
    ledger_id: &str,
    transaction_ids: &[String],
    cleared_at: &str,
    updated_at: &str,
) -> Result<Vec<TransactionDto>, AppError> {
    let mut updated = Vec::new();

    for transaction_id in transaction_ids {
        let rows = conn.execute(
            "UPDATE transactions
             SET cleared_at = COALESCE(cleared_at, ?3), updated_at = ?4
             WHERE ledger_id = ?1 AND id = ?2 AND reconciled_at IS NULL
               AND NOT EXISTS (SELECT 1 FROM loan_interest_postings WHERE transaction_id = ?2)",
            params![ledger_id, transaction_id, cleared_at, updated_at],
        )?;

        if rows > 0 {
            updated.push(get(conn, transaction_id)?);
        }
    }

    Ok(updated)
}

/// Loan-interest-generated rows are system-owned: they count toward the
/// cleared balance but are never locked by reconciliation.
const NOT_LOAN_INTEREST_GENERATED_SQL: &str =
    "NOT EXISTS (SELECT 1 FROM loan_interest_postings WHERE transaction_id = transactions.id)";

/// Raw cleared totals in minor units for a ledger, optionally scoped to one
/// account: (cleared balance, ready-to-lock amount, ready-to-lock count).
pub fn cleared_totals(
    conn: &Connection,
    ledger_id: &str,
    account_id: Option<&str>,
) -> Result<(i64, i64, i64), AppError> {
    let sql = format!(
        "SELECT
             COALESCE(SUM(amount_minor), 0),
             COALESCE(SUM(CASE WHEN reconciled_at IS NULL AND {NOT_LOAN_INTEREST_GENERATED_SQL}
                               THEN amount_minor ELSE 0 END), 0),
             COALESCE(SUM(CASE WHEN reconciled_at IS NULL AND {NOT_LOAN_INTEREST_GENERATED_SQL}
                               THEN 1 ELSE 0 END), 0)
         FROM transactions
         WHERE ledger_id = ?1 AND cleared_at IS NOT NULL
           AND (?2 IS NULL OR account_id = ?2)"
    );
    let totals = conn
        .prepare(&sql)?
        .query_row(params![ledger_id, account_id], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?))
        })?;
    Ok(totals)
}

pub fn reconciliation_candidates(
    conn: &Connection,
    ledger_id: &str,
    account_id: Option<&str>,
) -> Result<Vec<String>, AppError> {
    let mut where_clauses = vec![
        "ledger_id = ?1".to_string(),
        "cleared_at IS NOT NULL".to_string(),
        "reconciled_at IS NULL".to_string(),
        NOT_LOAN_INTEREST_GENERATED_SQL.to_string(),
    ];
    let mut query_params: Vec<Box<dyn rusqlite::types::ToSql>> =
        vec![Box::new(ledger_id.to_string())];
    let idx = 2;

    if let Some(account_id) = account_id {
        where_clauses.push(format!("account_id = ?{idx}"));
        query_params.push(Box::new(account_id.to_string()));
    }

    let where_sql = where_clauses.join(" AND ");
    let select_sql =
        format!("SELECT id FROM transactions WHERE {where_sql} ORDER BY date, created_at, id");
    let query_refs: Vec<&dyn rusqlite::types::ToSql> =
        query_params.iter().map(|b| b.as_ref()).collect();

    let transaction_ids = conn
        .prepare(&select_sql)?
        .query_map(query_refs.as_slice(), |row| row.get::<_, String>(0))?
        .collect::<Result<Vec<_>, _>>()?;

    Ok(transaction_ids)
}

pub fn reconcile_cleared(
    conn: &Connection,
    ledger_id: &str,
    account_id: Option<&str>,
    reconciled_at: &str,
) -> Result<Vec<TransactionDto>, AppError> {
    let transaction_ids = reconciliation_candidates(conn, ledger_id, account_id)?;
    for transaction_id in &transaction_ids {
        conn.execute(
            "UPDATE transactions SET reconciled_at = ?2, updated_at = ?2 WHERE id = ?1",
            params![transaction_id, reconciled_at],
        )?;
    }

    transaction_ids
        .iter()
        .map(|transaction_id| get(conn, transaction_id))
        .collect()
}

fn map_row(row: &rusqlite::Row) -> rusqlite::Result<TransactionDto> {
    let category_id: Option<String> = row.get(3)?;
    let category_has_value = category_id.is_some();
    Ok(TransactionDto {
        id: row.get(0)?,
        ledger_id: row.get(1)?,
        account_id: row.get(2)?,
        category_id,
        category_has_value,
        payee: row.get(4)?,
        memo: row.get(5)?,
        amount_minor: row.get(6)?,
        date: row.get(7)?,
        transfer_pair_id: row.get(8)?,
        transfer_account_id: row.get(9)?,
        transfer_type: row.get(10)?,
        budget_impact: row.get::<_, i32>(11)? != 0,
        running_balance_minor: row.get(12)?,
        import_id: row.get(13)?,
        recurring_occurrence_id: row.get(14)?,
        cleared_at: row.get(15)?,
        reconciled_at: row.get(16)?,
        account_name: row.get(17)?,
        category_display: row.get(18)?,
        display_payee: row.get(19)?,
        account_is_closed: Some(row.get::<_, i32>(20)? != 0),
        transfer_account_name: row.get(21)?,
        transfer_account_is_closed: row.get::<_, Option<i32>>(22)?.map(|value| value != 0),
        loan_interest_posting_id: row.get(23)?,
        created_at: row.get(24)?,
        updated_at: row.get(25)?,
    })
}

/// The category of the payee's most recently entered categorised transaction (ignoring case and
/// surrounding spaces), so a new entry for a known payee can start from it. Transfers and
/// opening balances are skipped, as in `payee_suggestions`.
pub fn last_category_for_payee(
    conn: &Connection,
    ledger_id: &str,
    payee: &str,
) -> Result<Option<String>, AppError> {
    let payee = payee.trim();
    if payee.is_empty() {
        return Ok(None);
    }
    let category_id = conn
        .query_row(
            "SELECT category_id FROM transactions
             WHERE ledger_id = ?1
               AND transfer_pair_id IS NULL
               AND category_id IS NOT NULL
               AND payee <> ?3
               AND LOWER(TRIM(payee)) = LOWER(?2)
             ORDER BY created_at DESC, date DESC
             LIMIT 1",
            params![
                ledger_id,
                payee,
                crate::domain::transactions::STARTING_BALANCE_PAYEE
            ],
            |row| row.get(0),
        )
        .optional()?;
    Ok(category_id)
}

#[derive(Debug, Clone, serde::Serialize, PartialEq)]
pub struct PayeeUsage {
    pub name: String,
    pub last_category_id: Option<String>,
    pub count: i64,
}

fn escape_like(s: &str) -> String {
    s.replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_")
}

/// Payees ranked by how often they are used (regular rows only), with the category of the most
/// recent categorised use. `query` is a case-insensitive substring match.
pub fn payee_usage(
    conn: &Connection,
    ledger_id: &str,
    query: Option<&str>,
    limit: i64,
) -> Result<Vec<PayeeUsage>, AppError> {
    let pattern = query.map(|q| format!("%{}%", escape_like(q.trim())));
    let mut stmt = conn.prepare(
        "SELECT t.payee, COUNT(*) AS n,
                (SELECT t2.category_id FROM transactions t2
                  WHERE t2.ledger_id = t.ledger_id AND t2.payee = t.payee
                    AND t2.transfer_pair_id IS NULL AND t2.category_id IS NOT NULL
                  ORDER BY t2.date DESC, t2.created_at DESC LIMIT 1)
           FROM transactions t
          WHERE t.ledger_id = ?1 AND t.transfer_pair_id IS NULL AND t.payee <> ?4
            AND (?2 IS NULL OR t.payee LIKE ?2 ESCAPE '\\')
          GROUP BY t.payee
          ORDER BY n DESC, t.payee ASC
          LIMIT ?3",
    )?;
    let rows = stmt
        .query_map(
            params![
                ledger_id,
                pattern,
                limit,
                crate::domain::transactions::STARTING_BALANCE_PAYEE
            ],
            |r| {
                Ok(PayeeUsage {
                    name: r.get(0)?,
                    count: r.get(1)?,
                    last_category_id: r.get(2)?,
                })
            },
        )?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

/// Optional filters for `search`. Text filters are case-insensitive substrings.
#[derive(Debug, Clone, Default)]
pub struct TxnSearch {
    pub account_id: Option<String>,
    pub from: Option<String>,
    pub to: Option<String>,
    pub payee: Option<String>,
    pub memo: Option<String>,
    /// `Some(None)` = uncategorized regular rows only.
    pub category_id: Option<Option<String>>,
    pub min_amount_minor: Option<i64>,
    pub max_amount_minor: Option<i64>,
    pub cleared: Option<bool>,
    pub reconciled: Option<bool>,
}

/// Transactions matching `f`, oldest first. Returns `(rows, truncated)`.
pub fn search(
    conn: &Connection,
    ledger_id: &str,
    f: &TxnSearch,
    limit: i64,
) -> Result<(Vec<TransactionDto>, bool), AppError> {
    let like = |s: &Option<String>| s.as_ref().map(|q| format!("%{}%", escape_like(q.trim())));
    let (cat_filter, cat_id) = match &f.category_id {
        None => (0, None),
        Some(Some(id)) => (1, Some(id.clone())),
        Some(None) => (2, None),
    };
    let mut stmt = conn.prepare(&format!(
        "{TRANSACTION_SELECT}
         WHERE t.ledger_id = ?1 AND (?2 IS NULL OR t.account_id = ?2)
           AND (?3 IS NULL OR t.date >= ?3) AND (?4 IS NULL OR t.date <= ?4)
           AND (?5 IS NULL OR t.payee LIKE ?5 ESCAPE '\\')
           AND (?6 IS NULL OR COALESCE(t.memo, '') LIKE ?6 ESCAPE '\\')
           AND (?7 = 0 OR (?7 = 1 AND t.category_id = ?8)
                OR (?7 = 2 AND t.category_id IS NULL AND t.transfer_pair_id IS NULL))
           AND (?9 IS NULL OR t.amount_minor >= ?9) AND (?10 IS NULL OR t.amount_minor <= ?10)
           AND (?11 IS NULL OR (t.cleared_at IS NOT NULL) = ?11)
           AND (?12 IS NULL OR (t.reconciled_at IS NOT NULL) = ?12)
         ORDER BY t.date ASC, t.created_at ASC, t.id ASC
         LIMIT ?13"
    ))?;
    let mut rows = stmt
        .query_map(
            params![
                ledger_id,
                f.account_id,
                f.from,
                f.to,
                like(&f.payee),
                like(&f.memo),
                cat_filter,
                cat_id,
                f.min_amount_minor,
                f.max_amount_minor,
                f.cleared,
                f.reconciled,
                limit + 1
            ],
            map_row,
        )?
        .collect::<Result<Vec<_>, _>>()?;
    let truncated = rows.len() as i64 > limit;
    rows.truncate(limit as usize);
    Ok((rows, truncated))
}

/// Reconciliation state of one account: when it was last reconciled, the
/// total of its reconciled rows, and its latest-dated reconciled row (id, date).
pub fn reconciliation_status(
    conn: &Connection,
    account_id: &str,
) -> Result<(Option<String>, i64, Option<(String, String)>), AppError> {
    let (last_at, total): (Option<String>, i64) = conn.query_row(
        "SELECT MAX(reconciled_at), COALESCE(SUM(amount_minor), 0)
           FROM transactions WHERE account_id = ?1 AND reconciled_at IS NOT NULL",
        [account_id],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    let latest = conn
        .query_row(
            "SELECT id, date FROM transactions WHERE account_id = ?1 AND reconciled_at IS NOT NULL
              ORDER BY date DESC, created_at DESC, id DESC LIMIT 1",
            [account_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    Ok((last_at, total, latest))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::connection::open_test_connection;
    use crate::db::repositories::categories;
    use crate::domain::{
        accounts::create_account, ledgers::create_ledger, transactions::create_transaction,
    };
    use crate::types::dto::{CreateAccountInput, CreateLedgerInput, CreateTransactionInput};

    fn setup() -> (Connection, String, String, String) {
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
        let category_id = categories::find_system_category(
            &conn,
            &ledger.id,
            crate::types::system_category::SystemCategory::Inflow,
        )
        .unwrap()
        .id;

        (conn, ledger.id, account.id, category_id)
    }

    fn insert_payee(
        conn: &mut Connection,
        ledger_id: &str,
        account_id: &str,
        category_id: &str,
        payee: &str,
        date: &str,
    ) {
        create_transaction(
            conn,
            ledger_id,
            CreateTransactionInput {
                account_id: account_id.to_string(),
                category_id: Some(category_id.to_string()),
                payee: payee.to_string(),
                memo: None,
                amount_minor: 100,
                date: date.to_string(),
            },
        )
        .unwrap();
    }

    fn set_payee_created_at(conn: &Connection, payee: &str, created_at: &str) {
        conn.execute(
            "UPDATE transactions SET created_at = ?2 WHERE payee = ?1",
            params![payee, created_at],
        )
        .unwrap();
    }

    fn recent_payees(conn: &Connection, ledger_id: &str, search: Option<&str>) -> Vec<String> {
        payee_suggestions(conn, ledger_id, search, 10)
            .unwrap()
            .into_iter()
            .map(|suggestion| suggestion.payee)
            .collect()
    }

    #[test]
    fn payee_usage_ranks_by_count_with_last_category_and_filters() {
        let (mut conn, ledger_id, account_id, inflow) = setup();
        let group =
            crate::domain::categories::create_category_group(&conn, &ledger_id, "G").unwrap();
        let x = crate::domain::categories::create_category(&conn, &ledger_id, &group.id, "X")
            .unwrap()
            .id;
        insert_payee(
            &mut conn,
            &ledger_id,
            &account_id,
            &inflow,
            "Metro",
            "2026-01-01",
        );
        insert_payee(
            &mut conn,
            &ledger_id,
            &account_id,
            &inflow,
            "Metro",
            "2026-01-02",
        );
        insert_payee(&mut conn, &ledger_id, &account_id, &x, "Metro", "2026-01-03");
        insert_payee(
            &mut conn,
            &ledger_id,
            &account_id,
            &inflow,
            "Metro Market",
            "2026-01-04",
        );
        insert_payee(
            &mut conn,
            &ledger_id,
            &account_id,
            &inflow,
            "Corner Grocer",
            "2026-01-05",
        );
        insert_payee(
            &mut conn,
            &ledger_id,
            &account_id,
            &inflow,
            "Corner Grocer",
            "2026-01-06",
        );
        let savings = create_account(
            &mut conn,
            &ledger_id,
            CreateAccountInput {
                name: "Savings".into(),
                account_type: "cash".into(),
                transfer_category_id: None,
                opening_balance_minor: Some(1000),
            },
        )
        .unwrap();
        crate::domain::transfers::create_transfer(
            &mut conn,
            &ledger_id,
            crate::types::dto::CreateTransferInput {
                from_account_id: account_id.clone(),
                to_account_id: savings.id.clone(),
                amount_minor: 100,
                date: "2026-01-07".into(),
                memo: None,
            },
        )
        .unwrap();

        let all = payee_usage(&conn, &ledger_id, None, 50).unwrap();
        assert_eq!(
            all,
            vec![
                PayeeUsage {
                    name: "Metro".into(),
                    last_category_id: Some(x.clone()),
                    count: 3
                },
                PayeeUsage {
                    name: "Corner Grocer".into(),
                    last_category_id: Some(inflow.clone()),
                    count: 2
                },
                PayeeUsage {
                    name: "Metro Market".into(),
                    last_category_id: Some(inflow.clone()),
                    count: 1
                },
            ]
        );

        let metro: Vec<String> = payee_usage(&conn, &ledger_id, Some("metro"), 50)
            .unwrap()
            .into_iter()
            .map(|p| p.name)
            .collect();
        assert_eq!(metro, vec!["Metro", "Metro Market"]);

        assert!(payee_usage(&conn, &ledger_id, Some("100%"), 50)
            .unwrap()
            .is_empty());
        assert!(payee_usage(&conn, &ledger_id, Some("_"), 50)
            .unwrap()
            .is_empty());
    }

    #[test]
    fn search_filters_dates_text_amounts_and_reports_truncation() {
        let (mut conn, ledger_id, account_id, category_id) = setup();
        for (payee, date) in [
            ("A", "2026-08-31"),
            ("B", "2026-09-01"),
            ("C 100%", "2026-09-15"),
            ("D", "2026-09-30"),
            ("E", "2026-10-01"),
        ] {
            insert_payee(&mut conn, &ledger_id, &account_id, &category_id, payee, date);
        }
        let sept = TxnSearch {
            from: Some("2026-09-01".into()),
            to: Some("2026-09-30".into()),
            ..Default::default()
        };
        let payees = |rows: &[TransactionDto]| rows.iter().map(|r| r.payee.clone()).collect::<Vec<_>>();

        let (rows, truncated) = search(&conn, &ledger_id, &sept, 10).unwrap();
        assert_eq!(payees(&rows), vec!["B", "C 100%", "D"]);
        assert!(!truncated);

        let (rows, truncated) = search(&conn, &ledger_id, &sept, 2).unwrap();
        assert_eq!(payees(&rows), vec!["B", "C 100%"]);
        assert!(truncated);

        let (rows, _) = search(&conn, &ledger_id, &TxnSearch { account_id: Some("nope".into()), ..sept.clone() }, 10).unwrap();
        assert!(rows.is_empty());

        // Payee substring is case-insensitive and treats % literally; no dates means all time.
        let (rows, _) = search(&conn, &ledger_id, &TxnSearch { payee: Some("c 100%".into()), ..Default::default() }, 10).unwrap();
        assert_eq!(payees(&rows), vec!["C 100%"]);
        let (rows, _) = search(&conn, &ledger_id, &TxnSearch { payee: Some("%".into()), ..Default::default() }, 10).unwrap();
        assert_eq!(rows.len(), 1);

        let all = search(&conn, &ledger_id, &TxnSearch::default(), 10).unwrap().0;
        let amount = all[0].amount_minor;
        let (rows, _) = search(&conn, &ledger_id, &TxnSearch {
            min_amount_minor: Some(amount), max_amount_minor: Some(amount), category_id: Some(Some(category_id.clone())),
            cleared: Some(false), reconciled: Some(false), ..Default::default()
        }, 10).unwrap();
        assert_eq!(rows.len(), all.iter().filter(|t| t.amount_minor == amount).count());
        let (rows, _) = search(&conn, &ledger_id, &TxnSearch { cleared: Some(true), ..Default::default() }, 10).unwrap();
        assert!(rows.is_empty());
        let (rows, _) = search(&conn, &ledger_id, &TxnSearch { category_id: Some(None), ..Default::default() }, 10).unwrap();
        assert!(rows.is_empty());
    }

    #[test]
    fn payee_suggestions_skip_generated_transfer_style_payees_only() {
        let (mut conn, ledger_id, account_id, category_id) = setup();
        for payee in [
            "Transfer: Savings",
            "Payment : Visa",
            " deposit:Brokerage",
            "WITHDRAWAL: Cash",
            "Draw : Line of Credit",
            "Note: Corner Cafe",
            "Transfers Unlimited",
        ] {
            insert_payee(
                &mut conn,
                &ledger_id,
                &account_id,
                &category_id,
                payee,
                "2026-09-01",
            );
        }

        let mut payees = recent_payees(&conn, &ledger_id, None);
        payees.sort();
        assert_eq!(payees, vec!["Note: Corner Cafe", "Transfers Unlimited"]);
        // The setup account's opening balance ("Starting Balance") is never suggested, even when searched.
        assert!(recent_payees(&conn, &ledger_id, Some("starting")).is_empty());
    }

    #[test]
    fn recent_payees_rank_by_when_they_were_entered_not_their_date() {
        let (mut conn, ledger_id, account_id, category_id) = setup();
        let cases = [
            // (payee, transaction date, entered at)
            (
                "Back-dated Receipt",
                "2026-03-01",
                "2026-09-20T10:00:00.000Z",
            ),
            ("Last Month Shop", "2026-08-15", "2026-08-15T10:00:00.000Z"),
            ("Future Bill", "2027-01-01", "2026-07-01T10:00:00.000Z"),
        ];
        for (payee, date, entered_at) in cases {
            insert_payee(
                &mut conn,
                &ledger_id,
                &account_id,
                &category_id,
                payee,
                date,
            );
            set_payee_created_at(&conn, payee, entered_at);
        }

        assert_eq!(
            recent_payees(&conn, &ledger_id, None),
            vec!["Back-dated Receipt", "Last Month Shop", "Future Bill"]
        );
    }

    #[test]
    fn last_category_for_payee_uses_the_last_entered_row_ignoring_case() {
        let (mut conn, ledger_id, account_id, inflow_id) = setup();
        let other_id = categories::find_system_category(
            &conn,
            &ledger_id,
            crate::types::system_category::SystemCategory::AssetAdjustment,
        )
        .unwrap()
        .id;
        // Entered later but back-dated: its category still wins, as for payee recency.
        insert_payee(
            &mut conn,
            &ledger_id,
            &account_id,
            &inflow_id,
            "Grocer",
            "2026-09-01",
        );
        insert_payee(
            &mut conn,
            &ledger_id,
            &account_id,
            &other_id,
            "grocer ",
            "2026-03-01",
        );
        conn.execute(
            "UPDATE transactions SET created_at = CASE category_id WHEN ?1 THEN ?2 ELSE ?3 END
             WHERE LOWER(TRIM(payee)) = 'grocer'",
            params![
                other_id,
                "2026-09-20T10:00:00.000Z",
                "2026-09-01T10:00:00.000Z"
            ],
        )
        .unwrap();

        let lookup = |payee| last_category_for_payee(&conn, &ledger_id, payee).unwrap();
        assert_eq!(lookup(" GROCER").as_deref(), Some(other_id.as_str()));
        assert_eq!(lookup("Groc"), None);
        assert_eq!(lookup(""), None);
        // Opening balances are never a source, even though the name matches.
        assert_eq!(lookup("Starting Balance"), None);
    }

    #[test]
    fn recent_payees_ignore_recurring_materialisation_and_fall_back_to_date_for_imports() {
        let (mut conn, ledger_id, account_id, category_id) = setup();
        insert_payee(
            &mut conn,
            &ledger_id,
            &account_id,
            &category_id,
            "Typed Payee",
            "2026-09-01",
        );
        set_payee_created_at(&conn, "Typed Payee", "2026-09-01T10:00:00.000Z");

        // Materialised today by a recurring rule, dated earlier: ranks by its date, not today.
        insert_payee(
            &mut conn,
            &ledger_id,
            &account_id,
            &category_id,
            "Rent",
            "2026-08-01",
        );
        set_payee_created_at(&conn, "Rent", "2026-09-26T08:00:00.000Z");
        conn.execute_batch("PRAGMA foreign_keys = OFF;").unwrap();
        conn.execute(
            "UPDATE transactions SET recurring_occurrence_id = 'occurrence-1' WHERE payee = 'Rent'",
            [],
        )
        .unwrap();
        conn.execute_batch("PRAGMA foreign_keys = ON;").unwrap();

        // One import shares a timestamp; its payees are ordered by date.
        for (payee, date) in [
            ("Imported Older", "2026-05-01"),
            ("Imported Newer", "2026-06-01"),
        ] {
            insert_payee(
                &mut conn,
                &ledger_id,
                &account_id,
                &category_id,
                payee,
                date,
            );
            set_payee_created_at(&conn, payee, "2026-08-20T09:00:00.000Z");
        }

        assert_eq!(
            recent_payees(&conn, &ledger_id, None),
            vec!["Typed Payee", "Imported Newer", "Imported Older", "Rent"]
        );
    }

    #[test]
    fn payee_suggestions_are_ledger_wide_recent_and_exclude_transfer_payees() {
        let (mut conn, ledger_id, account_id, category_id) = setup();

        insert_payee(
            &mut conn,
            &ledger_id,
            &account_id,
            &category_id,
            "Coffee Shop",
            "2026-01-01",
        );
        insert_payee(
            &mut conn,
            &ledger_id,
            &account_id,
            &category_id,
            "coffee shop",
            "2026-02-01",
        );
        insert_payee(
            &mut conn,
            &ledger_id,
            &account_id,
            &category_id,
            "Grocery Market",
            "2026-03-01",
        );
        insert_payee(
            &mut conn,
            &ledger_id,
            &account_id,
            &category_id,
            "Market Coffee",
            "2026-03-15",
        );
        insert_payee(
            &mut conn,
            &ledger_id,
            &account_id,
            &category_id,
            "Scooter Rental",
            "2026-03-20",
        );
        insert_payee(
            &mut conn,
            &ledger_id,
            &account_id,
            &category_id,
            "Transfer: Savings",
            "2026-04-01",
        );

        let suggestions = payee_suggestions(&conn, &ledger_id, None, 10).unwrap();
        let payees = suggestions
            .iter()
            .map(|suggestion| suggestion.payee.as_str())
            .collect::<Vec<_>>();

        assert!(payees.contains(&"Grocery Market"));
        assert!(payees.contains(&"coffee shop"));
        assert!(!payees.contains(&"Transfer: Savings"));

        let coffee = payee_suggestions(&conn, &ledger_id, Some("coffee"), 10).unwrap();
        let coffee_payees = coffee
            .iter()
            .map(|suggestion| suggestion.payee.as_str())
            .collect::<Vec<_>>();
        // While searching, the more frequently used payee comes first.
        assert_eq!(coffee_payees, vec!["coffee shop", "Market Coffee"]);
        assert_eq!(coffee[0].transaction_count, 2);
        assert_eq!(coffee[0].last_used_on, "2026-02-01");

        let offee = payee_suggestions(&conn, &ledger_id, Some("offee"), 10).unwrap();
        assert!(offee.is_empty());
    }

    #[test]
    fn transaction_reads_include_loan_provenance_for_account_and_filtered_lists() {
        let (mut conn, ledger_id, account_id, category_id) = setup();
        let interest = create_transaction(
            &mut conn,
            &ledger_id,
            CreateTransactionInput {
                account_id: account_id.clone(),
                category_id: Some(category_id.clone()),
                payee: "Loan interest".into(),
                memo: None,
                amount_minor: -1234,
                date: "2026-01-31".into(),
            },
        )
        .unwrap();
        let adjustment_txn = create_transaction(
            &mut conn,
            &ledger_id,
            CreateTransactionInput {
                account_id: account_id.clone(),
                category_id: Some(category_id),
                payee: "Statement balance adjustment".into(),
                memo: None,
                amount_minor: 12,
                date: "2026-01-31".into(),
            },
        )
        .unwrap();

        conn.execute(
            "INSERT INTO loan_interest_settings
             (account_id, ledger_id, method, accrual_start_date, payee, enabled, created_at, updated_at)
             VALUES (?1, ?2, 'monthly_opening_actual_365', '2026-01-01', 'Loan interest', 1, ?3, ?3)",
            params![account_id, ledger_id, "2026-01-01T00:00:00Z"],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO loan_interest_postings
             (id, account_id, ledger_id, year, month, period_start, period_end,
              opening_balance_minor, interest_amount_minor, calculation_json, calculation_version,
              transaction_id, created_at, updated_at)
             VALUES ('posting-1', ?1, ?2, 2026, 1, '2026-01-01', '2026-01-31',
                     100000, 1234, '{}', 1, ?3, ?4, ?4)",
            params![account_id, ledger_id, interest.id, "2026-02-01T00:00:00Z"],
        )
        .unwrap();

        let loaded = get(&conn, &interest.id).unwrap();
        assert_eq!(
            loaded.loan_interest_posting_id.as_deref(),
            Some("posting-1")
        );
        assert!(is_loan_interest_generated(&conn, &interest.id).unwrap());

        // A plain manual adjustment is not system-owned in any way.
        let loaded_adjustment = get(&conn, &adjustment_txn.id).unwrap();
        assert_eq!(loaded_adjustment.loan_interest_posting_id, None);
        assert!(!is_loan_interest_generated(&conn, &adjustment_txn.id).unwrap());

        let (filtered, total) = list_filtered(&conn, &ledger_id, None, None, None, 1, 20).unwrap();
        assert_eq!(total, 3);
        assert!(filtered
            .iter()
            .any(|txn| { txn.loan_interest_posting_id.as_deref() == Some("posting-1") }));
        assert!(filtered.iter().any(|txn| { txn.id == adjustment_txn.id }));
    }
}
