import { Application } from 'pixi.js';

import type { InteractionLayer } from './InteractionLayer.js';
import type { ScaleAdapter } from './ScaleAdapter.js';
import type { TooltipRenderer } from './Tooltip.js';

/** Application callbacks passed alongside a serializable chart spec. */
export interface RenderOptions {
  /** Custom hover content. Strings are trusted HTML. */
  renderTooltip?: TooltipRenderer;
  /** Plain-text hover content. A supplied renderTooltip takes precedence. */
  formatTooltip?: (row: Record<string, unknown>) => string;
}

/**
 * Constructor options shared by every chart type.
 */
export interface ChartOptions extends RenderOptions {
  /** DOM element the chart canvas will be appended to. */
  container: HTMLElement;
  /** Initial width in CSS pixels. Defaults to the container's `clientWidth`. */
  width?: number;
  /** Initial height in CSS pixels. Defaults to the container's `clientHeight`. */
  height?: number;
}

/**
 * Options accepted by {@link Chart.update}.
 *
 * - `animate: false` (default) — snap to the new data immediately. Correct
 *   default for streaming and for `update()` callers that want the cheapest
 *   path.
 * - `animate: true` — tween from the previous state to the new state where
 *   the chart can do so without diffing. Supported on **bar** and **pie**
 *   when the category set is unchanged; ignored (snaps) on all other charts
 *   and on bar/pie when categories change. Animated updates with changing
 *   data shape genuinely need diffing — that's a deferred session.
 */
export interface UpdateOptions {
  /** Tween from old to new where the chart supports it. Default `false`. */
  animate?: boolean;
}

/**
 * Event types the public {@link Chart.on} / {@link Chart.off} API accepts.
 */
export type ChartEventType = keyof ChartEvents;

/** Ordered x-domain endpoints selected on a numeric or temporal axis. */
export type ChartRangeSelectEvent = { start: number; end: number } | { start: Date; end: Date };

interface ChartEvents {
  click: ChartClickEvent;
  hover: ChartClickEvent | null;
  rangeSelect: ChartRangeSelectEvent;
}

/**
 * Payload fired to handlers registered via {@link Chart.on}`('click', ...)`.
 *
 * The library reports the click; the consumer decides what to do with it
 * (open a detail panel, drill into the next data level via `chart.update()`,
 * etc.). Drilldown is a pattern, not a built-in — see the docs example.
 */
export interface ChartClickEvent {
  /**
   * The original data row from the chart's current `data` array — the same
   * reference that was passed in `spec.data`. Use this to identify what
   * the user clicked.
   */
  datum: Record<string, unknown>;
  /**
   * Source index of this observation in the chart's current `data` array.
   */
  index: number;
  /**
   * Click position in plot-area-local pixel coordinates (origin at the
   * plot area's top-left). Useful for positioning a popover or context
   * menu at the click site.
   */
  position: { x: number; y: number };
  /**
   * For multi-series charts (Line, Area), the name of the series the
   * clicked datum belongs to. Undefined on single-series charts (Bar,
   * Scatter, Heatmap, Pie).
   */
  series?: string;
}

/** Handler for a chart event. Defaults to the click payload for existing callers. */
export type ChartEventHandler<K extends ChartEventType = 'click'> = (event: ChartEvents[K]) => void;

/**
 * Abstract base class for every chart in `pixi-charts`.
 *
 * Responsibilities of this class — and ONLY these:
 *
 * 1. Hold the lifecycle: `new Chart() → await chart.init() → ... → chart.destroy()`.
 *    The constructor is intentionally side-effect-free. Nothing renders, no
 *    PIXI application is created, until {@link init} is called.
 * 2. Own and manage a single PIXI {@link Application}.
 * 3. Observe the container for size changes and forward them to the renderer.
 * 4. Track tween cancel functions registered via {@link addTween} so they
 *    can all be cancelled when the chart is destroyed.
 * 5. Clean up everything in {@link destroy}, idempotently, without
 *    requiring the user to know which steps initialised.
 * 6. Orchestrate the **render / update / resize** flow as a single code
 *    path: each enters via {@link render}, which cancels active tweens,
 *    calls the subclass's {@link onBeforeUpdate} hook, runs lazy
 *    {@link ensureSetup}, and then drives the subclass-specific
 *    {@link redrawData}.
 *
 * Subclasses implement {@link redrawData} (and usually {@link replaceData},
 * {@link onBeforeUpdate}, and {@link ensureSetup}). Anything chart-type-
 * specific — axes, legend, tooltip, data marshalling — composes out of
 * small modules rather than extending this class further.
 *
 * `Chart` is abstract — instantiate a concrete subclass (e.g.
 * {@link import('../charts/LineChart.js').LineChart}) or, in most cases,
 * use the declarative {@link import('../spec/render.js').render} entry
 * point which returns a `Chart` already constructed and initialised.
 *
 * @example
 * ```ts
 * import { LineChart } from 'pixi-charts';
 *
 * const chart = new LineChart({ container, spec });
 * await chart.init();           // creates the PIXI app and does the first render
 *
 * // ...later, swap data without recreating the WebGL context
 * chart.update(newRows);
 *
 * chart.destroy();              // idempotent — safe to call more than once
 * ```
 */
