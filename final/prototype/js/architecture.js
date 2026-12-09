/**
 * Model Sheet — HF-Style Architecture & Full 2019 Transformer Diagram.
 *
 * Renders:
 *   1. Hugging Face style model-card & config specification grid.
 *   2. Optional HF Reference Citation (strictly informational — never replaces
 *      the weight- and format-derived architecture map).
 *   3. Classic bottom-to-top Transformer architecture diagram (Vaswani et al. /
 *      2019 style) derived directly from the model's tensors, layers, and loop /
 *      MoE / SWA / SSM metadata.
 *
 * Pure DOM + SVG, zero external dependencies, zero external URLs.
 */

const SVG_NS = 'http://www.w3.org/2000/svg';

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function svgEl(tag, attrs) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v !== undefined && v !== null) node.setAttribute(k, String(v));
  }
  return node;
}

function svgText(x, y, text, attrs) {
  const node = svgEl('text', { x, y, ...(attrs || {}) });
  node.textContent = String(text);
  return node;
}

function shortParams(n) {
  const v = Number(n) || 0;
  if (v >= 1e9) return (v / 1e9).toFixed(2) + 'B';
  if (v >= 1e6) return (v / 1e6).toFixed(1) + 'M';
  if (v >= 1e3) return (v / 1e3).toFixed(1) + 'K';
  return String(v);
}

/**
 * Return a Hugging Face repo slug ONLY if explicitly declared in model metadata.
 * Never guess or fabricate external repository names from a filename.
 */
function declaredHfCitation(model) {
  if (model && model.hf_repo) {
    return { repo: String(model.hf_repo), note: 'Declared in model metadata (citation only; diagram below is derived from weights).' };
  }
  return null;
}

/**
 * Attention title/subtitle from the measured tensor inventory: which
 * projections exist per layer, not a template.
 */
function layerRange(a, b) {
  const f = (i) => 'L' + String(i).padStart(2, '0');
  return a === b ? f(a) : `${f(a)}–${f(b)}`;
}

/** "2 SWA · 18 CSA2 ratio 2 (3 Full, 15 Reuse) · …" from the declared stacks. */
function stackSummary(stacks) {
  return stacks
    .map((stack) => {
      const n = stack.last_layer - stack.first_layer + 1;
      if (stack.compress_ratio === 0) return `${n} SWA`;
      const counts = {};
      for (const g of stack.groups) {
        counts[g.role] = (counts[g.role] || 0) + g.repeat;
        if (g.reuse) counts.reuse = (counts.reuse || 0) + g.reuse * g.repeat;
      }
      const parts = ['full', 'reindex', 'reuse']
        .filter((r) => counts[r])
        .map((r) => `${counts[r]} ${r[0].toUpperCase() + r.slice(1)}`);
      return `${n} CSA2 ratio ${stack.compress_ratio} (${parts.join(', ')})`;
    })
    .join(' · ');
}

function inventoryAttention(specs) {
  const labels = (specs.inventory.attention_labels || []).join(' ');
  const kinds = specs.inventory.attention_kinds || {};
  let title = 'Attention';
  if (labels.includes('multi-query')) title = 'Multi-Query Attention';
  else if (labels.includes('grouped-query')) title = 'Grouped-Query Attention';
  else if (labels.includes('multi-head')) title = 'Multi-Head Attention';
  const lowRank = [];
  if (labels.includes('low-rank Q')) lowRank.push('Q');
  if (labels.includes('low-rank grouped O')) lowRank.push('grouped O');
  if (lowRank.length) title += ` (low-rank ${lowRank.join(' / ')})`;
  const window = (labels.match(/window (\d+)/) || [])[1];
  const parts = [];
  const sparse = (kinds.sparse || []).length;
  const swa = (kinds.swa || []).length;
  const full = (kinds.full || []).length;
  if (sparse) parts.push(`${sparse} sparse`);
  if (swa) parts.push(`${swa} window-${window || '?'}`);
  if (full) parts.push(`${full} full`);
  const heads = `${specs.model.heads || '—'}Q / ${specs.kvHeads || '—'}KV`;
  if (Array.isArray(specs.inventory.stacks) && specs.inventory.stacks.length) {
    return { title, sub: `${heads} · ${stackSummary(specs.inventory.stacks)}` };
  }
  return { title, sub: `${heads} · ${parts.join(' · ')}` };
}

function formatLayers(indices) {
  return indices.map((i) => 'L' + String(i).padStart(2, '0')).join(', ');
}

/** Parts outside the repeated decoder block, from the measured inventory. */
function extraParts(specs) {
  const inv = specs.inventory;
  if (!inv) return [];
  const lines = [];
  const comp = inv.by_component || {};
  if ((inv.engram_layers || []).length) {
    const engram = comp['layer.engram'];
    lines.push(`+ Engram ${formatLayers(inv.engram_layers)}`);
    if (engram) lines.push(`  (${shortParams(engram.params)})`);
  }
  const top = inv.non_layer || {};
  if (top.mtp && !inv.draft_head) lines.push(`+ MTP ×${inv.mtp_layers || '?'} (${shortParams(top.mtp.params)})`);
  if (top.vision) lines.push(`+ vision (${shortParams(top.vision.params)})`);
  if (top.projector) lines.push(`+ projector (${shortParams(top.projector.params)})`);
  return lines;
}

/**
 * Derive structural facts strictly from sheet.model, sheet.layers, and sheet.slice.
 */
