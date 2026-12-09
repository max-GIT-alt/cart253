/**
 * Model Sheet — layer breakdown & memory-utilization panel.
 *
 * Renders #layers-panel from ``sheet.layers`` and ``sheet.utilization``:
 *
 * 1. a Memory Utilization Efficiency strip (active capacity, empty/prunable
 *    MB, effective-rank mean, Bonsai forward-pass method note);
 * 2. a per-layer table with inline SVG utilization/empty-vector bars, a
 *    GQA-vs-SwiGLU parameter-share bar, effective rank, residual delta and an
 *    anomaly badge;
 * 3. keyboard-accessible sorting (native select) and anomaly / low-utilization
 *    filtering (toggle buttons + arrow-key row navigation).
 *
 * Plain ES module: no imports, no network requests, no external assets.
 */

const SVG_NS = 'http://www.w3.org/2000/svg';

/* Minimum utilization (percent) at which a layer is treated as healthy. */
const LOW_UTILIZATION_THRESHOLD = 75;

/* Effective cutoff for the current model: at most 75%, and at least 10 points
 * below the model's median so a uniformly lower-utilised model does not flag
 * nearly every layer.  Recomputed on each render. */
let lowThreshold = LOW_UTILIZATION_THRESHOLD;
/** False when the sheet declares utilization unmeasured (remote weight-only). */
let utilizationMeasured = true;

const UTILIZATION_BAR_WIDTH = 150;
const UTILIZATION_BAR_HEIGHT = 14;
const SHARE_BAR_WIDTH = 150;
const SHARE_BAR_HEIGHT = 10;

const COLUMN_COUNT = 7;

const SORT_OPTIONS = [
  ['layer', 'Layer order'],
  ['util-desc', 'Utilization · high to low'],
  ['util-asc', 'Utilization · low to high'],
  ['anomaly', 'Anomalies first'],
  ['residual', 'Residual delta · largest first'],
];

const FILTER_OPTIONS = [
  ['all', 'All layers'],
  ['anomaly', 'Anomalies only'],
  ['low', 'Low utilization'],
];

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

function mean(values) {
  const numeric = values.filter(isNum);
  if (!numeric.length) return null;
  let total = 0;
  for (const value of numeric) total += value;
  return total / numeric.length;
}

function formatPercent(value) {
  return isNum(value) ? value.toFixed(1) + '%' : '—';
}

function formatCount(value) {
  if (!isNum(value)) return '—';
  if (Math.abs(value) >= 1000000) return (value / 1000000).toFixed(2) + 'M';
  if (Math.abs(value) >= 1000) return (value / 1000).toFixed(1) + 'k';
  return String(Math.round(value));
}

function formatMb(value) {
  if (!isNum(value)) return '—';
  return value >= 10240 ? (value / 1024).toFixed(1) + ' GB' : value.toFixed(2) + ' MB';
}

function formatRank(value) {
  if (!isNum(value)) return '—';
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

function sanitizeId(value) {
  return String(value === undefined || value === null ? 'layer' : value).replace(
    /[^A-Za-z0-9_-]/g,
    '-'
  );
}

/* --------------------------------------------------------------------------
 * Data accessors
 * ----------------------------------------------------------------------- */

function layerIndex(layer) {
  if (isNum(layer.layer_index)) return layer.layer_index;
  const match = /(\d+)/.exec(String(layer.id || ''));
  return match ? Number(match[1]) : 0;
}

function layerCapacity(layer) {
  const spectral = layer.weight_spectral || {};
  const shape = spectral.shape;
  if (Array.isArray(shape) && shape.length) {
    const dimensions = shape.map(Number).filter(isNum);
    if (dimensions.length) return Math.min.apply(null, dimensions);
  }
  return null;
}

function anomalyReasons(layer) {
  const spectral = layer.weight_spectral || {};
  const flags = spectral.flags || {};
  const reasons = [];
  if (flags.spectral_outlier) reasons.push('spectral outlier');
  if (flags.dead_channels) reasons.push('dead channels');
  if (flags.heavy_kurtosis) reasons.push('heavy kurtosis');
  if (!reasons.length && (spectral.anomaly_flag === true || layer.integrity_status === 'warn')) {
    reasons.push('integrity warn');
  }
  return reasons;
}

function isAnomaly(layer) {
  return (
    layer.integrity_status === 'warn' ||
    (layer.weight_spectral && layer.weight_spectral.anomaly_flag === true) ||
    anomalyReasons(layer).length > 0
  );
}

function utilizationIndex(utilization) {
  const index = new Map();
  const rows = (utilization && utilization.layers) || [];
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    if (!row) continue;
    if (row.name) index.set(row.name, row);
    const idx = Number.isInteger(row.layer_index) ? row.layer_index : i;
    const lid = 'L' + String(idx).padStart(2, '0');
    if (!index.has(lid)) index.set(lid, row);
  }
  return index;
}

