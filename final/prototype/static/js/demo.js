/**
 * Model Sheet — interactive visual demo walkthrough.
 *
 * Drives the real UI step by step with visual spotlights, live 3D reliability
 * field camera/region choreography, SVG node highlighting, and observation
 * filtering — without popping open modal drawers on every step.
 * Triggered from the topbar "Visual Demo" button or by opening `/?demo=1` / `#demo`.
 */

import { closeInspector } from './inspector.js';
import { highlightField3DRegion, setField3DPreset } from './field3d.js';

const AUTO_ADVANCE_MS = 6000;

const STEPS = [
  {
    id: 'overview',
    sectionId: 'overview',
    title: 'Frozen Model Identity & Hashes',
    summary:
      'Model identity, weights, config, tokenizer, conversion schema (op-graph-v1), and slice graph are pinned by independent SHA-256 hashes. Omitted structure is declared explicitly.',
    apply() {
      closeInspector();
      clearGraphHighlight();
      highlightField3DRegion(null);
      setObservationKind('all');
      setLayerFilter('all');
    },
  },
  {
    id: 'slice',
    sectionId: 'slice',
    title: 'Operator-Profile Slice DAG',
    summary:
      'Every model component maps to a typed node across layers L0–L7 with five edge classes. MLP L3 is isolated below to show its neighbourhood — click any node to inspect its full features.',
    apply() {
      setObservationKind('all');
      focusGraphNode('node-l3-mlp');
    },
  },
  {
    id: 'field-3d-threshold',
    sectionId: 'envelope',
    title: '2.5D / 3D Reliability & Hallucination Threshold',
    summary:
      'Discrete benchmark results are translated into a continuous reliability field (1 − hallucination risk). The glowing contour marks where reliability drops below the threshold; REG-016 is extrapolated beyond observed support.',
    apply() {
      clearGraphHighlight();
      setEnvelopeView('3d');
      setField3DPreset('iso');
      highlightField3DRegion('REG-016');
    },
  },
  {
    id: 'field-3d-unknown',
    sectionId: 'envelope',
    title: 'Mandatory Abstention — Unknown Void',
    summary:
      'From the threshold side view, the unknown zone (REG-019 at 32k context, depth 4) drops into an explicit abstention void with zero backing observations instead of fabricating confidence. Drag to orbit or click any pin for provenance.',
    apply() {
      setEnvelopeView('3d');
      setField3DPreset('side');
      highlightField3DRegion('REG-019');
    },
  },
  {
    id: 'layers-panel',
    sectionId: 'layers-panel',
    title: 'Layer Breakdown & Utilization',
    summary:
      'Active capacity versus empty / prunable vectors across all decoder layers. Filtered here to flagged anomalies: L03 combines a spectral outlier with low utilization, visible in the inline utilization and GQA-vs-SwiGLU bars.',
    apply() {
      highlightField3DRegion(null);
      setField3DPreset('iso');
      clearGraphHighlight();
      setObservationKind('all');
      const layers = (demoState.sheet && demoState.sheet.layers) || null;
      const anyFlagged = !layers || layers.some((layer) => layer.integrity_status === 'warn');
      setLayerFilter(anyFlagged ? 'anomaly' : 'all');
    },
  },
  {
    id: 'integrity-panel',
    sectionId: 'integrity-panel',
    title: 'Integrity & Jinja Forensics',
    summary:
      'Static chat-template audit, spectral weight scan and dynamic activation anomalies. Findings are severity-badged and linked back to hypotheses, regions and observations in the shared inspector.',
    apply() {
      setLayerFilter('all');
    },
  },
  {
    id: 'trace-panel',
    sectionId: 'trace-panel',
    title: 'Single Activation Trace',
    summary:
      'One prompt from embedding to LM head, shown as residual-norm and cosine-drift curves plus the per-layer Logit / Tuned-Lens top-1 token. The hallucination trace diverges at layer 3 and highlights the matching slice node — no drawer opens automatically.',
    apply() {
      selectTrace('hallucination');
    },
  },
  {
    id: 'observations',
    sectionId: 'observations',
    title: 'Pinned Observations & Live Filtering',
    summary:
      'Every benchmark point is backed by pinned observations (slice, condition, run, evidence). Filtered here to detrimental observations (OBS-015, OBS-016) — click any row to inspect its evidence.',
    apply() {
      highlightField3DRegion(null);
      setField3DPreset('iso');
      setObservationKind('detrimental');
    },
  },
  {
    id: 'mechanisms',
    sectionId: 'mechanisms',
    title: 'Falsifiable Mechanism Hypotheses & Export',
    summary:
      'Candidate neuron interpretations compete against alternatives and near-miss tests: HYP-001 (L3.N142) is supported while HYP-003 is refuted and HYP-002/004 remain unresolved. Export JSON produces byte-identical snapshots.',
    apply() {
      setObservationKind('all');
    },
  },
];

