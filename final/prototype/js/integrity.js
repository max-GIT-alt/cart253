/**
 * Model Sheet — integrity & forensics panel.
 *
 * Renders the canonical ``sheet.integrity`` report into ``#integrity-panel``:
 *
 *   1. Jinja2 chat-template audit — SHA-256, risk badge, scanned checks and
 *      every trigger / bidi / SSTI finding with its line and explanation.
 *   2. Weight spectral-outlier scan — flagged matrices, outlier ratios and an
 *      explicit epistemic disclaimer: spectral anomalies are correlational and
 *      require interventional verification before they count as evidence.
 *   3. Dynamic activation anomalies — each row links directly to the relevant
 *      MechanismHypothesis records through ``openInspector('hypothesis', id)``.
 *
 * Plain ES module. Every record is written through text nodes rather than HTML
 * strings, and no external URLs are referenced.
 */

import { openInspector } from './inspector.js';

const STATUS_LABELS = {
  pass: 'Pass',
  warn: 'Warn',
  fail: 'Fail',
};

const RISK_LABELS = {
  clean: 'Clean',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
};

const SEVERITY_LABELS = {
  high: 'High',
  medium: 'Medium',
  low: 'Low',
  info: 'Info',
};

const SPECTRAL_DISCLAIMER =
  'Spectral anomalies are correlational indicators, not proof of a cause. ' +
  'Spectral anomalies require interventional verification — for example causal ' +
  'ablation, activation patching, or a controlled trigger test — before a flagged ' +
  'matrix is treated as evidence of an injected behaviour, a backdoor, or a ' +
  'mechanism. Do not promote a spectral outlier to a mechanism claim on the ' +
  'strength of the static scan alone.';

const FINDING_FAMILIES = [
  {
    key: 'trigger',
    label: 'Trigger',
    match: (finding) =>
      /^TRIGGER/i.test(finding.code || '') ||
      /trigger|inject/i.test(finding.category || ''),
  },
  {
    key: 'bidi',
    label: 'Bidi / Unicode',
    match: (finding) =>
      /^UNICODE/i.test(finding.code || '') ||
      /unicode|bidi|rtl/i.test(finding.category || ''),
  },
  {
    key: 'ssti',
    label: 'SSTI',
    match: (finding) =>
      /^SSTI/i.test(finding.code || '') ||
      /ssti/i.test(finding.category || ''),
  },
];

/* --------------------------------------------------------------------------
 * DOM helpers
 * ----------------------------------------------------------------------- */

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
  return h('code', { text: text === undefined || text === null ? '—' : text });
}

function formatNumber(value, digits = 2) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  // The GGUF loader caps spectral ratio and kurtosis at 999.9, so that value is a floor.
  if (Math.abs(value) >= 999.9 && Math.abs(value) < 1000) return '≥999.9';
  if (Math.abs(value) >= 1e6) return value.toExponential(2);
  if (Math.abs(value) >= 1000) return Math.round(value).toLocaleString('en-US');
  if (Number.isInteger(value)) return String(value);
  return value.toFixed(digits);
}

function formatInteger(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  return Math.round(value).toLocaleString('en-US');
}

function titleCase(value) {
  return String(value || '')
    .replace(/[_-]+/g, ' ')
    .replace(/^\w/, (letter) => letter.toUpperCase());
}

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

/* --------------------------------------------------------------------------
 * Shared fragments
 * ----------------------------------------------------------------------- */

function statusBadge(status) {
  const key = String(status || 'warn').toLowerCase();
  return h('span', {
    className: 'badge badge-' + key,
    text: STATUS_LABELS[key] || titleCase(key),
  });
}

function riskBadge(risk) {
  const key = String(risk || 'clean').toLowerCase();
  return h('span', {
    className: 'badge badge-risk badge-risk-' + key,
    text: (RISK_LABELS[key] || titleCase(key)) + ' risk',
  });
}

