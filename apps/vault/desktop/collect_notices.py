"""Include notices from the precise Python environment embedded in the Mac build."""

import importlib.metadata
import shutil
import sys
import sysconfig
from pathlib import Path

from packaging.requirements import Requirement
from packaging.utils import canonicalize_name


def component_names():
    # Use precisely the installed dependency closure of the shipped runtime.
    pending = ["mcp", "anyio", "simplejson", "ijson", "sqlcipher3", "pyinstaller"]
    seen = set()
    while pending:
        name = canonicalize_name(pending.pop())
        if name in seen:
            continue
        seen.add(name)
        dist = importlib.metadata.distribution(name)
        for raw in dist.requires or []:
            requirement = Requirement(raw)
            if not requirement.marker or requirement.marker.evaluate({"extra": ""}):
                pending.append(requirement.name)
    return sorted(seen)


def collect(target):
    target.mkdir()
    python_license = Path(sysconfig.get_path("stdlib")) / "LICENSE.txt"
    shutil.copyfile(python_license, target / "Python.txt")
    versions = [f"CPython {sys.version.split()[0]}"]
    for package in component_names():
        dist = importlib.metadata.distribution(package)
        versions.append(f"{dist.metadata['Name']} {dist.version}")
        licenses = [
            f
            for f in dist.files or []
            if ".dist-info/licenses/" in str(f).lower()
            or (
                ".dist-info/" in str(f)
                and f.name.lower()
                in ("license", "license.txt", "license.md", "copying", "copying.txt")
            )
        ]
        if not licenses:
            raise RuntimeError(f"Missing distribution notice for {package}.")
        for file in licenses:
            # Preserve similarly named third-party notices nested in one distribution.
            path = target / package / Path(*file.parts[1:])
            path.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(dist.locate_file(file), path)
    for file in Path(__file__).with_name("notices").glob("*.txt"):
        shutil.copyfile(file, target / file.name)
    (target / "Components.txt").write_text(
        "\n".join(versions)
        + "\nSQLCipher Community 4.20.0\nOpenSSL 3.6.0 (SQLCipher wheel)\n"
    )


if __name__ == "__main__":
    collect(Path(sys.argv[1]))