const demoState = {
  sheet: null,
  active: false,
  playing: false,
  index: 0,
  timer: null,
  wired: false,
  autoStarted: false,
};

function isRealModel(model) {
  const id = String((model && model.id) || '');
  return (
    id.startsWith('gguf-') ||
    id.startsWith('lora-') ||
    id.startsWith('safetensors-') ||
    id.startsWith('hf-')
  );
}

function dynamicSummary(step) {
  const sheet = demoState.sheet;
  if (!sheet || !sheet.model || !isRealModel(sheet.model)) {
    return step.summary;
  }
  const nLayers = Number(sheet.model.layers) || (sheet.layers || []).length;
  const maxCol = nLayers + 1;
  const flagged = (sheet.layers || []).filter((l) => l.integrity_status === 'warn');
  const firstFlag = flagged[0] ? flagged[0].id : 'L00';
  const halTrace = (sheet.traces || []).find((t) => t.hallucination) || (sheet.traces || [])[1];
  const divLayer = halTrace && halTrace.divergence_layer !== null ? 'L' + halTrace.divergence_layer : 'mid-layer';
  const hyp0 = (sheet.hypotheses || [])[0];

  if (step.id === 'slice') {
    return (
      'Every component of ' + sheet.model.name + ' maps to a typed node across columns L0–L' +
      maxCol + ' (' + nLayers + ' decoder layers) with five edge classes. Click any node to inspect its real GGUF features.'
    );
  }
  const unprobed = sheet.model.probe_status === 'unprobed';
  const placeholder = 'Placeholder data: this model was not probed, so ';
  if (step.id === 'layers-panel') {
    return (
      'Active capacity versus empty / prunable vectors across all ' + nLayers + ' decoder layers. ' +
      (flagged.length
        ? 'Filtered to flagged anomalies (' + flagged.length + ' layer(s), starting at ' + firstFlag + ').'
        : 'No layer was flagged by the weight scan, so the table shows every layer.')
    );
  }
  if (step.id === 'trace-panel') {
    if (unprobed || !halTrace) {
      return (
        (unprobed ? placeholder + 'the trace is a structural placeholder with no measured tokens. ' : '') +
        'With a live probe run this view shows residual norm, cosine drift and per-layer lens tokens across ' +
        nLayers + ' layers.'
      );
    }
    return (
      'End-to-end prompt trace across ' + nLayers + ' layers showing residual norm, cosine drift, and estimated per-layer lens tokens. ' +
      'The failure trace diverges at ' + divLayer + ' and highlights the matching slice node.'
    );
  }
  if (unprobed && (step.id === 'field-3d-threshold' || step.id === 'field-3d-unknown')) {
    return placeholder + 'the reliability field is the built-in demo grid, not a measurement. ' + step.summary;
  }
  if (unprobed && step.id === 'observations') {
    return placeholder + 'performance and detrimental observations are demo values. ' + step.summary;
  }
  if (step.id === 'mechanisms' && hyp0) {
    return (
      'Falsifiable hypotheses tied to real GGUF findings: ' + hyp0.id + ' (' + hyp0.neuron + ') is ' + hyp0.status +
      ' alongside competing alternatives, Jinja AST checks, and utilization estimates. Export JSON produces byte-identical snapshots.'
    );
  }
  return step.summary;
}

function byId(id) {
  return document.getElementById(id);
}

