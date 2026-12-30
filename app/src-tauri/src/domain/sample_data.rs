use std::collections::HashMap;

use chrono::{Datelike, Months, NaiveDate};
use rand::{rngs::StdRng, seq::IndexedRandom, RngExt, SeedableRng};
use rusqlite::Connection;

use crate::db::repositories::{categories, transactions as txn_repo};
use crate::domain::{
    accounts, budgets, categories as category_domain, loan_interest, recurring, transactions,
    transfers,
};
use crate::errors::AppError;
use crate::types::dto::{
    AccountDto, AddLoanInterestRateInput, CreateAccountInput, CreateLoanInterestSettingsInput,
    CreateRecurringRuleInput, CreateTransactionInput, CreateTransferInput, UpdateTransactionInput,
};

const RNG_SEED: u64 = 42;

const HOUSING: &str = "Housing";
const TRANSPORTATION: &str = "Transportation";
const LIVING_EXPENSES: &str = "Living Expenses";
const LIFESTYLE: &str = "Lifestyle";
const SAVINGS_INVESTMENTS: &str = "Savings & Investments";

const MORTGAGE_PAYMENT: &str = "Mortgage Payment";
const HOME_MAINTENANCE: &str = "Home Maintenance";
const PROPERTY_TAX: &str = "Property Tax";
const HOME_INSURANCE: &str = "Home Insurance";
const CAR_PAYMENT: &str = "Car Payment";
const GAS_FUEL: &str = "Gas & Fuel";
const CAR_INSURANCE: &str = "Car Insurance";
const CAR_MAINTENANCE: &str = "Car Maintenance";
const GROCERIES: &str = "Groceries";
const UTILITIES: &str = "Utilities";
const INTERNET_PHONE: &str = "Internet & Phone";
const SUBSCRIPTIONS: &str = "Subscriptions";
const DINING_OUT: &str = "Dining Out";
const ENTERTAINMENT: &str = "Entertainment";
const SHOPPING: &str = "Shopping";
const PERSONAL_CARE: &str = "Personal Care";
const EMERGENCY_FUND_CATEGORY: &str = "Emergency Fund";
const INVESTMENT_CONTRIBUTIONS: &str = "Investment Contributions";
const VACATION_FUND: &str = "Vacation Fund";

const CHECKING_ACCOUNT: &str = "Joint Checking";
const SAVINGS_ACCOUNT: &str = "Emergency Fund";
const SARAH_CC_ACCOUNT: &str = "Sarah's Credit Card";
const MIKE_CC_ACCOUNT: &str = "Mike's Credit Card";
const MORTGAGE_ACCOUNT: &str = "Home Mortgage";
const CAR_LOAN_ACCOUNT: &str = "Car Loan";
const INVESTMENT_ACCOUNT: &str = "Investment Account";
const HOME_VALUE_ACCOUNT: &str = "Home Value";

const CATEGORY_GROUPS: &[(&str, &[&str])] = &[
    (
        HOUSING,
        &[
            MORTGAGE_PAYMENT,
            HOME_MAINTENANCE,
            PROPERTY_TAX,
            HOME_INSURANCE,
        ],
    ),
    (
        TRANSPORTATION,
        &[CAR_PAYMENT, GAS_FUEL, CAR_INSURANCE, CAR_MAINTENANCE],
    ),
    (
        LIVING_EXPENSES,
        &[GROCERIES, UTILITIES, INTERNET_PHONE, SUBSCRIPTIONS],
    ),
    (
        LIFESTYLE,
        &[DINING_OUT, ENTERTAINMENT, SHOPPING, PERSONAL_CARE],
    ),
    (
        SAVINGS_INVESTMENTS,
        &[
            EMERGENCY_FUND_CATEGORY,
            INVESTMENT_CONTRIBUTIONS,
            VACATION_FUND,
        ],
    ),
];

const BUDGET_AMOUNTS: &[(&str, i64)] = &[
    (MORTGAGE_PAYMENT, 210_000),
    (HOME_MAINTENANCE, 20_000),
    (PROPERTY_TAX, 35_000),
    (HOME_INSURANCE, 15_000),
    (CAR_PAYMENT, 45_000),
    (GAS_FUEL, 18_000),
    (CAR_INSURANCE, 12_000),
    (CAR_MAINTENANCE, 7_500),
    (GROCERIES, 80_000),
    (UTILITIES, 20_000),
    (INTERNET_PHONE, 13_000),
    (SUBSCRIPTIONS, 5_000),
    (DINING_OUT, 25_000),
    (ENTERTAINMENT, 15_000),
    (SHOPPING, 20_000),
    (PERSONAL_CARE, 8_000),
    (EMERGENCY_FUND_CATEGORY, 50_000),
    (INVESTMENT_CONTRIBUTIONS, 80_000),
    (VACATION_FUND, 30_000),
];

const GROCERY_PAYEES: &[&str] = &[
    "Whole Foods",
    "Trader Joe's",
    "Costco",
    "Safeway",
    "Kroger",
    "Aldi",
    "Sprouts",
    "Target Grocery",
];
const GAS_PAYEES: &[&str] = &[
    "Shell",
    "Chevron",
    "Costco Gas",
    "BP",
    "ExxonMobil",
    "76 Station",
];
const DINING_PAYEES: &[&str] = &[
    "Olive Garden",
    "Chipotle",
    "Thai Kitchen",
    "Sushi House",
    "Pizza Hut",
    "Starbucks",
    "Panera Bread",
    "Pho Saigon",
];
const ENTERTAINMENT_PAYEES: &[&str] = &[
    "AMC Theaters",
    "Netflix",
    "Spotify",
    "Board Game Cafe",
    "Bowling Alley",
    "Mini Golf",
];
const SHOPPING_PAYEES: &[&str] = &[
    "Amazon",
    "Target",
    "Best Buy",
    "Nordstrom",
    "Home Depot",
    "TJ Maxx",
    "REI",
];
const PERSONAL_CARE_PAYEES: &[&str] = &[
    "Great Clips",
    "CVS Pharmacy",
    "Walgreens",
    "Massage Envy",
    "Dry Cleaners",
];
const HOME_MAINTENANCE_PAYEES: &[&str] = &[
    "Home Depot",
    "Lowe's",
    "Ace Hardware",
    "Plumber Pro",
    "Handyman Services",
    "Lawn Care Co",
];
const CAR_MAINTENANCE_PAYEES: &[&str] =
    &["Jiffy Lube", "Firestone", "AutoZone", "Midas", "Pep Boys"];