function deriveArchitectureSpecs(sheet) {
  const model = (sheet && sheet.model) || {};
  const layers = (sheet && Array.isArray(sheet.layers) && sheet.layers) || [];
  const slice = (sheet && sheet.slice) || {};
  const loop = model.loop || slice.loop || null;
  const moe = model.moe || null;

  const physicalLayers = Number(model.layers) || layers.length || 0;
  const effectiveLayers =
    (loop && Number(loop.effective_layers)) || Number(model.effective_layers) || physicalLayers;

  let swaCount = 0;
  let sparseCount = 0;
  let fullAttnCount = 0;
  let ssmCount = 0;
  let moeLayers = 0;
  let loopCtrlTotal = 0;
  let kvHeads = null;

  for (const lp of layers) {
    const refs = Array.isArray(lp.component_refs) ? lp.component_refs : [];
    const mode =
      lp.attention_mode ||
      (refs.some((r) => String(r).includes('.ssm_')) ? 'ssm' : 'full');
    if (mode === 'swa') swaCount += 1;
    else if (mode === 'sparse' || mode === 'csa') sparseCount += 1;
    else if (mode === 'ssm') ssmCount += 1;
    else fullAttnCount += 1;
    if (lp.is_moe || refs.some((r) => String(r).includes('_exps.'))) moeLayers += 1;
    if (typeof lp.loop_ctrl_tensors === 'number') loopCtrlTotal += lp.loop_ctrl_tensors;
    if (kvHeads === null && lp.attention && lp.attention.kv_heads) {
      kvHeads = lp.attention.kv_heads;
    }
  }

  const embNode = (slice.nodes || []).find((n) => n.kind === 'embedding');
  const vocabSize = embNode && Array.isArray(embNode.shape) ? embNode.shape[0] : null;
  const mlpNode = (slice.nodes || []).find((n) => n.kind === 'mlp');
  const dFf = mlpNode && Array.isArray(mlpNode.shape) ? mlpNode.shape[1] : null;

  const inventory = model.inventory && typeof model.inventory === 'object' ? model.inventory : null;
  const engramLayers = layers.filter((lp) => lp.has_engram).map((lp) => lp.layer_index);

  return {
    model,
    loop,
    moe,
    inventory,
    engramLayers,
    sparseCount,
    physicalLayers,
    effectiveLayers,
    swaCount,
    fullAttnCount,
    ssmCount,
    moeLayers,
    loopCtrlTotal,
    kvHeads,
    vocabSize,
    dFf,
    nodeCount: (slice.nodes || []).length,
    edgeCount: (slice.edges || []).length,
  };
}

/* --------------------------------------------------------------------------
 * Classic 2019 Transformer Vertical Block Diagram (Pure SVG, Bottom -> Top)
 * ----------------------------------------------------------------------- */

