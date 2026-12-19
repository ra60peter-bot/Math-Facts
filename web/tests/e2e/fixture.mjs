import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { resolve, sep } from "node:path";
import { chromium } from "playwright-core";

// An unroutable test origin. Every request is intercepted, including reloads.
// No user browser profile, app server or Supabase connection is used.
const origin = "https://practice.example.invalid";
const web = resolve(import.meta.dirname, "../..");
const home = resolve(web, ".next/server/app/index.html");
const chunks = resolve(web, ".next/static");
export const learnerA = "00000000-0000-4000-8000-000000000001";
export const learnerB = "00000000-0000-4000-8000-000000000002";
const account = "00000000-0000-4000-8000-000000000003";

export async function startBrowser() {
  assert.ok(existsSync(home), "First build the production web app. See BROWSER-TESTS.md.");
  if (process.env.QA_BROWSER) return chromium.launch({ channel: process.env.QA_BROWSER });
  if (existsSync(chromium.executablePath())) return chromium.launch();
  return chromium.launch({ channel: "chrome", headless: true });
}

function history() {
  return Array.from({ length: 21 }, (_, i) => {
    const start = Date.UTC(2026, 1, 21 - i, 12);
    return {
      id: "11111111-1111-4111-8111-" + String(i).padStart(12, "0"),
      operation: "mul", startedAt: new Date(start).toISOString(), endedAt: new Date(start + 300000).toISOString(),
      attempts: Array.from({ length: 50 }, (_, j) => {
        const correct = j % 2 === 0;
        return {
          id: "22222222-2222-4222-8222-" + String(i * 50 + j).padStart(12, "0"),
          at: new Date(start + j * 5000).toISOString(),
          operation: "mul", fact: correct ? "2 × 3" : "4 × 5", correct, answerCorrect: correct,
          heard: correct ? "six" : "No answer within 5 seconds", responseMs: correct ? 1000 : 5000,
        };
      }),
    };
  });
}

function historyPage(sessions, query) {
  if (query.has("ids")) {
    const ids = query.get("ids").split(",");
    return { sessions: sessions.filter(row => ids.includes(row.id)), nextCursor: null };
  }
  const start = Number(query.get("cursor") || 0);
  return {
    sessions: sessions.slice(start, start + 10),
    nextCursor: start + 10 < sessions.length ? String(start + 10) : null,
    reportProgress: null,
  };
}

function mockApi(role) {
  const profile = { id: account, displayName: "QA Parent", role, email: "parent@example.invalid", status: "active" };
  const students = [learnerA, learnerB].map((id, i) => ({
    id, ownerId: account, name: i ? "Test Bo" : "Test Ada", sessionCount: i ? 0 : 21,
    createdAt: "2026-01-01T12:00:00Z",
  }));
  const snapshots = new Map();
  const rounds = new Map([[learnerA, history()], [learnerB, []]]);
  const api = {
    rounds, uploads: [], completed: [], requests: [], pauseSnapshot: null, failUploads: false,
    async handle(request) {
      const { pathname, searchParams: query } = new URL(request.url());
      const body = request.postDataJSON();
      const method = request.method();
      api.requests.push({ pathname, query, method });
      const id = query.get("studentId") ?? body?.studentId;
      const grant = { token: "synthetic-grant", profile, mode: "owner" };
      switch (pathname) {
        case "/api/access":
          if (body?.action === "resume") return { session: role === "admin" ? grant : null };
          if (body?.action === "student") return { ...grant, mode: "student", student: students.find(s => s.id === id) };
          if (body?.action === "login") {
            assert.equal(body.email, profile.email);
            assert.equal(body.password, "synthetic-password");
            return grant;
          }
          if (body?.action === "lock") return { ok: true };
          if (method === "GET") return { profile, students };
          break;
        case "/api/students":
          if (method === "GET") return { students };
          break;
        case "/api/recently-deleted":
          if (method === "GET") return { entries: [] };
          break;
        case "/api/users":
          assert.equal(role, "admin");
          assert.equal(method, "GET");
          if (id) return historyPage(rounds.get(id), query);
          if (query.has("ownerId")) return { students };
          return { users: [{ ...profile, studentCount: 2, sessionCount: 21, students: [] }] };
        case "/api/progress": {
          assert.ok(rounds.has(id), "A progress request requires a selected learner");
          const saved = snapshots.get(id) ?? { states: {}, automaticity: null, sessions: [] };
          if (method === "POST") {
            api.uploads.push(body);
            assert.equal(body.progress.automaticity.learnerId, id);
            if (api.failUploads) return null;
            if ((saved.automaticity?.revision ?? null) !== body.baseRevision) return { conflict: true };
            const delta = body.progress.automaticity;
            const revision = Math.max(delta.revision, (body.baseRevision ?? 0) + 1);
            const facts = { ...saved.automaticity?.facts, ...delta.facts };
            const automaticity = { ...saved.automaticity, ...delta, facts, revision };
            snapshots.set(id, { ...saved, automaticity, states: { ...saved.states, ...body.progress.states } });
            for (const session of body.progress.sessions) {
              api.completed.push(session.id);
              const records = rounds.get(id);
              if (!records.some(s => s.id === session.id)) records.unshift(session);
            }
            return { ok: true, revision };
          }
          if (query.has("snapshot")) {
            await api.pauseSnapshot?.(id);
            return saved;
          }
          if (query.has("mappings")) return { mappings: {} };
          if (query.has("manifest")) return { ids: rounds.get(id).map(s => s.id) };
          if (query.has("history")) return historyPage(rounds.get(id), query);
          break;
        }
      }
      throw Error("Unexpected test request " + method + " " + pathname);
    },
  };
  return api;
}

