/**
 * Model Sheet — app shell controller.
 *
 * Fetches the canonical sheet once from the pure API and renders identity,
 * hashes, the atlas summary, support legend, observations table (kind + text
 * filtering) and mechanism hypothesis cards. Detailed records open in the
 * inspector drawer (inspector.js).
 */

import { initInspector, openInspector } from './inspector.js';
import { renderArchitecture } from './architecture.js';
import { renderGraph } from './graph.js';
import { renderEnvelope } from './envelope.js';
import { drawField3D, renderField3D } from './field3d.js';
import { drawDomains3D, renderDomains3D } from './domains3d.js';
import { drawMaps4D, renderMaps4D } from './maps4d.js';
import { renderLayersPanel } from './layers.js';
import { renderIntegrityPanel } from './integrity.js';
import { renderTracePanel } from './trace.js';
import { renderCompetencyPanel } from './competency.js';
import { renderAccessNotices } from './access.js';
import { initPoles } from './poles.js';
import { initRemote } from './remote.js';
import { initDemo } from './demo.js';

/* Registry id of the built-in synthetic demo atlas (app/model_registry.py). */
const DEMO_MODEL_ID = 'demo-tinygpt-6l';

const KIND_ORDER = [
  'performance',
  'activation',
  'calibration',
  'detrimental',
  'intervention',
];

const KIND_LABELS = {
  performance: 'Performance',
  activation: 'Activation',
  calibration: 'Calibration',
  detrimental: 'Detrimental',
  intervention: 'Intervention',
};

const STATUS_LABELS = {
  supported: 'Supported',
  refuted: 'Refuted',
  unresolved: 'Unresolved',
  pass: 'Pass',
  fail: 'Fail',
  inconclusive: 'Inconclusive',
};

const state = {
  sheet: null,
  kind: 'all',
  query: '',
  conditions: new Map(),
};

/* --------------------------------------------------------------------------
 * Small DOM helpers
 * ----------------------------------------------------------------------- */

function byId(id) {
  return document.getElementById(id);
}

