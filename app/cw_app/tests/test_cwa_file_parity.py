"""Grouped suite: reports, SVGs, lists, and masks parity.

Entry point assumptions: run by the parent aggregator's `load_tests` hook; the
fixtures import puts every module on `sys.path`, so the file also runs alone.
"""

from __future__ import annotations

import json
import shutil
import sys
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))

import cwa_fixtures as fx  # noqa: E402 - bootstraps every import below

import cwa_bank_actions  # noqa: E402 - on sys.path once the fixtures are imported
import cwa_envelope  # noqa: E402 - same bootstrap
import cwa_errors  # noqa: E402 - same bootstrap
import cwa_file_actions as file_actions  # noqa: E402 - same bootstrap
import cwa_paths  # noqa: E402 - same bootstrap
import cwa_request  # noqa: E402 - same bootstrap
import cwa_run_actions as run  # noqa: E402 - same bootstrap
import cwa_schema  # noqa: E402 - same bootstrap
import cwa_session  # noqa: E402 - same bootstrap


def _request(action: str, **fields: object) -> cwa_request.Request:
    """Build a parsed request for `action`."""
    body = {
        key: str(value) if isinstance(value, Path) else value
        for key, value in fields.items()
    }
    return cwa_request.parse_request(action, json.dumps(body).encode("utf-8"))


class TestReportsAndSvgPaths(fx.FolderCase):
    """Persisted reports, chunked read-report, and active svg_path."""

    def setUp(self) -> None:
        super().setUp()
        self.folder = self.sample_project()
        self.session = fx.fast_session()
        filled = run.fill(fx.run_request("fill", self.folder, self.session))
        assert filled.exit == 0
        self.filled = filled

    def test_truncation_note_does_not_tell_user_to_run_in_terminal(self) -> None:
        text, warnings = cwa_envelope.bounded_report(
            "x" * (cwa_envelope.REPORT_BUDGET + 200)
        )
        self.assertNotIn("terminal", text.lower())
        self.assertEqual(len(warnings), 1)

    def test_fill_gaps_shade_preview_report_paths_and_svg_paths(self) -> None:
        self.assertEqual(self.filled.result["report_path"], "rounds/001/report.txt")
        self.assertEqual(self.filled.result["svg_path"], "rounds/001/preview.svg")
        self.assertIs(self.filled.result["report_truncated"], False)

        gaps = run.gaps(fx.run_request("gaps", self.folder, self.session, round=1))
        self.assertEqual(gaps.result["report_path"], ".reports/last-gaps.txt")
        self.assertEqual(gaps.result["svg_path"], ".reports/last-gaps.svg")
        self.assertTrue((self.folder / ".reports" / "last-gaps.txt").is_file())
        self.assertTrue((self.folder / ".reports" / "last-gaps.svg").is_file())

        shade_session = json.loads(json.dumps(self.session))
        shade_session["shade"]["word"] = "rose"
        shade = run.shade(fx.run_request("shade", self.folder, shade_session, round=1))
        self.assertEqual(shade.result["report_path"], ".reports/last-shade.txt")
        self.assertEqual(shade.result["svg_path"], ".reports/last-shade.svg")

        (self.folder / "words.txt").write_text("ROSE\n", encoding="utf-8", newline="\n")
        shade_list_session = json.loads(json.dumps(self.session))
        shade_list_session["shade"]["words"] = "words.txt"
        shade_list_session["shade"]["min_length"] = 4
        shade_list = run.shade(
            fx.run_request("shade", self.folder, shade_list_session, round=1)
        )
        self.assertEqual(shade_list.result["report_path"], ".reports/last-shade.txt")
        self.assertIsNone(shade_list.result["svg_path"])

        preview = run.preview(
            fx.run_request("preview", self.folder, self.session, round=1)
        )
        self.assertEqual(preview.result["report_path"], ".reports/last-preview.txt")
        self.assertEqual(preview.result["svg_path"], ".reports/last-preview.svg")

    def test_read_report_chunks_round_and_last_kind_reports(self) -> None:
        full_text = (self.folder / "rounds" / "001" / "report.txt").read_text("utf-8")
        with mock.patch.object(file_actions, "_READ_CHUNK_CHARS", 20):
            first = file_actions.read_report(
                _request("read-report", folder=self.folder, round=1)
            )
            self.assertEqual(first.exit, 0)
            self.assertFalse(first.result["done"])
            chunks = [str(first.result["text"])]
            offset = first.result["next_offset"]
            sha = first.result["sha256"]
            while not first.result["done"]:
                first = file_actions.read_report(
                    _request(
                        "read-report",
                        folder=self.folder,
                        round=1,
                        offset=offset,
                        expected_sha256=sha,
                    )
                )
                chunks.append(str(first.result["text"]))
                offset = first.result["next_offset"]
        self.assertEqual("".join(chunks), full_text)

        run.gaps(fx.run_request("gaps", self.folder, self.session, round=1))
        gaps_report = file_actions.read_report(
            _request("read-report", folder=self.folder, kind="gaps")
        )
        self.assertEqual(gaps_report.exit, 0)
        self.assertEqual(gaps_report.result["path"], ".reports/last-gaps.txt")

    def test_read_report_refuses_bad_selector_sha_or_symlink(self) -> None:
        with self.assertRaisesRegex(cwa_errors.RequestError, "either"):
            file_actions.read_report(_request("read-report", folder=self.folder))
        with self.assertRaisesRegex(cwa_errors.RequestError, "not both"):
            file_actions.read_report(
                _request("read-report", folder=self.folder, round=1, kind="gaps")
            )
        missing = file_actions.read_report(
            _request("read-report", folder=self.folder, kind="shade")
        )
        self.assertEqual(missing.exit, 2)
        self.assertFalse((self.folder / ".reports").exists())
        round_report = self.folder / "rounds" / "001" / "report.txt"
        saved_report = round_report.read_bytes()
        round_report.unlink()
        round_report.symlink_to(self.folder / "session.json")
        with self.assertRaisesRegex(cwa_errors.RequestError, "link"):
            file_actions.read_report(
                _request("read-report", folder=self.folder, round=1)
            )
        round_report.unlink()
        round_report.write_bytes(saved_report)
        reports_dir = self.folder / ".reports"
        reports_dir.mkdir(exist_ok=True)
        missing_in_dir = file_actions.read_report(
            _request("read-report", folder=self.folder, kind="shade")
        )
        self.assertEqual(missing_in_dir.exit, 2)
        (reports_dir / "last-gaps.txt").symlink_to(self.folder / "session.json")
        with self.assertRaisesRegex(cwa_errors.RequestError, "link"):
            file_actions.read_report(
                _request("read-report", folder=self.folder, kind="gaps")
            )
        (reports_dir / "last-gaps.txt").unlink()
        with self.assertRaisesRegex(cwa_errors.RequestError, "changed on disk"):
            file_actions.read_report(
                _request(
                    "read-report",
                    folder=self.folder,
                    round=1,
                    expected_sha256="0" * 64,
                )
            )
        if reports_dir.exists():
            shutil.rmtree(reports_dir)
        reports_dir.symlink_to(self.root, target_is_directory=True)
        with self.assertRaisesRegex(cwa_errors.RequestError, "link|outside"):
            file_actions.read_report(
                _request("read-report", folder=self.folder, kind="gaps")
            )
        with self.assertRaisesRegex(cwa_errors.RequestError, "link"):
            file_actions.persist_report(self.folder, "gaps", "hi")


