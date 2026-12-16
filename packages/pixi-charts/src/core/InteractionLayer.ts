import { Container, Graphics, type FederatedPointerEvent, Sprite, Texture } from 'pixi.js';

/**
 * Maximum distance (in plot-area-local pixels) between pointer-down and
 * pointer-up for the gesture to count as a click. Beyond this, the
 * pending click is suppressed — we read it as a drag.
 */
const CLICK_MAX_DISTANCE_PX = 5;

/**
 * Maximum duration (ms) between pointer-down and pointer-up for the
 * gesture to count as a click. Beyond this, the pending click is
 * suppressed — we read it as a long press.
 */
const CLICK_MAX_DURATION_MS = 500;

/** A 2D coordinate. Used for both plot-area-local and page-global positions. */
export interface Point {
  x: number;
  y: number;
}

/**
 * Fired on every `pointermove` while the pointer is over a datum — both when
 * the datum changes *and* when the cursor moves within the same datum's hit
 * region. Consumers distinguish the two via {@link HoverEvent.isNewDatum}.
 */
export interface HoverEvent<D> {
  type: 'hover';
  /** The datum returned by the hit-tester for the current pointer position. */
  datum: D;
  /** Pointer position in plot-area-local coordinates (origin at the plot's top-left). */
  position: Point;
  /** Pointer position in page coordinates, suitable for positioning a DOM tooltip. */
  globalPosition: Point;
  /**
   * `true` if the cursor entered a new datum (datum differs from the previous
   * hover, or this is the first hover after a `leave` / hit-tester swap).
   * `false` if still over the same datum as the last hover — i.e. this is a
   * position update for the same datum. Use this flag to skip expensive
   * content re-renders (`formatTooltip`, etc.) while still letting position
   * updates flow through.
   */
  isNewDatum: boolean;
}

/** Fired on a primary-button (button 0) pointerdown that hits a datum. */
export interface ClickEvent<D> {
  type: 'click';
  datum: D;
  position: Point;
  globalPosition: Point;
}

/** Fired when the pointer leaves the previously-hovered datum (or the layer entirely). */
export interface LeaveEvent {
  type: 'leave';
}

/** Discriminated union of every event {@link InteractionLayer} can dispatch. */
export type InteractionEvent<D> = HoverEvent<D> | ClickEvent<D> | LeaveEvent;

/**
 * Hit-test callback supplied by the consumer.
 *
 * Receives a `point` in plot-area-local coordinates and returns the datum
 * under that point, or `null` if nothing is hit. The callback is invoked
 * on every `pointermove` and `pointerdown`, so it should be cheap.
 *
 * **Recommended strategies** for chart authors (this layer does not
 * implement either — it stays scale-agnostic so it can be reused by charts
 * whose hit-test isn't scale-based at all, e.g. pies use angular geometry
 * and heatmaps use grid-cell math):
 *
 * - **Continuous scales** (linear, log, time): use the
 *   {@link './ScaleAdapter.js'.ScaleAdapter}'s `invert()` to convert the
 *   pointer coordinate back to a domain value, then find the nearest
 *   datum (e.g. with `d3-array`'s `bisector`).
 * - **Band scales**: `invert()` is unavailable. Iterate the band domain
 *   using the adapter's `scale()` and `bandwidth()` to find which band
 *   the pointer falls in.
 */
export type HitTester<D> = (point: Point) => D | null;

/** Constructor options for {@link InteractionLayer}. */
export interface InteractionLayerOptions<D> {
  /** Parent container the hit-test sprite will be added to. */
  stage: Container;
  /** Width of the plot area in pixels. */
  width: number;
  /** Height of the plot area in pixels. */
  height: number;
  /** Hit-test function. See {@link HitTester} for the recommended strategies. */
  hitTest: HitTester<D>;
  /** Event handler. Called once per emitted event. */
  onEvent: (event: InteractionEvent<D>) => void;
}

/** @internal */
type PointerKind = 'move' | 'down' | 'up' | 'leave';

/**
 * Mutable state recorded on a primary pointerdown over a datum, used to
 * decide whether the matching pointerup is a click or a drag.
 * @internal
 */
interface PendingClick<D> {
  /** Plot-area-local position of the pointerdown. */
  position: Point;
  /** `performance.now()` at the pointerdown — bounds the click duration. */
  downTime: number;
  /** The datum the hit-tester returned at pointerdown. */
  datum: D;
}

/** @internal — mutable state for hover deduplication and click bookkeeping. */
interface HoverState<D> {
  lastDatum: D | null;
  pendingClick: PendingClick<D> | null;
}

