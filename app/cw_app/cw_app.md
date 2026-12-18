# cw_app

The decorative crossword's JSON backend for its Dock app. The app's shell runs it once per
action; it reads one JSON request file, prints exactly one JSON envelope to stdout, and exits.
The crossword's command line is unchanged: this tool imports the crossword's own modules from
the project's `src/` and calls them, so a reply's report and a terminal run's are the same text.

## Usage

```bash
python3.12 cw_app.py --action check-mask --request request.json
```

Any Python 3.12 or later interpreter runs it; `python3.12` stands for one.

| Option | Required | Description |
| --- | --- | --- |
| `--action` | yes | One of the actions in the table below. |
| `--request` | yes | The JSON request file to read, at most 4 MiB. |

Prerequisites: Python 3.12 or later, and this folder at `app/cw_app/` in the repository: the
tool takes the crossword from the root, two levels above its own file, where
`decorative_crossword.py` must be, so the repository can be moved or renamed freely.

## Exit codes

| Exit | Meaning |
| --- | --- |
| `0` | Answered: one envelope on stdout. The crossword's own verdict is the envelope's `exit`. |
| `2` | Not answered: the request file was unreadable or malformed. One line on stderr, nothing on stdout. |

A refusal met while handling a well-formed request (a project folder that is gone, a path that
resolves outside the folder, an unreadable `session.json`) is answered, not failed: exit 0, with
envelope `exit` 2 and the reason as `report`, so the page can show it beside the action.

## The envelope

```json
{"schema": 1, "action": "check-mask", "exit": 0, "report": "the mask is good\n",
 "warnings": [], "result": {"mask_errors": []}}
```

It is printed as one line of ASCII JSON, so the bytes do not depend on the stream's encoding.
The app shell caps backend stdout at 1 MiB (1,048,576 bytes, including the trailing newline).

## Actions

| Action | Request fields | Result fields |
| --- | --- | --- |
| `new-project` | `folder` | `session` |
| `open-project` | `folder` | `session`, `rounds`, `adopted`, `mask_errors` |
| `save-session` | `folder`, `session` | `mask_errors` |
| `check-mask` | `mask` | `mask_errors` |
| `bank-answers` | `folder`, `banks` | `answers`, `themes`, `bank_errors` |
| `read-bank` | `folder`, `bank` | `text` |
| `save-bank` | `folder`, `bank`, `text` | (empty) |
| `command-line` | `folder`, `session`, optional `source_round` | `argv`, `text` |
| `fill` | `folder`, `session`, optional `source_round` | `round`, `svg`, `rows`, `conforming`, `missed`, `strays`, `featured` |
| `gaps` | `folder`, `session`, `round` | `svg`, `gaps` |
| `shade` | `folder`, `session`, `round` | `svg`, `found` |
| `preview` | `folder`, `session`, `round` | `svg` |

Every action is named in the action registry (`ACTION_NAMES` in `src/cwa_dispatch.py`), which
the app's manifest is checked against, and each has its handler there.

A `folder` is always absolute, because the tool runs in no particular working directory. A field
an action does not read is refused rather than ignored, so a misspelled one is caught.

- **`new-project`** makes `session.json` (every setting at its default) and `rounds/` in a new
  folder, or an empty existing one. A folder holding anything else is refused; Finder's
  `.DS_Store` does not count, since Finder writes one into any folder it shows.
- **`open-project`** answers `session.json`. A folder with a `shape.txt` but no `session.json`
  (one made with the command line) is adopted: its mask with every default, `adopted` true, and
  no `session.json` written until the first save. When it also holds a `grid_source.json` at
  its root and has no round yet, that grid is copied in as round 1, published whole as a fill's
  round is, with a `preview.svg` drawn by the crossword's `preview` when the grid can be drawn
  (a warning says why when it cannot). The root file stays where it is, and a grid that is a
  link leading out of the folder is not imported. An adopted session's `current_round` is the
  folder's last round. `mask_errors` lists the mask's problems as `check-mask` judges them (a
  picture past 25 cells a side, say): the folder still opens, so the operator can fix the mask.
  A picture past the cap, by its rows or its widest row, is that one problem alone, never one
  per row, so the reply stays small however many rows the file holds.
