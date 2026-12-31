import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import ts from 'typescript';

const root=path.resolve(import.meta.dirname,'..'),cache=new Map();
function load(relative) {
  const file=path.resolve(root,relative);
  if(cache.has(file))return cache.get(file);
  const exports={};cache.set(file,exports);
  const code=ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  vm.runInNewContext(code,{exports,Date,Intl,require:name=>load(path.relative(root,path.resolve(path.dirname(file),name+'.ts')))});
  return exports;
}
const {rankWorstFacts:rank,WORST_FACT_OPTIONS}=load('lib/worst-facts.ts');
const A=load('lib/automaticity.ts'),{makeCards}=load('lib/cards.ts');
const base=Date.UTC(2026,10,1);
function attempt(id,fact='2 × 3',correct=true,ms=900,audit) {
  return {id:String(id),fact,operation:'mul',answerCorrect:correct,responseMs:ms,at:new Date(base+Number(id)*1000).toISOString(),audit};
}
const session=attempts=>[{id:'session',operation:'mul',endedAt:new Date(base+100000).toISOString(),attempts}];

test('mistakes rank before slow correct answers, then fast ones; reverse facts stay distinct',()=>{
  const ranked=rank('mul',session([attempt(1),attempt(2,'3 × 2',true,3200),attempt(3,'5 × 7',false,700)]));
  assert.deepEqual(Array.from(ranked,r=>r.card.id),['mul-5-7','mul-3-2','mul-2-3']);
  assert.equal(rank('add',session([attempt(1)])).length,0);
});

test('Toughest 5 updates after practice, retires mastered facts, and admits them after a lapse',()=>{
  assert.deepEqual([...WORST_FACT_OPTIONS],[5,10,15,20,30]);
  const progress=A.createAutomaticProgress('student',makeCards('mul'));
  const attempts=Array.from({length:6},(_,i)=>attempt(i+1,`${i+2} × 2`,false));
  const five=()=>Array.from(rank('mul',session(attempts),progress,5).slice(0,5),r=>r.card.a);
  assert.deepEqual(five(),[2,3,4,5,6]);
  attempts.push(attempt(7,'2 × 2',true));
  assert.deepEqual(five(),[3,4,5,6,7]);
  progress.facts['mul-3-2'].stage='MAINTENANCE';
  assert.deepEqual(five(),[4,5,6,7,2]);
  assert.equal(rank('mul',session(attempts),progress,10).length,6);
  for(const fact of Object.values(progress.facts)) fact.stage='MAINTENANCE';
  assert.deepEqual(five(),[]);
  progress.facts['mul-3-2'].stage='TRAINING';
  assert.deepEqual(five(),[3]);
});

test('recent mistakes carry more weight and ten later independent successes remove old mistakes',()=>{
  const mixed=[attempt(1,'2 × 3',false),attempt(2,'3 × 2',true),attempt(3,'2 × 3',true),attempt(4,'3 × 2',false)];
  assert.equal(rank('mul',session(mixed))[0].card.id,'mul-3-2');
  const recovered=Array.from({length:10},(_,i)=>attempt(i+10,'3 × 2',true,800));
  assert.equal(rank('mul',session([...mixed,...recovered])).find(r=>r.card.id==='mul-3-2').errorRate,0);
});

test('disputes, technical failures, abandoned questions, and retries cannot manufacture weakness',()=>{
  const ignored=[{disputed:true},{result:'INVALID'},{result:'ABANDONED'},{retry:true}];
  const values=ignored.map((audit,i)=>attempt(i+1,'2 × 3',false,5000,{...audit,factId:'mul-2-3'}));
  assert.equal(rank('mul',session(values)).length,0);
  const uncertain=attempt(10,'2 × 3',true,5000,{factId:'mul-2-3',firstAnswerCorrect:true,timingReliable:false});
  const wrong=attempt(11,'3 × 2',false,5000,{factId:'mul-3-2',timingReliable:false});
  const ranked=rank('mul',session([uncertain,wrong,attempt(12,'4 × 3',true,2500)]));
  assert.deepEqual(Array.from(ranked,r=>r.card.id),['mul-3-2','mul-4-3','mul-2-3']);
  assert.equal(ranked[2].correctMs,null);
});

test('assisted answers count as difficulty while sparse history never fills with untested facts',()=>{
  const assisted=attempt(1,'2 × 3',true,500,{factId:'mul-2-3',firstAnswerCorrect:false,assisted:true});
  const ranked=rank('mul',session([assisted,attempt(2,'3 × 2',true,3000)]));
  assert.equal(ranked[0].errorRate,1);
  for(const count of WORST_FACT_OPTIONS)assert.equal(ranked.slice(0,count).length,2);
  assert.equal(rank('mul',[]).length,0);
});

