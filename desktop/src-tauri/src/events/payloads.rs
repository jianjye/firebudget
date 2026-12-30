use serde::Serialize;

use crate::types::dto::{RecurringMaterializationResultDto, TransactionDto};

// Payload shapes match the desktop frontend event contract in
// desktop/src/lib/desktopEvents.ts.

// --- Running Balances ---
// Matches: { type: 'running_balances_updated', account_id, transactions }

#[derive(Debug, Clone, Serialize)]
pub struct RunningBalancesUpdatedPayload {
    pub account_id: String,
    pub transactions: Vec<RunningBalanceEntry>,
}

#[derive(Debug, Clone, Serialize)]
pub struct RunningBalanceEntry {
    pub id: String,
    pub running_balance_minor: i64,
}

// --- Budget Events ---
// Matches: { type: 'budgets_updated', year, month, categories, summary }

#[derive(Debug, Clone, Serialize)]
pub struct BudgetsUpdatedPayload {
    pub year: i32,
    pub month: i32,
    pub categories: Vec<CategoryBudgetData>,
    pub summary: BudgetSummaryPayload,
}

#[derive(Debug, Clone, Serialize)]
pub struct CategoryBudgetData {
    pub category_id: String,
    pub category_name: String,
    pub group_id: String,
    pub budget_id: Option<String>,
    pub budgeted_minor: i64,
    pub activity_minor: i64,
    pub available_minor: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct BudgetSummaryPayload {
    pub available_to_budget: i64,
    pub total_budgeted: i64,
    pub total_outflows: i64,
    pub summary_stats: BudgetSummaryStats,
}

#[derive(Debug, Clone, Serialize)]
pub struct BudgetSummaryStats {
    pub income_this_month: i64,
    pub total_budgeted: i64,
    pub not_budgeted_last_month: i64,
    pub overspent_last_month: i64,
}

// Matches: { type: 'category_budget_updated', year, month, category, summary }

#[derive(Debug, Clone, Serialize)]
pub struct CategoryBudgetUpdatedPayload {
    pub year: i32,
    pub month: i32,
    pub category: CategoryBudgetData,
    pub summary: BudgetSummaryPayload,
}

// --- Transaction Events ---
// Matches: { type: 'transaction_created', transaction }
// TransactionDto fields align with the frontend event payload in desktopEvents.ts

#[derive(Debug, Clone, Serialize)]
pub struct TransactionCreatedPayload {
    pub transaction: TransactionDto,
}

#[derive(Debug, Clone, Serialize)]
pub struct TransactionUpdatedPayload {
    pub transaction: TransactionDto,
}

// Matches: { type: 'transaction_deleted', transaction_id }

#[derive(Debug, Clone, Serialize)]
pub struct TransactionDeletedPayload {
    pub transaction_id: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct RecurringTransactionsChangedPayload {
    pub ledger_id: String,
    pub materialization: Option<RecurringMaterializationResultDto>,
}

// --- Category Events ---
// Matches: { type: 'category_deleted', category_id, reassigned_to_category_id }

#[derive(Debug, Clone, Serialize)]
pub struct CategoryDeletedPayload {
    pub category_id: String,
    pub reassigned_to_category_id: Option<String>,
}

// Matches: { type: 'category_group_deleted', category_group_id, reassigned_to_group_id }

#[derive(Debug, Clone, Serialize)]
pub struct CategoryGroupDeletedPayload {
    pub category_group_id: String,
    pub reassigned_to_group_id: Option<String>,
}

// Emitted when categories are created outside a frontend mutation (MCP
// `create_category`); the frontend invalidates the ledger's category queries.
#[derive(Debug, Clone, Serialize)]
pub struct CategoriesChangedPayload {
    pub ledger_id: String,
}

// --- Import Events ---
// Matches: { type: 'import_complete', ledger_id }

#[derive(Debug, Clone, Serialize)]
pub struct ImportCompletePayload {
    pub ledger_id: String,
    pub affected_months: Vec<AffectedMonthPayload>,
}

#[derive(Debug, Clone, Serialize)]
pub struct AffectedMonthPayload {
    pub year: i32,
    pub month: i32,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_running_balance_payload_matches_actioncable_shape() {
        let payload = RunningBalancesUpdatedPayload {
            account_id: "acc-1".to_string(),
            transactions: vec![
                RunningBalanceEntry {
                    id: "txn-1".to_string(),
                    running_balance_minor: 10000,
                },
                RunningBalanceEntry {
                    id: "txn-2".to_string(),
                    running_balance_minor: 5000,
                },
            ],
        };
        let json = serde_json::to_value(&payload).unwrap();
        assert_eq!(json["account_id"], "acc-1");
        assert_eq!(json["transactions"].as_array().unwrap().len(), 2);
        assert_eq!(json["transactions"][0]["id"], "txn-1");
        assert_eq!(json["transactions"][0]["running_balance_minor"], 10000);
    }

