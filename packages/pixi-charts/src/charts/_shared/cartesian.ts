import { extent, max as d3max, min as d3min } from 'd3-array';
import { format as d3format } from 'd3-format';
import { scaleBand, scaleLinear, scaleTime, scaleUtc } from 'd3-scale';
import { timeFormat, utcFormat } from 'd3-time-format';

import { categoryLabels, fitBandLabel } from './categoryLabels.js';
import { Axis, type AxisOptions } from '../../core/Axis.js';
import { getCategoricalColor, type CategoricalSchemeName } from '../../core/ColorScheme.js';
import type { HitTester, Point } from '../../core/InteractionLayer.js';
import { resolveTheme, type ResolvedThemeColors } from '../../core/theme.js';
import {
  bandAdapter,
  linearAdapter,
  timeAdapter,
  type ScaleAdapter,
} from '../../core/ScaleAdapter.js';
import type { ChartSpec, FieldType } from '../../spec/ChartSpec.js';
import { lttb } from '../../utils/lttb.js';

/**
 * Internal module: logic shared between `LineChart`, `AreaChart`, and any
 * future cartesian (x/y axis) line-family charts. Consumed as plain
 * functions — both chart classes extend {@link import('../../core/Chart.js').Chart}
 * directly (composition, not inheritance). Nothing here is re-exported from
 * the package public surface (`src/index.ts`); the leading underscore on the
 * directory signals "internal to `charts/`".
 */

/** Downsampling cutoff: series larger than this get LTTB-reduced. */
export const DOWNSAMPLE_THRESHOLD = 10_000;
/** Target point count after downsampling. Trades resolution for draw cost. */
export const DOWNSAMPLE_TARGET = 2000;

/** Default margins, in CSS pixels. */
export const DEFAULT_MARGIN = { top: 24, right: 24, bottom: 40, left: 56 } as const;
/**
 * Extra inset added to the relevant margin (bottom for x-title, left for
 * y-title) when an axis title is set, so the title has room to render
 * outboard of the tick labels without clipping the plot area.
 */
export const AXIS_TITLE_SPACE = 24;
/** Default canvas size when no `options.width/height` or container size is available. */
export const DEFAULT_WIDTH = 600;
export const DEFAULT_HEIGHT = 400;
/** Default categorical scheme used when `encoding.color.scheme` is unset. */
export const DEFAULT_COLOR_SCHEME: CategoricalSchemeName = 'category10';
/** Hit-test pixel radius for continuous x-axes. */
export const HIT_TEST_RADIUS_PX = 20;
/**
 * Distinct color-group count above which categorical palettes wrap and
 * colors start repeating; we warn rather than silently produce ambiguous
 * series. The widest bundled scheme (`paired`) has 12 entries, so 20 is a
 * generous ceiling that still flags genuinely unreadable encodings.
 */
export const COLOR_GROUP_WARN_THRESHOLD = 20;

/**
 * X-axis domain element. `string` for band scales, `Date` for time scales,
 * `number` for linear. Charts carry this through with a discriminator
 * pattern so the hit-tester and axis types flow cleanly.
 */
export type XValue = number | string | Date;

/** A single point in a series, post-transformation. */
export interface CartesianPoint {
  /** Numeric x for math (epoch ms for temporal, band index for categorical, raw for quantitative). */
  xNum: number;
  /** Original-typed x (used for scale lookup). */
  xRaw: XValue;
  /** Numeric y. */
  y: number;
  /** Original row, preserved for tooltips and click datum. */
  datum: Record<string, unknown>;
  index: number;
}

type CartesianGap = Omit<CartesianPoint, 'y'> & { y: null };
type CartesianSample = CartesianPoint | CartesianGap;

/** A named series (one line or one filled area). */
export interface CartesianSeries {
  name: string;
  color: number;
  points: CartesianSample[];
  /** Whether this series was downsampled via LTTB. */
  downsampled: boolean;
}

export interface DrawableCartesianSeries extends CartesianSeries {
  /** Contiguous observations, separated by explicit null samples. */
  runs: CartesianPoint[][];
}

/** Hit-test result carried out of the InteractionLayer to the tooltip. */
export interface CartesianHit {
  series: CartesianSeries;
  point: CartesianPoint;
}

