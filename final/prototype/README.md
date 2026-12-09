# Model Sheet — recorded prototype

This folder is the openable prototype for the CART253 final project. It is a recorded static copy of the Model Sheet app for Qwen2.5-3B-Instruct: the page answers its own read-only API calls from the JSON in `data/`, so nothing runs live and no Python runs in the browser.

## Run it

```bash
cd final/prototype
python3 -m http.server 8000
```

Open <http://127.0.0.1:8000/>.

The page fetches its data, so `file://` will not work. There is no build step and no external network request.

## Layout

- `index.html` — the recorded demo shell and the fetch shim.
- `data/` — recorded API responses: `sheet.json`, `models.json`, `pole_map.json`, `tests-status.json`, and the 56 threshold maps in `data/maps/`.
- `static/css/` and `static/js/` — the original UI code, with no third-party libraries.

The project README is [`../../README.md`](../../README.md). The reflective journal is [`../../journal/`](../../journal/).
