mod addressing;
mod audit;
mod cert_pin;
mod credentials;
mod discovery;
mod model;
mod pairing;
mod pause;
mod reconnect;
mod security;
mod snapshot;
mod stream;
mod transport;

use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let store = audit::AuditStore::open(app.handle())
                .map_err(|error| Box::<dyn std::error::Error>::from(error))?;
            app.manage(store);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            audit::audit_append,
            audit::audit_list,
            audit::audit_export,
            audit::audit_store_info,
            security::capability_audit,
            credentials::credential_provision,
            credentials::credential_status,
            credentials::credential_remove,
            discovery::discover_devices,
            addressing::probe_manual_target,
            pairing::validate_pairing_claim,
            pause::pause_precheck,
            cert_pin::verify_certificate_pin,
            stream::mjpeg_endpoint,
            snapshot::save_snapshot,
            reconnect::stream_backoff,
            transport::transport_policy
        ])
        .run(tauri::generate_context!())
        .expect("error while running QuietSentry Console");
}
