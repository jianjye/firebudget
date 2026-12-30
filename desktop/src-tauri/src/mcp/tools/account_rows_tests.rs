//! Tests for create_account, delete_transactions and account moves in
//! edit_transactions. A file-backed database is used so commits can take real
//! backups.

use std::path::PathBuf;

use rusqlite::Connection;
use serde_json::{json, Value};

use super::{read, write};
use crate::db::repositories::{accounts as account_repo, transactions as txn_repo};
use crate::domain::accounts::{close_account, create_account};
use crate::domain::budgets::set_budget_amount;
use crate::domain::categories::{create_category, create_category_group};
use crate::domain::ledgers::create_ledger;
use crate::domain::timestamps::today_local;
use crate::domain::transactions::{create_transaction, reconcile_to_statement, set_cleared_checked};
use crate::domain::transfers::create_transfer;
use crate::errors::AppError;
use crate::types::dto::{
    CreateAccountInput, CreateLedgerInput, CreateTransactionInput, CreateTransferInput,
};

struct Fx {
    conn: Connection,
    dir: tempfile::TempDir,
    ledger: String,
    checking: String,
    savings: String,
    visa: String,
    groceries: String,
    house: String,
}

fn account(conn: &mut Connection, ledger: &str, name: &str, kind: &str, transfer: Option<&str>) -> String {
    create_account(
        conn,
        ledger,
        CreateAccountInput {
            name: name.into(),
            account_type: kind.into(),
            transfer_category_id: transfer.map(Into::into),
            opening_balance_minor: None,
        },
    )
    .unwrap()
    .id
}

fn fx() -> Fx {
    let dir = tempfile::tempdir().unwrap();
    let mut conn = crate::db::connection::open_connection(&dir.path().join("app.db")).unwrap();
    crate::db::migrations::run_all(&conn).unwrap();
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
    .unwrap()
    .id;
    let checking = account(&mut conn, &ledger, "Checking", "cash", None);
    let savings = account(&mut conn, &ledger, "Savings", "cash", None);
    let visa = account(&mut conn, &ledger, "Visa", "credit", None);
    let group = create_category_group(&conn, &ledger, "Everyday").unwrap().id;
    let groceries = create_category(&conn, &ledger, &group, "Groceries").unwrap().id;
    let house = create_category(&conn, &ledger, &group, "House").unwrap().id;
    Fx { conn, dir, ledger, checking, savings, visa, groceries, house }
}

impl Fx {
    fn txn(&mut self, account: &str, payee: &str, amount: i64, date: &str, category: Option<&str>) -> String {
        create_transaction(
            &mut self.conn,
            &self.ledger,
            CreateTransactionInput {
                account_id: account.into(),
                category_id: category.map(Into::into),
                payee: payee.into(),
                memo: None,
                amount_minor: amount,
                date: date.into(),
            },
        )
        .unwrap()
        .id
    }

    fn transfer(&mut self, from: &str, to: &str, amount: i64, date: &str) -> (String, String) {
        let t = create_transfer(
            &mut self.conn,
            &self.ledger,
            CreateTransferInput {
                from_account_id: from.into(),
                to_account_id: to.into(),
                amount_minor: amount,
                date: date.into(),
                memo: None,
            },
        )
        .unwrap();
        (t.outflow_transaction.id, t.inflow_transaction.id)
    }

    fn balance(&self, account: &str) -> i64 {
        txn_repo::account_balance(&self.conn, account).unwrap()
    }

    /// The newest row's stored running balance must equal the account balance.
    fn assert_running_balance(&self, account: &str) {
        let rows = txn_repo::list_by_account(&self.conn, &self.ledger, account).unwrap();
        let newest = rows.first().map(|t| t.running_balance_minor).unwrap_or(0);
        assert_eq!(newest, self.balance(account), "running balance of {account}");
    }

    fn starting_row(&self, account: &str) -> String {
        txn_repo::list_by_account(&self.conn, &self.ledger, account)
            .unwrap()
            .into_iter()
            .find(|t| t.payee == "Starting Balance")
            .unwrap()
            .id
    }

