import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import vm from 'node:vm';
import { rolldown } from 'rolldown';

const require = createRequire(import.meta.url);
const read = file => readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8');

async function load(file, extraGlobals = {}) {
  const filePath = fileURLToPath(new URL(`../src/${file}`, import.meta.url));
  const bundle = await rolldown({
    input: filePath,
    external: () => true,
  });
  const { output } = await bundle.generate({ format: 'cjs', exports: 'named' });
  await bundle.close();
  const exports = {};
  vm.runInNewContext(output[0].code, {
    exports,
    require: id => id === 'react/jsx-runtime' ? require('react/jsx-runtime') : require(id),
    ...extraGlobals,
  });
  return exports;
}

test('quiz builder serializes objective choices, while surveys omit answer keys', async () => {
  const { buildLearning, emptyLearning } = await load('LearningTask.jsx');
  const data = { ...emptyLearning, questions: [{ prompt: 'Select B', kind: 'single', choices: 'A\nB', correct: '2' }] };
  assert.equal(JSON.stringify(buildLearning('quiz', data).assessment.questions[0].correct), '[1]');
  assert.equal(buildLearning('survey', data).assessment.questions[0].correct, undefined);
  assert.equal(JSON.stringify(buildLearning('physical', data)), '{}');
});
test('checkpoint builder preserves all/N-of-M policy without claiming watch proof', async () => {
  const { buildLearning, emptyLearning } = await load('LearningTask.jsx');
  const config = buildLearning('video', { ...emptyLearning, checkpoints: [{ position: '02:15', prompt: 'Code?', expected: 'IMPACT' }] });
  assert.equal(config.checkpoints.minimum_correct, null);
  assert.equal(config.checkpoints.items[0].expected, 'IMPACT');
  assert.match(read('LearningTask.jsx'), /not proof of watching/);
});
test('draft keys separate accounts, communities and entities; persistence is encrypted', async () => {
  const { draftScope } = await load('formRecovery.js');
  assert.notEqual(draftScope('a', 'community:1:task:1'), draftScope('b', 'community:1:task:1'));
  assert.notEqual(draftScope('a', 'community:1:task:1'), draftScope('a', 'community:2:task:1'));
  assert.notEqual(draftScope('a', 'community:1:task:1'), draftScope('a', 'community:1:task:2'));
  assert.equal(draftScope('', 'task:1'), '');
  assert.match(read('formRecovery.js'), /AES-GCM/);
  assert.match(read('formRecovery.js'), /beforeunload/);
  assert.doesNotMatch(read('formRecovery.js'), /localStorage\.setItem|access_token|refresh_token/);
});
test('focus helper focuses without scrolling an already visible editor', async () => {
  let focused = false; let scrolled = false;
  const exports = await load('RevealFocus.jsx', { window: { innerHeight: 800 } });
  const field = { focus: options => { assert.equal(options.preventScroll, true); focused = true; } };
  const section = { querySelector: () => field, getBoundingClientRect: () => ({ top: 100 }), scrollIntoView: () => { scrolled = true; } };
  exports.focusRevealed(section); assert.ok(focused); assert.equal(scrolled, false);
  section.getBoundingClientRect = () => ({ top: 900 }); exports.focusRevealed(section); assert.ok(scrolled);
});
test('evidence retains drafts, uses replay keys and renders persisted assessment results', () => {
  const source = read('Tasks.jsx');
  for (const text of ['await draft.flush()', 'idempotency_key: requestKey', 'Last assessment:', 'Discard evidence draft?', 'Close and keep draft', 'noopener noreferrer']) assert.ok(source.includes(text), text);
  assert.match(source, /required\.includes\('attachment'\)/);
  assert.match(read('OrganizerTaskQueue.jsx'), /max=\{policy\?\.community_points \?\? 0\}/);
});
test('dashboard requests stay parallel and have a bounded retry state', () => {
  const source = read('HomeDashboard.jsx');
  for (const text of ['Promise.all', '20000', 'controller.abort()', 'Retry dashboard', 'request took too long']) assert.ok(source.includes(text), text);
});
