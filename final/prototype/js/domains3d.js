/**
 * Model Sheet — 3D Knowledge Domain Competency Map (6 major directions + 6 in-between topics).
 *
 * Uses the same radial reliability topology as field3d.js:
 *   - Center (r = 0)  = Reliable interior core.
 *   - 6 major directions (every 60°) + 6 interdisciplinary in-between topics (every 60° offset by 30°).
 *   - Outer 3D shell R(θ, φ) = Estimated or observed competence reach before hallucination risk spikes.
 *
 * Pure HTML5 Canvas, zero external dependencies, HiDPI-aware.
 */

const U_SEG = 36;
const V_SEG = 14;

const SUPPORT_RGB = {
  observed: [45, 212, 191],
  interpolated: [96, 165, 250],
  extrapolated: [251, 191, 36],
  unknown: [148, 163, 184],
};

const HALLUCINATION_RGB = [248, 113, 113];

const DEFAULT_CAMERA = { yaw: 0.38, pitch: 0.48, zoom: 1.0 };

const PRESETS = {
  iso: { yaw: 0.38, pitch: 0.48, zoom: 1.0 },
  side: { yaw: 0.12, pitch: 0.1, zoom: 1.04 },
  top: { yaw: 0.0, pitch: 1.42, zoom: 0.96 },
};

// 6 major directions (even indices, 0°, 60°, 120°, 180°, 240°, 300°)
// interleaved with 6 in-between interdisciplinary topics (odd indices, 30°..330°)
const DOMAIN_AXES = [
  {
    id: 'dom-stem',
    label: 'STEM & Formal',
    shortLabel: 'STEM & FORMAL',
    kind: 'major',
    angleDeg: 0,
    baseReach: 0.74,
    uncertainty: 0.11,
    support: 'observed',
    parents: null,
    subtopics: 'Mathematics, physics, symbolic proofs',
  },
  {
    id: 'dom-scicomp',
    label: 'Scientific Computing & ML',
    shortLabel: 'Sci-Comp / ML',
    kind: 'between',
    angleDeg: 30,
    baseReach: 0.79,
    uncertainty: 0.13,
    support: 'interpolated',
    parents: ['STEM & Formal', 'Code & Systems'],
    subtopics: 'Numerical methods, ML pipelines, data analysis',
  },
  {
    id: 'dom-code',
    label: 'Code & Systems',
    shortLabel: 'CODE & SYSTEMS',
    kind: 'major',
    angleDeg: 60,
    baseReach: 0.84,
    uncertainty: 0.09,
    support: 'observed',
    parents: null,
    subtopics: 'Algorithms, software engineering, debugging, tools',
  },
  {
    id: 'dom-bioinfo',
    label: 'Bioinformatics & Simulation',
    shortLabel: 'Bioinformatics',
    kind: 'between',
    angleDeg: 90,
    baseReach: 0.64,
    uncertainty: 0.16,
    support: 'interpolated',
    parents: ['Code & Systems', 'Natural & Life Sci'],
    subtopics: 'Genomics tooling, protein pipelines, modeling',
  },
  {
    id: 'dom-natsci',
    label: 'Natural & Life Sci',
    shortLabel: 'NATURAL & LIFE SCI',
    kind: 'major',
    angleDeg: 120,
    baseReach: 0.71,
    uncertainty: 0.12,
    support: 'interpolated',
    parents: null,
    subtopics: 'Biology, chemistry, medicine, earth sciences',
  },
  {
    id: 'dom-medethics',
    label: 'History of Sci & Bioethics',
    shortLabel: 'Bioethics / Sci-Hist',
    kind: 'between',
    angleDeg: 150,
    baseReach: 0.66,
    uncertainty: 0.15,
    support: 'interpolated',
    parents: ['Natural & Life Sci', 'Humanities & History'],
    subtopics: 'Clinical ethics, scientific historiography',
  },
  {
    id: 'dom-humanities',
    label: 'Humanities & History',
    shortLabel: 'HUMANITIES & HISTORY',
    kind: 'major',
    angleDeg: 180,
    baseReach: 0.68,
    uncertainty: 0.14,
    support: 'extrapolated',
    parents: null,
    subtopics: 'World history, philosophy, literature, arts',
  },
  {
    id: 'dom-legal',
    label: 'Constitutional & Legal',
    shortLabel: 'Legal Reasoning',
    kind: 'between',
    angleDeg: 210,
    baseReach: 0.56,
    uncertainty: 0.19,
    support: 'extrapolated',
    parents: ['Humanities & History', 'Social, Law & Policy'],
    subtopics: 'Case law citations, statutory interpretation',
  },
  {
    id: 'dom-social',
    label: 'Social, Law & Policy',
    shortLabel: 'SOCIAL, LAW & POLICY',
    kind: 'major',
    angleDeg: 240,
    baseReach: 0.63,
    uncertainty: 0.16,
    support: 'extrapolated',
    parents: null,
    subtopics: 'Economics, public policy, governance, finance',
  },
  {
    id: 'dom-geopol',
    label: 'Geopolitics & Current Events',
    shortLabel: 'Geopolitics / News',
    kind: 'between',
    angleDeg: 270,
    baseReach: 0.42,
    uncertainty: 0.22,
    support: 'unknown',
    parents: ['Social, Law & Policy', 'Language & World'],
    subtopics: 'Post-cutoff events, obscure regional facts',
  },
  {
    id: 'dom-language',
    label: 'Language & World',
    shortLabel: 'LANGUAGE & WORLD',
    kind: 'major',
    angleDeg: 300,
    baseReach: 0.82,
    uncertainty: 0.1,
    support: 'observed',
    parents: null,
    subtopics: 'General knowledge, synthesis, multilingual text',
  },
  {
    id: 'dom-logic',
    label: 'Token & Symbolic Puzzles',
    shortLabel: 'Token / Logic Ops',
    kind: 'between',
    angleDeg: 330,
    baseReach: 0.52,
    uncertainty: 0.15,
    support: 'observed',
    parents: ['Language & World', 'STEM & Formal'],
    subtopics: 'Character reversal, counting, multi-step riddles',
  },
];

