import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MockResizeObserver } from '../setup.js';

/**
 * Mock the entire `pixi.js` module before importing anything that uses it.
 * happy-dom has no WebGL — a real PIXI Application would fail to init.
 *
 * The mocked Application records constructor calls and exposes `init`,
 * `renderer.resize`, and `destroy` spies so the Chart's lifecycle can be
 * verified without GPU.
 */
const { initialize } = vi.hoisted(() => ({ initialize: vi.fn<() => Promise<void>>() }));

vi.mock('pixi.js', () => {
  class MockApplication {
    render = vi.fn();
    static instances: MockApplication[] = [];

    canvas: HTMLCanvasElement = document.createElement('canvas');
    renderer = {
      resolution: 1,
      resize: vi.fn((_w: number, _h: number) => undefined),
    };
    init = vi.fn(async (opts: { resolution: number }): Promise<void> => {
      this.renderer.resolution = opts.resolution;
      // Intentionally async to mirror PIXI v8's contract.
      await initialize();
    });
    destroy = vi.fn();

    constructor() {
      MockApplication.instances.push(this);
    }
  }

  return { Application: MockApplication };
});

import { Application } from 'pixi.js';
import { Chart } from '../../src/core/Chart.js';

type MockApplication = InstanceType<typeof Application> & {
  init: ReturnType<typeof vi.fn>;
  destroy: ReturnType<typeof vi.fn>;
  renderer: { resize: ReturnType<typeof vi.fn> };
  canvas: HTMLCanvasElement;
};

const MockApp = Application as unknown as { instances: MockApplication[] };

/**
 * Concrete subclass for testing — records every call to `redrawData()` and
 * stores the swapped data for `replaceData()` assertions.
 */
class TestChart extends Chart {
  renderCalls = 0;
  lastData: readonly Record<string, unknown>[] | undefined;
  lastOptions: { animate?: boolean } | undefined;

  protected redrawData(options?: { animate?: boolean }): void {
    this.renderCalls += 1;
    this.lastOptions = options;
  }

  protected replaceData(newData: readonly Record<string, unknown>[]): void {
    this.lastData = newData;
  }

  // Expose the protected `addTween` to tests.
  public _addTween(cancel: () => void): void {
    this.addTween(cancel);
  }
}

function makeContainer(width = 800, height = 600): HTMLElement {
  const el = document.createElement('div');
  Object.defineProperty(el, 'clientWidth', { configurable: true, value: width });
  Object.defineProperty(el, 'clientHeight', { configurable: true, value: height });
  document.body.appendChild(el);
  return el;
}

beforeEach(() => {
  MockApp.instances = [];
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Chart — construction', () => {
  it('does not create a PIXI Application or call render', () => {
    const container = makeContainer();
    const chart = new TestChart({ container });
    expect(MockApp.instances).toHaveLength(0);
    expect(chart.renderCalls).toBe(0);
    expect(chart.initialized).toBe(false);
    expect(chart.destroyed).toBe(false);
  });
});

