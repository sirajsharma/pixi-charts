import type { ChartSpec } from 'pixi-charts';

export const horizontalRangeSpec: ChartSpec = {
  type: 'bar',
  data: [
    { sample: 'A', low: -4, high: 2 },
    { sample: 'B', low: 7, high: 11 },
    { sample: 'C', low: 5, high: 5 },
  ],
  encoding: {
    x: { field: 'low', type: 'quantitative' },
    x2: { field: 'high' },
    y: { field: 'sample', type: 'categorical' },
  },
  options: { orientation: 'horizontal' },
  animation: { enter: false },
};