export abstract class Chart {
  protected app: Application | null = null;
  protected readonly renderTooltip: TooltipRenderer | undefined;
  protected readonly tooltipFormatter: RenderOptions['formatTooltip'];
  private hovered = false;
  protected readonly container: HTMLElement;

  private readonly initialWidth: number | undefined;
  private readonly initialHeight: number | undefined;

  private resizeObserver: ResizeObserver | null = null;
  private stopWatchingResolution: (() => void) | undefined;
  private activeTweens: (() => void)[] = [];

  private readonly handlers: { [K in ChartEventType]: Set<ChartEventHandler<K>> } = {
    click: new Set(),
    hover: new Set(),
    rangeSelect: new Set(),
  };

  /**
   * Carries {@link UpdateOptions} from {@link update} into the next
   * {@link render} pass so {@link redrawData} can read them. Cleared by
   * `render()` before invoking the subclass — every redraw that wasn't
   * triggered by `update()` (init, resize) sees `undefined`.
   *
   * @internal
   */
  private pendingUpdateOptions: UpdateOptions | undefined;

  private ready: Promise<void> | undefined;
  private abortInit: (() => void) | undefined;
  private _initialized = false;
  private _destroyed = false;

  constructor(opts: ChartOptions) {
    this.container = opts.container;
    this.renderTooltip = opts.renderTooltip;
    this.tooltipFormatter = opts.formatTooltip;
    this.initialWidth = opts.width;
    this.initialHeight = opts.height;
  }

  /** `true` once {@link destroy} has run. */
  get destroyed(): boolean {
    return this._destroyed;
  }

  /** `true` once {@link init} has completed. */
  get initialized(): boolean {
    return this._initialized;
  }

  /**
   * Attaches the Pixi canvas and resolves after the first frame has been drawn.
   * With enter animation enabled, this is the initial animation frame. Set
   * `animation.enter: false` to await final geometry. All calls share the
   * same result. Destroying the chart before drawing rejects with AbortError.
   */
  init(): Promise<void> {
    this.ready ??= new Promise<void>((resolve, reject) => {
      this.abortInit = () => {
        reject(new DOMException('Chart was destroyed before drawing', 'AbortError'));
      };
      if (this._destroyed) {
        this.abortInit();
        this.abortInit = undefined;
        return;
      }
      this.initialize().then(resolve, reject);
    });
    return this.ready;
  }

  private async initialize(): Promise<void> {
    const width = this.initialWidth ?? this.container.clientWidth;
    const height = this.initialHeight ?? this.container.clientHeight;
    const view = this.container.ownerDocument.defaultView;
    // Supersample fine strokes and small labels on low-density displays.
    const renderResolution = () => Math.max(2, view?.devicePixelRatio ?? 1);

    const app = new Application();
    try {
      await app.init({
        width,
        height,
        antialias: true,
        autoDensity: true,
        resolution: renderResolution(),
        backgroundAlpha: 0,
      });
      if (this._destroyed) {
        app.destroy({ removeView: true }, { children: true, texture: false });
        return;
      }
      this.app = app;

      this.container.appendChild(app.canvas);

      this.resizeObserver = new ResizeObserver(() => {
        this.handleResize();
      });
      this.resizeObserver.observe(this.container);

      if (view && typeof view.matchMedia === 'function') {
        const syncResolution = () => {
          const resolution = renderResolution();
          if (resolution !== app.renderer.resolution) app.renderer.resolution = resolution;
          // Zoom and monitor changes can leave the CSS size unchanged. Watch the new density each time.
          const query = view.matchMedia(`(resolution: ${String(view.devicePixelRatio)}dppx)`);
          query.addEventListener('change', syncResolution, { once: true });
          this.stopWatchingResolution = () => {
            query.removeEventListener('change', syncResolution);
          };
        };
        syncResolution();
      }

      this.render();
      if (this.destroyed) return;
      app.render();
      this._initialized = true;
    } catch (error) {
      this.abortInit = undefined;
      // Pixi can reject before allocating a renderer.
      if ('renderer' in app) this.app = app;
      try {
        this.destroy();
      } catch (cleanupError) {
        console.error('pixi-charts: failed to release chart resources', cleanupError);
      }
      throw error;
    } finally {
      this.abortInit = undefined;
    }
  }

