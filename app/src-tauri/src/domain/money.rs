use rusty_money::iso;

use crate::errors::AppError;

/// All monetary values are stored as i64 currency minor units.
/// Positive = inflow, negative = outflow.
pub type MinorUnits = i64;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CurrencyCatalogEntry {
    pub code: String,
    pub name: String,
    pub symbol: String,
    pub minor_unit: u32,
}

pub const VALID_DATE_FORMATS: &[&str] = &["MDY", "DMY", "YMD"];

pub const VALID_NUMBER_FORMATS: &[&str] = &["comma_dot", "dot_comma", "space_comma"];

const ISO_CURRENCY_CODES: &[&str] = &[
    "AED", "AFN", "ALL", "AMD", "ANG", "AOA", "ARS", "AUD", "AWG", "AZN", "BAM", "BBD", "BDT",
    "BGN", "BHD", "BIF", "BMD", "BND", "BOB", "BRL", "BSD", "BTN", "BWP", "BYN", "BYR", "BZD",
    "CAD", "CDF", "CHF", "CLF", "CLP", "CNY", "COP", "CRC", "CUC", "CUP", "CVE", "CZK", "DJF",
    "DKK", "DOP", "DZD", "EGP", "ERN", "ETB", "EUR", "FJD", "FKP", "GBP", "GEL", "GHS", "GIP",
    "GMD", "GNF", "GTQ", "GYD", "HKD", "HNL", "HRK", "HTG", "HUF", "IDR", "ILS", "INR", "IQD",
    "IRR", "ISK", "JMD", "JOD", "JPY", "KES", "KGS", "KHR", "KMF", "KPW", "KRW", "KWD", "KYD",
    "KZT", "LAK", "LBP", "LKR", "LRD", "LSL", "LYD", "MAD", "MDL", "MGA", "MKD", "MMK", "MNT",
    "MOP", "MRU", "MUR", "MVR", "MWK", "MXN", "MYR", "MZN", "NAD", "NGN", "NIO", "NOK", "NPR",
    "NZD", "OMR", "PAB", "PEN", "PGK", "PHP", "PKR", "PLN", "PYG", "QAR", "ROL", "RON", "RSD",
    "RUB", "RWF", "SAR", "SBD", "SCR", "SDG", "SEK", "SGD", "SHP", "SKK", "SLE", "SLL", "SOS",
    "SRD", "SSP", "STD", "STN", "SVC", "SYP", "SZL", "THB", "TJS", "TMT", "TND", "TOP", "TRY",
    "TTD", "TWD", "TZS", "UAH", "UGX", "USD", "UYU", "UYW", "UZS", "VED", "VES", "VND", "VUV",
    "WST", "XAF", "XAG", "XAU", "XBA", "XBB", "XBC", "XBD", "XCD", "XCG", "XDR", "XOF", "XPD",
    "XPF", "XPT", "XTS", "YER", "ZAR", "ZMK", "ZMW", "ZWG", "ZWL",
];

pub fn normalize_currency_code(raw: &str) -> String {
    raw.trim().to_uppercase()
}

pub fn lookup_currency(code: &str) -> Result<&'static iso::Currency, AppError> {
    let normalized = normalize_currency_code(code);
    iso::find(&normalized)
        .ok_or_else(|| AppError::validation(format!("Invalid currency: {normalized}")))
}

pub fn currency_catalog_entry(code: &str) -> Result<CurrencyCatalogEntry, AppError> {
    let currency = lookup_currency(code)?;
    Ok(CurrencyCatalogEntry {
        code: currency.iso_alpha_code.to_string(),
        name: currency.name.to_string(),
        symbol: currency.symbol.to_string(),
        minor_unit: currency.exponent,
    })
}

pub fn currency_catalog() -> Vec<CurrencyCatalogEntry> {
    let mut entries = ISO_CURRENCY_CODES
        .iter()
        .filter_map(|code| currency_catalog_entry(code).ok())
        .collect::<Vec<_>>();
    entries.sort_by(|left, right| left.name.cmp(&right.name).then(left.code.cmp(&right.code)));
    entries
}

pub fn minor_unit_for(code: &str) -> Result<u32, AppError> {
    Ok(lookup_currency(code)?.exponent)
}

