"""cwa_run_results: a run's structured result, read from the crossword's own objects.

The page marks cells, so each field here comes from an object the report was
rendered from (the search's outcome, the gaps search, a shade placement), never
from the report's text. Cells are `[row, col]` pairs, counted from 0, as the
crossword's reports count them; the shapes are the ones the app's reply
fixtures fix (`app/samples/replies/`).
"""

from __future__ import annotations

from collections.abc import Iterable, Sequence

import cw_accept
import cw_board
import cw_config
import cw_gaps
import cw_gaps_report
import cw_grid
import cw_island
import cw_search
import cw_shade

#: A cell as the reply carries it.
Cell = list[int]


def _cells(cells: Iterable[tuple[int, int]]) -> list[Cell]:
    """`(row, col)` pairs as the reply's `[row, col]` lists."""
    return [[row, col] for row, col in cells]


def _missed(
    outcome: cw_search.SearchOutcome, config: cw_config.FillConfig
) -> list[dict[str, object]]:
    """Each missed constraint, with the cells it names; none for one that names none.

    A miss is matched to its cells by its sentence, which `cw_accept` writes
    once for both the miss list and its located form.
    """
    located = dict(cw_accept.located_misses(outcome.rows, config))
    return [
        {"reason": reason, "cells": _cells(located.get(reason, ()))}
        for reason in outcome.missed
    ]


def _featured(
    rows: Sequence[str], config: cw_config.FillConfig
) -> list[dict[str, object]]:
    """Each featured answer the grid holds, with its cells, in flag order.

    A pin counts only as its own exact run, as acceptance counts it; a bare
    feature as the run the grid holds it in. One the grid lacks is a miss, not
    a feature, so it is left out here.
    """
    runs = cw_grid.runs_from_rows(rows)
    pinned = iter(cw_board.pinned_runs(config))
    featured: list[dict[str, object]] = []
    for feature in config.features:
        run = (
            cw_grid.find_answer(rows, feature.answer)
            if feature.anchor is None
            else next(pinned)
        )
        if run is not None and run in runs:
            featured.append({"answer": feature.answer, "cells": _cells(run.cells)})
    return featured


def fill_result(
    number: int,
    svg: str | None,
    outcome: cw_search.SearchOutcome,
    config: cw_config.FillConfig,
) -> dict[str, object]:
    """A `fill` reply's result: its round, picture, grid, verdict, misses, and cells."""
    return {
        "round": number,
        "svg": svg,
        "rows": list(outcome.rows),
        "conforming": outcome.conforming,
        "missed": _missed(outcome, config),
        "strays": [
            [row, col] for row, col, _, _ in cw_island.stray_letters(outcome.rows)
        ],
        "featured": _featured(outcome.rows, config),
    }


def gap_groups(
    search: cw_gaps.GapSearch, config: cw_config.GapsConfig
) -> list[dict[str, object]]:
    """Every group of gaps the report lists: its pattern, cells, and new answers.

    `new_answers` is how many answers the operator must invent for a gap of the
    group: 0 for a ready group, 1 or 2 for the groups the report lists as
    needing one or two. A group of gaps that would absorb an answer (listed
    only when asked) carries its first gap's count, which may be 0, 1, or 2, as
    the report names the first gap's retired answers; its count alone does not
    tell it from a ready group.
    """
    return [
        {
            "pattern": cw_gaps_report.pattern_text(patterns),
            "cells": _cells(
                (member.candidate.row, member.candidate.col) for member in members
            ),
            "new_answers": members[0].new_words,
        }
        for patterns, members in cw_gaps_report.pattern_groups(search, config)
    ]


def found_words(placements: Iterable[cw_shade.Placement]) -> list[dict[str, object]]:
    """Each placed word and the cells to shade for it."""
    return [
        {"word": placement.word, "cells": _cells(placement.cells)}
        for placement in placements
    ]
