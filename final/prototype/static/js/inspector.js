/**
 * Model Sheet — evidence / provenance inspector drawer.
 *
 * Renders any observation, hypothesis, region, evidence record, or slice node
 * into the shared 420px drawer. Links inside the drawer navigate between
 * records (bidirectional traceability); Esc, the close button, or the backdrop
 * closes it and focus returns to the element that opened it.
 *
 * Exports:
 *   initInspector(sheet)        wire lookups + close behaviour
 *   openInspector(kind, id)     kind: observation | hypothesis | region | evidence | node
 *   closeInspector()
 */

const maps = {
  observations: new Map(),
  hypotheses: new Map(),
  regions: new Map(),
  regionsByCondition: new Map(),
  evidence: new Map(),
  conditions: new Map(),
  nodes: new Map(),
};

let sheet = null;
let wired = false;
let returnFocus = null;
let hideTimer = null;

/* --------------------------------------------------------------------------
 * DOM helpers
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

function code(text) {
  return h('code', { text: String(text) });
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

function titleCase(value) {
  return String(value || '')
    .replace(/[_-]+/g, ' ')
    .replace(/^\w/, (letter) => letter.toUpperCase());
}

const STATUS_LABELS = {
  supported: 'Supported',
  refuted: 'Refuted',
  unresolved: 'Unresolved',
  pass: 'Pass',
  fail: 'Fail',
  inconclusive: 'Inconclusive',
};

/* --------------------------------------------------------------------------
 * Init
 * ----------------------------------------------------------------------- */

export function initInspector(sheetData) {
  sheet = sheetData;
  for (const map of Object.values(maps)) map.clear();
  for (const record of sheet.observations || []) maps.observations.set(record.id, record);
  for (const record of sheet.hypotheses || []) maps.hypotheses.set(record.id, record);
  for (const record of sheet.regions || []) {
    maps.regions.set(record.id, record);
    maps.regionsByCondition.set(record.condition_id, record);
  }
  for (const record of sheet.evidence || []) maps.evidence.set(record.id, record);
  for (const record of sheet.conditions || []) maps.conditions.set(record.id, record);
  for (const record of (sheet.slice && sheet.slice.nodes) || []) {
    maps.nodes.set(record.id, record);
  }
  if (!wired) {
    wire();
    wired = true;
  }
}

function wire() {
  const closeButton = byId('inspector-close');
  if (closeButton) closeButton.addEventListener('click', closeInspector);

  const backdrop = byId('drawer-backdrop');
  if (backdrop) backdrop.addEventListener('click', closeInspector);

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && isOpen()) {
      event.preventDefault();
      closeInspector();
    }
  });
}

function drawer() {
  return byId('evidence-drawer');
}

function isOpen() {
  const aside = drawer();
  return Boolean(aside && !aside.hidden && aside.classList.contains('is-open'));
}

function announce(message) {
  const announcer = byId('inspector-announcer');
  if (!announcer) return;
  announcer.textContent = '';
  announcer.textContent = message;
}

/* --------------------------------------------------------------------------
 * Open / close
 * ----------------------------------------------------------------------- */

export function openInspector(kind, id) {
  if (!sheet) return;
  const aside = drawer();
  if (!aside) return;

  const wasClosed = aside.hidden;
  if (wasClosed) returnFocus = document.activeElement;

  const record = lookup(kind, id);
  render(kind, id, record);
  showDrawer();
  const closeButton = byId('inspector-close');
  if (closeButton) closeButton.focus({ preventScroll: true });
  announce('Inspector opened: ' + kind + ' ' + id);
}

export function closeInspector() {
  const aside = drawer();
  if (!aside || aside.hidden) return;
  const backdrop = byId('drawer-backdrop');

  aside.classList.remove('is-open');
  aside.setAttribute('aria-hidden', 'true');
  if (backdrop) backdrop.classList.remove('is-open');
  document.body.classList.remove('drawer-open');

  window.clearTimeout(hideTimer);
  hideTimer = window.setTimeout(() => {
    aside.hidden = true;
    if (backdrop) backdrop.hidden = true;
  }, 220);

  const target = returnFocus;
  returnFocus = null;
  if (target && typeof target.focus === 'function') {
    target.focus({ preventScroll: true });
  }
  announce('Inspector closed');
}

