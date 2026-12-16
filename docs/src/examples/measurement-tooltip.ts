import type { ChartSpec } from 'pixi-charts';

export const measurementSpec: ChartSpec = {
  type: 'bar',
  data: [
    { sample: 'A', value: 1.2, reading: '1.200' },
    { sample: 'B', value: 1.35, reading: '1.350' },
  ],
  encoding: {
    x: { field: 'sample', type: 'categorical' },
    y: { field: 'value', type: 'quantitative' },
  },
};
