/**
 * Model Sheet — interactive slice graph.
 *
 * Renders the operator-profile slice into #graph-svg with SVG elements created
 * via createElementNS. Columns follow node.column (L0-L7), rows follow
 * node.row. Edges are typed by edge.kind, and every node is keyboard-focusable
 * and opens the inspector on click / Enter / Space.
 */

import { openInspector } from './inspector.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

const WIDTH = 1200;
const HEIGHT = 520;
const COL_LEFT = 72;
const COL_WIDTH = 138;
const ROW_Y = [150, 268, 386];
const NODE_W = 112;
const NODE_H = 54;
const NODE_RX = 10;

const NODE_STYLE = {
  embedding: { fill: '#0f3b39', stroke: '#2dd4bf' },
  attention: { fill: '#122c47', stroke: '#60a5fa' },
  mlp: { fill: '#1b3323', stroke: '#4ade80' },
  norm: { fill: '#25253c', stroke: '#a5b4fc' },
  head: { fill: '#3d2f10', stroke: '#fbbf24' },
};

const EDGE_STYLE = {
  data_flow: { stroke: '#2dd4bf', width: 1.9, dash: null, curve: 0, opacity: 0.85 },
  residual: { stroke: '#60a5fa', width: 1.7, dash: '8 6', curve: 34, opacity: 0.8 },
  weight_mediated: { stroke: '#94a3b8', width: 1.1, dash: null, curve: -18, opacity: 0.55 },
  causal_influence: { stroke: '#fbbf24', width: 3.2, dash: null, curve: 14, opacity: 0.9 },
  sensitivity: { stroke: '#c084fc', width: 1.3, dash: '2 5', curve: 12, opacity: 0.72 },
};

const EDGE_LABELS = {
  data_flow: 'data flow',
  residual: 'residual',
  weight_mediated: 'weight-mediated',
  causal_influence: 'causal influence',
  sensitivity: 'sensitivity',
};

const EDGE_LEGEND_X = [72, 250, 430, 680, 890];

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

function shortCount(value) {
  if (!Number.isFinite(value)) return '—';
  if (value >= 1e6) return (value / 1e6).toFixed(1).replace(/\.0$/, '') + 'M';
  if (value >= 1e3) return (value / 1e3).toFixed(1).replace(/\.0$/, '') + 'K';
  return String(value);
}

function columnX(column) {
  return COL_LEFT + COL_WIDTH * (column + 0.5);
}

function nodeLabel(node) {
  if (node.kind === 'embedding') return 'Embed';
  if (node.kind === 'head') return 'Head';
  const isSsm = typeof node.label === 'string' && node.label.startsWith('SSM');
  const isSwa = typeof node.label === 'string' && node.label.startsWith('SWA');
  const isMoe = typeof node.label === 'string' && node.label.startsWith('MoE');
  const prefix = isSsm
    ? 'SSM'
    : isSwa
      ? 'SWA'
      : isMoe
        ? 'MoE'
        : { attention: 'Attn', mlp: 'MLP', norm: 'Norm' }[node.kind] || 'Node';
  const match = typeof node.label === 'string' && node.label.match(/\bL(\d+)\b/);
  const base = match ? prefix + ' L' + match[1] : prefix + ' L' + node.layer;
  return node.loop_passes > 1 && node.kind === 'norm' ? base + ' ↻' + node.loop_passes + '×' : base;
}

function nodeMeta(node, heads) {
  const shape = (node.shape || []).map((value) => Number(value).toLocaleString('en-US'));
  if (node.kind === 'embedding') return shape.join(' × ');
  if (node.kind === 'head') return node.params ? 'head · ' + shortCount(node.params) : 'tied · 0';
  if (node.kind === 'attention') {
    if (typeof node.label === 'string' && node.label.startsWith('SSM')) {
      return 'SSM mixer · ' + shortCount(node.params);
    }
    return (heads || '—') + ' heads · ' + shortCount(node.params);
  }
  if (node.kind === 'norm') return 'RMSNorm · ' + shortCount(node.params);
  if (typeof node.label === 'string' && node.label.startsWith('MoE')) {
    return 'MoE · ' + shortCount(node.params);
  }
  const act = typeof node.label === 'string' && node.label.includes('SwiGLU') ? 'SwiGLU' : 'GELU';
  return act + ' · ' + shortCount(node.params);
}