function prefersReducedMotion() {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

function announce(message) {
  const region = byId('demo-announcer');
  if (region) region.textContent = message;
}

/* --------------------------------------------------------------------------
 * Real UI choreography helpers
 * ----------------------------------------------------------------------- */

function clearSpotlight() {
  for (const el of document.querySelectorAll('.demo-spotlight')) {
    el.classList.remove('demo-spotlight');
  }
}

function spotlightSection(sectionId) {
  clearSpotlight();
  if (typeof window.__modelSheetSelectTab === 'function') {
    window.__modelSheetSelectTab(sectionId);
  }
  const section = byId(sectionId);
  if (!section) return;
  section.classList.add('demo-spotlight');
}

function setEnvelopeView(mode) {
  const button = document.querySelector('[data-envelope-view="' + mode + '"]');
  if (button && button.getAttribute('aria-pressed') !== 'true') {
    button.click();
  }
}

function focusGraphNode(nodeId) {
  const svg = byId('graph-svg');
  if (!svg) return;
  const node = svg.querySelector('[data-node-id="' + nodeId + '"]');
  if (!node) return;
  for (const item of svg.querySelectorAll('.graph-node.is-selected')) {
    item.classList.remove('is-selected');
  }
  node.classList.add('is-selected');
  node.dispatchEvent(new Event('mouseenter', { bubbles: false }));
}

function clearGraphHighlight() {
  const svg = byId('graph-svg');
  if (!svg) return;
  svg.classList.remove('is-highlighting');
  for (const item of svg.querySelectorAll('.is-highlighted, .is-selected')) {
    item.classList.remove('is-highlighted', 'is-selected');
  }
}

function setObservationKind(kind) {
  const container = byId('kind-filters');
  if (!container) return;
  const button = container.querySelector('[data-kind="' + kind + '"]');
  if (button && button.getAttribute('aria-pressed') !== 'true') {
    button.click();
  }
}

function setLayerFilter(filter) {
  const panel = byId('layers-panel');
  if (!panel) return;
  const button = panel.querySelector('[data-filter="' + filter + '"]');
  if (button && button.getAttribute('aria-pressed') !== 'true') {
    button.click();
  }
}

function selectTrace(label) {
  const tab = document.querySelector('[data-trace-label="' + label + '"]');
  if (tab && tab.getAttribute('aria-pressed') !== 'true') {
    tab.click();
  }
}

/* --------------------------------------------------------------------------
 * Demo bar rendering & lifecycle
 * ----------------------------------------------------------------------- */

function clearTimer() {
  if (demoState.timer !== null) {
    window.clearTimeout(demoState.timer);
    demoState.timer = null;
  }
}

function scheduleNext() {
  clearTimer();
  if (!demoState.active || !demoState.playing) return;
  demoState.timer = window.setTimeout(() => {
    if (!demoState.active || !demoState.playing) return;
    if (demoState.index < STEPS.length - 1) {
      goToStep(demoState.index + 1);
    } else {
      demoState.playing = false;
      updateBar();
      announce('Visual demo complete. Use Previous, Restart, or Exit.');
    }
  }, AUTO_ADVANCE_MS);
}

function updateToggleButton() {
  const toggle = byId('demo-toggle');
  if (!toggle) return;
  toggle.setAttribute('aria-pressed', demoState.active ? 'true' : 'false');
  toggle.classList.toggle('is-active', demoState.active);
  toggle.textContent = demoState.active ? '■ Exit Demo' : '▶ Visual Demo';
}

function updateBar() {
  const bar = byId('demo-bar');
  if (!bar) return;

  const step = STEPS[demoState.index] || STEPS[0];
  const counter = byId('demo-step-counter');
  const title = byId('demo-step-title');
  const summary = byId('demo-step-summary');
  const prev = byId('demo-prev');
  const next = byId('demo-next');
  const play = byId('demo-play');
  const progress = byId('demo-progress-fill');
  const dots = byId('demo-dots');

  if (counter) {
    counter.textContent = 'STEP ' + (demoState.index + 1) + ' / ' + STEPS.length;
  }
  if (title) title.textContent = step.title;
  if (summary) summary.textContent = dynamicSummary(step);
  if (prev) prev.disabled = demoState.index === 0;
  if (next) {
    next.textContent = demoState.index === STEPS.length - 1 ? 'Restart' : 'Next →';
  }
  if (play) {
    play.textContent = demoState.playing ? '❚❚ Pause' : '▶ Auto-play';
    play.setAttribute('aria-pressed', demoState.playing ? 'true' : 'false');
  }
  if (progress) {
    const pct = ((demoState.index + 1) / STEPS.length) * 100;
    progress.style.width = pct.toFixed(1) + '%';
  }
  if (dots) {
    for (const dot of dots.querySelectorAll('[data-demo-step]')) {
      const idx = Number(dot.dataset.demoStep);
      const current = idx === demoState.index;
      dot.classList.toggle('is-current', current);
      dot.setAttribute('aria-current', current ? 'step' : 'false');
    }
  }
}

function goToStep(index) {
  const clamped = Math.max(0, Math.min(STEPS.length - 1, index));
  demoState.index = clamped;
  const step = STEPS[clamped];
  spotlightSection(step.sectionId);
  step.apply();
  updateBar();
  announce(
    'Demo step ' + (clamped + 1) + ' of ' + STEPS.length + ': ' + step.title
  );
  if (demoState.playing) scheduleNext();
}

export function startDemo({ autoplay = true } = {}) {
  const bar = byId('demo-bar');
  if (!bar) return;
  demoState.active = true;
  demoState.playing = autoplay && !prefersReducedMotion();
  bar.hidden = false;
  document.body.classList.add('demo-active');
  updateToggleButton();
  goToStep(0);
}

export function stopDemo() {
  clearTimer();
  demoState.active = false;
  demoState.playing = false;
  const bar = byId('demo-bar');
  if (bar) bar.hidden = true;
  document.body.classList.remove('demo-active');
  clearSpotlight();
  clearGraphHighlight();
  highlightField3DRegion(null);
  setField3DPreset('iso');
  setObservationKind('all');
  setLayerFilter('all');
  selectTrace('faithful');
  updateToggleButton();
  announce('Visual demo exited.');
  const toggle = byId('demo-toggle');
  if (toggle && typeof toggle.focus === 'function') {
    toggle.focus({ preventScroll: true });
  }
}

function togglePlay() {
  if (!demoState.active) return;
  demoState.playing = !demoState.playing;
  if (demoState.playing && demoState.index === STEPS.length - 1) {
    goToStep(0);
    return;
  }
  updateBar();
  if (demoState.playing) {
    scheduleNext();
    announce('Visual demo auto-play resumed.');
  } else {
    clearTimer();
    announce('Visual demo paused.');
  }
}

function buildDots() {
  const dots = byId('demo-dots');
  if (!dots) return;
  dots.replaceChildren();
  STEPS.forEach((step, idx) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'demo-dot';
    button.dataset.demoStep = String(idx);
    button.setAttribute(
      'aria-label',
      'Go to step ' + (idx + 1) + ': ' + step.title
    );
    button.title = step.title;
    button.addEventListener('click', () => {
      demoState.playing = false;
      clearTimer();
      goToStep(idx);
    });
    dots.append(button);
  });
}

