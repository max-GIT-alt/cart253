/**
 * Model Sheet — Remote model search, preview, tier selection, estimate and
 * fetch job panel.
 *
 * The backend contract lives in REMOTE_MODEL_PLAN.md section 6.4. Every
 * request in this module is same-origin (relative ``/api/...`` paths); the
 * configured provider endpoint is only a form value that the server forwards
 * to its own remote loader. The browser never contacts the provider directly,
 * and the API key itself is never requested here: only the *name* of the
 * server-side environment variable that holds it.
 *
 * The backend routes are built in parallel. Until they exist (or whenever a
 * route returns 404), the panel renders an explicit "unavailable" notice and
 * leaves the rest of the sheet working.
 *
 * Plain ES module: no imports, no build step, no external requests.
 */

const DEFAULT_ROOT_ID = 'remote-panel-content';
const REMOTE_API = '/api/remote';
const SEARCH_DEBOUNCE_MS = 300;
const JOB_POLL_MS = 1000;
const RESULT_LIMIT = 20;

const DEFAULT_ENDPOINT_HOST = 'api.deepseek.com';
const DEFAULT_ENDPOINT = 'https:' + '//' + DEFAULT_ENDPOINT_HOST;
const DEFAULT_MODEL = 'deepseek-flash';
const DEFAULT_API_KEY_ENV = 'DEEPSEEK_API_KEY';
const DEFAULT_MAX_CTX = 16384;
const MAX_CTX_OPTIONS = [8192, 16384, 32768];

const TIERS = [
  {
    id: 'metadata',
    label: 'HF metadata',
    description: 'Config, file list, commit SHA and chat-template audit (Tier 2A).',
  },
  {
    id: 'range',
    label: 'Range weight sampling',
    description: 'Bounded HTTP Range samples of layer weights (Tier 2B).',
  },
  {
    id: 'api',
    label: 'API probe',
    description: 'Paid behavioural prompts against an OpenAI-compatible endpoint (Tier 1).',
  },
];

