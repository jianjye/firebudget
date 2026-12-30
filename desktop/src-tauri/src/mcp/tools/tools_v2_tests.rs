//! Tests for the budget, search, spending, scheduled, payee rename and revert tools.
//! A file-backed database is used so commits can take real backups.

use std::path::PathBuf;

use rusqlite::Connection;
use serde_json::{json, Value};

use super::{read, write};
use crate::db::repositories::transactions as txn_repo;
use crate::domain::accounts::{close_account, create_account};
use crate::domain::budgets::set_budget_amount;
use crate::domain::categories::{create_category, create_category_group, set_category_hidden};
use crate::domain::ledgers::create_ledger;
use crate::domain::transactions::{create_transaction, reconcile_to_statement, set_cleared_checked};
use crate::domain::transfers::create_transfer;
use crate::errors::AppError;
use crate::types::dto::{
    CreateAccountInput, CreateLedgerInput, CreateRecurringRuleInput, CreateTransactionInput,
    CreateTransferInput,
};

struct Fx {
    conn: Connection,
    dir: tempfile::TempDir,
    ledger: String,
    checking: String,
    savings: String,
    visa: String,
    group: String,
    groceries: String,
    dining: String,
}

fn account(conn: &mut Connection, ledger: &str, name: &str, kind: &str) -> String {
    create_account(
        conn,
        ledger,
        CreateAccountInput {
            name: name.into(),
            account_type: kind.into(),
            transfer_category_id: None,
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
    let checking = account(&mut conn, &ledger, "Checking", "cash");
    let savings = account(&mut conn, &ledger, "Savings", "cash");
    let visa = account(&mut conn, &ledger, "Visa", "credit");
    let group = create_category_group(&conn, &ledger, "Everyday").unwrap().id;
    let groceries = create_category(&conn, &ledger, &group, "Groceries").unwrap().id;
    let dining = create_category(&conn, &ledger, &group, "Dining").unwrap().id;
    Fx { conn, dir, ledger, checking, savings, visa, group, groceries, dining }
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
}

fn no_snapshot() -> Result<PathBuf, AppError> {
    panic!("this call must not take a backup")
}

// ---------- list_transactions search ----------

#[test]
fn list_transactions_searches_every_account_with_filters() {
    let mut f = fx();
    let (c, v) = (f.checking.clone(), f.visa.clone());
    let g = f.groceries.clone();
    f.txn(&c, "Harbor Courts Online", -3000, "2026-10-02", Some(&g));
    f.txn(&v, "HARBOR COURTS", -4500, "2026-10-20", None);
    f.txn(&v, "Shell", -4500, "2026-10-21", Some(&g));

    let (out, _) = read::run_list_transactions(&mut f.conn, json!({"payee":"harbor courts"})).unwrap();
    let rows = out["transactions"].as_array().unwrap();
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0]["account_name"], "Checking");
    assert_eq!(rows[1]["account_name"], "Visa");

    let (out, _) = read::run_list_transactions(&mut f.conn, json!({"amount_minor":-4500})).unwrap();
    assert_eq!(out["transactions"].as_array().unwrap().len(), 2);
    let (out, _) = read::run_list_transactions(&mut f.conn, json!({"category_id":null})).unwrap();
    assert_eq!(out["transactions"][0]["payee"], "HARBOR COURTS");
    let (out, _) = read::run_list_transactions(
        &mut f.conn,
        json!({"category_id":g,"min_amount_minor":-4000,"from":"2026-10-01","to":"2026-10-31"}),
    )
    .unwrap();
    assert_eq!(out["transactions"].as_array().unwrap().len(), 1);
    let err = read::run_list_transactions(&mut f.conn, json!({"amount_minor":1,"max_amount_minor":2})).unwrap_err();
    assert_eq!(err.code, "invalid_arguments");
}

// ---------- list_accounts reconciliation ----------

#[test]
fn list_accounts_reports_last_reconciliation() {
    let mut f = fx();
    let c = f.checking.clone();
    let a = f.txn(&c, "Pay", 100_000, "2026-09-01", None);
    let b = f.txn(&c, "Shop", -2_500, "2026-09-20", None);
    f.txn(&c, "Later", -1_000, "2026-10-03", None);
    set_cleared_checked(&mut f.conn, &f.ledger, &[a, b.clone()], true).unwrap();
    reconcile_to_statement(&mut f.conn, &f.ledger, &c, 97_500).unwrap();

    let (out, _) = read::run_list_accounts(&mut f.conn, json!({})).unwrap();
    let checking = out.as_array().unwrap().iter().find(|a| a["id"] == json!(c)).unwrap();
    let last = &checking["last_reconciliation"];
    assert_eq!(last["reconciled_balance_minor"], 97_500);
    assert_eq!(last["latest_transaction_id"], json!(b));
    assert_eq!(last["latest_transaction_date"], "2026-09-20");
    assert!(last["reconciled_at"].is_string());
    let savings = out.as_array().unwrap().iter().find(|a| a["id"] == json!(f.savings)).unwrap();
    assert!(savings.get("last_reconciliation").is_none());
}

// ---------- budget month ----------