const HOLIDAY_SHOPPING_PAYEES: &[&str] = &[
    "Macy's",
    "Nordstrom",
    "Amazon",
    "Williams-Sonoma",
    "Apple Store",
];

pub fn seed_ledger(conn: &mut Connection, ledger_id: &str) -> Result<(), AppError> {
    let current_month = current_month_start()?;
    let earliest_month = sub_months(current_month, 11)?;

    let category_ids = create_budget_categories(conn, ledger_id)?;
    let accounts = create_accounts(conn, ledger_id, &category_ids)?;
    let inflow_category_id = categories::find_system_category(
        conn,
        ledger_id,
        crate::types::system_category::SystemCategory::Inflow,
    )?
    .id;
    let asset_adjustment_category_id = categories::find_system_category(
        conn,
        ledger_id,
        crate::types::system_category::SystemCategory::AssetAdjustment,
    )?
    .id;

    move_starting_balance_transactions(conn, ledger_id, &accounts, earliest_month)?;
    create_sample_budgets(conn, ledger_id, &category_ids, current_month)?;

    let mut seeder = SampleSeeder {
        conn,
        ledger_id,
        rng: StdRng::seed_from_u64(RNG_SEED),
        category_ids,
        accounts,
        inflow_category_id,
        asset_adjustment_category_id,
        current_month,
        earliest_month,
    };
    seeder.seed_transactions()?;

    let today = crate::domain::timestamps::today_local();
    clear_and_reconcile_sample_accounts(
        seeder.conn,
        ledger_id,
        &seeder.accounts,
        current_month,
        today,
    )?;

    // Recurring rules start next month because the seed already fills the whole
    // current month; an earlier start would generate duplicate transactions.
    let next_month = add_months(current_month, 1)?;
    create_sample_recurring_rules(
        seeder.conn,
        ledger_id,
        &seeder.accounts,
        &seeder.category_ids,
        &seeder.inflow_category_id,
        next_month,
        today,
    )?;
    configure_sample_loan_interest(
        seeder.conn,
        &seeder.accounts.car_loan.id,
        current_month,
        today,
    )
}

fn create_budget_categories(
    conn: &Connection,
    ledger_id: &str,
) -> Result<HashMap<&'static str, String>, AppError> {
    let mut category_ids = HashMap::new();

    for (group_name, category_names) in CATEGORY_GROUPS {
        let group = category_domain::create_category_group(conn, ledger_id, group_name)?;
        for category_name in *category_names {
            let category =
                category_domain::create_category(conn, ledger_id, &group.id, category_name)?;
            category_ids.insert(*category_name, category.id);
        }
    }

    Ok(category_ids)
}

fn create_accounts(
    conn: &mut Connection,
    ledger_id: &str,
    category_ids: &HashMap<&'static str, String>,
) -> Result<SeedAccounts, AppError> {
    let checking = create_account(conn, ledger_id, CHECKING_ACCOUNT, "cash", None, 450_000)?;
    let savings = create_account(conn, ledger_id, SAVINGS_ACCOUNT, "cash", None, 1_000_000)?;
    let sarah_cc = create_account(conn, ledger_id, SARAH_CC_ACCOUNT, "credit", None, -350_000)?;
    let mike_cc = create_account(conn, ledger_id, MIKE_CC_ACCOUNT, "credit", None, -80_000)?;
    let mortgage = create_account(
        conn,
        ledger_id,
        MORTGAGE_ACCOUNT,
        "loan",
        Some(category_id(category_ids, MORTGAGE_PAYMENT)?),
        -28_500_000,
    )?;
    let car_loan = create_account(
        conn,
        ledger_id,
        CAR_LOAN_ACCOUNT,
        "loan",
        Some(category_id(category_ids, CAR_PAYMENT)?),
        -1_850_000,
    )?;
    let investments = create_account(
        conn,
        ledger_id,
        INVESTMENT_ACCOUNT,
        "tracking",
        Some(category_id(category_ids, INVESTMENT_CONTRIBUTIONS)?),
        3_500_000,
    )?;
    let home_value = create_account(
        conn,
        ledger_id,
        HOME_VALUE_ACCOUNT,
        "tracking",
        Some(category_id(category_ids, INVESTMENT_CONTRIBUTIONS)?),
        35_000_000,
    )?;

    Ok(SeedAccounts {
        checking,
        savings,
        sarah_cc,
        mike_cc,
        mortgage,
        car_loan,
        investments,
        home_value,
    })
}

fn create_account(
    conn: &mut Connection,
    ledger_id: &str,
    name: &str,
    account_type: &str,
    transfer_category_id: Option<String>,
    opening_balance_minor: i64,
) -> Result<AccountDto, AppError> {
    accounts::create_account(
        conn,
        ledger_id,
        CreateAccountInput {
            name: name.to_string(),
            account_type: account_type.to_string(),
            transfer_category_id,
            opening_balance_minor: Some(opening_balance_minor),
        },
    )
}

