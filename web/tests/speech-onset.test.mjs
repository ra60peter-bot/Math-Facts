import fs from "node:fs";
import vm from "node:vm";
import assert from "node:assert/strict";
import { test } from "node:test";
import ts from "typescript";

const compiled = { exports: {} };
vm.runInNewContext(ts.transpileModule(fs.readFileSync(new URL("../lib/speech-onset.ts", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, { exports: compiled.exports });

function recording(rate = 16000) {
  const samples = new Float32Array(rate * 3).fill(.0002);
  const sound = (start, end, volume = .08) => samples.fill(volume, Math.round(start * rate), Math.round(end * rate));
  const resolve = (start, end) => {
    const onset = new compiled.exports.SpeechOnset();
    onset.add(samples, rate);
    return onset.resolve(start, end);
  };
  return { sound, resolve };
}

for (const rate of [16000, 48000]) {
  test(`${rate}Hz: nonzero model alignment in silence cannot shorten a 1.2 second response`, () => {
    const r = recording(rate);
    r.sound(1.2, 1.6);
    assert.equal(r.resolve(.12, 1.6), 1.2);
  });

  test(`${rate}Hz: first quiet consonant wins over the louder vowel and later syllable`, () => {
    const r = recording(rate);
    r.sound(.7, .72, .004); // initial T
    r.sound(.74, .9); // vowel confirms the earlier consonant
    r.sound(1.02, 1.3); // later syllable must not move the stop time
    assert.equal(r.resolve(.76, 1.3), .7);
  });
}

test("a startup click does not stop the clock; an uncertain alignment is not trusted", () => {
  const r = recording();
  r.sound(.1, .11, .2);
  r.sound(1.2, 1.6);
  assert.equal(r.resolve(0, 1.6), 1.2);
  assert.equal(r.resolve(.12, .5), undefined);
});

test("silence and constant noise never supply a measured response time", () => {
  const r = recording();
  assert.equal(r.resolve(.12, 1.5), undefined);
  r.sound(0, 3, .02);
  assert.equal(r.resolve(.12, 1.5), undefined);
});

test("a short syllable after 4.8s of silence retains its onset at both capture rates", () => {
  for(const rate of [16000,48000]) {
    const samples = new Float32Array(rate*5).fill(.0001);
    samples.fill(.05,Math.round(rate*4.8),Math.round(rate*4.95));
    const onset = new compiled.exports.SpeechOnset();
    onset.add(samples,rate);
    assert.equal(onset.resolve(4.82,4.95),4.8);
  }
});