pub fn validate_currency_code(code: &str) -> Result<String, AppError> {
    Ok(lookup_currency(code)?.iso_alpha_code.to_string())
}

pub fn minor_factor(minor_unit: u32) -> Result<i64, AppError> {
    10_i64
        .checked_pow(minor_unit)
        .ok_or_else(|| AppError::Internal(format!("Unsupported currency precision: {minor_unit}")))
}

pub fn parse_major_amount_to_minor(raw: &str, currency_code: &str) -> Result<MinorUnits, AppError> {
    parse_canonical_amount_to_minor(raw, minor_unit_for(currency_code)?)
}

pub fn parse_canonical_amount_to_minor(raw: &str, minor_unit: u32) -> Result<MinorUnits, AppError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(AppError::validation("Amount is required"));
    }

    let (negative, unsigned) = if let Some(rest) = trimmed.strip_prefix('-') {
        (true, rest)
    } else if let Some(rest) = trimmed.strip_prefix('+') {
        (false, rest)
    } else {
        (false, trimmed)
    };

    let mut parts = unsigned.split('.');
    let whole_part = parts
        .next()
        .ok_or_else(|| AppError::validation("Amount must be a valid number"))?;
    let fractional_part = parts.next().unwrap_or("");

    if parts.next().is_some() {
        return Err(AppError::validation("Amount must be a valid number"));
    }

    if whole_part.is_empty() && fractional_part.is_empty() {
        return Err(AppError::validation("Amount must be a valid number"));
    }

    if !whole_part.chars().all(|ch| ch.is_ascii_digit())
        || !fractional_part.chars().all(|ch| ch.is_ascii_digit())
    {
        return Err(AppError::validation("Amount must be a valid number"));
    }

    if fractional_part.len() > minor_unit as usize {
        return Err(AppError::validation(format!(
            "Amount supports at most {minor_unit} decimal places"
        )));
    }

    let whole_value = if whole_part.is_empty() {
        0
    } else {
        whole_part
            .parse::<i64>()
            .map_err(|_| AppError::validation("Amount is too large"))?
    };

    let factor = minor_factor(minor_unit)?;
    let scaled_whole = whole_value
        .checked_mul(factor)
        .ok_or_else(|| AppError::validation("Amount is too large"))?;

    let fractional_value = if minor_unit == 0 {
        if !fractional_part.is_empty() {
            return Err(AppError::validation(
                "Amount supports at most 0 decimal places",
            ));
        }
        0
    } else if fractional_part.is_empty() {
        0
    } else {
        let padded = format!("{fractional_part:0<width$}", width = minor_unit as usize);
        padded
            .parse::<i64>()
            .map_err(|_| AppError::validation("Amount is too large"))?
    };

    let unsigned_total = scaled_whole
        .checked_add(fractional_value)
        .ok_or_else(|| AppError::validation("Amount is too large"))?;

    if negative {
        unsigned_total
            .checked_neg()
            .ok_or_else(|| AppError::validation("Amount is too large"))
    } else {
        Ok(unsigned_total)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_real_currency_codes() {
        assert_eq!(validate_currency_code("usd").unwrap(), "USD");
        assert!(validate_currency_code("nope").is_err());
    }

    #[test]
    fn exposes_currency_minor_units() {
        assert_eq!(minor_unit_for("USD").unwrap(), 2);
        assert_eq!(minor_unit_for("JPY").unwrap(), 0);
        assert_eq!(minor_unit_for("KWD").unwrap(), 3);
    }

    #[test]
    fn parses_canonical_amounts_by_currency_precision() {
        assert_eq!(parse_major_amount_to_minor("12.34", "USD").unwrap(), 1_234);
        assert_eq!(parse_major_amount_to_minor("500", "JPY").unwrap(), 500);
        assert_eq!(parse_major_amount_to_minor("1.234", "KWD").unwrap(), 1_234);
    }

    #[test]
    fn rejects_too_many_decimals_for_currency_precision() {
        assert!(parse_major_amount_to_minor("1.234", "USD").is_err());
        assert!(parse_major_amount_to_minor("1.5", "JPY").is_err());
        assert!(parse_major_amount_to_minor("1.2345", "KWD").is_err());
    }
}
