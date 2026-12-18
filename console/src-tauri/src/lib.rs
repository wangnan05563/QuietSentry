mod addressing;
mod audit;
mod autostart;
mod boot_metric;
mod cert_pin;
mod connection_monitor;
mod credentials;
mod discovery;
mod model;
mod monitor;
mod notifications;
mod online_update;
mod pairing;
mod pause;
mod pc_camera;
mod pc_camera_server;
mod reconnect;
mod real_device;
mod security;
mod snapshot;
mod stream;
mod transport;

use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{Manager, WindowEvent};

fn show_main_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    boot_metric::mark_process_start();
    tauri::Builder::default()
        .setup(|app| {
            let store = audit::AuditStore::open(app.handle())
                .map_err(|error| Box::<dyn std::error::Error>::from(error))?;
            app.manage(store);
            app.manage(stream::StreamRegistry::default());
            app.manage(connection_monitor::MonitorRuntime::with_app(app.handle().clone()));
            let camera_manager = pc_camera::PcCameraManager::with_app(app.handle().clone());
            app.manage(camera_manager.clone());
            let node_dir = app
                .path()
                .app_data_dir()
                .unwrap_or_else(|_| std::env::temp_dir().join("quietsentry-console"));
            let _ = std::fs::create_dir_all(&node_dir);
            app.manage(pc_camera_server::PcCameraNodeManager::new(camera_manager, node_dir));

            let show = MenuItem::with_id(app, "show", "打开 QuietSentry", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "退出", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show, &quit])?;
            let mut builder = TrayIconBuilder::with_id("quiet-sentry-tray").menu(&menu);
            if let Some(icon) = app.default_window_icon() {
                builder = builder.icon(icon.clone());
            }
            builder
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show" => show_main_window(app),
                    "quit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        show_main_window(tray.app_handle());
                    }
                })
                .build(app)?;
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .invoke_handler(tauri::generate_handler![
            audit::audit_append,
            audit::audit_list,
            audit::audit_export,
            audit::audit_store_info,
            security::capability_audit,
            monitor::monitor_config,
            connection_monitor::connection_monitor_register,
            connection_monitor::connection_monitor_unregister,
            connection_monitor::connection_monitor_list,
            connection_monitor::connection_monitor_samples,
            connection_monitor::connection_monitor_logs,
            connection_monitor::connection_monitor_clear_logs,
            connection_monitor::connection_monitor_stats,
            connection_monitor::connection_monitor_manual_retry,
            connection_monitor::connection_monitor_report,
            pc_camera::pc_camera_list,
            pc_camera::pc_camera_status,
            pc_camera::pc_camera_enable,
            pc_camera::pc_camera_prewarm,
            pc_camera::pc_camera_disable,
            pc_camera::pc_camera_set_paused,
            pc_camera::pc_camera_set_masked,
            pc_camera::pc_camera_set_mirror,
            pc_camera::pc_camera_set_zoom,
            pc_camera::pc_camera_snapshot,
            pc_camera_server::pc_camera_node_start,
            pc_camera_server::pc_camera_node_stop,
            pc_camera_server::pc_camera_node_status,
            pc_camera_server::pc_camera_node_refresh_code,
            pc_camera_server::pc_camera_node_clear_grants,
            pc_camera_server::pc_camera_node_logs,
            credentials::credential_provision,
            credentials::credential_status,
            credentials::credential_remove,
            credentials::ai_key_store,
            credentials::ai_key_status,
            credentials::ai_key_read,
            credentials::ai_key_remove,
            discovery::discover_devices,
            addressing::probe_manual_target,
            pairing::validate_pairing_claim,
            pause::pause_precheck,
            cert_pin::verify_certificate_pin,
            stream::mjpeg_endpoint,
            stream::real_device_stream_start,
            stream::real_device_stream_stop,
            stream::real_device_stream_active,
            snapshot::save_snapshot,
            notifications::send_windows_notification,
            online_update::online_update_install,
            autostart::autostart_status,
            autostart::set_autostart,
            boot_metric::record_boot_metric,
            reconnect::stream_backoff,
            transport::transport_policy,
            real_device::real_device_info,
            real_device::real_device_camera,
            real_device::real_device_pair,
            real_device::real_device_status,
            real_device::real_device_frame,
            real_device::real_device_events,
            real_device::real_device_thumbnail,
            real_device::real_device_clip,
            real_device::real_device_clip_cleanup,
            real_device::real_device_remove
        ])
        .run(tauri::generate_context!())
        .expect("error while running QuietSentry Console");
}

