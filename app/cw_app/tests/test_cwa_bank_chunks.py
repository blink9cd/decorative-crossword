"""Grouped suite: chunked reading and saving of large project-local word banks.

Entry point assumptions: run by the parent aggregator's `load_tests` hook; the
fixtures import puts every module on `sys.path`, so the file also runs alone.
"""

from __future__ import annotations

import json
import os
import sys
import time
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))

import cwa_fixtures as fx  # noqa: E402 - bootstraps every import below

import cw_input  # noqa: E402 - on sys.path once the fixtures are imported
import cwa_bank_stage  # noqa: E402 - same bootstrap
import cwa_envelope  # noqa: E402 - same bootstrap
import cwa_errors  # noqa: E402 - same bootstrap
import cwa_project_actions as actions  # noqa: E402 - same bootstrap
import cwa_request  # noqa: E402 - same bootstrap

_VALID_BANK = (
    json.dumps(
        {
            "themes": {"stars": {"label": "Stars", "summary": "Bright lights"}},
            "entries": [{"answer": "VEGA", "theme": "stars", "clue": "Lyra star"}],
        },
        indent=2,
    )
    + "\n"
)

_UPDATED_BANK = (
    json.dumps(
        {
            "themes": {"stars": {"label": "Stars", "summary": "Bright lights"}},
            "entries": [
                {"answer": "VEGA", "theme": "stars", "clue": "Lyra star"},
                {"answer": "RIGEL", "theme": "stars", "clue": "Orion foot"},
            ],
        },
        indent=2,
    )
    + "\n"
)


def _request(action: str, **fields: object) -> cwa_request.Request:
    """A request for `action`, through the real parser."""
    body = {
        key: str(value) if isinstance(value, Path) else value
        for key, value in fields.items()
    }
    return cwa_request.parse_request(action, json.dumps(body).encode("utf-8"))


