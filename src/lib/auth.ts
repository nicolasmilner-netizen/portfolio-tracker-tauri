import { supabase } from "./supabase";

export interface AuthUser {
  id: string;
  email: string | null;
}

export async function getCurrentUser(): Promise<AuthUser | null> {
  if (!supabase) return null;
  const { data } = await supabase.auth.getSession();
  const u = data.session?.user;
  return u ? { id: u.id, email: u.email ?? null } : null;
}

/** Subscribe to login/logout; returns an unsubscribe fn. */
export function onAuthChange(cb: (u: AuthUser | null) => void): () => void {
  if (!supabase) return () => {};
  const { data } = supabase.auth.onAuthStateChange((_event, session) => {
    const u = session?.user;
    cb(u ? { id: u.id, email: u.email ?? null } : null);
  });
  return () => data.subscription.unsubscribe();
}

/** Returns an error message string, or null on success. */
export async function signUp(email: string, password: string): Promise<string | null> {
  if (!supabase) return "Sync is not configured.";
  const { error } = await supabase.auth.signUp({ email, password });
  return error ? error.message : null;
}

export async function signIn(email: string, password: string): Promise<string | null> {
  if (!supabase) return "Sync is not configured.";
  const { error } = await supabase.auth.signInWithPassword({ email, password });
  return error ? error.message : null;
}

export async function signOut(): Promise<void> {
  if (supabase) await supabase.auth.signOut();
}
