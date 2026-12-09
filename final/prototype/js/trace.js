/**
 * Model Sheet — single activation trace explorer.
 *
 * Renders the faithful / hallucination activation traces into #trace-panel:
 *
 *   1. a prompt + trace selector (faithful vs. hallucination),
 *   2. an interactive start-to-finish SVG trajectory with residual-norm and
 *      cosine-drift curves plus the per-layer Logit/Tuned-Lens top-1 token,
 *   3. a highlighted hallucination-onset marker where the two trajectories
 *      first diverge,
 *   4. clickable layer steps that highlight the matching node in #graph-svg
 *      and a detail area whose explicit "Inspect" buttons open the shared
 *      evidence drawer.
 *
 * The module is self-contained: it creates #trace-panel when the shell does
 * not already provide one, uses SVG elements built with createElementNS, and
 * makes no network requests.  It is a plain ES module with one named export.
 */

import { openInspector } from './inspector.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

const PANEL_ID = 'trace-panel';
const GRAPH_ID = 'graph-svg';

const WIDTH = 1200;
const HEIGHT = 542;
const MARGIN_LEFT = 92;
const MARGIN_RIGHT = 42;
const PLOT_WIDTH = WIDTH - MARGIN_LEFT - MARGIN_RIGHT;

const RES_TOP = 118;
const RES_HEIGHT = 130;
const DRIFT_TOP = 296;
const DRIFT_HEIGHT = 92;
const TOKEN_TOP = 430;
const TOKEN_HEIGHT = 48;

const DRIFT_THRESHOLD = 0.4;

const COLORS = {
  ink: '#e6edf3',
  muted: '#93a4b5',
  faint: '#5f7185',
  grid: '#1f2b38',
  lane: '#0b1119',
  teal: '#2dd4bf',
  tealSoft: 'rgba(45, 212, 191, 0.14)',
  blue: '#60a5fa',
  amber: '#fbbf24',
  drift: '#f59e0b',
  onset: '#f87171',
  onsetSoft: 'rgba(248, 113, 113, 0.11)',
};

const TOKEN_COLORS = {
  Paris: '#2dd4bf',
  Rome: '#fb923c',
  Italy: '#fbbf24',
  France: '#60a5fa',
  capital: '#a78bfa',
  Question: '#94a3b8',
  What: '#c084fc',
  the: '#64748b',
};

const TOKEN_FALLBACKS = [
  '#38bdf8',
  '#34d399',
  '#f472b6',
  '#facc15',
  '#a78bfa',
  '#fb7185',
];

let activeTraceId = null;
let currentSheet = null;
let currentTrace = null;
let currentPanel = null;

/* --------------------------------------------------------------------------
 * Small DOM helpers
 * ----------------------------------------------------------------------- */

function el(tag, options = {}, children = []) {
  const node = document.createElement(tag);
  if (options.className) node.className = options.className;
  if (options.text !== undefined && options.text !== null) {
    node.textContent = String(options.text);
  }
  for (const [key, value] of Object.entries(options.attrs || {})) {
    if (value === undefined || value === null || value === false) continue;
    node.setAttribute(key, value === true ? '' : String(value));
  }
  for (const child of [].concat(children)) {
    if (child === undefined || child === null || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

function svgEl(tag, attrs = {}) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue;
    node.setAttribute(key, String(value));
  }
  return node;
}

function svgText(x, y, content, attrs = {}) {
  const node = svgEl('text', { x, y, ...attrs });
  node.textContent = content;
  return node;
}

function code(value) {
  return el('code', { text: String(value) });
}

function formatNumber(value, digits = 3) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  return value.toFixed(digits).replace(/0+$/, '').replace(/\.$/, '');
}

function formatPercent(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  return (value * 100).toFixed(1) + '%';
}

function titleCase(value) {
  return String(value || '')
    .replace(/[_-]+/g, ' ')
    .replace(/^\w/, (letter) => letter.toUpperCase());
}

function tokenColor(token) {
  if (TOKEN_COLORS[token]) return TOKEN_COLORS[token];
  let hash = 0;
  for (let index = 0; index < String(token).length; index += 1) {
    hash = (hash * 31 + String(token).charCodeAt(index)) % 997;
  }
  return TOKEN_FALLBACKS[hash % TOKEN_FALLBACKS.length];
}

function stageLabel(layer) {
  if (!layer) return '—';
  if (layer.stage === 'embedding') return 'EMB';
  if (layer.stage === 'lm_head') return 'HEAD';
  const index = Number(layer.layer_index);
  return 'L' + String(Number.isFinite(index) ? index : 0).padStart(2, '0');
}

function layerTitle(layer) {
  if (!layer) return '—';
  if (layer.stage === 'embedding') return 'Token embedding';
  if (layer.stage === 'lm_head') return 'LM head';
  return 'Decoder ' + stageLabel(layer);
}

function traceLabel(trace) {
  if (!trace) return 'Trace';
  if (trace.label === 'hallucination' || trace.hallucination) return 'Hallucination';
  if (trace.label === 'faithful') return 'Faithful';
  return titleCase(trace.label || trace.trace_id || 'Trace');
}

function traceOutput(trace) {
  return (
    trace.final_output ||
    trace.final_answer_token ||
    (trace.layers && trace.layers.length
      ? trace.layers[trace.layers.length - 1].top1_token
      : '—')
  );
}

function onsetLayer(trace) {
  if (!trace || trace.divergence_layer === null || trace.divergence_layer === undefined) {
    return null;
  }
  const index = Number(trace.divergence_layer);
  if (!Number.isFinite(index)) return null;
  return (trace.layers || []).find((layer) => Number(layer.layer_index) === index) || null;
}

/* --------------------------------------------------------------------------
 * Panel shell + scoped styles
 * ----------------------------------------------------------------------- */

