use std::process::ExitCode;

use desktop_lib::db::connection::{get_db_path, open_default_connection};
use desktop_lib::domain::ledgers::create_sample_ledger;
use desktop_lib::types::dto::CreateLedgerInput;

const DEFAULT_LEDGER_NAME: &str = "FireBudget Sample";
const DEFAULT_CURRENCY: &str = "USD";
const DEFAULT_DATE_FORMAT: &str = "MDY";
const DEFAULT_NUMBER_FORMAT: &str = "comma_dot";

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(message) => {
            eprintln!("{message}");
            ExitCode::FAILURE
        }
    }
}

fn run() -> Result<(), String> {
    let Some(args) = parse_args(std::env::args().skip(1))? else {
        println!("{}", usage());
        return Ok(());
    };
    let db_path = get_db_path().map_err(|err| err.to_string())?;
    let mut conn = open_default_connection().map_err(|err| err.to_string())?;

    let ledger = create_sample_ledger(
        &mut conn,
        CreateLedgerInput {
            name: args.name,
            description: Some(
                "Seeded with realistic sample data for development and product screenshots."
                    .to_string(),
            ),
            currency: Some(args.currency),
            date_format: Some(args.date_format),
            number_format: Some(args.number_format),
        },
    )
    .map_err(|err| err.to_string())?;

    println!("Created sample ledger:");
    println!("  id: {}", ledger.id);
    println!("  name: {}", ledger.name);
    println!("  currency: {}", ledger.currency);
    println!("  db: {}", db_path.display());

    Ok(())
}

struct Args {
    name: String,
    currency: String,
    date_format: String,
    number_format: String,
}

fn parse_args(args: impl Iterator<Item = String>) -> Result<Option<Args>, String> {
    let mut name = DEFAULT_LEDGER_NAME.to_string();
    let mut currency = DEFAULT_CURRENCY.to_string();
    let mut date_format = DEFAULT_DATE_FORMAT.to_string();
    let mut number_format = DEFAULT_NUMBER_FORMAT.to_string();

    let mut pending_flag: Option<String> = None;

    for arg in args {
        if let Some(flag) = pending_flag.take() {
            match flag.as_str() {
                "--name" => name = arg,
                "--currency" => currency = arg,
                "--date-format" => date_format = arg,
                "--number-format" => number_format = arg,
                _ => return Err(usage()),
            }
            continue;
        }

        match arg.as_str() {
            "--help" | "-h" => return Ok(None),
            "--name" | "--currency" | "--date-format" | "--number-format" => {
                pending_flag = Some(arg);
            }
            _ => return Err(format!("Unknown argument: {arg}\n\n{}", usage())),
        }
    }

    if let Some(flag) = pending_flag {
        return Err(format!("Missing value for {flag}\n\n{}", usage()));
    }

    Ok(Some(Args {
        name,
        currency,
        date_format,
        number_format,
    }))
}

fn usage() -> String {
    format!(
        "Usage: npm run seed:sample -- [--name <ledger-name>] [--currency <code>] [--date-format <MDY|DMY|YMD>] [--number-format <comma_dot|dot_comma|space_comma>]\n\nDefaults:\n  --name {DEFAULT_LEDGER_NAME}\n  --currency {DEFAULT_CURRENCY}\n  --date-format {DEFAULT_DATE_FORMAT}\n  --number-format {DEFAULT_NUMBER_FORMAT}"
    )
}