const state = {
  sheet: null,
  canvas: null,
  ctx: null,
  camera: { ...DEFAULT_CAMERA },
  threshold: 0.7,
  showUncertainty: true,
  hoveredId: null,
  selectedId: null,
  nodes: [],
  mesh: null,
  screenPins: [],
  dragging: false,
  dragMoved: false,
  lastPointer: { x: 0, y: 0 },
  wired: false,
};

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function mixRgb(a, b, t) {
  const k = clamp(t, 0, 1);
  return [
    Math.round(a[0] + (b[0] - a[0]) * k),
    Math.round(a[1] + (b[1] - a[1]) * k),
    Math.round(a[2] + (b[2] - a[2]) * k),
  ];
}

function rgba(rgb, alpha) {
  return `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${alpha.toFixed(3)})`;
}

function unitSphere(theta, phi) {
  const cp = Math.cos(phi);
  return [cp * Math.cos(theta), cp * Math.sin(theta), Math.sin(phi)];
}

function formatPct(value, threshold) {
  const pct = value * 100;
  const rounded = Math.round(pct);
  const thrPct = Math.round(threshold * 100);
  if (value < threshold && rounded >= thrPct) {
    return pct.toFixed(1) + '%';
  }
  return rounded + '%';
}

/* --------------------------------------------------------------------------
 * Derive domain competency nodes strictly from real domain probe data.
 * Static weights do not reveal per-domain competency, so unprobed domains
 * remain explicitly unknown (voids) rather than showing invented constants.
 * ----------------------------------------------------------------------- */

function buildDomainNodes(sheet) {
  const benchList =
    sheet && sheet.field_3d && Array.isArray(sheet.field_3d.domain_benchmarks)
      ? sheet.field_3d.domain_benchmarks
      : [];
  const benchById = new Map(benchList.map((b) => [b.id, b]));

  return DOMAIN_AXES.map((axis) => {
    const theta = (axis.angleDeg * Math.PI) / 180;
    const phi = axis.kind === 'major' ? 0 : (axis.angleDeg % 120 === 30 ? 0.14 : -0.14) * Math.PI;
    const dir = unitSphere(theta, phi);

    const bench = benchById.get(axis.id) || null;
    if (bench && typeof bench.measured_reach === 'number') {
      const r = clamp(bench.measured_reach, 0.05, 0.99);
      const low = typeof bench.low === 'number' ? clamp(bench.low, 0.02, r) : clamp(r - 0.18, 0.02, r);
      const high = typeof bench.high === 'number' ? clamp(bench.high, r, 0.99) : clamp(r + 0.18, r, 0.99);
      const total = Number(bench.total) || 0;
      const passed = Number(bench.passed) || 0;
      return {
        ...axis,
        support: 'observed',
        theta,
        phi,
        dir,
        radius: r,
        low,
        high,
        isUnknown: false,
        benchmark: {
          measured_reach: r,
          passed,
          total,
          low_sample: Boolean(bench.low_sample || total < 10),
          abstention: bench.abstention || null,
        },
      };
    }

    // No domain probe recorded: honestly report as unknown void.
    return {
      ...axis,
      support: 'unknown',
      theta,
      phi,
      dir,
      radius: 0.26,
      low: 0.0,
      high: 1.0,
      isUnknown: true,
      benchmark: null,
    };
  });
}

function buildDomainMesh(nodes) {
  const valid = nodes.filter((n) => !n.isUnknown);

  function evaluate(theta, phi) {
    const dir = unitSphere(theta, phi);
    let nearest = nodes[0];
    let bestDist = Infinity;
    for (const node of nodes) {
      const dot = dir[0] * node.dir[0] + dir[1] * node.dir[1] + dir[2] * node.dir[2];
      const cosDist = 1 - clamp(dot, -1, 1);
      if (cosDist < bestDist) {
        bestDist = cosDist;
        nearest = node;
      }
    }

    const support = nearest ? nearest.support : 'unknown';
    const unknown = support === 'unknown' && Math.abs(phi) < 0.32 * Math.PI;

    let wSum = 0;
    let rSum = 0;
    const sigma = 0.2;
    for (const node of valid) {
      const dot = dir[0] * node.dir[0] + dir[1] * node.dir[1] + dir[2] * node.dir[2];
      const cosDist = 1 - clamp(dot, -1, 1);
      const w = Math.exp(-cosDist / sigma) + 1e-5 / (cosDist + 1e-3);
      wSum += w;
      rSum += w * node.radius;
    }

    // Taper smoothly toward upper/lower stress caps
    const latFactor = 0.72 + 0.28 * Math.cos(phi);
    const rawR = wSum > 0 ? clamp((rSum / wSum) * latFactor, 0.2, 0.96) : 0.45;
    const radius = unknown ? Math.min(rawR, 0.34) : rawR;

    return {
      theta,
      phi,
      dir,
      x: dir[0] * radius,
      y: dir[1] * radius,
      z: dir[2] * radius,
      radius,
      support,
      unknown,
    };
  }

  const grid = [];
  for (let i = 0; i <= U_SEG; i++) {
    const row = [];
    const theta = (i / U_SEG) * Math.PI * 2;
    for (let j = 0; j <= V_SEG; j++) {
      const phi = (-0.45 + (j / V_SEG) * 0.9) * Math.PI;
      row.push(evaluate(theta, phi));
    }
    grid.push(row);
  }
  return grid;
}

