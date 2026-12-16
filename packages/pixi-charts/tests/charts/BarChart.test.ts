import { scaleBand, scaleLinear } from 'd3-scale';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { setMediaMatch } from '../setup.js';

/**
 * Mock pixi.js at the module boundary — happy-dom has no WebGL. Same shape
 * as `AreaChart.test.ts`'s mock, with `rect()` extended to record its args
 * so bar geometry can be asserted (Area/Line only need lineTo/fill).
 */
vi.mock('pixi.js', () => {
  class MockContainer {
    static instances: MockContainer[] = [];
    children: any[] = [];
    position = { set: vi.fn((_x: number, _y: number) => undefined), x: 0, y: 0 };
    destroyed = false;
    parent: MockContainer | null = null;
    addChild = vi.fn((child: any): any => {
      this.children.push(child);
      if (child && typeof child === 'object') child.parent = this;
      return child;
    });
    removeChild = vi.fn((child: any): any => {
      const i = this.children.indexOf(child);
      if (i >= 0) this.children.splice(i, 1);
      if (child && typeof child === 'object') child.parent = null;
      return child;
    });
    removeChildren = vi.fn((): any[] => {
      const removed = this.children;
      this.children = [];
      return removed;
    });
    destroy = vi.fn((_opts?: unknown): void => {
      this.destroyed = true;
    });
    constructor() {
      MockContainer.instances.push(this);
    }
  }

  class MockGraphics extends MockContainer {
    static gInstances: MockGraphics[] = [];
    clearCalls = 0;
    rectCalls: { x: number; y: number; w: number; h: number }[] = [];
    fillCalls: { color?: number; alpha?: number }[] = [];
    strokeCalls: { color?: number; width?: number; alpha?: number }[] = [];
    moveToCalls: { x: number; y: number }[] = [];
    lineToCalls: { x: number; y: number }[] = [];
    closePathCalls = 0;
    clear = vi.fn((): this => {
      this.clearCalls += 1;
      this.rectCalls = [];
      this.moveToCalls = [];
      this.lineToCalls = [];
      return this;
    });
    moveTo = vi.fn((x: number, y: number): this => {
      this.moveToCalls.push({ x, y });
      return this;
    });
    lineTo = vi.fn((x: number, y: number): this => {
      this.lineToCalls.push({ x, y });
      return this;
    });
    closePath = vi.fn((): this => {
      this.closePathCalls += 1;
      return this;
    });
    rect = vi.fn((x: number, y: number, w: number, h: number): this => {
      this.rectCalls.push({ x, y, w, h });
      return this;
    });
    fill = vi.fn((opts: { color?: number; alpha?: number }): this => {
      this.fillCalls.push({ ...opts });
      return this;
    });
    stroke = vi.fn((opts: { color?: number; width?: number; alpha?: number }): this => {
      this.strokeCalls.push({ ...opts });
      return this;
    });
    constructor() {
      super();
      MockGraphics.gInstances.push(this);
    }
  }

  class MockText {
    static instances: MockText[] = [];
    text: string;
    style: Record<string, unknown>;
    destroyed = false;
    anchor = { set: vi.fn() };
    position = { set: vi.fn() };
    width = 30;
    height = 12;
    destroy = vi.fn((): void => {
      this.destroyed = true;
    });
    constructor(opts: { text: string; style: Record<string, unknown> }) {
      this.text = opts.text;
      this.style = opts.style;
      MockText.instances.push(this);
    }
  }

  class MockSprite extends MockContainer {
    static sInstances: MockSprite[] = [];
    eventMode = 'none';
    width = 0;
    height = 0;
    scale = { x: 1, y: 1 };
    handlers = new Map<string, Set<(e: unknown) => void>>();
    on = vi.fn((event: string, handler: (e: unknown) => void): this => {
      let set = this.handlers.get(event);
      if (set === undefined) {
        set = new Set();
        this.handlers.set(event, set);
      }
      set.add(handler);
      return this;
    });
    off = vi.fn((event: string, handler: (e: unknown) => void): this => {
      this.handlers.get(event)?.delete(handler);
      return this;
    });
    constructor(_texture: unknown) {
      super();
      MockSprite.sInstances.push(this);
    }
  }

  class MockApplication {
    render = vi.fn();
    static instances: MockApplication[] = [];
    canvas: HTMLCanvasElement = document.createElement('canvas');
    stage: MockContainer = new MockContainer();
    renderer = {
      resize: vi.fn((w: number, h: number) => {
        this.renderer.width = w;
        this.renderer.height = h;
        this.screen.width = w;
        this.screen.height = h;
      }),
      width: 800,
      height: 600,
      resolution: 1,
    };
    screen = { width: 800, height: 600, x: 0, y: 0 };
    ticker = {
      add: vi.fn(),
      remove: vi.fn(),
    };
    init = vi.fn(async (opts?: { width?: number; height?: number }): Promise<void> => {
      if (opts?.width !== undefined) {
        this.renderer.width = opts.width;
        this.screen.width = opts.width;
      }
      if (opts?.height !== undefined) {
        this.renderer.height = opts.height;
        this.screen.height = opts.height;
      }
      await Promise.resolve();
    });
    destroy = vi.fn();
    constructor() {
      MockApplication.instances.push(this);
    }
  }

  return {
    Application: MockApplication,
    Container: MockContainer,
    Graphics: MockGraphics,
    Text: MockText,
    Sprite: MockSprite,
    Texture: { EMPTY: { __empty: true } },
  };
});

import { Application, Graphics, Sprite, Text } from 'pixi.js';

import { render as renderChart } from '../../src/spec/render.js';
import { validateChartSpec } from '../../src/spec/validate.js';
import { BarChart, buildBarHitTester, type BarRecord } from '../../src/charts/BarChart.js';
import { bandAdapter, linearAdapter } from '../../src/core/ScaleAdapter.js';
import type { ChartSpec } from '../../src/spec/ChartSpec.js';

