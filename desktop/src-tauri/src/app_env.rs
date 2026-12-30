pub const ENV_DEV: &str = "dev";
pub const ENV_PRODUCTION: &str = "production";
pub const SERVICE_MODE_CODEX_TEST: &str = "codex-test";
const PROD_UPDATES_ENDPOINT: &str =
    "https://api.github.com/repos/jianjye/firebudget/releases/latest";
const DEV_UPDATES_ENDPOINT: &str = PROD_UPDATES_ENDPOINT;

/// Release builds are always production, never Codex Test, and ignore the
/// run-time values of the FIREBUDGET_* variables: what they do is fixed when
/// they are built, and build.rs refuses dev or test values for them. Debug
/// builds read the run-time value first, then the build-time one.
const RELEASE_BUILD: bool = !cfg!(debug_assertions);

pub fn current_environment() -> &'static str {
    environment_for(
        RELEASE_BUILD,
        std::env::var("FIREBUDGET_ENV").ok().as_deref(),
        option_env!("FIREBUDGET_ENV"),
    )
}

fn environment_for(release: bool, runtime: Option<&str>, build_time: Option<&str>) -> &'static str {
    if release {
        return ENV_PRODUCTION;
    }
    let known = |value: Option<&str>| match value {
        Some(ENV_DEV) => Some(ENV_DEV),
        Some(ENV_PRODUCTION) => Some(ENV_PRODUCTION),
        _ => None,
    };
    known(runtime).or(known(build_time)).unwrap_or(ENV_DEV)
}

pub fn is_codex_test_mode() -> bool {
    codex_test_mode_for(
        RELEASE_BUILD,
        std::env::var("FIREBUDGET_SERVICE_MODE").ok().as_deref(),
        option_env!("FIREBUDGET_SERVICE_MODE"),
    )
}

fn codex_test_mode_for(release: bool, runtime: Option<&str>, build_time: Option<&str>) -> bool {
    !release
        && (runtime == Some(SERVICE_MODE_CODEX_TEST) || build_time == Some(SERVICE_MODE_CODEX_TEST))
}

/// Codex Test runs may point the data directory somewhere disposable (the e2e
/// suite uses a fresh temp dir per run). Ignored outside Codex Test so a stray
/// variable can never move real data.
pub fn test_data_dir_override() -> Option<std::path::PathBuf> {
    test_data_dir_override_for(
        is_codex_test_mode(),
        std::env::var("FIREBUDGET_TEST_DATA_DIR").ok().as_deref(),
    )
}

fn test_data_dir_override_for(codex_test: bool, value: Option<&str>) -> Option<std::path::PathBuf> {
    if !codex_test {
        return None;
    }
    value
        .map(str::trim)
        .filter(|path| !path.is_empty())
        .map(std::path::PathBuf::from)
}

pub fn service_mode() -> &'static str {
    service_mode_for(is_codex_test_mode())
}

pub fn data_dir_name() -> &'static str {
    data_dir_name_for(current_environment(), is_codex_test_mode())
}

pub fn app_identifier() -> &'static str {
    app_identifier_for(current_environment(), is_codex_test_mode())
}

fn service_mode_for(codex_test: bool) -> &'static str {
    if codex_test {
        SERVICE_MODE_CODEX_TEST
    } else {
        "real"
    }
}

fn data_dir_name_for(environment: &str, codex_test: bool) -> &'static str {
    if codex_test {
        return "FireBudget Codex Test";
    }

    match environment {
        ENV_DEV => "FireBudget Dev",
        _ => "FireBudget",
    }
}

fn app_identifier_for(environment: &str, codex_test: bool) -> &'static str {
    if codex_test {
        return "org.firebudget.app.codex-test";
    }

    match environment {
        ENV_DEV => "org.firebudget.app.dev",
        _ => "org.firebudget.app",
    }
}

pub fn update_metadata_endpoint() -> String {
    update_metadata_endpoint_for(
        current_environment(),
        RELEASE_BUILD,
        std::env::var("FIREBUDGET_UPDATES_ENDPOINT").ok().as_deref(),
        option_env!("FIREBUDGET_UPDATES_ENDPOINT"),
    )
}