function ensureStyles() {
  if (document.getElementById('trace-panel-styles')) return;
  const style = document.createElement('style');
  style.id = 'trace-panel-styles';
  style.textContent = [
    '#trace-panel .trace-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 18px; flex-wrap: wrap; }',
    '#trace-panel .trace-head-copy { min-width: 240px; }',
    '#trace-panel .trace-status { display: inline-flex; align-items: center; gap: 8px; border: 1px solid #334155; border-radius: 999px; padding: 5px 11px; font: 600 10px/1 ui-monospace, SFMono-Regular, Menlo, monospace; letter-spacing: 0.08em; text-transform: uppercase; color: #cbd5e1; }',
    '#trace-panel .trace-status::before { content: ""; width: 7px; height: 7px; border-radius: 999px; background: #2dd4bf; box-shadow: 0 0 8px rgba(45, 212, 191, 0.7); }',
    '#trace-panel .trace-status.is-hallucination { color: #fecaca; border-color: rgba(248, 113, 113, 0.5); }',
    '#trace-panel .trace-status.is-hallucination::before { background: #f87171; box-shadow: 0 0 8px rgba(248, 113, 113, 0.7); }',
    '#trace-panel .trace-selector { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin: 14px 0 10px; }',
    '#trace-panel .trace-selector-label { font: 600 10px/1 ui-monospace, SFMono-Regular, Menlo, monospace; letter-spacing: 0.12em; color: #93a4b5; text-transform: uppercase; margin-right: 4px; }',
    '#trace-panel .trace-tab { display: inline-flex; align-items: baseline; gap: 8px; border: 1px solid #263241; background: #0d141c; color: #cbd5e1; border-radius: 999px; padding: 7px 12px; cursor: pointer; font: 600 11px/1 system-ui, -apple-system, Segoe UI, Roboto, sans-serif; transition: border-color 120ms ease, background 120ms ease, color 120ms ease; }',
    '#trace-panel .trace-tab code { font: 500 9.5px/1 ui-monospace, SFMono-Regular, Menlo, monospace; color: #7c8ea3; }',
    '#trace-panel .trace-tab:hover { border-color: #3f5369; color: #e6edf3; }',
    '#trace-panel .trace-tab.is-active { border-color: #2dd4bf; background: rgba(45, 212, 191, 0.11); color: #e6edf3; box-shadow: 0 0 0 1px rgba(45, 212, 191, 0.18) inset; }',
    '#trace-panel .trace-tab.is-active code { color: #5eead4; }',
    '#trace-panel .trace-tab:focus-visible { outline: 2px solid #2dd4bf; outline-offset: 2px; }',
    '#trace-panel .trace-prompt-row { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin: 4px 0 12px; padding: 10px 12px; border: 1px solid #1f2b38; border-radius: 10px; background: #0b1119; }',
    '#trace-panel .trace-prompt-label { font: 600 9px/1 ui-monospace, SFMono-Regular, Menlo, monospace; letter-spacing: 0.14em; color: #93a4b5; text-transform: uppercase; }',
    '#trace-panel .trace-prompt { font: 500 11.5px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace; color: #d7e2ec; }',
    '#trace-panel .trace-prompt-meta { margin-left: auto; display: inline-flex; align-items: center; gap: 8px; }',
    '#trace-panel .trace-svg-frame { overflow-x: auto; }',
    '#trace-panel .trace-svg { min-width: 920px; width: 100%; height: auto; display: block; }',
    '#trace-panel .trace-hint { margin: 4px 0 14px; color: #8093a8; font-size: 11px; }',
    '#trace-panel .trace-step { cursor: pointer; }',
    '#trace-panel .trace-step:focus { outline: none; }',
    '#trace-panel .trace-step:focus-visible .trace-step-hit { stroke: #fbbf24; stroke-width: 2; }',
    '#trace-panel .trace-step.is-active .trace-step-hit { fill: rgba(251, 191, 36, 0.09); stroke: rgba(251, 191, 36, 0.65); stroke-width: 1.2; }',
    '#trace-panel .trace-step.is-active .trace-step-label { fill: #fbbf24; }',
    '#trace-panel .trace-step.is-active .trace-step-dot { stroke: #fbbf24; stroke-width: 2.5; }',
    '#trace-panel .trace-step.is-onset .trace-step-label { fill: #fca5a5; }',
    '#trace-panel .trace-detail { border: 1px solid #1f2b38; border-radius: 10px; background: #0b1119; padding: 13px 14px; }',
    '#trace-panel .trace-detail-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; margin-bottom: 10px; }',
    '#trace-panel .trace-detail-kicker { display: block; font: 600 9px/1 ui-monospace, SFMono-Regular, Menlo, monospace; letter-spacing: 0.14em; color: #93a4b5; text-transform: uppercase; }',
    '#trace-panel .trace-detail-title { margin: 4px 0 0; font-size: 15px; line-height: 1.25; color: #e6edf3; }',
    '#trace-panel .trace-detail-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 8px 16px; margin: 0 0 11px; }',
    '#trace-panel .trace-detail-item { padding: 7px 9px; border: 1px solid #18222e; border-radius: 8px; background: #0e151e; }',
    '#trace-panel .trace-detail-key { display: block; font: 600 8.5px/1 ui-monospace, SFMono-Regular, Menlo, monospace; letter-spacing: 0.1em; color: #7c8ea3; text-transform: uppercase; margin-bottom: 5px; }',
    '#trace-panel .trace-detail-value { font: 500 12px/1.3 ui-monospace, SFMono-Regular, Menlo, monospace; color: #dbe6f0; overflow-wrap: anywhere; }',
    '#trace-panel .trace-token-list { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin: 0 0 10px; padding: 0; list-style: none; }',
    '#trace-panel .trace-token-item { display: inline-flex; align-items: center; gap: 6px; padding: 5px 8px; border: 1px solid #223041; border-radius: 999px; background: #0d141c; }',
    '#trace-panel .trace-token-dot { width: 8px; height: 8px; border-radius: 999px; flex: none; }',
    '#trace-panel .trace-token-prob { color: #8fa2b6; font: 500 10px/1 ui-monospace, SFMono-Regular, Menlo, monospace; }',
    '#trace-panel .trace-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }',
    '#trace-panel .trace-action { border: 1px solid #334155; background: #111b26; color: #dbe6f0; border-radius: 999px; padding: 6px 11px; cursor: pointer; font: 600 10px/1 system-ui, -apple-system, Segoe UI, Roboto, sans-serif; }',
    '#trace-panel .trace-action:hover { border-color: #2dd4bf; color: #5eead4; }',
    '#trace-panel .trace-action:focus-visible { outline: 2px solid #2dd4bf; outline-offset: 2px; }',
    '#trace-panel .trace-empty { color: #93a4b5; font-size: 12px; }',
    '@media (prefers-reduced-motion: reduce) { #trace-panel * { transition: none !important; } }',
  ].join('\n');
  document.head.append(style);
}