function buildTransformerSvg(specs) {
  const isLooped = Boolean(specs.loop && specs.loop.count > 1);
  const W = 680;
  const H = isLooped ? 680 : 570;

  const svg = svgEl('svg', {
    class: 'arch-diagram-svg',
    viewBox: `0 0 ${W} ${H}`,
    role: 'img',
    'aria-label': 'Derived Transformer architecture block diagram',
  });

  const defs = svgEl('defs');
  const addMarker = (id, color) => {
    const m = svgEl('marker', {
      id,
      viewBox: '0 0 10 10',
      refX: '8.5',
      refY: '5',
      markerWidth: '6.5',
      markerHeight: '6.5',
      orient: 'auto',
    });
    m.append(svgEl('path', { d: 'M 0 0 L 10 5 L 0 10 z', fill: color }));
    defs.append(m);
  };
  addMarker('arch-arrow', '#94a3b8');
  addMarker('arch-arrow-loop', '#2dd4bf');
  addMarker('arch-arrow-res', '#60a5fa');
  svg.append(defs);

  const cx = 310;
  const boxW = 280;
  const bx = cx - boxW / 2;

  function drawBox(y, h, title, subtitle, fill, stroke, textColor = '#e6edf3') {
    svg.append(
      svgEl('rect', {
        x: bx,
        y,
        width: boxW,
        height: h,
        rx: 8,
        fill,
        stroke,
        'stroke-width': 1.4,
      })
    );
    svg.append(
      svgText(cx, y + (subtitle ? h * 0.44 : h * 0.58), title, {
        'text-anchor': 'middle',
        'font-family': 'system-ui, -apple-system, sans-serif',
        'font-size': '12.5',
        'font-weight': '700',
        fill: textColor,
      })
    );
    if (subtitle) {
      svg.append(
        svgText(cx, y + h * 0.76, subtitle, {
          'text-anchor': 'middle',
          'font-family': 'ui-monospace, SFMono-Regular, Menlo, monospace',
          'font-size': '10',
          fill: '#93a4b5',
        })
      );
    }
  }

  function drawUpArrow(yFrom, yTo, color = '#94a3b8', marker = 'arch-arrow') {
    svg.append(
      svgEl('line', {
        x1: cx,
        y1: yFrom,
        x2: cx,
        y2: yTo,
        stroke: color,
        'stroke-width': 1.6,
        'marker-end': `url(#${marker})`,
      })
    );
  }

  function drawResidualSkip(yStart, yEnd) {
    const railX = bx - 36;
    const d = `M ${cx} ${yStart} L ${railX} ${yStart} L ${railX} ${yEnd} L ${bx - 3} ${yEnd}`;
    svg.append(
      svgEl('path', {
        d,
        fill: 'none',
        stroke: '#60a5fa',
        'stroke-width': 1.4,
        'stroke-dasharray': '4 3',
        'marker-end': 'url(#arch-arrow-res)',
      })
    );
    svg.append(
      svgEl('circle', {
        cx: railX,
        cy: (yStart + yEnd) / 2,
        r: 9,
        fill: '#0f1722',
        stroke: '#60a5fa',
        'stroke-width': 1.2,
      })
    );
    svg.append(
      svgText(railX, (yStart + yEnd) / 2 + 4, '+', {
        'text-anchor': 'middle',
        'font-family': 'ui-monospace, SFMono-Regular, Menlo, monospace',
        'font-size': '12',
        'font-weight': '700',
        fill: '#93c5fd',
      })
    );
  }

  // Title caption
  svg.append(
    svgText(16, 22, 'DERIVED ARCHITECTURE DIAGRAM (BOTTOM → TOP · FROM WEIGHTS & METADATA)', {
      'font-family': 'ui-monospace, SFMono-Regular, Menlo, monospace',
      'font-size': '10',
      'font-weight': '600',
      'letter-spacing': '0.07em',
      fill: '#93a4b5',
    })
  );

  // Top: Output Probabilities -> LM Head -> Final Norm
  drawBox(38, 34, 'Output Probabilities (Softmax)', null, 'rgba(45, 212, 191, 0.12)', '#2dd4bf', '#5eead4');
  drawUpArrow(88, 74);
  const headSub = specs.vocabSize
    ? `output.weight · ${specs.model.d_model || '—'} → ${specs.vocabSize.toLocaleString('en-US')}`
    : 'output.weight (tied / linear)';
  drawBox(90, 42, 'Linear LM Head', headSub, 'rgba(96, 165, 250, 0.11)', '#60a5fa');
  drawUpArrow(148, 134);
  drawBox(150, 32, 'Final RMSNorm (output_norm.weight)', null, '#131b26', '#334155');

  // Middle block geometry
  let coreTop = 204;
  let coreBot = 456;

  if (isLooped) {
    const loop = specs.loop;
    const epiCount = specs.physicalLayers - loop.end;
    drawUpArrow(196, 184);
    drawBox(
      198,
      36,
      `Epilogue Blocks (×${epiCount})`,
      `L${String(loop.end).padStart(2, '0')}–L${String(specs.physicalLayers - 1).padStart(2, '0')} · 1× pass`,
      'rgba(148, 163, 184, 0.08)',
      '#475569'
    );
    coreTop = 252;
    coreBot = 492;
    drawUpArrow(coreTop, 236);
  } else {
    drawUpArrow(coreTop, 184);
  }

  // Main Decoder / Looped Core Container (classic 2019 Transformer N× box)
  const containerX = bx - 54;
  const containerW = boxW + 108;
  svg.append(
    svgEl('rect', {
      x: containerX,
      y: coreTop,
      width: containerW,
      height: coreBot - coreTop,
      rx: 14,
      fill: isLooped ? 'rgba(45, 212, 191, 0.05)' : 'rgba(148, 163, 184, 0.04)',
      stroke: isLooped ? '#2dd4bf' : '#475569',
      'stroke-width': isLooped ? 1.8 : 1.3,
      'stroke-dasharray': isLooped ? '6 4' : '4 3',
    })
  );

  // Stack / Loop multiplier badge on right edge
  const badgeX = containerX + containerW + 14;
  const badgeMidY = (coreTop + coreBot) / 2;
  if (isLooped) {
    const loop = specs.loop;
    // Recurrent Loop-Back Rail on the right (top of Core -> bottom of Core)
    const railX = containerX + containerW + 44;
    const yOut = coreTop + 26;
    const yIn = coreBot - 26;
    const loopD = `M ${containerX + containerW} ${yOut} L ${railX} ${yOut} L ${railX} ${yIn} L ${containerX + containerW + 4} ${yIn}`;
    svg.append(
      svgEl('path', {
        d: loopD,
        fill: 'none',
        stroke: '#2dd4bf',
        'stroke-width': 2.2,
        'stroke-dasharray': '6 3',
        'marker-end': 'url(#arch-arrow-loop)',
      })
    );
    svg.append(
      svgText(railX + 12, badgeMidY - 12, `↻ ×${loop.count} LOOP`, {
        'font-family': 'ui-monospace, SFMono-Regular, Menlo, monospace',
        'font-size': '11.5',
        'font-weight': '700',
        fill: '#2dd4bf',
      })
    );
    svg.append(
      svgText(railX + 12, badgeMidY + 6, `${loop.core_blocks} blocks`, {
        'font-family': 'ui-monospace, SFMono-Regular, Menlo, monospace',
        'font-size': '10',
        fill: '#93a4b5',
      })
    );
    svg.append(
      svgText(railX + 12, badgeMidY + 21, `L${String(loop.start).padStart(2, '0')}–L${String(loop.end - 1).padStart(2, '0')}`, {
        'font-family': 'ui-monospace, SFMono-Regular, Menlo, monospace',
        'font-size': '10',
        fill: '#93a4b5',
      })
    );
    if (loop.gate_rank) {
      svg.append(
        svgText(railX + 12, badgeMidY + 36, `gate_rank=${loop.gate_rank}`, {
          'font-family': 'ui-monospace, SFMono-Regular, Menlo, monospace',
          'font-size': '9.5',
          fill: '#5eead4',
        })
      );
    }
  } else {
    svg.append(
      svgText(badgeX, badgeMidY - 4, `×${specs.physicalLayers}`, {
        'font-family': 'ui-monospace, SFMono-Regular, Menlo, monospace',
        'font-size': '16',
        'font-weight': '700',
        fill: '#e6edf3',
      })
    );
    svg.append(
      svgText(badgeX, badgeMidY + 14, 'Decoder Layers', {
        'font-family': 'ui-monospace, SFMono-Regular, Menlo, monospace',
        'font-size': '10',
        fill: '#93a4b5',
      })
    );
    extraParts(specs).forEach((line, i) => {
      svg.append(
        svgText(badgeX, badgeMidY + 34 + i * 14, line, {
          'font-family': 'ui-monospace, SFMono-Regular, Menlo, monospace',
          'font-size': '9.5',
          fill: '#fbbf24',
        })
      );
    });
  }

  // Inside the block (top half = Add&Norm + FFN/MoE; bottom half = Add&Norm + Attention/SSM)
  const ffnNormY = coreTop + 16;
  const ffnY = coreTop + 56;
  const attnNormY = coreTop + 124;
  const attnY = coreTop + 164;

  // Residual: a plain Add, or hyper-connection mixing over N streams when
  // the weights carry hc_* tensors.
  const hcStreams = specs.inventory && specs.inventory.hyper_connection_streams;
  const residualLabel = hcStreams ? `Hyper-connections ×${hcStreams} & RMSNorm` : 'Add & RMSNorm';

  // FFN sub-block
  drawBox(ffnNormY, 28, residualLabel, null, '#131b26', '#475569', '#cbd5e1');
  drawUpArrow(ffnY, ffnNormY + 30);

  const ffnTitle = specs.moe
    ? `Sparse MoE FFN (${specs.moe.expert_count}E / Top-${specs.moe.expert_used_count})`
    : 'Feed-Forward (SwiGLU MLP)';
  const sharedExperts = specs.moe && (specs.moe.shared_experts || specs.moe.n_shared_experts);
  const ffnSub = specs.moe
    ? specs.inventory
      ? `router · ${specs.moe.expert_count} routed` + (sharedExperts ? ` + ${sharedExperts} shared expert` : '')
      : `ffn_gate_inp + ffn_gate_up_exps / ffn_down_exps`
    : `d_model ${specs.model.d_model || '—'} → d_ff ${specs.dFf || '—'}`;
  drawBox(ffnY, 44, ffnTitle, ffnSub, 'rgba(251, 191, 36, 0.11)', '#fbbf24', '#fde68a');
  drawResidualSkip(attnNormY - 6, ffnNormY + 14);

  drawUpArrow(attnNormY, ffnY + 46);

  // Attention / SSM sub-block
  drawBox(attnNormY, 28, residualLabel, null, '#131b26', '#475569', '#cbd5e1');
  drawUpArrow(attnY, attnNormY + 30);

  let attnTitle = 'Grouped-Query Attention (GQA)';
  let attnSub = `${specs.model.heads || '—'}Q / ${specs.kvHeads || '—'}KV heads`;
  if (specs.ssmCount > 0 && specs.fullAttnCount > 0) {
    attnTitle = 'Hybrid Attention + SSM / Linear Mixer';
    attnSub = `${specs.fullAttnCount} Attn (${specs.model.heads || '—'}Q/${specs.kvHeads || '—'}KV) + ${specs.ssmCount} SSM`;
  } else if (specs.swaCount > 0) {
    attnTitle = 'Hybrid SWA + Full Attention (GQA)';
    attnSub = `${specs.model.heads || '—'}Q/${specs.kvHeads || '—'}KV · ${specs.swaCount} SWA + ${specs.fullAttnCount} Full`;
  }
  if (specs.inventory) {
    const measured = inventoryAttention(specs);
    attnTitle = measured.title;
    attnSub = measured.sub;
  }
  drawBox(attnY, 44, attnTitle, attnSub, 'rgba(96, 165, 250, 0.13)', '#60a5fa', '#bfdbfe');
  drawResidualSkip(coreBot - 10, attnNormY + 14);

  // Below Core: optional Prologue -> Embedding -> Input Tokens
  let embY = coreBot + 24;
  if (isLooped) {
    const loop = specs.loop;
    const proY = coreBot + 18;
    drawUpArrow(proY, coreBot + 2);
    drawBox(
      proY,
      36,
      `Prologue Blocks (×${loop.start})`,
      `L00–L${String(loop.start - 1).padStart(2, '0')} · 1× pass`,
      'rgba(148, 163, 184, 0.08)',
      '#475569'
    );
    embY = proY + 54;
    drawUpArrow(embY, proY + 38);
  } else {
    drawUpArrow(embY, coreBot + 2);
  }

  const embSub = specs.inventory && specs.vocabSize
    ? `${specs.vocabSize.toLocaleString('en-US')} × ${specs.model.d_model || '—'}`
    : specs.vocabSize
    ? `token_embd.weight · ${specs.vocabSize.toLocaleString('en-US')} × ${specs.model.d_model || '—'}`
    : `token_embd.weight · d_model ${specs.model.d_model || '—'}`;
  drawBox(embY, 42, 'Input Token Embedding', embSub, 'rgba(45, 212, 191, 0.10)', '#2dd4bf');

  const inY = embY + 60;
  drawUpArrow(inY, embY + 44);
  svg.append(
    svgText(cx, inY + 14, 'Input Token Sequence (x₁, x₂, …, xₜ)', {
      'text-anchor': 'middle',
      'font-family': 'ui-monospace, SFMono-Regular, Menlo, monospace',
      'font-size': '11',
      'font-weight': '600',
      fill: '#93a4b5',
    })
  );

  return svg;
}