/**
 * Pure event-state machine used by {@link InteractionLayer}.
 *
 * Exported for unit testing — the class is a thin shell that wires PIXI
 * pointer events to this helper. Mutates `state` in place.
 *
 * **Hover behavior:**
 * - `move`: if hit returns a datum, emit `hover` with `isNewDatum` set to
 *   `true` when the datum differs from `lastDatum` (or `lastDatum` is null)
 *   and `false` when it's the same reference; `lastDatum` is updated to the
 *   current datum. If hit returns `null` and we had a prior datum, emit
 *   `leave` and clear `lastDatum`.
 * - `leave`: if we had a prior datum, emit `leave` and clear `lastDatum`.
 *
 * **Click behavior (pointerdown → pointerup):**
 * - `down` with primary button over a datum: record `pendingClick` (position,
 *   time, datum). Do not emit yet — conventional click semantics need the
 *   matching `up`.
 * - `up` with primary button while `pendingClick` is set: emit `click` iff
 *   the cursor moved less than {@link CLICK_MAX_DISTANCE_PX} from the down
 *   position AND the duration is under {@link CLICK_MAX_DURATION_MS}. Either
 *   way, `pendingClick` is cleared. Outside the thresholds it's a drag /
 *   long-press, not a click.
 * - `move` while `pendingClick` is set and cursor exceeds the distance
 *   threshold: clear `pendingClick`. (The user is dragging.)
 * - `leave` and non-primary `down`: clear `pendingClick`.
 *
 * `now` is supplied by the caller so tests can mock time without spying on
 * `performance.now()`.
 *
 * @internal
 */
export function handlePointerSample<D>(
  state: HoverState<D>,
  kind: PointerKind,
  point: Point,
  globalPosition: Point,
  now: number,
  hitTest: HitTester<D>,
  isPrimaryButton: boolean,
): InteractionEvent<D> | null {
  if (kind === 'leave') {
    state.pendingClick = null;
    if (state.lastDatum !== null) {
      state.lastDatum = null;
      return { type: 'leave' };
    }
    return null;
  }

  if (kind === 'down') {
    if (!isPrimaryButton) {
      // Right/middle button — abandon any in-flight primary click; the user
      // started a different gesture.
      state.pendingClick = null;
      return null;
    }
    const datum = hitTest(point);
    if (datum === null) {
      state.pendingClick = null;
      return null;
    }
    state.pendingClick = {
      position: { x: point.x, y: point.y },
      downTime: now,
      datum,
    };
    return null;
  }

  if (kind === 'up') {
    const pending = state.pendingClick;
    if (pending === null) return null;
    if (!isPrimaryButton) {
      // Non-primary release — leave the primary pending click intact.
      return null;
    }
    state.pendingClick = null;
    const dx = point.x - pending.position.x;
    const dy = point.y - pending.position.y;
    const distanceSq = dx * dx + dy * dy;
    const dt = now - pending.downTime;
    if (
      distanceSq <= CLICK_MAX_DISTANCE_PX * CLICK_MAX_DISTANCE_PX &&
      dt <= CLICK_MAX_DURATION_MS
    ) {
      return {
        type: 'click',
        datum: pending.datum,
        position: pending.position,
        globalPosition,
      };
    }
    return null;
  }

  // kind === 'move'
  if (state.pendingClick !== null) {
    const dx = point.x - state.pendingClick.position.x;
    const dy = point.y - state.pendingClick.position.y;
    if (dx * dx + dy * dy > CLICK_MAX_DISTANCE_PX * CLICK_MAX_DISTANCE_PX) {
      state.pendingClick = null;
    }
  }
  const datum = hitTest(point);
  if (datum === null) {
    if (state.lastDatum !== null) {
      state.lastDatum = null;
      return { type: 'leave' };
    }
    return null;
  }
  const isNewDatum = !Object.is(datum, state.lastDatum);
  state.lastDatum = datum;
  return { type: 'hover', datum, position: point, globalPosition, isNewDatum };
}