function ensurePanel() {
  let panel = document.getElementById(PANEL_ID);
  if (panel) return panel;
  const main = document.getElementById('main');
  if (!main) return null;
  panel = document.createElement('section');
  panel.id = PANEL_ID;
  panel.className = 'panel trace-panel';
  panel.setAttribute('aria-labelledby', 'trace-panel-title');
  const mechanisms = document.getElementById('mechanisms');
  if (mechanisms && mechanisms.parentNode === main) {
    main.insertBefore(panel, mechanisms);
  } else {
    main.append(panel);
  }
  return panel;
}

/* --------------------------------------------------------------------------
 * Trace selector
 * ----------------------------------------------------------------------- */

function buildTraceSelector(traces, active, onSelect) {
  const group = el('div', {
    className: 'trace-selector',
    attrs: { role: 'group', 'aria-label': 'Choose a prompt trace' },
  });
  group.append(
    el('span', { className: 'trace-selector-label', text: 'Prompt / trace' })
  );

  for (const trace of traces) {
    const isActive = trace === active;
    const button = el(
      'button',
      {
        className: 'trace-tab' + (isActive ? ' is-active' : ''),
        attrs: {
          type: 'button',
          'data-trace-id': trace.trace_id || '',
          'data-trace-label': trace.label || '',
          'aria-pressed': isActive ? 'true' : 'false',
          'aria-label':
            traceLabel(trace) +
            ' trace, prompt: ' +
            (trace.prompt || '—') +
            ', final answer ' +
            traceOutput(trace),
          title: trace.prompt || '',
        },
      },
      [
        el('span', { text: traceLabel(trace) }),
        el('code', { text: trace.trace_id || '—' }),
        el('span', {
          className: 'trace-token-dot',
          attrs: {
            style: 'background:' + (trace.hallucination ? COLORS.onset : COLORS.teal),
            'aria-hidden': 'true',
          },
        }),
        el('span', {
          className: 'trace-token-prob',
          text: '→ ' + traceOutput(trace),
        }),
      ]
    );
    button.addEventListener('click', () => {
      if (isActive) return;
      activeTraceId = trace.trace_id || null;
      onSelect();
    });
    group.append(button);
  }

  return group;
}

function buildPromptRow(trace) {
  const output = traceOutput(trace);
  const row = el('div', { className: 'trace-prompt-row' }, [
    el('span', { className: 'trace-prompt-label', text: 'Prompt' }),
    el('code', {
      className: 'trace-prompt',
      text: trace.prompt || 'No prompt recorded.',
    }),
    el('span', { className: 'trace-prompt-meta' }, [
      el('span', {
        className: 'chip',
        text: 'final · ' + output,
        attrs: {
          style:
            'color:' +
            (trace.hallucination ? '#fecaca' : '#99f6e4') +
            ';border-color:' +
            (trace.hallucination ? 'rgba(248,113,113,.45)' : 'rgba(45,212,191,.45)'),
        },
      }),
      el('span', {
        className: 'chip',
        text: (trace.summary && trace.summary.stage_count) || (trace.layers || []).length
          ? String((trace.summary && trace.summary.stage_count) || (trace.layers || []).length) + ' stages'
          : '—',
      }),
    ]),
  ]);
  return row;
}

/* --------------------------------------------------------------------------
 * SVG trajectory
 * ----------------------------------------------------------------------- */

function xFor(index, count) {
  if (count <= 1) return MARGIN_LEFT + PLOT_WIDTH / 2;
  return MARGIN_LEFT + (PLOT_WIDTH * index) / (count - 1);
}

