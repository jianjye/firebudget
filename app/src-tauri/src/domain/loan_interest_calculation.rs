//! Deterministic monthly-opening-balance loan interest calculation.
//!
//! The v1 loan model intentionally does not apply payments within a month to
//! that month's interest base.  The opening balance for the month is used for
//! every rate segment in the month; the resulting closing balance is the input
//! for the following month.

use chrono::{Datelike, Duration, NaiveDate};
use thiserror::Error;

use crate::types::dto::{LoanInterestCalculationBreakdownDto, LoanInterestSegmentDto};

/// One percentage point expressed in the persisted integer rate unit.
///
/// `4.85%` is `4_850_000` micropct.  Since a percentage is itself divided by
/// 100 when used as a decimal, the full formula denominator is
/// `365 * 100_000_000`.
pub const MICROPCT_PER_PERCENT: i128 = 1_000_000;
pub const MICROPCT_PER_DECIMAL: i128 = 100_000_000;
pub const DAYS_PER_YEAR: i128 = 365;
pub const CALCULATION_VERSION: i32 = 1;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LoanInterestRate {
    pub effective_date: NaiveDate,
    pub annual_rate_micropct: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LoanInterestSegment {
    pub period_start: NaiveDate,
    pub period_end: NaiveDate,
    pub days: i64,
    pub annual_rate_micropct: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LoanInterestCalculation {
    pub year: i32,
    pub month: u32,
    pub period_start: NaiveDate,
    pub period_end: NaiveDate,
    pub opening_balance_minor: i64,
    pub debt_magnitude_minor: i64,
    pub days_in_period: i64,
    pub interest_amount_minor: i64,
    pub segments: Vec<LoanInterestSegment>,
}

#[derive(Debug, Error, Clone, PartialEq, Eq)]
pub enum LoanInterestCalculationError {
    #[error("invalid loan interest period: {0}-{1}")]
    InvalidPeriod(i32, u32),
    #[error("invalid annual rate on {effective_date}: {annual_rate_micropct}")]
    InvalidRate {
        effective_date: NaiveDate,
        annual_rate_micropct: i64,
    },
    #[error("duplicate interest rate effective date: {0}")]
    DuplicateEffectiveDate(NaiveDate),
    #[error("interest rate coverage is missing for {period_start} through {period_end}")]
    MissingRateCoverage {
        period_start: NaiveDate,
        period_end: NaiveDate,
    },
    #[error("interest calculation arithmetic overflow")]
    ArithmeticOverflow,
    #[error("interest result does not fit in ledger minor units")]
    ResultOverflow,
    #[error("invalid interest rate date: {0}")]
    InvalidRateDate(String),
}

/// Calculates one calendar month's interest using Actual/365.
///
/// The supplied rates are effective-dated.  A rate effective before the month
/// starts supplies the initial coverage; any changes inside the month split
/// the inclusive period.  The segment numerators are summed before rounding
/// exactly once to minor units, with ties rounded away from zero.
pub fn calculate_monthly_interest(
    year: i32,
    month: u32,
    opening_balance_minor: i64,
    rates: &[LoanInterestRate],
) -> Result<LoanInterestCalculation, LoanInterestCalculationError> {
    let period_start = NaiveDate::from_ymd_opt(year, month, 1)
        .ok_or(LoanInterestCalculationError::InvalidPeriod(year, month))?;
    let period_end = last_day_of_month(period_start);
    let days_in_period = period_end
        .signed_duration_since(period_start)
        .num_days()
        .checked_add(1)
        .ok_or(LoanInterestCalculationError::ArithmeticOverflow)?;
    let debt_magnitude_minor = if opening_balance_minor == i64::MIN {
        return Err(LoanInterestCalculationError::ArithmeticOverflow);
    } else {
        opening_balance_minor.checked_neg().unwrap_or(0).max(0)
    };

    // A non-debt balance has no interest, but still requires no rate history:
    // this makes a positive/zero opening balance safe during setup and
    // preserves the contract that only debt accrues interest.
    if debt_magnitude_minor == 0 {
        return Ok(LoanInterestCalculation {
            year,
            month,
            period_start,
            period_end,
            opening_balance_minor,
            debt_magnitude_minor,
            days_in_period,
            interest_amount_minor: 0,
            segments: Vec::new(),
        });
    }

    let mut ordered_rates = rates.to_vec();
    ordered_rates.sort_by_key(|rate| rate.effective_date);
    for rate in &ordered_rates {
        if rate.annual_rate_micropct < 0 {
            return Err(LoanInterestCalculationError::InvalidRate {
                effective_date: rate.effective_date,
                annual_rate_micropct: rate.annual_rate_micropct,
            });
        }
    }
    for pair in ordered_rates.windows(2) {
        if pair[0].effective_date == pair[1].effective_date {
            return Err(LoanInterestCalculationError::DuplicateEffectiveDate(
                pair[0].effective_date,
            ));
        }
    }

    let initial_rate = ordered_rates
        .iter()
        .rev()
        .find(|rate| rate.effective_date <= period_start)
        .cloned()
        .ok_or(LoanInterestCalculationError::MissingRateCoverage {
            period_start,
            period_end,
        })?;

    let mut segments = Vec::new();
    let mut segment_start = period_start;
    let mut segment_rate = initial_rate.annual_rate_micropct;
    let mut numerator_total = 0_i128;

    for rate in ordered_rates
        .iter()
        .filter(|rate| rate.effective_date > period_start && rate.effective_date <= period_end)
    {
        let segment_end = rate
            .effective_date
            .checked_sub_signed(Duration::days(1))
            .ok_or(LoanInterestCalculationError::ArithmeticOverflow)?;
        if segment_end < segment_start {
            return Err(LoanInterestCalculationError::MissingRateCoverage {
                period_start: segment_start,
                period_end,
            });
        }
        let days = inclusive_days(segment_start, segment_end)?;
        numerator_total = numerator_total
            .checked_add(segment_numerator(debt_magnitude_minor, segment_rate, days)?)
            .ok_or(LoanInterestCalculationError::ArithmeticOverflow)?;
        segments.push(LoanInterestSegment {
            period_start: segment_start,
            period_end: segment_end,
            days,
            annual_rate_micropct: segment_rate,
        });
        segment_start = rate.effective_date;
        segment_rate = rate.annual_rate_micropct;
    }

    if segment_start > period_end {
        return Err(LoanInterestCalculationError::MissingRateCoverage {
            period_start,
            period_end,
        });
    }
    let days = inclusive_days(segment_start, period_end)?;
    numerator_total = numerator_total
        .checked_add(segment_numerator(debt_magnitude_minor, segment_rate, days)?)
        .ok_or(LoanInterestCalculationError::ArithmeticOverflow)?;
    segments.push(LoanInterestSegment {
        period_start: segment_start,
        period_end,
        days,
        annual_rate_micropct: segment_rate,
    });

    let denominator = DAYS_PER_YEAR
        .checked_mul(MICROPCT_PER_DECIMAL)
        .ok_or(LoanInterestCalculationError::ArithmeticOverflow)?;
    let interest_amount_minor = round_half_away_from_zero(numerator_total, denominator)?;

    Ok(LoanInterestCalculation {
        year,
        month,
        period_start,
        period_end,
        opening_balance_minor,
        debt_magnitude_minor,
        days_in_period,
        interest_amount_minor,
        segments,
    })
}

/// Convenience adapter for persisted/string DTO rate dates.
pub fn calculate_monthly_interest_from_dtos(
    year: i32,
    month: u32,
    opening_balance_minor: i64,
    rates: &[crate::types::dto::LoanInterestRateDto],
) -> Result<LoanInterestCalculation, LoanInterestCalculationError> {
    let parsed_rates = rates
        .iter()
        .map(|rate| {
            let effective_date = NaiveDate::parse_from_str(&rate.effective_date, "%Y-%m-%d")
                .map_err(|_| {
                    LoanInterestCalculationError::InvalidRateDate(rate.effective_date.clone())
                })?;
            Ok(LoanInterestRate {
                effective_date,
                annual_rate_micropct: rate.annual_rate_micropct,
            })
        })
        .collect::<Result<Vec<_>, LoanInterestCalculationError>>()?;
    calculate_monthly_interest(year, month, opening_balance_minor, &parsed_rates)
}

impl LoanInterestCalculation {
    pub fn to_dto(&self) -> LoanInterestCalculationBreakdownDto {
        LoanInterestCalculationBreakdownDto {
            year: self.year,
            month: self.month as i32,
            period_start: self.period_start.to_string(),
            period_end: self.period_end.to_string(),
            opening_balance_minor: self.opening_balance_minor,
            debt_magnitude_minor: self.debt_magnitude_minor,
            days_in_period: self.days_in_period,
            interest_amount_minor: self.interest_amount_minor,
            calculation_version: CALCULATION_VERSION,
            segments: self
                .segments
                .iter()
                .map(|segment| LoanInterestSegmentDto {
                    period_start: segment.period_start.to_string(),
                    period_end: segment.period_end.to_string(),
                    days: segment.days,
                    annual_rate_micropct: segment.annual_rate_micropct,
                })
                .collect(),
        }
    }
}

fn segment_numerator(
    debt_magnitude_minor: i64,
    annual_rate_micropct: i64,
    days: i64,
) -> Result<i128, LoanInterestCalculationError> {
    let debt = i128::from(debt_magnitude_minor);
    let rate = i128::from(annual_rate_micropct);
    let days = i128::from(days);
    debt.checked_mul(rate)
        .and_then(|value| value.checked_mul(days))
        .ok_or(LoanInterestCalculationError::ArithmeticOverflow)
}

fn round_half_away_from_zero(
    numerator: i128,
    denominator: i128,
) -> Result<i64, LoanInterestCalculationError> {
    if denominator <= 0 {
        return Err(LoanInterestCalculationError::ArithmeticOverflow);
    }
    let quotient = numerator / denominator;
    let remainder = numerator % denominator;
    let rounded = if remainder
        .abs()
        .checked_mul(2)
        .ok_or(LoanInterestCalculationError::ArithmeticOverflow)?
        >= denominator.abs()
    {
        quotient
            .checked_add(if numerator >= 0 { 1 } else { -1 })
            .ok_or(LoanInterestCalculationError::ArithmeticOverflow)?
    } else {
        quotient
    };
    i64::try_from(rounded).map_err(|_| LoanInterestCalculationError::ResultOverflow)
}

fn inclusive_days(start: NaiveDate, end: NaiveDate) -> Result<i64, LoanInterestCalculationError> {
    end.signed_duration_since(start)
        .num_days()
        .checked_add(1)
        .ok_or(LoanInterestCalculationError::ArithmeticOverflow)
}

fn last_day_of_month(period_start: NaiveDate) -> NaiveDate {
    let (next_year, next_month) = if period_start.month() == 12 {
        (period_start.year() + 1, 1)
    } else {
        (period_start.year(), period_start.month() + 1)
    };
    NaiveDate::from_ymd_opt(next_year, next_month, 1)
        .expect("valid next month for a valid interest period")
        .checked_sub_signed(Duration::days(1))
        .expect("valid previous day for a valid next month")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rate(date: &str, annual_rate_micropct: i64) -> LoanInterestRate {
        LoanInterestRate {
            effective_date: NaiveDate::parse_from_str(date, "%Y-%m-%d").unwrap(),
            annual_rate_micropct,
        }
    }

    #[test]
    fn calculates_actual_365_for_each_month_length() {
        let rates = [rate("2020-01-01", 4_850_000)];
        let opening = -100_000_00;
        assert_eq!(
            calculate_monthly_interest(2026, 2, opening, &rates)
                .unwrap()
                .interest_amount_minor,
            37_205
        );
        assert_eq!(
            calculate_monthly_interest(2024, 2, opening, &rates)
                .unwrap()
                .interest_amount_minor,
            38_534
        );
        assert_eq!(
            calculate_monthly_interest(2026, 4, opening, &rates)
                .unwrap()
                .interest_amount_minor,
            39_863
        );
        assert_eq!(
            calculate_monthly_interest(2026, 1, opening, &rates)
                .unwrap()
                .interest_amount_minor,
            41_192
        );
    }

    #[test]
    fn splits_mid_month_rate_change_and_rounds_only_final_total() {
        // Rounding each segment separately would give 10_547; only the summed
        // total is rounded, which gives 10_548.
        let rates = [rate("2025-03-01", 5_350_000), rate("2025-09-18", 4_850_000)];
        let result = calculate_monthly_interest(2025, 9, -2_500_000, &rates).unwrap();
        assert_eq!(result.interest_amount_minor, 10_548);
        assert_eq!(result.segments.len(), 2);
        assert_eq!(result.segments[0].days, 17);
        assert_eq!(result.segments[1].days, 13);
    }

    #[test]
    fn zero_rate_and_non_debt_opening_are_zero() {
        let zero_rate = [rate("2026-01-01", 0)];
        assert_eq!(
            calculate_monthly_interest(2026, 1, -10_000, &zero_rate)
                .unwrap()
                .interest_amount_minor,
            0
        );
        assert_eq!(
            calculate_monthly_interest(2026, 1, 10_000, &[])
                .unwrap()
                .interest_amount_minor,
            0
        );
        assert_eq!(
            calculate_monthly_interest(2026, 1, 0, &[])
                .unwrap()
                .interest_amount_minor,
            0
        );
    }

    #[test]
    fn missing_rate_coverage_is_an_error_for_debt() {
        let error = calculate_monthly_interest(2026, 1, -10_000, &[rate("2026-01-02", 4_850_000)])
            .unwrap_err();
        assert!(matches!(
            error,
            LoanInterestCalculationError::MissingRateCoverage { .. }
        ));
    }

    #[test]
    fn rates_are_order_independent_and_payment_timing_is_not_an_input() {
        let rates = [rate("2026-01-01", 4_850_000), rate("2026-01-15", 5_350_000)];
        let reversed = [rates[1].clone(), rates[0].clone()];
        let a = calculate_monthly_interest(2026, 1, -10_000_00, &rates).unwrap();
        let b = calculate_monthly_interest(2026, 1, -10_000_00, &reversed).unwrap();
        assert_eq!(a, b);
    }

    #[test]
    fn rounds_a_half_away_from_zero() {
        let denominator = DAYS_PER_YEAR * MICROPCT_PER_DECIMAL;
        assert_eq!(
            round_half_away_from_zero(denominator / 2, denominator).unwrap(),
            1
        );
        assert_eq!(
            round_half_away_from_zero(-(denominator / 2), denominator).unwrap(),
            -1
        );
    }

    #[test]
    fn rejects_negative_rate_and_invalid_period() {
        let negative =
            calculate_monthly_interest(2026, 1, -10_000, &[rate("2026-01-01", -1)]).unwrap_err();
        assert!(matches!(
            negative,
            LoanInterestCalculationError::InvalidRate { .. }
        ));
        assert!(matches!(
            calculate_monthly_interest(2026, 13, -10_000, &[]),
            Err(LoanInterestCalculationError::InvalidPeriod(..))
        ));
    }

    #[test]
    fn detects_arithmetic_overflow() {
        let rates = [rate("2026-01-01", i64::MAX)];
        let error = calculate_monthly_interest(2026, 1, i64::MIN + 1, &rates).unwrap_err();
        assert!(matches!(
            error,
            LoanInterestCalculationError::ArithmeticOverflow
        ));
    }
}
