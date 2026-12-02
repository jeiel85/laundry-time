// Loads the 3D scene after the timer UI is ready, and rebuilds it when a lost WebGL context comes back.
// This file must not import Three.js: main.js loads it up front, and the 3D chunk stays out of the first load.
export const RESTORE_TIMEOUT_MS = 5000;

/**
 * @param {object} options
 * @param {() => Promise<(canvas?: EventTarget) => { canvas: EventTarget, dispose(): void }>} options.load
 *   Resolves to a function that builds one scene instance. It gets the previous canvas when rebuilding
 *   after a context restore, and returns the canvas it renders to.
 * @param {(status: 'loading' | 'ready' | 'restoring' | 'lost' | 'load-failed' | 'unsupported', error?: unknown) => void} options.onStatus
 *   'restoring' while the browser may still restore the context; 'lost' once that has taken longer than restoreTimeout.
 */
export function hostScene({
  load,
  onStatus = () => {},
  restoreTimeout = RESTORE_TIMEOUT_MS,
  setTimer = globalThis.setTimeout,
  clearTimer = globalThis.clearTimeout,
}) {
  let createScene = null;
  let instance = null;
  let canvas = null;
  let restoreTimer;
  let disposed = false;

  function report(status, error) {
    if (!disposed) onStatus(status, error);
  }
  function disposeInstance() {
    const current = instance;
    instance = null;
    try { current?.dispose(); }
    catch (error) { console.error('Disposing the 3D scene failed:', error); }
  }
  function mount() {
    try { instance = createScene(canvas ?? undefined); }
    catch (error) { report('unsupported', error); return; }
    if (canvas !== instance.canvas) {
      canvas = instance.canvas;
      canvas.addEventListener('webglcontextlost', contextLost);
      canvas.addEventListener('webglcontextrestored', contextRestored);
    }
    report('ready');
  }
  function contextLost(event) {
    // Without preventDefault the browser never fires webglcontextrestored.
    event.preventDefault();
    // Every GPU resource is gone with the context. Releasing them now is a silent no-op;
    // after the restore it would hit the new context and log "object does not belong to this context".
    disposeInstance();
    clearTimer(restoreTimer);
    restoreTimer = setTimer(() => report('lost'), restoreTimeout);
    report('restoring');
  }
  function contextRestored() {
    clearTimer(restoreTimer);
    disposeInstance();
    // Rebuild from scratch on the same canvas, so render targets such as the environment map are redrawn.
    mount();
  }

  report('loading');
  const ready = Promise.resolve()
    .then(load)
    .then(create => {
      if (disposed) return;
      createScene = create;
      mount();
    }, error => report('load-failed', error));

  return {
    ready,
    dispose() {
      disposed = true;
      clearTimer(restoreTimer);
      disposeInstance();
      if (canvas) {
        canvas.removeEventListener('webglcontextlost', contextLost);
        canvas.removeEventListener('webglcontextrestored', contextRestored);
        canvas.remove?.();
        canvas = null;
      }
    },
  };
}
