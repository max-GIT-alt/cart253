/**
 * What external access can and cannot measure.
 *
 * A remote sheet (Hub tensor headers, HTTP-Range weight samples, API
 * replies) never runs the model itself, so nothing that reads, ablates or
 * steers activations inside a forward pass can be measured -- even for an
 * open-weights model, until the weights are loaded on hardware you control.
 * The sheet states its access in `model.access`; this module turns it into a
 * capability table (Overview) and a notice on every tab it affects.  Tabs
 * whose content would be demo-template data are hidden behind the notice.
 */

const LEVELS = [
  ['weight_headers', 'Tensor headers', 'names, shapes and dtypes of every tensor'],
  ['weight_samples', 'Sampled weight bytes', 'a few rows of each matrix, over HTTP Range'],
  ['api_outputs', 'API replies', 'generated text for prompts we send'],
  ['forward_pass_internals', 'Forward-pass internals', 'activations read or edited while the model runs'],
];

/** Features, the access level each needs, and how they read when missing. */
const FEATURES = [
  {
    id: 'architecture',
    label: 'Architecture and exact parameter count',
    needs: 'weight_headers',
    tab: 'Architecture',
  },
  {
    id: 'weights',
    label: 'Weight statistics (spectra, outliers)',
    needs: 'weight_samples',
    limited: 'sampled rows only, not whole matrices',
    tab: 'Layers, Integrity',
  },
  {
    id: 'template',
    label: 'Chat-template audit',
    needs: 'weight_headers',
    tab: 'Integrity',
  },
  {
    id: 'reliability',
    label: 'Reliability map, domain scores, calibration',
    needs: 'api_outputs',
    limited: 'which checkpoint the API serves is not verified',
    tab: 'Envelope & 3D Maps',
  },
  {
    id: 'utilization',
    label: 'How much of each layer is used',
    needs: 'forward_pass_internals',
    tab: 'Layers',
  },
  {
    id: 'trace',
    label: 'Per-layer activation trace (residual norm, logit lens)',
    needs: 'forward_pass_internals',
    tab: 'Trace',
  },
  {
    id: 'poles',
    label: 'Poles, neuron cards, prompt paths',
    needs: 'forward_pass_internals',
    tab: 'Poles',
  },
  {
    id: 'competency',
    label: 'Competency edge predicted from neurons',
    needs: 'forward_pass_internals',
    tab: 'Competency Edge',
  },
  {
    id: 'internal-observations',
    label: 'Activation and intervention observations',
    needs: 'forward_pass_internals',
    tab: 'Observations',
  },
  {
    id: 'causal',
    label: 'Causal tests (ablation, steering, patching)',
    needs: 'forward_pass_internals',
    tab: 'Mechanisms',
  },
];

/**
 * Per section: [feature ids, hide the section's content?, extra sentence].
 * Hidden sections would otherwise show demo-template data.
 */
const SECTIONS = {
  'trace-panel': [['trace'], true, 'The prompts and replies that were measured are on the Envelope and Observations tabs.'],
  'pole-panel': [['poles'], true, ''],
  'competency-panel': [
    ['competency'],
    true,
    'The behavioural side (accuracy against difficulty) is measured from API replies on the Envelope tab.',
  ],
  'layers-panel': [['utilization'], false, 'Parameter counts and attention roles in the table below are exact, from tensor headers.'],
  mechanisms: [
    ['causal'],
    false,
    'Hypotheses here rest on weight statistics and API behaviour only; none can be confirmed as a mechanism.',
  ],
  observations: [
    ['internal-observations'],
    false,
    'Those rows are kept as labelled placeholders; performance and calibration rows come from API replies.',
  ],
  envelope: [
    ['reliability'],
    false,
    'These cells are behaviour only: which internal parts produce an answer cannot be seen.',
  ],
};

function h(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}

/** The sheet's declared access, or null for local sheets (full access). */
export function accessProfile(sheet) {
  const access = sheet && sheet.model && sheet.model.access;
  if (!access || access.mode !== 'external' || !access.levels) return null;
  return access;
}

function status(access, feature) {
  if (!access.levels[feature.needs]) return 'impossible-or-missing';
  return feature.limited ? 'limited' : 'available';
}

function statusLabel(access, feature) {
  const value = status(access, feature);
  if (value === 'available') return ['Measured', 'access-ok'];
  if (value === 'limited') return ['Limited', 'access-limited'];
  if (feature.needs === 'forward_pass_internals') return ['Not possible with external access', 'access-no'];
  return ['Not collected for this sheet', 'access-missing'];
}

function weightsLine(access) {
  const bytes = Number(access.weights_bytes);
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  return ` For this model that means holding about ${Math.round(bytes / 1e9)} GB of weights (as stored) in accelerator memory with a runtime that exposes hooks.`;
}

function haveList(access) {
  const have = LEVELS.filter(([key]) => access.levels[key]).map(([, label]) =>
    label.startsWith('API') ? label : label[0].toLowerCase() + label.slice(1)
  );
  if (!have.length) return 'nothing';
  return have.length === 1 ? have[0] : have.slice(0, -1).join(', ') + ' and ' + have[have.length - 1];
}