/**
 * Reusable pointer-event layer for a chart's plot area.
 *
 * Creates a transparent {@link Sprite} sized to the plot area, attaches it
 * to a parent stage, and dispatches normalized `hover` / `click` / `leave`
 * events to the consumer's `onEvent` callback. The layer is **scale-
 * agnostic** — it neither imports nor depends on `ScaleAdapter`. Charts
 * supply a {@link HitTester} that maps plot-area-local coordinates to a
 * datum.
 *
 * **Coordinate normalization.** The `point` passed to the hit-tester and
 * carried on the event is in plot-area-local coordinates (origin at the
 * sprite's top-left, which is the plot area's top-left). It is derived
 * via `event.getLocalPosition(this.sprite)` — exactly what PIXI's
 * federated event system exposes for this purpose.
 *
 * **`globalPosition`** is sourced from the federated event's `client`
 * field, which is the page-coordinate position suitable for placing a
 * DOM tooltip (matches `MouseEvent.clientX/Y`). Session 4's LineChart
 * relies on this to position its `Tooltip`.
 *
 * **Throttling.** `pointermove` can fire at very high frequency on some
 * devices. No throttling is applied in v1 — it's a deferred optimization
 * pending profiling. If hit-testing becomes a bottleneck, a per-frame
 * throttle hooked to the ticker is the natural next step.
 *
 * The generic parameter `D` is the datum type. It flows from the
 * consumer's `HitTester<D>` through the event-handler signature so
 * consumers get strongly typed datum access (no `any` in the type chain).
 */
export class InteractionLayer<D> {
  private readonly sprite: Sprite;
  private hitTest: HitTester<D>;
  private readonly onEvent: (event: InteractionEvent<D>) => void;
  private readonly state: HoverState<D> = { lastDatum: null, pendingClick: null };
  private _destroyed = false;

  private onRange: ((left: number, right: number) => void) | null = null;
  private selection: Graphics | null = null;
  private drag: { pointerId: number; start: number; clientX: number; active: boolean } | null =
    null;

  // Bound handlers — stored so the exact reference can be passed to `.off()`.
  private readonly onPointerMove: (event: FederatedPointerEvent) => void;
  private readonly onPointerDown: (event: FederatedPointerEvent) => void;
  private readonly onPointerUp: (event: FederatedPointerEvent) => void;
  private readonly onPointerLeave: (event: FederatedPointerEvent) => void;

  constructor(opts: InteractionLayerOptions<D>) {
    this.hitTest = opts.hitTest;
    this.onEvent = opts.onEvent;

    const sprite = new Sprite(Texture.EMPTY);
    sprite.width = opts.width;
    sprite.height = opts.height;
    sprite.eventMode = 'static';
    opts.stage.addChild(sprite);
    this.sprite = sprite;

    this.onPointerMove = (event: FederatedPointerEvent): void => {
      if (this.updateRange(event)) return;
      this.dispatch('move', event, true);
    };
    this.onPointerDown = (event: FederatedPointerEvent): void => {
      if (this.drag) return;
      if (this.onRange && event.button === 0 && event.isPrimary) {
        this.drag = {
          pointerId: event.pointerId,
          start: this.rangeX(event),
          clientX: event.client.x,
          active: false,
        };
        window.addEventListener('pointercancel', this.onRangeCancel);
        window.addEventListener('blur', this.cancelRange);
      }
      this.dispatch('down', event, event.button === 0);
    };
    this.onPointerUp = (event: FederatedPointerEvent): void => {
      if (this.drag) {
        if (this.drag.pointerId !== event.pointerId || event.button !== 0) return;
        if (this.finishRange(event)) return;
      }
      this.dispatch('up', event, event.button === 0);
    };
    this.onPointerLeave = (event: FederatedPointerEvent): void => {
      this.dispatch('leave', event, true);
    };

    sprite.on('pointermove', this.onPointerMove);
    sprite.on('pointerdown', this.onPointerDown);
    sprite.on('pointerup', this.onPointerUp);
    sprite.on('pointerleave', this.onPointerLeave);
  }

  /** Enable horizontal selection and replace the pixel-to-domain callback on redraw. */
  setRangeSelection(onRange: (left: number, right: number) => void): void {
    if (!this.onRange) {
      this.sprite.on('globalpointermove', this.onGlobalMove);
      this.sprite.on('pointerupoutside', this.onUpOutside);
      this.sprite.on('pointercancel', this.onRangeCancel);
    }
    this.onRange = onRange;
  }

  private rangeX(event: FederatedPointerEvent): number {
    const x = event.getLocalPosition(this.sprite).x * this.sprite.scale.x;
    return Math.max(0, Math.min(this.sprite.width, x));
  }

  private readonly onGlobalMove = (event: FederatedPointerEvent): void => {
    if (event.target !== this.sprite) this.updateRange(event);
  };