    fn backups(&self) -> PathBuf {
        self.dir.path().join("backups")
    }

    fn backup_count(&self) -> usize {
        std::fs::read_dir(self.backups()).map(|d| d.count()).unwrap_or(0)
    }

    fn snap(&self) -> impl Fn() -> Result<PathBuf, AppError> {
        let dir = self.backups();
        move || {
            std::fs::create_dir_all(&dir).unwrap();
            Ok(dir.clone())
        }
    }

    fn month(&mut self, month: &str) -> Value {
        read::run_get_budget_month(&mut self.conn, json!({"month": month})).unwrap().0
    }

    fn activity(&mut self, month: &str, category: &str) -> i64 {
        let m = self.month(month);
        m["groups"].as_array().unwrap().iter()
            .flat_map(|g| g["categories"].as_array().unwrap().clone())
            .find(|c| c["id"] == json!(category))
            .unwrap()["activity_minor"]
            .as_i64()
            .unwrap()
    }

    fn atb(&mut self, month: &str) -> i64 {
        self.month(month)["available_to_budget_minor"].as_i64().unwrap()
    }

    fn system_category(&self, key: &str) -> String {
        crate::db::repositories::categories::list(&self.conn, &self.ledger)
            .unwrap()
            .into_iter()
            .find(|c| c.system_key.as_deref() == Some(key))
            .unwrap()
            .id
    }

    fn exists(&self, id: &str) -> bool {
        txn_repo::get(&self.conn, id).is_ok()
    }

    fn reconcile(&mut self, account: &str, ids: &[String]) {
        set_cleared_checked(&mut self.conn, &self.ledger, ids, true).unwrap();
        let cleared = txn_repo::cleared_totals(&self.conn, &self.ledger, Some(account)).unwrap().0;
        reconcile_to_statement(&mut self.conn, &self.ledger, account, cleared).unwrap();
    }
}

fn no_snapshot() -> Result<PathBuf, AppError> {
    panic!("this call must not take a backup")
}

fn delete(f: &mut Fx, ids: &[&str], dry_run: bool, allow_reconciled: bool) -> Result<(Value, super::Effects), super::ToolError> {
    let args = json!({"transaction_ids": ids, "dry_run": dry_run, "allow_reconciled": allow_reconciled});
    if dry_run {
        write::run_delete_transactions(&mut f.conn, args, &no_snapshot)
    } else {
        let snap = f.snap();
        write::run_delete_transactions(&mut f.conn, args, &snap)
    }
}

fn edit(f: &mut Fx, rows: Value, dry_run: bool, allow_reconciled: bool) -> Result<(Value, super::Effects), super::ToolError> {
    let args = json!({"rows": rows, "dry_run": dry_run, "allow_reconciled": allow_reconciled});
    if dry_run {
        write::run_edit_transactions(&mut f.conn, args, &no_snapshot)
    } else {
        let snap = f.snap();
        write::run_edit_transactions(&mut f.conn, args, &snap)
    }
}

// ---------- create_account ----------

