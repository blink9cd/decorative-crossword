"""Grouped suite: grid editor, source path, commands, and session parity (DCW-P03, P11, P14).

Entry point assumptions: run by the parent aggregator's `load_tests` hook; the
fixtures import puts every module on `sys.path`, so the file also runs alone.
"""

from __future__ import annotations

import json
import shutil
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import cwa_fixtures as fx  # noqa: E402 - bootstraps every import below

import cwa_errors  # noqa: E402 - on sys.path once the fixtures are imported
import cwa_grid_actions as grid_actions  # noqa: E402 - same bootstrap
import cwa_project_actions as actions  # noqa: E402 - same bootstrap
import cwa_request  # noqa: E402 - same bootstrap
import cwa_run_actions as run  # noqa: E402 - same bootstrap
import cwa_schema  # noqa: E402 - same bootstrap
import cwa_session  # noqa: E402 - same bootstrap

_HEART = fx.PROJECT / "samples" / "heart_mask"


def _request(action: str, **fields: object) -> cwa_request.Request:
    """Build a parsed request for `action`."""
    body = {
        key: str(value) if isinstance(value, Path) else value
        for key, value in fields.items()
    }
    return cwa_request.parse_request(action, json.dumps(body).encode("utf-8"))


class TestGridEditorAndSourcePath(fx.FolderCase):
    """DCW-P03: read-grid, save-grid (as a new round), external source_path, GUI remedies."""

    def setUp(self) -> None:
        super().setUp()
        self.folder = self.sample_project()
        self.session = fx.fast_session()
        filled = run.fill(fx.run_request("fill", self.folder, self.session))
        assert filled.exit == 0
        grid_path = cwa_session.round_dir(self.folder, 1) / "grid_source.json"
        doc = json.loads(grid_path.read_text(encoding="utf-8"))
        row = doc["rows"][3]
        doc["rows"][3] = row[:9] + "Q" + row[10:]
        grid_path.write_text(json.dumps(doc), encoding="utf-8", newline="\n")

    def test_read_grid_returns_rows_strays_and_sha(self) -> None:
        reply = grid_actions.read_grid(
            _request("read-grid", folder=self.folder, round=1)
        )
        self.assertEqual(reply.exit, 0, reply.report)
        self.assertEqual(reply.result["strays"], [[3, 9, "Q"]])
        self.assertEqual(len(str(reply.result["sha256"])), 64)

    def test_save_grid_publishes_new_round_clearing_stray(self) -> None:
        read = grid_actions.read_grid(
            _request("read-grid", folder=self.folder, round=1)
        )
        raw_rows = read.result["rows"]
        assert isinstance(raw_rows, list)
        rows = list(raw_rows)
        rows[3] = rows[3][:9] + "." + rows[3][10:]
        saved = grid_actions.save_grid(
            _request(
                "save-grid",
                folder=self.folder,
                round=1,
                rows=rows,
                expected_sha256=read.result["sha256"],
            )
        )
        self.assertEqual(saved.exit, 0, saved.report)
        self.assertEqual(saved.result["round"], 2)
        self.assertEqual(saved.result["strays"], [])
        self.assertEqual(saved.result["svg_path"], "rounds/002/preview.svg")
        self.assertEqual(cwa_session.round_numbers(self.folder), [1, 2])
        # Original round 1 stays intact.
        original = json.loads(
            (cwa_session.round_dir(self.folder, 1) / "grid_source.json").read_text(
                "utf-8"
            )
        )
        self.assertEqual(original["rows"][3][9], "Q")

    def test_save_grid_refuses_stale_sha_or_invalid_rows(self) -> None:
        bad_sha = grid_actions.save_grid(
            _request(
                "save-grid",
                folder=self.folder,
                round=1,
                rows=["."],
                expected_sha256="0" * 64,
            )
        )
        self.assertEqual(bad_sha.exit, 2)
        self.assertIn("changed on disk", bad_sha.report)

        bad_rows = grid_actions.save_grid(
            _request("save-grid", folder=self.folder, round=1, rows=["12"])
        )
        self.assertEqual(bad_rows.exit, 2)

    def test_fill_and_command_line_accept_external_source_path(self) -> None:
        external = self.root / "external_source.json"
        shutil.copyfile(
            cwa_session.round_dir(self.folder, 1) / "grid_source.json", external
        )
        cmd = actions.command_line(
            _request(
                "command-line",
                folder=self.folder,
                session=self.session,
                source_path=str(external),
            )
        )
        self.assertEqual(cmd.exit, 0, cmd.report)
        self.assertIn("--source", str(cmd.result["text"]))
        self.assertIn(str(external), str(cmd.result["text"]))

        filled = run.fill(
            fx.run_request("fill", self.folder, self.session, source_path=str(external))
        )
        self.assertEqual(filled.exit, 1)
        remedies = filled.result["remedies"]
        assert isinstance(remedies, list)
        self.assertTrue(any("Edit source grid" in r for r in remedies), remedies)
        self.assertFalse(any("--" in r for r in remedies), remedies)

        with self.assertRaisesRegex(cwa_errors.RequestError, "not both"):
            run.fill(
                fx.run_request(
                    "fill",
                    self.folder,
                    self.session,
                    source_round=1,
                    source_path=str(external),
                )
            )