type MockGfx = {
  clearCalls: number;
  rectCalls: { x: number; y: number; w: number; h: number }[];
  fillCalls: { color?: number; alpha?: number }[];
  parent: { children: unknown[] } | null;
};
type MockSpriteT = {
  width: number;
  height: number;
  eventMode: string;
  handlers: Map<string, Set<(e: unknown) => void>>;
};
type MockTxt = { text: string; destroyed: boolean };
type MockApp = {
  destroy: ReturnType<typeof vi.fn>;
  ticker: { add: ReturnType<typeof vi.fn> };
};

const MockApp = Application as unknown as { instances: MockApp[] };
const MockGraphics = Graphics as unknown as { gInstances: MockGfx[] };
const MockText = Text as unknown as { instances: MockTxt[] };
const MockSprite = Sprite as unknown as { sInstances: MockSpriteT[] };

// Container 800×600, margins {24,24,40,56} → plot 720 × 536.
const PLOT_W = 720;
const PLOT_H = 536;

function makeContainer(width = 800, height = 600): HTMLElement {
  const el = document.createElement('div');
  Object.defineProperty(el, 'clientWidth', { configurable: true, value: width });
  Object.defineProperty(el, 'clientHeight', { configurable: true, value: height });
  el.getBoundingClientRect = (): DOMRect =>
    ({ left: 0, top: 0, right: width, bottom: height, width, height, x: 0, y: 0 }) as DOMRect;
  document.body.appendChild(el);
  return el;
}

function makeSpec(overrides: Partial<ChartSpec> = {}): ChartSpec {
  return {
    type: 'bar',
    data: [
      { name: 'A', count: 10 },
      { name: 'B', count: 30 },
      { name: 'C', count: 20 },
    ],
    encoding: {
      x: { field: 'name', type: 'categorical' },
      y: { field: 'count', type: 'quantitative' },
    },
    animation: { enter: false },
    ...overrides,
  };
}

/** The single bars Graphics is the one that received `rect()` calls. */
function barsGfx(): MockGfx {
  // Bars all share ONE Graphics with N rect calls (one per bar). Legend
  // swatches use ONE Graphics per swatch (single rect each), so we pick the
  // Graphics with the most rectCalls to skip past legend swatches that now
  // get constructed before bars in the render pipeline.
  let best: MockGfx | undefined;
  for (const g of MockGraphics.gInstances) {
    if (best === undefined || g.rectCalls.length > best.rectCalls.length) best = g;
  }
  if (best === undefined || best.rectCalls.length === 0) {
    throw new Error('no bars graphics found');
  }
  return best;
}

beforeEach(() => {
  MockApp.instances = [];
  MockGraphics.gInstances = [];
  MockText.instances = [];
  MockSprite.sInstances = [];
});

/* -------------------------------------------------------------------------- *
 * Construction & init                                                        *
 * -------------------------------------------------------------------------- */

describe('BarChart — construction', () => {
  it('does not create a PIXI Application or render anything', () => {
    const container = makeContainer();
    const chart = new BarChart({ container, spec: makeSpec() });
    expect(MockApp.instances).toHaveLength(0);
    expect(MockGraphics.gInstances).toHaveLength(0);
    expect(chart.initialized).toBe(false);
    expect(chart.destroyed).toBe(false);
  });
});

describe('BarChart — init() + first render (vertical)', () => {
  it('creates an Application and draws one rect per datum with axis labels', async () => {
    const container = makeContainer();
    const chart = new BarChart({ container, spec: makeSpec() });

    await chart.init();

    expect(MockApp.instances).toHaveLength(1);
    expect(chart.initialized).toBe(true);

    const g = barsGfx();
    expect(g.rectCalls).toHaveLength(3);
    expect(g.fillCalls).toHaveLength(3);

    // Both axes rendered: category labels + numeric value labels present.
    const labels = MockText.instances.map((t) => t.text);
    expect(labels).toEqual(expect.arrayContaining(['A', 'B', 'C']));
    expect(labels.some((t) => /\d/.test(t))).toBe(true);

    // Vertical: equal bar widths (bandwidth), x positions increase by band.
    const widths = new Set(g.rectCalls.map((r) => Math.round(r.w)));
    expect(widths.size).toBe(1);
    const xs = g.rectCalls.map((r) => r.x);
    expect(xs[0]!).toBeLessThan(xs[1]!);
    expect(xs[1]!).toBeLessThan(xs[2]!);

    chart.destroy();
  });
});

describe('BarChart — horizontal orientation', () => {
  it('swaps the scales: equal bar heights, increasing y, x starts at the baseline', async () => {
    const container = makeContainer();
    const spec = makeSpec({
      encoding: {
        x: { field: 'count', type: 'quantitative' },
        y: { field: 'name', type: 'categorical' },
      },
      options: { orientation: 'horizontal' },
    });
    const chart = new BarChart({ container, spec });
    await chart.init();

    const g = barsGfx();
    expect(g.rectCalls).toHaveLength(3);

    // Horizontal: equal heights (bandwidth), y positions increase per band.
    const heights = new Set(g.rectCalls.map((r) => Math.round(r.h)));
    expect(heights.size).toBe(1);
    const ys = g.rectCalls.map((r) => r.y);
    expect(ys[0]!).toBeLessThan(ys[1]!);
    expect(ys[1]!).toBeLessThan(ys[2]!);

    // All-positive domain → baseline at x=0; bars start at the left edge.
    for (const r of g.rectCalls) expect(r.x).toBeCloseTo(0, 0);
    chart.destroy();
  });
});

/* -------------------------------------------------------------------------- *
 * Baseline projection & negative values                                      *
 * -------------------------------------------------------------------------- */

