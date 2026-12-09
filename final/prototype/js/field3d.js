/**
 * Model Sheet — 3D radial topic-competency reliability topology.
 *
 * Geometry:
 *   - Center (r = 0)  = Reliable interior core (highest proven competence).
 *   - Outer shell R(θ, φ) = Estimated or proven limit of reliability across
 *     topic-competency directions (azimuth θ) and complexity/context stress
 *     (elevation φ). Bulges indicate deep capability reach; inward pinches
 *     expose capability gaps / hallucination zones; open grey wireframe voids
 *     mark unknown regions where the system abstains.
 *   - Reference threshold rings at r = threshold show where the competency
 *     manifold dips below the target reliability floor.
 *
 * Pure HTML5 Canvas, zero external dependencies, HiDPI-aware.
 */

import { openInspector } from './inspector.js';

const U_SEG = 36; // azimuth segments (topic compass)
const V_SEG = 16; // elevation segments (stress latitude)

const SUPPORT_RGB = {
  observed: [45, 212, 191],
  interpolated: [96, 165, 250],
  extrapolated: [251, 191, 36],
  unknown: [148, 163, 184],
};

const HALLUCINATION_RGB = [248, 113, 113];
const CORE_RGB = [45, 212, 191];

const DEFAULT_CAMERA = { yaw: 0.52, pitch: 0.42, zoom: 1.0 };

const PRESETS = {
  iso: { yaw: 0.52, pitch: 0.42, zoom: 1.0 },
  side: { yaw: 0.2, pitch: 0.08, zoom: 1.04 },
  top: { yaw: 0.0, pitch: 1.38, zoom: 0.98 },
};

const DEFAULT_TOPICS = [
  'Factual & Retrieval',
  'Multi-Hop Logic',
  'Arithmetic & Math',
  'Long-Context Needle',
  'OOD & Abstention',
];

