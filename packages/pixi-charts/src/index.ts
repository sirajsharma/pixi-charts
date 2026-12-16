/**
 * `pixi-charts` — public entry point.
 *
 * Only named re-exports from this file. Internals (primitives like Axis,
 * Legend, Tooltip, InteractionLayer, ColorScheme, ScaleAdapter, the
 * animation helpers, and the LTTB downsampler) remain internal and can be
 * refactored freely. We can promote them to the public surface later if
 * there's demand — keeping it small now preserves freedom.
 */

// --- Spec API (primary entry point for most consumers) ---
export { render } from './spec/render.js';
export { validateChartSpec, ChartSpecValidationError } from './spec/validate.js';
export type {
  ChartSpec,
  ChartType,
  ChartEncoding,
  EncodingField,
  ColorEncoding,
  ChartOptions,
  AnimationOptions,
  FieldType,
} from './spec/ChartSpec.js';
export type { TooltipRenderer } from './core/Tooltip.js';
export type { Theme, ThemeColors } from './core/theme.js';

// --- Imperative API (escape hatch for advanced consumers) ---
export {
  Chart,
  type RenderOptions,
  type UpdateOptions,
  type ChartClickEvent,
  type ChartRangeSelectEvent,
  type ChartEventHandler,
  type ChartEventType,
} from './core/Chart.js';
export { LineChart } from './charts/LineChart.js';
export { AreaChart } from './charts/AreaChart.js';
export { BarChart } from './charts/BarChart.js';
export { ScatterChart } from './charts/ScatterChart.js';
export { HeatmapChart } from './charts/HeatmapChart.js';
export { PieChart } from './charts/PieChart.js';