function h(tag, options = {}, children = []) {
  const node = document.createElement(tag);
  if (options.className) node.className = options.className;
  if (options.text !== undefined) node.textContent = String(options.text);
  for (const [key, value] of Object.entries(options.attrs || {})) {
    if (value === true) node.setAttribute(key, '');
    else if (value !== false && value !== null && value !== undefined) {
      node.setAttribute(key, String(value));
    }
  }
  const list = Array.isArray(children) ? children : [children];
  for (const child of list) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

function chip(text, className = 'chip') {
  return h('span', { className, text });
}

function kindChip(kind) {
  return h('span', {
    className: 'kind-chip kind-' + kind,
    text: KIND_LABELS[kind] || kind,
  });
}

function statusBadge(status) {
  const label = STATUS_LABELS[status] || status;
  return h('span', { className: 'badge badge-' + status, text: label });
}

function formatValue(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  if (Number.isInteger(value)) return String(value);
  return value.toFixed(4).replace(/0+$/, '').replace(/\.$/, '');
}

function formatPercent(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  return (value * 100).toFixed(1) + '%';
}

function formatParams(value) {
  if (!Number.isFinite(value)) return '—';
  if (value >= 1e9) return (value / 1e9).toFixed(1) + 'B';
  if (value >= 1e6) return (value / 1e6).toFixed(1) + 'M';
  if (value >= 1e3) return (value / 1e3).toFixed(1) + 'K';
  return String(value);
}

function shortHash(hash, length = 12) {
  if (typeof hash !== 'string' || !hash) return '—';
  return hash.slice(0, length) + '…';
}

function titleCase(value) {
  return String(value || '')
    .replace(/[_-]+/g, ' ')
    .replace(/^\w/, (letter) => letter.toUpperCase());
}

/* --------------------------------------------------------------------------
 * Clipboard
 * ----------------------------------------------------------------------- */

function announceCopy(message) {
  const status = byId('copy-status');
  if (!status) return;
  status.textContent = message;
  window.setTimeout(() => {
    status.textContent = '';
  }, 2200);
}

async function copyText(value) {
  if (!value) return;
  if (navigator.clipboard && window.isSecureContext) {
    await navigator.clipboard.writeText(value);
    return;
  }
  const area = document.createElement('textarea');
  area.value = value;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.opacity = '0';
  document.body.append(area);
  area.select();
  const copied = document.execCommand('copy');
  area.remove();
  if (!copied) throw new Error('Copy is not available in this browser.');
}

function flashCopied(element) {
  if (!element) return;
  element.classList.add('is-copied');
  let restore = null;
  if (element.classList.contains('hash-copy')) {
    restore = element.textContent;
    element.textContent = 'Copied';
  }
  window.setTimeout(() => {
    element.classList.remove('is-copied');
    if (restore !== null) element.textContent = restore;
  }, 1600);
}

/* --------------------------------------------------------------------------
 * Fetch + boot
 * ----------------------------------------------------------------------- */

async function loadSheet() {
  let loadingTimer = window.setTimeout(() => setLoading(true), 250);
  hideError();
  try {
    const response = await fetch('/api/sheet', {
      cache: 'no-store',
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) {
      throw new Error('The atlas returned HTTP ' + response.status + '.');
    }
    const sheet = await response.json();
    if (!sheet || !Array.isArray(sheet.observations) || !Array.isArray(sheet.regions)) {
      throw new Error('The atlas returned an unexpected payload.');
    }
    state.sheet = sheet;
    render(sheet);
    hideError();
  } catch (error) {
    showError(error);
  } finally {
    window.clearTimeout(loadingTimer);
    setLoading(false);
  }
}

function setLoading(active) {
  const loading = byId('loading');
  if (loading) {
    loading.hidden = !active;
    loading.setAttribute('aria-busy', active ? 'true' : 'false');
  }
  const main = byId('main');
  if (main) main.setAttribute('aria-busy', active ? 'true' : 'false');
  const retry = byId('retry-button');
  if (retry) retry.disabled = active;
}

function showError(error) {
  const banner = byId('error-banner');
  const message = byId('error-message');
  if (message) {
    message.textContent =
      (error && error.message) ||
      'The demo atlas did not respond. Check that the local server is running, then retry.';
  }
  if (banner) {
    banner.hidden = false;
    if (typeof banner.focus === 'function') banner.focus({ preventScroll: true });
  }
}

function hideError() {
  const banner = byId('error-banner');
  if (banner) banner.hidden = true;
}

/* Sections whose content depends on live probes.  For an unprobed real model
 * they hold demo placeholders; say so next to each one. */
const PROBE_DEPENDENT_SECTIONS = [
  ['envelope', 'The envelope and reliability field show the built-in demo grid (TinyGPT-6L), not measurements of this model.'],
  ['trace-panel', 'No live probe was run, so this trace is a structural placeholder: nothing in it was measured.'],
  ['observations', 'Performance and detrimental observations are demo placeholders, not measurements of this model.'],
  ['mechanisms', 'Behavioural hypotheses are untested for this model; only the static weight and template findings are real.'],
];

function renderProbeNotices(sheet) {
  document.querySelectorAll('.probe-placeholder-note').forEach((node) => node.remove());
  const model = (sheet && sheet.model) || {};
  if (model.probe_status !== 'unprobed') return;
  for (const [sectionId, text] of PROBE_DEPENDENT_SECTIONS) {
    const section = byId(sectionId);
    if (!section) continue;
    const note = h('p', {
      className: 'probe-placeholder-note',
      attrs: { role: 'note', 'data-section': sectionId },
    }, [
      h('strong', { text: 'Not probed — ' }),
      document.createTextNode((model.name || 'This model') + ': ' + text),
    ]);
    section.prepend(note);
  }
  const rail = byId('atlas-summary');
  if (rail) {
    rail.before(
      h('p', {
        className: 'probe-placeholder-note probe-placeholder-note-rail',
        attrs: { role: 'note' },
        text: 'Placeholder figures: model not probed.',
      })
    );
  }
}

function render(sheet) {
  state.conditions = new Map(sheet.conditions.map((item) => [item.id, item]));
  initInspector(sheet);
  renderTopbar(sheet);
  renderArchitecture(sheet);
  renderIdentity(sheet);
  renderHashes(sheet);
  renderAtlasSummary(sheet);
  renderSupportLegend(sheet);
  renderSliceMeta(sheet);
  renderEnvelopeSummary(sheet);
  renderGraph(sheet);
  renderEnvelope(sheet);
  renderField3D(sheet);
  renderDomains3D(sheet);
  renderMaps4D(sheet);
  renderLayersPanel(sheet);
  renderIntegrityPanel(sheet);
  renderTracePanel(sheet);
  renderCompetencyPanel(sheet);
  initPoles('pole-map-content');
  initRemote('remote-panel-content', { onOpenAtlas: selectRemoteAtlas });
  wireEnvelopeViewToggle();
  renderFilters(sheet);
  applyObservationFilters();
  renderHypotheses(sheet);
  renderFooter(sheet);
  renderProbeNotices(sheet);
  ensureSectionTestButtons();
  renderAccessNotices(sheet);
  const exportLink = byId('export-link');
  if (exportLink) exportLink.setAttribute('href', '/api/export');
  initDemo(sheet);
}

function wireEnvelopeViewToggle() {
  const wrap3d = byId('envelope-3d-wrap');
  const wrapDomains = byId('envelope-domains-wrap');
  const wrapMaps4 = byId('envelope-maps4-wrap');
  const wrap2d = byId('envelope-2d-wrap');
  const buttons = document.querySelectorAll('[data-envelope-view]');
  if (!wrap3d || !wrap2d || !buttons.length) return;
  if (wrap3d.dataset.wired) return;
  wrap3d.dataset.wired = 'true';

  for (const button of buttons) {
    button.addEventListener('click', () => {
      const mode = button.dataset.envelopeView;
      wrap3d.hidden = mode !== '3d';
      if (wrapDomains) wrapDomains.hidden = mode !== 'domains';
      if (wrapMaps4) wrapMaps4.hidden = mode !== 'maps4';
      wrap2d.hidden = mode !== '2d';
      for (const tab of buttons) {
        const active = tab.dataset.envelopeView === mode;
        tab.classList.toggle('is-active', active);
        tab.setAttribute('aria-pressed', active ? 'true' : 'false');
      }
      if (mode === '3d') drawField3D();
      if (mode === 'domains') drawDomains3D();
      if (mode === 'maps4') requestAnimationFrame(() => drawMaps4D());
    });
  }
}

/* --------------------------------------------------------------------------
 * Chrome: top bar, identity, hashes
 * ----------------------------------------------------------------------- */

function realModelBadge(model) {
  const id = String((model && model.id) || '');
  if (id.startsWith('gguf-')) return 'REAL GGUF';
  if (id.startsWith('lora-')) return 'REAL LORA';
  if (id.startsWith('safetensors-') || id.startsWith('hf-')) return 'REAL SAFETENSORS';
  return null;
}

function renderTopbar(sheet) {
  const model = sheet.model || {};
  const name = byId('top-model-name');
  if (name) name.textContent = model.name || 'Model';
  if (model.name) document.title = 'Model Sheet — ' + model.name;
  const pill = document.querySelector('.demo-pill');
  const badge = realModelBadge(model);
  const isReal = Boolean(badge);
  const unprobed = isReal && model.probe_status === 'unprobed';
  if (pill) {
    pill.textContent = (badge || 'DEMO DATA') + (unprobed ? ' · NOT PROBED' : '');
    pill.classList.toggle('is-real', isReal && !unprobed);
    pill.classList.toggle('is-unprobed', unprobed);
    pill.title = unprobed
      ? 'Static analysis only: no live probes were run, so envelope, observations, trace and behavioural hypotheses are placeholders.'
      : '';
  }
  const overviewNote = document.querySelector('#overview .panel-note');
  if (overviewNote) {
    overviewNote.textContent = isReal
      ? 'Frozen real model artifact, conversion provenance, and cryptographic hashes.'
      : 'Frozen demo model, conversion provenance, and hashes.';
  }
  const footerNote = document.querySelector('.footer-note');
  if (footerNote) {
    footerNote.textContent = isReal
      ? 'real local model atlas · no external requests'
      : 'demo data only · no external requests';
  }

  const weightChip = byId('weight-hash-chip');
  if (weightChip) {
    weightChip.dataset.copy = model.weights_hash || '';
    weightChip.dataset.copyLabel = 'Weights hash';
    weightChip.title = model.weights_hash
      ? 'Copy weights hash · ' + model.weights_hash
      : 'Weights hash unavailable';
    const code = weightChip.querySelector('code');
    if (code) code.textContent = shortHash(model.weights_hash, 10);
  }

  const sliceChip = byId('slice-hash-chip');
  if (sliceChip) {
    const sliceHash = (sheet.slice && sheet.slice.hash) || '';
    sliceChip.dataset.copy = sliceHash;
    sliceChip.dataset.copyLabel = 'Slice hash';
    sliceChip.title = sliceHash ? 'Copy slice hash · ' + sliceHash : 'Slice hash unavailable';
    const code = sliceChip.querySelector('code');
    if (code) code.textContent = shortHash(sliceHash, 10);
  }
}

function renderIdentity(sheet) {
  const container = byId('model-identity');
  if (!container) return;
  container.replaceChildren();

  const model = sheet.model || {};
  const conversion = sheet.conversion || {};
  const atlas = sheet.atlas || {};

  const cells = [
    ['Model', model.name || '—', false],
    ['Architecture', model.architecture || '—', false],
    [
      'Parameters',
      formatParams(model.params) + ' · ' + Number(model.params || 0).toLocaleString('en-US'),
      true,
    ],
    ['Layers / heads', (model.layers || '—') + ' layers · ' + (model.heads || '—') + ' heads', true],
    ['d_model', String(model.d_model || '—'), true],
    ['License', model.license || '—', false],
    ['Runtime', model.runtime || '—', false],
    ['Frozen at', model.frozen_at || '—', true],
    ['Conversion', (conversion.schema || '—') + ' v' + (conversion.version || '—'), true],
  ];

  for (const [label, value, mono] of cells) {
    container.append(
      h('div', { className: 'identity-cell' }, [
        h('span', { className: 'identity-label', text: label }),
        h('span', {
          className: 'identity-value' + (mono ? ' mono' : ''),
          text: value,
        }),
      ])
    );
  }

  const omitted = Array.isArray(conversion.omitted) ? conversion.omitted : [];
  container.append(
    h('div', { className: 'identity-cell' }, [
      h('span', { className: 'identity-label', text: 'Omitted structure' }),
      h(
        'ul',
        { className: 'omitted-list' },
        omitted.map((item) => h('li', { text: item }))
      ),
    ])
  );

  const partitions = atlas.partitions || {};
  container.append(
    h('div', { className: 'identity-cell' }, [
      h('span', { className: 'identity-label', text: 'Atlas partitions' }),
      h(
        'div',
        { className: 'partition-row' },
        Object.entries(partitions).map(([key, count]) =>
          h('span', { className: 'partition-badge' }, [
            h('strong', { text: String(count) }),
            h('span', { text: key }),
          ])
        )
      ),
    ])
  );
}

function renderHashes(sheet) {
  const container = byId('model-hashes');
  if (!container) return;
  container.replaceChildren();

  const model = sheet.model || {};
  const entries = [
    ['Weights', model.weights_hash, 'Weights hash'],
    ['Config', model.config_hash, 'Config hash'],
    ['Tokenizer', model.tokenizer_hash, 'Tokenizer hash'],
    ['Conversion', (sheet.conversion || {}).hash, 'Conversion hash'],
    ['Slice', (sheet.slice || {}).hash, 'Slice hash'],
    ['Sheet', sheet.hash, 'Sheet hash'],
  ];

  for (const [label, value, copyLabel] of entries) {
    if (!value) continue;
    const valueButton = h('button', {
      className: 'hash-value',
      text: value,
      attrs: {
        type: 'button',
        title: 'Copy ' + copyLabel.toLowerCase() + ' · ' + value,
        'data-copy': value,
        'data-copy-label': copyLabel,
        'aria-label': 'Copy ' + copyLabel.toLowerCase(),
      },
    });
    const copyButton = h('button', {
      className: 'hash-copy',
      text: 'Copy',
      attrs: {
        type: 'button',
        'data-copy': value,
        'data-copy-label': copyLabel,
        'aria-label': 'Copy ' + copyLabel.toLowerCase(),
      },
    });
    container.append(
      h('div', { className: 'hash-row' }, [
        h('span', { className: 'hash-label', text: label }),
        valueButton,
        copyButton,
      ])
    );
  }
}

/* --------------------------------------------------------------------------
 * Rail: support legend + atlas summary
 * ----------------------------------------------------------------------- */

function renderSupportLegend(sheet) {
  const container = byId('support-legend');
  if (!container) return;
  container.replaceChildren();
  const counts = (sheet.summary || {}).support_counts || {};
  for (const entry of sheet.support_classes || []) {
    container.append(
      h('div', { className: 'legend-item support-' + entry.key }, [
        h('span', {
          className: 'support-swatch legend-swatch',
          attrs: { 'aria-hidden': 'true' },
        }),
        h('div', {}, [
          h('div', { className: 'legend-label' }, [
            h('span', { text: entry.label }),
            h('span', { className: 'legend-count', text: String(counts[entry.key] ?? 0) }),
          ]),
          h('p', { className: 'legend-desc', text: entry.description }),
        ]),
      ])
    );
  }
}

function renderAtlasSummary(sheet) {
  const container = byId('atlas-summary');
  if (!container) return;
  container.replaceChildren();

  const summary = sheet.summary || {};
  const counts = summary.support_counts || {};
  const rows = [
    ['Regions', String(summary.region_count ?? 0)],
    ['Observed', String(counts.observed ?? 0)],
    ['Interpolated', String(counts.interpolated ?? 0)],
    ['Extrapolated', String(counts.extrapolated ?? 0)],
    ['Unknown', String(counts.unknown ?? 0), true],
    ['Observed conditions', String(summary.observed_conditions ?? 0)],
    ['Detrimental regions', String(summary.detrimental_regions ?? 0)],
    ['Mean interval width', formatValue(summary.mean_interval_width)],
    ['ECE', formatValue(summary.ece)],
    ['Evidence records', String(summary.evidence_count ?? 0)],
  ];

  for (const [label, value, warn] of rows) {
    container.append(
      h('div', { className: 'stat-row' }, [
        h('span', { className: 'stat-label', text: label }),
        h('span', { className: 'stat-value' + (warn ? ' warn' : ''), text: value }),
      ])
    );
  }

  const stamp = byId('build-stamp');
  if (stamp) {
    stamp.replaceChildren();
    stamp.append(
      h('span', { text: 'build ' + (sheet.generated_at || '—') }),
      h('br'),
      h('span', { text: 'sheet ' + shortHash(sheet.hash, 16) }),
      h('br'),
      h('span', { text: 'atlas ' + ((sheet.atlas || {}).id || '—') })
    );
  }
}

/* --------------------------------------------------------------------------
 * Slice / envelope metadata strips
 * ----------------------------------------------------------------------- */

function renderSliceMeta(sheet) {
  const container = byId('slice-meta');
  if (!container) return;
  const slice = sheet.slice || {};
  container.replaceChildren(
    chip(String(slice.node_count ?? 0) + ' nodes'),
    chip(String(slice.edge_count ?? 0) + ' edges'),
    chip(String((slice.node_kinds || []).length) + ' node kinds'),
    chip(String((slice.edge_kinds || []).length) + ' edge kinds'),
    chip(slice.hash ? 'slice ' + shortHash(slice.hash, 12) : 'slice —')
  );
}

function summaryTile(label, value, tone) {
  const tile = h('div', { className: 'summary-tile summary-' + tone }, [
    h('span', { className: 'summary-label', text: label }),
    h('span', { className: 'summary-value', text: String(value) }),
  ]);
  if (tone === 'warn') {
    tile.append(
      h('span', { className: 'summary-flag', attrs: { 'aria-hidden': 'true' }, text: '⚠' })
    );
  }
  return tile;
}

function renderEnvelopeSummary(sheet) {
  const container = byId('envelope-summary');
  const summary = sheet.summary || {};
  const counts = summary.support_counts || {};

  if (container) {
    const tiles = [
      summaryTile('Regions', summary.region_count ?? 0, 'neutral'),
      summaryTile('Observed', counts.observed ?? 0, 'ok'),
      summaryTile('Interpolated', counts.interpolated ?? 0, 'info'),
      summaryTile('Extrapolated', counts.extrapolated ?? 0, 'warn'),
      summaryTile('Unknown', counts.unknown ?? 0, 'warn'),
      summaryTile('Mean width', formatValue(summary.mean_interval_width), 'neutral'),
      summaryTile('ECE', formatValue(summary.ece), 'neutral'),
      summaryTile('Detrimental', summary.detrimental_regions ?? 0, 'warn'),
    ];
    const absCal = sheet.field_3d && sheet.field_3d.abstention_calibration;
    if (absCal && (absCal.unanswerable_total > 0 || absCal.answerable_total > 0)) {
      if (absCal.true_abstention_rate !== null && absCal.true_abstention_rate !== undefined) {
        tiles.push(
          summaryTile(
            'True Abstention',
            Math.round(absCal.true_abstention_rate * 100) +
              '% (' +
              absCal.true_abstentions +
              '/' +
              absCal.unanswerable_total +
              ')',
            absCal.true_abstention_rate >= 0.7 ? 'ok' : 'warn'
          )
        );
      }
      if (absCal.hallucination_rate !== null && absCal.hallucination_rate !== undefined) {
        tiles.push(
          summaryTile(
            'Hallucination',
            Math.round(absCal.hallucination_rate * 100) + '%',
            absCal.hallucination_rate <= 0.2 ? 'ok' : 'warn'
          )
        );
      }
      if (absCal.false_refusal_rate !== null && absCal.false_refusal_rate !== undefined) {
        tiles.push(
          summaryTile(
            'False Refusal',
            Math.round(absCal.false_refusal_rate * 100) +
              '% (' +
              absCal.false_refusals +
              '/' +
              absCal.answerable_total +
              ')',
            absCal.false_refusal_rate <= 0.05 ? 'ok' : 'warn'
          )
        );
      }
    }
    container.replaceChildren(...tiles);
  }

  const warning = byId('envelope-warning');
  if (!warning) return;
  const extrapolated = counts.extrapolated ?? 0;
  const unknown = counts.unknown ?? 0;
  if (!extrapolated && !unknown) {
    warning.hidden = true;
    return;
  }
  warning.hidden = false;
  warning.title = summary.unknown_warning || '';
  warning.replaceChildren(
    h('span', { className: 'warning-glyph', attrs: { 'aria-hidden': 'true' }, text: '⚠' }),
    h('strong', {
      text: extrapolated + ' extrapolated and ' + unknown + ' unknown regions',
    }),
    h('span', {
      text:
        ' — outside measured support; the sheet abstains rather than guessing.',
    })
  );
}

/* --------------------------------------------------------------------------
 * Observations: filters, rows, empty state
 * ----------------------------------------------------------------------- */

function renderFilters(sheet) {
  const container = byId('kind-filters');
  if (!container) return;
  container.replaceChildren();

  const kinds = ['all', ...KIND_ORDER.filter((kind) =>
    sheet.observations.some((observation) => observation.kind === kind)
  )];

  for (const kind of kinds) {
    const button = h('button', {
      className: 'chip filter-chip',
      text: kind === 'all' ? 'All' : KIND_LABELS[kind] || titleCase(kind),
      attrs: {
        type: 'button',
        'data-kind': kind,
        'aria-pressed': state.kind === kind ? 'true' : 'false',
      },
    });
    button.addEventListener('click', () => {
      state.kind = kind;
      for (const chipButton of container.querySelectorAll('[data-kind]')) {
        chipButton.setAttribute(
          'aria-pressed',
          chipButton.dataset.kind === kind ? 'true' : 'false'
        );
      }
      applyObservationFilters();
    });
    container.append(button);
  }

  const search = byId('observation-filter');
  if (search && !search.dataset.wired) {
    search.dataset.wired = 'true';
    search.addEventListener('input', () => {
      state.query = search.value.trim().toLowerCase();
      applyObservationFilters();
    });
  }
}

function matchesFilters(observation) {
  if (state.kind !== 'all' && observation.kind !== state.kind) return false;
  if (!state.query) return true;
  const condition = state.conditions.get(observation.condition_id) || {};
  const haystack = [
    observation.id,
    observation.kind,
    observation.metric,
    observation.unit,
    observation.summary,
    observation.run_id,
    observation.condition_id,
    observation.value,
    condition.task_family,
    condition.partition,
    condition.distribution,
    ...(observation.evidence_ids || []),
  ]
    .join(' ')
    .toLowerCase();
  return haystack.includes(state.query);
}

function applyObservationFilters() {
  if (!state.sheet) return;
  const tbody = byId('observations-tbody');
  const empty = byId('observations-empty');
  const count = byId('observations-count');
  if (!tbody) return;

  const all = state.sheet.observations;
  const visible = all.filter(matchesFilters);
  tbody.replaceChildren(...visible.map(observationRow));

  if (empty) empty.hidden = visible.length > 0;
  if (count) {
    count.textContent =
      visible.length + ' of ' + all.length + ' observations shown';
  }
}

function evidenceChips(ids) {
  const row = h('span', { className: 'chip-stack' });
  for (const id of ids || []) {
    const button = h('button', {
      className: 'chip chip-evidence',
      text: id,
      attrs: {
        type: 'button',
        'data-evidence-id': id,
        'aria-label': 'Open evidence ' + id,
      },
    });
    button.addEventListener('click', (event) => {
      event.stopPropagation();
      openInspector('evidence', id);
    });
    row.append(button);
  }
  return row;
}

function observationChips(ids) {
  const row = h('span', { className: 'chip-stack' });
  for (const id of ids || []) {
    const button = h('button', {
      className: 'chip chip-observation',
      text: id,
      attrs: {
        type: 'button',
        'data-observation-id': id,
        'aria-label': 'Open observation ' + id,
      },
    });
    button.addEventListener('click', (event) => {
      event.stopPropagation();
      openInspector('observation', id);
    });
    row.append(button);
  }
  return row;
}

function selectObservationRow(row) {
  const tbody = byId('observations-tbody');
  if (tbody) {
    for (const selected of tbody.querySelectorAll('tr.is-selected')) {
      selected.classList.remove('is-selected');
    }
  }
  row.classList.add('is-selected');
}

function observationRow(observation) {
  const condition = state.conditions.get(observation.condition_id) || {};
  const [low, high] = observation.range || [null, null];
  const row = h(
    'tr',
    {
      attrs: {
        tabindex: '0',
        'data-observation-id': observation.id,
        'aria-label':
          'Open observation ' +
          observation.id +
          ' (' +
          observation.kind +
          ', ' +
          observation.metric +
          ')',
      },
    },
    [
      h('td', { className: 'cell-id', attrs: { 'data-label': 'ID' } }, [
        h('code', { text: observation.id }),
      ]),
      h('td', { attrs: { 'data-label': 'Kind' } }, [kindChip(observation.kind)]),
      h('td', { className: 'cell-condition', attrs: { 'data-label': 'Condition' } }, [
        h('code', { text: observation.condition_id }),
        h('span', {
          className: 'muted',
          text:
            ' ' +
            (condition.context_length ?? '—') +
            ' tok · d' +
            (condition.difficulty ?? '—'),
        }),
      ]),
      h('td', { className: 'cell-metric', attrs: { 'data-label': 'Metric' } }, [
        h('code', { text: observation.metric }),
      ]),
      h('td', { className: 'cell-number', attrs: { 'data-label': 'Value' } }, [
        h('span', { className: 'value', text: formatValue(observation.value) }),
        h('span', {
          className: 'range',
          text: ' [' + formatValue(low) + ', ' + formatValue(high) + ']',
        }),
        h('span', { className: 'unit', text: ' ' + (observation.unit || '') }),
      ]),
      h('td', { className: 'cell-number', attrs: { 'data-label': 'n' } }, [
        h('span', { text: String(observation.n ?? '—') }),
      ]),
      h('td', { className: 'cell-evidence', attrs: { 'data-label': 'Evidence' } }, [
        evidenceChips(observation.evidence_ids),
      ]),
    ]
  );

  row.addEventListener('click', () => {
    selectObservationRow(row);
    openInspector('observation', observation.id);
  });
  row.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      selectObservationRow(row);
      openInspector('observation', observation.id);
    }
  });
  return row;
}

