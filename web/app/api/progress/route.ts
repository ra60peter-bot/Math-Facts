import {NextRequest,NextResponse} from "next/server";
import {requireStudentAccess,sameOrigin} from "../../../lib/access-server";
import {loadCloudProgress,loadVoiceMappings,uploadProgress,type CloudProgress} from "../../../lib/cloud-progress";
import {makeCards} from "../../../lib/cards";
import { readSessionPage } from "../../../lib/session-pages";
import { readHistoryManifest, readMissingSessions } from "../../../lib/history-manifest";
import { compactProgress } from "../../../lib/compact-progress";
import { reconcileProgress } from "../../../lib/reconcile-progress";
import { applyCheckpointPatch, assertLearner, uniqueAttempts } from "../../../lib/progress-checkpoint";
import type { AutomaticProgress } from "../../../lib/automaticity";

export async function GET(request:NextRequest) {
  try {
    const id=request.nextUrl.searchParams.get("studentId")??"";
    const {service}=await requireStudentAccess(request,id);
    const query = request.nextUrl.searchParams;
    const json = (data: unknown) => NextResponse.json(data,{headers:{"Cache-Control":"no-store"}});
    if (query.has("manifest")) return json(await readHistoryManifest(service,id));
    if (query.has("history")) return json(query.has("ids")
      ? await readMissingSessions(service,id,query.get("ids")!)
      : await readSessionPage(service,id,query.get("cursor")));
    if (query.has("snapshot")) {
      const loaded = await loadCloudProgress(service,id,true);
      if (!loaded) throw new Error("Could not load progress.");
      return json({ ...loaded, automaticity: loaded.automaticity ? compactProgress(loaded.automaticity) : null });
    }
    const result=query.has("mappings")?{mappings:await loadVoiceMappings(service,id)}:await loadCloudProgress(service,id);
    return NextResponse.json(result,{headers:{"Cache-Control":"no-store"}});
  }catch(error){return NextResponse.json({error:error instanceof Error?error.message:"Could not load practice."},{status:403});}
}
export async function POST(request:NextRequest) {
  if(!sameOrigin(request))return NextResponse.json({error:"Invalid request origin."},{status:403});
  try {
    const {studentId,progress,baseRevision}=await request.json() as {studentId:string;progress:CloudProgress;baseRevision?:number|null};
    const {service,student}=await requireStudentAccess(request,studentId);
    const ids=new Set([...makeCards("add"),...makeCards("sub"),...makeCards("mul")].map(c=>c.id));
    if(!progress || !progress.states || !Array.isArray(progress.sessions)||progress.sessions.length>200)throw new Error("Invalid practice record.");
    if (baseRevision !== undefined && progress.sessions.length > 10) throw new Error("Too many sessions in a checkpoint.");
    for(const [id,state] of Object.entries(progress.states))if(!state||state.cardId!==id)throw new Error("Invalid fact record.");
    // Old caches can include facts removed from the current deck. Leave those
    // database rows alone rather than blocking all new practice from syncing.
    const states=Object.fromEntries(Object.entries(progress.states).filter(([id])=>ids.has(id)));
    if(progress.automaticity && (progress.automaticity.learnerId!==studentId || progress.automaticity.version!==1))throw new Error("Progress belongs to a different student.");
    assertLearner(studentId, progress);
    const incoming = progress.automaticity;
    if (!incoming || !Number.isSafeInteger(incoming.revision) ||
        (baseRevision != null && !Number.isSafeInteger(baseRevision))) throw new Error("Invalid checkpoint.");
    const { data, error } = await service.from("students").select("automaticity").eq("id",studentId).single();
    if (error || !data) throw new Error("Cannot check previous progress.");
    const previous: AutomaticProgress | null = data.automaticity;
    const expected = previous?.revision ?? null;
    if (baseRevision !== undefined && expected !== baseRevision) return NextResponse.json({ conflict: true });
    if (previous && previous.learnerId !== studentId) throw new Error("Progress belongs to a different student.");
    // A tab opened before this release sends a full snapshot without a base.
    // Reconcile its work against the server instead of replacing other devices.
    const snapshot = baseRevision === undefined && previous
      ? reconcileProgress(previous, incoming, progress.sessions)
      : applyCheckpointPatch(previous ? compactProgress(previous) : null, incoming);
    snapshot.revision = Math.max((expected ?? 0) + 1, snapshot.revision);
    for(const session of progress.sessions) {
      if (!Array.isArray(session.attempts) || !["add", "sub", "mul"].includes(session.operation)) throw new Error("Invalid session.");
      const counted = session.attempts.filter(attempt => !(attempt.audit?.result === "INVALID" && (attempt.audit.unrecognized === true || attempt.audit.disputed === true)));
      if (counted.length > 100) throw new Error("Invalid session.");
      // A single transaction inserts a new history entry and its attempts.
      // Existing history is immutable here: no edits, deletes or ID reassignment.
      const {error}=await service.rpc("record_practice_session",{p_student_id:studentId,p_owner_id:student.owner_id,p_session:session});
      if(error)throw new Error("Could not record the practice session.");
    }
    if (baseRevision !== undefined && progress.sessions.length) {
      const { sessions } = await readMissingSessions(service, studentId, progress.sessions.map(s => s.id).join(","));
      if (sessions.length !== progress.sessions.length) throw new Error("Could not verify this round.");
      const diverged = sessions.filter(saved => uniqueAttempts(progress.sessions.find(s => s.id === saved.id)!, saved).length);
      if (diverged.length) return NextResponse.json({ diverged });
    }
    // Compare and write in the same UPDATE. A competing request after the
    // read above cannot replace a newer checkpoint. Session RPCs are idempotent.
    const change = service.from("students").update({ automaticity: snapshot })
      .eq("id",studentId).eq("owner_id",student.owner_id).is("deleted_at",null);
    const result = await (expected == null ? change.is("automaticity",null)
      : change.eq("automaticity->>revision",String(expected))).select("id");
    if (result.error) throw new Error("Could not update practice.");
    if (!result.data?.length) return baseRevision === undefined
      ? NextResponse.json({error:"Progress changed on another device. Reopen this student to sync."},{status:409})
      : NextResponse.json({ conflict: true });
    await uploadProgress(service,studentId,student.owner_id,{states,sessions:[],automaticity:null});
    return NextResponse.json({ok:true,revision:snapshot.revision});
  }catch(error){return NextResponse.json({error:error instanceof Error?error.message:"Could not save practice."},{status:403});}
}
