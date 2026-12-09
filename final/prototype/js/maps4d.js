/**
 * Model Sheet — 4-Map Bipolar 3D Atlas
 *   (Competency | Knowledge Domain) × (Symbolic | Action)
 *
 * Each map is spanned by 3 orthogonal bipolar axes (6 opposing poles,
 * 8 geometric octants) with unified radius `r` = consistent adaptability
 * (lower-bound reliability across paraphrases & requests in that region).
 *
 * - Symbolic mode: plots current adaptability surface `r(u)`, support status,
 *   uncertainty whiskers, `n = 0` voids, and `unexplained_share`.
 * - Action mode:   plots achievable shift `Δr(u)` toward gate `P*`, operator
 *   regime (`zero_data_single`, `zero_data_circuit`, `targeted_data_gate`,
 *   `broad_sft`, `abstain`), and shared-pole coupling arcs (collateral drift risk).
 *
 * Pure HTML5 Canvas + DOM, zero external dependencies, HiDPI-aware.
 */

const U_SEG = 32;
const V_SEG = 14;
const HALLUCINATION_RGB = [248, 113, 113];

const SUPPORT_RGB = {
  observed: [45, 212, 191],
  interpolated: [96, 165, 250],
  extrapolated: [251, 191, 36],
  unknown: [148, 163, 184],
};

const REGIME_RGB = {
  already_passing: [45, 212, 191],
  zero_data_single: [52, 211, 153],
  zero_data_circuit: [56, 189, 248],
  targeted_data_gate: [167, 139, 250],
  broad_sft: [251, 191, 36],
  abstain: [148, 163, 184],
};

const REGIME_LABELS = {
  already_passing: 'Passing Gate',
  zero_data_single: 'Zero-Data Single',
  zero_data_circuit: 'Zero-Data Circuit',
  targeted_data_gate: 'Targeted Data Gate',
  broad_sft: 'Broad SFT',
  abstain: 'Abstain',
};

const DEFAULT_CAMERA = { yaw: 0.62, pitch: 0.44, zoom: 1.0 };
const PRESETS = {
  iso: { yaw: 0.62, pitch: 0.44, zoom: 1.0 },
  xy: { yaw: 0.0, pitch: 1.48, zoom: 1.0 },
  xz: { yaw: 0.0, pitch: 0.04, zoom: 1.02 },
  yz: { yaw: 1.57, pitch: 0.04, zoom: 1.02 },
};

const state = {
  sheet: null,
  data: null,
  mapScale: null,
  subject: 'competency', // 'competency' | 'knowledge'
  mode: 'symbolic',      // 'symbolic' | 'action'
  threshold: 0.70,
  showUncertainty: true,
  canvas: null,
  ctx: null,
  camera: { ...DEFAULT_CAMERA },
  hoveredId: null,
  selectedId: null,
  screenPins: [],
  dragging: false,
  dragMoved: false,
  lastPointer: { x: 0, y: 0 },
  wired: false,
};

function rgba(rgb, alpha) {
  return `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${alpha.toFixed(3)})`;
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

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

/** Map absolute CU radius onto fixed world-space coordinates (universal across models). */
function cuToWorld(cu) {
  // Smooth log-linear world scale: 1 CU -> 0.32, 2 CU -> 0.52, 4 CU -> 0.75, 8 CU -> 1.00
  return Math.log1p(Math.max(0, cu) * 1.15) / Math.log1p(8.0 * 1.15);
}

function modelRadiusCU() {
  return (state.mapScale && state.mapScale.radiusCU) || 1.0;
}

/** Auto-fit starting zoom so even tiny models open at a comfortable size while keeping absolute CU rings. */
function fitZoomForModel() {
  const wR = cuToWorld(modelRadiusCU());
  return clamp(0.72 / Math.max(0.04, wR), 0.75, 14.0);
}

function project3D(x, y, z, w, h) {
  const { yaw, pitch, zoom } = state.camera;
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);

  // Rotate around Z (yaw), then tilt (pitch) so Z points up visually
  const rx = x * cy - y * sy;
  const ry = x * sy + y * cy;
  const rz = z;

  const ty = ry * cp - rz * sp;
  const tz = ry * sp + rz * cp;

  const persp = 3.8 / (3.8 - ty * 0.72);
  // Fixed universal world scale (no per-model rescaling): DeepSeek is genuinely larger than Qwen
  const scale = Math.min(w, h) * 0.34 * zoom;
  return {
    sx: w * 0.5 + rx * scale * persp,
    sy: h * 0.52 - tz * scale * persp,
    depth: ty,
    persp,
  };
}

function activeMapPair() {
  if (!state.data) return null;
  return state.subject === 'knowledge' ? state.data.knowledge : state.data.competency;
}

function activeNodes() {
  const pair = activeMapPair();
  if (!pair) return [];
  return state.mode === 'action' ? pair.action.nodes : pair.symbolic.nodes;
}

function activeCouplings() {
  const pair = activeMapPair();
  if (!pair || state.mode !== 'action') return [];
  return pair.action.couplings || [];
}

function drawAxes(ctx, w, h, axes) {
  const axisVectors = [
    { dir: [1, 0, 0], color: 'rgba(248, 113, 113, 0.75)' },
    { dir: [0, 1, 0], color: 'rgba(56, 189, 248, 0.75)' },
    { dir: [0, 0, 1], color: 'rgba(167, 139, 250, 0.75)' },
  ];
  // Scale axis extent to match the active model's CU envelope so labels sit cleanly outside the shell
  const span = Math.max(cuToWorld(modelRadiusCU()) * 1.28, 0.22);

  for (let i = 0; i < Math.min(3, axes.length); i++) {
    const ax = axes[i];
    const [dx, dy, dz] = axisVectors[i].dir;
    const pNeg = project3D(-dx * span, -dy * span, -dz * span, w, h);
    const pPos = project3D(dx * span, dy * span, dz * span, w, h);

    ctx.save();
    ctx.strokeStyle = axisVectors[i].color;
    ctx.lineWidth = 1.4;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(pNeg.sx, pNeg.sy);
    ctx.lineTo(pPos.sx, pPos.sy);
    ctx.stroke();
    ctx.setLineDash([]);

    // Pole labels at + and - ends
    ctx.font = '600 11px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    const lblSpan = span * 1.14;
    const lblPos = project3D(dx * lblSpan, dy * lblSpan, dz * lblSpan, w, h);
    const lblNeg = project3D(-dx * lblSpan, -dy * lblSpan, -dz * lblSpan, w, h);

    ctx.fillStyle = '#e2e8f0';
    ctx.fillText(`+ ${ax.pos.label}`, lblPos.sx, lblPos.sy);
    ctx.fillStyle = '#94a3b8';
    ctx.fillText(`− ${ax.neg.label}`, lblNeg.sx, lblNeg.sy);
    ctx.restore();
  }
}

function drawThresholdSphere(ctx, w, h, _unused) {
  const steps = 48;
  // Fixed universal absolute-CU reference rings (auto-includes sub-CU rings for tiny models)
  const cuRings = [
    { cu: 0.25, color: 'rgba(148, 163, 184, 0.24)', label: '0.25 CU' },
    { cu: 0.5, color: 'rgba(148, 163, 184, 0.26)', label: '0.5 CU' },
    { cu: 1, color: 'rgba(148, 163, 184, 0.28)', label: '1 CU' },
    { cu: 2, color: 'rgba(148, 163, 184, 0.24)', label: '2 CU' },
    { cu: 4, color: 'rgba(148, 163, 184, 0.20)', label: '4 CU' },
    { cu: 8, color: 'rgba(251, 191, 36, 0.26)', label: '8 CU' },
  ];
  const activeCU = modelRadiusCU();
  ctx.save();
  ctx.lineWidth = 1.0;
  ctx.setLineDash([3, 4]);
  for (const ring of cuRings) {
    // Only draw sub-CU rings if the model is small enough to care, avoiding center clutter on 700B models
    if (ring.cu < 1 && activeCU > 2.0) continue;
    const rw = cuToWorld(ring.cu);
    ctx.strokeStyle = ring.color;
    ctx.beginPath();
    for (let i = 0; i <= steps; i++) {
      const t = (i / steps) * Math.PI * 2;
      const p = project3D(Math.cos(t) * rw, Math.sin(t) * rw, 0, w, h);
      if (i === 0) ctx.moveTo(p.sx, p.sy);
      else ctx.lineTo(p.sx, p.sy);
    }
    ctx.stroke();
    const lp = project3D(rw, 0, 0, w, h);
    ctx.font = '500 9px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillStyle = 'rgba(148, 163, 184, 0.75)';
    ctx.fillText(ring.label, lp.sx + 3, lp.sy - 3);
  }
  ctx.restore();
}

