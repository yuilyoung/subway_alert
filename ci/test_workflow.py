"""Policy tests for the reviewed workflow layout. actionlint separately parses YAML."""

import re
import unittest
from pathlib import Path

from control import JOBS, require


FLOW = Path(__file__).resolve().parents[1] / ".github/workflows/ci.yml"


def policy(text):
    require(
        "permissions:\n  contents: read" in text and ": write" not in text,
        "permissions",
    )
    require(
        "pull_request_target" not in text and "workflow_run:" not in text,
        "unsafe trigger",
    )
    require(
        "push:\n    branches: [main]" in text and "pull_request:" in text, "triggers"
    )
    require(text.count("secrets.") == 1, "unexpected credentials")
    require(
        "if: github.event_name == 'workflow_dispatch' && inputs.firebase_android && "
        "github.ref == 'refs/heads/main'\n"
        "        env:\n          FIREBASE_ANDROID_CONFIG_BASE64: "
        "${{ secrets.FIREBASE_ANDROID_CONFIG_BASE64 }}" in text,
        "firebase guard",
    )
    parts = re.split(r"^  ([a-z][\w-]*):\n", text.split("\njobs:\n")[1], flags=re.M)
    jobs = dict(zip(parts[1::2], parts[2::2]))
    require(
        len(parts) == 1 + 2 * len(jobs)
        and set(jobs) == set(JOBS) | {"gate", "production"},
        "unexpected job set",
    )
    for name, job in jobs.items():
        require("continue-on-error" not in job, "failures ignored")
        matrix_job = name in {"docker-backend", "staging"}
        runner = "${{ matrix.runner }}" if matrix_job else "ubuntu-latest"
        require(re.findall(r"^    runs-on\s*:\s*(.*)$", job, re.M) == [runner],
                "unreviewed runner")
        if matrix_job:
            require(re.findall(r"^          - runner\s*:\s*(.*)$", job, re.M)
                    == ["ubuntu-latest", "ubuntu-24.04-arm"], "unreviewed matrix runner")
        environments = re.findall(r"^    environment\s*:", job, re.M)
        require(len(environments) == (1 if name == "production" else 0),
                "unreviewed environment")
        if name == "production":
            continue
        require(
            "persist-credentials: false" in job and "ci/control.py source" in job,
            "missing source control",
        )
        actions = re.findall(r"uses: (\S+)", job)
        require(
            all(re.fullmatch(r"actions/[a-z-]+@[0-9a-f]{40}", a) for a in actions),
            "unpinned",
        )
        require(
            "actions/upload-artifact@" in job and "if-no-files-found: error" in job,
            "missing upload",
        )
        require(
            "run-id:" not in job
            and "github-token:" not in job
            and "--local-jdk" not in job,
            "wrong source",
        )
    apk = jobs["android-test-apk"]
    require(
        "python3 ci/check_apk.py deliver/internal.apk plain" in apk
        and apk.index("ci/check_apk.py deliver/internal.apk plain")
        > apk.index("secrets.")
        and "path: deliver/" in apk
        and "ci/check_apk.py android/app/build/outputs/apk/release/app-release.apk firebase"
        in apk,
        "unexpected APK publication",
    )
    gate = jobs["gate"]
    require(
        "needs: [" + ", ".join(JOBS) + "]" in gate
        and "if: always()" in gate
        and "NEEDS_JSON: ${{ toJSON(needs) }}" in gate
        and "ci/control.py gate" in gate,
        "fail closed gate",
    )
    require(
        "ci_bundle.py build --jar verified/server.jar" in jobs["docker-backend"]
        and "ci_bundle.py qa --jar verified/server.jar" in jobs["staging"]
        and "ci_bundle.py build" not in jobs["staging"],
        "rebuild or missing QA",
    )
    for name in ("docker-backend", "staging"):
        job = jobs[name]
        require(
            "arch: amd64" in job
            and "arch: arm64" in job
            and "verify server verified" in job
            and '--attempt "$GITHUB_RUN_ATTEMPT"' in job
            and "image-${{ matrix.arch }}-${{ github.run_id }}-${{ github.run_attempt }}"
            in job,
            "missing platform",
        )
    require(
        "needs: gate" in jobs["production"]
        and "if: false && github.repository == 'yuilyoung/subway_alert' && "
        "github.event_name == 'push' && github.ref == 'refs/heads/main' && "
        "needs.gate.result == 'success'"
        in jobs["production"]
        and "permissions: {}" in jobs["production"]
        and "environment: production" in jobs["production"]
        and re.findall(r"\srun: (.*)", jobs["production"]) == ["exit 1"]
        and "uses:" not in jobs["production"],
        "unapproved production",
    )


class PolicyTest(unittest.TestCase):
    def test_workflow(self):
        policy(FLOW.read_text())

    def test_drift(self):
        base = FLOW.read_text()
        for marker, edit in [
            ("if: false &&", "if: true &&"),
            ("permissions: {}", "permissions: write-all"),
            ("github.event_name == 'push'", "github.event_name == 'workflow_dispatch'"),
            ("github.ref == 'refs/heads/main'\n        env:", "true\n        env:"),
            ("python3 ci/check_apk.py deliver/internal.apk plain", "echo skip"),
            ("actions/checkout@", "actions/checkout@v4 #"),
            ("android-test-apk, staging]", "android-test-apk]"),
            ("ci_bundle.py qa", "ci_bundle.py build"),
            ("NEEDS_JSON:", "IGNORED:"),
            ("arch: arm64", "arch: amd64"),
            ('--attempt "$GITHUB_RUN_ATTEMPT"', ''),
            ("if-no-files-found: error", "if-no-files-found: warn"),
            ("pull_request:", "pull_request_target:"),
            ("runs-on: ubuntu-latest", "runs-on: self-hosted"),
            ("- runner: ubuntu-24.04-arm", "- runner: self-hosted"),
            ("name: Static analysis and workflow policy",
             "name: Static analysis and workflow policy\n    environment: production"),
        ]:
            with self.subTest(marker=marker), self.assertRaises(ValueError):
                policy(base.replace(marker, edit, 1))