#[test]
fn create_account_previews_then_creates_each_type_with_its_starting_balance_semantics() {
    let mut f = fx();
    let inflow = f.system_category("inflow");
    let adjustment = f.system_category("asset_adjustment");
    let accounts_before = account_repo::list(&f.conn, &f.ledger).unwrap().len();
    let atb_before = f.atb("2026-10");

    // Preview: nothing is written and no id is handed out.
    let args = json!({"name":"Petty Cash","type":"cash","opening_balance_minor":75_000,
                      "opening_date":"2026-10-01","dry_run":true});
    let (out, effects) = write::run_create_account(&mut f.conn, args.clone()).unwrap();
    assert_eq!(out["dry_run"], true);
    assert_eq!(out["account"]["id"], Value::Null);
    assert_eq!(out["account"]["type"], "cash");
    assert_eq!(out["starting_balance"], json!({"date":"2026-10-01","amount_minor":75_000,
                                               "category_id":inflow,"budget_impact":true}));
    assert!(effects.import_complete.is_none());
    assert_eq!(account_repo::list(&f.conn, &f.ledger).unwrap().len(), accounts_before);

    // cash: Inflow, counted in Available to Budget for the opening month.
    let mut commit = args;
    commit["dry_run"] = json!(false);
    let (out, effects) = write::run_create_account(&mut f.conn, commit).unwrap();
    let cash = out["account"]["id"].as_str().unwrap().to_string();
    assert!(effects.import_complete.is_some());
    assert_eq!(f.balance(&cash), 75_000);
    assert_eq!(f.atb("2026-10") - atb_before, 75_000);
    let start = txn_repo::get(&f.conn, &f.starting_row(&cash)).unwrap();
    assert_eq!((start.date.as_str(), start.budget_impact), ("2026-10-01", true));

    // credit: owed balance is negative, still Inflow semantics.
    let (out, _) = write::run_create_account(
        &mut f.conn,
        json!({"name":"Amex","type":"credit","opening_balance_minor":-20_000,"opening_date":"2026-10-02","dry_run":false}),
    )
    .unwrap();
    assert_eq!(out["starting_balance"]["category_id"], json!(inflow));
    assert_eq!(out["starting_balance"]["budget_impact"], true);
    assert_eq!(f.atb("2026-10") - atb_before, 55_000);

    // loan and tracking: asset adjustment, off budget, need a transfer category.
    let err = write::run_create_account(
        &mut f.conn,
        json!({"name":"Mortgage","type":"loan","opening_balance_minor":-500_000,"dry_run":true}),
    )
    .unwrap_err();
    assert_eq!(err.code, "invalid_arguments");
    for (name, kind, amount) in [("Mortgage", "loan", -500_000), ("House value", "tracking", 900_000)] {
        let (out, _) = write::run_create_account(
            &mut f.conn,
            json!({"name":name,"type":kind,"transfer_category_id":f.house,"opening_balance_minor":amount,
                   "opening_date":"2026-10-03","dry_run":false}),
        )
        .unwrap();
        let id = out["account"]["id"].as_str().unwrap().to_string();
        assert_eq!(out["account"]["transfer_category_id"], json!(f.house));
        assert_eq!(out["starting_balance"]["category_id"], json!(adjustment));
        assert_eq!(out["starting_balance"]["budget_impact"], false);
        assert_eq!(f.balance(&id), amount);
    }
    assert_eq!(f.atb("2026-10") - atb_before, 55_000, "off-budget balances leave ATB alone");

    // Without opening_date the row is dated today, as in the app.
    let (out, _) = write::run_create_account(&mut f.conn, json!({"name":"Wallet","type":"cash","dry_run":false})).unwrap();
    assert_eq!(out["starting_balance"]["date"], today_local().format("%Y-%m-%d").to_string());
    assert_eq!(out["starting_balance"]["amount_minor"], 0);
}

#[test]
fn create_account_rejects_duplicates_bad_types_and_future_dates() {
    let mut f = fx();
    let before = account_repo::list(&f.conn, &f.ledger).unwrap().len();
    let err = write::run_create_account(&mut f.conn, json!({"name":" checking ","type":"cash","dry_run":true})).unwrap_err();
    assert_eq!(err.code, "already_exists");
    assert_eq!(err.rows, Some(json!({"id": f.checking})));
    close_account(&f.conn, &f.savings).unwrap();
    let err = write::run_create_account(&mut f.conn, json!({"name":"Savings","type":"cash","dry_run":true})).unwrap_err();
    assert_eq!(err.code, "already_exists");
    assert!(err.message.contains("closed"));
    for bad in [
        json!({"name":"X","type":"brokerage","dry_run":false}),
        json!({"name":"X","type":"cash","transfer_category_id":f.house,"dry_run":false}),
        json!({"name":"  ","type":"cash","dry_run":false}),
        json!({"name":"X","type":"cash","opening_date":"2999-01-01","dry_run":false}),
        json!({"name":"X","type":"cash","opening_date":"2026-02-30","dry_run":false}),
        json!({"name":"X","type":"cash"}),
    ] {
        let err = write::run_create_account(&mut f.conn, bad.clone()).unwrap_err();
        assert_eq!(err.code, "invalid_arguments", "{bad}");
    }
    assert_eq!(account_repo::list(&f.conn, &f.ledger).unwrap().len(), before);
}