/** Point on the boundary of a node rectangle, in the direction of `toward`. */
function boundaryPoint(center, toward, halfWidth, halfHeight) {
  const dx = toward.x - center.x;
  const dy = toward.y - center.y;
  if (!dx && !dy) return { x: center.x, y: center.y };
  const scale = 1 / Math.max(Math.abs(dx) / halfWidth, Math.abs(dy) / halfHeight);
  return { x: center.x + dx * scale, y: center.y + dy * scale };
}

/* --------------------------------------------------------------------------
 * Renderer
 * ----------------------------------------------------------------------- */

export function renderGraph(sheet) {
  const svg = document.getElementById('graph-svg');
  if (!svg) return;

  svg.replaceChildren();
  svg.classList.remove('is-highlighting');

  if (!sheet || !sheet.slice) {
    svg.setAttribute('viewBox', '0 0 ' + WIDTH + ' ' + HEIGHT);
    svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
    return;
  }

  const nodes = sheet.slice.nodes || [];
  const edges = sheet.slice.edges || [];
  const heads = (sheet.model || {}).heads;
  const hfArch = (sheet.model && sheet.model.hf_architecture) || null;
  const hfFields = (hfArch && hfArch.fields) || {};
  const hfLayerCount = Number(hfFields.num_hidden_layers) || 0;
  const hasHfTrack = Boolean(hfArch && hfLayerCount > 0);
  const maxCol = Math.max(
    nodes.reduce((acc, n) => Math.max(acc, Number(n.column) || 0), 7),
    hasHfTrack ? hfLayerCount + 1 : 7
  );
  const colCount = maxCol + 1;
  const svgWidth = Math.max(WIDTH, COL_LEFT * 2 + colCount * COL_WIDTH);
  const svgHeight = hasHfTrack ? HEIGHT + 88 : HEIGHT;

  svg.setAttribute('viewBox', '0 0 ' + svgWidth + ' ' + svgHeight);
  svg.setAttribute('preserveAspectRatio', 'xMinYMid meet');
  svg.style.minWidth = maxCol > 7 ? svgWidth + 'px' : '';
  svg.style.width = maxCol > 7 ? svgWidth + 'px' : '';
  svg.style.height = maxCol > 7 ? svgHeight + 'px' : '';

  const rootTitle = svgEl('title');
  rootTitle.textContent =
    'Model slice graph: ' + nodes.length + ' nodes and ' + edges.length + ' edges';
  svg.append(rootTitle);

  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  const positions = new Map();
  for (const node of nodes) {
    positions.set(node.id, {
      x: columnX(node.column),
      y: ROW_Y[node.row] !== undefined ? ROW_Y[node.row] : ROW_Y[0],
    });
  }

  /* Competency-edge candidate clusters (M5): mark the slice nodes that host a
   * cluster so the competency layers stand out against ordinary nodes. */
  const competencyNodeIds = new Set();
  const competencyClusters =
    (sheet.competency_map && sheet.competency_map.clusters) || [];
  for (const cluster of competencyClusters) {
    for (const nodeId of (cluster && cluster.slice_nodes) || []) {
      competencyNodeIds.add(nodeId);
    }
  }

  /* Caption + column headers + row labels ------------------------------- */

  const loopInfo = (sheet.slice && sheet.slice.loop) || (sheet.model && sheet.model.loop) || null;
  const captionText =
    'operator profile · ' +
    nodes.length +
    ' nodes · ' +
    edges.length +
    ' edges' +
    (loopInfo && loopInfo.count > 1
      ? ' · ↻ LOOPED ' +
        loopInfo.count +
        '× [L' +
        loopInfo.start +
        '–L' +
        (loopInfo.end - 1) +
        '] → ' +
        loopInfo.effective_layers +
        ' effective layers'
      : '');
  svg.append(
    svgText(30, 24, captionText, {
      'font-family': 'ui-monospace, SFMono-Regular, Menlo, monospace',
      'font-size': '10',
      fill: loopInfo && loopInfo.count > 1 ? '#2dd4bf' : '#93a4b5',
      'letter-spacing': '0.06em',
    })
  );

  // Shaded backdrop band for recurrent loop core blocks (derived from GGUF loop metadata)
  if (loopInfo && loopInfo.count > 1) {
    const startCol = Number(loopInfo.start) + 1;
    const endCol = Number(loopInfo.end);
    const bandX = columnX(startCol) - COL_WIDTH * 0.48;
    const bandW = (endCol - startCol + 1) * COL_WIDTH - COL_WIDTH * 0.04;
    svg.append(
      svgEl('rect', {
        x: bandX,
        y: 38,
        width: bandW,
        height: HEIGHT - 56,
        rx: 10,
        fill: 'rgba(45, 212, 191, 0.06)',
        stroke: 'rgba(45, 212, 191, 0.42)',
        'stroke-width': 1.2,
        'stroke-dasharray': '5 4',
      })
    );
    svg.append(
      svgText(
        bandX + bandW / 2,
        49,
        '↻ LOOPED CORE · L' +
          loopInfo.start +
          '–L' +
          (loopInfo.end - 1) +
          ' (' +
          loopInfo.count +
          '× PASSES → ' +
          loopInfo.effective_layers +
          ' EFFECTIVE LAYERS)',
        {
          'text-anchor': 'middle',
          'font-family': 'ui-monospace, SFMono-Regular, Menlo, monospace',
          'font-size': '9.5',
          'font-weight': '700',
          'letter-spacing': '0.07em',
          fill: '#2dd4bf',
        }
      )
    );
  }

  for (let column = 0; column < colCount; column += 1) {
    let label;
    if (maxCol === 7) {
      label = column === 0 ? 'L0 · embed' : column === 7 ? 'L7 · head' : 'L' + column;
    } else if (column === 0) {
      label = 'Embed';
    } else if (column === maxCol) {
      label = 'Head';
    } else {
      const idx = column - 1;
      const inLoop =
        loopInfo &&
        loopInfo.count > 1 &&
        idx >= Number(loopInfo.start) &&
        idx < Number(loopInfo.end);
      label = 'L' + idx + (inLoop ? ' ↻' : '');
    }
    const isLoopCol =
      loopInfo &&
      loopInfo.count > 1 &&
      column > 0 &&
      column < maxCol &&
      column - 1 >= Number(loopInfo.start) &&
      column - 1 < Number(loopInfo.end);
    svg.append(
      svgText(columnX(column), 64, label, {
        'text-anchor': 'middle',
        'font-family': 'ui-monospace, SFMono-Regular, Menlo, monospace',
        'font-size': '10.5',
        'letter-spacing': '0.08em',
        fill: isLoopCol ? '#2dd4bf' : '#93a4b5',
      })
    );
  }

  svg.append(
    svgEl('line', {
      x1: COL_LEFT,
      y1: 80,
      x2: svgWidth - 24,
      y2: 80,
      stroke: '#1f2b38',
      'stroke-width': 1,
    })
  );

  ['r0', 'r1', 'r2'].forEach((label, row) => {
    svg.append(
      svgText(30, ROW_Y[row] + 4, label, {
        'font-family': 'ui-monospace, SFMono-Regular, Menlo, monospace',
        'font-size': '9.5',
        fill: '#8093a8',
      })
    );
  });

  /* Arrowhead markers ---------------------------------------------------- */

  const defs = svgEl('defs');
  for (const [kind, style] of Object.entries(EDGE_STYLE)) {
    const marker = svgEl('marker', {
      id: 'graph-arrow-' + kind,
      viewBox: '0 0 10 10',
      refX: '9',
      refY: '5',
      markerWidth: '7',
      markerHeight: '7',
      orient: 'auto',
      markerUnits: 'userSpaceOnUse',
    });
    marker.append(svgEl('path', { d: 'M 0 0 L 10 5 L 0 10 z', fill: style.stroke }));
    defs.append(marker);
  }
  svg.append(defs);

  /* Edges ---------------------------------------------------------------- */

  const edgeElements = [];

  edges.forEach((edge, index) => {
    const source = positions.get(edge.source);
    const target = positions.get(edge.target);
    if (!source || !target) return;

    if (edge.loop_back) {
      const arcY = HEIGHT - 14;
      const sx = source.x;
      const sy = source.y + NODE_H / 2 + 3;
      const ex = target.x;
      const ey = target.y + NODE_H / 2 + 3;
      const loopPath =
        'M ' + sx + ' ' + sy +
        ' C ' + sx + ' ' + arcY + ', ' + ex + ' ' + arcY + ', ' + ex + ' ' + ey;
      const lp = svgEl('path', {
        d: loopPath,
        class: 'edge edge-loop-back',
        'data-edge-id': edge.id,
        'data-edge-kind': edge.kind,
        'data-source': edge.source,
        'data-target': edge.target,
        fill: 'none',
        stroke: '#2dd4bf',
        'stroke-width': 2.4,
        'stroke-linecap': 'round',
        'stroke-dasharray': '7 4',
        opacity: 0.92,
        'marker-end': 'url(#graph-arrow-residual)',
        'pointer-events': 'none',
      });
      svg.append(lp);
      svg.append(
        svgText((sx + ex) / 2, arcY - 6, edge.label || '↻ recurrent loop', {
          'text-anchor': 'middle',
          'font-family': 'ui-monospace, SFMono-Regular, Menlo, monospace',
          'font-size': '10',
          'font-weight': '700',
          fill: '#2dd4bf',
        })
      );
      edgeElements.push({ element: lp, source: edge.source, target: edge.target });
      return;
    }

    const style = EDGE_STYLE[edge.kind] || EDGE_STYLE.data_flow;
    const start = boundaryPoint(source, target, NODE_W / 2 + 4, NODE_H / 2 + 4);
    const end = boundaryPoint(target, source, NODE_W / 2 + 4, NODE_H / 2 + 4);

    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const length = Math.hypot(dx, dy) || 1;
    const midX = (start.x + end.x) / 2;
    const midY = (start.y + end.y) / 2;

    let control = null;
    const sourceNode = nodeById.get(edge.source);
    const targetNode = nodeById.get(edge.target);
    const sameColumn = Math.abs(dx) < 1;
    const rowSpan =
      sourceNode && targetNode ? Math.abs(sourceNode.row - targetNode.row) : 0;

    if (style.curve) {
      let offset = Math.abs(style.curve);
      if (Math.abs(dx) > Math.abs(dy) && length > 300) {
        offset += Math.min(90, length * 0.09);
      }
      const sign = style.curve < 0 ? -1 : index % 2 === 0 ? 1 : -1;
      control = {
        x: midX + (-dy / length) * offset * sign,
        y: midY + (dx / length) * offset * sign,
      };
    } else if (sameColumn && rowSpan >= 2) {
      // Route around the normalization node between attention and MLP.
      control = { x: midX + 130, y: midY };
    }

    const pathData = control
      ? 'M ' + start.x + ' ' + start.y +
        ' Q ' + control.x + ' ' + control.y + ' ' + end.x + ' ' + end.y
      : 'M ' + start.x + ' ' + start.y + ' L ' + end.x + ' ' + end.y;

    const path = svgEl('path', {
      d: pathData,
      class: 'edge edge-' + edge.kind,
      'data-edge-id': edge.id,
      'data-edge-kind': edge.kind,
      'data-source': edge.source,
      'data-target': edge.target,
      fill: 'none',
      stroke: style.stroke,
      'stroke-width': style.width,
      'stroke-linecap': 'round',
      'stroke-dasharray': style.dash,
      opacity: style.opacity,
      'marker-end': 'url(#graph-arrow-' + edge.kind + ')',
      'pointer-events': 'none',
    });
    path.append(
      (() => {
        const title = svgEl('title');
        title.textContent =
          edge.kind +
          ': ' +
          edge.source +
          ' → ' +
          edge.target +
          ' (weight ' +
          edge.weight +
          ', influence ' +
          edge.influence +
          ')';
        return title;
      })()
    );
    svg.append(path);
    edgeElements.push({ element: path, source: edge.source, target: edge.target });
  });

  /* Nodes ---------------------------------------------------------------- */

  const nodeElements = new Map();
  const neighbours = new Map(nodes.map((node) => [node.id, new Set([node.id])]));
  for (const edge of edges) {
    if (!neighbours.has(edge.source) || !neighbours.has(edge.target)) continue;
    neighbours.get(edge.source).add(edge.target);
    neighbours.get(edge.target).add(edge.source);
  }

  function clearHighlight() {
    svg.classList.remove('is-highlighting');
    for (const element of nodeElements.values()) element.classList.remove('is-related');
    for (const edge of edgeElements) edge.element.classList.remove('is-related');
  }

  function highlight(nodeId) {
    const related = neighbours.get(nodeId);
    if (!related) return;
    svg.classList.add('is-highlighting');
    for (const [id, element] of nodeElements) {
      element.classList.toggle('is-related', related.has(id));
    }
    for (const edge of edgeElements) {
      edge.element.classList.toggle(
        'is-related',
        edge.source === nodeId || edge.target === nodeId
      );
    }
  }

  function selectNode(nodeId) {
    for (const element of nodeElements.values()) {
      element.classList.remove('is-selected');
    }
    const selected = nodeElements.get(nodeId);
    if (selected) selected.classList.add('is-selected');
  }

  for (const node of nodes) {
    const position = positions.get(node.id);
    const style = NODE_STYLE[node.kind] || NODE_STYLE.norm;
    const group = svgEl('g', {
      class: 'node node-kind-' + node.kind,
      'data-node-id': node.id,
      'data-node-kind': node.kind,
      tabindex: '0',
      role: 'button',
      'aria-label':
        node.label +
        ', ' +
        node.kind +
        ' node, layer ' +
        node.layer +
        ', column ' +
        node.column +
        ', row ' +
        node.row +
        ', ' +
        Number(node.params || 0).toLocaleString('en-US') +
        ' parameters',
    });

    group.append(
      svgEl('rect', {
        x: position.x - NODE_W / 2,
        y: position.y - NODE_H / 2,
        width: NODE_W,
        height: NODE_H,
        rx: NODE_RX,
        ry: NODE_RX,
        class: 'node-shape',
        fill: style.fill,
        stroke: style.stroke,
        'stroke-width': 1.4,
      })
    );

    if (competencyNodeIds.has(node.id)) {
      group.classList.add('is-competency-node');
      group.setAttribute('data-competency-cluster', 'true');
      group.setAttribute(
        'aria-label',
        group.getAttribute('aria-label') + ', competency edge cluster node'
      );
    }
    group.append(
      svgText(position.x, position.y - 5, nodeLabel(node), {
        'text-anchor': 'middle',
        'font-family': 'system-ui, -apple-system, Segoe UI, Roboto, sans-serif',
        'font-size': '12',
        'font-weight': '650',
        fill: '#e6edf3',
        'pointer-events': 'none',
      })
    );
    group.append(
      svgText(position.x, position.y + 13, nodeMeta(node, heads), {
        'text-anchor': 'middle',
        'font-family': 'ui-monospace, SFMono-Regular, Menlo, monospace',
        'font-size': '8.5',
        fill: '#c2cfdc',
        opacity: '0.85',
        'pointer-events': 'none',
      })
    );

    const title = svgEl('title');
    title.textContent =
      node.label +
      ' · ' +
      node.component_ref +
      ' · hash ' +
      (node.hash || '').slice(0, 12);
    group.append(title);

    group.addEventListener('click', () => {
      selectNode(node.id);
      openInspector('node', node.id);
    });
    group.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ' || event.key === 'Spacebar') {
        event.preventDefault();
        selectNode(node.id);
        openInspector('node', node.id);
      }
    });
    group.addEventListener('mouseenter', () => highlight(node.id));
    group.addEventListener('mouseleave', clearHighlight);
    group.addEventListener('focus', () => highlight(node.id));
    group.addEventListener('blur', clearHighlight);

    svg.append(group);
    nodeElements.set(node.id, group);
  }

  /* Edge legend ---------------------------------------------------------- */

  svg.append(
    svgEl('line', {
      x1: COL_LEFT,
      y1: 438,
      x2: 1176,
      y2: 438,
      stroke: '#1f2b38',
      'stroke-width': 1,
    })
  );
  svg.append(
    svgText(COL_LEFT, 456, 'EDGE CLASSES', {
      'font-family': 'ui-monospace, SFMono-Regular, Menlo, monospace',
      'font-size': '9',
      'letter-spacing': '0.12em',
      fill: '#93a4b5',
    })
  );

  Object.keys(EDGE_STYLE).forEach((kind, index) => {
    const style = EDGE_STYLE[kind];
    const x = EDGE_LEGEND_X[index];
    const y = 476;
    svg.append(
      svgEl('line', {
        x1: x,
        y1: y,
        x2: x + 34,
        y2: y,
        stroke: style.stroke,
        'stroke-width': style.width,
        'stroke-dasharray': style.dash,
        opacity: style.opacity,
      })
    );
    svg.append(
      svgText(x + 40, y + 3.5, EDGE_LABELS[kind], {
        'font-size': '10',
        fill: '#93a4b5',
      })
    );
  });

  svg.append(
    svgText(1176, 496, 'hover or focus a node to isolate its neighbourhood', {
      'text-anchor': 'end',
      'font-size': '9',
      fill: '#8093a8',
    })
  );

  /* Ported Hugging Face Declared Layers track (column-aligned) ----------- */
  if (hasHfTrack) {
    const trackTop = HEIGHT + 6;
    svg.append(
      svgEl('line', {
        x1: COL_LEFT,
        y1: trackTop,
        x2: svgWidth - 24,
        y2: trackTop,
        stroke: '#243548',
        'stroke-width': 1,
      })
    );
    const hfTitle =
      'PORTED HF LAYERS (' +
      (hfArch.hf_repo ? 'hf://' + hfArch.hf_repo : hfArch.source || 'config.json') +
      ' · ' +
      hfLayerCount +
      'L · aligned alongside derived slice)';
    svg.append(
      svgText(COL_LEFT, trackTop + 16, hfTitle, {
        'font-family': 'ui-monospace, SFMono-Regular, Menlo, monospace',
        'font-size': '9.5',
        'font-weight': '700',
        'letter-spacing': '0.07em',
        fill: '#93c5fd',
      })
    );

    const layerTypes = Array.isArray(hfFields.layer_types) ? hfFields.layer_types : [];
    const localIds = new Set(Array.isArray(hfFields.local_layer_ids) ? hfFields.local_layer_ids : []);
    const hfLoop = hfFields.loop_config && typeof hfFields.loop_config === 'object' ? hfFields.loop_config : null;
    const isMoeHf = Number(hfFields.num_local_experts || 0) > 0;
    const derivedLayers = Array.isArray(sheet.layers) ? sheet.layers : [];
    const cardY = trackTop + 26;
    const cardH = 44;

    // Embedding box on col 0
    const embX = columnX(0) - NODE_W / 2;
    svg.append(
      svgEl('rect', {
        x: embX,
        y: cardY,
        width: NODE_W,
        height: cardH,
        rx: 6,
        fill: 'rgba(96, 165, 250, 0.08)',
        stroke: 'rgba(96, 165, 250, 0.45)',
        'stroke-width': 1,
        'stroke-dasharray': '3 2',
      })
    );
    svg.append(
      svgText(columnX(0), cardY + 18, 'HF Embed', {
        'text-anchor': 'middle',
        'font-family': 'ui-monospace, SFMono-Regular, Menlo, monospace',
        'font-size': '10',
        'font-weight': '600',
        fill: '#bfdbfe',
      })
    );
    svg.append(
      svgText(columnX(0), cardY + 34, (hfFields.vocab_size || '—') + ' × ' + (hfFields.hidden_size || '—'), {
        'text-anchor': 'middle',
        'font-family': 'ui-monospace, SFMono-Regular, Menlo, monospace',
        'font-size': '9',
        fill: '#93a4b5',
      })
    );

    for (let idx = 0; idx < hfLayerCount; idx += 1) {
      const col = idx + 1;
      const cx = columnX(col);
      let hfKind = 'GQA';
      let hfMode = 'full';
      if (idx < layerTypes.length) {
        const lt = String(layerTypes[idx]).toLowerCase();
        if (lt.includes('linear') || lt.includes('ssm') || lt.includes('mamba')) {
          hfKind = 'HF Linear';
          hfMode = 'ssm';
        } else {
          hfKind = 'HF Full Attn';
          hfMode = 'full';
        }
      } else if (localIds.size > 0) {
        if (localIds.has(idx)) {
          hfKind = 'HF SWA';
          hfMode = 'swa';
        } else {
          hfKind = 'HF Full Attn';
          hfMode = 'full';
        }
      } else {
        hfKind = 'HF GQA';
        hfMode = 'full';
      }

      const inHfLoop =
        hfLoop &&
        typeof hfLoop.start_layer === 'number' &&
        typeof hfLoop.end_layer === 'number' &&
        idx >= hfLoop.start_layer &&
        idx < hfLoop.end_layer;
      const derived = derivedLayers[idx];
      const derivedMode = derived ? derived.attention_mode || 'full' : null;
      const matchesDerived = !derived || derivedMode === hfMode;
      const strokeColor = matchesDerived ? 'rgba(96, 165, 250, 0.55)' : 'rgba(251, 191, 36, 0.78)';
      const fillColor = matchesDerived ? 'rgba(96, 165, 250, 0.09)' : 'rgba(251, 191, 36, 0.10)';

      svg.append(
        svgEl('rect', {
          x: cx - NODE_W / 2,
          y: cardY,
          width: NODE_W,
          height: cardH,
          rx: 6,
          fill: fillColor,
          stroke: strokeColor,
          'stroke-width': 1.1,
          'stroke-dasharray': '3 2',
        })
      );
      svg.append(
        svgText(cx, cardY + 18, hfKind + ' L' + idx + (inHfLoop ? ' ↻' : ''), {
          'text-anchor': 'middle',
          'font-family': 'ui-monospace, SFMono-Regular, Menlo, monospace',
          'font-size': '10',
          'font-weight': '600',
          fill: matchesDerived ? '#bfdbfe' : '#fde68a',
        })
      );
      const subText =
        (isMoeHf ? 'MoE · ' : (hfFields.hidden_act ? hfFields.hidden_act + ' · ' : '')) +
        (matchesDerived ? '✓ match' : '⚠ diff');
      svg.append(
        svgText(cx, cardY + 34, subText, {
          'text-anchor': 'middle',
          'font-family': 'ui-monospace, SFMono-Regular, Menlo, monospace',
          'font-size': '9',
          fill: matchesDerived ? '#93a4b5' : '#fbbf24',
        })
      );
    }

    // Head box on col hfLayerCount + 1
    const headX = columnX(hfLayerCount + 1) - NODE_W / 2;
    svg.append(
      svgEl('rect', {
        x: headX,
        y: cardY,
        width: NODE_W,
        height: cardH,
        rx: 6,
        fill: 'rgba(96, 165, 250, 0.08)',
        stroke: 'rgba(96, 165, 250, 0.45)',
        'stroke-width': 1,
        'stroke-dasharray': '3 2',
      })
    );
    svg.append(
      svgText(columnX(hfLayerCount + 1), cardY + 18, 'HF LM Head', {
        'text-anchor': 'middle',
        'font-family': 'ui-monospace, SFMono-Regular, Menlo, monospace',
        'font-size': '10',
        'font-weight': '600',
        fill: '#bfdbfe',
      })
    );
    svg.append(
      svgText(
        columnX(hfLayerCount + 1),
        cardY + 34,
        hfFields.tie_word_embeddings ? 'tied emb' : 'linear head',
        {
          'text-anchor': 'middle',
          'font-family': 'ui-monospace, SFMono-Regular, Menlo, monospace',
          'font-size': '9',
          fill: '#93a4b5',
        }
      )
    );
  }
}