    #[test]
    fn test_budgets_updated_payload_matches_actioncable_shape() {
        let payload = BudgetsUpdatedPayload {
            year: 2024,
            month: 6,
            categories: vec![CategoryBudgetData {
                category_id: "cat-1".to_string(),
                category_name: "Groceries".to_string(),
                group_id: "grp-1".to_string(),
                budget_id: Some("bud-1".to_string()),
                budgeted_minor: 50000,
                activity_minor: -20000,
                available_minor: 30000,
            }],
            summary: BudgetSummaryPayload {
                available_to_budget: 300000,
                total_budgeted: 200000,
                total_outflows: 150000,
                summary_stats: BudgetSummaryStats {
                    income_this_month: 500000,
                    total_budgeted: 200000,
                    not_budgeted_last_month: 100000,
                    overspent_last_month: 0,
                },
            },
        };
        let json = serde_json::to_value(&payload).unwrap();
        // Verify shape matches ActionCable: { year, month, categories, summary }
        assert_eq!(json["year"], 2024);
        assert_eq!(json["month"], 6);
        assert!(json["categories"].is_array());
        assert_eq!(json["categories"][0]["category_id"], "cat-1");
        assert_eq!(json["categories"][0]["group_id"], "grp-1");
        assert!(json["summary"]["available_to_budget"].is_number());
        assert!(json["summary"]["summary_stats"]["income_this_month"].is_number());
        // No ledger_id at root — matches ActionCable
        assert!(json.get("ledger_id").is_none());
    }

    #[test]
    fn test_category_budget_updated_payload_matches_actioncable_shape() {
        let payload = CategoryBudgetUpdatedPayload {
            year: 2024,
            month: 6,
            category: CategoryBudgetData {
                category_id: "cat-1".to_string(),
                category_name: "Groceries".to_string(),
                group_id: "grp-1".to_string(),
                budget_id: None,
                budgeted_minor: 50000,
                activity_minor: -20000,
                available_minor: 30000,
            },
            summary: BudgetSummaryPayload {
                available_to_budget: 300000,
                total_budgeted: 200000,
                total_outflows: 150000,
                summary_stats: BudgetSummaryStats {
                    income_this_month: 500000,
                    total_budgeted: 200000,
                    not_budgeted_last_month: 100000,
                    overspent_last_month: 0,
                },
            },
        };
        let json = serde_json::to_value(&payload).unwrap();
        // Matches: { year, month, category, summary }
        assert_eq!(json["year"], 2024);
        assert_eq!(json["category"]["category_id"], "cat-1");
        assert!(json["summary"]["total_outflows"].is_number());
    }

    #[test]
    fn test_transaction_created_payload_matches_actioncable_shape() {
        let txn = TransactionDto {
            id: "txn-1".to_string(),
            ledger_id: "led-1".to_string(),
            account_id: "acc-1".to_string(),
            category_id: Some("cat-1".to_string()),
            category_has_value: true,
            payee: "Store".to_string(),
            memo: None,
            amount_minor: -5000,
            date: "2024-06-15".to_string(),
            transfer_pair_id: None,
            transfer_account_id: None,
            transfer_type: None,
            budget_impact: true,
            running_balance_minor: 95000,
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
            created_at: "2024-06-15T10:00:00Z".to_string(),
            updated_at: "2024-06-15T10:00:00Z".to_string(),
        };
        let payload = TransactionCreatedPayload { transaction: txn };
        let json = serde_json::to_value(&payload).unwrap();
        // Matches: { transaction: { id, account_id, ... } }
        assert_eq!(json["transaction"]["id"], "txn-1");
        assert_eq!(json["transaction"]["amount_minor"], -5000);
        assert_eq!(json["transaction"]["running_balance_minor"], 95000);
        assert_eq!(json["transaction"]["budget_impact"], true);
    }