// ---------- delete_transactions ----------

#[test]
fn delete_previews_then_removes_a_regular_row_and_recalculates_budget_and_balances() {
    let mut f = fx();
    let (c, g) = (f.checking.clone(), f.groceries.clone());
    f.txn(&c, "Salary", 100_000, "2026-10-01", None);
    let shop = f.txn(&c, "Tesco", -12_000, "2026-10-05", Some(&g));
    f.txn(&c, "Later", -1_000, "2026-10-09", None);
    set_budget_amount(&mut f.conn, &f.ledger, &g, 2026, 10, 30_000).unwrap();
    set_budget_amount(&mut f.conn, &f.ledger, &g, 2026, 11, 0).unwrap();
    assert_eq!(f.activity("2026-10", &g), -12_000);

    let (out, effects) = delete(&mut f, &[&shop], true, false).unwrap();
    assert_eq!(out["dry_run"], true);
    assert_eq!(out["deleted"].as_array().unwrap().len(), 1);
    assert_eq!(out["deleted"][0]["id"], json!(shop));
    assert_eq!(out["deleted"][0]["counterpart_of"], Value::Null);
    assert_eq!(out["accounts"], json!([{"account_id":c,"balance_before_minor":87_000,"balance_after_minor":99_000}]));
    assert!(effects.import_complete.is_none());
    assert!(f.exists(&shop));
    assert_eq!(f.backup_count(), 0);

    let (out, effects) = delete(&mut f, &[&shop], false, false).unwrap();
    assert_eq!(out["dry_run"], false);
    assert!(effects.import_complete.is_some());
    assert!(!f.exists(&shop));
    assert_eq!(f.backup_count(), 1);
    assert_eq!(f.balance(&c), 99_000);
    f.assert_running_balance(&c);
    assert_eq!(f.activity("2026-10", &g), 0);
    let nov = f.month("2026-11");
    let groceries_nov = nov["groups"].as_array().unwrap().iter()
        .flat_map(|g| g["categories"].as_array().unwrap().clone())
        .find(|c| c["id"] == json!(g)).unwrap();
    assert_eq!(groceries_nov["available_minor"], 30_000, "the cascade carries the refund forward");
}

#[test]
fn delete_one_side_of_a_transfer_deletes_both() {
    let mut f = fx();
    let (c, s) = (f.checking.clone(), f.savings.clone());
    f.txn(&c, "Salary", 100_000, "2026-10-01", None);
    let (out_side, in_side) = f.transfer(&c, &s, 9_999, "2026-10-07");

    let (out, _) = delete(&mut f, &[&in_side], true, false).unwrap();
    let deleted = out["deleted"].as_array().unwrap();
    assert_eq!(deleted.len(), 2);
    assert_eq!(deleted[1]["id"], json!(out_side));
    assert_eq!(deleted[1]["counterpart_of"], json!(in_side));
    assert_eq!(out["accounts"].as_array().unwrap().len(), 2);

    delete(&mut f, &[&in_side], false, false).unwrap();
    assert!(!f.exists(&in_side) && !f.exists(&out_side));
    assert_eq!((f.balance(&c), f.balance(&s)), (100_000, 0));
    f.assert_running_balance(&c);
    f.assert_running_balance(&s);

    // Listing both sides deletes each once.
    let (a, b) = f.transfer(&c, &s, 500, "2026-10-08");
    let (out, _) = delete(&mut f, &[&a, &b], false, false).unwrap();
    assert_eq!(out["deleted"].as_array().unwrap().len(), 2);
    assert!(out["deleted"].as_array().unwrap().iter().all(|r| r["counterpart_of"].is_null()));
}