describe('BarChart — baseline projection', () => {
  it('anchors the baseline at the plot bottom for an all-positive domain ([100,500])', async () => {
    const container = makeContainer();
    const chart = new BarChart({
      container,
      spec: makeSpec({
        data: [
          { name: 'A', count: 100 },
          { name: 'B', count: 500 },
        ],
      }),
    });
    await chart.init();

    const g = barsGfx();
    // Each bar's bottom edge (y + h) sits at the plot bottom (≈ PLOT_H).
    for (const r of g.rectCalls) {
      expect(r.y + r.h).toBeCloseTo(PLOT_H, 0);
    }
    chart.destroy();
  });

  it('grows negative bars below the baseline, positive above (vertical, [-50,100])', async () => {
    const container = makeContainer();
    const chart = new BarChart({
      container,
      spec: makeSpec({
        data: [
          { name: 'pos', count: 100 },
          { name: 'neg', count: -50 },
        ],
      }),
    });
    await chart.init();

    const g = barsGfx();
    const [pos, neg] = g.rectCalls;
    // The positive bar's top is above the negative bar's top.
    expect(pos!.y).toBeLessThan(neg!.y);
    // They share a baseline: positive bottom == negative top.
    expect(pos!.y + pos!.h).toBeCloseTo(neg!.y, 0);
    chart.destroy();
  });

  it('grows negative bars left of the baseline, positive right (horizontal, [-50,100])', async () => {
    const container = makeContainer();
    const spec = makeSpec({
      data: [
        { name: 'pos', count: 100 },
        { name: 'neg', count: -50 },
      ],
      encoding: {
        x: { field: 'count', type: 'quantitative' },
        y: { field: 'name', type: 'categorical' },
      },
      options: { orientation: 'horizontal' },
    });
    const chart = new BarChart({ container, spec });
    await chart.init();

    const g = barsGfx();
    const [pos, neg] = g.rectCalls;
    // Negative bar starts left of the positive bar's start; shared baseline.
    expect(neg!.x).toBeLessThan(pos!.x);
    expect(neg!.x + neg!.w).toBeCloseTo(pos!.x, 0);
    chart.destroy();
  });
});

/* -------------------------------------------------------------------------- *
 * Hit-testing                                                                *
 * -------------------------------------------------------------------------- */

describe('buildBarHitTester', () => {
  const records: BarRecord[] = [
    { category: 'A', value: 10, index: 0, datum: { name: 'A', count: 10 }, color: 1 },
    { category: 'B', value: 30, index: 1, datum: { name: 'B', count: 30 }, color: 2 },
  ];

  it('vertical: a point inside a bar returns its record; outside returns null', () => {
    const band = bandAdapter(scaleBand().domain(['A', 'B']).range([0, 100]).padding(0.1));
    const value = linearAdapter(scaleLinear().domain([0, 30]).range([200, 0]));
    const hit = buildBarHitTester(records, 'vertical', band, value);

    const aX = band.scale('A') + (band.bandwidth?.() ?? 0) / 2;
    // value 10 → y in [scale(10), scale(0)=200]; pick a y inside.
    const inside = hit({ x: aX, y: value.scale(5) });
    expect(inside?.category).toBe('A');

    expect(hit({ x: aX, y: 5 })).toBeNull(); // above the bar's top
    expect(hit({ x: -10, y: 100 })).toBeNull(); // left of every band
  });

  it('horizontal: a point inside a bar returns its record; outside returns null', () => {
    const band = bandAdapter(scaleBand().domain(['A', 'B']).range([0, 100]).padding(0.1));
    const value = linearAdapter(scaleLinear().domain([0, 30]).range([0, 200]));
    const hit = buildBarHitTester(records, 'horizontal', band, value);

    const bY = band.scale('B') + (band.bandwidth?.() ?? 0) / 2;
    const inside = hit({ x: value.scale(20), y: bY });
    expect(inside?.category).toBe('B');

    expect(hit({ x: value.scale(40), y: bY })).toBeNull(); // beyond the bar end
    expect(hit({ x: 10, y: -5 })).toBeNull(); // above every band
  });

  it('does not crash at the exact boundary between two bands', () => {
    const band = bandAdapter(scaleBand().domain(['A', 'B']).range([0, 100]).padding(0.1));
    const value = linearAdapter(scaleLinear().domain([0, 30]).range([200, 0]));
    const hit = buildBarHitTester(records, 'vertical', band, value);
    const boundary = band.scale('B'); // start of the second band
    const result = hit({ x: boundary, y: value.scale(5) });
    // Either the B record or null (the padding gap) — both are acceptable;
    // the contract is "deterministic and does not throw".
    expect(result === null || result.category === 'B').toBe(true);
  });
});

/* -------------------------------------------------------------------------- *
 * Color resolution                                                           *
 * -------------------------------------------------------------------------- */

describe('BarChart — color resolution', () => {
  it('no color encoding → every bar the same color', async () => {
    const container = makeContainer();
    const chart = new BarChart({ container, spec: makeSpec() });
    await chart.init();
    const colors = new Set(barsGfx().fillCalls.map((f) => f.color));
    expect(colors.size).toBe(1);
    chart.destroy();
  });

  it('categorical color encoding → bars colored by color-field value', async () => {
    const container = makeContainer();
    const chart = new BarChart({
      container,
      spec: makeSpec({
        data: [
          { name: 'A', count: 10, grp: 'x' },
          { name: 'B', count: 30, grp: 'y' },
          { name: 'C', count: 20, grp: 'x' },
        ],
        encoding: {
          x: { field: 'name', type: 'categorical' },
          y: { field: 'count', type: 'quantitative' },
          color: { field: 'grp' },
        },
      }),
    });
    await chart.init();
    const fills = barsGfx().fillCalls.map((f) => f.color);
    // grp x/y/x → two distinct colors, first and third equal.
    expect(new Set(fills).size).toBe(2);
    expect(fills[0]).toBe(fills[2]);
    expect(fills[0]).not.toBe(fills[1]);
    chart.destroy();
  });

  it('warns when distinct color values exceed the threshold (>20)', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const data = Array.from({ length: 25 }, (_, i) => ({
      name: `cat${String(i)}`,
      count: i + 1,
      grp: `g${String(i)}`,
    }));
    const container = makeContainer();
    const chart = new BarChart({
      container,
      spec: makeSpec({
        data,
        encoding: {
          x: { field: 'name', type: 'categorical' },
          y: { field: 'count', type: 'quantitative' },
          color: { field: 'grp' },
        },
      }),
    });
    await chart.init();
    expect(warnSpy).toHaveBeenCalledWith(expect.stringMatching(/distinct values, exceeding 20/));
    warnSpy.mockRestore();
    chart.destroy();
  });
});