#[test]
fn budget_month_reads_and_assignments_preview_then_commit_with_cascade() {
    let mut f = fx();
    let (c, g, d) = (f.checking.clone(), f.groceries.clone(), f.dining.clone());
    let inflow = crate::db::repositories::categories::list(&f.conn, &f.ledger)
        .unwrap()
        .into_iter()
        .find(|c| c.system_key.as_deref() == Some("inflow"))
        .unwrap()
        .id;
    f.txn(&c, "Salary", 500_000, "2026-11-01", Some(&inflow));
    f.txn(&c, "Market", -12_000, "2026-11-05", Some(&g));
    set_budget_amount(&mut f.conn, &f.ledger, &g, 2026, 11, 30_000).unwrap();

    let (month, _) = read::run_get_budget_month(&mut f.conn, json!({"month":"2026-11"})).unwrap();
    assert_eq!(month["available_to_budget_minor"], 470_000);
    let cat = |m: &Value, id: &str| -> Value {
        m["groups"].as_array().unwrap().iter()
            .flat_map(|g| g["categories"].as_array().unwrap().clone())
            .find(|c| c["id"] == json!(id)).unwrap()
    };
    let groceries = cat(&month, &g);
    assert_eq!(groceries["assigned_minor"], 30_000);
    assert_eq!(groceries["activity_minor"], -12_000);
    assert_eq!(groceries["available_minor"], 18_000);

    // Move 10,000 from Groceries to Dining: preview writes nothing.
    let batch = json!({"month":"2026-11","dry_run":true,"rows":[
        {"category_id":g,"assigned_minor":20_000},{"category_id":d,"assigned_minor":10_000}]});
    let (out, effects) = write::run_set_budget_amounts(&mut f.conn, batch.clone()).unwrap();
    assert_eq!(out["dry_run"], true);
    assert_eq!(out["updated"], 2);
    assert_eq!(out["months"].as_array().unwrap().len(), 1);
    let nov = &out["months"][0];
    assert_eq!(nov["month"], "2026-11");
    assert_eq!(nov["changes"][0]["before"]["available_minor"], 18_000);
    assert_eq!(nov["changes"][0]["after"]["available_minor"], 8_000);
    assert_eq!(nov["available_to_budget_before_minor"], 470_000);
    assert_eq!(nov["available_to_budget_after_minor"], 470_000);
    assert!(effects.budget_months.is_empty());
    let (again, _) = read::run_get_budget_month(&mut f.conn, json!({"month":"2026-11"})).unwrap();
    assert_eq!(again, month);

    let mut commit = batch;
    commit["dry_run"] = json!(false);
    let (out, effects) = write::run_set_budget_amounts(&mut f.conn, commit.clone()).unwrap();
    assert_eq!(out["updated"], 2);
    assert_eq!(effects.budget_months, vec![(f.ledger.clone(), 2026, 11)]);
    assert_eq!(f.backup_count(), 0, "budget commits take no backup");

    // Rollover cascades into December.
    let (dec, _) = read::run_get_budget_month(&mut f.conn, json!({"month":"2026-12"})).unwrap();
    let dining = cat(&dec, &d);
    assert_eq!(dining["available_minor"], 10_000);

    // Re-sending the same amounts is a no-op.
    let (out, _) = write::run_set_budget_amounts(&mut f.conn, commit).unwrap();
    assert_eq!(out["updated"], 0);
    assert_eq!(out["dry_run"], false);
}

#[test]
fn budget_assignment_rejects_bad_rows_and_months() {
    let mut f = fx();
    let hidden = create_category(&f.conn, &f.ledger, &f.group, "Old").unwrap().id;
    set_category_hidden(&f.conn, &hidden, true).unwrap();
    let inflow = crate::db::repositories::categories::list(&f.conn, &f.ledger)
        .unwrap()
        .into_iter()
        .find(|c| c.system_key.as_deref() == Some("inflow"))
        .unwrap()
        .id;
    let g = f.groceries.clone();
    let err = write::run_set_budget_amounts(
        &mut f.conn,
        json!({"month":"2026-11","dry_run":false,"rows":[
            {"category_id":g,"assigned_minor":1},{"category_id":g,"assigned_minor":2},
            {"category_id":hidden,"assigned_minor":1},{"category_id":inflow,"assigned_minor":1},
            {"category_id":"nope","assigned_minor":1}]}),
    )
    .unwrap_err();
    assert_eq!(err.code, "invalid_rows");
    let idx: Vec<i64> = err.rows.unwrap().as_array().unwrap().iter().map(|r| r["index"].as_i64().unwrap()).collect();
    assert_eq!(idx, vec![1, 2, 3, 4]);
    for month in ["2026-13", "26-11", "2026-1", "1999-12"] {
        let err = read::run_get_budget_month(&mut f.conn, json!({"month":month})).unwrap_err();
        assert_eq!(err.code, "invalid_arguments", "{month}");
    }
    assert_eq!(
        write::run_set_budget_amounts(&mut f.conn, json!({"month":"2026-11","rows":[]})).unwrap_err().code,
        "invalid_arguments"
    );
}

// ---------- multi-month budget ----------

fn inflow_id(f: &Fx) -> String {
    crate::db::repositories::categories::list(&f.conn, &f.ledger)
        .unwrap()
        .into_iter()
        .find(|c| c.system_key.as_deref() == Some("inflow"))
        .unwrap()
        .id
}

fn range_row(out: &Value, id: &str) -> Value {
    out["categories"].as_array().unwrap().iter().find(|c| c["id"] == json!(id)).unwrap().clone()
}

