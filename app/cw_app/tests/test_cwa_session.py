"""Grouped suite: a project folder's session, loaded, adopted, saved, and its mask checked.

Entry point assumptions: run by the parent aggregator's `load_tests` hook; the
fixtures import puts every module on `sys.path`, so the file also runs alone.
"""

from __future__ import annotations

import json
import sys
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))

import cwa_fixtures as fx  # noqa: E402 - bootstraps every import below

import cw_emit  # noqa: E402 - on sys.path once the fixtures are imported
import cw_input  # noqa: E402 - same bootstrap
import cw_mask  # noqa: E402 - same bootstrap
import cwa_errors  # noqa: E402 - same bootstrap
import cwa_schema  # noqa: E402 - same bootstrap
import cwa_session  # noqa: E402 - same bootstrap

#: The heart sample's rows, as the sample session holds them.
_HEART = cwa_schema.parse_session(fx.sample_session_payload()).mask


class TestRoundTrip(fx.FolderCase):
    """A saved session loads back equal, with its mask as the CLI's shape.txt."""

    def test_save_then_load_is_the_identity(self) -> None:
        folder = self.project()
        session = cwa_schema.parse_session(fx.sample_session_payload())
        self.assertEqual(cwa_session.save_session(folder, session), [])
        self.assertEqual(cwa_session.load_session(folder), session)

    def test_shape_txt_is_a_mask_the_cli_reads(self) -> None:
        folder = self.project()
        session = cwa_schema.parse_session(fx.sample_session_payload())
        cwa_session.save_session(folder, session)
        mask = cw_mask.load_mask(folder / "shape.txt")
        self.assertEqual((mask.rows, mask.cols), (8, 11))

    def test_session_json_is_the_schema_written_out(self) -> None:
        folder = self.project()
        session = cwa_schema.parse_session(fx.sample_session_payload())
        cwa_session.save_session(folder, session)
        written = json.loads((folder / "session.json").read_text(encoding="utf-8"))
        self.assertEqual(written, fx.sample_session_payload())

    def test_an_empty_mask_writes_no_shape(self) -> None:
        folder = self.project()
        cwa_session.save_session(folder, cwa_schema.default_session())
        self.assertFalse((folder / "shape.txt").exists())

    def test_a_bad_mask_saves_the_session_but_not_the_shape(self) -> None:
        folder = self.project()
        (folder / "shape.txt").write_text("X.\n", encoding="utf-8", newline="\n")
        session = cwa_schema.parse_session({"schema": 1, "mask": ["X.", "X"]})
        problems = cwa_session.save_session(folder, session)
        self.assertEqual([problem.line for problem in problems], [2])
        self.assertEqual(cwa_session.load_session(folder), session)
        self.assertEqual((folder / "shape.txt").read_text(encoding="utf-8"), "X.\n")

    def test_a_failed_write_is_a_request_error(self) -> None:
        folder = self.project()
        refusal = cw_emit.EmitError("disk full")
        with (
            mock.patch.object(cw_emit, "write_atomically", side_effect=refusal),
            self.assertRaisesRegex(cwa_errors.RequestError, "disk full"),
        ):
            cwa_session.save_session(folder, cwa_schema.default_session())

    def test_a_session_link_pointing_out_is_not_written_through(self) -> None:
        folder = self.project()
        outside = self.root / "outside.json"
        outside.write_text("{}", encoding="utf-8", newline="\n")
        (folder / "session.json").symlink_to(outside)
        with self.assertRaisesRegex(cwa_errors.RequestError, "outside"):
            cwa_session.save_session(folder, cwa_schema.default_session())
        self.assertEqual(outside.read_text(encoding="utf-8"), "{}")

    def test_preserve_mask_refuses_session_exceeding_max_input_bytes(self) -> None:
        folder = self.project()
        (folder / "shape.txt").write_text("X.\n..\n", encoding="utf-8", newline="\n")
        # shape.txt is tiny (6 bytes), while the serialized session.json is ~1 KiB.
        with (
            mock.patch.object(cw_input, "MAX_INPUT_BYTES", 200),
            self.assertRaisesRegex(
                cwa_errors.RequestError, r"shrink or fix shape\.txt before saving"
            ),
        ):
            cwa_session.save_session(
                folder, cwa_schema.default_session(), preserve_mask=True
            )
        self.assertFalse((folder / "session.json").exists())

    def test_save_session_size_limit_names_session_json_when_not_adopted(self) -> None:
        folder = self.project()
        with (
            mock.patch.object(cw_input, "MAX_INPUT_BYTES", 200),
            self.assertRaisesRegex(
                cwa_errors.RequestError, r"shrink or fix session\.json before saving"
            ),
        ):
            cwa_session.save_session(folder, cwa_schema.default_session())
        self.assertFalse((folder / "session.json").exists())


