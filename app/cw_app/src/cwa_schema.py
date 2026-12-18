"""cwa_schema: the schema 1 `session.json`, read from untrusted JSON and written back.

A session holds everything one crossword needs between runs: its banks, its
mask as text rows, its pins, every `fill`, `gaps`, `shade`, and `preview`
setting, and the round it is on. Its settings are a table (`SECTIONS`) of
kinds, so reading, defaulting, and writing are one loop each rather than one
branch per key.

**Defaults are read from `cw_config.DEFAULTS` at the moment a session is made,
never copied.** A setting with no default in the CLI is null, and `seed`,
which the CLI requires, starts at `SEED_DEFAULT`. A key missing from a stored
session takes its default, so a session written before a setting existed still
reads; an unknown key is refused, so a misspelled one is not silently dropped.

Values are checked for type here and for range by the crossword itself, when it
runs: one judge of what a setting may be, the CLI, whose refusals name its own
options.
"""

from __future__ import annotations

import math
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from types import MappingProxyType
from typing import cast

import cw_config
import cw_feature
import cw_grid
import cw_symmetry
import cw_text
import cwa_errors

#: The only session schema this backend reads and writes.
SCHEMA = 1

#: A new session's seed. The CLI has no default (its `--seed` is required), so
#: one is chosen here: any fixed integer gives the same reproducible start.
SEED_DEFAULT = 1

#: One setting's value, once read.
Value = bool | int | float | str | tuple[str, ...] | None


@dataclass(frozen=True)
class Field:
    """One setting: its kind, and where its default comes from.

    `kind` is a key of `_READERS`: `int`, `float`, `bool`, `texts`, `paths`, or
    one of the nullable `int?`, `text?`, `path?`, and `symmetry?`. `config_key` names an entry of `cw_config.DEFAULTS`; without one the
    default is `fallback`.
    """

    kind: str
    config_key: str | None = None
    fallback: Value = None


def _config(key: str) -> Field:
    """A setting whose kind follows its cw_config default and whose default is that."""
    kind = "float" if isinstance(cw_config.DEFAULTS[key], float) else "int"
    return Field(kind, config_key=key)


#: Every setting of every section, in the order a session writes them.
SECTIONS: Mapping[str, Mapping[str, Field]] = MappingProxyType(
    {
        "fill": {
            "seed": Field("int", fallback=SEED_DEFAULT),
            "rows": Field("int?"),
            "cols": Field("int?"),
            "min_blocked": _config("min_blocked"),
            "max_blocked": _config("max_blocked"),
            "min_themes": _config("min_themes"),
            "min_entries_per_theme": _config("min_entries_per_theme"),
            "time_budget": _config("time_budget"),
            "max_steps": _config("max_steps"),
            "max_two_letter": Field("int?"),
            "look_ahead": _config("look_ahead"),
            "prefer": Field("texts", fallback=()),
            "prefer_symmetry": Field("symmetry?"),
            "island_letters": Field("text?"),
            "phrases": Field("paths", fallback=()),
            "excluded_terms": Field("path?"),
            "absorb_entries": Field("bool", fallback=False),
            "empty_blocks": Field("bool", fallback=False),
        },
        "gaps": {
            "words": Field("paths", fallback=()),
            "phrases": Field("paths", fallback=()),
            "include_absorbing": Field("bool", fallback=False),
            "top": _config("top"),
            "cell": _config("cell"),
            "empty_blocks": Field("bool", fallback=False),
        },
        "shade": {
            "words": Field("path?"),
            "word": Field("text?"),
            "exclude_grid_answers": Field("bool", fallback=False),
            "min_length": _config("min_length"),
            "top": _config("top"),
            "cell": _config("cell"),
            "empty_blocks": Field("bool", fallback=False),
        },
        "preview": {
            "cell": _config("cell"),
            "empty_blocks": Field("bool", fallback=False),
            "features": Field("texts", fallback=()),
        },
    }
)

#: The two directions a placed pin may run, as the CLI spells them.
DIRECTIONS = (cw_grid.ACROSS, cw_grid.DOWN)

#: A pin's keys, all present, in the order a session writes them.
_PIN_KEYS = ("answer", "row", "col", "dir")

#: Every top-level key a session may hold.
_TOP_KEYS = frozenset({"schema", "banks", "mask", "pins", "current_round", *SECTIONS})