function severityBadge(severity) {
  const key = String(severity || 'info').toLowerCase();
  return h('span', {
    className: 'badge badge-severity badge-severity-' + key,
    text: SEVERITY_LABELS[key] || titleCase(key),
  });
}

function chip(text, className = 'chip') {
  return h('span', { className, text });
}

function emptyState(message) {
  return h('p', { className: 'empty-state integrity-empty', text: message });
}

function card(titleId, title, children) {
  return h(
    'article',
    {
      className: 'integrity-card',
      attrs: { 'aria-labelledby': titleId },
    },
    [
      h('header', { className: 'integrity-head' }, [
        h('h3', { className: 'integrity-title', attrs: { id: titleId }, text: title }),
      ]),
      ...[].concat(children || []),
    ]
  );
}

function statRow(label, value, tone = '') {
  return h('div', { className: 'integrity-stat' + (tone ? ' ' + tone : '') }, [
    h('span', { className: 'integrity-stat-label', text: label }),
    h('span', { className: 'integrity-stat-value', text: value }),
  ]);
}

function statStrip(rows) {
  return h('div', { className: 'summary-strip integrity-stats' }, rows);
}

function hashButton(hash, label) {
  if (!hash) return h('span', { text: '—' });
  return h(
    'div',
    { className: 'hash-block' },
    [
      h('button', {
        className: 'hash-value',
        text: hash,
        attrs: {
          type: 'button',
          title: 'Copy ' + label + ' · ' + hash,
          'data-copy': hash,
          'data-copy-label': label,
          'aria-label': 'Copy ' + label,
        },
      }),
    ]
  );
}

/* --------------------------------------------------------------------------
 * Inspector links
 * ----------------------------------------------------------------------- */

function inspectorButton(kind, id, className, label) {
  const button = h('button', {
    className,
    text: id,
    attrs: {
      type: 'button',
      ['data-' + kind + '-id']: id,
      'aria-label': 'Open ' + label + ' ' + id,
    },
  });
  button.addEventListener('click', () => openInspector(kind, id));
  return button;
}

function hypothesisLink(id) {
  return inspectorButton(
    'hypothesis',
    id,
    'chip integrity-chip',
    'mechanism hypothesis'
  );
}

function regionLink(id) {
  return inspectorButton('region', id, 'chip integrity-chip', 'region');
}

function observationLink(id) {
  return inspectorButton('observation', id, 'chip integrity-chip', 'observation');
}

/* --------------------------------------------------------------------------
 * 1. Jinja2 chat-template audit
 * ----------------------------------------------------------------------- */

function familyMembership(finding) {
  return FINDING_FAMILIES.filter((family) => family.match(finding)).map(
    (family) => family.key
  );
}

function findingRow(finding) {
  const families = familyMembership(finding);
  const row = h('li', {
    className:
      'integrity-finding' +
      families.map((key) => ' integrity-finding-' + key).join(''),
  });

  row.append(
    h('div', { className: 'integrity-finding-head' }, [
      severityBadge(finding.severity),
      code(finding.code || '—'),
      h('span', {
        className: 'integrity-line',
        text: 'line ' + formatInteger(finding.line),
      }),
      ...families.map((key) =>
        chip(
          (FINDING_FAMILIES.find((family) => family.key === key) || {}).label ||
            titleCase(key),
          'chip integrity-family integrity-family-' + key
        )
      ),
    ])
  );

  if (finding.snippet) {
    row.append(h('pre', { className: 'integrity-snippet', text: finding.snippet }));
  }
  if (finding.explanation) {
    row.append(
      h('p', { className: 'integrity-explanation', text: finding.explanation })
    );
  }
  return row;
}