fn move_starting_balance_transactions(
    conn: &mut Connection,
    ledger_id: &str,
    accounts: &SeedAccounts,
    earliest_month: NaiveDate,
) -> Result<(), AppError> {
    let earliest_seed_date = earliest_month.format("%Y-%m-%d").to_string();

    for account_id in [
        &accounts.checking.id,
        &accounts.savings.id,
        &accounts.sarah_cc.id,
        &accounts.mike_cc.id,
        &accounts.mortgage.id,
        &accounts.car_loan.id,
        &accounts.investments.id,
        &accounts.home_value.id,
    ] {
        let starting_balance = txn_repo::list_by_account(conn, ledger_id, account_id)?
            .into_iter()
            .find(|txn| transactions::is_starting_balance(txn))
            .ok_or_else(|| {
                AppError::Internal(format!(
                    "Missing starting balance transaction for account {account_id}"
                ))
            })?;

        transactions::update_transaction(
            conn,
            ledger_id,
            &starting_balance.id,
            UpdateTransactionInput {
                category_id: None,
                payee: None,
                memo: None,
                amount_minor: None,
                date: Some(earliest_seed_date.clone()),
                account_id: None,
            },
        )?;
    }

    Ok(())
}

/// Day-to-day accounts look actively maintained: everything before the current
/// month is reconciled, and this month is cleared except the last few days.
/// Runs before loan interest is configured, so no generated rows are involved.
fn clear_and_reconcile_sample_accounts(
    conn: &mut Connection,
    ledger_id: &str,
    accounts: &SeedAccounts,
    current_month: NaiveDate,
    today: NaiveDate,
) -> Result<(), AppError> {
    let reconciled_before = current_month.format("%Y-%m-%d").to_string();

    for account in [
        &accounts.checking,
        &accounts.savings,
        &accounts.sarah_cc,
        &accounts.mike_cc,
    ] {
        let older = sample_transaction_ids(
            conn,
            ledger_id,
            &account.id,
            "0000-00-00",
            &reconciled_before,
        )?;
        transactions::bulk_set_cleared(conn, ledger_id, older)?;
        transactions::reconcile_cleared(conn, ledger_id, Some(&account.id))?;

        let anchor = match latest_sample_transaction_date(
            conn,
            ledger_id,
            &account.id,
            &reconciled_before,
        )? {
            Some(latest) => today.min(latest),
            None => today,
        };
        let cleared_before = (anchor - chrono::Days::new(3))
            .format("%Y-%m-%d")
            .to_string();

        let recent = sample_transaction_ids(
            conn,
            ledger_id,
            &account.id,
            &reconciled_before,
            &cleared_before,
        )?;
        transactions::bulk_set_cleared(conn, ledger_id, recent)?;
    }
    Ok(())
}

fn latest_sample_transaction_date(
    conn: &Connection,
    ledger_id: &str,
    account_id: &str,
    from: &str,
) -> Result<Option<NaiveDate>, AppError> {
    let latest: Option<String> = conn.query_row(
        "SELECT MAX(date) FROM transactions
         WHERE ledger_id = ?1 AND account_id = ?2 AND date >= ?3",
        rusqlite::params![ledger_id, account_id, from],
        |row| row.get(0),
    )?;
    latest
        .map(|value| {
            NaiveDate::parse_from_str(&value, "%Y-%m-%d")
                .map_err(|error| AppError::validation(error.to_string()))
        })
        .transpose()
}

/// Transaction ids for an account dated `from <= date < before`.
fn sample_transaction_ids(
    conn: &Connection,
    ledger_id: &str,
    account_id: &str,
    from: &str,
    before: &str,
) -> Result<Vec<String>, AppError> {
    let mut stmt = conn.prepare(
        "SELECT id FROM transactions
         WHERE ledger_id = ?1 AND account_id = ?2 AND date >= ?3 AND date < ?4",
    )?;
    let ids = stmt
        .query_map(
            rusqlite::params![ledger_id, account_id, from, before],
            |row| row.get(0),
        )?
        .collect::<Result<Vec<String>, _>>()?;
    Ok(ids)
}

fn create_sample_budgets(
    conn: &mut Connection,
    ledger_id: &str,
    category_ids: &HashMap<&'static str, String>,
    current_month: NaiveDate,
) -> Result<(), AppError> {
    for offset in -12..=1 {
        let budget_month = add_months(current_month, offset)?;
        for (category_name, amount_minor) in BUDGET_AMOUNTS {
            budgets::set_budget_amount(
                conn,
                ledger_id,
                &category_id(category_ids, category_name)?,
                budget_month.year(),
                budget_month.month() as i32,
                *amount_minor,
            )?;
        }
    }

    Ok(())
}

fn create_sample_recurring_rules(
    conn: &mut Connection,
    ledger_id: &str,
    accounts: &SeedAccounts,
    category_ids: &HashMap<&'static str, String>,
    inflow_category_id: &str,
    next_month: NaiveDate,
    today: NaiveDate,
) -> Result<(), AppError> {
    let checking_id = accounts.checking.id.as_str();
    let rules = [
        recurring_regular(
            checking_id,
            inflow_category_id,
            "Sarah's Employer - Direct Deposit",
            320_000,
            day_in_month(next_month, 1),
            "Salary",
            (2, "week"),
        ),
        recurring_regular(
            checking_id,
            &category_id(category_ids, PERSONAL_CARE)?,
            "Dental cleaning",
            -12_000,
            day_in_month(next_month, 8),
            "Six-month checkup",
            (6, "month"),
        ),
        recurring_regular(
            checking_id,
            &category_id(category_ids, SUBSCRIPTIONS)?,
            "Amazon Prime",
            -13_900,
            day_in_month(add_months(next_month, 10)?, 1),
            "Annual membership",
            (1, "year"),
        ),
        recurring_transfer(
            checking_id,
            &accounts.savings.id,
            50_000,
            day_in_month(next_month, 2),
            "Monthly emergency fund contribution",
        ),
        recurring_transfer(
            checking_id,
            &accounts.car_loan.id,
            45_000,
            day_in_month(next_month, 15),
            "Monthly car payment",
        ),
    ];

    for input in rules {
        recurring::create_rule(conn, ledger_id, input, today)?;
    }
    Ok(())
}