function drawOctantMesh(ctx, w, h, nodes, useProjected) {
  // Connect adjacent octants (Hamming distance 1) to form the 3D adaptability shell
  ctx.save();
  for (let i = 0; i < nodes.length; i++) {
    const a = nodes[i];
    const ra = useProjected ? (a.r_projected ?? a.r) : a.r;
    const pa = project3D(a.unit[0] * ra, a.unit[1] * ra, a.unit[2] * ra, w, h);
    for (let j = i + 1; j < nodes.length; j++) {
      const b = nodes[j];
      const diff =
        (a.coords[0] !== b.coords[0] ? 1 : 0) +
        (a.coords[1] !== b.coords[1] ? 1 : 0) +
        (a.coords[2] !== b.coords[2] ? 1 : 0);
      if (diff !== 1) continue;
      const rb = useProjected ? (b.r_projected ?? b.r) : b.r;
      const pb = project3D(b.unit[0] * rb, b.unit[1] * rb, b.unit[2] * rb, w, h);
      ctx.strokeStyle = useProjected
        ? 'rgba(167, 139, 250, 0.35)'
        : 'rgba(45, 212, 191, 0.42)';
      ctx.lineWidth = useProjected ? 1.0 : 1.5;
      ctx.setLineDash(useProjected ? [3, 3] : []);
      ctx.beginPath();
      ctx.moveTo(pa.sx, pa.sy);
      ctx.lineTo(pb.sx, pb.sy);
      ctx.stroke();
    }
  }
  ctx.restore();
}

function drawCouplingArcs(ctx, w, h, nodes, couplings) {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const baseCU = modelRadiusCU();
  ctx.save();
  for (const arc of couplings) {
    const a = byId.get(arc.from);
    const b = byId.get(arc.to);
    if (!a || !b) continue;
    const ra = cuToWorld(a.r * baseCU);
    const rb = cuToWorld(b.r * baseCU);
    const pa = project3D(a.unit[0] * ra, a.unit[1] * ra, a.unit[2] * ra, w, h);
    const pb = project3D(b.unit[0] * rb, b.unit[1] * rb, b.unit[2] * rb, w, h);
    const mx = (pa.sx + pb.sx) * 0.5;
    const my = (pa.sy + pb.sy) * 0.5 - 16 * arc.strength;
    ctx.strokeStyle =
      arc.risk === 'high'
        ? `rgba(248, 113, 113, ${(0.35 + 0.45 * arc.strength).toFixed(2)})`
        : `rgba(251, 191, 36, ${(0.25 + 0.35 * arc.strength).toFixed(2)})`;
    ctx.lineWidth = arc.risk === 'high' ? 1.8 : 1.1;
    ctx.setLineDash([5, 3]);
    ctx.beginPath();
    ctx.moveTo(pa.sx, pa.sy);
    ctx.quadraticCurveTo(mx, my, pb.sx, pb.sy);
    ctx.stroke();
  }
  ctx.restore();
}

function mixRgb(a, b, t) {
  const k = clamp(t, 0, 1);
  return [
    Math.round(a[0] + (b[0] - a[0]) * k),
    Math.round(a[1] + (b[1] - a[1]) * k),
    Math.round(a[2] + (b[2] - a[2]) * k),
  ];
}

function drawLine3D(ctx, a, b, stroke, width = 1, dash = []) {
  ctx.save();
  ctx.strokeStyle = stroke;
  ctx.lineWidth = width;
  ctx.setLineDash(dash);
  ctx.beginPath();
  ctx.moveTo(a.sx, a.sy);
  ctx.lineTo(b.sx, b.sy);
  ctx.stroke();
  ctx.restore();
}

function unitSphere(theta, phi) {
  const cp = Math.cos(phi);
  return [cp * Math.cos(theta), cp * Math.sin(theta), Math.sin(phi)];
}

/** Smoothly interpolate absolute CU radius, consistency, and unknown status over the unit sphere. */
function buildSurfaceMesh(nodes, useProjected) {
  const baseCU = modelRadiusCU();
  const grid = [];
  for (let i = 0; i <= U_SEG; i++) {
    const theta = (i / U_SEG) * Math.PI * 2;
    const row = [];
    for (let j = 0; j <= V_SEG; j++) {
      const phi = -Math.PI * 0.46 + (j / V_SEG) * Math.PI * 0.92;
      const dir = unitSphere(theta, phi);

      let wSum = 0;
      let rSum = 0;
      let bestW = -1;
      let nearest = nodes[0];

      for (const n of nodes) {
        const dot = dir[0] * n.unit[0] + dir[1] * n.unit[1] + dir[2] * n.unit[2];
        const w = Math.exp(3.4 * (dot - 1));
        const rv = useProjected ? (n.r_projected ?? n.r) : n.r;
        wSum += w;
        rSum += w * rv;
        if (w > bestW) {
          bestW = w;
          nearest = n;
        }
      }
      const consistency = clamp(wSum > 0 ? rSum / wSum : 0.5, 0.05, 1.0);
      const worldR = cuToWorld(consistency * baseCU);
      row.push({
        x: dir[0] * worldR,
        y: dir[1] * worldR,
        z: dir[2] * worldR,
        dir,
        radius: consistency,
        worldR,
        support: nearest ? nearest.support : 'unknown',
        regime: nearest ? nearest.regime : 'abstain',
        unknown: nearest ? (nearest.abstain || nearest.support === 'unknown') : true,
      });
    }
    grid.push(row);
  }
  return grid;
}

function drawReliableCoreAndRadius(ctx, w, h, thr) {
  const origin = project3D(0, 0, 0, w, h);
  const baseCU = modelRadiusCU();
  const edgeWorld = cuToWorld(thr * baseCU);

  // Glowing reliable interior core at origin (matching field3d / domains3d)
  ctx.save();
  const coreRadius = Math.max(10, Math.min(w, h) * 0.036 * Math.min(state.camera.zoom, 2.0));
  const grad = ctx.createRadialGradient(origin.sx, origin.sy, 1, origin.sx, origin.sy, coreRadius * 1.9);
  grad.addColorStop(0, 'rgba(94, 234, 212, 0.85)');
  grad.addColorStop(0.45, 'rgba(45, 212, 191, 0.34)');
  grad.addColorStop(1, 'rgba(45, 212, 191, 0)');
  ctx.beginPath();
  ctx.arc(origin.sx, origin.sy, coreRadius * 1.9, 0, Math.PI * 2);
  ctx.fillStyle = grad;
  ctx.fill();

  ctx.beginPath();
  ctx.arc(origin.sx, origin.sy, 4.0, 0, Math.PI * 2);
  ctx.fillStyle = '#5eead4';
  ctx.fill();
  ctx.restore();

  // Solid magenta radius line from center to model's absolute CU reach at consistency floor
  const edgePt = project3D(edgeWorld * 0.707, -edgeWorld * 0.707, 0, w, h);
  drawLine3D(ctx, origin, edgePt, '#f0abfc', 2.2);
  ctx.save();
  ctx.beginPath();
  ctx.arc(edgePt.sx, edgePt.sy, 3.8, 0, Math.PI * 2);
  ctx.fillStyle = '#f0abfc';
  ctx.fill();
  ctx.strokeStyle = '#0b0f14';
  ctx.lineWidth = 1.2;
  ctx.stroke();

  const midX = (origin.sx + edgePt.sx) * 0.5;
  const midY = (origin.sy + edgePt.sy) * 0.5;
  const rText = `R ≈ ${(thr * baseCU).toFixed(2)} CU`;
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
  ctx.textBaseline = 'middle';
  ctx.fillText(rText, midX, midY - 11);
  ctx.restore();
}

