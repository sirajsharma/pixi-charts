import type { ChartSpec } from 'pixi-charts';

export const categoryLabelsSpec: ChartSpec = {
  type: 'bar',
  data: [
    { sensor: 'sensor-a', room: 'Lobby', count: 12 },
    { sensor: 'sensor-b', room: 'Lobby', count: 19 },
  ],
  encoding: {
    x: { field: 'sensor', type: 'categorical', labelField: 'room' },
    y: { field: 'count', type: 'quantitative' },
  },
};
