# Model Sheet: A Measured Map of a Small Language Model

Max

[View this project online](https://max-git-alt.github.io/cart253/final/prototype/)

![Screenshot of the Model Sheet prototype](../../screenshots/final/prototype-screenshot.png)

## Description

Model Sheet is an interactive sheet for Qwen2.5-3B-Instruct. It shows the model from several angles — architecture, operator slice, reliability envelope, activation trace, competency edge, signed poles, observations, and mechanism hypotheses — and marks every claim as observed, interpolated, extrapolated, or unknown.

A model sheet in animation is a set of views that lets someone else draw the same character consistently. This project applies that idea to a language model. Instead of a single accuracy score or a chat window, the sheet gives the reader a collection of views:

- what the frozen model is, including SHA-256 hashes and declared omissions;
- how the operators connect in a typed slice graph;
- where the model is reliable, and where the sheet must abstain;
- what happens inside one prompt, layer by layer;
- which competency domains have a measurable behavioural edge;
- which signed neuron poles are supported, refuted, or not understood;
- which observations and mechanism hypotheses are linked to which evidence.

The published demo is recorded: it answers its own read-only API calls from the JSON in `data/`, so nothing runs live and no Python runs in the browser.

## Controls

- Use the left rail or the section tabs to move between the eleven views.
- On **Envelope & 3D Maps**, drag the canvas to orbit and scroll to zoom. The threshold slider moves the reliability gate between 40% and 90%. Use the camera presets for an isometric, equatorial, or polar view.
- On **Trace**, click a prompt to switch between the two faithful and two wrong traces. Click a layer step to select it.
- On **Observations**, filter by kind to see the pinned observations and open their provenance.
- On **Mechanisms**, compare supported, refuted, and unresolved hypotheses and follow the evidence links.
- Use **Export JSON** to download the recorded sheet bundle.
- Press `←` and `→` while the visual demo is open to move between steps.

## What is measured

| View | Source |
|---|---|
| Architecture, Overview, Slice, Layers, Integrity | Static analysis of the Q4_K_M GGUF file |
| Envelope & Maps, Observations | Probes of the Q4_K_M GGUF (11 observed cells) |
| Trace | Logit Lens traces of four prompts (two right, two wrong) |
| Competency Edge | M0–M4 on the 240-item competency suite (240 / 240 measured) |
| Poles | Pole map on six task families, prompt paths, and a correctness forecast |
| Mechanisms | Ablation tests of four hypotheses about two wrong capitals |

The research measurements were made on the bf16 Hugging Face weights on one RTX 3070 Ti (8 GB). The sheet audits the Q4_K_M file. That difference is stated in the recorded banner and in the provenance blocks.

## What is not measured

The sheet keeps its limits visible:

- 11 of 20 envelope regions are observed; 9 are unknown; the recorded sheet has 0 interpolated and 0 extrapolated regions.
- 0 competency clusters reach the p < 0.01 support threshold. The closest is p = 0.0495.
- The held-out competency edge is not computed: the model is at ceiling through the measured long-context range (all 16 long items correct, up to about 29k tokens).
- The pole meta-hypothesis is not measured because there are no offshoots to correlate.
- The sheet is a partial scientific result, not a claim that the model is fully understood.

Negative results are kept on purpose. A sheet that hides its nulls is a marketing sheet, not a record.

## Inspirations

- **Character model sheets.** The project takes the form literally: multiple views, a legend, notes, and a consistent identity across the set.
- **Instrument panels and museum labels.** A good label tells you what you are looking at, how it was made, and what it cannot tell you.
- **Goodfire, “Neural Networks Are Already Clean” (Nick Cammarata et al., 2026).** The essay's argument that internal structure can be legible, and its recursive-generalization framing, shaped the pole vocabulary and the refusal to treat a neat picture as a complete explanation.
- **Anthropic, “Towards Monosemanticity” (2023).** An early reference for the monosemanticity framing and for the difference between a feature and a story about a feature.
- **CART253.** The course's emphasis on process, weekly reflection, small starting points, and links that actually work is built into the structure of this submission.

## Attribution

- **Qwen2.5-3B-Instruct** — Qwen team, Alibaba Cloud. Released under Apache-2.0. The sheet audits a Q4_K_M GGUF conversion; the research probes were run on the bf16 weights.
- **GGUF / llama.cpp** — the quantized container format and tooling used for the audited file.
- **Goodfire, “Neural Networks Are Already Clean”** — Nick Cammarata, Curt Tigges, Tarun Gogineni, and colleagues, 2026. Inspiration and framing for the pole and recursive-generalization discussion.
- **Anthropic, “Towards Monosemanticity”** — 2023. Inspiration for the monosemanticity framing.
- **CART253 course materials** — Pippin Barr. The final-project brief, README structure, and journal requirements shaped this submission.
- **Python standard library, NumPy, PyTorch, and Lean 4** — the server, data pipeline, research probes, and formal core. The recorded demo itself needs only a static file server and a browser.
- **No third-party JavaScript libraries.** The UI, SVG graph, canvas 3D views, and trace charts are original code in `js/`.
- **Synthetic TinyGPT-6L** — the original deterministic dataset used to build the first version of the interface. It is not a real model and is labelled as synthetic wherever it appears.

## License

This project is licensed under a [Creative Commons Attribution 4.0](https://creativecommons.org/licenses/by/4.0/deed.en) license with the exception of libraries and other components with their own licenses.

## Running the prototype

The demo is a static site. From this folder:

```bash
python3 -m http.server 8000
```

Then open <http://127.0.0.1:8000/>. The page fetches its recorded JSON, so `file://` will not work. There is no build step and no external network request.
