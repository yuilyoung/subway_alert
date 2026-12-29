"""Inspect packaged resources by name. Never print Firebase values."""

import os
from pathlib import Path
import re
import subprocess
import sys
import zipfile


def check(path, mode):
    if mode not in ("firebase", "plain"):
        raise ValueError("invalid APK mode")
    with zipfile.ZipFile(path) as package:
        abis = {
            n.split("/")[1]
            for n in package.namelist()
            if n.startswith("lib/") and n.endswith(".so")
        }
        if (
            package.testzip() is not None
            or abis != {"arm64-v8a"}
            or not package.getinfo("assets/index.android.bundle").file_size
        ):
            raise ValueError("corrupt or unexpected architecture or missing JS")
    tools = Path(os.environ["ANDROID_HOME"]) / "build-tools/36.0.0"
    listing = subprocess.check_output(
        [tools / "aapt2", "dump", "resources", "--no-values", path], text=True
    )
    names = set(
        re.findall(
            r"^\s*resource\s+0x[0-9a-fA-F]+\s+string/([A-Za-z0-9_]+)\b", listing, re.M
        )
    )
    expected = {"google_app_id", "gcm_defaultSenderId", "google_api_key", "project_id"}
    if (
        not names
        or (mode == "firebase" and not expected <= names)
        or (mode == "plain" and names & expected)
    ):
        raise ValueError("unexpected Firebase resources")
    subprocess.run([tools / "apksigner", "verify", "--verbose", path], check=True)
    print("Verified Android ARM64 embedded JS and selected APK mode", mode)


if __name__ == "__main__":
    check(*sys.argv[1:])