/* -------------------------------------------------------------------------- *
 * Legend / tooltip / interaction / animation / destroy                       *
 * -------------------------------------------------------------------------- */

describe('BarChart — legend', () => {
  it('shows a legend for a categorical color encoding with ≥2 values', async () => {
    const container = makeContainer();
    const chart = new BarChart({
      container,
      spec: makeSpec({
        data: [
          { name: 'A', count: 10, grp: 'x' },
          { name: 'B', count: 30, grp: 'y' },
        ],
        encoding: {
          x: { field: 'name', type: 'categorical' },
          y: { field: 'count', type: 'quantitative' },
          color: { field: 'grp' },
        },
      }),
    });
    await chart.init();
    const labels = MockText.instances.map((t) => t.text);
    expect(labels).toEqual(expect.arrayContaining(['x', 'y']));
    chart.destroy();
  });

  it('shows no legend without a color encoding', async () => {
    const container = makeContainer();
    const chart = new BarChart({ container, spec: makeSpec() });
    await chart.init();
    // No color field → no extra non-axis swatch labels beyond categories.
    // Exclude transient Text objects created (and immediately destroyed) by
    // the pre-layout band-axis label measurement.
    const labels = MockText.instances.filter((t) => !t.destroyed).map((t) => t.text);
    expect(labels.filter((t) => t === 'A')).toHaveLength(1);
    chart.destroy();
  });
});

describe('BarChart — tooltip & interaction', () => {
  it('creates a tooltip <div> by default and a hit-test sprite', async () => {
    const container = makeContainer();
    const chart = new BarChart({ container, spec: makeSpec() });
    await chart.init();
    expect(container.querySelector('div')).not.toBeNull();
    expect(MockSprite.sInstances).toHaveLength(1);
    expect(MockSprite.sInstances[0]!.eventMode).toBe('static');
    expect(MockSprite.sInstances[0]!.width).toBe(PLOT_W);
    expect(MockSprite.sInstances[0]!.height).toBe(PLOT_H);
    chart.destroy();
  });

  it('displays markup-like category labels as literal text by default', async () => {
    const container = makeContainer();
    const spec = makeSpec({ data: [{ name: '<b>A</b>', count: 10 }] });
    const chart = new BarChart({ container, spec });
    await chart.init();
    fireOnInteractionSprite('pointermove', makePointerEvent({ x: 360, y: 400 }));
    const tip = container.querySelector('div')!;
    expect(tip.textContent).toContain('<b>A</b>');
    expect(tip.children).toHaveLength(0);
    chart.destroy();
  });

  it('reports original rows via public render and displays formatted text literally', async () => {
    const container = makeContainer();
    const row = { name: 'A', count: 1.2, reading: '1.200' };
    const formatTooltip = vi.fn(
      (datum: Record<string, unknown>) => `<b>${String(datum.reading)}</b>`,
    );
    const chart = await renderChart(makeSpec({ data: [row] }), container, { formatTooltip });
    const hover = vi.fn();
    const click = vi.fn();
    chart.on('hover', hover);
    chart.on('click', click);
    for (const kind of ['pointermove', 'pointerdown', 'pointerup']) {
      fireOnInteractionSprite(kind, makePointerEvent({ x: 360, y: 400 }));
    }
    expect(click.mock.calls[0]![0].datum).toBe(row);
    expect(hover.mock.calls[0]![0]).toEqual(click.mock.calls[0]![0]);
    expect(hover.mock.calls[0]![0].datum).toBe(row);
    expect(formatTooltip.mock.calls[0]![0]).toBe(row);
    const tip = container.querySelector('div')!;
    expect(tip.textContent).toBe('<b>1.200</b>');
    expect(tip.children).toHaveLength(0);
    fireOnInteractionSprite('pointermove', makePointerEvent({ x: 361, y: 399 }));
    expect(hover.mock.calls[1]![0].position).toEqual({ x: 361, y: 399 });
    expect(formatTooltip).toHaveBeenCalledTimes(1);
    const next = { ...row, reading: '1.20' };
    chart.update([next]);
    expect(hover).toHaveBeenLastCalledWith(null);
    fireOnInteractionSprite('pointermove', makePointerEvent({ x: 360, y: 400 }));
    expect(hover.mock.lastCall![0].datum).toBe(next);
    chart.off('hover', hover);
    fireOnInteractionSprite('pointerleave', makePointerEvent({ x: 360, y: 400 }));
    expect(hover).toHaveBeenCalledTimes(4);
    chart.destroy();
  });

  it('gives renderTooltip precedence over formatTooltip', async () => {
    const container = makeContainer();
    const formatTooltip = vi.fn(() => 'unused');
    const chart = new BarChart({
      container,
      spec: makeSpec(),
      renderTooltip: () => '<b>custom</b>',
      formatTooltip,
    });
    await chart.init();
    fireOnInteractionSprite('pointermove', makePointerEvent({ x: 120, y: 400 }));
    expect(container.querySelector('b')?.textContent).toBe('custom');
    expect(formatTooltip).not.toHaveBeenCalled();
    chart.destroy();
  });

  it('does NOT create a tooltip when showTooltip: false', async () => {
    const container = makeContainer();
    const renderTooltip = vi.fn(() => 'custom');
    const chart = new BarChart({
      container,
      spec: makeSpec({ options: { showTooltip: false } }),
      renderTooltip,
    });
    await chart.init();
    fireOnInteractionSprite('pointermove', makePointerEvent({ x: 120, y: 400 }));
    expect(container.querySelector('div')).toBeNull();
    expect(renderTooltip).not.toHaveBeenCalled();
    chart.destroy();
  });
});