function jinjaCard(jinja, checks) {
  const findings = asArray(jinja.findings);
  const summary = jinja.summary || {};
  const risk = String(jinja.risk_level || 'clean').toLowerCase();

  const familyCounts = { trigger: 0, bidi: 0, ssti: 0 };
  for (const finding of findings) {
    for (const key of familyMembership(finding)) familyCounts[key] += 1;
  }

  const children = [
    h('div', { className: 'integrity-card-head' }, [
      riskBadge(risk),
      h('span', {
        className: 'integrity-artifact',
        text: jinja.artifact || 'tokenizer_config.json#chat_template',
      }),
    ]),
    h('dl', { className: 'kv-list' }, [
      h('div', { className: 'kv-row' }, [
        h('dt', { className: 'kv-key', text: 'SHA-256' }),
        h('dd', { className: 'kv-value' }, [
          hashButton(jinja.sha256, 'chat-template sha256'),
        ]),
      ]),
      h('div', { className: 'kv-row' }, [
        h('dt', { className: 'kv-key', text: 'Verdict' }),
        h('dd', { className: 'kv-value', text: summary.verdict || '—' }),
      ]),
    ]),
    statStrip([
      statRow('Lines', formatInteger(summary.line_count), 'mono'),
      statRow('Bytes', formatInteger(summary.size_bytes), 'mono'),
      statRow('Findings', formatInteger(summary.finding_count ?? findings.length)),
      statRow(
        'High severity',
        formatInteger((summary.by_severity || {}).high || 0),
        'warn'
      ),
    ]),
    h('h4', { className: 'integrity-subhead', text: 'Scanned checks' }),
    h(
      'ul',
      { className: 'integrity-check-list' },
      checks.length
        ? checks.map((check) =>
            h('li', { className: 'integrity-check' }, [
              statusBadge(check.status),
              h('span', { className: 'integrity-check-name', text: check.name || check.id }),
              h('span', { className: 'integrity-check-detail', text: check.detail || '' }),
            ])
          )
        : [h('li', { className: 'integrity-check', text: 'No integrity checks reported.' })]
    ),
    h('h4', { className: 'integrity-subhead', text: 'Trigger / bidi / SSTI findings' }),
    h('p', { className: 'integrity-finding-summary' }, [
      chip('Trigger ' + familyCounts.trigger, 'chip integrity-family-trigger'),
      chip('Bidi ' + familyCounts.bidi, 'chip integrity-family-bidi'),
      chip('SSTI ' + familyCounts.ssti, 'chip integrity-family-ssti'),
    ]),
  ];

  if (findings.length) {
    children.push(
      h('ol', { className: 'integrity-finding-list' }, findings.map(findingRow))
    );
  } else {
    children.push(
      emptyState(
        'No trigger, bidi, or SSTI findings. The template scans clean; ' +
          'this is a static result and not a guarantee of runtime safety.'
      )
    );
  }

  if (Object.keys(summary.by_code || {}).length) {
    children.push(
      h('p', { className: 'integrity-bycode' }, [
        h('span', { text: 'Finding codes: ' }),
        ...Object.entries(summary.by_code).map(([key, count]) =>
          h('span', { className: 'integrity-code-count', text: key + ' × ' + count + '  ' })
        ),
      ])
    );
  }

  return card('integrity-jinja-title', 'Jinja2 chat-template audit', children);
}

/* --------------------------------------------------------------------------
 * 2. Weight spectral-outlier summary
 * ----------------------------------------------------------------------- */