function shouldAutoStart() {
  if (typeof window === 'undefined') return false;
  const params = new URLSearchParams(window.location.search || '');
  const flag = (params.get('demo') || '').toLowerCase();
  if (flag === '1' || flag === 'true' || flag === 'yes') return true;
  return (window.location.hash || '').toLowerCase() === '#demo';
}

export function initDemo(sheet = null) {
  if (sheet) demoState.sheet = sheet;
  if (!demoState.wired) {
    demoState.wired = true;
    buildDots();

    const toggle = byId('demo-toggle');
    if (toggle) {
      toggle.addEventListener('click', () => {
        if (demoState.active) stopDemo();
        else startDemo({ autoplay: true });
      });
    }

    const prev = byId('demo-prev');
    if (prev) {
      prev.addEventListener('click', () => {
        demoState.playing = false;
        clearTimer();
        goToStep(demoState.index - 1);
      });
    }

    const next = byId('demo-next');
    if (next) {
      next.addEventListener('click', () => {
        demoState.playing = false;
        clearTimer();
        if (demoState.index === STEPS.length - 1) goToStep(0);
        else goToStep(demoState.index + 1);
      });
    }

    const play = byId('demo-play');
    if (play) play.addEventListener('click', togglePlay);

    const exit = byId('demo-exit');
    if (exit) exit.addEventListener('click', stopDemo);

    document.addEventListener('keydown', (event) => {
      if (!demoState.active) return;
      const tag = (event.target && event.target.tagName) || '';
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;

      if (event.key === 'ArrowRight') {
        event.preventDefault();
        demoState.playing = false;
        clearTimer();
        goToStep(demoState.index === STEPS.length - 1 ? 0 : demoState.index + 1);
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        demoState.playing = false;
        clearTimer();
        goToStep(demoState.index - 1);
      }
    });
  }

  if (!demoState.autoStarted && shouldAutoStart()) {
    demoState.autoStarted = true;
    startDemo({ autoplay: true });
  }
}
