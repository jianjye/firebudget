// FIREBUDGET_ENV, FIREBUDGET_SERVICE_MODE and FIREBUDGET_UPDATES_ENDPOINT are
// compiled in through `option_env!` (src/app_env.rs). Release builds ignore
// their run-time values, so a release build's behaviour is fixed here, and a
// release build refuses values that would ship a dev or test backend.
include!("release_build_env.rs");

const BUILD_ENV_VARS: [&str; 3] = [
    "FIREBUDGET_ENV",
    "FIREBUDGET_SERVICE_MODE",
    "FIREBUDGET_UPDATES_ENDPOINT",
];

fn main() {
    for name in BUILD_ENV_VARS {
        println!("cargo:rerun-if-env-changed={name}");
    }

    // Same signal as `cfg(debug_assertions)` in the crate, which decides
    // whether run-time values are honoured.
    let release = std::env::var_os("CARGO_CFG_DEBUG_ASSERTIONS").is_none();
    if release {
        let value = |name: &str| {
            std::env::var(name)
                .ok()
                .filter(|value| !value.trim().is_empty())
        };
        if let Err(message) = check_release_build_env(
            value("FIREBUDGET_ENV").as_deref(),
            value("FIREBUDGET_SERVICE_MODE").as_deref(),
            value("FIREBUDGET_UPDATES_ENDPOINT").as_deref(),
        ) {
            panic!("\n\nRefusing to build a FireBudget release: {message}\n\n");
        }
    }

    tauri_build::build()
}