#[test]
fn budget_range_reads_months_column_wise_with_default_and_cap() {
    let mut f = fx();
    let (c, g, d) = (f.checking.clone(), f.groceries.clone(), f.dining.clone());
    let inflow = inflow_id(&f);
    f.txn(&c, "Salary", 100_000, "2026-01-01", Some(&inflow));
    f.txn(&c, "Market", -4_000, "2026-02-10", Some(&g));
    set_budget_amount(&mut f.conn, &f.ledger, &g, 2026, 1, 10_000).unwrap();

    let (out, _) = read::run_get_budget_range(&mut f.conn, json!({"from":"2026-01","to":"2026-03"})).unwrap();
    assert_eq!(out["months"], json!(["2026-01", "2026-02", "2026-03"]));
    assert_eq!(out["available_to_budget_minor"], json!([90_000, 90_000, 90_000]));
    let groceries = range_row(&out, &g);
    assert_eq!(groceries["name"], "Groceries");
    assert_eq!(groceries["assigned_minor"], json!([10_000, 0, 0]));
    assert_eq!(groceries["activity_minor"], json!([0, -4_000, 0]));
    assert_eq!(groceries["available_minor"], json!([10_000, 6_000, 6_000]));

    // Each month matches get_budget_month.
    for (i, month) in ["2026-01", "2026-02", "2026-03"].iter().enumerate() {
        let (m, _) = read::run_get_budget_month(&mut f.conn, json!({"month":month})).unwrap();
        assert_eq!(out["available_to_budget_minor"][i], m["available_to_budget_minor"], "{month}");
    }

    // to defaults to six months; category_ids narrows the output.
    let (out, _) = read::run_get_budget_range(&mut f.conn, json!({"from":"2026-11","category_ids":[d]})).unwrap();
    assert_eq!(out["months"].as_array().unwrap().len(), 6);
    assert_eq!(out["to"], "2027-04");
    assert_eq!(out["categories"].as_array().unwrap().len(), 1);

    for bad in [
        json!({"from":"2026-03","to":"2026-01"}),
        json!({"from":"2026-01","to":"2029-01"}),
        json!({"from":"2026-01","category_ids":["nope"]}),
        json!({"from":"2026-01","category_ids":[inflow]}),
    ] {
        assert_eq!(read::run_get_budget_range(&mut f.conn, bad.clone()).unwrap_err().code, "invalid_arguments", "{bad}");
    }
    let (out, _) = read::run_get_budget_range(&mut f.conn, json!({"from":"2026-01","to":"2028-12"})).unwrap();
    assert_eq!(out["months"].as_array().unwrap().len(), 36);
}

#[test]
fn multi_month_assignment_preview_matches_commit_including_overspending_effect() {
    let mut f = fx();
    let (c, g, d) = (f.checking.clone(), f.groceries.clone(), f.dining.clone());
    let inflow = inflow_id(&f);
    f.txn(&c, "Salary", 100_000, "2026-01-01", Some(&inflow));
    // Dining overspends in March unless money is assigned.
    f.txn(&c, "Dinner", -15_000, "2026-03-12", Some(&d));

    let range = |f: &mut Fx| read::run_get_budget_range(&mut f.conn, json!({"from":"2026-01","to":"2026-06"})).unwrap().0;
    let before = range(&mut f);
    // Overspending in March comes out of April's Available to Budget.
    assert_eq!(before["available_to_budget_minor"], json!([100_000, 100_000, 100_000, 85_000, 85_000, 85_000]));

    // A steady 5,000/month for Groceries over Jan-Apr, plus 10,000 for Dining in
    // March: Dining still overspends by 5,000 there.
    let mut rows: Vec<Value> = ["2026-01", "2026-02", "2026-03", "2026-04"]
        .iter()
        .map(|m| json!({"month":m,"category_id":g,"assigned_minor":5_000}))
        .collect();
    rows.push(json!({"month":"2026-03","category_id":d,"assigned_minor":10_000}));
    let batch = json!({"dry_run":true,"rows":rows});
    let (preview, effects) = write::run_set_budget_amounts(&mut f.conn, batch.clone()).unwrap();
    assert!(effects.budget_months.is_empty());
    assert_eq!(range(&mut f), before, "a preview writes nothing");
    assert_eq!(preview["updated"], 5);
    let months = preview["months"].as_array().unwrap();
    assert_eq!(months.iter().map(|m| m["month"].clone()).collect::<Vec<_>>(),
               vec![json!("2026-01"), json!("2026-02"), json!("2026-03"), json!("2026-04")]);
    let atb_after: Vec<Value> = months.iter().map(|m| m["available_to_budget_after_minor"].clone()).collect();
    // Jan-Mar: assigned 5k, 10k, 25k cumulative. April: 20k assigned, then the 5k March overspend.
    assert_eq!(atb_after, vec![json!(95_000), json!(90_000), json!(75_000), json!(65_000)]);
    assert_eq!(months[2]["overspent_category_ids"], json!([d]));
    let groceries_mar = months[2]["changes"].as_array().unwrap().iter().find(|c| c["category_id"] == json!(g)).unwrap();
    assert_eq!(groceries_mar["after"]["available_minor"], 15_000, "rollover from Jan and Feb");

    let mut commit = batch;
    commit["dry_run"] = json!(false);
    let (out, effects) = write::run_set_budget_amounts(&mut f.conn, commit.clone()).unwrap();
    assert_eq!(out["months"], preview["months"], "the commit matches the combined preview");
    assert_eq!(
        effects.budget_months,
        vec![(f.ledger.clone(), 2026, 1)], "one refresh, from the earliest month"
    );
    let after = range(&mut f);
    assert_eq!(&after["available_to_budget_minor"].as_array().unwrap()[..4], &atb_after[..]);
    // The cascade carries on past the batch.
    assert_eq!(after["available_to_budget_minor"][5], 65_000);
    assert_eq!(range_row(&after, &g)["available_minor"], json!([5_000, 10_000, 15_000, 20_000, 20_000, 20_000]));
    assert_eq!(range_row(&after, &d)["available_minor"], json!([0, 0, -5_000, -5_000, -5_000, -5_000]), "overspending rolls forward");

    // Re-sending is a no-op; a call-level month is the default for rows without one.
    let (out, _) = write::run_set_budget_amounts(&mut f.conn, commit).unwrap();
    assert_eq!(out["updated"], 0);
    let (out, _) = write::run_set_budget_amounts(
        &mut f.conn,
        json!({"month":"2026-05","dry_run":true,"rows":[
            {"category_id":g,"assigned_minor":1_000},{"month":"2026-06","category_id":g,"assigned_minor":2_000}]}),
    )
    .unwrap();
    assert_eq!(out["months"][0]["month"], "2026-05");
    assert_eq!(out["months"][1]["changes"][0]["after"]["available_minor"], 23_000);
}

