import { test, before, after, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import vm from "node:vm";
import ts from "typescript";
import { createClient } from "@supabase/supabase-js";
import { PGlite } from "@electric-sql/pglite";

// Execute the actual HTTP handlers, snapshot transforms, scheduler and Supabase
// query builder. Only the grant and HTTP transport are simulated. The immutable
// session procedure runs in a local, throw-away PostgreSQL database.
const db = new PGlite();
const uuid = i => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
const owner = uuid(1), student = uuid(2), sibling = uuid(3), roundId = uuid(10);
const startedAt = Date.parse("2026-03-02T10:00:00Z");
const sql = name => readFileSync(new URL(`../supabase/migrations/${name}.sql`, import.meta.url), "utf8");
before(async () => {
  await db.exec(`create role anon; create role authenticated; create role service_role;
    create schema auth; create table auth.users(id uuid primary key,email text,raw_user_meta_data jsonb default '{}');
    create function auth.uid() returns uuid language sql as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;`);
  for (const file of ["001_initial_schema", "007_account_student_hierarchy", "008_automaticity_scheduler", "009_profile_access"]) {
    await db.exec(sql(file));
  }
  await db.exec(sql("010_recoverable_deletion").split("-- Supabase Cron")[0] + "commit;");
  await db.query("insert into auth.users(id,email) values ($1,'owner@example.invalid')", [owner]);
  await db.query("update profiles set access_status='active' where id=$1", [owner]);
  await db.query("insert into students(id,owner_id,display_name) values ($1,$2,'Alex'),($3,$2,'Kim')", [student,owner,sibling]);
});
after(() => db.close());
beforeEach(() => db.exec("begin"));
afterEach(() => db.exec("rollback"));

const modules = new Map();
let service;
const dependencies = {
  "next/server": { NextResponse: Response },
  "../../../lib/access-server": {
    sameOrigin: () => true,
    requireStudentAccess: async (_request, id) => {
      if (id !== student) throw new Error("Only your own history is available.");
      return { service, student: { id, owner_id: owner } };
    },
  },
};
function load(file) {
  if (modules.has(file)) return modules.get(file);
  const exports = {};
  modules.set(file, exports);
  const code = ts.transpileModule(readFileSync(file, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInNewContext(code, { exports, Date, Intl, Error, RangeError,
    require: dep => dependencies[dep] ?? load(resolve(dirname(file), dep + ".ts")) });
  return exports;
}
const moduleAt = path => load(resolve(import.meta.dirname, "..", path + ".ts"));
const api = moduleAt("app/api/progress/route");
const A = moduleAt("lib/automaticity");
const { makeCards } = moduleAt("lib/cards");
const { checkpointPatch } = moduleAt("lib/progress-checkpoint");
const [first, second] = makeCards("mul");

function baseline() {
  const state = A.createAutomaticProgress(student, [first, second], {}, "UTC", () => startedAt);
  state.revision = 11;
  state.facts[second.id].everVerifiedAutomatic = true;
  state.archive = { byFact: { [second.id]: { checks: 4, correct: 4, fast: 4 } },
    answers: 40, days: { "2026-03-01": 40 }, sessionIds: [uuid(9)] };
  return structuredClone(state);
}
function round(base = baseline(), correct = true) {
  const fresh = A.startAutomaticSession(base, { id: roundId, cards: [first], operation: "mul", targetCount: 1 }, () => startedAt);
  const shown = A.presentQuestion(fresh, { kind: "question", attemptKind: "assessment", fact: first }, () => startedAt);
  const answered = A.applyAttemptResult(shown, {
    presentationId: shown.session.current.id, responseMs: 1111, correct, heard: correct ? "four" : "eight",
  }, () => startedAt + 1111);
  const ended = A.endAutomaticSession(answered, () => startedAt + 2000);
  const audit = ended.events[0];
  const session = {
    id: roundId, operation: "mul", startedAt: new Date(startedAt).toISOString(), endedAt: new Date(startedAt + 2000).toISOString(),
    attempts: [{ id: audit.id, operation: "mul", fact: "2 × 2", responseMs: 1111, answerCorrect: correct, correct,
      heard: audit.heard, at: new Date(audit.completedAt).toISOString(), audit }],
  };
  return { states: {}, sessions: [structuredClone(session)], automaticity: structuredClone(ended) };
}
function payload(base = baseline(), { legacy = false, correct = true } = {}) {
  const progress = round(base ?? A.createAutomaticProgress(student, [first,second]), correct);
  if (!legacy) progress.automaticity = structuredClone(checkpointPatch(progress.automaticity, base));
  return { studentId: student, ownerId: sibling, ...(!legacy && { baseRevision: base?.revision ?? null }), progress };
}
async function post(body) {
  const response = await api.POST({ json: async () => structuredClone(body) });
  return { status: response.status, body: await response.json() };
}

function setup(initial = baseline()) {
  const log = [];
  const state = { current: structuredClone(initial), race: null, rejectRPC: false };
  const request = async (input, init) => {
    const url = new URL(input), q = url.searchParams;
    const resource = url.pathname.split("/rest/v1/")[1];
    const method = init.method, body = init.body ? JSON.parse(init.body) : null;
    log.push({ resource, method, body, q });
    if (resource === "students" && method === "GET") return Response.json({ automaticity: state.current });
    if (resource === "students" && method === "PATCH") {
      if (state.race) { state.current = state.race; state.race = null; }
      const condition = q.get("automaticity->>revision");
      const matches = q.get("id") === "eq." + student &&
        (condition === null || condition === "eq." + state.current?.revision) &&
        (q.get("automaticity") !== "is.null" || state.current === null);
      if (matches) state.current = body.automaticity;
      return Response.json(matches ? [{ id: student }] : []);
    }
    if (resource === "rpc/record_practice_session" && method === "POST") {
      if (state.rejectRPC) return Response.json({ message: "Recording failed" }, { status: 400 });
      await db.query("select record_practice_session($1,$2,$3)", [body.p_student_id,body.p_owner_id,JSON.stringify(body.p_session)]);
      return new Response(null, { status: 204 });
    }
    if (["practice_sessions", "attempts"].includes(resource) && method === "GET") {
      const sessions = resource === "practice_sessions";
      const field = sessions ? "id" : "session_id";
      const ids = q.get(field).slice(4, -1).split(",");
      const { rows } = await db.query(
        `select * from ${resource} where student_id=$1 and ${field}=any($2::uuid[]) order by ${sessions ? "ended_at desc" : "created_at"},id`,
        [q.get("student_id").slice(3), ids],
      );
      // Supabase returns timestamptz in a different but equivalent representation.
      const data = JSON.stringify(rows).replaceAll("Z\"", "+00:00\"");
      return new Response(data, { headers: { "Content-Type": "application/json", "Content-Range": `0-${rows.length-1}/${rows.length}` } });
    }
    if (resource === "card_states") return method === "GET" ? Response.json([]) : new Response(null, { status: 204 });
    throw new Error("Unexpected API request " + resource);
  };
  service = createClient("https://db.example.invalid", "test", {
    auth: { autoRefreshToken: false, persistSession: false }, global: { fetch: request },
  });
  return { log, state };
}

test("snapshot sign-in reads state and compact progress without historical sessions or attempts", async () => {
  const { log } = setup();
  const result = await api.GET({ nextUrl: new URL(`https://app.example.invalid/api/progress?studentId=${student}&snapshot=1`) });
  assert.equal(result.status, 200);
  assert.match(result.headers.get("cache-control"), /no-store/);
  const body = await result.json();
  assert.deepEqual(body.sessions, []);
  assert.equal(body.automaticity.archive.answers, 40);
  assert.deepEqual(log.map(r => r.resource).sort(), ["card_states", "students"]);
});

test("a changed-fact patch preserves omitted facts and archive with a single guarded write", async () => {
  const { state, log } = setup();
  const previous = structuredClone(state.current);
  const request = payload();
  assert.deepEqual(Object.keys(request.progress.automaticity.facts), [first.id]);
  assert.equal(request.progress.automaticity.archive, undefined);
  const response = await post(request);
  assert.equal(response.body.ok, true, JSON.stringify(response));
  assert.equal(response.body.revision, state.current.revision);
  assert.ok(state.current.revision > previous.revision);
  assert.deepEqual(state.current.archive, previous.archive);
  assert.deepEqual(state.current.facts[second.id], previous.facts[second.id]);
  assert.equal(state.current.facts[first.id].latest.correct, true);
  const updates = log.filter(r => r.method === "PATCH");
  assert.equal(updates.length, 1);
  assert.equal(updates[0].q.get("owner_id"), "eq." + owner);
  assert.equal(updates[0].q.get("deleted_at"), "is.null");
  assert.equal(updates[0].q.get("automaticity->>revision"), "eq.11");
  assert.equal(updates[0].q.get("select"), "id");
  assert.equal(log.find(r => r.resource === "rpc/record_practice_session").body.p_owner_id, owner);
});

test("a stale base is rejected before inserting history or changing the newer learner state", async () => {
  const { log, state } = setup();
  const body = payload();
  body.baseRevision = 10;
  const response = await post(body);
  assert.deepEqual(response.body, { conflict: true });
  assert.deepEqual(state.current, baseline());
  assert.ok(log.every(r => r.method === "GET"));
});

test("a first checkpoint with no completed session uses the null guard and skips historical reads", async () => {
  const { state, log } = setup(null);
  const body = payload(null);
  body.progress.sessions = [];
  body.progress.automaticity = A.createAutomaticProgress(student, [first,second]);
  const response = await post(body);
  assert.equal(response.body.ok, true, JSON.stringify(response));
  assert.equal(state.current.revision, 1);
  assert.equal(log.find(r => r.method === "PATCH").q.get("automaticity"), "is.null");
  assert.ok(log.every(r => r.resource === "students"));
});

test("a changed card is written only for the authorized student and owner, after a successful checkpoint", async () => {
  const { log } = setup();
  const body = payload();
  body.progress.states = {
    [first.id]: { cardId: first.id, state: "learning", totalAttempts: 1, totalCorrect: 1 },
    "mul-15-15": { cardId: "mul-15-15", state: "learning" },
  };
  assert.equal((await post(body)).body.ok, true);
  const writes = log.filter(r => r.method === "POST" && r.resource === "card_states");
  assert.equal(writes.length, 1);
  assert.equal(writes[0].body.length, 1);
  assert.equal(writes[0].body[0].student_id, student);
  assert.equal(writes[0].body[0].user_id, owner);
  assert.equal(writes[0].body[0].card_key, first.id);
  assert.ok(log.indexOf(writes[0]) > log.findIndex(r => r.method === "PATCH"));
});

test("a concurrent first checkpoint cannot overwrite a different device's first save", async () => {
  const { state, log } = setup(null);
  state.race = baseline();
  const result = await post(payload(null));
  assert.deepEqual(result.body, { conflict: true });
  assert.deepEqual(state.current, baseline());
  assert.equal(log.find(r => r.method === "PATCH").q.get("automaticity"), "is.null");
});

test("a race after recording a session is safely retried with one immutable session and attempt", async () => {
  const { state, log } = setup();
  const winner = { ...baseline(), revision: 12 };
  winner.facts[second.id].stage = "MAINTENANCE";
  state.race = winner;
  const body = payload();
  body.progress.states[first.id] = { cardId: first.id, state: "learning" };
  const firstResponse = await post(body);
  assert.deepEqual(firstResponse.body, { conflict: true });
  assert.deepEqual(state.current, winner);
  assert.ok(!log.some(r => r.resource === "card_states"));
  const response = await post(payload(winner));
  assert.equal(response.body.ok, true, JSON.stringify(response));
  assert.equal(state.current.facts[second.id].stage, "MAINTENANCE");
  assert.equal(log.filter(r => r.resource === "rpc/record_practice_session").length, 2);
  assert.equal((await db.query("select id from practice_sessions")).rows.length, 1);
  assert.equal((await db.query("select id from attempts")).rows.length, 1);
});

test("different answers under an existing session ID return the original, without advancing the checkpoint", async () => {
  const { state, log } = setup();
  const previous = round(baseline(), false).sessions[0];
  await db.query("select record_practice_session($1,$2,$3)", [student,owner,JSON.stringify(previous)]);
  const response = await post(payload());
  assert.equal(response.status, 200);
  assert.equal(response.body.diverged?.[0]?.attempts[0].heard, "eight", JSON.stringify(response));
  assert.deepEqual(state.current, baseline());
  assert.ok(!log.some(r => r.method === "PATCH"));
  assert.deepEqual((await db.query("select heard from attempts")).rows, [{ heard: "eight" }]);
});

test("recording failure never acknowledges or writes an advanced scheduler snapshot", async () => {
  const { state, log } = setup();
  state.rejectRPC = true;
  const response = await post(payload());
  assert.ok(response.status >= 400);
  assert.deepEqual(state.current, baseline());
  assert.ok(!log.some(r => r.method === "PATCH"));
});

for (const legacy of [false, true]) {
  test(`${legacy ? "legacy" : "patch"} uploads reject sibling data and mismatched attempt identities before writing`, async () => {
    const { log } = setup();
    for (const mutate of [
      body => { body.studentId = sibling; },
      body => { body.progress.automaticity.learnerId = sibling; },
      body => { body.progress.automaticity.events[0].learnerId = sibling; },
      body => { body.progress.automaticity.displacedEvents = [{ learnerId: sibling }]; },
      body => { body.progress.automaticity.facts[first.id].latest.learnerId = sibling; },
      body => { body.progress.automaticity.archive = { byFact: { [first.id]: { latest: { learnerId: sibling } } } }; },
      body => { body.progress.sessions[0].attempts[0].audit.learnerId = sibling; },
      body => { body.progress.sessions[0].attempts[0].audit.sessionId = uuid(90); },
      body => { body.progress.sessions[0].attempts[0].audit.id = uuid(91); },
    ]) {
      const body = JSON.parse(JSON.stringify(payload(baseline(), { legacy })));
      mutate(body);
      const result = await post(body);
      assert.ok(result.status >= 400, String(mutate));
      assert.ok(log.every(r => r.method === "GET"), String(mutate));
    }
  });
}

test("legacy full snapshots still reconcile and use the guarded update when no base revision was sent", async () => {
  const { log, state } = setup();
  const body = payload(baseline(), { legacy: true });
  delete body.progress.automaticity.archive;
  body.progress.automaticity.facts[second.id].everVerifiedAutomatic = false;
  const response = await post(body);
  assert.equal(response.body.ok, true, JSON.stringify(response));
  assert.equal(state.current.archive.answers, 40);
  assert.equal(state.current.facts[second.id].everVerifiedAutomatic, true);
  const updates = log.filter(r => r.method === "PATCH");
  assert.equal(updates.length, 1);
  assert.equal(updates[0].q.get("automaticity->>revision"), "eq.11");
  const changed = { ...state.current, revision: state.current.revision + 1 };
  state.race = changed;
  const stale = await post(body);
  assert.equal(stale.status, 409);
  assert.deepEqual(state.current, changed);
});