function drawManifoldShell(ctx, w, h, nodes, thr, useProjected) {
  const grid = buildSurfaceMesh(nodes, useProjected);
  const light = [-0.45, -0.55, 0.7];
  const quads = [];

  for (let i = 0; i < U_SEG; i++) {
    for (let j = 0; j < V_SEG; j++) {
      const p00 = grid[i][j];
      const p10 = grid[i + 1][j];
      const p11 = grid[i + 1][j + 1];
      const p01 = grid[i][j + 1];
      const s00 = project3D(p00.x, p00.y, p00.z, w, h);
      const s10 = project3D(p10.x, p10.y, p10.z, w, h);
      const s11 = project3D(p11.x, p11.y, p11.z, w, h);
      const s01 = project3D(p01.x, p01.y, p01.z, w, h);
      const avgDepth = (s00.depth + s10.depth + s11.depth + s01.depth) * 0.25;
      const avgR = (p00.radius + p10.radius + p11.radius + p01.radius) * 0.25;
      const unknown = p00.unknown || p10.unknown || p11.unknown || p01.unknown;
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
        support: p00.support,
        regime: p00.regime,
        shade,
      });
    }
  }
  quads.sort((a, b) => a.depth - b.depth);

  for (const q of quads) {
    ctx.beginPath();
    ctx.moveTo(q.pts[0].sx, q.pts[0].sy);
    ctx.lineTo(q.pts[1].sx, q.pts[1].sy);
    ctx.lineTo(q.pts[2].sx, q.pts[2].sy);
    ctx.lineTo(q.pts[3].sx, q.pts[3].sy);
    ctx.closePath();

    if (useProjected) {
      // Action projected outer halo (subtle violet wireframe shell)
      if (q.unknown) continue;
      ctx.fillStyle = 'rgba(167, 139, 250, 0.08)';
      ctx.fill();
      ctx.strokeStyle = `rgba(167, 139, 250, ${q.depth > 0 ? 0.28 : 0.10})`;
      ctx.lineWidth = 0.6;
      ctx.stroke();
      continue;
    }

    if (q.unknown) {
      // Torn-out coverage hole: dark void fill + amber/red X-hatch + dashed rim
      ctx.fillStyle = 'rgba(11, 15, 20, 0.62)';
      ctx.fill();
      ctx.save();
      ctx.strokeStyle = 'rgba(251, 191, 36, 0.72)';
      ctx.lineWidth = 1.15;
      ctx.setLineDash([4, 3]);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.strokeStyle = 'rgba(248, 113, 113, 0.45)';
      ctx.lineWidth = 0.85;
      ctx.beginPath();
      ctx.moveTo(q.pts[0].sx, q.pts[0].sy);
      ctx.lineTo(q.pts[2].sx, q.pts[2].sy);
      ctx.moveTo(q.pts[1].sx, q.pts[1].sy);
      ctx.lineTo(q.pts[3].sx, q.pts[3].sy);
      ctx.stroke();
      ctx.restore();
      continue;
    }

    const baseRgb =
      state.mode === 'action'
        ? REGIME_RGB[q.regime] || REGIME_RGB.abstain
        : SUPPORT_RGB[q.support] || SUPPORT_RGB.interpolated;
    const below = q.avgR < thr;
    const riskBlend =
      state.mode === 'symbolic' && below
        ? clamp((thr - q.avgR) / Math.max(0.18, thr), 0.28, 0.85)
        : 0;
    const tinted = mixRgb(baseRgb, HALLUCINATION_RGB, riskBlend);
    const lit = [
      clamp(Math.round(tinted[0] * q.shade), 0, 255),
      clamp(Math.round(tinted[1] * q.shade), 0, 255),
      clamp(Math.round(tinted[2] * q.shade), 0, 255),
    ];

    const frontFactor = q.depth > 0 ? 1.0 : 0.45;
    const baseAlpha = q.support === 'observed' ? 0.32 : 0.24;
    ctx.fillStyle = rgba(lit, baseAlpha * frontFactor);
    ctx.fill();
    ctx.strokeStyle = rgba(lit, q.depth > 0 ? 0.38 : 0.14);
    ctx.lineWidth = 0.6;
    ctx.stroke();

    // Marching-squares threshold contour on the 3D shell where r == P*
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
        crossings.push(project3D(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, a.z + (b.z - a.z) * t, w, h));
      }
    }
    if (crossings.length >= 2) {
      drawLine3D(ctx, crossings[0], crossings[1], '#fb7185', q.depth > 0 ? 2.1 : 1.0);
    }
  }
}

function drawLegend(ctx, w, h) {
  const items =
    state.mode === 'action'
      ? [
          { color: '#34d399', label: 'Zero-Data Single' },
          { color: '#38bdf8', label: 'Zero-Data Circuit' },
          { color: '#a78bfa', label: 'Targeted Data Gate' },
          { color: '#fbbf24', label: 'Broad SFT' },
          { color: '#f87171', label: 'Shared-Pole Coupling' },
        ]
      : [
          { color: '#2dd4bf', label: 'Observed' },
          { color: '#60a5fa', label: 'Interpolated' },
          { color: '#f87171', label: 'Below Gate P*' },
          { color: '#fbbf24', label: 'Void / n = 0' },
          { color: '#fb7185', label: 'P* Contour' },
        ];

  ctx.save();
  const boxW = 148;
  const boxH = 14 + items.length * 16;
  const bx = w - boxW - 12;
  const by = 12;
  ctx.fillStyle = 'rgba(11, 15, 20, 0.82)';
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.25)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(bx, by, boxW, boxH, 6);
  else ctx.rect(bx, by, boxW, boxH);
  ctx.fill();
  ctx.stroke();

  ctx.font = '500 10px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  items.forEach((it, idx) => {
    const iy = by + 13 + idx * 16;
    ctx.fillStyle = it.color;
    ctx.beginPath();
    ctx.arc(bx + 12, iy, 4, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#cbd5e1';
    ctx.fillText(it.label, bx + 22, iy);
  });
  ctx.restore();
}