const state = {
  sheet: null,
  canvas: null,
  ctx: null,
  camera: { ...DEFAULT_CAMERA },
  threshold: 0.7,
  showUncertainty: true,
  showThresholdPlane: true,
  hoveredRegionId: null,
  selectedRegionId: null,
  screenPins: [],
  dragging: false,
  dragMoved: false,
  lastPointer: { x: 0, y: 0 },
  mesh: null,
  topicAxes: [],
  regionNodes: [],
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

function titleTopic(raw) {
  return String(raw || '')
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function unitSphere(theta, phi) {
  const cp = Math.cos(phi);
  return [cp * Math.cos(theta), cp * Math.sin(theta), Math.sin(phi)];
}

/* --------------------------------------------------------------------------
 * Map discrete regions into 3D spherical topic-competency coordinates
 * ----------------------------------------------------------------------- */

function buildTopicLayout(sheet) {
  const regions = (sheet && sheet.regions) || [];
  const condById = new Map(((sheet && sheet.conditions) || []).map((c) => [c.id, c]));

  // Derive topic sectors from distinct condition task_families (or 5 context/topic lobes)
  const rawFamilies = [];
  for (const r of regions) {
    const cond = condById.get(r.condition_id);
    const fam = cond && cond.task_family ? titleTopic(cond.task_family) : null;
    if (fam && !rawFamilies.includes(fam)) rawFamilies.push(fam);
  }
  const topics = rawFamilies.length >= 4 ? rawFamilies.slice(0, 8) : DEFAULT_TOPICS;
  const nTopics = topics.length;

  const topicAxes = topics.map((label, idx) => {
    const theta = (idx / nTopics) * Math.PI * 2;
    return { label, theta, index: idx };
  });

  const regionNodes = regions.map((r) => {
    const cond = condById.get(r.condition_id);
    const fam = cond && cond.task_family ? titleTopic(cond.task_family) : null;
    let topicIdx = fam ? topics.indexOf(fam) : -1;
    if (topicIdx < 0) topicIdx = r.x_index % nTopics;

    // Slight angular spread within a topic sector by context length so pins never stack
    const baseTheta = (topicIdx / nTopics) * Math.PI * 2;
    const jitter = ((r.x_index - 2) / 5) * ((Math.PI * 2) / nTopics) * 0.42;
    const theta = (baseTheta + jitter + Math.PI * 2) % (Math.PI * 2);

    // Elevation encodes reasoning depth + context load:
    // low stress near upper hemisphere (+0.36π), high stress near lower hemisphere (-0.36π)
    const stress = (r.y_index / 3) * 0.72 + (r.x_index / 4) * 0.28;
    const phi = (0.42 - stress * 0.84) * Math.PI;

    const dir = unitSphere(theta, phi);
    const isUnknown = r.support === 'unknown' || !r.perf || typeof r.perf.mid !== 'number';
    const radius = isUnknown ? 0.22 : clamp(r.perf.mid, 0.14, 0.99);
    const low = isUnknown ? 0.12 : clamp(r.perf.low, 0.08, radius);
    const high = isUnknown ? 0.32 : clamp(r.perf.high, radius, 1.0);

    return {
      region: r,
      topic: topics[topicIdx],
      theta,
      phi,
      dir,
      radius,
      low,
      high,
      isUnknown,
    };
  });

  return { topicAxes, regionNodes };
}

/* --------------------------------------------------------------------------
 * Continuous 3D spherical reliability manifold (Gaussian RBF on unit sphere)
 * ----------------------------------------------------------------------- */

function buildContinuousMesh(regionNodes) {
  const valid = regionNodes.filter((n) => !n.isUnknown);

  function evaluate(theta, phi) {
    const dir = unitSphere(theta, phi);
    let nearest = regionNodes[0];
    let bestCosDist = Infinity;

    for (const node of regionNodes) {
      const dot = dir[0] * node.dir[0] + dir[1] * node.dir[1] + dir[2] * node.dir[2];
      const cosDist = 1 - clamp(dot, -1, 1);
      if (cosDist < bestCosDist) {
        bestCosDist = cosDist;
        nearest = node;
      }
    }

    const support = nearest ? nearest.region.support : 'unknown';
    // Localize unknown voids strictly around the unprobed pin (~22 deg cone)
    // so 1-2 unknown high-stress cells don't erase the entire bottom hemisphere.
    const unknown = support === 'unknown' && bestCosDist < 0.075;

    let wSum = 0;
    let rSum = 0;
    const sigma = 0.24;

    for (const node of valid) {
      const dot = dir[0] * node.dir[0] + dir[1] * node.dir[1] + dir[2] * node.dir[2];
      const cosDist = 1 - clamp(dot, -1, 1);
      const w = Math.exp(-cosDist / sigma) + 1e-5 / (cosDist + 1e-3);
      wSum += w;
      rSum += w * node.radius;
    }

    const rawR = wSum > 0 ? clamp(rSum / wSum, 0.18, 0.98) : 0.45;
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
      // Span nearly pole-to-pole so top and bottom caps close cleanly
      const phi = (-0.495 + (j / V_SEG) * 0.99) * Math.PI;
      row.push(evaluate(theta, phi));
    }
    grid.push(row);
  }
  return grid;
}

/* --------------------------------------------------------------------------
 * 3D Perspective Projection (centered unit sphere, zero clipping)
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

  // Rotate around Z (yaw)
  const rx = wx * cosY - wy * sinY;
  const ry = wx * sinY + wy * cosY;

  // Tilt around X (pitch)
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

function drawRing3D(ctx, radius, plane, width, height, stroke, lineWidth = 1, dash = []) {
  const segs = 64;
  ctx.save();
  ctx.beginPath();
  if (dash.length) ctx.setLineDash(dash);
  for (let i = 0; i <= segs; i++) {
    const a = (i / segs) * Math.PI * 2;
    let wx = 0;
    let wy = 0;
    let wz = 0;
    if (plane === 'xy') {
      wx = Math.cos(a) * radius;
      wy = Math.sin(a) * radius;
    } else if (plane === 'xz') {
      wx = Math.cos(a) * radius;
      wz = Math.sin(a) * radius;
    } else {
      wy = Math.cos(a) * radius;
      wz = Math.sin(a) * radius;
    }
    const p = project3D(wx, wy, wz, width, height);
    if (i === 0) ctx.moveTo(p.x, p.y);
    else ctx.lineTo(p.x, p.y);
  }
  ctx.strokeStyle = stroke;
  ctx.lineWidth = lineWidth;
  ctx.stroke();
  ctx.restore();
}

/* --------------------------------------------------------------------------
 * Reference frame: reliable core, topic compass, threshold sphere
 * ----------------------------------------------------------------------- */

function drawCoreAndCompass(ctx, width, height) {
  // Concentric radial reference rings on equatorial plane (r = 0.4, 0.7, 1.0)
  drawRing3D(ctx, 0.4, 'xy', width, height, 'rgba(45, 212, 191, 0.22)', 1, [2, 4]);
  drawRing3D(ctx, 1.0, 'xy', width, height, 'rgba(148, 163, 184, 0.22)', 1);

  // Subtle outer meridian guides (r = 1.0)
  drawRing3D(ctx, 1.0, 'xz', width, height, 'rgba(148, 163, 184, 0.11)', 1, [3, 5]);
  drawRing3D(ctx, 1.0, 'yz', width, height, 'rgba(148, 163, 184, 0.11)', 1, [3, 5]);

  // Topic competency spokes & outer compass labels
  const center = project3D(0, 0, 0, width, height);
  ctx.save();
  ctx.font = '600 10px ui-monospace, SFMono-Regular, Menlo, monospace';
  for (const axis of state.topicAxes) {
    const c = Math.cos(axis.theta);
    const s = Math.sin(axis.theta);
    const rim = project3D(c * 1.02, s * 1.02, 0, width, height);
    drawLine3D(ctx, center, rim, 'rgba(148, 163, 184, 0.22)', 1);

    const lbl = project3D(c * 1.24, s * 1.24, 0, width, height);
    ctx.fillStyle = '#c2cfdc';
    ctx.textAlign = lbl.x < width * 0.44 ? 'right' : lbl.x > width * 0.56 ? 'left' : 'center';
    ctx.fillText(axis.label.toUpperCase(), lbl.x, lbl.y + 3);
  }

  // Polar stress axis
  const north = project3D(0, 0, 1.08, width, height);
  const south = project3D(0, 0, -1.08, width, height);
  drawLine3D(ctx, south, north, 'rgba(148, 163, 184, 0.18)', 1, [2, 4]);
  ctx.textAlign = 'center';
  ctx.fillStyle = '#5eead4';
  ctx.fillText('LOW STRESS · CORE REACH', north.x, Math.max(14, north.y - 6));
  ctx.fillStyle = '#93a4b5';
  ctx.fillText('HIGH STRESS · CONTEXT × DEPTH', south.x, Math.min(height - 8, south.y + 12));

  // Glowing Reliable Interior Core at (0, 0, 0)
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

function drawThresholdPlane(ctx, width, height) {
  if (!state.showThresholdPlane) return;
  const r = state.threshold;
  // Full 3D threshold sphere represented by 3 orthogonal (XY, XZ, YZ) dotted circle outlines
  drawRing3D(ctx, r, 'xy', width, height, 'rgba(232, 121, 249, 0.92)', 1.9, [3, 4]);
  drawRing3D(ctx, r, 'xz', width, height, 'rgba(232, 121, 249, 0.78)', 1.65, [3, 4]);
  drawRing3D(ctx, r, 'yz', width, height, 'rgba(232, 121, 249, 0.78)', 1.65, [3, 4]);

  // Solid estimated radius line from center (0,0,0) to the threshold sphere
  const origin = project3D(0, 0, 0, width, height);
  const edgePt = project3D(r * 0.707, -r * 0.707, 0, width, height);
  drawLine3D(ctx, origin, edgePt, '#f0abfc', 2.4);
  ctx.save();
  // Endpoint dot on threshold sphere
  ctx.beginPath();
  ctx.arc(edgePt.x, edgePt.y, 4, 0, Math.PI * 2);
  ctx.fillStyle = '#f0abfc';
  ctx.fill();
  ctx.strokeStyle = '#0b0f14';
  ctx.lineWidth = 1.2;
  ctx.stroke();

  // Midpoint radius label with explicit units
  const midX = (origin.x + edgePt.x) * 0.5;
  const midY = (origin.y + edgePt.y) * 0.5;
  const rText = state.mapScale
    ? `R ≈ ${state.mapScale.radiusCU.toFixed(2)} CU (thr ${Math.round(r * 100)}%)`
    : `R = ${Math.round(r * 100)}%`;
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

/* --------------------------------------------------------------------------
 * Deformable 3D Topic-Competency Boundary Shell
 * ----------------------------------------------------------------------- */

function drawCompetencyShell(ctx, width, height) {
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

      // Approximate outward normal for soft 3D shading
      const nx = (p00.dir[0] + p10.dir[0] + p11.dir[0] + p01.dir[0]) * 0.25;
      const ny = (p00.dir[1] + p10.dir[1] + p11.dir[1] + p01.dir[1]) * 0.25;
      const nz = (p00.dir[2] + p10.dir[2] + p11.dir[2] + p01.dir[2]) * 0.25;
      const shade = 0.72 + 0.28 * clamp(nx * light[0] + ny * light[1] + nz * light[2], -0.4, 1);

      quads.push({
        pts: [s00, s10, s11, s01],
        raw: [p00, p10, p11, p01],
        depth: avgDepth,
        avgR,
        unknown,
        support,
        shade,
      });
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
      // Unmistakable torn-out hole: dark void fill + high-contrast amber/red X-hatch + dashed rim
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

    // Front-facing facets slightly more opaque than back-shell facets for translucent 3D depth
    const frontFactor = q.depth > 0 ? 1.0 : 0.45;
    const baseAlpha = q.support === 'observed' ? 0.34 : q.support === 'extrapolated' ? 0.24 : 0.28;
    ctx.fillStyle = rgba(lit, baseAlpha * frontFactor);
    ctx.fill();
    ctx.strokeStyle = rgba(lit, (q.depth > 0 ? 0.42 : 0.16));
    ctx.lineWidth = 0.65;
    ctx.stroke();

    // Marching-squares threshold contour on the 3D shell where R(θ, φ) == threshold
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
        const cx = a.x + (b.x - a.x) * t;
        const cy = a.y + (b.y - a.y) * t;
        const cz = a.z + (b.z - a.z) * t;
        crossings.push(project3D(cx, cy, cz, width, height));
      }
    }
    if (crossings.length >= 2) {
      drawLine3D(ctx, crossings[0], crossings[1], '#fb7185', q.depth > 0 ? 2.2 : 1.1);
    }
  }
}