function isEstimated(layer) {
  return Boolean(layer && layer.weight_spectral && layer.weight_spectral.sampled === false);
}

function computeLowThreshold(layers, index) {
  const values = layers
    .filter((layer) => !isEstimated(layer))
    .map((layer) => utilizationPct(layer, index))
    .filter(isNum)
    .sort((a, b) => a - b);
  if (!values.length) return LOW_UTILIZATION_THRESHOLD;
  const mid = Math.floor(values.length / 2);
  const median = values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2;
  return Math.min(LOW_UTILIZATION_THRESHOLD, Math.round(median - 10));
}

function isLow(layer, value) {
  return value !== null && !isEstimated(layer) && value < lowThreshold;
}

function utilizationPct(layer, index) {
  if (!utilizationMeasured) return null;
  const row = index.get(layer.id);
  if (row && isNum(row.utilization_efficiency_pct)) {
    return clamp(row.utilization_efficiency_pct, 0, 100);
  }
  if (isNum(layer.empty_fraction)) {
    return clamp((1 - layer.empty_fraction) * 100, 0, 100);
  }
  const spectral = layer.weight_spectral || {};
  if (isNum(spectral.effective_rank_ratio)) {
    return clamp(spectral.effective_rank_ratio * 100, 0, 100);
  }
  return null;
}

function parameterShare(layer) {
  const breakdown = layer.param_breakdown || {};
  const attention = layer.attention || {};
  const mlp = layer.mlp || {};
  const gqa = isNum(attention.params) ? attention.params : breakdown.attention;
  const swiglu = isNum(mlp.params) ? mlp.params : breakdown.mlp;
  return {
    gqa: isNum(gqa) ? gqa : 0,
    swiglu: isNum(swiglu) ? swiglu : 0,
  };
}

function buildSummary(sheet, layers, index) {
  const utilization = sheet.utilization || {};
  const measured = [];
  for (const layer of layers) {
    const value = utilizationPct(layer, index);
    if (value !== null) measured.push(value);
  }

  const totalParams =
    isNum(utilization.total_params) && utilization.total_params > 0
      ? utilization.total_params
      : layers.reduce(function (sum, layer) {
          return sum + (isNum(layer.param_count) ? layer.param_count : 0);
        }, 0);
  const activeParams = isNum(utilization.active_params)
    ? utilization.active_params
    : layers.reduce(function (sum, layer) {
        const value = utilizationPct(layer, index);
        return sum + (isNum(layer.param_count) && value !== null ? (layer.param_count * value) / 100 : 0);
      }, 0);
  const efficiency = isNum(utilization.utilization_efficiency_pct)
    ? utilization.utilization_efficiency_pct
    : mean(measured);
  const bytesPerParam = isNum(utilization.bytes_per_param)
    ? utilization.bytes_per_param
    : 2;
  const emptyMb = isNum(utilization.estimated_empty_mb)
    ? utilization.estimated_empty_mb
    : ((totalParams - activeParams) * bytesPerParam) / (1024 * 1024);
  const totalMb = isNum(utilization.estimated_total_mb)
    ? utilization.estimated_total_mb
    : (totalParams * bytesPerParam) / (1024 * 1024);

  const ranks = [];
  const capacities = [];
  const ratios = [];
  for (const layer of layers) {
    const spectral = layer.weight_spectral || {};
    if (isNum(spectral.effective_rank_99)) ranks.push(spectral.effective_rank_99);
    const capacity = layerCapacity(layer);
    if (isNum(capacity)) capacities.push(capacity);
    if (isNum(spectral.effective_rank_ratio)) ratios.push(spectral.effective_rank_ratio);
  }

  let anomalyCount = 0;
  let lowCount = 0;
  for (const layer of layers) {
    if (isAnomaly(layer)) anomalyCount += 1;
    const value = utilizationPct(layer, index);
    if (isLow(layer, value)) lowCount += 1;
  }

  return {
    efficiency: efficiency,
    activeParams: activeParams,
    prunableParams: isNum(utilization.prunable_params)
      ? utilization.prunable_params
      : totalParams - activeParams,
    totalParams: totalParams,
    emptyMb: emptyMb,
    totalMb: totalMb,
    rankMean: mean(ranks),
    capacityMean: mean(capacities),
    ratioMean: mean(ratios),
    anomalyCount: anomalyCount,
    lowCount: lowCount,
    layerCount: layers.length,
    method: utilization.method || 'static-svd+bonsai-forward-pass',
    bytesPerParam: bytesPerParam,
    measured: utilizationMeasured,
  };
}

