"""Regression for installer permissions after Actions artifact transfer."""
import hashlib
import io
import os
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
import unittest

ARCHIVER = Path(__file__).with_name("archive-candidate.py")
CHECKER = Path(__file__).with_name("check-archive-candidate.py")


def inspect(path):
    with path.open("rb") as source:
        source.seek(0, os.SEEK_END)  # Node passes the descriptor after hashing.
        return subprocess.run(
            [sys.executable, "-I", "-B", str(CHECKER)], stdin=source,
            capture_output=True, text=True, timeout=10,
        )


class InstallerArchiveTests(unittest.TestCase):
    def test_transport_preserves_executables_and_app_bundle_contents(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            bundle = root / "bundle"
            appimage = bundle / "appimage/OpenFilm.AppImage"
            executable = bundle / "macos/OpenFilm.app/Contents/MacOS/OpenFilm"
            for path in (appimage, executable):
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(b"synthetic executable")
                path.chmod(0o755)
            (bundle / "candidate.json").write_text('{"workstationQA":"not-run"}')
            if sys.platform != "win32":
                os.symlink("OpenFilm", executable.with_name("Current"))
            archive = root / "upload/installers.tar"
            result = subprocess.run(
                [sys.executable, str(ARCHIVER), str(bundle), str(archive)],
                capture_output=True,
            )
            self.assertEqual(result.returncode, 0, result.stderr.decode())
            # Actions discards the outer archive file's executable bit only.
            archive.chmod(0o644)
            result = inspect(archive)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(
                result.stdout.strip(),
                hashlib.sha256((bundle / "candidate.json").read_bytes()).hexdigest(),
            )
            with tarfile.open(archive) as source:
                for path in (appimage, executable):
                    entry = source.getmember("bundle/" + path.relative_to(bundle).as_posix())
                    self.assertEqual(source.extractfile(entry).read(), path.read_bytes())
                    if sys.platform != "win32":
                        self.assertEqual(entry.mode & 0o777, 0o755)
                self.assertIn("bundle/candidate.json", source.getnames())
                if sys.platform != "win32":
                    link = source.getmember("bundle/macos/OpenFilm.app/Contents/MacOS/Current")
                    self.assertTrue(link.issym())
                    self.assertEqual(link.linkname, "OpenFilm")
            receipt = archive.with_suffix(".tar.sha256").read_text()
            self.assertEqual(receipt, hashlib.sha256(archive.read_bytes()).hexdigest() + "  installers.tar\n")

    def test_identity_must_be_a_single_canonical_regular_member(self):
        candidate = "bundle/candidate.json"
        regular = (candidate, tarfile.REGTYPE)
        for kind, entries in (
            ("missing", [("bundle/setup.exe", tarfile.REGTYPE)]),
            ("duplicate", [regular, regular]),
            ("case", [regular, (candidate.upper(), tarfile.REGTYPE)]),
            ("alias", [regular, ("bundle/./candidate.json", tarfile.REGTYPE)]),
            ("symlink", [(candidate, tarfile.SYMTYPE)]),
            ("hardlink", [(candidate, tarfile.LNKTYPE)]),
        ):
            with self.subTest(kind=kind), tempfile.TemporaryDirectory() as temporary:
                archive = Path(temporary) / "installers.tar"
                with tarfile.open(archive, "w") as tar:
                    for name, item_type in entries:
                        item = tarfile.TarInfo(name)
                        item.type = item_type
                        if item_type == tarfile.REGTYPE:
                            item.size = 2
                            tar.addfile(item, io.BytesIO(b"{}"))
                        else:
                            item.linkname = "other"
                            tar.addfile(item)
                self.assertNotEqual(inspect(archive).returncode, 0)

    def test_oversized_metadata_or_candidate_header_is_rejected(self):
        with tempfile.TemporaryDirectory() as temporary:
            archive = Path(temporary) / "installers.tar"
            for kind in (tarfile.XHDTYPE, tarfile.REGTYPE):
                item = tarfile.TarInfo("bundle/candidate.json")
                item.type = kind
                item.size = 8 * 1024**2 + 1
                archive.write_bytes(item.tobuf())
                self.assertNotEqual(inspect(archive).returncode, 0)


if __name__ == "__main__":
    unittest.main()
