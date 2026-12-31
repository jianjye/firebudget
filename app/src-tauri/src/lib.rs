pub mod app_env;
pub mod commands;
pub mod db;
pub mod domain;
pub mod errors;
pub mod events;
pub mod mcp;
pub mod state;
pub mod types;

use std::sync::Mutex;

use tauri::Manager;

use state::AppState;

// The e2e WebDriver server exposes full app automation over HTTP; it must
// never ship. Release builds (production `tauri build`) refuse to compile it.
#[cfg(all(feature = "e2e-webdriver", not(debug_assertions)))]
compile_error!("The `e2e-webdriver` feature is test-only and cannot be enabled in release builds.");

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Refuse to run the e2e WebDriver build anywhere but the isolated test mode
    // identity, before anything touches a data directory.
    #[cfg(feature = "e2e-webdriver")]
    assert!(
        app_env::is_test_mode(),
        "This build embeds the e2e WebDriver server and only runs with FIREBUDGET_SERVICE_MODE=test."
    );

    let conn = db::connection::open_default_connection().expect("Failed to open database");
    let mcp_server = mcp::McpServer::new(
        domain::native_services::mcp_token_store(),
        mcp::McpServer::default_config_path().expect("data dir"),
    );

    let builder = tauri::Builder::default();

    // Test-only WebDriver server for `npm run test:e2e`.
    #[cfg(feature = "e2e-webdriver")]
    let builder = builder.plugin(tauri_plugin_wdio_webdriver::init());

    let context = tauri::generate_context!();
    #[cfg(feature = "e2e-webdriver")]
    let context = e2e_background_window(context);

    builder
        .setup(|app| {
            #[cfg(all(feature = "e2e-webdriver", target_os = "macos"))]
            for window in app.webview_windows().values() {
                e2e_keep_page_active(window);
            }
            // e2e runs stay out of the Dock and never take focus from the user.
            #[cfg(all(feature = "e2e-webdriver", target_os = "macos"))]
            if !e2e_show_window() {
                app.set_activation_policy(tauri::ActivationPolicy::Accessory);
                for window in app.webview_windows().values() {
                    e2e_make_window_invisible(window);
                }
            }
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                let server = handle.state::<mcp::McpServer>();
                server.autostart(handle.clone()).await;
            });
            Ok(())
        })
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(AppState {
            db: Mutex::new(conn),
        })
        .manage(mcp_server)
        .manage(domain::native_services::file_picker_service())
        .invoke_handler(tauri::generate_handler![
            // App
            commands::app::app_get_info,
            commands::app::app_get_license,
            commands::app::app_check_for_updates,
            commands::app::app_next_picked_file,
            commands::app::app_get_storage_paths,
            commands::app::app_reset_local_data,
            commands::app::app_backup_now,
            commands::app::app_restore_from_backup,
            commands::app::app_list_backups,
            commands::app::app_delete_backup,
            commands::app::app_export_data,
            commands::app::app_export_transactions_csv,
            // Ledgers
            commands::ledgers::currency_list,
            commands::ledgers::ledger_list,
            commands::ledgers::ledger_stats_list,
            commands::ledgers::ledger_create,
            commands::ledgers::ledger_create_sample,
            commands::ledgers::ledger_get,
            commands::ledgers::ledger_update_preferences,
            commands::ledgers::ledger_delete,
            // Accounts
            commands::accounts::account_list,
            commands::accounts::account_get,
            commands::accounts::account_create,
            commands::accounts::account_update,
            commands::accounts::account_close,
            commands::accounts::account_reopen,
            commands::accounts::account_balance_details,
            commands::accounts::account_deletion_info,
            commands::accounts::account_delete,
            // Automated loan interest
            commands::loan_interest::loan_interest_get,
            commands::loan_interest::loan_interest_get_settings,
            commands::loan_interest::loan_interest_list_settings,
            commands::loan_interest::loan_interest_configure,
            commands::loan_interest::loan_interest_configuration_preview,
            commands::loan_interest::loan_interest_update_settings,
            commands::loan_interest::loan_interest_add_rate,
            commands::loan_interest::loan_interest_list_rates,
            commands::loan_interest::loan_interest_project,
            commands::loan_interest::loan_interest_get_projection,
            commands::loan_interest::loan_interest_get_posting,
            commands::loan_interest::loan_interest_list_postings,
            commands::loan_interest::loan_interest_recalculation_preview,
            commands::loan_interest::loan_interest_recalculate_apply,
            commands::loan_interest::loan_interest_add_rate_preview,
            commands::loan_interest::loan_interest_refresh,
            commands::loan_interest::loan_interest_materialize_due,
            commands::loan_interest::loan_interest_match_statement,
            commands::loan_interest::loan_interest_delete_settings,
            // Category Groups
            commands::categories::category_group_list,
            commands::categories::category_group_create,
            commands::categories::category_group_update,
            commands::categories::category_group_delete,
            commands::categories::category_group_reorder_categories,
            commands::categories::category_group_batch_update_sort_orders,
            commands::categories::category_group_deletion_info,
            // Categories
            commands::categories::category_list,
            commands::categories::category_create,
            commands::categories::category_update,
            commands::categories::category_delete,
            commands::categories::category_set_hidden,
            commands::categories::category_visibility_bulk,
            commands::categories::category_deletion_info,
            // Transactions
            commands::transactions::transaction_list,
            commands::transactions::transaction_payee_suggestions,
            commands::transactions::transaction_payee_last_category,
            commands::transactions::transaction_get,
            commands::transactions::transaction_create_regular,
            commands::transactions::transaction_create_transfer,
            commands::transactions::transaction_update_regular,
            commands::transactions::transaction_update_transfer,
            commands::transactions::transaction_convert_to_transfer,
            commands::transactions::transaction_convert_to_regular,
            commands::transactions::transaction_delete,
            commands::transactions::transaction_bulk_update,
            commands::transactions::transaction_set_cleared,
            commands::transactions::transaction_bulk_set_cleared,
            commands::transactions::transaction_reconciliation_summary,
            commands::transactions::transaction_reconcile_cleared,
            commands::transactions::transaction_bulk_delete,
            commands::transactions::transaction_bulk_make_transfer,
            // Recurring Transactions
            commands::recurring_transactions::recurring_transaction_list,
            commands::recurring_transactions::recurring_transaction_preview,
            commands::recurring_transactions::recurring_transaction_create,
            commands::recurring_transactions::recurring_transaction_update,
            commands::recurring_transactions::recurring_transaction_stop,
            commands::recurring_transactions::recurring_transaction_enter_next,
            commands::recurring_transactions::recurring_transaction_materialize_due,
            // Budgets
            commands::budgets::budget_get_month,
            commands::budgets::budget_get_month_range,
            commands::budgets::budget_update_amount,
            commands::budgets::budget_copy_from_previous,
            commands::budgets::budget_calculate_historical,
            commands::budgets::budget_bulk_calculate_historical,
            // Imports
            commands::imports::import_csv_preview,
            commands::imports::import_csv_execute,
            commands::imports::import_ynab_parse,
            commands::imports::import_ynab_execute,
            // MCP
            commands::mcp::mcp_status,
            commands::mcp::mcp_set_enabled,
            commands::mcp::mcp_get_token,
            commands::mcp::mcp_rotate_token,
        ])
        .run(context)
        .expect("error while running tauri application");
}