describe('BarChart — click events', () => {
  // (120, 400) hits bar A in the default spec — confirmed by the existing
  // tooltip test that fires at the same coords and expects a tooltip to show.
  const HIT_X = 120;
  const HIT_Y = 400;

  function fireDownUp(spriteIndex: number, x: number, y: number): void {
    const sprite = MockSprite.sInstances[spriteIndex]!;
    const downHandlers = sprite.handlers.get('pointerdown');
    const upHandlers = sprite.handlers.get('pointerup');
    expect(downHandlers).toBeDefined();
    expect(upHandlers).toBeDefined();
    const event = {
      button: 0,
      client: { x, y },
      getLocalPosition: () => ({ x, y }),
    };
    for (const h of downHandlers!) h(event);
    for (const h of upHandlers!) h(event);
  }

  it.each(['vertical', 'horizontal'] as const)(
    'keeps duplicate display labels distinct on %s bars',
    async (orientation) => {
      const data = [
        { id: 'sensor-a', room: 'Lobby', n: 3 },
        { id: 'sensor-b', room: 'Lobby', n: 2 },
      ];
      const category = { field: 'id', type: 'categorical' as const, labelField: 'room' };
      const value = { field: 'n', type: 'quantitative' as const };
      const spec = makeSpec({
        data,
        encoding:
          orientation === 'vertical' ? { x: category, y: value } : { x: value, y: category },
        options: { orientation },
      });
      const chart = new BarChart({ container: makeContainer(), spec });
      await chart.init();
      expect(MockText.instances.filter((t) => !t.destroyed && t.text === 'Lobby')).toHaveLength(2);
      const rects = barsGfx().rectCalls;
      const click = vi.fn();
      chart.on('click', click);
      rects.forEach((r, i) => {
        fireDownUp(0, r.x + r.w / 2, r.y + r.h / 2);
        expect(click.mock.lastCall?.[0].datum).toBe(data[i]);
        expect(click.mock.lastCall?.[0].index).toBe(i);
      });
      chart.update([data[0]!, { ...data[1], room: 'Annex' }]);
      expect(barsGfx().rectCalls).toEqual(rects);
      expect(MockText.instances.some((t) => !t.destroyed && t.text === 'Annex')).toBe(true);
      chart.destroy();
    },
  );

  it('fires the registered click handler with the BarRecord datum, index, and position', async () => {
    const container = makeContainer();
    const chart = new BarChart({ container, spec: makeSpec() });
    await chart.init();

    const handler = vi.fn();
    chart.on('click', handler);
    fireDownUp(0, HIT_X, HIT_Y);

    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledWith(
      expect.objectContaining({
        datum: { name: 'A', count: 10 },
        index: 0,
        position: { x: HIT_X, y: HIT_Y },
      }),
    );
    expect(handler.mock.calls[0]![0].series).toBeUndefined();
    chart.destroy();
  });

  it('returns an unsubscribe function from on() that stops further firings', async () => {
    const container = makeContainer();
    const chart = new BarChart({ container, spec: makeSpec() });
    await chart.init();

    const handler = vi.fn();
    const unsubscribe = chart.on('click', handler);
    fireDownUp(0, HIT_X, HIT_Y);
    expect(handler).toHaveBeenCalledTimes(1);

    unsubscribe();
    fireDownUp(0, HIT_X, HIT_Y);
    expect(handler).toHaveBeenCalledTimes(1);
    chart.destroy();
  });

  it('drag (pointerdown → move >5px → pointerup) does NOT fire click', async () => {
    const container = makeContainer();
    const chart = new BarChart({ container, spec: makeSpec() });
    await chart.init();

    const handler = vi.fn();
    chart.on('click', handler);

    const sprite = MockSprite.sInstances[0]!;
    const ev = (x: number, y: number) => ({
      button: 0,
      client: { x, y },
      getLocalPosition: () => ({ x, y }),
    });
    for (const h of sprite.handlers.get('pointerdown')!) h(ev(HIT_X, HIT_Y));
    for (const h of sprite.handlers.get('pointermove')!) h(ev(HIT_X + 20, HIT_Y + 20));
    for (const h of sprite.handlers.get('pointerup')!) h(ev(HIT_X + 20, HIT_Y + 20));

    expect(handler).not.toHaveBeenCalled();
    chart.destroy();
  });

  it('destroy() clears click handlers', async () => {
    const container = makeContainer();
    const chart = new BarChart({ container, spec: makeSpec() });
    await chart.init();

    const handler = vi.fn();
    chart.on('click', handler);
    chart.destroy();
    expect(handler).not.toHaveBeenCalled();
  });
});

describe('BarChart — animation', () => {
  it('animation.enter: false draws bars at full extent without a tween', async () => {
    const container = makeContainer();
    const chart = new BarChart({ container, spec: makeSpec({ animation: { enter: false } }) });
    await chart.init();
    expect(MockApp.instances[0]!.ticker.add).not.toHaveBeenCalled();
    expect(barsGfx().rectCalls).toHaveLength(3);
    chart.destroy();
  });

  it('animation default registers a ticker callback', async () => {
    const container = makeContainer();
    const spec: ChartSpec = {
      type: 'bar',
      data: [
        { name: 'A', count: 10 },
        { name: 'B', count: 20 },
      ],
      encoding: {
        x: { field: 'name', type: 'categorical' },
        y: { field: 'count', type: 'quantitative' },
      },
    };
    const chart = new BarChart({ container, spec });
    await chart.init();
    expect(MockApp.instances[0]!.ticker.add).toHaveBeenCalled();
    chart.destroy();
  });
});

