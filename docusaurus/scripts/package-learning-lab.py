#!/usr/bin/env python3
"""Build a deterministic, allowlisted lab download without dependencies or secrets."""
import argparse
import io
from pathlib import Path
import zipfile

ROOT = Path(__file__).resolve().parents[2]
LAB = ROOT / 'labs' / 'checkout-otel'
DESTINATION = ROOT / 'docusaurus' / 'static' / 'downloads' / 'checkout-otel.zip'
FILES = [
    'LICENSE', 'README.md', 'package.json', 'package-lock.json', 'tsconfig.json',
    'Dockerfile', '.dockerignore', 'compose.yaml', 'compose.fault.yaml',
    'collector.yaml', 'prometheus.yaml', 'src/telemetry.ts', 'src/service.ts',
    'scripts/verify.mjs',
]


def build_archive():
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
        for relative in sorted(FILES):
            info = zipfile.ZipInfo('checkout-otel/' + relative, date_time=(2026, 11, 23, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o100644 << 16
            source = ROOT / 'LICENSE' if relative == 'LICENSE' else LAB / relative
            archive.writestr(info, source.read_bytes())
    return buffer.getvalue()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--check', action='store_true')
    args = parser.parse_args()
    payload = build_archive()
    if args.check:
        if not DESTINATION.exists() or DESTINATION.read_bytes() != payload:
            raise SystemExit('Lab archive is stale; run python3 scripts/package-learning-lab.py')
        print('Lab download matches all allowlisted source files.')
    else:
        DESTINATION.parent.mkdir(parents=True, exist_ok=True)
        DESTINATION.write_bytes(payload)
        print(f'Packaged {len(FILES)} lab files ({len(payload)} bytes).')
