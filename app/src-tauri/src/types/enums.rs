use serde::{Deserialize, Serialize};
use std::fmt;

use crate::errors::AppError;

// --- Account Type ---

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AccountType {
    Cash,
    Credit,
    Loan,
    Tracking,
}

impl AccountType {
    pub fn parse(s: &str) -> Result<Self, AppError> {
        match s {
            "cash" => Ok(AccountType::Cash),
            "credit" => Ok(AccountType::Credit),
            "loan" => Ok(AccountType::Loan),
            "tracking" => Ok(AccountType::Tracking),
            _ => Err(AppError::validation(format!(
                "Invalid account type: '{s}'. Must be one of: cash, credit, loan, tracking"
            ))),
        }
    }

    pub fn as_str(&self) -> &'static str {
        match self {
            AccountType::Cash => "cash",
            AccountType::Credit => "credit",
            AccountType::Loan => "loan",
            AccountType::Tracking => "tracking",
        }
    }

    pub fn is_budget_account(&self) -> bool {
        matches!(self, AccountType::Cash | AccountType::Credit)
    }

    pub fn requires_transfer_category(&self) -> bool {
        matches!(self, AccountType::Loan | AccountType::Tracking)
    }
}

impl fmt::Display for AccountType {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

// --- Transfer Type ---

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TransferType {
    RegularTransfer,
    LoanPayment,
    LoanDraw,
    LoanToLoan,
    TrackingDeposit,
    TrackingWithdrawal,
    TrackingToTracking,
}

impl TransferType {
    pub fn parse(s: &str) -> Result<Self, AppError> {
        match s {
            "regular_transfer" => Ok(TransferType::RegularTransfer),
            "loan_payment" => Ok(TransferType::LoanPayment),
            "loan_draw" => Ok(TransferType::LoanDraw),
            "loan_to_loan" => Ok(TransferType::LoanToLoan),
            "tracking_deposit" => Ok(TransferType::TrackingDeposit),
            "tracking_withdrawal" => Ok(TransferType::TrackingWithdrawal),
            "tracking_to_tracking" => Ok(TransferType::TrackingToTracking),
            _ => Err(AppError::validation(format!(
                "Invalid transfer type: '{s}'"
            ))),
        }
    }

    pub fn as_str(&self) -> &'static str {
        match self {
            TransferType::RegularTransfer => "regular_transfer",
            TransferType::LoanPayment => "loan_payment",
            TransferType::LoanDraw => "loan_draw",
            TransferType::LoanToLoan => "loan_to_loan",
            TransferType::TrackingDeposit => "tracking_deposit",
            TransferType::TrackingWithdrawal => "tracking_withdrawal",
            TransferType::TrackingToTracking => "tracking_to_tracking",
        }
    }

    /// Detect transfer type from account type pair.
    /// Priority: loan transfers > tracking transfers > regular.
    pub fn detect(from: AccountType, to: AccountType) -> Self {
        match (from, to) {
            (_, AccountType::Loan) if from != AccountType::Loan => TransferType::LoanPayment,
            (AccountType::Loan, _) if to != AccountType::Loan => TransferType::LoanDraw,
            (AccountType::Loan, AccountType::Loan) => TransferType::LoanToLoan,
            (_, AccountType::Tracking) if from != AccountType::Tracking => {
                TransferType::TrackingDeposit
            }
            (AccountType::Tracking, _) if to != AccountType::Tracking => {
                TransferType::TrackingWithdrawal
            }
            (AccountType::Tracking, AccountType::Tracking) => TransferType::TrackingToTracking,
            _ => TransferType::RegularTransfer,
        }
    }

    /// Budget impact for (outflow_side, inflow_side).
    pub fn budget_impact(&self) -> (bool, bool) {
        match self {
            TransferType::RegularTransfer => (false, false),
            TransferType::LoanPayment => (true, false),
            TransferType::LoanDraw => (false, true),
            TransferType::LoanToLoan => (true, true),
            TransferType::TrackingDeposit => (true, false),
            TransferType::TrackingWithdrawal => (true, false),
            TransferType::TrackingToTracking => (true, true),
        }
    }

