import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import { createClient } from "@supabase/supabase-js";
import * as React from "react";
import * as runtime from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";

function compile(file, imports = {}) {
  const exports = {};
  const source = ts.transpileModule(readFileSync(new URL("../" + file, import.meta.url), "utf8"), {
    fileName: file, compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  vm.runInNewContext(source, { exports, require: key => imports[key], AbortController, Error, RangeError });
  return exports;
}

const pages = compile("lib/session-pages.ts");
const uuid = value => `00000000-0000-4000-8000-${String(value).padStart(12, "0")}`;
const owner = uuid(1), student = uuid(2), sibling = uuid(3);
const selected = `?ownerId=${owner}&studentId=${student}`;

// Exercise the actual Supabase query builder. The HTTP stub imposes a configurable
// row cap, deliberately ties session dates, and keeps another student's data nearby.
function setup({ cap = 1000, admin = true, fail = "" } = {}) {
  const log = [];
  const profiles = [{ id: owner, email: "owner@example.invalid" }, { id: uuid(4) }, { id: uuid(5) }];
  const students = [
    { id: student, owner_id: owner, display_name: "Sara", practice_sessions: [{ count: 21 }], facts: { "mul-2-3": { stage: "TRAINING" } } },
    { id: sibling, owner_id: owner, display_name: "Isaac", practice_sessions: [{ count: 1 }] },
    { id: uuid(6), owner_id: uuid(4), display_name: "Other family", practice_sessions: [{ count: 5 }] },
  ];
  const sessions = Array.from({ length: 22 }, (_, i) => ({
    id: uuid(100 + i), student_id: i === 21 ? sibling : student, operation: "mul",
    ended_at: `2026-10-${String(1 + Math.floor(i / 4)).padStart(2, "0")}T08:00:00.123456+00:00`,
  }));
  const attempts = sessions.flatMap((session, index) => Array.from({ length: 50 }, (_, i) => ({
    id: uuid(1000 + index * 50 + i), session_id: session.id, student_id: session.student_id, fact: "2 × 3",
    operation: "mul", answer_correct: !i, response_ms: 1234, heard: index === 21 ? "sibling" : "six",
    automaticity_audit: i ? null : { result: "INVALID", disputed: true },
  })));
  const service = createClient("https://db.example.invalid", "test", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async input => {
      const url = new URL(input), params = url.searchParams;
      const table = url.pathname.split("/").at(-1);
      const fields = params.get("select");
      log.push({ table, params, fields });
      if (fail === table) return Response.json({ message: "simulated failure" }, { status: 400 });
      let rows = { profiles, students, practice_sessions: sessions, attempts }[table].slice();
      for (const key of ["id", "owner_id", "student_id"]) {
        if (params.has(key)) rows = rows.filter(row => "eq." + row[key] === params.get(key));
      }
      if (params.has("deleted_at")) rows = rows.filter(row => !row.deleted_at);
      if (params.has("profiles.deleted_at")) rows = rows.filter(row => !profiles.find(p => p.id === row.owner_id)?.deleted_at);
      if (table === "practice_sessions") {
        assert.equal(params.get("order"), "ended_at.desc,id.asc");
        rows.sort((a,b) => b.ended_at.localeCompare(a.ended_at) || a.id.localeCompare(b.id));
        if (params.has("or")) {
          const [, date, id] = params.get("or").match(/^\(ended_at\.lt\.([^,]+),and\(ended_at\.eq\.\1,id\.gt\.([a-f0-9-]+)\)\)$/);
          rows = rows.filter(r => r.ended_at < date || (r.ended_at === date && r.id > id));
        }
      }
      if (table === "attempts") {
        assert.equal(params.get("order"), "created_at.asc,id.asc");
        const ids = params.get("session_id").slice(4,-1).split(",");
        rows = rows.filter(row => ids.includes(row.session_id));
      }
      const start = Number(params.get("offset") ?? 0), count = Math.min(cap, Number(params.get("limit") ?? cap));
      const data = rows.slice(start, start + count);
      return Response.json(data, { headers: { "content-range": `${start}-${start + data.length - 1}/${rows.length}` } });
    } },
  });
  const route = compile("app/api/users/route.ts", {
    "next/server": { NextResponse: Response },
    "../../../lib/admin-server": { requireAdmin: async () => admin ? {ok: true, service} : {ok: false, status: 403, error: "Forbidden"} },
    "../../../lib/session-pages": pages,
  });
  const get = async (query = "") => {
    const response = await route.GET({ nextUrl: new URL("https://app.example.invalid/api/users" + query) });
    assert.match(response.headers.get("Cache-Control"), /no-store/);
    return { status: response.status, body: await response.json() };
  };
  return { get, log, profiles, students, sessions, attempts };
}