  private updateRange(event: FederatedPointerEvent): boolean {
    const drag = this.drag;
    if (!drag) return false;
    if (drag.pointerId !== event.pointerId) return false;
    if (!drag.active && Math.abs(event.client.x - drag.clientX) < CLICK_MAX_DISTANCE_PX)
      return false;

    drag.active = true;
    this.state.pendingClick = null;
    if (!this.selection) {
      this.selection = new Graphics();
      this.selection.eventMode = 'none';
      this.sprite.parent?.addChild(this.selection);
    }
    const x = this.rangeX(event);
    this.selection
      .clear()
      .rect(Math.min(drag.start, x), 0, Math.abs(drag.start - x), this.sprite.height)
      .fill({ color: 0x538cda, alpha: 0.24 });
    return true;
  }

  private readonly onUpOutside = (event: FederatedPointerEvent): void => {
    if (event.pointerId === this.drag?.pointerId && event.button === 0) {
      this.finishRange(event);
      this.state.pendingClick = null;
    }
  };

  private finishRange(event: FederatedPointerEvent): boolean {
    const start = this.drag?.start;
    if (start === undefined) return false;
    const active = this.updateRange(event);
    const end = this.rangeX(event);
    this.resetRange();
    if (active) this.onRange?.(Math.min(start, end), Math.max(start, end));
    return active;
  }

  private readonly onRangeCancel = (event: { pointerId: number }): void => {
    if (event.pointerId === this.drag?.pointerId) this.cancelRange();
  };

  /** Discard an unfinished gesture when a pointer is cancelled or layout changes. */
  readonly cancelRange = (): void => {
    if (!this.drag) return;
    this.resetRange();
    this.state.pendingClick = null;
  };

  private resetRange(): void {
    this.drag = null;
    if (this.selection && !this.selection.destroyed) this.selection.clear();
    window.removeEventListener('pointercancel', this.onRangeCancel);
    window.removeEventListener('blur', this.cancelRange);
  }

  /** `true` once {@link destroy} has run. */
  get destroyed(): boolean {
    return this._destroyed;
  }

  /**
   * Update the hit area's dimensions. Call when the plot area resizes —
   * the hit-test sprite must follow or events will fire at stale offsets.
   *
   * @throws If called after {@link destroy}.
   */
  resize(width: number, height: number): void {
    if (this._destroyed) {
      throw new Error('InteractionLayer: cannot resize() after destroy()');
    }
    this.sprite.width = width;
    this.sprite.height = height;
  }

  /**
   * Swap the active hit-tester. Necessary when chart data changes mid-
   * render (e.g. a scatter plot rebuilding its quadtree, or any chart
   * whose scales change on resize).
   *
   * Resets the cached `lastDatum` so the next `pointermove` re-emits a
   * `hover` even if the new tester returns the previously-hovered datum
   * — the underlying data may have changed and downstream consumers
   * (tooltips, highlights) need a chance to refresh.
   *
   * @throws If called after {@link destroy}.
   */
  setHitTester(hitTest: HitTester<D>): void {
    if (this._destroyed) {
      throw new Error('InteractionLayer: cannot setHitTester() after destroy()');
    }
    this.hitTest = hitTest;
    this.state.lastDatum = null;
    // The pending click's datum reference may have just been invalidated by
    // the data swap — drop it so we don't fire a click for a stale row.
    this.state.pendingClick = null;
  }

  /**
   * Remove event listeners, remove the sprite from its parent, destroy
   * the sprite, and release references. Idempotent.
   */
  destroy(): void {
    if (this._destroyed) return;
    this._destroyed = true;

    this.cancelRange();
    if (this.onRange) {
      this.sprite.off('globalpointermove', this.onGlobalMove);
      this.sprite.off('pointerupoutside', this.onUpOutside);
      this.sprite.off('pointercancel', this.onRangeCancel);
      this.selection?.destroy();
      this.onRange = null;
    }
    this.sprite.off('pointermove', this.onPointerMove);
    this.sprite.off('pointerdown', this.onPointerDown);
    this.sprite.off('pointerup', this.onPointerUp);
    this.sprite.off('pointerleave', this.onPointerLeave);

    if (this.sprite.parent !== null) {
      this.sprite.parent.removeChild(this.sprite);
    }
    this.sprite.destroy();
  }

  /** @internal */
  private dispatch(kind: PointerKind, event: FederatedPointerEvent, isPrimary: boolean): void {
    const local = event.getLocalPosition(this.sprite);
    const point: Point = {
      x: local.x * this.sprite.scale.x,
      y: local.y * this.sprite.scale.y,
    };
    const globalPosition: Point = { x: event.client.x, y: event.client.y };
    const emitted = handlePointerSample(
      this.state,
      kind,
      point,
      globalPosition,
      performance.now(),
      this.hitTest,
      isPrimary,
    );
    if (emitted !== null) {
      this.onEvent(emitted);
    }
  }
}
