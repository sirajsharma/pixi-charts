import type { ChartSpec } from 'pixi-charts';

export const rangeSelectionSpec: ChartSpec = {
  type: 'line',
  data: [
    { time: '2024-03-09T00:00:00Z', count: 12 },
    { time: '2024-03-09T06:00:00Z', count: 7 },
    { time: '2024-03-12T00:00:00Z', count: 19 },
  ],
  encoding: {
    x: { field: 'time', type: 'temporal', utc: true },
    y: { field: 'count', type: 'quantitative' },
  },
  options: {
    xRangeSelection: true,
    margin: { left: 72, right: 24 },
  },
  animation: { enter: false },
};