/* --------------------------------------------------------------------------
 * Summary strip
 * ----------------------------------------------------------------------- */

function statCard(label, value, detail, modifier) {
  const card = el('div', 'layers-stat' + (modifier ? ' ' + modifier : ''));
  card.append(
    el('span', 'layers-stat-label', label),
    el('span', 'layers-stat-value', value),
    el('span', 'layers-stat-sub', detail)
  );
  return card;
}

function summarySection(summary) {
  const section = el('section', 'layers-summary-section');
  section.setAttribute('aria-labelledby', 'layers-summary-title');

  const head = el('div', 'layers-summary-head');
  const title = el('h3', 'layers-heading', 'Memory Utilization Efficiency');
  title.id = 'layers-summary-title';
  head.append(
    title,
    el(
      'p',
      'layers-subtitle',
      summary.measured
        ? 'Active capacity versus empty/prunable vectors across ' +
            summary.layerCount +
            ' decoder layers · static SVD + inference-only probes.'
        : 'Weights only: parameter counts are exact; how much of each of the ' +
            summary.layerCount +
            ' layers is used is not measured.'
    )
  );
  section.append(head);

  const strip = el('div', 'layers-summary');
  strip.setAttribute('role', 'group');
  strip.setAttribute('aria-label', 'Memory utilization efficiency summary');

  if (!summary.measured) {
    strip.append(
      statCard(
        'ACTIVE CAPACITY',
        'Not measured',
        summary.method,
        'layers-stat-primary layers-stat-unmeasured'
      ),
      statCard(
        'CHECKPOINT SIZE',
        formatMb(summary.totalMb),
        formatCount(summary.totalParams) +
          ' params · ' +
          (isNum(summary.bytesPerParam) ? summary.bytesPerParam.toFixed(2) : '—') +
          ' B/param as stored'
      ),
      statCard(
        'EFFECTIVE RANK (SAMPLED WINDOW)',
        formatRank(summary.rankMean) +
          (isNum(summary.capacityMean) ? ' / ' + formatRank(summary.capacityMean) : ''),
        'Rank of the sampled rows only; a random matrix of the same shape scores about the same.'
      ),
      statCard(
        'INTEGRITY',
        summary.anomalyCount + ' flagged',
        'Spectral anomalies in sampled matrices.',
        summary.anomalyCount ? 'layers-stat-warn' : 'layers-stat-ok'
      )
    );
    section.append(strip);
    return section;
  }

  strip.append(
    statCard(
      'ACTIVE CAPACITY',
      formatPercent(summary.efficiency),
      formatCount(summary.activeParams) +
        ' of ' +
        formatCount(summary.totalParams) +
        ' params active',
      'layers-stat-primary'
    ),
    statCard(
      'EMPTY / PRUNABLE',
      formatMb(summary.emptyMb),
      formatCount(summary.prunableParams) +
        ' params · ' +
        formatMb(summary.totalMb) +
        ' total @ ' +
        summary.bytesPerParam +
        ' B/param'
    ),
    statCard(
      'EFFECTIVE RANK MEAN',
      formatRank(summary.rankMean) +
        (isNum(summary.capacityMean) ? ' / ' + formatRank(summary.capacityMean) : ''),
      isNum(summary.ratioMean)
        ? 'Mean rank ratio ' + formatPercent(summary.ratioMean * 100)
        : 'Rank ratio unavailable'
    ),
    statCard(
      'BONSAI FORWARD PASS',
      'Inference-only',
      'Bonsai forward-pass method: perturbative importance from one pass; no gradients or backward pass.',
      'layers-stat-note'
    ),
    statCard(
      'INTEGRITY',
      summary.anomalyCount + ' flagged',
      summary.lowCount +
        ' layer' +
        (summary.lowCount === 1 ? '' : 's') +
        ' below ' +
        lowThreshold +
        '% utilization' +
        (lowThreshold < LOW_UTILIZATION_THRESHOLD ? ' (10 pts under model median)' : ''),
      summary.anomalyCount ? 'layers-stat-warn' : 'layers-stat-ok'
    )
  );

  section.append(strip);
  return section;
}

