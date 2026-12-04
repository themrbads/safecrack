"""Generate docs/roadmap/TRACKER.md and docs/learn/CURRICULUM.md from the verbatim roadmap.

Usage: python3 -I gen_tracker.py <master-roadmap.md> <repo-root>
Every "- item" line under a numbered section becomes one tracked row, so nothing is skipped.
"""
import re
import sys
from pathlib import Path

src, root = Path(sys.argv[1]), Path(sys.argv[2])
lines = src.read_text().splitlines()

# section -> (wave, workstream)
WS = {
    "2": ("—", "existing"),
    "3.1": ("W2", "vault-modes"), "3.2": ("W4", "tournaments"), "3.3": ("W2", "progression"),
    "3.4": ("W2", "progression"), "3.5": ("W4", "teams"), "3.6": ("W4", "head-to-head"),
    "3.7": ("W4", "spectator-events"),
    "4.1": ("W2", "profiles-stats"), "4.2": ("W2", "profiles-stats"), "4.3": ("W2", "profiles-stats"),
    "4.4": ("W3", "social-graph"),
    "5.1": ("W3", "discussions"), "5.2": ("W3", "chat"), "5.3": ("W3", "communities"),
    "5.4": ("W2", "leaderboards"), "5.5": ("W4", "spectator-events"), "5.6": ("W3", "communities"),
    "5.7": ("W3", "communities"), "5.8": ("W3", "moderation"), "5.9": ("W3", "notifications"),
    "5.10": ("W2", "sharing-growth"),
    "6.1": ("W2", "insights"), "6.2": ("W2", "profiles-stats"), "6.3": ("W2", "insights"), "6.4": ("W2", "insights"),
    "7.1": ("W5", "ai-assistant"), "7.2": ("W5", "ai-market-community"), "7.3": ("W5", "ai-assistant"),
    "7.4": ("W5", "ai-market-community"), "7.5": ("W5", "analytics-data"),
    "8.1": ("W1", "app-foundation"), "8.2": ("W1", "platform-core"), "8.3": ("W6", "solana-extras"),
    "8.4": ("W1", "indexer"), "8.5": ("W6", "solana-extras"), "8.6": ("W6", "partners"),
    "9.1": ("W6", "public-api"), "9.2": ("W6", "sdk-webhooks"), "9.3": ("W6", "sdk-webhooks"),
    "9.4": ("W6", "embed-portal"), "9.5": ("W6", "embed-portal"), "9.6": ("W6", "partners"),
    "10.1": ("W2", "progression"), "10.2": ("W2", "sharing-growth"), "10.3": ("W3", "notifications"),
    "10.4": ("W6", "solana-extras"), "10.5": ("W1", "app-foundation"),
    "11.1": ("W1", "platform-core"), "11.2": ("W1", "realtime"), "11.3": ("W1", "platform-core"),
    "11.4": ("W1", "platform-core"), "11.5": ("W1", "platform-core"), "11.6": ("W1", "platform-core"),
    "11.7": ("W7", "crank-cloudflare"), "11.8": ("W5", "ai-assistant"), "11.9": ("W7", "observability-reliability"),
    "12": ("W0", "adr"),
    "17.1": ("W1", "platform-core"), "17.2": ("W1", "indexer"), "17.3": ("W1", "indexer"),
    "17.4": ("W7", "security-compliance"), "17.5": ("W7", "observability-reliability"),
    "17.6": ("W1", "indexer"), "17.7": ("W3", "moderation"),
}
PROJECTS = {
    "01": ("W1", "platform-core"), "02": ("W2", "profiles-stats"), "03": ("W1", "realtime"),
    "04": ("W1", "indexer"), "05": ("W1", "chain-v2"), "06": ("W7", "crank-cloudflare"),
    "07": ("W2", "profiles-stats"), "08": ("W4", "tournaments"), "09": ("W3", "social-graph"),
    "10": ("W3", "communities"), "11": ("W3", "notifications"), "12": ("W5", "analytics-data"),
    "13": ("W5", "ai-assistant"), "14": ("W6", "public-api"), "15": ("W6", "embed-portal"),
    "16": ("W6", "partners"), "17": ("W7", "observability-reliability"),
}
# Part 2 audit (2026-12-04): items not fully present, keyed by (section, item number)
PART2_PARTIAL = {
    ("2.2", 5): "pointer is an index triangle + brass ring",
    ("2.3", 2): "pin/key controls not confirmed",
    ("2.4", 3): "only the pot '+' chip, no per-ticket marker",
    ("2.5", 4): "handoff timing exists, no animation",
    ("2.5", 5): "last-call colour only, no distinct locking state",
    ("2.6", 2): "percentages not confirmed in UI",
    ("2.9", 4): "one switch for sound and vibration",
}