class TestPlainTextLists(fx.FolderCase):
    """read-list and save-list manage companion plain-text lists."""

    def test_create_read_and_update_list_files(self) -> None:
        folder = self.project()
        created = file_actions.save_list(
            _request(
                "save-list",
                folder=folder,
                path="lists/words.lst",
                text="ALPHA\r\nBETA\r\n",
                create=True,
            )
        )
        self.assertEqual(created.exit, 0, created.report)
        self.assertEqual(created.result["path"], "lists/words.lst")

        read = file_actions.read_list(
            _request("read-list", folder=folder, path="lists/words.lst")
        )
        self.assertEqual(read.exit, 0)
        self.assertEqual(read.result["text"], "ALPHA\r\nBETA\r\n")

        dup = file_actions.save_list(
            _request(
                "save-list",
                folder=folder,
                path="lists/words.lst",
                text="GAMMA\n",
                create=True,
            )
        )
        self.assertEqual(dup.exit, 2)
        self.assertIn("already exists", dup.report)

        updated = file_actions.save_list(
            _request(
                "save-list",
                folder=folder,
                path="lists/words.lst",
                text="GAMMA\n",
                create=False,
            )
        )
        self.assertEqual(updated.exit, 0)
        self.assertEqual(
            (folder / "lists" / "words.lst").read_text(encoding="utf-8"), "GAMMA\n"
        )

    def test_refuses_json_reserved_and_outside_list_paths(self) -> None:
        folder = self.project()
        for bad in ("bank.json", "shape.txt", "../x.txt", "rounds/001/a.txt"):
            with (
                self.subTest(path=bad),
                self.assertRaises(cwa_errors.RequestError),
            ):
                file_actions.save_list(
                    _request(
                        "save-list", folder=folder, path=bad, text="HI\n", create=True
                    )
                )
        dangling = folder / "dangling.txt"
        dangling.symlink_to(folder / "missing_inside.txt")
        with self.assertRaisesRegex(cwa_errors.RequestError, "link"):
            file_actions.save_list(
                _request(
                    "save-list",
                    folder=folder,
                    path="dangling.txt",
                    text="HI\n",
                    create=True,
                )
            )

        ext_target = self.root / "ext.txt"
        ext_target.write_text("HI\n", encoding="utf-8", newline="\n")
        ext_link = self.root / "ext_link.txt"
        ext_link.symlink_to(ext_target)
        with self.assertRaisesRegex(cwa_errors.RequestError, "resolves outside"):
            file_actions.save_list(
                _request(
                    "save-list",
                    folder=folder,
                    path="../ext_link.txt",
                    text="HI\n",
                    create=True,
                )
            )