/**
 * Everything a cartesian chart needs after the data + scale layer is done:
 * grouped/downsampled series, the x/y adapters, and the two constructed
 * {@link Axis} instances (axis construction is byte-identical between Line
 * and Area, so it lives here rather than being duplicated per chart). The
 * caller owns margin math and the PIXI container assembly.
 */
export interface CartesianSetup {
  series: CartesianSeries[];
  xAdapter: ScaleAdapter<XValue>;
  yAdapter: ScaleAdapter<number>;
  xAxis: Axis<XValue>;
  yAxis: Axis<number>;
  plotWidth: number;
  plotHeight: number;
}

/**
 * Axis-rendering options threaded into {@link buildCartesianSetup}. Each is
 * optional; defaults preserve pre-Session-axis-options behavior (chrome on,
 * grid on, no titles).
 */
export interface CartesianAxisOptions {
  /** Render axis line, tick marks, tick labels, and title. Default `true`. */
  showAxes?: boolean;
  /** Render gridlines (currently y-axis only). Default `true`. */
  showGrid?: boolean;
  /** x-axis title text. */
  xTitle?: string;
  /** y-axis title text. */
  yTitle?: string;
  /**
   * Resolved chrome colors. When set, override the {@link Axis} defaults
   * for axis line / tick / label / grid color. Resolution happens in each
   * chart's render via {@link import('../../core/theme.js').resolveTheme} —
   * this helper stays unaware of the {@link import('../../core/theme.js').Theme}
   * concept.
   */
  colors?: ResolvedThemeColors;
}

/**
 * Build the data + scale layer for a cartesian chart: group `spec.data`
 * into series (by `encoding.color.field`, or one series if absent),
 * transform/sort/downsample points, assign categorical colors, and build
 * the x/y scales, adapters, and {@link Axis} instances.
 *
 * `plotWidth`/`plotHeight` are passed in because the caller derives them
 * from the live PIXI renderer dimensions and the resolved margin.
 *
 * **Behavior note (new in Session 5).** When a `color` encoding produces
 * more than {@link COLOR_GROUP_WARN_THRESHOLD} distinct series, a
 * `console.warn` is emitted: categorical palettes wrap, so colors would
 * silently repeat. This applies to every cartesian chart.
 *
 * The LTTB downsampling **notice** is *not* emitted here — series carry a
 * `downsampled` flag and each chart logs once per instance (preserving
 * pre-refactor LineChart behavior across resizes).
 *
 * **Known gap.** Stacking is not implemented; multi-series areas overlap.
 */
export function buildCartesianSetup(
  spec: ChartSpec,
  plotWidth: number,
  plotHeight: number,
  axisOpts: CartesianAxisOptions = {},
): CartesianSetup {
  const series = buildCartesianSeries(spec);
  return buildCartesianScales(spec, series, plotWidth, plotHeight, axisOpts);
}

/**
 * Series-only step of {@link buildCartesianSetup}: group data, sort, downsample,
 * and assign categorical colors. Exposed so a chart can determine its series
 * count (and therefore whether a legend is needed) before knowing the final
 * plot dimensions — relevant because the legend reduces plot width.
 */
export function buildCartesianSeries(spec: ChartSpec): DrawableCartesianSeries[] {
  return buildSeries(spec);
}

/**
 * Scales + axes step of {@link buildCartesianSetup}: build x/y adapters and
 * {@link Axis} instances against the supplied plot dimensions. Pair with
 * {@link buildCartesianSeries} when the chart needs to size the legend
 * before committing to a plot width.
 */
export function buildCartesianScales(
  spec: ChartSpec,
  series: CartesianSeries[],
  plotWidth: number,
  plotHeight: number,
  axisOpts: CartesianAxisOptions = {},
): CartesianSetup {
  const { xAdapter, xAxis } = buildXAxis(series, spec, plotWidth, axisOpts);
  const { yAdapter, yAxis } = buildYAxis(series, plotWidth, plotHeight, axisOpts);
  return { series, xAdapter, yAdapter, xAxis, yAxis, plotWidth, plotHeight };
}

/**
 * Result of {@link buildCartesianAxisPrep}: scales + adapters + the
 * {@link AxisOptions} a chart will pass into either `new Axis(...)`
 * (first render) or `axis.update(...)` (subsequent renders). No PIXI
 * primitives are constructed by this helper — that's the difference
 * from {@link buildCartesianScales}, which returns ready-made
 * {@link Axis} instances.
 */
