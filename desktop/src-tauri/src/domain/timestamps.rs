use chrono::{Local, NaiveDate, Utc};

pub fn now_iso() -> String {
    Utc::now().format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string()
}

/// Today's calendar date where the user is. Transaction dates are local dates
/// (the UI defaults new rows to the local day), so never derive one from
/// `now_iso()`, which is UTC and can be a day off.
pub fn today_local() -> NaiveDate {
    Local::now().date_naive()
}
