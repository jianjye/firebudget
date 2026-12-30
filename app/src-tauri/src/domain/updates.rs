use std::cmp::Ordering;
use std::io::Read;
use std::time::Duration;

use serde::Deserialize;

use crate::app_env;
use crate::types::dto::{AppUpdateMetadataDto, AppUpdateStatusDto};

/// The only host and path prefix whose links the update notice may open.
/// The response is unsigned, so anything else is dropped and the UI falls back
/// to the GitHub Releases page.
const TRUSTED_LINK_HOST: &str = "github.com";
const TRUSTED_LINK_PATH_PREFIX: &str = "/jianjye/firebudget/releases/";
const MAX_METADATA_BYTES: usize = 256 * 1024;
const USER_AGENT: &str = "FireBudget";

#[derive(Debug, Deserialize)]
struct GitHubReleaseDto {
    tag_name: String,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    body: Option<String>,
    #[serde(default)]
    published_at: Option<String>,
    #[serde(default)]
    html_url: Option<String>,
    #[serde(default)]
    draft: bool,
    #[serde(default)]
    prerelease: bool,
}

pub fn check_for_updates() -> AppUpdateStatusDto {
    let current_version = app_version();
    match fetch_metadata(&app_env::update_metadata_endpoint()) {
        Ok(metadata) => status_from_metadata(&current_version, metadata),
        Err(message) => error_status(current_version, message),
    }
}

fn fetch_metadata(endpoint: &str) -> Result<AppUpdateMetadataDto, String> {
    let response = reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(8))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|e| format!("Failed to create update client: {e}"))?
        .get(endpoint)
        .header(reqwest::header::USER_AGENT, USER_AGENT)
        .header(reqwest::header::ACCEPT, "application/vnd.github+json")
        .header("X-GitHub-Api-Version", "2022-11-28")
        .send()
        .map_err(|e| format!("Failed to check for updates: {e}"))?
        .error_for_status()
        .map_err(|e| format!("Update metadata returned an error: {e}"))?;

    parse_github_release_reader(response)
}

fn parse_github_release_reader<R: Read>(reader: R) -> Result<AppUpdateMetadataDto, String> {
    let mut buf = Vec::new();
    reader
        .take((MAX_METADATA_BYTES + 1) as u64)
        .read_to_end(&mut buf)
        .map_err(|e| format!("Failed to read update metadata: {e}"))?;
    if buf.len() > MAX_METADATA_BYTES {
        return Err("Update metadata response exceeded size limit".to_string());
    }
    let release: GitHubReleaseDto =
        serde_json::from_slice(&buf).map_err(|e| format!("Invalid update metadata: {e}"))?;
    metadata_from_github_release(release)
}

fn metadata_from_github_release(release: GitHubReleaseDto) -> Result<AppUpdateMetadataDto, String> {
    if release.draft || release.prerelease {
        return Err("Latest release is not a stable release".to_string());
    }
    let trimmed_tag = release.tag_name.trim();
    let latest_version = trimmed_tag
        .strip_prefix('v')
        .unwrap_or(trimmed_tag)
        .to_string();
    parse_strict_semver(&latest_version)?;

    let title = non_empty_optional(release.name)
        .unwrap_or_else(|| format!("FireBudget {latest_version}"));
    let summary = non_empty_optional(release.body).unwrap_or_else(|| title.clone());
    let released_at = non_empty_optional(release.published_at).unwrap_or_default();

    Ok(AppUpdateMetadataDto {
        latest_version,
        released_at,
        severity: "optional".to_string(),
        title,
        summary,
        changelog_url: release.html_url.clone(),
        download_url: release.html_url,
    })
}

fn status_from_metadata(
    current_version: &str,
    metadata: AppUpdateMetadataDto,
) -> AppUpdateStatusDto {
    if let Err(message) = validate_metadata(&metadata) {
        return error_status(current_version.to_string(), message);
    }

    match compare_versions(&metadata.latest_version, current_version) {
        Ok(Ordering::Greater) => update_available_status(current_version.to_string(), metadata),
        Ok(_) => up_to_date_status(current_version.to_string(), metadata.latest_version),
        Err(message) => error_status(current_version.to_string(), message),
    }
}

fn validate_metadata(metadata: &AppUpdateMetadataDto) -> Result<(), String> {
    let required = [
        ("latest_version", metadata.latest_version.as_str()),
        ("severity", metadata.severity.as_str()),
        ("title", metadata.title.as_str()),
        ("summary", metadata.summary.as_str()),
    ];

    for (field, value) in required {
        if value.trim().is_empty() {
            return Err(format!("Update metadata is missing {field}"));
        }
    }

    match metadata.severity.as_str() {
        "optional" | "recommended" => Ok(()),
        _ => Err("Update metadata has invalid severity".to_string()),
    }
}

fn compare_versions(latest_version: &str, current_version: &str) -> Result<Ordering, String> {
    let latest = parse_strict_semver(latest_version)?;
    let current = parse_strict_semver(current_version)?;
    Ok(latest.cmp(&current))
}

