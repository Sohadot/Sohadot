#!/usr/bin/env python3
"""Build the sharded WordNet lexicon used by the DIVE semantic module.

Usage: python3 scripts/dive/build_wordnet.py path/to/WordNet-3.0/dict

Source: Princeton WordNet 3.0, https://wordnet.princeton.edu/ (WordNet 3.0
License; the copyright notice is reproduced in data/dive/wordnet/index.json
and LICENSE-WORDNET.txt). Output is deterministic for a given input.

Each lemma key is lower-case ASCII letters only. Multi-word collocations
("ice cream") are also stored under their concatenated form ("icecream") with
the spaced form kept, so a domain label can match them. Per lemma we keep:
  f  - total sense-tagged frequency from cntlist (corpus evidence of use)
  s  - up to 2 senses: [pos, lexname, topics, gloss]
       Senses of every part of speech are ranked together by their
       sense-tagged frequency (index.sense tag counts), so the most used
       sense leads ("do" the verb, not "do" the party); ties keep part-of-
       speech order (noun, verb, adjective, adverb) and WordNet sense order.
       topics = topic domains (";c" pointers) of the synset or of its first
       two hypernym levels, as readable lemma names; gloss on sense 1, and on sense 2 when sense 1 is a person.
  p  - every part of speech the lemma has in WordNet (letters from "nvar"),
       so phrase analysis can tell what a word can be, not only its leading sense.
  c  - the spaced collocation, when the key was formed by concatenation
       (two-word collocations only, no gloss, key at most 16 letters).
  b  - base form(s) for irregular inflections from the WordNet exception
       lists (mitochondria -> mitochondrion), so the engine can lemmatise.
"""
import json
import re
import sys
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "data" / "dive" / "wordnet"
POS_FILES = {"n": "noun", "v": "verb", "a": "adj", "r": "adv"}
MAX_SENSES = 2
GLOSS_MAX = 90
COLLOCATION_MAX_KEY = 16


def load_lexnames(d):
    names = {}
    for line in (d / "lexnames").read_text().splitlines():
        num, name, _ = line.split()
        names[int(num)] = name
    return names


def parse_data(d):
    synsets = {}
    for pos, fname in POS_FILES.items():
        for line in (d / f"data.{fname}").read_text(encoding="latin-1").splitlines():
            if line.startswith("  "):
                continue
            body, _, gloss = line.partition(" | ")
            parts = body.split()
            offset, lex, ss_type = parts[0], int(parts[1]), parts[2]
            w_cnt = int(parts[3], 16)
            words = [parts[4 + 2 * i] for i in range(w_cnt)]
            i = 4 + 2 * w_cnt
            p_cnt = int(parts[i]); i += 1
            ptrs = []
            for _ in range(p_cnt):
                sym, off, ppos = parts[i], parts[i + 1], parts[i + 2]
                ptrs.append((sym, off, "a" if ppos == "s" else ppos))
                i += 4
            key = (pos, offset)
            synsets[key] = {"lex": lex, "words": words, "ptrs": ptrs, "gloss": gloss.strip()}
    return synsets


def topic_names(synsets, key, depth=2):
    found, frontier = [], [key]
    for level in range(depth + 1):
        nxt = []
        for k in frontier:
            s = synsets.get(k)
            if not s:
                continue
            for sym, off, ppos in s["ptrs"]:
                if sym == ";c":
                    t = synsets.get((ppos, off))
                    if t:
                        name = t["words"][0].split("(")[0].replace("_", " ").lower()
                        if name not in found:
                            found.append(name)
                elif sym in ("@", "@i") and level < depth:
                    nxt.append((ppos, off))
        if found:
            break
        frontier = nxt
    return found[:3]


def load_counts(d):
    counts = defaultdict(int)
    for line in (d / "cntlist.rev").read_text().splitlines():
        sense_key, _, cnt = line.split()
        lemma = sense_key.split("%")[0]
        counts[lemma] += int(cnt)
    return counts


def load_sense_counts(d):
    """Tag count of each (pos, synset offset, lemma) from index.sense."""
    out = {}
    for line in (d / "index.sense").read_text(encoding="latin-1").splitlines():
        sense_key, offset, _sense_number, tag_cnt = line.split()
        lemma, rest = sense_key.split("%", 1)
        pos = {"1": "n", "2": "v", "3": "a", "4": "r", "5": "a"}[rest[0]]
        out[(pos, offset, lemma.lower())] = int(tag_cnt)
    return out


def clean_gloss(gloss):
    gloss = gloss.split(";")[0].strip().strip('"').strip()
    if len(gloss) > GLOSS_MAX:
        gloss = gloss[:GLOSS_MAX].rsplit(" ", 1)[0] + "…"
    return gloss