@dataclass(frozen=True)
class Pin:
    """An answer the fill must place: anchored at a cell, or free when all three are None."""

    answer: str
    row: int | None
    col: int | None
    direction: str | None


@dataclass(frozen=True)
class Session:
    """One crossword's saved work, schema 1."""

    banks: tuple[str, ...]
    mask: tuple[str, ...]
    pins: tuple[Pin, ...]
    fill: Mapping[str, Value]
    gaps: Mapping[str, Value]
    shade: Mapping[str, Value]
    preview: Mapping[str, Value]
    current_round: int


def _refuse(where: str, wanted: str) -> cwa_errors.RequestError:
    """The refusal for a value at `where` that is not `wanted`."""
    return cwa_errors.RequestError(f"session {where} must be {wanted}")


def is_int(value: object) -> bool:
    """Whether `value` is a JSON integer: an int, and not a bool, which is one in Python."""
    return isinstance(value, int) and not isinstance(value, bool)


def is_text(value: object) -> bool:
    """Whether `value` is non-empty text a file and an argv can both carry.

    A NUL cannot travel in an argv, and a lone surrogate cannot be encoded as
    UTF-8, so neither can reach a session file or a command line.
    """
    if not isinstance(value, str) or not value or "\x00" in value:
        return False
    try:
        value.encode("utf-8")
    except UnicodeEncodeError:
        return False
    return True


def _non_negative(value: object) -> int | None:
    """`value` when it is a non-negative JSON integer, else None."""
    if isinstance(value, int) and not isinstance(value, bool) and value >= 0:
        return value
    return None


def _float(value: object, where: str) -> float:
    """`value` as a finite float; a JSON integer is accepted and converted."""
    if isinstance(value, bool) or not isinstance(value, int | float):
        raise _refuse(where, "a number")
    try:
        number = float(value)
    except OverflowError:
        number = math.inf
    if not math.isfinite(number):
        raise _refuse(where, "a finite number")
    return number


def _texts(value: object, where: str) -> tuple[str, ...]:
    """`value` as a tuple of non-empty texts."""
    if not isinstance(value, list) or not all(is_text(item) for item in value):
        raise _refuse(where, "a list of non-empty text")
    return tuple(value)


def _scalar(
    check: Callable[[object], bool], wanted: str
) -> Callable[[object, str], Value]:
    """A reader returning `value` unchanged when `check` accepts it."""

    def read(value: object, where: str) -> Value:
        if not check(value):
            raise _refuse(where, wanted)
        # Every check this module passes admits only a bool, an int, or a str.
        return cast(Value, value)

    return read


def _nullable(read: Callable[[object, str], Value]) -> Callable[[object, str], Value]:
    """`read`, with null admitted as None."""
    return lambda value, where: None if value is None else read(value, where)


_READ_INT = _scalar(is_int, "an integer")
_READ_TEXT = _scalar(is_text, "non-empty text")

#: How each kind is read.
_READERS: Mapping[str, Callable[[object, str], Value]] = MappingProxyType(
    {
        "int": _READ_INT,
        "int?": _nullable(_READ_INT),
        "float": _float,
        "bool": _scalar(lambda value: isinstance(value, bool), "true or false"),
        "text?": _nullable(_READ_TEXT),
        "texts": _texts,
        "path?": _nullable(_READ_TEXT),
        "paths": _texts,
        "symmetry?": _nullable(
            _scalar(
                lambda value: isinstance(value, str) and value in cw_symmetry.KINDS,
                "a known symmetry",
            )
        ),
    }
)


def default_value(spec: Field) -> Value:
    """`spec`'s default, read from cw_config now when it has a config key."""
    if spec.config_key is None:
        return spec.fallback
    # Every config default the table names is a number.
    default = cast(int | float, cw_config.DEFAULTS[spec.config_key])
    return float(default) if spec.kind == "float" else default


def _section(name: str, payload: object) -> dict[str, Value]:
    """One settings section read from `payload`, defaults filling the gaps."""
    if not isinstance(payload, dict):
        raise _refuse(name, "an object")
    fields = SECTIONS[name]
    unknown = sorted(key for key in payload if key not in fields)
    if unknown:
        raise _refuse(f"{name}.{cw_text.shown(unknown[0])}", "a known setting")
    return {
        key: _READERS[spec.kind](payload[key], f"{name}.{key}")
        if key in payload
        else default_value(spec)
        for key, spec in fields.items()
    }


