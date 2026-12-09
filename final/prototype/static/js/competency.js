/**
 * Model Sheet — Competency Edge panel.
 *
 * Renders the canonical ``sheet.competency_map`` report (COMPETENCY_EDGE_PLAN
 * section 7) into ``#competency-content`` when present, falling back to
 * ``#competency-panel``:
 *
 *   1. a Go/No-Go summary strip — probe AUC vs the difficulty-only baseline,
 *      held-out domain edge MAE, GGUF transfer and M0 hook equivalence;
 *   2. per-domain competency curves — empirical accuracy points, the fitted
 *      logistic, the 0.70 threshold, the behavioral edge CI band and the two
 *      headline vertical markers (measured behavioural edge vs edge predicted
 *      from neurons), with keyboard-accessible domain filters;
 *   3. the candidate neuron cluster table — hypothesis / status badges, slice
 *      node chips, all five causal criteria plus transfer, the random-null
 *      p-value, a diffuse-circuit note and an inline effect-vs-size pruning
 *      curve;
 *   4. hashed evidence records for the activation statistics and intervention
 *      runs.
 *
 * Plain ES module: no imports, no network requests, no external assets. All
 * SVG is created through ``document.createElementNS`` and every record is
 * written through text nodes rather than HTML strings.
 */

const SVG_NS = 'http://www.w3.org/2000/svg';

/* Reliability threshold used across the sheet (see COMPETENCY_EDGE_PLAN §1). */
const EDGE_THRESHOLD = 0.7;

const DOMAIN_CHART_WIDTH = 460;
const DOMAIN_CHART_HEIGHT = 260;
const DOMAIN_CHART_MARGIN = { top: 16, right: 16, bottom: 32, left: 44 };

const PRUNING_WIDTH = 190;
const PRUNING_HEIGHT = 64;
const PRUNING_MARGIN = { top: 8, right: 8, bottom: 16, left: 28 };

const SCORE_ORDER = [
  ['prediction', 'Prediction'],
  ['necessity', 'Necessity'],
  ['sufficiency', 'Sufficiency'],
  ['specificity', 'Specificity'],
  ['stability', 'Stability'],
  ['transfer', 'Transfer'],
];

const STATUS_LABELS = {
  supported: 'Supported',
  refuted: 'Refuted',
  unresolved: 'Unresolved',
  not_found: 'Not found',
};