class TestChunkedBankIO(fx.FolderCase):
    """Chunked read-bank and save-bank lift the 1 MiB stdout cap up to 32 MiB."""

    def test_reads_bank_exceeding_one_mib_in_bounded_chunks(self) -> None:
        folder = self.project()
        huge = folder / "huge.json"
        huge_text = "a" * (cwa_envelope.MAX_REPLY_BYTES + 123_456)
        huge.write_text(huge_text, encoding="utf-8", newline="\n")
        pieces: list[str] = []
        offset = 0
        expected_sha256: str | None = None
        chunks = 0
        while True:
            fields: dict[str, object] = {"folder": folder, "bank": "huge.json"}
            if offset > 0:
                fields["offset"] = offset
                fields["expected_sha256"] = expected_sha256
            answer = actions.read_bank(_request("read-bank", **fields))
            self.assertEqual(answer.exit, 0)
            self.assertLessEqual(
                len(answer.render("read-bank")) + 1, cwa_envelope.MAX_REPLY_BYTES
            )
            pieces.append(str(answer.result["text"]))
            expected_sha256 = str(answer.result["sha256"])
            chunks += 1
            if answer.result["done"]:
                break
            offset = int(str(answer.result["next_offset"]))
        self.assertGreater(chunks, 1)
        self.assertEqual("".join(pieces), huge_text)

        # Raw UTF-8 is under 1 MiB, but ASCII escaping (\uXXXX) pushes a single reply over.
        escaped = folder / "escaped.json"
        escaped_text = "\u00e9" * 200_000
        escaped.write_text(escaped_text, encoding="utf-8", newline="\n")
        escaped_pieces: list[str] = []
        offset = 0
        escaped_chunks = 0
        while True:
            fields = {"folder": folder, "bank": "escaped.json"}
            if offset > 0:
                fields["offset"] = offset
            answer = actions.read_bank(_request("read-bank", **fields))
            self.assertEqual(answer.exit, 0)
            self.assertLessEqual(
                len(answer.render("read-bank")) + 1, cwa_envelope.MAX_REPLY_BYTES
            )
            escaped_pieces.append(str(answer.result["text"]))
            escaped_chunks += 1
            if answer.result["done"]:
                break
            offset = int(str(answer.result["next_offset"]))
        self.assertGreater(escaped_chunks, 1)
        self.assertEqual("".join(escaped_pieces), escaped_text)

    def test_refuses_bad_offset_or_changed_file_during_chunked_read(self) -> None:
        folder = self.project()
        (folder / "bank.json").write_text(_VALID_BANK, encoding="utf-8", newline="\n")
        with self.assertRaisesRegex(cwa_errors.RequestError, "past the end"):
            actions.read_bank(
                _request(
                    "read-bank",
                    folder=folder,
                    bank="bank.json",
                    offset=len(_VALID_BANK) + 1,
                )
            )
        with self.assertRaisesRegex(cwa_errors.RequestError, "changed on disk"):
            actions.read_bank(
                _request(
                    "read-bank",
                    folder=folder,
                    bank="bank.json",
                    offset=0,
                    expected_sha256="0" * 64,
                )
            )

    def test_saves_a_valid_bank_across_multiple_chunks_and_cleans_stage(self) -> None:
        folder = self.project()
        target = folder / "bank.json"
        target.write_text(_VALID_BANK, encoding="utf-8", newline="\n")
        split = len(_UPDATED_BANK) // 2
        first = actions.save_bank(
            _request(
                "save-bank",
                folder=folder,
                bank="bank.json",
                text=_UPDATED_BANK[:split],
                chunk_id="upload-1",
                chunk_index=0,
                done=False,
            )
        )
        self.assertEqual(first.exit, 0)
        self.assertEqual(target.read_text(encoding="utf-8"), _VALID_BANK)
        final = actions.save_bank(
            _request(
                "save-bank",
                folder=folder,
                bank="bank.json",
                text=_UPDATED_BANK[split:],
                chunk_id="upload-1",
                chunk_index=1,
                done=True,
            )
        )
        self.assertEqual((final.exit, final.result), (0, {}))
        self.assertEqual(target.read_text(encoding="utf-8"), _UPDATED_BANK)
        self.assertFalse((folder / ".bank-save-upload-1.tmp").exists())

    def test_refuses_inconsistent_chunk_fields_and_cleans_stage_on_failure(
        self,
    ) -> None:
        folder = self.project()
        target = folder / "bank.json"
        target.write_text(_VALID_BANK, encoding="utf-8", newline="\n")
        with self.assertRaisesRegex(cwa_errors.RequestError, "chunk_id"):
            actions.save_bank(
                _request(
                    "save-bank",
                    folder=folder,
                    bank="bank.json",
                    text=_UPDATED_BANK,
                    chunk_index=0,
                )
            )
        with self.assertRaisesRegex(cwa_errors.RequestError, "chunk_index"):
            actions.save_bank(
                _request(
                    "save-bank",
                    folder=folder,
                    bank="bank.json",
                    text=_UPDATED_BANK,
                    chunk_id="bad-1",
                )
            )
        with self.assertRaisesRegex(cwa_errors.RequestError, "staged"):
            actions.save_bank(
                _request(
                    "save-bank",
                    folder=folder,
                    bank="bank.json",
                    text=_UPDATED_BANK,
                    chunk_id="missing-stage",
                    chunk_index=1,
                    done=True,
                )
            )
        actions.save_bank(
            _request(
                "save-bank",
                folder=folder,
                bank="bank.json",
                text="{bad",
                chunk_id="cleanup-1",
                chunk_index=0,
                done=False,
            )
        )
        refused = actions.save_bank(
            _request(
                "save-bank",
                folder=folder,
                bank="bank.json",
                text="json",
                chunk_id="cleanup-1",
                chunk_index=1,
                done=True,
            )
        )
        self.assertEqual(refused.exit, 2)
        self.assertFalse((folder / ".bank-save-cleanup-1.tmp").exists())

    def test_refuses_out_of_order_and_corrupted_chunks_and_sweeps_stale_stages(
        self,
    ) -> None:
        folder = self.project()
        target = folder / "bank.json"
        target.write_text(_VALID_BANK, encoding="utf-8", newline="\n")

        # Stale staging file is swept on chunk_index=0; fresh stage and symlink stay.
        stale = folder / ".bank-save-stale.tmp"
        stale.write_text("1\nold", encoding="utf-8", newline="\n")
        old_time = time.time() - 7200
        os.utime(stale, (old_time, old_time))
        fresh = folder / ".bank-save-fresh.tmp"
        fresh.write_text("1\nnew", encoding="utf-8", newline="\n")
        link = folder / ".bank-save-link.tmp"
        link.symlink_to(fresh)

        actions.save_bank(
            _request(
                "save-bank",
                folder=folder,
                bank="bank.json",
                text="{",
                chunk_id="order-1",
                chunk_index=0,
                done=False,
            )
        )
        self.assertFalse(stale.exists())
        self.assertTrue(fresh.exists())
        self.assertTrue(link.is_symlink())

        # Skipping chunk 1 (sending chunk_index=2) refuses and cleans stage.
        with self.assertRaisesRegex(cwa_errors.RequestError, "expected chunk 1"):
            actions.save_bank(
                _request(
                    "save-bank",
                    folder=folder,
                    bank="bank.json",
                    text="}",
                    chunk_id="order-1",
                    chunk_index=2,
                    done=True,
                )
            )
        self.assertFalse((folder / ".bank-save-order-1.tmp").exists())

        # Corrupted staging file header is refused and cleaned.
        corrupt = folder / ".bank-save-corrupt.tmp"
        corrupt.write_text("not-a-header", encoding="utf-8", newline="\n")
        with self.assertRaisesRegex(cwa_errors.RequestError, "corrupted"):
            actions.save_bank(
                _request(
                    "save-bank",
                    folder=folder,
                    bank="bank.json",
                    text="}",
                    chunk_id="corrupt",
                    chunk_index=1,
                    done=True,
                )
            )
        self.assertFalse(corrupt.exists())

    def test_refuses_lone_surrogates_in_single_and_chunked_saves(self) -> None:
        folder = self.project()
        target = folder / "bank.json"
        target.write_text(_VALID_BANK, encoding="utf-8", newline="\n")
        lone = '{"themes":{},"entries":[{"answer":"VEGA","clue":"\ud800"}]}'
        with self.assertRaisesRegex(cwa_errors.RequestError, "not valid UTF-8"):
            actions.save_bank(
                _request("save-bank", folder=folder, bank="bank.json", text=lone)
            )
        actions.save_bank(
            _request(
                "save-bank",
                folder=folder,
                bank="bank.json",
                text='{"themes":{}',
                chunk_id="surr-1",
                chunk_index=0,
                done=False,
            )
        )
        with self.assertRaisesRegex(cwa_errors.RequestError, "not valid UTF-8"):
            actions.save_bank(
                _request(
                    "save-bank",
                    folder=folder,
                    bank="bank.json",
                    text="\ud800",
                    chunk_id="surr-1",
                    chunk_index=1,
                    done=True,
                )
            )
        self.assertFalse((folder / ".bank-save-surr-1.tmp").exists())

    def test_refuses_oversize_single_and_chunked_saves(self) -> None:
        folder = self.project()
        target = folder / "bank.json"
        target.write_text(_VALID_BANK, encoding="utf-8", newline="\n")
        with mock.patch.object(cw_input, "MAX_INPUT_BYTES", 8):
            with self.assertRaisesRegex(cwa_errors.RequestError, "larger than"):
                actions.save_bank(
                    _request(
                        "save-bank", folder=folder, bank="bank.json", text=_UPDATED_BANK
                    )
                )
            with self.assertRaisesRegex(cwa_errors.RequestError, "larger than"):
                actions.save_bank(
                    _request(
                        "save-bank",
                        folder=folder,
                        bank="bank.json",
                        text="123456789",
                        chunk_id="big-1",
                        chunk_index=0,
                        done=False,
                    )
                )

    def test_refuses_oversize_stage_metadata_before_writing_data(self) -> None:
        folder = self.project()
        target = folder / "bank.json"
        target.write_text(_VALID_BANK, encoding="utf-8", newline="\n")
        with (
            mock.patch.object(cwa_bank_stage, "_MAX_META_BYTES", 4),
            self.assertRaisesRegex(cwa_errors.RequestError, "stage metadata"),
        ):
            actions.save_bank(
                _request(
                    "save-bank",
                    folder=folder,
                    bank="bank.json",
                    text='{"themes":{}',
                    chunk_id="meta-big",
                    chunk_index=0,
                    done=False,
                )
            )
        self.assertFalse((folder / ".bank-save-meta-big.tmp").exists())
        self.assertFalse((folder / ".bank-save-meta-big.data.tmp").exists())


if __name__ == "__main__":  # pragma: no cover - direct-invocation entry point
    unittest.main()