const JOB_STATUS_LABELS = {
  queued: 'Queued',
  running: 'Running',
  cancelling: 'Cancelling',
  done: 'Done',
  failed: 'Failed',
  cancelled: 'Cancelled',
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

function byId(id) {
  return typeof document === 'undefined' ? null : document.getElementById(id);
}

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function isNum(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function badge(text, className, ariaLabel) {
  const node = el('span', 'badge' + (className ? ' ' + className : ''), text);
  if (ariaLabel) node.setAttribute('aria-label', ariaLabel);
  return node;
}

function formatCount(value) {
  if (!isNum(value)) return '—';
  const abs = Math.abs(value);
  if (abs >= 1e9) return trimZero((value / 1e9).toFixed(1)) + 'B';
  if (abs >= 1e6) return trimZero((value / 1e6).toFixed(1)) + 'M';
  if (abs >= 1e3) return trimZero((value / 1e3).toFixed(1)) + 'k';
  return String(Math.round(value));
}

function formatInt(value) {
  if (!isNum(value)) return '—';
  return String(Math.round(value));
}

function trimZero(text) {
  return String(text).replace(/\.0$/, '');
}

function formatBytes(value) {
  if (!isNum(value) || value < 0) return '—';
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
  let size = value;
  let index = 0;
  while (size >= 1024 && index < units.length - 1) {
    size /= 1024;
    index += 1;
  }
  const rendered = index === 0 ? String(Math.round(size)) : trimZero(size.toFixed(1));
  return rendered + ' ' + units[index];
}

function formatUsd(value) {
  if (!isNum(value)) return 'unavailable';
  return '$' + value.toFixed(value < 0.01 ? 4 : 2);
}

function formatPercent(value) {
  if (!isNum(value)) return '—';
  return trimZero((value * 100).toFixed(1)) + '%';
}

function shortSha(sha) {
  const value = String(sha || '').trim();
  return value ? value.slice(0, 7) : '—';
}

function titleCase(value) {
  return String(value || '')
    .replace(/[_-]+/g, ' ')
    .replace(/^\w/, (letter) => letter.toUpperCase());
}

function progressPercent(value) {
  if (!isNum(value)) return 0;
  const percent = value <= 1 ? value * 100 : value;
  return Math.max(0, Math.min(100, percent));
}

function statusLabel(status) {
  const key = String(status || 'queued').toLowerCase();
  return JOB_STATUS_LABELS[key] || titleCase(key);
}

function emptyState(message, className) {
  return el('p', 'empty-state ' + (className || 'remote-empty'), message);
}

function sectionTitle(id, text, subtitle) {
  const head = el('div', 'remote-section-head');
  const title = el('h3', 'remote-section-title', text);
  title.id = id;
  head.append(title);
  if (subtitle) head.append(el('p', 'remote-section-subtitle', subtitle));
  return head;
}

function definitionRows(rows, className) {
  const list = el('dl', className || 'remote-definition-list');
  for (const row of rows) {
    if (!row || row[1] === undefined || row[1] === null || row[1] === '') continue;
    list.append(el('dt', 'remote-definition-label', row[0]));
    list.append(el('dd', 'remote-definition-value', row[1]));
  }
  return list;
}

/* --------------------------------------------------------------------------
 * Pure render functions
 * ----------------------------------------------------------------------- */

/**
 * Render a ``GET /api/remote/search`` payload. Every result is a button that
 * carries its ``repo_id`` so the panel can request a preview.
 */
export function renderSearchResults(container, payload, options) {
  if (!container) return null;
  container.replaceChildren();
  container.classList.add('remote-results');

  if (payload && payload.error) {
    return renderError(container, payload.error);
  }

  const results = asArray(payload && payload.results);
  const head = el('div', 'remote-result-head');
  head.append(
    el('strong', 'remote-result-count', results.length + (results.length === 1 ? ' result' : ' results'))
  );
  if (payload && payload.source) {
    head.append(el('span', 'remote-source', 'source: ' + payload.source));
  }
  if (payload && payload.query) {
    head.append(el('span', 'remote-query', 'query: ' + payload.query));
  }
  container.append(head);

  if (!results.length) {
    container.append(emptyState('No repositories matched this search.', 'remote-empty'));
    return container;
  }

  const list = el('ul', 'remote-result-list');
  list.setAttribute('aria-label', 'Remote search results');
  for (const result of results) {
    if (!result) continue;
    list.append(resultRow(result, options || {}));
  }
  container.append(list);
  return container;
}

function resultRow(result, options) {
  const repoId = String(result.repo_id || '');
  const item = el('li', 'remote-result');
  item.setAttribute('data-repo-id', repoId);

  const button = el('button', 'remote-result-button');
  button.type = 'button';
  button.setAttribute('data-action', 'preview');
  button.setAttribute('data-repo-id', repoId);
  button.setAttribute('aria-label', 'Preview repository ' + (repoId || 'unknown'));

  const top = el('span', 'remote-result-top');
  top.append(el('span', 'remote-result-id', repoId || 'unknown repo'));
  top.append(
    el(
      'span',
      'remote-result-author',
      result.author ? 'by ' + result.author : 'by ' + repoId.split('/')[0]
    )
  );
  button.append(top);

  const meta = el('span', 'remote-result-meta');
  meta.append(el('span', 'remote-result-downloads', formatCount(result.downloads) + ' downloads'));
  meta.append(el('span', 'remote-result-likes', formatCount(result.likes) + ' likes'));
  if (result.pipeline_tag) meta.append(el('span', 'remote-result-pipeline', result.pipeline_tag));
  if (result.library) meta.append(el('span', 'remote-result-library', result.library));
  button.append(meta);

  const formats = el('span', 'remote-result-formats');
  const labels = asArray(result.formats);
  if (labels.length) {
    for (const format of labels) {
      formats.append(
        badge(
          String(format).toUpperCase(),
          'remote-format-badge remote-format-' + String(format).toLowerCase(),
          'Format: ' + format
        )
      );
    }
  } else {
    formats.append(el('span', 'remote-muted', 'formats unknown'));
  }
  if (result.gated) {
    formats.append(badge('GATED', 'remote-gated-badge', 'Gated repository: access may require approval'));
  }
  button.append(formats);

  item.append(button);
  if (options.onPreview) {
    button.addEventListener('click', () => options.onPreview(repoId));
  }
  return item;
}

/**
 * Render a ``GET /api/remote/model`` preview: pinned commit, files and sizes,
 * formats, architecture summary (including MoE expert counts) and whether a
 * chat template is present.
 */
export function renderRepoPreview(container, payload) {
  if (!container) return null;
  container.replaceChildren();
  container.classList.add('remote-preview-card');

  if (payload && payload.error) {
    return renderError(container, payload.error);
  }
  if (!payload) {
    container.append(emptyState('Select a repository to preview it.', 'remote-empty'));
    return container;
  }

  const repoId = String(payload.repo_id || '');
  const head = el('div', 'remote-preview-head');
  head.append(el('h3', 'remote-preview-repo', repoId || 'Repository preview'));
  if (payload.revision) head.append(el('span', 'remote-muted', 'revision ' + payload.revision));

  const commit = el('span', 'remote-commit');
  commit.append(el('span', 'remote-commit-label', 'commit '));
  const commitCode = el('code', 'remote-commit-sha', shortSha(payload.commit_sha));
  if (payload.commit_sha) commitCode.title = String(payload.commit_sha);
  commit.append(commitCode);
  head.append(commit);
  container.append(head);

  const summary = el('div', 'remote-preview-summary');
  const formats = el('span', 'remote-result-formats');
  const formatList = asArray(payload.formats);
  if (formatList.length) {
    for (const format of formatList) {
      formats.append(
        badge(
          String(format).toUpperCase(),
          'remote-format-badge remote-format-' + String(format).toLowerCase(),
          'Format: ' + format
        )
      );
    }
  } else {
    formats.append(el('span', 'remote-muted', 'formats unknown'));
  }
  summary.append(formats);

  const templatePresent = payload.chat_template_present === true;
  summary.append(
    badge(
      templatePresent ? 'CHAT TEMPLATE PRESENT' : 'NO CHAT TEMPLATE',
      templatePresent ? 'remote-template-present' : 'remote-template-absent',
      'Chat template: ' + (templatePresent ? 'present' : 'not found')
    )
  );
  if (isNum(payload.estimated_params)) {
    summary.append(
      badge(
        formatCount(payload.estimated_params) + ' params',
        'remote-param-badge',
        'Estimated parameters: ' + formatInt(payload.estimated_params)
      )
    );
  }
  container.append(summary);

  container.append(architectureBlock(payload.architecture || {}));
  container.append(fileBlock(asArray(payload.files)));
  return container;
}

function architectureBlock(architecture) {
  const box = el('div', 'remote-architecture');
  box.append(el('h4', 'remote-subheading', 'Architecture'));

  const arch = architecture && typeof architecture === 'object' ? architecture : {};
  const architectures = asArray(arch.architectures);
  const rows = [
    ['Model type', arch.model_type],
    ['Class', architectures.length ? architectures.join(', ') : null],
    ['Layers', isNum(arch.num_hidden_layers) ? formatInt(arch.num_hidden_layers) : null],
    ['Hidden size', isNum(arch.hidden_size) ? formatInt(arch.hidden_size) : null],
    ['Attention heads', isNum(arch.num_attention_heads) ? formatInt(arch.num_attention_heads) : null],
    ['KV heads', isNum(arch.num_key_value_heads) ? formatInt(arch.num_key_value_heads) : null],
    ['Vocab size', isNum(arch.vocab_size) ? formatInt(arch.vocab_size) : null],
    [
      'Max positions',
      isNum(arch.max_position_embeddings) ? formatInt(arch.max_position_embeddings) : null,
    ],
    [
      'Tied embeddings',
      typeof arch.tie_word_embeddings === 'boolean'
        ? arch.tie_word_embeddings
          ? 'yes'
          : 'no'
        : null,
    ],
  ];
  box.append(definitionRows(rows, 'remote-architecture-list'));

  const moe = moeSummary(arch);
  if (moe) {
    const moeBox = el('p', 'remote-moe-summary');
    moeBox.append(el('strong', 'remote-moe-label', 'MoE experts: '));
    moeBox.append(document.createTextNode(moe));
    box.append(moeBox);
  }

  const unrecognized = asArray(arch.unrecognized_config_keys);
  if (unrecognized.length) {
    box.append(
      el(
        'p',
        'remote-muted remote-unrecognized',
        'Unrecognized config keys: ' + unrecognized.join(', ')
      )
    );
  }
  return box;
}

function moeSummary(architecture) {
  const arch = architecture || {};
  const moe = arch.moe && typeof arch.moe === 'object' ? arch.moe : arch;
  const count = firstNumber(
    moe.num_experts,
    moe.n_routed_experts,
    moe.num_local_experts,
    moe.expert_count
  );
  if (!isNum(count)) return null;
  const topK = firstNumber(
    moe.num_experts_per_tok,
    moe.top_k_experts,
    moe.moe_top_k,
    arch.num_experts_per_tok
  );
  const shared = firstNumber(
    moe.num_shared_experts,
    moe.n_shared_experts,
    arch.num_shared_experts
  );
  const pieces = [formatInt(count) + ' experts'];
  if (isNum(topK)) pieces.push('top-' + formatInt(topK));
  if (isNum(shared)) pieces.push(formatInt(shared) + ' shared');
  if (isNum(moe.moe_layer_count)) pieces.push(formatInt(moe.moe_layer_count) + ' MoE layers');
  return pieces.join(' · ');
}

function firstNumber(...values) {
  for (const value of values) {
    if (isNum(value)) return value;
  }
  return null;
}

function fileBlock(files) {
  const box = el('div', 'remote-files');
  box.append(el('h4', 'remote-subheading', 'Files'));
  if (!files.length) {
    box.append(el('p', 'remote-muted', 'No file list was returned for this revision.'));
    return box;
  }

  const wrap = el('div', 'remote-file-table-wrap');
  const table = el('table', 'remote-file-table');
  table.append(el('caption', 'visually-hidden', 'Repository files and sizes'));
  const thead = el('thead');
  const headRow = el('tr');
  for (const label of ['Path', 'Size', 'LFS SHA-256']) {
    const th = el('th', '', label);
    th.setAttribute('scope', 'col');
    headRow.append(th);
  }
  thead.append(headRow);
  table.append(thead);

  const tbody = el('tbody');
  for (const file of files) {
    if (!file) continue;
    const row = el('tr', 'remote-file-row');
    row.append(el('td', 'remote-file-path', file.path || '—'));
    row.append(el('td', 'remote-file-size', formatBytes(file.size)));
    const sha = el('td', 'remote-file-sha', file.lfs_sha256 ? shortSha(file.lfs_sha256) : '—');
    if (file.lfs_sha256) {
      const code = el('code', 'remote-sha-code', shortSha(file.lfs_sha256));
      code.title = String(file.lfs_sha256);
      sha.replaceChildren(code);
    }
    row.append(sha);
    tbody.append(row);
  }
  table.append(tbody);
  wrap.append(table);
  box.append(wrap);
  return box;
}

/**
 * Render a ``POST /api/remote/estimate`` payload: prompt and token counts,
 * transfer budget, estimated cost and the pricing source used.
 */
export function renderEstimate(container, payload) {
  if (!container) return null;
  container.replaceChildren();
  container.classList.add('remote-estimate-card');

  if (payload && payload.error) {
    return renderError(container, payload.error);
  }
  if (!payload) {
    container.append(emptyState('Run Estimate to see prompts, tokens and cost.', 'remote-empty'));
    return container;
  }

  container.append(el('h3', 'remote-estimate-title', 'Dry-run estimate'));
  const grid = el('div', 'remote-estimate-grid');
  grid.append(
    estimateTile('Prompts', formatInt(payload.prompts)),
    estimateTile('Input tokens', formatInt(payload.input_tokens)),
    estimateTile('Output tokens', formatInt(payload.output_tokens)),
    estimateTile('Transfer budget', formatBytes(payload.transfer_budget_bytes)),
    estimateTile('Est. cost', formatUsd(payload.est_cost_usd)),
    estimateTile('Pricing source', payload.pricing_source || 'not supplied')
  );
  container.append(grid);
  container.append(
    el(
      'p',
      'remote-help remote-estimate-note',
      'Estimate only: this request does not call the provider. The paid API tier only runs after Fetch.'
    )
  );
  return container;
}

function estimateTile(label, value) {
  const tile = el('div', 'remote-estimate-tile');
  tile.append(el('span', 'remote-estimate-label', label));
  tile.append(el('span', 'remote-estimate-value', value));
  return tile;
}

/**
 * Render a ``GET /api/remote/jobs/<id>`` payload: status, phase, progress bar,
 * byte / request counters, log tail, cancel control and, on success, the
 * "Open atlas" button.
 */
export function renderJob(container, payload, handlers) {
  if (!container) return null;
  container.replaceChildren();
  container.classList.add('remote-job-card');
  const callbacks = handlers || {};

  if (!payload) {
    container.append(emptyState('No fetch job yet. Choose a repo and start Fetch.', 'remote-empty'));
    return container;
  }

  const status = String(payload.status || 'queued').toLowerCase();
  const head = el('div', 'remote-job-head');
  head.append(el('h3', 'remote-job-title', 'Fetch job'));
  head.append(
    badge(
      statusLabel(status),
      'remote-job-status remote-status-' + status,
      'Job status: ' + statusLabel(status)
    )
  );
  if (payload.job_id) head.append(el('code', 'remote-job-id', payload.job_id));
  container.append(head);

  const pct = progressPercent(payload.progress);
  const bar = el('div', 'remote-progress');
  bar.id = 'remote-progress';
  bar.setAttribute('role', 'progressbar');
  bar.setAttribute('aria-label', 'Fetch job progress');
  bar.setAttribute('aria-valuemin', '0');
  bar.setAttribute('aria-valuemax', '100');
  bar.setAttribute('aria-valuenow', String(Math.round(pct)));
  bar.setAttribute('aria-valuetext', statusLabel(status) + ' ' + Math.round(pct) + '%');
  const fill = el('div', 'remote-progress-bar');
  fill.style.width = pct + '%';
  bar.append(fill);
  container.append(bar);

  const stats = el('div', 'remote-job-stats');
  stats.append(
    jobStat('Status', statusLabel(status)),
    jobStat('Phase', payload.phase || '—'),
    jobStat('Progress', Math.round(pct) + '%'),
    jobStat('Bytes transferred', formatBytes(payload.bytes_transferred)),
    jobStat('Requests', formatInt(payload.requests))
  );
  container.append(stats);

  if (payload.error) {
    const error = el('p', 'remote-error remote-job-error', payload.error);
    error.setAttribute('role', 'alert');
    container.append(error);
  }

  container.append(logBlock(asArray(payload.log)));

  const actions = el('div', 'remote-job-actions');
  if (status === 'queued' || status === 'running' || status === 'cancelling') {
    const cancel = el('button', 'btn remote-cancel-button', 'Cancel');
    cancel.type = 'button';
    cancel.id = 'remote-cancel-button';
    cancel.setAttribute('aria-label', 'Cancel fetch job');
    if (status === 'cancelling') cancel.disabled = true;
    if (typeof callbacks.onCancel === 'function') {
      cancel.addEventListener('click', () => callbacks.onCancel(payload));
    }
    actions.append(cancel);
  }

  const result = payload.result && typeof payload.result === 'object' ? payload.result : null;
  if (status === 'done' && result) {
    if (result.db_path) {
      actions.append(el('code', 'remote-result-path', String(result.db_path)));
    }
    const open = el('button', 'btn remote-open-atlas', 'Open atlas');
    open.type = 'button';
    open.id = 'remote-open-atlas';
    open.setAttribute('data-model-id', String(result.model_id || ''));
    open.setAttribute('aria-label', 'Open the fetched atlas in Model Sheet');
    if (typeof callbacks.onOpenAtlas === 'function') {
      open.addEventListener('click', () => callbacks.onOpenAtlas(String(result.model_id || '')));
    }
    actions.append(open);
  }
  if (actions.childNodes.length) container.append(actions);
  return container;
}

function jobStat(label, value) {
  const item = el('div', 'remote-job-stat');
  item.append(el('span', 'remote-job-stat-label', label));
  item.append(el('span', 'remote-job-stat-value', value));
  return item;
}

function logBlock(lines) {
  const box = el('div', 'remote-log-box');
  box.append(el('h4', 'remote-subheading', 'Log tail'));
  if (!lines.length) {
    box.append(el('p', 'remote-muted', 'No log lines yet.'));
    return box;
  }
  const list = el('ol', 'remote-log');
  list.setAttribute('aria-label', 'Fetch job log tail');
  for (const line of lines.slice(-8)) {
    list.append(el('li', 'remote-log-line', line));
  }
  box.append(list);
  return box;
}

/**
 * Explicit unavailable state. Used for a missing route (404), a backend that
 * is not deployed yet, or a malformed payload.
 */
export function renderUnavailable(container, detail) {
  if (!container) return null;
  container.replaceChildren();
  container.classList.add('remote-panel-root');
  const notice = el('div', 'remote-unavailable');
  notice.id = 'remote-unavailable';
  notice.setAttribute('role', 'status');
  notice.setAttribute('data-remote-unavailable', 'true');
  notice.append(
    el('h3', 'remote-unavailable-title', 'Remote models unavailable'),
    el(
      'p',
      'remote-unavailable-note',
      detail ||
        'The remote model routes are not deployed yet. Search, preview, estimate and fetch will ' +
          'appear here once the backend is available; the rest of the sheet is unaffected.'
    )
  );
  container.append(notice);
  return container;
}

/** Error state for a failed remote request. */
export function renderError(container, message, detail) {
  if (!container) return null;
  container.replaceChildren();
  const box = el('div', 'remote-error');
  box.id = 'remote-error';
  box.setAttribute('role', 'alert');
  box.append(el('h3', 'remote-error-title', 'Remote request failed'));
  box.append(el('p', 'remote-error-message', message || 'The remote request failed.'));
  if (detail) box.append(el('p', 'remote-error-detail', detail));
  container.append(box);
  return container;
}

/* --------------------------------------------------------------------------
 * Panel construction
 * ----------------------------------------------------------------------- */

function createPanel(container, ctx) {
  container.replaceChildren();
  container.classList.add('remote-panel-root');
  container.setAttribute('data-remote-root', 'true');

  const searchSection = el('section', 'remote-section remote-search-section');
  searchSection.setAttribute('aria-labelledby', 'remote-search-title');
  searchSection.append(
    sectionTitle(
      'remote-search-title',
      'Search Hugging Face',
      'Find a repository by id, author or model name. Searches are proxied by the local server.'
    )
  );

  const searchRow = el('div', 'remote-search');
  const searchLabel = el('label', 'visually-hidden', 'Search Hugging Face models');
  searchLabel.setAttribute('for', 'remote-search-input');
  const searchInput = el('input', 'remote-search-input');
  searchInput.type = 'search';
  searchInput.id = 'remote-search-input';
  searchInput.placeholder = 'e.g. deepseek-ai/DeepSeek-V4.1-Flash-1017';
  searchInput.autocomplete = 'off';
  searchInput.spellcheck = false;
  searchInput.setAttribute('aria-describedby', 'remote-search-help');
  const searchButton = el('button', 'btn remote-search-button', 'Search');
  searchButton.type = 'button';
  searchButton.id = 'remote-search-button';
  searchRow.append(searchLabel, searchInput, searchButton);

  const searchHelp = el(
    'p',
    'remote-help',
    'Search runs through the local Model Sheet server. Results are not fetched by the browser.'
  );
  searchHelp.id = 'remote-search-help';

  const searchStatus = el('p', 'remote-status');
  searchStatus.id = 'remote-search-status';
  searchStatus.setAttribute('role', 'status');
  searchStatus.setAttribute('aria-live', 'polite');

  const results = el('div', 'remote-results');
  results.id = 'remote-search-results';
  results.setAttribute('aria-label', 'Remote search results');
  results.setAttribute('aria-live', 'polite');

  searchSection.append(searchRow, searchHelp, searchStatus, results);

  const previewSection = el('section', 'remote-section remote-preview-section');
  previewSection.setAttribute('aria-labelledby', 'remote-preview-title');
  previewSection.append(
    sectionTitle(
      'remote-preview-title',
      'Repository preview',
      'Pinned commit, files and sizes, formats, architecture and chat-template presence.'
    )
  );
  const preview = el('div', 'remote-preview');
  preview.id = 'remote-preview';
  preview.append(emptyState('Select a search result to preview it.', 'remote-empty'));
  previewSection.append(preview);

  const configSection = el('section', 'remote-section remote-config-section');
  configSection.setAttribute('aria-labelledby', 'remote-config-title');
  configSection.append(
    sectionTitle(
      'remote-config-title',
      'Tiers, provider and budget',
      'Choose one or more tiers. API keys are never entered in the browser.'
    )
  );

  const selectedRepo = el('p', 'remote-selected-repo');
  selectedRepo.id = 'remote-selected-repo';
  selectedRepo.setAttribute('aria-live', 'polite');
  selectedRepo.textContent = 'No repository selected.';

  const fieldset = el('fieldset', 'remote-tiers');
  fieldset.append(el('legend', 'remote-tiers-legend', 'Probe tiers'));
  const tierInputs = {};
  for (const tier of TIERS) {
    const label = el('label', 'remote-tier');
    label.setAttribute('for', 'remote-tier-' + tier.id);
    const input = el('input', 'remote-tier-checkbox');
    input.type = 'checkbox';
    input.id = 'remote-tier-' + tier.id;
    input.value = tier.id;
    input.dataset.tier = tier.id;
    input.checked = tier.id !== 'api';
    input.setAttribute('aria-describedby', 'remote-tier-' + tier.id + '-desc');
    const text = el('span', 'remote-tier-text');
    text.append(el('span', 'remote-tier-label', tier.label));
    const description = el('span', 'remote-tier-description', tier.description);
    description.id = 'remote-tier-' + tier.id + '-desc';
    text.append(description);
    label.append(input, text);
    fieldset.append(label);
    tierInputs[tier.id] = input;
  }

  const apiFields = el('div', 'remote-api-fields');
  apiFields.id = 'remote-api-fields';
  apiFields.hidden = true;

  const endpointField = textField(
    'remote-endpoint',
    'Endpoint URL',
    DEFAULT_ENDPOINT,
    'OpenAI-compatible endpoint the server calls.'
  );
  const modelField = textField(
    'remote-model',
    'Model name',
    DEFAULT_MODEL,
    'Model identifier sent to the endpoint.'
  );
  const keyField = textField(
    'remote-api-key-env',
    'API key environment variable name (the key itself is never entered here)',
    DEFAULT_API_KEY_ENV,
    'The server reads this environment variable. The key itself is never entered or sent by the browser.'
  );
  keyField.input.setAttribute('aria-describedby', 'remote-api-key-help');
  const keyHelp = el(
    'p',
    'remote-help remote-api-key-help',
    'Enter only the environment variable name, for example DEEPSEEK_API_KEY. ' +
      'The key itself stays in the server environment and is never entered here.'
  );
  keyHelp.id = 'remote-api-key-help';
  apiFields.append(
    endpointField.label,
    modelField.label,
    keyField.label,
    keyHelp,
    el(
      'p',
      'remote-help',
      'Any OpenAI-compatible endpoint works. The browser never contacts the provider directly.'
    )
  );

  const maxCtxRow = el('div', 'remote-field remote-max-ctx-row');
  const maxCtxLabel = el('label', 'remote-field-label', 'Max context tokens');
  maxCtxLabel.setAttribute('for', 'remote-max-ctx');
  const maxCtx = el('select', 'remote-select');
  maxCtx.id = 'remote-max-ctx';
  maxCtx.setAttribute('aria-label', 'Maximum context window for API probes');
  for (const optionValue of MAX_CTX_OPTIONS) {
    const option = el('option', '', String(optionValue));
    option.value = String(optionValue);
    if (optionValue === DEFAULT_MAX_CTX) option.selected = true;
    maxCtx.append(option);
  }
  maxCtxRow.append(maxCtxLabel, maxCtx);

  const actions = el('div', 'remote-actions');
  const estimateButton = el('button', 'btn remote-estimate-button', 'Estimate');
  estimateButton.type = 'button';
  estimateButton.id = 'remote-estimate-button';
  estimateButton.setAttribute('aria-label', 'Estimate prompts, tokens and cost');
  const fetchButton = el('button', 'btn remote-fetch-button', 'Fetch');
  fetchButton.type = 'button';
  fetchButton.id = 'remote-fetch-button';
  fetchButton.setAttribute('aria-label', 'Start fetching the selected repository');
  actions.append(estimateButton, fetchButton);

  const configStatus = el('p', 'remote-status');
  configStatus.id = 'remote-config-status';
  configStatus.setAttribute('role', 'status');
  configStatus.setAttribute('aria-live', 'polite');

  const estimate = el('div', 'remote-estimate');
  estimate.id = 'remote-estimate';

  configSection.append(
    selectedRepo,
    fieldset,
    apiFields,
    maxCtxRow,
    actions,
    configStatus,
    estimate
  );

  const jobSection = el('section', 'remote-section remote-job-section');
  jobSection.setAttribute('aria-labelledby', 'remote-job-heading');
  jobSection.append(
    sectionTitle(
      'remote-job-heading',
      'Fetch job',
      'Progress, phase, transfer counters and the server log, polled once per second.'
    )
  );
  const job = el('div', 'remote-job');
  job.id = 'remote-job';
  job.setAttribute('aria-live', 'polite');
  job.append(emptyState('No fetch job yet. Choose a repo and start Fetch.', 'remote-empty'));
  jobSection.append(job);

  container.append(searchSection, previewSection, configSection, jobSection);

  return {
    container,
    searchInput,
    searchButton,
    searchStatus,
    results,
    preview,
    selectedRepo,
    tiers: fieldset,
    tierInputs,
    apiFields,
    endpoint: endpointField.input,
    model: modelField.input,
    apiKeyEnv: keyField.input,
    maxCtx,
    estimateButton,
    fetchButton,
    configStatus,
    estimate,
    job,
    ctx,
  };
}

function textField(id, labelText, value, helpText) {
  const label = el('label', 'remote-field');
  label.setAttribute('for', id);
  label.append(el('span', 'remote-field-label', labelText));
  const input = el('input', 'remote-input');
  input.type = 'text';
  input.id = id;
  input.value = value;
  input.autocomplete = 'off';
  input.spellcheck = false;
  label.append(input);
  if (helpText) label.append(el('span', 'remote-field-help', helpText));
  return { label, input };
}

/* --------------------------------------------------------------------------
 * Requests and polling
 * ----------------------------------------------------------------------- */

async function readJson(response) {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

function wirePanel(refs) {
  const { ctx } = refs;

  const runDebouncedSearch = () => {
    if (ctx.state.searchTimer) {
      clearTimeout(ctx.state.searchTimer);
      ctx.state.searchTimer = null;
    }
    ctx.state.searchTimer = setTimeout(() => {
      ctx.state.searchTimer = null;
      runSearch(refs, refs.searchInput.value);
    }, SEARCH_DEBOUNCE_MS);
  };

  refs.searchInput.addEventListener('input', runDebouncedSearch);
  refs.searchInput.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    if (ctx.state.searchTimer) {
      clearTimeout(ctx.state.searchTimer);
      ctx.state.searchTimer = null;
    }
    runSearch(refs, refs.searchInput.value);
  });
  refs.searchButton.addEventListener('click', () => {
    if (ctx.state.searchTimer) {
      clearTimeout(ctx.state.searchTimer);
      ctx.state.searchTimer = null;
    }
    runSearch(refs, refs.searchInput.value);
  });

  refs.results.addEventListener('click', (event) => {
    const button = closestFrom(event.target, '[data-action="preview"]');
    if (!button) return;
    loadPreview(refs, button.getAttribute('data-repo-id'));
  });

  refs.selectedRepo.textContent = 'No repository selected.';

  for (const id of Object.keys(refs.tierInputs)) {
    refs.tierInputs[id].addEventListener('change', () => syncApiFields(refs));
  }
  syncApiFields(refs);

  refs.estimateButton.addEventListener('click', () => runEstimate(refs));
  refs.fetchButton.addEventListener('click', () => startFetch(refs));
}

function closestFrom(target, selector) {
  if (!target) return null;
  if (typeof target.closest === 'function') return target.closest(selector);
  return null;
}

function syncApiFields(refs) {
  const apiTier = refs.tierInputs && refs.tierInputs.api;
  const enabled = Boolean(apiTier && apiTier.checked);
  refs.apiFields.hidden = !enabled;
  if (enabled) {
    refs.apiFields.removeAttribute('aria-hidden');
  } else {
    refs.apiFields.setAttribute('aria-hidden', 'true');
  }
}

function selectedTiers(refs) {
  const tiers = [];
  for (const id of Object.keys(refs.tierInputs)) {
    if (refs.tierInputs[id].checked) tiers.push(id);
  }
  return tiers;
}

function providerConfig(refs) {
  return {
    repo: refs.ctx.state.repo || '',
    revision: 'main',
    tiers: selectedTiers(refs),
    endpoint: (refs.endpoint.value || DEFAULT_ENDPOINT).trim(),
    model: (refs.model.value || DEFAULT_MODEL).trim(),
    max_ctx: Number(refs.maxCtx.value) || DEFAULT_MAX_CTX,
  };
}

function updateSelectedRepo(refs, repoId) {
  refs.selectedRepo.textContent = repoId
    ? 'Selected repository: ' + repoId
    : 'No repository selected.';
}

function setStatus(node, text) {
  if (node) node.textContent = text || '';
}

async function runSearch(refs, rawQuery) {
  const query = String(rawQuery || '').trim();
  const { ctx } = refs;
  if (!query) {
    setStatus(refs.searchStatus, 'Enter a search term first.');
    return;
  }
  const sequence = (ctx.state.searchSeq || 0) + 1;
  ctx.state.searchSeq = sequence;
  setStatus(refs.searchStatus, 'Searching Hugging Face…');
  try {
    const response = await ctx.fetcher(
      REMOTE_API + '/search?q=' + encodeURIComponent(query) + '&limit=' + RESULT_LIMIT,
      { cache: 'no-store', headers: { Accept: 'application/json' } }
    );
    if (sequence !== ctx.state.searchSeq) return;
    if (response.status === 404) {
      setStatus(refs.searchStatus, 'Remote search is not available yet.');
      renderUnavailable(refs.results, 'The remote search route returned 404.');
      return;
    }
    const payload = await readJson(response);
    if (!response.ok) {
      renderError(
        refs.results,
        (payload && payload.error) || 'Search failed with HTTP ' + response.status
      );
      setStatus(refs.searchStatus, 'Search failed.');
      return;
    }
    renderSearchResults(refs.results, payload, {
      onPreview: (repoId) => loadPreview(refs, repoId),
    });
    const count = payload && Array.isArray(payload.results) ? payload.results.length : 0;
    setStatus(refs.searchStatus, 'Found ' + count + ' repositor' + (count === 1 ? 'y' : 'ies') + '.');
  } catch (error) {
    if (sequence !== ctx.state.searchSeq) return;
    renderError(refs.results, error && error.message ? error.message : 'Search failed.');
    setStatus(refs.searchStatus, 'Search failed.');
  }
}

async function loadPreview(refs, repoId) {
  const repo = String(repoId || '').trim();
  if (!repo) return;
  refs.ctx.state.repo = repo;
  updateSelectedRepo(refs, repo);
  setStatus(refs.searchStatus, 'Loading preview for ' + repo + '…');
  try {
    const response = await refs.ctx.fetcher(
      REMOTE_API + '/model?repo=' + encodeURIComponent(repo) + '&revision=main',
      { cache: 'no-store', headers: { Accept: 'application/json' } }
    );
    if (response.status === 404) {
      renderUnavailable(refs.preview, 'The remote model preview route returned 404.');
      setStatus(refs.searchStatus, 'Preview unavailable.');
      return;
    }
    const payload = await readJson(response);
    if (!response.ok) {
      renderError(
        refs.preview,
        (payload && payload.error) || 'Preview failed with HTTP ' + response.status
      );
      setStatus(refs.searchStatus, 'Preview failed.');
      return;
    }
    renderRepoPreview(refs.preview, payload);
    setStatus(refs.searchStatus, 'Preview loaded for ' + repo + '.');
  } catch (error) {
    renderError(refs.preview, error && error.message ? error.message : 'Preview failed.');
    setStatus(refs.searchStatus, 'Preview failed.');
  }
}

async function runEstimate(refs) {
  const config = providerConfig(refs);
  if (!config.repo) {
    setStatus(refs.configStatus, 'Select a repository before estimating.');
    return;
  }
  if (!config.tiers.length) {
    setStatus(refs.configStatus, 'Choose at least one tier.');
    return;
  }
  setStatus(refs.configStatus, 'Estimating prompts, tokens and transfer…');
  try {
    const response = await refs.ctx.fetcher(REMOTE_API + '/estimate', {
      method: 'POST',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(config),
    });
    if (response.status === 404) {
      renderUnavailable(refs.estimate, 'The remote estimate route returned 404.');
      setStatus(refs.configStatus, 'Estimate unavailable.');
      return;
    }
    const payload = await readJson(response);
    if (!response.ok) {
      renderError(
        refs.estimate,
        (payload && payload.error) || 'Estimate failed with HTTP ' + response.status
      );
      setStatus(refs.configStatus, 'Estimate failed.');
      return;
    }
    renderEstimate(refs.estimate, payload);
    setStatus(refs.configStatus, 'Estimate ready. No API calls have been made.');
  } catch (error) {
    renderError(refs.estimate, error && error.message ? error.message : 'Estimate failed.');
    setStatus(refs.configStatus, 'Estimate failed.');
  }
}

async function startFetch(refs) {
  const config = providerConfig(refs);
  if (!config.repo) {
    setStatus(refs.configStatus, 'Select a repository before fetching.');
    return;
  }
  if (!config.tiers.length) {
    setStatus(refs.configStatus, 'Choose at least one tier.');
    return;
  }
  const body = Object.assign({}, config, {
    api_key_env: (refs.apiKeyEnv.value || DEFAULT_API_KEY_ENV).trim(),
    concurrency: 4,
  });
  setStatus(refs.configStatus, 'Starting fetch job…');
  try {
    const response = await refs.ctx.fetcher(REMOTE_API + '/fetch', {
      method: 'POST',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
    });
    if (response.status === 404) {
      renderUnavailable(refs.job, 'The remote fetch route returned 404.');
      setStatus(refs.configStatus, 'Fetch unavailable.');
      return;
    }
    const payload = await readJson(response);
    if (!response.ok) {
      renderError(
        refs.job,
        (payload && payload.error) || 'Fetch failed with HTTP ' + response.status
      );
      setStatus(refs.configStatus, 'Fetch failed.');
      return;
    }
    const jobId = payload && (payload.job_id || (payload.job && payload.job.job_id));
    if (!jobId) {
      renderError(refs.job, 'The fetch route did not return a job id.');
      setStatus(refs.configStatus, 'Fetch failed.');
      return;
    }
    setStatus(refs.configStatus, 'Fetch job started: ' + jobId);
    startPolling(refs, String(jobId));
  } catch (error) {
    renderError(refs.job, error && error.message ? error.message : 'Fetch failed.');
    setStatus(refs.configStatus, 'Fetch failed.');
  }
}

function startPolling(refs, jobId) {
  const state = refs.ctx.state;
  stopPolling(state);
  state.jobId = jobId;
  state.pollTimer = setInterval(() => pollJob(refs, jobId), JOB_POLL_MS);
  pollJob(refs, jobId);
}

function stopPolling(state) {
  if (state.pollTimer) {
    clearInterval(state.pollTimer);
    state.pollTimer = null;
  }
}

async function pollJob(refs, jobId) {
  if (refs.ctx.state.jobId !== jobId) return;
  try {
    const response = await refs.ctx.fetcher(
      REMOTE_API + '/jobs/' + encodeURIComponent(jobId),
      { cache: 'no-store', headers: { Accept: 'application/json' } }
    );
    if (refs.ctx.state.jobId !== jobId) return;
    if (response.status === 404) {
      stopPolling(refs.ctx.state);
      renderUnavailable(refs.job, 'The remote job route returned 404.');
      return;
    }
    const payload = await readJson(response);
    if (!response.ok) {
      stopPolling(refs.ctx.state);
      renderError(
        refs.job,
        (payload && payload.error) || 'Job polling failed with HTTP ' + response.status
      );
      return;
    }
    const status = payload && payload.status ? String(payload.status).toLowerCase() : '';
    renderJob(refs.job, payload, {
      onCancel: () => cancelJob(refs, jobId),
      onOpenAtlas: (modelId) => openAtlas(refs, modelId),
    });
    if (status === 'done' || status === 'failed' || status === 'cancelled') {
      stopPolling(refs.ctx.state);
    }
  } catch (error) {
    stopPolling(refs.ctx.state);
    renderError(refs.job, error && error.message ? error.message : 'Job polling failed.');
  }
}

async function cancelJob(refs, jobId) {
  setStatus(refs.configStatus, 'Cancelling fetch job…');
  try {
    const response = await refs.ctx.fetcher(
      REMOTE_API + '/jobs/' + encodeURIComponent(jobId) + '/cancel',
      {
        method: 'POST',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({}),
      }
    );
    if (response.status === 404) {
      renderUnavailable(refs.job, 'The remote cancel route returned 404.');
      return;
    }
    const payload = await readJson(response);
    if (!response.ok) {
      renderError(
        refs.job,
        (payload && payload.error) || 'Cancel failed with HTTP ' + response.status
      );
      return;
    }
    if (payload) {
      renderJob(refs.job, payload, {
        onCancel: () => cancelJob(refs, jobId),
        onOpenAtlas: (modelId) => openAtlas(refs, modelId),
      });
    }
    pollJob(refs, jobId);
  } catch (error) {
    renderError(refs.job, error && error.message ? error.message : 'Cancel failed.');
  }
}

async function openAtlas(refs, modelId) {
  const id = String(modelId || '').trim();
  if (!id) {
    setStatus(refs.configStatus, 'The job did not report a model id.');
    return;
  }
  const onOpen = refs.ctx.options && refs.ctx.options.onOpenAtlas;
  if (typeof onOpen === 'function') {
    try {
      await onOpen(id);
      setStatus(refs.configStatus, 'Opening atlas ' + id + '…');
      return;
    } catch (error) {
      setStatus(
        refs.configStatus,
        error && error.message ? error.message : 'Could not open the atlas.'
      );
      return;
    }
  }
  try {
    const response = await refs.ctx.fetcher('/api/models/select', {
      method: 'POST',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ id }),
    });
    const payload = await readJson(response);
    if (!response.ok) {
      setStatus(
        refs.configStatus,
        (payload && payload.error) || 'Could not open the atlas (HTTP ' + response.status + ').'
      );
      return;
    }
    setStatus(refs.configStatus, 'Opening atlas ' + id + '…');
    if (typeof window !== 'undefined' && window.location && window.location.reload) {
      window.location.reload();
    }
  } catch (error) {
    setStatus(refs.configStatus, error && error.message ? error.message : 'Could not open the atlas.');
  }
}

