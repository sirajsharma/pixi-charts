import { useCallback, useState } from 'react';
import type { Chart } from 'pixi-charts';
import { rangeSelectionSpec } from '../examples/range-selection';
import { LiveChart } from './LiveChart';

export function RangeSelectionDemo() {
  const [interval, setIntervalText] = useState('');
  const onReady = useCallback((_duration: number, chart: Chart) => {
    chart.on('rangeSelect', ({ start, end }) => {
      if (start instanceof Date && end instanceof Date) {
        setIntervalText(`${start.toISOString()} – ${end.toISOString()}`);
      }
    });
  }, []);
  return (
    <>
      <LiveChart
        spec={rangeSelectionSpec}
        onReady={onReady}
        height={300}
        ariaLabel="Sample count over time"
      />
      <output>{interval || 'Drag across the plot to choose an interval.'}</output>
    </>
  );
}