/* --------------------------------------------------------------------------
 * Hypotheses
 * ----------------------------------------------------------------------- */

function renderHypotheses(sheet) {
  const container = byId('hypotheses-list');
  if (!container) return;
  container.replaceChildren(...(sheet.hypotheses || []).map(hypothesisCard));
}

function hypothesisCard(hypothesis) {
  const card = h('article', {
    className: 'hypothesis-card',
    attrs: {
      tabindex: '0',
      'data-hypothesis-id': hypothesis.id,
      'aria-label':
        'Open hypothesis ' + hypothesis.id + ' for neuron ' + hypothesis.neuron,
    },
  });

  const head = h('header', { className: 'hypothesis-head' }, [
    h('span', { className: 'hypothesis-neuron', text: hypothesis.neuron }),
    h('span', { className: 'hypothesis-id', text: hypothesis.id }),
    statusBadge(hypothesis.status),
  ]);

  const confidence = h('p', {
    className: 'hypothesis-id',
    text:
      'confidence ' +
      formatValue(hypothesis.confidence) +
      ' · version ' +
      (hypothesis.version ?? '—'),
  });

  card.append(head, confidence);
  card.append(h('p', { className: 'hypothesis-claim', text: hypothesis.claim }));

  if (Array.isArray(hypothesis.alternatives) && hypothesis.alternatives.length) {
    card.append(
      h('div', {}, [
        h('h4', { className: 'hypothesis-subhead', text: 'Alternatives' }),
        h(
          'ul',
          { className: 'hypothesis-alternatives' },
          hypothesis.alternatives.map((item) => h('li', { text: item }))
        ),
      ])
    );
  }

  card.append(
    h('div', {}, [
      h('h4', { className: 'hypothesis-subhead', text: 'Tests' }),
      h(
        'ul',
        { className: 'test-list' },
        (hypothesis.tests || []).map((test) =>
          h('li', { className: 'test-row' }, [
            statusBadge(test.result),
            h('div', { className: 'test-body' }, [
              h('span', { className: 'test-description', text: test.description }),
              h('span', { className: 'test-metric', text: test.metric }),
              h('span', { className: 'test-evidence' }, [evidenceChips(test.evidence_ids)]),
            ]),
          ])
        )
      ),
    ])
  );

  const intervention = hypothesis.intervention || {};
  if (intervention.type || intervention.result) {
    card.append(
      h('div', {}, [
        h('h4', { className: 'hypothesis-subhead', text: 'Intervention' }),
        h('p', { className: 'test-description', text: intervention.type || '—' }),
        h('p', { className: 'test-metric', text: intervention.result || '' }),
      ])
    );
  }

  if (Array.isArray(hypothesis.contradictions) && hypothesis.contradictions.length) {
    card.append(
      h('div', {}, [
        h('h4', { className: 'hypothesis-subhead', text: 'Contradictions' }),
        h(
          'ul',
          { className: 'contradiction-list' },
          hypothesis.contradictions.map((item) => h('li', { text: item }))
        ),
      ])
    );
  }

  const foot = h('footer', { className: 'hypothesis-foot' });
  if ((hypothesis.discovery_observation_ids || []).length) {
    foot.append(observationChips(hypothesis.discovery_observation_ids));
  }
  foot.append(evidenceChips(hypothesis.evidence_ids));
  card.append(foot);

  card.addEventListener('click', (event) => {
    if (event.target.closest('button')) return;
    openInspector('hypothesis', hypothesis.id);
  });
  card.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      openInspector('hypothesis', hypothesis.id);
    }
  });
  return card;
}

