"""Copy an installed Windows FunASR environment into a relocatable desktop bundle.

Run with the source environment's Python. Models and dependencies are copied;
the output does not retain a virtualenv, absolute interpreter paths or keys.
"""
from __future__ import annotations

import argparse
import importlib.metadata as metadata
import json
from pathlib import Path
import shutil
import sys

from packaging.requirements import Requirement
from packaging.utils import canonicalize_name


def package(model_root: Path, output: Path) -> dict:
    if sys.platform != "win32" or sys.version_info[:2] != (3, 10):
        raise ValueError("Use the source Windows Python 3.10 environment to package this runtime")
    base = Path(sys.base_prefix)
    python = output / "python"
    python.mkdir(parents=True, exist_ok=True)
    for pattern in ("python.exe", "python3.dll", "python310.dll", "vcruntime*.dll", "LICENSE.txt"):
        for source in base.glob(pattern):
            shutil.copy2(source, python / source.name)
    for name in ("DLLs", "Lib"):
        shutil.copytree(base / name, python / name, dirs_exist_ok=True,
                        ignore=shutil.ignore_patterns("site-packages", "__pycache__", "test", "tests", "idlelib", "tkinter"))
    (python / "python310._pth").write_text(".\nDLLs\nLib\nLib/site-packages\nimport site\n", encoding="utf-8")
    destination = python / "Lib/site-packages"
    destination.mkdir(exist_ok=True)
    pending = ["funasr", "torch", "torchaudio", "einops", "setuptools"]
    distributions = {}
    copied = set()
    while pending:
        name = canonicalize_name(pending.pop())
        if name in distributions:
            continue
        dist = metadata.distribution(name)
        distributions[name] = dist.version
        for value in dist.requires or []:
            requirement = Requirement(value)
            if requirement.marker is None or requirement.marker.evaluate({"extra": ""}):
                pending.append(requirement.name)
        source_root = Path(dist.locate_file("")).resolve()
        for record in dist.files or []:
            # RECORD may include ../Scripts entries; only copy package contents.
            top = Path(str(record)).parts[0]
            if top in ("..", "."):
                continue
            source = source_root / top
            identity = str(source)
            if identity in copied or not source.exists():
                continue
            copied.add(identity)
            if source.is_dir():
                shutil.copytree(source, destination / top, dirs_exist_ok=True,
                                ignore=shutil.ignore_patterns("__pycache__"))
            else:
                shutil.copy2(source, destination / top)
        print(f"Copied {name} {dist.version}", flush=True)
    for name in ("paraformer", "vad"):
        source = model_root / name
        if not (source / "model.pt").is_file():
            raise ValueError(f"Missing {name} model")
        shutil.copytree(source, output / "models" / name, dirs_exist_ok=True)
    root = Path(__file__).resolve().parent.parent
    shutil.copy2(root / "plugin-packages/beeftv-plugin-film-workbench/transcribe.py", output / "transcribe.py")
    manifest = {"executable": "python/python.exe", "args": ["-X", "utf8", "transcribe.py"]}
    (output / "runtime.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    (output / "packages.json").write_text(json.dumps(distributions, indent=2, sort_keys=True), encoding="utf-8")
    return {"packages": len(distributions), "models": ["paraformer", "vad"]}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model-root", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    options = parser.parse_args()
    print(json.dumps(package(options.model_root.resolve(), options.output.resolve())))
