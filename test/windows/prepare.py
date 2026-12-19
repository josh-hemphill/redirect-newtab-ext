"""Verify the approved release archive before extracting it on a clean runner."""
import hashlib
import json
import sys
from pathlib import Path
from zipfile import ZipFile

SHA256 = "13c60af47e1c425a23ea81ba28d990e25f22dc8b645cd1c2b15fd6dc23270700"
archive = Path(__file__).parent / "fixtures/newtab-redirect-2.2.0.zip"
if hashlib.sha256(archive.read_bytes()).hexdigest() != SHA256:
    sys.exit("The Windows acceptance fixture does not match the frozen ZIP")
output = Path(sys.argv[1])
output.mkdir(exist_ok=False)
with ZipFile(archive) as package:
    package.extractall(output)
    for item in package.infolist():
        if not item.is_dir() and (output / item.filename).read_bytes() != package.read(item):
            sys.exit("Extracted bytes differ")
print(json.dumps({"candidate": SHA256, "commit": "0f0f3bcf069a2e00664acdc518d343d538cfdf92"}))
