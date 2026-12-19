import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import ts from "typescript";
import * as React from "react";
import * as jsx from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";

const modules = new Map();
function load(name) {
  const file = path.resolve(import.meta.dirname, "..", name);
  if (modules.has(file)) return modules.get(file);
  const exports = {};
  modules.set(file, exports);
  const code = ts.transpileModule(fs.readFileSync(file, "utf8"), {
    fileName: file, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  vm.runInNewContext(code, { exports, Date, Intl, BigInt,
    require: key => key === "react" ? React : key === "react/jsx-runtime" ? jsx : load(path.resolve(path.dirname(file),key+".ts")) });
  return exports;
}
const A = load("lib/automaticity.ts");
const { compactProgress } = load("lib/compact-progress.ts");
const { reconcileProgress } = load("lib/reconcile-progress.ts");
const { makeCards, answerFor } = load("lib/cards.ts");
const { dailyChallenge } = load("lib/daily-challenge.ts");
const { achievementProgress } = load("lib/achievements.ts");
const { LearningChallenge, ChallengeResult } = load("components/learning-challenge.tsx");
const { Achievements } = load("components/achievements.tsx");
const cards = makeCards("mul");
const all = ["mul","sub","add"].flatMap(makeCards);
const base = Date.parse("2026-04-01T06:50:00Z"), day = 86400000;
const fresh = (id = "learner", zone = "UTC") => A.createAutomaticProgress(id, all, {}, zone, () => base);
const ids = plan => Array.from(plan.cards, c => c.id).sort();
const score = (saved, history=[], operation="mul") => Object.fromEntries(achievementProgress(operation, history, saved).map(item=>[item.id,item]));
function play(progress, now=base, operation="mul", count=10, id="challenge", extra={}) {
  const plan = dailyChallenge(progress, operation, now);
  let p=A.startAutomaticSession(progress,{operation,id,targetCount:10,cards:plan.cards,challengeKey:plan.key,...extra},()=>now,()=>.12);
  for(let i=0;i<count;i++){
    const selection=A.selectNextQuestion(p,plan.cards,()=>now,()=>.42);
    assert.equal(selection.kind,"question");
    p=A.presentQuestion(p,selection,()=>now);
    now+=1000;
    p=A.applyAttemptResult(p,{presentationId:p.session.current.id,correct:true,responseMs:1000},()=>now);
    p=compactProgress(p);
  }
  return A.endAutomaticSession(p,()=>now);
}

test("challenge choices are stable and respect operation, learner, local date and answer variety",()=>{
  const p=fresh("A","America/Los_Angeles"), dayOne=dailyChallenge(p,"mul",base);
  assert.equal(dayOne.cards.length,5);
  assert.equal(new Set(dayOne.cards.map(answerFor)).size,5);
  assert.equal(dayOne.mix.new,5);
  assert.deepEqual(ids(dayOne),ids(dailyChallenge(p,"mul",base+1000)));
  assert.notDeepEqual(ids(dayOne),ids(dailyChallenge(fresh("B","America/Los_Angeles"),"mul",base)));
  const midnight=dailyChallenge(p,"mul",base+11*60*1000);
  assert.notEqual(midnight.key,dayOne.key);
  assert.notDeepEqual(ids(midnight),ids(dayOne));
  for(const operation of ["mul","add","sub"]) {
    const plan=dailyChallenge(p,operation,base);
    assert.ok(plan.cards.every(card=>card.operation===operation));
    assert.equal(new Set(ids(plan)).size,5);
  }
});

test("challenge mixes due, weak, and new facts without disclosing a prompt before the check",()=>{
  const p=fresh();
  Object.assign(p.facts["mul-2-3"],{stage:"VERIFYING",dueAt:base-1000});
  Object.assign(p.facts["mul-3-2"],{stage:"VERIFYING",dueAt:base-1000});
  Object.assign(p.facts["mul-9-7"],{stage:"TRAINING",latest:{result:"WRONG_OR_ASSISTED",responseMs:1200}});
  p.exposures.push({factId:"mul-3-2",date:A.practiceDate(base,"UTC"),at:base-10,kind:"prompt"});
  const plan=dailyChallenge(p,"mul",base);
  assert.ok(ids(plan).includes("mul-2-3"));assert.ok(!ids(plan).includes("mul-3-2"));
  assert.ok(ids(plan).includes("mul-9-7"));
  assert.equal(plan.mix.check,1);assert.equal(plan.mix.practice,1);
  assert.ok(plan.mix.new>0);
  const html=renderToStaticMarkup(React.createElement(LearningChallenge,{progress:fresh(),operation:"mul",onStart(){}}));
  assert.match(html,/Today’s challenge/);assert.match(html,/10 questions/);
  assert.doesNotMatch(html,/\d × \d/);
});

test("ten scored answers finish a challenge and ordinary scoring, retry limits, and mastery remain intact",()=>{
  const p=fresh(),plan=dailyChallenge(p,"mul",base),first=play(p);
  assert.equal(first.session.gradedCount,10);
  assert.equal(first.challenges.mul.completed,true);
  assert.equal(p.challenges,undefined);
  assert.deepEqual(ids(dailyChallenge(first,"mul",base)),ids(plan));
  const again=play(first,base+60000,"mul",10,"repeat");
  assert.equal(again.challenges.mul.completed,true);
  assert.equal(A.getProgressSummary(again,cards).verified,0);
  assert.equal(A.getProgressSummary(again,cards).coldChecks,0);
  assert.ok(A.getProgressSummary(again,cards).score>0);
  assert.equal(dailyChallenge(again,"mul",base+day).completed,false);
  const early=play(p,base,"mul",9);
  assert.equal(early.challenges.mul.completed,false);
  assert.deepEqual(ids(dailyChallenge(early,"mul",base)),ids(plan));
  const normal=play(early,base+30000,"mul",10,"normal",{challengeKey:undefined});
  assert.equal(normal.challenges.mul.completed,false);
  assert.equal(plainResult(normal),"");
  assert.match(plainResult(first),/Daily challenge complete/);
  assert.match(plainResult(early),/9 of 10 answered/);
  const stale=play(first,base+day,"mul",10,"late",{challengeKey:plan.key});
  assert.equal(stale.session.challengeKey,undefined);
  assert.equal(dailyChallenge(stale,"mul",base+day).completed,false);
});
function plainResult(progress) {
  return renderToStaticMarkup(React.createElement(ChallengeResult,{progress}));
}

test("a paused challenge resumes normally and a disputed answer needs a replacement",()=>{
  const p=fresh(),plan=dailyChallenge(p,"mul",base);
  let current=A.startAutomaticSession(p,{operation:"mul",id:"r",cards:plan.cards,targetCount:10,challengeKey:plan.key},()=>base);
  current=A.presentQuestion(current,A.selectNextQuestion(current,cards,()=>base),()=>base);
  current=A.applyAttemptResult(current,{presentationId:current.session.current.id,correct:false,responseMs:500,disputed:true},()=>base+500);
  current=A.pauseAutomaticSession(current,()=>base+1000);
  assert.equal(current.session.gradedCount,0);
  assert.equal(renderToStaticMarkup(React.createElement(LearningChallenge,{progress:current,operation:"mul",onStart(){}})),"");
  const resumed=A.resumeAutomaticSession(current,()=>base+1500);
  assert.equal(resumed.session.challengeKey,plan.key);
  assert.deepEqual([...resumed.session.factIds].sort(),ids(plan));
  const results=play(resumed,base+3000,"mul",10);
  assert.equal(results.challenges.mul.completed,true);
  assert.equal(results.events.length,11);
});

test("restoring a stale or different operation checkpoint retains both challenge results",()=>{
  const initial=fresh(), local=play(initial), other=play(initial,base+3000,"add",10,"share");
  const merged=reconcileProgress(local, other,[]);
  assert.equal(merged.challenges.mul.completed,true);
  assert.equal(merged.challenges.add.completed,true);
  const early=play(initial,base+6000,"mul",1,"r");
  for(const p of [reconcileProgress(local,early,[]),reconcileProgress(early,local,[])])assert.equal(p.challenges.mul.completed,true);
  assert.equal(reconcileProgress(local,play(initial,base+day,"mul",1,"fresh"),[]).challenges.mul.completed,false);
});

function sample(id, at, values=[1500,1500,1500], flags={}, facts=cards) {
  return { id, operation:"mul",endedAt:new Date(at+5000).toISOString(),attempts:values.map((responseMs,i)=>{
    const card=facts[i];
    const audit={factId:card.id,learnerId:"learner",id:id+"-"+i,sessionId:id,firstAnswerCorrect:true,correct:true,result:"FAST_CORRECT",...flags};
    return {operation:"mul",answerCorrect:audit.correct,fact:card.a+" × "+card.b,at:new Date(at+i).toISOString(),responseMs,id:audit.id,audit};
  }) };
}

test("speed, delayed recall and consistency require independent evidence in the same operation",()=>{
  const p=fresh();
  const valid=[sample("a",base),sample("b",base+3*day),sample("c",base+8*day,[1300,1400,1500],{qualifiedCold:true})];
  const earned=score(p,valid);
  for(const key of ["memory","lightning","consistency","personal-best"]) assert.equal(earned[key].earned,true);
  assert.equal(earned["personal-best"].detail,"0.10s faster");
  assert.equal(score(p,valid,"add").lightning.earned,false);
  for(const flags of [{retry:true},{assisted:true},{timingReliable:false},{learnerId:"sibling"},{firstAnswerCorrect:false},{result:"INVALID"},{result:"ABANDONED"},{disputed:true},{unrecognized:true}]){
    const invalid=score(p,[sample("s",base,[900,900,900],{qualifiedCold:true,...flags})]);
    assert.equal(invalid.lightning.earned,false);assert.equal(invalid.memory.earned,false);
  }
  assert.equal(score(p,[sample("zero",base,[0,0,0])]).lightning.earned,false);
  assert.equal(score(p,[sample("s",base,[1501,1501,1501])]).lightning.earned,false);
  assert.equal(score(p,[sample("s",base,[600,700,800],{},[cards[0],cards[0],cards[0]])]).lightning.earned,false);
  assert.equal(score(p,[valid[0],valid[0],valid[0]]).consistency.earned,false);
});

test("personal best requires all comparable first attempts on the same ordered set on a later day",()=>{
  const p=fresh(),first=sample("first",base),next=[1200,1050,1500];
  const check=(round)=>score(p,[round,first])["personal-best"].earned;
  assert.ok(check(sample("a",base+day,next,{},[cards[2],cards[0],cards[1]])));
  assert.ok(!check(sample("a",base+10000,next)));
  assert.ok(!check(sample("a",base+day,next,{},cards.slice(1))));
  assert.ok(!check(sample("a",base+day,next,{},[cards[0],cards[11],cards[2]])));
  assert.ok(!check(sample("a",base+day,next,{retry:true})));
  assert.ok(!check(sample("a",base+day,next,{correct:false})));
  assert.ok(!check(sample("a",base+day,next,{timingReliable:false})));
  assert.ok(!check(sample("a",base+day,[1200,1000])));
  assert.ok(!check(sample("a",base+day,[0,1200,1000])));
});

test("a formerly missed fact needs real spaced mastery for Comeback, and keeps the award through a lapse",()=>{
  let p=fresh();const card=cards[0];
  for(const d of [0,1,3,7,14,15]){
    const at=base+d*day;
    p=A.startAutomaticSession(p,{id:"r"+d,operation:"mul",targetCount:1,cards:[card]},()=>at);
    p=A.presentQuestion(p,A.selectNextQuestion(p,[card],()=>at),()=>at);
    p=A.applyAttemptResult(p,{presentationId:p.session.current.id,correct:d!==0&&d!==15,responseMs:1000},()=>at+1000);
    p=compactProgress(A.endAutomaticSession(p,()=>at+1500));
    assert.equal(score(p).comeback.earned,d>=14);
  }
  assert.equal(p.facts[card.id].stage,"TRAINING");
});

test("Perfect table and Subject champion require every ordered fact, including reversals",()=>{
  const p=fresh();
  for(const card of cards.filter(c=>c.a===7))p.facts[card.id].stage="MAINTENANCE";
  assert.equal(score(p).table.earned,true);
  assert.equal(score(p).champion.earned,false);
  for(const card of cards.filter(c=>c.id!=="mul-9-7"))p.facts[card.id].stage="MAINTENANCE";
  assert.equal(score(p).champion.earned,false);
  p.facts["mul-9-7"].stage="MAINTENANCE";
  assert.equal(score(p).champion.earned,true);
  p.facts["sub-2-1"].stage="MAINTENANCE";
  assert.equal(score(p,[],"sub").table.earned,false);
  const html=renderToStaticMarkup(React.createElement(Achievements,{operation:"mul",progress:p,sessions:[]}));
  assert.match(html,/2 of 7 earned/);
  assert.match(html,/How to earn these achievements/);
  assert.match(html,/Subject champion/);
});

test("a later lapse keeps earned titles without counting the missed fact as currently mastered",()=>{
  const p=fresh();
  for(const card of cards) p.facts[card.id].stage="MAINTENANCE";
  let next=A.startAutomaticSession(p,{id:"lapse",operation:"mul",targetCount:1,cards:[cards[0]]},()=>base);
  next=A.presentQuestion(next,A.selectNextQuestion(next,[cards[0]],()=>base),()=>base);
  next=A.applyAttemptResult(next,{presentationId:next.session.current.id,correct:false,responseMs:900},()=>base+1000);
  assert.equal(A.getProgressSummary(next,cards).verified,120);
  assert.equal(next.titles.mul.table,2);
  assert.equal(next.titles.mul.champion,true);
  assert.equal(score(next).champion.earned,true);
  assert.equal(score(next,[],"sub").champion.earned,false);
  assert.equal(reconcileProgress(fresh(),next,[]).titles.mul.champion,true);
  assert.equal(p.titles,undefined);
});