- **`save-session`** always writes `session.json`, so no edit is lost. It writes `shape.txt`
  only when the mask is drawn and has no problems; otherwise `shape.txt` stays as it was and
  `mask_errors` says why.
- **`check-mask`** judges a mask without saving: envelope exit 0 when good, 2 when not.
  `mask_errors` are `{"line", "reason"}`, the line 1-based; a fault of the whole picture (too
  large, every cell masked) has `line` null and the crossword's own wording.
- **`bank-answers`** merges the banks as `fill` merges them, for the pin picker. A bank the
  crossword refuses is answered in `bank_errors`, with exit 2.
- **`read-bank`** reads a `.json` word-bank file inside `folder` as raw UTF-8 text (even when
  currently invalid, so the operator can repair it). Paths resolving outside `folder`
  (including escaping symlinks), the project folder itself, directories, non-`.json` files,
  and reserved project files (`session.json`, `shape.txt`, `grid_source.json`, and anything
  under `rounds/`, matched case-insensitively) are refused. Files whose size or encoded
  ASCII JSON reply (including the trailing newline) exceeds the 1 MiB shell stdout limit are
  also refused before writing to stdout.
- **`save-bank`** validates `text` with `cw_json.loads` and `cw_bank.parse_bank`, then
  atomically overwrites an existing `.json` word-bank file inside `folder` subject to the
  same path checks as `read-bank`. Invalid JSON or schema errors return exit 2 without
  touching the file on disk. Validation runs on the single edited file in isolation, so a
  secondary bank referencing a theme declared only in another session bank is refused here
  even though `bank-answers`, `fill`, and `gaps` merge all session banks first.
- **`command-line`** answers the `fill` line for the next round. A session whose mask has
  problems is refused (exit 2, naming each problem): the line reads the mask from `shape.txt`,
  which only a mask without problems reaches. `argv` starts at the `fill`
  subcommand, with project paths relative to the project folder; `text` puts the interpreter
  running this backend and the crossword's entry point, both absolute, in front of it, and
  leads with `mkdir -p rounds/NNN &&`, because the crossword refuses an `--out` whose folder
  does not exist yet. **Paste `text` into a terminal opened in the project folder**: its
  relative paths are read from there. A round's `command.txt` holds the line without the
  `mkdir`.

## The run actions

`fill`, `gaps`, `shade`, and `preview` run the crossword itself. Each builds its command line from
the session (`src/cwa_argv.py`), parses it with the crossword's own parser, and calls the
subcommand's own handler in-process, with the project folder as the working directory and both
streams captured. So:

- `exit` is the crossword's exit code, and `report` its stdout, byte for byte what a terminal
  run of the same line prints. On a refusal (exit 2) `report` is what it said on stderr, and
  `result` is `{}`.
- `warnings` are the stray-letter warnings it printed on stderr, one line each.
- `result` is read from the objects the report was rendered from (the search's outcome, the gaps
  search, the shade placement), never from the report's text. Cells are `[row, col]`, from 0. The
  shapes are the ones `app/samples/replies/` fixes.

Details per action:

- **`fill`** saves the session first (`session.json` and `shape.txt`), because the line reads
  the mask from `shape.txt`; a session whose mask has problems is refused before anything runs
  or is written. The run writes into a draft folder inside `rounds/` (named `.draft-` and a
  random part, which no round's three-digit name can match), which also gets `report.txt` and
  `command.txt`, and is then renamed whole to the next `rounds/NNN/`, the last step before the
  reply. A name already taken by something that is not a round (a file named `001`) is stepped
  past, and a folder already holding round 999, the last three digits can name, is refused. A
  rename is atomic, so a run stopped partway leaves a draft, never a half-written round, and the
  next run clears any leftover draft, though never through a link under a draft's name. A
  refusal writes no round. `command.txt` is the `command-line` action's `text` for that round without the leading `mkdir`,
  plus a newline: the run itself wrote into the draft, which the report never names, so the line
  prints the same report. `source_round` passes that round's grid as `--source`.
  - `missed` is `{reason, cells}`: the crossword's miss sentence, and the cells it names (a pin
    not held, a stray letter), empty for one naming none.
  - `strays` are the stray letters of the grid written, and `featured` each pin or featured
    answer the grid holds, with its cells.