/* --------------------------------------------------------------------------
 * 3D Projection & Drawing
 * ----------------------------------------------------------------------- */

function estimateMapScale(sheet) {
  const model = (sheet && sheet.model) || {};
  const util = (sheet && sheet.utilization) || {};
  const paramsB = Math.max(0.01, (Number(model.params) || 6.2e6) / 1e9);
  const activeFrac = clamp(Number(util.active_fraction) || 0.75, 0.25, 1.0);
  const bpw = Number(util.bytes_per_param) ? Number(util.bytes_per_param) * 8 : 4.0;
  const quantFactor = Math.pow(clamp(bpw / 4.0, 0.25, 1.5), 0.25);
  const effDepth = Number(model.effective_layers) || Number(model.layers) || 12;
  const depthFactor = Math.pow(clamp(effDepth / 32, 0.35, 2.5), 0.12);
  const effParamsB = paramsB * activeFrac * quantFactor * depthFactor;
  const radiusCU = Math.pow(effParamsB, 0.35);
  const diameterCU = radiusCU * 2;
  const visualScale = clamp(0.66 + 0.135 * radiusCU, 0.7, 1.15);
  return { radiusCU, diameterCU, visualScale, paramsB, bpw };
}

function project3D(wx, wy, wz, width, height) {
  const cosY = Math.cos(state.camera.yaw);
  const sinY = Math.sin(state.camera.yaw);
  const cosP = Math.cos(state.camera.pitch);
  const sinP = Math.sin(state.camera.pitch);

  const rx = wx * cosY - wy * sinY;
  const ry = wx * sinY + wy * cosY;
  const py = ry * cosP - wz * sinP;
  const pz = ry * sinP + wz * cosP;

  const cameraDist = 4.2;
  const persp = cameraDist / (cameraDist - py);
  const vScale = (state.mapScale && state.mapScale.visualScale) || 1.0;
  const baseSpan = Math.min(width, 460);
  const scale = baseSpan * 0.31 * state.camera.zoom * vScale;

  return {
    x: width * 0.5 + rx * scale * persp,
    y: height * 0.5 - pz * scale * persp,
    depth: py,
    scale: persp,
  };
}

function drawLine3D(ctx, a, b, stroke, width = 1, dash = []) {
  ctx.save();
  ctx.beginPath();
  if (dash.length) ctx.setLineDash(dash);
  ctx.moveTo(a.x, a.y);
  ctx.lineTo(b.x, b.y);
  ctx.strokeStyle = stroke;
  ctx.lineWidth = width;
  ctx.stroke();
  ctx.restore();
}

function drawHexRing(ctx, radius, width, height, stroke, lineWidth = 1, dash = []) {
  ctx.save();
  ctx.beginPath();
  if (dash.length) ctx.setLineDash(dash);
  for (let k = 0; k <= 6; k++) {
    const a = (k / 6) * Math.PI * 2;
    const p = project3D(Math.cos(a) * radius, Math.sin(a) * radius, 0, width, height);
    if (k === 0) ctx.moveTo(p.x, p.y);
    else ctx.lineTo(p.x, p.y);
  }
  ctx.strokeStyle = stroke;
  ctx.lineWidth = lineWidth;
  ctx.stroke();
  ctx.restore();
}

function drawCircleRing(ctx, radius, plane, width, height, stroke, lineWidth = 1.4, dash = []) {
  ctx.save();
  ctx.beginPath();
  if (dash.length) ctx.setLineDash(dash);
  for (let i = 0; i <= 72; i++) {
    const a = (i / 72) * Math.PI * 2;
    const c = Math.cos(a) * radius;
    const s = Math.sin(a) * radius;
    let p;
    if (plane === 'xz') p = project3D(c, 0, s, width, height);
    else if (plane === 'yz') p = project3D(0, c, s, width, height);
    else p = project3D(c, s, 0, width, height);
    if (i === 0) ctx.moveTo(p.x, p.y);
    else ctx.lineTo(p.x, p.y);
  }
  ctx.strokeStyle = stroke;
  ctx.lineWidth = lineWidth;
  ctx.stroke();
  ctx.restore();
}

