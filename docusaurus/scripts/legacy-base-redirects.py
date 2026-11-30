#!/usr/bin/env python3
"""Forward the old project-site URLs to the organisation site root.

The site was first published at https://aws-ai-observability.github.io/ai-observability-on-aws/.
It now lives at the root, https://aws-ai-observability.github.io/. GitHub Pages has no server-side
redirects, so after a build this writes a small page for every built route under the old prefix:

    build/ai-observability-on-aws/<route>/index.html  ->  /<route>/

Each page redirects with JavaScript (keeping the query string and #anchor) and falls back to a
meta refresh and a plain link, and names the new URL as canonical. Unknown old paths are handled
by the snippet build/404.html gets.

    python3 scripts/legacy-base-redirects.py [build-dir]
"""

from __future__ import annotations

import html
import sys
from pathlib import Path

LEGACY_PREFIX = "ai-observability-on-aws"
SITE = "https://aws-ai-observability.github.io"

PAGE = """<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Moved to {target_text}</title>
<link rel="canonical" href="{canonical}">
<meta name="robots" content="noindex">
<meta http-equiv="refresh" content="0; url={target}">
<script>location.replace({target_js} + location.search + location.hash);</script>
</head>
<body>
<p>This page has moved to <a href="{target}">{target_text}</a>.</p>
</body>
</html>
"""

# Injected into 404.html: an old-prefix URL with no generated page still lands on the new root path.
NOT_FOUND_SNIPPET = (
    "<script>(function(){var p='/" + LEGACY_PREFIX + "/';"
    "if(location.pathname.indexOf(p)===0){location.replace('/'+location.pathname.slice(p.length)"
    "+location.search+location.hash);}})();</script>"
)


def routes(build: Path) -> list[str]:
    out = []
    for page in sorted(build.rglob("index.html")):
        rel = page.parent.relative_to(build).as_posix()
        if rel == LEGACY_PREFIX or rel.startswith(LEGACY_PREFIX + "/"):
            continue
        out.append("" if rel == "." else rel + "/")
    return out


def main(argv: list[str]) -> int:
    build = Path(argv[1] if len(argv) > 1 else "build")
    if not (build / "index.html").is_file():
        print(f"error: {build} has no index.html; build the site first", file=sys.stderr)
        return 1
    written = 0
    for route in routes(build):
        target = "/" + route
        page = build / LEGACY_PREFIX / route / "index.html"
        page.parent.mkdir(parents=True, exist_ok=True)
        page.write_text(
            PAGE.format(
                target=html.escape(target, quote=True),
                target_text=html.escape(SITE + target),
                canonical=html.escape(SITE + target, quote=True),
                target_js=repr(target),
            ),
            encoding="utf-8",
        )
        written += 1
    not_found = build / "404.html"
    if not_found.is_file():
        text = not_found.read_text(encoding="utf-8")
        if NOT_FOUND_SNIPPET not in text:
            not_found.write_text(text.replace("<head>", "<head>" + NOT_FOUND_SNIPPET, 1), encoding="utf-8")
    print(f"wrote {written} redirect pages under {build / LEGACY_PREFIX}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