#[cfg(feature = "e2e-webdriver")]
fn e2e_show_window() -> bool {
    std::env::var("FIREBUDGET_E2E_SHOW_WINDOW").as_deref() == Ok("1")
}

/// Keeps `npm run test:e2e` off the user's screen: the window is fully
/// transparent and lets clicks fall through to whatever is beneath it.
/// WebDriver input is synthesized inside the page, not real mouse events, and
/// `e2e_keep_page_active` stops WebKit from throttling the page when this (or
/// any covered) window counts as occluded.
/// (Off-screen positions don't work: macOS clamps windows back onto a display.)
/// `FIREBUDGET_E2E_SHOW_WINDOW=1` shows it for debugging.
#[cfg(all(feature = "e2e-webdriver", target_os = "macos"))]
fn e2e_make_window_invisible(window: &tauri::WebviewWindow) {
    let _ = window.set_ignore_cursor_events(true);
    if let Ok(ns_window) = window.ns_window() {
        let ns_window = ns_window.cast::<objc2::runtime::AnyObject>();
        // SAFETY: Tauri hands back the live NSWindow for this window, and
        // `setAlphaValue:` takes a CGFloat (f64 on Apple Silicon).
        unsafe {
            let _: () = objc2::msg_send![&*ns_window, setAlphaValue: 0.0_f64];
        }
    }
}