/* --------------------------------------------------------------------------
 * Inline SVG bars
 * ----------------------------------------------------------------------- */

function utilizationBar(layer, value) {
  const width = UTILIZATION_BAR_WIDTH;
  const height = UTILIZATION_BAR_HEIGHT;
  const svg = svgEl('svg', {
    class: 'layer-bar layer-bar-utilization',
    width: width,
    height: height,
    viewBox: '0 0 ' + width + ' ' + height,
    role: 'img',
    focusable: 'false',
    'aria-label':
      (layer.id || 'Layer') +
      ' utilization ' +
      formatPercent(value) +
      ', empty ' +
      formatPercent(value === null ? null : 100 - value),
  });
  svg.append(
    svgTitle(
      (layer.id || 'Layer') +
        ': ' +
        formatPercent(value) +
        ' active, ' +
        formatPercent(value === null ? null : 100 - value) +
        ' empty/prunable'
    )
  );

  svg.append(
    svgEl('rect', {
      x: 0,
      y: 0,
      width: width,
      height: height,
      rx: 3,
      class: 'bar-track',
      fill: '#1b2530',
    })
  );

  const active = value === null ? 0 : clamp(value, 0, 100);
  const activeWidth = (active / 100) * width;
  const emptyWidth = width - activeWidth;

  if (emptyWidth > 0.5) {
    svg.append(
      svgEl('rect', {
        x: activeWidth,
        y: 0,
        width: emptyWidth,
        height: height,
        rx: 3,
        class: 'bar-empty-base',
        fill: '#3a2f1b',
      })
    );
    const hatchId = 'layers-empty-hatch-' + sanitizeId(layer.id);
    const defs = svgEl('defs');
    const pattern = svgEl('pattern', {
      id: hatchId,
      width: 6,
      height: 6,
      patternUnits: 'userSpaceOnUse',
      patternTransform: 'rotate(45)',
    });
    pattern.append(
      svgEl('line', {
        x1: 0,
        y1: 0,
        x2: 0,
        y2: 6,
        stroke: '#fbbf24',
        'stroke-width': 2,
        opacity: 0.55,
      })
    );
    defs.append(pattern);
    svg.append(defs);
    svg.append(
      svgEl('rect', {
        x: activeWidth,
        y: 0,
        width: emptyWidth,
        height: height,
        rx: 3,
        class: 'bar-empty',
        fill: 'url(#' + hatchId + ')',
      })
    );
  }

  if (activeWidth > 0.5) {
    svg.append(
      svgEl('rect', {
        x: 0,
        y: 0,
        width: activeWidth,
        height: height,
        rx: 3,
        class: 'bar-active',
        fill: '#2dd4bf',
      })
    );
  }

  return svg;
}

function shareBar(layer, share) {
  const width = SHARE_BAR_WIDTH;
  const height = SHARE_BAR_HEIGHT;
  const total = share.gqa + share.swiglu;
  const gqaPct = total > 0 ? (share.gqa / total) * 100 : 0;
  const swigluPct = total > 0 ? 100 - gqaPct : 0;

  const svg = svgEl('svg', {
    class: 'layer-bar layer-bar-share',
    width: width,
    height: height,
    viewBox: '0 0 ' + width + ' ' + height,
    role: 'img',
    focusable: 'false',
    'aria-label':
      (layer.id || 'Layer') +
      ' parameter share: GQA ' +
      formatPercent(gqaPct) +
      ', SwiGLU ' +
      formatPercent(swigluPct),
  });
  svg.append(
    svgTitle(
      'GQA attention ' +
        formatCount(share.gqa) +
        ' params (' +
        formatPercent(gqaPct) +
        '), SwiGLU MLP ' +
        formatCount(share.swiglu) +
        ' params (' +
        formatPercent(swigluPct) +
        ')'
    )
  );

  svg.append(
    svgEl('rect', {
      x: 0,
      y: 0,
      width: width,
      height: height,
      rx: 3,
      class: 'bar-track',
      fill: '#1b2530',
    })
  );

  const gqaWidth = (gqaPct / 100) * width;
  if (gqaWidth > 0.5) {
    svg.append(
      svgEl('rect', {
        x: 0,
        y: 0,
        width: gqaWidth,
        height: height,
        rx: 3,
        class: 'bar-gqa',
        fill: '#60a5fa',
      })
    );
  }
  if (width - gqaWidth > 0.5) {
    svg.append(
      svgEl('rect', {
        x: gqaWidth,
        y: 0,
        width: width - gqaWidth,
        height: height,
        rx: 3,
        class: 'bar-swiglu',
        fill: '#a78bfa',
      })
    );
  }

  return svg;
}

