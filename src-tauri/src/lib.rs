mod market;

use tauri_plugin_sql::{Migration, MigrationKind};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Schema migrations for the local SQLite cache. Add new versions; never edit
    // a shipped migration in place.
    let migrations = vec![
        Migration {
            version: 1,
            description: "init portfolio schema",
            sql: include_str!("../migrations/0001_init.sql"),
            kind: MigrationKind::Up,
        },
        Migration {
            version: 2,
            description: "unique alert per position+type",
            sql: include_str!("../migrations/0002_alerts_unique.sql"),
            kind: MigrationKind::Up,
        },
        Migration {
            version: 3,
            description: "shared portfolios: local members mirror",
            sql: include_str!("../migrations/0003_shared_members.sql"),
            kind: MigrationKind::Up,
        },
        Migration {
            version: 4,
            description: "durable pending-cloud-push set (sync safety)",
            sql: include_str!("../migrations/0004_sync_pending.sql"),
            kind: MigrationKind::Up,
        },
    ];

    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(
            tauri_plugin_sql::Builder::default()
                .add_migrations("sqlite:portfolio.db", migrations)
                .build(),
        )
        .invoke_handler(tauri::generate_handler![
            market::fetch_quotes,
            market::fetch_fx,
            market::fetch_candles
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