#[test]
fn multi_month_assignment_rejects_whole_batch_for_bad_rows_and_spans() {
    let mut f = fx();
    let g = f.groceries.clone();
    let inflow = inflow_id(&f);
    // Same category in two months is fine; the same (month, category) twice is not.
    let err = write::run_set_budget_amounts(
        &mut f.conn,
        json!({"dry_run":false,"rows":[
            {"month":"2026-01","category_id":g,"assigned_minor":1},
            {"month":"2026-02","category_id":g,"assigned_minor":1},
            {"month":"2026-02","category_id":g,"assigned_minor":2},
            {"category_id":g,"assigned_minor":1},
            {"month":"2026-13","category_id":g,"assigned_minor":1}]}),
    )
    .unwrap_err();
    assert_eq!(err.code, "invalid_rows");
    let idx: Vec<i64> = err.rows.unwrap().as_array().unwrap().iter().map(|r| r["index"].as_i64().unwrap()).collect();
    assert_eq!(idx, vec![3, 4], "month problems are reported first");

    let err = write::run_set_budget_amounts(
        &mut f.conn,
        json!({"dry_run":false,"rows":[
            {"month":"2026-01","category_id":g,"assigned_minor":1},
            {"month":"2026-02","category_id":g,"assigned_minor":1},
            {"month":"2026-02","category_id":g,"assigned_minor":2},
            {"month":"2026-03","category_id":inflow,"assigned_minor":1}]}),
    )
    .unwrap_err();
    assert_eq!(err.code, "invalid_rows");
    let idx: Vec<i64> = err.rows.unwrap().as_array().unwrap().iter().map(|r| r["index"].as_i64().unwrap()).collect();
    assert_eq!(idx, vec![2, 3]);
    let (out, _) = read::run_get_budget_range(&mut f.conn, json!({"from":"2026-01","to":"2026-02","category_ids":[g]})).unwrap();
    assert_eq!(out["categories"][0]["assigned_minor"], json!([0, 0]), "nothing was written");

    let err = write::run_set_budget_amounts(
        &mut f.conn,
        json!({"dry_run":true,"rows":[
            {"month":"2026-01","category_id":g,"assigned_minor":1},
            {"month":"2029-01","category_id":g,"assigned_minor":1}]}),
    )
    .unwrap_err();
    assert_eq!(err.code, "invalid_arguments");

    let many: Vec<Value> = (0..501).map(|_| json!({"month":"2026-01","category_id":g,"assigned_minor":1})).collect();
    assert_eq!(
        write::run_set_budget_amounts(&mut f.conn, json!({"dry_run":true,"rows":many})).unwrap_err().code,
        "invalid_arguments"
    );
}

// ---------- spending summary ----------

#[test]
fn spending_summary_excludes_budget_transfers_and_groups_by_month() {
    let mut f = fx();
    let (c, v, s) = (f.checking.clone(), f.visa.clone(), f.savings.clone());
    let (g, d) = (f.groceries.clone(), f.dining.clone());
    f.txn(&c, "Market", -1_000, "2026-09-03", Some(&g));
    f.txn(&v, "Market", -2_000, "2026-10-03", Some(&g));
    f.txn(&v, "Cafe", -500, "2026-10-04", Some(&d));
    f.txn(&c, "Refund", 300, "2026-10-05", Some(&d));
    f.txn(&c, "Mystery", -700, "2026-10-06", None);
    create_transfer(
        &mut f.conn,
        &f.ledger,
        CreateTransferInput { from_account_id: c.clone(), to_account_id: s, amount_minor: 9_999, date: "2026-10-07".into(), memo: None },
    )
    .unwrap();

    let (out, _) = read::run_get_spending_summary(&mut f.conn, json!({"from":"2026-09","to":"2026-10"})).unwrap();
    assert_eq!(out["months"], json!(["2026-09", "2026-10"]));
    let rows = out["rows"].as_array().unwrap();
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0]["category_id"], json!(g));
    assert_eq!(rows[0]["by_month"], json!({"2026-09": -1_000, "2026-10": -2_000}));
    assert_eq!(rows[0]["total_minor"], -3_000);
    assert_eq!(rows[1]["by_month"], json!({"2026-10": -200}));
    assert_eq!(out["activity_by_month"], json!({"2026-09": -1_000, "2026-10": -2_200}));
    assert_eq!(out["uncategorized_by_month"], json!({"2026-10": -700}));

    let (out, _) = read::run_get_spending_summary(
        &mut f.conn,
        json!({"from":"2026-10","to":"2026-10","group_by":"payee","category_ids":[g]}),
    )
    .unwrap();
    assert_eq!(out["rows"], json!([{"group_id":null,"group_name":null,"payee":"Market","by_month":{"2026-10":-2_000},"total_minor":-2_000}]));

    let (out, _) = read::run_get_spending_summary(&mut f.conn, json!({"from":"2026-09","to":"2026-10","group_by":"group"})).unwrap();
    assert_eq!(out["rows"][0]["group_name"], "Everyday");
    assert_eq!(out["rows"][0]["total_minor"], -3_200);

    for bad in [json!({"from":"2026-10","to":"2026-09"}), json!({"from":"2020-01","to":"2026-01"}),
                json!({"from":"2026-01","to":"2026-02","group_by":"week"})] {
        assert_eq!(read::run_get_spending_summary(&mut f.conn, bad).unwrap_err().code, "invalid_arguments");
    }
}

// ---------- scheduled ----------