/* --------------------------------------------------------------------------
 * Footer + global events
 * ----------------------------------------------------------------------- */

function renderFooter(sheet) {
  const expiry = byId('footer-expiry');
  const build = byId('footer-build');
  const hash = byId('footer-hash');
  const summary = sheet.summary || {};

  if (expiry) expiry.textContent = 'expiry ' + (summary.expiry || '—');
  if (build) build.textContent = 'build ' + (sheet.generated_at || '—');
  if (hash) {
    hash.textContent = 'sheet ' + shortHash(sheet.hash, 16);
    hash.title = 'Copy sheet hash · ' + (sheet.hash || '');
    hash.dataset.copy = sheet.hash || '';
    hash.dataset.copyLabel = 'Sheet hash';
    hash.setAttribute('aria-label', 'Copy sheet hash');
  }
}

document.addEventListener('click', (event) => {
  const button = event.target.closest('[data-copy]');
  if (!button) return;
  const value = button.dataset.copy;
  const label = button.dataset.copyLabel || 'Value';
  copyText(value)
    .then(() => {
      flashCopied(button);
      announceCopy(label + ' copied to clipboard');
    })
    .catch(() => announceCopy('Copy failed; select the hash and copy manually'));
});

/* --------------------------------------------------------------------------
 * Model selector & dump-dir / format import
 * ----------------------------------------------------------------------- */

