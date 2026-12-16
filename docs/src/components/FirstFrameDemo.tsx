import { useEffect, useRef, useState } from 'react';
import { render, type Chart, type ChartSpec } from 'pixi-charts';
import { gettingStartedBarSpec } from '../examples/getting-started-bar';
import { gettingStartedSpec } from '../examples/getting-started-spec';

export function FirstFrameDemo() {
  const panel = useRef<HTMLDivElement>(null);
  const current = useRef<Chart | null>(null);
  const [spec, setSpec] = useState<ChartSpec>(gettingStartedBarSpec);
  const [error, setError] = useState('');

  useEffect(() => () => current.current?.destroy(), []);

  useEffect(() => {
    const host = panel.current;
    if (!host) return;
    const next = document.createElement('div');
    Object.assign(next.style, { position: 'absolute', inset: '0', visibility: 'hidden' });
    host.appendChild(next);
    let cancelled = false;

    setError('');
    render({ ...spec, animation: { enter: false } }, next).then(
      (chart) => {
        if (cancelled) {
          chart.destroy();
          return;
        }
        const previous = current.current;
        current.current = chart;
        next.style.visibility = 'visible';
        previous?.destroy();
        host.replaceChildren(next);
      },
      () => {
        next.remove();
        if (!cancelled) setError('Replacement failed. The previous chart is still visible.');
      },
    );
    return () => {
      cancelled = true;
      if (next.style.visibility === 'hidden') next.remove();
    };
  }, [spec]);

  return (
    <>
      <div
        ref={panel}
        role="img"
        aria-label="Chart replacement preview"
        style={{ position: 'relative', height: 260, width: 480, maxWidth: '100%' }}
      />
      <button
        type="button"
        onClick={() => {
          setSpec(spec === gettingStartedSpec ? gettingStartedBarSpec : gettingStartedSpec);
        }}
      >
        Replace chart
      </button>{' '}
      <button
        type="button"
        onClick={() => {
          setSpec({ ...gettingStartedSpec, encoding: {} });
        }}
      >
        Try invalid spec
      </button>
      <p role="status">{error}</p>
    </>
  );
}