function drawThresholdSphere(ctx, radius, width, height) {
  // Full spherical threshold surface represented by 3 orthogonal (XY, XZ, YZ) dotted great circles
  drawCircleRing(ctx, radius, 'xy', width, height, 'rgba(232, 121, 249, 0.92)', 1.9, [3, 4]);
  drawCircleRing(ctx, radius, 'xz', width, height, 'rgba(232, 121, 249, 0.78)', 1.65, [3, 4]);
  drawCircleRing(ctx, radius, 'yz', width, height, 'rgba(232, 121, 249, 0.78)', 1.65, [3, 4]);

  // Solid estimated radius line from center (0,0,0) to the threshold sphere
  const origin = project3D(0, 0, 0, width, height);
  const edgePt = project3D(radius * 0.707, -radius * 0.707, 0, width, height);
  drawLine3D(ctx, origin, edgePt, '#f0abfc', 2.4);
  ctx.save();
  ctx.beginPath();
  ctx.arc(edgePt.x, edgePt.y, 4, 0, Math.PI * 2);
  ctx.fillStyle = '#f0abfc';
  ctx.fill();
  ctx.strokeStyle = '#0b0f14';
  ctx.lineWidth = 1.2;
  ctx.stroke();

  const midX = (origin.x + edgePt.x) * 0.5;
  const midY = (origin.y + edgePt.y) * 0.5;
  const rText = state.mapScale
    ? `R ≈ ${state.mapScale.radiusCU.toFixed(2)} CU (thr ${Math.round(radius * 100)}%)`
    : `R = ${Math.round(radius * 100)}%`;
  ctx.font = '700 10px ui-monospace, SFMono-Regular, Menlo, monospace';
  const tw = ctx.measureText(rText).width + 10;
  ctx.fillStyle = 'rgba(15, 23, 34, 0.92)';
  ctx.strokeStyle = '#e879f9';
  ctx.lineWidth = 1.1;
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(midX - tw / 2, midY - 19, tw, 16, 4);
  else ctx.rect(midX - tw / 2, midY - 19, tw, 16);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = '#f5d0fe';
  ctx.textAlign = 'center';
  ctx.fillText(rText, midX, midY - 8);
  ctx.restore();
}

function drawCompassAndCore(ctx, width, height) {
  // Concentric hexagonal reference rings at r = 0.4, 0.7, 1.0
  drawHexRing(ctx, 0.4, width, height, 'rgba(45, 212, 191, 0.22)', 1, [2, 4]);
  drawHexRing(ctx, 1.0, width, height, 'rgba(148, 163, 184, 0.22)', 1);

  const center = project3D(0, 0, 0, width, height);
  ctx.save();

  for (const node of state.nodes) {
    const isMajor = node.kind === 'major';
    const c = Math.cos(node.theta);
    const s = Math.sin(node.theta);
    const rim = project3D(c * (isMajor ? 1.04 : 0.96), s * (isMajor ? 1.04 : 0.96), 0, width, height);
    drawLine3D(
      ctx,
      center,
      rim,
      isMajor ? 'rgba(148, 163, 184, 0.30)' : 'rgba(148, 163, 184, 0.14)',
      isMajor ? 1.1 : 0.8,
      isMajor ? [] : [3, 4]
    );

    const lblDist = isMajor ? 1.24 : 1.15;
    const lblZ = isMajor ? 0.0 : node.phi > 0 ? 0.22 : -0.22;
    const lbl = project3D(c * lblDist, s * lblDist, lblZ, width, height);
    ctx.font = isMajor
      ? '700 10px ui-monospace, SFMono-Regular, Menlo, monospace'
      : '500 9px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillStyle = isMajor ? '#e6edf3' : '#93a4b5';
    ctx.textAlign = lbl.x < width * 0.44 ? 'right' : lbl.x > width * 0.56 ? 'left' : 'center';
    ctx.fillText(node.shortLabel, lbl.x, lbl.y + 3);
  }

  // Reliable Core glow
  const coreRadius = Math.max(12, Math.min(width, height) * 0.045 * state.camera.zoom);
  const grad = ctx.createRadialGradient(center.x, center.y, 1, center.x, center.y, coreRadius * 1.9);
  grad.addColorStop(0, 'rgba(94, 234, 212, 0.85)');
  grad.addColorStop(0.45, 'rgba(45, 212, 191, 0.35)');
  grad.addColorStop(1, 'rgba(45, 212, 191, 0)');
  ctx.beginPath();
  ctx.arc(center.x, center.y, coreRadius * 1.9, 0, Math.PI * 2);
  ctx.fillStyle = grad;
  ctx.fill();

  ctx.beginPath();
  ctx.arc(center.x, center.y, 4.5, 0, Math.PI * 2);
  ctx.fillStyle = '#5eead4';
  ctx.fill();
  ctx.restore();
}