class TestLoading(fx.FolderCase):
    """What load_session refuses, and what it adopts."""

    def test_a_folder_with_only_shape_txt_is_adopted(self) -> None:
        folder = self.project()
        lines = ["# a heart", *_HEART, ""]
        (folder / "shape.txt").write_text(
            "\n".join(lines), encoding="utf-8", newline="\n"
        )
        session = cwa_session.load_session(folder)
        self.assertEqual(session.mask, _HEART)
        self.assertEqual(session.fill, cwa_schema.default_session().fill)
        self.assertFalse((folder / "session.json").exists())

    def test_an_adopted_shape_keeps_its_trailing_space_trimmed(self) -> None:
        folder = self.project()
        (folder / "shape.txt").write_text("X. \r\n..\n", encoding="utf-8", newline="\n")
        self.assertEqual(cwa_session.load_session(folder).mask, ("X.", ".."))

    def test_an_unreadable_shape_is_refused(self) -> None:
        folder = self.project()
        (folder / "shape.txt").write_bytes(b"\xff")
        with self.assertRaisesRegex(cwa_errors.RequestError, "shape.txt"):
            cwa_session.load_session(folder)

    def test_a_folder_with_neither_file_is_refused(self) -> None:
        with self.assertRaisesRegex(cwa_errors.RequestError, "not a crossword project"):
            cwa_session.load_session(self.project())

    def test_a_session_that_is_not_json_is_refused(self) -> None:
        folder = self.project()
        (folder / "session.json").write_text("{", encoding="utf-8", newline="\n")
        with self.assertRaisesRegex(cwa_errors.RequestError, "session.json"):
            cwa_session.load_session(folder)

    def test_a_session_of_another_schema_is_refused(self) -> None:
        folder = self.project()
        (folder / "session.json").write_text(
            '{"schema": 9}', encoding="utf-8", newline="\n"
        )
        with self.assertRaisesRegex(cwa_errors.RequestError, "session.json"):
            cwa_session.load_session(folder)


class TestHandEditedSession(fx.FolderCase):
    """A hand-edited session.json of any wrong shape is a RequestError, never a crash."""

    def test_a_symmetry_given_as_a_list_or_an_object(self) -> None:
        for value in ("[]", "{}"):
            with self.subTest(value=value):
                folder = self.root / f"p{len(value)}{value[0] == '['}"
                folder.mkdir()
                text = '{"schema": 1, "fill": {"prefer_symmetry": %s}}' % value
                (folder / "session.json").write_text(
                    text, encoding="utf-8", newline="\n"
                )
                with self.assertRaisesRegex(cwa_errors.RequestError, "session.json"):
                    cwa_session.load_session(folder)


