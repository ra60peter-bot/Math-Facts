import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import { webcrypto } from "node:crypto";

const empty = () => ({ states: {}, sessions: [], automaticity: null });
const plain = data => JSON.parse(JSON.stringify(data));
const wait = () => new Promise(resolve => setImmediate(resolve));
function device(server, storage = new Map(), denied = false) {
  const modules = new Map();
  const navigator = { onLine: true };
  const localStorage = {
    getItem: k => storage.get(k) ?? null, removeItem: k => storage.delete(k),
    setItem: (key,value) => { if (denied) throw Error("full"); storage.set(key,value); },
  };
  const calls = [], messages = [];
  const access = {
    getAccessToken: () => "student-grant",
    async accessRequest(path, options) {
      assert.equal(options.headers["X-Math-Access"], "student-grant");
      if (options.method !== "POST") return plain(server.data);
      const body = JSON.parse(options.body);
      calls.push(body);
      if (server.post) {
        const response = await server.post(body);
        if (response) return response;
      }
      const before = server.data.automaticity;
      if ((before?.revision ?? null) !== body.baseRevision) return { conflict: true };
      const patch = body.progress.automaticity;
      server.data.automaticity = plain(load("progress-checkpoint").applyCheckpointPatch(before,patch));
      server.data.automaticity.revision = Math.max(server.data.automaticity.revision,(body.baseRevision ?? 0)+1);
      for (const s of body.progress.sessions) server.rounds.set(s.id, s);
      Object.assign(server.data.states, body.progress.states);
      return {ok:true,revision:server.data.automaticity.revision};
    },
  };
  function load(name) {
    if (name === "access-client") return access;
    if (modules.has(name)) return modules.get(name);
    const source=fs.readFileSync(new URL("../lib/"+name+".ts",import.meta.url),"utf8");
    const exports={}; modules.set(name,exports);
    vm.runInNewContext(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,
      {exports,Date,Intl,navigator,localStorage,AbortSignal,crypto:webcrypto,require:n=>load(n.replace(/^\.\//,""))});
    return exports;
  }
  const sync = new (load("practice-sync").PracticeSync)("learner", msg=>messages.push(msg));
  const A=load("automaticity"), cards=load("cards").makeCards("mul");
  const drain=async()=>{ await wait();await load("cloud-progress").flushProgressWrites();await wait(); };
  function round(prev, index, time, name = webcrypto.randomUUID(), finish = true) {
    const card=cards[index];
    let p=A.startAutomaticSession(prev,{id:name,operation:"mul",cards,targetCount:10},()=>time);
    p=A.presentQuestion(p,{kind:"question",fact:card,attemptKind:"assessment"},()=>time);
    p=A.applyAttemptResult(p,{presentationId:p.session.current.id,correct:true,responseMs:800,heard:"six"},()=>time+800);
    if(finish)p=A.endAutomaticSession(p,()=>time+2000);
    p=load("compact-progress").compactProgress(p);
    const session={id:p.session.id,operation:"mul",startedAt:new Date(time).toISOString(),endedAt:new Date(time+2000).toISOString(),
      attempts:p.events.map(audit=>({id:audit.id,at:new Date(audit.completedAt).toISOString(),heard:audit.heard,responseMs:800,answerCorrect:true,fact:audit.factId,audit}))};
    return {p,session};
  }
  return {sync,round,navigator,storage,calls,messages,load,drain,cards};
}
function environment(){return {data:empty(),rounds:new Map()};}

test("a pending offline round survives reload and a second device writing a newer round",async()=>{
  const server=environment(),a=device(server), b=device(server);
  const one=await a.sync.open(empty()),two=await b.sync.open(empty());
  a.navigator.onLine=false;
  const first=a.round(one.automaticity,0,10000), second=b.round(two.automaticity,1,90000);
  a.sync.save(first.p,{},first.session);
  b.sync.save(second.p,{},second.session);
  await a.drain();await b.drain();
  assert.equal(server.rounds.size,1);
  const reopened=device(server,a.storage);
  const restored=await reopened.sync.open(empty());
  assert.equal(restored.pending.length,1);
  assert.equal(restored.automaticity.facts[a.cards[0].id].latest.correct,true);
  assert.equal(restored.automaticity.facts[b.cards[1].id].latest.correct,true);
  reopened.sync.sync();await reopened.drain();
  assert.equal(server.rounds.size,2);
  assert.equal(reopened.sync.pending.length,0);
  const next=device(server,a.storage);await next.sync.open(empty());next.sync.sync();await next.drain();
  assert.equal(next.calls.length,0);
  assert.equal(next.load("learning-rewards").rewardProgress(server.data.automaticity)[0].current,2);
});
test("an open second device rebases a stale revision, and sends only changed facts on future checkpoints",async()=>{
  const server=environment(),a=device(server),b=device(server);
  const aa=await a.sync.open(empty()),bb=await b.sync.open(empty());
  const first=a.round(aa.automaticity,0,10000),second=b.round(bb.automaticity,1,20000);
  a.sync.save(first.p,{},first.session);await a.drain();
  b.sync.save(second.p,{},second.session);await b.drain();
  assert.equal(b.calls.length,2);
  assert.equal(b.calls[1].baseRevision,first.p.revision);
  assert.deepEqual(Object.keys(b.calls[1].progress.automaticity.facts),[b.cards[1].id]);
  assert.equal(server.rounds.size,2);
  assert.equal(server.data.automaticity.facts[a.cards[0].id].latest.correct,true);
  const third=b.round(server.data.automaticity,2,30000);
  b.sync.save(third.p,{},third.session);await b.drain();
  assert.equal(server.rounds.size,3);
  assert.equal(b.calls.at(-1).progress.sessions.length,1);
  assert.equal(b.load("learning-rewards").rewardProgress(server.data.automaticity)[0].current,3);
});
test("a save during an in-flight upload cannot be cleared by the first acknowledgement",async()=>{
  const server=environment(),d=device(server);
  let release;
  const block=new Promise(resolve=>{release=resolve;});
  server.post=async()=>{await block;};
  const start=await d.sync.open(empty());
  const first=d.round(start.automaticity,0,10000),second=d.round(first.p,2,20000);
  d.sync.save(first.p,{},first.session);await wait();
  d.sync.save(second.p,{},second.session);await wait();
  release();await d.drain();
  assert.equal(d.calls.length,2);
  assert.deepEqual(d.calls[1].progress.sessions.map(s=>s.id),[second.session.id]);
  assert.equal(server.rounds.size,2);
  assert.equal(d.sync.pending.length,0);
});
test("unavailable persistent storage still uploads and network failure retains pending work",async()=>{
  const server=environment(),d=device(server,new Map(),true);
  const init=await d.sync.open(empty()),r=d.round(init.automaticity,3,10000);
  server.post=async()=>{throw Error("interrupted");};
  d.sync.save(r.p,{},r.session);
  await assert.rejects(d.drain(),/interrupted/);
  assert.equal(d.sync.pending.length,1);assert.match(d.messages.at(-1),/Stay on this page/);
  server.post=null;d.sync.sync();await d.drain();
  assert.equal(server.rounds.size,1);assert.equal(d.sync.pending.length,0);
  assert.equal(d.messages.at(-1),"");
});
test("legacy migration keeps an older active round, rejects sibling snapshots, and excludes old uploaded sessions",async()=>{
  const server=environment(),d=device(server);
  const init=await d.sync.open(empty()),old=d.round(init.automaticity,0,10000,undefined,false);
  const newer=d.round(init.automaticity,1,90000);
  const restore=d.load("practice-sync").restoreCheckpoint;
  const cloud={...empty(),automaticity:newer.p};
  d.load("cloud-progress").rememberUploadedSessions("learner",["deleted"]);
  const saved=restore("learner",undefined,{...empty(),automaticity:old.p,sessions:[{id:"deleted",attempts:[]}]},cloud);
  assert.equal(saved.automaticity.session.id,old.p.session.id);
  assert.equal(saved.pending.length,0);
  assert.throws(()=>restore("sibling",undefined,{...empty(),automaticity:old.p},cloud),/different student/);
  const alien={...old.p,learnerId:"sibling"};
  d.sync.save(alien,{},old.session);await d.drain();
  assert.equal(d.calls.length,0);
});
test("shared round branches retain the common answer once and save conflicting answers under fresh IDs",async()=>{
  const server=environment(),d=device(server);
  const init=await d.sync.open(empty()),r=d.round(init.automaticity,0,10000);
  const second=d.round(init.automaticity,2,20000).session.attempts[0];
  const local={...r.session,attempts:[r.session.attempts[0],second]};
  const split=d.load("progress-checkpoint").splitDivergedRound(local,r.session);
  assert.equal(split.attempts.length,1);
  assert.equal(split.attempts[0].fact,second.fact);
  assert.notEqual(split.id,local.id);assert.notEqual(split.attempts[0].id,second.id);
  assert.equal(split.attempts[0].audit.sessionId,split.id);
  assert.equal(d.load("progress-checkpoint").splitDivergedRound(r.session,r.session),null);
});

test("a pre-release tab can leave another pending round after migration without losing the current checkpoint",async()=>{
  const server=environment(),d=device(server);
  const init=await d.sync.open(empty());
  const first=d.round(init.automaticity,0,10000);
  d.sync.save(first.p,{},first.session);await d.drain();
  const olderTab=d.round(init.automaticity,1,20000);
  const legacy={...empty(),automaticity:olderTab.p,sessions:[olderTab.session]};
  const key="math-facts-web-local-progress:learner";
  d.storage.set(key,JSON.stringify(legacy));
  const next=device(server,d.storage);
  const saved=await next.sync.open(legacy);
  assert.equal(d.storage.has(key),false);
  assert.equal(saved.pending.length,1);
  assert.ok(saved.automaticity.facts[d.cards[0].id].latest);
  assert.ok(saved.automaticity.facts[d.cards[1].id].latest);
  const retry=device(server,d.storage);await retry.sync.open(empty());
  retry.sync.sync();await retry.drain();
  assert.equal(server.rounds.size,2);
  assert.equal(retry.load("learning-rewards").rewardProgress(server.data.automaticity)[0].current,2);
});

test("conflicting answers to a shared round survive a failed split upload and a reload",async()=>{
  const server=environment(),d=device(server);
  const init=await d.sync.open(empty());
  const first=d.round(init.automaticity,0,10000);
  const other=d.round(init.automaticity,1,15000,first.session.id);
  d.sync.save(first.p,{},first.session);await d.drain();
  server.post=async body=>{
    if (body.progress.sessions[0].id===first.session.id) return {diverged:[first.session]};
    throw Error("disconnected after split");
  };
  d.sync.save(other.p,{},other.session);
  await assert.rejects(d.drain(),/disconnected after split/);
  const replacement=d.sync.pending[0];
  assert.notEqual(replacement.id,first.session.id);
  server.post=null;
  const retry=device(server,d.storage);
  const saved=await retry.sync.open(empty());
  assert.equal(saved.pending[0].id,replacement.id);
  retry.sync.sync();await retry.drain();
  assert.equal(server.rounds.size,2);
  assert.equal(server.rounds.get(replacement.id).attempts[0].fact,d.cards[1].id);
  assert.equal(retry.load("learning-rewards").rewardProgress(server.data.automaticity)[0].current,2);
});