/* --------------------------------------------------------------------------
 * Public renderer
 * ----------------------------------------------------------------------- */

const COMPONENT_LABELS = {
  'layer.routed_experts': 'Routed experts',
  'layer.engram': 'Engram memory',
  mtp: 'MTP / draft head',
  'layer.attention': 'Attention',
  'layer.shared_expert': 'Shared experts',
  embedding: 'Embedding',
  lm_head: 'LM head',
  vision: 'Vision tower',
  'layer.router': 'Routers',
  projector: 'Image projector',
  'layer.hyper_connections': 'Hyper-connections',
  'layer.mlp': 'Dense MLP',
  'layer.norm': 'Norms',
  norm: 'Final norm',
};

function inventoryCard(inv) {
  const card = el('div', 'arch-card');
  card.append(el('h3', 'arch-card-title', 'Parameter Inventory (measured)'));
  const total = Number(inv.total_params) || 1;
  const table = el('table', 'arch-cite-table');
  const head = el('tr');
  ['Component', 'Params', 'Share', 'Stored'].forEach((label) => head.append(el('th', null, label)));
  const thead = el('thead');
  thead.append(head);
  table.append(thead);
  const body = el('tbody');
  Object.entries(inv.by_component || {})
    .filter(([, part]) => Number(part.params) > 0)
    .sort((a, b) => Number(b[1].params) - Number(a[1].params))
    .forEach(([key, part]) => {
      const row = el('tr');
      row.append(
        el('td', null, COMPONENT_LABELS[key] || key),
        el('td', null, shortParams(part.params)),
        el('td', null, ((100 * Number(part.params)) / total).toFixed(1) + '%'),
        el('td', null, (Number(part.bytes) / 1e9).toFixed(2) + ' GB')
      );
      body.append(row);
    });
  table.append(body);
  card.append(table);
  return card;
}