  /**
   * Swap the chart's data without recreating the WebGL context. Reuses the
   * existing PixiJS application, scales infrastructure, axes, legend, and
   * interaction layer; recomputes scales, geometry, and hit-testing from
   * the new data.
   *
   * `update()` cannot change the chart type, encoding, orientation, donut
   * inner radius, or color scheme — only the rows in `data`. To change any
   * of those, `destroy()` this chart and construct a fresh one.
   *
   * Synchronous. The PixiJS application is already initialised; updating
   * is just recompute + redraw.
   *
   * @throws If called before {@link init} has resolved.
   *
   * If called after {@link destroy}, this is a silent no-op.
   */
  update(newData: readonly Record<string, unknown>[], options?: UpdateOptions): void {
    if (this._destroyed) return;
    if (!this._initialized || !this.app) {
      throw new Error('Chart: update() called before init() resolved');
    }
    this.replaceData(newData);
    this.pendingUpdateOptions = options;
    this.render();
  }

  /**
   * Register a handler for a chart event. Returns an unsubscribe function;
   * calling it (or {@link off}) removes the handler.
   *
   * Hover handlers receive the click payload on movement and null when the hit ends.
   * Range selection handlers receive the ordered domain endpoints of a completed drag.
   *
   * Handlers are cleared automatically on {@link destroy}.
   *
   * @example
   * ```ts
   * const off = chart.on('click', (event) => {
   *   console.log('clicked', event.datum, 'at index', event.index);
   * });
   * // later: off();   //  or:  chart.off('click', handler);
   * ```
   */
  on<K extends ChartEventType>(event: K, handler: ChartEventHandler<K>): () => void {
    this.handlers[event].add(handler);
    return () => {
      this.off(event, handler);
    };
  }

  /** Remove a previously registered event handler. */
  off<K extends ChartEventType>(event: K, handler: ChartEventHandler<K>): void {
    this.handlers[event].delete(handler);
  }

  /** Notify event subscribers, isolating errors in individual handlers. */
  protected emitEvent<K extends ChartEventType>(type: K, event: ChartEvents[K]): void {
    if (this._destroyed) return;
    for (const handler of this.handlers[type]) {
      try {
        handler(event);
      } catch (err) {
        console.error(`pixi-charts: ${type} handler threw`, err);
      }
    }
  }

  /** Notify click subscribers. */
  protected emitClick(event: ChartClickEvent): void {
    this.emitEvent('click', event);
  }

  /** Publish the datum used by both pointer interactions. */
  protected emitDatum(
    type: 'click' | 'hover',
    index: number,
    datum: Record<string, unknown>,
    position: ChartClickEvent['position'],
    series?: string,
  ): void {
    if (type === 'hover') this.hovered = true;
    if (this.handlers[type].size === 0) return;
    this.emitEvent(type, {
      datum,
      index,
      position,
      ...(series ? { series } : {}),
    });
  }

  /** Invalidate the public hover when the pointer leaves or the scene is redrawn. */
  protected clearHover(): void {
    if (!this.hovered) return;
    this.hovered = false;
    this.emitEvent('hover', null);
  }

  /** Bind drag endpoints to the current continuous x scale after layout. */
  protected bindXRange<D, T extends number | string | Date>(
    layer: InteractionLayer<D> | null,
    scale: ScaleAdapter<T>,
  ): void {
    const invert = scale.invert?.bind(scale);
    if (!invert) return;
    layer?.setRangeSelection((left, right) => {
      const start = invert(left);
      const end = invert(right);
      if (typeof start === 'number' && typeof end === 'number') {
        this.emitEvent('rangeSelect', { start, end });
      } else if (start instanceof Date && end instanceof Date) {
        this.emitEvent('rangeSelect', { start, end });
      }
    });
  }