/// Debug builds take the run-time override, then the build-time one. Release
/// builds take only the build-time override, and only an https:// one
/// (build.rs already refuses anything else).
fn update_metadata_endpoint_for(
    environment: &str,
    release: bool,
    runtime: Option<&str>,
    build_time: Option<&str>,
) -> String {
    let override_endpoint = if release {
        build_time.filter(|endpoint| {
            endpoint
                .trim()
                .get(..8)
                .is_some_and(|scheme| scheme.eq_ignore_ascii_case("https://"))
        })
    } else {
        runtime.or(build_time)
    };
    if let Some(endpoint) = override_endpoint {
        let trimmed = endpoint.trim();
        if !trimmed.is_empty() {
            return trimmed.trim_end_matches('/').to_string();
        }
    }

    match environment {
        ENV_DEV => DEV_UPDATES_ENDPOINT,
        _ => PROD_UPDATES_ENDPOINT,
    }
    .to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    const DEBUG: bool = false;
    const RELEASE: bool = true;
    const DEFAULT_ENDPOINT: &str =
        "https://api.github.com/repos/jianjye/firebudget/releases/latest";

    #[test]
    fn update_metadata_endpoint_uses_dev_default() {
        assert_eq!(
            update_metadata_endpoint_for(ENV_DEV, DEBUG, None, None),
            DEFAULT_ENDPOINT
        );
    }

    #[test]
    fn update_metadata_endpoint_uses_production_default() {
        for release in [DEBUG, RELEASE] {
            assert_eq!(
                update_metadata_endpoint_for(ENV_PRODUCTION, release, None, None),
                DEFAULT_ENDPOINT
            );
        }
    }

    #[test]
    fn update_metadata_endpoint_uses_non_empty_override() {
        assert_eq!(
            update_metadata_endpoint_for(
                ENV_PRODUCTION,
                DEBUG,
                Some("https://updates.example.com/latest.json/"),
                None
            ),
            "https://updates.example.com/latest.json"
        );
    }

    #[test]
    fn debug_update_endpoint_prefers_run_time_then_build_time_value() {
        assert_eq!(
            update_metadata_endpoint_for(
                ENV_DEV,
                DEBUG,
                Some("http://run.test/x.json"),
                Some("https://build.test/x.json")
            ),
            "http://run.test/x.json"
        );
        assert_eq!(
            update_metadata_endpoint_for(ENV_DEV, DEBUG, None, Some("http://build.test/x.json")),
            "http://build.test/x.json"
        );
        // An empty run-time value still hides the build-time one, as before.
        assert_eq!(
            update_metadata_endpoint_for(
                ENV_DEV,
                DEBUG,
                Some(" "),
                Some("https://build.test/x.json")
            ),
            DEFAULT_ENDPOINT
        );
    }

    #[test]
    fn release_update_endpoint_ignores_run_time_value_and_needs_https() {
        assert_eq!(
            update_metadata_endpoint_for(
                ENV_PRODUCTION,
                RELEASE,
                Some("https://run.test/x.json"),
                None
            ),
            DEFAULT_ENDPOINT
        );
        assert_eq!(
            update_metadata_endpoint_for(
                ENV_PRODUCTION,
                RELEASE,
                Some("https://run.test/x.json"),
                Some("https://build.test/x.json/")
            ),
            "https://build.test/x.json"
        );
        assert_eq!(
            update_metadata_endpoint_for(
                ENV_PRODUCTION,
                RELEASE,
                None,
                Some("http://build.test/x.json")
            ),
            DEFAULT_ENDPOINT
        );
    }

    #[test]
    fn debug_environment_prefers_known_run_time_then_build_time_value() {
        assert_eq!(environment_for(DEBUG, None, None), ENV_DEV);
        assert_eq!(
            environment_for(DEBUG, Some(ENV_PRODUCTION), Some(ENV_DEV)),
            ENV_PRODUCTION
        );
        assert_eq!(
            environment_for(DEBUG, Some(ENV_DEV), Some(ENV_PRODUCTION)),
            ENV_DEV
        );
        assert_eq!(
            environment_for(DEBUG, Some("staging"), Some(ENV_PRODUCTION)),
            ENV_PRODUCTION
        );
        assert_eq!(
            environment_for(DEBUG, None, Some(ENV_PRODUCTION)),
            ENV_PRODUCTION
        );
    }

    #[test]
    fn release_environment_is_always_production() {
        for runtime in [None, Some(ENV_DEV), Some(ENV_PRODUCTION)] {
            for build_time in [None, Some(ENV_DEV), Some(ENV_PRODUCTION)] {
                assert_eq!(
                    environment_for(RELEASE, runtime, build_time),
                    ENV_PRODUCTION
                );
            }
        }
    }

    #[test]
    fn codex_test_mode_comes_from_either_value_in_debug_only() {
        let codex = Some(SERVICE_MODE_CODEX_TEST);
        assert!(!codex_test_mode_for(DEBUG, None, None));
        assert!(!codex_test_mode_for(DEBUG, Some("real"), None));
        assert!(codex_test_mode_for(DEBUG, codex, None));
        assert!(codex_test_mode_for(DEBUG, None, codex));
        assert!(codex_test_mode_for(DEBUG, Some("real"), codex));
        for (runtime, build_time) in [(codex, None), (None, codex), (codex, codex)] {
            assert!(!codex_test_mode_for(RELEASE, runtime, build_time));
        }
    }

    #[test]
    fn test_data_dir_override_only_applies_in_codex_test_mode() {
        assert_eq!(test_data_dir_override_for(false, Some("/tmp/fb-e2e")), None);
        assert_eq!(test_data_dir_override_for(true, Some("  ")), None);
        assert_eq!(test_data_dir_override_for(true, None), None);
        assert_eq!(
            test_data_dir_override_for(true, Some("/tmp/fb-e2e")),
            Some(std::path::PathBuf::from("/tmp/fb-e2e"))
        );
    }

    // Uses the pure `*_for` helpers rather than mutating process env, which
    // would race with parallel tests that read FIREBUDGET_SERVICE_MODE.
    #[test]
    fn codex_test_mode_uses_isolated_identity() {
        for environment in [ENV_DEV, ENV_PRODUCTION] {
            assert_eq!(service_mode_for(true), SERVICE_MODE_CODEX_TEST);
            assert_eq!(
                data_dir_name_for(environment, true),
                "FireBudget Codex Test"
            );
            assert_eq!(
                app_identifier_for(environment, true),
                "org.firebudget.app.codex-test"
            );
        }
    }

    #[test]
    fn real_mode_identity_depends_on_environment() {
        assert_eq!(service_mode_for(false), "real");
        assert_eq!(data_dir_name_for(ENV_DEV, false), "FireBudget Dev");
        assert_eq!(data_dir_name_for(ENV_PRODUCTION, false), "FireBudget");
        assert_eq!(app_identifier_for(ENV_DEV, false), "org.firebudget.app.dev");
        assert_eq!(
            app_identifier_for(ENV_PRODUCTION, false),
            "org.firebudget.app"
        );
    }

    // The check build.rs runs for release builds.
    mod release_build_env {
        include!("../release_build_env.rs");

        #[test]
        fn accepts_production_settings() {
            assert_eq!(check_release_build_env(None, None, None), Ok(()));
            assert_eq!(
                check_release_build_env(
                    Some("production"),
                    Some("real"),
                    Some("https://updates.example.com/stable.json")
                ),
                Ok(())
            );
            assert_eq!(
                check_release_build_env(None, None, Some(" HTTPS://updates.example.com ")),
                Ok(())
            );
        }

        #[test]
        fn refuses_dev_and_test_settings() {
            for environment in ["dev", "staging", "Production"] {
                let error = check_release_build_env(Some(environment), None, None).unwrap_err();
                assert!(error.contains("FIREBUDGET_ENV"), "{error}");
            }
            for mode in ["codex-test", "test"] {
                let error = check_release_build_env(None, Some(mode), None).unwrap_err();
                assert!(error.contains("FIREBUDGET_SERVICE_MODE"), "{error}");
            }
        }

        #[test]
        fn refuses_non_https_update_endpoints() {
            for endpoint in [
                "http://example.com/x.json",
                "file:///tmp/x.json",
                "https://",
                "https:///x.json",
                "https://example.com/a b",
                "example.com/x.json",
            ] {
                let error = check_release_build_env(None, None, Some(endpoint)).unwrap_err();
                assert!(error.contains("https://"), "{endpoint}: {error}");
            }
        }
    }
}