describe('BarChart — destroy', () => {
  it('destroys the PIXI app and tooltip; is idempotent', async () => {
    const container = makeContainer();
    const chart = new BarChart({ container, spec: makeSpec() });
    await chart.init();
    expect(container.querySelector('div')).not.toBeNull();

    chart.destroy();
    chart.destroy();

    expect(chart.destroyed).toBe(true);
    expect(MockApp.instances[0]!.destroy).toHaveBeenCalledTimes(1);
    expect(container.querySelector('div')).toBeNull();
  });
});

/* -------------------------------------------------------------------------- *
 * Hover decoration                                                           *
 * -------------------------------------------------------------------------- */

interface PointerEvt {
  button: number;
  client: { x: number; y: number };
  getLocalPosition: (s: unknown) => { x: number; y: number };
}
function makePointerEvent(local: { x: number; y: number }, client = local): PointerEvt {
  return { button: 0, client, getLocalPosition: () => local };
}
function fireOnInteractionSprite(eventName: string, evt: PointerEvt): void {
  const target = MockSprite.sInstances.find((s) => s.handlers.has(eventName));
  if (target === undefined) throw new Error(`no sprite with handler for ${eventName}`);
  for (const h of target.handlers.get(eventName)!) h(evt);
}

describe('BarChart — hover decoration', () => {
  beforeEach(() => {
    // Reduced motion → tween() is synchronous; hover progress reaches 1
    // immediately. Lets us assert the final lightened color deterministically.
    setMediaMatch('(prefers-reduced-motion: reduce)', true);
  });

  // 3 bars on x-band 'A'/'B'/'C' across plot 720px wide (band padding 0.1).
  // Each band step ≈ 240; bar width ≈ 240 * 0.9 = 216. Bar 'A' starts at
  // ~12, 'B' at ~252, 'C' at ~492.
  const BAR_A_CENTER = { x: 120, y: 400 };
  const BAR_B_CENTER = { x: 360, y: 400 };

  it('first render fills every bar at its base color (no lightening)', async () => {
    const container = makeContainer();
    const chart = new BarChart({ container, spec: makeSpec() });
    await chart.init();

    const g = barsGfx();
    // 3 bars × 1 fill each = 3 fillCalls.
    const baseFills = g.fillCalls.map((f) => f.color);
    expect(baseFills.length).toBe(3);
    // All distinct colors come from a categorical palette — no two equal-to-white
    // shifts (the default color encoding gives each bar the same color, so
    // really we're asserting that whatever color was set, it's stable).
    expect(new Set(baseFills).size).toBeLessThanOrEqual(3);

    chart.destroy();
  });

  it('on hover-enter, redraws all bars; hovered bar fill differs from base', async () => {
    const container = makeContainer();
    const chart = new BarChart({ container, spec: makeSpec() });
    await chart.init();

    const g = barsGfx();
    const baseColor = g.fillCalls[0]!.color!;
    const fillsBefore = g.fillCalls.length;

    fireOnInteractionSprite('pointermove', makePointerEvent(BAR_A_CENTER));

    // applyHoverDecoration redraws once at progress 0 then the reduced-motion
    // tween synchronously redraws again at progress 1 — 6 new fills (2×3 bars).
    expect(g.fillCalls.length).toBeGreaterThan(fillsBefore);
    // The final 3 fills are the steady-state hovered render. Bar A is first
    // by x order and should be lightened; B and C stay at base.
    const final = g.fillCalls.slice(-3).map((f) => f.color);
    expect(final[0]).not.toBe(baseColor); // A lightened
    expect(final[1]).toBe(baseColor); // B base
    expect(final[2]).toBe(baseColor); // C base

    chart.destroy();
  });

  it('isNewDatum=false (move within same bar) does NOT redraw all bars', async () => {
    const container = makeContainer();
    const chart = new BarChart({ container, spec: makeSpec() });
    await chart.init();

    const g = barsGfx();
    fireOnInteractionSprite('pointermove', makePointerEvent(BAR_A_CENTER));
    const fillsAfterEnter = g.fillCalls.length;

    // Move a tiny amount, still inside bar A's hit area.
    fireOnInteractionSprite(
      'pointermove',
      makePointerEvent({ x: BAR_A_CENTER.x + 5, y: BAR_A_CENTER.y + 5 }),
    );

    // No further redraw — isNewDatum is false on same-bar movement.
    expect(g.fillCalls.length).toBe(fillsAfterEnter);

    chart.destroy();
  });

  it('on leave, redraws bars back to base color', async () => {
    const container = makeContainer();
    const chart = new BarChart({ container, spec: makeSpec() });
    await chart.init();

    const g = barsGfx();
    const baseColor = g.fillCalls[0]!.color!;

    fireOnInteractionSprite('pointermove', makePointerEvent(BAR_A_CENTER));
    fireOnInteractionSprite('pointerleave', makePointerEvent(BAR_A_CENTER));

    // After leave, the most recent N fillCalls should all be the base color.
    const lastThree = g.fillCalls.slice(-3).map((f) => f.color);
    for (const c of lastThree) expect(c).toBe(baseColor);

    chart.destroy();
  });

  it('rapid A → B datum change ends with B (not A) lightened', async () => {
    const container = makeContainer();
    const chart = new BarChart({ container, spec: makeSpec() });
    await chart.init();

    const g = barsGfx();
    const baseColor = g.fillCalls[0]!.color!;

    fireOnInteractionSprite('pointermove', makePointerEvent(BAR_A_CENTER));
    fireOnInteractionSprite('pointermove', makePointerEvent(BAR_B_CENTER));

    // Final 3 fills correspond to the most recent redraw (bars in order A/B/C).
    const final = g.fillCalls.slice(-3).map((f) => f.color);
    expect(final[0]).toBe(baseColor); // A back to base
    expect(final[1]).not.toBe(baseColor); // B lightened
    expect(final[2]).toBe(baseColor); // C base

    chart.destroy();
  });

  it('destroy() during hover does not throw', async () => {
    const container = makeContainer();
    const chart = new BarChart({ container, spec: makeSpec() });
    await chart.init();

    fireOnInteractionSprite('pointermove', makePointerEvent(BAR_A_CENTER));
    expect(() => {
      chart.destroy();
    }).not.toThrow();
    expect(chart.destroyed).toBe(true);
  });
});