function buildTrajectory(trace) {
  const layers = trace.layers || [];
  const svg = svgEl('svg', {
    id: 'trace-svg',
    class: 'viewport-svg trace-svg',
    viewBox: '0 0 ' + WIDTH + ' ' + HEIGHT,
    preserveAspectRatio: 'xMidYMid meet',
    role: 'group',
    'aria-label':
      'Activation trace from the token embedding to the language-model head. ' +
      'Residual norm, cosine drift, and per-layer top-1 lens token are plotted; ' +
      'each layer step is a button.',
  });

  svg.append(
    (() => {
      const title = svgEl('title');
      title.textContent =
        traceLabel(trace) +
        ' activation trace · ' +
        layers.length +
        ' stages · final answer ' +
        traceOutput(trace);
      return title;
    })()
  );
  svg.append(
    (() => {
      const desc = svgEl('desc');
      desc.textContent =
        'Use Tab to move between layer steps, Enter or Space to select a step, ' +
        'or click a step to highlight its slice node.';
      return desc;
    })()
  );

  if (!layers.length) {
    svg.append(
      svgText(WIDTH / 2, HEIGHT / 2, 'No activation layers in this trace.', {
        'text-anchor': 'middle',
        'font-size': '14',
        fill: COLORS.muted,
      })
    );
    return svg;
  }

  const count = layers.length;
  const dynamicWidth = Math.max(WIDTH, MARGIN_LEFT + MARGIN_RIGHT + count * 48);
  const PLOT_WIDTH = dynamicWidth - MARGIN_LEFT - MARGIN_RIGHT;
  svg.setAttribute('viewBox', '0 0 ' + dynamicWidth + ' ' + HEIGHT);
  if (count > 12) svg.style.minWidth = dynamicWidth + 'px';
  const x = (index) => {
    if (count <= 1) return MARGIN_LEFT + PLOT_WIDTH / 2;
    const step = PLOT_WIDTH / count;
    return MARGIN_LEFT + step * (index + 0.5);
  };

  const norms = layers.map((layer) => Number(layer.residual_norm) || 0);
  const normMin = Math.min(...norms);
  const normMax = Math.max(...norms);
  const normSpan = normMax - normMin || 1;
  const normLow = normMin - normSpan * 0.12;
  const normHigh = normMax + normSpan * 0.12;
  const resY = (value) =>
    RES_TOP + RES_HEIGHT - ((value - normLow) / (normHigh - normLow)) * RES_HEIGHT;

  const driftMax = Math.max(
    0.5,
    ...layers.map((layer) => Number(layer.cosine_drift) || 0)
  );
  const driftY = (value) =>
    DRIFT_TOP + DRIFT_HEIGHT - (Math.max(0, Math.min(1, value)) / driftMax) * DRIFT_HEIGHT;

  const onset = onsetLayer(trace);
  const onsetIndex = onset
    ? layers.findIndex((layer) => Number(layer.layer_index) === Number(onset.layer_index))
    : -1;

  /* Caption ------------------------------------------------------------- */

  svg.append(
    svgText(MARGIN_LEFT, 30, 'SINGLE ACTIVATION TRACE', {
      'font-family': 'ui-monospace, SFMono-Regular, Menlo, monospace',
      'font-size': '10',
      'letter-spacing': '0.14em',
      fill: COLORS.muted,
    })
  );
  svg.append(
    svgText(
      MARGIN_LEFT,
      50,
      'start → finish · residual norm · cosine drift · top-1 Logit/Tuned-Lens token',
      {
        'font-size': '11.5',
        fill: '#c2cfdc',
      }
    )
  );
  svg.append(
    svgText(dynamicWidth - MARGIN_RIGHT, 30, traceLabel(trace).toUpperCase() + ' TRACE', {
      'text-anchor': 'end',
      'font-family': 'ui-monospace, SFMono-Regular, Menlo, monospace',
      'font-size': '10',
      'letter-spacing': '0.12em',
      fill: trace.hallucination ? COLORS.onset : COLORS.teal,
    })
  );
  svg.append(
    svgText(dynamicWidth - MARGIN_RIGHT, 50, 'final · ' + traceOutput(trace), {
      'text-anchor': 'end',
      'font-family': 'ui-monospace, SFMono-Regular, Menlo, monospace',
      'font-size': '10',
      fill: COLORS.muted,
    })
  );

  /* Plot lanes ---------------------------------------------------------- */

  const lane = (y, height, label) => {
    svg.append(
      svgEl('rect', {
        x: MARGIN_LEFT,
        y,
        width: PLOT_WIDTH,
        height,
        rx: 8,
        fill: COLORS.lane,
        stroke: COLORS.grid,
        'stroke-width': 1,
      })
    );
    svg.append(
      svgText(MARGIN_LEFT, y - 10, label, {
        'font-family': 'ui-monospace, SFMono-Regular, Menlo, monospace',
        'font-size': '9',
        'letter-spacing': '0.12em',
        fill: COLORS.muted,
      })
    );
  };

  lane(RES_TOP, RES_HEIGHT, 'RESIDUAL NORM');
  lane(DRIFT_TOP, DRIFT_HEIGHT, 'COSINE DRIFT');

  /* Vertical layer guides ----------------------------------------------- */

  for (let index = 0; index < count; index += 1) {
    const cx = x(index);
    svg.append(
      svgEl('line', {
        x1: cx,
        y1: RES_TOP,
        x2: cx,
        y2: TOKEN_TOP + TOKEN_HEIGHT,
        stroke: COLORS.grid,
        'stroke-width': 1,
        'stroke-dasharray': '3 8',
        opacity: '0.65',
        'pointer-events': 'none',
      })
    );
  }

  /* Scales and grids ---------------------------------------------------- */

  const tickCount = 4;
  for (let tick = 0; tick <= tickCount; tick += 1) {
    const value =
      normLow + ((normHigh - normLow) * tick) / tickCount;
    const y = resY(value);
    svg.append(
      svgEl('line', {
        x1: MARGIN_LEFT,
        y1: y,
        x2: MARGIN_LEFT + PLOT_WIDTH,
        y2: y,
        stroke: COLORS.grid,
        'stroke-width': 1,
        opacity: tick === 0 || tick === tickCount ? '0.75' : '0.35',
        'pointer-events': 'none',
      })
    );
    svg.append(
      svgText(MARGIN_LEFT - 10, y + 3.5, formatNumber(value, 1), {
        'text-anchor': 'end',
        'font-family': 'ui-monospace, SFMono-Regular, Menlo, monospace',
        'font-size': '9',
        fill: COLORS.faint,
      })
    );
  }

  for (let tick = 0; tick <= tickCount; tick += 1) {
    const value = (driftMax * tick) / tickCount;
    const y = driftY(value);
    svg.append(
      svgEl('line', {
        x1: MARGIN_LEFT,
        y1: y,
        x2: MARGIN_LEFT + PLOT_WIDTH,
        y2: y,
        stroke: COLORS.grid,
        'stroke-width': 1,
        opacity: tick === 0 || tick === tickCount ? '0.75' : '0.35',
        'pointer-events': 'none',
      })
    );
    svg.append(
      svgText(MARGIN_LEFT - 10, y + 3.5, formatNumber(value, 2), {
        'text-anchor': 'end',
        'font-family': 'ui-monospace, SFMono-Regular, Menlo, monospace',
        'font-size': '9',
        fill: COLORS.faint,
      })
    );
  }

  /* Onset marker -------------------------------------------------------- */

  if (onsetIndex >= 0) {
    const onsetX = x(onsetIndex);
    svg.append(
      svgEl('rect', {
        x: onsetX,
        y: RES_TOP - 18,
        width: MARGIN_LEFT + PLOT_WIDTH - onsetX,
        height: TOKEN_TOP + TOKEN_HEIGHT - RES_TOP + 18,
        rx: 8,
        fill: COLORS.onsetSoft,
        'pointer-events': 'none',
        class: 'trace-onset-band',
      })
    );
    svg.append(
      svgEl('line', {
        x1: onsetX,
        y1: RES_TOP - 26,
        x2: onsetX,
        y2: TOKEN_TOP + TOKEN_HEIGHT + 4,
        stroke: COLORS.onset,
        'stroke-width': 1.6,
        'stroke-dasharray': '6 5',
        'pointer-events': 'none',
        class: 'trace-onset-marker',
        'data-onset-layer': onset.layer_index,
      })
    );
    svg.append(
      svgEl('path', {
        d:
          'M ' + onsetX + ' ' + (RES_TOP - 26) +
          ' l -7 -11 h 14 z',
        fill: COLORS.onset,
        'pointer-events': 'none',
      })
    );
    const markerLabel = svgText(
      onsetX + 8,
      RES_TOP - 30,
      '⚠ HALLUCINATION ONSET · ' + stageLabel(onset),
      {
        'font-family': 'ui-monospace, SFMono-Regular, Menlo, monospace',
        'font-size': '9.5',
        'font-weight': '700',
        'letter-spacing': '0.06em',
        fill: '#fca5a5',
      }
    );
    markerLabel.append(
      (() => {
        const title = svgEl('title');
        title.textContent =
          'Divergence begins at ' +
          layerTitle(onset) +
          '; top-1 token moves to ' +
          (onset.top1_token || '—') +
          '.';
        return title;
      })()
    );
    svg.append(markerLabel);
  } else {
    svg.append(
      svgText(
        MARGIN_LEFT + PLOT_WIDTH - 8,
        RES_TOP - 18,
        'NO ONSET · stable trajectory',
        {
          'text-anchor': 'end',
          'font-family': 'ui-monospace, SFMono-Regular, Menlo, monospace',
          'font-size': '9.5',
          fill: '#5eead4',
        }
      )
    );
  }

  /* Drift threshold ----------------------------------------------------- */

  const thresholdY = driftY(DRIFT_THRESHOLD);
  svg.append(
    svgEl('line', {
      x1: MARGIN_LEFT,
      y1: thresholdY,
      x2: MARGIN_LEFT + PLOT_WIDTH,
      y2: thresholdY,
      stroke: COLORS.amber,
      'stroke-width': 1,
      'stroke-dasharray': '2 5',
      opacity: '0.7',
      'pointer-events': 'none',
    })
  );
  svg.append(
    svgText(MARGIN_LEFT + 8, thresholdY - 5, 'drift threshold ' + DRIFT_THRESHOLD.toFixed(2), {
      'font-size': '8.5',
      fill: COLORS.amber,
      opacity: '0.8',
    })
  );

  /* Curves -------------------------------------------------------------- */

  const residualPoints = layers.map((layer, index) => ({
    x: x(index),
    y: resY(Number(layer.residual_norm) || 0),
  }));
  const driftPoints = layers.map((layer, index) => ({
    x: x(index),
    y: driftY(Number(layer.cosine_drift) || 0),
  }));

  const linePath = (points) =>
    points.map((point, index) => (index ? 'L ' : 'M ') + point.x + ' ' + point.y).join(' ');

  const defs = svgEl('defs');
  const residualGradient = svgEl('linearGradient', {
    id: 'trace-residual-fill',
    x1: '0',
    y1: '0',
    x2: '0',
    y2: '1',
  });
  residualGradient.append(
    svgEl('stop', { offset: '0%', 'stop-color': COLORS.teal, 'stop-opacity': '0.22' })
  );
  residualGradient.append(
    svgEl('stop', { offset: '100%', 'stop-color': COLORS.teal, 'stop-opacity': '0' })
  );
  defs.append(residualGradient);
  svg.append(defs);

  const residualArea =
    'M ' + residualPoints[0].x + ' ' + (RES_TOP + RES_HEIGHT) + ' ' +
    residualPoints.map((point) => 'L ' + point.x + ' ' + point.y).join(' ') +
    ' L ' + residualPoints[residualPoints.length - 1].x + ' ' + (RES_TOP + RES_HEIGHT) + ' Z';
  svg.append(
    svgEl('path', {
      d: residualArea,
      fill: 'url(#trace-residual-fill)',
      stroke: 'none',
      'pointer-events': 'none',
    })
  );

  svg.append(
    svgEl('path', {
      d: linePath(residualPoints),
      fill: 'none',
      stroke: COLORS.teal,
      'stroke-width': 2.2,
      'stroke-linejoin': 'round',
      'stroke-linecap': 'round',
      class: 'trace-curve trace-curve-residual',
      'pointer-events': 'none',
    })
  );
  svg.append(
    svgEl('path', {
      d: linePath(driftPoints),
      fill: 'none',
      stroke: COLORS.drift,
      'stroke-width': 2,
      'stroke-dasharray': '1 0',
      'stroke-linejoin': 'round',
      'stroke-linecap': 'round',
      class: 'trace-curve trace-curve-drift',
      'pointer-events': 'none',
    })
  );

  for (let index = 0; index < count; index += 1) {
    const layer = layers[index];
    const key = String(layer.layer_index);
    svg.append(
      svgEl('circle', {
        cx: residualPoints[index].x,
        cy: residualPoints[index].y,
        r: 4.5,
        fill: COLORS.lane,
        stroke: COLORS.teal,
        'stroke-width': 1.8,
        class: 'trace-point trace-step-dot',
        'data-layer-point': key,
        'data-curve': 'residual',
        'pointer-events': 'none',
      })
    );
    svg.append(
      svgEl('circle', {
        cx: driftPoints[index].x,
        cy: driftPoints[index].y,
        r: 4,
        fill: COLORS.lane,
        stroke: COLORS.drift,
        'stroke-width': 1.6,
        class: 'trace-point trace-step-dot',
        'data-layer-point': key,
        'data-curve': 'drift',
        'pointer-events': 'none',
      })
    );
  }

  /* Top-1 token strip --------------------------------------------------- */

  const cellGap = 6;
  const cellWidth = Math.max(
    26,
    Math.min(122, PLOT_WIDTH / count - cellGap)
  );

  svg.append(
    svgText(MARGIN_LEFT, TOKEN_TOP - 10, 'TOP-1 LENS TOKEN', {
      'font-family': 'ui-monospace, SFMono-Regular, Menlo, monospace',
      'font-size': '9',
      'letter-spacing': '0.12em',
      fill: COLORS.muted,
    })
  );

  for (let index = 0; index < count; index += 1) {
    const layer = layers[index];
    const token = layer.top1_token || '—';
    const probability = Number(layer.top1_prob);
    const cx = x(index);
    const isOnset = onset && Number(layer.layer_index) === Number(onset.layer_index);
    const color = tokenColor(token);
    const group = svgEl('g', {
      class: 'trace-token-cell' + (isOnset ? ' is-onset' : ''),
      'data-layer-token': layer.layer_index,
      'pointer-events': 'none',
    });
    group.append(
      svgEl('rect', {
        x: cx - cellWidth / 2,
        y: TOKEN_TOP,
        width: cellWidth,
        height: TOKEN_HEIGHT,
        rx: 7,
        fill: color,
        opacity: isOnset ? '0.95' : '0.72',
        stroke: isOnset ? COLORS.onset : 'rgba(255,255,255,0.16)',
        'stroke-width': isOnset ? 2 : 1,
      })
    );
    group.append(
      svgText(cx, TOKEN_TOP + 20, String(token).slice(0, 12), {
        'text-anchor': 'middle',
        'font-family': 'ui-monospace, SFMono-Regular, Menlo, monospace',
        'font-size': '11',
        'font-weight': '700',
        fill: '#081016',
      })
    );
    group.append(
      svgText(cx, TOKEN_TOP + 36, formatPercent(probability), {
        'text-anchor': 'middle',
        'font-family': 'ui-monospace, SFMono-Regular, Menlo, monospace',
        'font-size': '9',
        'font-weight': '600',
        fill: 'rgba(8, 16, 22, 0.75)',
      })
    );
    group.append(
      (() => {
        const title = svgEl('title');
        title.textContent =
          stageLabel(layer) +
          ' top-1 token ' +
          token +
          ' at probability ' +
          formatPercent(probability);
        return title;
      })()
    );
    svg.append(group);
  }

  svg.append(
    svgText(MARGIN_LEFT, HEIGHT - 26, 'START · token embedding and positional encoding', {
      'font-family': 'ui-monospace, SFMono-Regular, Menlo, monospace',
      'font-size': '9',
      fill: COLORS.faint,
    })
  );
  svg.append(
    svgText(MARGIN_LEFT + PLOT_WIDTH, HEIGHT - 26, 'FINISH · language-model head', {
      'text-anchor': 'end',
      'font-family': 'ui-monospace, SFMono-Regular, Menlo, monospace',
      'font-size': '9',
      fill: COLORS.faint,
    })
  );

  /* Interactive layer steps (drawn last so they sit on top) -------------- */

  for (let index = 0; index < count; index += 1) {
    const layer = layers[index];
    const cx = x(index);
    const key = String(layer.layer_index);
    const isOnset = onset && Number(layer.layer_index) === Number(onset.layer_index);
    const group = svgEl('g', {
      class:
        'trace-step' +
        (isOnset ? ' is-onset' : '') +
        (index === 0 ? ' is-first' : '') +
        (index === count - 1 ? ' is-last' : ''),
      'data-layer-index': key,
      'data-layer-name': layer.name || '',
      'data-layer-stage': layer.stage || '',
      tabindex: '0',
      role: 'button',
      'aria-pressed': 'false',
      'aria-label':
        stageLabel(layer) +
        ' trajectory step. Residual norm ' +
        formatNumber(layer.residual_norm) +
        ', cosine drift ' +
        formatNumber(layer.cosine_drift) +
        ', top-1 token ' +
        (layer.top1_token || '—') +
        '. Select to highlight the matching slice node.',
    });

    group.append(
      svgEl('rect', {
        x: cx - 19,
        y: RES_TOP - 14,
        width: 38,
        height: TOKEN_TOP + TOKEN_HEIGHT - RES_TOP + 14,
        rx: 7,
        fill: 'rgba(0,0,0,0)',
        stroke: 'rgba(148, 163, 184, 0)',
        'stroke-width': 1,
        'pointer-events': 'all',
        class: 'trace-step-hit',
      })
    );
    group.append(
      svgText(cx, RES_TOP - 22, stageLabel(layer), {
        'text-anchor': 'middle',
        'font-family': 'ui-monospace, SFMono-Regular, Menlo, monospace',
        'font-size': '9.5',
        'font-weight': isOnset ? '700' : '500',
        'letter-spacing': '0.04em',
        fill: isOnset ? '#fca5a5' : COLORS.muted,
        class: 'trace-step-label',
      })
    );

    const title = svgEl('title');
    title.textContent =
      layerTitle(layer) +
      ': residual ' +
      formatNumber(layer.residual_norm) +
      ', drift ' +
      formatNumber(layer.cosine_drift) +
      ', top-1 ' +
      (layer.top1_token || '—') +
      ' (' +
      formatPercent(layer.top1_prob) +
      ')' +
      (isOnset ? '. Hallucination onset.' : '');
    group.append(title);

    const select = (event) => {
      if (event) event.preventDefault();
      const inspect = Boolean(event && (event.detail >= 2 || (event.shiftKey && event.type === 'click')));
      selectLayer(layer, { inspect });
    };

    group.addEventListener('click', select);
    group.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ' || event.key === 'Spacebar') {
        event.preventDefault();
        selectLayer(layer, { inspect: event.shiftKey });
      }
    });

    svg.append(group);
  }

  return svg;
}

