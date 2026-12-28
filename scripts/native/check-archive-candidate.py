# SPDX-License-Identifier: Apache-2.0
"""Hash the original candidate in a workflow tar on the caller's open descriptor."""

import hashlib
import io
import posixpath
import sys
import tarfile

CANDIDATE = "bundle/candidate.json"
MAX_EVIDENCE = 8 * 1024**2


class BoundedReader(io.BufferedReader):
    """Limit metadata reads, including PAX extensions before a member is returned."""

    remaining = 64 * 1024**2

    def read(self, size=-1):
        if not 0 <= size <= min(MAX_EVIDENCE, self.remaining):
            raise ValueError("Installer archive read limit exceeded")
        data = super().read(size)
        self.remaining -= len(data)
        return data


def candidate_hash(source):
    source.seek(0)
    digest = None
    # The workflow emits an uncompressed tar. Seek past other payloads, including
    # macOS application bundles with legitimate internal symbolic links.
    with tarfile.open(fileobj=source, mode="r:") as archive:
        for index, member in enumerate(archive):
            if index >= 20_000:
                raise ValueError("Too many installer archive members")
            name = posixpath.normpath(member.name.replace("\\", "/"))
            if name.lstrip("/").casefold() != CANDIDATE:
                continue
            if (digest is not None or member.name != CANDIDATE
                    or member.type not in (tarfile.REGTYPE, tarfile.AREGTYPE)
                    or member.sparse is not None or not 0 < member.size <= MAX_EVIDENCE):
                raise ValueError("Ambiguous or unsafe archived candidate")
            with archive.extractfile(member) as data:
                digest = hashlib.sha256(data.read(member.size)).hexdigest()
    if digest is None:
        raise ValueError("Missing archived candidate")
    return digest


if __name__ == "__main__":
    try:
        with BoundedReader(io.FileIO(0, "rb", closefd=False)) as source:
            print(candidate_hash(source))
    except (OSError, tarfile.TarError, ValueError, OverflowError, RecursionError):
        sys.exit("Invalid installer archive candidate")