fn parse_strict_semver(version: &str) -> Result<(u64, u64, u64), String> {
    let parts: Vec<&str> = version.split('.').collect();
    if parts.len() != 3 {
        return Err(format!("Invalid SemVer version: {version}"));
    }

    let mut values = [0_u64; 3];
    for (index, part) in parts.iter().enumerate() {
        if part.is_empty() || !part.chars().all(|c| c.is_ascii_digit()) {
            return Err(format!("Invalid SemVer version: {version}"));
        }
        values[index] = part
            .parse::<u64>()
            .map_err(|_| format!("Invalid SemVer version: {version}"))?;
    }

    Ok((values[0], values[1], values[2]))
}

fn update_available_status(
    current_version: String,
    metadata: AppUpdateMetadataDto,
) -> AppUpdateStatusDto {
    AppUpdateStatusDto {
        status: "update_available".to_string(),
        current_version,
        latest_version: Some(metadata.latest_version),
        released_at: Some(metadata.released_at),
        severity: Some(metadata.severity),
        title: Some(metadata.title),
        summary: Some(metadata.summary),
        changelog_url: trusted_link(metadata.changelog_url),
        download_url: trusted_link(metadata.download_url),
        message: None,
    }
}

fn up_to_date_status(current_version: String, latest_version: String) -> AppUpdateStatusDto {
    AppUpdateStatusDto {
        status: "up_to_date".to_string(),
        current_version,
        latest_version: Some(latest_version),
        released_at: None,
        severity: None,
        title: None,
        summary: None,
        changelog_url: None,
        download_url: None,
        message: None,
    }
}

fn error_status(current_version: String, message: String) -> AppUpdateStatusDto {
    AppUpdateStatusDto {
        status: "error".to_string(),
        current_version,
        latest_version: None,
        released_at: None,
        severity: None,
        title: None,
        summary: None,
        changelog_url: None,
        download_url: None,
        message: Some(message),
    }
}

fn app_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

fn non_empty_optional(value: Option<String>) -> Option<String> {
    value.and_then(|value| {
        let trimmed = value.trim().to_string();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed)
        }
    })
}