test("account summaries and Manage never retrieve attempts, transcripts or scheduler snapshots", async () => {
  const { get, log } = setup({ cap: 1 });
  const { body } = await get();
  assert.equal(body.users.length, 3);
  assert.equal(body.users[0].studentCount, 2);
  assert.equal(body.users[0].sessionCount, 22);
  assert.equal(body.users[2].sessionCount, 0);
  assert.doesNotMatch(JSON.stringify(body), /Sara|Isaac|TRAINING/);
  assert.ok(log.filter(r => r.table === "students").every(r => !r.fields.includes("display_name") && r.fields.includes("(count)")));
  const result = await get("?ownerId=" + owner);
  assert.deepEqual(result.body.students.map(row => row.name), ["Sara", "Isaac"]);
  assert.equal(result.body.students[0].sessionCount, 21);
  assert.ok(log.every(r => ["students","profiles"].includes(r.table) && !/heard|automaticity/.test(r.fields)));
});

for (const cap of [1000, 137, 7]) test(`21 × 50 sessions survive a ${cap}-row cap, including ties and a new round between pages`, async () => {
  const { get, sessions, log } = setup({ cap });
  const first = await get(selected);
  assert.equal(first.status, 200);
  assert.equal(first.body.sessions.length, 10);
  assert.equal(first.body.sessions[0].id, uuid(120));
  assert.equal(first.body.sessions[0].attempts.length, 50);
  assert.equal(first.body.sessions[0].attempts[0].audit.disputed, true);
  assert.equal(first.body.reportProgress.facts["mul-2-3"].stage, "TRAINING");
  sessions.push({ id: uuid(999), student_id: student, ended_at: "2026-11-01T08:00:00Z" });
  const result = [...first.body.sessions];
  let cursor = first.body.nextCursor;
  while (cursor) {
    const { body, status } = await get(selected + "&cursor=" + encodeURIComponent(cursor));
    assert.equal(status, 200);
    result.push(...body.sessions);
    cursor = body.nextCursor;
  }
  assert.equal(result.length, 21);
  assert.equal(new Set(result.map(row => row.id)).size, 21);
  assert.equal(new Set(result.flatMap(row => row.attempts.map(a => a.id))).size, 1050);
  assert.ok(result.every(row => row.attempts.length === 50 && row.attempts.every(a => a.heard === "six")));
  assert.ok(log.filter(r => r.table === "attempts").every(r => r.params.get("student_id") === "eq." + student));
  assert.equal(log.filter(r => r.fields.includes("automaticity->facts")).length, 1);
});

test("history requires an active, matching owner and student on every page", async () => {
  const { get, students, profiles, log } = setup();
  assert.equal((await get("?studentId=" + student)).status, 400);
  assert.equal((await get(selected.replace(owner, uuid(4)))).status, 404);
  assert.equal((await get(selected + "&cursor=" + encodeURIComponent("2026-10-10T16:00:00Z|x,student_id.eq.any"))).status, 400);
  students[0].deleted_at = "2026-12-01";
  assert.equal((await get(selected)).status, 404);
  students[0].deleted_at = null;
  profiles[0].deleted_at = "2026-12-01";
  assert.equal((await get(selected)).status, 404);
  assert.equal((await get("?ownerId=" + owner)).body.students.length, 0);
  assert.ok(!log.some(r => ["practice_sessions", "attempts"].includes(r.table)));
  const denied = setup({ admin: false });
  for (const suffix of ["", "?ownerId=" + owner, selected]) assert.equal((await denied.get(suffix)).status, 403);
  assert.equal(denied.log.length, 0);
});

test("a failed attempt query is reported as a failure instead of a zero-question session", async () => {
  const { get } = setup({ fail: "attempts" });
  const { status, body } = await get(selected);
  assert.equal(status, 500);
  assert.equal(body.sessions, undefined);
  assert.match(body.error, /try again/i);
});

// Render the real keyed panels with controllable HTTP responses, including
// responses delivered after the initiating panel has already been closed.
function panelHarness() {
  const pending = [];
  const jsx = (type, props, key) => ({ type, props, key });
  let active;
  const { ManagedStudents } = compile("components/managed-students.tsx", {
    react: {
      useState: initial => active.useState(initial),
      useEffect: (fn, deps) => active.useEffect(fn, deps),
    },
    "react/jsx-runtime": { jsx, jsxs: jsx },
    "./history-progress": { HistoryProgress: "report" },
    "../lib/access-client": {
      accessRequest: (path, { signal }) => new Promise((resolve, reject) => pending.push({ path, signal, resolve, reject })),
    },
  });
  function mount({ type, props }) {
    const slots = [];
    let index = 0, updates = 0;
    const panel = {
      useState(initial) {
        const slot = slots[index++] ??= { value: initial };
        return [slot.value, value => {
          slot.value = typeof value === "function" ? value(slot.value) : value;
          updates++;
        }];
      },
      useEffect(fn, deps) {
        const slot = slots[index++] ??= {};
        if (deps.every((value, i) => slot.deps && slot.deps[i] === value)) return;
        slot.cleanup?.();
        slot.deps = deps;
        slot.cleanup = fn();
      },
      render() { index = 0; active = panel; return type(props); },
      close() { slots.forEach(slot => slot.cleanup?.()); },
      updates: () => updates,
    };
    return panel;
  }
  const controller = mount({ type: ManagedStudents, props: { owner: { id: owner }, renderSessions: sessions => sessions.length } });
  return { pending, controller, mount };
}
const nodes = node => !node?.props ? [] : [node, ...[node.props.children].flat(Infinity).flatMap(nodes)];
const click = (tree, title) => nodes(tree).find(node => node.type === "button" && node.props.children === title).props.onClick();
const flush = () => new Promise(resolve => setImmediate(resolve));

