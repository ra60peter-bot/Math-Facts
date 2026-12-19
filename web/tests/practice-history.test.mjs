import { test } from "node:test";
import { readFileSync } from "node:fs";
import { strict as assert } from "node:assert";
import vm from "node:vm";
import ts from "typescript";
import { createClient } from "@supabase/supabase-js";

function load(name, imports = {}, globals = {}) {
  const exports = {};
  const source = readFileSync(new URL(`../lib/${name}.ts`, import.meta.url), "utf8");
  vm.runInNewContext(ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, { ...globals, require: path => imports[path], Error, RangeError, exports });
  return exports;
}
const pages = load("session-pages");
const { readHistoryManifest, readMissingSessions } = load("history-manifest", { "./session-pages": pages });
const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const student = uuid(1);
const sibling = uuid(2);
const idList = n => Array.from({ length: n }, (_, i) => uuid(100 + i));
const session = id => ({ id, attempts: [{ id, heard: "six", responseMs: 780 }] });

// Minimal async IndexedDB surface used by the history cache. Reads complete
// before their transaction so a page can be conditionally committed.
function localCache() {
  const records = new Map();
  let failWrites = false;
  const IDBKeyRange = { bound: (from, to) => ({ from, to }) };
  const indexedDB = {
    open(name) {
      assert.equal(name, "auto-math-facts-history");
      const open = { result: {
        close() {},
        transaction(storeName, mode) {
          assert.equal(storeName, "history");
          const next = new Map(records);
          const reads = [];
          const store = {
            get(key) {
              const request = { result: structuredClone(next.get(JSON.stringify(key))) };
              reads.push(request);
              return request;
            },
            getAll({ from, to }) {
              assert.equal(from[0], to[0]);
              const rows = Array.from(next.entries()).filter(([key]) => JSON.parse(key)[0] === from[0]);
              const request = { result: rows.map(([, value]) => structuredClone(value)) };
              reads.push(request);
              return request;
            },
            put(value, key) { next.set(JSON.stringify(key), structuredClone(value)); },
            delete(key) { next.delete(JSON.stringify(key)); },
          };
          const tx = { objectStore: () => store };
          queueMicrotask(() => {
            for (const request of reads) request.onsuccess?.();
            if (mode === "readwrite") {
              if (failWrites) { tx.onabort(); return; }
              records.clear();
              next.forEach((value, key) => records.set(key, value));
            }
            tx.oncomplete();
          });
          return tx;
        },
      } };
      queueMicrotask(() => open.onsuccess());
      return open;
    },
  };
  return { globals: { indexedDB, IDBKeyRange }, records, blockWrites: () => { failWrites = true; } };
}

function setup({ storage = true } = {}) {
  const cache = localCache(), navigator = { onLine: true }, calls = [];
  const server = { ids: idList(21), fail: null, beforeResponse: null };
  async function accessRequest(path, { signal }) {
    const { searchParams: query } = new URL(path, "https://example.invalid");
    calls.push(query);
    assert.equal(query.get("studentId"), student);
    if (server.fail?.(query)) throw new Error("Request denied or failed");
    if (query.has("manifest")) {
      const manifest = { ids: server.ids.slice() };
      await server.beforeManifest?.();
      return manifest;
    }
    assert.equal(query.get("history"), "1");
    const start = Number(query.get("cursor") ?? 0);
    const ids = query.get("ids")?.split(",") ?? server.ids.slice(start, start + 10);
    const page = { sessions: ids.filter(id => server.ids.includes(id)).map(session),
      nextCursor: !query.has("ids") && start + 10 < server.ids.length ? String(start + 10) : null };
    await server.beforeResponse?.(query, signal, page);
    return page;
  }
  const client = load("practice-history", {
    "./access-client": { accessRequest },
    "./session-pages": pages,
  }, { ...(storage && cache.globals), navigator });
  return { ...client, cache, calls, server, navigator };
}

