"""Grouped suite: reading one request file into a typed `Request`, per action.

Entry point assumptions: run by the parent aggregator's `load_tests` hook; the
fixtures import puts every module on `sys.path`, so the file also runs alone.
"""

from __future__ import annotations

import json
import sys
import unittest
from pathlib import Path

from hypothesis import HealthCheck, example, given, settings
from hypothesis import strategies as st

sys.path.insert(0, str(Path(__file__).resolve().parent))

import cwa_fixtures as fx  # noqa: E402 - bootstraps every import below

import cwa_request  # noqa: E402 - on sys.path once the fixtures are imported
import cwa_schema  # noqa: E402 - same bootstrap

# Derandomized so the in-suite run is reproducible; no deadline, because a
# per-example wall clock measures machine load rather than correctness.
settings.register_profile(
    "cw_app_request_properties",
    derandomize=True,
    deadline=None,
    suppress_health_check=[HealthCheck.too_slow],
)
settings.load_profile("cw_app_request_properties")

#: An absolute folder for requests that only name one; never touched.
_FOLDER = str(Path(fx.TOOL.anchor) / "projects" / "example")


def _parse(action: str, payload: object) -> cwa_request.Request:
    """`payload` encoded as JSON and parsed as a request for `action`."""
    return cwa_request.parse_request(action, json.dumps(payload).encode("utf-8"))


class TestEachAction(unittest.TestCase):
    """Every project action reads its own fields, and only those."""

    def test_new_project_reads_its_folder(self) -> None:
        request = _parse("new-project", {"folder": _FOLDER})
        self.assertEqual(request.folder, Path(_FOLDER))

    def test_open_project_reads_its_folder(self) -> None:
        request = _parse("open-project", {"folder": _FOLDER})
        self.assertEqual(request.folder, Path(_FOLDER))

    def test_save_session_reads_folder_and_session(self) -> None:
        payload = fx.sample_session_payload()
        request = _parse("save-session", {"folder": _FOLDER, "session": payload})
        self.assertEqual(request.session, cwa_schema.parse_session(payload))

    def test_check_mask_reads_its_rows(self) -> None:
        request = _parse("check-mask", {"mask": ["X.", ".."]})
        self.assertEqual(request.mask, ("X.", ".."))

    def test_bank_answers_reads_folder_and_banks(self) -> None:
        request = _parse("bank-answers", {"folder": _FOLDER, "banks": ["b.json"]})
        self.assertEqual(request.banks, ("b.json",))

    def test_read_bank_reads_folder_and_bank(self) -> None:
        request = _parse("read-bank", {"folder": _FOLDER, "bank": "bank.json"})
        self.assertEqual((request.folder, request.bank), (Path(_FOLDER), "bank.json"))

    def test_save_bank_reads_folder_bank_and_text(self) -> None:
        request = _parse(
            "save-bank", {"folder": _FOLDER, "bank": "bank.json", "text": "{}"}
        )
        self.assertEqual(
            (request.folder, request.bank, request.text),
            (Path(_FOLDER), "bank.json", "{}"),
        )

    def test_command_line_reads_an_optional_source_round(self) -> None:
        payload = fx.sample_session_payload()
        bare = _parse("command-line", {"folder": _FOLDER, "session": payload})
        self.assertIsNone(bare.source_round)
        sourced = _parse(
            "command-line", {"folder": _FOLDER, "session": payload, "source_round": 2}
        )
        self.assertEqual(sourced.source_round, 2)