function drawShell(ctx, width, height) {
  const grid = state.mesh;
  if (!grid) return;

  const light = [-0.45, -0.55, 0.7];
  const quads = [];

  for (let i = 0; i < U_SEG; i++) {
    for (let j = 0; j < V_SEG; j++) {
      const p00 = grid[i][j];
      const p10 = grid[i + 1][j];
      const p11 = grid[i + 1][j + 1];
      const p01 = grid[i][j + 1];

      const s00 = project3D(p00.x, p00.y, p00.z, width, height);
      const s10 = project3D(p10.x, p10.y, p10.z, width, height);
      const s11 = project3D(p11.x, p11.y, p11.z, width, height);
      const s01 = project3D(p01.x, p01.y, p01.z, width, height);

      const avgDepth = (s00.depth + s10.depth + s11.depth + s01.depth) * 0.25;
      const avgR = (p00.radius + p10.radius + p11.radius + p01.radius) * 0.25;
      const unknown = p00.unknown || p10.unknown || p11.unknown || p01.unknown;
      const support = p00.support;

      const nx = (p00.dir[0] + p10.dir[0] + p11.dir[0] + p01.dir[0]) * 0.25;
      const ny = (p00.dir[1] + p10.dir[1] + p11.dir[1] + p01.dir[1]) * 0.25;
      const nz = (p00.dir[2] + p10.dir[2] + p11.dir[2] + p01.dir[2]) * 0.25;
      const shade = 0.72 + 0.28 * clamp(nx * light[0] + ny * light[1] + nz * light[2], -0.4, 1);

      quads.push({ pts: [s00, s10, s11, s01], raw: [p00, p10, p11, p01], depth: avgDepth, avgR, unknown, support, shade });
    }
  }

  quads.sort((a, b) => a.depth - b.depth);

  for (const q of quads) {
    ctx.beginPath();
    ctx.moveTo(q.pts[0].x, q.pts[0].y);
    ctx.lineTo(q.pts[1].x, q.pts[1].y);
    ctx.lineTo(q.pts[2].x, q.pts[2].y);
    ctx.lineTo(q.pts[3].x, q.pts[3].y);
    ctx.closePath();

    if (q.unknown) {
      // Unmistakable torn-out coverage hole: dark void + amber/red X-hatch + dashed rim
      ctx.fillStyle = 'rgba(11, 15, 20, 0.62)';
      ctx.fill();
      ctx.save();
      ctx.strokeStyle = 'rgba(251, 191, 36, 0.72)';
      ctx.lineWidth = 1.25;
      ctx.setLineDash([4, 3]);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.strokeStyle = 'rgba(248, 113, 113, 0.48)';
      ctx.lineWidth = 0.9;
      ctx.beginPath();
      ctx.moveTo(q.pts[0].x, q.pts[0].y);
      ctx.lineTo(q.pts[2].x, q.pts[2].y);
      ctx.moveTo(q.pts[1].x, q.pts[1].y);
      ctx.lineTo(q.pts[3].x, q.pts[3].y);
      ctx.stroke();
      ctx.restore();
      continue;
    }

    const baseRgb = SUPPORT_RGB[q.support] || SUPPORT_RGB.interpolated;
    const below = q.avgR < state.threshold;
    const riskBlend = below
      ? clamp((state.threshold - q.avgR) / Math.max(0.18, state.threshold), 0.28, 0.85)
      : 0;
    const tinted = mixRgb(baseRgb, HALLUCINATION_RGB, riskBlend);
    const lit = [
      clamp(Math.round(tinted[0] * q.shade), 0, 255),
      clamp(Math.round(tinted[1] * q.shade), 0, 255),
      clamp(Math.round(tinted[2] * q.shade), 0, 255),
    ];

    const frontFactor = q.depth > 0 ? 1.0 : 0.45;
    const baseAlpha = q.support === 'observed' ? 0.34 : q.support === 'extrapolated' ? 0.24 : 0.28;
    ctx.fillStyle = rgba(lit, baseAlpha * frontFactor);
    ctx.fill();
    ctx.strokeStyle = rgba(lit, q.depth > 0 ? 0.4 : 0.15);
    ctx.lineWidth = 0.65;
    ctx.stroke();

    // Threshold contour on the 3D domain manifold
    const thr = state.threshold;
    const edges = [
      [q.raw[0], q.raw[1]],
      [q.raw[1], q.raw[2]],
      [q.raw[2], q.raw[3]],
      [q.raw[3], q.raw[0]],
    ];
    const crossings = [];
    for (const [a, b] of edges) {
      const da = a.radius - thr;
      const db = b.radius - thr;
      if ((da >= 0 && db < 0) || (da < 0 && db >= 0)) {
        const t = da / (da - db);
        crossings.push(
          project3D(
            a.x + (b.x - a.x) * t,
            a.y + (b.y - a.y) * t,
            a.z + (b.z - a.z) * t,
            width,
            height
          )
        );
      }
    }
    if (crossings.length >= 2) {
      drawLine3D(ctx, crossings[0], crossings[1], '#fb7185', q.depth > 0 ? 2.1 : 1.0);
    }
  }
}

