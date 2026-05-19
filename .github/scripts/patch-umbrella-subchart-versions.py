#!/usr/bin/env python3
"""
On tag releases, the umbrella chart and each subchart get their version +
appVersion bumped to the tag. The umbrella's dependencies block also
references each subchart by version — if we leave that stale, `helm
dependency build` happily serves the previous build's subchart against
the new umbrella from its local cache.

Usage: patch-umbrella-subchart-versions.py <umbrella-Chart.yaml> <version>
"""
import re
import sys

if len(sys.argv) != 3:
    sys.exit(f"usage: {sys.argv[0]} <umbrella-Chart.yaml> <version>")

path, version = sys.argv[1], sys.argv[2]
with open(path) as f:
    data = f.read()
data = re.sub(
    r"^(\s+-\s+name:.*\n\s+version:\s+).*$",
    r"\g<1>" + version,
    data,
    flags=re.MULTILINE,
)
with open(path, "w") as f:
    f.write(data)
