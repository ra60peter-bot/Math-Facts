import type { SupabaseClient } from "@supabase/supabase-js";
import type { CloudAttempt, CloudSession } from "./cloud-progress";

export const sessionsPerPage = 10;
export const isDatabaseId = (value: string) =>
  /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value);

// The database may serve fewer rows than requested. Advance by the actual row
// count, with a stable sort and the exact total from the first request.
export async function collectRows<T>(
  read: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown; count: number | null }>,
  limit = Infinity,
): Promise<T[]> {
  const rows: T[] = [];
  let target = limit;
  while (rows.length < target) {
    const page = await read(rows.length, Math.min(rows.length + 500, target) - 1);
    if (page.error || !page.data) throw new Error("Could not load all records. Please try again.");
    if (typeof page.count === "number") target = Math.min(target, page.count);
    if (!page.data.length) {
      if (typeof page.count === "number" && rows.length < target) throw new Error("Incomplete history page.");
      break;
    }
    rows.push(...page.data);
  }
  return rows;
}

function decodeCursor(cursor: string) {
  const [date, id, ...rest] = cursor.split("|");
  // Only validated literals are interpolated into the PostgREST logical filter.
  if (rest.length || !isDatabaseId(id ?? "") ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|[+-]\d\d:\d\d)$/.test(date) ||
    !Number.isFinite(Date.parse(date))) throw new RangeError("Invalid history cursor.");
  return { date, id };
}

export type SessionPage = { sessions: CloudSession[]; nextCursor: string | null };

// The caller must authorize this specific student before using a service client.
export async function readSessionPage(service: SupabaseClient, studentId: string, cursor: string | null = null): Promise<SessionPage> {
  const after = cursor === null ? null : decodeCursor(cursor);
  const rows = await collectRows((from, to) => {
    let query = service.from("practice_sessions")
      .select("id,operation,started_at,ended_at", { count: "exact" }).eq("student_id", studentId);
    if (after) query = query.or(`ended_at.lt.${after.date},and(ended_at.eq.${after.date},id.gt.${after.id})`);
    return query.order("ended_at", { ascending: false }).order("id").range(from, to);
  }, sessionsPerPage + 1);
  const page = rows.slice(0, sessionsPerPage);
  const last = page[page.length - 1];
  return {
    sessions: await sessionsWithAttempts(service, studentId, page),
    nextCursor: rows.length > page.length ? `${last.ended_at}|${last.id}` : null,
  };
}

type SessionRow = { id: string; operation: CloudSession["operation"]; started_at: string; ended_at: string };
export async function sessionsWithAttempts(service: SupabaseClient, studentId: string, page: SessionRow[]): Promise<CloudSession[]> {
  if (!page.length) return [];
  const ids = page.map(session => session.id);
  const attempts = await collectRows((from, to) => service.from("attempts")
    .select("id,session_id,fact,operation,answer_correct,is_correct,response_ms,heard,created_at,automaticity_audit", { count: "exact" })
    .eq("student_id", studentId).in("session_id", ids)
    .order("created_at").order("id").range(from, to));
  const bySession = new Map<string, CloudAttempt[]>();
  for (const row of attempts) {
    const list = bySession.get(row.session_id) ?? [];
    const answerCorrect = row.answer_correct ?? row.is_correct;
    list.push({
      id: row.id, fact: row.fact, operation: row.operation, correct: answerCorrect, answerCorrect,
      responseMs: row.response_ms, heard: row.heard ?? "", at: row.created_at, audit: row.automaticity_audit ?? undefined,
    });
    bySession.set(row.session_id, list);
  }
  return page.map(row => ({
    id: row.id, operation: row.operation, startedAt: row.started_at, endedAt: row.ended_at,
    attempts: bySession.get(row.id) ?? [],
  }));
}
