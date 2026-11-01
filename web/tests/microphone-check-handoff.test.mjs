import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import ts from 'typescript';
import * as jsx from 'react/jsx-runtime';

// Exercise the real check component's callbacks and effect cleanup. The voice
// adapter is mocked so a former check cannot silently close a new round's mic.
function harness({pendingPreparation=false}={}) {
  const hooks=[];let index=0,cleanup,options,active,releaseCount=0,capturing=false,resolvePreparation;
  const preparation=pendingPreparation?new Promise(resolve=>{resolvePreparation=resolve;}):Promise.resolve();
  const voice={
    prepareVoice:()=>preparation,
    unlockVoice:()=>{capturing=true;},
    releaseVoiceAudio:()=>{releaseCount++;active?.cancel();capturing=false;},
    startVoiceAttempt:next=>{options=next;const handle={cancelled:false,cancel(){this.cancelled=true;if(active===this)active=null;}};active=handle;return handle;},
  };
  const react={
    useRef:value=>{const i=index++;return hooks[i]??(hooks[i]={current:value});},
    useState:value=>{const i=index++;if(!(i in hooks))hooks[i]=value;return[hooks[i],next=>{hooks[i]=next;}];},
    useCallback:fn=>fn,
    useEffect:fn=>{if(!cleanup)cleanup=fn();},
  };
  const exports={};const file=path.resolve(import.meta.dirname,'../components/microphone-check.tsx');
  const code=ts.transpileModule(fs.readFileSync(file,'utf8'),{fileName:file,compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022}}).outputText;
  vm.runInNewContext(code,{exports,require:name=>name==='react'?react:name==='react/jsx-runtime'?jsx:name.endsWith('practice-preferences')?{confirmMicrophone:()=>true}:voice});
  const render=()=>{index=0;return exports.MicrophoneCheck({onBack(){},onContinue:voice.unlockVoice});};
  function button(tree,label) {
    if(!tree||typeof tree!=='object')return null;
    if(tree.type==='button'&&tree.props.children===label)return tree;
    for(const child of [tree.props?.children].flat(Infinity)){const found=button(child,label);if(found)return found;}
    return null;
  }
  return {
    async click(label){const target=button(render(),label);assert.ok(target,`Missing button ${label}`);target.props.onClick();await new Promise(resolve=>setImmediate(resolve));},
    answer(){active?.cancel();options.onAnswer(8,'eight');},
    fail(){active?.cancel();options.onFailure('Capture interrupted');},
    unmount(){cleanup();},
    async finishPreparation(){resolvePreparation();await new Promise(resolve=>setImmediate(resolve));},
    get capturing(){return capturing;},get releaseCount(){return releaseCount;},get options(){return options;},
  };
}

test('successful mic-check cleanup cannot close audio opened by Start my round',async()=>{
  const h=harness();await h.click('Try the microphone');assert.equal(h.capturing,true);
  h.answer();assert.equal(h.capturing,false);assert.equal(h.releaseCount,1);
  await h.click('Start my round →');assert.equal(h.capturing,true);
  h.unmount();assert.equal(h.capturing,true);assert.equal(h.releaseCount,1);
});

test('leaving a check while loading releases capture and prevents a late attempt',async()=>{
  const h=harness({pendingPreparation:true});await h.click('Try the microphone');
  h.unmount();assert.equal(h.capturing,false);assert.equal(h.releaseCount,1);
  await h.finishPreparation();assert.equal(h.options,undefined);
});

test('failed checks release once, and another check owns and cleans up its own capture',async()=>{
  const h=harness();await h.click('Try the microphone');h.fail();assert.equal(h.releaseCount,1);
  await h.click('Try the microphone');assert.equal(h.capturing,true);
  h.unmount();assert.equal(h.capturing,false);assert.equal(h.releaseCount,2);
});