test("first load uses bounded cursors, subsequent loads use only a manifest and any missing IDs", async () => {
  const { loadPracticeHistory, server, calls, cache } = setup();
  const initial = await loadPracticeHistory(student);
  assert.deepEqual(Array.from(initial, s => s.id), server.ids);
  assert.deepEqual(calls.map(q => q.get("cursor")), [null, null, "10", "20"]);
  assert.equal(cache.records.size, 22);
  calls.length = 0;
  await loadPracticeHistory(student);
  assert.deepEqual(calls.map(q => q.get("manifest")), ["1"]);
  calls.length = 0;
  const dropped = server.ids.splice(2, 1)[0];
  server.ids.unshift(uuid(1000));
  server.ids.splice(14, 0, uuid(2000));
  const updated = await loadPracticeHistory(student);
  assert.deepEqual(Array.from(updated, s => s.id), server.ids);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].get("ids").split(","), [uuid(1000), uuid(2000)]);
  assert.equal(cache.records.has(JSON.stringify([student, dropped])), false);
});

test("offline reads use only this learner's complete cache, including local and cloud deletions", async () => {
  const { loadPracticeHistory, forgetHistorySession, server, navigator, calls } = setup();
  await loadPracticeHistory(student);
  server.ids.pop();
  await loadPracticeHistory(student);
  const removed = server.ids.shift();
  await forgetHistorySession(student, removed);
  navigator.onLine = false;
  calls.length = 0;
  const offline = await loadPracticeHistory(student);
  assert.deepEqual(Array.from(offline, s => s.id), server.ids);
  await assert.rejects(loadPracticeHistory(sibling), /Reconnect/);
  assert.equal(calls.length, 0);
});

test("an interruption leaves reusable pages, never a partial ranking or a stale authorization fallback", async () => {
  const { loadPracticeHistory, server, navigator, calls } = setup();
  server.fail = query => query.get("cursor") === "10";
  await assert.rejects(loadPracticeHistory(student), /Request denied/);
  navigator.onLine = false;
  await assert.rejects(loadPracticeHistory(student), /Reconnect/);
  navigator.onLine = true;
  server.fail = null;
  calls.length = 0;
  assert.equal((await loadPracticeHistory(student)).length, 21);
  assert.deepEqual(calls.slice(1).flatMap(q => q.get("ids").split(",")), server.ids.slice(10));
  server.fail = () => true;
  await assert.rejects(loadPracticeHistory(student), /Request denied/);
});

test("an aborted or mismatched response cannot complete the manifest", async () => {
  const { loadPracticeHistory, server, navigator } = setup();
  const request = new AbortController();
  server.beforeResponse = (_, signal) => { assert.equal(signal, request.signal); request.abort(); };
  await assert.rejects(loadPracticeHistory(student, request.signal), { name: "AbortError" });
  server.beforeResponse = (_, __, page) => { page.sessions[0].id = uuid(9001); };
  await assert.rejects(loadPracticeHistory(student), /Reconnect/);
  navigator.onLine = false;
  await assert.rejects(loadPracticeHistory(student), /Reconnect/);
});

test("a deletion that races a download cannot be undone by the stale result", async () => {
  const { loadPracticeHistory, forgetHistorySession, server, navigator } = setup();
  server.ids = idList(2);
  await loadPracticeHistory(student);
  server.ids.unshift(uuid(7));
  server.beforeResponse = async () => { await forgetHistorySession(student, server.ids[0]); };
  await assert.rejects(loadPracticeHistory(student), /Reconnect/);
  navigator.onLine = false;
  assert.deepEqual(Array.from(await loadPracticeHistory(student), s => s.id), idList(2));
});

test("a locally deleted session cannot reappear when an older manifest arrives on a fully cached load", async () => {
  const { loadPracticeHistory, forgetHistorySession, server, navigator } = setup();
  server.ids = idList(2);
  await loadPracticeHistory(student);
  server.beforeManifest = () => forgetHistorySession(student, server.ids[0]);
  await assert.rejects(loadPracticeHistory(student), /Reconnect/);
  navigator.onLine = false;
  assert.deepEqual(Array.from(await loadPracticeHistory(student), s => s.id), idList(2).slice(1));
});

