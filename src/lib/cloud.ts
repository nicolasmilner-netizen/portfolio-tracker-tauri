// Low-level Supabase data primitives. Imports only the client (no repo) to avoid
// circular deps. All ops are best-effort: errors are logged, never thrown, so a
// cloud hiccup never breaks the local-first UX.

import { supabase } from "./supabase";

let currentUserId: string | null = null;

export function setCloudUser(id: string | null): void {
  currentUserId = id;
}
export function cloudUserId(): string | null {
  return currentUserId;
}
export function cloudOn(): boolean {
  return supabase != null && currentUserId != null;
}

/** Returns true on success (or when there's nothing to push), false on error. */
export async function cloudUpsert(
  table: string,
  rows: Record<string, unknown>[],
  onConflict?: string,
): Promise<boolean> {
  if (!cloudOn() || !rows.length) return true;
  const withUser = rows.map((r) => ({ ...r, user_id: currentUserId }));
  const { error } = await supabase!
    .from(table)
    .upsert(withUser, onConflict ? { onConflict } : undefined);
  if (error) {
    console.error(`cloudUpsert ${table}:`, error.message);
    return false;
  }
  return true;
}

export async function cloudDelete(table: string, column: string, ids: string[]): Promise<void> {
  if (!cloudOn() || !ids.length) return;
  const { error } = await supabase!.from(table).delete().in(column, ids);
  if (error) console.error(`cloudDelete ${table}:`, error.message);
}

export async function cloudSelectAll<T = Record<string, unknown>>(table: string): Promise<T[]> {
  if (!cloudOn()) return [];
  const { data, error } = await supabase!.from(table).select("*");
  if (error) {
    console.error(`cloudSelect ${table}:`, error.message);
    return [];
  }
  return (data ?? []) as T[];
}