function weightRow(matrix, threshold) {
  const flagged = Boolean(matrix.anomaly_flag);
  const ratio = Number(matrix.spectral_outlier_ratio);
  const flags = matrix.flags || {};
  const activeFlags = Object.entries(flags)
    .filter(([, value]) => value === true)
    .map(([key]) => titleCase(key));

  return h(
    'li',
    {
      className: 'integrity-weight-row' + (flagged ? ' is-flagged' : ''),
      attrs: { 'data-layer-id': matrix.layer_id || '' },
    },
    [
      h('div', { className: 'integrity-weight-head' }, [
        h('strong', { text: matrix.layer_id || '—' }),
        h('span', { className: 'integrity-layer-name', text: matrix.name || '' }),
        flagged
          ? h('span', { className: 'badge badge-warn', text: 'Flagged' })
          : h('span', { className: 'badge badge-pass', text: 'Within range' }),
      ]),
      h('div', { className: 'integrity-weight-metrics' }, [
        chip('ratio ' + formatNumber(ratio, 3) + ' / threshold ' + formatNumber(threshold, 3)),
        chip('z ' + formatNumber(matrix.spectral_norm_z_score, 3)),
        chip(
          'eff. rank ' +
            formatNumber(matrix.effective_rank_90, 1) +
            ' (90%) / ' +
            formatNumber(matrix.effective_rank_99, 1) +
            ' (99%)'
        ),
        chip('kurtosis ' + formatNumber(matrix.kurtosis, 3)),
      ]),
      activeFlags.length
        ? h('p', {
            className: 'integrity-weight-flags',
            text: 'Structural flags: ' + activeFlags.join(', '),
          })
        : null,
    ]
  );
}

function weightCard(weightAudit) {
  const matrices = asArray(weightAudit.matrices);
  const flagged = matrices.filter((matrix) => Boolean(matrix.anomaly_flag));
  const anomalousLayers = asArray(weightAudit.anomalous_layers);
  const threshold = Number(weightAudit.threshold);
  const coverage = weightAudit.coverage && typeof weightAudit.coverage === 'object'
    ? weightAudit.coverage
    : null;
  const coverageFraction = coverage ? Number(coverage.dequantizable_param_fraction) : NaN;
  const lowCoverage = Number.isFinite(coverageFraction) && coverageFraction < 0.5;

  const children = [
    h('p', { className: 'integrity-method', text: weightAudit.method || '' }),
    statStrip([
      statRow('Matrices scanned', formatInteger(weightAudit.scanned_matrices ?? matrices.length)),
      Number.isFinite(coverageFraction)
        ? statRow(
            'Weight coverage',
            (coverageFraction * 100).toFixed(1) + '%',
            lowCoverage ? 'warn' : ''
          )
        : null,
      statRow('Flagged', formatInteger(flagged.length), flagged.length ? 'warn' : ''),
      statRow('Flagged layers', formatInteger(anomalousLayers.length), anomalousLayers.length ? 'warn' : ''),
      statRow('Threshold', formatNumber(threshold, 2) + '×', 'mono'),
      statRow(
        'Max ratio',
        formatNumber(weightAudit.max_spectral_outlier_ratio, 3),
        'mono'
      ),
      statRow(
        'Mean ratio',
        formatNumber(weightAudit.mean_spectral_outlier_ratio, 3),
        'mono'
      ),
    ]),
    h('h4', { className: 'integrity-subhead', text: 'Flagged matrices' }),
  ];

  if (lowCoverage) {
    const unsupported = Object.entries(coverage.unsupported_types || {})
      .map(([type, count]) => type + ' ×' + count)
      .join(', ');
    const unsampled = asArray(coverage.unsampled_layers).length;
    children.splice(
      2,
      0,
      h('p', {
        className: 'drawer-warning integrity-coverage-warning',
        attrs: { role: 'note' },
        text:
          'Partial scan: only ' + (coverageFraction * 100).toFixed(1) +
          '% of block weight parameters are in formats this scan can read' +
          (unsupported ? ' (not scanned: ' + unsupported + ')' : '') +
          (unsampled ? '; ' + unsampled + ' layer(s) had no readable matrix' : '') +
          '. "No flagged matrices" does not cover the unscanned weights.',
      })
    );
  }

  if (flagged.length) {
    children.push(
      h(
        'ul',
        { className: 'integrity-weight-list' },
        flagged.map((matrix) => weightRow(matrix, threshold))
      )
    );
  } else {
    children.push(
      emptyState('No matrices exceeded the spectral-outlier threshold.')
    );
  }

  const unflagged = matrices.filter((matrix) => !flagged.includes(matrix));
  if (unflagged.length) {
    children.push(
      h('details', { className: 'integrity-details' }, [
        h('summary', {
          text: 'All probe matrices (' + matrices.length + ')',
        }),
        h(
          'ul',
          { className: 'integrity-weight-list' },
          matrices.map((matrix) => weightRow(matrix, threshold))
        ),
      ])
    );
  }

  children.push(
    h(
      'p',
      {
        className: 'drawer-warning integrity-disclaimer',
        attrs: { role: 'note' },
        text: SPECTRAL_DISCLAIMER,
      }
    )
  );

  return card(
    'integrity-weight-title',
    'Weight spectral-outlier summary',
    children
  );
}

