pub mod accounts;
pub mod backup;
pub mod budgets;
pub mod categories;
pub mod csv_import;
pub mod import_revert;
pub mod imports;
pub mod ledgers;
pub mod loan_interest;
pub mod loan_interest_calculation;
pub mod money;
pub mod monthly_summary;
pub mod native_services;
pub mod payees;
pub mod recurring;
pub mod scheduled;
pub mod spending;
pub mod running_balances;
pub mod sample_data;
pub mod statement_import;
pub mod timestamps;
pub mod transaction_deletes;
pub mod transaction_edits;
pub mod transactions;
pub mod transfers;
pub mod updates;
pub mod ynab_import;

// NOTE: Rails has skip_import_callbacks on Account, Transaction, and Budget models
// to suppress side effects (running balance recalc, budget cascade) during bulk imports.
// The Rust equivalent (a flag to skip recalculations) is intentionally deferred to
// Phase 6 (Import/Export) when the import feature is actually implemented.
