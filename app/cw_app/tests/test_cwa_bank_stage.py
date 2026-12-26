"""Grouped suite: bank binding, ASCII-digit header checks, and O(N) chunk staging.

Entry point assumptions: run by the parent aggregator's `load_tests` hook; the
fixtures import puts every module on `sys.path`, so the file also runs alone.
"""

from __future__ import annotations

import errno
import json
import os
import stat
import sys
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))

import cwa_fixtures as fx  # noqa: E402 - bootstraps every import below

import cw_emit  # noqa: E402 - on sys.path once the fixtures are imported
import cw_input  # noqa: E402 - same bootstrap
import cwa_bank_stage  # noqa: E402 - same bootstrap
import cwa_envelope  # noqa: E402 - same bootstrap
import cwa_errors  # noqa: E402 - same bootstrap
import cwa_paths  # noqa: E402 - same bootstrap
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


def _save_chunk(
    folder: Path,
    chunk_id: str,
    index: int,
    text: str,
    *,
    bank: str = "bank.json",
    done: bool = True,
) -> cwa_envelope.Answer:
    """Send one chunked `save-bank` request through `actions.save_bank`."""
    return actions.save_bank(
        _request(
            "save-bank",
            folder=folder,
            bank=bank,
            text=text,
            chunk_id=chunk_id,
            chunk_index=index,
            done=done,
        )
    )


