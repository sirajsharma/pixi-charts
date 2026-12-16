import { truncateToWidth } from '../../core/text.js';
import type { ChartSpec, EncodingField } from '../../spec/ChartSpec.js';

/** Resolve the first supplied display label for each band key, in source order. */
export function categoryLabels(spec: ChartSpec, encoding?: EncodingField): (key: string) => string {
  const labels = new Map<string, string>();
  if (encoding?.labelField !== undefined) {
    for (const row of spec.data) {
      const key = String(row[encoding.field]);
      if (!labels.has(key) && row[encoding.labelField] != null) {
        labels.set(key, String(row[encoding.labelField]));
      }
    }
  }
  return (key) => labels.get(key) ?? key;
}

/** Fit horizontal display labels to the space between adjacent ticks. */
export function fitBandLabel(label: string, bandwidth: number): string {
  return truncateToWidth(label, { fontFamily: 'sans-serif', fontSize: 11 }, bandwidth);
}