export function drawMaps4D() {
  const canvas = state.canvas;
  const ctx = state.ctx;
  const pair = activeMapPair();
  if (!canvas || !ctx || !pair) return;

  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const rect = canvas.getBoundingClientRect();
  const w = Math.max(320, Math.round(rect.width || 720));
  const h = Math.max(320, Math.round(rect.height || 440));
  if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
    canvas.width = w * dpr;
    canvas.height = h * dpr;
  }

  const thr = pair.threshold || state.threshold;
  ctx.save();
  ctx.scale(dpr, dpr);
  ctx.fillStyle = '#0b0f14';
  ctx.fillRect(0, 0, w, h);

  // Deformable 3D manifold shell + marching-squares threshold contour
  const nodes = activeNodes();
  drawThresholdSphere(ctx, w, h, thr);
  drawManifoldShell(ctx, w, h, nodes, thr, false);
  if (state.mode === 'action') {
    drawManifoldShell(ctx, w, h, nodes, thr, true);
    drawCouplingArcs(ctx, w, h, nodes, activeCouplings());
  }
  drawReliableCoreAndRadius(ctx, w, h, thr);
  drawAxes(ctx, w, h, pair.axes || []);

  // Project and depth-sort octant pins in absolute CU world space
  const baseCU = modelRadiusCU();
  const origin = project3D(0, 0, 0, w, h);
  const projected = nodes
    .map((node) => {
      const rCU = (node.r || 0) * baseCU;
      const rw = cuToWorld(rCU);
      const p = project3D(node.unit[0] * rw, node.unit[1] * rw, node.unit[2] * rw, w, h);
      const rProjCU = (node.r_projected ?? node.r ?? 0) * baseCU;
      const rwProj = cuToWorld(rProjCU);
      const pProj = project3D(node.unit[0] * rwProj, node.unit[1] * rwProj, node.unit[2] * rwProj, w, h);
      return { node, p, pProj, rCU, rProjCU };
    })
    .sort((a, b) => a.p.depth - b.p.depth);

  state.screenPins = [];
  for (const { node, p, pProj, rCU, rProjCU } of projected) {
    const baseRgb =
      state.mode === 'action'
        ? REGIME_RGB[node.regime] || REGIME_RGB.abstain
        : SUPPORT_RGB[node.support] || SUPPORT_RGB.unknown;
    const isSel = node.id === state.selectedId || node.id === state.hoveredId;
    const isUnknown = node.abstain || node.support === 'unknown';
    const below = !isUnknown && node.r < thr;
    const rgb = state.mode === 'symbolic' && below ? mixRgb(baseRgb, HALLUCINATION_RGB, 0.55) : baseRgb;

    // Radial ray from reliable core to octant pin
    drawLine3D(
      ctx,
      origin,
      p,
      rgba(rgb, isSel ? 0.72 : 0.18),
      isSel ? 1.5 : 0.85,
      isUnknown ? [2, 3] : []
    );

    // Radial uncertainty whisker [r_low, r_high] in Symbolic mode
    if (state.showUncertainty && state.mode === 'symbolic' && !isUnknown) {
      const wLo = cuToWorld(clamp(node.r_low ?? (node.r - (node.uncertainty || 0)), 0.04, 1.0) * baseCU);
      const wHi = cuToWorld(clamp(node.r_high ?? (node.r + (node.uncertainty || 0)), 0.04, 1.0) * baseCU);
      const pLo = project3D(node.unit[0] * wLo, node.unit[1] * wLo, node.unit[2] * wLo, w, h);
      const pHi = project3D(node.unit[0] * wHi, node.unit[1] * wHi, node.unit[2] * wHi, w, h);
      drawLine3D(ctx, pLo, pHi, rgba(rgb, 0.88), isSel ? 2.4 : 1.5);
    }

    // In Action mode, draw outward push vector from r -> r + delta_r
    if (state.mode === 'action' && (node.delta_r || 0) > 0.005) {
      drawLine3D(ctx, p, pProj, rgba(rgb, 0.95), 2.4);
      ctx.save();
      ctx.fillStyle = rgba(rgb, 0.96);
      ctx.beginPath();
      ctx.arc(pProj.sx, pProj.sy, 4.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    const isHole = isUnknown || below;
    const rad = isSel ? 8 : isHole ? 6.5 : 5.5;
    ctx.save();
    if (isHole) {
      // Concentric dashed target ring highlighting coverage/adaptability hole
      ctx.beginPath();
      ctx.arc(p.sx, p.sy, rad + 5, 0, Math.PI * 2);
      ctx.strokeStyle = isUnknown ? 'rgba(251, 191, 36, 0.85)' : 'rgba(248, 113, 113, 0.85)';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([3, 2]);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.beginPath();
    ctx.arc(p.sx, p.sy, rad, 0, Math.PI * 2);
    ctx.fillStyle = isUnknown ? '#1a1208' : rgba(rgb, isSel ? 1.0 : 0.94);
    ctx.fill();
    ctx.lineWidth = isSel ? 2.2 : isHole ? 1.7 : 1.2;
    ctx.strokeStyle = isSel ? '#ffffff' : isUnknown ? '#fbbf24' : below ? '#fb7185' : '#0b0f14';
    ctx.stroke();

    // Compact label next to pin in absolute CU
    ctx.font = `${isSel ? '700' : '500'} 10.5px system-ui, -apple-system, sans-serif`;
    ctx.fillStyle = isSel ? '#f8fafc' : '#cbd5e1';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    const dCU = Math.max(0, rProjCU - rCU);
    const tag =
      state.mode === 'action'
        ? `${node.label} (+${dCU.toFixed(2)} CU)`
        : `${node.label} (${rCU.toFixed(2)} CU)`;
    ctx.fillText(tag, p.sx + rad + 7, p.sy);
    ctx.restore();

    state.screenPins.push({ id: node.id, sx: p.sx, sy: p.sy, rad: rad + 6 });
  }

  // Top-left title & bottom/top-right legend
  ctx.save();
  ctx.font = '700 11.5px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillStyle = '#e6edf3';
  const title =
    `${state.subject === 'knowledge' ? 'KNOWLEDGE DOMAIN' : 'COMPETENCY'} · ` +
    `${state.mode === 'action' ? 'ACTION MAP (Δr & Couplings)' : 'SYMBOLIC MAP (Adaptability r)'}`;
  ctx.fillText(title, 14, 22);
  ctx.font = '400 10.5px system-ui, sans-serif';
  ctx.fillStyle = '#93a4b5';
  const scaleLabel = state.mapScale ? ` · Scale ⌀ ${state.mapScale.diameterCU.toFixed(2)} CU` : '';
  ctx.fillText(`Gate P* = ${Math.round(thr * 100)}%${scaleLabel} · Drag to orbit · Scroll to zoom`, 14, 38);
  ctx.restore();

  drawLegend(ctx, w, h);
  ctx.restore();
  updateHud();
}

function updateHud() {
  const hud = document.getElementById('maps4d-hud');
  const pair = activeMapPair();
  if (!hud || !pair) return;
  const nodes = activeNodes();
  const active = nodes.find((n) => n.id === (state.hoveredId || state.selectedId)) || nodes[0];
  if (!active) {
    hud.textContent = '';
    return;
  }
  const signStr = active.coords.map((c) => (c > 0 ? '+' : '−')).join('');
  if (state.mode === 'action') {
    const reg = REGIME_LABELS[active.regime] || active.regime;
    hud.textContent =
      `[${signStr}] ${active.label} — r=${Math.round(active.r * 100)}% → ${Math.round(active.r_projected * 100)}% ` +
      `(+${Math.round(active.delta_r * 100)}%) · Regime: ${reg} · ` +
      `Echo-safe: ${active.echo_safe ? 'yes' : 'hazard'} · Unexplained: ${Math.round(active.unexplained_share * 100)}% · ${active.reason}`;
  } else {
    hud.textContent =
      `[${signStr}] ${active.label} — Consistent adaptability r=${Math.round(active.r * 100)}% ` +
      `(±${Math.round((active.uncertainty || 0) * 100)}%) · Support: ${active.support} (n=${active.n}) · ` +
      `Unexplained: ${Math.round(active.unexplained_share * 100)}%`;
  }
}

function renderOctantCards() {
  const container = document.getElementById('maps4d-cards');
  const pair = activeMapPair();
  if (!container || !pair) return;
  container.textContent = '';

  const baseCU = modelRadiusCU();
  const nodes = activeNodes();
  for (const node of nodes) {
    const pill = document.createElement('button');
    pill.type = 'button';
    pill.className = 'maps4-pill';
    if (node.id === state.selectedId) pill.classList.add('is-active');
    pill.title = node.description || node.reason || node.label;

    const name = document.createElement('span');
    name.className = 'maps4-pill-name';
    name.textContent = node.label;

    const val = document.createElement('span');
    val.className = 'maps4-pill-val';
    const rCU = (node.r || 0) * baseCU;
    if (state.mode === 'action') {
      const feas = node.edit_feasibility ? ` · ${node.edit_feasibility}` : '';
      val.textContent = (REGIME_LABELS[node.regime] || node.regime) + feas;
    } else {
      val.textContent = `${rCU.toFixed(2)} CU`;
    }

    pill.appendChild(name);
    pill.appendChild(val);
    pill.addEventListener('click', () => {
      state.selectedId = node.id;
      drawMaps4D();
      renderOctantCards();
    });
    container.appendChild(pill);
  }
  renderHolesStrip();
}

function renderHolesStrip() {
  const strip = document.getElementById('maps4d-holes');
  const pair = activeMapPair();
  if (!strip || !pair) return;
  strip.textContent = '';

  const holes = Array.isArray(pair.holes) ? pair.holes : [];
  if (!holes.length) {
    const ok = document.createElement('span');
    ok.className = 'hole-chip is-clear';
    ok.textContent =
      state.subject === 'knowledge'
        ? 'No knowledge-domain holes below floor'
        : 'No reliability holes below floor';
    strip.appendChild(ok);
    return;
  }

  for (const h of holes.slice(0, 6)) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'hole-chip';
    chip.title = h.reason || h.label;
    const pct = Math.round((h.r || 0) * 100);
    const feas = h.edit_feasibility ? ` · ${h.edit_feasibility}` : '';
    chip.textContent = `${h.label} (${h.support}, ${pct}%${feas})`;
    chip.addEventListener('click', () => {
      state.selectedId = h.id;
      drawMaps4D();
      renderOctantCards();
    });
    strip.appendChild(chip);
  }
}

const TAU_ABSTAIN = 0.35;

const COMP_AXES = [
  { axis: 'x', name: 'Constraint Tightness', pos: { id: 'exact', label: 'Exact / Convergent' }, neg: { id: 'open', label: 'Open / Divergent' }, definition: 'Target output entropy H*(Y|X): unique verifiable target vs. valid solution manifold.' },
  { axis: 'y', name: 'Integration Geometry', pos: { id: 'deep', label: 'Deep / Sequential' }, neg: { id: 'broad', label: 'Broad / Parallel' }, definition: 'Sequential dependency depth d (multi-hop / multi-turn p^k) vs. parallel context span L.' },
  { axis: 'z', name: 'Control / Epistemic Mode', pos: { id: 'assertive', label: 'Constructive / Assertive' }, neg: { id: 'reflective', label: 'Reflective / Calibrated' }, definition: 'Executing & committing inside the cone vs. abstaining, refusing, and self-correcting.' },
];

const COMP_OCTANTS = [
  { id: 'comp-exact-deep-assertive', label: 'Formal Reasoning & Proofs', coords: [1, 1, 1], description: 'Multi-step arithmetic, symbolic deduction, and exact algorithmic chains.', hints: ['symbolic composition', 'arithmetic', 'symbolic', 'stem', 'math', 'code', 'formal'] },
  { id: 'comp-exact-broad-assertive', label: 'Long-Context Exact Extraction', coords: [1, -1, 1], description: 'Needle-in-a-haystack retrieval and exact factual/schema extraction over long spans.', hints: ['single hop retrieval', 'long context', 'retrieval', 'rag', 'needle'] },
  { id: 'comp-exact-deep-reflective', label: 'Verification & Self-Correction', coords: [1, 1, -1], description: 'Multi-step debugging, error detection, and formal verification of intermediate steps.', hints: ['char manipulation', 'verification', 'debug', 'code', 'logic', 'self correct'] },
  { id: 'comp-exact-broad-reflective', label: 'Policy, Schema & Refusal Control', coords: [1, -1, -1], description: 'Instruction hierarchy, strict JSON/tool schemas, and calibrated refusal boundaries.', hints: ['policy', 'safety', 'schema', 'format', 'refusal'] },
  { id: 'comp-open-deep-assertive', label: 'Long-Horizon Planning & Agents', coords: [-1, 1, 1], description: 'Multi-turn decomposition, tool orchestration, and goal-directed planning.', hints: ['long horizon planning', 'long horizon', 'planning', 'agent', 'multi turn'] },
  { id: 'comp-open-broad-assertive', label: 'Cross-Domain Synthesis', coords: [-1, -1, 1], description: 'Broad associative synthesis, analogy generation, and open-ended composition.', hints: ['multi hop question answering', 'synthesis', 'analogy'] },
  { id: 'comp-open-deep-reflective', label: 'Iterative Critique & Refinement', coords: [-1, 1, -1], description: 'Multi-turn self-critique, red-teaming own drafts, and constraint negotiation.', hints: ['critique', 'red team', 'refinement'] },
  { id: 'comp-open-broad-reflective', label: 'Open-Ended Epistemic Calibration', coords: [-1, -1, -1], description: 'Recognizing ambiguity, hedging appropriately, and saying UNKNOWN beyond the edge.', hints: ['abstention', 'ood', 'unknown', 'calibration'] },
];

const KNOW_AXES = [
  { axis: 'x', name: 'Epistemic Stability', pos: { id: 'stable', label: 'Stable / Canonical' }, neg: { id: 'creative', label: 'Creative / Fluid' }, definition: 'Consensus & temporal invariance (math, anatomy, RFCs) vs. interpretive or rapidly shifting domains.' },
  { axis: 'y', name: 'Scope / Frequency', pos: { id: 'general', label: 'General / Broad' }, neg: { id: 'specific', label: 'Specific / Specialist' }, definition: 'Broad textbook / high-frequency knowledge vs. niche, long-tail, or private specialist domains.' },
  { axis: 'z', name: 'Grounding', pos: { id: 'abstract', label: 'Abstract / Formal' }, neg: { id: 'empirical', label: 'Empirical / Grounded' }, definition: 'Deductive/symbolic truth (logic, math, type theory) vs. observational/real-world systems.' },
];

const KNOW_OCTANTS = [
  { id: 'know-stable-general-abstract', label: 'Foundational Logic & Math', coords: [1, 1, 1], description: 'Core arithmetic, algebra, elementary logic, and canonical algorithms.', hints: ['symbolic composition', 'arithmetic', 'math', 'logic'] },
  { id: 'know-stable-specific-abstract', label: 'Specialist Proofs, Code & Type Theory', coords: [1, -1, 1], description: 'Software engineering, algorithms, compiler theory, and formal verification.', hints: ['code', 'programming', 'compiler', 'type theory', 'scicomp', 'formal verification'] },
  { id: 'know-stable-general-empirical', label: 'Everyday Facts & Common Sense', coords: [1, 1, -1], description: 'Well-established geography, history, basic science, and physical common sense.', hints: ['single hop retrieval', 'facts', 'geography', 'history', 'common sense'] },
  { id: 'know-stable-specific-empirical', label: 'Clinical, Legal & Hardware Systems', coords: [1, -1, -1], description: 'Specialist medicine, statutory law, low-level systems engineering, and domain standards.', hints: ['medicine', 'clinical', 'law', 'legal', 'hardware', 'biology'] },
  { id: 'know-creative-general-abstract', label: 'Conceptual Metaphor & Philosophy', coords: [-1, 1, 1], description: 'Broad interpretive frameworks, ethics, philosophical synthesis, and abstract analogies.', hints: ['humanities', 'philosophy', 'ethics', 'metaphor'] },
  { id: 'know-creative-specific-abstract', label: 'Niche Formal & Generative Design', coords: [-1, -1, 1], description: 'Novel architecture design, DSL invention, generative art rules, and custom formalisms.', hints: ['dsl', 'generative', 'architecture design'] },
  { id: 'know-creative-general-empirical', label: 'Writing, Product & Strategy', coords: [-1, 1, -1], description: 'Communication, narrative craft, UX/product framing, and practical brainstorming.', hints: ['writing', 'creative writing', 'product', 'business', 'strategy'] },
  { id: 'know-creative-specific-empirical', label: 'Live Ops, Private & Shifting Domains', coords: [-1, -1, -1], description: 'Fast-changing news, proprietary enterprise codebases, and bespoke operational playbooks.', hints: ['enterprise', 'live ops', 'news', 'proprietary'] },
];

function normTags(...parts) {
  return parts.map((p) => String(p || '')).join(' ').toLowerCase().replace(/[-_]+/g, ' ');
}

function roundTo(value, places) {
  return Number(Number(value).toFixed(places));
}

// f-string style: Python rounds exact ties to even (0.625 -> "0.62").
function formatFixed(value, places) {
  const factor = 10 ** places;
  const scaled = Number(value) * factor;
  const floor = Math.floor(scaled);
  const diff = scaled - floor;
  const rounded = Math.abs(diff - 0.5) < 1e-9
    ? (floor % 2 === 0 ? floor : floor + 1) / factor
    : Math.round(scaled) / factor;
  return Number(rounded).toFixed(places);
}

// Python 3.12+ sums floats with Neumaier compensation.  Match it so the
// client fallback lands on the same last digit as the server maps.
function sumValues(values) {
  let total = 0.0;
  let compensation = 0.0;
  for (const item of values) {
    const value = Number(item) || 0;
    const next = total + value;
    if (Math.abs(total) >= Math.abs(value)) compensation += (total - next) + value;
    else compensation += (value - next) + total;
    total = next;
  }
  return compensation && Number.isFinite(compensation) ? total + compensation : total;
}

function asciiJsonString(value) {
  return JSON.stringify(String(value)).replace(/[\u007f-\uffff]/g, (ch) =>
    '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0'));
}

