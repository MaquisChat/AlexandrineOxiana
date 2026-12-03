#!/usr/bin/env python3
"""Build the click-through page for the owner's Mac checks.

Reads mac-checks-build-23.json and mac-checks-page.template.html (both next to
this file) and writes one HTML file to the path given as the first argument.
The page is then published with the Artifact tool (see docs/handoff/HANDOFF.md
for the page's address); it is not served from the repository.
"""
import json
import pathlib
import sys

here = pathlib.Path(__file__).resolve().parent
out = pathlib.Path(sys.argv[1]) if len(sys.argv) > 1 else here / "mac-checks-build-23.html"
data = json.loads((here / "mac-checks-build-23.json").read_text(encoding="utf-8"))
# JSON inside a <script> block: every "<" is written as < so no text can close the block.
blob = json.dumps(data, ensure_ascii=False).replace("<", "\\u003c")
template = (here / "mac-checks-page.template.html").read_text(encoding="utf-8")
if template.count("__CHECKS_JSON__") != 1:
    sys.exit("the template must contain __CHECKS_JSON__ exactly once")
out.write_text(template.replace("__CHECKS_JSON__", blob), encoding="utf-8")
print(f"wrote {out} ({out.stat().st_size} bytes, {sum(len(s['checks']) for s in data['sections'])} checks)")
