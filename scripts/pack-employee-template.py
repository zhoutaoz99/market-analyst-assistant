#!/usr/bin/env python3
"""Pack the Market Analyst digital employee template into an Octop / wec-work importable ZIP.

Conforms strictly to `octop.employee-template` v1 (`src/octop/infra/agents/experts/template_package.py`):
- Contains root `manifest.json` (`format = "octop.employee-template"`, `version = 1`) and `AGENTS.md`
- Contains only portable job-config files (`AGENTS.md`, `SOP.md`, `POLICY.md`, `skills/**`, `knowledge/**`, `agents/*.md`)
- Excludes directory entries (`info.is_dir()`), hidden files, credentials, `README.md`, `agent.config.json`, and `MEMORY.md`
"""

from __future__ import annotations

import argparse
import json
import stat
import sys
import zipfile
from pathlib import Path
from unicodedata import normalize

TEMPLATE_FORMAT = "octop.employee-template"
TEMPLATE_VERSION = 1
EXCLUDED_PARTS = frozenset({"credentials.json", "__pycache__", "node_modules", ".DS_Store"})
ALLOWED_ROOT_MD = frozenset(
    {
        "AGENTS.md",
        "SOP.md",
        "POLICY.md",
        "SOUL.md",
        "IDENTITY.md",
        "USER.md",
        "TOOLS.md",
        "HEARTBEAT.md",
        "PROACTIVE.md",
    }
)


def is_safe_rel(rel: str) -> bool:
    if not rel or any(ch in rel for ch in '\\:<>|"?*') or any(ord(ch) < 32 for ch in rel):
        return False
    parts = rel.split("/")
    return all(
        part
        and not part.startswith(".")
        and not part.endswith((".", " "))
        and part.casefold() not in EXCLUDED_PARTS
        for part in parts
    )


def collect_template_files(source_dir: Path) -> list[tuple[str, Path]]:
    entries: list[tuple[str, Path]] = []
    manifest_path = source_dir / "manifest.json"
    if not manifest_path.is_file():
        raise ValueError(f"missing {manifest_path}")
    entries.append(("manifest.json", manifest_path))

    for file_path in sorted(source_dir.rglob("*")):
        if not file_path.is_file() or file_path.is_symlink():
            continue
        rel = file_path.relative_to(source_dir).as_posix()
        if rel == "manifest.json":
            continue
        if not is_safe_rel(rel):
            continue
        parts = rel.split("/")
        if len(parts) == 1:
            if parts[0] in ALLOWED_ROOT_MD:
                entries.append((rel, file_path))
        elif parts[0] in {"skills", "knowledge"}:
            entries.append((rel, file_path))
        elif parts[0] == "agents" and rel.endswith(".md"):
            entries.append((rel, file_path))

    seen: set[str] = set()
    for rel, _ in entries:
        folded = normalize("NFC", rel).casefold()
        if folded in seen:
            raise ValueError(f"case-colliding template file: {rel}")
        seen.add(folded)

    names = {rel for rel, _ in entries}
    if "AGENTS.md" not in names:
        raise ValueError("template source directory is missing AGENTS.md")

    return sorted(entries, key=lambda item: item[0])


def validate_manifest(manifest_path: Path) -> bytes:
    raw = manifest_path.read_text(encoding="utf-8")
    data = json.loads(raw)
    if not isinstance(data, dict):
        raise ValueError("manifest.json must be a JSON object")
    if data.get("format") != TEMPLATE_FORMAT:
        raise ValueError(f"manifest.json format must be {TEMPLATE_FORMAT!r}")
    if data.get("version") != TEMPLATE_VERSION:
        raise ValueError(f"manifest.json version must be {TEMPLATE_VERSION}")
    if not isinstance(data.get("archive_root"), str) or not data["archive_root"].strip():
        raise ValueError("manifest.json archive_root must be a non-empty string")
    if not isinstance(data.get("include_artifacts"), bool):
        raise ValueError("manifest.json include_artifacts must be a boolean")
    return (json.dumps(data, ensure_ascii=False, indent=2) + "\n").encode("utf-8")


def pack(source_dir: Path, output_zip: Path) -> list[str]:
    entries = collect_template_files(source_dir)
    manifest_bytes = validate_manifest(source_dir / "manifest.json")

    output_zip.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(output_zip, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        for rel, file_path in entries:
            info = zipfile.ZipInfo(rel)
            info.compress_type = zipfile.ZIP_DEFLATED
            info.create_system = 3  # Unix
            info.external_attr = (stat.S_IFREG | 0o644) << 16
            payload = manifest_bytes if rel == "manifest.json" else file_path.read_bytes()
            archive.writestr(info, payload)

    return [rel for rel, _ in entries]


def main() -> int:
    repo_root = Path(__file__).resolve().parent.parent
    default_source = repo_root / "docs" / "architecture" / "MCP数字员工数据接入" / "数字员工"
    default_output = default_source / "market-analyst-collector-template.zip"

    parser = argparse.ArgumentParser(description="Pack Octop / wec-work digital employee template ZIP.")
    parser.add_argument("--source", type=Path, default=default_source, help="Source directory containing manifest.json and AGENTS.md")
    parser.add_argument("--output", type=Path, default=default_output, help="Output ZIP path")
    args = parser.parse_args()

    packed = pack(args.source.resolve(), args.output.resolve())
    print(f"Packed {len(packed)} files into {args.output.resolve()}:")
    for rel in packed:
        print(f"  - {rel}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
