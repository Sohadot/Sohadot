#!/usr/bin/env python3
"""Build data/dive/psl.json from the Public Suffix List.

Usage: python3 scripts/dive/build_psl.py path/to/public_suffix_list.dat

Download the list only from https://publicsuffix.org/list/public_suffix_list.dat
(Mozilla Public License 2.0). Rules are stored in their ASCII (Punycode) form so
the engine can match them against normalised ASCII hostnames. The ICANN and
PRIVATE sections are kept apart: a name registered under a private suffix
(for example foo.github.io) is not a registry-level domain.
"""
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "data" / "dive" / "psl.json"


def to_ascii(rule: str) -> str:
    prefix = ""
    if rule.startswith("!"):
        prefix, rule = "!", rule[1:]
    labels = []
    for label in rule.split("."):
        if label == "*" or label.isascii():
            labels.append(label.lower())
        else:
            labels.append(label.encode("idna").decode("ascii"))
    return prefix + ".".join(labels)


def main(src: str) -> None:
    text = Path(src).read_text(encoding="utf-8")
    version = re.search(r"// VERSION: (\S+)", text)
    commit = re.search(r"// COMMIT: (\S+)", text)
    section, icann, private = None, [], []
    for raw in text.splitlines():
        line = raw.strip()
        if "===BEGIN ICANN DOMAINS===" in line:
            section = icann
        elif "===BEGIN PRIVATE DOMAINS===" in line:
            section = private
        elif "===END" in line:
            section = None
        elif line and not line.startswith("//") and section is not None:
            section.append(to_ascii(line.split()[0]))
    data = {
        "source": "https://publicsuffix.org/list/public_suffix_list.dat",
        "license": "MPL-2.0 (https://mozilla.org/MPL/2.0/)",
        "version": version.group(1) if version else None,
        "commit": commit.group(1) if commit else None,
        "icann": sorted(set(icann)),
        "private": sorted(set(private)),
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(data, separators=(",", ":")) + "\n", encoding="utf-8")
    print(f"psl.json: {len(data['icann'])} ICANN rules, {len(data['private'])} private rules, version {data['version']}")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    main(sys.argv[1])