    /// Payee format for (outflow_side, inflow_side) given account names.
    pub fn payee_format(&self, from_name: &str, to_name: &str) -> (String, String) {
        match self {
            TransferType::RegularTransfer => (
                format!("Transfer: {to_name}"),
                format!("Transfer: {from_name}"),
            ),
            TransferType::LoanPayment => (
                format!("Payment: {to_name}"),
                format!("Payment: {from_name}"),
            ),
            TransferType::LoanDraw => (format!("Draw: {to_name}"), format!("Draw: {from_name}")),
            TransferType::LoanToLoan => (
                format!("Transfer: {to_name}"),
                format!("Transfer: {from_name}"),
            ),
            TransferType::TrackingDeposit => (
                format!("Deposit: {to_name}"),
                format!("Deposit: {from_name}"),
            ),
            TransferType::TrackingWithdrawal => (
                format!("Withdrawal: {to_name}"),
                format!("Withdrawal: {from_name}"),
            ),
            TransferType::TrackingToTracking => (
                format!("Transfer: {to_name}"),
                format!("Transfer: {from_name}"),
            ),
        }
    }

    /// Which accounts provide the category for (outflow, inflow).
    /// Returns (from_uses_transfer_cat, to_uses_transfer_cat).
    /// false means use the system "Transfer" category.
    pub fn category_sources(&self) -> (CategorySource, CategorySource) {
        match self {
            TransferType::RegularTransfer => (
                CategorySource::SystemTransfer,
                CategorySource::SystemTransfer,
            ),
            TransferType::LoanPayment => (
                CategorySource::ToTransferCategory,
                CategorySource::SystemTransfer,
            ),
            TransferType::LoanDraw => (
                CategorySource::SystemTransfer,
                CategorySource::FromTransferCategory,
            ),
            TransferType::LoanToLoan => (
                CategorySource::FromTransferCategory,
                CategorySource::ToTransferCategory,
            ),
            TransferType::TrackingDeposit => (
                CategorySource::ToTransferCategory,
                CategorySource::SystemTransfer,
            ),
            TransferType::TrackingWithdrawal => (
                CategorySource::FromTransferCategory,
                CategorySource::SystemTransfer,
            ),
            TransferType::TrackingToTracking => (
                CategorySource::FromTransferCategory,
                CategorySource::ToTransferCategory,
            ),
        }
    }
}

impl fmt::Display for TransferType {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

// --- Recurring Transactions ---

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RecurringRuleKind {
    Regular,
    Transfer,
}

impl RecurringRuleKind {
    pub fn parse(value: &str) -> Result<Self, AppError> {
        match value {
            "regular" => Ok(Self::Regular),
            "transfer" => Ok(Self::Transfer),
            _ => Err(AppError::validation(format!(
                "Invalid recurring rule kind: '{value}'"
            ))),
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Regular => "regular",
            Self::Transfer => "transfer",
        }
    }
}

impl fmt::Display for RecurringRuleKind {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RecurrenceIntervalUnit {
    Day,
    Week,
    Month,
    Year,
}

impl RecurrenceIntervalUnit {
    pub fn parse(value: &str) -> Result<Self, AppError> {
        match value {
            "day" => Ok(Self::Day),
            "week" => Ok(Self::Week),
            "month" => Ok(Self::Month),
            "year" => Ok(Self::Year),
            _ => Err(AppError::validation(format!(
                "Invalid recurrence interval unit: '{value}'"
            ))),
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Day => "day",
            Self::Week => "week",
            Self::Month => "month",
            Self::Year => "year",
        }
    }
}

impl fmt::Display for RecurrenceIntervalUnit {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// Where to source the category for a transfer transaction side.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CategorySource {
    /// Use the system "Transfer" category.
    SystemTransfer,
    /// Use the from-account's transfer_category_id.
    FromTransferCategory,
    /// Use the to-account's transfer_category_id.
    ToTransferCategory,
}
