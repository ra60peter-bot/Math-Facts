import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import assert from "node:assert/strict";
import { test } from "node:test";
import ts from "typescript";

const modules = new Map();
function load(name) {
  if (modules.has(name)) return modules.get(name);
  const source = fs.readFileSync(path.resolve(import.meta.dirname, "../lib", name + ".ts"), "utf8");
  const exports = {}; modules.set(name, exports);
  vm.runInNewContext(ts.transpileModule(source, {
    compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},
  }).outputText,{exports,Date,Intl,BigInt,require:dep=>load(dep.replace(/^\.\//,""))});
  return exports;
}
const A = load("automaticity"), {makeCards} = load("cards"), {compactProgress} = load("compact-progress");
const {reconcileProgress:merge} = load("reconcile-progress"), {rewardProgress} = load("learning-rewards");
const cards=makeCards("mul"), [a,b,c,d] = cards;
const base = Date.parse("2026-01-01T12:00:00Z"), day=86400000;
const fresh=()=>A.createAutomaticProgress("learner",cards,{},"UTC",()=>base);
function start(p,id,now) {
  return compactProgress(A.startAutomaticSession(p,{id,operation:"mul",cards,targetCount:10},()=>now,()=>0.3));
}
function answer(p,card,now,correct=true,flags={}) {
  const shown=A.presentQuestion(p,{kind:"question",fact:card,attemptKind:A.coldEligible(p,card,now)?"check":"assessment"},()=>now);
  return A.applyAttemptResult(shown,{presentationId:shown.session.current.id,correct,responseMs:1000,heard:"recognized",...flags},()=>now+1000);
}
function round(p,id,now,card,correct=true) {
  return A.endAutomaticSession(answer(start(p,id,now),card,now,correct),()=>now+2000);
}
const session=p=>({id:p.session.id,attempts:p.events.map(audit=>({id:audit.id,audit}))});
const total=p=>rewardProgress(p)[0].current;

test("offline rounds survive newer server progress without duplicating shared history or changing either input",()=>{
  const shared=round(fresh(),"both",base,a);
  const first=round(shared,"local-one",base+day,b);
  const second=round(first,"local-two",base+2*day,c);
  const remote=round(shared,"remote",base+3*day,d);
  const before=JSON.stringify([remote,second]);
  const merged=merge(remote,second,[session(second),session(first),session(first)]);
  assert.ok(merged.revision>remote.revision);
  assert.equal(total(merged),4);
  assert.equal(merged.session.id,"remote");
  assert.equal(merged.events.length,1);
  for (const [i,card] of [a,b,c,d].entries()) {
    assert.equal(merged.facts[card.id].latest.completedAt,base+i*day+1000);
  }
  assert.deepEqual(Array.from(merged.completions,e=>e.factId),[a.id,b.id,c.id,d.id]);
  assert.equal(merged.exposures.at(-1).factId,d.id);
  assert.equal(JSON.stringify([remote,second]),before);
  const again=merge(merged,second,[session(second),session(first)]);
  assert.equal(total(again),4);
  assert.equal(again.completions.length,4);
  assert.equal(again.exposures.length,4);
});

test("the latest result for the same ordered fact wins, independent of whole-snapshot clocks",()=>{
  const local=round(fresh(),"old-local",base,a,false);
  const remote=round(fresh(),"new-server",base+day,a,true);
  local.updatedAt=remote.updatedAt+day;
  const newer=merge(remote,local,[session(local)]);
  assert.equal(newer.facts[a.id].latest.correct,true);
  assert.equal(newer.facts[a.id].stage,"VERIFYING");
  assert.equal(total(newer),2);
  const reverse=merge(local,remote,[session(remote)]);
  assert.equal(reverse.facts[a.id].latest.correct,true);
  assert.equal(total(reverse),2);
  assert.equal(reverse.exposures.at(-1).at,base+day);
});

test("a recovered outbox reconstructs missing fact evidence from its own audits",()=>{
  const first=round(fresh(),"a",base,a,false);
  const second=round(first,"b",base+day,b);
  const remote=round(fresh(),"remote",base+day*2,c);
  const merged=merge(remote,remote,[session(second),session(first)]);
  assert.equal(merged.facts[a.id].stage,"TRAINING");
  assert.equal(merged.facts[b.id].stage,"VERIFYING");
  assert.equal(merged.facts[c.id].latest.sessionId,"remote");
  assert.equal(total(merged),3);
  assert.equal(merged.exposures.length,3);
  assert.equal(merged.completions.length,3);
  assert.equal(A.retryEligible(merged,a,base+day*3),false);
});

test("a recovered completed outbox advances an earlier synced checkpoint of that same round",()=>{
  const first=answer(start(fresh(),"interrupted",base),a,base);
  const last=A.endAutomaticSession(answer(first,b,base+3000),()=>base+6000);
  const pending={...session(last),endedAt:new Date(base+6000).toISOString()};
  const merged=merge(first,first,[pending]);
  assert.equal(merged.session.status,"ended");
  assert.equal(merged.session.endedAt,base+6000);
  assert.equal(merged.session.gradedCount,2);
  assert.equal(merged.session.current,null);
  assert.equal(merged.events.length,2);
  assert.equal(merged.facts[b.id].latest.correct,true);
  assert.equal(total(merged),2);
  assert.equal(total(merge(merged,first,[pending])),2);
});

test("a recovered outbox retains subsequent independent verification and ignores disputed speech",()=>{
  const first=round(fresh(),"a",base,a);
  const second=round(first,"b",base+day,a);
  const last=answer(start(second,"disputed",base+2*day),a,base+2*day,false,{disputed:true});
  const merged=merge(fresh(),fresh(),[session(last),session(second),session(first)]);
  assert.equal(total(merged),2);
  assert.equal(merged.facts[a.id].coldStreak,1);
  assert.equal(merged.facts[a.id].latest.sessionId,"b");
  assert.equal(merged.archive.answers,2);
  assert.equal(merged.archive.byFact[a.id].fast,1);
});

test("pending completed local practice keeps a different remote round resumable",()=>{
  const remote=answer(start(fresh(),"remote",base),a,base);
  const local=round(fresh(),"local",base+day,b);
  const merged=merge(remote,local,[session(local)]);
  assert.equal(merged.session.id,"remote");
  assert.equal(merged.session.status,"active");
  assert.equal(merged.session.gradedCount,1);
  assert.equal(merged.events[0].id,remote.events[0].id);
  assert.equal(total(merged),2);
});

test("an active dirty local round remains resumable even when the remote clock is ahead",()=>{
  const remote=round(fresh(),"remote",base+day,a);
  const local=answer(start(fresh(),"local",base),b,base);
  const merged=merge(remote,local,[]);
  assert.equal(merged.session.id,"local");
  assert.equal(merged.session.gradedCount,1);
  assert.equal(merged.events.length,1);
  assert.equal(merged.events[0].heard,"recognized");
  assert.equal(total(merged),2);
});

test("same-session fast-forward never reopens a finished round or rolls back answered prompts",()=>{
  const original=answer(start(fresh(),"same",base),a,base);
  const advanced=answer(original,b,base+3000);
  const completed=A.endAutomaticSession(advanced,()=>base+5000);
  const later=round(completed,"later",base+day,d);
  const stale={...original,updatedAt:base+4*day,revision:100};
  for(const [r,l] of [[advanced,stale],[original,advanced],[completed,stale]]) {
    const merged=merge(r,l,[]);
    assert.equal(merged.session.gradedCount,2);
    assert.equal(merged.events.length,2);
    assert.equal(total(merged),2);
    assert.equal(merged.session.status,r===completed?"ended":"active");
  }
  const merged=merge(later,stale,[]);
  assert.equal(merged.session.id,"later");
  assert.equal(total(merged),3);
});

test("an explicit dispute supersedes its previously synced wrong grade without a duplicate attempt",()=>{
  const shown=A.presentQuestion(start(fresh(),"same",base),{kind:"question",fact:a,attemptKind:"assessment"},()=>base);
  const submit=flags=>A.applyAttemptResult(shown,{presentationId:shown.session.current.id,correct:false,responseMs:1100,...flags},()=>base+1100);
  const wrong=submit({}),disputed=submit({disputed:true});
  wrong.revision+=20; // A conflict rebase can inflate server revisions.
  const merged=merge(wrong,disputed,[]);
  assert.equal(total(merged),0);
  assert.equal(merged.facts[a.id].latest,null);
  assert.equal(merged.events.length,1);
  assert.equal(merged.events[0].disputed,true);
  assert.equal(merged.completions.length,0);
  const stale=merge(merged,wrong,[]);
  assert.equal(stale.events[0].disputed,true);
  assert.equal(stale.completions.length,0);
  assert.equal(stale.facts[a.id].latest,null);
});

test("cross-student and mismatched session audits are refused",()=>{
  const remote=fresh(),local=round(fresh(),"local",base,a);
  assert.throws(()=>merge(remote,{...local,learnerId:"other"},[]),/different students/);
  const entry=session(local);
  assert.throws(()=>merge(remote,local,[{...entry,id:"different-id"}]),/Inconsistent/);
  entry.attempts[0].audit={...entry.attempts[0].audit,learnerId:"other"};
  assert.throws(()=>merge(remote,local,[entry]),/different students/);
});

test("displacing unfinished A with B keeps A open for its remaining answers and later acknowledgement",()=>{
  const left=answer(start(fresh(),"A",base),a,base);
  const right=answer(start(fresh(),"B",base+2000),b,base+2000);
  const server=merge(left,right,[]);
  assert.equal(server.session.id,"B");
  assert.equal(server.displacedEvents.length,1);
  assert.equal(server.displacedEvents[0].sessionId,"A");
  assert.equal(server.displacedEvents[0].heard,"");
  assert.ok(!server.archive?.sessionIds?.includes("A"));
  assert.equal(total(server),2);
  const completed=A.endAutomaticSession(answer(left,c,base+4000),()=>base+6000);
  const merged=merge(compactProgress(server),completed,[session(completed)]);
  assert.equal(merged.session.id,"B");
  assert.equal(merged.session.gradedCount,1);
  assert.equal(merged.displacedEvents.length,0);
  assert.equal(merged.archive.answers,2);
  assert.ok(merged.archive.sessionIds.includes("A"));
  assert.equal(merged.facts[c.id].stage,"VERIFYING");
  assert.equal(total(merged),3);
  assert.equal(total(merge(merged,completed,[session(completed)])),3);
  const outboxOnly=merge(server,server,[session(completed)]);
  assert.equal(outboxOnly.facts[c.id].stage,"VERIFYING");
  assert.equal(outboxOnly.displacedEvents.length,0);
  assert.equal(total(outboxOnly),3);
});

test("a displaced round can be resumed and swapped back repeatedly without duplicate recall or reward credit",()=>{
  const shared=round(fresh(),"shared",base,a);
  const left=answer(start(shared,"A",base+day),a,base+day);
  const right=answer(start(shared,"B",base+day+2000),b,base+day+2000);
  let server=merge(left,right,[]);
  for(let i=0;i<4;i++){
    server=merge(server,i%2?right:left,[]);
    assert.equal(total(server),3);
    assert.equal(A.getProgressSummary(server,cards).coldChecks,1);
    assert.equal(server.displacedEvents.length,1);
    assert.equal(server.events.length,1);
    assert.ok(!server.archive.sessionIds.includes("A"));
    assert.ok(!server.archive.sessionIds.includes("B"));
  }
});

test("the bounded displaced audit never seals an evicted round against a later complete delivery",()=>{
  const left=answer(start(fresh(),"A",base),a,base);
  let server=left;
  for(let i=1;i<=12;i++)server=merge(server,answer(start(fresh(),"B"+i,base+i*2000),b,base+i*2000),[]);
  assert.ok(server.displacedEvents.length<=8);
  assert.ok(!server.displacedEvents.some(e=>e.sessionId==="A"));
  assert.ok(!server.archive?.sessionIds?.includes("A"));
  const done=A.endAutomaticSession(answer(left,c,base+30000),()=>base+32000);
  const merged=merge(server,done,[session(done)]);
  assert.equal(merged.facts[c.id].stage,"VERIFYING");
  assert.equal(total(merged),total(server)+2);
  assert.equal(total(merge(merged,done,[session(done)])),total(merged));
});

test("a split continuation with a new session ID contributes only its distinct answers",()=>{
  const shared=answer(start(fresh(),"same",base),a,base);
  const remote=A.endAutomaticSession(answer(shared,b,base+3000),()=>base+5000);
  const local=A.endAutomaticSession(answer(shared,c,base+4000),()=>base+6000);
  assert.equal(remote.events[1].id,local.events[1].id);
  const audit={...local.events[1],id:"fresh-answer",sessionId:"split"};
  const split={id:"split",attempts:[{id:audit.id,audit}]};
  const merged=merge(remote,local,[split]);
  assert.equal(merged.facts[a.id].latest.sessionId,"same");
  assert.equal(merged.facts[b.id].latest.sessionId,"same");
  assert.equal(merged.facts[c.id].latest.sessionId,"split");
  assert.equal(total(merged),3);
  assert.equal(merged.events.length,2);
  assert.equal(merged.archive.answers,1);
  assert.equal(merged.completions.length,3);
  assert.equal(total(merge(merged,local,[split])),3);
});