/* --------------------------------------------------------------------------
 * Declared-layout diagram: stacks of shared-attention groups (bottom -> top)
 * ----------------------------------------------------------------------- */

const ROLE_STYLE = {
  swa: { fill: 'rgba(248, 113, 113, 0.16)', stroke: '#f87171', text: '#fecaca' },
  full: { fill: 'rgba(52, 211, 153, 0.15)', stroke: '#34d399', text: '#a7f3d0' },
  reindex: { fill: 'rgba(96, 165, 250, 0.16)', stroke: '#60a5fa', text: '#bfdbfe' },
  reuse: { fill: 'rgba(251, 191, 36, 0.13)', stroke: '#fbbf24', text: '#fde68a' },
};

function roleLabel(role, ratio) {
  if (role === 'swa') return 'SWA';
  return `CSA2(${ratio}, ${role[0].toUpperCase() + role.slice(1)})`;
}

function buildStackedSvg(specs) {
  const inv = specs.inventory;
  const stacks = inv.stacks;
  const W = 720;
  const cx = 300;
  const boxW = 300;
  const bx = cx - boxW / 2;
  const rowW = boxW - 34;
  const rowH = 24;
  const mono = 'ui-monospace, SFMono-Regular, Menlo, monospace';
  const sans = 'system-ui, -apple-system, sans-serif';
  const ffnLabel = specs.moe ? `MoE ${specs.moe.expert_count}E/top-${specs.moe.expert_used_count}` : 'FFN';

  // Lay out top -> bottom as a list of items, then draw.
  const items = [];
  const push = (kind, h, data) => items.push({ kind, h, ...(data || {}) });
  push('box', 30, { title: 'Output Probabilities', tone: 'out' });
  push('box', 34, { title: 'LM Head', sub: specs.vocabSize ? `${specs.model.d_model} → ${specs.vocabSize.toLocaleString('en-US')}` : null });
  push('box', 26, { title: 'Final RMSNorm' });
  for (const stack of [...stacks].reverse()) {
    const groups = [...stack.groups].reverse();
    let h = 24;
    for (const g of groups) h += 12 + rowH + (g.reuse ? rowH + 6 : 0) + 10;
    push('stack', h + 4, { stack, groups });
  }
  push('box', 34, {
    title: 'Embedding',
    sub: inv.hyper_connection_streams ? `single-pass mHC · ${inv.hyper_connection_streams} residual streams` : null,
    tone: 'in',
  });
  push('inputs', 64);

  const gap = 18;
  let y = 36;
  for (const item of items) {
    item.y = y;
    y += item.h + gap;
  }
  const H = y + 4;

  const svg = svgEl('svg', {
    class: 'arch-diagram-svg',
    viewBox: `0 0 ${W} ${H}`,
    role: 'img',
    'aria-label': 'Architecture diagram from the declared attention layout',
  });
  const defs = svgEl('defs');
  const marker = svgEl('marker', {
    id: 'arch-arrow-s',
    viewBox: '0 0 10 10',
    refX: '8.5',
    refY: '5',
    markerWidth: '6.5',
    markerHeight: '6.5',
    orient: 'auto',
  });
  marker.append(svgEl('path', { d: 'M 0 0 L 10 5 L 0 10 z', fill: '#94a3b8' }));
  defs.append(marker);
  svg.append(defs);

  const text = (x, ty, value, attrs) => svg.append(svgText(x, ty, value, attrs));
  const rect = (x, ry, w, h, attrs) =>
    svg.append(svgEl('rect', { x, y: ry, width: w, height: h, rx: 7, ...attrs }));
  const arrow = (x1, y1, x2, y2, extra) =>
    svg.append(
      svgEl('path', {
        d: extra || `M ${x1} ${y1} L ${x2} ${y2}`,
        fill: 'none',
        stroke: '#94a3b8',
        'stroke-width': 1.4,
        'marker-end': 'url(#arch-arrow-s)',
      })
    );

  text(14, 18, 'DERIVED ARCHITECTURE (BOTTOM → TOP · DECLARED LAYOUT, CHECKED AGAINST TENSORS)', {
    'font-family': mono,
    'font-size': '9.5',
    fill: '#93a4b5',
  });

  const groupY = {}; // layer index -> y of the row drawing it
  for (const item of items) {
    if (item.kind === 'box') {
      const out = item.tone === 'out' || item.tone === 'in';
      rect(bx, item.y, boxW, item.h, {
        fill: out ? 'rgba(45, 212, 191, 0.1)' : '#131b26',
        stroke: out ? '#2dd4bf' : '#475569',
        'stroke-width': 1.3,
      });
      text(cx, item.y + (item.sub ? item.h * 0.45 : item.h * 0.62), item.title, {
        'text-anchor': 'middle',
        'font-family': sans,
        'font-size': '12',
        'font-weight': '700',
        fill: out ? '#99f6e4' : '#e6edf3',
      });
      if (item.sub) {
        text(cx, item.y + item.h * 0.8, item.sub, {
          'text-anchor': 'middle',
          'font-family': mono,
          'font-size': '9.5',
          fill: '#93a4b5',
        });
      }
    } else if (item.kind === 'stack') {
      const { stack, groups } = item;
      rect(bx - 22, item.y, boxW + 66, item.h, {
        fill: 'rgba(148, 163, 184, 0.04)',
        stroke: '#475569',
        'stroke-dasharray': '5 4',
      });
      text(bx - 14, item.y + 15, `${layerRange(stack.first_layer, stack.last_layer)} · ` +
        (stack.compress_ratio === 0 ? 'sliding window' : `KV compression ratio ${stack.compress_ratio}`), {
        'font-family': mono,
        'font-size': '9.5',
        'font-weight': '700',
        fill: '#cbd5e1',
      });
      let gy = item.y + 24;
      for (const g of groups) {
        const gh = 12 + rowH + (g.reuse ? rowH + 6 : 0);
        rect(bx - 8, gy, boxW + 16, gh, { fill: 'none', stroke: '#334155', 'stroke-dasharray': '2 3' });
        if (g.repeat > 1) {
          text(bx + boxW + 14, gy + gh / 2 + 4, `×${g.repeat}`, {
            'font-family': mono,
            'font-size': '12',
            'font-weight': '700',
            fill: '#e6edf3',
          });
        }
        const rows = g.reuse ? [['reuse', g.reuse], [g.role, 1]] : [[g.role, 1]];
        let ry = gy + 6;
        for (const [role, count] of rows) {
          const style = ROLE_STYLE[role] || ROLE_STYLE.full;
          const attnW = rowW * 0.62;
          rect(bx, ry, attnW, rowH, { fill: style.fill, stroke: style.stroke, 'stroke-width': 1.2 });
          rect(bx + attnW + 4, ry, rowW - attnW - 4, rowH, { fill: '#131b26', stroke: '#475569' });
          text(bx + attnW / 2, ry + 16, roleLabel(role, stack.compress_ratio), {
            'text-anchor': 'middle',
            'font-family': sans,
            'font-size': '11.5',
            'font-weight': '700',
            fill: style.text,
          });
          text(bx + attnW + 4 + (rowW - attnW - 4) / 2, ry + 16, ffnLabel, {
            'text-anchor': 'middle',
            'font-family': mono,
            'font-size': '9.5',
            fill: '#cbd5e1',
          });
          if (count > 1) {
            text(bx + rowW + 6, ry + 16, `×${count}`, {
              'font-family': mono,
              'font-size': '11',
              fill: '#cbd5e1',
            });
          }
          const layersHere = role === g.role ? g.layers.filter((_, i) => i % (g.reuse + 1) === 0) : g.layers.filter((_, i) => i % (g.reuse + 1) !== 0);
          for (const index of layersHere) groupY[index] = ry + rowH / 2;
          ry += rowH + 6;
        }
        gy += gh + 10;
      }
    } else if (item.kind === 'inputs') {
      const labels = [['Text tokens', bx], ['Vision encoder', bx + boxW - 130]];
      for (const [label, x] of labels) {
        if (label === 'Vision encoder' && !(inv.non_layer || {}).vision) continue;
        rect(x, item.y + 30, 130, 26, { fill: '#131b26', stroke: '#475569' });
        text(x + 65, item.y + 47, label, {
          'text-anchor': 'middle',
          'font-family': sans,
          'font-size': '11',
          fill: '#e6edf3',
        });
        arrow(x + 65, item.y + 30, x + 65, item.y + 2);
      }
    }
  }
  // Main flow arrows between consecutive items.
  for (let i = items.length - 1; i > 0; i -= 1) {
    if (items[i].kind === 'inputs') continue;
    arrow(cx, items[i].y, cx, items[i - 1].y + items[i - 1].h + 2);
  }

  // Engram: side input into the layers that carry it.
  const engram = inv.engram_layers || [];
  if (engram.length) {
    const ex = 14;
    const ew = 84;
    const ys = engram.map((i) => groupY[i]).filter((v) => typeof v === 'number');
    const ey = ys.length ? Math.max(...ys) + 10 : H - 80;
    rect(ex, ey, ew, 30, { fill: 'rgba(251, 191, 36, 0.1)', stroke: '#fbbf24' });
    text(ex + ew / 2, ey + 13, 'Engram', { 'text-anchor': 'middle', 'font-family': sans, 'font-size': '11', 'font-weight': '700', fill: '#fde68a' });
    text(ex + ew / 2, ey + 25, formatLayers(engram), { 'text-anchor': 'middle', 'font-family': mono, 'font-size': '8.5', fill: '#fbbf24' });
    for (const ty of ys) {
      arrow(0, 0, 0, 0, `M ${ex + ew / 2} ${ey} L ${ex + ew / 2} ${ty} L ${bx - 2} ${ty}`);
    }
  }

  // Right-hand side: candidate pool and draft head.
  const sx = bx + boxW + 58;
  const sw = W - sx - 10;
  const side = (sy, title, lines, target) => {
    rect(sx, sy, sw, 22 + lines.length * 13, { fill: '#131b26', stroke: '#60a5fa' });
    text(sx + 8, sy + 15, title, { 'font-family': sans, 'font-size': '11', 'font-weight': '700', fill: '#bfdbfe' });
    lines.forEach((line, i) =>
      text(sx + 8, sy + 29 + i * 13, line, { 'font-family': mono, 'font-size': '9', fill: '#93a4b5' })
    );
    if (typeof target === 'number') {
      svg.append(
        svgEl('path', {
          d: `M ${sx} ${sy + 11} L ${sx - 12} ${sy + 11} L ${sx - 12} ${target}`,
          fill: 'none',
          stroke: '#60a5fa',
          'stroke-width': 1.2,
          'stroke-dasharray': '4 3',
        })
      );
    }
  };
  const pool = inv.candidate_pool;
  if (pool && typeof groupY[pool.source_layer] === 'number') {
    const ty = groupY[pool.source_layer];
    side(ty - 8, 'Candidate pool', [
      `index from L${String(pool.source_layer).padStart(2, '0')}`,
      `top ${pool.topk_blocks} blocks of ${pool.block_size}`,
      `top ${pool.index_topk} tokens per query`,
    ], ty);
  }
  const head = inv.draft_head;
  if (head) {
    const targets = head.target_layers || [];
    const ty = Math.min(...targets.map((i) => groupY[i]).filter((v) => typeof v === 'number'));
    side(items[1].y, `${head.name} draft head`, [
      `${head.blocks || '?'} blocks · ${shortParams(head.params)}`,
      `${head.routed_experts}E / top-${head.experts_per_token}`,
      `reads ${formatLayers(targets)}`,
    ], Number.isFinite(ty) ? ty : null);
  }
  return svg;
}