describe('Chart — init()', () => {
  it('creates one Application, awaits init, appends canvas, observes container', async () => {
    const container = makeContainer(640, 480);
    const chart = new TestChart({ container });

    await chart.init();

    expect(MockApp.instances).toHaveLength(1);
    const app = MockApp.instances[0]!;
    expect(app.init).toHaveBeenCalledTimes(1);
    expect(container.contains(app.canvas)).toBe(true);

    expect(MockResizeObserver.instances).toHaveLength(1);
    const ro = MockResizeObserver.instances[0]!;
    expect(ro.observed).toContain(container);

    expect(chart.initialized).toBe(true);
  });

  it('shares a single draw after scene construction with concurrent and late callers', async () => {
    const chart = new TestChart({ container: makeContainer() });
    const first = chart.init();
    expect(chart.init()).toBe(first);
    const app = MockApp.instances[0]!;
    vi.mocked(app.render).mockImplementation(() => {
      expect(chart.renderCalls).toBe(1);
      expect(chart.initialized).toBe(false);
    });
    await first;
    expect(chart.init()).toBe(first);
    expect(app.render).toHaveBeenCalledTimes(1);
  });

  it.each(['init', 'draw'])('preserves the original %s error for all callers', async (phase) => {
    const error = new Error(phase);
    if (phase === 'init') initialize.mockRejectedValueOnce(error);
    const chart = new TestChart({ container: makeContainer() });
    const ready = chart.init();
    const app = MockApp.instances[0]!;
    if (phase === 'draw')
      vi.mocked(app.render).mockImplementation(() => {
        throw error;
      });
    await expect(ready).rejects.toBe(error);
    await expect(chart.init()).rejects.toBe(error);
    expect(chart.initialized).toBe(false);
    expect(app.destroy).toHaveBeenCalledTimes(1);
  });

  it('aborts immediately and disposes a late renderer before attaching or drawing', async () => {
    let finish!: () => void;
    initialize.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
    );
    const container = makeContainer();
    const chart = new TestChart({ container });
    const ready = chart.init();
    chart.destroy();
    await expect(ready).rejects.toHaveProperty('name', 'AbortError');
    expect(chart.init()).toBe(ready);
    const app = MockApp.instances[0]!;
    expect(app.destroy).not.toHaveBeenCalled();
    finish();
    await vi.waitFor(() => expect(app.destroy).toHaveBeenCalledTimes(1));
    expect(container.contains(app.canvas)).toBe(false);
    expect(app.render).not.toHaveBeenCalled();
  });

  it('uses container clientWidth/clientHeight when no explicit dimensions are given', async () => {
    const container = makeContainer(321, 123);
    const chart = new TestChart({ container });
    await chart.init();

    const app = MockApp.instances[0]!;
    expect(app.init).toHaveBeenCalledWith(expect.objectContaining({ width: 321, height: 123 }));
  });

  it('uses explicit dimensions when provided', async () => {
    const container = makeContainer();
    const chart = new TestChart({ container, width: 500, height: 400 });
    await chart.init();

    const app = MockApp.instances[0]!;
    expect(app.init).toHaveBeenCalledWith(expect.objectContaining({ width: 500, height: 400 }));
  });

  it('is a no-op when called twice', async () => {
    const container = makeContainer();
    const chart = new TestChart({ container });
    await chart.init();
    await chart.init();
    expect(MockApp.instances).toHaveLength(1);
  });
});

describe('Chart — resize', () => {
  it('renders at a minimum of 2× and tracks higher display densities until destroyed', async () => {
    const density = vi.spyOn(window, 'devicePixelRatio', 'get').mockReturnValue(1);
    let query: MediaQueryList;
    const queries = vi.spyOn(window, 'matchMedia').mockImplementation((media) => {
      query = Object.assign(new EventTarget(), { media }) as MediaQueryList;
      return query;
    });
    const chart = new TestChart({ container: makeContainer(640, 360) });
    await chart.init();
    const app = MockApp.instances[0]!;
    expect(app.init).toHaveBeenCalledWith(
      expect.objectContaining({ width: 640, height: 360, resolution: 2, autoDensity: true }),
    );

    for (const [next, expected] of [
      [1.25, 2],
      [3, 3],
      [2.5, 2.5],
      [1, 2],
    ] as const) {
      expect(query!.media).toBe(`(resolution: ${String(window.devicePixelRatio)}dppx)`);
      density.mockReturnValue(next);
      query!.dispatchEvent(new Event('change'));
      expect(app.renderer.resolution).toBe(expected);
    }

    chart.destroy();
    density.mockReturnValue(3);
    query!.dispatchEvent(new Event('change'));
    expect(app.renderer.resolution).toBe(2);
    expect(queries).toHaveBeenCalledTimes(5);
  });

  it('forwards a container size change to the renderer and re-renders', async () => {
    const container = makeContainer(800, 600);
    const chart = new TestChart({ container });
    await chart.init();

    Object.defineProperty(container, 'clientWidth', { configurable: true, value: 1024 });
    Object.defineProperty(container, 'clientHeight', { configurable: true, value: 768 });

    const beforeRenders = chart.renderCalls;
    MockResizeObserver.instances[0]!.trigger([
      { contentRect: { width: 1024, height: 768 } as DOMRectReadOnly } as ResizeObserverEntry,
    ]);

    const app = MockApp.instances[0]!;
    expect(app.renderer.resize).toHaveBeenCalledWith(1024, 768);
    expect(chart.renderCalls).toBe(beforeRenders + 1);
  });

  it('ignores resize callbacks when width or height is 0', async () => {
    const container = makeContainer(800, 600);
    const chart = new TestChart({ container });
    await chart.init();

    Object.defineProperty(container, 'clientWidth', { configurable: true, value: 0 });
    Object.defineProperty(container, 'clientHeight', { configurable: true, value: 0 });

    MockResizeObserver.instances[0]!.trigger([]);
    const app = MockApp.instances[0]!;
    expect(app.renderer.resize).not.toHaveBeenCalled();
    expect(chart.renderCalls).toBe(1);
  });
});

