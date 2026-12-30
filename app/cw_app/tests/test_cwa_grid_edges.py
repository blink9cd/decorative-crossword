"""Grouped suite: grid, project, request, run, and session parity edge branches.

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

import cw_emit  # noqa: E402 - on sys.path once the fixtures are imported
import cw_grid_document  # noqa: E402 - same bootstrap
import cw_input  # noqa: E402 - same bootstrap
import cwa_cli_run  # noqa: E402 - same bootstrap
import cwa_envelope  # noqa: E402 - same bootstrap
import cwa_errors  # noqa: E402 - same bootstrap
import cwa_grid_actions as grid_actions  # noqa: E402 - same bootstrap
import cwa_paths  # noqa: E402 - same bootstrap
import cwa_project_actions as actions  # noqa: E402 - same bootstrap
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


class TestGridProjectRequestRunSessionEdges(fx.FolderCase):
    """Edge branches in grid, project, request, run, and session modules."""

    def test_grid_actions_edges(self) -> None:
        folder = self.sample_project()
        session = fx.fast_session()
        run.fill(fx.run_request("fill", folder, session))
        grid_file = cwa_session.round_dir(folder, 1) / "grid_source.json"
        saved_bytes = grid_file.read_bytes()

        with (
            mock.patch.object(
                cwa_paths, "read_verified_bytes", side_effect=OSError("io")
            ),
            self.assertRaisesRegex(cwa_errors.RequestError, "io"),
        ):
            grid_actions._read_round_grid(folder, 1)
        with (
            mock.patch.object(cw_input, "MAX_INPUT_BYTES", 1),
            self.assertRaisesRegex(cwa_errors.RequestError, "exceeds"),
        ):
            grid_actions._read_round_grid(folder, 1)
        grid_file.write_bytes(b"\xff")
        with self.assertRaisesRegex(cwa_errors.RequestError, "valid UTF-8"):
            grid_actions._read_round_grid(folder, 1)
        grid_file.write_text("[]", encoding="utf-8", newline="\n")
        with self.assertRaisesRegex(cwa_errors.RequestError, "JSON object"):
            grid_actions._read_round_grid(folder, 1)
        grid_file.unlink()
        with self.assertRaisesRegex(cwa_errors.RequestError, "has no grid_source"):
            grid_actions._read_round_grid(folder, 1)
        grid_file.write_bytes(saved_bytes)

        with mock.patch.object(
            cw_grid_document, "parse_document", side_effect=cw_emit.EmitError("bad doc")
        ):
            self.assertEqual(
                grid_actions.read_grid(
                    _request("read-grid", folder=folder, round=1)
                ).exit,
                2,
            )

        self.assertEqual(
            grid_actions.save_grid(
                _request("save-grid", folder=folder, round=1, rows=[])
            ).exit,
            2,
        )
        with (
            mock.patch.object(
                cwa_session, "next_round", return_value=cwa_session.ROUND_LIMIT
            ),
            self.assertRaisesRegex(cwa_errors.RequestError, "already holds"),
        ):
            grid_actions.save_grid(
                _request("save-grid", folder=folder, round=1, rows=["A"])
            )
        doc = json.loads(saved_bytes.decode("utf-8"))
        with mock.patch.object(
            cw_grid_document, "parse_document", side_effect=cw_emit.EmitError("bad doc")
        ):
            self.assertEqual(
                grid_actions.save_grid(
                    _request("save-grid", folder=folder, round=1, rows=doc["rows"])
                ).exit,
                2,
            )
        row3 = doc["rows"][3]
        doc["rows"][3] = row3[:9] + "Q" + row3[10:]
        with mock.patch.object(cwa_envelope, "SVG_BUDGET", 1):
            with_stray = grid_actions.save_grid(
                _request("save-grid", folder=folder, round=1, rows=doc["rows"])
            )
        self.assertEqual(with_stray.exit, 0)
        self.assertIn("stray letter", with_stray.report)
        self.assertTrue(with_stray.result["svg_omitted"])

        # save_grid uses dumps_document (sorted keys, < escaped as \u003c) and warns when preview produces no SVG.
        doc_with_tag = dict(doc)
        doc_with_tag["note"] = "a<b"
        grid_file.write_text(json.dumps(doc_with_tag), encoding="utf-8", newline="\n")
        no_svg = cwa_cli_run.Captured(exit=2, stdout="", stderr="preview failed\n")
        with mock.patch.object(cwa_cli_run, "run_captured", return_value=no_svg):
            warned = grid_actions.save_grid(
                _request("save-grid", folder=folder, round=1, rows=doc["rows"])
            )
        self.assertEqual(warned.exit, 0)
        self.assertIsNone(warned.result["svg_path"])
        self.assertTrue(any("preview failed" in w for w in warned.warnings))
        saved_raw = (
            cwa_session.round_dir(folder, int(str(warned.result["round"])))
            / "grid_source.json"
        ).read_text(encoding="utf-8")
        self.assertEqual(saved_raw, cw_emit.dumps_document(doc_with_tag))
        self.assertIn(r"\u003c", saved_raw)
        silent_no_svg = cwa_cli_run.Captured(exit=1, stdout="", stderr="")
        with mock.patch.object(cwa_cli_run, "run_captured", return_value=silent_no_svg):
            silent = grid_actions.save_grid(
                _request("save-grid", folder=folder, round=1, rows=doc["rows"])
            )
        self.assertTrue(any("exit 1" in w for w in silent.warnings))

        # Non-ASCII SVG within SVG_BUDGET whose ASCII-escaped envelope exceeds MAX_REPLY_BYTES.
        non_ascii_svg = "<svg>" + ("\u00e9" * (200 * 1024)) + "</svg>"
        self.assertLessEqual(
            len(non_ascii_svg.encode("utf-8")), cwa_envelope.SVG_BUDGET
        )
        before_rounds = cwa_session.round_numbers(folder)

        def write_non_ascii_svg(
            proj: Path, argv: list[str], _runner: object
        ) -> cwa_cli_run.Captured:
            out_idx = argv.index("--out") + 1
            (proj / argv[out_idx]).write_text(
                non_ascii_svg, encoding="utf-8", newline="\n"
            )
            return cwa_cli_run.Captured(exit=0, stdout="", stderr="")

        with mock.patch.object(
            cwa_cli_run, "run_captured", side_effect=write_non_ascii_svg
        ):
            fitted = grid_actions.save_grid(
                _request("save-grid", folder=folder, round=1, rows=doc["rows"])
            )
        self.assertEqual(fitted.exit, 0)
        self.assertIsNone(fitted.result["svg"])
        self.assertTrue(fitted.result["svg_omitted"])
        self.assertIn(cwa_envelope.SVG_OMITTED_WARNING, fitted.warnings)
        self.assertEqual(len(cwa_session.round_numbers(folder)), len(before_rounds) + 1)
        self.assertLessEqual(
            len(fitted.render("save-grid")) + 1, cwa_envelope.MAX_REPLY_BYTES
        )

        out_of_range = grid_actions.delete_round(
            _request("delete-round", folder=folder, round=cwa_session.ROUND_LIMIT)
        )
        self.assertEqual(out_of_range.exit, 2)
        self.assertIn("outside the valid range", out_of_range.report)

        real_is_dir = Path.is_dir

        def fail_round_dir(self_path: Path) -> bool:
            if self_path.name == "002":
                raise OSError("stat failed")
            return real_is_dir(self_path)

        with (
            mock.patch.object(Path, "is_dir", fail_round_dir),
            self.assertRaisesRegex(cwa_errors.RequestError, "could not inspect"),
        ):
            grid_actions.delete_round(_request("delete-round", folder=folder, round=2))

        with (
            mock.patch.object(shutil, "rmtree", side_effect=OSError("locked")),
            self.assertRaisesRegex(cwa_errors.RequestError, "locked"),
        ):
            grid_actions.delete_round(_request("delete-round", folder=folder, round=2))
        session["current_round"] = 1
        cwa_session.save_session(folder, cwa_schema.parse_session(session))
        kept = grid_actions.delete_round(
            _request("delete-round", folder=folder, round=2)
        )
        self.assertEqual(kept.result["current_round"], 1)
        with mock.patch.object(
            cwa_session,
            "save_session",
            side_effect=cwa_errors.RequestError("too large"),
        ):
            save_failed = grid_actions.delete_round(
                _request("delete-round", folder=folder, round=1)
            )
        self.assertEqual(save_failed.exit, 0)
        self.assertEqual(
            save_failed.result["current_round"],
            max(cwa_session.round_numbers(folder)),
        )
        self.assertTrue(
            any("current_round" in w and "too large" in w for w in save_failed.warnings)
        )
        (folder / "session.json").write_text("{", encoding="utf-8", newline="\n")
        grid_actions.delete_round(_request("delete-round", folder=folder, round=3))

        (folder / "session.json.bak").write_text("old", encoding="utf-8", newline="\n")
        self.assertEqual(grid_actions._unique_backup_name(folder), "session.json.bak-2")
        with (
            mock.patch.object(grid_actions, "_MAX_BACKUP_SUFFIX", 1),
            self.assertRaisesRegex(cwa_errors.RequestError, "backup filename"),
        ):
            grid_actions._unique_backup_name(folder)
        with (
            mock.patch.object(
                cwa_paths, "read_verified_bytes", side_effect=OSError("io")
            ),
            self.assertRaisesRegex(cwa_errors.RequestError, "io"),
        ):
            grid_actions.reset_session(_request("reset-session", folder=folder))
        with (
            mock.patch.object(cw_input, "MAX_INPUT_BYTES", 0),
            self.assertRaisesRegex(cwa_errors.RequestError, "maximum size"),
        ):
            grid_actions.reset_session(_request("reset-session", folder=folder))
        (folder / "session.json").unlink()
        (folder / "session.json").symlink_to(self.root / "missing.json")
        with self.assertRaisesRegex(cwa_errors.RequestError, "link"):
            grid_actions.reset_session(_request("reset-session", folder=folder))
        adopted = self.project()
        (adopted / "shape.txt").write_text("X.\n..\n", encoding="utf-8", newline="\n")
        (adopted / "rounds" / "001").mkdir(parents=True)
        grid_actions.delete_round(_request("delete-round", folder=adopted, round=1))
        no_sess = grid_actions.reset_session(_request("reset-session", folder=adopted))
        self.assertIsNone(no_sess.result["backup"])
        self.assertIsNone(no_sess.result["shape_backup"])
        self.assertTrue((adopted / "shape.txt").is_file())
        self.assertEqual(
            (adopted / "shape.txt").read_text(encoding="utf-8"), "X.\n..\n"
        )
        no_sess_session = no_sess.result["session"]
        assert isinstance(no_sess_session, dict)
        self.assertEqual(no_sess_session["mask"], ["X.", ".."])

        bad_shape = self.project("bad-shape")
        (bad_shape / "shape.txt").write_text("X.\nX\n", encoding="utf-8", newline="\n")
        reset_bad = grid_actions.reset_session(
            _request("reset-session", folder=bad_shape)
        )
        self.assertEqual(reset_bad.result["shape_backup"], "shape.txt.bak")
        self.assertIn("shape.txt.bak", reset_bad.report)
        self.assertEqual(
            (bad_shape / "shape.txt.bak").read_text(encoding="utf-8"), "X.\nX\n"
        )
        self.assertFalse((bad_shape / "shape.txt").exists())

        bin_shape = self.project("bin-shape")
        (bin_shape / "shape.txt").write_bytes(b"\xff\xfe")
        reset_bin = grid_actions.reset_session(
            _request("reset-session", folder=bin_shape)
        )
        self.assertEqual(reset_bin.result["shape_backup"], "shape.txt.bak")
        self.assertEqual((bin_shape / "shape.txt.bak").read_bytes(), b"\xff\xfe")

        (bin_shape / "session.json").unlink()
        (bin_shape / "shape.txt").write_text("X.\n", encoding="utf-8", newline="\n")
        with (
            mock.patch.object(
                cwa_paths, "read_verified_bytes", side_effect=OSError("shape io")
            ),
            self.assertRaisesRegex(cwa_errors.RequestError, "shape io"),
        ):
            grid_actions.reset_session(_request("reset-session", folder=bin_shape))
        with (
            mock.patch.object(cw_input, "MAX_INPUT_BYTES", 0),
            self.assertRaisesRegex(cwa_errors.RequestError, "maximum size"),
        ):
            grid_actions.reset_session(_request("reset-session", folder=bin_shape))
        (bin_shape / "shape.txt").unlink()
        (bin_shape / "shape.txt").symlink_to(self.root / "missing-shape.txt")
        link_shape = grid_actions.reset_session(
            _request("reset-session", folder=bin_shape)
        )
        self.assertIsNone(link_shape.result["shape_backup"])

        svg_dir = self.project("svg-dir")
        draft_svg = svg_dir / "draft.svg"
        draft_svg.write_bytes(b"\xff\xfe")
        self.assertIsNone(run._save_drawn_svg(svg_dir, "gaps", draft_svg))
        draft_svg.write_text("<svg/>", encoding="utf-8", newline="\n")
        with mock.patch.object(cw_input, "MAX_INPUT_BYTES", 2):
            self.assertIsNone(run._save_drawn_svg(svg_dir, "gaps", draft_svg))

    def test_project_request_run_and_session_edges(self) -> None:
        folder = self.sample_project()
        session = fx.fast_session()
        run.fill(fx.run_request("fill", folder, session))

        with mock.patch.object(Path, "exists", side_effect=OSError("stat failed")):
            refused_new = actions.new_project(_request("new-project", folder=folder))
        self.assertEqual(refused_new.exit, 2)
        self.assertIn("could not inspect", refused_new.report)

        stat_folder = self.project("stat-bank")
        (stat_folder / "dup.json").write_text("{}", encoding="utf-8", newline="\n")
        with (
            mock.patch.object(Path, "is_file", side_effect=OSError("stat failed")),
            self.assertRaisesRegex(cwa_errors.RequestError, "could not inspect"),
        ):
            actions.save_bank(
                _request("save-bank", folder=stat_folder, bank="dup.json", text="{}")
            )
        with (
            mock.patch.object(Path, "exists", side_effect=OSError("stat failed")),
            self.assertRaisesRegex(cwa_errors.RequestError, "could not inspect"),
        ):
            actions.import_words(
                _request(
                    "import-words",
                    folder=stat_folder,
                    bank="new.json",
                    words_text="VEGA\n",
                    create=True,
                )
            )
        real_is_dir = Path.is_dir

        def fail_parent_dir(self_path: Path) -> bool:
            if self_path.name == "sub":
                raise OSError("stat failed")
            return real_is_dir(self_path)

        with (
            mock.patch.object(Path, "is_dir", fail_parent_dir),
            self.assertRaisesRegex(cwa_errors.RequestError, "could not inspect"),
        ):
            actions.import_words(
                _request(
                    "import-words",
                    folder=stat_folder,
                    bank="sub/new.json",
                    words_text="VEGA\n",
                    create=True,
                )
            )
        with (
            mock.patch.object(Path, "is_file", side_effect=OSError("stat failed")),
            self.assertRaisesRegex(cwa_errors.RequestError, "could not inspect"),
        ):
            actions.import_words(
                _request(
                    "import-words",
                    folder=stat_folder,
                    bank="dup.json",
                    words_text="VEGA\n",
                    create=False,
                )
            )

        adopted = self.project()
        (adopted / "shape.txt").write_text("X.\n", encoding="utf-8", newline="\n")
        with (
            mock.patch.object(
                cwa_session, "load_session", side_effect=cwa_errors.RequestError("bad")
            ),
            self.assertRaisesRegex(cwa_errors.RequestError, "bad"),
        ):
            actions.open_project(_request("open-project", folder=adopted))

        with self.assertRaisesRegex(cwa_errors.RequestError, "unknown command-line"):
            actions.command_line(
                _request(
                    "command-line",
                    folder=folder,
                    session=session,
                    mode="bogus",
                    round=1,
                )
            )
        bad_mask = json.loads(json.dumps(session))
        bad_mask["mask"] = ["XX"]
        # Even without mocking mask_agrees_with_round, mismatched malformed mask is refused.
        refused_mismatched = actions.command_line(
            _request(
                "command-line",
                folder=folder,
                session=bad_mask,
                mode="gaps",
                round=1,
            )
        )
        self.assertEqual(refused_mismatched.exit, 2)
        self.assertIn("mask", refused_mismatched.report)
        with mock.patch.object(
            actions, "mask_agrees_with_round", return_value=(True, None)
        ):
            refused = actions.command_line(
                _request(
                    "command-line",
                    folder=folder,
                    session=bad_mask,
                    mode="gaps",
                    round=1,
                )
            )
        self.assertEqual(refused.exit, 2)
        with mock.patch.object(
            actions, "mask_agrees_with_round", return_value=(True, None)
        ):
            ok_gaps = actions.command_line(
                _request(
                    "command-line", folder=folder, session=session, mode="gaps", round=1
                )
            )
        self.assertEqual(ok_gaps.exit, 0)
        with mock.patch.object(
            actions, "mask_agrees_with_round", return_value=(False, "skipped")
        ):
            skip_gaps = actions.command_line(
                _request(
                    "command-line", folder=folder, session=session, mode="gaps", round=1
                )
            )
        self.assertEqual(skip_gaps.exit, 0)
        self.assertEqual(skip_gaps.warnings, ("skipped",))

        with self.assertRaises(cwa_errors.RequestError):
            cwa_request._rows(["ok", 1])
        self.assertIsNone(cwa_request._optional_text("target")(None))
        with self.assertRaises(cwa_errors.RequestError):
            cwa_request._optional_text("target")(123)
        with self.assertRaises(cwa_errors.RequestError):
            cwa_request._non_empty_text("path")("")

        svg_file = folder / "tmp.svg"
        svg_file.write_text("<svg/>", encoding="utf-8", newline="\n")
        with mock.patch.object(
            cwa_paths, "read_verified_bytes", side_effect=OSError("no read")
        ):
            self.assertIsNone(run._save_drawn_svg(folder, "gaps", svg_file))
        terms = folder / "terms.txt"
        terms.write_text("ZZZ\n", encoding="utf-8", newline="\n")
        excl_session = json.loads(json.dumps(session))
        excl_session["fill"]["excluded_terms"] = "terms.txt"
        excl_session["fill"]["max_blocked"] = 0.0
        excl_fill = run.fill(
            fx.run_request("fill", folder, excl_session, source_round=1)
        )
        self.assertIn(excl_fill.exit, (0, 1))

        (folder / "shape.txt").write_text("X.\n..\n", encoding="utf-8", newline="\n")
        with (
            mock.patch.object(Path, "unlink", side_effect=OSError("locked")),
            self.assertRaisesRegex(cwa_errors.RequestError, "could not remove"),
        ):
            cwa_session.save_session(folder, cwa_schema.default_session())


if __name__ == "__main__":  # pragma: no cover - direct-invocation entry point
    unittest.main()
