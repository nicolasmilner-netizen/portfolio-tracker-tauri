// Shared-portfolio operations (M8). Talks to Supabase RPCs + the membership/invite
// tables directly. Joining goes through redeem_invite() because a non-member can't
// SELECT the portfolio under RLS until they're in. All calls are best-effort and
// return a friendly { error } instead of throwing.

import { supabase } from "./supabase";
import type { PortfolioMember } from "./types";

export interface InviteRow {
  code: string;
  portfolio_id: string;
  created_by: string;
  created_at: string;
  redeemed_by: string | null;
  redeemed_at: string | null;
}

/** Owner/member generates a fresh single-use code. */
export async function createInvite(portfolioId: string): Promise<{ code?: string; error?: string }> {
  if (!supabase) return { error: "Sync is not configured." };
  const { data, error } = await supabase.rpc("create_invite", { pid: portfolioId });
  if (error) return { error: error.message };
  return { code: data as string };
}

/** Redeem a code → returns the joined portfolio's id. */
export async function redeemInvite(code: string): Promise<{ portfolioId?: string; error?: string }> {
  if (!supabase) return { error: "Sync is not configured." };
  const clean = code.trim();
  if (!clean) return { error: "Enter a code." };
  const { data, error } = await supabase.rpc("redeem_invite", { invite_code: clean });
  if (error) return { error: error.message.replace(/^.*?:\s*/, "") };
  return { portfolioId: data as string };
}

/** Live member list for a portfolio (RLS-scoped to portfolios you can access). */
export async function listCloudMembers(portfolioId: string): Promise<PortfolioMember[]> {
  if (!supabase) return [];
  const { data, error } = await supabase
    .from("portfolio_members")
    .select("*")
    .eq("portfolio_id", portfolioId)
    .order("joined_at", { ascending: true });
  if (error) {
    console.error("listCloudMembers:", error.message);
    return [];
  }
  return (data ?? []) as PortfolioMember[];
}

/** Outstanding + used codes for a portfolio (owner view). */
export async function listInvites(portfolioId: string): Promise<InviteRow[]> {
  if (!supabase) return [];
  const { data, error } = await supabase
    .from("portfolio_invites")
    .select("*")
    .eq("portfolio_id", portfolioId)
    .order("created_at", { ascending: false });
  if (error) {
    console.error("listInvites:", error.message);
    return [];
  }
  return (data ?? []) as InviteRow[];
}

/** Revoke an unused code. */
export async function revokeInvite(code: string): Promise<{ error?: string }> {
  if (!supabase) return { error: "Sync is not configured." };
  const { error } = await supabase.from("portfolio_invites").delete().eq("code", code);
  return error ? { error: error.message } : {};
}

/** Owner removes a member; or a member removes themselves (leave). RLS enforces who can. */
export async function removeMember(portfolioId: string, userId: string): Promise<{ error?: string }> {
  if (!supabase) return { error: "Sync is not configured." };
  const { error } = await supabase
    .from("portfolio_members")
    .delete()
    .match({ portfolio_id: portfolioId, user_id: userId });
  return error ? { error: error.message } : {};
}