function canonicalJson(value, path = []) {
  if (Array.isArray(value)) {
    const integerArray = path[path.length - 1] === 'coords';
    return '[' + value
      .map((item) => (integerArray && Number.isInteger(item) ? String(item) : canonicalJson(item, path)))
      .join(',') + ']';
  }
  if (value && typeof value === 'object') {
    const keys = Object.keys(value).sort();
    return '{' + keys
      .map((key) => asciiJsonString(key) + ':' + canonicalJson(value[key], path.concat(key)))
      .join(',') + '}';
  }
  if (typeof value === 'string') return asciiJsonString(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return 'null';
    if (Number.isInteger(value)) {
      // The canonical Python payload stores counts as ints and every metric
      // as a float, so json.dumps writes 0 for n and 0.0 for r.
      const integerField = path[path.length - 1];
      if (integerField === 'n' || integerField === 'estimated_examples') {
        return String(value);
      }
      return value.toFixed(1);
    }
    return JSON.stringify(value);
  }
  if (typeof value === 'boolean' || value === null) return JSON.stringify(value);
  return 'null';
}

// Synchronous SHA-256 (first 16 hex chars) so the client-side fallback map
// carries the same digest as app.bipolar_maps.build_four_maps().
function sha256Hex(text) {
  const bytes = new TextEncoder().encode(text);
  const K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ];
  const H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
  const paddedLength = (((bytes.length + 9 + 63) >> 6) << 6);
  const message = new Uint8Array(paddedLength);
  message.set(bytes);
  message[bytes.length] = 0x80;
  const bitLength = bytes.length * 8;
  const high = Math.floor(bitLength / 0x100000000);
  const low = bitLength >>> 0;
  message[paddedLength - 8] = (high >>> 24) & 0xff;
  message[paddedLength - 7] = (high >>> 16) & 0xff;
  message[paddedLength - 6] = (high >>> 8) & 0xff;
  message[paddedLength - 5] = high & 0xff;
  message[paddedLength - 4] = (low >>> 24) & 0xff;
  message[paddedLength - 3] = (low >>> 16) & 0xff;
  message[paddedLength - 2] = (low >>> 8) & 0xff;
  message[paddedLength - 1] = low & 0xff;

  const rotr = (x, n) => (x >>> n) | (x << (32 - n));
  const w = new Uint32Array(64);
  for (let offset = 0; offset < paddedLength; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      const j = offset + i * 4;
      w[i] = ((message[j] << 24) | (message[j + 1] << 16) | (message[j + 2] << 8) | message[j + 3]) >>> 0;
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i += 1) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + s1 + ch + K[i] + w[i]) >>> 0;
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (s0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }
    H[0] = (H[0] + a) >>> 0;
    H[1] = (H[1] + b) >>> 0;
    H[2] = (H[2] + c) >>> 0;
    H[3] = (H[3] + d) >>> 0;
    H[4] = (H[4] + e) >>> 0;
    H[5] = (H[5] + f) >>> 0;
    H[6] = (H[6] + g) >>> 0;
    H[7] = (H[7] + h) >>> 0;
  }
  return H.map((value) => value.toString(16).padStart(8, '0')).join('').slice(0, 16);
}