def main(dict_dir):
    d = Path(dict_dir)
    lexnames = load_lexnames(d)
    synsets = parse_data(d)
    counts = load_counts(d)
    sense_counts = load_sense_counts(d)
    entries = {}
    candidates = defaultdict(list)  # key -> [(-tag count, pos rank, sense rank, pos, offset, is_coll)]
    pos_rank = {p: i for i, p in enumerate(POS_FILES)}
    for pos, fname in POS_FILES.items():
        for line in (d / f"index.{fname}").read_text(encoding="latin-1").splitlines():
            if line.startswith("  "):
                continue
            parts = line.split()
            lemma = parts[0]
            synset_cnt = int(parts[2])
            offsets = parts[-synset_cnt:]
            key = re.sub(r"[_\-]", "", lemma.lower())
            if not re.fullmatch(r"[a-z]{2,24}", key):
                continue
            is_coll = "_" in lemma or "-" in lemma
            if is_coll and (lemma.count("_") + lemma.count("-") > 1 or len(key) > COLLOCATION_MAX_KEY):
                continue
            if re.match(r"(genus|family|order|class|phylum|subfamily|suborder)[_-]", lemma):
                continue
            e = entries.setdefault(key, {"f": 0, "s": []})
            e["f"] += counts.get(lemma, 0)
            if "_" in lemma or "-" in lemma:
                e.setdefault("c", lemma.replace("_", " ").replace("-", " "))
            for rank, off in enumerate(offsets):
                tag = sense_counts.get((pos, off, lemma.lower()), 0)
                candidates[key].append((-tag, pos_rank[pos], rank, pos, off, is_coll))
    for key, cands in candidates.items():
        e = entries[key]
        e["p"] = "".join(p for p in POS_FILES if any(c[3] == p for c in cands))
        seen = set()
        for _, _, _, pos, off, is_coll in sorted(cands):
            if len(e["s"]) >= MAX_SENSES:
                break
            if (pos, off) in seen:
                continue
            seen.add((pos, off))
            s = synsets[(pos, off)]
            sense = [pos, lexnames[s["lex"]], topic_names(synsets, (pos, off))]
            # Gloss on sense 1; also on sense 2 when sense 1 is a person (an eponym such as
            # "Pitot"), so the object or concept named after them can be described.
            if not is_coll and (not e["s"] or (len(e["s"]) == 1 and e["s"][0][1] == "noun.person")):
                sense.append(clean_gloss(s["gloss"]))
            e["s"].append(sense)
    for pos, fname in POS_FILES.items():
        for line in (d / f"{fname}.exc").read_text(encoding="latin-1").splitlines():
            parts = line.split()
            if len(parts) < 2 or not re.fullmatch(r"[a-z]{2,24}", parts[0]):
                continue
            bases = [b for b in parts[1:] if re.fullmatch(r"[a-z]{2,24}", b) and b in entries and b != parts[0]]
            if bases:
                e = entries.setdefault(parts[0], {"f": 0, "s": []})
                for b in bases:
                    e.setdefault("b", [])
                    if b not in e["b"]:
                        e["b"].append(b)
    shards = defaultdict(dict)
    for key in sorted(entries):
        shards[key[:2]][key] = entries[key]
    OUT.mkdir(parents=True, exist_ok=True)
    for old in OUT.glob("*.json"):
        old.unlink()
    for shard, data in sorted(shards.items()):
        (OUT / f"{shard}.json").write_text(json.dumps(data, separators=(",", ":"), ensure_ascii=False) + "\n", encoding="utf-8")
    license_text = (d.parent / "LICENSE").read_text(encoding="latin-1").strip()
    index = {
        "source": "Princeton WordNet 3.0 (https://wordnet.princeton.edu/)",
        "license": "WordNet 3.0 License",
        "copyright_notice": license_text,
        "lemma_count": len(entries),
        "shards": sorted(shards),
        "lexnames": [lexnames[k] for k in sorted(lexnames)],
        "fields": {"f": "sense-tagged corpus frequency (cntlist)", "s": "senses ranked by tagged frequency: [pos, lexname, topic domains, gloss(first sense; also second when the first is a person)]", "p": "parts of speech the lemma has", "c": "spaced collocation form", "b": "base forms of an irregular inflection"},
    }
    (OUT / "index.json").write_text(json.dumps(index, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
    (OUT / "LICENSE-WORDNET.txt").write_text(license_text + "\n", encoding="utf-8")
    print(f"wordnet: {len(entries)} lemmas in {len(shards)} shards")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    main(sys.argv[1])