export interface CartesianAxisPrep {
  series: CartesianSeries[];
  xAdapter: ScaleAdapter<XValue>;
  yAdapter: ScaleAdapter<number>;
  xAxisOpts: AxisOptions<XValue>;
  yAxisOpts: AxisOptions<number>;
  plotWidth: number;
  plotHeight: number;
}

/**
 * Build adapters and {@link AxisOptions} without constructing any
 * {@link Axis} instances. Used by cartesian charts that own the axis
 * lifecycle across init / update / resize — they create the axes once
 * and pass these options into `axis.update(...)` on every subsequent
 * render.
 */
export function buildCartesianAxisPrep(
  spec: ChartSpec,
  series: CartesianSeries[],
  plotWidth: number,
  plotHeight: number,
  axisOpts: CartesianAxisOptions = {},
): CartesianAxisPrep {
  const { xAdapter, xAxisOpts } = buildXAxisOpts(series, spec, plotWidth, axisOpts);
  const { yAdapter, yAxisOpts } = buildYAxisOpts(series, plotWidth, plotHeight, axisOpts);
  return { series, xAdapter, yAdapter, xAxisOpts, yAxisOpts, plotWidth, plotHeight };
}

/** Convert raw spec data into typed, grouped, sorted, downsampled series. */
function buildSeries(spec: ChartSpec): DrawableCartesianSeries[] {
  const xField = spec.encoding.x?.field ?? '';
  const yField = spec.encoding.y?.field ?? '';
  const xType = spec.encoding.x?.type ?? 'quantitative';

  const colorField = spec.encoding.color?.field;
  const scheme =
    (spec.encoding.color?.scheme as CategoricalSchemeName | undefined) ?? DEFAULT_COLOR_SCHEME;

  const transform = (row: Record<string, unknown>, index: number): CartesianSample | null => {
    const yRaw = row[yField];
    const y = toNumber(yRaw);
    if (y === null && yRaw !== null) return null;

    const xRaw = row[xField];
    let xVal: XValue;
    let xNum: number;
    if (xType === 'temporal') {
      const d = toDate(xRaw, spec.encoding.x?.utc);
      if (d === null) return null;
      xVal = d;
      xNum = d.getTime();
    } else if (xType === 'categorical') {
      xVal = String(xRaw);
      xNum = index;
    } else {
      const n = toNumber(xRaw);
      if (n === null) return null;
      xVal = n;
      xNum = n;
    }
    return { xRaw: xVal, xNum, y, datum: row, index };
  };

  const grouped = new Map<string, CartesianSample[]>();
  if (colorField === undefined) grouped.set('', []);
  for (const [index, row] of spec.data.entries()) {
    const key = colorField === undefined ? '' : stringifyKey(row[colorField]);
    let group = grouped.get(key);
    if (group === undefined) {
      group = [];
      grouped.set(key, group);
    }
    const sample = transform(row, index);
    if (sample !== null) group.push(sample);
  }

  // Sort alphabetically so the legend and color assignment are deterministic
  // across updates — Map insertion order tracks first-appearance in the data,
  // which can flip between regenerations of the same category set and cause
  // visible legend flicker. With no color encoding the only key is the empty
  // string, so sorting is a no-op.
  const seriesNames = [...grouped.keys()].sort();

  if (colorField !== undefined && seriesNames.length > COLOR_GROUP_WARN_THRESHOLD) {
    console.warn(
      `pixi-charts: color encoding on "${colorField}" produced ${String(seriesNames.length)} ` +
        `series, exceeding ${String(COLOR_GROUP_WARN_THRESHOLD)}. Categorical palettes wrap, ` +
        `so colors will repeat and series become visually ambiguous. Consider aggregating ` +
        `the data or using a field with fewer distinct values.`,
    );
  }

  const out: DrawableCartesianSeries[] = [];
  seriesNames.forEach((name, seriesIdx) => {
    const samples = grouped.get(name) ?? [];
    // Sort points by xNum so the line/area is drawn in order regardless of
    // the input ordering. Stable enough across categorical/quantitative/
    // temporal because xNum is a single numeric per point.
    samples.sort((a, b) => a.xNum - b.xNum);

    let downsampled = false;
    const points: CartesianSample[] = [];
    const runs: CartesianPoint[][] = [];
    let run: CartesianPoint[] = [];
    const flush = (): void => {
      if (run.length === 0) return;
      if (samples.length > DOWNSAMPLE_THRESHOLD) {
        const target = Math.max(3, Math.round((DOWNSAMPLE_TARGET * run.length) / samples.length));
        if (run.length > target) {
          run = lttb(
            run.map((p) => ({ x: p.xNum, y: p.y, point: p })),
            target,
          ).map((p) => p.point);
          downsampled = true;
        }
      }
      runs.push(run);
      for (const point of run) points.push(point);
      run = [];
    };
    for (const sample of samples) {
      if (sample.y === null) {
        flush();
        points.push(sample);
      } else {
        run.push(sample);
      }
    }
    flush();

    const color =
      seriesNames.length > 1
        ? getCategoricalColor(scheme, seriesIdx)
        : getCategoricalColor(scheme, 0);

    out.push({ name, color, points, runs, downsampled });
  });

  return out;
}