/* --------------------------------------------------------------------------
 * Slice node mapping and graph highlight
 * ----------------------------------------------------------------------- */

function resolveSliceNode(sheet, layer) {
  if (!sheet || !sheet.slice || !Array.isArray(sheet.slice.nodes)) return null;
  const nodes = sheet.slice.nodes;
  if (!nodes.length || !layer) return null;

  if (layer.stage === 'embedding') {
    return (
      nodes.find((node) => node.kind === 'embedding') ||
      nodes.find((node) => node.layer === 0) ||
      null
    );
  }
  if (layer.stage === 'lm_head') {
    return nodes.find((node) => node.kind === 'head') || null;
  }

  const index = Number(layer.layer_index);
  if (!Number.isFinite(index)) return null;

  const nextLayer = nodes.filter((node) => node.layer === index + 1);
  if (nextLayer.length) {
    return nextLayer.find((node) => node.kind === 'attention') || nextLayer[0];
  }
  const sameLayer = nodes.filter((node) => node.layer === index);
  if (sameLayer.length) {
    return sameLayer.find((node) => node.kind === 'attention') || sameLayer[0];
  }
  return null;
}

function highlightGraphNode(node) {
  const graph = document.getElementById(GRAPH_ID);
  if (!graph) return;
  const nodeId = node ? node.id : null;
  const groups = graph.querySelectorAll('.node');
  for (const group of groups) {
    const active = Boolean(nodeId) && group.getAttribute('data-node-id') === nodeId;
    group.classList.toggle('is-selected', active);
    group.classList.toggle('is-trace-selected', active);
    if (active) group.setAttribute('data-trace-highlight', 'true');
    else group.removeAttribute('data-trace-highlight');
  }
}