#[test]
fn list_scheduled_reports_entered_and_upcoming_recurring_rows() {
    let mut f = fx();
    let (c, v, g) = (f.checking.clone(), f.visa.clone(), f.groceries.clone());
    let today = chrono::NaiveDate::from_ymd_opt(2026, 10, 10).unwrap();
    let rule = |kind: &str, dest: Option<String>, cat: Option<String>, amount: i64| CreateRecurringRuleInput {
        end_date: None,
        rule_kind: kind.into(),
        source_account_id: c.clone(),
        destination_account_id: dest,
        category_id: cat,
        payee: "Plan".into(),
        memo: None,
        amount_minor: amount,
        start_date: "2026-09-05".into(),
        interval_count: 1,
        interval_unit: "month".into(),
        existing_transaction_id: None,
    };
    crate::domain::recurring::create_rule(&mut f.conn, &f.ledger, rule("regular", None, Some(g.clone()), -4_000), today).unwrap();
    crate::domain::recurring::create_rule(&mut f.conn, &f.ledger, rule("transfer", Some(v.clone()), None, 25_000), today).unwrap();

    let (out, _) = read::run_list_scheduled(&mut f.conn, json!({"from":"2026-09-01","to":"2026-12-31"})).unwrap();
    let rows = out.as_array().unwrap();
    let entered: Vec<&Value> = rows.iter().filter(|r| r["status"] == "entered").collect();
    let upcoming: Vec<&Value> = rows.iter().filter(|r| r["status"] == "upcoming").collect();
    assert!(entered.iter().all(|r| r["transaction_id"].is_string() && r["kind"] == "recurring"));
    let mut once: Vec<String> = entered.iter().map(|r| format!("{}{}", r["rule_id"], r["date"])).collect();
    let total = once.len();
    once.sort();
    once.dedup();
    assert_eq!(once.len(), total, "a recurring transfer is listed once");
    assert!(!entered.is_empty());
    assert!(upcoming.iter().any(|r| r["date"] == "2026-11-05" && r["amount_minor"] == -4_000));
    let transfer = upcoming.iter().find(|r| r["transfer_account_id"] == json!(v) && r["date"] == "2026-12-05").unwrap();
    assert_eq!(transfer["account_id"], json!(c));
    assert_eq!(transfer["amount_minor"], -25_000);
    assert_eq!(transfer["schedule"], "every 1 month from 2026-09-05");

    // From the card's side the same transfer is an incoming payment.
    let (out, _) = read::run_list_scheduled(&mut f.conn, json!({"account_id":v,"from":"2026-12-01","to":"2026-12-31"})).unwrap();
    assert_eq!(out, json!([out[0].clone()]));
    assert_eq!(out[0]["account_id"], json!(v));
    assert_eq!(out[0]["amount_minor"], 25_000);

    let err = read::run_list_scheduled(&mut f.conn, json!({"from":"2026-01-01","to":"2027-12-31"})).unwrap_err();
    assert_eq!(err.code, "invalid_arguments");
}

#[test]
fn recurring_end_date_previews_then_caps_list_scheduled() {
    let mut f = fx();
    let today = chrono::NaiveDate::from_ymd_opt(2026, 10, 10).unwrap();
    let saved = crate::domain::recurring::create_rule(
        &mut f.conn,
        &f.ledger,
        CreateRecurringRuleInput {
            end_date: None,
            rule_kind: "regular".into(),
            source_account_id: f.checking.clone(),
            destination_account_id: None,
            category_id: Some(f.groceries.clone()),
            payee: "Personal Loan".into(),
            memo: None,
            amount_minor: -83_333,
            start_date: "2026-02-05".into(),
            interval_count: 1,
            interval_unit: "month".into(),
            existing_transaction_id: None,
        },
        today,
    )
    .unwrap();
    let id = saved.recurring_transaction.id;
    let scheduled = |f: &mut Fx| {
        read::run_list_scheduled(&mut f.conn, json!({"from":"2026-10-01","to":"2027-06-30"}))
            .unwrap()
            .0
    };
    let upcoming = |out: &Value| -> Vec<String> {
        out.as_array()
            .unwrap()
            .iter()
            .filter(|r| r["status"] == "upcoming")
            .map(|r| r["date"].as_str().unwrap().to_string())
            .collect()
    };
    assert!(upcoming(&scheduled(&mut f)).contains(&"2027-03-05".to_string()));

    // Bad arguments.
    for bad in [
        json!({"rule_id": id, "dry_run": true}),
        json!({"rule_id": id, "end_date": "05/01/2027", "dry_run": true}),
        json!({"rule_id": id, "end_date": 5, "dry_run": true}),
    ] {
        let err = write::run_set_recurring_end_date(&mut f.conn, bad).unwrap_err();
        assert_eq!(err.code, "invalid_arguments");
    }
    let err = write::run_set_recurring_end_date(
        &mut f.conn,
        json!({"rule_id": "nope", "end_date": null, "dry_run": true}),
    )
    .unwrap_err();
    assert_eq!(err.code, "not_found");

    // Preview lists what disappears and writes nothing.
    let (preview, effects) = write::run_set_recurring_end_date(
        &mut f.conn,
        json!({"rule_id": id, "end_date": "2027-01-05", "dry_run": true}),
    )
    .unwrap();
    assert!(effects.recurring_changed.is_none());
    assert_eq!(preview["changed"], true);
    assert_eq!(preview["end_date_before"], Value::Null);
    assert_eq!(preview["removed_upcoming"][0], "2027-02-05");
    assert_eq!(preview["removed_more"], true);
    assert_eq!(preview["ended"], false);
    assert!(upcoming(&scheduled(&mut f)).contains(&"2027-03-05".to_string()));

    let (done, effects) = write::run_set_recurring_end_date(
        &mut f.conn,
        json!({"rule_id": id, "end_date": "2027-01-05", "dry_run": false}),
    )
    .unwrap();
    assert_eq!(
        effects.recurring_changed.as_deref(),
        Some(f.ledger.as_str())
    );
    assert_eq!(done["rule"]["end_date"], "2027-01-05");

    // Upcoming rows stop on the end date, and every recurring row carries it.
    let out = scheduled(&mut f);
    assert_eq!(upcoming(&out), ["2026-11-05", "2026-12-05", "2027-01-05"]);
    let recurring: Vec<&Value> = out
        .as_array()
        .unwrap()
        .iter()
        .filter(|r| r["kind"] == "recurring")
        .collect();
    assert!(recurring.iter().any(|r| r["status"] == "entered"));
    assert!(recurring.iter().all(|r| r["end_date"] == "2027-01-05"));

    // Clearing restores them.
    let (cleared, _) = write::run_set_recurring_end_date(
        &mut f.conn,
        json!({"rule_id": id, "end_date": null, "dry_run": false}),
    )
    .unwrap();
    assert_eq!(cleared["added_upcoming"][0], "2027-02-05");
    let out = scheduled(&mut f);
    assert!(upcoming(&out).contains(&"2027-06-05".to_string()));
    assert!(out
        .as_array()
        .unwrap()
        .iter()
        .all(|r| r.get("end_date").is_none()));
}

