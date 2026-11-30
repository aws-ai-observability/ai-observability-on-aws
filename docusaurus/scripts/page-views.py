#!/usr/bin/env python3
"""Page-view counters for catalog entries and learning lessons.

Counting happens in the browser: src/clientModules/pageViews.js loads a hits.sh pixel when a
counted page is shown on the production site. This script handles the other two parts:

    python3 scripts/page-views.py paths              # write src/data/counted-pages.json
    python3 scripts/page-views.py paths --check      # exit 1 if that file is stale
    python3 scripts/page-views.py snapshot build/data/page-views.json

`snapshot` reads each counter's total from the hits.sh API without incrementing it, and writes
a same-origin JSON file the cards read (the hits.sh API sends no CORS header). The deploy
workflow runs it hourly. A counter with no recorded views yet reads as 0; one that cannot be
read is written as null and shows no count.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, urlopen

SITE_DIR = Path(__file__).resolve().parents[1]
CATALOG = SITE_DIR / "static" / "catalog.json"
LEARN = SITE_DIR / "docs-learn"
PATHS_FILE = SITE_DIR / "src" / "data" / "counted-pages.json"
HOST = "aws-ai-observability.github.io"
API = "https://hits.sh/api/urns/" + HOST


def learn_slug(doc: Path) -> str:
    text = doc.read_text(encoding="utf-8")
    front = re.match(r"^---\n(.*?)\n---", text, re.S)
    if front:
        m = re.search(r"^slug:\s*['\"]?/?([^'\"\n]+?)/?['\"]?\s*$", front.group(1), re.M)
        if m:
            return m.group(1)
    return doc.stem


def counted_paths() -> list[str]:
    catalog = json.loads(CATALOG.read_text(encoding="utf-8"))
    solutions = sorted(f"/solutions/{s['slug']}/" for s in catalog["solutions"])
    lessons = sorted(f"/learn/{learn_slug(d)}/" for d in LEARN.glob("*.md*"))
    return solutions + lessons


def render_paths() -> str:
    return json.dumps(counted_paths(), indent=2) + "\n"


def read_count(path: str) -> tuple[str, int | None]:
    request = Request(API + path.rstrip("/"), headers={"User-Agent": "aws-ai-observability-site"})
    try:
        with urlopen(request, timeout=15) as response:  # noqa: S310 - fixed https URL
            total = json.load(response)["total"]
        if type(total) is not int or total < 0:
            raise ValueError("invalid count")
        return path, total
    except HTTPError as error:
        if error.code == 404:
            return path, 0  # no recorded views yet
    except (OSError, ValueError, KeyError):
        pass
    return path, None


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)
    paths = sub.add_parser("paths", help="write the list of counted pages")
    paths.add_argument("--check", action="store_true")
    snap = sub.add_parser("snapshot", help="read totals without incrementing them")
    snap.add_argument("output", type=Path)
    args = parser.parse_args(argv)

    if args.command == "paths":
        text = render_paths()
        current = PATHS_FILE.read_text(encoding="utf-8") if PATHS_FILE.exists() else ""
        if args.check:
            if current != text:
                print(f"{PATHS_FILE.relative_to(SITE_DIR)} is stale; run: python3 scripts/page-views.py paths", file=sys.stderr)
                return 1
            return 0
        if current != text:
            PATHS_FILE.parent.mkdir(parents=True, exist_ok=True)
            PATHS_FILE.write_text(text, encoding="utf-8")
        print(f"{len(json.loads(text))} counted pages", file=sys.stderr)
        return 0

    with ThreadPoolExecutor(max_workers=4) as pool:
        views = dict(pool.map(read_count, counted_paths()))
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(
        json.dumps({"updatedAt": datetime.now(timezone.utc).isoformat(), "views": views}, indent=2) + "\n",
        encoding="utf-8",
    )
    available = sum(v is not None for v in views.values())
    print(f"page views: {available}/{len(views)} counters read", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