/* --------------------------------------------------------------------------
 * Discrete Benchmark Pins on the 3D Competency Manifold
 * ----------------------------------------------------------------------- */

function drawBenchmarkPins(ctx, width, height) {
  state.screenPins = [];
  const center = project3D(0, 0, 0, width, height);

  const items = state.regionNodes.map((node) => {
    const p = project3D(
      node.dir[0] * node.radius,
      node.dir[1] * node.radius,
      node.dir[2] * node.radius,
      width,
      height
    );
    return { node, p };
  });

  items.sort((a, b) => a.p.depth - b.p.depth);

  for (const { node, p } of items) {
    const r = node.region;
    const rgb = SUPPORT_RGB[r.support] || SUPPORT_RGB.unknown;
    const isHover = r.id === state.hoveredRegionId;
    const isSel = r.id === state.selectedRegionId;
    const below = !node.isUnknown && node.radius < state.threshold;
    const pinRgb = below ? mixRgb(rgb, HALLUCINATION_RGB, 0.55) : rgb;

    // Radial ray from reliable interior core to benchmark limit
    drawLine3D(
      ctx,
      center,
      p,
      rgba(pinRgb, isHover || isSel ? 0.72 : 0.16),
      isHover || isSel ? 1.5 : 0.8,
      node.isUnknown ? [2, 3] : []
    );

    // Radial uncertainty interval [low, high] along the competency vector
    if (state.showUncertainty && !node.isUnknown) {
      const pLow = project3D(
        node.dir[0] * node.low,
        node.dir[1] * node.low,
        node.dir[2] * node.low,
        width,
        height
      );
      const pHigh = project3D(
        node.dir[0] * node.high,
        node.dir[1] * node.high,
        node.dir[2] * node.high,
        width,
        height
      );
      drawLine3D(ctx, pLow, pHigh, rgba(pinRgb, 0.88), isHover || isSel ? 2.5 : 1.6);
    }

    const isHole = node.isUnknown || below;
    const radius = isHover || isSel ? 7 : isHole ? 6 : r.support === 'observed' ? 5 : 4;
    ctx.save();
    if (isHole) {
      // Concentric target ring highlighting coverage/competence hole
      ctx.beginPath();
      ctx.arc(p.x, p.y, radius + 5.5, 0, Math.PI * 2);
      ctx.strokeStyle = node.isUnknown ? 'rgba(251, 191, 36, 0.85)' : 'rgba(248, 113, 113, 0.85)';
      ctx.lineWidth = 1.6;
      ctx.setLineDash([3, 2]);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.beginPath();
    ctx.arc(p.x, p.y, radius, 0, Math.PI * 2);
    ctx.fillStyle = node.isUnknown ? '#1a1208' : rgba(pinRgb, 0.96);
    ctx.fill();
    ctx.lineWidth = isHover || isSel ? 2.2 : isHole ? 1.8 : 1.3;
    ctx.strokeStyle = isHover || isSel ? '#ffffff' : node.isUnknown ? '#fbbf24' : below ? '#fb7185' : '#0b0f14';
    ctx.stroke();

    if (isHole) {
      const tag = node.isUnknown ? '⚠ HOLE · TEST' : '⚠ GAP';
      ctx.font = '700 9px ui-monospace, SFMono-Regular, Menlo, monospace';
      const tw = ctx.measureText(tag).width + 8;
      const bx = p.x - tw / 2;
      const by = p.y - radius - 20;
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
    } else if (r.support === 'extrapolated') {
      ctx.font = '700 10px system-ui, sans-serif';
      ctx.fillStyle = '#fbbf24';
      ctx.textAlign = 'center';
      ctx.fillText('⚠', p.x, p.y - radius - 4);
    }
    ctx.restore();

    state.screenPins.push({ id: r.id, x: p.x, y: p.y, r: radius + 7, node });
  }
}

function renderHoleFlags() {
  const container = document.getElementById('field3d-holes');
  if (!container) return;
  container.replaceChildren();
  // Placeholder regions are the built-in demo grid, not this model: listing
  // their holes would report another model's gaps as this one's.
  if (state.regionNodes.length && state.regionNodes.every((n) => n.region && n.region.placeholder)) {
    const note = document.createElement('span');
    note.className = 'holes-strip-title';
    note.textContent =
      'Not probed: no reliability data for this model yet, so no holes can be located. Run the probes to measure every cell.';
    container.append(note);
    return;
  }
  const holes = state.regionNodes.filter(
    (n) => n.isUnknown || n.radius < state.threshold
  );
  const title = document.createElement('span');
  title.className = 'holes-strip-title';
  title.textContent = holes.length
    ? '⚠ ' + holes.length + ' HOLE(S) FLAGGED FOR DEEPER TESTING:'
    : '✓ No reliability holes below ' + Math.round(state.threshold * 100) + '% limit.';
  container.append(title);

  for (const node of holes) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'chip hole-chip ' + (node.isUnknown ? 'hole-chip-void' : 'hole-chip-gap');
    const pct = node.radius * 100;
    const thrPct = Math.round(state.threshold * 100);
    const pctLabel =
      !node.isUnknown && Math.round(pct) >= thrPct ? pct.toFixed(1) + '%' : Math.round(pct) + '%';
    const reason = node.isUnknown
      ? 'NO DATA · DEEP TEST'
      : pctLabel + ' < ' + thrPct + '% · TEST';
    btn.textContent = node.region.id + ' · ' + node.topic + ' (' + reason + ')';
    btn.addEventListener('click', () => {
      state.selectedRegionId = node.region.id;
      updateHud(node);
      drawField3D();
    });
    container.append(btn);
  }
}