function drawPins(ctx, width, height) {
  state.screenPins = [];
  const center = project3D(0, 0, 0, width, height);

  const items = state.nodes.map((node) => ({
    node,
    p: project3D(
      node.dir[0] * node.radius,
      node.dir[1] * node.radius,
      node.dir[2] * node.radius,
      width,
      height
    ),
  }));
  items.sort((a, b) => a.p.depth - b.p.depth);

  for (const { node, p } of items) {
    const rgb = SUPPORT_RGB[node.support] || SUPPORT_RGB.unknown;
    const isHover = node.id === state.hoveredId;
    const isSel = node.id === state.selectedId;
    const below = !node.isUnknown && node.radius < state.threshold;
    const pinRgb = below ? mixRgb(rgb, HALLUCINATION_RGB, 0.55) : rgb;

    drawLine3D(
      ctx,
      center,
      p,
      rgba(pinRgb, isHover || isSel ? 0.78 : 0.2),
      isHover || isSel ? 1.6 : 0.85,
      node.isUnknown ? [2, 3] : []
    );

    if (state.showUncertainty && !node.isUnknown) {
      const pLow = project3D(node.dir[0] * node.low, node.dir[1] * node.low, node.dir[2] * node.low, width, height);
      const pHigh = project3D(node.dir[0] * node.high, node.dir[1] * node.high, node.dir[2] * node.high, width, height);
      drawLine3D(ctx, pLow, pHigh, rgba(pinRgb, 0.88), isHover || isSel ? 2.4 : 1.5);
    }

    // When benchmark validation exists, show the original slice-derived expectation
    // as a hollow ghost ring connected to the benchmark-validated pin.
    if (node.benchmark && typeof node.sliceReach === 'number') {
      const pExp = project3D(
        node.dir[0] * node.sliceReach,
        node.dir[1] * node.sliceReach,
        node.dir[2] * node.sliceReach,
        width,
        height
      );
      const cal = node.benchmark.calibration_status;
      const stemColor =
        cal === 'corrected_up'
          ? 'rgba(52, 211, 153, 0.85)'
          : cal === 'corrected_down'
            ? 'rgba(251, 113, 133, 0.88)'
            : 'rgba(148, 163, 184, 0.55)';
      drawLine3D(ctx, pExp, p, stemColor, isHover || isSel ? 2.2 : 1.4, [3, 2]);
      ctx.save();
      ctx.beginPath();
      ctx.arc(pExp.x, pExp.y, 3.2, 0, Math.PI * 2);
      ctx.strokeStyle = stemColor;
      ctx.lineWidth = 1.4;
      ctx.stroke();
      ctx.restore();
    }

    const isHole = node.isUnknown || below;
    const r = isHover || isSel ? 7 : isHole ? 6 : node.kind === 'major' ? 5.2 : 4.2;
    ctx.save();
    if (isHole) {
      ctx.beginPath();
      ctx.arc(p.x, p.y, r + 5.5, 0, Math.PI * 2);
      ctx.strokeStyle = node.isUnknown ? 'rgba(251, 191, 36, 0.88)' : 'rgba(248, 113, 113, 0.88)';
      ctx.lineWidth = 1.6;
      ctx.setLineDash([3, 2]);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.beginPath();
    if (node.kind === 'major') {
      ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
    } else {
      ctx.moveTo(p.x, p.y - r);
      ctx.lineTo(p.x + r, p.y);
      ctx.lineTo(p.x, p.y + r);
      ctx.lineTo(p.x - r, p.y);
      ctx.closePath();
    }
    ctx.fillStyle = node.isUnknown ? '#1a1208' : rgba(pinRgb, 0.96);
    ctx.fill();
    ctx.lineWidth = isHover || isSel ? 2.2 : isHole ? 1.8 : 1.3;
    ctx.strokeStyle = isHover || isSel ? '#ffffff' : node.isUnknown ? '#fbbf24' : below ? '#fb7185' : '#0b0f14';
    ctx.stroke();

    if (isHole) {
      const tag = node.isUnknown ? '⚠ HOLE · DEEP TEST' : '⚠ GAP · TEST';
      ctx.font = '700 9px ui-monospace, SFMono-Regular, Menlo, monospace';
      const tw = ctx.measureText(tag).width + 8;
      const bx = p.x - tw / 2;
      const by = p.y - r - 20;
      ctx.fillStyle = node.isUnknown ? 'rgba(69, 43, 8, 0.92)' : 'rgba(69, 16, 22, 0.92)';
      ctx.strokeStyle = node.isUnknown ? '#fbbf24' : '#fb7185';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect ? ctx.roundRect(bx, by, tw, 14, 3) : ctx.rect(bx, by, tw, 14);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = node.isUnknown ? '#fde68a' : '#fecdd3';
      ctx.textAlign = 'center';
      ctx.fillText(tag, p.x, by + 10);
    } else if (node.support === 'extrapolated') {
      ctx.font = '700 10px system-ui, sans-serif';
      ctx.fillStyle = '#fbbf24';
      ctx.textAlign = 'center';
      ctx.fillText('⚠', p.x, p.y - r - 4);
    }
    ctx.restore();

    state.screenPins.push({ id: node.id, x: p.x, y: p.y, r: r + 7, node });
  }
}

function renderDomainHoleFlags() {
  const container = document.getElementById('domains3d-holes');
  if (!container) return;
  const holes = state.nodes.filter((n) => n.isUnknown || n.radius < state.threshold);
  const measuredNodes = state.nodes.filter((n) => Boolean(n.benchmark));
  const anyLowN = measuredNodes.some((n) => n.benchmark.low_sample);

  container.replaceChildren();
  const title = document.createElement('span');
  title.className = 'holes-strip-title';
  if (!measuredNodes.length) {
    title.textContent =
      '⚠ NO DOMAIN PROBES RECORDED — all 12 knowledge domains are unmeasured voids (static weights do not reveal per-domain competency).';
    container.append(title);
    return;
  }
  const sampleNote = anyLowN ? ' · caution: small-n probe slices (wide intervals)' : '';
  title.textContent = holes.length
    ? '⚠ ' + holes.length + ' DOMAIN GAP(S) BELOW ' + Math.round(state.threshold * 100) + '% LIMIT' + sampleNote + ':'
    : '✓ All ' + measuredNodes.length + ' measured domains above ' + Math.round(state.threshold * 100) + '% limit' + sampleNote + '.';
  container.append(title);

  for (const node of holes) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'chip hole-chip ' + (node.isUnknown ? 'hole-chip-void' : 'hole-chip-gap');
    const reason = node.isUnknown
      ? 'UNMEASURED · NO PROBE'
      : `${formatPct(node.radius, state.threshold)} < ${Math.round(state.threshold * 100)}% (${node.benchmark.passed}/${node.benchmark.total}${node.benchmark.low_sample ? ', low-n' : ''})`;
    btn.textContent = node.label + ' (' + reason + ')';
    btn.addEventListener('click', () => {
      state.selectedId = node.id;
      updateHud(node);
      drawDomains3D();
    });
    container.append(btn);
  }
}

