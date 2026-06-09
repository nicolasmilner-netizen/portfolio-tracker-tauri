import Database from "@tauri-apps/plugin-sql";

// Resolved by tauri-plugin-sql to the app data directory; migrations (defined in
// Rust, src-tauri/migrations) run automatically on first load.
const DB_URL = "sqlite:portfolio.db";

let _db: Database | null = null;
let _loading: Promise<Database> | null = null;

export async function getDb(): Promise<Database> {
  if (_db) return _db;
  if (!_loading) {
    _loading = Database.load(DB_URL).then((db) => {
      _db = db;
      return db;
    });
  }
  return _loading;
}

/** Typed SELECT helper. `T` is the row shape. */
export async function select<T = Record<string, unknown>>(
  sql: string,
  params: unknown[] = [],
): Promise<T[]> {
  const db = await getDb();
  return db.select<T[]>(sql, params);
}

/** INSERT/UPDATE/DELETE helper. */
export async function execute(sql: string, params: unknown[] = []) {
  const db = await getDb();
  return db.execute(sql, params);
}

/** True when running inside the Tauri runtime (the SQL plugin needs it). */
export function inTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}