// ---------- payees ----------

#[test]
fn rename_payee_merges_names_and_guards_reconciled_rows() {
    let mut f = fx();
    let (c, v, s) = (f.checking.clone(), f.visa.clone(), f.savings.clone());
    let a = f.txn(&c, "CITY POWER BILL", -10_000, "2026-09-03", None);
    let b = f.txn(&v, "citypower online", -11_000, "2026-10-03", None);
    f.txn(&c, "CityPower", -9_000, "2026-08-03", None);
    f.txn(&s, "CITY POWER BILL", -1, "2026-08-03", None);
    close_account(&f.conn, &s).unwrap();
    set_cleared_checked(&mut f.conn, &f.ledger, &[a.clone()], true).unwrap();
    reconcile_to_statement(&mut f.conn, &f.ledger, &c, -10_000).unwrap();

    let args = json!({"from":["city power bill","CITYPOWER ONLINE"],"to":"CityPower","dry_run":true});
    let (out, effects) = write::run_rename_payee(&mut f.conn, args.clone(), &no_snapshot).unwrap();
    assert_eq!(out["updated"], 2);
    assert_eq!(out["merges_into_existing"], true);
    assert_eq!(out["reconciled_ids"], json!([a]));
    assert_eq!(out["sources"][0], json!({"from":"city power bill","count":1,"skipped":1}));
    assert!(effects.import_complete.is_none());
    assert_eq!(txn_repo::get(&f.conn, &b).unwrap().payee, "citypower online");

    let mut commit = args;
    commit["dry_run"] = json!(false);
    let err = write::run_rename_payee(&mut f.conn, commit.clone(), &no_snapshot).unwrap_err();
    assert_eq!(err.code, "reconciled_locked");
    commit["allow_reconciled"] = json!(true);
    let snap = f.snap();
    let (out, effects) = write::run_rename_payee(&mut f.conn, commit, &snap).unwrap();
    drop(snap);
    assert_eq!(out["updated"], 2);
    assert!(effects.import_complete.is_some());
    assert_eq!(f.backup_count(), 1);
    for id in [&a, &b] {
        let t = txn_repo::get(&f.conn, id).unwrap();
        assert_eq!(t.payee, "CityPower");
    }
    assert!(txn_repo::get(&f.conn, &a).unwrap().reconciled_at.is_some());

    for bad in [json!({"from":[],"to":"X","dry_run":true}), json!({"from":["A"],"to":"  ","dry_run":true}),
                json!({"from":["A"],"to":"Starting Balance","dry_run":true})] {
        assert_eq!(write::run_rename_payee(&mut f.conn, bad, &no_snapshot).unwrap_err().code, "invalid_arguments");
    }
}

// ---------- revert_import ----------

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

fn balances(f: &Fx) -> Vec<i64> {
    [&f.checking, &f.visa, &f.savings].iter().map(|a| txn_repo::account_balance(&f.conn, a).unwrap()).collect()
}

#[test]
fn revert_import_undoes_created_matched_and_linked_rows_exactly() {
    let mut f = fx();
    let (c, v, g) = (f.checking.clone(), f.visa.clone(), f.groceries.clone());
    let savings = f.savings.clone();
    let existing = f.txn(&v, "Shop", -1_500, "2026-10-02", Some(&g));
    // A regular payment row on the card that the checking import links into a transfer.
    let card_payment = f.txn(&v, "PAYMENT THANK YOU", 20_000, "2026-10-15", None);
    let before = balances(&f);
    let card_payment_row = txn_repo::get(&f.conn, &card_payment).unwrap();

    let out = import(&mut f, &v, json!([
        {"date":"2026-10-02","payee":"Shop","amount_minor":-1_500},
        {"date":"2026-10-05","payee":"Cafe","amount_minor":-800,"category_id":g}]));
    let card_import = out["import_id"].as_str().unwrap().to_string();
    let out = import(&mut f, &c, json!([
        {"date":"2026-10-15","payee":"Visa payment","amount_minor":-20_000,"transfer_account_id":v},
        {"date":"2026-10-16","payee":"To savings","amount_minor":-5_000,"transfer_account_id":savings}]));
    assert_eq!(out["summary"]["transfer_linked"], 1);
    assert_eq!(out["summary"]["transfer_created"], 1);
    let checking_import = out["import_id"].as_str().unwrap().to_string();
    assert!(txn_repo::get(&f.conn, &card_payment).is_err(), "linked counterpart was replaced");

    // Preview of the checking import writes nothing.
    let (out, effects) = write::run_revert_import(
        &mut f.conn,
        json!({"import_id":checking_import,"dry_run":true}),
        &no_snapshot,
    )
    .unwrap();
    assert_eq!(out["removed"].as_array().unwrap().len(), 4);
    assert_eq!(out["restored"][0]["id"], json!(card_payment));
    assert!(effects.import_complete.is_none());
    assert!(txn_repo::get(&f.conn, &card_payment).is_err());

    let snap = f.snap();
    let backups_before = f.backup_count();
    let (out, effects) = write::run_revert_import(
        &mut f.conn,
        json!({"import_id":checking_import,"dry_run":false}),
        &snap,
    )
    .unwrap();
    drop(snap);
    assert_eq!(out["dry_run"], false);
    assert_eq!(f.backup_count(), backups_before + 1);
    assert!(effects.import_complete.is_some());
    let restored = txn_repo::get(&f.conn, &card_payment).unwrap();
    assert_eq!(restored.transfer_pair_id, None);
    assert_eq!(restored.payee, card_payment_row.payee);
    assert_eq!(restored.cleared_at, card_payment_row.cleared_at);

    // A second revert of the same import is refused.
    let err = write::run_revert_import(&mut f.conn, json!({"import_id":checking_import,"dry_run":true}), &no_snapshot).unwrap_err();
    assert_eq!(err.code, "not_revertible");

    // Card import: the created Cafe row goes; the matched Shop row stays, untagged and uncleared.
    let snap = f.snap();
    let (out, _) = write::run_revert_import(&mut f.conn, json!({"import_id":card_import,"dry_run":false}), &snap).unwrap();
    drop(snap);
    assert_eq!(out["untagged_ids"], json!([existing]));
    assert_eq!(out["uncleared_ids"], json!([existing]));
    let shop = txn_repo::get(&f.conn, &existing).unwrap();
    assert!(shop.import_id.is_none() && shop.cleared_at.is_none());
    assert_eq!(balances(&f), before);
}

