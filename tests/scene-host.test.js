import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { hostScene } from '../src/scene-host.js';

function fakeScenes() {
  const created = [];
  const create = canvas => {
    const scene = { canvas: canvas ?? new EventTarget(), disposed: 0, dispose() { this.disposed += 1; } };
    created.push(scene);
    return scene;
  };
  return { created, create };
}

function fakeTimers() {
  const pending = new Map();
  let next = 0;
  return {
    pending,
    setTimer(fn, ms) { pending.set(++next, { fn, ms }); return next; },
    clearTimer(id) { pending.delete(id); },
    runAll() { const due = [...pending.values()]; pending.clear(); due.forEach(({ fn }) => fn()); },
  };
}

const lose = canvas => {
  const event = new Event('webglcontextlost', { cancelable: true });
  canvas.dispatchEvent(event);
  return event;
};
const restore = canvas => canvas.dispatchEvent(new Event('webglcontextrestored'));

test('scene host reports loading, then mounts the scene once the chunk arrives', async () => {
  const { created, create } = fakeScenes();
  const statuses = [];
  const host = hostScene({ load: async () => create, onStatus: status => statuses.push(status) });
  assert.deepEqual(statuses, ['loading']);
  await host.ready;
  assert.deepEqual(statuses, ['loading', 'ready']);
  assert.equal(created.length, 1);
  host.dispose();
  assert.equal(created[0].disposed, 1);
});

test('scene host falls back without throwing when the 3D chunk or WebGL is unavailable', async () => {
  const chunkError = new Error('Failed to fetch dynamically imported module');
  const failedLoad = [];
  await hostScene({ load: () => Promise.reject(chunkError), onStatus: (...args) => failedLoad.push(args) }).ready;
  assert.deepEqual(failedLoad, [['loading', undefined], ['load-failed', chunkError]]);

  const webglError = new Error('Error creating WebGL context.');
  const unsupported = [];
  await hostScene({ load: async () => () => { throw webglError; }, onStatus: (...args) => unsupported.push(args) }).ready;
  assert.deepEqual(unsupported, [['loading', undefined], ['unsupported', webglError]]);
});

test('scene host rebuilds the scene on the same canvas when a lost WebGL context is restored', async () => {
  const { created, create } = fakeScenes();
  const timers = fakeTimers();
  const statuses = [];
  const host = hostScene({ load: async () => create, onStatus: status => statuses.push(status), ...timers });
  await host.ready;
  const [first] = created;

  const lost = lose(first.canvas);
  assert.equal(lost.defaultPrevented, true, 'preventDefault lets the browser restore the context');
  assert.equal(first.disposed, 1, 'GPU resources are released while the context is lost');
  assert.equal(statuses.at(-1), 'restoring');
  assert.equal(timers.pending.size, 1);

  restore(first.canvas);
  assert.equal(timers.pending.size, 0, 'restoring in time cancels the fallback message');
  assert.equal(first.disposed, 1, 'a scene is disposed only once');
  assert.equal(created.length, 2);
  assert.equal(created[1].canvas, first.canvas);
  assert.equal(statuses.at(-1), 'ready');

  // Listeners stay registered once on the reused canvas, so a second loss is handled exactly once.
  const before = statuses.length;
  lose(first.canvas);
  restore(first.canvas);
  assert.deepEqual(statuses.slice(before), ['restoring', 'ready']);
  assert.equal(created.length, 3);

  host.dispose();
  assert.equal(created[2].disposed, 1);
  lose(first.canvas);
  restore(first.canvas);
  assert.equal(created.length, 3, 'a disposed host ignores further context events');
});

test('scene host shows the fallback if restoring takes too long, and still recovers later', async () => {
  const { created, create } = fakeScenes();
  const timers = fakeTimers();
  const statuses = [];
  const host = hostScene({ load: async () => create, onStatus: status => statuses.push(status), restoreTimeout: 1234, ...timers });
  await host.ready;

  lose(created[0].canvas);
  assert.equal([...timers.pending.values()][0].ms, 1234);
  timers.runAll();
  assert.equal(statuses.at(-1), 'lost');

  restore(created[0].canvas);
  assert.equal(created.length, 2);
  assert.equal(statuses.at(-1), 'ready');
});

test('scene host reports a scene that cannot be rebuilt after restore as unsupported', async () => {
  let attempts = 0;
  const canvas = new EventTarget();
  const statuses = [];
  const host = hostScene({
    load: async () => () => {
      attempts += 1;
      if (attempts > 1) throw new Error('Error creating WebGL context.');
      return { canvas, dispose() {} };
    },
    onStatus: status => statuses.push(status),
    ...fakeTimers(),
  });
  await host.ready;
  lose(canvas);
  restore(canvas);
  assert.deepEqual(statuses, ['loading', 'ready', 'restoring', 'unsupported']);
});

test('scene host disposed while loading never mounts the scene', async () => {
  const { created, create } = fakeScenes();
  const statuses = [];
  const host = hostScene({ load: async () => create, onStatus: status => statuses.push(status) });
  host.dispose();
  await host.ready;
  assert.equal(created.length, 0);
  assert.deepEqual(statuses, ['loading']);
});

test('the first-load module graph from main.js never statically imports Three.js', () => {
  const seen = new Set();
  const visit = file => {
    if (seen.has(file)) return;
    seen.add(file);
    const source = readFileSync(file, 'utf8');
    // Static `import ... from '...'` and side-effect `import '...'`; dynamic import() is allowed.
    for (const [, specifier] of source.matchAll(/^\s*import\s+(?:[^'"()]*?\s+from\s+)?['"]([^'"]+)['"]/gm)) {
      assert.ok(!/^three(\/|$)/.test(specifier), `${file} statically imports ${specifier}`);
      assert.notEqual(specifier, './scene.js', `${file} statically imports the 3D scene`);
      if (specifier.startsWith('.') && specifier.endsWith('.js')) visit(resolve(dirname(file), specifier));
    }
  };
  visit(resolve(process.cwd(), 'src/main.js'));
  assert.ok(seen.has(resolve(process.cwd(), 'src/scene-host.js')));
});
