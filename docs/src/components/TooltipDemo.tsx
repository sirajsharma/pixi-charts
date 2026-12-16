import { useCallback, useState } from 'react';
import type { Chart } from 'pixi-charts';
import { measurementSpec } from '../examples/measurement-tooltip';
import { barVerticalSpec } from '../examples/bar-vertical';
import { monthlyUsersTooltip } from '../examples/monthly-users-tooltip';
import '../styles/monthly-users-tooltip.css';
import { LiveChart } from './LiveChart';

export function TooltipDemo() {
  return (
    <LiveChart
      spec={barVerticalSpec}
      renderTooltip={monthlyUsersTooltip}
      height={360}
      ariaLabel="Monthly active users by month"
    />
  );
}

const formatReading = (row: Record<string, unknown>) => String(row.reading);

export function MeasurementDemo() {
  const [reading, setReading] = useState('');
  const onReady = useCallback((_duration: number, chart: Chart) => {
    chart.on('hover', (event) => {
      setReading(event ? formatReading(event.datum) : '');
    });
  }, []);
  return (
    <>
      <LiveChart
        spec={measurementSpec}
        formatTooltip={formatReading}
        onReady={onReady}
        height={240}
        ariaLabel="Measurement by sample"
      />
      <output>{reading ? `Reading: ${reading}` : 'Hover over a sample.'}</output>
    </>
  );
}
