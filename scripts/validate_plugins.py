#!/usr/bin/env python3
"""Validate all plugins under plugins/ for schema, 13-language coverage, and safety."""

from __future__ import annotations

import json
import os
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PLUGINS_DIR = ROOT / "plugins"

REQUIRED_LANGUAGES = [
    "en",
    "zh-Hans",
    "zh-Hant",
    "ja",
    "ko",
    "de",
    "fr",
    "es",
    "it",
    "pt-BR",
    "ru",
    "ar",
    "tr",
    "vi",
]

ID_RE = re.compile(r"^[a-z0-9][a-z0-9._-]{0,94}[a-z0-9]$")
SEMVER_RE = re.compile(r"^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$")


def check_safe_relpath(base: Path, rel: str, label: str, errors: list[str]) -> None:
    if not rel or rel.startswith("/") or ".." in Path(rel).parts or "\\" in rel:
        errors.append(f"{label}: unsafe relative path '{rel}'")
        return
    target = (base / rel).resolve()
    try:
        target.relative_to(base.resolve())
    except ValueError:
        errors.append(f"{label}: path escapes plugin directory '{rel}'")
        return
    if not target.is_file():
        errors.append(f"{label}: referenced file does not exist '{rel}'")


def validate_plugin(plugin_dir: Path) -> list[str]:
    errors: list[str] = []
    folder_id = plugin_dir.name
    if not ID_RE.match(folder_id):
        errors.append(f"invalid folder/plugin id '{folder_id}'")

    for dirpath, dirnames, filenames in os.walk(plugin_dir):
        for name in list(dirnames) + list(filenames):
            full = Path(dirpath) / name
            if full.is_symlink():
                errors.append(f"symlinks are forbidden in plugins: {full.relative_to(plugin_dir)}")

    manifest_path = plugin_dir / "manifest.json"
    if not manifest_path.is_file():
        return errors + ["missing manifest.json"]

    try:
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    except Exception as exc:
        return errors + [f"invalid JSON in manifest.json: {exc}"]

    if manifest.get("schemaVersion") != 1:
        errors.append("manifest.schemaVersion must be 1")

    if manifest.get("id") != folder_id:
        errors.append(f"manifest.id '{manifest.get('id')}' must match directory name '{folder_id}'")

    if not isinstance(manifest.get("name"), str) or not manifest["name"].strip():
        errors.append("manifest.name must be a non-empty string")

    version = manifest.get("version")
    if not isinstance(version, str) or not SEMVER_RE.match(version):
        errors.append(f"manifest.version '{version}' must be semver (e.g. 1.0.0)")

    for field in ("localizedNames", "localizedDescriptions"):
        mapping = manifest.get(field)
        if not isinstance(mapping, dict):
            errors.append(f"manifest.{field} must be an object with all 13 required languages")
            continue
        missing = [lang for lang in REQUIRED_LANGUAGES if not isinstance(mapping.get(lang), str) or not mapping[lang].strip()]
        if missing:
            errors.append(f"manifest.{field} missing languages: {', '.join(missing)}")

    main_rel = manifest.get("main")
    if main_rel is not None:
        if not isinstance(main_rel, str):
            errors.append("manifest.main must be a string")
        else:
            check_safe_relpath(plugin_dir, main_rel, "manifest.main", errors)

    ui = manifest.get("ui")
    if ui is not None:
        if not isinstance(ui, dict) or not isinstance(ui.get("entry"), str):
            errors.append("manifest.ui.entry must be a string")
        else:
            check_safe_relpath(plugin_dir, ui["entry"], "manifest.ui.entry", errors)

    return errors


def main() -> int:
    if not PLUGINS_DIR.is_dir():
        print("error: plugins/ directory not found", file=sys.stderr)
        return 1

    plugin_dirs = sorted(p for p in PLUGINS_DIR.iterdir() if p.is_dir() and not p.name.startswith("."))
    if not plugin_dirs:
        print("error: no plugins found under plugins/", file=sys.stderr)
        return 1

    failed = False
    for plugin_dir in plugin_dirs:
        errs = validate_plugin(plugin_dir)
        if errs:
            failed = True
            print(f"FAIL {plugin_dir.name}:")
            for err in errs:
                print(f"  - {err}")
        else:
            print(f"OK   {plugin_dir.name}")

    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