function showDrawer() {
  const aside = drawer();
  const backdrop = byId('drawer-backdrop');
  window.clearTimeout(hideTimer);
  aside.hidden = false;
  aside.setAttribute('aria-hidden', 'false');
  if (backdrop) backdrop.hidden = false;
  document.body.classList.add('drawer-open');
  window.requestAnimationFrame(() => {
    if (aside.hidden) return;
    aside.classList.add('is-open');
    if (backdrop) backdrop.classList.add('is-open');
  });
}

function lookup(kind, id) {
  if (kind === 'observation') return maps.observations.get(id);
  if (kind === 'hypothesis') return maps.hypotheses.get(id);
  if (kind === 'region') return maps.regions.get(id);
  if (kind === 'evidence') return maps.evidence.get(id);
  if (kind === 'node') return maps.nodes.get(id);
  return null;
}

/* --------------------------------------------------------------------------
 * Shared fragments
 * ----------------------------------------------------------------------- */

function section(title, children) {
  return h('section', { className: 'drawer-section' }, [
    h('h3', { text: title }),
    ...[].concat(children || []),
  ]);
}

function kvList(rows) {
  return h(
    'dl',
    { className: 'kv-list' },
    rows.map(([key, value]) =>
      h('div', { className: 'kv-row' }, [
        h('dt', { className: 'kv-key', text: key }),
        h('dd', { className: 'kv-value' }, [
          value instanceof Node ? value : document.createTextNode(String(value ?? '—')),
        ]),
      ])
    )
  );
}

function bulletList(items, className = 'drawer-list') {
  return h(
    'ul',
    { className },
    (items || []).map((item) => h('li', { text: item }))
  );
}

function chipRow(children) {
  return h('div', { className: 'chip-row' }, children);
}

function evidenceChip(id) {
  const button = h('button', {
    className: 'chip chip-evidence',
    text: id,
    attrs: {
      type: 'button',
      'data-evidence-id': id,
      'aria-label': 'Open evidence ' + id,
    },
  });
  button.addEventListener('click', () => openInspector('evidence', id));
  return button;
}

function observationChip(id) {
  const button = h('button', {
    className: 'chip chip-observation',
    text: id,
    attrs: {
      type: 'button',
      'data-observation-id': id,
      'aria-label': 'Open observation ' + id,
    },
  });
  button.addEventListener('click', () => openInspector('observation', id));
  return button;
}

function hypothesisChip(id) {
  const button = h('button', {
    className: 'chip',
    text: id,
    attrs: {
      type: 'button',
      'aria-label': 'Open hypothesis ' + id,
    },
  });
  button.addEventListener('click', () => openInspector('hypothesis', id));
  return button;
}

function regionChip(id) {
  const button = h('button', {
    className: 'chip',
    text: id,
    attrs: {
      type: 'button',
      'aria-label': 'Open region ' + id,
    },
  });
  button.addEventListener('click', () => openInspector('region', id));
  return button;
}

function statusBadge(status) {
  return h('span', {
    className: 'badge badge-' + status,
    text: STATUS_LABELS[status] || titleCase(status),
  });
}

function supportPill(support) {
  return h('span', {
    className: 'chip support-pill support-' + support,
    text: titleCase(support),
  });
}

function hashBlock(hash, label) {
  if (!hash) return h('span', { text: '—' });
  return h('div', { className: 'hash-block' }, [
    h('button', {
      className: 'hash-value',
      text: hash,
      attrs: {
        type: 'button',
        title: 'Copy ' + label,
        'data-copy': hash,
        'data-copy-label': label,
        'aria-label': 'Copy ' + label,
      },
    }),
  ]);
}

function rawRecord(record) {
  return h('details', { className: 'raw-record' }, [
    h('summary', { text: 'Raw record' }),
    h('pre', { text: JSON.stringify(record, null, 2) }),
  ]);
}

function versionsList(versions) {
  const entries = Object.entries(versions || {});
  if (!entries.length) return document.createTextNode('—');
  return h(
    'ul',
    { className: 'drawer-list' },
    entries.map(([key, value]) => h('li', { text: key + ': ' + value }))
  );
}

/* --------------------------------------------------------------------------
 * Render dispatch
 * ----------------------------------------------------------------------- */