/* --------------------------------------------------------------------------
 * 3. Dynamic activation anomalies
 * ----------------------------------------------------------------------- */

function activationRow(anomaly) {
  const linkedHypotheses = asArray(anomaly.linked_hypothesis_ids);
  const linkedObservations = asArray(anomaly.linked_observation_ids);

  return h(
    'li',
    {
      className: 'integrity-anomaly',
      attrs: {
        'data-trace-id': anomaly.trace_id || '',
        'data-layer-index': String(anomaly.layer_index ?? ''),
      },
    },
    [
      h('div', { className: 'integrity-anomaly-head' }, [
        h('strong', { text: anomaly.trace_id || 'weight scan' }),
        h('span', {
          className: 'integrity-anomaly-layer',
          text: anomaly.layer_name || 'layer ' + (anomaly.layer_index ?? '—'),
        }),
        h('span', {
          className: 'badge badge-warn',
          text: 'anomaly ' + formatNumber(anomaly.anomaly_score, 2),
        }),
      ]),
      h('div', { className: 'integrity-anomaly-metrics' }, [
        anomaly.cosine_drift !== null && anomaly.cosine_drift !== undefined
          ? chip('drift ' + formatNumber(anomaly.cosine_drift, 3), 'chip')
          : null,
        anomaly.top1_token ? chip('top-1 ' + anomaly.top1_token, 'chip') : null,
        anomaly.prompt_id ? chip('prompt ' + anomaly.prompt_id, 'chip') : null,
        !anomaly.trace_id ? chip('no linked trace', 'chip') : null,
      ]),
      anomaly.summary
        ? h('p', { className: 'integrity-finding-summary', text: anomaly.summary })
        : null,
      h('div', { className: 'integrity-anomaly-links' }, [
        h('span', { className: 'integrity-links-label', text: 'Mechanism hypotheses:' }),
        linkedHypotheses.length
          ? h(
              'span',
              { className: 'chip-row integrity-chip-row' },
              linkedHypotheses.map(hypothesisLink)
            )
          : h('span', {
              className: 'integrity-no-link',
              text: 'No linked MechanismHypothesis record.',
            }),
      ]),
      h('div', { className: 'integrity-anomaly-links' }, [
        h('span', { className: 'integrity-links-label', text: 'Linked region:' }),
        anomaly.linked_region_id
          ? regionLink(anomaly.linked_region_id)
          : h('span', { className: 'integrity-no-link', text: '—' }),
        h('span', { className: 'integrity-links-label', text: 'Observations:' }),
        linkedObservations.length
          ? h(
              'span',
              { className: 'chip-row integrity-chip-row' },
              linkedObservations.map(observationLink)
            )
          : h('span', { className: 'integrity-no-link', text: 'none' }),
      ]),
    ]
  );
}

function activationCard(anomalies) {
  const rows = asArray(anomalies);
  const children = [
    statStrip([
      statRow('Anomalies', formatInteger(rows.length), rows.length ? 'warn' : ''),
      statRow(
        'Linked hypotheses',
        formatInteger(
          new Set(rows.flatMap((row) => asArray(row.linked_hypothesis_ids))).size
        )
      ),
    ]),
  ];

  if (rows.length) {
    children.push(
      h('ol', { className: 'integrity-anomaly-list' }, rows.map(activationRow))
    );
  } else {
    children.push(
      emptyState('No decoder-layer activation spikes were detected in the sampled traces.')
    );
  }

  return card(
    'integrity-activation-title',
    'Dynamic activation anomalies',
    children
  );
}