/* --------------------------------------------------------------------------
 * Table rows
 * ----------------------------------------------------------------------- */

function cell(label, className) {
  const node = el('td', className || '');
  node.setAttribute('data-label', label);
  return node;
}

function layerRow(layer, index) {
  const utilization = utilizationPct(layer, index);
  const share = parameterShare(layer);
  const spectral = layer.weight_spectral || {};
  const capacity = layerCapacity(layer);
  const reasons = anomalyReasons(layer);
  const anomaly = isAnomaly(layer);
  const low = isLow(layer, utilization);
  const estimated = isEstimated(layer);

  const row = el('tr', 'layer-row' + (anomaly ? ' is-anomaly' : ''));
  row.setAttribute('tabindex', '0');
  row.setAttribute('data-layer-id', String(layer.id || ''));
  row.setAttribute('data-anomaly', anomaly ? 'true' : 'false');
  if (utilization !== null) row.setAttribute('data-utilization', utilization.toFixed(2));
  row.setAttribute(
    'aria-label',
    (layer.id || 'Layer') +
      ', ' +
      formatPercent(utilization) +
      ' utilization, ' +
      formatCount(layer.param_count) +
      ' parameters, ' +
      (anomaly ? 'anomaly: ' + reasons.join(', ') : 'no anomaly')
  );

  /* Layer --------------------------------------------------------------- */
  const layerCell = cell('Layer', 'layer-cell-id');
  layerCell.append(el('code', 'layer-id', layer.id || '—'));
  const tags = [];
  if (layer.loop_role === 'loop_core' && layer.loop_passes > 1) {
    tags.push('↻' + layer.loop_passes + '×');
  } else if (layer.loop_role === 'prologue') {
    tags.push('PRO');
  } else if (layer.loop_role === 'epilogue') {
    tags.push('EPI');
  }
  if (layer.attention_mode === 'swa') tags.push('SWA');
  else if (layer.attention_mode === 'ssm') tags.push('SSM');
  if (layer.attention_short && layer.attention_mode !== 'swa') tags.push(layer.attention_short);
  else if (layer.attention_mode === 'sparse') tags.push('Sparse attn');
  if (layer.is_moe) tags.push('MoE');
  if (layer.has_engram) tags.push('Engram');
  const displayName =
    (layer.name || '') + (tags.length ? ' [' + tags.join(' · ') + ']' : '');
  layerCell.append(el('span', 'layer-name', displayName));
  row.append(layerCell);

  /* Parameters ---------------------------------------------------------- */
  const paramsCell = cell('Params', 'cell-number');
  paramsCell.append(el('span', 'layer-value', formatCount(layer.param_count)));
  paramsCell.append(
    el(
      'span',
      'layer-muted',
      ' ' +
        formatPercent(isNum(layer.param_fraction) ? layer.param_fraction * 100 : null) +
        ' of model'
    )
  );
  row.append(paramsCell);

  /* Utilization --------------------------------------------------------- */
  const utilizationCell = cell('Utilization', 'layer-cell-utilization');
  utilizationCell.append(utilizationBar(layer, utilization));
  const utilizationCaption = el(
    'span',
    'layer-bar-caption',
    !utilizationMeasured
      ? 'not measured · needs activations'
      : formatPercent(utilization) +
          ' active · ' +
          formatPercent(utilization === null ? null : 100 - utilization) +
          ' empty'
  );
  utilizationCell.append(utilizationCaption);
  if (low) {
    utilizationCell.append(el('span', 'layer-flag', 'LOW'));
  }
  if (estimated && utilizationMeasured) {
    const flag = el('span', 'layer-flag layer-flag-estimated', 'EST.');
    flag.title = 'No weight matrix in this layer could be dequantized; value is the mean of sampled layers.';
    utilizationCell.append(flag);
  }
  row.append(utilizationCell);

  /* GQA vs SwiGLU ------------------------------------------------------- */
  const shareCell = cell('Attention / FFN', 'layer-cell-share');
  shareCell.append(shareBar(layer, share));
  const shareTotal = share.gqa + share.swiglu;
  const gqaPct = shareTotal > 0 ? (share.gqa / shareTotal) * 100 : 0;
  shareCell.append(
    el(
      'span',
      'layer-bar-caption',
      'Attn ' +
        formatPercent(gqaPct) +
        ' · FFN ' +
        formatPercent(shareTotal > 0 ? 100 - gqaPct : null)
    )
  );
  row.append(shareCell);

  /* Effective rank ------------------------------------------------------ */
  const rankCell = cell('Effective rank', 'cell-number');
  rankCell.append(el('span', 'layer-value', formatRank(spectral.effective_rank_99)));
  rankCell.append(
    el(
      'span',
      'layer-muted',
      (isNum(capacity) ? ' / ' + formatRank(capacity) : '') +
        (isNum(spectral.effective_rank_ratio) && utilizationMeasured
          ? ' · ' + formatPercent(spectral.effective_rank_ratio * 100)
          : '') +
        (estimated ? ' not sampled' : '')
    )
  );
  rankCell.setAttribute(
    'title',
    'Effective rank @99% singular energy: ' +
      formatRank(spectral.effective_rank_99) +
      ' of ' +
      formatRank(capacity) +
      ' (90% rank ' +
      formatRank(spectral.effective_rank_90) +
      ')'
  );
  row.append(rankCell);

  /* Residual delta ------------------------------------------------------ */
  const residual = isNum(layer.residual_delta) ? layer.residual_delta * 100 : null;
  const residualCell = cell('Residual Δ', 'cell-number');
  residualCell.append(el('span', 'layer-value', formatPercent(residual)));
  residualCell.setAttribute('title', 'Residual delta ‖Δhℓ‖ / ‖hℓ‖');
  row.append(residualCell);

  /* Integrity ----------------------------------------------------------- */
  const integrityCell = cell('Integrity', 'layer-cell-integrity');
  const badge = el(
    'span',
    'layer-badge ' + (anomaly ? 'is-anomaly' : 'is-pass'),
    anomaly ? '⚠ ' + reasons.join(' · ') : '✓ pass'
  );
  if (anomaly) {
    badge.setAttribute('aria-label', 'Anomaly: ' + reasons.join(', '));
  }
  integrityCell.append(badge);
  row.append(integrityCell);

  return row;
}

