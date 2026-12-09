/**
 * Model Sheet — operating envelope heatmap.
 *
 * Renders #envelope-svg from axes/regions: five log-spaced context lengths by
 * four reasoning difficulties. Colour and hatch pattern both encode support
 * class; an inner bar shows the performance interval. Cells are focusable and
 * open the inspector on click / Enter / Space.
 */

import { openInspector } from './inspector.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

const WIDTH = 1200;
const HEIGHT = 460;
const PLOT = { left: 150, right: 1160, top: 80, bottom: 366 };
const LOG_MIN = 8.5; // log2(512) is 9; half a log step of padding each side
const LOG_MAX = 15.5; // log2(32768) is 15
const LOG_SPAN = LOG_MAX - LOG_MIN;

const SUPPORT_FILL = {
  observed: '#2dd4bf',
  interpolated: '#60a5fa',
  extrapolated: '#fbbf24',
  unknown: '#94a3b8',
};

const SUPPORT_LABEL = {
  observed: 'Observed',
  interpolated: 'Interpolated',
  extrapolated: 'Extrapolated',
  unknown: 'Unknown',
};

const PATTERN_IDS = {
  interpolated: 'envelope-pattern-interpolated',
  extrapolated: 'envelope-pattern-extrapolated',
  unknown: 'envelope-pattern-unknown',
};

const LEGEND_X = [150, 400, 650, 900];

/* --------------------------------------------------------------------------
 * SVG helpers
 * ----------------------------------------------------------------------- */

function svgEl(tag, attrs = {}) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === null || value === undefined || value === false) continue;
    node.setAttribute(key, String(value));
  }
  return node;
}

function svgText(x, y, content, attrs = {}) {
  const node = svgEl('text', { x, y, ...attrs });
  node.textContent = content;
  return node;
}

function formatValue(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  if (Number.isInteger(value)) return String(value);
  return value.toFixed(4).replace(/0+$/, '').replace(/\.$/, '');
}

function formatPercent(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  return Math.round(value * 100) + '%';
}

function xForLog(logValue) {
  return (
    PLOT.left +
    ((logValue - LOG_MIN) / LOG_SPAN) * (PLOT.right - PLOT.left)
  );
}

function xForValue(value) {
  return xForLog(Math.log2(value));
}

function buildPatterns(svg) {
  const defs = svgEl('defs');

  const diagonal = svgEl('pattern', {
    id: PATTERN_IDS.interpolated,
    width: 9,
    height: 9,
    patternUnits: 'userSpaceOnUse',
    patternTransform: 'rotate(45)',
  });
  diagonal.append(
    svgEl('line', {
      x1: 0,
      y1: 0,
      x2: 0,
      y2: 9,
      stroke: '#0b0f14',
      'stroke-width': 2,
      opacity: 0.5,
    })
  );
  defs.append(diagonal);

  const cross = svgEl('pattern', {
    id: PATTERN_IDS.extrapolated,
    width: 10,
    height: 10,
    patternUnits: 'userSpaceOnUse',
  });
  cross.append(
    svgEl('path', {
      d: 'M 0 0 L 10 10 M 10 0 L 0 10',
      stroke: '#0b0f14',
      'stroke-width': 1.4,
      opacity: 0.55,
    })
  );
  defs.append(cross);

  const dots = svgEl('pattern', {
    id: PATTERN_IDS.unknown,
    width: 8,
    height: 8,
    patternUnits: 'userSpaceOnUse',
  });
  dots.append(
    svgEl('circle', { cx: 2, cy: 2, r: 1.2, fill: '#0b0f14', opacity: 0.6 })
  );
  defs.append(dots);

  svg.append(defs);
}

/* --------------------------------------------------------------------------
 * Renderer
 * ----------------------------------------------------------------------- */