class TestMaskParity(fx.FolderCase):
    """read-mask, clearing shape.txt, and gaps skipping mismatched masks."""

    def test_read_mask_strips_comments_and_reports_problems(self) -> None:
        folder = self.project()
        mask_file = folder / "heart.txt"
        mask_file.write_text("# title\nX. \n..\n", encoding="utf-8", newline="\n")
        ok = file_actions.read_mask(
            _request("read-mask", folder=folder, path="heart.txt")
        )
        self.assertEqual(ok.exit, 0)
        self.assertEqual(ok.result["rows"], ["X.", ".."])
        self.assertEqual(ok.result["mask_errors"], [])

        bad_file = folder / "bad.txt"
        bad_file.write_text("X.\nQ\n", encoding="utf-8", newline="\n")
        bad = file_actions.read_mask(
            _request("read-mask", folder=folder, path="bad.txt")
        )
        self.assertEqual(bad.exit, 0)
        self.assertTrue(bad.result["mask_errors"])

        with mock.patch.object(cwa_envelope, "MASK_BUDGET", 4):
            oversize = file_actions.read_mask(
                _request("read-mask", folder=folder, path="heart.txt")
            )
        self.assertEqual(oversize.exit, 2)
        self.assertEqual(oversize.result, {})
        self.assertIn("oversized", oversize.report)

    def test_save_session_removes_shape_txt_when_mask_is_cleared(self) -> None:
        folder = self.project()
        session = cwa_schema.parse_session(fx.sample_session_payload())
        cwa_session.save_session(folder, session)
        self.assertTrue((folder / "shape.txt").is_file())
        cleared = cwa_schema.default_session()
        cwa_session.save_session(folder, cleared)
        self.assertFalse((folder / "shape.txt").exists())

    def test_gaps_skips_mismatched_mask_with_warning(self) -> None:
        folder = self.sample_project()
        session = fx.fast_session()
        filled = run.fill(fx.run_request("fill", folder, session))
        assert filled.exit == 0
        resized = json.loads(json.dumps(session))
        resized["mask"] = ["...", "...", "..."]
        gaps = run.gaps(fx.run_request("gaps", folder, resized, round=1))
        self.assertEqual(gaps.exit, 0, gaps.report)
        self.assertNotIn("--mask shape.txt", gaps.report)
        self.assertTrue(
            any("skipped --mask" in w for w in gaps.warnings), gaps.warnings
        )

    def test_editable_list_refuses_symlink_ancestor_and_reserved_ancestor_inode(
        self,
    ) -> None:
        folder = self.project()
        real_dir = folder / "real_lists"
        real_dir.mkdir()
        (real_dir / "words.txt").write_text("ALPHA\n", encoding="utf-8", newline="\n")
        (folder / "link_lists").symlink_to(real_dir, target_is_directory=True)
        with self.assertRaisesRegex(cwa_errors.RequestError, "link"):
            file_actions.editable_list_path(folder, "link_lists/words.txt")
        # Direct helper check when candidate is outside folder (non-relative).
        outside = self.root / "outside.txt"
        outside.write_text("X\n", encoding="utf-8", newline="\n")
        self.assertFalse(cwa_paths.has_link_component(folder, outside))
        # Ancestor sharing a reserved inode (e.g. rounds/ via mocked matches_reserved).
        with (
            mock.patch.object(cwa_bank_actions, "matches_reserved", return_value=True),
            self.assertRaisesRegex(cwa_errors.RequestError, "project file"),
        ):
            file_actions.editable_list_path(folder, "real_lists/words.txt")


if __name__ == "__main__":  # pragma: no cover - direct-invocation entry point
    unittest.main()