export function renderArchitecture(sheet) {
  const root = document.getElementById('architecture-content');
  if (!root) return;
  root.replaceChildren();

  if (!sheet || !sheet.model) {
    root.append(el('p', 'panel-note', 'No model loaded.'));
    return;
  }

  const specs = deriveArchitectureSpecs(sheet);
  const model = specs.model;
  const citation = declaredHfCitation(model);

  const layout = el('div', 'arch-layout');

  // Left column: Full 2019 Transformer-style SVG diagram derived from weights
  const diagramCard = el('div', 'arch-diagram-card');
  diagramCard.append(
    specs.inventory && Array.isArray(specs.inventory.stacks) && specs.inventory.stacks.length
      ? buildStackedSvg(specs)
      : buildTransformerSvg(specs)
  );
  layout.append(diagramCard);

  // Right column: HF-style config.json spec table + weight derivation + HF citation
  const specCol = el('div', 'arch-spec-col');

  const hfCard = el('div', 'arch-card');
  const hfHead = el('div', 'arch-card-head');
  hfHead.append(
    el('h3', 'arch-card-title', 'Model Configuration (HF-Style Spec)'),
    el('span', 'pill arch-derived-pill', 'DERIVED FROM WEIGHTS')
  );
  hfCard.append(hfHead);

  const rows = [
    ['Model Name', model.name || '—'],
    ['Architecture', model.architecture || '—'],
    [
      'Parameters',
      `${shortParams(model.params)} (${Number(model.params || 0).toLocaleString('en-US')})` +
        (specs.inventory ? ' · exact, from tensor headers' : ''),
    ],
    [
      'Layers (Physical → Effective)',
      specs.loop
        ? `${specs.physicalLayers} physical → ${specs.effectiveLayers} effective (${specs.loop.count}× loop on L${String(specs.loop.start).padStart(2, '0')}–L${String(specs.loop.end - 1).padStart(2, '0')})`
        : `${specs.physicalLayers} decoder layers`,
    ],
    ['Hidden Size (d_model)', model.d_model ? String(model.d_model) : '—'],
    [
      'Attention Heads',
      `${model.heads || '—'} Q` +
        (specs.kvHeads
          ? ` / ${specs.kvHeads} KV (${Number(specs.kvHeads) === 1 ? 'MQA' : Number(specs.kvHeads) < Number(model.heads) ? 'GQA' : 'MHA'})`
          : ''),
    ],
    ['Vocab Size', specs.vocabSize ? specs.vocabSize.toLocaleString('en-US') : '—'],
    [
      'FFN / MoE',
      specs.moe
        ? `MoE ${specs.moe.expert_count} experts · top-${specs.moe.expert_used_count} active`
        : specs.dFf
          ? `SwiGLU MLP (d_ff = ${specs.dFf})`
          : 'MLP',
    ],
    [
      'Attention Mix',
      specs.inventory
        ? inventoryAttention(specs).sub.split(' · ').slice(1).join(' · ') +
          ((specs.inventory.attention_kinds || {}).sparse ? ' (sparse = compressed KV + indexer)' : '') +
          (specs.inventory.stacks
            ? specs.inventory.attention_layout_verified
              ? ' · layout from config, matched by every layer’s tensors'
              : ` · tensors disagree with the declared layout on ${formatLayers(specs.inventory.unverified_layers || [])}`
            : '')
        : specs.ssmCount
        ? `${specs.fullAttnCount} Attention + ${specs.ssmCount} SSM/Linear`
        : specs.swaCount
          ? `${specs.swaCount} SWA + ${specs.fullAttnCount} Full`
          : `${specs.physicalLayers} Full Attention`,
    ],
    ['Runtime / Format', model.runtime || '—'],
    ['License', model.license || '—'],
  ];

  const dl = el('dl', 'arch-spec-grid');
  for (const [label, value] of rows) {
    dl.append(el('dt', 'arch-spec-key', label), el('dd', 'arch-spec-val', value));
  }
  hfCard.append(dl);
  specCol.append(hfCard);

  // Weight Derivation Evidence Box
  const proofCard = el('div', 'arch-card');
  proofCard.append(el('h3', 'arch-card-title', 'Weight & Format Verification'));
  const ul = el('ul', 'arch-proof-list');
  ul.append(
    el('li', null, `Slice DAG: ${specs.nodeCount} operator nodes and ${specs.edgeCount} typed edges extracted directly from model tensors.`)
  );
  if (specs.loop) {
    ul.append(
      el(
        'li',
        null,
        `Looped core verified: ${specs.loopCtrlTotal} loop_* control tensors found across blk.${specs.loop.start}..blk.${specs.loop.end - 1} (gate_rank=${specs.loop.gate_rank || '—'}).`
      )
    );
  }
  if (specs.moe) {
    ul.append(
      el(
        'li',
        null,
        `MoE routing verified: expert tensors detected across ${specs.moeLayers} blocks (${specs.moe.expert_count}E / ${specs.moe.expert_used_count} active).`
      )
    );
  }
  const cov = sheet.utilization && sheet.utilization.coverage;
  if (cov && typeof cov.dequantizable_param_fraction === 'number') {
    ul.append(
      el(
        'li',
        null,
        `Static SVD scan coverage: ${(cov.dequantizable_param_fraction * 100).toFixed(1)}% of weight parameters dequantized (${cov.sampled_matrix_count} matrices sampled).`
      )
    );
  }
  if (specs.inventory) {
    const inv = specs.inventory;
    ul.append(
      el(
        'li',
        null,
        `Parameter inventory: ${Number(inv.n_tensors || 0).toLocaleString('en-US')} tensors from every shard header; ` +
          `${shortParams(inv.total_params)} parameters in ${(Number(inv.total_bytes || 0) / 1e9).toFixed(1)} GB as stored.`
      )
    );
  }
  proofCard.append(ul);
  specCol.append(proofCard);
  if (specs.inventory) specCol.append(inventoryCard(specs.inventory));

  // Ported Hugging Face Architecture Card (displayed alongside, never replacing derived map)
  const hfArch = model.hf_architecture || null;
  const citeCard = el('div', 'arch-card arch-citation-card');
  const citeHead = el('div', 'arch-card-head');
  citeHead.append(
    el('h3', 'arch-card-title', 'Ported Hugging Face Architecture'),
    el(
      'span',
      'pill arch-cite-pill',
      hfArch ? `PORTED · ${String(hfArch.source || 'config.json').toUpperCase()}` : 'NOT PRESENT'
    )
  );
  citeCard.append(citeHead);

  if (hfArch) {
    const f = hfArch.fields || {};
    if (hfArch.hf_repo || (citation && citation.repo)) {
      citeCard.append(el('p', 'arch-cite-repo', `hf://${hfArch.hf_repo || citation.repo}`));
    }
    const archClasses = Array.isArray(f.architectures) ? f.architectures.join(', ') : f.architectures;
    if (archClasses || f.model_type) {
      citeCard.append(
        el(
          'p',
          'arch-cite-note',
          [
            archClasses ? `Class: ${archClasses}` : null,
            f.model_type ? `model_type: ${f.model_type}` : null,
            hfArch.source_file ? `source: ${hfArch.source_file}` : null,
          ]
            .filter(Boolean)
            .join(' · ')
        )
      );
    }

    // Side-by-side comparison table: HF Config vs Derived Weight Slice
    const cmpRows = [
      ['Layers', f.num_hidden_layers, specs.physicalLayers],
      ['Hidden size', f.hidden_size, model.d_model],
      ['Attn heads', f.num_attention_heads, model.heads],
      ['KV heads', f.num_key_value_heads, specs.kvHeads],
      ['FFN / d_ff', f.intermediate_size, specs.dFf],
      ['Vocab size', f.vocab_size, specs.vocabSize],
      ['MoE experts', f.num_local_experts, specs.moe ? specs.moe.expert_count : null],
    ].filter(([, hfVal]) => hfVal !== undefined && hfVal !== null);

    if (cmpRows.length) {
      const table = el('table', 'arch-compare-table');
      const thead = el('thead');
      const hr = el('tr');
      for (const hText of ['Field', 'HF Config', 'Derived Slice', 'Check']) {
        hr.append(el('th', null, hText));
      }
      thead.append(hr);
      table.append(thead);

      const tbody = el('tbody');
      for (const [label, hfVal, sliceVal] of cmpRows) {
        const tr = el('tr');
        const hasSlice = sliceVal !== undefined && sliceVal !== null && sliceVal !== 0;
        const match = hasSlice && Number(hfVal) === Number(sliceVal);
        const statusText = !hasSlice ? '—' : match ? '✓ MATCH' : '⚠ DIFF';
        const statusCls = !hasSlice ? '' : match ? 'arch-cmp-match' : 'arch-cmp-diff';
        tr.append(
          el('td', 'arch-cmp-key', label),
          el('td', 'arch-cmp-val', Number(hfVal).toLocaleString('en-US')),
          el('td', 'arch-cmp-val', hasSlice ? Number(sliceVal).toLocaleString('en-US') : '—'),
          el('td', statusCls, statusText)
        );
        tbody.append(tr);
      }
      table.append(tbody);
      citeCard.append(table);
    }

    // Extra HF-only config fields
    const extras = [
      ['hidden_act', f.hidden_act],
      ['max_position_embeddings', f.max_position_embeddings],
      ['sliding_window', f.sliding_window],
      ['rope_theta', f.rope_theta],
      ['rms_norm_eps', f.rms_norm_eps],
      ['tie_word_embeddings', f.tie_word_embeddings],
      ['torch_dtype', f.torch_dtype],
    ].filter(([, v]) => v !== undefined && v !== null);
    if (extras.length) {
      const extraLine = extras.map(([k, v]) => `${k}=${v}`).join(' · ');
      citeCard.append(el('p', 'arch-cite-extra', extraLine));
    }

    citeCard.append(
      el(
        'p',
        'arch-cite-note',
        'Ported directly from local HF metadata; shown alongside (never replacing) the weight-derived slice diagram.'
      )
    );
  } else if (citation) {
    citeCard.append(
      el('p', 'arch-cite-repo', `hf://${citation.repo}`),
      el('p', 'arch-cite-note', citation.note)
    );
  } else {
    citeCard.append(
      el(
        'p',
        'arch-cite-note',
        'No HF config.json or repository metadata found alongside these weights. Place a config.json next to the model or import an HF model folder to compare HF architecture side-by-side.'
      )
    );
  }
  specCol.append(citeCard);

  layout.append(specCol);
  root.append(layout);
}
