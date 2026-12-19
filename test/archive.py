"""Exercise the platform-specific packager twice and check the extracted release."""
import hashlib
import json
import shutil
import subprocess
import sys
from pathlib import Path
from zipfile import ZipFile

version = json.loads(Path("package.json").read_text(encoding="utf-8"))["version"]
archive = Path(f"newtab-redirect-{version}.zip")
dist = Path("dist")
output = Path(sys.argv[1])
output.mkdir(exist_ok=False)
expected = {p.relative_to(dist).as_posix(): p for p in dist.rglob("*") if p.is_file()}


def verify():
    with ZipFile(archive) as package:
        names = [item.filename for item in package.infolist() if not item.is_dir()]
        assert len(names) == len(set(names)) and set(names) == set(expected)
        for name, source in expected.items():
            assert package.read(name) == source.read_bytes(), name
        manifest = json.loads(package.read("manifest.json"))
        assert manifest["version_name"] == version
        assert manifest["version"] == version + ".0"
        assert manifest["manifest_version"] == 3
        assert manifest["permissions"] == ["storage"]
        assert manifest["chrome_url_overrides"]["newtab"] in names
        assert manifest["action"]["default_popup"] in names
    print(archive, hashlib.sha256(archive.read_bytes()).hexdigest())


verify()
with ZipFile(archive, "a") as package:
    package.writestr("stale-entry.txt", "must disappear on retry")
subprocess.run([shutil.which("pnpm"), "exec", "tsx", "scripts/create-artifact.ts"], check=True)
verify()
with ZipFile(archive) as package:
    package.extractall(output)
