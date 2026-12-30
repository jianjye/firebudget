/// Built-in categories every ledger has. Code finds them by their stable `key` (stored in
/// `categories.system_key`), never by name, so the user-facing `name` can change with a
/// one-line rename migration and no lookup changes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SystemCategory {
    Inflow,
    Transfer,
    AssetAdjustment,
    LoanInterestFees,
}

impl SystemCategory {
    /// Creation order for new ledgers; also their sort order within the system group.
    pub const ALL: [SystemCategory; 4] = [
        SystemCategory::Inflow,
        SystemCategory::Transfer,
        SystemCategory::AssetAdjustment,
        SystemCategory::LoanInterestFees,
    ];

    pub fn key(self) -> &'static str {
        match self {
            SystemCategory::Inflow => "inflow",
            SystemCategory::Transfer => "transfer",
            SystemCategory::AssetAdjustment => "asset_adjustment",
            SystemCategory::LoanInterestFees => "loan_interest_fees",
        }
    }

    /// Name given to the category when a ledger is created.
    pub fn name(self) -> &'static str {
        match self {
            SystemCategory::Inflow => "Available to Budget",
            SystemCategory::Transfer => "Transfer",
            SystemCategory::AssetAdjustment => "Asset Adjustment",
            SystemCategory::LoanInterestFees => "Loan Interest & Fees",
        }
    }

    pub fn from_key(key: &str) -> Option<SystemCategory> {
        SystemCategory::ALL
            .into_iter()
            .find(|category| category.key() == key)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keys_round_trip_and_are_unique() {
        for category in SystemCategory::ALL {
            assert_eq!(SystemCategory::from_key(category.key()), Some(category));
        }
        let mut keys: Vec<&str> = SystemCategory::ALL.iter().map(|c| c.key()).collect();
        keys.sort_unstable();
        keys.dedup();
        assert_eq!(keys.len(), SystemCategory::ALL.len());
    }
}