fn trusted_link(value: Option<String>) -> Option<String> {
    let url = reqwest::Url::parse(&non_empty_optional(value)?).ok()?;
    let trusted = url.scheme() == "https"
        && url.host_str() == Some(TRUSTED_LINK_HOST)
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && url.path().starts_with(TRUSTED_LINK_PATH_PREFIX);
    // Return the normalized form so the opener sees exactly what was checked.
    trusted.then(|| url.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn metadata(latest_version: &str) -> AppUpdateMetadataDto {
        AppUpdateMetadataDto {
            latest_version: latest_version.to_string(),
            released_at: "2026-12-29T00:00:00Z".to_string(),
            severity: "optional".to_string(),
            title: "FireBudget update".to_string(),
            summary: "A focused update for the desktop app.".to_string(),
            changelog_url: Some(
                "https://github.com/jianjye/firebudget/releases/tag/v1.0.1".to_string(),
            ),
            download_url: Some(
                "https://github.com/jianjye/firebudget/releases/tag/v1.0.1".to_string(),
            ),
        }
    }

    #[test]
    fn compare_versions_detects_equal_versions() {
        assert_eq!(compare_versions("0.1.0", "0.1.0").unwrap(), Ordering::Equal);
    }

    #[test]
    fn compare_versions_detects_patch_update() {
        assert_eq!(
            compare_versions("0.1.1", "0.1.0").unwrap(),
            Ordering::Greater
        );
    }

    #[test]
    fn compare_versions_detects_minor_update() {
        assert_eq!(
            compare_versions("0.2.0", "0.1.9").unwrap(),
            Ordering::Greater
        );
    }

    #[test]
    fn compare_versions_detects_current_newer_than_metadata() {
        assert_eq!(compare_versions("0.1.0", "0.2.0").unwrap(), Ordering::Less);
    }

    #[test]
    fn compare_versions_rejects_invalid_versions() {
        assert!(compare_versions("v0.2.0", "0.1.0").is_err());
        assert!(compare_versions("0.2", "0.1.0").is_err());
        assert!(compare_versions("0.2.x", "0.1.0").is_err());
    }

    #[test]
    fn status_from_metadata_returns_update_available_for_newer_version() {
        let status = status_from_metadata("1.0.0", metadata("1.0.1"));
        assert_eq!(status.status, "update_available");
        assert_eq!(status.latest_version.as_deref(), Some("1.0.1"));
        assert_eq!(
            status.download_url.as_deref(),
            Some("https://github.com/jianjye/firebudget/releases/tag/v1.0.1")
        );
    }

    #[test]
    fn status_from_metadata_returns_up_to_date_for_same_version() {
        let status = status_from_metadata("0.1.0", metadata("0.1.0"));
        assert_eq!(status.status, "up_to_date");
        assert_eq!(status.current_version, "0.1.0");
        assert_eq!(status.latest_version.as_deref(), Some("0.1.0"));
    }

    #[test]
    fn status_from_metadata_returns_error_for_missing_required_field() {
        let mut metadata = metadata("0.2.0");
        metadata.summary = String::new();
        let status = status_from_metadata("0.1.0", metadata);
        assert_eq!(status.status, "error");
        assert!(status.message.as_deref().unwrap().contains("summary"));
    }

    #[test]
    fn status_from_metadata_allows_missing_action_urls() {
        let mut metadata = metadata("0.2.0");
        metadata.changelog_url = None;
        metadata.download_url = None;
        let status = status_from_metadata("0.1.0", metadata);
        assert_eq!(status.status, "update_available");
        assert_eq!(status.changelog_url, None);
        assert_eq!(status.download_url, None);
    }

    #[test]
    fn trusted_link_keeps_github_release_https_links() {
        for url in [
            "https://github.com/jianjye/firebudget/releases/tag/v1.0.1",
            "https://github.com/jianjye/firebudget/releases/latest",
        ] {
            assert_eq!(trusted_link(Some(url.to_string())).as_deref(), Some(url));
        }
    }

    #[test]
    fn trusted_link_drops_other_schemes_hosts_paths_and_userinfo() {
        for url in [
            "http://github.com/jianjye/firebudget/releases/latest",
            "https://evil.example/FireBudget.dmg",
            "https://github.com.evil.com/jianjye/firebudget/releases/latest",
            "https://evilgithub.com/jianjye/firebudget/releases/latest",
            "https://www.github.com/jianjye/firebudget/releases/latest",
            "https://github.com/other/repo/releases/tag/v1.0.0",
            "https://github.com/jianjye/firebudget/issues/1",
            "https://github.com/jianjye/firebudget/releases/../../other/repo/releases/tag/v1.0.0",
            "https://github.com@evil.com/jianjye/firebudget/releases/latest",
            "https://user@github.com/jianjye/firebudget/releases/latest",
            "https://github.com:8443/jianjye/firebudget/releases/latest",
            "file:///Applications/FireBudget.app",
            "javascript:alert(1)",
            "/jianjye/firebudget/releases/latest",
            "not a url",
        ] {
            assert_eq!(trusted_link(Some(url.to_string())), None, "{url}");
        }
    }

    #[test]
    fn status_from_metadata_drops_untrusted_action_urls() {
        let mut metadata = metadata("1.0.1");
        metadata.changelog_url = Some("https://evil.example/changelog".to_string());
        metadata.download_url =
            Some("https://github.com@evil.com/jianjye/firebudget/releases/latest".to_string());
        let status = status_from_metadata("1.0.0", metadata);
        assert_eq!(status.status, "update_available");
        assert_eq!(status.changelog_url, None);
        assert_eq!(status.download_url, None);
    }

    #[test]
    fn parse_github_release_reader_parses_v_prefixed_and_bare_tags() {
        let body = br#"{
            "tag_name": "v1.0.1",
            "name": "FireBudget 1.0.1",
            "body": "Bug fixes.",
            "published_at": "2026-12-30T00:00:00Z",
            "html_url": "https://github.com/jianjye/firebudget/releases/tag/v1.0.1",
            "draft": false,
            "prerelease": false
        }"#;
        let parsed = parse_github_release_reader(body.as_slice()).unwrap();
        assert_eq!(parsed.latest_version, "1.0.1");
        assert_eq!(parsed.title, "FireBudget 1.0.1");
        assert_eq!(parsed.summary, "Bug fixes.");
        assert_eq!(
            parsed.download_url.as_deref(),
            Some("https://github.com/jianjye/firebudget/releases/tag/v1.0.1")
        );

        let bare = br#"{"tag_name": "1.2.0"}"#;
        let parsed_bare = parse_github_release_reader(bare.as_slice()).unwrap();
        assert_eq!(parsed_bare.latest_version, "1.2.0");
        assert_eq!(parsed_bare.title, "FireBudget 1.2.0");
    }

    #[test]
    fn parse_github_release_reader_rejects_draft_prerelease_and_bad_tag() {
        for payload in [
            r#"{"tag_name": "v1.0.1", "draft": true}"#,
            r#"{"tag_name": "v1.0.1", "prerelease": true}"#,
            r#"{"tag_name": "v1.0.1-beta.1"}"#,
            r#"{"tag_name": "release-1"}"#,
        ] {
            assert!(
                parse_github_release_reader(payload.as_bytes()).is_err(),
                "{payload}"
            );
        }
    }

    #[test]
    fn parse_github_release_reader_rejects_oversized_payload() {
        let oversized = vec![b' '; MAX_METADATA_BYTES + 1];
        let err = parse_github_release_reader(oversized.as_slice()).unwrap_err();
        assert!(err.contains("size limit"), "{err}");
    }
}
