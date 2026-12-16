import type { ChartSpec } from 'pixi-charts';

export const scatterUtcSpec: ChartSpec = {
  type: 'scatter',
  data: [
    { recorded: '2024-03-09', value: 2 },
    { recorded: '2024-03-10T03:30:00', value: 5 },
    { recorded: '2024-03-11T18:00:00-04:00', value: 3 },
    { recorded: '2024-03-12', value: 4 },
  ],
  encoding: {
    x: { field: 'recorded', type: 'temporal', utc: true },
    y: { field: 'value', type: 'quantitative' },
  },
  animation: { enter: false },
};
