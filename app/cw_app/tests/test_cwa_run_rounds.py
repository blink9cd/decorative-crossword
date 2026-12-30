"""Grouped suite: round drafts, published whole into `rounds/NNN` or not at all.

Entry point assumptions: run by the parent aggregator's `load_tests` hook; the
fixtures import puts every module on `sys.path`, so the file also runs alone.
"""

from __future__ import annotations

import shutil
import sys
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))

import cwa_fixtures as fx  # noqa: E402 - bootstraps every import below

import cw_emit  # noqa: E402 - on sys.path once the fixtures are imported
import cwa_errors  # noqa: E402 - same bootstrap
import cwa_rounds  # noqa: E402 - same bootstrap
import cwa_session  # noqa: E402 - same bootstrap


class TestDraft(fx.FolderCase):
    """A draft lives in `rounds/` under a name no round can have, until it is done."""

    def setUp(self) -> None:
        """A fresh project folder."""
        super().setUp()
        self.folder = self.project()

    def entries(self) -> list[str]:
        """Every name in `rounds/`."""
        return sorted(p.name for p in (self.folder / "rounds").iterdir())

    def test_a_draft_is_made_in_rounds_and_removed_after(self) -> None:
        with cwa_rounds.draft(self.folder) as path:
            self.assertEqual(path.parent, self.folder / "rounds")
            self.assertTrue(path.name.startswith(cwa_rounds.DRAFT_PREFIX))
            cwa_rounds.write_file(path, "report.txt", "text\n")
            self.assertEqual(cwa_session.round_numbers(self.folder), [])
        self.assertEqual(self.entries(), [])

    def test_publishing_makes_it_the_round(self) -> None:
        with cwa_rounds.draft(self.folder) as path:
            cwa_rounds.write_file(path, "report.txt", "text\n")
            published = cwa_rounds.publish(self.folder, path, 1)
        self.assertEqual(published, cwa_session.round_dir(self.folder, 1))
        self.assertEqual(self.entries(), ["001"])
        self.assertEqual(
            (published / "report.txt").read_text(encoding="utf-8"), "text\n"
        )

    def test_a_round_that_exists_is_never_replaced(self) -> None:
        taken = cwa_session.round_dir(self.folder, 1)
        taken.mkdir(parents=True)
        with (
            cwa_rounds.draft(self.folder) as path,
            self.assertRaisesRegex(cwa_errors.RequestError, "already"),
        ):
            cwa_rounds.publish(self.folder, path, 1)
        self.assertEqual(self.entries(), ["001"])

    def test_an_error_inside_removes_the_draft(self) -> None:
        with self.assertRaises(RuntimeError), cwa_rounds.draft(self.folder):
            raise RuntimeError
        self.assertEqual(self.entries(), [])

    def test_drafts_left_by_a_killed_run_are_cleared_and_nothing_else(self) -> None:
        rounds = self.folder / "rounds"
        (rounds / f"{cwa_rounds.DRAFT_PREFIX}old" / "deep").mkdir(parents=True)
        (rounds / "001").mkdir()
        (rounds / "notes.txt").write_text("kept", encoding="utf-8", newline="\n")
        (rounds / f"{cwa_rounds.DRAFT_PREFIX}file").write_text(
            "kept", encoding="utf-8", newline="\n"
        )
        with cwa_rounds.draft(self.folder) as path:
            self.assertEqual(
                sorted(p.name for p in rounds.iterdir() if p != path),
                sorted(["001", f"{cwa_rounds.DRAFT_PREFIX}file", "notes.txt"]),
            )

    def test_rounds_leading_outside_the_folder_is_refused(self) -> None:
        outside = self.root / "elsewhere"
        outside.mkdir()
        (self.folder / "rounds").symlink_to(outside)
        with (
            self.assertRaisesRegex(cwa_errors.RequestError, "outside"),
            cwa_rounds.draft(self.folder),
        ):
            self.fail("a draft was made outside the folder")
        self.assertEqual(list(outside.iterdir()), [])

    def test_a_round_published_through_a_link_out_is_refused(self) -> None:
        outside = self.root / "elsewhere"
        outside.mkdir()
        with cwa_rounds.draft(self.folder) as path:
            (self.folder / "rounds" / "001").symlink_to(outside / "001")
            with self.assertRaisesRegex(cwa_errors.RequestError, "outside"):
                cwa_rounds.publish(self.folder, path, 1)
        self.assertEqual(list(outside.iterdir()), [])

    def test_a_write_the_writer_refuses_is_refused(self) -> None:
        with (
            mock.patch.object(
                cw_emit, "write_atomically", side_effect=cw_emit.EmitError("disk full")
            ),
            self.assertRaisesRegex(cwa_errors.RequestError, "disk full"),
            cwa_rounds.draft(self.folder) as path,
        ):
            cwa_rounds.write_file(path, "report.txt", "text\n")
        self.assertEqual(self.entries(), [])

    def test_a_linked_draft_is_never_followed(self) -> None:
        outside = self.root / "elsewhere"
        outside.mkdir()
        (outside / "kept.txt").write_text("kept", encoding="utf-8", newline="\n")
        link = self.folder / "rounds" / f"{cwa_rounds.DRAFT_PREFIX}linked"
        link.parent.mkdir()
        link.symlink_to(outside)
        with cwa_rounds.draft(self.folder):
            self.assertTrue(link.is_symlink())
        self.assertEqual([p.name for p in outside.iterdir()], ["kept.txt"])

    def test_a_draft_that_cannot_be_made_is_refused(self) -> None:
        (self.folder / "rounds").mkdir()
        # The first mkdir is `rounds/` itself, which exists; the second is the draft.
        failing = [None, PermissionError("denied")]
        with (
            mock.patch.object(Path, "mkdir", side_effect=failing),
            self.assertRaisesRegex(cwa_errors.RequestError, "denied"),
            cwa_rounds.draft(self.folder),
        ):
            self.fail("a draft was made")

    def test_a_leftover_that_cannot_be_cleared_is_refused(self) -> None:
        (self.folder / "rounds" / f"{cwa_rounds.DRAFT_PREFIX}old").mkdir(parents=True)
        with (
            mock.patch.object(shutil, "rmtree", side_effect=PermissionError("busy")),
            self.assertRaisesRegex(cwa_errors.RequestError, "busy"),
            cwa_rounds.draft(self.folder),
        ):
            self.fail("a draft was made")

    def test_a_failed_rename_is_refused_and_leaves_no_round(self) -> None:
        with cwa_rounds.draft(self.folder) as path:
            with (
                mock.patch.object(Path, "rename", side_effect=OSError("cross-device")),
                self.assertRaisesRegex(cwa_errors.RequestError, "cross-device"),
            ):
                cwa_rounds.publish(self.folder, path, 1)
        self.assertEqual(self.entries(), [])

    def test_a_listing_failure_is_refused(self) -> None:
        (self.folder / "rounds").write_text(
            "not a folder", encoding="utf-8", newline="\n"
        )
        with (
            self.assertRaisesRegex(cwa_errors.RequestError, "rounds"),
            cwa_rounds.draft(self.folder),
        ):
            self.fail("a draft was made in a file")

    def test_internal_symlinked_rounds_is_refused_in_draft_and_publish(self) -> None:
        inner = self.folder / "elsewhere"
        inner.mkdir()
        (self.folder / "rounds").symlink_to(inner, target_is_directory=True)
        with (
            self.assertRaisesRegex(cwa_errors.RequestError, "link"),
            cwa_rounds.draft(self.folder),
        ):
            self.fail("a draft was made inside symlinked rounds")
        draft_dir = self.folder / ".manual-draft"
        draft_dir.mkdir()
        with self.assertRaisesRegex(cwa_errors.RequestError, "link"):
            cwa_rounds.publish(self.folder, draft_dir, 1)
        self.assertEqual(list(inner.iterdir()), [])


if __name__ == "__main__":  # pragma: no cover - direct-invocation entry point
    unittest.main()