test("the online reader still works with storage denied or quota exhausted", async () => {
  for (const storage of [false, true]) {
    const { loadPracticeHistory, cache, navigator } = setup({ storage });
    cache.blockWrites();
    assert.equal((await loadPracticeHistory(student)).length, 21);
    navigator.onLine = false;
    await assert.rejects(loadPracticeHistory(student), /Reconnect/);
  }
});

test("an empty authoritative manifest removes all prior records and remains valid offline", async () => {
  const { loadPracticeHistory, server, navigator, cache } = setup();
  await loadPracticeHistory(student);
  server.ids = [];
  assert.equal((await loadPracticeHistory(student)).length, 0);
  assert.equal(cache.records.size, 1);
  navigator.onLine = false;
  assert.equal((await loadPracticeHistory(student)).length, 0);
});

test("server manifest and targeted retrieval use the authorized student and validate IDs", async () => {
  const ids = idList(21), calls = [];
  const service = createClient("https://example.invalid", "test", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async input => {
      const { pathname, searchParams: q } = new URL(input);
      calls.push(q);
      assert.equal(q.get("student_id"), "eq." + student);
      const attempts = pathname.endsWith("/attempts");
      const requested = q.get(attempts ? "session_id" : "id")?.slice(4, -1).split(",") ?? ids;
      const rows = ids.filter(id => requested.includes(id)).map(id => attempts ? { id, session_id: id } : { id });
      const from = Number(q.get("offset"));
      return Response.json(rows.slice(from, from + 5), { headers: { "content-range": `${from}-${Math.min(from+4,rows.length-1)}/${rows.length}` } });
    } },
  });
  const manifest = await readHistoryManifest(service, student);
  assert.deepEqual(Array.from(manifest.ids), ids);
  assert.equal(calls.length, 5);
  assert.ok(calls.every(q => q.get("select") === "id" && q.get("order") === "ended_at.desc,id.asc"));
  const wanted = [ids[1], ids[19]];
  const selection = await readMissingSessions(service, student, [...wanted, sibling].join(","));
  assert.deepEqual(Array.from(selection.sessions, s => s.id), wanted);
  assert.ok(selection.sessions.every(s => s.attempts.length === 1));
  assert.equal(selection.nextCursor, null);
  assert.equal(calls.length, 7);
  for (const invalid of ["", "invalid", ids.join(","), [ids[0],ids[0]].join(",")]) {
    await assert.rejects(readMissingSessions(service, student, invalid), RangeError);
  }
  assert.equal(calls.length, 7);
});

test("all three progress history requests enforce the grant before reading a student's data", async () => {
  let authorized = false;
  const calls = [];
  const loadRows = kind => async (service, id, arg) => {
    calls.push({ kind, service, id, arg });
    return { kind };
  };
  const { GET } = load("../app/api/progress/route", {
    "next/server": { NextResponse: Response },
    "../../../lib/access-server": { requireStudentAccess: async (_request, id) => {
      if (!authorized || id !== student) throw new Error("No access");
      return { service: "granted" };
    } },
    "../../../lib/history-manifest": { readHistoryManifest: loadRows("manifest"), readMissingSessions: loadRows("missing") },
    "../../../lib/session-pages": { readSessionPage: loadRows("history") },
  });
  const request = (id, args) => GET({ nextUrl: new URL(`https://app.example.invalid/api/progress?studentId=${id}&${args}`) });
  const params = ["manifest=1", "history=1&cursor=c1", "history=1&ids=" + uuid(5)];
  for (const query of params) assert.equal((await request(student, query)).status, 403);
  authorized = true;
  for (const query of params) assert.equal((await request(sibling, query)).status, 403);
  assert.equal(calls.length, 0);
  for (const query of params) {
    const response = await request(student, query);
    assert.equal(response.status, 200);
    assert.match(response.headers.get("Cache-Control"), /no-store/);
  }
  assert.deepEqual(calls.map(row => row.kind), ["manifest", "history", "missing"]);
  assert.deepEqual(calls.map(row => row.arg), [undefined, "c1", uuid(5)]);
  assert.ok(calls.every(row => row.service === "granted" && row.id === student));
});
