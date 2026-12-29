"""Check only a single Actions run. No credentials, deployment or network access."""

import hashlib
import json
import os
import re
import subprocess
import sys
from pathlib import Path

REPO = "yuilyoung/subway_alert"
MAIN = "refs/heads/main"
REQUIRED_CHECKS = (
    "network-none",
    "loopback-health-200",
    "auth-503-401-200",
    "sample-config",
    "test-mobile-recovery",
    "fcm-disabled",
    "same-image-rollback-503",
)
JOBS = (
    "quality",
    "mobile-domain-and-data",
    "server",
    "postgres-durability",
    "docker-backend",
    "android-test-apk",
    "staging",
)
FILES = {
    "quality": ("quality.log",),
    "mobile": ("mobile.log", "data.log", "android-js.tar.gz"),
    "server": ("server.jar", "server.log"),
    "postgres": ("postgres.log",),
    "apk": ("internal.apk", "TEST-BUILD.txt", "SHA256SUMS.txt"),
    "qa-amd64": ("qa.json",),
    "qa-arm64": ("qa.json",),
}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def name(job, env):
    return f"proof-{job}-{env['GITHUB_RUN_ID']}-{env['GITHUB_RUN_ATTEMPT']}"


def source(env):
    event = env["GITHUB_EVENT_NAME"]
    ref = env["GITHUB_REF"]
    sha = env["GITHUB_SHA"]
    require(env["GITHUB_REPOSITORY"] == REPO, "unknown repository")
    require(
        env["GITHUB_WORKFLOW_REF"] == f"{REPO}/.github/workflows/ci.yml@{ref}",
        "unexpected workflow or ref",
    )
    require(
        (event in ("push", "workflow_dispatch") and ref == MAIN)
        or (
            event == "pull_request"
            and re.fullmatch(r"refs/pull/[1-9][0-9]*/merge", ref)
        ),
        "unexpected event or branch",
    )
    require(
        re.fullmatch("[a-f0-9]{40}", sha) and env["CHECKOUT_SHA"] == sha, "wrong source"
    )
    run, attempt = env["GITHUB_RUN_ID"], env["GITHUB_RUN_ATTEMPT"]
    require(all(re.fullmatch("[1-9][0-9]*", x) for x in (run, attempt)), "invalid run")
    return dict(
        repo=REPO,
        sha=sha,
        event=event,
        ref=ref,
        run=run,
        attempt=attempt,
        workflow=env["GITHUB_WORKFLOW_REF"],
    )


def digest(path):
    require(
        not path.is_symlink() and path.is_file() and path.stat().st_size, "bad file"
    )
    sha = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            sha.update(block)
    return sha.hexdigest()


def inventory(folder, job, env):
    require(not folder.is_symlink() and folder.is_dir(), "invalid folder")
    files = {p.name for p in folder.iterdir()} - {"proof.json"}
    require(files == set(FILES[job]), "unexpected or missing files")
    require(not (folder / "proof.json").is_symlink(), "link")
    return dict(
        source=source(env),
        job=job,
        artifact=name(job, env),
        sha256={leaf: digest(folder / leaf) for leaf in sorted(files)},
    )


def seal(folder, job, env):
    record = inventory(folder, job, env)
    (folder / "proof.json").write_text(json.dumps(record, sort_keys=True) + "\n")


def verify(folder, job, env):
    record = inventory(folder, job, env)
    require(
        json.loads((folder / "proof.json").read_text()) == record, "artifact mismatch"
    )
    return record


def gate(root, env, jobs):
    src = source(env)
    require(
        set(jobs) == set(JOBS)
        and all(jobs[j].get("result") == "success" for j in JOBS),
        "required job failed, skipped, cancelled or missing",
    )
    require(
        {p.name for p in root.iterdir()} == {name(job, env) for job in FILES},
        "evidence inventory mismatch",
    )
    artifacts = {j: verify(root / name(j, env), j, env) for j in FILES}
    images = {}
    for arch in ("amd64", "arm64"):
        job = "qa-" + arch
        qa = json.loads((root / name(job, env) / "qa.json").read_text())
        require(
            qa.get("status") == "passed"
            and qa.get("arch") == arch
            and qa.get("repo") == REPO
            and qa.get("stage") == "qa"
            and qa.get("runtime") == "eclipse-temurin:17-jre-jammy"
            and qa.get("tag") == f"subway-alert:ci-{src['sha']}-{src['run']}-{src['attempt']}-{arch}"
            and qa.get("checks") == list(REQUIRED_CHECKS)
            and qa.get("rollback") == "same-image-503"
            and qa.get("sha") == src["sha"]
            and qa.get("run") == src["run"]
            and qa.get("attempt") == src["attempt"]
            and qa.get("jar_sha256") == artifacts["server"]["sha256"]["server.jar"]
            and re.fullmatch("sha256:[0-9a-f]{64}", qa.get("image_id", ""))
            and re.fullmatch("[0-9a-f]{64}", qa.get("tar_sha256", "")),
            "unverified container or wrong jar",
        )
        images[arch] = dict(
            artifact=f"image-{arch}-{src['run']}-{src['attempt']}",
            image_id=qa["image_id"],
            tar_sha256=qa["tar_sha256"],
        )
    for key in ("image_id", "tar_sha256"):
        require(
            images["amd64"][key] != images["arm64"][key], "identical platform evidence"
        )
    main_push = src["event"] == "push" and src["ref"] == MAIN
    return dict(
        source=src,
        artifacts=artifacts,
        images=images,
        production_enabled=False,
        trusted_main_push=main_push,
        decision="owner-review-only" if main_push else "test-only",
    )


def can_promote(_index):
    # A file cannot establish protected reviewers, actor identity or a deployment target.
    # Separate approved integration needed. Even a forged "approved" field is inert.
    return False


def main(args):
    env = dict(os.environ)
    env["CHECKOUT_SHA"] = subprocess.check_output(
        ["git", "rev-parse", "HEAD"], text=True
    ).strip()
    source(env)
    if args == ["source"]:
        return
    if args == ["gate"]:
        index = gate(Path("proofs"), env, json.loads(env["NEEDS_JSON"]))
        out = Path("index.json")
        out.write_text(json.dumps(index, indent=2, sort_keys=True) + "\n")
        print(f"QA verified {index['source']['sha']} · index SHA-256 {digest(out)}")
        print("Production promotion disabled")
        return
    if args == ["production"]:
        if not can_promote(None):
            raise SystemExit("Production promotion is disabled")
    if len(args) != 3 or args[0] not in ("seal", "verify") or args[1] not in FILES:
        raise SystemExit("Use source, gate, seal JOB DIR or verify JOB DIR")
    (seal if args[0] == "seal" else verify)(Path(args[2]), args[1], env)


if __name__ == "__main__":
    main(sys.argv[1:])