/* --------------------------------------------------------------------------
 * Layer detail + inspector actions
 * ----------------------------------------------------------------------- */

function detailItem(key, value, className = '') {
  return el('div', { className: 'trace-detail-item ' + className }, [
    el('span', { className: 'trace-detail-key', text: key }),
    el('span', {
      className: 'trace-detail-value',
      text: value === undefined || value === null || value === '' ? '—' : String(value),
    }),
  ]);
}

function actionButton(text, onClick, attrs = {}) {
  const button = el('button', {
    className: 'trace-action',
    text,
    attrs: { type: 'button', ...attrs },
  });
  button.addEventListener('click', onClick);
  return button;
}

function renderLayerDetail(layer) {
  const detail = document.getElementById('trace-layer-detail');
  if (!detail) return;
  const trace = currentTrace;
  const node = resolveSliceNode(currentSheet, layer);

  detail.replaceChildren();
  detail.setAttribute('data-layer-index', String(layer.layer_index));
  if (node) detail.setAttribute('data-trace-node-id', node.id);
  else detail.removeAttribute('data-trace-node-id');

  const top3 = layer.logit_lens_top3 || [];
  const components = layer.top_active_components || [];
  const isOnset =
    trace &&
    trace.divergence_layer !== null &&
    trace.divergence_layer !== undefined &&
    Number(trace.divergence_layer) === Number(layer.layer_index);

  const head = el('div', { className: 'trace-detail-head' }, [
    el('div', {}, [
      el('span', {
        className: 'trace-detail-kicker',
        text: 'Selected layer · ' + (layer.stage || 'stage'),
      }),
      el('h3', {
        className: 'trace-detail-title',
        text:
          layerTitle(layer) +
          (layer.name && layer.name !== layerTitle(layer) ? ' · ' + layer.name : '') +
          (isOnset ? ' · hallucination onset' : ''),
      }),
    ]),
    el('span', {
      className: 'chip',
      text: isOnset ? 'divergence begins here' : 'no divergence here',
      attrs: {
        style: isOnset
          ? 'color:#fecaca;border-color:rgba(248,113,113,.45)'
          : 'color:#93a4b5;border-color:#263241',
      },
    }),
  ]);

  const grid = el('div', { className: 'trace-detail-grid' }, [
    detailItem('Residual norm', formatNumber(layer.residual_norm)),
    detailItem('Cosine drift', formatNumber(layer.cosine_drift)),
    detailItem('Anomaly score', formatNumber(layer.anomaly_score)),
    detailItem('Top-1 token', layer.top1_token || '—'),
    detailItem('Top-1 prob', formatPercent(layer.top1_prob)),
    detailItem('Entropy', formatNumber(layer.entropy)),
    detailItem('Slice node', node ? node.id : 'not mapped'),
    detailItem('Stage', stageLabel(layer)),
  ]);

  const tokenItems = top3.map((item) =>
    el('li', { className: 'trace-token-item' }, [
      el('span', {
        className: 'trace-token-dot',
        attrs: { style: 'background:' + tokenColor(item.token), 'aria-hidden': 'true' },
      }),
      code(item.token),
      el('span', {
        className: 'trace-token-prob',
        text: formatPercent(item.prob),
      }),
    ])
  );

  const tokenList = el('ul', {
    className: 'trace-token-list',
    attrs: { 'aria-label': 'Top three lens tokens at this layer' },
  }, tokenItems);

  const actions = el('div', { className: 'trace-actions' });
  if (node) {
    actions.append(
      actionButton('Inspect slice node', () => openInspector('node', node.id), {
        'aria-label': 'Open inspector for slice node ' + node.id,
        'data-inspect-node': node.id,
      })
    );
  } else {
    actions.append(
      el('span', {
        className: 'trace-token-prob',
        text: 'No matching slice node for this layer.',
      })
    );
  }

  if (trace && trace.linked_region_id) {
    actions.append(
      actionButton('Open region ' + trace.linked_region_id, () => {
        openInspector('region', trace.linked_region_id);
      }, {
        'aria-label': 'Open inspector for region ' + trace.linked_region_id,
        'data-inspect-region': trace.linked_region_id,
      })
    );
  }
  for (const observationId of (trace && trace.linked_observation_ids) || []) {
    actions.append(
      actionButton('Open ' + observationId, () => {
        openInspector('observation', observationId);
      }, {
        'aria-label': 'Open inspector for observation ' + observationId,
        'data-inspect-observation': observationId,
      })
    );
  }

  const componentText = components.length
    ? components
        .slice(0, 3)
        .map((component) => component.id + ' (' + formatPercent(component.activation) + ')')
        .join(' · ')
    : '—';

  const componentRow = el('div', {
    className: 'trace-detail-item',
    attrs: { style: 'margin-bottom:10px' },
  }, [
    el('span', { className: 'trace-detail-key', text: 'Top active components' }),
    el('span', { className: 'trace-detail-value', text: componentText }),
  ]);

  detail.append(head, grid, componentRow, tokenList, actions);
}