function sizeClause(access) {
  const bytes = Number(access.weights_bytes);
  return Number.isFinite(bytes) && bytes > 0 ? ` (about ${Math.round(bytes / 1e9)} GB as stored)` : '';
}

function levelsStrip(access) {
  const strip = h('ul', 'access-levels');
  strip.setAttribute('aria-label', 'Access this sheet had');
  for (const [key, label] of LEVELS) {
    const ok = Boolean(access.levels[key]);
    const item = h('li', 'access-level ' + (ok ? 'access-ok' : 'access-no'), (ok ? '✓ ' : '✗ ') + label);
    strip.append(item);
  }
  return strip;
}

function notice(access, sectionId) {
  const [featureIds, , extra] = SECTIONS[sectionId];
  const features = FEATURES.filter((f) => featureIds.includes(f.id));
  const blocked = features.filter((f) => !access.levels[f.needs]);
  const box = h('div', 'access-notice' + (blocked.length ? ' access-notice-blocked' : ' access-notice-limited'));
  box.setAttribute('role', 'note');
  box.dataset.accessNotice = sectionId;
  if (blocked.length) {
    const white = blocked.some((f) => f.needs === 'forward_pass_internals');
    box.append(
      h('strong', 'access-notice-title', white ? 'Not possible with external access' : 'Not collected for this sheet'),
      h(
        'p',
        'access-notice-body',
        blocked.map((f) => f.label).join('; ') +
          (white
            ? ' needs activations from a forward pass on hardware you control. This sheet only had ' +
              haveList(access) +
              '. Open weights do not change that until they are loaded locally' +
              sizeClause(access) +
              '. See Overview for the full table.'
            : ': this access tier was not run.')
      )
    );
  } else {
    const limits = features.filter((f) => f.limited).map((f) => f.limited);
    box.append(
      h('strong', 'access-notice-title', 'External access: behaviour and weights only'),
      h('p', 'access-notice-body', limits.length ? 'Limits: ' + limits.join('; ') + '.' : '')
    );
  }
  if (extra) box.append(h('p', 'access-notice-body', extra));
  return box;
}

function capabilityCard(access) {
  const card = h('div', 'access-card');
  card.dataset.accessNotice = 'overview';
  card.append(
    h('h3', 'access-card-title', 'What this sheet can and cannot measure'),
    h(
      'p',
      'access-card-lede',
      'This model was read from outside: tensor headers and sampled weight bytes from the Hub, and replies from an API. ' +
        'Nothing ran the model on hardware we control, so anything that looks inside a forward pass is out of reach — ' +
        'open weights do not change that until they are loaded locally.' +
        weightsLine(access)
    ),
    levelsStrip(access)
  );
  const table = h('table', 'access-table');
  const head = h('tr');
  ['Measurement', 'Needs', 'This sheet', 'Tab'].forEach((t) => head.append(h('th', null, t)));
  const thead = h('thead');
  thead.append(head);
  const body = h('tbody');
  for (const feature of FEATURES) {
    const [label, cls] = statusLabel(access, feature);
    const need = LEVELS.find((l) => l[0] === feature.needs);
    const row = h('tr');
    const cell = h('td', 'access-status ' + cls, label);
    if (feature.limited && access.levels[feature.needs]) cell.title = feature.limited;
    row.append(
      h('td', null, feature.label),
      h('td', 'access-need', need ? need[1] : feature.needs),
      cell,
      h('td', 'access-tab', feature.tab)
    );
    body.append(row);
  }
  table.append(thead, body);
  card.append(table);
  return card;
}

/** Add (or clear, for local sheets) the access notices on every section. */
export function renderAccessNotices(sheet) {
  document.querySelectorAll('[data-access-notice]').forEach((node) => node.remove());
  document.querySelectorAll('.access-blocked').forEach((node) => node.classList.remove('access-blocked'));
  document.querySelectorAll('[data-access-hidden]').forEach((node) => {
    node.hidden = node.dataset.accessHidden === 'was-hidden';
    delete node.dataset.accessHidden;
  });
  const access = accessProfile(sheet);
  if (!access) return;

  for (const sectionId of Object.keys(SECTIONS)) {
    const section = document.getElementById(sectionId);
    if (!section) continue;
    const [, hide] = SECTIONS[sectionId];
    const box = notice(access, sectionId);
    const head = section.querySelector(':scope > .panel-head, :scope > .trace-head');
    if (head) head.after(box);
    else section.prepend(box);
    if (!hide) continue;
    section.classList.add('access-blocked');
    for (const child of Array.from(section.children)) {
      if (child === box || child === head || child.matches('.panel-head, .trace-head, .probe-placeholder-note')) continue;
      child.dataset.accessHidden = child.hidden ? 'was-hidden' : 'shown';
      child.hidden = true;
    }
  }

  const overview = document.getElementById('overview');
  if (overview) {
    const head = overview.querySelector(':scope > .panel-head');
    const card = capabilityCard(access);
    if (head) head.after(card);
    else overview.prepend(card);
  }
}