class TestRefusals(unittest.TestCase):
    """Each malformed request is a RequestError naming what is wrong."""

    def _refused(self, action: str, payload: bytes, words: str) -> None:
        with self.assertRaises(cwa_request.RequestError) as caught:
            cwa_request.parse_request(action, payload)
        self.assertIn(words, str(caught.exception))

    def test_an_action_without_a_request_shape(self) -> None:
        self._refused("no-such-action", b"{}", "no-such-action")

    def test_bytes_that_are_not_utf8(self) -> None:
        self._refused("check-mask", b"\xff", "UTF-8")

    def test_text_that_is_not_json(self) -> None:
        self._refused("check-mask", b"{", "JSON")

    def test_a_payload_that_is_not_an_object(self) -> None:
        self._refused("check-mask", b"[]", "object")

    def test_an_oversize_payload(self) -> None:
        self._refused("check-mask", b" " * (cwa_request.MAX_REQUEST_BYTES + 1), "bytes")

    def test_an_unknown_field(self) -> None:
        self._refused("open-project", b'{"folder": "/a", "extra": 1}', "extra")

    def test_a_missing_field(self) -> None:
        self._refused("open-project", b"{}", "folder")

    def test_a_relative_folder(self) -> None:
        self._refused("open-project", b'{"folder": "a/b"}', "absolute")

    def test_a_folder_that_is_not_text(self) -> None:
        self._refused("open-project", b'{"folder": 3}', "folder")

    def test_mask_rows_that_are_not_text(self) -> None:
        self._refused("check-mask", b'{"mask": [1]}', "mask")

    def test_a_mask_that_is_not_a_list(self) -> None:
        self._refused("check-mask", b'{"mask": "X."}', "mask")

    def test_an_empty_bank_path(self) -> None:
        self._refused("bank-answers", b'{"folder": "/a", "banks": [""]}', "banks")

    def test_a_bad_single_bank_path(self) -> None:
        for value in ("", 3):
            with self.subTest(value=value):
                body = json.dumps({"folder": "/a", "bank": value}).encode()
                self._refused("read-bank", body, "bank")

    def test_save_bank_text_must_be_a_string(self) -> None:
        body = json.dumps({"folder": "/a", "bank": "b.json", "text": {}}).encode()
        self._refused("save-bank", body, "text")

    def test_a_source_round_below_one(self) -> None:
        body = {"folder": "/a", "session": {"schema": 1}, "source_round": 0}
        self._refused("command-line", json.dumps(body).encode(), "source_round")

    def test_a_source_round_that_is_a_bool(self) -> None:
        body = {"folder": "/a", "session": {"schema": 1}, "source_round": True}
        self._refused("command-line", json.dumps(body).encode(), "source_round")

    def test_a_symmetry_given_as_a_list_or_an_object(self) -> None:
        values: tuple[object, ...] = ([], {})
        for value in values:
            with self.subTest(value=value):
                body = {
                    "folder": "/a",
                    "session": {"schema": 1, "fill": {"prefer_symmetry": value}},
                }
                self._refused(
                    "save-session", json.dumps(body).encode(), "prefer_symmetry"
                )

    def test_an_unknown_field_with_a_newline_is_quoted_on_one_line(self) -> None:
        with self.assertRaises(cwa_request.RequestError) as caught:
            cwa_request.parse_request("open-project", b'{"folder": "/a", "x\\ny": 1}')
        self.assertNotIn("\n", str(caught.exception))
        self.assertIn("x\\ny", str(caught.exception))

    def test_a_bad_session(self) -> None:
        self._refused("save-session", b'{"folder": "/a", "session": {}}', "schema")


#: JSON values of any shape, small enough to keep each example cheap.
_JSON = st.recursive(
    st.none()
    | st.booleans()
    | st.integers()
    | st.floats(allow_nan=False, allow_infinity=False)
    | st.text(max_size=8),
    lambda inner: (
        st.lists(inner, max_size=4)
        | st.dictionaries(st.text(max_size=8), inner, max_size=4)
    ),
    max_leaves=12,
)

#: The keys a request or a session actually reads, so a drawn object often
#: reaches the field validators rather than stopping at an unknown key.
_KEYS = st.sampled_from(
    [
        "folder",
        "session",
        "mask",
        "banks",
        "bank",
        "text",
        "source_round",
        "round",
        "schema",
        "pins",
        "fill",
    ]
)

#: Objects built from those keys, values of any shape.
_NEAR_REQUEST = st.dictionaries(_KEYS, _JSON, max_size=4)

#: Bytes of any shape, JSON of any shape, and objects keyed like a request.
_PAYLOAD = st.one_of(
    st.binary(max_size=64),
    _JSON.map(lambda value: json.dumps(value).encode("utf-8")),
    _NEAR_REQUEST.map(lambda value: json.dumps(value).encode("utf-8")),
)


def _keyed(keys: list[str]) -> st.SearchStrategy[dict[str, object]]:
    """Objects whose keys are drawn from `keys` and whose values are any JSON."""
    return st.dictionaries(st.sampled_from(keys), _JSON, max_size=4)


#: A schema 1 session whose fields are keyed as the schema keys them, values of
#: any shape, so a draw reaches every settings, pin, bank and mask validator.
_NEAR_SESSION = st.fixed_dictionaries(
    {"schema": st.just(1)},
    optional={
        **{
            name: _keyed(sorted(fields)) for name, fields in cwa_schema.SECTIONS.items()
        },
        "pins": st.lists(_keyed(["answer", "row", "col", "dir"]), max_size=3),
        "banks": st.lists(_JSON, max_size=3),
        "mask": st.lists(_JSON, max_size=3),
    },
)

#: Every request action with any payload, and the two session actions with a
#: near-session wrapped as their request.
_CASES = st.one_of(
    st.tuples(st.sampled_from(sorted(cwa_request.REQUEST_FIELDS)), _PAYLOAD),
    st.tuples(
        st.sampled_from(["save-session", "command-line"]),
        _NEAR_SESSION.map(
            lambda session: json.dumps({"folder": "/a", "session": session}).encode(
                "utf-8"
            )
        ),
    ),
)

#: A symmetry given as a list once raised TypeError from a mapping membership test.
_LIST_SYMMETRY = json.dumps(
    {"folder": "/a", "session": {"schema": 1, "fill": {"prefer_symmetry": []}}}
).encode("utf-8")


@given(_CASES)
@example(("save-session", _LIST_SYMMETRY))
def test_fuzz_parse_request(case: tuple[str, bytes]) -> None:
    """Any bytes either parse or raise RequestError, never anything else."""
    action, payload = case
    try:
        request = cwa_request.parse_request(action, payload)
    except cwa_request.RequestError:
        return
    assert request.action == action


class TestFuzzProperty(unittest.TestCase):
    """Runs the property under unittest, so the test runner reaches it."""

    def test_parse_request_never_crashes(self) -> None:
        test_fuzz_parse_request()


if __name__ == "__main__":  # pragma: no cover - direct-invocation entry point
    unittest.main()