fn recurring_regular(
    account_id: &str,
    category_id: &str,
    payee: &str,
    amount_minor: i64,
    start_date: String,
    memo: &str,
    (interval_count, interval_unit): (i64, &str),
) -> CreateRecurringRuleInput {
    CreateRecurringRuleInput {
        rule_kind: "regular".to_string(),
        source_account_id: account_id.to_string(),
        destination_account_id: None,
        category_id: Some(category_id.to_string()),
        payee: payee.to_string(),
        memo: Some(memo.to_string()),
        amount_minor,
        start_date,
        interval_count,
        interval_unit: interval_unit.to_string(),
        end_date: None,
        existing_transaction_id: None,
    }
}

fn recurring_transfer(
    source_account_id: &str,
    destination_account_id: &str,
    amount_minor: i64,
    start_date: String,
    memo: &str,
) -> CreateRecurringRuleInput {
    CreateRecurringRuleInput {
        rule_kind: "transfer".to_string(),
        source_account_id: source_account_id.to_string(),
        destination_account_id: Some(destination_account_id.to_string()),
        category_id: None,
        payee: String::new(),
        memo: Some(memo.to_string()),
        amount_minor,
        start_date,
        interval_count: 1,
        interval_unit: "month".to_string(),
        end_date: None,
        existing_transaction_id: None,
    }
}

/// Car Loan accrues from six months back with a mid-month rate cut three months
/// back, so the sample shows generated rows and split rate segments. The
/// mortgage stays unconfigured.
fn configure_sample_loan_interest(
    conn: &mut Connection,
    car_loan_id: &str,
    current_month: NaiveDate,
    today: NaiveDate,
) -> Result<(), AppError> {
    loan_interest::configure(
        conn,
        CreateLoanInterestSettingsInput {
            account_id: car_loan_id.to_string(),
            accrual_start_date: sub_months(current_month, 6)?.format("%Y-%m-%d").to_string(),
            payee: "Car Loan Interest".to_string(),
            enabled: Some(true),
            initial_rate_micropct: 6_900_000,
        },
    )?;
    loan_interest::add_rate(
        conn,
        AddLoanInterestRateInput {
            account_id: car_loan_id.to_string(),
            effective_date: day_in_month(sub_months(current_month, 3)?, 15),
            annual_rate_micropct: 5_900_000,
        },
    )?;

    let result = loan_interest::materialize_account(conn, car_loan_id, Some(today))?;
    if let Some(message) = result.failed {
        return Err(AppError::Internal(format!(
            "Sample loan interest failed: {message}"
        )));
    }
    Ok(())
}

fn day_in_month(month_start: NaiveDate, day: u32) -> String {
    let last_day = last_day_of_month(month_start.year(), month_start.month());
    month_start
        .with_day(day.min(last_day))
        .expect("day_in_month must yield a valid day")
        .format("%Y-%m-%d")
        .to_string()
}

struct SampleSeeder<'a> {
    conn: &'a mut Connection,
    ledger_id: &'a str,
    rng: StdRng,
    category_ids: HashMap<&'static str, String>,
    accounts: SeedAccounts,
    inflow_category_id: String,
    asset_adjustment_category_id: String,
    current_month: NaiveDate,
    earliest_month: NaiveDate,
}