function estimateMapScalePayload(sheet) {
  const model = (sheet && sheet.model) || {};
  const util = (sheet && sheet.utilization) || {};
  const paramsB = Math.max(0.01, (Number(model.params) || 6.2e6) / 1e9);
  const activeFrac = clamp(Number(util.active_fraction) || 0.75, 0.25, 1.0);
  const bpw = (Number(util.bytes_per_param) || 0.5) * 8.0;
  const quantFactor = Math.pow(clamp(bpw / 4.0, 0.25, 1.5), 0.25);
  const effDepth = Number(model.effective_layers) || Number(model.layers) || 12;
  const depthFactor = Math.pow(clamp(effDepth / 32.0, 0.35, 2.5), 0.12);
  const effParamsB = paramsB * activeFrac * quantFactor * depthFactor;
  const radiusCU = Math.pow(effParamsB, 0.35);
  const visualScale = clamp(0.66 + 0.135 * radiusCU, 0.70, 1.15);
  return {
    radius_cu: roundTo(radiusCU, 3),
    diameter_cu: roundTo(radiusCU * 2.0, 3),
    visual_scale: roundTo(visualScale, 4),
    params_b: roundTo(paramsB, 4),
  };
}

function collectMapSignals(sheet) {
  const signals = [];
  const condById = new Map(((sheet && sheet.conditions) || []).map((c) => [String(c.id || ''), c]));
  for (const r of (sheet && sheet.regions) || []) {
    const cond = condById.get(String(r.condition_id || '')) || {};
    const perf = r.perf || {};
    if (perf.mid === undefined || perf.mid === null) continue;
    const mid = clamp(Number(perf.mid) || 0, 0, 1);
    const low = clamp(Number(perf.low ?? mid) || 0, 0, 1);
    const high = clamp(Number(perf.high ?? mid) || 0, 0, 1);
    const support = String(r.support || 'unknown');
    const n = Math.trunc(Number(r.n || (support === 'observed' ? 10 : 0)) || 0);
    signals.push({
      tags: normTags(r.id, cond.task_family, cond.label),
      mid,
      low,
      high,
      uncertainty: clamp((high - low) * 0.5, 0.02, 0.45),
      support,
      n,
      source_id: String(r.id || ''),
    });
  }

  const domainEntries = [];
  for (const entry of (sheet && sheet.domain_benchmarks) || []) domainEntries.push(entry);
  const field3d = sheet && sheet.field_3d;
  if (field3d && typeof field3d === 'object') {
    for (const entry of field3d.domain_benchmarks || []) domainEntries.push(entry);
  }
  const seenDomainIds = new Set();
  const domainLabels = new Set();
  for (const entry of domainEntries) {
    if (!entry || typeof entry !== 'object') continue;
    const sourceId = String(entry.id || '');
    if (sourceId && seenDomainIds.has(sourceId)) continue;
    seenDomainIds.add(sourceId);
    const label = normTags(entry.label);
    if (label) domainLabels.add(label);
    const mid = clamp(Number(entry.measured_reach) || 0, 0, 1);
    const low = clamp(Number(entry.low ?? mid) || 0, 0, 1);
    const high = clamp(Number(entry.high ?? mid) || 0, 0, 1);
    const total = Math.trunc(Number(entry.total) || 0);
    signals.push({
      tags: normTags(entry.id, entry.label),
      mid,
      low,
      high,
      uncertainty: clamp((high - low) * 0.5, 0.02, 0.45),
      support: total > 0 ? 'observed' : 'unknown',
      n: total,
      source_id: sourceId,
    });
  }

  if (field3d && typeof field3d === 'object') {
    const abstention = field3d.abstention_calibration;
    if (abstention && typeof abstention === 'object' && Object.keys(abstention).length) {
      let selectivity = abstention.epistemic_selectivity;
      if (selectivity === undefined || selectivity === null) {
        selectivity = 1.0 - (Number(abstention.hallucination_rate) || 0.0);
      }
      const mid = clamp(Number(selectivity) || 0, 0, 1);
      const n = Math.trunc(Number(abstention.answerable_total) || 0)
        + Math.trunc(Number(abstention.unanswerable_total) || 0);
      signals.push({
        tags: 'abstention ood unknown calibration epistemic',
        mid,
        low: clamp(mid - 0.08, 0, 1),
        high: clamp(mid + 0.08, 0, 1),
        uncertainty: 0.08,
        support: n > 0 ? 'observed' : 'unknown',
        n,
        source_id: 'abstention_calibration',
      });
    }
  }

  const competencyMap = sheet && sheet.competency_map;
  if (competencyMap && typeof competencyMap === 'object') {
    const seenCmapNames = new Set();
    for (const domain of competencyMap.domains || []) {
      if (!domain || typeof domain !== 'object') continue;
      const name = normTags(domain.domain);
      // Do not count a competency-map domain that merely repeats a field-3d
      // domain probe; Bonsai2 has both, and counting twice skewed its atlas.
      if (!name || domainLabels.has(name) || seenCmapNames.has(name)) continue;
      seenCmapNames.add(name);
      let accuracy = domain.overall_accuracy;
      if (accuracy === undefined || accuracy === null) {
        const points = domain.curve_points || [];
        if (points.length) {
          accuracy = points.reduce((sum, point) => sum + (Number(point && point.accuracy) || 0), 0) / points.length;
        }
      }
      if (accuracy === undefined || accuracy === null) continue;
      const mid = clamp(Number(accuracy) || 0, 0, 1);
      signals.push({
        tags: `${name} competency`,
        mid,
        low: clamp(mid - 0.08, 0, 1),
        high: clamp(mid + 0.08, 0, 1),
        uncertainty: 0.08,
        support: 'observed',
        n: Math.trunc(Number(domain.n_items) || 0) || 30,
        source_id: `cmap:${name}`,
      });
    }
  }
  return signals;
}

