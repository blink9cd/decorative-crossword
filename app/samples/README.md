# App contract fixtures

Data for the Dock app's tests, so the bridge contract is checked against real files rather than
prose. Cells are `[row, col]` pairs, 0-based, as in the CLI's own reports.

| File | Purpose |
| --- | --- |
| `session.json` | A `session.json` for the heart sample: its mask, its bank, one placed pin, and one free pin |
| `replies/fill-exit0.json` | Swift-to-page envelope for a conforming `fill` (crossword exit 0) |
| `replies/fill-exit1.json` | A near miss (exit 1): `conforming` false, one positioned miss, a stray warning |
| `replies/gaps.json` | A `gaps` reply: `svg` and `gaps` (`pattern`, `cells`, `new_answers`) |
| `replies/shade-word.json` | A `shade --word` reply: `svg` and `found` (`word`, `cells`) |
| `replies/refusal.json` | A crossword refusal (exit 2): no round, empty `result`, the refusal line as `report` |
| `check-manifest.txt` | What the app entry's `check-manifest` mode prints for the app's manifest |

## Session assumptions

Every default value comes from `cw_config.DEFAULTS` (30.0 and 45.0 blocked, 3 themes, 3 entries
per theme, a 30-second budget, look-ahead 500, cell 48, shade length floor 5, top 25, which is
also `gaps`'s default). A `null` stands only for an option with no default (`rows`, `cols`,
`max_two_letter`, `prefer_symmetry`, `island_letters`, `excluded_terms`, and the shade word
choices). `seed` has no default in the CLI (it is required), so the fixture uses 1.

Relative paths resolve against the project folder, and `app/samples/` is the sample project
folder, so `banks[0]` is `../../samples/heart_mask/bank.json`: the path from here to the heart
sample's bank. The mask is the heart sample's `shape.txt` without its comment line.

## Reply shapes

Each reply is `{"id", "ok": true, "reply": {"schema": 1, "action", "exit", "report", "warnings",
"result"}}`. `report` is the CLI's stdout verbatim. For the refusal it is the CLI's stderr line,
and it keeps that line's trailing newline.

- `fill` results: `rows` are the grid's row strings. `missed` is a list of `{"reason", "cells"}`
  objects: `reason` is the CLI's miss sentence, and `cells` its `[row, col]` positions, empty when
  the miss has none (a theme count, a bare pin). `strays` is a list of `[row, col]` cells.
  `featured` is a list of `{"answer", "cells"}`. `remedies` is a list of plain-language suggested
  fixes for non-conforming fills (empty on exit 0). `report_path` and `svg_path` give the
  project-relative paths of the saved report and preview SVG under `rounds/`, and
  `report_truncated` is `true` when `report` was cut to fit the bridge reply limit.
- `gaps` results: `gaps` lists every pattern group the report names, as
  `{"pattern", "cells", "new_answers"}`. `new_answers` is the count the report groups the pattern
  under (1 for "Needs one new answer", 2 for "Needs two new answers"), and a two-answer pattern is
  written as the report writes it, such as `?R + ?I`. `svg_path` and `report_path` point to the
  persisted artifacts under `.reports/`, and `report_truncated` records whether `report` was cut
  (as in `shade` replies as well).
- `svg` is the real SVG the CLI wrote. All of these were produced by the real CLI; none was
  hand-edited except the JSON wrapping.

## Commands that produced them

Run from a folder holding a copy of `samples/`, with the CLI's own script path, so the reports
carry relative paths. `$CW` stands for this repository's `decorative_crossword.py`.

```bash
# fill-exit0.json (exit 0): the heart_mask sample's own command
python "$CW" fill --bank samples/heart_mask/bank.json --out hm/grid_source.json --preview hm/preview.svg \
    --mask samples/heart_mask/shape.txt --seed 5 --min-blocked 20 --max-blocked 50 --min-entries-per-theme 2 \
    --feature PROMISE@1,5,down --empty-blocks --time-budget 0 --max-steps 50000
# fill-exit1.json (exit 1): the exit-0 grid with one lone letter, Q at row 3, column 9, set by hand
# into hm/stray_src.json, then finished with --source; the Q belongs to no entry
python "$CW" fill --bank samples/heart_mask/bank.json --source hm/stray_src.json \
    --mask samples/heart_mask/shape.txt --seed 5 --time-budget 0 --max-steps 50000 --out hm/st.json \
    --preview hm/st.svg --min-blocked 20 --max-blocked 50 --min-entries-per-theme 2
# gaps.json: every pattern group the report lists
python "$CW" gaps --source hm/grid_source.json --bank samples/heart_mask/bank.json --out hm/gaps.svg
# shade-word.json
python "$CW" shade --source hm/grid_source.json --word ROSE --out hm/shade.svg
# refusal.json (exit 2): a pin on a cell the mask forbids
python "$CW" fill --bank samples/heart_mask/bank.json --mask samples/heart_mask/shape.txt --seed 5 \
    --time-budget 0 --max-steps 50000 --out hm/ref.json --min-blocked 20 --max-blocked 50 \
    --min-entries-per-theme 2 --feature PROMISE@0,0,across
```

## Checking the manifest by hand

From the folder above this one, with any Python 3.12 or later interpreter:

```bash
python3.12 app.py --mode check-manifest
```

It exits `0` and prints exactly `samples/check-manifest.txt`: the app's name, bundle id,
install path, document kind, interpreter floor, and each action's timeout and whether it can
be canceled. The report holds no absolute path, so it reads the same on any machine. It
writes nothing, so it is safe to run anywhere; `test_app.py` runs the same command under a
temporary home and compares the two.
