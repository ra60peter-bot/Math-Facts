import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import ts from 'typescript';
import * as React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';

const cache = new Map();
function load(relative) {
  let file = path.resolve(import.meta.dirname, '..', relative);
  if (!fs.existsSync(file) && file.endsWith(".ts")) file += "x";
  if (cache.has(file)) return cache.get(file);
  const exports = {}; cache.set(file, exports);
  const source = ts.transpileModule(fs.readFileSync(file, 'utf8'), {fileName:file, compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
  vm.runInNewContext(source, {exports, Date, Intl, require: name => name === 'react' ? React : name === 'react/jsx-runtime' ? jsx : load(path.relative(path.resolve(import.meta.dirname,'..'),path.resolve(path.dirname(file),name+'.ts')))});
  return exports;
}
const jsx = await import('react/jsx-runtime');
const {buildProgressReport:build,progressNarrative,progressInsights,reportLabels} = load('lib/progress-report.ts');
const A = load('lib/automaticity.ts'), {makeCards} = load('lib/cards.ts');
const attempt = (id, fact='2 × 3', responseMs=1000, answerCorrect=true, extra={}) => ({id, fact, operation:'mul',responseMs,answerCorrect,at:`2026-09-${id.padStart(2,'0')}T12:00:00Z`,...extra});
const session = (id, attempts, operation='mul') => ({id,operation,endedAt:`2026-09-${id.padStart(2,'0')}T13:00:00Z`,attempts});

test('report includes the whole operation, preserves ordered facts, and keeps operations separate',()=>{
  const sessions=[session('1',[attempt('1')]),session('2',[attempt('2','3 × 2',2000)]),session('3',[attempt('3','2 + 3',800,true,{operation:'add'})],'add')];
  const report=build('mul',sessions);
  assert.equal(report.total,121);assert.equal(report.practiced,2);assert.equal(report.count,2);
  assert.equal(report.facts.find(f=>f.card.id==='mul-2-3').status,'fast');
  assert.equal(report.facts.find(f=>f.card.id==='mul-3-2').status,'slow');
  assert.equal(build('add',sessions).total,81);assert.equal(build('add',sessions).count,1);
  assert.equal(build('sub',sessions).total,45);assert.equal(build('sub',sessions).count,0);
});

test('only scheduler verification earns mastery; wrong and assisted answers need practice',()=>{
  const progress=A.createAutomaticProgress('student',makeCards('mul'));
  progress.facts['mul-2-3'].stage='MAINTENANCE';
  const report=build('mul',[session('1',[attempt('1'),attempt('2','4 × 2',1500),attempt('3','5 × 2',1501),attempt('4','6 × 2',500,false),attempt('5','7 × 2',800,true,{audit:{factId:'mul-7-2',firstAnswerCorrect:false,assisted:true,result:'WRONG_OR_ASSISTED'}})])],progress);
  assert.equal(report.counts.mastered,1);assert.equal(report.counts.fast,1);assert.equal(report.counts.slow,1);assert.equal(report.counts.practice,2);
  assert.equal(report.accuracy,60);
});

test('averages keep hundredth precision and exclude invalid and abandoned events',()=>{
  const report=build('mul',[session('1',[attempt('1','2 × 3',755),attempt('2','2 × 3',765),attempt('3','2 × 3',4000,false),attempt('4','2 × 3',0,false,{audit:{result:'INVALID'}}),attempt('5','2 × 3',0,false,{audit:{result:'ABANDONED'}})])]);
  assert.equal(report.count,3);assert.equal(report.averageMs,760);assert.equal(report.counts.practice,1);
  assert.equal((report.facts.find(f=>f.card.id==='mul-2-3').averageMs/1000).toFixed(2),'0.76');
});

test('latest saved learning state survives deleted history without recreating attempt counts',()=>{
  const progress=A.createAutomaticProgress('student',makeCards('mul'));
  progress.facts['mul-2-3'].stage='MAINTENANCE';
  progress.facts['mul-2-3'].latest={correct:true,firstAnswerCorrect:true,assisted:false,result:'FAST_CORRECT',responseMs:1200,completedAt:Date.parse('2026-09-20')};
  const report=build('mul',[],progress);
  assert.equal(report.counts.mastered,1);assert.equal(report.count,0);assert.equal(report.accuracy,null);
  assert.equal(report.facts.find(f=>f.card.id==='mul-2-3').latestMs,1200);
});

test('an untimed answer is still practiced and an untimed explicit wrong never shows 0.00s',()=>{
  const responses=[
    attempt('1','2 × 3',750,true,{audit:{factId:'mul-2-3',timingReliable:false,firstAnswerCorrect:true}}),
    attempt('2','3 × 2',0,false,{audit:{factId:'mul-3-2',timingReliable:false,firstAnswerCorrect:false}}),
  ];
  const progress=A.createAutomaticProgress('student',makeCards('mul'));
  progress.facts['mul-3-2'].latest={...responses[1].audit,correct:false,result:'WRONG_OR_ASSISTED',responseMs:0,completedAt:Date.parse('2026-09-03')};
  const report=build('mul',[session('1',responses)],progress);
  assert.equal(report.practiced,2);assert.equal(report.counts.untimed,1);assert.equal(report.counts.practice,1);
  assert.equal(report.averageMs,null);assert.equal(report.accuracy,50);
  const correct=report.facts.find(f=>f.card.id==='mul-2-3'),wrong=report.facts.find(f=>f.card.id==='mul-3-2');
  assert.equal(correct.latestMs,null);assert.equal(correct.latestCorrect,true);
  assert.equal(wrong.latestMs,null);assert.equal(wrong.latestCorrect,false);
  const {HistoryProgress}=load('components/history-progress.tsx');
  const markup=renderToStaticMarkup(React.createElement(HistoryProgress,{name:'Alex',initialTab:'report',initialOperation:'mul',sessions:[session('1',responses)],progress}));
  assert.match(markup,/Correct · Untimed/);assert.match(markup,/Wrong \/ assisted · Untimed/);
  assert.doesNotMatch(markup,/0\.00s/);
});

test('new learners can open the selected operation before any saved history',()=>{
  const {HistoryProgress}=load('components/history-progress.tsx');
  const markup=renderToStaticMarkup(React.createElement(HistoryProgress,{name:'Alex',initialTab:'report',initialOperation:'mul',sessions:[]}));
  assert.match(markup,/All 121 multiplication facts/);
});

test('timing averages exclude silence and keep real answers right at the deadline',()=>{
  const {practiceMetrics,responseSeconds}=load('lib/practice-metrics.ts');
  const {historyResult}=load('lib/history-sort.ts');
  const spoken=attempt('1','2 × 3',1000,true);
  for(const extra of [{heard:'No answer within 5 seconds'},{audit:{heard:'No answer heard'}},{audit:{timeout:true}}]) {
    const silence=attempt('2','2 × 3',5000,false,extra), result=practiceMetrics([spoken,silence]);
    assert.equal(result.scored.length,2);assert.equal(result.correct,1);assert.equal(result.timed.length,1);
    assert.equal(result.timeouts,1);assert.equal(result.averageMs,1000);assert.equal(historyResult(silence),'wrong');
  }
  assert.equal(historyResult(attempt('3','3 × 2',0,false,{audit:{timingReliable:false}})),'wrong');
  assert.equal(historyResult(attempt('4','3 × 2',0,true,{audit:{timingReliable:false}})),'correct');
  assert.equal(historyResult(attempt('5','3 × 2',0,false,{audit:{unrecognized:true}})),'unscored');
  assert.equal(practiceMetrics([attempt('6','2 × 3',5000,false,{heard:'seven'})]).averageMs,5000);
  assert.equal(responseSeconds(1500),'1.50');assert.equal(responseSeconds(1501),'1.501');
  assert.equal(responseSeconds(1510),'1.51');
});

test('comparison sorts sessions chronologically and reports declines honestly',()=>{
  const sessions=[session('2',[attempt('2','2 × 3',4000,false)]),session('1',[attempt('1')])];
  const report=build('mul',sessions),text=progressNarrative(report,'Alex').join(' ');
  assert.equal(report.windowSize,1);assert.equal(report.recent.accuracy,0);assert.equal(report.previous.accuracy,100);
  assert.match(text,/decreased, from 100% to 0%/);assert.doesNotMatch(text,/time averaged/);
});

test('narratives stay 100–200 words for empty, early, improving and declining histories',()=>{
  for(const sessions of [[],[session('1',[attempt('1')])],[session('1',[attempt('1','2 × 3',2500)]),session('2',[attempt('2')])],[session('1',[attempt('1')]),session('2',[attempt('2','2 × 3',4000,false)])]]) {
    const report=build('mul',sessions),text=progressNarrative(report,'Alex').join(' '),count=text.split(/\s+/).length;
    assert.ok(count>=100&&count<=200,`${count} words: ${text}`);
    if(sessions.length<2) assert.match(text,/cannot describe a performance trend|After you have two sessions/);
  }
});

test('opening Sessions defers the full fact map and report until requested',()=>{
  const {HistoryProgress}=load('components/history-progress.tsx');
  const markup=renderToStaticMarkup(React.createElement(HistoryProgress,{name:'Alex',sessions:[]},React.createElement('p',null,'Session history')));
  assert.match(markup,/Session history/);
  assert.match(markup,/Progress report/);
  assert.doesNotMatch(markup,/How you’re doing|Show facts|All 81 addition facts/);
});

test('report markup exposes accessible tabs, filters and all fact statuses without edit controls',()=>{
  const {HistoryProgress}=load('components/history-progress.tsx');
  const markup=renderToStaticMarkup(React.createElement(HistoryProgress,{name:'Alex',sessions:[],initialTab:'report'},React.createElement('p',null,'Session history')));
  assert.match(markup,/role="tablist"/);assert.match(markup,/Progress report/);assert.match(markup,/How you’re doing/);
  assert.match(markup,/All 81 addition facts/);assert.match(markup,/Show facts/);
  for(const label of Object.values(reportLabels)) assert.ok(markup.includes(label));
  assert.doesNotMatch(markup,/Delete|Edit/);
});

test('the three observations use earned scores, acknowledge small samples and rank only this operation',()=>{
  const rows=[attempt('1','7 × 9',2400),attempt('2','9 × 7',5000,false,{heard:'No answer heard'}),
    attempt('3','4 × 5',900,true,{audit:{factId:'mul-4-5',timingReliable:false}}),
    attempt('4','5 × 6',0,true,{audit:{factId:'mul-5-6',unrecognized:true}})];
  const other=attempt('5','2 + 2',3000,false,{operation:'add'});
  const result=build('mul',[session('1',rows),session('2',[other],'add')]);
  const {accuracy,speed,focus}=progressInsights(result);
  assert.equal(accuracy.title,'2 of 3 correct');
  assert.equal(speed.title,'2.40s');
  assert.match(speed.detail,/One timed/);
  assert.deepEqual(Array.from(focus.cards,c=>c.id),['mul-9-7','mul-7-9','mul-4-5']);
  assert.equal(focus.showFacts,true);
  assert.equal(progressInsights(build('mul',[session('1',[rows[1]])])).speed.title,'Accuracy first');
});

test('latest accuracy groups omit empty rounds and speed requires three matching ordered facts',()=>{
  const earlier=session('1',[
    attempt('1','7 × 9',1000),attempt('2','7 × 9',1000),attempt('3','9 × 7',1500),
    attempt('4','2 × 6',2000),attempt('5','4 × 3',3800),
  ]);
  const latest=session('3',[
    attempt('6','7 × 9',600),attempt('7','9 × 7',1200),attempt('8','9 × 7',1200),
    attempt('9','2 × 6',1200),attempt('10','7 × 5',1000,false),
  ]);
  const report=build('mul',[latest,session('2',[]),earlier]);
  assert.equal(report.speedComparison.count,3);
  assert.equal(report.speedComparison.previousMs,1500);
  assert.equal(report.speedComparison.recentMs,1000);
  const {accuracy,speed}=progressInsights(report);
  assert.equal(accuracy.title,'80% correct');
  assert.match(accuracy.detail,/100%/);
  assert.equal(speed.title,'1.00s average');
  assert.match(speed.detail,/1.50s on the same 3 facts/);
  for (const flags of [{timingReliable:false},{retry:true},{disputed:true},{assisted:true}]) {
    const filtered=session('3',latest.attempts.map(a=>a.id==='9'?{...a,audit:{...flags,factId:'mul-2-6'}}:a));
    assert.equal(build('mul',[earlier,filtered]).speedComparison,null);
  }
  assert.equal(build('mul',[earlier,session('3',latest.attempts.map(a=>a.id==='9'?{...a,fact:'6 × 2'}:a))]).speedComparison,null);
});

test('disputes supersede stale grades and another learner’s audit cannot change insights',()=>{
  const p=A.createAutomaticProgress('alice',makeCards('mul'));
  const item=attempt('1','7 × 6',1050);
  const disputed={...item,audit:{disputed:true,learnerId:'alice',factId:'mul-7-6'}};
  const other=attempt('2','4 × 6',900,true,{audit:{learnerId:'bob',factId:'mul-4-6'}});
  const wrong=attempt('3','4 × 2',1000,false);
  const copy={...wrong, audit:{disputed:true,learnerId:'bob',factId:'mul-4-2'}};
  for(const rows of [[item,disputed,other,copy,wrong,wrong],[disputed,wrong,other,copy,item]]) {
    const report=build('mul',[session('1',rows)],p);
    assert.equal(report.count,1);
    assert.equal(report.averageMs,null);
    assert.equal(report.practiced,1);
    assert.deepEqual(Array.from(progressInsights(report).focus.cards,c=>c.id),['mul-4-2']);
  }
});

test('new students get a small distinct focus set and no invented trend; verification prompts stay hidden',()=>{
  for(const operation of ['add','sub','mul']) {
    const empty=progressInsights(build(operation,[]));
    assert.equal(empty.accuracy.title,'Ready to start');
    assert.doesNotMatch(JSON.stringify(empty),/0\.00s|%|faster|improved/);
    const first=empty.focus.cards;
    assert.equal(first.length,3);
    assert.equal(new Set(first.map(c=>c.id)).size,3);
    assert.equal(new Set(first.map(c=>c.a)).size,3);
    assert.equal(new Set(first.map(c=>c.b)).size,3);
    assert.ok(first.every(c=>c.operation===operation));
    const saved=A.createAutomaticProgress('learner',makeCards(operation));
    for (const f of Object.values(saved.facts)) f.stage='MAINTENANCE';
    const mastered=progressInsights(build(operation,[],saved));
    assert.equal(mastered.focus.showFacts,false);
    assert.equal(mastered.focus.title,'Keep your skills sharp');
  }
});

test('report shows insights, map, subject achievements and expandable history in sequence and gates practice actions',()=>{
  const {HistoryProgress}=load('components/history-progress.tsx');
  const render=extra=>renderToStaticMarkup(React.createElement(HistoryProgress,{
    name:'Alex',initialTab:'report',initialOperation:'mul',
    sessions:[session('1',[attempt('1','2 × 3',3100),attempt('2','5 × 6',1000,false)])],
    achievements:op=>React.createElement('h3',null,'Awards '+op),...extra,
  }));
  const actions={onPractice:()=>{},onPracticeFacts:()=>{}};
  const full=render(actions);
  const labels=['How you’re doing','Practice these facts','Your fact mastery map','Awards mul','Full progress summary','Detailed fact history'];
  const positions=labels.map(title=>full.indexOf(title));
  assert.ok(positions.every((p,i)=>p>=0&&(!i||positions[i-1]<p)));
  assert.match(full,/<details class="report-more"><summary>Full progress summary/);
  assert.match(full,/<details class="fact-details"><summary>Detailed fact history/);
  assert.match(full,/aria-label="Practice 2 × 3"/);
  for (const extra of [{},{...actions,practicePaused:true}]) {
    const html=render(extra);
    assert.doesNotMatch(html,/Practice these facts|Practice this fact|aria-label="Practice 2 × 3"/);
    assert.equal(html.includes('Finish your open round'),Boolean(extra.practicePaused));
  }
});