function drawLegendOverlay(ctx, width, height) {
  ctx.save();
  ctx.font = '600 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillStyle = '#93a4b5';
  ctx.textAlign = 'left';
  ctx.fillText('CORE = HIGHEST RELIABILITY · OUTER SHELL = PROVEN / ESTIMATED LIMIT', 14, 18);

  if (state.mapScale) {
    const ms = state.mapScale;
    const line1 = `EST. RADIUS R ≈ ${ms.radiusCU.toFixed(2)} CU · DIAMETER D ≈ ${ms.diameterCU.toFixed(2)} CU`;
    const line2 = `Units: CU = Capacity Units (1 CU ≈ 1B dense 4-bit ref) · ${ms.paramsB.toFixed(1)}B · ${ms.bpw.toFixed(1)} bpw`;
    ctx.textAlign = 'right';
    ctx.font = '700 10px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillStyle = '#5eead4';
    ctx.fillText(line1, width - 14, 18);
    ctx.font = '500 9px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillStyle = '#8093a8';
    ctx.fillText(line2, width - 14, 31);
    ctx.textAlign = 'left';
    ctx.font = '600 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
  }

  const items = [
    ['Observed', rgba(SUPPORT_RGB.observed, 0.95)],
    ['Interpolated', rgba(SUPPORT_RGB.interpolated, 0.95)],
    ['Extrapolated ⚠', rgba(SUPPORT_RGB.extrapolated, 0.95)],
    ['Unknown void', rgba(SUPPORT_RGB.unknown, 0.85)],
    ['< Limit (pinch)', '#fb7185'],
  ];
  let x = 14;
  const y = height - 14;
  for (const [label, color] of items) {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x + 4, y - 3, 3.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#c2cfdc';
    ctx.fillText(label, x + 12, y);
    x += ctx.measureText(label).width + 26;
  }
  ctx.restore();
}