#[test]
fn revert_import_is_blocked_by_later_edits_reconciliation_and_imports() {
    let mut f = fx();
    let c = f.checking.clone();
    let out = import(&mut f, &c, json!([{"date":"2026-10-02","payee":"Shop","amount_minor":-1_500},
                                        {"date":"2026-10-03","payee":"Gym","amount_minor":-9_000}]));
    let first = out["import_id"].as_str().unwrap().to_string();
    let shop = out["rows"][0]["transaction_id"].as_str().unwrap().to_string();
    let gym = out["rows"][1]["transaction_id"].as_str().unwrap().to_string();

    // Clearing or unclearing afterwards does not block a revert.
    set_cleared_checked(&mut f.conn, &f.ledger, &[shop.clone()], false).unwrap();
    write::run_revert_import(&mut f.conn, json!({"import_id":first,"dry_run":true}), &no_snapshot).unwrap();

    // A later import that matches the row does.
    let out = import(&mut f, &c, json!([{"date":"2026-10-02","payee":"Shop","amount_minor":-1_500}]));
    let second = out["import_id"].as_str().unwrap().to_string();
    // An edit does too.
    f.conn.execute("UPDATE transactions SET memo = 'edited' WHERE id = ?1", [&gym]).unwrap();
    let err = write::run_revert_import(&mut f.conn, json!({"import_id":first,"dry_run":false}), &no_snapshot).unwrap_err();
    assert_eq!(err.code, "revert_blocked");
    let problems = err.rows.unwrap();
    let ids: Vec<&str> = problems.as_array().unwrap().iter().map(|p| p["transaction_id"].as_str().unwrap()).collect();
    assert!(ids.contains(&shop.as_str()) && ids.contains(&gym.as_str()));
    assert!(txn_repo::get(&f.conn, &shop).is_ok());

    // Reverting the later import first frees the row; reconciliation then blocks it.
    let snap = f.snap();
    write::run_revert_import(&mut f.conn, json!({"import_id":second,"dry_run":false}), &snap).unwrap();
    drop(snap);
    f.conn.execute("UPDATE transactions SET memo = NULL WHERE id = ?1", [&gym]).unwrap();
    set_cleared_checked(&mut f.conn, &f.ledger, &[gym.clone()], true).unwrap();
    f.conn.execute("UPDATE transactions SET reconciled_at = '2026-11-01T00:00:00Z' WHERE id = ?1", [&gym]).unwrap();
    let err = write::run_revert_import(&mut f.conn, json!({"import_id":first,"dry_run":true}), &no_snapshot).unwrap_err();
    assert_eq!(err.code, "revert_blocked");

    // A closed account blocks it too.
    let v = f.visa.clone();
    let out = import(&mut f, &v, json!([{"date":"2026-10-09","payee":"Cafe","amount_minor":-700}]));
    let card = out["import_id"].as_str().unwrap().to_string();
    close_account(&f.conn, &v).unwrap();
    let err = write::run_revert_import(&mut f.conn, json!({"import_id":card,"dry_run":true}), &no_snapshot).unwrap_err();
    assert_eq!(err.code, "revert_blocked");
    assert!(err.rows.unwrap()[0]["problem"].as_str().unwrap().contains("closed"));

    // Unknown and journal-less imports.
    let err = write::run_revert_import(&mut f.conn, json!({"import_id":"nope","dry_run":true}), &no_snapshot).unwrap_err();
    assert_eq!(err.code, "not_found");
    f.conn
        .execute(
            "INSERT INTO imports (id, ledger_id, filename, status, created_at, updated_at)
             VALUES ('legacy', ?1, 'old.pdf', 'completed', 'x', 'x')",
            [&f.ledger],
        )
        .unwrap();
    let err = write::run_revert_import(&mut f.conn, json!({"import_id":"legacy","dry_run":true}), &no_snapshot).unwrap_err();
    assert_eq!(err.code, "not_revertible");
}