class TestRounds(fx.FolderCase):
    """Round folders are rounds/NNN; only well-formed names count."""

    def test_no_rounds_folder_means_no_rounds(self) -> None:
        folder = self.project()
        self.assertEqual(cwa_session.round_numbers(folder), [])
        self.assertEqual(cwa_session.next_round(folder), 1)

    def test_rounds_are_listed_in_order_and_strays_ignored(self) -> None:
        folder = self.project()
        for name in ("002", "001", "notes", "0003"):
            (folder / "rounds" / name).mkdir(parents=True)
        (folder / "rounds" / "004").write_text("", encoding="utf-8", newline="\n")
        self.assertEqual(cwa_session.round_numbers(folder), [1, 2])
        self.assertEqual(cwa_session.next_round(folder), 3)

    def test_an_unlistable_rounds_folder_is_a_request_error(self) -> None:
        folder = self.project()
        (folder / "rounds").mkdir()
        with (
            mock.patch.object(Path, "iterdir", side_effect=PermissionError("denied")),
            self.assertRaisesRegex(cwa_errors.RequestError, "denied"),
        ):
            cwa_session.round_numbers(folder)

    def test_a_rounds_folder_that_cannot_be_examined_is_a_request_error(self) -> None:
        folder = self.project()
        (folder / "rounds" / "001").mkdir(parents=True)
        for read in (cwa_session.round_numbers, cwa_session.next_round):
            with (
                self.subTest(read=read.__name__),
                mock.patch.object(
                    Path, "is_dir", side_effect=PermissionError("denied")
                ),
                self.assertRaisesRegex(
                    cwa_errors.RequestError, "could not list rounds"
                ),
            ):
                read(folder)

    def test_a_linked_round_folder_is_not_a_round(self) -> None:
        # A link could point a round's reads anywhere on disk (finding N3).
        folder = self.project()
        (folder / "rounds" / "001").mkdir(parents=True)
        elsewhere = self.root / "elsewhere"
        elsewhere.mkdir()
        (folder / "rounds" / "002").symlink_to(elsewhere, target_is_directory=True)
        self.assertEqual(cwa_session.round_numbers(folder), [1])
        self.assertEqual(cwa_session.next_round(folder), 3)

    def test_a_round_is_read_only_through_a_real_folder(self) -> None:
        folder = self.project()
        (folder / "rounds" / "001").mkdir(parents=True)
        (folder / "rounds" / "002").symlink_to(
            folder / "rounds" / "001", target_is_directory=True
        )
        self.assertEqual(
            cwa_session.round_source(folder, 1), cwa_session.round_dir(folder, 1)
        )
        # A missing round is the CLI's to refuse, naming the file it lacks.
        self.assertEqual(
            cwa_session.round_source(folder, 9), cwa_session.round_dir(folder, 9)
        )
        with self.assertRaisesRegex(cwa_errors.RequestError, "rounds/002 is a link"):
            cwa_session.round_source(folder, 2)

    def test_round_dir_is_zero_padded(self) -> None:
        folder = self.project()
        self.assertEqual(cwa_session.round_dir(folder, 7), folder / "rounds" / "007")

    def test_a_symlinked_rounds_directory_is_ignored_and_refused(self) -> None:
        folder = self.project()
        elsewhere = self.root / "elsewhere"
        (elsewhere / "007").mkdir(parents=True)
        (folder / "rounds").symlink_to(elsewhere, target_is_directory=True)
        self.assertEqual(cwa_session.round_numbers(folder), [])
        with self.assertRaisesRegex(cwa_errors.RequestError, "rounds is a link"):
            cwa_session.round_source(folder, 7)

    def test_dangling_symlinks_are_detected_by_lexists(self) -> None:
        folder = self.project()
        (folder / "session.json").symlink_to(self.root / "missing-session.json")
        (folder / "shape.txt").write_text("X.\n..\n", encoding="utf-8", newline="\n")
        self.assertFalse(cwa_session.is_adopted(folder))
        with self.assertRaisesRegex(cwa_errors.RequestError, "session.json"):
            cwa_session.load_session(folder)

        other = self.project("other")
        (other / "shape.txt").symlink_to(self.root / "missing-shape.txt")
        self.assertTrue(cwa_session.is_adopted(other))
        with self.assertRaisesRegex(cwa_errors.RequestError, "shape.txt"):
            cwa_session.load_session(other)


class TestMaskProblems(unittest.TestCase):
    """Each fault names its 1-based line; whole-picture faults name none."""

    def _problems(self, *rows: str) -> list[tuple[int | None, str]]:
        return [(p.line, p.reason) for p in cwa_session.mask_problems(rows)]

    def test_a_good_mask_and_no_mask_have_none(self) -> None:
        self.assertEqual(self._problems(*_HEART), [])
        self.assertEqual(self._problems(), [])

    def test_a_blank_row(self) -> None:
        ((line, reason),) = self._problems("X.", "", "..")
        self.assertEqual(line, 2)
        self.assertIn("blank", reason)

    def test_a_ragged_row_is_measured_against_the_first_drawn_row(self) -> None:
        problems = self._problems("", "X.", "X")
        self.assertEqual([line for line, _ in problems], [1, 3])
        self.assertIn("wide", problems[1][1])

    def test_a_character_that_is_neither_mark(self) -> None:
        ((line, reason),) = self._problems("X.", "#.")
        self.assertEqual(line, 2)
        self.assertIn("column 1", reason)

    def test_every_row_at_fault_is_listed(self) -> None:
        self.assertEqual([line for line, _ in self._problems("X.", "a.", ".b")], [2, 3])

    def test_a_wholly_masked_picture_has_no_line(self) -> None:
        ((line, reason),) = self._problems("XX", "XX")
        self.assertIsNone(line)
        self.assertIn("masks every cell", reason)


if __name__ == "__main__":  # pragma: no cover - direct-invocation entry point
    unittest.main()