impl SampleSeeder<'_> {
    fn seed_transactions(&mut self) -> Result<(), AppError> {
        for month_index in 0..12 {
            let month_date = add_months(self.earliest_month, month_index)?;
            if month_date > self.current_month {
                continue;
            }

            self.build_month(month_date, month_index)?;
        }

        Ok(())
    }

    fn build_month(&mut self, month_date: NaiveDate, month_index: i32) -> Result<(), AppError> {
        let month_num = month_date.month();

        self.build_income(month_date)?;
        self.build_loan_payments(month_date)?;
        self.build_regular_transfers(month_date, month_index)?;
        self.build_tracking_deposits(month_date)?;
        self.build_fixed_expenses(month_date)?;
        self.build_utilities(month_date, month_num)?;
        self.build_variable_spending(month_date, month_num)?;
        self.build_interest_and_growth(month_date, month_index)?;

        Ok(())
    }

    fn build_income(&mut self, month_date: NaiveDate) -> Result<(), AppError> {
        let checking_id = self.accounts.checking.id.clone();
        let inflow_category_id = self.inflow_category_id.clone();

        self.regular(
            &checking_id,
            &inflow_category_id,
            "Sarah's Employer - Direct Deposit",
            320_000,
            self.safe_date(month_date, 1),
            Some("Salary"),
        )?;
        self.regular(
            &checking_id,
            &inflow_category_id,
            "Sarah's Employer - Direct Deposit",
            320_000,
            self.safe_date(month_date, 15),
            Some("Salary"),
        )?;
        self.regular(
            &checking_id,
            &inflow_category_id,
            "Mike's Employer - Direct Deposit",
            180_000,
            self.safe_date(month_date, 8),
            Some("Salary"),
        )?;
        self.regular(
            &checking_id,
            &inflow_category_id,
            "Mike's Employer - Direct Deposit",
            180_000,
            self.safe_date(month_date, 22),
            Some("Salary"),
        )?;

        Ok(())
    }

    fn build_loan_payments(&mut self, month_date: NaiveDate) -> Result<(), AppError> {
        let checking_id = self.accounts.checking.id.clone();
        let mortgage_id = self.accounts.mortgage.id.clone();
        let car_loan_id = self.accounts.car_loan.id.clone();

        self.transfer(
            &checking_id,
            &mortgage_id,
            210_000,
            self.safe_date(month_date, 1),
            Some("Monthly mortgage payment"),
        )?;
        self.transfer(
            &checking_id,
            &car_loan_id,
            45_000,
            self.safe_date(month_date, 15),
            Some("Monthly car payment"),
        )?;
        Ok(())
    }

    fn build_regular_transfers(
        &mut self,
        month_date: NaiveDate,
        month_index: i32,
    ) -> Result<(), AppError> {
        let checking_id = self.accounts.checking.id.clone();
        let savings_id = self.accounts.savings.id.clone();
        let sarah_cc_id = self.accounts.sarah_cc.id.clone();
        let mike_cc_id = self.accounts.mike_cc.id.clone();

        self.transfer(
            &checking_id,
            &savings_id,
            50_000,
            self.safe_date(month_date, 2),
            Some("Monthly emergency fund contribution"),
        )?;

        let sarah_cc_payment = 35_000 + (month_index as i64 * 2_000);
        self.transfer(
            &checking_id,
            &sarah_cc_id,
            sarah_cc_payment,
            self.safe_date(month_date, 10),
            Some("Sarah's CC payment"),
        )?;

        self.transfer(
            &checking_id,
            &mike_cc_id,
            15_000,
            self.safe_date(month_date, 20),
            Some("Mike's CC payment"),
        )?;

        Ok(())
    }

    fn build_tracking_deposits(&mut self, month_date: NaiveDate) -> Result<(), AppError> {
        let checking_id = self.accounts.checking.id.clone();
        let investments_id = self.accounts.investments.id.clone();
        self.transfer(
            &checking_id,
            &investments_id,
            80_000,
            self.safe_date(month_date, 2),
            Some("Monthly investment contribution"),
        )
    }

    fn build_fixed_expenses(&mut self, month_date: NaiveDate) -> Result<(), AppError> {
        let checking_id = self.accounts.checking.id.clone();
        let property_tax_id = self.category_id(PROPERTY_TAX);
        let home_insurance_id = self.category_id(HOME_INSURANCE);
        let car_insurance_id = self.category_id(CAR_INSURANCE);
        let internet_phone_id = self.category_id(INTERNET_PHONE);
        let subscriptions_id = self.category_id(SUBSCRIPTIONS);

        self.regular(
            &checking_id,
            &property_tax_id,
            "County Tax Assessor",
            -35_000,
            self.safe_date(month_date, 5),
            Some("Monthly property tax escrow"),
        )?;
        self.regular(
            &checking_id,
            &home_insurance_id,
            "State Farm Insurance",
            -15_000,
            self.safe_date(month_date, 5),
            Some("Homeowners insurance"),
        )?;
        self.regular(
            &checking_id,
            &car_insurance_id,
            "GEICO Auto Insurance",
            -12_000,
            self.safe_date(month_date, 6),
            Some("Auto insurance premium"),
        )?;
        self.regular(
            &checking_id,
            &internet_phone_id,
            "Verizon",
            -13_000,
            self.safe_date(month_date, 8),
            Some("Internet and phone service"),
        )?;
        self.regular(
            &checking_id,
            &subscriptions_id,
            "Various Subscriptions",
            -5_000,
            self.safe_date(month_date, 11),
            Some("Netflix, Spotify, iCloud"),
        )?;
        Ok(())
    }

    fn build_utilities(&mut self, month_date: NaiveDate, month_num: u32) -> Result<(), AppError> {
        let checking_id = self.accounts.checking.id.clone();
        let utilities_id = self.category_id(UTILITIES);
        let amount = match month_num {
            12 | 1 | 2 => -self.rand_cents(22_000, 28_000),
            6 | 7 | 8 => -self.rand_cents(20_000, 26_000),
            _ => -self.rand_cents(12_000, 16_000),
        };

        self.regular(
            &checking_id,
            &utilities_id,
            "City Utilities",
            amount,
            self.safe_date(month_date, 12),
            Some("Electric, water, gas"),
        )
    }

    fn build_variable_spending(
        &mut self,
        month_date: NaiveDate,
        month_num: u32,
    ) -> Result<(), AppError> {
        self.build_groceries(month_date)?;
        self.build_gas(month_date)?;
        self.build_dining_out(month_date)?;
        self.build_entertainment(month_date)?;
        self.build_shopping(month_date)?;
        self.build_personal_care(month_date)?;
        self.build_home_maintenance(month_date)?;
        self.build_car_maintenance(month_date)?;
        self.build_seasonal_events(month_date, month_num)?;
        Ok(())
    }

    fn build_groceries(&mut self, month_date: NaiveDate) -> Result<(), AppError> {
        let checking_id = self.accounts.checking.id.clone();
        let groceries_id = self.category_id(GROCERIES);
        let count = self.rand_usize(8, 10);
        for index in 0..count {
            let day = (1 + (index as u32 * 3) + self.rand_u32(0, 2)).min(28);
            let payee = self.rand_pick(GROCERY_PAYEES)?;
            let amount = -self.rand_cents(6_000, 15_000);
            self.regular(
                &checking_id,
                &groceries_id,
                payee,
                amount,
                self.safe_date(month_date, day),
                Some("Grocery shopping"),
            )?;
        }
        Ok(())
    }

    fn build_gas(&mut self, month_date: NaiveDate) -> Result<(), AppError> {
        let checking_id = self.accounts.checking.id.clone();
        let gas_fuel_id = self.category_id(GAS_FUEL);
        let count = self.rand_usize(4, 6);
        for index in 0..count {
            let day = (3 + (index as u32 * 5) + self.rand_u32(0, 3)).min(28);
            let payee = self.rand_pick(GAS_PAYEES)?;
            let amount = -self.rand_cents(3_500, 6_500);
            self.regular(
                &checking_id,
                &gas_fuel_id,
                payee,
                amount,
                self.safe_date(month_date, day),
                Some("Gas fill-up"),
            )?;
        }
        Ok(())
    }

    fn build_dining_out(&mut self, month_date: NaiveDate) -> Result<(), AppError> {
        let sarah_cc_id = self.accounts.sarah_cc.id.clone();
        let dining_out_id = self.category_id(DINING_OUT);
        let count = self.rand_usize(4, 6);
        for index in 0..count {
            let day = (2 + (index as u32 * 5) + self.rand_u32(0, 3)).min(28);
            let payee = self.rand_pick(DINING_PAYEES)?;
            let amount = -self.rand_cents(2_500, 8_000);
            self.regular(
                &sarah_cc_id,
                &dining_out_id,
                payee,
                amount,
                self.safe_date(month_date, day),
                Some("Dining out"),
            )?;
        }
        Ok(())
    }

    fn build_entertainment(&mut self, month_date: NaiveDate) -> Result<(), AppError> {
        let sarah_cc_id = self.accounts.sarah_cc.id.clone();
        let entertainment_id = self.category_id(ENTERTAINMENT);
        let count = self.rand_usize(2, 4);
        for index in 0..count {
            let day = (5 + (index as u32 * 7) + self.rand_u32(0, 4)).min(28);
            let payee = self.rand_pick(ENTERTAINMENT_PAYEES)?;
            let amount = -self.rand_cents(1_500, 6_000);
            self.regular(
                &sarah_cc_id,
                &entertainment_id,
                payee,
                amount,
                self.safe_date(month_date, day),
                Some("Entertainment"),
            )?;
        }
        Ok(())
    }

    fn build_shopping(&mut self, month_date: NaiveDate) -> Result<(), AppError> {
        let mike_cc_id = self.accounts.mike_cc.id.clone();
        let shopping_id = self.category_id(SHOPPING);
        let count = self.rand_usize(2, 4);
        for index in 0..count {
            let day = (4 + (index as u32 * 7) + self.rand_u32(0, 5)).min(28);
            let payee = self.rand_pick(SHOPPING_PAYEES)?;
            let amount = -self.rand_cents(2_000, 15_000);
            self.regular(
                &mike_cc_id,
                &shopping_id,
                payee,
                amount,
                self.safe_date(month_date, day),
                Some("Shopping"),
            )?;
        }
        Ok(())
    }

    fn build_personal_care(&mut self, month_date: NaiveDate) -> Result<(), AppError> {
        let checking_id = self.accounts.checking.id.clone();
        let personal_care_id = self.category_id(PERSONAL_CARE);
        let count = self.rand_usize(1, 2);
        for index in 0..count {
            let day = (10 + (index as u32 * 12) + self.rand_u32(0, 5)).min(28);
            let payee = self.rand_pick(PERSONAL_CARE_PAYEES)?;
            let amount = -self.rand_cents(3_000, 8_000);
            self.regular(
                &checking_id,
                &personal_care_id,
                payee,
                amount,
                self.safe_date(month_date, day),
                Some("Personal care"),
            )?;
        }
        Ok(())
    }

    fn build_home_maintenance(&mut self, month_date: NaiveDate) -> Result<(), AppError> {
        let checking_id = self.accounts.checking.id.clone();
        let home_maintenance_id = self.category_id(HOME_MAINTENANCE);
        let count = self.rand_usize(1, 2);
        for index in 0..count {
            let day = (7 + (index as u32 * 14) + self.rand_u32(0, 5)).min(28);
            let payee = self.rand_pick(HOME_MAINTENANCE_PAYEES)?;
            let amount = -self.rand_cents(5_000, 25_000);
            self.regular(
                &checking_id,
                &home_maintenance_id,
                payee,
                amount,
                self.safe_date(month_date, day),
                Some("Home maintenance and repairs"),
            )?;
        }
        Ok(())
    }

    fn build_car_maintenance(&mut self, month_date: NaiveDate) -> Result<(), AppError> {
        if self.rand_u32(1, 3) != 1 {
            return Ok(());
        }

        let checking_id = self.accounts.checking.id.clone();
        let car_maintenance_id = self.category_id(CAR_MAINTENANCE);
        let payee = self.rand_pick(CAR_MAINTENANCE_PAYEES)?;
        let amount = -self.rand_cents(5_000, 20_000);
        let day = self.rand_u32(10, 25);
        self.regular(
            &checking_id,
            &car_maintenance_id,
            payee,
            amount,
            self.safe_date(month_date, day),
            Some("Car maintenance"),
        )
    }

    fn build_seasonal_events(
        &mut self,
        month_date: NaiveDate,
        month_num: u32,
    ) -> Result<(), AppError> {
        let sarah_cc_id = self.accounts.sarah_cc.id.clone();
        let shopping_id = self.category_id(SHOPPING);
        let vacation_fund_id = self.category_id(VACATION_FUND);
        let dining_out_id = self.category_id(DINING_OUT);
        let entertainment_id = self.category_id(ENTERTAINMENT);

        if month_num == 12 {
            for index in 0..3 {
                let payee = self.rand_pick(HOLIDAY_SHOPPING_PAYEES)?;
                let amount = -self.rand_cents(8_000, 25_000);
                let day = 10 + (index as u32 * 5) + self.rand_u32(0, 3);
                self.regular(
                    &sarah_cc_id,
                    &shopping_id,
                    payee,
                    amount,
                    self.safe_date(month_date, day),
                    Some("Holiday shopping"),
                )?;
            }
        }

        if month_num == 7 {
            self.regular(
                &sarah_cc_id,
                &vacation_fund_id,
                "Hilton Hotels",
                -45_000,
                self.safe_date(month_date, 14),
                Some("Summer vacation - hotel"),
            )?;
            self.regular(
                &sarah_cc_id,
                &dining_out_id,
                "Seaside Restaurant",
                -12_000,
                self.safe_date(month_date, 15),
                Some("Summer vacation - dinner"),
            )?;
            self.regular(
                &sarah_cc_id,
                &entertainment_id,
                "Beach Activities Co",
                -8_000,
                self.safe_date(month_date, 16),
                Some("Summer vacation - activities"),
            )?;
        }

        Ok(())
    }

    fn build_interest_and_growth(
        &mut self,
        month_date: NaiveDate,
        month_index: i32,
    ) -> Result<(), AppError> {
        let savings_id = self.accounts.savings.id.clone();
        let inflow_category_id = self.inflow_category_id.clone();
        let investments_id = self.accounts.investments.id.clone();
        let asset_adjustment_category_id = self.asset_adjustment_category_id.clone();
        let home_value_id = self.accounts.home_value.id.clone();
        let interest_min = 800 + (month_index as i64 * 80);
        let interest_max = 1_200 + (month_index as i64 * 120);
        let interest_amount = self.rand_cents(interest_min, interest_max);
        self.regular(
            &savings_id,
            &inflow_category_id,
            "Bank Interest",
            interest_amount,
            self.safe_date(month_date, 28),
            Some("Monthly interest earned"),
        )?;

        let investment_returns_amount = self.rand_cents(15_000, 40_000);
        self.regular(
            &investments_id,
            &asset_adjustment_category_id,
            "Investment Returns",
            investment_returns_amount,
            self.safe_date(month_date, 28),
            Some("Monthly investment returns"),
        )?;

        if month_date.month() % 3 == 0 {
            let appreciation_amount = self.rand_cents(150_000, 250_000);
            self.regular(
                &home_value_id,
                &asset_adjustment_category_id,
                "Market Appreciation",
                appreciation_amount,
                self.safe_date(month_date, 28),
                Some("Quarterly home value appreciation"),
            )?;
        }

        Ok(())
    }

    fn regular(
        &mut self,
        account_id: &str,
        category_id: &str,
        payee: &str,
        amount_minor: i64,
        date: String,
        memo: Option<&str>,
    ) -> Result<(), AppError> {
        transactions::create_transaction(
            self.conn,
            self.ledger_id,
            CreateTransactionInput {
                account_id: account_id.to_string(),
                category_id: Some(category_id.to_string()),
                payee: payee.to_string(),
                memo: memo.map(ToString::to_string),
                amount_minor,
                date,
            },
        )?;
        Ok(())
    }

    fn transfer(
        &mut self,
        from_account_id: &str,
        to_account_id: &str,
        amount_minor: i64,
        date: String,
        memo: Option<&str>,
    ) -> Result<(), AppError> {
        transfers::create_transfer(
            self.conn,
            self.ledger_id,
            CreateTransferInput {
                from_account_id: from_account_id.to_string(),
                to_account_id: to_account_id.to_string(),
                amount_minor,
                date,
                memo: memo.map(ToString::to_string),
            },
        )?;
        Ok(())
    }

    fn safe_date(&self, month_start: NaiveDate, day: u32) -> String {
        day_in_month(month_start, day)
    }

    fn rand_cents(&mut self, min: i64, max: i64) -> i64 {
        self.rng.random_range(min..=max)
    }

    fn rand_u32(&mut self, min: u32, max: u32) -> u32 {
        self.rng.random_range(min..=max)
    }

    fn rand_usize(&mut self, min: usize, max: usize) -> usize {
        self.rng.random_range(min..=max)
    }

    fn rand_pick<'a>(&mut self, values: &'a [&'a str]) -> Result<&'a str, AppError> {
        values
            .choose(&mut self.rng)
            .copied()
            .ok_or_else(|| AppError::Internal("Expected non-empty seed value list".to_string()))
    }

    fn category_id(&self, category_name: &'static str) -> String {
        self.category_ids
            .get(category_name)
            .expect("seed category mapping must exist")
            .clone()
    }
}