test('duplicate uploads count once, and another learner audit cannot leak into this selection',()=>{
  const progress=A.createAutomaticProgress('this-student',makeCards('mul'));
  const duplicate=attempt(1);
  const alien=attempt(2,'7 × 8',false,5000,{learnerId:'other-student',factId:'mul-7-8'});
  const ranked=rank('mul',session([duplicate,duplicate,alien]),progress);
  assert.equal(ranked.length,1);assert.equal(ranked[0].attempts,1);
});

test('targeted rounds use ordinary scoring, improve saved learning, and keep cold mastery rules',()=>{
  let progress=A.createAutomaticProgress('student',makeCards('mul'));
  const cards=rank('mul',session([attempt(1,'7 × 8',false,5000),attempt(2,'8 × 7',true,3000)]),progress).slice(0,10).map(r=>r.card);
  progress=A.startAutomaticSession(progress,{id:'targeted',operation:'mul',cards,targetCount:10},()=>base,()=>.4);
  const choice=A.selectNextQuestion(progress,cards,()=>base,()=>.4);
  assert.ok(cards.some(c=>c.id===choice.fact.id));
  progress=A.presentQuestion(progress,choice,()=>base);
  progress=A.applyAttemptResult(progress,{presentationId:progress.session.current.id,correct:true,responseMs:750},()=>base+1000);
  const latest=progress.facts[choice.fact.id].latest;
  assert.equal(latest.result,'FAST_CORRECT');assert.equal(latest.correct,true);
  assert.equal(progress.session.gradedCount,1);assert.equal(progress.events.length,1);
  assert.equal(progress.facts[choice.fact.id].stage,'VERIFYING');
  assert.equal(latest.qualifiedCold,false);
  assert.ok(A.getProgressSummary(progress,makeCards('mul')).score>0);
  const history=session([{...attempt(1),id:latest.id,audit:latest,at:new Date(latest.completedAt).toISOString()}]);
  assert.equal(rank('mul',history,progress).find(r=>r.card.id===choice.fact.id).attempts,1,'latest result and uploaded history are not counted twice');
});

test('practice entry uses chosen weakest facts, while repeat and resume preserve their original set',()=>{
  const source=fs.readFileSync(path.join(root,'components/math-facts-app.tsx'),'utf8');
  const start=source.indexOf('  const startPractice = '),end=source.indexOf('  const restartRecognition = ',start);
  const code=ts.transpileModule(source.slice(start,end)+'\nglobalThis.start=startPractice;',{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
  let saved;
  const context={speechSupported:true,numberSpeechStatus:'ready',progressReady:true,operation:'mul',phase:'setup',questionCount:20,worstFactCount:5,
    automaticityRef:{current:A.createAutomaticProgress('student',makeCards('mul'))},
    practiceFactIds:new Set(['mul-7-8','mul-8-7']),selectedFacts:{mul:new Set(['mul-2-2'])},makeCards,
    microphonePassedRef:{current:true},preferences:{celebrationSound:false},numberSpeechActiveRef:{current:false},
    crypto:{randomUUID:()=> 'new-session'},startAutomaticSession:A.startAutomaticSession,resumeAutomaticSession:A.resumeAutomaticSession,
    setCelebrating(){},setOperation(){},setQuestionCount(){},setSelectedFacts(){},
    persistAutomaticity:value=>{saved=value;context.automaticityRef.current=value;},attemptsRef:{},sessionRecord:()=>null,
    setPaused(){},retryRef:{},setPhase(){},setView(){},setSessionNotice(){},setPendingWrong(){},advance(){}};
  vm.runInNewContext(code,context);context.start();
  assert.deepEqual(Array.from(saved.session.factIds),['mul-7-8','mul-8-7']);assert.equal(saved.session.targetCount,20);
  assert.equal(saved.session.toughestFive,true);
  context.practiceFactIds=new Set();context.start();
  assert.deepEqual(Array.from(saved.session.factIds),['mul-7-8','mul-8-7'],'resuming cannot silently change active round');
  context.practiceFactIds=new Set(['mul-3-3']);
  context.automaticityRef.current=A.endAutomaticSession(saved);context.phase='results';context.start();
  assert.deepEqual(Array.from(saved.session.factIds),['mul-7-8','mul-8-7'],'Repeat uses the completed session even if setup has since changed');
  assert.equal(saved.session.targetCount,20);
  context.automaticityRef.current=A.endAutomaticSession(saved);
  context.start(false,undefined,true);
  assert.deepEqual(Array.from(saved.session.factIds),['mul-3-3'],'Next Toughest 5 takes the refreshed set');
  assert.equal(saved.session.toughestFive,true);
  context.automaticityRef.current=A.endAutomaticSession(saved);
  context.phase='setup';context.worstFactCount=null;context.start();
  assert.equal(saved.session.toughestFive,undefined,'manually choosing a small set does not turn on adaptive selection');
});