#[test]
fn delete_refuses_reconciled_rows_without_the_flag_and_protected_rows_always() {
    let mut f = fx();
    let (c, s, v) = (f.checking.clone(), f.savings.clone(), f.visa.clone());
    let locked = f.txn(&c, "Rent", -50_000, "2026-10-01", None);
    f.reconcile(&c, &[locked.clone()]);

    let (out, _) = delete(&mut f, &[&locked], true, false).unwrap();
    assert_eq!(out["warnings"][0]["transaction_id"], json!(locked));
    assert_eq!(out["warnings"][0]["code"], "reconciled_transaction");
    let err = delete(&mut f, &[&locked], false, false).unwrap_err();
    assert_eq!(err.code, "reconciled_locked");
    assert!(f.exists(&locked));
    assert_eq!(f.backup_count(), 0, "a refused commit takes no backup");
    delete(&mut f, &[&locked], false, true).unwrap();
    assert!(!f.exists(&locked));

    // A reconciled counterpart protects the pair.
    let (out_side, in_side) = f.transfer(&s, &v, 1_000, "2026-10-02");
    f.reconcile(&v, &[in_side.clone()]);
    let err = delete(&mut f, &[&out_side], false, false).unwrap_err();
    assert_eq!(err.code, "reconciled_locked");
    assert!(f.exists(&out_side) && f.exists(&in_side));

    // Starting Balance, closed accounts, duplicates and unknown ids: the whole
    // batch is refused and every problem listed.
    let starting = f.starting_row(&c);
    let ok = f.txn(&c, "Fine", -1, "2026-10-03", None);
    let closed = f.txn(&s, "Old", -1, "2026-10-03", None);
    close_account(&f.conn, &s).unwrap();
    let err = delete(&mut f, &[&ok, &starting, &closed, &ok, "nope"], true, false).unwrap_err();
    assert_eq!(err.code, "invalid_rows");
    let rows = err.rows.unwrap();
    let indexes: Vec<i64> = rows.as_array().unwrap().iter().map(|r| r["index"].as_i64().unwrap()).collect();
    assert_eq!(indexes, vec![1, 2, 3, 4]);
    assert!(rows[0]["problem"].as_str().unwrap().contains("Starting Balance"));
    assert!(rows[1]["problem"].as_str().unwrap().contains("closed"));
    assert!(f.exists(&ok));

    // The open side of a transfer whose counterpart is on a closed account.
    let err = delete(&mut f, &[&out_side], true, true).unwrap_err();
    assert_eq!(err.code, "invalid_rows");

    let err = write::run_delete_transactions(&mut f.conn, json!({"transaction_ids":[],"dry_run":true}), &no_snapshot).unwrap_err();
    assert_eq!(err.code, "invalid_arguments");
}

// ---------- edit_transactions account moves ----------

#[test]
fn moving_a_row_updates_both_accounts_and_budget_activity_by_account_type() {
    let mut f = fx();
    let (c, v, g) = (f.checking.clone(), f.visa.clone(), f.groceries.clone());
    f.txn(&c, "Salary", 100_000, "2026-10-01", None);
    let shop = f.txn(&c, "Tesco", -12_000, "2026-10-05", Some(&g));
    f.txn(&v, "Coffee", -500, "2026-10-06", None);
    set_budget_amount(&mut f.conn, &f.ledger, &g, 2026, 10, 30_000).unwrap();

    let (out, effects) = edit(&mut f, json!([{"transaction_id":shop,"changes":{"account_id":v}}]), true, false).unwrap();
    assert_eq!(out["updated"], 1);
    assert_eq!(out["transactions"][0]["before"]["account_id"], json!(c));
    assert_eq!(out["transactions"][0]["after"]["account_id"], json!(v));
    assert!(effects.import_complete.is_none());
    assert_eq!(txn_repo::get(&f.conn, &shop).unwrap().account_id, c);

    let (_, effects) = edit(&mut f, json!([{"transaction_id":shop,"changes":{"account_id":v}}]), false, false).unwrap();
    assert!(effects.import_complete.is_some(), "a move refreshes every list");
    let mut accounts = effects.running_balance_accounts.clone();
    accounts.sort();
    let mut expected = vec![c.clone(), v.clone()];
    expected.sort();
    assert_eq!(accounts, expected);
    assert_eq!(f.backup_count(), 1);
    assert_eq!((f.balance(&c), f.balance(&v)), (100_000, -12_500));
    f.assert_running_balance(&c);
    f.assert_running_balance(&v);
    // Cash to credit: both on budget, so the category's activity is unchanged.
    assert_eq!(f.activity("2026-10", &g), -12_000);

    // Onto a tracking account the row leaves the budget.
    let tracking = account(&mut f.conn, &f.ledger, "Shares", "tracking", Some(&f.house));
    edit(&mut f, json!([{"transaction_id":shop,"changes":{"account_id":tracking}}]), false, false).unwrap();
    let moved = txn_repo::get(&f.conn, &shop).unwrap();
    assert!(!moved.budget_impact);
    assert_eq!(f.activity("2026-10", &g), 0);
    assert_eq!(f.balance(&tracking), -12_000);
    f.assert_running_balance(&v);
    f.assert_running_balance(&tracking);
}