function updateHud(node) {
  const hud = document.getElementById('field3d-hud');
  if (!hud) return;
  if (!node) {
    hud.textContent =
      'Interior core = highest reliability · Outer boundary = limit of topic competency · Drag to orbit · Hover/click any radial pin for provenance';
    return;
  }
  const region = node.region;
  const hasPerf = !node.isUnknown;
  const reach = hasPerf ? Math.round(node.radius * 100) + '%' : 'ABSTAIN';
  const risk = hasPerf ? Math.round((1 - node.radius) * 100) + '%' : 'unknown';
  const band = hasPerf
    ? '[' + Math.round(node.low * 100) + '%, ' + Math.round(node.high * 100) + '%]'
    : '[no data]';
  const status = !hasPerf
    ? '⚠ UNKNOWN VOID — abstention zone'
    : node.radius < state.threshold
      ? '⚠ INWARD PINCH — below reliability limit'
      : '✓ WITHIN RELIABLE ENVELOPE';
  hud.textContent =
    `${region.id} · ${node.topic} (${region.support}) · ctx ${region.context_length} · d${region.difficulty} · ` +
    `limit reach ${reach} ${band} · hallucination risk ${risk} · ${status}`;
}

export function drawField3D() {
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

  drawCoreAndCompass(ctx, width, height);
  drawCompetencyShell(ctx, width, height);
  drawThresholdPlane(ctx, width, height);
  drawBenchmarkPins(ctx, width, height);
  drawLegendOverlay(ctx, width, height);
  ctx.restore();
  renderHoleFlags();
}