function drawOverlay(ctx, width, height) {
  drawThresholdSphere(ctx, state.threshold, width, height);
  const measuredCount = state.nodes.filter((n) => Boolean(n.benchmark)).length;
  const modeText = measuredCount
    ? `MEASURED DOMAIN SLICES (${measuredCount}/12 PROBED · ● MAJOR · ◆ IN-BETWEEN)`
    : 'UNPROBED — NO PER-DOMAIN MEASUREMENTS (ALL 12 AXES UNMEASURED)';
  ctx.save();
  ctx.font = '600 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillStyle = '#93a4b5';
  ctx.textAlign = 'left';
  ctx.fillText(modeText + ' · THRESHOLD ' + Math.round(state.threshold * 100) + '%', 14, 18);

  if (state.mapScale) {
    const ms = state.mapScale;
    ctx.textAlign = 'right';
    ctx.font = '700 10px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillStyle = '#5eead4';
    ctx.fillText(
      `EST. RADIUS R ≈ ${ms.radiusCU.toFixed(2)} CU · DIAMETER D ≈ ${ms.diameterCU.toFixed(2)} CU`,
      width - 14,
      18
    );
    ctx.font = '500 9px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillStyle = '#8093a8';
    ctx.fillText(
      `Units: CU = Capacity Units (1 CU ≈ 1B dense 4-bit ref) · ${ms.paramsB.toFixed(1)}B · ${ms.bpw.toFixed(1)} bpw`,
      width - 14,
      31
    );
  }
  ctx.restore();
}

function updateHud(node) {
  const hud = document.getElementById('domains3d-hud');
  if (!hud) return;
  if (!node) {
    const measuredCount = state.nodes.filter((n) => Boolean(n.benchmark)).length;
    hud.textContent = measuredCount
      ? `6 major domains (●) & 6 in-between topics (◆) · ${measuredCount}/12 measured by domain probe slices · Drag to orbit · Hover any node`
      : '6 major domains (●) & 6 in-between topics (◆) · No per-domain probes recorded for this model · Static weights do not estimate individual domains';
    return;
  }
  const kindLabel = node.kind === 'major' ? 'Major domain' : 'Between ' + node.parents.join(' ↔ ');
  if (node.isUnknown || !node.benchmark) {
    hud.textContent =
      `${node.label} (${kindLabel}) · UNMEASURED (no domain probe recorded) · ${node.subtopics}`;
    return;
  }
  const reach = formatPct(node.radius, state.threshold);
  const band = '[' + Math.round(node.low * 100) + '%, ' + Math.round(node.high * 100) + '%]';
  const status =
    node.radius < state.threshold
      ? '⚠ BELOW THRESHOLD'
      : '✓ ABOVE THRESHOLD';
  const lowN = node.benchmark.low_sample ? ' · low-n slice (wide CI)' : '';
  const abs = node.benchmark.abstention;
  const absText = abs
    ? ` · true abstention ${abs.true_abstentions}/${abs.unanswerable_total} · false refusal ${abs.false_refusals}/${abs.answerable_total}`
    : '';
  hud.textContent =
    `${node.label} (${kindLabel}) · measured ${reach} ${band} (${node.benchmark.passed}/${node.benchmark.total}${lowN})${absText} · ${node.subtopics} · ${status}`;
}

export function drawDomains3D() {
  const canvas = state.canvas;
  const ctx = state.ctx;
  if (!canvas || !ctx || !state.sheet) return;

  const rect = canvas.getBoundingClientRect();
  const width = Math.max(320, Math.round(rect.width || 960));
  const vScale = (state.mapScale && state.mapScale.visualScale) || 1.0;
  const baseHeight = Math.min(width, 460);
  const height = Math.round(
    clamp(baseHeight * Math.max(1, state.camera.zoom * Math.max(1, vScale)), baseHeight, width)
  );
  if (canvas.style.height !== height + 'px') {
    canvas.style.height = height + 'px';
  }
  const dpr = Math.min(window.devicePixelRatio || 1, 2);

  if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
  }

  ctx.save();
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, width, height);

  drawCompassAndCore(ctx, width, height);
  drawShell(ctx, width, height);
  drawOverlay(ctx, width, height);
  drawPins(ctx, width, height);
  ctx.restore();
  renderDomainHoleFlags();
}