#[test]
fn revert_blocks_when_a_later_import_replaced_a_matched_row() {
    let mut f = fx();
    let (c, v) = (f.checking.clone(), f.visa.clone());
    let x = f.txn(&v, "PAYMENT", 20_000, "2026-10-15", None);
    let a = import(&mut f, &v, json!([{"date":"2026-10-15","payee":"PAYMENT","amount_minor":20_000}]));
    let a = a["import_id"].as_str().unwrap().to_string();
    let b = import(&mut f, &c, json!([{"date":"2026-10-15","payee":"Visa","amount_minor":-20_000,"transfer_account_id":v}]));
    assert_eq!(b["summary"]["transfer_linked"], 1);
    let b = b["import_id"].as_str().unwrap().to_string();

    let err = write::run_revert_import(&mut f.conn, json!({"import_id":a,"dry_run":true}), &no_snapshot).unwrap_err();
    assert_eq!(err.code, "revert_blocked");
    assert_eq!(err.rows.unwrap()[0]["transaction_id"], json!(x));

    // Reverting in reverse order restores the row, then removes A's marks from it.
    let snap = f.snap();
    write::run_revert_import(&mut f.conn, json!({"import_id":b,"dry_run":false}), &snap).unwrap();
    let (out, _) = write::run_revert_import(&mut f.conn, json!({"import_id":a,"dry_run":false}), &snap).unwrap();
    assert_eq!(out["untagged_ids"], json!([x]));
    assert_eq!(out["uncleared_ids"], json!([x]));
    let t = txn_repo::get(&f.conn, &x).unwrap();
    assert!(t.import_id.is_none() && t.cleared_at.is_none());
}

#[test]
fn revert_blocks_a_row_that_anchors_a_recurring_schedule() {
    let mut f = fx();
    let c = f.checking.clone();
    let out = import(&mut f, &c, json!([{"date":"2026-10-05","payee":"Gym","amount_minor":-9_000}]));
    let import_id = out["import_id"].as_str().unwrap().to_string();
    let row = out["rows"][0]["transaction_id"].as_str().unwrap().to_string();
    crate::domain::recurring::create_rule(
        &mut f.conn,
        &f.ledger,
        CreateRecurringRuleInput {
            end_date: None,
            rule_kind: "regular".into(),
            source_account_id: c,
            destination_account_id: None,
            category_id: None,
            payee: "Gym".into(),
            memo: None,
            amount_minor: -9_000,
            start_date: "2026-10-05".into(),
            interval_count: 1,
            interval_unit: "month".into(),
            existing_transaction_id: Some(row.clone()),
        },
        chrono::NaiveDate::from_ymd_opt(2026, 10, 10).unwrap(),
    )
    .unwrap();
    let err = write::run_revert_import(&mut f.conn, json!({"import_id":import_id,"dry_run":true}), &no_snapshot).unwrap_err();
    assert_eq!(err.code, "revert_blocked");
}

#[test]
fn revert_keeps_a_cleared_flag_set_by_hand_and_ignores_account_rename_payees() {
    let mut f = fx();
    let (c, v) = (f.checking.clone(), f.visa.clone());
    let x = f.txn(&c, "Shop", -1_500, "2026-10-02", None);
    let out = import(&mut f, &c, json!([
        {"date":"2026-10-02","payee":"Shop","amount_minor":-1_500},
        {"date":"2026-10-20","payee":"Visa","amount_minor":-7_000,"transfer_account_id":v}]));
    let import_id = out["import_id"].as_str().unwrap().to_string();
    let transfer = out["rows"][1]["transaction_id"].as_str().unwrap().to_string();
    f.conn.execute("UPDATE transactions SET cleared_at = '2026-12-01T00:00:00Z' WHERE id = ?1", [&x]).unwrap();
    f.conn.execute("UPDATE transactions SET payee = 'Transfer: Visa Gold' WHERE id = ?1", [&transfer]).unwrap();
    let (out, _) = write::run_revert_import(&mut f.conn, json!({"import_id":import_id,"dry_run":true}), &no_snapshot).unwrap();
    assert_eq!(out["uncleared_ids"], json!([]));
}

#[test]
fn permanent_account_deletion_removes_the_import_journal() {
    let mut f = fx();
    let (s, c) = (f.savings.clone(), f.checking.clone());
    let out = import(&mut f, &c, json!([
        {"date":"2026-10-02","payee":"Shop","amount_minor":-1_500},
        {"date":"2026-10-03","payee":"Move","amount_minor":-2_000,"transfer_account_id":s}]));
    let import_id = out["import_id"].as_str().unwrap().to_string();
    crate::domain::accounts::delete_account(&mut f.conn, &s).unwrap();
    let left: i64 = f.conn.query_row("SELECT COUNT(*) FROM statement_import_journal", [], |r| r.get(0)).unwrap();
    assert_eq!(left, 0);
    let err = write::run_revert_import(&mut f.conn, json!({"import_id":import_id,"dry_run":true}), &no_snapshot).unwrap_err();
    assert_eq!(err.code, "not_revertible");
}

#[test]
fn permanent_account_deletion_removes_journal_of_rows_already_deleted() {
    let mut f = fx();
    let s = f.savings.clone();
    let out = import(&mut f, &s, json!([{"date":"2026-10-02","payee":"Private","amount_minor":-1_500}]));
    let row = out["rows"][0]["transaction_id"].as_str().unwrap().to_string();
    crate::domain::transactions::delete_transaction(&mut f.conn, &f.ledger, &row).unwrap();
    crate::domain::accounts::delete_account(&mut f.conn, &s).unwrap();
    let left: i64 = f.conn.query_row("SELECT COUNT(*) FROM statement_import_journal", [], |r| r.get(0)).unwrap();
    assert_eq!(left, 0);
}

#[test]
fn list_transactions_exposes_the_import_id_for_later_reverts() {
    let mut f = fx();
    let c = f.checking.clone();
    let out = import(&mut f, &c, json!([{"date":"2026-10-02","payee":"Shop","amount_minor":-1_500}]));
    let (rows, _) = read::run_list_transactions(&mut f.conn, json!({"payee":"Shop"})).unwrap();
    assert_eq!(rows["transactions"][0]["import_id"], out["import_id"]);
}