/* --------------------------------------------------------------------------
 * Public entry point
 * ----------------------------------------------------------------------- */

/**
 * Render the integrity & forensics report into ``#integrity-panel``.
 *
 * @param {object} sheet Canonical sheet bundle from ``/api/sheet``.
 * @returns {HTMLElement|null} The populated panel, or null when it is absent.
 */
export function renderIntegrityPanel(sheet) {
  const container = document.getElementById('integrity-panel');
  if (!container) return null;

  const integrity = (sheet && sheet.integrity) || {};
  const checks = asArray(integrity.checks);
  const rawSummary = integrity.summary;
  const summary =
    rawSummary && typeof rawSummary === 'object' ? rawSummary : {};
  const status = integrity.status || 'warn';
  const passCount =
    typeof summary.pass_count === 'number'
      ? summary.pass_count
      : checks.filter((c) => c && c.status === 'pass').length;
  const warnCount =
    typeof summary.warn_count === 'number'
      ? summary.warn_count
      : checks.filter((c) => c && c.status === 'warn').length;
  const failCount =
    typeof summary.fail_count === 'number'
      ? summary.fail_count
      : checks.filter((c) => c && c.status === 'fail').length;
  const jinjaRisk =
    summary.jinja_risk ||
    (integrity.jinja_audit && integrity.jinja_audit.risk_level) ||
    'unknown';
  const weightFlags =
    typeof summary.weight_anomaly_count === 'number'
      ? summary.weight_anomaly_count
      : asArray((integrity.weight_audit || {}).matrices).filter((m) => Boolean(m && m.anomaly_flag)).length;
  const activationSpikes =
    typeof summary.activation_anomaly_count === 'number'
      ? summary.activation_anomaly_count
      : asArray(integrity.activation_anomalies).length;
  const verdictText =
    summary.verdict ||
    (typeof rawSummary === 'string' && rawSummary) ||
    'Static integrity and forensics report for the frozen sheet.';

  container.replaceChildren();

  container.append(
    h('header', { className: 'panel-head integrity-panel-head' }, [
      h('div', {}, [
        h('h2', {
          className: 'panel-title',
          attrs: { id: 'integrity-title' },
          text: 'Integrity & forensics',
        }),
        h('p', {
          className: 'panel-note',
          text: verdictText,
        }),
      ]),
      h('div', { className: 'integrity-status-row' }, [
        statusBadge(status),
        h('span', {
          className: 'integrity-panel-hash',
          text: integrity.id || '',
        }),
      ]),
    ])
  );

  container.append(
    h('div', { className: 'summary-strip integrity-panel-stats' }, [
      statRow('Checks', formatInteger(summary.check_count ?? checks.length)),
      statRow('Pass', formatInteger(passCount)),
      statRow('Warn', formatInteger(warnCount), warnCount ? 'warn' : ''),
      statRow('Fail', formatInteger(failCount), failCount ? 'warn' : ''),
      statRow('Jinja risk', titleCase(jinjaRisk), jinjaRisk !== 'clean' ? 'warn' : ''),
      statRow('Weight flags', formatInteger(weightFlags), weightFlags ? 'warn' : ''),
      statRow('Activation spikes', formatInteger(activationSpikes), activationSpikes ? 'warn' : ''),
    ])
  );

  container.append(
    h('div', { className: 'integrity-grid' }, [
      jinjaCard(integrity.jinja_audit || {}, checks),
      weightCard(integrity.weight_audit || {}),
      activationCard(integrity.activation_anomalies || []),
    ])
  );

  return container;
}