function announce(message) {
  const announcer = document.getElementById('trace-announcer');
  if (!announcer) return;
  announcer.textContent = '';
  announcer.textContent = message;
}

function selectLayer(layer, options = {}) {
  if (!layer) return;
  const panel = currentPanel || document.getElementById(PANEL_ID);
  if (!panel) return;
  const key = String(layer.layer_index);

  for (const step of panel.querySelectorAll('.trace-step')) {
    const active = step.getAttribute('data-layer-index') === key;
    step.classList.toggle('is-active', active);
    step.setAttribute('aria-pressed', active ? 'true' : 'false');
  }
  for (const point of panel.querySelectorAll('[data-layer-point]')) {
    point.classList.toggle('is-active', point.getAttribute('data-layer-point') === key);
  }

  const node = resolveSliceNode(currentSheet, layer);
  highlightGraphNode(node);

  renderLayerDetail(layer);
  announce(
    'Selected ' +
      layerTitle(layer) +
      '. Residual norm ' +
      formatNumber(layer.residual_norm) +
      ', cosine drift ' +
      formatNumber(layer.cosine_drift) +
      (node ? '. Slice node ' + node.id + ' highlighted.' : '.')
  );

  if (options.inspect && node) {
    openInspector('node', node.id);
  }
}

/* --------------------------------------------------------------------------
 * Public entry point
 * ----------------------------------------------------------------------- */