    #[test]
    fn test_transaction_deleted_payload_matches_actioncable_shape() {
        let payload = TransactionDeletedPayload {
            transaction_id: "txn-1".to_string(),
        };
        let json = serde_json::to_value(&payload).unwrap();
        // Matches: { transaction_id }
        assert_eq!(json["transaction_id"], "txn-1");
        // No paired_transaction_id or account_id — matches ActionCable
        assert!(json.get("paired_transaction_id").is_none());
    }

    #[test]
    fn test_category_deleted_payload_matches_actioncable_shape() {
        let payload = CategoryDeletedPayload {
            category_id: "cat-1".to_string(),
            reassigned_to_category_id: Some("cat-2".to_string()),
        };
        let json = serde_json::to_value(&payload).unwrap();
        assert_eq!(json["category_id"], "cat-1");
        assert_eq!(json["reassigned_to_category_id"], "cat-2");
    }

    #[test]
    fn test_category_group_deleted_payload_matches_actioncable_shape() {
        let payload = CategoryGroupDeletedPayload {
            category_group_id: "grp-1".to_string(),
            reassigned_to_group_id: Some("grp-2".to_string()),
        };
        let json = serde_json::to_value(&payload).unwrap();
        // Field name matches ActionCable: category_group_id (not group_id)
        assert_eq!(json["category_group_id"], "grp-1");
        assert_eq!(json["reassigned_to_group_id"], "grp-2");
    }

    #[test]
    fn test_import_complete_payload_matches_actioncable_shape() {
        let payload = ImportCompletePayload {
            ledger_id: "led-1".to_string(),
            affected_months: vec![AffectedMonthPayload {
                year: 2024,
                month: 6,
            }],
        };
        let json = serde_json::to_value(&payload).unwrap();
        // Matches: { ledger_id, affected_months }
        assert_eq!(json["ledger_id"], "led-1");
        assert_eq!(json["affected_months"][0]["year"], 2024);
    }

    #[test]
    fn test_transfer_update_result_matches_rails_shape() {
        // TransferUpdateResultDto serializes as { transaction, paired_transaction }
        // matching the Rails controller response shape
        let txn = TransactionDto {
            id: "txn-1".to_string(),
            ledger_id: "led-1".to_string(),
            account_id: "acc-1".to_string(),
            category_id: None,
            category_has_value: false,
            payee: "Transfer: Savings".to_string(),
            memo: None,
            amount_minor: -50000,
            date: "2024-06-15".to_string(),
            transfer_pair_id: Some("pair-1".to_string()),
            transfer_account_id: Some("acc-2".to_string()),
            transfer_type: Some("regular_transfer".to_string()),
            budget_impact: false,
            running_balance_minor: 50000,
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
            created_at: "2024-06-15T10:00:00Z".to_string(),
            updated_at: "2024-06-15T10:00:00Z".to_string(),
        };
        let paired = TransactionDto {
            id: "txn-2".to_string(),
            amount_minor: 50000,
            account_id: "acc-2".to_string(),
            transfer_account_id: Some("acc-1".to_string()),
            ..txn.clone()
        };
        let result = crate::types::dto::TransferUpdateResultDto {
            transaction: txn,
            paired_transaction: Some(paired),
        };
        let json = serde_json::to_value(&result).unwrap();

        // Must have 'transaction' and 'paired_transaction' keys (not outflow/inflow)
        assert!(json.get("transaction").is_some());
        assert!(json.get("paired_transaction").is_some());
        assert!(json.get("outflow_transaction").is_none());
        assert!(json.get("inflow_transaction").is_none());
        assert_eq!(json["transaction"]["id"], "txn-1");
        assert_eq!(json["paired_transaction"]["id"], "txn-2");
    }
}