describe('Chart — addTween / cancelAllTweens', () => {
  it('cancels tracked tweens on destroy', async () => {
    const container = makeContainer();
    const chart = new TestChart({ container });
    await chart.init();

    const cancel1 = vi.fn();
    const cancel2 = vi.fn();
    chart._addTween(cancel1);
    chart._addTween(cancel2);

    chart.destroy();

    expect(cancel1).toHaveBeenCalledTimes(1);
    expect(cancel2).toHaveBeenCalledTimes(1);
  });

  it('addTween after destroy invokes the cancel synchronously and does not retain it', async () => {
    const container = makeContainer();
    const chart = new TestChart({ container });
    await chart.init();
    chart.destroy();

    const cancel = vi.fn();
    chart._addTween(cancel);
    expect(cancel).toHaveBeenCalledTimes(1);

    // A second destroy must NOT call the same cancel again.
    chart.destroy();
    expect(cancel).toHaveBeenCalledTimes(1);
  });
});

describe('Chart — destroy()', () => {
  it('disconnects the observer, destroys the app with removeView: true, and flips destroyed', async () => {
    const container = makeContainer();
    const chart = new TestChart({ container });
    await chart.init();

    const app = MockApp.instances[0]!;
    const ro = MockResizeObserver.instances[0]!;

    chart.destroy();

    expect(ro.disconnect).toHaveBeenCalledTimes(1);
    expect(app.destroy).toHaveBeenCalledTimes(1);
    expect(app.destroy).toHaveBeenCalledWith(
      expect.objectContaining({ removeView: true }),
      expect.objectContaining({ children: true }),
    );
    expect(chart.destroyed).toBe(true);
  });

  it('is idempotent — second call is a no-op', async () => {
    const container = makeContainer();
    const chart = new TestChart({ container });
    await chart.init();

    chart.destroy();
    chart.destroy();

    const app = MockApp.instances[0]!;
    const ro = MockResizeObserver.instances[0]!;
    expect(app.destroy).toHaveBeenCalledTimes(1);
    expect(ro.disconnect).toHaveBeenCalledTimes(1);
  });

  it('can be called on a never-initialised chart without throwing', () => {
    const container = makeContainer();
    const chart = new TestChart({ container });
    expect(() => {
      chart.destroy();
    }).not.toThrow();
    expect(chart.destroyed).toBe(true);
  });

  it('does not invoke render after destroy when the observer fires late', async () => {
    const container = makeContainer();
    const chart = new TestChart({ container });
    await chart.init();
    const ro = MockResizeObserver.instances[0]!;

    chart.destroy();

    Object.defineProperty(container, 'clientWidth', { configurable: true, value: 200 });
    Object.defineProperty(container, 'clientHeight', { configurable: true, value: 200 });
    ro.trigger([]);

    expect(chart.renderCalls).toBe(1);
  });
});

describe('Chart — update()', () => {
  it('throws when called before init() has resolved', () => {
    const container = makeContainer();
    const chart = new TestChart({ container });
    expect(() => chart.update([{ x: 1 }])).toThrow(/before init/);
  });

  it('is a silent no-op after destroy() — does not throw, does not redraw', async () => {
    const container = makeContainer();
    const chart = new TestChart({ container });
    await chart.init();
    chart.destroy();

    const renderCallsBefore = chart.renderCalls;
    expect(() => chart.update([{ x: 1 }])).not.toThrow();
    expect(chart.renderCalls).toBe(renderCallsBefore);
    expect(chart.lastData).toBeUndefined();
  });

  it('calls replaceData with the new data and then drives a redrawData pass', async () => {
    const container = makeContainer();
    const chart = new TestChart({ container });
    await chart.init();

    const renderCallsBefore = chart.renderCalls;
    const data = [{ x: 1 }, { x: 2 }];
    chart.update(data);

    expect(chart.lastData).toBe(data);
    expect(chart.renderCalls).toBe(renderCallsBefore + 1);
  });

  it('preserves the PIXI Application instance across update() calls', async () => {
    const container = makeContainer();
    const chart = new TestChart({ container });
    await chart.init();

    const appBefore = MockApp.instances[0]!;
    chart.update([{ x: 1 }]);
    chart.update([{ x: 2 }]);

    expect(MockApp.instances).toHaveLength(1);
    expect(MockApp.instances[0]).toBe(appBefore);
  });

  it('forwards UpdateOptions to redrawData and clears them between calls', async () => {
    const container = makeContainer();
    const chart = new TestChart({ container });
    await chart.init();

    chart.update([{ x: 1 }], { animate: true });
    expect(chart.lastOptions).toEqual({ animate: true });

    chart.update([{ x: 2 }]);
    expect(chart.lastOptions).toBeUndefined();
  });
});
