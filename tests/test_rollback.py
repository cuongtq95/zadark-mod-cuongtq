"""Build a tiny synthetic ASAR and verify failed launch restores the original."""
import json
from pathlib import Path
import struct
import subprocess
import tempfile

html = "<html><head></head><body></body></html>"
files = {
    "package.json": json.dumps(dict(name="Zalo", version="99.10.1", main="bootstrap.js")),
    "bootstrap.js": "require('./main-dist/main');",
    "pc-dist/index.html": html,
    "pc-dist/znotification.html": html,
}
tree = {}
payload = bytearray()
for filename, text in files.items():
    parts = filename.split("/")
    node = tree
    for part in parts[:-1]:
        node = node.setdefault("files", {}).setdefault(part, {})
    node.setdefault("files", {})[parts[-1]] = dict(offset=str(len(payload)), size=len(text))
    payload.extend(text.encode())
header = json.dumps(tree).encode()
aligned = (len(header)+3) & ~3
archive = struct.pack("<IIII", 4, aligned+8, aligned+4, len(header)) + header.ljust(aligned, b"\0") + payload

with tempfile.TemporaryDirectory() as root:
    folder = Path(root) / "Zalo-99.10.1" / "resources"
    folder.mkdir(parents=True)
    target = folder / "app.asar"
    target.write_bytes(archive)
    args = ["pwsh", "-NoProfile", "-File", "scripts/Install.ps1", "-ZaloRoot", root]
    for mode in ([], ["-ForceDotNet"]):
        args[0] = "powershell.exe" if mode else "pwsh"
        result = subprocess.run(args + mode, capture_output=True, timeout=100)
        output = result.stdout + result.stderr
        assert result.returncode != 0 and b"SHA-256" in output, output.decode(errors="replace")
        assert target.read_bytes() == archive
        assert any(folder.glob("CuongTQ-backup-*/staging/failed.asar"))
        print("Rollback OK", mode or "Node")

    # Folder installations use per-file backups instead of replacing an archive.
    target.unlink()
    for filename, text in files.items():
        path = target / filename
        path.parent.mkdir(exist_ok=True, parents=True)
        path.write_bytes(text.encode())
    args[0] = "pwsh"
    result = subprocess.run(args, capture_output=True, timeout=100)
    assert result.returncode != 0
    actual = {f.relative_to(target).as_posix(): f.read_bytes() for f in target.rglob("*") if f.is_file()}
    assert actual == {name: text.encode() for name, text in files.items()}
    assert list(folder.glob("CuongTQ-backup-*/original/bootstrap.js"))
    print("Directory rollback OK")