function buildFourMapsLocal(sheet, threshold) {
  const signals = collectMapSignals(sheet);
  const access = sheet && sheet.model && sheet.model.access;
  const whiteBox = !(access && access.levels && access.levels.forward_pass_internals === false);

  function makePair(kind, axes, octants) {
    const symNodes = [];
    const actNodes = [];
    for (const spec of octants) {
      const matched = signals.filter((s) => spec.hints.some((h) => s.tags.includes(h)));
      const obs = matched.filter((s) => s.support === 'observed');
      let r, rLow, rHigh, unc, n, support, abstain;
      if (obs.length) {
        r = clamp(sumValues(obs.map((s) => s.mid)) / obs.length, 0, 1);
        rLow = clamp(sumValues(obs.map((s) => s.low)) / obs.length, 0, 1);
        rHigh = clamp(sumValues(obs.map((s) => s.high)) / obs.length, 0, 1);
        unc = clamp((rHigh - rLow) * 0.5, 0.03, 0.35);
        n = obs.reduce((a, s) => a + s.n, 0);
        support = 'observed';
        abstain = false;
      } else if (matched.length) {
        r = clamp(sumValues(matched.map((s) => s.mid)) / matched.length, 0, 1);
        rLow = clamp(sumValues(matched.map((s) => s.low)) / matched.length, 0, 1);
        rHigh = clamp(sumValues(matched.map((s) => s.high)) / matched.length, 0, 1);
        unc = clamp((rHigh - rLow) * 0.5, 0.08, 0.4);
        n = matched.reduce((a, s) => a + s.n, 0);
        support = n > 0 ? 'interpolated' : 'unknown';
        abstain = n === 0;
      } else {
        r = 0;
        rLow = 0;
        rHigh = 0;
        unc = 0;
        n = 0;
        support = 'unknown';
        abstain = true;
      }
      const norm = Math.hypot(spec.coords[0], spec.coords[1], spec.coords[2]) || 1;
      const unit = spec.coords.map((c) => roundTo(c / norm, 4));
      let unexplained = 0.65;
      if (whiteBox) {
        unexplained = support === 'observed'
          ? roundTo(clamp(0.14 + 0.25 * (1.0 - r), 0.08, 0.42), 3)
          : 0.55;
      }
      const sourceIds = (obs.length ? obs : matched).slice(0, 4).map((s) => s.source_id);
      symNodes.push({
        id: spec.id,
        label: spec.label,
        description: spec.description,
        coords: spec.coords.slice(),
        unit,
        r: roundTo(r, 4),
        r_low: roundTo(rLow, 4),
        r_high: roundTo(rHigh, 4),
        uncertainty: roundTo(unc, 4),
        support,
        n,
        abstain,
        unexplained_share: unexplained,
        source_ids: sourceIds,
      });

      const deficit = Math.max(0, threshold - r);
      const echoSafe = !(spec.coords[0] === -1 && spec.coords[2] === -1);
      let regime;
      let deltaR = 0;
      let estimatedExamples = 0;
      let reason;
      if (abstain || unexplained > TAU_ABSTAIN) {
        regime = 'abstain';
        reason = abstain
          ? 'No observations (n=0); measure before acting.'
          : `unexplained_share=${formatFixed(unexplained, 2)} > ${formatFixed(TAU_ABSTAIN, 2)} (requires white-box causal localization).`;
      } else if (deficit <= 0.01) {
        regime = 'already_passing';
        reason = `Consistent adaptability r=${formatFixed(r, 2)} already meets gate P*=${formatFixed(threshold, 2)}.`;
      } else if (spec.coords[1] === 1 && echoSafe && deficit <= 0.18) {
        regime = 'zero_data_single';
        deltaR = Math.min(deficit + 0.06, 0.96 - r);
        reason = 'Monosemantic causal pole candidate; zero-data readout edit preserves guards.';
      } else if (echoSafe && deficit <= 0.28) {
        regime = 'zero_data_circuit';
        deltaR = Math.min(deficit + 0.05, 0.95 - r);
        reason = 'Superposed cluster; 2+ neuron null-space edit (det != 0) avoids collateral drift.';
      } else if (deficit <= 0.42) {
        regime = 'targeted_data_gate';
        deltaR = Math.min(deficit + 0.05, 0.93 - r);
        estimatedExamples = 64;
        reason = 'Echo/boundary gap; minimal contrastive synthetic micro-data + cluster-masked updates.';
      } else {
        regime = 'broad_sft';
        deltaR = Math.min(deficit, 0.88 - r);
        estimatedExamples = 512;
        reason = 'Deep capability gap; requires broader fine-tuning with 1% general anchor replay.';
      }
      let editFeasibility = 'uniform-LoRA-recommended';
      if (regime === 'abstain') editFeasibility = 'abstain';
      else if (regime === 'already_passing') editFeasibility = 'already-passing';
      else if (regime === 'zero_data_single' && echoSafe) editFeasibility = 'sparse-editable';

      const deltaRounded = roundTo(Math.max(0, deltaR), 4);
      actNodes.push({
        id: spec.id,
        label: spec.label,
        coords: spec.coords.slice(),
        unit,
        r: roundTo(r, 4),
        delta_r: deltaRounded,
        r_projected: roundTo(clamp(r + Math.max(0, deltaRounded), 0, 1), 4),
        regime,
        edit_feasibility: editFeasibility,
        estimated_examples: estimatedExamples,
        echo_safe: echoSafe,
        unexplained_share: unexplained,
        support,
        abstain: regime === 'abstain',
        reason,
      });
    }

    const couplings = [];
    for (let i = 0; i < octants.length; i += 1) {
      for (let j = i + 1; j < octants.length; j += 1) {
        const diff = [0, 1, 2].reduce(
          (acc, k) => acc + (octants[i].coords[k] !== octants[j].coords[k] ? 1 : 0), 0);
        if (diff !== 1) continue;
        const activeReg = ['zero_data_circuit', 'targeted_data_gate', 'broad_sft'];
        if (activeReg.includes(actNodes[i].regime) || activeReg.includes(actNodes[j].regime)) {
          const strength = roundTo(
            clamp(0.35 + 0.45 * Math.abs(actNodes[i].r - actNodes[j].r), 0.20, 0.90), 3);
          couplings.push({
            from: octants[i].id,
            to: octants[j].id,
            strength,
            risk: strength >= 0.55 ? 'high' : 'moderate',
          });
        }
      }
    }

    const holes = [];
    for (let i = 0; i < symNodes.length; i += 1) {
      const sym = symNodes[i];
      const act = actNodes[i];
      if (['unknown', 'extrapolated'].includes(sym.support) || sym.r < threshold) {
        holes.push({
          id: sym.id,
          label: sym.label,
          support: sym.support,
          r: sym.r,
          deficit: roundTo(Math.max(0, threshold - sym.r), 4),
          regime: act.regime,
          edit_feasibility: act.edit_feasibility,
          reason: act.reason,
        });
      }
    }
    holes.sort((a, b) => {
      const aUnknown = a.support === 'unknown' ? 0 : 1;
      const bUnknown = b.support === 'unknown' ? 0 : 1;
      if (aUnknown !== bUnknown) return aUnknown - bUnknown;
      if (a.deficit !== b.deficit) return b.deficit - a.deficit;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });

    return {
      kind,
      axes: axes.map((axis) => ({ ...axis })),
      threshold: roundTo(threshold, 4),
      radius_meaning: 'Consistent adaptability r(u): lower-bound ability to reliably adapt to any request in region u.',
      holes,
      symbolic: { mode: 'symbolic', nodes: symNodes },
      action: { mode: 'action', nodes: actNodes, couplings },
    };
  }

  const competency = makePair('competency', COMP_AXES, COMP_OCTANTS);
  const knowledge = makePair('knowledge', KNOW_AXES, KNOW_OCTANTS);

  const fieldHoles = (sheet && sheet.field_3d && sheet.field_3d.holes) || [];
  if (fieldHoles.length) {
    const seenLabels = new Set(competency.holes.map((hole) => String(hole.label).toLowerCase()));
    for (const fieldHole of fieldHoles) {
      if (!fieldHole || typeof fieldHole !== 'object') continue;
      const label = String(fieldHole.label || fieldHole.region_id || fieldHole.id || 'Reliability hole');
      if (seenLabels.has(label.toLowerCase())) continue;
      const reliability = Number(fieldHole.reliability ?? fieldHole.r ?? 0) || 0;
      const support = String(fieldHole.support || fieldHole.kind || 'unknown');
      competency.holes.push({
        id: String(fieldHole.id || fieldHole.region_id || label),
        label,
        support,
        r: roundTo(reliability, 4),
        deficit: roundTo(Math.max(0, threshold - reliability), 4),
        regime: support === 'unknown' ? 'abstain' : 'targeted_data_gate',
        edit_feasibility: support === 'unknown' ? 'abstain' : 'uniform-LoRA-recommended',
        reason: String(fieldHole.reason || 'Flagged by 3D reliability topology scan for deeper probing.'),
      });
    }
  }

  const payload = {
    schema: 'bipolar_four_maps.v1',
    model_id: String((sheet && sheet.model && sheet.model.id) || ''),
    model_name: String((sheet && sheet.model && sheet.model.name) || ''),
    white_box_access: whiteBox,
    map_scale: estimateMapScalePayload(sheet),
    threshold: roundTo(threshold, 4),
    tau_abstain: TAU_ABSTAIN,
    benchmark_overlay: (state.data && state.data.benchmark_overlay) || null,
    competency,
    knowledge,
  };
  payload.hash = sha256Hex(canonicalJson(payload));
  return payload;
}