// Supply microphone events at the browser API boundary. The production parser,
// presentation clock, grading, persistence, and buttons all run unmodified.
function syntheticSpeech({ confirmed }) {
  localStorage.setItem("math-facts-voice-mode-v1", "browser");
  if (!localStorage.getItem("math-facts-comfort-v1")) {
    localStorage.setItem("math-facts-comfort-v1", JSON.stringify({ motion: false, celebrationSound: false }));
  }
  if (confirmed) localStorage.setItem("math-facts-microphone-confirmed-v1", "true");
  const mic = { current: null };
  window.SpeechRecognition = window.webkitSpeechRecognition = class {
    start() {
      mic.current = this;
      queueMicrotask(() => {
        this.onstart?.();
        this.onaudiostart?.();
      });
    }
    stop() { this.onend?.(); }
    abort() { if (mic.current === this) mic.current = null; }
  };
  window.testSpeech = ({ text, error, final }) => {
    const current = mic.current;
    if (!current) throw Error("The microphone is not listening.");
    if (error) return current.onerror({ error });
    current.onsoundstart?.();
    current.onspeechstart?.();
    const result = Object.assign([{ transcript: text, confidence: 1 }], { isFinal: final });
    current.onresult({ results: [result], resultIndex: 0 });
  };
}

export async function launch(t, browser, { role = "user", confirmed = true, width = 1280, height = 720 } = {}) {
  const context = await browser.newContext({
    viewport: { width, height }, locale: "en-US", timezoneId: "UTC", serviceWorkers: "block",
    permissions: [], reducedMotion: "reduce",
  });
  const errors = [], api = mockApi(role);
  t.after(async () => {
    await context.close();
    assert.deepEqual(errors, [], "Browser errors or unexpected requests");
  });
  await context.addInitScript(syntheticSpeech, { confirmed });
  await context.route("**/*", async route => {
    const request = route.request();
    const url = new URL(request.url());
    try {
      assert.equal(url.origin, origin, "The browser test must never use a real backend");
      if (url.pathname === "/") return await route.fulfill({ path: home, contentType: "text/html; charset=utf-8" });
      if (url.pathname.startsWith("/_next/static/")) {
        const file = resolve(chunks, url.pathname.slice("/_next/static/".length));
        assert.ok(file.startsWith(chunks + sep));
        return await route.fulfill({ path: file });
      }
      if (url.pathname.startsWith("/api/")) {
        const json = await api.handle(request);
        if (json === null) return await route.abort("connectionfailed");
        return await route.fulfill({ json, headers: { "Cache-Control": "no-store" } });
      }
      // Prefetched Next routes, the manifest and favicons are irrelevant to
      // this isolated single-page exercise. Do not forward them to the network.
      await route.fulfill({ status: 204 });
    } catch (e) {
      if (!request.frame().page().isClosed()) errors.push(e.message);
      await route.abort().catch(() => {});
    }
  });
  const page = await context.newPage();
  page.setDefaultTimeout(7000);
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(origin);
  await page.getByRole("heading", { name: "Students", exact: true }).waitFor();
  return { api, page, context };
}

export const button = (page, name) => page.getByRole("button", { name });
export const choose = (page, name, label) => page.getByRole("combobox", { name }).selectOption({ label });
export const begin = async page => {
  await button(page, /QA Parent.*Password required/i).click();
  await page.getByLabel("Password", { exact: true }).fill("synthetic-password");
  await button(page, "Open owner controls").click();
  await button(page, /Practice$/).click();
  await button(page, /^Start practice/).waitFor();
};
export const listen = page => page.getByText(/Listening.*say your answer/i).waitFor();
export function say(page, text, final = true) {
  return page.evaluate(input => window.testSpeech(input), { text, final });
}
export function speechError(page, error) {
  return page.evaluate(input => window.testSpeech(input), { error });
}
