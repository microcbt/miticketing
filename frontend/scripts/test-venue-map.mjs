import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import vm from 'node:vm';
import { rolldown } from 'rolldown';

const require = createRequire(import.meta.url);
const pickerPath = fileURLToPath(new URL('../src/MapboxVenuePicker.jsx', import.meta.url));
const rawPickerSource = readFileSync(pickerPath, 'utf8');

async function compilePicker(token) {
  const bundle = await rolldown({
    input: pickerPath,
    external: () => true,
    plugins: [
      {
        name: 'patch-mapbox-token',
        load(id) {
          if (id === pickerPath) {
            return rawPickerSource.replace('import.meta.env.VITE_MAPBOX_ACCESS_TOKEN', JSON.stringify(token));
          }
          return null;
        },
      },
    ],
  });
  const { output } = await bundle.generate({ format: 'cjs', exports: 'named' });
  await bundle.close();
  return output[0].code;
}

const compiledCache = new Map();
async function harness(token = 'pk.test-only') {
  if (!compiledCache.has(token)) {
    compiledCache.set(token, await compilePicker(token));
  }
  const hooks = []; const effects = []; let cursor = 0;
  const maps = []; const markers = []; const circles = []; const layers = []; const observers = [];
  const layer = (options = {}) => ({ options, events: {}, removed: false,
    on(name, fn) { this.events[name] = fn; return this; },
    off() { this.events = {}; return this; },
    addTo() { return this; }, remove() { this.removed = true; },
    setLatLng(value) { this.point = value; return this; },
    getLatLng() { return { wrap: () => ({ lat: this.point[0], lng: this.point[1] }) }; },
    setRadius(value) { this.meters = value; return this; },
  });
  const L = {
    map(container, options) { const item = { ...layer(options), container,
      zoomControl: { setPosition() {} }, getZoom: () => options.zoom,
      setView(point, zoom) { this.center = point; this.zoom = zoom; },
      invalidateSize() { this.resized = true; },
    }; maps.push(item); return item; },
    tileLayer(url, options) { const item = { ...layer(options), url }; layers.push(item); return item; },
    marker(point, options) { const item = { ...layer(options), point }; markers.push(item); return item; },
    circle(point, options) { const item = { ...layer(options), point, meters: options.radius }; circles.push(item); return item; },
    divIcon: options => options,
  };
  const react = { ...require('react'),
    useRef(value) { const index = cursor++; return hooks[index] ??= { current: value }; },
    useState(value) { const index = cursor++; if (!(index in hooks)) hooks[index] = value;
      return [hooks[index], value => { hooks[index] = value; }]; },
    useEffect(fn, deps) { const index = cursor++; const previous = hooks[index];
      if (!previous || deps.some((value, i) => !Object.is(value, previous.deps[i]))) {
        effects.push(() => { previous?.cleanup?.(); hooks[index] = { deps, cleanup: fn() }; });
      }
    },
  };
  const exports = {};
  vm.runInNewContext(compiledCache.get(token), { exports, encodeURIComponent,
    ResizeObserver: class { constructor(fn) { this.fn = fn; observers.push(this); } observe() {} disconnect() { this.disconnected = true; } },
    require: id => id === 'react' ? react : id === 'react/jsx-runtime' ? require('react/jsx-runtime') : id === 'leaflet' ? L : id.endsWith('.css') ? {} : require(id),
  });
  return { maps, markers, circles, layers, observers,
    render(props) { cursor = 0; const tree = exports.MapboxVenuePicker(props); hooks[0].current = {}; while (effects.length) effects.shift()(); return tree; },
    cleanup() { for (const hook of hooks) hook?.cleanup?.(); },
  };
}
const props = { latitude: 6.4, longitude: 7.5, radiusMeters: 100, onChange() {} };
const content = tree => typeof tree === 'string' ? tree : Array.isArray(tree) ? tree.map(content).join(' ') : content(tree?.props?.children ?? '');

test('Leaflet uses Mapbox 512px tiles, lat/lng order and meter radius', async () => {
  const h = await harness(); const calls = [];
  h.render({ ...props, onChange: (...value) => calls.push(value) });
  assert.equal(h.maps.length, 1);
  assert.equal(h.maps[0].center.join(','), '6.4,7.5');
  assert.equal(h.circles[0].meters, 100);
  assert.equal(h.markers[0].options.draggable, true);
  assert.match(h.layers[0].url, /mapbox\/streets-v12\/tiles\/512/);
  assert.equal(h.layers[0].options.tileSize, 512);
  assert.equal(h.layers[0].options.zoomOffset, -1);
  assert.match(h.layers[0].options.attribution, /OpenStreetMap/);
  assert.match(h.layers[0].options.attribution, /Improve this map/);
  assert.deepEqual(calls, []);
  h.maps[0].events.click({ latlng: { wrap: () => ({ lat: 6.6, lng: 7.7 }) } });
  h.markers[0].point = [6.8, 7.9]; h.markers[0].events.dragend();
  assert.deepEqual(calls, [[6.6, 7.7], [6.8, 7.9]]);
  const updated = [];
  h.render({ ...props, latitude: 6.8, longitude: 7.9, radiusMeters: 500, onChange: (...point) => updated.push(point) });
  assert.equal(h.maps.length, 1);
  assert.equal(h.circles[0].meters, 500);
  h.markers[0].events.dragend();
  assert.deepEqual(updated, [[6.8, 7.9]]);
  h.observers[0].fn(); assert.equal(h.maps[0].resized, true);
  h.cleanup(); assert.equal(h.maps[0].removed, true); assert.equal(h.observers[0].disconnected, true);
  assert.deepEqual(h.layers[0].events, {});
});

test('clearing coordinates removes both overlays; missing token never creates a map', async () => {
  const h = await harness(); h.render(props);
  h.render({ ...props, latitude: null, longitude: null });
  assert.equal(h.markers[0].removed, true); assert.equal(h.circles[0].removed, true);
  const missing = await harness('');
  assert.match(content(missing.render(props)), /Coordinate fields remain fully functional/);
  assert.equal(missing.maps.length, 0);
});

test('tile errors are explained without exposing provider URLs or tokens', async () => {
  const h = await harness(); h.render(props); h.layers[0].events.tileerror();
  const message = content(h.render(props));
  assert.match(message, /Map tiles could not load/);
  assert.doesNotMatch(message, /pk\.test|access_token/);
});