feat_rows, learn_rows = [], []
part = None
section = None
item_no = 0
sub = ""
for raw in lines:
    s = raw.strip()
    m = re.match(r"^PART (\d+):", s)
    if m:
        part, section, item_no, sub = m.group(1), None, 0, ""
        continue
    m = re.match(r"^(\d+\.\d+) (.+)$", s)
    if m and part and m.group(1).split(".")[0] == part:
        section, item_no, sub = m.group(1), 0, m.group(2).title()
        continue
    m = re.match(r"^PROJECT (\d+): (.+)$", s)
    if m:
        section, item_no, sub = "P" + m.group(1), 0, m.group(2).title()
        continue
    m = re.match(r"^([A-F])\. (.+)$", s)
    if m and section:
        sub = sub.split(" / ")[0] + " / " + m.group(2).title()
        continue
    if part == "13" and re.match(r"^[A-Z][A-Z /]+:$", s):
        sub = sub.split(" / ")[0] + " / " + s[:-1].title()
        continue
    if not s.startswith("- ") or not section:
        continue
    item_no += 1
    text = s[2:].rstrip(".")
    if part == "13":
        learn_rows.append((f"L{section}.{item_no:02d}", sub, text))
        continue
    if section.startswith("P"):
        wave, ws = PROJECTS[section[1:]]
        fid = f"{section}.{item_no:02d}"
    else:
        key = section if section in WS else section.split(".")[0]
        if key not in WS:
            continue  # parts 1, 16, 18, 19, 20 are principles, stack notes, links or rollups
        wave, ws = WS[key]
        fid = f"F{section}.{item_no:02d}"
    status, note = "todo", ""
    if part == "2":
        note = PART2_PARTIAL.get((section, item_no), "")
        status = "partial" if note else "shipped"
        if note:
            wave, ws = "W1", "app-foundation"
    if part == "12":
        status = "evaluate"
    feat_rows.append((fid, sub, text, wave, ws, status, note))

hdr = """# Safecrack roadmap tracker

Generated from `docs/vision/master-roadmap.md` by `scripts/gen_tracker.py`. One row per roadmap line item.
Agents update **Status**, **PR** and **Notes** on their own rows only. Never delete a row; mark it `dropped` with a reason only if Heris says so.

Status values: `todo` · `research` · `building` · `review` · `shipped` · `partial` · `blocked-human` (see HUMAN-NEEDED.md) · `evaluate` (Part 12 platform, settled by an ADR).
Parts 1, 16, 18, 19 and 20 have no rows: principles, stack notes, links and rollups of items tracked here.
Part 13 (curriculum) is tracked in `docs/learn/CURRICULUM.md`.

| ID | Section | Item | Wave | Workstream | Status | PR | Notes |
|---|---|---|---|---|---|---|---|
"""
out = [hdr]
for fid, sub, text, wave, ws, status, note in feat_rows:
    out.append(f"| {fid} | {sub} | {text} | {wave} | {ws} | {status} |  | {note} |\n")
(root / "docs/roadmap").mkdir(parents=True, exist_ok=True)
(root / "docs/roadmap/TRACKER.md").write_text("".join(out))

lh = """# Curriculum map (Part 13)

Each Part 13 item points to the research notes (`docs/research/`), ADRs (`docs/adr/`) and code that teach it, so Heris can study what agents researched and built.
Agents fill **Where to learn it** when their research note or code covers an item.

| ID | Area | Topic | Where to learn it |
|---|---|---|---|
"""
lo = [lh] + [f"| {lid} | {sub} | {text} |  |\n" for lid, sub, text in learn_rows]
(root / "docs/learn").mkdir(parents=True, exist_ok=True)
(root / "docs/learn/CURRICULUM.md").write_text("".join(lo))

by_ws = {}
for r in feat_rows:
    by_ws[r[4]] = by_ws.get(r[4], 0) + 1
print(len(feat_rows), "feature rows;", len(learn_rows), "curriculum rows")
print(sorted(by_ws.items(), key=lambda x: -x[1]))