def _pin_cell(value: object, where: str) -> int | None:
    """A pin's row or column: null, or a non-negative integer."""
    if value is None:
        return None
    cell = _non_negative(value)
    if cell is None:
        raise _refuse(where, "null or a non-negative integer")
    return cell


def _pin(payload: object, where: str) -> Pin:
    """One pin, anchored with all three of row, col, and dir, or free with none."""
    if not isinstance(payload, dict) or sorted(payload) != sorted(_PIN_KEYS):
        raise _refuse(where, f"an object with exactly {', '.join(_PIN_KEYS)}")
    answer = cast(str, _READ_TEXT(payload["answer"], f"{where}.answer"))
    if cw_feature.ANCHOR_MARK in answer:
        # The pin becomes `--feature ANSWER@ROW,COL,DIR`, so a mark inside the
        # answer would be read by the CLI as an anchor this pin never set.
        raise _refuse(
            f"{where}.answer", f"an answer without {cw_feature.ANCHOR_MARK!r}"
        )
    row = _pin_cell(payload["row"], f"{where}.row")
    col = _pin_cell(payload["col"], f"{where}.col")
    direction = payload["dir"]
    if direction is not None and not (
        isinstance(direction, str) and direction in DIRECTIONS
    ):
        raise _refuse(f"{where}.dir", f"null, {DIRECTIONS[0]}, or {DIRECTIONS[1]}")
    if len({row is None, col is None, direction is None}) != 1:
        raise _refuse(where, "anchored by all of row, col, and dir, or by none")
    return Pin(answer, row, col, cast(str | None, direction))


def _pins(payload: object) -> tuple[Pin, ...]:
    """Every pin, in order."""
    if not isinstance(payload, list):
        raise _refuse("pins", "a list")
    return tuple(_pin(item, f"pins[{index}]") for index, item in enumerate(payload))


def _rows(payload: object) -> tuple[str, ...]:
    """The mask's rows: any text is a row here, and `mask_problems` judges it."""
    if not isinstance(payload, list) or not all(
        isinstance(row, str) and (not row or is_text(row)) for row in payload
    ):
        raise _refuse("mask", "a list of text rows")
    return tuple(payload)


def _current_round(payload: object) -> int:
    """The round the session is on: 0 before the first."""
    current = _non_negative(payload)
    if current is None:
        raise _refuse("current_round", "a non-negative integer")
    return current


def parse_session(payload: object) -> Session:
    """The session `payload` holds, or RequestError naming the first field at fault."""
    if not isinstance(payload, dict):
        raise cwa_errors.RequestError("a session must be an object")
    if not is_int(payload.get("schema")) or payload.get("schema") != SCHEMA:
        raise _refuse("schema", f"{SCHEMA}")
    unknown = sorted(key for key in payload if key not in _TOP_KEYS)
    if unknown:
        raise _refuse(f"key {cw_text.shown(unknown[0])}", "one the schema names")
    return Session(
        banks=_texts(payload.get("banks", []), "banks"),
        mask=_rows(payload.get("mask", [])),
        pins=_pins(payload.get("pins", [])),
        fill=_section("fill", payload.get("fill", {})),
        gaps=_section("gaps", payload.get("gaps", {})),
        shade=_section("shade", payload.get("shade", {})),
        preview=_section("preview", payload.get("preview", {})),
        current_round=_current_round(payload.get("current_round", 0)),
    )


def default_session() -> Session:
    """A new project's session: no banks, mask, or pins, every setting at its default."""
    return parse_session({"schema": SCHEMA})


def _json_value(value: Value) -> object:
    """A setting as JSON holds it: a tuple becomes a list."""
    return list(value) if isinstance(value, tuple) else value


def session_to_json(session: Session) -> dict[str, object]:
    """`session` as the JSON object `parse_session` reads back to an equal session."""
    sections = {
        "fill": session.fill,
        "gaps": session.gaps,
        "shade": session.shade,
        "preview": session.preview,
    }
    return {
        "schema": SCHEMA,
        "banks": list(session.banks),
        "mask": list(session.mask),
        "pins": [
            {"answer": pin.answer, "row": pin.row, "col": pin.col, "dir": pin.direction}
            for pin in session.pins
        ],
        **{
            name: {key: _json_value(value) for key, value in values.items()}
            for name, values in sections.items()
        },
        "current_round": session.current_round,
    }