/* --------------------------------------------------------------------------
 * Public entry point
 * ----------------------------------------------------------------------- */

/**
 * Build and wire the Remote Models panel.
 *
 * @param {HTMLElement|string} root Target element or its id. Defaults to
 *   ``remote-panel-content``.
 * @param {object} [options]
 *   ``fetch``      inject a same-origin fetch implementation (tests);
 *   ``onOpenAtlas`` callback used by the shell to select the finished atlas;
 *   ``unavailable`` string to force the unavailable state.
 * @returns {HTMLElement|null} The panel container, or null when it is absent.
 */
export function initRemote(root, options) {
  const target = root === undefined || root === null ? DEFAULT_ROOT_ID : root;
  const container =
    typeof target === 'string' ? byId(target) : target && target.nodeType ? target : null;
  if (!container) return null;

  const opts = options || {};
  if (opts.unavailable) return renderUnavailable(container, String(opts.unavailable));

  if (container.dataset && container.dataset.remoteWired === 'true') return container;

  const fetcher =
    typeof opts.fetch === 'function'
      ? opts.fetch
      : typeof fetch === 'function'
        ? // Called later as ctx.fetcher(...); an unbound window.fetch throws
          // "Illegal invocation" in browsers.
          (...args) => fetch(...args)
        : null;
  if (!fetcher) {
    return renderUnavailable(
      container,
      'This browser cannot request remote models. Open the sheet from the local server.'
    );
  }

  const ctx = {
    options: opts,
    fetcher,
    state: {
      repo: '',
      searchTimer: null,
      searchSeq: 0,
      jobId: '',
      pollTimer: null,
    },
  };
  const refs = createPanel(container, ctx);
  if (container.dataset) container.dataset.remoteWired = 'true';
  wirePanel(refs);
  return container;
}
