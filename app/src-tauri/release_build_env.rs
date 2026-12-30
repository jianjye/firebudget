// Build-time check for release builds, included by build.rs and by the tests
// in src/app_env.rs. Each argument is the variable's build-time value, `None`
// when it is unset or blank.
fn check_release_build_env(
    environment: Option<&str>,
    service_mode: Option<&str>,
    updates_endpoint: Option<&str>,
) -> Result<(), String> {
    if let Some(environment) = environment {
        if environment != "production" {
            return Err(format!(
                "FIREBUDGET_ENV is `{environment}`. Release builds accept only `production` or unset."
            ));
        }
    }
    if let Some(service_mode) = service_mode {
        if service_mode != "real" {
            return Err(format!(
                "FIREBUDGET_SERVICE_MODE is `{service_mode}`. Test service modes are for debug builds only; unset it."
            ));
        }
    }
    if let Some(endpoint) = updates_endpoint {
        let endpoint = endpoint.trim();
        let rest = endpoint
            .get(..8)
            .filter(|scheme| scheme.eq_ignore_ascii_case("https://"))
            .map(|_| &endpoint[8..]);
        let valid = rest.is_some_and(|rest| {
            !rest.is_empty() && !rest.starts_with('/') && !rest.contains(char::is_whitespace)
        });
        if !valid {
            return Err(format!(
                "FIREBUDGET_UPDATES_ENDPOINT is `{endpoint}`. Release builds need an https:// URL."
            ));
        }
    }
    Ok(())
}