function render(kind, id, record) {
  const kicker = byId('inspector-kicker');
  const title = byId('inspector-title');
  const body = byId('inspector-body');
  if (!body) return;
  body.replaceChildren();

  if (!record) {
    if (kicker) kicker.textContent = titleCase(kind);
    if (title) title.textContent = String(id);
    body.append(
      section('Missing record', [
        h('p', {
          className: 'drawer-summary',
          text: 'No ' + kind + ' record with id ' + id + ' is present in this sheet.',
        }),
      ])
    );
    return;
  }

  if (kind === 'observation') renderObservation(record, kicker, title, body);
  else if (kind === 'hypothesis') renderHypothesis(record, kicker, title, body);
  else if (kind === 'region') renderRegion(record, kicker, title, body);
  else if (kind === 'evidence') renderEvidence(record, kicker, title, body);
  else if (kind === 'node') renderNode(record, kicker, title, body);
}

/* --------------------------------------------------------------------------
 * Observation
 * ----------------------------------------------------------------------- */

function renderObservation(observation, kicker, title, body) {
  const condition = maps.conditions.get(observation.condition_id) || {};
  if (kicker) kicker.textContent = 'Observation · ' + titleCase(observation.kind);
  if (title) title.textContent = observation.id;

  const [low, high] = observation.range || [];
  body.append(
    section('Summary', [
      h('p', { className: 'drawer-summary', text: observation.summary || '—' }),
      h('div', { className: 'chip-row' }, [
        h('span', {
          className: 'chip kind-chip kind-' + observation.kind,
          text: titleCase(observation.kind),
        }),
        h('span', {
          className: 'chip',
          text: formatValue(observation.value) + ' ' + (observation.unit || ''),
        }),
      ]),
    ]),
    section('Measurement', [
      kvList([
        ['Metric', code(observation.metric)],
        [
          'Value',
          code(
            formatValue(observation.value) +
              '  [' +
              formatValue(low) +
              ', ' +
              formatValue(high) +
              '] ' +
              (observation.unit || '')
          ),
        ],
        ['n', String(observation.n ?? '—')],
        ['Run', code(observation.run_id || '—')],
        ['Recorded', observation.recorded_at || '—'],
        ['Slice', code(observation.slice_id || '—')],
        ['Condition', code(observation.condition_id || '—')],
      ]),
    ])
  );

  body.append(
    section('Condition', [
      kvList([
        ['Task family', condition.task_family || '—'],
        ['Context', String(condition.context_length ?? '—') + ' tokens'],
        ['Difficulty', 'd' + (condition.difficulty ?? '—')],
        ['Distribution', condition.distribution || '—'],
        ['Intervention', condition.intervention || '—'],
        ['Partition', condition.partition || '—'],
        [
          'Decoding',
          code(
            'temp ' +
              formatValue((condition.decoding || {}).temperature) +
              ' · top_p ' +
              formatValue((condition.decoding || {}).top_p) +
              ' · max_tokens ' +
              ((condition.decoding || {}).max_tokens ?? '—')
          ),
        ],
      ]),
    ])
  );

  body.append(
    section('Evidence', [
      chipRow((observation.evidence_ids || []).map(evidenceChip)),
    ])
  );

  const region = maps.regionsByCondition.get(observation.condition_id);
  if (region) {
    body.append(
      section('Region', [chipRow([regionChip(region.id), supportPill(region.support)])])
    );
  }

  const relatedHypotheses = (sheet.hypotheses || []).filter((hypothesis) =>
    (hypothesis.discovery_observation_ids || []).includes(observation.id)
  );
  if (relatedHypotheses.length) {
    body.append(
      section(
        'Hypotheses',
        [chipRow(relatedHypotheses.map((hypothesis) => hypothesisChip(hypothesis.id)))]
      )
    );
  }

  body.append(rawRecord(observation));
}

/* --------------------------------------------------------------------------
 * Hypothesis
 * ----------------------------------------------------------------------- */