/**
 * Select a freshly fetched remote atlas through the existing model selector.
 * The selector's change handler performs the regular ``/api/models/select``
 * call, re-renders the sheet and keeps the tab state in sync.
 */
async function selectRemoteAtlas(modelId) {
  const id = String(modelId || '').trim();
  if (!id) throw new Error('The fetch job did not report a model id.');
  const select = byId('model-selector');
  if (!select) throw new Error('Model selector is not available.');

  let option = Array.from(select.options).find((item) => item.value === id);
  if (!option) {
    option = h('option', { text: id, attrs: { value: id } });
    select.append(option);
  }
  select.value = id;

  if (select.dataset.wired === 'true') {
    select.dispatchEvent(new Event('change'));
    return;
  }

  select.disabled = true;
  setImportStatus('Loading and analyzing ' + id + '…');
  try {
    const res = await fetch('/api/models/select', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id }),
    });
    const payload = await res.json();
    if (!res.ok) throw new Error(payload.error || 'Could not switch model.');
    renderModelOptions(payload);
    await loadSheet();
    setImportStatus('Switched to ' + ((payload.model && payload.model.name) || id) + '.');
  } finally {
    select.disabled = false;
  }
}

async function loadModels() {
  const select = byId('model-selector');
  const dirInput = byId('models-dir-input');
  if (!select) return;
  try {
    const response = await fetch('/api/models', {
      cache: 'no-store',
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) return;
    const data = await response.json();
    renderModelOptions(data);
    if (dirInput && data.models_dir) dirInput.value = data.models_dir;
  } catch {
    // Non-fatal: selector falls back to current model name
  }
}

function renderModelOptions(data) {
  const select = byId('model-selector');
  if (!select || !data || !Array.isArray(data.models)) return;
  select.replaceChildren();
  // The built-in demo is not a scanned model, but it is what the server shows
  // at startup; list it so the selector never claims a model that is not loaded.
  const demoOption = h('option', {
    text: 'TinyGPT-6L (demo data)',
    attrs: { value: DEMO_MODEL_ID },
  });
  if (data.active_id === DEMO_MODEL_ID) demoOption.selected = true;
  select.append(demoOption);
  for (const item of data.models) {
    const size = item.size_mb > 0 ? ' · ' + item.size_mb + ' MB' : '';
    const option = h('option', {
      text: item.name + size,
      attrs: { value: item.id },
    });
    if (item.id === data.active_id) option.selected = true;
    select.append(option);
  }
}

function setImportStatus(message, isError = false) {
  const el = byId('model-import-status');
  if (!el) return;
  el.textContent = message;
  el.classList.toggle('is-error', isError);
}

function wireModelControls() {
  const select = byId('model-selector');
  const toggle = byId('model-import-toggle');
  const panel = byId('model-import-panel');
  const closeBtn = byId('model-import-close');
  const dirBtn = byId('models-dir-btn');
  const dirInput = byId('models-dir-input');
  const importBtn = byId('model-import-btn');
  const importInput = byId('model-import-input');

  if (select && !select.dataset.wired) {
    select.dataset.wired = 'true';
    select.addEventListener('change', async () => {
      const id = select.value;
      if (!id) return;
      select.disabled = true;
      setImportStatus('Loading and analyzing ' + id + '…');
      try {
        const res = await fetch('/api/models/select', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id }),
        });
        const payload = await res.json();
        if (!res.ok) throw new Error(payload.error || 'Could not switch model.');
        renderModelOptions(payload);
        await loadSheet();
        setImportStatus('Switched to ' + ((payload.model && payload.model.name) || id) + '.');
      } catch (err) {
        setImportStatus(err.message || 'Model switch failed.', true);
      } finally {
        select.disabled = false;
      }
    });
  }

  function setPanelOpen(open) {
    if (!panel || !toggle) return;
    panel.hidden = !open;
    toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open && dirInput) dirInput.focus();
  }

  if (toggle && !toggle.dataset.wired) {
    toggle.dataset.wired = 'true';
    toggle.addEventListener('click', () => setPanelOpen(panel ? panel.hidden : false));
  }
  if (closeBtn && !closeBtn.dataset.wired) {
    closeBtn.dataset.wired = 'true';
    closeBtn.addEventListener('click', () => setPanelOpen(false));
  }
  if (panel && !panel.dataset.escWired) {
    panel.dataset.escWired = 'true';
    document.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || panel.hidden) return;
      // Let an open inspector drawer handle Escape first.
      const drawer = byId('evidence-drawer');
      if (drawer && !drawer.hidden && drawer.classList.contains('is-open')) return;
      setPanelOpen(false);
      if (toggle) toggle.focus();
    });
  }

  if (dirBtn && !dirBtn.dataset.wired) {
    dirBtn.dataset.wired = 'true';
    dirBtn.addEventListener('click', async () => {
      const modelsDir = (dirInput && dirInput.value.trim()) || '';
      dirBtn.disabled = true;
      setImportStatus('Scanning directory…');
      try {
        const res = await fetch('/api/models/rescan', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ models_dir: modelsDir }),
        });
        const payload = await res.json();
        if (!res.ok) throw new Error(payload.error || 'Directory scan failed.');
        renderModelOptions(payload);
        setImportStatus(
          'Found ' + (payload.models || []).length + ' model(s) in ' + payload.models_dir + '.'
        );
      } catch (err) {
        setImportStatus(err.message || 'Directory scan failed.', true);
      } finally {
        dirBtn.disabled = false;
      }
    });
  }

  if (importBtn && !importBtn.dataset.wired) {
    importBtn.dataset.wired = 'true';
    importBtn.addEventListener('click', async () => {
      const targetPath = (importInput && importInput.value.trim()) || '';
      if (!targetPath) {
        setImportStatus('Enter a path to a .gguf, .safetensors, LoRA dir, or HF model dir.', true);
        return;
      }
      importBtn.disabled = true;
      setImportStatus('Importing and analyzing ' + targetPath + '…');
      try {
        const res = await fetch('/api/models/import', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ path: targetPath }),
        });
        const payload = await res.json();
        if (!res.ok) throw new Error(payload.error || 'Import failed.');
        renderModelOptions(payload);
        await loadSheet();
        setImportStatus(
          'Imported and loaded ' + ((payload.imported && payload.imported.name) || targetPath) + '.'
        );
        if (importInput) importInput.value = '';
      } catch (err) {
        setImportStatus(err.message || 'Import failed.', true);
      } finally {
        importBtn.disabled = false;
      }
    });
  }
}