fn current_month_start() -> Result<NaiveDate, AppError> {
    crate::domain::timestamps::today_local()
        .with_day(1)
        .ok_or_else(|| AppError::Internal("Failed to resolve current month".to_string()))
}

fn add_months(month: NaiveDate, offset: i32) -> Result<NaiveDate, AppError> {
    if offset >= 0 {
        month
            .checked_add_months(Months::new(offset as u32))
            .ok_or_else(|| AppError::Internal(format!("Failed to add {offset} months")))
    } else {
        month
            .checked_sub_months(Months::new((-offset) as u32))
            .ok_or_else(|| AppError::Internal(format!("Failed to subtract {} months", -offset)))
    }
}

fn sub_months(month: NaiveDate, offset: u32) -> Result<NaiveDate, AppError> {
    month
        .checked_sub_months(Months::new(offset))
        .ok_or_else(|| AppError::Internal(format!("Failed to subtract {offset} months")))
}

fn last_day_of_month(year: i32, month: u32) -> u32 {
    let next_month = if month == 12 {
        NaiveDate::from_ymd_opt(year + 1, 1, 1)
    } else {
        NaiveDate::from_ymd_opt(year, month + 1, 1)
    }
    .expect("valid month boundary");

    next_month.pred_opt().expect("valid previous day").day()
}