/**
 * Color-related Axis options derived from the resolved theme. Centralized so
 * every Axis constructor in the cartesian helpers can spread the same set.
 */
function axisColorOpts(axisOpts: CartesianAxisOptions): {
  labelColor?: number;
  lineColor?: number;
  gridColor?: number;
} {
  const c = axisOpts.colors;
  if (c === undefined) return {};
  return { labelColor: c.label, lineColor: c.axis, gridColor: c.grid };
}

/**
 * Build the x scale + adapter and the {@link AxisOptions} that would
 * configure the matching {@link Axis}. Pure — does not instantiate any
 * PIXI primitives. Charts that manage their own axis lifecycle (create
 * once, update on subsequent renders) call this directly; helpers that
 * need a constructed axis layer on top.
 */
function buildXAxisOpts(
  series: readonly CartesianSeries[],
  spec: ChartSpec,
  plotWidth: number,
  axisOpts: CartesianAxisOptions,
): { xAdapter: ScaleAdapter<XValue>; xAxisOpts: AxisOptions<XValue> } {
  const showChrome = axisOpts.showAxes ?? true;
  const title = axisOpts.xTitle;
  const colorOpts = axisColorOpts(axisOpts);
  const xType = spec.encoding.x?.type ?? 'quantitative';

  if (xType === 'temporal') {
    const dates = series.flatMap((s) => s.points.map((p) => p.xRaw as Date));
    const adapter = temporalAdapter(
      dates,
      [0, plotWidth],
      spec.encoding.x?.utc,
    ) as ScaleAdapter<XValue>;
    const opts: AxisOptions<XValue> = {
      scale: adapter,
      orientation: 'bottom',
      length: plotWidth,
      tickFormat: adapter.tickFormat(undefined, '%b %d'),
      showChrome,
      ...colorOpts,
      ...(title !== undefined ? { title } : {}),
    };
    return { xAdapter: adapter, xAxisOpts: opts };
  }
  if (xType === 'categorical') {
    const domain: string[] = [];
    const seen = new Set<string>();
    for (const s of series) {
      for (const p of s.points) {
        const v = p.xRaw as string;
        if (!seen.has(v)) {
          seen.add(v);
          domain.push(v);
        }
      }
    }
    const scale = scaleBand().domain(domain).range([0, plotWidth]).padding(0);
    const label = categoryLabels(spec, spec.encoding.x);
    const adapter = bandAdapter(scale) as unknown as ScaleAdapter<XValue>;
    const opts: AxisOptions<XValue> = {
      scale: adapter,
      orientation: 'bottom',
      length: plotWidth,
      ...(spec.encoding.x?.labelField !== undefined
        ? { tickFormat: (v: XValue) => fitBandLabel(label(String(v)), scale.bandwidth()) }
        : {}),
      showChrome,
      ...colorOpts,
      ...(title !== undefined ? { title } : {}),
    };
    return { xAdapter: adapter, xAxisOpts: opts };
  }
  // quantitative
  const xs = series.flatMap((s) => s.points.map((p) => p.xNum));
  const [a, b] = extent(xs);
  const scale = scaleLinear()
    .domain([a ?? 0, b ?? 1])
    .range([0, plotWidth]);
  const adapter = linearAdapter(scale) as unknown as ScaleAdapter<XValue>;
  const opts: AxisOptions<XValue> = {
    scale: adapter,
    orientation: 'bottom',
    length: plotWidth,
    tickFormat: (v) => d3format('~g')(v as number),
    showChrome,
    ...colorOpts,
    ...(title !== undefined ? { title } : {}),
  };
  return { xAdapter: adapter, xAxisOpts: opts };
}