/* --------------------------------------------------------------------------
 * Controls: sorting and filtering
 * ----------------------------------------------------------------------- */

function compareNumbers(left, right) {
  if (left === null && right === null) return 0;
  if (left === null) return 1;
  if (right === null) return -1;
  return left - right;
}

function sortLayers(layers, sortKey, index) {
  const rows = layers.slice();
  rows.sort(function (left, right) {
    let result = 0;
    switch (sortKey) {
      case 'util-desc':
        result = compareNumbers(
          utilizationPct(right, index),
          utilizationPct(left, index)
        );
        break;
      case 'util-asc':
        result = compareNumbers(
          utilizationPct(left, index),
          utilizationPct(right, index)
        );
        break;
      case 'anomaly':
        result =
          Number(isAnomaly(right)) - Number(isAnomaly(left));
        break;
      case 'residual':
        result =
          (isNum(right.residual_delta) ? right.residual_delta : -Infinity) -
          (isNum(left.residual_delta) ? left.residual_delta : -Infinity);
        break;
      default:
        result = 0;
    }
    return result || layerIndex(left) - layerIndex(right);
  });
  return rows;
}

function filterLayers(layers, filterKey, index) {
  if (filterKey === 'anomaly') {
    return layers.filter(function (layer) {
      return isAnomaly(layer);
    });
  }
  if (filterKey === 'low') {
    return layers.filter(function (layer) {
      const value = utilizationPct(layer, index);
      return isLow(layer, value);
    });
  }
  return layers;
}

/* --------------------------------------------------------------------------
 * Renderer
 * ----------------------------------------------------------------------- */

