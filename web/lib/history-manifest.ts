import type { SupabaseClient } from "@supabase/supabase-js";
import { collectRows, isDatabaseId, sessionsPerPage, sessionsWithAttempts, type SessionPage } from "./session-pages";

// The API authorizes the student first. Re-check student_id in every query,
// including attempts, even when all requested session IDs are valid.
export async function readHistoryManifest(service: SupabaseClient, studentId: string): Promise<{ ids: string[] }> {
  const rows = await collectRows((from, to) => service.from("practice_sessions")
    .select("id", { count: "exact" }).eq("student_id", studentId)
    .order("ended_at", { ascending: false }).order("id").range(from, to));
  const ids = rows.map(row => row.id);
  if (new Set(ids).size !== ids.length) throw new Error("History changed while loading. Please try again.");
  return { ids };
}

export async function readMissingSessions(service: SupabaseClient, studentId: string, ids: string): Promise<SessionPage> {
  const requested = ids.split(",");
  if (requested.length > sessionsPerPage || !requested.every(isDatabaseId) || new Set(requested).size !== requested.length) {
    throw new RangeError("Invalid session selection.");
  }
  const rows = await collectRows((from, to) => service.from("practice_sessions")
    .select("id,operation,started_at,ended_at", { count: "exact" })
    .eq("student_id", studentId).in("id", requested)
    .order("ended_at", { ascending: false }).order("id").range(from, to));
  return { sessions: await sessionsWithAttempts(service, studentId, rows), nextCursor: null };
}