function renderHypothesis(hypothesis, kicker, title, body) {
  if (kicker) kicker.textContent = 'Mechanism hypothesis · ' + titleCase(hypothesis.status);
  if (title) title.textContent = hypothesis.neuron + ' · ' + hypothesis.id;

  body.append(
    section('Claim', [
      h('p', { className: 'drawer-summary', text: hypothesis.claim }),
      h('div', { className: 'chip-row' }, [
        statusBadge(hypothesis.status),
        h('span', {
          className: 'chip',
          text: 'confidence ' + formatValue(hypothesis.confidence),
        }),
      ]),
    ]),
    section('Identity', [
      kvList([
        ['Neuron', code(hypothesis.neuron)],
        ['Version', String(hypothesis.version ?? '—')],
        ['Slice', code(hypothesis.slice_id || '—')],
        ['Hash', hashBlock(hypothesis.hash, 'hypothesis hash')],
      ]),
    ])
  );

  if ((hypothesis.alternatives || []).length) {
    body.append(section('Alternatives', [bulletList(hypothesis.alternatives)]));
  }

  if ((hypothesis.tests || []).length) {
    body.append(
      section(
        'Tests',
        hypothesis.tests.map((test) =>
          h('div', { className: 'test-row' }, [
            statusBadge(test.result),
            h('div', { className: 'test-body' }, [
              h('span', { className: 'test-description', text: test.description }),
              h('span', { className: 'test-metric', text: test.metric }),
              h(
                'span',
                { className: 'test-evidence' },
                [chipRow((test.evidence_ids || []).map(evidenceChip))]
              ),
            ]),
          ])
        )
      )
    );
  }

  const intervention = hypothesis.intervention || {};
  body.append(
    section('Intervention', [
      kvList([
        ['Type', intervention.type || '—'],
        ['Result', intervention.result || '—'],
        [
          'Evidence',
          intervention.evidence_id
            ? evidenceChip(intervention.evidence_id)
            : document.createTextNode('—'),
        ],
      ]),
    ])
  );

  if ((hypothesis.contradictions || []).length) {
    body.append(section('Contradictions', [bulletList(hypothesis.contradictions)]));
  }

  body.append(
    section('Discovery observations', [
      chipRow((hypothesis.discovery_observation_ids || []).map(observationChip)),
    ]),
    section('Evidence', [
      chipRow((hypothesis.evidence_ids || []).map(evidenceChip)),
    ]),
    rawRecord(hypothesis)
  );
}

/* --------------------------------------------------------------------------
 * Region
 * ----------------------------------------------------------------------- */

function renderRegion(region, kicker, title, body) {
  if (kicker) kicker.textContent = 'Region · ' + titleCase(region.support);
  if (title) title.textContent = region.id;

  const perf = region.perf || {};
  const observationIds = region.observation_ids || [];
  const evidenceIds = new Set();
  for (const observationId of observationIds) {
    const observation = maps.observations.get(observationId);
    for (const evidenceId of (observation && observation.evidence_ids) || []) {
      evidenceIds.add(evidenceId);
    }
  }

  body.append(
    section('Summary', [
      h('p', {
        className: 'drawer-summary',
        text:
          titleCase(region.support) +
          ' at ' +
          region.context_length +
          ' tokens, difficulty ' +
          region.difficulty +
          ' · predicted ' +
          formatValue(perf.mid) +
          ' [' +
          formatValue(perf.low) +
          ', ' +
          formatValue(perf.high) +
          '] ' +
          (perf.metric || ''),
      }),
      h('div', { className: 'chip-row' }, [
        supportPill(region.support),
        h('span', {
          className: 'chip',
          text: 'confidence ' + formatPercent(region.confidence),
        }),
      ]),
    ])
  );

  if (region.support === 'extrapolated' || region.support === 'unknown') {
    body.append(
      h('p', {
        className: 'drawer-warning',
        text:
          region.support === 'unknown'
            ? 'No evaluation coverage: the sheet abstains for this region.'
            : 'Extrapolated outside measured support: do not read as a measurement.',
      })
    );
  }

  body.append(
    section('Region estimate', [
      kvList([
        ['Condition', code(region.condition_id)],
        ['Context', String(region.context_length) + ' tokens'],
        ['Difficulty', 'd' + region.difficulty],
        [
          'Performance',
          code(
            (perf.metric || 'task_accuracy') +
              ' ' +
              formatValue(perf.mid) +
              ' [' +
              formatValue(perf.low) +
              ', ' +
              formatValue(perf.high) +
              ']'
          ),
        ],
        ['Confidence', formatPercent(region.confidence)],
        ['Support score', formatPercent(region.support_score)],
        ['Coverage', formatPercent(region.coverage)],
        ['Expiry', region.expiry || '—'],
        ['Hash', hashBlock(region.hash, 'region hash')],
      ]),
    ]),
    section('Assumptions', [bulletList(region.assumptions)]),
    section('Failure modes', [bulletList(region.failure_modes)]),
    section(
      'Observations',
      [chipRow(observationIds.map(observationChip))]
    ),
    section(
      'Evidence',
      [chipRow(Array.from(evidenceIds).sort().map(evidenceChip))]
    ),
    rawRecord(region)
  );
}