/** Construct the x axis. Thin wrapper that pairs {@link buildXAxisOpts}
 * with `new Axis(...)` for callers that want a constructed primitive. */
function buildXAxis(
  series: readonly CartesianSeries[],
  spec: ChartSpec,
  plotWidth: number,
  axisOpts: CartesianAxisOptions,
): { xAdapter: ScaleAdapter<XValue>; xAxis: Axis<XValue> } {
  const { xAdapter, xAxisOpts } = buildXAxisOpts(series, spec, plotWidth, axisOpts);
  return { xAdapter, xAxis: new Axis<XValue>(xAxisOpts) };
}

/**
 * Build the y scale + adapter + {@link Axis}. The domain starts at zero
 * when all values are non-negative, otherwise spans `[min, max]` — this is
 * what makes a zero baseline land correctly for area fills even when the
 * data doesn't include zero.
 */
function buildYAxisOpts(
  series: readonly CartesianSeries[],
  plotWidth: number,
  plotHeight: number,
  axisOpts: CartesianAxisOptions,
): { yAdapter: ScaleAdapter<number>; yAxisOpts: AxisOptions<number> } {
  const ys = series.flatMap((s) => s.points.map((p) => p.y).filter((y): y is number => y !== null));
  const minY = d3min(ys) ?? 0;
  const maxY = d3max(ys) ?? 1;
  const domain: [number, number] = minY >= 0 ? [0, maxY] : [minY, maxY];
  const scale = scaleLinear().domain(domain).range([plotHeight, 0]).nice();
  const adapter = linearAdapter(scale);
  const showChrome = axisOpts.showAxes ?? true;
  const showGrid = axisOpts.showGrid ?? true;
  const title = axisOpts.yTitle;
  const colorOpts = axisColorOpts(axisOpts);
  const opts: AxisOptions<number> = {
    scale: adapter,
    orientation: 'left',
    length: plotHeight,
    tickFormat: (v) => d3format('~s')(v),
    showGrid,
    gridLength: plotWidth,
    showChrome,
    ...colorOpts,
    ...(title !== undefined ? { title } : {}),
  };
  return { yAdapter: adapter, yAxisOpts: opts };
}

function buildYAxis(
  series: readonly CartesianSeries[],
  plotWidth: number,
  plotHeight: number,
  axisOpts: CartesianAxisOptions,
): { yAdapter: ScaleAdapter<number>; yAxis: Axis<number> } {
  const { yAdapter, yAxisOpts } = buildYAxisOpts(series, plotWidth, plotHeight, axisOpts);
  return { yAdapter, yAxis: new Axis<number>(yAxisOpts) };
}

/**
 * Build a {@link HitTester} for a cartesian chart's plot area.
 *
 * Strategy depends on the x-adapter's `kind`:
 * - `'band'` — iterate the domain to find the band the pointer's x falls
 *   into, then return the closest point (by y) in any series for that band.
 * - `'continuous'` / `'time'` — pixel-radius nearest point across all
 *   series; returns `null` if nothing is within `radiusPx`.
 *
 * Pure function: takes a snapshot of `series` and the adapters and returns
 * a closure. Separated from the chart classes so unit tests can exercise
 * the strategy without standing up a PIXI Application.
 */
