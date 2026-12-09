/**
 * Model Sheet — Poles panel (M11).
 *
 * Renders the ``pole_map`` report produced by the M6–M9 pole pipeline:
 *
 *   1. a synthetic-runtime banner from ``provenance``;
 *   2. a pole table with sign badges, status, main job, offshoot count and
 *      validation verdict;
 *   3. one card per neuron with the ``+`` and ``−`` poles side by side,
 *      offshoots, separability, validation and the echo / weak-band effects
 *      tagged by gate state (closed / open);
 *   4. a stored prompt-path viewer with pole and head attributions and the
 *      matching slice nodes highlighted in the existing slice graph;
 *   5. a forecast card against the three baselines and the H-meaning shares
 *      table over τ.
 *
 * Plain ES module: no imports, no build step, no external requests. The only
 * request is the same-origin ``GET /api/pole_map`` issued by :func:`initPoles`;
 * a 404 or a failed response renders an "unavailable" state instead of
 * throwing. All DOM is created through ``document.createElement`` and every
 * record is written through text nodes rather than HTML strings.
 */

const STATUS_LABELS = {
  one_job: 'One job',
  two_related: 'Two related jobs',
  multi_or_unrelated: 'Multi / unrelated',
  not_understood: 'Not understood',
  not_found: 'Not found',
};

const SIGN_CLASS = {
  '+': 'pole-sign-plus',
  '-': 'pole-sign-minus',
};

const COLUMN_CLASS = {
  '+': 'pole-column-plus',
  '-': 'pole-column-minus',
};

const FAILURE_LABELS = {
  ok: 'OK',
  wrong_source: 'Wrong source',
  wrong_content: 'Wrong content',
};

const VALIDATION_TESTS = [
  ['top_k', 'Top-k at both poles'],
  ['steering', 'Steering'],
  ['upstream_downstream', 'Upstream / downstream'],
  ['targeted', 'Targeted'],
  ['blind_maximum', 'Blind maximum'],
  ['near_miss', 'Near miss'],
];

const FORECAST_VERDICTS = {
  predicts: 'Predicts correctness',
  explains_not_predicts: 'Explains, but does not predict',
};

const DEFAULT_ROOT_ID = 'pole-map-content';

// Default and pager step for the pole card grid. The full table always keeps
// every pole; only the card grid is capped (PLAN.md section 10).
const POLE_CARD_PAGE = 12;

const POLE_STATUS_FILTERS = [
  ['all', 'All statuses'],
  ['one_job', 'One job'],
  ['two_related', 'Two related jobs'],
  ['multi_or_unrelated', 'Multi / unrelated'],
  ['not_understood', 'Not understood'],
];

const MEANING_CLASSES = [
  ['one_job', 'One job'],
  ['two_related', 'Two related'],
  ['multi_or_unrelated', 'Multi / unrelated'],
  ['not_understood', 'Not understood'],
];

const GATE_LABELS = {
  echo: 'gate closed',
  weak: 'gate open',
};

/* --------------------------------------------------------------------------
 * Small DOM / formatting helpers
 * ----------------------------------------------------------------------- */

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

const SVG_NS = 'http' + '://www.w3.org/2000/svg';

function svgNode(tag, attrs) {
  const node = document.createElementNS(SVG_NS, tag);
  const attributes = attrs || {};
  for (const key of Object.keys(attributes)) {
    const value = attributes[key];
    if (value === null || value === undefined || value === false) continue;
    node.setAttribute(key, String(value));
  }
  return node;
}