class TestCommandLineModes(fx.FolderCase):
    """DCW-P11: command-line supports fill, fill-again, gaps, shade, and preview."""

    def setUp(self) -> None:
        super().setUp()
        self.folder = self.sample_project()
        self.session = fx.fast_session()
        run.fill(fx.run_request("fill", self.folder, self.session))

    def test_modes_produce_expected_terminal_commands(self) -> None:
        again = actions.command_line(
            _request(
                "command-line",
                folder=self.folder,
                session=self.session,
                mode="fill-again",
                source_round=1,
            )
        )
        self.assertEqual(again.exit, 0, again.report)
        self.assertIn("--source rounds/001/grid_source.json", str(again.result["text"]))

        gaps = actions.command_line(
            _request(
                "command-line",
                folder=self.folder,
                session=self.session,
                mode="gaps",
                round=1,
            )
        )
        self.assertEqual(gaps.exit, 0, gaps.report)
        self.assertIn(" gaps ", str(gaps.result["text"]))
        self.assertNotIn("mkdir -p", str(gaps.result["text"]))

        shade_session = json.loads(json.dumps(self.session))
        shade_session["shade"]["word"] = "rose"
        shade = actions.command_line(
            _request(
                "command-line",
                folder=self.folder,
                session=shade_session,
                mode="shade",
                round=1,
            )
        )
        self.assertEqual(shade.exit, 0, shade.report)
        self.assertIn(" shade ", str(shade.result["text"]))

        preview = actions.command_line(
            _request(
                "command-line",
                folder=self.folder,
                session=self.session,
                mode="preview",
                round=1,
            )
        )
        self.assertEqual(preview.exit, 0, preview.report)
        self.assertIn(" preview ", str(preview.result["text"]))


class TestAdoptDeleteReset(fx.FolderCase):
    """DCW-P14: grid_source-only adopt, delete-round, and malformed session reset."""

    def test_adopts_unmasked_grid_source_only_folder(self) -> None:
        folder = self.project()
        shutil.copyfile(_HEART / "grid_source.json", folder / "grid_source.json")
        opened = actions.open_project(_request("open-project", folder=folder))
        self.assertEqual(opened.exit, 0, opened.report)
        self.assertTrue(opened.result["adopted"])
        self.assertEqual(opened.result["rounds"], [1])
        session = opened.result["session"]
        assert isinstance(session, dict)
        self.assertEqual(session["mask"], [])
        self.assertEqual(session["current_round"], 1)

    def test_delete_round_removes_round_and_updates_current_round(self) -> None:
        folder = self.sample_project()
        session = fx.fast_session()
        run.fill(fx.run_request("fill", folder, session))
        run.fill(fx.run_request("fill", folder, session))
        session["current_round"] = 2
        cwa_session.save_session(folder, cwa_schema.parse_session(session))

        deleted = grid_actions.delete_round(
            _request("delete-round", folder=folder, round=2)
        )
        self.assertEqual(deleted.exit, 0, deleted.report)
        self.assertEqual(deleted.result["rounds"], [1])
        self.assertEqual(deleted.result["current_round"], 1)
        self.assertFalse((folder / "rounds" / "002").exists())

        missing = grid_actions.delete_round(
            _request("delete-round", folder=folder, round=9)
        )
        self.assertEqual(missing.exit, 2)

    def test_malformed_session_flagged_and_reset_backs_up_and_preserves_rounds(
        self,
    ) -> None:
        folder = self.project()
        (folder / "rounds" / "003").mkdir(parents=True)
        (folder / "session.json").write_text("{broken", encoding="utf-8", newline="\n")

        opened = actions.open_project(_request("open-project", folder=folder))
        self.assertEqual(opened.exit, 2)
        self.assertEqual(opened.result, {"session_malformed": True})

        reset = grid_actions.reset_session(_request("reset-session", folder=folder))
        self.assertEqual(reset.exit, 0, reset.report)
        self.assertEqual(reset.result["rounds"], [3])
        backup = folder / str(reset.result["backup"])
        self.assertTrue(backup.is_file())
        self.assertEqual(backup.read_text(encoding="utf-8"), "{broken")
        session = reset.result["session"]
        assert isinstance(session, dict)
        self.assertEqual(session["current_round"], 3)


if __name__ == "__main__":  # pragma: no cover - direct-invocation entry point
    unittest.main()