  /**
   * The single render code path. Called by:
   *
   * - {@link update} after the data has been swapped, with
   *   {@link UpdateOptions} forwarded through {@link pendingUpdateOptions}.
   * - The {@link ResizeObserver} callback when the container resizes.
   * - Initial scene construction before the first Pixi frame.
   *
   * Funnelling every redraw through one method keeps the
   * `cancelAllTweens()` ordering, the destroyed/app guards, and the
   * tooltip/hover-state cleanup in one place.
   */
  protected render(): void {
    if (this._destroyed || !this.app) return;

    this.cancelAllTweens();

    const options = this.pendingUpdateOptions;
    this.pendingUpdateOptions = undefined;

    this.clearHover();
    this.onBeforeUpdate();
    this.ensureSetup();
    this.redrawData(options);
  }

  /**
   * Subclass hook for chart-specific data recompute + redraw.
   *
   * Called by {@link render} after `cancelAllTweens()`, `onBeforeUpdate()`,
   * and `ensureSetup()`. Implementations should: rebuild any data-derived
   * records, recompute scales, refresh axes / legend / interaction
   * hit-tester via their `.update()` / `.setHitTester()` methods (do NOT
   * destroy and recreate them — they persist across updates), and redraw
   * geometry / sprites / textures.
   *
   * `options` is the {@link UpdateOptions} from the originating
   * {@link update} call, or `undefined` for init / resize.
   */
  protected abstract redrawData(options?: UpdateOptions): void;

  /**
   * Subclass hook for swapping the data field on the stored spec.
   *
   * Called by {@link update} before {@link render}. Concrete charts store
   * the {@link import('../spec/ChartSpec.js').ChartSpec} as a private
   * field and use this hook to clone the spec with the new `data`. The
   * data shape, encoding, and chart type are guaranteed by contract to
   * remain compatible.
   */
  protected abstract replaceData(newData: readonly Record<string, unknown>[]): void;

  /**
   * Subclass hook that runs at the start of every {@link render} pass,
   * before {@link ensureSetup} and {@link redrawData}. Default no-op.
   *
   * Charts override this to hide the tooltip and clear hover-related
   * state (e.g. `hoveredRecord = null`, `hoverOverlay.alpha = 0`). The
   * currently-hovered datum may not exist in the new data, so silently
   * leaving the tooltip visible would point at the wrong place.
   */
  protected onBeforeUpdate(): void {
    /* default no-op */
  }

  /**
   * Subclass hook for one-time chrome creation that survives across
   * updates and resizes (e.g. lazily instantiating the {@link Tooltip}
   * DOM element). Called on every render but expected to be a no-op
   * after the first invocation. Default no-op.
   */
  protected ensureSetup(): void {
    /* default no-op */
  }

  /**
   * Tracks a tween cancel function so it will be cancelled by
   * {@link destroy}. If the chart is already destroyed, the cancel is
   * invoked synchronously to keep the leak-prevention guarantee intact.
   */
  protected addTween(cancel: () => void): void {
    if (this._destroyed) {
      cancel();
      return;
    }
    this.activeTweens.push(cancel);
  }

  /**
   * Cancels every tween currently tracked by this chart and clears the list.
   * Useful for subclasses that want to start a fresh animation pass.
   */
  protected cancelAllTweens(): void {
    const tweens = this.activeTweens;
    this.activeTweens = [];
    for (const cancel of tweens) {
      cancel();
    }
  }

  /**
   * Releases every resource owned by this chart:
   * - Cancels all tracked tweens.
   * - Disconnects the ResizeObserver.
   * - Destroys the PIXI Application (and removes its canvas from the DOM).
   * - Nulls internal references so the GC can collect them.
   *
   * Idempotent — calling more than once is safe and does no extra work.
   */
  destroy(): void {
    if (this._destroyed) return;
    this._destroyed = true;
    this.abortInit?.();
    this.abortInit = undefined;

    this.cancelAllTweens();
    for (const handlers of Object.values(this.handlers)) handlers.clear();

    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    }

    this.stopWatchingResolution?.();
    this.stopWatchingResolution = undefined;

    if (this.app) {
      // PIXI v8 destroy signature:
      //   destroy(rendererDestroyOptions, options)
      // `removeView: true` detaches the canvas from the DOM for us.
      this.app.destroy({ removeView: true }, { children: true, texture: false });
      this.app = null;
    }
  }

  /**
   * ResizeObserver callback: resize the PIXI renderer and re-render.
   * @internal
   */
  private handleResize(): void {
    if (!this._initialized || this._destroyed || !this.app) return;

    const width = this.container.clientWidth;
    const height = this.container.clientHeight;
    if (width <= 0 || height <= 0) return;

    this.app.renderer.resize(width, height);
    this.render();
  }
}