export function renderEnvelope(sheet) {
  const svg = document.getElementById('envelope-svg');
  if (!svg) return;

  svg.replaceChildren();
  svg.setAttribute('viewBox', '0 0 ' + WIDTH + ' ' + HEIGHT);
  svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');

  if (!sheet || !sheet.regions || !sheet.axes) return;

  const regions = sheet.regions;
  const xValues = (sheet.axes.x && sheet.axes.x.values) || [];
  const yValues = (sheet.axes.y && sheet.axes.y.values) || [];

  const rootTitle = svgEl('title');
  rootTitle.textContent =
    'Operating envelope: ' +
    regions.length +
    ' regions across ' +
    xValues.length +
    ' context lengths and ' +
    yValues.length +
    ' difficulties';
  svg.append(rootTitle);

  if (!xValues.length || !yValues.length || !regions.length) {
    svg.append(
      svgText(WIDTH / 2, HEIGHT / 2, 'No envelope regions available.', {
        'text-anchor': 'middle',
        'font-size': '13',
        fill: '#93a4b5',
      })
    );
    return;
  }

  buildPatterns(svg);

  /* Axis scaffolding ----------------------------------------------------- */

  const xs = xValues.map((value) => Number(value));
  const xLogs = xs.map((value) => Math.log2(value));

  // Cell boundaries are the midpoints between log-spaced axis values.
  const boundaries = [LOG_MIN];
  for (let index = 1; index < xLogs.length; index += 1) {
    boundaries.push((xLogs[index - 1] + xLogs[index]) / 2);
  }
  boundaries.push(LOG_MAX);
  while (boundaries.length < xs.length + 1) boundaries.push(LOG_MAX);

  svg.append(
    svgText(PLOT.left, 44, 'CONTEXT LENGTH (TOKENS) · LOG SCALE', {
      'font-family': 'ui-monospace, SFMono-Regular, Menlo, monospace',
      'font-size': '10',
      'letter-spacing': '0.12em',
      fill: '#93a4b5',
    })
  );

  xs.forEach((value) => {
    const x = xForValue(value);
    svg.append(
      svgEl('line', {
        x1: x,
        y1: PLOT.top - 10,
        x2: x,
        y2: PLOT.top - 4,
        stroke: '#475569',
        'stroke-width': 1,
      })
    );
    svg.append(
      svgText(x, PLOT.top - 16, String(value), {
        'text-anchor': 'middle',
        'font-family': 'ui-monospace, SFMono-Regular, Menlo, monospace',
        'font-size': '10.5',
        fill: '#c2cfdc',
      })
    );
  });

  svg.append(
    svgText(28, 228, 'REASONING DEPTH (DIFFICULTY)', {
      transform: 'rotate(-90 28 228)',
      'text-anchor': 'middle',
      'font-family': 'ui-monospace, SFMono-Regular, Menlo, monospace',
      'font-size': '10',
      'letter-spacing': '0.12em',
      fill: '#93a4b5',
    })
  );

  const rowHeight = (PLOT.bottom - PLOT.top) / yValues.length;

  yValues.forEach((difficulty, yIndex) => {
    const centerY = PLOT.top + rowHeight * (yIndex + 0.5);
    svg.append(
      svgText(PLOT.left - 16, centerY + 4, 'd' + difficulty, {
        'text-anchor': 'end',
        'font-family': 'ui-monospace, SFMono-Regular, Menlo, monospace',
        'font-size': '11.5',
        fill: '#c2cfdc',
      })
    );
  });

  /* Cells ---------------------------------------------------------------- */

  const cellGroups = [];

  function selectRegion(regionId) {
    for (const group of cellGroups) group.classList.remove('is-selected');
    const selected = cellGroups.find(
      (group) => group.getAttribute('data-region-id') === regionId
    );
    if (selected) selected.classList.add('is-selected');
  }

  for (const region of regions) {
    const xIndex = Number(region.x_index);
    const yIndex = Number(region.y_index);
    if (!Number.isInteger(xIndex) || !Number.isInteger(yIndex))
      continue;
    if (xIndex < 0 || xIndex >= xs.length) continue;
    if (yIndex < 0 || yIndex >= yValues.length) continue;

    const left = xForLog(boundaries[xIndex]) + 3;
    const right = xForLog(boundaries[xIndex + 1]) - 3;
    const top = PLOT.top + rowHeight * yIndex + 3;
    const width = Math.max(24, right - left);
    const height = rowHeight - 6;
    const support = region.support;
    const fill = SUPPORT_FILL[support] || SUPPORT_FILL.unknown;
    const perf = region.perf || {};
    const hasInterval =
      typeof perf.low === 'number' && typeof perf.high === 'number';

    const group = svgEl('g', {
      class: 'region-cell',
      'data-region-id': region.id,
      'data-support': support,
      'data-x': xIndex,
      'data-y': yIndex,
      'data-confidence': region.confidence,
      'data-perf-low': hasInterval ? perf.low : '',
      'data-perf-high': hasInterval ? perf.high : '',
      tabindex: '0',
      role: 'button',
      'aria-label':
        region.id +
        ', ' +
        (SUPPORT_LABEL[support] || support) +
        ', ' +
        region.context_length +
        ' tokens, difficulty ' +
        region.difficulty +
        ', ' +
        (hasInterval
          ? 'performance ' +
            formatValue(perf.mid) +
            ' in [' +
            formatValue(perf.low) +
            ', ' +
            formatValue(perf.high) +
            '], confidence ' +
            formatPercent(region.confidence)
          : 'no performance estimate'),
    });

    group.append(
      svgEl('rect', {
        x: left,
        y: top,
        width: width,
        height: height,
        rx: 6,
        ry: 6,
        class: 'cell-base',
        fill: fill,
        stroke: '#0b0f14',
        'stroke-width': 1,
      })
    );

    if (support !== 'observed' && PATTERN_IDS[support]) {
      group.append(
        svgEl('rect', {
          x: left,
          y: top,
          width: width,
          height: height,
          rx: 6,
          ry: 6,
          fill: 'url(#' + PATTERN_IDS[support] + ')',
          'pointer-events': 'none',
          opacity: 0.55,
        })
      );
    }

    group.append(
      svgText(left + 12, top + 18, (SUPPORT_LABEL[support] || support).toUpperCase(), {
        'font-family': 'ui-monospace, SFMono-Regular, Menlo, monospace',
        'font-size': '9',
        'letter-spacing': '0.1em',
        fill: '#0b0f14',
        opacity: 0.7,
      })
    );

    if (support === 'extrapolated' || support === 'unknown') {
      const warning = svgText(left + width - 12, top + 19, '⚠', {
        'text-anchor': 'end',
        'font-size': '14',
        fill: support === 'extrapolated' ? '#7c2d12' : '#1e293b',
      });
      const warningTitle = svgEl('title');
      warningTitle.textContent =
        support === 'extrapolated'
          ? 'Extrapolated beyond measured support'
          : 'Unknown: insufficient evidence; the sheet abstains';
      warning.append(warningTitle);
      group.append(warning);
    }

    if (hasInterval) {
      group.append(
        svgText(left + 12, top + 40, formatValue(perf.mid), {
          'font-family': 'ui-monospace, SFMono-Regular, Menlo, monospace',
          'font-size': '17',
          'font-weight': '650',
          fill: '#0b0f14',
        })
      );

      const trackX = left + 12;
      const trackWidth = Math.max(20, width - 24);
      const trackY = top + 48;
      group.append(
        svgEl('rect', {
          x: trackX,
          y: trackY,
          width: trackWidth,
          height: 5,
          rx: 2.5,
          fill: 'rgba(11, 15, 20, 0.35)',
        })
      );
      const intervalX = trackX + Math.max(0, Math.min(1, perf.low)) * trackWidth;
      const intervalRight =
        trackX + Math.max(0, Math.min(1, perf.high)) * trackWidth;
      group.append(
        svgEl('rect', {
          x: intervalX,
          y: trackY,
          width: Math.max(3, intervalRight - intervalX),
          height: 5,
          rx: 2.5,
          fill: 'rgba(11, 15, 20, 0.9)',
          opacity: 0.45 + 0.55 * Math.max(0, Math.min(1, region.confidence || 0)),
        })
      );
      const midX = trackX + Math.max(0, Math.min(1, perf.mid)) * trackWidth;
      group.append(
        svgEl('line', {
          x1: midX,
          y1: trackY - 1,
          x2: midX,
          y2: trackY + 6,
          stroke: 'rgba(255, 255, 255, 0.85)',
          'stroke-width': 1.2,
        })
      );

      group.append(
        svgText(
          left + 12,
          top + height - 5,
          formatValue(perf.low) + '–' + formatValue(perf.high),
          {
            'font-family': 'ui-monospace, SFMono-Regular, Menlo, monospace',
            'font-size': '8.5',
            fill: '#0b0f14',
            opacity: 0.72,
          }
        )
      );
      group.append(
        svgText(
          left + width - 12,
          top + height - 5,
          'conf ' + formatPercent(region.confidence),
          {
            'text-anchor': 'end',
            'font-family': 'ui-monospace, SFMono-Regular, Menlo, monospace',
            'font-size': '8.5',
            fill: '#0b0f14',
            opacity: 0.72,
          }
        )
      );
    } else {
      group.append(
        svgText(left + 12, top + 40, 'no estimate', {
          'font-family': 'ui-monospace, SFMono-Regular, Menlo, monospace',
          'font-size': '12',
          fill: '#0b0f14',
          opacity: 0.8,
        })
      );
      group.append(
        svgText(left + 12, top + height - 5, 'interval withheld', {
          'font-family': 'ui-monospace, SFMono-Regular, Menlo, monospace',
          'font-size': '8.5',
          fill: '#0b0f14',
          opacity: 0.65,
        })
      );
    }

    const cellTitle = svgEl('title');
    cellTitle.textContent =
      region.id +
      ' · ' +
      (SUPPORT_LABEL[support] || support) +
      ' · ' +
      region.context_length +
      ' tokens · d' +
      region.difficulty +
      (hasInterval
        ? ' · ' + formatValue(perf.mid) + ' [' + formatValue(perf.low) + ', ' + formatValue(perf.high) + ']'
        : ' · no estimate');
    group.append(cellTitle);

    group.addEventListener('click', () => {
      selectRegion(region.id);
      openInspector('region', region.id);
    });
    group.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ' || event.key === 'Spacebar') {
        event.preventDefault();
        selectRegion(region.id);
        openInspector('region', region.id);
      }
    });

    cellGroups.push(group);
    svg.append(group);
  }

  /* Legend --------------------------------------------------------------- */

  svg.append(
    svgEl('line', {
      x1: PLOT.left,
      y1: 392,
      x2: PLOT.right,
      y2: 392,
      stroke: '#1f2b38',
      'stroke-width': 1,
    })
  );
  svg.append(
    svgText(PLOT.left, 410, 'SUPPORT CLASSES', {
      'font-family': 'ui-monospace, SFMono-Regular, Menlo, monospace',
      'font-size': '9',
      'letter-spacing': '0.12em',
      fill: '#93a4b5',
    })
  );

  const counts = {};
  for (const region of regions) {
    counts[region.support] = (counts[region.support] || 0) + 1;
  }

  Object.keys(SUPPORT_FILL).forEach((support, index) => {
    const x = LEGEND_X[index] || PLOT.left + index * 250;
    const y = 418;
    const swatch = svgEl('g', { 'data-support': support });
    swatch.append(
      svgEl('rect', {
        x: x,
        y: y,
        width: 22,
        height: 14,
        rx: 3,
        fill: SUPPORT_FILL[support],
        stroke: 'rgba(255, 255, 255, 0.25)',
        'stroke-width': 1,
      })
    );
    if (support !== 'observed' && PATTERN_IDS[support]) {
      swatch.append(
        svgEl('rect', {
          x: x,
          y: y,
          width: 22,
          height: 14,
          rx: 3,
          fill: 'url(#' + PATTERN_IDS[support] + ')',
          opacity: 0.55,
        })
      );
    }
    swatch.append(
      svgText(
        x + 30,
        y + 11.5,
        (SUPPORT_LABEL[support] || support) + ' · ' + (counts[support] || 0),
        {
          'font-size': '11.5',
          fill: '#c2cfdc',
        }
      )
    );
    svg.append(swatch);
  });

  svg.append(
    svgText(
      PLOT.right,
      444,
      'colour + pattern encode support · ⚠ marks extrapolated / unknown',
      {
        'text-anchor': 'end',
        'font-size': '9',
        fill: '#8093a8',
      }
    )
  );
}
