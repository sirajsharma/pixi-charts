import { truncateToWidth } from '../../core/text.js';
import type { ChartSpec, EncodingField } from '../../spec/ChartSpec.js';

/** Resolve the first supplied display label for each band key, in source order. */
export function categoryLabels(spec: ChartSpec, encoding?: EncodingField): (key: string) => string {
  const labels = new Map<string, string>();
  if (encoding?.labelField !== undefined) {
    for (const row of spec.data) {
      const key = String(row[encoding.field]);
      const value = row[encoding.labelField];
      if (value != null && !labels.has(key)) {
        const label =
          typeof value === 'string' ||
          typeof value === 'number' ||
          typeof value === 'boolean' ||
          typeof value === 'bigint'
            ? String(value)
            : JSON.stringify(value);
        labels.set(key, label);
      }
    }
  }
  return (key) => labels.get(key) ?? key;
}

/** Fit horizontal display labels to the space between adjacent ticks. */
export function fitBandLabel(label: string, bandwidth: number): string {
  return truncateToWidth(label, { fontFamily: 'sans-serif', fontSize: 11 }, bandwidth);
}