export function buildCartesianHitTester(
  series: readonly CartesianSeries[],
  xAdapter: ScaleAdapter<XValue>,
  yAdapter: ScaleAdapter<number>,
  radiusPx: number,
): HitTester<CartesianHit> {
  if (xAdapter.kind === 'band') {
    const bandwidth = xAdapter.bandwidth?.() ?? 0;
    return (point: Point): CartesianHit | null => {
      let bandX: string | null = null;
      for (const dom of xAdapter.ticks()) {
        const px = xAdapter.scale(dom);
        if (
          point.x >= px &&
          (point.x < px + bandwidth ||
            (point.x === xAdapter.range()[1] && point.x === px + bandwidth))
        ) {
          bandX = dom as string;
          break;
        }
      }
      if (bandX === null) return null;

      let best: CartesianHit | null = null;
      let bestDist = Infinity;
      for (const s of series) {
        for (const sp of s.points) {
          if (sp.xRaw !== bandX || sp.y === null) continue;
          const py = yAdapter.scale(sp.y);
          const d = Math.abs(py - point.y);
          if (d < bestDist) {
            bestDist = d;
            best = { series: s, point: sp };
          }
        }
      }
      return best;
    };
  }

  // Continuous (linear) and time. Use invert() to convert the pointer x
  // to a domain value, then bisect each series' sorted `xNum` list to
  // find the nearest candidate point cheaply. Final accept/reject is in
  // pixel space against `radiusPx`.
  const invertFn = xAdapter.invert?.bind(xAdapter);
  return (point: Point): CartesianHit | null => {
    let targetNum: number;
    if (invertFn !== undefined) {
      const inv = invertFn(point.x);
      targetNum = inv instanceof Date ? inv.getTime() : (inv as number);
    } else {
      targetNum = point.x;
    }

    let best: CartesianHit | null = null;
    let bestDist = Infinity;

    for (const s of series) {
      // Binary search for the first point with xNum >= targetNum.
      let lo = 0;
      let hi = s.points.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        const sp = s.points[mid];
        if (sp !== undefined && sp.xNum < targetNum) lo = mid + 1;
        else hi = mid;
      }
      // A null sample owns its nearest horizontal interval, even if a
      // neighbouring observation would fall within the pixel hit radius.
      const left = s.points[lo - 1];
      const right = s.points[lo];
      const leftDx = left ? Math.abs(xAdapter.scale(left.xRaw) - point.x) : Infinity;
      const rightDx = right ? Math.abs(xAdapter.scale(right.xRaw) - point.x) : Infinity;
      if ((left?.y === null && leftDx <= rightDx) || (right?.y === null && rightDx <= leftDx)) {
        continue;
      }
      // Check the candidate at `lo` and its left neighbour at `lo - 1`.
      for (const idx of [lo - 1, lo]) {
        const sp = s.points[idx];
        if (sp?.y == null) continue;
        const px = xAdapter.scale(sp.xRaw);
        const py = yAdapter.scale(sp.y);
        const dx = px - point.x;
        const dy = py - point.y;
        const d = Math.sqrt(dx * dx + dy * dy);
        if (d < bestDist) {
          bestDist = d;
          best = { series: s, point: sp };
        }
      }
    }
    if (best === null || bestDist > radiusPx) return null;
    return best;
  };
}

/**
 * Format the tooltip line for a cartesian hit: `xField: xValue • yField:
 * yValue`, with the x value formatted per its {@link FieldType}.
 */
export function formatCartesianTooltip(
  xField: string,
  yField: string,
  xType: FieldType,
  hit: CartesianHit,
  utc = false,
): string {
  let xStr: string;
  if (xType === 'temporal') {
    xStr = formatTemporalTooltip(hit.point.xRaw as Date, utc);
  } else if (xType === 'categorical') {
    xStr = hit.point.xRaw as string;
  } else {
    xStr = d3format('~g')(hit.point.xRaw as number);
  }
  const yStr = d3format(',.2~f')(hit.point.y);
  return `${xField}: ${xStr} • ${yField}: ${yStr}`;
}

/**
 * Format a generic two-field tooltip line: `${labelField}: ${label} •
 * ${valueField}: ${valueStr}`, with the numeric value formatted via
 * `d3-format`'s `,.2~f` — byte-identical numeric formatting to the y-value
 * in {@link formatCartesianTooltip}.
 *
 * BarChart's hit datum is a `{ category, value }` record, not a
 * {@link CartesianHit} (`{ series, point }`), so it cannot reuse
 * `formatCartesianTooltip` directly. This is an **additive sibling**, not a
 * refactor: the cartesian (series/point) charts keep calling
 * `formatCartesianTooltip` unchanged, so their tooltip output is provably
 * untouched by this session.
 */
export function formatCategoryValueTooltip(
  labelField: string,
  label: string,
  valueField: string,
  value: number,
): string {
  return `${labelField}: ${label} • ${valueField}: ${d3format(',.2~f')(value)}`;
}

/**
 * Resolve the effective plot margin from the spec, falling back to defaults.
 *
 * When `options.axisTitles.x` or `.y` is set, the relevant edge (bottom or
 * left) is enlarged by {@link AXIS_TITLE_SPACE} so the title has room to
 * render outboard of the tick labels without clipping the plot area. The
 * bump applies on top of any user-provided override — explicitly setting
 * `margin.left = 100` with a y-title still adds the inset.
 */