class TestChunkStageHardening(fx.FolderCase):
    """Chunked `save-bank` binds bank identity, enforces ASCII digits, and appends O(N)."""

    def test_refuses_cross_bank_confusion_and_cleans_stage(self) -> None:
        folder = self.project()
        bank_a = folder / "a.json"
        bank_b = folder / "b.json"
        bank_a.write_text(_VALID_BANK, encoding="utf-8", newline="\n")
        bank_b.write_text(_VALID_BANK, encoding="utf-8", newline="\n")
        split = len(_UPDATED_BANK) // 2
        _save_chunk(
            folder, "cross-1", 0, _UPDATED_BANK[:split], bank="a.json", done=False
        )
        with self.assertRaisesRegex(cwa_errors.RequestError, "a.json"):
            _save_chunk(folder, "cross-1", 1, _UPDATED_BANK[split:], bank="b.json")
        self.assertEqual(bank_b.read_text(encoding="utf-8"), _VALID_BANK)
        self.assertFalse((folder / ".bank-save-cross-1.tmp").exists())
        self.assertFalse((folder / ".bank-save-cross-1.data.tmp").exists())

    def test_refuses_non_ascii_unicode_digits_in_stage_header(self) -> None:
        folder = self.project()
        (folder / "bank.json").write_text(_VALID_BANK, encoding="utf-8", newline="\n")
        for bad_digit in ("\u00b2", "\u0661"):
            stage = folder / ".bank-save-uni.tmp"
            stage.write_text(
                f'{bad_digit}\n0\n"bank.json"\n', encoding="utf-8", newline="\n"
            )
            with self.assertRaisesRegex(cwa_errors.RequestError, "corrupted"):
                _save_chunk(folder, "uni", 1, "}")
            self.assertFalse(stage.exists())

    def test_appends_chunks_without_quadratic_full_rewrites(self) -> None:
        folder = self.project()
        target = folder / "bank.json"
        target.write_text(_VALID_BANK, encoding="utf-8", newline="\n")
        parts = [
            '{"themes":{},',
            '"entries":[',
            '{"answer":"VEGA"},',
            '{"answer":"RIGEL"}]}' + "\n",
        ]
        written_sizes: list[tuple[str, int]] = []
        real_write = cw_emit.write_atomically

        def spy_write(path: Path, text: str) -> None:
            written_sizes.append((path.name, len(text)))
            real_write(path, text)

        with mock.patch.object(cw_emit, "write_atomically", spy_write):
            for idx, part in enumerate(parts):
                answer = _save_chunk(
                    folder, "linear-1", idx, part, done=idx == len(parts) - 1
                )
                self.assertEqual(answer.exit, 0)
        data_rewrites = [
            name for name, _ in written_sizes if name == ".bank-save-linear-1.data.tmp"
        ]
        self.assertEqual(len(data_rewrites), 1)
        self.assertFalse((folder / ".bank-save-linear-1.tmp").exists())
        self.assertFalse((folder / ".bank-save-linear-1.data.tmp").exists())
        self.assertEqual(target.read_text(encoding="utf-8"), "".join(parts))

    def test_single_done_chunk_and_corrupt_meta_or_data_stage_paths(self) -> None:
        folder = self.project()
        target = folder / "bank.json"
        target.write_text(_VALID_BANK, encoding="utf-8", newline="\n")

        direct = _save_chunk(folder, "direct-1", 0, _UPDATED_BANK)
        self.assertEqual(direct.exit, 0)
        self.assertFalse((folder / ".bank-save-direct-1.tmp").exists())
        self.assertFalse((folder / ".bank-save-direct-1.data.tmp").exists())

        for bad_line in ("not-json", "123"):
            meta = folder / ".bank-save-badmeta.tmp"
            meta.write_text(f"1\n0\n{bad_line}\n", encoding="utf-8", newline="\n")
            with self.assertRaisesRegex(cwa_errors.RequestError, "corrupted"):
                _save_chunk(folder, "badmeta", 1, "}")

        for done_flag in (False, True):
            meta = folder / ".bank-save-baddata.tmp"
            meta.write_text('1\n5\n"bank.json"\n', encoding="utf-8", newline="\n")
            with self.assertRaisesRegex(cwa_errors.RequestError, "corrupted"):
                _save_chunk(folder, "baddata", 1, "}", done=done_flag)
            data = folder / ".bank-save-baddata.data.tmp"
            meta.write_text('1\n5\n"bank.json"\n', encoding="utf-8", newline="\n")
            data.write_text("hi", encoding="utf-8", newline="\n")
            with self.assertRaisesRegex(cwa_errors.RequestError, "corrupted"):
                _save_chunk(folder, "baddata", 1, "}", done=done_flag)

        _save_chunk(folder, "big2", 0, "123456789012345", done=False)
        with (
            mock.patch.object(cw_input, "MAX_INPUT_BYTES", 24),
            self.assertRaisesRegex(cwa_errors.RequestError, "larger than"),
        ):
            _save_chunk(folder, "big2", 1, "1234567890")
        self.assertFalse((folder / ".bank-save-big2.tmp").exists())
        self.assertFalse((folder / ".bank-save-big2.data.tmp").exists())

    def test_stage_open_enforces_nonblock_reparse_and_toctou_checks(self) -> None:
        folder = self.project()
        (folder / "bank.json").write_text(_VALID_BANK, encoding="utf-8", newline="\n")
        expected_append = (
            os.O_WRONLY
            | os.O_APPEND
            | getattr(os, "O_NONBLOCK", 0)
            | getattr(os, "O_NOCTTY", 0)
            | getattr(os, "O_BINARY", 0)
            | getattr(os, "O_NOFOLLOW", 0)
        )
        self.assertEqual(cwa_paths.append_flags() & expected_append, expected_append)

        # Windows reparse point on meta is refused and cleaned.
        meta = folder / ".bank-save-reparse.tmp"
        data = folder / ".bank-save-reparse.data.tmp"
        meta.write_text('1\n2\n"bank.json"\n', encoding="utf-8", newline="\n")
        data.write_bytes(b"{}")
        real_lstat = Path.lstat

        def fake_reparse_lstat(path_self: Path) -> object:
            if path_self == meta:
                return mock.MagicMock(
                    st_mode=stat.S_IFREG | 0o644,
                    st_file_attributes=0x400,
                )
            return real_lstat(path_self)

        with (
            mock.patch.object(Path, "lstat", fake_reparse_lstat),
            self.assertRaisesRegex(cwa_errors.RequestError, "reparse|link|corrupted"),
        ):
            _save_chunk(folder, "reparse", 1, "}")
        self.assertFalse(meta.exists())
        self.assertFalse(data.exists())

        # (st_dev, st_ino) swap between lstat and fstat on data is refused and cleaned.
        meta = folder / ".bank-save-swap.tmp"
        data = folder / ".bank-save-swap.data.tmp"
        meta.write_text('1\n2\n"bank.json"\n', encoding="utf-8", newline="\n")
        data.write_bytes(b"{}")
        data_stat = data.lstat()
        swapped = mock.MagicMock(
            st_mode=data_stat.st_mode,
            st_dev=data_stat.st_dev,
            st_ino=data_stat.st_ino + 1,
            st_size=2,
        )
        real_fstat = os.fstat
        calls = 0

        def swap_second_fstat(fd: int) -> object:
            nonlocal calls
            calls += 1
            return swapped if calls == 2 else real_fstat(fd)

        with (
            mock.patch.object(os, "fstat", swap_second_fstat),
            self.assertRaisesRegex(cwa_errors.RequestError, "replaced|corrupted"),
        ):
            _save_chunk(folder, "swap", 1, "}", done=False)
        self.assertFalse(meta.exists())
        self.assertFalse(data.exists())

        # ELOOP, non-link OSError, non-regular lstat/fstat, zero inode, growth, bad UTF-8.
        meta = folder / ".bank-save-eloop.tmp"
        meta.write_text('1\n2\n"bank.json"\n', encoding="utf-8", newline="\n")
        with (
            mock.patch.object(cwa_paths, "_O_NOFOLLOW", 1),
            mock.patch.object(
                os, "open", side_effect=OSError(errno.ELOOP, "too many links")
            ),
            self.assertRaisesRegex(cwa_errors.RequestError, "link|corrupted"),
        ):
            _save_chunk(folder, "eloop", 1, "}")

        meta = folder / ".bank-save-perm.tmp"
        meta.write_text('1\n2\n"bank.json"\n', encoding="utf-8", newline="\n")
        with (
            mock.patch.object(
                os, "open", side_effect=PermissionError(errno.EACCES, "denied")
            ),
            self.assertRaisesRegex(cwa_errors.RequestError, "corrupted"),
        ):
            _save_chunk(folder, "perm", 1, "}")

        dir_meta = folder / ".bank-save-dirmeta.tmp"
        dir_meta.mkdir()
        with self.assertRaisesRegex(cwa_errors.RequestError, "regular"):
            _save_chunk(folder, "dirmeta", 1, "}")

        meta = folder / ".bank-save-zeroino.tmp"
        meta.write_text('1\n2\n"bank.json"\n', encoding="utf-8", newline="\n")
        zero_ino = mock.MagicMock(
            st_mode=stat.S_IFREG | 0o644,
            st_dev=1,
            st_ino=0,
            st_size=2,
            st_file_attributes=0,
        )
        with (
            mock.patch.object(cwa_paths, "_O_NOFOLLOW", 0),
            mock.patch.object(Path, "lstat", return_value=zero_ino),
            mock.patch.object(os, "fstat", return_value=zero_ino),
            self.assertRaisesRegex(cwa_errors.RequestError, "swap"),
        ):
            _save_chunk(folder, "zeroino", 1, "}")

        meta = folder / ".bank-save-fifo.tmp"
        meta.write_text('1\n2\n"bank.json"\n', encoding="utf-8", newline="\n")
        meta_stat = meta.lstat()
        fifo_stat = mock.MagicMock(
            st_mode=stat.S_IFIFO | 0o600,
            st_dev=meta_stat.st_dev,
            st_ino=meta_stat.st_ino,
            st_size=0,
        )
        with (
            mock.patch.object(os, "fstat", return_value=fifo_stat),
            self.assertRaisesRegex(cwa_errors.RequestError, "regular"),
        ):
            _save_chunk(folder, "fifo", 1, "}")

        # Post-fstat growth hits the bounded read cap and fails cleanly.
        meta = folder / ".bank-save-grow.tmp"
        data = folder / ".bank-save-grow.data.tmp"
        meta.write_text('1\n2\n"bank.json"\n', encoding="utf-8", newline="\n")
        data.write_bytes(b"12345")
        data_stat = data.lstat()
        short_stat = mock.MagicMock(
            st_mode=data_stat.st_mode,
            st_dev=data_stat.st_dev,
            st_ino=data_stat.st_ino,
            st_size=2,
        )
        calls = 0

        def short_second_fstat(fd: int) -> object:
            nonlocal calls
            calls += 1
            return short_stat if calls == 2 else real_fstat(fd)

        with (
            mock.patch.object(os, "fstat", short_second_fstat),
            self.assertRaisesRegex(cwa_errors.RequestError, "corrupted"),
        ):
            _save_chunk(folder, "grow", 1, "}")

        # Non-UTF-8 bytes in meta or data raise RequestError and clean up.
        bad_meta = folder / ".bank-save-utfmeta.tmp"
        bad_meta.write_bytes(b"\xff\xfe")
        with self.assertRaisesRegex(cwa_errors.RequestError, "could not read"):
            _save_chunk(folder, "utfmeta", 1, "}")

        meta = folder / ".bank-save-utfdata.tmp"
        data = folder / ".bank-save-utfdata.data.tmp"
        meta.write_text('1\n2\n"bank.json"\n', encoding="utf-8", newline="\n")
        data.write_bytes(b"\xff\xfe")
        with self.assertRaisesRegex(cwa_errors.RequestError, "could not read"):
            _save_chunk(folder, "utfdata", 1, "}")

    def test_refuses_oversize_meta_and_huge_digit_header_as_request_error(self) -> None:
        folder = self.project()
        (folder / "bank.json").write_text(_VALID_BANK, encoding="utf-8", newline="\n")
        huge_digits = "9" * 5000
        meta = folder / ".bank-save-digits.tmp"
        meta.write_text(
            f'{huge_digits}\n0\n"bank.json"\n', encoding="utf-8", newline="\n"
        )
        with self.assertRaisesRegex(cwa_errors.RequestError, "corrupted"):
            _save_chunk(folder, "digits", 1, "}")
        self.assertFalse(meta.exists())

        meta_big = folder / ".bank-save-bigmeta.tmp"
        meta_big.write_text(
            "1\n0\n" + ("a" * 16_384) + "\n", encoding="utf-8", newline="\n"
        )
        with self.assertRaisesRegex(cwa_errors.RequestError, "corrupted"):
            _save_chunk(folder, "bigmeta", 1, "}")
        self.assertFalse(meta_big.exists())

    def test_multi_chunk_round_trip_preserves_crlf_and_bom_parity(self) -> None:
        folder = self.project()
        target = folder / "bank.json"
        target.write_text(_VALID_BANK, encoding="utf-8", newline="\n")
        crlf_bank = _UPDATED_BANK.replace("\n", "\r\n")
        p1, p2 = len(crlf_bank) // 3, (2 * len(crlf_bank)) // 3
        parts = [crlf_bank[:p1], crlf_bank[p1:p2], crlf_bank[p2:]]
        for idx, part in enumerate(parts):
            answer = actions.save_bank(
                _request(
                    "save-bank",
                    folder=folder,
                    bank="bank.json",
                    text=part,
                    chunk_id="crlf-1",
                    chunk_index=idx,
                    done=idx == len(parts) - 1,
                )
            )
            self.assertEqual(answer.exit, 0)
        self.assertEqual(target.read_bytes(), crlf_bank.encode("utf-8"))

        # Leading BOM in chunk 0 behaves like single-chunk save (exit 2 JSON refusal).
        bom_bank = "\ufeff" + _UPDATED_BANK
        split = len(bom_bank) // 2
        _save_chunk(folder, "bom-1", 0, bom_bank[:split], done=False)
        bom_reply = actions.save_bank(
            _request(
                "save-bank",
                folder=folder,
                bank="bank.json",
                text=bom_bank[split:],
                chunk_id="bom-1",
                chunk_index=1,
                done=True,
            )
        )
        self.assertEqual(bom_reply.exit, 2)

    def test_write_meta_emit_error_cleans_up_orphaned_data_stage(self) -> None:
        folder = self.project()
        (folder / "bank.json").write_text(_VALID_BANK, encoding="utf-8", newline="\n")
        real_write = cw_emit.write_atomically

        def fail_on_meta(path: Path, text: str) -> None:
            if path.name == ".bank-save-orphan.tmp":
                raise cw_emit.EmitError("disk full")
            real_write(path, text)

        with (
            mock.patch.object(cw_emit, "write_atomically", fail_on_meta),
            self.assertRaisesRegex(cwa_errors.RequestError, "disk full"),
        ):
            _save_chunk(folder, "orphan", 0, '{"themes":{}', done=False)
        self.assertFalse((folder / ".bank-save-orphan.tmp").exists())
        self.assertFalse((folder / ".bank-save-orphan.data.tmp").exists())

    def test_append_data_handles_oserror_and_zero_write_and_cleans_stage(self) -> None:
        folder = self.project()
        (folder / "bank.json").write_text(_VALID_BANK, encoding="utf-8", newline="\n")
        _save_chunk(folder, "werr", 0, '{"themes":{}', done=False)
        with (
            mock.patch.object(os, "write", side_effect=OSError("no space")),
            self.assertRaisesRegex(cwa_errors.RequestError, "no space"),
        ):
            _save_chunk(folder, "werr", 1, "}", done=False)
        self.assertFalse((folder / ".bank-save-werr.tmp").exists())
        self.assertFalse((folder / ".bank-save-werr.data.tmp").exists())

        _save_chunk(folder, "wzero", 0, '{"themes":{}', done=False)
        with (
            mock.patch.object(os, "write", return_value=0),
            self.assertRaisesRegex(cwa_errors.RequestError, "corrupted"),
        ):
            _save_chunk(folder, "wzero", 1, "}", done=False)
        self.assertFalse((folder / ".bank-save-wzero.tmp").exists())
        self.assertFalse((folder / ".bank-save-wzero.data.tmp").exists())

    def test_read_meta_uses_cw_json_rejecting_nan_and_deep_nesting(self) -> None:
        folder = self.project()
        (folder / "bank.json").write_text(_VALID_BANK, encoding="utf-8", newline="\n")
        loads = cwa_bank_stage.cw_json.loads
        cases = (
            ("nan-meta", "NaN"),
            ("deep-meta", "[" * 2000 + "]" * 2000),
            ("dup-meta", '{"a":1,"a":2}'),
        )
        for cid, bad_json in cases:
            meta = folder / f".bank-save-{cid}.tmp"
            meta.write_text(f"1\n0\n{bad_json}\n", encoding="utf-8", newline="\n")
            with (
                self.subTest(cid=cid),
                mock.patch.object(cwa_bank_stage.cw_json, "loads", wraps=loads) as spy,
                self.assertRaisesRegex(cwa_errors.RequestError, "corrupted"),
            ):
                _save_chunk(folder, cid, 1, "}")
            spy.assert_any_call(bad_json)
            self.assertFalse(meta.exists())

    def test_sweep_stale_stages_skips_reparse_point_via_single_lstat(self) -> None:
        folder = self.project()
        stale = folder / ".bank-save-reparse.tmp"
        stale.write_text('1\n0\n"b.json"\n', encoding="utf-8", newline="\n")
        os.utime(stale, (0, 0))  # backdate so unfixed entry.stat() would unlink
        real_lstat, real_stat = Path.lstat, Path.stat
        lstat_calls = 0
        reparse = mock.MagicMock(
            st_mode=stat.S_IFREG | 0o600, st_file_attributes=0x400, st_mtime=0.0
        )

        def tracked_lstat(p: Path) -> object:
            nonlocal lstat_calls
            if p == stale:
                lstat_calls += 1
                return reparse
            return real_lstat(p)

        def forbid_stat(p: Path, *, follow_symlinks: bool = True) -> os.stat_result:
            if p == stale:
                raise AssertionError("sweep_stale_stages must not call entry.stat()")
            return real_stat(p, follow_symlinks=follow_symlinks)

        with (
            mock.patch.object(Path, "lstat", tracked_lstat),
            mock.patch.object(Path, "stat", forbid_stat),
        ):
            cwa_bank_stage.sweep_stale_stages(folder)
        self.assertEqual(lstat_calls, 1)
        self.assertTrue(stale.exists())


if __name__ == "__main__":  # pragma: no cover - direct-invocation entry point
    unittest.main()