test("Admin waits for View history, pages only on demand, and never reports partial statistics", async () => {
  const { controller, pending, mount } = panelHarness();
  controller.render();
  assert.equal(pending[0].path, "/api/users?ownerId=" + owner);
  pending.shift().resolve({ students: [{ id: student, name: "Sara" }] });
  await flush();
  click(controller.render(), "View history");
  const child = nodes(controller.render()).find(n => n.key === student && typeof n.type === "function");
  const panel = mount(child);
  panel.render();
  assert.equal(pending.length, 1);
  assert.equal(pending[0].path, "/api/users" + selected);
  pending.shift().resolve({ sessions: [{ id: 3 }], nextCursor: "c1", reportProgress: { facts: {} } });
  await flush();
  const initial = panel.render();
  assert.equal(pending.length, 0);
  assert.ok(initial.props.reportPlaceholder);
  click(initial, "Show older sessions");
  panel.render();
  assert.ok(pending[0].path.endsWith("&cursor=c1"));
  pending.shift().resolve({ sessions: [{ id: 2 }], nextCursor: "c2" });
  await flush();
  panel.render().props.onOpenReport();
  panel.render();
  pending.shift().reject(new Error("Try again later"));
  await flush();
  const failed = panel.render();
  assert.equal(failed.props.reportPlaceholder.props.message, "Try again later");
  failed.props.reportPlaceholder.props.retry();
  panel.render();
  assert.ok(pending[0].path.endsWith("&cursor=c2"));
  pending.shift().resolve({ sessions: [{ id: 1 }], nextCursor: null });
  await flush();
  const complete = panel.render();
  assert.equal(complete.props.reportPlaceholder, null);
  assert.deepEqual(Array.from(complete.props.sessions, s => s.id), [3, 2, 1]);
  assert.ok(complete.props.progress.facts);
  assert.equal(pending.length, 0);
});

test("changing student closes pending reads and discards responses from the old profile", async () => {
  const { controller, pending, mount } = panelHarness();
  controller.render();
  pending.shift().resolve({ students: [{ id: student, name: "Sara" }, { id: sibling, name: "Isaac" }] });
  await flush();
  const select = key => {
    click(controller.render(), "View history");
    const child = nodes(controller.render()).find(n => n.key === key && typeof n.type === "function");
    const panel = mount(child);
    panel.render();
    return panel;
  };
  const first = select(student);
  first.close();
  assert.equal(pending[0].signal.aborted, true);
  const second = select(sibling);
  pending.shift().resolve({ sessions: [{ id: 3 }], nextCursor: null });
  pending.shift().resolve({ sessions: [{ id: 4 }], nextCursor: null });
  await flush();
  assert.equal(first.updates(), 0);
  assert.equal(second.render().props.sessions[0].id, 4);
});

test("an incomplete report hides partial metrics and the finished report keeps the chosen operation", () => {
  let rendered;
  const { HistoryProgress } = compile("components/history-progress.tsx", {
    react: React, "react/jsx-runtime": runtime, "../lib/cards": {}, "../lib/automaticity": {},
    "./mastery-progress": {}, "./fact-mastery-map": { FactMasteryMap: () => null },
    "../lib/practice-metrics": {},
    "../lib/progress-report": {
      reportOperations: { mul: "Multiplication", add: "Addition" }, reportLabels: {},
      progressNarrative: () => ["All sessions accounted for."],
      progressInsights: () => ({
        accuracy: { title: "Accuracy ready" }, speed: { title: "Speed ready" },
        focus: { title: "Check your recall", cards: [], showFacts: false },
      }),
      buildProgressReport: operation => {
        rendered = operation;
        return { facts: [], counts: {}, averageMs: null, accuracy: null, total: 121 };
      },
    },
  });
  const render = reportPlaceholder => renderToStaticMarkup(React.createElement(HistoryProgress, {
    initialTab: "report", initialOperation: "mul", name: "Sara", sessions: [], reportPlaceholder,
  }));
  const waiting = render("Loading full progress report…");
  assert.equal(rendered, undefined);
  assert.match(waiting, /Loading full progress report/);
  assert.doesNotMatch(waiting, /History accuracy/);
  assert.doesNotMatch(waiting, /Accuracy ready|Speed ready|Check your recall/);
  const ready = render(null);
  assert.equal(rendered, "mul");
  assert.match(ready, /All 121 multiplication facts/);
  assert.match(ready, /Accuracy ready/);
  assert.doesNotMatch(ready, /Practice these facts|Practice this fact/);
});