export function resolveMargin(spec: ChartSpec): {
  top: number;
  right: number;
  bottom: number;
  left: number;
} {
  const m = spec.options?.margin;
  const out = {
    top: m?.top ?? DEFAULT_MARGIN.top,
    right: m?.right ?? DEFAULT_MARGIN.right,
    bottom: m?.bottom ?? DEFAULT_MARGIN.bottom,
    left: m?.left ?? DEFAULT_MARGIN.left,
  };
  const xTitle = spec.options?.axisTitles?.x;
  const yTitle = spec.options?.axisTitles?.y;
  if (xTitle !== undefined && xTitle !== '') out.bottom += AXIS_TITLE_SPACE;
  if (yTitle !== undefined && yTitle !== '') out.left += AXIS_TITLE_SPACE;
  return out;
}

/**
 * Read the axis-rendering options from a spec, ready to thread into
 * {@link buildCartesianSetup} / {@link buildCartesianScales}. Centralizes the
 * defaults so individual charts don't each re-implement the `?? true` logic.
 */
export function resolveAxisOptions(spec: ChartSpec): CartesianAxisOptions {
  const xTitle = spec.options?.axisTitles?.x;
  const yTitle = spec.options?.axisTitles?.y;
  return {
    showAxes: spec.options?.showAxes ?? true,
    showGrid: spec.options?.showGrid ?? true,
    colors: resolveTheme(spec.options?.theme, spec.options?.colors),
    ...(xTitle !== undefined && xTitle !== '' ? { xTitle } : {}),
    ...(yTitle !== undefined && yTitle !== '' ? { yTitle } : {}),
  };
}

/**
 * Resolve the chrome theme from a spec. Charts that build their own
 * (non-cartesian) axes or legends — Pie, Heatmap — use this directly instead
 * of going through {@link resolveAxisOptions}.
 */
export function resolveChartTheme(spec: ChartSpec): ResolvedThemeColors {
  return resolveTheme(spec.options?.theme, spec.options?.colors);
}

/** Resolve the initial canvas width: explicit option → container size → default. */
export function resolveWidth(spec: ChartSpec, container: HTMLElement): number {
  return spec.options?.width ?? (container.clientWidth > 0 ? container.clientWidth : DEFAULT_WIDTH);
}

/** Resolve the initial canvas height: explicit option → container size → default. */
export function resolveHeight(spec: ChartSpec, container: HTMLElement): number {
  return (
    spec.options?.height ?? (container.clientHeight > 0 ? container.clientHeight : DEFAULT_HEIGHT)
  );
}

/**
 * Convert an unknown row value into a string key for series grouping.
 * Uses primitive-aware conversion so a `null` or `undefined` becomes the
 * empty string and arbitrary objects become a JSON snapshot rather than
 * the useless `'[object Object]'`.
 */
export function stringifyKey(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean' || typeof v === 'bigint') {
    return String(v);
  }
  return JSON.stringify(v);
}

/** Coerce a value (typically from `Record<string, unknown>`) to a number, or `null`. */
export function toNumber(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v !== '') {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

/** Build a calendar scale using the same zone for ticks and their labels. */
export function temporalAdapter(
  dates: readonly Date[],
  range: [number, number],
  utc = false,
): ScaleAdapter<Date> {
  const [lo, hi] = extent(dates);
  const scale = utc ? scaleUtc() : scaleTime();
  return timeAdapter(scale.domain([lo ?? new Date(0), hi ?? new Date(1)]).range(range));
}

/** Default date text for the chart's tooltip. */
export function formatTemporalTooltip(date: Date, utc = false): string {
  return (utc ? utcFormat : timeFormat)('%b %d, %Y')(date);
}

/** Coerce a value to a `Date`, or `null` if it can't be parsed. */
export function toDate(v: unknown, utc = false): Date | null {
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v;
  if (typeof v === 'string' || typeof v === 'number') {
    // ECMAScript already treats ISO date-only strings as UTC.
    const localIso =
      utc &&
      typeof v === 'string' &&
      /^(?:\d{4}|[+-]\d{6})-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/i.test(v);
    const d = new Date(localIso ? v + 'Z' : v);
    if (!Number.isNaN(d.getTime())) return d;
  }
  return null;
}