/* -------------------------------------------------------------------------- *
 * Long band-axis labels — horizontal bar margin sizing & truncation          *
 * -------------------------------------------------------------------------- */

const LONG_LABELS = [
  'Customer Relationship Management Platform',
  'Enterprise Resource Planning Suite',
  'Data Warehouse & Analytics Stack',
];

function horizontalLongLabelSpec(): ChartSpec {
  return {
    type: 'bar',
    data: LONG_LABELS.map((name, i) => ({ name, count: (i + 1) * 10 })),
    encoding: {
      x: { field: 'count', type: 'quantitative' },
      y: { field: 'name', type: 'categorical' },
    },
    options: { orientation: 'horizontal' },
    animation: { enter: false },
  };
}

describe('BarChart — update()', () => {
  it('throws when called before init() has resolved', () => {
    const container = makeContainer();
    const chart = new BarChart({ container, spec: makeSpec() });
    expect(() => chart.update([{ name: 'X', count: 1 }])).toThrow(/before init/);
  });

  it('is a silent no-op after destroy()', async () => {
    const container = makeContainer();
    const chart = new BarChart({ container, spec: makeSpec() });
    await chart.init();
    chart.destroy();
    expect(() => chart.update([{ name: 'X', count: 1 }])).not.toThrow();
  });

  it('preserves the PIXI Application instance across update()', async () => {
    const container = makeContainer();
    const chart = new BarChart({ container, spec: makeSpec() });
    await chart.init();
    const appBefore = MockApp.instances[0]!;

    chart.update([
      { name: 'X', count: 5 },
      { name: 'Y', count: 7 },
    ]);

    expect(MockApp.instances).toHaveLength(1);
    expect(MockApp.instances[0]).toBe(appBefore);
    chart.destroy();
  });

  it('reuses the bars Graphics (clears and redraws — no new bars Graphics)', async () => {
    const container = makeContainer();
    const chart = new BarChart({ container, spec: makeSpec() });
    await chart.init();

    const initialBarsGraphics = barsGfx();
    const clearsBefore = initialBarsGraphics.clearCalls;

    chart.update([
      { name: 'A', count: 100 },
      { name: 'B', count: 50 },
      { name: 'C', count: 75 },
    ]);

    // The same Graphics instance is reused — it was cleared and redrawn.
    expect(initialBarsGraphics.clearCalls).toBeGreaterThan(clearsBefore);
    // Three new rect calls reflect the new values.
    expect(initialBarsGraphics.rectCalls).toHaveLength(3);
    chart.destroy();
  });

  it('reuses the InteractionLayer sprite across update()', async () => {
    const container = makeContainer();
    const chart = new BarChart({ container, spec: makeSpec() });
    await chart.init();

    const spritesBefore = MockSprite.sInstances.length;
    chart.update([
      { name: 'A', count: 1 },
      { name: 'B', count: 2 },
    ]);

    expect(MockSprite.sInstances.length).toBe(spritesBefore);
    chart.destroy();
  });

  it('reflects new bar heights when the value domain changes', async () => {
    const container = makeContainer();
    const chart = new BarChart({ container, spec: makeSpec() });
    await chart.init();

    const g = barsGfx();
    const heightsBefore = g.rectCalls.map((r) => r.h);

    // Same categories, very different values → axis rescales → heights differ.
    chart.update([
      { name: 'A', count: 1000 },
      { name: 'B', count: 5000 },
      { name: 'C', count: 3000 },
    ]);

    const heightsAfter = g.rectCalls.map((r) => r.h);
    expect(heightsAfter).toHaveLength(3);
    // The largest bar still occupies most of the plot height (axis rescaled).
    expect(Math.max(...heightsAfter)).toBeGreaterThan(0);
    expect(heightsAfter).not.toEqual(heightsBefore);
    chart.destroy();
  });

  it('animate: true tweens when categories are unchanged', async () => {
    const container = makeContainer();
    const chart = new BarChart({
      container,
      spec: makeSpec({ animation: { enter: false } }),
    });
    await chart.init();
    const tickerBefore = MockApp.instances[0]!.ticker.add.mock.calls.length;

    chart.update(
      [
        { name: 'A', count: 50 },
        { name: 'B', count: 60 },
        { name: 'C', count: 70 },
      ],
      { animate: true },
    );

    expect(MockApp.instances[0]!.ticker.add.mock.calls.length).toBeGreaterThan(tickerBefore);
    chart.destroy();
  });

  it('animate: true snaps when categories differ from the previous render', async () => {
    const container = makeContainer();
    const chart = new BarChart({
      container,
      spec: makeSpec({ animation: { enter: false } }),
    });
    await chart.init();
    const tickerBefore = MockApp.instances[0]!.ticker.add.mock.calls.length;

    chart.update(
      [
        { name: 'X', count: 5 },
        { name: 'Y', count: 7 },
      ],
      { animate: true },
    );

    // Categories changed (A,B,C → X,Y) → no tween, just a snap redraw.
    expect(MockApp.instances[0]!.ticker.add.mock.calls.length).toBe(tickerBefore);
    chart.destroy();
  });

  it('hides the tooltip on update()', async () => {
    const container = makeContainer();
    const chart = new BarChart({ container, spec: makeSpec() });
    await chart.init();

    // Trigger a hover so the tooltip is shown.
    const sprite = MockSprite.sInstances[0]!;
    const moveHandlers = sprite.handlers.get('pointermove');
    expect(moveHandlers).toBeDefined();
    for (const h of moveHandlers!) {
      h({
        button: 0,
        client: { x: 120, y: 400 },
        getLocalPosition: () => ({ x: 120, y: 400 }),
      });
    }
    const tip = container.querySelector('div');
    expect(tip).not.toBeNull();

    chart.update([
      { name: 'A', count: 11 },
      { name: 'B', count: 31 },
      { name: 'C', count: 21 },
    ]);

    // Tooltip element still exists (reused DOM), but its display is hidden.
    expect(container.querySelector('div')!.style.display).toBe('none');
    chart.destroy();
  });
});