fn category_id(
    category_ids: &HashMap<&'static str, String>,
    category_name: &'static str,
) -> Result<String, AppError> {
    category_ids.get(category_name).cloned().ok_or_else(|| {
        AppError::Internal(format!(
            "Missing seed category mapping for '{category_name}'"
        ))
    })
}

struct SeedAccounts {
    checking: AccountDto,
    savings: AccountDto,
    sarah_cc: AccountDto,
    mike_cc: AccountDto,
    mortgage: AccountDto,
    car_loan: AccountDto,
    investments: AccountDto,
    home_value: AccountDto,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::{connection::open_test_connection, repositories};
    use crate::domain::ledgers::create_sample_ledger;
    use crate::types::dto::CreateLedgerInput;

    #[test]
    fn seeds_realistic_sample_data_for_a_new_ledger() {
        let mut conn = open_test_connection();
        let ledger = create_sample_ledger(
            &mut conn,
            CreateLedgerInput {
                name: "Sample".to_string(),
                description: None,
                currency: Some("USD".to_string()),
                date_format: None,
                number_format: None,
            },
        )
        .unwrap();

        let accounts = repositories::accounts::list(&conn, &ledger.id).unwrap();
        let categories = repositories::categories::list(&conn, &ledger.id).unwrap();
        let transaction_count: i64 = conn
            .prepare("SELECT COUNT(*) FROM transactions WHERE ledger_id = ?1")
            .unwrap()
            .query_row([&ledger.id], |row| row.get(0))
            .unwrap();
        let budget_count: i64 = conn
            .prepare("SELECT COUNT(*) FROM budgets WHERE ledger_id = ?1")
            .unwrap()
            .query_row([&ledger.id], |row| row.get(0))
            .unwrap();
        let transfer_count: i64 = conn
            .prepare(
                "SELECT COUNT(*) FROM transactions WHERE ledger_id = ?1 AND transfer_pair_id IS NOT NULL",
            )
            .unwrap()
            .query_row([&ledger.id], |row| row.get(0))
            .unwrap();
        let salary_count: i64 = conn
            .prepare("SELECT COUNT(*) FROM transactions WHERE ledger_id = ?1 AND payee = ?2")
            .unwrap()
            .query_row(
                rusqlite::params![&ledger.id, "Sarah's Employer - Direct Deposit"],
                |row| row.get(0),
            )
            .unwrap();
        let bank_interest_count: i64 = conn
            .prepare("SELECT COUNT(*) FROM transactions WHERE ledger_id = ?1 AND payee = 'Bank Interest'")
            .unwrap()
            .query_row([&ledger.id], |row| row.get(0))
            .unwrap();
        let vacation_count: i64 = conn
            .prepare("SELECT COUNT(*) FROM transactions WHERE ledger_id = ?1 AND memo LIKE 'Summer vacation%'")
            .unwrap()
            .query_row([&ledger.id], |row| row.get(0))
            .unwrap();
        let holiday_count: i64 = conn
            .prepare("SELECT COUNT(*) FROM transactions WHERE ledger_id = ?1 AND memo = 'Holiday shopping'")
            .unwrap()
            .query_row([&ledger.id], |row| row.get(0))
            .unwrap();

        assert_eq!(accounts.len(), 8);
        assert_eq!(categories.len(), 23);
        assert_eq!(budget_count, 266);
        assert_eq!(transfer_count, 144);
        assert_eq!(salary_count, 24);
        assert_eq!(bank_interest_count, 12);
        assert_eq!(vacation_count, 3);
        assert_eq!(holiday_count, 3);
        assert!(transaction_count > 350);
        assert!(categories
            .iter()
            .any(|category| category.name == MORTGAGE_PAYMENT));
        assert!(categories
            .iter()
            .any(|category| category.name == INVESTMENT_CONTRIBUTIONS));

        let today = crate::domain::timestamps::today_local();
        let rules = crate::domain::recurring::list_projected(&conn, &ledger.id, None).unwrap();
        assert_eq!(rules.len(), 5);
        assert!(rules.iter().all(|rule| {
            crate::domain::recurring::parse_date(&rule.next_date).unwrap() > today
        }));
        let mut cadences: Vec<(i64, &str)> = rules
            .iter()
            .map(|rule| (rule.interval_count, rule.interval_unit.as_str()))
            .collect();
        cadences.sort();
        assert_eq!(
            cadences,
            vec![
                (1, "month"),
                (1, "month"),
                (1, "year"),
                (2, "week"),
                (6, "month")
            ]
        );
        let recurring_generated_count: i64 = conn
            .prepare(
                "SELECT COUNT(*) FROM transactions WHERE ledger_id = ?1 AND recurring_occurrence_id IS NOT NULL",
            )
            .unwrap()
            .query_row([&ledger.id], |row| row.get(0))
            .unwrap();
        assert_eq!(recurring_generated_count, 0);

        let car_loan = accounts
            .iter()
            .find(|account| account.name == CAR_LOAN_ACCOUNT)
            .unwrap();
        let mortgage = accounts
            .iter()
            .find(|account| account.name == MORTGAGE_ACCOUNT)
            .unwrap();
        let car_loan_interest = crate::domain::loan_interest::details(&conn, &car_loan.id).unwrap();
        assert!(car_loan_interest.settings.is_some());
        assert_eq!(car_loan_interest.rates.len(), 2);
        assert_eq!(car_loan_interest.postings.len(), 6);
        assert!(car_loan_interest
            .postings
            .iter()
            .all(|posting| posting.transaction_id.is_some()));
        assert!(crate::domain::loan_interest::get_settings(&conn, &mortgage.id).is_err());

        // Day-to-day accounts: older months reconciled, this month cleared up to a
        // few days ago, and nothing reconciled from the current month onwards.
        let checking = accounts
            .iter()
            .find(|account| account.name == CHECKING_ACCOUNT)
            .unwrap();
        let month_start = current_month_start()
            .unwrap()
            .format("%Y-%m-%d")
            .to_string();
        let count = |sql: &str| -> i64 {
            conn.query_row(sql, rusqlite::params![&checking.id, &month_start], |row| {
                row.get(0)
            })
            .unwrap()
        };
        assert_eq!(
            count("SELECT COUNT(*) FROM transactions WHERE account_id = ?1 AND date < ?2 AND reconciled_at IS NULL"),
            0
        );
        assert!(count("SELECT COUNT(*) FROM transactions WHERE account_id = ?1 AND date < ?2 AND reconciled_at IS NOT NULL") > 0);
        assert_eq!(
            count("SELECT COUNT(*) FROM transactions WHERE account_id = ?1 AND date >= ?2 AND reconciled_at IS NOT NULL"),
            0
        );
        assert!(count("SELECT COUNT(*) FROM transactions WHERE account_id = ?1 AND date >= ?2 AND cleared_at IS NULL") > 0);
    }
}
