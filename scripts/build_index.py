#!/usr/bin/env python3
"""Package each validated plugin into dist/<id>.zip and rebuild index.json."""

from __future__ import annotations

import datetime as dt
import hashlib
import json
import os
import sys
import zipfile
from pathlib import Path

from validate_plugins import PLUGINS_DIR, ROOT, validate_plugin

DIST_DIR = ROOT / "dist"
INDEX_PATH = ROOT / "index.json"
REPO_RAW_BASE = os.environ.get(
    "LUROS_PLUGINS_RAW_BASE",
    "https://raw.githubusercontent.com/1103945342/LurosPlugins/main",
).rstrip("/")


def build_zip(plugin_dir: Path, output_zip: Path) -> str:
    output_zip.parent.mkdir(parents=True, exist_ok=True)
    files: list[Path] = []
    for dirpath, _, filenames in os.walk(plugin_dir):
        for fname in sorted(filenames):
            if fname in {".DS_Store", ".storage.json", ".plugin.log"}:
                continue
            files.append(Path(dirpath) / fname)
    files.sort()

    with zipfile.ZipFile(output_zip, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for file_path in files:
            rel = file_path.relative_to(plugin_dir).as_posix()
            info = zipfile.ZipInfo(rel, date_time=(2026, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            zf.writestr(info, file_path.read_bytes())

    return hashlib.sha256(output_zip.read_bytes()).hexdigest()


def main() -> int:
    plugin_dirs = sorted(p for p in PLUGINS_DIR.iterdir() if p.is_dir() and not p.name.startswith("."))
    entries = []

    for plugin_dir in plugin_dirs:
        errs = validate_plugin(plugin_dir)
        if errs:
            print(f"error: {plugin_dir.name} failed validation: {errs}", file=sys.stderr)
            return 1

        manifest = json.loads((plugin_dir / "manifest.json").read_text(encoding="utf-8"))
        pid = manifest["id"]
        zip_path = DIST_DIR / f"{pid}.zip"
        sha256 = build_zip(plugin_dir, zip_path)

        entries.append(
            {
                "id": pid,
                "name": manifest["name"],
                "localizedNames": manifest.get("localizedNames", {}),
                "version": manifest["version"],
                "author": manifest.get("author", "Luros"),
                "description": manifest.get("description", ""),
                "localizedDescriptions": manifest.get("localizedDescriptions", {}),
                "icon": manifest.get("icon"),
                "downloadURL": f"{REPO_RAW_BASE}/dist/{pid}.zip",
                "sha256": sha256,
                "homepage": f"https://github.com/1103945342/LurosPlugins/tree/main/plugins/{pid}",
            }
        )

    catalog = {
        "schemaVersion": 1,
        "generatedAt": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "plugins": entries,
    }
    INDEX_PATH.write_text(json.dumps(catalog, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"Built catalog with {len(entries)} plugin(s) -> {INDEX_PATH}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
