import type { Point } from './InteractionLayer.js';

/**
 * Renders the hovered data row as trusted HTML or a styled element.
 * Use an element's `textContent` for labels from external data.
 */
export type TooltipRenderer = (row: Record<string, unknown>) => string | HTMLElement;

/**
 * Constructor options for {@link Tooltip}.
 */
export interface TooltipOptions {
  /**
   * Host element. The tooltip's `<div>` is appended here — NOT to
   * `document.body` — so it scopes inside the chart, respects ancestor CSS
   * isolation, and is cleaned up when the host is removed.
   */
  container: HTMLElement;
}

/** Pixel offset between the cursor and the tooltip's near edge. */
const CURSOR_OFFSET_PX = 8;

/**
 * DOM-based tooltip overlay positioned over the chart canvas.
 *
 * Why DOM and not a `PIXI.Text`:
 * - Wraps long strings with CSS without re-measuring on every frame.
 * - Accessible by default (screen readers see real text).
 * - Trivial to style and inspect.
 *
 * Why inline styles instead of a stylesheet:
 * - Zero CSS configuration for consumers.
 * - No risk of stylesheet pollution or scoping bugs.
 * - The tradeoff is no `:hover` / pseudo-class theming — acceptable, since
 *   the tooltip has `pointer-events: none` and is informational.
 */
export class Tooltip {
  private readonly container: HTMLElement;
  private el: HTMLDivElement | null;
  private lastRow: Record<string, unknown> | null = null;
  private _destroyed = false;

  constructor(
    opts: TooltipOptions,
    private readonly renderTooltip?: TooltipRenderer,
    private readonly formatTooltip?: (row: Record<string, unknown>) => string,
  ) {
    this.container = opts.container;

    // The tooltip element uses `position: absolute`, which resolves against
    // the nearest *positioned* ancestor — not the DOM parent. If the
    // container is `static` (the default), the tooltip would anchor to some
    // higher ancestor (often `<body>`) and appear far from the chart. Promote
    // a static container to `relative`; `relative` has no visual side effect
    // on the container's own layout. If the container is already positioned
    // (relative/absolute/fixed/sticky), leave it alone.
    if (typeof window !== 'undefined') {
      const computed = window.getComputedStyle(this.container).position;
      if (computed === '' || computed === 'static') {
        this.container.style.position = 'relative';
      }
    }

    const el = document.createElement('div');
    const s = el.style;
    s.position = 'absolute';
    s.pointerEvents = 'none';
    if (renderTooltip) {
      s.width = 'max-content';
      s.margin = '0';
    } else {
      s.background = '#ffffff';
      s.border = '1px solid #dddddd';
      s.borderRadius = '4px';
      s.padding = '6px 8px';
      s.boxShadow = '0 2px 8px rgba(0, 0, 0, 0.1)';
      s.maxWidth = '300px';
      s.fontFamily = 'inherit';
      s.fontSize = '12px';
      s.lineHeight = '1.4';
      s.color = '#222222';
    }
    s.display = 'none';
    s.boxSizing = 'border-box';
    s.zIndex = '10';
    s.left = '0px';
    s.top = '0px';

    this.container.appendChild(el);
    this.el = el;
  }

  /** `true` once {@link destroy} has run. */
  get destroyed(): boolean {
    return this._destroyed;
  }

  /**
   * Render the tooltip at the viewport-relative pointer position with the given
   * content, then make it visible.
   *
   * Performs edge avoidance against the container's bounding rect:
   *
   * 1. **Flip.** Default placement is below-and-right of the cursor. If
   *    that would overflow the right edge, the tooltip flips to the left
   *    of the cursor; if it would overflow the bottom, it flips above.
   * 2. **Clamp.** After flipping, the result is clamped to the container
   *    bounds so it remains fully visible even when:
   *    - the flipped position itself overflows (cursor near the left/top
   *      edge plus a tooltip wider than the available space on the cursor's
   *      preferred side), or
   *    - the tooltip is larger than the container in some dimension
   *      (clamps to `0` rather than escaping past the near edge).
   *
   * Reposition on every move, rebuilding content only when the row changes.
   *
   * @throws If called after {@link destroy}. Silent no-ops mask bugs.
   */
  show(position: Point, row: Record<string, unknown>, defaultText: () => string): void {
    if (this._destroyed || this.el === null) {
      throw new Error('Tooltip: cannot show() after destroy()');
    }

    const el = this.el;

    if (row !== this.lastRow) {
      if (this.renderTooltip) {
        const content = this.renderTooltip(row);
        if (typeof content === 'string') el.innerHTML = content;
        else el.replaceChildren(content);
      } else {
        el.textContent = this.formatTooltip ? this.formatTooltip(row) : defaultText();
      }
      this.lastRow = row;
      // Make visible before measuring.
      el.style.display = 'block';
    }

    const containerRect = this.container.getBoundingClientRect();
    const x = position.x - containerRect.left;
    const y = position.y - containerRect.top;
    const tooltipW = el.offsetWidth;
    const tooltipH = el.offsetHeight;

    let left = x + CURSOR_OFFSET_PX;
    let top = y + CURSOR_OFFSET_PX;

    // Flip horizontally if the preferred (right-of-cursor) placement would
    // overflow the right edge. Same vertically for the bottom edge.
    if (left + tooltipW > containerRect.width) {
      left = x - tooltipW - CURSOR_OFFSET_PX;
    }
    if (top + tooltipH > containerRect.height) {
      top = y - tooltipH - CURSOR_OFFSET_PX;
    }

    // Clamp into the container. Handles:
    // (1) Initial top/left overflow — `x`/`y` near 0 with no flip
    //     ever triggered (cursor in the top-left corner).
    // (2) Flipped position still overflows the opposite edge — cursor near
    //     left/top with a tooltip wider/taller than the cursor's offset.
    // (3) Tooltip larger than container — `containerRect - tooltip` goes
    //     negative; `Math.max(0, …)` pins the upper bound to `0` so the
    //     tooltip aligns to the near edge rather than escaping past it.
    const maxLeft = Math.max(0, containerRect.width - tooltipW);
    const maxTop = Math.max(0, containerRect.height - tooltipH);
    if (left < 0) left = 0;
    else if (left > maxLeft) left = maxLeft;
    if (top < 0) top = 0;
    else if (top > maxTop) top = maxTop;

    el.style.left = `${String(left)}px`;
    el.style.top = `${String(top)}px`;
  }

  /**
   * Hide the tooltip without removing it from the DOM. Subsequent
   * {@link show} calls are cheap because no element creation is needed.
   * Calling on a destroyed tooltip is a silent no-op.
   */
  hide(): void {
    if (this._destroyed || this.el === null) return;
    this.lastRow = null;
    this.el.style.display = 'none';
  }

  /**
   * Remove the tooltip element from the DOM and release internal references.
   * Idempotent — calling more than once is safe.
   */
  destroy(): void {
    if (this._destroyed) return;
    this._destroyed = true;
    this.lastRow = null;

    if (this.el !== null) {
      this.el.parentNode?.removeChild(this.el);
      this.el = null;
    }
  }
}
