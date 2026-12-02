import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { rolldown } from 'rolldown';

const geoPath = fileURLToPath(new URL('../src/geolocation.js', import.meta.url));
const bundle = await rolldown({
  input: geoPath,
  external: () => true,
});
const { output } = await bundle.generate({ format: 'cjs', exports: 'named' });
await bundle.close();
const javascript = output[0].code;

function load(readings) {
  let calls = 0;
  const context = {
    exports: {},
    require: () => ({ locationErrorMessage: e => `Location error ${e.code}` }),
    navigator: {
      geolocation: {
        getCurrentPosition(success, failure, options) {
          assert.equal(options.enableHighAccuracy, true);
          assert.equal(options.maximumAge, 0);
          const next = readings[calls++];
          if (typeof next === 'number') success({ coords: { latitude: 6.44, longitude: 7.49, accuracy: next } });
          else failure(next);
        },
      },
    },
    window: { setTimeout: callback => { callback(); return 1; } },
  };
  vm.runInNewContext(javascript, context);
  return { currentPosition: context.exports.currentPosition, calls: () => calls };
}

let test = load([800, 240, 12]);
assert.equal((await test.currentPosition({ targetAccuracy: 100 })).accuracy_meters, 12);
assert.equal(test.calls(), 3);
test = load([12]);
await test.currentPosition({ targetAccuracy: 100 });
assert.equal(test.calls(), 1);
test = load([800, 300, 900]);
assert.equal((await test.currentPosition({ targetAccuracy: 100 })).accuracy_meters, 300);
test = load([800, { code: 3 }]);
assert.equal((await test.currentPosition({ targetAccuracy: 100 })).accuracy_meters, 800);
test = load([{ code: 1 }]);
await assert.rejects(test.currentPosition({ targetAccuracy: 100 }), e => e.kind === 'denied');
assert.equal(test.calls(), 1);
test = load([800, { code: 1 }]);
await assert.rejects(test.currentPosition({ targetAccuracy: 100 }), e => e.kind === 'denied');
console.log('PASS: 6 geolocation sampling and permission cases');