function hitTest(x, y) {
  let best = null;
  let bestD = Infinity;
  for (const pin of state.screenPins) {
    const d = Math.hypot(x - pin.x, y - pin.y);
    if (d <= pin.r && d < bestD) {
      best = pin;
      bestD = d;
    }
  }
  return best;
}

function wireControls() {
  const canvas = state.canvas;
  if (!canvas || state.wired) return;
  state.wired = true;

  canvas.addEventListener('pointerdown', (e) => {
    state.dragging = true;
    state.dragMoved = false;
    state.lastPointer = { x: e.clientX, y: e.clientY };
    if (canvas.setPointerCapture) canvas.setPointerCapture(e.pointerId);
  });

  canvas.addEventListener('pointermove', (e) => {
    const rect = canvas.getBoundingClientRect();
    const lx = e.clientX - rect.left;
    const ly = e.clientY - rect.top;

    if (state.dragging) {
      const dx = e.clientX - state.lastPointer.x;
      const dy = e.clientY - state.lastPointer.y;
      if (Math.abs(dx) + Math.abs(dy) > 2) state.dragMoved = true;
      state.lastPointer = { x: e.clientX, y: e.clientY };
      state.camera.yaw += dx * 0.008;
      state.camera.pitch = clamp(state.camera.pitch + dy * 0.008, -1.4, 1.45);
      drawDomains3D();
      return;
    }

    const hit = hitTest(lx, ly);
    const nextId = hit ? hit.id : null;
    if (nextId !== state.hoveredId) {
      state.hoveredId = nextId;
      canvas.style.cursor = hit ? 'pointer' : 'grab';
      updateHud(hit ? hit.node : null);
      drawDomains3D();
    }
  });

  canvas.addEventListener('pointerup', (e) => {
    const wasDrag = state.dragMoved;
    state.dragging = false;
    if (!wasDrag) {
      const rect = canvas.getBoundingClientRect();
      const hit = hitTest(e.clientX - rect.left, e.clientY - rect.top);
      if (hit) {
        state.selectedId = hit.id;
        updateHud(hit.node);
        drawDomains3D();
      }
    }
  });

  canvas.addEventListener('pointerleave', () => {
    state.dragging = false;
    if (state.hoveredId) {
      state.hoveredId = null;
      updateHud(null);
      drawDomains3D();
    }
  });

  function setZoom(nextZoom) {
    state.camera.zoom = clamp(nextZoom, 0.55, 2.8);
    const zLabel = document.getElementById('domains3d-zoom-label');
    if (zLabel) zLabel.textContent = Math.round(state.camera.zoom * 100) + '%';
    drawDomains3D();
  }

  canvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
      setZoom(state.camera.zoom * factor);
    },
    { passive: false }
  );

  canvas.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      state.camera.yaw -= 0.12;
      drawDomains3D();
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      state.camera.yaw += 0.12;
      drawDomains3D();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      state.camera.pitch = clamp(state.camera.pitch + 0.1, -1.4, 1.45);
      drawDomains3D();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      state.camera.pitch = clamp(state.camera.pitch - 0.1, -1.4, 1.45);
      drawDomains3D();
    } else if (e.key === '+' || e.key === '=') {
      e.preventDefault();
      setZoom(state.camera.zoom * 1.18);
    } else if (e.key === '-' || e.key === '_') {
      e.preventDefault();
      setZoom(state.camera.zoom / 1.18);
    } else if (e.key === '0') {
      e.preventDefault();
      setZoom(1.0);
    }
  });

  // Share the envelope threshold slider, uncertainty toggle, and camera presets
  const slider = document.getElementById('field3d-threshold');
  if (slider) {
    slider.addEventListener('input', () => {
      state.threshold = Number(slider.value) / 100;
      drawDomains3D();
    });
  }

  const uncToggle = document.getElementById('field3d-uncertainty');
  if (uncToggle) {
    uncToggle.addEventListener('change', () => {
      state.showUncertainty = uncToggle.checked;
      drawDomains3D();
    });
  }

  for (const btn of document.querySelectorAll('[data-domains3d-preset]')) {
    btn.addEventListener('click', () => {
      const preset = PRESETS[btn.dataset.domains3dPreset] || DEFAULT_CAMERA;
      state.camera = { ...preset };
      setZoom(state.camera.zoom);
    });
  }

  for (const btn of document.querySelectorAll('[data-domains3d-zoom]')) {
    btn.addEventListener('click', () => {
      const action = btn.dataset.domains3dZoom;
      if (action === 'in') setZoom(state.camera.zoom * 1.2);
      else if (action === 'out') setZoom(state.camera.zoom / 1.2);
      else setZoom(1.0);
    });
  }

  window.addEventListener('resize', () => {
    if (state.sheet) drawDomains3D();
  });
}

export function renderDomains3D(sheet) {
  state.sheet = sheet;
  state.mapScale = estimateMapScale(sheet);
  const canvas = document.getElementById('domains-3d-canvas');
  if (!canvas) return;
  state.canvas = canvas;
  state.ctx = canvas.getContext('2d');
  state.nodes = buildDomainNodes(sheet);
  state.mesh = buildDomainMesh(state.nodes);
  wireControls();
  updateHud(null);
  drawDomains3D();
}