- **`gaps`** saves the session as `fill` does (it passes the session's banks and `shape.txt`),
  and answers every group of gaps its report lists: `{pattern, cells, new_answers}`, where
  `new_answers` is the answers a gap of the group still needs: 0 for a ready group, 1 or 2 for
  the groups the report lists as needing one or two. Gaps that would absorb an answer are grouped
  only when `include_absorbing` lists them, and such a group carries its first gap's count, which
  may be 0 too: `new_answers` alone does not tell it from a ready group.
- **`shade`** answers `found`, `{word, cells}`: one word (`word`) with its picture as `svg`, or
  the ranked candidates of a word list (`words`), capped by `top` as the report caps them, with
  `svg` null, since the crossword draws only one word.
- **`preview`** answers the round drawn again with the session's `preview` settings.

`gaps`, `shade`, and `preview` draw into a draft that is removed once the SVG is read: they leave
the project folder's rounds as they were.

## The session

`session.json` is schema 1: `banks`, `mask` (text rows), `pins`, the `fill`, `gaps`, `shade`, and
`preview` settings, and `current_round`. Defaults come from the crossword's own configuration at
the moment a session is made, never from a copy here. A key missing from a stored session takes
its default, so an older session still opens; an unknown key is refused. Values are checked for
type here and for range by the crossword when it runs, so one judge, with the crossword's own
option names, decides what a setting may be.

## Where it writes

Only inside the project folder the request names, and only after resolving the path: a `..`
part, an absolute path elsewhere, and a link pointing out of the folder all resolve outside it
and are refused. A link that resolves inside the folder is allowed: what is checked is where a
write lands, and that is the resolved path, whatever names lead to it. Every write goes through
the crossword's atomic writer, so a file is whole or absent, and a round is published by one
rename of its finished draft, so a round is whole or absent too. Word lists, phrase lists,
and banks outside the project folder may live anywhere; they are only read. Banks inside the
project folder may be edited in place via `read-bank` and `save-bank`.

A round folder that is a link is no round: `rounds` never lists it, and a run asked to read it
(`gaps`, `shade`, `preview`, or `source_round`) is refused before anything runs, so a link cannot
point a round's reads elsewhere on disk.

## Layout

| Path | Holds |
| --- | --- |
| `cw_app.py` | The entry point: the two options, the import bootstrap, exit codes |
| `src/cwa_request.py` | Request parsing and validation (a fuzz target) |
| `src/cwa_schema.py` | The session schema: read, default, write back |
| `src/cwa_session.py` | The session on disk, the mask check, round folders |
| `src/cwa_adopt.py` | Adopting a CLI folder (and its root `grid_source.json`) as a project |
| `src/cwa_argv.py` | The exact `fill`, `gaps`, `shade`, and `preview` argv a session asks for |
| `src/cwa_paths.py` | The inside-the-folder check and command-line paths |
| `src/cwa_envelope.py` | The reply envelope |
| `src/cwa_errors.py` | `RequestError` |
| `src/cwa_project_actions.py` | The eight project actions |
| `src/cwa_run_actions.py` | The four run actions |
| `src/cwa_cli_run.py` | One crossword command run in-process, its streams captured |
| `src/cwa_run_results.py` | A run's structured result, from the crossword's objects |
| `src/cwa_rounds.py` | Round drafts, published whole as `rounds/NNN/` |
| `src/cwa_dispatch.py` | `ACTION_NAMES` and the handler table |
| `tests/` | One suite per module, run by `test_cw_app.py` |
| `samples/` | Two `check-mask` requests and their replies, to run by hand |