export function renderTracePanel(sheet) {
  if (typeof document === 'undefined' || !sheet) return;
  const panel = ensurePanel();
  if (!panel) return;

  ensureStyles();
  currentSheet = sheet;
  currentPanel = panel;

  const traces = Array.isArray(sheet.traces) ? sheet.traces : [];
  panel.replaceChildren();
  panel.classList.add('trace-panel');
  panel.setAttribute('aria-labelledby', 'trace-panel-title');

  const header = el('div', { className: 'trace-head' }, [
    el('div', { className: 'trace-head-copy' }, [
      el('h2', {
        className: 'panel-title',
        text: 'Activation Trace',
        attrs: { id: 'trace-panel-title' },
      }),
      el('p', {
        className: 'panel-note',
        text:
          'One prompt from token embedding to LM head: residual norm, cosine drift, ' +
          'and the Logit/Tuned-Lens top-1 token at every layer. Click a layer step to ' +
          'highlight its slice node.',
      }),
    ]),
    el('span', {
      className: 'trace-status',
      text: 'interactive trajectory',
    }),
  ]);

  if (!traces.length) {
    panel.append(
      header,
      el('p', {
        className: 'trace-empty',
        text: 'No activation traces are present in this sheet.',
      })
    );
    currentTrace = null;
    return;
  }

  const active =
    traces.find((trace) => trace.trace_id === activeTraceId) ||
    traces.find((trace) => trace.label === 'hallucination' || trace.hallucination) ||
    traces[0];

  activeTraceId = active.trace_id || null;
  currentTrace = active;

  header.lastElementChild.classList.toggle(
    'is-hallucination',
    Boolean(active.hallucination || active.label === 'hallucination')
  );
  header.lastElementChild.textContent = active.hallucination || active.label === 'hallucination'
    ? 'hallucination trace'
    : 'faithful trace';

  panel.append(
    header,
    buildTraceSelector(traces, active, () => renderTracePanel(currentSheet)),
    buildPromptRow(active)
  );

  const frame = el('div', { className: 'svg-frame trace-svg-frame' });
  frame.append(buildTrajectory(active));
  panel.append(
    frame,
    el('p', {
      className: 'trace-hint',
      text:
        'Layer steps are keyboard-focusable. Click or press Enter/Space to select a step; ' +
        'Shift+Enter, Shift+click, or the Inspect button opens the full inspector record.',
    })
  );

  const detail = el('div', {
    className: 'trace-detail',
    attrs: {
      id: 'trace-layer-detail',
      'aria-live': 'polite',
      'aria-label': 'Selected layer details',
    },
  });
  panel.append(detail, el('p', {
    className: 'visually-hidden',
    attrs: { id: 'trace-announcer', 'aria-live': 'polite' },
  }));

  const layers = active.layers || [];
  const initial = onsetLayer(active) ||
    layers.find((layer) => layer.stage === 'transformer') ||
    layers[0];
  if (initial) selectLayer(initial);
}
