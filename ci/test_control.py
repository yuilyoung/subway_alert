"""Use synthetic Actions context. No deploy capability, credentials, or service calls."""

import hashlib
import json
import tempfile
import unittest
from pathlib import Path

import control as c


def event(kind="push", ref="refs/heads/main"):
    return dict(
        GITHUB_EVENT_NAME=kind,
        GITHUB_REPOSITORY=c.REPO,
        GITHUB_REF=ref,
        GITHUB_WORKFLOW_REF=f"{c.REPO}/.github/workflows/ci.yml@{ref}",
        GITHUB_SHA="a" * 40,
        GITHUB_RUN_ID="716",
        GITHUB_RUN_ATTEMPT="1",
        CHECKOUT_SHA="a" * 40,
    )


class GateTests(unittest.TestCase):
    def setUp(self):
        self.env = event()
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.states = {name: {"result": "success"} for name in c.JOBS}
        self.proof = {}
        for job in c.FILES:
            folder = self.root / c.name(job, self.env)
            folder.mkdir()
            for leaf in c.FILES[job]:
                (folder / leaf).write_bytes(b"payload")
            self.proof[job] = folder
        self.jar = hashlib.sha256(b"payload").hexdigest()
        for arch in ("arm64", "amd64"):
            (self.proof["qa-" + arch] / "qa.json").write_text(
                json.dumps(
                    {
                        "image_id": "sha256:" + ("e" if arch == "arm64" else "d") * 64,
                        "jar_sha256": self.jar,
                        "tar_sha256": ("f" if arch == "arm64" else "c") * 64,
                        "runtime": "eclipse-temurin:17-jre-jammy",
                        "arch": arch,
                        "sha": "a" * 40,
                        "run": "716",
                        "attempt": "1",
                        "status": "passed",
                        "stage": "qa",
                        "repo": c.REPO,
                        "tag": "subway-alert:ci-" + "a" * 40 + "-716-1-" + arch,
                        "checks": list(c.REQUIRED_CHECKS),
                        "rollback": "same-image-503",
                    }
                )
            )
        self.sign()

    def sign(self):
        for job, folder in self.proof.items():
            c.seal(folder, job, self.env)

    def gate(self):
        return c.gate(self.root, self.env, self.states)

    def test_main_preview_only(self):
        index = self.gate()
        self.assertTrue(index["trusted_main_push"])
        self.assertEqual(index["decision"], "owner-review-only")
        self.assertFalse(index["production_enabled"])
        self.assertEqual(len(index["artifacts"]), len(c.FILES))
        self.assertFalse(c.can_promote(index))

    def test_pr_and_dispatch_are_test_only(self):
        for env in [
            event("pull_request", "refs/pull/9/merge"),
            event("workflow_dispatch"),
        ]:
            self.env = env
            self.sign()
            doc = self.gate()
            self.assertFalse(doc["trusted_main_push"])
            self.assertEqual(doc["decision"], "test-only")
            self.assertFalse(c.can_promote(doc))

    def test_every_required_job(self):
        for job in c.JOBS:
            for result in ("failure", "cancelled", "skipped", "neutral", None):
                self.states[job] = {"result": result}
                with self.assertRaises(ValueError):
                    self.gate()
            self.states.pop(job)
            with self.assertRaises(ValueError):
                self.gate()
            self.states[job] = {"result": "success"}

    def test_invalid_origin(self):
        for key, value in [
            ("GITHUB_REPOSITORY", "other/fork"),
            ("GITHUB_SHA", "b" * 40),
            ("GITHUB_WORKFLOW_REF", "untrusted"),
            ("GITHUB_RUN_ID", "77"),
            ("GITHUB_RUN_ATTEMPT", "2"),
            ("GITHUB_REF", "refs/heads/topic"),
            ("CHECKOUT_SHA", "1" * 40),
            ("GITHUB_EVENT_NAME", "pull_request_target"),
        ]:
            with self.subTest(key=key), self.assertRaises(ValueError):
                c.gate(self.root, {**self.env, key: value}, self.states)

    def test_missing_or_corrupt(self):
        p = self.proof["server"] / "server.jar"
        p.write_bytes(b"other binary")
        with self.assertRaises(ValueError):
            self.gate()
        p.unlink()
        with self.assertRaises(ValueError):
            self.gate()
        p.symlink_to(self.proof["mobile"] / "mobile.log")
        with self.assertRaises(ValueError):
            self.gate()

    def test_undeclared_file(self):
        (self.proof["server"] / ".env").write_text("dummy")
        with self.assertRaises(ValueError):
            self.sign()

    def test_wrong_qa(self):
        p = self.proof["qa-arm64"] / "qa.json"
        original = json.loads(p.read_text())
        for key, val in [
            ("jar_sha256", "b" * 64),
            ("arch", "amd64"),
            ("run", "2"),
            ("attempt", "2"),
            ("sha", "b" * 40),
            ("tar_sha256", "tag"),
            ("status", "failed"),
            ("image_id", "latest"),
            ("repo", "other/repo"),
            ("stage", "build"),
            ("tag", "local-jdk"),
            ("rollback", "failed"),
            ("checks", []),
            ("runtime", "local-jdk"),
            ("image_id", "sha256:" + "d" * 64),
            ("tar_sha256", "c" * 64),
        ]:
            p.write_text(json.dumps({**original, key: val}))
            self.sign()
            with self.subTest(key=key), self.assertRaises(ValueError):
                self.gate()

    def test_no_dispatch_or_fake_approval(self):
        index = self.gate()
        index.update({"approved": True, "production_enabled": True, "reviewer": "user"})
        self.assertFalse(c.can_promote(index))