function wireSectionTabs() {
  const panels = Array.from(document.querySelectorAll('[data-tab-panel]'));
  const tabButtons = Array.from(document.querySelectorAll('.section-tab[data-tab-target]'));
  const railLinks = Array.from(document.querySelectorAll('.rail-link[data-tab-target]'));
  if (!panels.length) return;

  const validIds = new Set(panels.map((p) => p.dataset.tabPanel));
  let activeId = 'architecture';

  function selectTab(targetId, updateHash = true) {
    const id = validIds.has(targetId) ? targetId : 'architecture';
    activeId = id;
    for (const panel of panels) {
      const isMatch = panel.dataset.tabPanel === id;
      panel.hidden = !isMatch;
      panel.classList.toggle('is-active-panel', isMatch);
    }
    for (const btn of tabButtons) {
      const isMatch = btn.dataset.tabTarget === id;
      btn.classList.toggle('is-active', isMatch);
      btn.setAttribute('aria-selected', isMatch ? 'true' : 'false');
    }
    for (const link of railLinks) {
      const isMatch = link.dataset.tabTarget === id;
      link.classList.toggle('is-active', isMatch);
      if (isMatch) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
    if (updateHash && window.history && window.history.replaceState) {
      window.history.replaceState(null, '', '#' + id);
    }
    if (id === 'envelope') {
      requestAnimationFrame(() => {
        drawField3D();
        drawDomains3D();
      });
    }
  }

  for (const btn of tabButtons) {
    btn.addEventListener('click', () => selectTab(btn.dataset.tabTarget, true));
    btn.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      e.preventDefault();
      const idx = tabButtons.indexOf(btn);
      const nextIdx = (idx + (e.key === 'ArrowRight' ? 1 : -1) + tabButtons.length) % tabButtons.length;
      const next = tabButtons[nextIdx];
      selectTab(next.dataset.tabTarget, true);
      next.focus();
    });
  }

  for (const link of railLinks) {
    link.addEventListener('click', (e) => {
      e.preventDefault();
      selectTab(link.dataset.tabTarget, true);
    });
  }

  window.addEventListener('hashchange', () => {
    const h = window.location.hash.replace(/^#/, '');
    if (validIds.has(h) && h !== activeId) selectTab(h, false);
  });

  window.__modelSheetSelectTab = (id) => selectTab(id, true);

  const initialHash = window.location.hash.replace(/^#/, '');
  selectTab(validIds.has(initialHash) ? initialHash : 'architecture', false);
}

const retry = byId('retry-button');
if (retry) retry.addEventListener('click', loadSheet);

/* --------------------------------------------------------------------------
 * Per-section & full-model test runner controls
 * ----------------------------------------------------------------------- */

const SECTION_TEST_BUTTONS = {
  architecture: [['architecture', '▶ Test Architecture']],
  overview: [['all', '▶ Run All Tests']],
  slice: [['slice', '▶ Test Slice & Weights']],
  envelope: [
    ['envelope', '▶ Run Reliability Probes'],
    ['domains', '▶ Run 12-Domain Probes'],
  ],
  'layers-panel': [['layers', '▶ Rescan Layer SVD']],
  'integrity-panel': [['integrity', '▶ Run Integrity Audit']],
  'trace-panel': [['trace', '▶ Run Trace Probes']],
  observations: [['observations', '▶ Run Observation Probes']],
  mechanisms: [['mechanisms', '▶ Run Hypothesis Tests']],
};

function ensureSectionTestButtons() {
  for (const [panelId, specs] of Object.entries(SECTION_TEST_BUTTONS)) {
    const panel = byId(panelId);
    if (!panel) continue;
    panel.querySelectorAll('.section-test-bar').forEach((n) => n.remove());
    const bar = h('div', { className: 'section-test-bar' });
    for (const [sec, label] of specs) {
      bar.append(
        h('button', {
          className: 'btn btn-section-test',
          text: label,
          attrs: {
            type: 'button',
            'data-run-section': sec,
            title: 'Run targeted ' + sec + ' tests for the currently selected model',
          },
        })
      );
    }
    const head = panel.querySelector('.panel-head');
    if (head) head.after(bar);
    else panel.prepend(bar);
  }
}

let testPollTimer = null;

function setTestRunnerBar(status, message) {
  const bar = byId('test-runner-bar');
  const msg = byId('test-runner-msg');
  if (!bar || !msg) return;
  bar.hidden = !message;
  bar.classList.toggle('is-running', status === 'running');
  bar.classList.toggle('is-error', status === 'error');
  bar.classList.toggle('is-done', status === 'done');
  msg.textContent = message || '';
  const disabled = status === 'running';
  document.querySelectorAll('[data-run-section]').forEach((btn) => {
    btn.disabled = disabled;
  });
}

let testPollFailures = 0;
const TEST_POLL_MAX_FAILURES = 20;

function scheduleTestPoll(delay) {
  if (testPollTimer) window.clearTimeout(testPollTimer);
  testPollTimer = window.setTimeout(() => pollTestStatus(), delay);
}

/* Poll the background test job.  A failed request is retried with backoff
 * instead of abandoning the poll, which used to leave the bar stuck on
 * "running" with every run button disabled.  With ``resumeOnly`` (page load)
 * only an in-flight job is picked up; finished jobs are not replayed. */
async function pollTestStatus({ resumeOnly = false } = {}) {
  testPollTimer = null;
  let job;
  try {
    const res = await fetch('/api/tests/status', { cache: 'no-store' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    job = await res.json();
    testPollFailures = 0;
  } catch {
    if (resumeOnly) return;
    testPollFailures += 1;
    if (testPollFailures >= TEST_POLL_MAX_FAILURES) {
      setTestRunnerBar('error', '⚠ Lost contact with the server while tests were running. Reload to check the result.');
      return;
    }
    scheduleTestPoll(Math.min(10000, 1500 * testPollFailures));
    return;
  }
  if (job.status === 'running') {
    const elapsed = typeof job.elapsed_s === 'number' ? ' (' + job.elapsed_s.toFixed(1) + 's)' : '';
    setTestRunnerBar('running', '⏳ ' + (job.message || 'Running tests…') + elapsed);
    scheduleTestPoll(1500);
    return;
  }
  if (resumeOnly) return;
  if (job.status === 'done') {
    setTestRunnerBar('done', '✓ ' + (job.message || 'Tests complete.'));
    await loadSheet();
    await loadModels();
    return;
  }
  if (job.status === 'error') {
    setTestRunnerBar('error', '⚠ ' + (job.message || 'Test run failed.'));
    return;
  }
  setTestRunnerBar('idle', '');
}

function wireTestRunner() {
  document.addEventListener('click', async (event) => {
    const btn = event.target.closest('[data-run-section]');
    if (!btn || btn.disabled) return;
    const section = btn.dataset.runSection || 'all';
    const select = byId('model-selector');
    const modelId = select && select.value ? select.value : undefined;
    if (testPollTimer) {
      window.clearTimeout(testPollTimer);
      testPollTimer = null;
    }
    setTestRunnerBar('running', '⏳ Starting ' + section + ' tests…');
    try {
      const res = await fetch('/api/tests/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ section, model_id: modelId }),
      });
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.error || 'Could not start test run.');
      const job = payload.job || {};
      const prefix = job.already_running
        ? '⏳ Another test run is still in progress: '
        : '⏳ ';
      setTestRunnerBar('running', prefix + (job.message || 'Running tests…'));
      testPollFailures = 0;
      scheduleTestPoll(1200);
    } catch (err) {
      setTestRunnerBar('error', '⚠ ' + (err.message || 'Could not start test run.'));
    }
  });

  const dismiss = byId('test-runner-dismiss');
  if (dismiss) {
    dismiss.addEventListener('click', () => {
      const bar = byId('test-runner-bar');
      if (bar) bar.hidden = true;
    });
  }
}

wireSectionTabs();
wireTestRunner();
wireModelControls();
loadModels();
loadSheet();
pollTestStatus({ resumeOnly: true });