const HYPOTHESIS_LABELS = {
  H1: 'Domain capacity',
  H2: 'Edge estimator',
  H3: 'Abstention gate',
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

function svgEl(tag, attrs) {
  const node = document.createElementNS(SVG_NS, tag);
  const attributes = attrs || {};
  for (const key of Object.keys(attributes)) {
    const value = attributes[key];
    if (value === null || value === undefined || value === false) continue;
    node.setAttribute(key, String(value));
  }
  return node;
}

function svgTitle(text) {
  const title = svgEl('title');
  title.textContent = text;
  return title;
}

function isNum(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function clamp(value, low, high) {
  return Math.min(high, Math.max(low, value));
}

function asArray(value) {
  return Array.isArray(value) ? value : [];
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

function formatPercent(value, digits) {
  if (!isNum(value)) return '—';
  return (value * 100).toFixed(digits === undefined ? 1 : digits) + '%';
}

function formatInterval(interval) {
  if (!Array.isArray(interval) || interval.length < 2) return '—';
  if (!isNum(interval[0]) || !isNum(interval[1])) return '—';
  return '[' + formatNumber(interval[0], 3) + ', ' + formatNumber(interval[1], 3) + ']';
}

function titleCase(value) {
  return String(value || '')
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, function (letter) {
      return letter.toUpperCase();
    });
}

function sanitizeId(value) {
  return String(value === undefined || value === null ? 'item' : value).replace(
    /[^A-Za-z0-9_-]/g,
    '-'
  );
}

function shortHash(hash, length) {
  if (typeof hash !== 'string' || !hash) return '—';
  const size = length === undefined ? 12 : length;
  return hash.length > size ? hash.slice(0, size) + '…' : hash;
}

function emptyState(message) {
  return el('p', 'empty-state competency-empty', message);
}

/* --------------------------------------------------------------------------
 * Data accessors
 * ----------------------------------------------------------------------- */

function domainLabel(domain) {
  return titleCase(domain.domain || domain.id || 'domain');
}

function heldOutMae(cmap) {
  const summary = cmap.summary || {};
  if (isNum(summary.held_out_edge_mae)) return summary.held_out_edge_mae;
  const errors = asArray(cmap.domains)
    .filter(function (domain) {
      return domain && domain.is_held_out_domain;
    })
    .map(function (domain) {
      return isNum(domain.prediction_error) ? Math.abs(domain.prediction_error) : null;
    })
    .filter(isNum);
  if (!errors.length) return null;
  let total = 0;
  for (const error of errors) total += error;
  return total / errors.length;
}

function transferPassed(cmap) {
  const summary = cmap.summary || {};
  if (typeof summary.gguf_transfer_passed === 'boolean') {
    return summary.gguf_transfer_passed;
  }
  const scored = asArray(cmap.clusters).filter(function (cluster) {
    return cluster && cluster.scores;
  });
  if (!scored.length) return null;
  return scored.every(function (cluster) {
    return Number(cluster.scores.transfer) >= 0.5;
  });
}

function m0Passed(cmap) {
  const m0 = cmap.m0_hook_equivalence || {};
  return typeof m0.passed === 'boolean' ? m0.passed : null;
}

function goNoGoPassed(cmap) {
  const gate = cmap.go_no_go || {};
  return typeof gate.passed === 'boolean' ? gate.passed : null;
}

function provenanceRuntime(cmap) {
  const provenance = cmap.provenance || {};
  return String(provenance.runtime || '');
}

function isSyntheticMap(cmap) {
  return provenanceRuntime(cmap).toLowerCase().startsWith('synthetic');
}

function transferSimulated(cmap) {
  const summary = cmap.summary || {};
  const provenance = cmap.provenance || {};
  if (summary.gguf_transfer_simulated === true) return true;
  if (provenance.gguf_transfer === 'simulated') return true;
  return asArray(cmap.clusters).some(function (cluster) {
    return cluster && cluster.transfer_simulated === true;
  });
}

function provenanceBanner(cmap) {
  if (!isSyntheticMap(cmap)) return null;
  const provenance = cmap.provenance || {};
  const banner = el('div', 'competency-synthetic-banner');
  banner.id = 'competency-synthetic-banner';
  banner.setAttribute('role', 'note');
  banner.setAttribute('data-runtime', provenanceRuntime(cmap));
  banner.append(
    el(
      'strong',
      'competency-synthetic-title',
      'Synthetic runtime — planted mechanisms, no real model'
    ),
    el(
      'span',
      'competency-synthetic-note',
      provenance.note ||
        'Results on this sheet come from the synthetic runtime; they are not measurements on real weights.'
    )
  );
  return banner;
}

/* --------------------------------------------------------------------------
 * Shared badges / cards
 * ----------------------------------------------------------------------- */

function badge(text, className, ariaLabel) {
  const node = el('span', 'badge' + (className ? ' ' + className : ''), text);
  if (ariaLabel) node.setAttribute('aria-label', ariaLabel);
  return node;
}

function verdictBadge(passed, label) {
  if (passed === null || passed === undefined) {
    return badge('N/A', 'badge-unresolved', (label || 'Status') + ': not reported');
  }
  const word = passed ? 'PASS' : 'FAIL';
  return badge(
    word,
    passed ? 'badge-pass' : 'badge-fail',
    (label || 'Status') + ': ' + (passed ? 'pass' : 'fail')
  );
}

function statusBadge(status) {
  const key = String(status || 'unresolved').toLowerCase();
  return badge(
    STATUS_LABELS[key] || titleCase(key),
    'badge-' + key,
    'Cluster status: ' + (STATUS_LABELS[key] || titleCase(key))
  );
}

function hypothesisBadge(type) {
  const key = String(type || 'H1').toUpperCase();
  return badge(
    key,
    'badge-hypothesis badge-' + key.toLowerCase(),
    'Hypothesis ' + key + (HYPOTHESIS_LABELS[key] ? ': ' + HYPOTHESIS_LABELS[key] : '')
  );
}

function statRow(label, value, detail, modifier) {
  const row = el('div', 'integrity-stat competency-stat' + (modifier ? ' ' + modifier : ''));
  row.append(el('span', 'integrity-stat-label', label));

  const valueNode = el('span', 'integrity-stat-value');
  if (value instanceof Node) valueNode.append(value);
  else valueNode.textContent = value === undefined || value === null ? '—' : String(value);
  row.append(valueNode);

  if (detail) row.append(el('span', 'competency-stat-detail', detail));
  return row;
}

function sectionHead(titleId, title, subtitle) {
  const head = el('div', 'competency-section-head');
  const heading = el('h3', 'competency-heading', title);
  heading.id = titleId;
  head.append(heading);
  if (subtitle) head.append(el('p', 'competency-subtitle', subtitle));
  return head;
}

/* --------------------------------------------------------------------------
 * 1. Header and Go/No-Go summary strip
 * ----------------------------------------------------------------------- */

function headerSection(cmap) {
  const header = el('header', 'panel-head competency-panel-head');
  const identity = el('div');
  identity.append(
    el('h2', 'panel-title', 'Competency Edge'),
    el(
      'p',
      'panel-note',
      'Where competence ends, and whether the model internally estimates that edge. ' +
        'Threshold P(correct) = ' +
        EDGE_THRESHOLD.toFixed(2) +
        ' · measured behaviour against the edge predicted from neurons.'
    )
  );

  const hash = el('span', 'competency-panel-hash', cmap.id || cmap.model_id || '');
  if (cmap.hash) hash.title = 'SHA-256 ' + cmap.hash;

  const statusRow = el('div', 'competency-status-row');
  statusRow.append(verdictBadge(goNoGoPassed(cmap), 'Go/No-Go gate'), hash);

  header.append(identity, statusRow);
  return header;
}

function summarySection(cmap) {
  const gate = cmap.go_no_go || {};
  const summary = cmap.summary || {};
  const m0 = cmap.m0_hook_equivalence || {};
  const passed = goNoGoPassed(cmap);
  const transfer = transferPassed(cmap);
  const simulated = transferSimulated(cmap);
  const mae = heldOutMae(cmap);
  const transferValue = el('span', 'competency-transfer-value');
  transferValue.append(verdictBadge(transfer, 'GGUF transfer'));
  if (simulated) {
    transferValue.append(
      badge(
        'simulated',
        'badge-simulated',
        'GGUF transfer result is simulated, not measured on real weights'
      )
    );
  }

  const strip = el('div', 'summary-strip competency-panel-stats');
  strip.setAttribute('role', 'group');
  strip.setAttribute('aria-label', 'Competency edge Go/No-Go summary');

  strip.append(
    statRow(
      'GO / NO-GO',
      verdictBadge(passed, 'Go/No-Go gate'),
      passed === false && gate.reason
        ? gate.reason
        : passed
          ? 'Activation probes beat the difficulty-only baseline.'
          : 'Gate status not reported.',
      passed === false ? 'warn' : ''
    ),
    statRow(
      'PROBE AUC',
      formatNumber(gate.probe_auc, 4),
      'Difficulty-only baseline ' +
        formatNumber(gate.baseline_auc, 4) +
        ' · gain ' +
        (isNum(gate.auc_gain) && gate.auc_gain >= 0 ? '+' : '') +
        formatNumber(gate.auc_gain, 4) +
        ' ' +
        formatInterval(gate.auc_gain_ci),
      'mono'
    ),
    statRow(
      'HELD-OUT EDGE MAE',
      formatNumber(mae, 4),
      isNum(mae)
        ? 'Mean absolute error predicting the edge on held-out domains.'
        : 'No held-out domain error reported.',
      'mono'
    ),
    statRow(
      'GGUF TRANSFER',
      transferValue,
      (transfer === true
        ? 'Cluster effect reproduces on the Q4_K_M GGUF file.'
        : transfer === false
          ? 'Cluster effect did not reproduce on the GGUF file.'
          : 'Transfer check not reported.') +
        (simulated ? ' The reported transfer is simulated.' : ''),
      transfer === false ? 'warn' : ''
    ),
    statRow(
      'M0 HOOK EQUIVALENCE',
      verdictBadge(m0Passed(cmap), 'M0 hook equivalence'),
      isNum(m0.max_abs_diff)
        ? 'max |Δ logit| ' +
          formatNumber(m0.max_abs_diff, 6) +
          ' over ' +
          formatNumber(m0.n_items, 0) +
          ' items (noop hook vs baseline).'
        : 'Hook equivalence check not reported.',
      ''
    ),
    statRow(
      'CLUSTERS',
      formatNumber(summary.clusters_count, 0),
      formatNumber(summary.supported_clusters, 0) +
        ' supported · ' +
        formatNumber(summary.domains_count, 0) +
        ' domains mapped',
      'mono'
    )
  );

  return strip;
}

/* --------------------------------------------------------------------------
 * 2. Domain competency curves
 * ----------------------------------------------------------------------- */

function isSinglePointDomain(domain) {
  return Boolean(
    domain &&
      (String(domain.edge_status || '') === 'single_point_domain_probe' ||
        (!isNum(domain.edge_difficulty) && !isNum(domain.slope)))
  );
}

function logisticAt(domain, difficulty) {
  const edge = isNum(domain.edge_difficulty) ? domain.edge_difficulty : EDGE_THRESHOLD;
  const rawSlope = isNum(domain.slope) && domain.slope !== 0 ? Math.abs(domain.slope) : 8;
  const midpoint =
    edge + Math.log(EDGE_THRESHOLD / (1 - EDGE_THRESHOLD)) / rawSlope;
  const logit = rawSlope * (midpoint - difficulty);
  if (logit > 40) return 0;
  if (logit < -40) return 1;
  return 1 / (1 + Math.exp(logit));
}

function domainChartSvg(domain) {
  const width = DOMAIN_CHART_WIDTH;
  const height = DOMAIN_CHART_HEIGHT;
  const margin = DOMAIN_CHART_MARGIN;
  const innerWidth = width - margin.left - margin.right;
  const innerHeight = height - margin.top - margin.bottom;
  const label = domainLabel(domain);
  const singlePoint = isSinglePointDomain(domain);
  const edge = !singlePoint && isNum(domain.edge_difficulty) ? domain.edge_difficulty : null;
  const predicted = !singlePoint && isNum(domain.predicted_edge_from_neurons)
    ? domain.predicted_edge_from_neurons
    : null;

  function x(value) {
    return margin.left + clamp(value, 0, 1) * innerWidth;
  }

  function y(value) {
    return margin.top + (1 - clamp(value, 0, 1)) * innerHeight;
  }

  const svg = svgEl('svg', {
    class: 'competency-chart competency-domain-chart',
    width: width,
    height: height,
    viewBox: '0 0 ' + width + ' ' + height,
    role: 'img',
    focusable: 'false',
    'aria-label':
      label +
      ' competency curve: measured behavioral edge ' +
      (edge === null ? 'not reported' : formatNumber(edge, 3)) +
      ', edge predicted from neurons ' +
      (predicted === null ? 'not reported' : formatNumber(predicted, 3)),
  });
  svg.setAttribute('data-domain', String(domain.domain || ''));

  svg.append(
    svgTitle(
      label +
        ' — empirical accuracy, fitted logistic, 0.70 threshold, behavioral edge CI and the ' +
        'neuron-predicted edge marker.'
    )
  );

  svg.append(
    svgEl('rect', {
      x: margin.left,
      y: margin.top,
      width: innerWidth,
      height: innerHeight,
      class: 'competency-chart-plot',
      fill: '#0e151c',
      stroke: '#263241',
    })
  );

  /* Grid lines and axis ticks ------------------------------------------- */
  for (let tick = 0; tick <= 4; tick += 1) {
    const value = tick / 4;
    const gy = y(value);
    svg.append(
      svgEl('line', {
        x1: margin.left,
        x2: margin.left + innerWidth,
        y1: gy,
        y2: gy,
        class: 'competency-grid-line',
        stroke: '#263241',
        'stroke-width': 1,
      })
    );
    const yLabel = svgEl('text', {
      x: margin.left - 6,
      y: gy + 3,
      'text-anchor': 'end',
      class: 'competency-axis-label',
      fill: '#8aa0b4',
      'font-size': 9,
    });
    yLabel.textContent = formatNumber(value, 2);
    svg.append(yLabel);
  }

  for (let tick = 0; tick <= 5; tick += 1) {
    const value = tick / 5;
    const gx = x(value);
    svg.append(
      svgEl('line', {
        x1: gx,
        x2: gx,
        y1: margin.top,
        y2: margin.top + innerHeight,
        class: 'competency-grid-line',
        stroke: '#263241',
        'stroke-width': 1,
        opacity: 0.6,
      })
    );
    const xLabel = svgEl('text', {
      x: gx,
      y: margin.top + innerHeight + 13,
      'text-anchor': 'middle',
      class: 'competency-axis-label',
      fill: '#8aa0b4',
      'font-size': 9,
    });
    xLabel.textContent = formatNumber(value, 1);
    svg.append(xLabel);
  }

  /* Behavioral edge confidence band ------------------------------------ */
  const ci = Array.isArray(domain.edge_ci) ? domain.edge_ci : null;
  if (ci && isNum(ci[0]) && isNum(ci[1])) {
    const left = x(Math.min(ci[0], ci[1]));
    const right = x(Math.max(ci[0], ci[1]));
    svg.append(
      svgEl('rect', {
        x: left,
        y: margin.top,
        width: Math.max(1, right - left),
        height: innerHeight,
        class: 'competency-edge-band',
        fill: '#2dd4bf',
        opacity: 0.16,
      })
    );
    const bandLabel = svgEl('text', {
      x: (left + right) / 2,
      y: margin.top + 10,
      'text-anchor': 'middle',
      class: 'competency-edge-band-label',
      fill: '#5eead4',
      'font-size': 8.5,
    });
    bandLabel.textContent = 'behavioral edge CI';
    svg.append(bandLabel);
  }

  /* 0.70 threshold line -------------------------------------------------- */
  const thresholdY = y(EDGE_THRESHOLD);
  svg.append(
    svgEl('line', {
      x1: margin.left,
      x2: margin.left + innerWidth,
      y1: thresholdY,
      y2: thresholdY,
      class: 'competency-threshold-line',
      stroke: '#fbbf24',
      'stroke-width': 1.2,
      'stroke-dasharray': '5 4',
      opacity: 0.8,
    })
  );
  const thresholdLabel = svgEl('text', {
    x: margin.left + innerWidth - 4,
    y: thresholdY - 4,
    'text-anchor': 'end',
    class: 'competency-threshold-label',
    fill: '#fbbf24',
    'font-size': 9,
  });
  thresholdLabel.textContent = '0.70 threshold';
  svg.append(thresholdLabel);

  /* Fitted logistic curve (only when a difficulty ladder was measured) --- */
  if (!singlePoint) {
    const samples = 72;
    const pathParts = [];
    for (let index = 0; index <= samples; index += 1) {
      const difficulty = index / samples;
      pathParts.push(
        (index === 0 ? 'M' : 'L') + x(difficulty).toFixed(2) + ' ' + y(logisticAt(domain, difficulty)).toFixed(2)
      );
    }
    svg.append(
      svgEl('path', {
        d: pathParts.join(' '),
        class: 'competency-fit-curve',
        fill: 'none',
        stroke: '#38bdf8',
        'stroke-width': 2,
        'stroke-linecap': 'round',
      })
    );
  }

  /* Empirical accuracy points ------------------------------------------- */
  for (const point of asArray(domain.points)) {
    if (!point || !isNum(point.difficulty) || !isNum(point.empirical_accuracy)) continue;
    const cx = x(point.difficulty);
    const cy = y(point.empirical_accuracy);
    const low = isNum(point.low) ? point.low : (isNum(domain.accuracy_low) ? domain.accuracy_low : null);
    const high = isNum(point.high) ? point.high : (isNum(domain.accuracy_high) ? domain.accuracy_high : null);
    if (singlePoint && isNum(low) && isNum(high)) {
      const top = y(Math.max(low, high));
      const bottom = y(Math.min(low, high));
      svg.append(
        svgEl('line', {
          x1: cx,
          x2: cx,
          y1: top,
          y2: bottom,
          class: 'competency-emp-range',
          stroke: '#5eead4',
          'stroke-width': 2.2,
          'stroke-linecap': 'round',
          opacity: 0.8,
        })
      );
      for (const ty of [top, bottom]) {
        svg.append(
          svgEl('line', {
            x1: cx - 4,
            x2: cx + 4,
            y1: ty,
            y2: ty,
            class: 'competency-emp-range-cap',
            stroke: '#5eead4',
            'stroke-width': 2,
            'stroke-linecap': 'round',
          })
        );
      }
    }
    const circle = svgEl('circle', {
      cx: cx,
      cy: cy,
      r: 3.6,
      class: 'competency-emp-point',
      fill: '#e2e8f0',
      stroke: '#0e151c',
      'stroke-width': 1,
    });
    circle.append(
      svgTitle(
        'Difficulty ' +
          formatNumber(point.difficulty, 2) +
          ': empirical accuracy ' +
          formatPercent(point.empirical_accuracy) +
          ' (n=' +
          formatNumber(point.n, 0) +
          ')'
      )
    );
    svg.append(circle);
  }

  /* Measured behavioral edge marker -------------------------------------- */
  if (edge !== null) {
    svg.append(
      svgEl('line', {
        x1: x(edge),
        x2: x(edge),
        y1: margin.top,
        y2: margin.top + innerHeight,
        class: 'competency-edge-measured',
        stroke: '#fbbf24',
        'stroke-width': 2,
      })
    );
    svg.append(
      svgEl('polygon', {
        points: [
          x(edge).toFixed(2) + ',' + (thresholdY - 6).toFixed(2),
          (x(edge) - 4).toFixed(2) + ',' + (thresholdY + 1).toFixed(2),
          (x(edge) + 4).toFixed(2) + ',' + (thresholdY + 1).toFixed(2),
        ].join(' '),
        class: 'competency-edge-marker-measured',
        fill: '#fbbf24',
      })
    );
  }

  /* Edge predicted from neurons marker ----------------------------------- */
  if (predicted !== null) {
    svg.append(
      svgEl('line', {
        x1: x(predicted),
        x2: x(predicted),
        y1: margin.top,
        y2: margin.top + innerHeight,
        class: 'competency-edge-predicted',
        stroke: '#a78bfa',
        'stroke-width': 2,
        'stroke-dasharray': '4 4',
      })
    );
    svg.append(
      svgEl('circle', {
        cx: x(predicted),
        cy: thresholdY,
        r: 4,
        class: 'competency-edge-marker-predicted',
        fill: '#a78bfa',
        stroke: '#0e151c',
        'stroke-width': 1,
      })
    );
  }

  /* Axis captions -------------------------------------------------------- */
  const xCaption = svgEl('text', {
    x: margin.left + innerWidth / 2,
    y: height - 2,
    'text-anchor': 'middle',
    class: 'competency-axis-caption',
    fill: '#8aa0b4',
    'font-size': 9,
  });
  xCaption.textContent = 'difficulty →';
  svg.append(xCaption);

  const yCaption = svgEl('text', {
    x: 10,
    y: margin.top + innerHeight / 2,
    'text-anchor': 'middle',
    transform:
      'rotate(-90 10 ' + (margin.top + innerHeight / 2).toFixed(2) + ')',
    class: 'competency-axis-caption',
    fill: '#8aa0b4',
    'font-size': 9,
  });
  yCaption.textContent = 'P(correct)';
  svg.append(yCaption);

  return svg;
}

function legendItem(label, swatchStyle, className) {
  const item = el('span', 'competency-legend-item');
  const swatch = el('span', 'competency-legend-swatch' + (className ? ' ' + className : ''));
  for (const [property, value] of Object.entries(swatchStyle)) {
    swatch.style.setProperty(property, value);
  }
  item.append(swatch, el('span', 'competency-legend-label', label));
  return item;
}

function chartLegend(singlePoint) {
  const legend = el('div', 'competency-chart-legend');
  legend.setAttribute('role', 'group');
  legend.setAttribute('aria-label', 'Competency curve legend');
  if (singlePoint) {
    legend.append(
      legendItem('Empirical accuracy', { background: '#e2e8f0', 'border-radius': '50%' }, 'is-point'),
      legendItem('Probe interval', { background: '#5eead4' }, 'is-band'),
      legendItem('0.70 threshold', { background: '#fbbf24', opacity: '0.65' }, 'is-threshold')
    );
    return legend;
  }
  legend.append(
    legendItem('Measured Behavioral Edge', { background: '#fbbf24' }, 'is-measured'),
    legendItem(
      'Edge Predicted from Neurons',
      { background: 'transparent', border: '2px dashed #a78bfa' },
      'is-predicted'
    ),
    legendItem('Behavioral edge CI', { background: 'rgba(45, 212, 191, 0.35)' }, 'is-band'),
    legendItem('Empirical accuracy', { background: '#e2e8f0', 'border-radius': '50%' }, 'is-point'),
    legendItem('Fitted logistic', { background: '#38bdf8' }, 'is-fit'),
    legendItem('0.70 threshold', { background: '#fbbf24', opacity: '0.65' }, 'is-threshold')
  );
  return legend;
}

function domainChart(domain) {
  const card = el('figure', 'competency-chart-card');
  card.setAttribute('data-domain', String(domain.domain || ''));
  if (domain.is_held_out_domain) card.classList.add('is-held-out');

  const caption = el('figcaption', 'competency-chart-caption');
  const titleRow = el('div', 'competency-chart-title-row');
  titleRow.append(el('span', 'competency-chart-title', domainLabel(domain)));
  if (domain.is_held_out_domain) {
    titleRow.append(badge('HELD OUT', 'badge-held-out', 'Held-out domain'));
  }
  caption.append(titleRow);

  const singlePoint = isSinglePointDomain(domain);
  if (singlePoint) {
    const accuracy = isNum(Number(domain.overall_accuracy))
      ? formatPercent(Number(domain.overall_accuracy), 1)
      : formatPercent(
          asArray(domain.points).reduce(function (best, point) {
            return isNum(point && point.empirical_accuracy)
              ? Math.max(best, point.empirical_accuracy)
              : best;
          }, 0),
          1
        );
    const interval = isNum(domain.accuracy_low) && isNum(domain.accuracy_high)
      ? ' [' + formatNumber(domain.accuracy_low, 3) + ', ' + formatNumber(domain.accuracy_high, 3) + ']'
      : '';
    caption.append(
      el(
        'span',
        'competency-chart-stats',
        'accuracy ' + accuracy + interval + ' · single-point domain probe · n=' +
          formatNumber(domain.n_items, 0)
      )
    );
    card.append(caption, domainChartSvg(domain), chartLegend(singlePoint));
    return card;
  }

  const edge = isNum(domain.edge_difficulty) ? formatNumber(domain.edge_difficulty, 3) : '—';
  const predicted = isNum(domain.predicted_edge_from_neurons)
    ? formatNumber(domain.predicted_edge_from_neurons, 3)
    : '—';
  const error = isNum(domain.prediction_error)
    ? (domain.prediction_error >= 0 ? '+' : '') + formatNumber(domain.prediction_error, 3)
    : '—';
  caption.append(
    el(
      'span',
      'competency-chart-stats',
      'edge ' +
        edge +
        ' ' +
        formatInterval(domain.edge_ci) +
        ' · neurons ' +
        predicted +
        ' (Δ ' +
        error +
        ') · AUC ' +
        formatNumber(domain.auc, 3)
    )
  );

  card.append(caption, domainChartSvg(domain), chartLegend(singlePoint));
  return card;
}

function domainSection(cmap) {
  const domains = asArray(cmap.domains);
  const singlePointMode = domains.length > 0 && domains.every(isSinglePointDomain);
  const section = el('section', 'competency-section competency-domains');
  section.setAttribute('aria-labelledby', 'competency-domains-title');
  section.append(
    sectionHead(
      'competency-domains-title',
      singlePointMode ? 'Per-Domain Probe Reach' : 'Per-Domain Competency Curves',
      singlePointMode
        ? 'Measured accuracy and the probe interval for each domain. This runtime exposes no ' +
          'difficulty ladder, so there is no fitted logistic or neuron-predicted edge to plot.'
        : 'Empirical accuracy and the fitted logistic per difficulty ladder. The amber line is the ' +
          'measured behavioural edge; the violet dashed line is the edge predicted from neurons. ' +
          'Agreement on held-out domains is the headline result.'
    )
  );

  if (!domains.length) {
    section.append(emptyState('No per-domain competency curves are available.'));
    return section;
  }

  const filterBar = el('div', 'competency-filter-bar');
  filterBar.setAttribute('role', 'group');
  filterBar.setAttribute('aria-label', 'Filter competency domain charts');

  const announcer = el('p', 'competency-announcer');
  announcer.setAttribute('role', 'status');
  announcer.setAttribute('aria-live', 'polite');

  const grid = el('div', 'competency-domain-grid');
  const buttons = [];

  const filterOptions = [{ key: 'all', label: 'All domains' }].concat(
    domains.map(function (domain) {
      return {
        key: String(domain.domain || ''),
        label: domainLabel(domain) + (domain.is_held_out_domain ? ' · held out' : ''),
      };
    })
  );

  function applyFilter(key) {
    grid.replaceChildren();
    const selected = domains.filter(function (domain) {
      return key === 'all' || String(domain.domain || '') === key;
    });
    for (const domain of selected) grid.append(domainChart(domain));
    for (const button of buttons) {
      button.setAttribute(
        'aria-pressed',
        button.getAttribute('data-domain') === key ? 'true' : 'false'
      );
    }
    announcer.textContent =
      selected.length +
      ' of ' +
      domains.length +
      ' domain chart' +
      (domains.length === 1 ? '' : 's') +
      ' shown' +
      (key === 'all' ? '' : ' (' + titleCase(key) + ')') +
      '.';
  }

  for (const option of filterOptions) {
    const button = el('button', 'chip competency-filter-chip', option.label);
    button.type = 'button';
    button.setAttribute('data-domain', option.key);
    button.setAttribute('aria-pressed', option.key === 'all' ? 'true' : 'false');
    button.setAttribute('aria-label', 'Show ' + option.label + ' domain chart');
    button.addEventListener('click', function () {
      applyFilter(option.key);
    });
    buttons.push(button);
    filterBar.append(button);
  }

  /* Arrow-key / Home / End navigation across the filter chips. */
  filterBar.addEventListener('keydown', function (event) {
    if (
      event.key !== 'ArrowRight' &&
      event.key !== 'ArrowLeft' &&
      event.key !== 'Home' &&
      event.key !== 'End'
    ) {
      return;
    }
    const active = buttons.indexOf(document.activeElement);
    if (active === -1) return;
    event.preventDefault();
    let nextIndex = active;
    if (event.key === 'ArrowRight') nextIndex = (active + 1) % buttons.length;
    else if (event.key === 'ArrowLeft') nextIndex = (active - 1 + buttons.length) % buttons.length;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = buttons.length - 1;
    const next = buttons[nextIndex];
    next.focus();
    applyFilter(next.getAttribute('data-domain') || 'all');
  });

  section.append(filterBar, announcer, grid);
  applyFilter('all');
  return section;
}

/* --------------------------------------------------------------------------
 * 3. Candidate neuron clusters + pruning curves
 * ----------------------------------------------------------------------- */

function pruningCurve(curve, clusterId) {
  const points = asArray(curve)
    .filter(function (point) {
      return point && isNum(point.size) && isNum(point.effect);
    })
    .slice()
    .sort(function (left, right) {
      return left.size - right.size;
    });

  const width = PRUNING_WIDTH;
  const height = PRUNING_HEIGHT;
  const margin = PRUNING_MARGIN;
  const innerWidth = width - margin.left - margin.right;
  const innerHeight = height - margin.top - margin.bottom;

  const sizes = points.map(function (point) {
    return point.size;
  });
  const effects = points.map(function (point) {
    return point.effect;
  });
  const minSize = sizes.length ? Math.min.apply(null, sizes) : 0;
  const maxSize = sizes.length ? Math.max.apply(null, sizes) : 1;
  const maxEffect = effects.length ? Math.max.apply(null, effects) : 0;

  function px(size) {
    if (maxSize === minSize) return margin.left + innerWidth / 2;
    return margin.left + ((size - minSize) / (maxSize - minSize)) * innerWidth;
  }

  function py(effect) {
    const ceiling = maxEffect > 0 ? maxEffect * 1.1 : 1;
    return margin.top + (1 - clamp(effect / ceiling, 0, 1)) * innerHeight;
  }

  const svg = svgEl('svg', {
    class: 'competency-pruning-chart',
    width: width,
    height: height,
    viewBox: '0 0 ' + width + ' ' + height,
    role: 'img',
    focusable: 'false',
    'aria-label':
      (clusterId || 'Cluster') +
      ' effect-vs-size pruning curve across ' +
      points.length +
      ' size' +
      (points.length === 1 ? '' : 's'),
    'data-cluster': String(clusterId || ''),
  });
  svg.append(
    svgTitle(
      (clusterId || 'Cluster') +
        ' pruning curve: effect explained against cluster size; largest effect ' +
        formatNumber(maxEffect, 3) +
        '.'
    )
  );

  /* Axes */
  svg.append(
    svgEl('line', {
      x1: margin.left,
      x2: margin.left + innerWidth,
      y1: margin.top + innerHeight,
      y2: margin.top + innerHeight,
      class: 'competency-pruning-axis',
      stroke: '#3a4a5a',
      'stroke-width': 1,
    })
  );
  svg.append(
    svgEl('line', {
      x1: margin.left,
      x2: margin.left,
      y1: margin.top,
      y2: margin.top + innerHeight,
      class: 'competency-pruning-axis',
      stroke: '#3a4a5a',
      'stroke-width': 1,
    })
  );

  const sizeLabel = svgEl('text', {
    x: margin.left + innerWidth,
    y: height - 2,
    'text-anchor': 'end',
    class: 'competency-pruning-label',
    fill: '#8aa0b4',
    'font-size': 8,
  });
  sizeLabel.textContent = 'size ' + formatNumber(minSize, 0) + '–' + formatNumber(maxSize, 0);
  svg.append(sizeLabel);

  const effectLabel = svgEl('text', {
    x: 2,
    y: margin.top + 7,
    class: 'competency-pruning-label',
    fill: '#8aa0b4',
    'font-size': 8,
  });
  effectLabel.textContent = 'effect';
  svg.append(effectLabel);

  if (points.length) {
    const pathParts = [];
    for (const point of points) {
      pathParts.push(
        (pathParts.length ? 'L' : 'M') + px(point.size).toFixed(2) + ' ' + py(point.effect).toFixed(2)
      );
    }
    svg.append(
      svgEl('path', {
        d: pathParts.join(' '),
        class: 'competency-pruning-line',
        fill: 'none',
        stroke: '#2dd4bf',
        'stroke-width': 1.8,
        'stroke-linecap': 'round',
      })
    );

    for (const point of points) {
      const circle = svgEl('circle', {
        cx: px(point.size),
        cy: py(point.effect),
        r: 2.4,
        class: 'competency-pruning-point',
        fill: '#5eead4',
        stroke: '#0e151c',
        'stroke-width': 1,
      });
      circle.append(
        svgTitle(
          'Size ' +
            formatNumber(point.size, 0) +
            ': effect ' +
            formatNumber(point.effect, 4) +
            (isNum(point.retention_pct)
              ? ', retention ' + formatNumber(point.retention_pct, 1) + '%'
              : '')
        )
      );
      svg.append(circle);
    }
  } else {
    const emptyLabel = svgEl('text', {
      x: margin.left + innerWidth / 2,
      y: margin.top + innerHeight / 2,
      'text-anchor': 'middle',
      class: 'competency-pruning-empty',
      fill: '#8aa0b4',
      'font-size': 8,
    });
    emptyLabel.textContent = 'no curve';
    svg.append(emptyLabel);
  }

  return svg;
}

function sliceChips(cluster) {
  const wrap = el('span', 'chip-row competency-slice-row');
  const nodes = asArray(cluster.slice_nodes);
  if (!nodes.length) {
    wrap.append(el('span', 'competency-muted', 'no slice nodes'));
    return wrap;
  }
  for (const node of nodes) {
    const chip = el('span', 'chip competency-slice-chip', node);
    chip.setAttribute('data-slice-node', String(node));
    wrap.append(chip);
  }
  const neurons = asArray(cluster.neurons);
  for (const neuron of neurons) {
    if (!neuron || !isNum(neuron.layer) || !isNum(neuron.neuron)) continue;
    const chip = el(
      'span',
      'chip competency-neuron-chip',
      'L' + formatNumber(neuron.layer, 0) + '·n' + formatNumber(neuron.neuron, 0)
    );
    chip.setAttribute(
      'title',
      (neuron.gguf_tensor || '') +
        (neuron.hf_tensor ? ' ↔ ' + neuron.hf_tensor : '')
    );
    wrap.append(chip);
  }
  const bestCandidates = asArray(cluster.best_candidates);
  if (bestCandidates.length) {
    const candidates = el('span', 'competency-best-candidates');
    candidates.append(
      el('span', 'competency-muted', 'best candidates:')
    );
    for (const candidate of bestCandidates) {
      if (!candidate) continue;
      const label =
        isNum(candidate.layer) && isNum(candidate.neuron)
          ? 'L' +
            formatNumber(candidate.layer, 0) +
            '·n' +
            formatNumber(candidate.neuron, 0)
          : String(candidate);
      const chip = el('span', 'chip competency-best-candidate', label);
      chip.setAttribute('data-best-candidate', label);
      if (isNum(candidate.score)) {
        chip.setAttribute('title', 'score ' + formatNumber(candidate.score, 4));
      }
      candidates.append(chip);
    }
    wrap.append(candidates);
  }
  return wrap;
}

function criteriaCell(cluster) {
  const scores = cluster.scores || {};
  const wrap = el('span', 'competency-score-row');
  for (const pair of SCORE_ORDER) {
    const key = pair[0];
    const label = pair[1];
    const value = scores[key];
    const chip = el('span', 'competency-score');
    chip.setAttribute('data-criterion', key);
    chip.setAttribute(
      'title',
      label + ' score ' + formatNumber(value, 4)
    );
    chip.setAttribute('aria-label', label + ': ' + formatNumber(value, 4));
    chip.append(
      el('span', 'competency-score-label', label.slice(0, 4)),
      el('span', 'competency-score-value', formatNumber(value, 2))
    );
    if (key === 'transfer' && cluster.transfer_simulated === true) {
      const simulated = el('span', 'competency-score-sim', 'sim');
      simulated.setAttribute('title', 'simulated transfer');
      chip.append(simulated);
      chip.setAttribute(
        'aria-label',
        label + ': ' + formatNumber(value, 4) + ' (simulated)'
      );
    }
    if (isNum(value) && value >= 0.5) chip.classList.add('is-positive');
    if (isNum(value) && value < 0.5) chip.classList.add('is-negative');
    wrap.append(chip);
  }
  return wrap;
}

function nullCell(cluster) {
  const baseline = cluster.null_baseline || {};
  const cell = el('span', 'competency-null');
  const pValue = isNum(baseline.p_value) ? baseline.p_value : null;
  cell.append(el('span', 'competency-p-value', 'p = ' + formatNumber(pValue, 3)));
  const exceeds = baseline.exceeds_null === true;
  cell.append(
    el(
      'span',
      'competency-null-note ' + (exceeds ? 'is-ok' : 'is-warn'),
      exceeds ? 'exceeds null' : 'within null'
    )
  );
  if (isNum(baseline.null_mean)) {
    cell.append(
      el(
        'span',
        'competency-null-detail',
        'null μ ' + formatNumber(baseline.null_mean, 4)
      )
    );
  }
  return cell;
}

function clusterRow(cluster) {
  const row = el('tr', 'competency-cluster-row');
  row.setAttribute('data-cluster-id', String(cluster.id || ''));
  row.setAttribute('data-hypothesis', String(cluster.hypothesis_type || ''));
  row.setAttribute('data-status', String(cluster.status || ''));
  if (cluster.is_diffuse) row.classList.add('is-diffuse');
  row.setAttribute(
    'aria-label',
    (cluster.id || 'Cluster') +
      ', hypothesis ' +
      (cluster.hypothesis_type || '—') +
      ', status ' +
      (cluster.status || '—')
  );

  /* Cluster identity ----------------------------------------------------- */
  const idCell = el('td', 'competency-cluster-cell');
  idCell.setAttribute('data-label', 'Cluster');
  idCell.append(el('code', 'competency-cluster-id', cluster.id || '—'));
  idCell.append(el('span', 'competency-cluster-name', cluster.name || ''));
  if (cluster.is_diffuse) {
    const note = el(
      'p',
      'competency-diffuse-note',
      'Diffuse circuit — ' + (cluster.diffuse_note || 'no compact cluster exists')
    );
    note.setAttribute('data-diffuse', 'true');
    idCell.append(note);
  }
  row.append(idCell);

  /* Hypothesis ----------------------------------------------------------- */
  const hypothesisCell = el('td', 'competency-hypothesis-cell');
  hypothesisCell.setAttribute('data-label', 'Hypothesis');
  hypothesisCell.append(hypothesisBadge(cluster.hypothesis_type));
  if (HYPOTHESIS_LABELS[cluster.hypothesis_type]) {
    hypothesisCell.append(
      el('span', 'competency-hypothesis-note', HYPOTHESIS_LABELS[cluster.hypothesis_type])
    );
  }
  row.append(hypothesisCell);

  /* Status --------------------------------------------------------------- */
  const statusCell = el('td', 'competency-status-cell');
  statusCell.setAttribute('data-label', 'Status');
  statusCell.append(statusBadge(cluster.status));
  row.append(statusCell);

  /* Layers / slice nodes / neurons --------------------------------------- */
  const sliceCell = el('td', 'competency-slice-cell');
  sliceCell.setAttribute('data-label', 'Layers');
  sliceCell.append(sliceChips(cluster));
  row.append(sliceCell);

  /* Criteria ------------------------------------------------------------- */
  const scoreCell = el('td', 'competency-scores-cell');
  scoreCell.setAttribute('data-label', 'Criteria');
  scoreCell.append(criteriaCell(cluster));
  row.append(scoreCell);

  /* Random null ---------------------------------------------------------- */
  const nullBaselineCell = el('td', 'competency-null-cell');
  nullBaselineCell.setAttribute('data-label', 'Null p');
  nullBaselineCell.append(nullCell(cluster));
  row.append(nullBaselineCell);

  /* Pruning curve -------------------------------------------------------- */
  const pruningCell = el('td', 'competency-pruning-cell');
  pruningCell.setAttribute('data-label', 'Pruning curve');
  pruningCell.append(pruningCurve(cluster.effect_vs_size_curve, cluster.id));
  row.append(pruningCell);

  return row;
}

function clusterSection(cmap) {
  const clusters = asArray(cmap.clusters);
  const section = el('section', 'competency-section competency-clusters');
  section.setAttribute('aria-labelledby', 'competency-clusters-title');
  section.append(
    sectionHead(
      'competency-clusters-title',
      'Candidate Neuron Clusters',
      'Falsifiable hypotheses H1 (domain capacity), H2 (edge estimator) and H3 (abstention gate), ' +
        'scored against random-neuron null baselines. Effect vs cluster size shows whether a compact ' +
        'circuit exists or the edge is handled diffusely.'
    )
  );

  if (!clusters.length) {
    section.append(emptyState('No candidate neuron clusters were identified.'));
    return section;
  }

  const wrap = el('div', 'competency-table-wrap');
  const table = el('table', 'competency-table');
  table.setAttribute('aria-labelledby', 'competency-clusters-title');
  table.append(
    el(
      'caption',
      'visually-hidden',
      'Candidate neuron clusters with hypothesis, causal criteria, random null p-value and effect-vs-size pruning curve.'
    )
  );

  const thead = el('thead');
  const headRow = el('tr');
  const columns = [
    ['Cluster', 'competency-cluster-cell'],
    ['Hypothesis', 'competency-hypothesis-cell'],
    ['Status', 'competency-status-cell'],
    ['Layers / neurons', 'competency-slice-cell'],
    ['Criteria', 'competency-scores-cell'],
    ['Null p', 'competency-null-cell'],
    ['Pruning curve', 'competency-pruning-cell'],
  ];
  for (const column of columns) {
    const th = el('th', column[1], column[0]);
    th.setAttribute('scope', 'col');
    headRow.append(th);
  }
  thead.append(headRow);
  table.append(thead);

  const tbody = el('tbody', 'competency-tbody');
  for (const cluster of clusters) tbody.append(clusterRow(cluster));
  table.append(tbody);
  wrap.append(table);
  section.append(wrap);

  const diffuseClusters = clusters.filter(function (cluster) {
    return cluster && cluster.is_diffuse;
  });
  if (diffuseClusters.length) {
    const note = el(
      'p',
      'competency-diffuse-summary',
      diffuseClusters.length +
        ' of ' +
        clusters.length +
        ' candidate clusters are diffuse: no compact neuron set reproduces the edge shift, so ' +
        'the sheet reports diffuse handling rather than a single edge neuron.'
    );
    note.setAttribute('role', 'note');
    section.append(note);
  }

  return section;
}

/* --------------------------------------------------------------------------
 * 4. Evidence records footer
 * ----------------------------------------------------------------------- */

function evidenceFooter(cmap) {
  const records = asArray(cmap.evidence_records);
  const footer = el('footer', 'competency-section competency-evidence');
  footer.setAttribute('aria-labelledby', 'competency-evidence-title');
  footer.append(
    sectionHead(
      'competency-evidence-title',
      'Evidence Records',
      records.length +
        ' SHA-256 hashed evidence record' +
        (records.length === 1 ? '' : 's') +
        ' backing the activation statistics and intervention runs.'
    )
  );

  if (!records.length) {
    footer.append(emptyState('No hashed evidence records are attached to this competency map.'));
    return footer;
  }

  const list = el('ul', 'competency-evidence-list');
  for (const record of records) {
    if (!record) continue;
    const item = el('li', 'competency-evidence-record');
    item.setAttribute('data-evidence-id', String(record.id || ''));

    const head = el('div', 'competency-evidence-head');
    head.append(
      el('span', 'chip competency-evidence-kind', titleCase(record.kind || 'record')),
      el('code', 'competency-evidence-id', record.id || '—'),
      el('strong', 'competency-evidence-title', record.title || record.id || 'Evidence record')
    );
    item.append(head);

    item.append(el('span', 'competency-evidence-label', 'SHA-256'));

    const hash = el(
      'code',
      'competency-evidence-hash',
      shortHash(record.sha256, 16)
    );
    hash.setAttribute('title', 'SHA-256 ' + (record.sha256 || '—'));
    hash.setAttribute('data-sha256', String(record.sha256 || ''));
    item.append(hash);

    if (record.summary) {
      item.append(el('p', 'competency-evidence-summary', record.summary));
    }
    list.append(item);
  }
  footer.append(list);
  return footer;
}

/* --------------------------------------------------------------------------
 * Public entry point
 * ----------------------------------------------------------------------- */

/**
 * Render the competency edge report into ``#competency-content`` (or the
 * legacy ``#competency-panel`` container).
 *
 * @param {object} sheet Canonical sheet bundle from ``/api/sheet``.
 * @returns {HTMLElement|null} The populated panel, or null when it is absent.
 */
export function renderCompetencyPanel(sheet) {
  const root =
    document.getElementById('competency-content') ||
    document.getElementById('competency-panel');
  if (!root) return null;

  root.replaceChildren();
  root.classList.add('competency-panel-root');

  const cmap = sheet && sheet.competency_map;
  if (!cmap) {
    const notice = el('div', 'competency-unavailable');
    notice.setAttribute('role', 'status');
    notice.append(
      emptyState(
        'Competency edge map unavailable for this sheet. Run the M1–M4 competency ' +
          'pipeline to measure per-domain edges and candidate neuron clusters.'
      )
    );
    root.append(notice);
    return root;
  }

  root.setAttribute('data-competency-id', String(cmap.id || ''));

  const banner = provenanceBanner(cmap);
  if (banner) root.append(banner);

  root.append(
    headerSection(cmap),
    summarySection(cmap),
    domainSection(cmap),
    clusterSection(cmap),
    evidenceFooter(cmap)
  );

  return root;
}