function byId(id) {
  return typeof document === 'undefined' ? null : document.getElementById(id);
}

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function isNum(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function formatNumber(value, digits) {
  if (!isNum(value)) return '—';
  if (Number.isInteger(value)) return String(value);
  const places = digits === undefined ? 4 : digits;
  return value
    .toFixed(places)
    .replace(/0+$/, '')
    .replace(/\.$/, '');
}

function formatSigned(value, digits) {
  if (!isNum(value)) return '—';
  return (value >= 0 ? '+' : '') + formatNumber(value, digits === undefined ? 3 : digits);
}

function formatPercent(value, digits) {
  if (!isNum(value)) return '—';
  return (value * 100).toFixed(digits === undefined ? 1 : digits) + '%';
}

function formatInterval(interval) {
  if (!Array.isArray(interval) || interval.length < 2) return '—';
  if (!isNum(interval[0]) || !isNum(interval[1])) return '—';
  return (
    '[' +
    formatNumber(interval[0], 3) +
    ', ' +
    formatNumber(interval[1], 3) +
    ']'
  );
}

function titleCase(value) {
  return String(value || '')
    .replace(/[_-]+/g, ' ')
    .replace(/^\w/, (letter) => letter.toUpperCase());
}

function badge(text, className, ariaLabel) {
  const node = el('span', 'badge' + (className ? ' ' + className : ''), text);
  if (ariaLabel) node.setAttribute('aria-label', ariaLabel);
  return node;
}

function passFailBadge(passed, label) {
  if (typeof passed !== 'boolean') {
    return badge('N/A', 'badge-unresolved', (label || 'Validation') + ': not recorded');
  }
  return badge(
    passed ? 'PASS' : 'FAIL',
    passed ? 'badge-pass' : 'badge-fail',
    (label || 'Validation') + ': ' + (passed ? 'pass' : 'fail')
  );
}

function statusBadge(status) {
  const key = String(status || 'not_understood').toLowerCase();
  return badge(
    STATUS_LABELS[key] || titleCase(key),
    'pole-status-badge badge-' + key,
    'Pole status: ' + (STATUS_LABELS[key] || titleCase(key))
  );
}

function signBadge(sign, poleId) {
  const key = sign === '-' ? '-' : '+';
  const label = key === '+' ? 'positive pole' : 'negative pole';
  const node = badge(key, 'pole-sign-badge ' + SIGN_CLASS[key]);
  node.setAttribute('data-sign', key);
  node.setAttribute('aria-label', (poleId ? poleId + ', ' : '') + label);
  return node;
}

function sectionHead(titleId, title, subtitle) {
  const head = el('div', 'pole-section-head');
  const heading = el('h3', 'pole-heading', title);
  heading.id = titleId;
  head.append(heading);
  if (subtitle) head.append(el('p', 'pole-subtitle', subtitle));
  return head;
}

function statRow(label, value, detail) {
  const row = el('div', 'integrity-stat pole-stat');
  row.append(el('span', 'integrity-stat-label', label));
  const valueNode = el('span', 'integrity-stat-value');
  if (value instanceof Node) valueNode.append(value);
  else valueNode.textContent = value === undefined || value === null ? '—' : String(value);
  row.append(valueNode);
  if (detail) row.append(el('span', 'pole-stat-detail', detail));
  return row;
}

function statStrip(items, ariaLabel) {
  const strip = el('div', 'summary-strip pole-summary-strip');
  strip.setAttribute('role', 'group');
  if (ariaLabel) strip.setAttribute('aria-label', ariaLabel);
  for (const item of items) strip.append(item);
  return strip;
}

function emptyState(message) {
  return el('p', 'empty-state pole-empty', message);
}

/* --------------------------------------------------------------------------
 * Data accessors
 * ----------------------------------------------------------------------- */

function poleById(payload, poleId) {
  const values = asArray(payload && payload.poles);
  for (const pole of values) {
    if (pole && pole.pole_id === poleId) return pole;
  }
  return null;
}

function groupPolesByNeuron(payload) {
  const groups = new Map();
  for (const pole of asArray(payload && payload.poles)) {
    if (!pole) continue;
    const key =
      'L' + formatNumber(pole.layer, 0) + '.N' + formatNumber(pole.neuron, 0);
    if (!groups.has(key)) groups.set(key, { key: key, poles: [] });
    groups.get(key).poles.push(pole);
  }
  return Array.from(groups.values());
}

function groupHaystack(group) {
  const parts = [group.key];
  for (const pole of group.poles) {
    if (!pole) continue;
    parts.push(pole.pole_id);
    const status = String(pole.status || 'not_understood');
    parts.push(status, STATUS_LABELS[status] || titleCase(status));
    const job = pole.main_job;
    if (job) parts.push(job.label, job.context_id);
  }
  return parts.filter(Boolean).join(' ').toLowerCase();
}

/**
 * Case-insensitive match over neuron id, both pole ids, main-job label and
 * context, and status. The status select is an exact match on either pole.
 */
function groupMatches(group, query, statusKey) {
  if (statusKey && statusKey !== 'all') {
    const hasStatus = group.poles.some(
      (pole) => String((pole && pole.status) || 'not_understood') === statusKey
    );
    if (!hasStatus) return false;
  }
  if (!query) return true;
  return groupHaystack(group).indexOf(query) !== -1;
}

function meanUnexplained(payload) {
  const shares = asArray(payload && payload.paths)
    .map((path) => (path && isNum(path.unexplained_share) ? path.unexplained_share : null))
    .filter(isNum);
  if (!shares.length) return null;
  let total = 0;
  for (const share of shares) total += share;
  return total / shares.length;
}

function isSynthetic(payload) {
  const runtime = String((payload && payload.provenance && payload.provenance.runtime) || '');
  return runtime.toLowerCase().startsWith('synthetic');
}

/* --------------------------------------------------------------------------
 * 1. Synthetic banner and header
 * ----------------------------------------------------------------------- */

function syntheticBanner(payload) {
  if (!isSynthetic(payload)) return null;
  const provenance = payload.provenance || {};
  const banner = el('div', 'pole-synthetic-banner');
  banner.id = 'pole-synthetic-banner';
  banner.setAttribute('role', 'note');
  banner.setAttribute('data-pole-synthetic-banner', 'true');
  banner.setAttribute('data-runtime', String(provenance.runtime || ''));
  banner.append(
    el('strong', 'pole-synthetic-title', 'Synthetic runtime — planted mechanisms, no real model'),
    el(
      'span',
      'pole-synthetic-note',
      provenance.note ||
        'Results on this sheet come from a synthetic runtime; they are not measurements on real weights.'
    )
  );
  return banner;
}

function headerSection(payload) {
  const header = el('header', 'panel-head pole-panel-head');
  const identity = el('div');
  identity.append(
    el('h2', 'panel-title', 'Poles, Jobs & Prompt Paths'),
    el(
      'p',
      'panel-note',
      'Two poles per neuron, the job each pole does, echo and weak-band effects by gate ' +
        'state, stored prompt paths and a calibrated correctness forecast.'
    )
  );

  const hash = el('span', 'pole-panel-hash', payload.id || '');
  if (payload.hash) hash.title = 'SHA-256 ' + payload.hash;

  const statusRow = el('div', 'pole-status-row');
  const recovery = payload.recovery || {};
  statusRow.append(
    passFailBadge(recovery.gate_passed, 'Pole recovery gate'),
    el(
      'span',
      'pole-recovery-detail',
      'recall ' +
        formatNumber(recovery.pole_recall, 3) +
        ' · precision ' +
        formatNumber(recovery.pole_precision, 3)
    ),
    hash
  );

  header.append(identity, statusRow);
  return header;
}

function summarySection(payload) {
  const summary = payload.summary || {};
  const thresholds = payload.thresholds || {};
  const gate = payload.recovery || {};
  const forecast = payload.forecast || {};
  const verdict = forecast.verdict || summary.forecast_verdict;

  return statStrip(
    [
      statRow(
        'POLES',
        formatNumber(summary.n_poles, 0),
        formatNumber(summary.n_one_job, 0) +
          ' one-job · ' +
          formatNumber(summary.n_not_understood, 0) +
          ' not understood'
      ),
      statRow(
        'THRESHOLDS',
        'τ ' + formatNumber(thresholds.tau, 2),
        'merge ' +
          formatNumber(thresholds.merge_threshold, 2) +
          ' · gate ' +
          formatNumber(thresholds.gate_cutoff, 2) +
          ' · related ' +
          formatNumber(thresholds.related_threshold, 2)
      ),
      statRow(
        'RECOVERY GATE',
        passFailBadge(gate.gate_passed, 'Pole recovery gate'),
        'recall ' +
          formatNumber(gate.pole_recall, 3) +
          ' · precision ' +
          formatNumber(gate.pole_precision, 3)
      ),
      statRow(
        'FORECAST',
        FORECAST_VERDICTS[verdict] || titleCase(verdict || 'not reported'),
        'AUROC ' + formatNumber(forecast.forecast && forecast.forecast.auroc, 3)
      ),
    ],
    'Pole map summary'
  );
}

/* --------------------------------------------------------------------------
 * 2. Pole table
 * ----------------------------------------------------------------------- */

function mainJobCell(pole) {
  const cell = el('td', 'pole-main-job-cell');
  cell.setAttribute('data-label', 'Main job');
  const job = pole && pole.main_job;
  if (!job) {
    cell.append(el('span', 'pole-muted', 'No accepted job (not understood)'));
    return cell;
  }
  cell.append(el('strong', 'pole-job-label', job.label || job.context_id || '—'));
  cell.append(
    el(
      'span',
      'pole-job-meta',
      (job.context_id || '—') +
        ' · freq ' +
        formatPercent(job.frequency, 0) +
        ' · Δmargin ' +
        formatSigned(job.effect && job.effect.d_margin, 3)
    )
  );
  return cell;
}

function offshootCell(pole) {
  const cell = el('td', 'pole-offshoot-count-cell');
  cell.setAttribute('data-label', 'Offshoots');
  const offshoots = asArray(pole && pole.offshoots);
  const related = offshoots.filter((item) => item && item.related === true).length;
  cell.append(el('span', 'pole-offshoot-count', String(offshoots.length)));
  cell.append(
    el(
      'span',
      'pole-muted',
      offshoots.length
        ? related + ' related · ' + (offshoots.length - related) + ' unrelated'
        : 'none'
    )
  );
  return cell;
}

function validationCell(pole) {
  const cell = el('td', 'pole-validation-cell');
  cell.setAttribute('data-label', 'Validation');
  const validation = (pole && pole.validation) || {};
  const tests = validation.tests || {};
  const passedTests = VALIDATION_TESTS.filter((pair) => tests[pair[0]] === true).length;
  cell.append(passFailBadge(validation.passed, 'Pole validation'));
  cell.append(
    el(
      'span',
      'pole-muted',
      passedTests + ' / ' + VALIDATION_TESTS.length + ' tests'
    )
  );
  return cell;
}

function poleTableSection(payload) {
  const poles = asArray(payload.poles);
  const section = el('section', 'pole-section pole-table-section');
  section.setAttribute('aria-labelledby', 'pole-table-title');
  section.append(
    sectionHead(
      'pole-table-title',
      'Pole Table',
      'Signed poles discovered from the activation components. '+' and − are separate ' +
        'entities; echo and the weak band are measured but never merged into a pole.'
    )
  );

  if (!poles.length) {
    section.append(emptyState('No poles were recorded for this runtime.'));
    return section;
  }

  const wrap = el('div', 'pole-table-wrap');
  const table = el('table', 'pole-table');
  table.id = 'pole-table';
  table.setAttribute('aria-labelledby', 'pole-table-title');
  table.append(
    el(
      'caption',
      'visually-hidden',
      'Discovered poles with sign, status, main job, offshoot count, validation verdict and separability.'
    )
  );

  const thead = el('thead');
  const headRow = el('tr');
  for (const label of [
    'Pole',
    'Status',
    'Main job',
    'Offshoots',
    'Validation',
    'Separability',
  ]) {
    const th = el('th', '', label);
    th.setAttribute('scope', 'col');
    headRow.append(th);
  }
  thead.append(headRow);
  table.append(thead);

  const tbody = el('tbody', 'pole-tbody');
  for (const pole of poles) {
    if (!pole) continue;
    const row = el('tr', 'pole-table-row');
    row.setAttribute('data-pole-id', String(pole.pole_id || ''));
    row.setAttribute('data-status', String(pole.status || ''));
    row.setAttribute('data-sign', String(pole.sign || ''));

    const idCell = el('td', 'pole-id-cell');
    idCell.setAttribute('data-label', 'Pole');
    idCell.append(
      signBadge(pole.sign, pole.pole_id),
      el('code', 'pole-id', pole.pole_id || '—'),
      el(
        'span',
        'pole-muted',
        'firing ' +
          formatPercent(pole.firing_rate, 1) +
          ' · peak ' +
          formatNumber(pole.peak, 2)
      )
    );
    row.append(idCell);

    const statusCell = el('td', 'pole-status-cell');
    statusCell.setAttribute('data-label', 'Status');
    statusCell.append(statusBadge(pole.status));
    row.append(statusCell);

    row.append(mainJobCell(pole));
    row.append(offshootCell(pole));
    row.append(validationCell(pole));

    const separation = pole.separability || {};
    const sepCell = el('td', 'pole-separation-cell');
    sepCell.setAttribute('data-label', 'Separability');
    sepCell.append(
      el('span', 'pole-separation-score', formatNumber(separation.score, 3)),
      el('span', 'pole-muted', 'p = ' + formatNumber(separation.p_value, 3))
    );
    row.append(sepCell);

    tbody.append(row);
  }
  table.append(tbody);
  wrap.append(table);
  section.append(wrap);
  return section;
}

/* --------------------------------------------------------------------------
 * 3. Pole cards, both poles side by side
 * ----------------------------------------------------------------------- */

function offshootList(pole) {
  const list = el('ul', 'pole-offshoot-list');
  const offshoots = asArray(pole.offshoots);
  if (!offshoots.length) {
    list.append(el('li', 'pole-muted', 'No offshoots recorded.'));
    return list;
  }
  for (const offshoot of offshoots) {
    if (!offshoot) continue;
    const item = el('li', 'pole-offshoot');
    item.setAttribute('data-related', offshoot.related ? 'true' : 'false');
    item.append(
      el('span', 'pole-offshoot-label', offshoot.label || offshoot.context_id || '—'),
      badge(
        offshoot.related ? 'related' : 'unrelated',
        offshoot.related ? 'pole-related-badge is-related' : 'pole-related-badge is-unrelated',
        'Offshoot ' + (offshoot.related ? 'related' : 'unrelated') + ' to the main job'
      ),
      el(
        'span',
        'pole-offshoot-meta',
        'relatedness ' +
          formatNumber(offshoot.relatedness, 2) +
          ' · importance ' +
          formatNumber(offshoot.importance_ratio, 2)
      )
    );
    list.append(item);
  }
  return list;
}

function assemblyList(pole) {
  const list = el('ul', 'pole-assembly-list');
  const assembly = (pole && pole.assembly) || {};
  const related = asArray(assembly.related);
  if (!related.length) {
    list.append(
      el('li', 'pole-muted', pole && pole.main_job ? 'No related job on another neuron.' : 'No job to compare.')
    );
    return list;
  }
  for (const entry of related) {
    if (!entry) continue;
    const item = el('li', 'pole-assembly-entry');
    item.append(
      el('span', 'pole-assembly-id', String(entry.pole_id || '—')),
      el('span', 'pole-offshoot-meta', 'relatedness ' + formatNumber(entry.score, 2))
    );
    list.append(item);
  }
  const total = Number(assembly.n_related);
  if (Number.isFinite(total) && total > related.length) {
    list.append(el('li', 'pole-muted', '+' + (total - related.length) + ' more'));
  }
  return list;
}

function validationList(pole) {
  const validation = (pole && pole.validation) || {};
  const tests = validation.tests || {};
  const list = el('ul', 'pole-validation-list');
  for (const pair of VALIDATION_TESTS) {
    const passed = tests[pair[0]] === true;
    const item = el('li', 'pole-validation-test');
    item.setAttribute('data-test', pair[0]);
    item.setAttribute('data-passed', passed ? 'true' : 'false');
    item.className += passed ? ' is-pass' : ' is-fail';
    item.append(
      el('span', 'pole-validation-mark', passed ? '✓' : '✗'),
      el('span', 'pole-validation-label', pair[1]),
      el('span', 'pole-validation-note', passed ? 'pass' : 'fail')
    );
    list.append(item);
  }
  return list;
}

function componentEffectRow(pole, kind, label) {
  const gateKey = kind === 'echo' ? 'echo' : 'weak';
  const value = kind === 'echo' ? pole.echo_effect : pole.weak_effect;
  const row = el('div', 'pole-effect-row');
  row.setAttribute('data-component', gateKey);
  row.setAttribute(
    'data-gate',
    gateKey === 'echo' ? 'closed' : 'open'
  );
  row.append(
    el('span', 'pole-effect-label', label),
    badge(
      GATE_LABELS[gateKey],
      gateKey === 'echo' ? 'pole-gate-badge is-closed' : 'pole-gate-badge is-open'
    ),
    el('span', 'pole-effect-value', formatSigned(value, 4))
  );
  return row;
}

function poleColumn(pole, expectedSign) {
  if (!pole) {
    const missing = el(
      'article',
      'pole-column pole-column-missing ' + COLUMN_CLASS[expectedSign === '-' ? '-' : '+']
    );
    missing.append(
      el('h4', 'pole-column-title', expectedSign === '-' ? '− pole' : '+ pole'),
      el('p', 'pole-muted', 'No ' + expectedSign + ' pole recorded for this neuron.')
    );
    return missing;
  }

  const column = el(
    'article',
    'pole-column ' + COLUMN_CLASS[pole.sign === '-' ? '-' : '+']
  );
  column.setAttribute('data-pole-id', String(pole.pole_id || ''));
  column.setAttribute('data-sign', String(pole.sign || ''));

  const head = el('header', 'pole-column-head');
  const title = el('h4', 'pole-column-title');
  title.append(signBadge(pole.sign, pole.pole_id), el('code', 'pole-id', pole.pole_id || '—'));
  head.append(title, statusBadge(pole.status));
  column.append(head);

  const distinction = pole.distinction || {};
  if (distinction.is_distinction) {
    column.append(
      el(
        'p',
        'pole-distinction',
        'Distinction pair with ' + (distinction.partner || 'the opposite pole')
      )
    );
  }

  column.append(
    statStrip(
      [
        statRow('FIRING RATE', formatPercent(pole.firing_rate, 1), 'of recorded items'),
        statRow('PEAK', formatNumber(pole.peak, 2), 'activation magnitude'),
        statRow(
          'SEPARABILITY',
          formatNumber(pole.separability && pole.separability.score, 3),
          'p = ' + formatNumber(pole.separability && pole.separability.p_value, 3)
        ),
      ],
      (pole.pole_id || 'Pole') + ' component statistics'
    )
  );

  const job = pole.main_job;
  const jobBox = el('div', 'pole-job-box');
  jobBox.append(el('h5', 'pole-subheading', 'Main job'));
  if (job) {
    jobBox.append(el('strong', 'pole-job-label', job.label || job.context_id || '—'));
    jobBox.append(
      el(
        'p',
        'pole-job-meta',
        'context ' +
          (job.context_id || '—') +
          ' · frequency ' +
          formatPercent(job.frequency, 0)
      )
    );
    const effect = job.effect || {};
    jobBox.append(
      el(
        'p',
        'pole-job-effect',
        'Δmargin ' +
          formatSigned(effect.d_margin) +
          ' · Δunknown ' +
          formatSigned(effect.d_unknown) +
          ' · spillover ' +
          formatSigned(effect.spillover)
      )
    );
  } else {
    jobBox.append(el('p', 'pole-muted', 'No accepted job: this pole is not understood.'));
  }
  column.append(jobBox);

  const offshootBox = el('div', 'pole-offshoot-box');
  offshootBox.append(el('h5', 'pole-subheading', 'Offshoots'));
  offshootBox.append(offshootList(pole));
  column.append(offshootBox);

  // Packing can only be told apart across neurons: one neuron has a single
  // write direction, so every offshoot of it shares its write.
  const assemblyBox = el('div', 'pole-assembly-box');
  assemblyBox.setAttribute(
    'title',
    'Main jobs of poles on other neurons with cross-neuron relatedness ≥ 0.5 (effect, write and source overlap).'
  );
  assemblyBox.append(el('h5', 'pole-subheading', 'Related across neurons'));
  assemblyBox.append(assemblyList(pole));
  column.append(assemblyBox);

  const validationBox = el('div', 'pole-validation-box');
  validationBox.append(
    el('h5', 'pole-subheading', 'Validation'),
    passFailBadge(pole.validation && pole.validation.passed, 'Pole validation'),
    validationList(pole)
  );
  column.append(validationBox);

  const componentBox = el('div', 'pole-component-box');
  componentBox.append(
    el('h5', 'pole-subheading', 'Components by gate state'),
    componentEffectRow(pole, 'echo', 'Echo effect'),
    componentEffectRow(pole, 'weak', 'Weak-band effect')
  );
  column.append(componentBox);

  return column;
}

function poleCard(group) {
  const plus = group.poles.find((pole) => pole.sign === '+') || null;
  const minus = group.poles.find((pole) => pole.sign === '-') || null;
  const card = el('section', 'pole-card');
  card.setAttribute('data-neuron', group.key);
  card.setAttribute('aria-label', 'Poles for neuron ' + group.key.replace('.', ' '));

  const head = el('div', 'pole-card-head');
  head.append(
    el('h4', 'pole-card-title', group.key),
    el('span', 'pole-muted', group.poles.length + ' pole' + (group.poles.length === 1 ? '' : 's'))
  );
  if (plus && minus && plus.distinction && plus.distinction.is_distinction) {
    head.append(badge('distinction', 'pole-distinction-badge'));
  }
  card.append(head);

  const columns = el('div', 'pole-columns');
  columns.append(poleColumn(plus, '+'), poleColumn(minus, '-'));
  card.append(columns);
  return card;
}

function poleCardToolbar() {
  const toolbar = el('div', 'pole-card-toolbar');
  toolbar.setAttribute('role', 'group');
  toolbar.setAttribute('aria-label', 'Pole card filters');

  const label = el('label', 'pole-card-search-label', 'Search');
  label.setAttribute('for', 'pole-card-search');

  const search = el('input', 'pole-card-search');
  search.id = 'pole-card-search';
  search.type = 'search';
  search.placeholder = 'Neuron, pole, job, status…';
  search.setAttribute('autocomplete', 'off');
  search.setAttribute('aria-label', 'Search pole cards');

  const statusLabel = el('label', 'visually-hidden', 'Filter by pole status');
  statusLabel.setAttribute('for', 'pole-card-status');

  const status = el('select', 'pole-card-status');
  status.id = 'pole-card-status';
  for (const pair of POLE_STATUS_FILTERS) {
    const option = el('option', '', pair[1]);
    option.value = pair[0];
    status.append(option);
  }
  status.value = 'all';

  toolbar.append(label, search, statusLabel, status);
  return { toolbar: toolbar, search: search, status: status };
}

function poleCardFooter() {
  const footer = el('div', 'pole-card-footer');
  const count = el('p', 'pole-card-count');
  count.id = 'pole-card-count';
  count.setAttribute('aria-live', 'polite');
  count.setAttribute('role', 'status');

  const actions = el('div', 'pole-card-actions');
  const more = el('button', 'pole-card-more');
  more.id = 'pole-card-more';
  more.type = 'button';
  const showAll = el('button', 'pole-card-show-all');
  showAll.id = 'pole-card-show-all';
  showAll.type = 'button';
  showAll.setAttribute('aria-expanded', 'false');
  actions.append(more, showAll);

  footer.append(count, actions);
  return { footer: footer, count: count, more: more, showAll: showAll };
}

function poleCardSection(payload) {
  const groups = groupPolesByNeuron(payload);
  const totalPoles = asArray(payload.poles).length;
  const section = el('section', 'pole-section pole-cards-section');
  section.setAttribute('aria-labelledby', 'pole-cards-title');
  section.append(
    sectionHead(
      'pole-cards-title',
      'Pole Cards',
      'Both poles of each neuron side by side. Echo is shown with gate closed and the ' +
        'weak band with gate open; neither is folded into the strong poles.'
    )
  );

  if (!groups.length) {
    section.append(emptyState('No pole cards are available.'));
    return section;
  }

  const toolbar = poleCardToolbar();
  section.append(toolbar.toolbar);

  const grid = el('div', 'pole-card-grid');
  grid.id = 'pole-cards';
  grid.setAttribute('data-total-cards', String(groups.length));
  grid.setAttribute('data-visible-cards', '0');
  grid.setAttribute('data-total-poles', String(totalPoles));
  section.append(grid);

  const footer = poleCardFooter();
  section.append(footer.footer);

  const state = {
    query: '',
    status: 'all',
    limit: POLE_CARD_PAGE,
    expanded: false,
  };

  function matchingGroups() {
    return groups.filter((group) => groupMatches(group, state.query, state.status));
  }

  // Inline display keeps the toggle hidden even if a stylesheet gives the
  // buttons an explicit display value that would beat the [hidden] UA rule.
  function setButtonHidden(button, hidden) {
    button.hidden = hidden;
    if (button.style) button.style.display = hidden ? 'none' : '';
  }

  function update() {
    const matchedGroups = matchingGroups();
    const matched = matchedGroups.length;
    const filtered = Boolean(state.query) || state.status !== 'all';
    const visible = Math.min(state.limit, matched);

    grid.replaceChildren();
    if (matched === 0) {
      grid.append(emptyState('No pole cards match this search.'));
    } else {
      for (let index = 0; index < visible; index += 1) {
        grid.append(poleCard(matchedGroups[index]));
      }
    }
    grid.setAttribute('data-visible-cards', String(visible));
    grid.setAttribute('data-total-cards', String(groups.length));
    grid.setAttribute('data-total-poles', String(totalPoles));

    footer.count.textContent =
      'Showing ' +
      visible +
      ' of ' +
      matched +
      ' neuron cards' +
      (filtered ? ' · ' + groups.length + ' total' : '');

    setButtonHidden(footer.more, visible >= matched);
    footer.more.textContent = 'Show ' + POLE_CARD_PAGE + ' more';
    setButtonHidden(footer.showAll, matched === 0);
    footer.showAll.setAttribute(
      'aria-expanded',
      state.expanded ? 'true' : 'false'
    );
    footer.showAll.textContent = state.expanded
      ? 'Collapse to ' + POLE_CARD_PAGE
      : 'Show all ' + matched;
  }

  function reset() {
    state.limit = POLE_CARD_PAGE;
    state.expanded = false;
    update();
  }

  toolbar.search.addEventListener('input', () => {
    state.query = String(toolbar.search.value || '').trim().toLowerCase();
    reset();
  });
  toolbar.status.addEventListener('change', () => {
    state.status = String(toolbar.status.value || 'all');
    reset();
  });
  footer.more.addEventListener('click', () => {
    state.limit += POLE_CARD_PAGE;
    update();
  });
  footer.showAll.addEventListener('click', () => {
    state.expanded = !state.expanded;
    state.limit = state.expanded ? Number.MAX_SAFE_INTEGER : POLE_CARD_PAGE;
    update();
  });

  update();
  return section;
}

/* --------------------------------------------------------------------------
 * 4. Prompt path view and slice-node highlight
 * ----------------------------------------------------------------------- */

/*
 * The slice graph keeps its hover highlight private to renderGraph(). Trace
 * already drives the same public DOM hooks from outside the renderer, so the
 * path view marks matching nodes with ``is-selected`` / ``data-pole-path`` and
 * lets the graph's existing styles do the visual work. graph.js is not edited.
 */
function highlightPathSliceNodes(sliceNodes) {
  const graph = byId('graph-svg');
  if (!graph) return;
  const wanted = new Set(asArray(sliceNodes).map((node) => String(node)));
  let matches = 0;
  for (const node of graph.querySelectorAll('.node')) {
    const nodeId = node.getAttribute('data-node-id');
    const active = Boolean(nodeId) && wanted.has(nodeId);
    node.classList.toggle('is-pole-path', active);
    node.classList.toggle('is-selected', active);
    if (active) {
      node.setAttribute('data-pole-path', 'true');
      matches += 1;
    } else {
      node.removeAttribute('data-pole-path');
    }
  }
  graph.classList.toggle('is-pole-path-highlighting', wanted.size > 0);
  graph.setAttribute('data-pole-path-nodes', String(matches));
}

function pathPoleList(path, payload) {
  const list = el('ul', 'pole-path-pole-list');
  const poles = asArray(path.poles);
  if (!poles.length) {
    list.append(el('li', 'pole-muted', 'No poles attributed to this prompt.'));
    return list;
  }
  for (const entry of poles) {
    if (!entry) continue;
    const pole = poleById(payload, entry.pole_id);
    const item = el('li', 'pole-path-pole');
    item.setAttribute('data-pole-id', String(entry.pole_id || ''));
    if (pole) item.append(signBadge(pole.sign, entry.pole_id));

    const body = el('div', 'pole-path-pole-body');
    body.append(
      el('code', 'pole-id', entry.pole_id || '—'),
      el(
        'span',
        'pole-path-meta',
        'position ' +
          formatNumber(entry.position, 0) +
          ' · attribution ' +
          formatSigned(entry.attribution, 3)
      ),
      el('span', 'pole-path-job', entry.job_in_context || '—')
    );
    if (entry.job_mismatch) {
      body.append(badge('job mismatch', 'pole-mismatch-badge is-warn'));
    }
    item.append(body);
    list.append(item);
  }
  return list;
}

function pathHeadTable(path) {
  const heads = asArray(path.heads);
  const wrap = el('div', 'pole-path-heads-wrap');
  const table = el('table', 'pole-path-heads');
  table.setAttribute('aria-label', 'Prompt path attention heads');
  table.append(
    el(
      'caption',
      'visually-hidden',
      'Attention heads on this prompt with QK effect, OV effect, attended position and failure class.'
    )
  );
  const thead = el('thead');
  const headRow = el('tr');
  for (const label of ['Layer', 'Head', 'QK effect', 'OV effect', 'Attends to', 'Failure']) {
    const th = el('th', '', label);
    th.setAttribute('scope', 'col');
    headRow.append(th);
  }
  thead.append(headRow);
  table.append(thead);

  const tbody = el('tbody');
  if (!heads.length) {
    const row = el('tr');
    const cell = el('td', 'pole-muted', 'No head attributions recorded.');
    cell.setAttribute('colspan', '6');
    row.append(cell);
    tbody.append(row);
  }
  for (const head of heads) {
    if (!head) continue;
    const failure = String(head.failure_class || 'ok');
    const row = el('tr', 'pole-path-head');
    row.setAttribute('data-failure-class', failure);
    row.append(
      el('td', '', formatNumber(head.layer, 0)),
      el('td', '', formatNumber(head.head, 0)),
      el('td', 'pole-mono', formatSigned(head.qk_effect, 3)),
      el('td', 'pole-mono', formatSigned(head.ov_effect, 3)),
      el('td', '', formatNumber(head.attends_to, 0)),
      el('td', '')
    );
    row.lastChild.append(
      badge(
        FAILURE_LABELS[failure] || titleCase(failure),
        'pole-failure-badge pole-failure-' + failure.replace(/[^a-z0-9]+/g, '-'),
        'Head failure class: ' + (FAILURE_LABELS[failure] || titleCase(failure))
      )
    );
    tbody.append(row);
  }
  table.append(tbody);
  wrap.append(table);
  return wrap;
}

function renderPathDetail(detail, path, payload) {
  detail.replaceChildren();
  if (!path) {
    detail.append(emptyState('No stored prompt path is available.'));
    highlightPathSliceNodes([]);
    return detail;
  }

  const head = el('div', 'pole-path-head');
  head.append(
    el('p', 'pole-path-prompt', path.prompt_text || '(prompt text not recorded)'),
    badge(
      path.correct ? 'correct' : 'incorrect',
      path.correct ? 'pole-correct-badge is-ok' : 'pole-correct-badge is-warn',
      'Answer on this prompt: ' + (path.correct ? 'correct' : 'incorrect')
    ),
    el('code', 'pole-path-item-id', path.item_id || '—')
  );
  detail.append(head);

  const failingHeads = asArray(path.heads).filter(
    (item) => item && item.failure_class && item.failure_class !== 'ok'
  ).length;
  detail.append(
    statStrip(
      [
        statRow('UNEXPLAINED SHARE', formatPercent(path.unexplained_share, 1), 'of the output effect'),
        statRow('POLES', formatNumber(asArray(path.poles).length, 0), 'attributed components'),
        statRow('FAILING HEADS', formatNumber(failingHeads, 0), 'wrong source or content'),
      ],
      'Prompt path summary'
    )
  );

  const body = el('div', 'pole-path-body');
  const left = el('div', 'pole-path-column');
  left.append(el('h4', 'pole-subheading', 'Poles on this path'), pathPoleList(path, payload));
  const right = el('div', 'pole-path-column');
  right.append(el('h4', 'pole-subheading', 'Attention heads'), pathHeadTable(path));
  body.append(left, right);
  detail.append(body);

  const sliceBox = el('div', 'pole-path-slice-box');
  sliceBox.append(el('h4', 'pole-subheading', 'Slice nodes'));
  const chips = el('div', 'pole-path-slice-chips');
  for (const nodeId of asArray(path.slice_nodes)) {
    const chip = el('span', 'chip pole-path-slice-chip', nodeId);
    chip.setAttribute('data-slice-node', String(nodeId));
    chips.append(chip);
  }
  if (!chips.childNodes.length) chips.append(el('span', 'pole-muted', 'none'));
  sliceBox.append(chips);
  detail.append(sliceBox);

  highlightPathSliceNodes(path.slice_nodes);
  return detail;
}

function pathSection(payload) {
  const paths = asArray(payload.paths);
  const section = el('section', 'pole-section pole-path-section');
  section.setAttribute('aria-labelledby', 'pole-paths-title');
  section.append(
    sectionHead(
      'pole-paths-title',
      'Prompt Paths',
      'Stored per-prompt explanations: which poles and heads carried the answer, how each ' +
        'head failed, and how much of the effect stays unexplained. Selecting a path highlights ' +
        'its slice nodes in the slice graph.'
    )
  );

  if (!paths.length) {
    section.append(emptyState('No stored prompt paths are available.'));
    return section;
  }

  const controls = el('div', 'pole-path-controls');
  const label = el('label', 'pole-path-label', 'Stored prompt path');
  label.setAttribute('for', 'pole-path-select');
  const select = el('select', 'pole-path-select');
  select.id = 'pole-path-select';
  select.setAttribute('aria-label', 'Select prompt path');
  paths.forEach((path, index) => {
    if (!path) return;
    const option = el(
      'option',
      '',
      (path.item_id || 'path ' + (index + 1)) +
        ' · ' +
        (path.correct ? 'correct' : 'incorrect') +
        ' · ' +
        (path.prompt_text || '')
    );
    option.value = String(index);
    select.append(option);
  });
  controls.append(label, select);
  section.append(controls);

  const detail = el('div', 'pole-path-detail');
  detail.id = 'pole-path-detail';
  detail.setAttribute('role', 'region');
  detail.setAttribute('aria-label', 'Selected prompt path detail');
  section.append(detail);

  select.addEventListener('change', () => {
    const index = Number(select.value);
    renderPathDetail(detail, paths[index], payload);
  });
  renderPathDetail(detail, paths[0], payload);
  return section;
}

/* --------------------------------------------------------------------------
 * 5. Forecast card
 * ----------------------------------------------------------------------- */

function forecastSection(payload) {
  const forecast = payload.forecast || {};
  const model = forecast.forecast || {};
  const baselines = forecast.baselines || {};
  const gain = forecast.auroc_gain_vs_best || {};
  const verdict = String(forecast.verdict || (payload.summary && payload.summary.forecast_verdict) || '');
  const unexplained = meanUnexplained(payload);

  const section = el('section', 'pole-section pole-forecast-section');
  section.setAttribute('aria-labelledby', 'pole-forecast-title');
  section.append(
    sectionHead(
      'pole-forecast-title',
      'Forecast',
      'Calibrated correctness forecast against difficulty-only, entropy / log-probability and ' +
        'residual-probe baselines.'
    )
  );

  const card = el('div', 'pole-forecast-card');
  card.id = 'pole-forecast';

  const verdictBox = el(
    'p',
    'pole-forecast-verdict ' +
      (verdict === 'predicts' ? 'is-predicts' : 'is-explains')
  );
  verdictBox.setAttribute('role', 'status');
  verdictBox.append(
    el('strong', 'pole-forecast-verdict-title', FORECAST_VERDICTS[verdict] || titleCase(verdict || 'not reported')),
    el(
      'span',
      'pole-forecast-verdict-note',
      verdict === 'predicts'
        ? 'The forecast beats every baseline out of sample.'
        : verdict === 'explains' || verdict === 'explains_not_predicts'
          ? 'The path explains the answer even when the forecast does not beat the baselines.'
          : 'No held-out correctness forecast was measured for this runtime.'
    )
  );
  card.append(verdictBox);

  card.append(
    statStrip(
      [
        statRow('FORECAST AUROC', formatNumber(model.auroc, 3), 'held-out prompts'),
        statRow('ECE', formatNumber(model.ece, 3), 'calibration error'),
        statRow(
          'GAIN VS BEST',
          formatSigned(gain.mean, 3),
          '95% CI ' + formatInterval(gain.ci)
        ),
        statRow('N TEST', formatNumber(forecast.n_test, 0), 'held-out prompts'),
        statRow(
          'UNEXPLAINED SHARE',
          formatPercent(unexplained, 1),
          'mean over stored paths'
        ),
      ],
      'Forecast and calibration statistics'
    )
  );

  const wrap = el('div', 'pole-table-wrap pole-forecast-table-wrap');
  const table = el('table', 'pole-forecast-table');
  table.setAttribute('aria-label', 'Forecast AUROC against baselines');
  table.append(
    el(
      'caption',
      'visually-hidden',
      'Forecast AUROC compared with the difficulty-only, entropy / log-probability and residual-probe baselines.'
    )
  );
  const thead = el('thead');
  const headRow = el('tr');
  for (const label of ['Model', 'AUROC', 'Δ vs forecast']) {
    const th = el('th', '', label);
    th.setAttribute('scope', 'col');
    headRow.append(th);
  }
  thead.append(headRow);
  table.append(thead);

  const rows = [
    ['Pole forecast', model.auroc],
    ['Difficulty only', baselines.difficulty_only && baselines.difficulty_only.auroc],
    ['Output ceiling — entropy / log-prob (reads the answer; not in verdict)', baselines.entropy_logprob && baselines.entropy_logprob.auroc],
    ['Residual probe', baselines.residual_probe && baselines.residual_probe.auroc],
  ];
  const tbody = el('tbody');
  for (const row of rows) {
    const tr = el('tr', row[0] === 'Pole forecast' ? 'is-forecast' : '');
    tr.append(el('td', '', row[0]), el('td', 'pole-mono', formatNumber(row[1], 3)));
    const delta = isNum(model.auroc) && isNum(row[1]) && row[0] !== 'Pole forecast'
      ? row[1] - model.auroc
      : null;
    tr.append(el('td', 'pole-mono', row[0] === 'Pole forecast' ? '—' : formatSigned(delta, 3)));
    tbody.append(tr);
  }
  table.append(tbody);
  wrap.append(table);
  card.append(wrap);
  section.append(card);
  return section;
}

/* --------------------------------------------------------------------------
 * 6. H-meaning shares over tau
 * ----------------------------------------------------------------------- */

function hypothesisSection(payload) {
  const hypotheses = payload.pole_hypotheses || {};
  const meaning = hypotheses.H_meaning || {};
  const byTau = meaning.by_tau || {};
  const taus = Object.keys(byTau).sort((left, right) => Number(left) - Number(right));

  const section = el('section', 'pole-section pole-hypotheses-section');
  section.setAttribute('aria-labelledby', 'pole-hypotheses-title');
  section.append(
    sectionHead(
      'pole-hypotheses-title',
      'H-meaning Shares Across τ',
      'How the discovered poles split across job classes as the pole threshold changes. ' +
        'The declared τ is highlighted in the table.'
    )
  );

  if (!taus.length) {
    section.append(emptyState('No H-meaning threshold curve is available.'));
    return section;
  }

  const declaredTau = payload.thresholds && isNum(payload.thresholds.tau)
    ? Number(payload.thresholds.tau)
    : null;
  const wrap = el('div', 'pole-table-wrap');
  const table = el('table', 'pole-hypotheses-table');
  table.id = 'pole-hypotheses';
  table.setAttribute('aria-labelledby', 'pole-hypotheses-title');
  table.append(
    el(
      'caption',
      'visually-hidden',
      'Share of poles in each job class for every swept pole threshold tau.'
    )
  );

  const thead = el('thead');
  const headRow = el('tr');
  const tauHead = el('th', '', 'τ');
  tauHead.setAttribute('scope', 'col');
  headRow.append(tauHead);
  for (const pair of MEANING_CLASSES) {
    const th = el('th', '', pair[1]);
    th.setAttribute('scope', 'col');
    headRow.append(th);
  }
  thead.append(headRow);
  table.append(thead);

  const tbody = el('tbody');
  for (const tau of taus) {
    const row = el('tr', 'pole-hypotheses-row');
    row.setAttribute('data-tau', tau);
    if (declaredTau !== null && Math.abs(Number(tau) - declaredTau) < 1e-9) {
      row.classList.add('is-declared');
      row.setAttribute('aria-label', 'Declared tau ' + tau);
    }
    row.append(el('td', 'pole-mono', tau));
    const shares = byTau[tau] || {};
    for (const pair of MEANING_CLASSES) {
      row.append(el('td', 'pole-mono', formatPercent(shares[pair[0]], 1)));
    }
    tbody.append(row);
  }
  table.append(tbody);
  wrap.append(table);
  section.append(wrap);

  const meta = hypotheses.H_meta || {};
  const weak = hypotheses.H_weak || {};
  const echo = hypotheses.H_echo || {};
  section.append(
    statStrip(
      [
        statRow('H-META', titleCase(meta.verdict || 'not reported'), 'importance ratio median ' + formatNumber(meta.importance_ratio_median, 2)),
        statRow('H-WEAK', formatPercent(weak.flip_share_near_ties, 1), formatNumber(weak.n_flips, 0) + ' flips on near-ties'),
        statRow('H-ECHO', formatPercent(echo.echo_dominated_share, 1), 'of neurons dominated by echo'),
      ],
      'Pole hypothesis summary'
    )
  );
  return section;
}

/* --------------------------------------------------------------------------
 * Unavailable state
 * ----------------------------------------------------------------------- */

function renderUnavailable(container, detail) {
  if (!container) return null;
  container.replaceChildren();
  container.classList.add('pole-panel-root');
  const notice = el('div', 'pole-unavailable');
  notice.id = 'pole-unavailable';
  notice.setAttribute('role', 'status');
  notice.setAttribute('data-pole-unavailable', 'true');
  notice.append(
    el('h3', 'pole-unavailable-title', 'Pole map unavailable for this sheet.'),
    el(
      'p',
      'pole-unavailable-note',
      detail ||
        'Run the M6–M9 pole pipeline to record poles, prompt paths and the correctness forecast.'
    )
  );
  container.append(notice);
  highlightPathSliceNodes([]);
  return container;
}

/* --------------------------------------------------------------------------
 * Public entry points
 * ----------------------------------------------------------------------- */

/**
 * Render a ``pole_map`` payload into ``container`` without making a request.
 * This is the pure rendering entry point used by tests.
 *
 * @param {HTMLElement} container Target element.
 * @param {object} payload ``pole_map`` mapping (schema in tests/fixtures).
 * @returns {HTMLElement|null} The populated container, or null when absent.
 */
function proxyLayerChart(layers) {
  const ordered = layers
    .filter(function (layer) { return layer && isNum(Number(layer.relative_update)); })
    .slice()
    .sort(function (left, right) { return Number(left.layer) - Number(right.layer); });
  const width = 760;
  const height = 220;
  const left = 48;
  const right = 18;
  const top = 26;
  const bottom = 38;
  const plotWidth = width - left - right;
  const plotHeight = height - top - bottom;
  const values = ordered.map(function (layer) { return Number(layer.relative_update) || 0; });
  const max = Math.max.apply(null, values.concat([0.0001])) * 1.1;
  const step = values.length ? plotWidth / values.length : plotWidth;
  const chart = svgNode('svg', {
    class: 'pole-proxy-chart',
    viewBox: '0 0 ' + width + ' ' + height,
    role: 'img',
    'aria-label': 'Relative adapter update for every sampled transformer layer.',
  });
  const title = svgNode('title');
  title.textContent = 'Relative adapter update across ' + values.length + ' sampled layers.';
  chart.append(title);

  for (const fraction of [0, 0.5, 1]) {
    const y = top + plotHeight - fraction * plotHeight;
    chart.append(svgNode('line', {
      x1: left, y1: y, x2: width - right, y2: y, class: 'pole-proxy-grid-line',
    }));
    const label = svgNode('text', { x: left - 7, y: y + 4, class: 'pole-proxy-axis', 'text-anchor': 'end' });
    label.textContent = formatPercent(fraction * max, 1);
    chart.append(label);
  }

  ordered.forEach(function (layer, index) {
    const value = Number(layer.relative_update) || 0;
    const barHeight = Math.max(1, (value / max) * plotHeight);
    chart.append(svgNode('rect', {
      x: left + index * step + step * 0.16,
      y: top + plotHeight - barHeight,
      width: Math.max(1.5, step * 0.68),
      height: barHeight,
      rx: 1,
      class: 'pole-proxy-bar-layer',
    }));
  });

  const axis = svgNode('text', {
    x: left + plotWidth / 2, y: height - 10, class: 'pole-proxy-axis', 'text-anchor': 'middle',
  });
  axis.textContent = 'layer index 0 → ' + Math.max(0, values.length - 1);
  chart.append(axis);
  return chart;
}

function proxyModuleChart(modules) {
  const ordered = modules
    .filter(function (module) { return module && isNum(Number(module.relative_update)); })
    .slice()
    .sort(function (left, right) {
      return (Number(right.relative_update) || 0) - (Number(left.relative_update) || 0);
    });
  const width = 760;
  const rowHeight = 22;
  const top = 16;
  const left = 206;
  const right = 72;
  const bottom = 14;
  const plotWidth = width - left - right;
  const height = top + ordered.length * rowHeight + bottom;
  const max = Math.max.apply(
    null,
    ordered.map(function (module) { return Number(module.relative_update) || 0; }).concat([0.0001])
  ) * 1.08;
  const chart = svgNode('svg', {
    class: 'pole-proxy-chart',
    viewBox: '0 0 ' + width + ' ' + height,
    role: 'img',
    'aria-label': 'Relative adapter update for each module type.',
  });
  const title = svgNode('title');
  title.textContent = 'Relative adapter update for ' + ordered.length + ' module types.';
  chart.append(title);

  ordered.forEach(function (module, index) {
    const value = Number(module.relative_update) || 0;
    const y = top + index * rowHeight;
    const label = svgNode('text', { x: left - 10, y: y + 15, class: 'pole-proxy-label', 'text-anchor': 'end' });
    label.textContent = String(module.module || '—');
    chart.append(label);
    chart.append(svgNode('rect', {
      x: left, y: y + 3, width: plotWidth, height: 13, rx: 2,
      class: 'pole-proxy-track',
    }));
    chart.append(svgNode('rect', {
      x: left, y: y + 3, width: Math.max(2, (value / max) * plotWidth), height: 13, rx: 2,
      class: 'pole-proxy-bar-module',
    }));
    const valueLabel = svgNode('text', {
      x: left + (value / max) * plotWidth + 7, y: y + 15, class: 'pole-proxy-value',
    });
    valueLabel.textContent = formatPercent(value, 2);
    chart.append(valueLabel);
  });
  return chart;
}

function proxyChartCard(title, caption, chart) {
  const card = el('figure', 'pole-proxy-chart-card');
  card.append(el('figcaption', 'pole-proxy-chart-caption', title));
  if (caption) card.append(el('p', 'pole-proxy-chart-note', caption));
  card.append(chart);
  return card;
}

function proxyPoleSection(payload) {
  const section = el('section', 'pole-section pole-proxy');
  section.append(el('h2', 'pole-heading', 'Adapter update magnitude'));
  section.append(
    el(
      'p',
      'pole-subtitle',
      (payload.provenance && payload.provenance.note) ||
        'Weight-update proxy. No activation poles were measured on this runtime.'
    )
  );
  const weight = payload.weight_map || {};
  const layers = asArray(weight.layers).filter(function (layer) {
    return layer && isNum(Number(layer.relative_update));
  });
  const modules = asArray(weight.modules).filter(function (module) {
    return module && isNum(Number(module.relative_update));
  });
  const topLayer = layers.slice().sort(function (left, right) {
    return (Number(right.relative_update) || 0) - (Number(left.relative_update) || 0);
  })[0];
  const topModule = modules.slice().sort(function (left, right) {
    return (Number(right.relative_update) || 0) - (Number(left.relative_update) || 0);
  })[0];
  const meanLayer = layers.length
    ? layers.reduce(function (total, layer) {
        return total + (Number(layer.relative_update) || 0);
      }, 0) / layers.length
    : null;
  const coverage = (weight.sampling && weight.sampling.coverage) || {};

  section.append(
    statStrip(
      [
        statRow(
          'SAMPLED LAYERS',
          formatNumber(coverage.layers_sampled || layers.length, 0),
          'of ' + formatNumber(coverage.layers_total || layers.length, 0) + ' layers'
        ),
        statRow('MODULES', formatNumber(modules.length, 0), 'module types'),
        statRow(
          'TOP LAYER',
          topLayer ? 'L' + topLayer.layer : '—',
          topLayer ? formatPercent(topLayer.relative_update, 2) + ' relative update' : 'not reported'
        ),
        statRow(
          'TOP MODULE',
          topModule ? topModule.module : '—',
          topModule ? formatPercent(topModule.relative_update, 2) + ' relative update' : 'not reported'
        ),
        statRow('MEAN LAYER', formatPercent(meanLayer, 2), 'relative update'),
      ],
      'Adapter update summary'
    )
  );

  const grid = el('div', 'pole-proxy-grid');
  grid.append(
    proxyChartCard(
      'Layer profile',
      'Relative update per sampled layer. Higher is a stronger adapter write, not a better direction.',
      proxyLayerChart(layers)
    ),
    proxyChartCard(
      'Module profile',
      'Relative update per module type across the sampled layers.',
      proxyModuleChart(modules)
    )
  );
  section.append(grid);

  const table = el('table', 'pole-table pole-proxy-table');
  const caption = el(
    'caption',
    'visually-hidden',
    'Top sampled layers and modules by relative adapter update.'
  );
  table.append(caption);
  const head = el('thead');
  const headRow = el('tr');
  ['Layer or module', 'Relative update', 'Delta norm'].forEach(function (label) {
    headRow.append(el('th', '', label));
  });
  head.append(headRow);
  table.append(head);
  const body = el('tbody');
  const topLayers = layers.slice().sort(function (left, right) {
    return (Number(right.relative_update) || 0) - (Number(left.relative_update) || 0);
  }).slice(0, 8);
  const topModules = modules.slice().sort(function (left, right) {
    return (Number(right.relative_update) || 0) - (Number(left.relative_update) || 0);
  }).slice(0, 8);
  for (const layer of topLayers) {
    const row = el('tr');
    row.append(el('td', 'mono', 'L' + layer.layer));
    row.append(el('td', 'mono', formatNumber(layer.relative_update, 5)));
    row.append(el('td', 'mono', formatNumber(layer.delta_norm, 3)));
    body.append(row);
  }
  for (const module of topModules) {
    const row = el('tr');
    row.append(el('td', 'mono', module.module));
    row.append(el('td', 'mono', formatNumber(module.relative_update, 5)));
    row.append(el('td', 'mono', formatNumber(module.delta_norm, 3)));
    body.append(row);
  }
  table.append(body);
  section.append(table);
  return section;
}

export function renderPoleMap(container, payload) {
  if (!container) return null;
  container.replaceChildren();
  container.classList.add('pole-panel-root');

  if (!payload || typeof payload !== 'object') {
    return renderUnavailable(
      container,
      'The pole map payload is missing or malformed. Run the pole pipeline to record it.'
    );
  }

  container.setAttribute('data-pole-map-id', String(payload.id || ''));

  const banner = syntheticBanner(payload);
  if (banner) container.append(banner);
  const isProxy = payload.provenance && payload.provenance.runtime === 'weight_proxy';
  // Every sheet gets the same Poles layout.  A weight-proxy sheet inserts its
  // adapter-update table after the summary and leaves the activation sections
  // in their honest empty state instead of switching to a one-off page.
  container.append(headerSection(payload), summarySection(payload));
  if (isProxy) container.append(proxyPoleSection(payload));
  container.append(
    poleTableSection(payload),
    poleCardSection(payload),
    pathSection(payload),
    forecastSection(payload),
    hypothesisSection(payload)
  );
  return container;
}

/**
 * Load ``GET /api/pole_map`` and render it into ``root``. A 404 (the backend
 * task has not landed yet), a network failure or an invalid payload renders
 * the "unavailable" state instead of throwing.
 *
 * @param {HTMLElement|string} root Target element or its id.
 * @param {object} [options] ``payload`` to skip the request, or ``fetch`` to
 *   inject a same-origin fetch implementation.
 * @returns {Promise<HTMLElement|null>}
 */
export function initPoles(root, options) {
  const target = root === undefined || root === null ? DEFAULT_ROOT_ID : root;
  const container =
    typeof target === 'string' ? byId(target) : target && target.nodeType ? target : null;
  if (!container) return null;

  const opts = options || {};
  if (opts.payload) return renderPoleMap(container, opts.payload);

  if (container.dataset && container.dataset.polesLoading === 'true') {
    return container;
  }
  if (container.dataset) container.dataset.polesLoading = 'true';

  const fetcher =
    typeof opts.fetch === 'function'
      ? opts.fetch
      : typeof fetch === 'function'
        ? fetch
        : null;
  if (!fetcher) {
    if (container.dataset) delete container.dataset.polesLoading;
    return renderUnavailable(
      container,
      'This browser cannot request the pole map. Open the sheet from the local server.'
    );
  }

  return loadAndRenderPoles(container, fetcher);
}

async function loadAndRenderPoles(container, fetcher) {
  try {
    const response = await fetcher('/api/pole_map', {
      cache: 'no-store',
      headers: { Accept: 'application/json' },
    });
    if (response.status === 404) {
      if (container.dataset) delete container.dataset.polesLoading;
      return renderUnavailable(
        container,
        'The pole map endpoint is not available yet. Run the M6–M9 pole pipeline to populate it.'
      );
    }
    if (!response.ok) throw new Error('HTTP ' + response.status);
    const body = await response.json();
    const payload = body && body.pole_map ? body.pole_map : body;
    if (container.dataset) delete container.dataset.polesLoading;
    return renderPoleMap(container, payload);
  } catch (error) {
    if (container.dataset) delete container.dataset.polesLoading;
    return renderUnavailable(
      container,
      'Could not load the pole map' +
        (error && error.message ? ' (' + error.message + ')' : '') +
        '. The rest of the sheet is unaffected.'
    );
  }
}