#[test]
fn moves_refuse_transfers_starting_balances_closed_accounts_and_need_reconciled_agreement() {
    let mut f = fx();
    let (c, s, v) = (f.checking.clone(), f.savings.clone(), f.visa.clone());
    let (out_side, _) = f.transfer(&c, &s, 1_000, "2026-10-02");
    let starting = f.starting_row(&c);
    let row = f.txn(&c, "Shop", -100, "2026-10-03", None);
    let closed = account(&mut f.conn, &f.ledger, "Old", "cash", None);
    close_account(&f.conn, &closed).unwrap();

    for (id, target, needle) in [
        (&out_side, &v, "Transfers cannot move"),
        (&out_side, &s, "Transfers cannot move"),
        (&starting, &v, "Starting Balance"),
        (&row, &closed, "closed account"),
        (&row, &"nope".to_string(), "not found"),
    ] {
        let err = edit(&mut f, json!([{"transaction_id":id,"changes":{"account_id":target}}]), true, false).unwrap_err();
        assert_eq!(err.code, "invalid_rows");
        let problem = err.rows.unwrap()[0]["problem"].as_str().unwrap().to_string();
        assert!(problem.contains(needle), "{problem}");
    }

    // Naming a transfer's own account is not a move, even beside another change.
    edit(&mut f, json!([{"transaction_id":out_side,"changes":{"account_id":c,"amount_minor":-2_000}}]), false, false).unwrap();
    assert_eq!(txn_repo::get(&f.conn, &out_side).unwrap().amount_minor, -2_000);

    f.reconcile(&c, &[row.clone()]);
    let (out, _) = edit(&mut f, json!([{"transaction_id":row,"changes":{"account_id":v}}]), true, false).unwrap();
    assert_eq!(out["warnings"][0]["financial_change"], true);
    let err = edit(&mut f, json!([{"transaction_id":row,"changes":{"account_id":v}}]), false, false).unwrap_err();
    assert_eq!(err.code, "reconciled_locked");
    assert_eq!(txn_repo::get(&f.conn, &row).unwrap().account_id, c);
    edit(&mut f, json!([{"transaction_id":row,"changes":{"account_id":v}}]), false, true).unwrap();
    assert_eq!(txn_repo::get(&f.conn, &row).unwrap().account_id, v);

    // Moving a row to the account it is already on is a no-op without backup.
    let before = f.backup_count();
    let (out, _) = edit(&mut f, json!([{"transaction_id":row,"changes":{"account_id":v}}]), false, true).unwrap();
    assert_eq!(out["updated"], 0);
    assert_eq!(f.backup_count(), before);
}

// ---------- revert_import after deletes ----------

fn import(f: &mut Fx, account: &str, rows: Value) -> Value {
    let dir = f.backups();
    std::fs::create_dir_all(&dir).unwrap();
    write::run_import_transactions_at(
        &mut f.conn,
        json!({"account_id":account,"dry_run":false,"acknowledge_warnings":true,"rows":rows}),
        &dir,
    )
    .unwrap()
    .0
}