/// WKWebView treats a window that is covered, on another Space, or otherwise
/// occluded as hidden: it pauses timers and animations, so the page can freeze
/// mid-transition and steps time out. A test run must not depend on what else
/// is on the user's screen, so the e2e build turns that detection off. Uses
/// WebKit's private `_setWindowOcclusionDetectionEnabled:`, guarded by
/// `respondsToSelector:`; this build never ships.
#[cfg(all(feature = "e2e-webdriver", target_os = "macos"))]
fn e2e_keep_page_active(window: &tauri::WebviewWindow) {
    let _ = window.with_webview(|webview| {
        let wk_webview = webview.inner().cast::<objc2::runtime::AnyObject>();
        // SAFETY: `inner()` is the live WKWebView on macOS. The selector is
        // checked before sending, and it takes a BOOL.
        unsafe {
            let selector = objc2::sel!(_setWindowOcclusionDetectionEnabled:);
            let supported: bool = objc2::msg_send![&*wk_webview, respondsToSelector: selector];
            if supported {
                let _: () = objc2::msg_send![&*wk_webview, _setWindowOcclusionDetectionEnabled: false];
                // Disabling occlusion detection only stops future notifications; if the
                // window was already occluded or made transparent before this queued
                // closure ran, WebKit stays latched at visibilityState="hidden".
                // Toggling NSView.hidden forces WKWebView to recompute visibility now.
                let _: () = objc2::msg_send![&*wk_webview, setHidden: true];
                let _: () = objc2::msg_send![&*wk_webview, setHidden: false];
            }
        }
    });
}

/// The e2e window opens without taking focus from whatever the user is doing.
#[cfg(feature = "e2e-webdriver")]
fn e2e_background_window(mut context: tauri::Context) -> tauri::Context {
    if !e2e_show_window() {
        for window in &mut context.config_mut().app.windows {
            window.focus = false;
        }
    }
    context
}

#[cfg(test)]
mod security_config_tests {
    use serde_json::Value;

    fn tauri_config() -> Value {
        serde_json::from_str(include_str!("../tauri.conf.json")).unwrap()
    }

    fn csp_directive<'a>(config: &'a Value, directive: &str) -> &'a str {
        config["app"]["security"]["csp"][directive]
            .as_str()
            .unwrap_or_else(|| panic!("CSP directive {directive} is missing"))
    }

    // The production CSP keeps injected markup from running script or reaching
    // anything but Tauri IPC. Tauri applies it to the bundled app only.
    #[test]
    fn production_csp_blocks_inline_script_and_remote_connections() {
        let config = tauri_config();
        assert_eq!(csp_directive(&config, "default-src"), "'self'");
        assert_eq!(csp_directive(&config, "script-src"), "'self'");
        assert_eq!(
            csp_directive(&config, "connect-src"),
            "ipc: http://ipc.localhost"
        );
        assert_eq!(csp_directive(&config, "object-src"), "'none'");
        assert_eq!(csp_directive(&config, "base-uri"), "'self'");
        assert_eq!(csp_directive(&config, "form-action"), "'none'");
        assert_eq!(csp_directive(&config, "frame-ancestors"), "'none'");
        assert_eq!(csp_directive(&config, "frame-src"), "'none'");
        for value in config["app"]["security"]["csp"]
            .as_object()
            .unwrap()
            .values()
        {
            let value = value.as_str().unwrap();
            assert!(!value.contains("unsafe-eval"), "{value}");
            assert!(!value.contains("localhost:"), "{value}");
            assert!(!value.contains("https:"), "{value}");
            assert!(!value.contains('*'), "{value}");
        }
    }

    #[test]
    fn security_settings_stay_locked_down() {
        let config = tauri_config();
        assert_eq!(config["app"]["withGlobalTauri"], Value::Bool(false));
        let security = config["app"]["security"].as_object().unwrap();
        assert!(!security.contains_key("dangerousDisableAssetCspModification"));
    }

    // The window may open only the update-notice host and the MCP
    // documentation pages; no paths, no reveal-in-folder, no other URLs.
    #[test]
    fn opener_capability_allows_only_known_https_links() {
        let capability: Value =
            serde_json::from_str(include_str!("../capabilities/default.json")).unwrap();
        let permissions = capability["permissions"].as_array().unwrap();
        let opener: Vec<&Value> = permissions
            .iter()
            .filter(|permission| {
                permission
                    .as_str()
                    .or_else(|| permission["identifier"].as_str())
                    .is_some_and(|identifier| identifier.starts_with("opener:"))
            })
            .collect();
        assert_eq!(opener.len(), 1, "{opener:?}");
        assert_eq!(opener[0]["identifier"], "opener:allow-open-url");
        let urls: Vec<&str> = opener[0]["allow"]
            .as_array()
            .unwrap()
            .iter()
            .map(|entry| entry["url"].as_str().unwrap())
            .collect();
        assert_eq!(
            urls,
            [
                "https://github.com/jianjye/firebudget/releases/*",
                "https://code.claude.com/docs/en/mcp",
                "https://learn.chatgpt.com/docs/extend/mcp",
                "https://hermesagent.com/docs/user-guide/features/mcp",
                "https://antigravity.google/docs/mcp",
                "https://github.com/deepseek-ai/deepseek-harness/tree/master/packages/mcp/mcp-client",
            ]
        );
        assert!(opener[0].get("deny").is_none());
    }
}
