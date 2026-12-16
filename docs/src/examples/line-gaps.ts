import type { ChartSpec } from 'pixi-charts';

export const lineGapsSpec: ChartSpec = {
  type: 'line',
  data: [null, 0, 5, null, 3, null, null].map((value, i) => ({
    day: `2024-03-${String(9 + i).padStart(2, '0')}`,
    value,
  })),
  encoding: {
    x: { field: 'day', type: 'temporal' },
    y: { field: 'value', type: 'quantitative' },
  },
  animation: { enter: false },
};
