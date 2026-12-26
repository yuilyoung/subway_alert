"""Check all sources, disclose reviewed debt, and reject new diagnostics."""

from collections import Counter
from hashlib import sha256
import json
from pathlib import Path
import re
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[2]
QUALITY = Path("ci/quality")
BIN = QUALITY / "node_modules/.bin"
ESLINT = [
    BIN / "eslint",
    "--no-config-lookup",
    "--config",
    QUALITY / "eslint.config.mjs",
    "--max-warnings=0",
    "--format",
    "json",
]
TSC = [
    BIN / "tsc",
    "--allowJs",
    "--checkJs",
    "--noEmit",
    "--target",
    "ES2022",
    "--module",
    "Node16",
    "--typeRoots",
    QUALITY / "node_modules/@types",
    "--types",
    "node",
    "--pretty",
    "false",
]
RUFF = [
    QUALITY / "build/ruff",
    "check",
    "--isolated",
    "--no-cache",
    "--ignore-noqa",
    "--select",
    "E4,E7,E9,F,B006,B023,B904",
    "--output-format",
    "json",
]
ACTIONLINT = [QUALITY / "build/actionlint", "-no-color", "-shellcheck=", "-pyflakes="]
PRETTIER = [BIN / "prettier", "--no-config", "--no-editorconfig", "--check"]
FORMAT = [QUALITY / "build/ruff", "format", "--check", "--isolated", "--no-cache"]
JAVAC = [
    "javac",
    "--release",
    "17",
    "-encoding",
    "UTF-8",
    "-proc:none",
    "-Xlint:all",
    "-XDrawDiagnostics",
    "-Xmaxwarns",
    "10000",
]
REVIEWED = QUALITY / "reviewed.tsv"


def run(args, source=None, allowed=(0,)):
    result = subprocess.run(
        args, input=source, text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT
    )
    if result.returncode not in allowed:
        raise SystemExit(f"{args[0]} exited {result.returncode}\n{result.stdout}")
    return result


def files():
    # Include untracked source files too, so local runs agree with the subsequent PR.
    extensions = {".js", ".cjs", ".mjs", ".jsx", ".py", ".java", ".sh"}
    generated = {
        "node_modules",
        "build",
        "target",
        "dist",
        ".expo",
        ".venv",
        "__pycache__",
        "android",
        "ios",
        "artifacts",
    }
    result = []
    for area in ("ci", "mobile", "server/src", "data", "deploy", "supabase"):
        for directory, dirs, entries in Path(area).walk():
            dirs[:] = [d for d in dirs if d not in generated]
            for name in entries:
                path = directory / name
                if path.suffix in extensions:
                    result.append(path)
    result += list(Path(".github/workflows").glob("*.y*ml"))
    for path in result:
        if path.is_symlink() or not path.is_file():
            raise SystemExit(f"Unexpected source path {path}")
        text = path.read_bytes().decode("utf-8")
        if (text and not text.endswith("\n")) or re.search(
            r"[ \t]+$|\r|^(?:<<<<<<< |=======\s*$|>>>>>>> )", text, re.M
        ):
            raise SystemExit(
                f"Check conflict markers, LF and trailing whitespace in {path}"
            )
    return sorted(result)


def diagnostics(command, inputs, kind):
    result = run([*command, *inputs], allowed=(0, 1))
    reports = json.loads(result.stdout)
    found = 0
    for report in reports:
        if kind == "eslint":
            path = Path(report["filePath"]).relative_to(ROOT)
            for m in report["messages"]:
                if m.get("fatal") or not m.get("ruleId"):
                    raise SystemExit(f"{path} {m['message']}")
                found += 1
                yield path, m["line"], m["column"], m["ruleId"], m["message"]
        else:
            path = Path(report["filename"]).relative_to(ROOT)
            loc = report["location"]
            found += 1
            yield path, loc["row"], loc["column"], report["code"], report["message"]
    if bool(result.returncode) != bool(found):
        raise SystemExit(f"{kind} diagnostics and exit status disagree")


def types(inputs):
    result = run([*TSC, *inputs], allowed=(0, 1, 2))
    found = 0
    for line in result.stdout.splitlines():
        if line.startswith("  "):
            continue
        match = re.fullmatch(r"(.+)\((\d+),(\d+)\): error (TS\d+): (.+)", line)
        if not match:
            raise SystemExit(f"Unexpected TypeScript diagnostic {line}")
        path, row, column, rule, detail = match.groups()
        found += 1
        yield Path(path), int(row), int(column), rule, detail
    if bool(result.returncode) != bool(found):
        raise SystemExit("TypeScript diagnostics and exit status disagree")