/* --------------------------------------------------------------------------
 * Evidence
 * ----------------------------------------------------------------------- */

function renderEvidence(evidence, kicker, title, body) {
  if (kicker) kicker.textContent = 'Evidence · ' + titleCase(evidence.kind);
  if (title) title.textContent = evidence.id + ' · ' + evidence.title;

  const observationIds = evidence.observations || [];
  const regions = new Set();
  for (const observationId of observationIds) {
    const observation = maps.observations.get(observationId);
    if (!observation) continue;
    const region = maps.regionsByCondition.get(observation.condition_id);
    if (region) regions.add(region.id);
  }

  body.append(
    section('Summary', [
      h('p', { className: 'drawer-summary', text: evidence.title }),
      h('div', { className: 'chip-row' }, [
        h('span', {
          className: 'chip kind-chip kind-' + evidence.kind,
          text: titleCase(evidence.kind),
        }),
        h('span', {
          className: 'chip',
          text:
            observationIds.length +
            ' observation' +
            (observationIds.length === 1 ? '' : 's'),
        }),
      ]),
      h('p', { className: 'test-description', text: evidence.note || '' }),
    ]),
    section('Provenance', [
      kvList([
        ['Producer', evidence.producer || '—'],
        ['Artifact', code(evidence.artifact_path || '—')],
        ['SHA-256', hashBlock(evidence.sha256, 'artifact sha256')],
        ['Created', evidence.created_at || '—'],
        ['Versions', versionsList(evidence.versions)],
      ]),
    ]),
    section('Bidirectional links', [
      h('h4', { className: 'hypothesis-subhead', text: 'Observations' }),
      chipRow(observationIds.map(observationChip)),
      h('h4', { className: 'hypothesis-subhead', text: 'Hypotheses' }),
      chipRow((evidence.hypotheses || []).map(hypothesisChip)),
      h('h4', { className: 'hypothesis-subhead', text: 'Regions' }),
      chipRow(Array.from(regions).sort().map(regionChip)),
    ]),
    rawRecord(evidence)
  );
}

/* --------------------------------------------------------------------------
 * Slice node (used by the SVG graph renderer)
 * ----------------------------------------------------------------------- */

function renderNode(node, kicker, title, body) {
  if (kicker) kicker.textContent = 'Slice node · ' + titleCase(node.kind);
  if (title) title.textContent = node.id;

  const features = node.features || {};
  const incident = ((sheet.slice && sheet.slice.edges) || []).filter(
    (edge) => edge.source === node.id || edge.target === node.id
  );

  body.append(
    section('Summary', [
      h('p', { className: 'drawer-summary', text: node.label }),
      h('div', { className: 'chip-row' }, [
        h('span', {
          className: 'chip kind-chip kind-' + node.kind,
          text: titleCase(node.kind),
        }),
        h('span', {
          className: 'chip',
          text: 'L' + node.layer + ' · col ' + node.column + ' · row ' + node.row,
        }),
      ]),
    ]),
    section('Features', [
      kvList([
        ['Activation', features.activation || '—'],
        ['Sparsity', formatValue(features.sparsity)],
        ['Spectral radius', formatValue(features.spectral_radius)],
        ['Shape', '[' + (node.shape || []).join(' × ') + ']'],
        ['Params', Number(node.params || 0).toLocaleString('en-US')],
        ['Component', code(node.component_ref || '—')],
        ['Hash', hashBlock(node.hash, 'node hash')],
      ]),
    ]),
    section('Incident edges', [
      incident.length
        ? h(
            'ul',
            { className: 'drawer-list' },
            incident.map((edge) =>
              h('li', {}, [
                code(edge.source + ' → ' + edge.target),
                h('span', {
                  className: 'test-metric',
                  text:
                    '  ' +
                    edge.kind +
                    ' · weight ' +
                    formatValue(edge.weight) +
                    ' · influence ' +
                    formatValue(edge.influence),
                }),
              ])
            )
          )
        : h('p', { className: 'drawer-summary', text: 'No incident edges.' }),
    ]),
    rawRecord(node)
  );
}