export function renderLayersPanel(sheet) {
  const root = document.getElementById('layers-panel');
  if (!root) return;

  // Keep the static panel head (title + note) so the tab keeps its heading.
  const head = root.querySelector(':scope > .panel-head');
  root.replaceChildren(...(head ? [head] : []));
  root.classList.add('layers-panel-root');

  const layers = sheet && Array.isArray(sheet.layers) ? sheet.layers : [];
  if (!layers.length) {
    root.append(el('p', 'layers-empty', 'No layer profiles available.'));
    return;
  }

  utilizationMeasured = !(sheet.utilization && sheet.utilization.measured === false);
  const index = utilizationIndex(sheet.utilization);
  lowThreshold = computeLowThreshold(layers, index);
  const summary = buildSummary(sheet, layers, index);

  /* Summary strip -------------------------------------------------------- */
  root.append(summarySection(summary));

  const loopInfo = (sheet.model && sheet.model.loop) || (sheet.slice && sheet.slice.loop) || null;
  if (loopInfo && loopInfo.count > 1) {
    const loopNote = el(
      'p',
      'layers-loop-banner',
      '↻ Looped Transformer Topology (derived from GGUF metadata & loop_* weights): ' +
        loopInfo.physical_layers +
        ' physical blocks → ' +
        loopInfo.effective_layers +
        ' effective layers · Prologue L00–L' +
        String(loopInfo.start - 1).padStart(2, '0') +
        ' (1×) → Looped Core L' +
        String(loopInfo.start).padStart(2, '0') +
        '–L' +
        String(loopInfo.end - 1).padStart(2, '0') +
        ' (' +
        loopInfo.count +
        '× recurrent passes) → Epilogue L' +
        String(loopInfo.end).padStart(2, '0') +
        '–L' +
        String(loopInfo.physical_layers - 1).padStart(2, '0') +
        ' (1×).'
    );
    loopNote.setAttribute('role', 'note');
    root.append(loopNote);
  }

  const coverage = (sheet.utilization && sheet.utilization.coverage) || null;
  const coverageFraction = coverage ? Number(coverage.dequantizable_param_fraction) : NaN;
  // EST. values exist only where utilization is measured (local builders
  // fill unreadable layers with the sampled-layer mean).
  const estimatedCount = utilizationMeasured ? layers.filter(isEstimated).length : 0;
  if ((Number.isFinite(coverageFraction) && coverageFraction < 0.5) || estimatedCount) {
    const note = el(
      'p',
      'layers-coverage-warning drawer-warning',
      (Number.isFinite(coverageFraction) && coverageFraction < 0.5
        ? 'Low scan coverage: only ' + (coverageFraction * 100).toFixed(1) +
          '% of weight parameters are in formats this analysis can dequantize, so these utilization ' +
          'figures describe a small sample of the model. '
        : '') +
        (estimatedCount
          ? estimatedCount + ' layer(s) had no readable matrix and are marked EST. (sampled-layer mean).'
          : '')
    );
    note.setAttribute('role', 'note');
    root.append(note);
  }

  /* Controls ------------------------------------------------------------- */
  const controls = el('div', 'layers-controls');
  controls.setAttribute('role', 'group');
  controls.setAttribute('aria-label', 'Layer table sorting and filtering');

  const sortWrap = el('div', 'layers-control-group');
  const sortLabel = el('label', 'layers-control-label', 'Sort');
  sortLabel.setAttribute('for', 'layers-sort');
  const sortSelect = el('select', 'layers-select');
  sortSelect.id = 'layers-sort';
  sortSelect.setAttribute('aria-label', 'Sort layer breakdown');
  for (const option of SORT_OPTIONS) {
    const node = el('option', null, option[1]);
    node.value = option[0];
    sortSelect.append(node);
  }
  sortWrap.append(sortLabel, sortSelect);
  controls.append(sortWrap);

  const filterWrap = el('div', 'layers-control-group');
  filterWrap.append(el('span', 'layers-control-label', 'Filter'));
  const filterGroup = el('div', 'layers-filter-chips');
  filterGroup.setAttribute('role', 'group');
  filterGroup.setAttribute('aria-label', 'Filter layer breakdown');
  const filterButtons = [];
  for (const option of FILTER_OPTIONS) {
    const label = option[0] === 'low' ? option[1] + ' (<' + lowThreshold + '%)' : option[1];
    const button = el('button', 'chip layers-filter-chip', label);
    button.type = 'button';
    button.setAttribute('data-filter', option[0]);
    button.setAttribute('aria-pressed', option[0] === 'all' ? 'true' : 'false');
    filterGroup.append(button);
    filterButtons.push(button);
  }
  filterWrap.append(filterGroup);
  controls.append(filterWrap);

  const announcer = el('p', 'layers-announcer');
  announcer.setAttribute('role', 'status');
  announcer.setAttribute('aria-live', 'polite');
  controls.append(announcer);

  root.append(controls);

  /* Table ---------------------------------------------------------------- */
  const tableSection = el('section', 'layers-table-section');
  tableSection.setAttribute('aria-labelledby', 'layers-table-title');
  const tableHead = el('div', 'layers-table-head');
  const tableTitle = el('h3', 'layers-heading', 'Per-layer breakdown');
  tableTitle.id = 'layers-table-title';
  tableHead.append(
    tableTitle,
    el(
      'p',
      'layers-subtitle',
      'Parameters, utilization, attention vs FFN share, effective rank and residual delta for every decoder layer.'
    )
  );
  tableSection.append(tableHead);

  const tableWrap = el('div', 'layers-table-wrap');
  const table = el('table', 'layers-table');
  table.setAttribute('aria-labelledby', 'layers-table-title');

  const caption = el(
    'caption',
    'visually-hidden',
    'Layer breakdown with utilization, parameter share, effective rank, residual delta and integrity status.'
  );
  table.append(caption);

  const thead = el('thead');
  const headRow = el('tr');
  const columns = [
    ['Layer', 'layer-cell-id'],
    ['Params', 'cell-number'],
    ['Utilization', 'layer-cell-utilization'],
    ['Attention vs. FFN share', 'layer-cell-share'],
    ['Effective rank', 'cell-number'],
    ['Residual Δ', 'cell-number'],
    ['Integrity', 'layer-cell-integrity'],
  ];
  for (const column of columns) {
    const th = el('th', column[1], column[0]);
    th.setAttribute('scope', 'col');
    headRow.append(th);
  }
  thead.append(headRow);
  table.append(thead);

  const tbody = el('tbody', 'layers-tbody');
  table.append(tbody);
  tableWrap.append(table);
  tableSection.append(tableWrap);
  root.append(tableSection);

  /* State + refresh ------------------------------------------------------ */
  let sortKey = 'layer';
  let filterKey = 'all';

  function refresh() {
    const filtered = filterLayers(layers, filterKey, index);
    const visible = sortLayers(filtered, sortKey, index);
    tbody.replaceChildren();

    if (!visible.length) {
      const emptyRow = el('tr', 'layer-empty-row');
      const emptyCell = el(
        'td',
        'layers-empty',
        'No layers match the current filter.'
      );
      emptyCell.setAttribute('colspan', String(COLUMN_COUNT));
      emptyRow.append(emptyCell);
      tbody.append(emptyRow);
    } else {
      for (const layer of visible) {
        tbody.append(layerRow(layer, index));
      }
    }

    for (const button of filterButtons) {
      button.setAttribute(
        'aria-pressed',
        button.getAttribute('data-filter') === filterKey ? 'true' : 'false'
      );
    }

    announcer.textContent =
      visible.length +
      ' of ' +
      layers.length +
      ' layers shown' +
      (filterKey === 'all' ? '' : ' (' + filterLabel(filterKey) + ')') +
      ' · sorted by ' +
      sortLabelFor(sortKey) +
      '.';
  }

  function filterLabel(key) {
    for (const option of FILTER_OPTIONS) {
      if (option[0] === key) return option[1].toLowerCase();
    }
    return key;
  }

  function sortLabelFor(key) {
    for (const option of SORT_OPTIONS) {
      if (option[0] === key) return option[1].toLowerCase();
    }
    return key;
  }

  sortSelect.addEventListener('change', function (event) {
    sortKey = event.target.value;
    refresh();
  });

  for (const button of filterButtons) {
    button.addEventListener('click', function () {
      filterKey = button.getAttribute('data-filter') || 'all';
      refresh();
    });
  }

  /* Arrow-key navigation between rows (rows themselves are focusable). */
  tbody.addEventListener('keydown', function (event) {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const rows = Array.prototype.slice.call(
      tbody.querySelectorAll('tr.layer-row')
    );
    const active = event.target.closest ? event.target.closest('tr.layer-row') : null;
    if (!active || rows.indexOf(active) === -1) return;
    event.preventDefault();
    const offset = event.key === 'ArrowDown' ? 1 : -1;
    const next = rows[Math.max(0, Math.min(rows.length - 1, rows.indexOf(active) + offset))];
    if (next && next.focus) next.focus();
  });

  refresh();
}