fn revert(f: &mut Fx, import_id: &str, dry_run: bool) -> Result<Value, super::ToolError> {
    let args = json!({"import_id": import_id, "dry_run": dry_run});
    if dry_run {
        write::run_revert_import(&mut f.conn, args, &no_snapshot).map(|r| r.0)
    } else {
        let snap = f.snap();
        write::run_revert_import(&mut f.conn, args, &snap).map(|r| r.0)
    }
}

#[test]
fn revert_skips_rows_deleted_since_with_a_warning_and_undoes_the_rest() {
    let mut f = fx();
    let (c, s, v) = (f.checking.clone(), f.savings.clone(), f.visa.clone());
    let card_payment = f.txn(&v, "PAYMENT THANK YOU", 20_000, "2026-10-15", None);
    let out = import(&mut f, &c, json!([
        {"date":"2026-10-02","payee":"Shop","amount_minor":-1_500},
        {"date":"2026-10-03","payee":"Gym","amount_minor":-9_000},
        {"date":"2026-10-15","payee":"Visa payment","amount_minor":-20_000,"transfer_account_id":v},
        {"date":"2026-10-16","payee":"To savings","amount_minor":-5_000,"transfer_account_id":s}]));
    let import_id = out["import_id"].as_str().unwrap().to_string();
    let rows = out["rows"].as_array().unwrap();
    let id = |i: usize| rows[i]["transaction_id"].as_str().unwrap().to_string();
    let (shop, gym, visa_payment, to_savings) = (id(0), id(1), id(2), id(3));

    // Delete a regular row, the created transfer, and the linked transfer.
    delete(&mut f, &[&shop, &to_savings, &visa_payment], false, false).unwrap();

    let out = revert(&mut f, &import_id, true).unwrap();
    let removed: Vec<&str> = out["removed"].as_array().unwrap().iter().map(|r| r["id"].as_str().unwrap()).collect();
    assert_eq!(removed, vec![gym.as_str()]);
    assert_eq!(out["restored"], json!([]), "a linked transfer deleted since does not bring back the row it replaced");
    let warnings = out["warnings"].as_array().unwrap();
    assert_eq!(warnings.len(), 5, "the regular row plus both sides of each transfer");
    assert!(warnings.iter().all(|w| w["code"] == "already_removed"));
    assert!(warnings.iter().any(|w| w["transaction_id"] == json!(shop) && w["row"]["payee"] == "Shop"));
    assert!(warnings.iter().any(|w| w["message"].as_str().unwrap().contains("not restored")));

    revert(&mut f, &import_id, false).unwrap();
    assert!(!f.exists(&gym));
    assert!(!f.exists(&card_payment));
    assert_eq!((f.balance(&c), f.balance(&s), f.balance(&v)), (0, 0, 0));
    f.assert_running_balance(&c);
    assert_eq!(revert(&mut f, &import_id, true).unwrap_err().code, "not_revertible");
}

#[test]
fn revert_still_blocks_a_created_row_a_later_import_replaced() {
    let mut f = fx();
    let (c, v) = (f.checking.clone(), f.visa.clone());
    // The card import creates a regular payment row...
    let out = import(&mut f, &v, json!([{"date":"2026-10-15","payee":"PAYMENT","amount_minor":20_000}]));
    let card_import = out["import_id"].as_str().unwrap().to_string();
    // ...which a later checking import converts into a transfer counterpart.
    let out = import(&mut f, &c, json!([
        {"date":"2026-10-15","payee":"Visa payment","amount_minor":-20_000,"transfer_account_id":v}]));
    assert_eq!(out["summary"]["transfer_linked"], 1);
    let err = revert(&mut f, &card_import, true).unwrap_err();
    assert_eq!(err.code, "revert_blocked");
    assert!(err.rows.unwrap()[0]["problem"].as_str().unwrap().contains("later import"));
}
