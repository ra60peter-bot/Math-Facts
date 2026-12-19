import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import ts from 'typescript';
import * as React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
const jsx = await import('react/jsx-runtime');
const cache = new Map();
function load(relative) {
  let file = path.resolve(import.meta.dirname, '..', relative);
  if (!fs.existsSync(file) && file.endsWith('.ts')) file += 'x';
  if (cache.has(file)) return cache.get(file);
  const exports = {}; cache.set(file, exports);
  const source = ts.transpileModule(fs.readFileSync(file, 'utf8'), {fileName:file, compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
  vm.runInNewContext(source, {exports, Date, Intl, require: name => name === 'react' ? React : name === 'react/jsx-runtime' ? jsx : load(path.relative(path.resolve(import.meta.dirname,'..'),path.resolve(path.dirname(file),name+'.ts')))});
  return exports;
}
const {roundHighlights, rewardProgress, newRoundRewards, validateOutfit} = load('lib/learning-rewards.ts');
const {createAutomaticProgress,getProgressSummary} = load('lib/automaticity.ts');
const {compactProgress} = load('lib/compact-progress.ts');
const {makeCards} = load('lib/cards.ts');
const {buildProgressReport} = load('lib/progress-report.ts');
const {FactMasteryMap} = load('components/fact-mastery-map.tsx');
const {RoundHighlights} = load('components/round-highlights.tsx');
const base = Date.parse('2026-10-01T12:00:00Z');
const day = 86400000;
const fresh = () => createAutomaticProgress('student', [...makeCards('mul'), ...makeCards('add'), ...makeCards('sub')]);
const event = (id, factId='mul-2-3', extra={}) => ({id, learnerId:'student',sessionId:'now',factId,familyId:factId,answer:6,presentedAt:base+day,completedAt:base+day+1000,responseMs:1000,correct:true,firstAnswerCorrect:true,assisted:false,kind:'training',coldEligible:false,qualifiedCold:false,result:'FAST_CORRECT',heard:'six',...extra});
const prior = (id, factId, extra={}) => event(id,factId,{sessionId:'before',presentedAt:base,completedAt:base+1000,...extra});
const plain = x => JSON.parse(JSON.stringify(x));

test('round gains compare first answers with prior ordered facts, without changing learning data', () => {
  const p=fresh();
  p.events=[prior('old-slow','mul-2-3',{responseMs:2000,result:'SLOW_CORRECT'}),prior('old-wrong','mul-4-5',{correct:false,firstAnswerCorrect:false,result:'WRONG_OR_ASSISTED'}),event('faster','mul-2-3'),event('recovered','mul-4-5'),event('new','mul-3-2'),event('late','mul-5-6',{qualifiedCold:true})];
  const before=JSON.stringify(p);
  assert.deepEqual(plain(roundHighlights(p,'now')),{explored:2,recovered:1,faster:1,remembered:1,distinct:4,attempts:4});
  assert.equal(JSON.stringify(p),before);
});

test('duplicates, invalid, abandoned and disputed answers cannot manufacture gains', () => {
  const p=fresh(), good=event('good');
  p.events=[good,good,event('invalid','mul-3-4',{result:'INVALID'}),event('gone','mul-4-5',{result:'ABANDONED'}),event('disputed','mul-5-6',{disputed:true})];
  assert.equal(roundHighlights(p,'now').explored,1);
  assert.equal(roundHighlights(p,'now').attempts,1);
  assert.equal(rewardProgress(p)[0].current,1);
  assert.equal(roundHighlights(p,'missing').attempts,0);
});

test('retries, uncertain timing and later corrections do not earn faster or recall rewards', () => {
  for(const extra of [{retry:true},{timingReliable:false},{assisted:true},{firstAnswerCorrect:false},{responseMs:1501}]) {
    const p=fresh();p.events=[prior('old','mul-2-3',{responseMs:2200}),event('new','mul-2-3',{qualifiedCold:true,...extra})];
    assert.equal(roundHighlights(p,'now').faster,0);
    assert.equal(roundHighlights(p,'now').remembered,0);
    assert.equal(rewardProgress(p)[2].current,0);
  }
  const p=fresh();p.events=[prior('old','mul-2-3',{responseMs:2200}),event('first','mul-2-3',{correct:false}),event('corrected','mul-2-3',{completedAt:base+day+2000})];
  assert.equal(roundHighlights(p,'now').faster,0);
});

test('legacy practice is not mislabeled as a newly explored fact', () => {
  const p=fresh();p.facts['mul-2-3'].legacy={attempts:5};p.events=[event('new')];
  assert.equal(roundHighlights(p,'now').explored,0);
});

test('recall counts distinct ordered facts and has no bonus below the automaticity threshold', () => {
  const p=fresh();p.events=[event('one','mul-2-3',{qualifiedCold:true,responseMs:1500}),event('again','mul-2-3',{qualifiedCold:true,responseMs:100}),event('reverse','mul-3-2',{qualifiedCold:true}),event('different-operation','add-2-3',{qualifiedCold:true})];
  assert.equal(rewardProgress(p)[2].current,3);
  assert.equal(roundHighlights(p,'now').remembered,3);
});

test('practice rewards use learner-local days, tolerate mistakes, and do not require consecutive days', () => {
  const p=fresh();p.timeZone='America/Los_Angeles';
  for(let d=0;d<5;d++)for(let i=0;i<10;i++)p.events.push(event(`${d}-${i}`,'mul-2-3',{completedAt:base+d*2*day+i*1000,correct:false,firstAnswerCorrect:false,result:'WRONG_OR_ASSISTED'}));
  const rewards=rewardProgress(p);
  assert.equal(rewards[0].unlocked,true);assert.equal(rewards[1].current,5);assert.equal(rewards[4].unlocked,true);assert.equal(rewards[2].unlocked,false);
  p.events=Array.from({length:10},(_,i)=>event(`same-day-${i}`,'mul-2-3',{completedAt:Date.parse(i<5?'2026-10-02T23:59:00Z':'2026-10-03T00:01:00Z')}));
  assert.equal(rewardProgress(p)[1].current,1);
});

test('mastery reward follows lifetime verified facts and survives subsequent mistakes', () => {
  const p=fresh();Object.values(p.facts).slice(0,10).forEach(f=>{f.everVerifiedAutomatic=true;f.stage='TRAINING';});
  assert.equal(rewardProgress(p)[3].unlocked,true);
  p.events=[event('wrong','mul-2-3',{correct:false})];assert.equal(rewardProgress(p)[3].unlocked,true);
  const html=renderToStaticMarkup(React.createElement(RoundHighlights,{progress:p,sessionId:'now'}));
  assert.doesNotMatch(html,/Unlocked: Starry sky/);
});

test('outfit rejects unknown slots, mismatched accessories and locked rewards', () => {
  assert.deepEqual(plain(validateOutfit({hat:'star-hat',glasses:'star-hat',background:'bad',unknown:'bad'},new Set(['star-hat']))),{hat:'star-hat'});
  assert.deepEqual(plain(validateOutfit({hat:'star-hat'},new Set())),{});
  assert.deepEqual(plain(validateOutfit(null)),{});
});

test('map includes every ordered fact, independent statuses, and no inaccessible color-only cells', () => {
  const p=fresh();p.facts['mul-9-7'].stage='MAINTENANCE';
  const report=buildProgressReport('mul',[],p);
  const html=renderToStaticMarkup(React.createElement(FactMasteryMap,{report}));
  assert.equal((html.match(/<button /g)??[]).length,121);
  assert.match(html,/aria-label="9 × 7: Mastered"/);
  assert.match(html,/aria-label="7 × 9: Not practiced"/);
  assert.match(html,/Top numbers come first/);
  assert.doesNotMatch(html,/aria-label="[^"]*\+[^"]*"/);
  assert.equal((renderToStaticMarkup(React.createElement(FactMasteryMap,{report:buildProgressReport('sub',[],p)})).match(/<button /g)??[]).length,45);
});

test('round summary is honest on empty rounds and announces only new earned accessories', () => {
  const p=fresh();
  assert.match(renderToStaticMarkup(React.createElement(RoundHighlights,{progress:p,sessionId:'now'})),/No scored answers/);
  p.events=Array.from({length:10},(_,i)=>event(String(i)));
  assert.match(renderToStaticMarkup(React.createElement(RoundHighlights,{progress:p,sessionId:'now'})),/Unlocked: Star cap/);
  p.events.push(event('next','mul-2-3',{sessionId:'next',presentedAt:base+2*day,completedAt:base+2*day+1000}));
  assert.doesNotMatch(renderToStaticMarkup(React.createElement(RoundHighlights,{progress:p,sessionId:'next'})),/Unlocked:/);
});

test('5,050 answers compact to one round with the same rewards, totals and prior-round comparisons', t => {
  const p = fresh(), cards = makeCards('mul');
  p.timeZone = 'America/Los_Angeles';
  p.session = {id:'round-100', status:'ended'};
  p.sync = {revision:42};
  for(let i=0; i<5050; i++) {
    const round = Math.floor(i/50), at = base + round * day + (i%50)*3000;
    const c = cards[i%cards.length], answer = c.a*c.b;
    const correct = i%7 !== 0, fast = i%8 !== 0;
    const e = event(String(i), c.id, {
      sessionId:'round-'+round, answer, correct, firstAnswerCorrect:correct,
      result:!correct ? 'WRONG_OR_ASSISTED' : fast ? 'FAST_CORRECT' : 'SLOW_CORRECT',
      presentedAt:at, completedAt:at+2000, heard:'recognized words '+i, qualifiedCold:i%4===0,
      responseMs:fast?1100:1900,
    });
    p.events.push(e);
    p.facts[c.id].latest=e;
    p.exposures.push({factId:c.id,at,answer,kind:'prompt',date:new Date(at).toISOString().slice(0,10)});
    p.completions.push({factId:c.id,answer,at:at+2000});
  }
  const before = JSON.stringify(p), compact = compactProgress(p);
  t.diagnostic('Scheduler bytes: '+Buffer.byteLength(before)+' before, '+Buffer.byteLength(JSON.stringify(compact))+' after');
  assert.equal(JSON.stringify(p),before);
  assert.equal(compact.revision,p.revision);
  assert.equal(compact.updatedAt,p.updatedAt);
  assert.deepEqual(compact.sync,p.sync);
  assert.equal(compact.events.length,50);
  assert.equal(compact.events.at(-1).heard,'recognized words 5049');
  assert.equal(compact.archive.answers,5000);
  assert.equal(compact.archive.sessionIds.length,100);
  assert.equal(compact.exposures.length,cards.length);
  assert.ok(compact.completions.length<=12);
  assert.ok(JSON.stringify(compact).length < before.length/5);
  assert.deepEqual(plain(compactProgress(compact)),plain(compact));
  assert.deepEqual(plain(rewardProgress(compact)),plain(rewardProgress(p)));
  assert.deepEqual(plain(newRoundRewards(compact,p.session.id)),plain(newRoundRewards(p,p.session.id)));
  assert.deepEqual(plain(roundHighlights(compact,p.session.id)),plain(roundHighlights(p,p.session.id)));
  assert.deepEqual(plain(getProgressSummary(compact,cards)),plain(getProgressSummary(p,cards)));
  assert.ok(Object.values(compact.archive.byFact).every(f=>f.latest.heard===''));
  assert.ok(Object.values(compact.facts).every(f=>!f.latest?.heard));
});

test('archived totals ignore repeated sessions, duplicates, abandoned prompts and disputed answers', () => {
  const p = fresh(), good = prior('one','mul-2-3',{qualifiedCold:true});
  p.events = [good,good,prior('bad','mul-2-3',{result:'ABANDONED'}),prior('disputed','mul-2-3',{disputed:true}),
    prior('retry','mul-2-3',{retry:true}),prior('unknown','mul-3-2',{unrecognized:true})];
  p.session = null;
  const archive = compactProgress(p);
  assert.equal(archive.archive.answers,2);
  assert.equal(archive.archive.byFact['mul-2-3'].latest.id,'one');
  assert.equal(archive.archive.byFact['mul-2-3'].fast,1);
  assert.equal(archive.archive.byFact['mul-3-2'],undefined);
  assert.deepEqual(plain(compactProgress({...archive,events:p.events})),plain(archive));
  const rotated = compactProgress({...archive,events:Array.from({length:300},(_,i)=>prior('new'+i,'mul-3-2',{sessionId:'s'+i}))});
  assert.equal(rotated.archive.sessionIds.length,256);
  assert.equal(rotated.archive.sessionIds[0],'s44');
  assert.equal(rotated.archive.sessionIds.at(-1),'s299');
});

test('archived local-day practice combines with a new session without repeatedly announcing old rewards', () => {
  const p=fresh();
  p.session={id:'now',status:'active'};
  p.events=Array.from({length:9},(_,i)=>prior('old'+i,'mul-2-3',{completedAt:base+day+i}));
  p.events.push(event('last','mul-3-2',{presentedAt:base+day+100}));
  const compact=compactProgress(p);
  assert.equal(rewardProgress(compact)[1].current,1);
  assert.deepEqual(plain(newRoundRewards(compact,'now').map(r=>r.name)),['Star cap']);
  const later=compactProgress({...compact,session:{id:'next'},events:[...compact.events,event('new','mul-2-3',{sessionId:'next',presentedAt:base+2*day,completedAt:base+2*day+1000})]});
  assert.equal(newRoundRewards(later,'next').length,0);
  assert.equal(roundHighlights(later,'next').explored,0);
});