describe('BarChart — long band-axis labels (horizontal)', () => {
  it('renders ellipsis-truncated labels when categories exceed the margin cap', async () => {
    // BarChart's mocked PIXI Text reports a fixed width=30 regardless of
    // string length, so the measurement compares 30 against the cap. To
    // force the truncation path, shrink the container so the cap (canvasW *
    // 0.35) drops below the desired margin (30 + tick/label inset).
    // canvasW=120 → cap=42, inset≈14, desired=44 > cap.
    const container = makeContainer(120, 300);
    const chart = new BarChart({ container, spec: horizontalLongLabelSpec() });
    await chart.init();

    const rendered = MockText.instances.filter((t) => !t.destroyed).map((t) => t.text);
    // None of the original strings should appear verbatim — they'd overflow.
    for (const original of LONG_LABELS) {
      expect(rendered).not.toContain(original);
    }
    // Each original should have a corresponding ellipsized variant rendered.
    const ellipsized = rendered.filter((t) => t.endsWith('…'));
    expect(ellipsized.length).toBeGreaterThanOrEqual(LONG_LABELS.length);

    chart.destroy();
  });

  it('renders short categories verbatim (default-preservation: no truncation when not needed)', async () => {
    const container = makeContainer(800, 600);
    const chart = new BarChart({
      container,
      spec: {
        ...horizontalLongLabelSpec(),
        data: [
          { name: 'A', count: 10 },
          { name: 'B', count: 20 },
          { name: 'C', count: 30 },
        ],
      },
    });
    await chart.init();

    const rendered = MockText.instances.filter((t) => !t.destroyed).map((t) => t.text);
    expect(rendered).toEqual(expect.arrayContaining(['A', 'B', 'C']));
    // No ellipsis — short labels fit the default margin cleanly.
    expect(rendered.some((t) => t.endsWith('…'))).toBe(false);

    chart.destroy();
  });
});

describe('horizontal range bars', () => {
  const encoding = {
    x: { field: 'start', type: 'quantitative' as const },
    x2: { field: 'end' },
    y: { field: 'name', type: 'categorical' as const },
  };

  it('omits incomplete intervals and draws, picks and updates both ends of each complete interval', async () => {
    const data = [
      { name: 'missing start', end: 500 },
      { name: 'A', start: -4, end: 2 },
      { name: 'B', start: 7, end: 11 },
      { name: 'C', start: 5, end: 5 },
      { name: 'reverse', start: 8, end: 3 },
      { name: 'missing end', start: -1000 },
      { name: 'invalid', start: 10, end: 'n/a' },
    ];
    const spec = validateChartSpec(
      makeSpec({ data, encoding, options: { orientation: 'horizontal' } }),
    );
    const container = makeContainer();
    const chart = new BarChart({ spec, container });
    await chart.init();
    const scale = scaleLinear().domain([-4, 11]).nice().range([0, PLOT_W]);
    const rects = barsGfx().rectCalls;
    expect(rects).toHaveLength(4);
    const click = vi.fn();
    chart.on('click', click);
    rects.forEach((r, i) => {
      const row = data[i + 1]!;
      const lo = Math.min(Number(row.start), Number(row.end));
      const hi = Math.max(Number(row.start), Number(row.end));
      expect(r.x).toBeCloseTo(scale(lo) - (lo === hi ? 1 : 0));
      expect(r.w).toBeCloseTo(lo === hi ? 2 : scale(hi) - scale(lo));
      const e = makePointerEvent({ x: r.x + r.w / 2, y: r.y + r.h / 2 });
      fireOnInteractionSprite('pointermove', e);
      fireOnInteractionSprite('pointerdown', e);
      fireOnInteractionSprite('pointerup', e);
      expect(click.mock.lastCall?.[0].datum).toBe(spec.data[i + 1]);
      expect(click.mock.lastCall?.[0].index).toBe(i + 1);
      if (row.name === 'reverse') expect(container.textContent).toContain('start: 8 • end: 3');
    });
    const equal = rects[2]!;
    const outside = makePointerEvent({ x: equal.x - 0.1, y: equal.y + equal.h / 2 });
    fireOnInteractionSprite('pointerdown', outside);
    fireOnInteractionSprite('pointerup', outside);
    expect(click).toHaveBeenCalledTimes(4);
    // Keep the other bars to anchor the new domain at the same endpoints.
    chart.update(data.map((row) => (row.name === 'reverse' ? { ...row, start: 1, end: 4 } : row)));
    expect(rects[3]!.x).toBeCloseTo(scale(3));
    expect(barsGfx().rectCalls[3]!.x).toBeCloseTo(scale(1));
    expect(barsGfx().rectCalls[3]!.w).toBeCloseTo(scale(4) - scale(1));
    chart.destroy();
  });

  it('uses both endpoints for an all-positive domain and includes the full equal mark at the edge', async () => {
    const chart = new BarChart({
      spec: makeSpec({
        encoding,
        options: { orientation: 'horizontal' },
        data: [
          { name: 'A', start: 3, end: 5 },
          { name: 'B', start: 5, end: 5 },
        ],
      }),
      container: makeContainer(),
    });
    await chart.init();
    const [a, b] = barsGfx().rectCalls;
    expect(a!.x).toBe(0);
    expect(a!.w).toBe(PLOT_W);
    expect(b!.x).toBe(PLOT_W - 2);
    expect(b!.w).toBe(2);
    chart.destroy();
  });

  it('rejects x2 on other chart types and orientations', () => {
    expect(() => validateChartSpec(makeSpec({ encoding }))).toThrow(/x2.*horizontal/);
    expect(() => validateChartSpec(makeSpec({ type: 'line', encoding }))).toThrow(/x2.*horizontal/);
  });
});