function renderBenchmarkOverlay() {
  const anchor = document.getElementById('maps4d-hud');
  if (!anchor) return;
  let el = document.getElementById('maps4d-benchmark-overlay');
  if (!el) {
    el = document.createElement('p');
    el.id = 'maps4d-benchmark-overlay';
    el.className = 'field3d-hud';
    el.setAttribute('aria-live', 'polite');
    anchor.insertAdjacentElement('afterend', el);
  }
  const overlay = state.data && state.data.benchmark_overlay;
  if (!overlay) {
    el.hidden = true;
    return;
  }
  const rate = overlay.pass_rate == null ? 'n/a' : `${Math.round(overlay.pass_rate * 100)}%`;
  const weak = Array.isArray(overlay.weakest_checks) && overlay.weakest_checks.length
    ? ` · repair: ${overlay.weakest_checks.join(', ')}`
    : '';
  el.hidden = false;
  el.textContent =
    `Benchmark ${overlay.benchmark || ''}: ${overlay.gate || ''} ` +
    `${rate} (n=${overlay.n ?? '?'})${weak}`;
}

async function fetchMapsData(threshold) {
  // Always compute immediately from the loaded sheet so the canvas is NEVER blank
  // even if the server hasn't been restarted for /api/maps yet.
  if (state.sheet) {
    state.data = buildFourMapsLocal(state.sheet, threshold);
    drawMaps4D();
    renderOctantCards();
    renderBenchmarkOverlay();
  }
  try {
    const resp = await fetch(`/api/maps?threshold=${encodeURIComponent(threshold.toFixed(2))}`);
    if (resp.ok) {
      const payload = await resp.json();
      if (payload && payload.four_maps) {
        state.data = payload.four_maps;
        drawMaps4D();
        renderOctantCards();
        renderBenchmarkOverlay();
      }
    }
  } catch {
    // Local sheet calculation already rendered above.
  }
}

function wireControls() {
  if (state.wired) return;
  state.wired = true;

  for (const btn of document.querySelectorAll('[data-maps4-subject]')) {
    btn.addEventListener('click', () => {
      state.subject = btn.dataset.maps4Subject;
      state.selectedId = null;
      for (const b of document.querySelectorAll('[data-maps4-subject]')) {
        const active = b.dataset.maps4Subject === state.subject;
        b.classList.toggle('is-active', active);
        b.setAttribute('aria-pressed', active ? 'true' : 'false');
      }
      drawMaps4D();
      renderOctantCards();
    });
  }

  for (const btn of document.querySelectorAll('[data-maps4-mode]')) {
    btn.addEventListener('click', () => {
      state.mode = btn.dataset.maps4Mode;
      for (const b of document.querySelectorAll('[data-maps4-mode]')) {
        const active = b.dataset.maps4Mode === state.mode;
        b.classList.toggle('is-active', active);
        b.setAttribute('aria-pressed', active ? 'true' : 'false');
      }
      drawMaps4D();
      renderOctantCards();
    });
  }

  const slider = document.getElementById('maps4d-threshold');
  const label = document.getElementById('maps4d-threshold-value');
  if (slider) {
    slider.addEventListener('input', () => {
      state.threshold = clamp(Number(slider.value) / 100, 0.4, 0.95);
      if (label) label.textContent = `${Math.round(state.threshold * 100)}%`;
      fetchMapsData(state.threshold);
    });
  }

  for (const btn of document.querySelectorAll('[data-maps4d-preset]')) {
    btn.addEventListener('click', () => {
      const p = PRESETS[btn.dataset.maps4dPreset] || DEFAULT_CAMERA;
      state.camera = { yaw: p.yaw, pitch: p.pitch, zoom: fitZoomForModel() };
      const zLabel = document.getElementById('maps4d-zoom-label');
      if (zLabel) zLabel.textContent = `${Math.round(state.camera.zoom * 100)}%`;
      drawMaps4D();
    });
  }

  const uncToggle = document.getElementById('maps4d-uncertainty');
  if (uncToggle) {
    uncToggle.addEventListener('change', () => {
      state.showUncertainty = uncToggle.checked;
      drawMaps4D();
    });
  }

  const applyZoom = (nextZoom) => {
    state.camera.zoom = clamp(nextZoom, 0.25, 20.0);
    const zLabel = document.getElementById('maps4d-zoom-label');
    if (zLabel) zLabel.textContent = `${Math.round(state.camera.zoom * 100)}%`;
    drawMaps4D();
  };

  for (const btn of document.querySelectorAll('[data-maps4d-zoom]')) {
    btn.addEventListener('click', () => {
      const action = btn.dataset.maps4dZoom;
      if (action === 'in') applyZoom(state.camera.zoom * 1.2);
      else if (action === 'out') applyZoom(state.camera.zoom / 1.2);
      else applyZoom(fitZoomForModel());
    });
  }

  const canvas = state.canvas;
  if (!canvas) return;
  canvas.addEventListener('wheel', (ev) => {
    ev.preventDefault();
    applyZoom(state.camera.zoom * (ev.deltaY < 0 ? 1.08 : 0.92));
  }, { passive: false });
  canvas.addEventListener('pointerdown', (ev) => {
    state.dragging = true;
    state.dragMoved = false;
    state.lastPointer = { x: ev.clientX, y: ev.clientY };
    canvas.setPointerCapture(ev.pointerId);
  });
  canvas.addEventListener('pointermove', (ev) => {
    const rect = canvas.getBoundingClientRect();
    const mx = ev.clientX - rect.left;
    const my = ev.clientY - rect.top;
    if (state.dragging) {
      const dx = ev.clientX - state.lastPointer.x;
      const dy = ev.clientY - state.lastPointer.y;
      if (Math.abs(dx) + Math.abs(dy) > 2) state.dragMoved = true;
      state.camera.yaw += dx * 0.008;
      state.camera.pitch = clamp(state.camera.pitch + dy * 0.008, -1.45, 1.45);
      state.lastPointer = { x: ev.clientX, y: ev.clientY };
      drawMaps4D();
      return;
    }
    let found = null;
    for (const pin of state.screenPins) {
      if (Math.hypot(mx - pin.sx, my - pin.sy) <= pin.rad) {
        found = pin.id;
        break;
      }
    }
    if (found !== state.hoveredId) {
      state.hoveredId = found;
      canvas.style.cursor = found ? 'pointer' : 'grab';
      drawMaps4D();
    }
  });
  canvas.addEventListener('pointerup', (ev) => {
    state.dragging = false;
    try {
      canvas.releasePointerCapture(ev.pointerId);
    } catch {
      // ignore
    }
    if (!state.dragMoved && state.hoveredId) {
      state.selectedId = state.hoveredId;
      drawMaps4D();
      renderOctantCards();
    }
  });
  canvas.addEventListener('keydown', (ev) => {
    if (ev.key === 'ArrowLeft') state.camera.yaw -= 0.12;
    else if (ev.key === 'ArrowRight') state.camera.yaw += 0.12;
    else if (ev.key === 'ArrowUp') state.camera.pitch = clamp(state.camera.pitch + 0.1, -1.45, 1.45);
    else if (ev.key === 'ArrowDown') state.camera.pitch = clamp(state.camera.pitch - 0.1, -1.45, 1.45);
    else return;
    ev.preventDefault();
    drawMaps4D();
  });
}

export function renderMaps4D(sheet) {
  state.sheet = sheet;
  state.mapScale = estimateMapScale(sheet);
  state.camera.zoom = fitZoomForModel();
  const zLabel = document.getElementById('maps4d-zoom-label');
  if (zLabel) zLabel.textContent = `${Math.round(state.camera.zoom * 100)}%`;
  state.canvas = document.getElementById('maps4-3d-canvas');
  state.ctx = state.canvas ? state.canvas.getContext('2d') : null;
  wireControls();
  fetchMapsData(state.threshold);
  requestAnimationFrame(() => drawMaps4D());
}