/* --------------------------------------------------------------------------
 * Controls & pointer wiring
 * ----------------------------------------------------------------------- */

function hitTestPin(x, y) {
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
      drawField3D();
      return;
    }

    const hit = hitTestPin(lx, ly);
    const nextId = hit ? hit.id : null;
    if (nextId !== state.hoveredRegionId) {
      state.hoveredRegionId = nextId;
      canvas.style.cursor = hit ? 'pointer' : 'grab';
      updateHud(hit ? hit.node : null);
      drawField3D();
    }
  });

  canvas.addEventListener('pointerup', (e) => {
    const wasDrag = state.dragMoved;
    state.dragging = false;
    if (!wasDrag) {
      const rect = canvas.getBoundingClientRect();
      const hit = hitTestPin(e.clientX - rect.left, e.clientY - rect.top);
      if (hit) {
        state.selectedRegionId = hit.id;
        updateHud(hit.node);
        drawField3D();
        openInspector('region', hit.id);
      }
    }
  });

  canvas.addEventListener('pointerleave', () => {
    state.dragging = false;
    if (state.hoveredRegionId) {
      state.hoveredRegionId = null;
      updateHud(null);
      drawField3D();
    }
  });

  function setZoom(nextZoom) {
    state.camera.zoom = clamp(nextZoom, 0.55, 2.8);
    const zLabel = document.getElementById('field3d-zoom-label');
    if (zLabel) zLabel.textContent = Math.round(state.camera.zoom * 100) + '%';
    drawField3D();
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
      drawField3D();
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      state.camera.yaw += 0.12;
      drawField3D();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      state.camera.pitch = clamp(state.camera.pitch + 0.1, -1.4, 1.45);
      drawField3D();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      state.camera.pitch = clamp(state.camera.pitch - 0.1, -1.4, 1.45);
      drawField3D();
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

  const slider = document.getElementById('field3d-threshold');
  const label = document.getElementById('field3d-threshold-value');
  if (slider) {
    slider.addEventListener('input', () => {
      state.threshold = Number(slider.value) / 100;
      if (label) label.textContent = slider.value + '%';
      drawField3D();
    });
  }

  for (const btn of document.querySelectorAll('[data-field3d-preset]')) {
    btn.addEventListener('click', () => {
      const preset = PRESETS[btn.dataset.field3dPreset] || DEFAULT_CAMERA;
      state.camera = { ...preset };
      setZoom(state.camera.zoom);
    });
  }

  for (const btn of document.querySelectorAll('[data-field3d-zoom]')) {
    btn.addEventListener('click', () => {
      const action = btn.dataset.field3dZoom;
      if (action === 'in') setZoom(state.camera.zoom * 1.2);
      else if (action === 'out') setZoom(state.camera.zoom / 1.2);
      else setZoom(1.0);
    });
  }

  const uncToggle = document.getElementById('field3d-uncertainty');
  if (uncToggle) {
    uncToggle.addEventListener('change', () => {
      state.showUncertainty = uncToggle.checked;
      drawField3D();
    });
  }

  window.addEventListener('resize', () => {
    if (state.sheet) drawField3D();
  });
}

export function setField3DPreset(presetName) {
  const preset = PRESETS[presetName];
  if (!preset) return;
  state.camera = { ...preset };
  drawField3D();
}

export function highlightField3DRegion(regionId) {
  state.selectedRegionId = regionId || null;
  const node =
    regionId
      ? state.regionNodes.find((n) => n.region.id === regionId) || null
      : null;
  updateHud(node);
  drawField3D();
}

export function renderField3D(sheet) {
  state.sheet = sheet;
  state.mapScale = estimateMapScale(sheet);
  const canvas = document.getElementById('envelope-3d-canvas');
  if (!canvas) return;
  state.canvas = canvas;
  state.ctx = canvas.getContext('2d');
  const layout = buildTopicLayout(sheet);
  state.topicAxes = layout.topicAxes;
  state.regionNodes = layout.regionNodes;
  state.mesh = buildContinuousMesh(state.regionNodes);
  wireControls();
  updateHud(null);
  drawField3D();
}