def java(inputs, tmp):
    # Use the project's declared dependency graph, including test dependencies.
    # Keep Maven's target directory and the compiler's output away from server/.
    pom = tmp / "pom.xml"
    shutil.copyfile("server/pom.xml", pom)
    cp = tmp / "classpath"
    run(
        [
            "mvn",
            "-q",
            "-B",
            "-ntp",
            "-f",
            pom,
            "org.apache.maven.plugins:maven-dependency-plugin:3.10.0:build-classpath",
            f"-Dmdep.outputFile={cp}",
        ]
    )
    result = run(
        [*JAVAC, "-classpath", cp.read_text().strip(), "-d", tmp / "classes", *inputs]
    )
    for line in result.stdout.splitlines():
        if re.fullmatch(r"\d+ warnings?", line):
            continue
        match = re.fullmatch(
            r"(.+\.java):(\d+):(\d+): (compiler\.warn\.[^:]+)(?:: (.*))?", line
        )
        if not match:
            raise SystemExit(f"Unexpected javac diagnostic {line}")
        filename, row, column, rule, detail = match.groups()
        paths = [p for p in inputs if p.name == filename]
        if len(paths) != 1:
            raise SystemExit(f"Ambiguous javac path {filename}")
        yield paths[0], int(row), int(column), rule, detail or ""


def review(groups):
    # Pin individual diagnostics, including their exact source line and message.
    # Moving unchanged lines is harmless. Repeated diagnostics count separately.
    expected = Counter(REVIEWED.read_text().splitlines())
    new = 0
    for tool, items in groups:
        count = 0
        for path, row, column, rule, message in items:
            source = path.read_text().splitlines()[row - 1]
            key = sha256(f"{column}\n{source}\n{message}".encode()).hexdigest()
            record = f"{tool}\t{path}\t{rule}\t{key}"
            print(f"{tool} {path}:{row}:{column} {rule} {message.splitlines()[0]}")
            count += 1
            if expected[record]:
                expected[record] -= 1
            else:
                print("NEW\t" + record)
                new += 1
        print(f"{tool}: {count} diagnostics")
    for record in expected.elements():
        print("RESOLVED\t" + record)
    if new or sum(expected.values()):
        raise SystemExit(
            f"Unreviewed diagnostics: {new}. Resolved entries to remove: {sum(expected.values())}."
        )


def reject(name, args, needle, source=None):
    result = run(args, source, allowed=(1, 2))
    if needle not in result.stdout:
        raise SystemExit(
            f"{name}: missing expected diagnostic {needle}\n{result.stdout}"
        )
    print(f"PASS control {name} ({needle})")


def controls(tmp):
    # Run each tool against an actual broken input. A missing binary, empty
    # source list or unrelated tool failure must never count as rejection.
    lint = [*ESLINT, "--stdin", "--stdin-filename", "mobile/src/QualityControl.jsx"]
    reject("undefined JSX", lint, "no-undef", "export const Bad = () => <Broken />;\n")
    reject(
        "conditional hook",
        lint,
        "react-hooks/rules-of-hooks",
        "import {useState} from 'react'; export function Broken(ok){ if(ok) useState(); return null; }\n",
    )
    js = tmp / "invalid.js"
    js.write_text('/** @type {number} */\nconst quantity="three";\n')
    reject("checkJs", [*TSC, js], "TS2322")
    reject("Prettier", [*PRETTIER, js], "Code style issues found")
    py = tmp / "invalid.py"
    py.write_text("result={'ok':missing_value}\n")
    reject("Ruff", [*RUFF, py], "F821")
    reject("Ruff format", [*FORMAT, py], "Would reformat")
    bad = tmp / "Bad.java"
    bad.write_text("class Bad { java.util.List raw; }\n")
    reject(
        "javac raw type",
        [*JAVAC, "-Werror", "-d", tmp, bad],
        "compiler.warn.raw.class.use",
    )
    flow = tmp / "broken.yml"
    flow.write_text(
        "on: push\njobs:\n  lint:\n    runs-on: ubuntu-latest\n    steps:\n"
        "      - if: github.not_a_field == 'push'\n        run: echo broken\n"
    )
    reject("actionlint", [*ACTIONLINT, flow], "[expression]")


def main():
    all_files = files()
    js = [p for p in all_files if p.suffix in {".js", ".jsx", ".cjs", ".mjs"}]
    py = [p for p in all_files if p.suffix == ".py"]
    jvm = [p for p in all_files if p.suffix == ".java"]
    workflows = [p for p in all_files if p.suffix in {".yml", ".yaml"}]
    native = {
        "LineBoard.js",
        "LiveTrains.js",
        "MonitorPanel.js",
        "FavoritePanel.js",
        "background.js",
    }
    checked = [p for p in js if p.is_relative_to("mobile/src") and p.name not in native]
    if not all((js, checked, py, jvm, workflows)):
        raise SystemExit("Empty source group")
    print(
        f"Sources: ESLint={len(js)} checkJs={len(checked)} Ruff={len(py)} javac={len(jvm)} workflows={len(workflows)}"
    )
    with tempfile.TemporaryDirectory(prefix="subway-quality-") as folder:
        tmp = Path(folder)
        controls(tmp)
        run([*FORMAT, QUALITY / "check.py"])
        run([*PRETTIER, QUALITY / "eslint.config.mjs", QUALITY / "package.json"])
        review(
            [
                ("eslint", diagnostics(ESLINT, js, "eslint")),
                ("tsc", types(checked)),
                ("ruff", diagnostics(RUFF, py, "ruff")),
                ("javac", java(jvm, tmp)),
            ]
        )
        run([*ACTIONLINT, *workflows])
    print("PASS quality: no new findings; all rejection controls passed")


if __name__ == "__main__":
    main()
