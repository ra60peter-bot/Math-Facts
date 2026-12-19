import { NextRequest, NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { requireAdmin } from "../../../lib/admin-server";
import { collectRows, isDatabaseId, readSessionPage } from "../../../lib/session-pages";

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

// Count sessions in Postgres. Only the owner key and a count per active student
// are needed for the accounts table, regardless of how long they have practiced.
async function accounts(service: SupabaseClient) {
  const [profiles, counts] = await Promise.all([
    collectRows((from, to) => service.from("profiles")
      .select("id,email,display_name,role,access_status,is_admin,created_at", { count: "exact" })
      .is("deleted_at", null).order("created_at").order("id").range(from, to)),
    collectRows((from, to) => service.from("students")
      .select("owner_id,practice_sessions!practice_sessions_student_owner_fkey(count)", { count: "exact" })
      .is("deleted_at", null).order("id").range(from, to)),
  ]);
  const totals = new Map<string, { studentCount: number; sessionCount: number }>();
  for (const row of counts) {
    const total = totals.get(row.owner_id) ?? { studentCount: 0, sessionCount: 0 };
    total.studentCount++;
    total.sessionCount += row.practice_sessions[0]?.count ?? 0;
    totals.set(row.owner_id, total);
  }
  return json({ users: profiles.map(profile => ({
    id: profile.id, email: profile.email, displayName: profile.display_name,
    role: profile.role === "admin" || profile.is_admin ? "admin" : "user",
    status: profile.access_status, createdAt: profile.created_at,
    ...(totals.get(profile.id) ?? { studentCount: 0, sessionCount: 0 }),
    students: [], // Older open clients expect an array here.
  })) });
}

async function students(service: SupabaseClient, ownerId: string) {
  const rows = await collectRows((from, to) => service.from("students")
    .select("id,display_name,created_at,profiles!students_owner_id_fkey!inner(deleted_at),practice_sessions!practice_sessions_student_owner_fkey(count)", { count: "exact" })
    .eq("owner_id", ownerId).is("deleted_at", null).is("profiles.deleted_at", null)
    .order("display_name").order("id").range(from, to));
  return json({ students: rows.map(row => ({
    id: row.id, name: row.display_name, createdAt: row.created_at,
    sessionCount: row.practice_sessions[0]?.count ?? 0,
  })) });
}

export async function GET(request: NextRequest) {
  const auth = await requireAdmin(request);
  if (!auth.ok) return json({ error: auth.error }, auth.status);
  const { service } = auth;
  const params = request.nextUrl.searchParams;
  const ownerId = params.get("ownerId");
  const studentId = params.get("studentId");
  const cursor = params.get("cursor");
  if ((ownerId !== null && !isDatabaseId(ownerId)) ||
    (studentId !== null && (!ownerId || !isDatabaseId(studentId))) || (cursor !== null && !studentId)) {
    return json({ error: "Invalid account or student." }, 400);
  }
  try {
    if (!ownerId) return await accounts(service);
    if (!studentId) return await students(service, ownerId);
    // The service role bypasses RLS. Check both ownership and recovery status
    // on every page, and never send the student's entire scheduler snapshot.
    const columns = cursor === null
      ? "id,facts:automaticity->facts,profiles!students_owner_id_fkey!inner(deleted_at)"
      : "id,profiles!students_owner_id_fkey!inner(deleted_at)";
    const { data: student, error } = await service.from("students").select(columns)
      .eq("owner_id", ownerId).eq("id", studentId).is("deleted_at", null).is("profiles.deleted_at", null)
      .maybeSingle();
    if (error) throw error;
    if (!student) return json({ error: "Student is no longer available." }, 404);
    const page = await readSessionPage(service, studentId, cursor);
    const reportProgress = "facts" in student && student.facts ? { facts: student.facts } : null;
    return json({ ...page, reportProgress });
  } catch (error) {
    if (error instanceof RangeError) return json({ error: error.message }, 400);
    return json({ error: "Could not load the requested records. Please try again." }, 500);
  }
}
