"""Build two local static deployment layouts from the reviewed offline demo."""
import argparse
import base64
import hashlib
from html.parser import HTMLParser
import json
from pathlib import Path

DEMO_SHA256 = "13a31ae545c58248e406b3968e989c41d0234e3d1ac44d24ab4614a4df97127b"
DEMO_SOURCE = "fcc50cf209e282067315a6209e5ccf2fa25c77b1"


class InlineScript(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=False)
        self.inside = False
        self.scripts = []

    def handle_starttag(self, tag, attrs):
        if tag == "script":
            if attrs or self.inside:
                raise ValueError("Expected one inline demo script")
            self.inside = True
            self.scripts.append("")

    def handle_data(self, data):
        if self.inside:
            self.scripts[-1] += data

    def handle_endtag(self, tag):
        if tag == "script":
            self.inside = False


def package(demo, output):
    html = demo.read_bytes()
    if hashlib.sha256(html).hexdigest() != DEMO_SHA256:
        raise ValueError("Offline demo does not match the reviewed SHA-256")
    parser = InlineScript()
    parser.feed(html.decode("utf-8"))
    if len(parser.scripts) != 1 or not parser.scripts[0] or parser.inside:
        raise ValueError("Expected one inline demo script")
    script_hash = base64.b64encode(hashlib.sha256(parser.scripts[0].encode()).digest()).decode()
    headers = {
        "Content-Security-Policy": (
            "default-src 'none'; script-src 'sha256-" + script_hash + "'; style-src 'unsafe-inline'; "
            "img-src data:; connect-src 'none'; base-uri 'none'; form-action 'none'; object-src 'none'; frame-ancestors 'none'"
        ),
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
        "Permissions-Policy": "geolocation=(), camera=(), microphone=()",
        "X-Frame-Options": "DENY",
        "Cache-Control": "no-store",
        "X-Robots-Tag": "noindex, nofollow",
    }
    output.mkdir(parents=True, exist_ok=False)
    vercel = output / "vercel"
    (vercel / "public").mkdir(parents=True)
    (vercel / "public" / "index.html").write_bytes(html)
    (vercel / "vercel.json").write_text(json.dumps({
        "framework": None,
        "buildCommand": "",
        "installCommand": "",
        "outputDirectory": "public",
        "git": {"deploymentEnabled": False},
        "headers": [{"source": "/(.*)", "headers": [{"key": k, "value": v} for k, v in headers.items()]}],
    }, indent=2) + "\n")
    pages = output / "cloudflare-pages"
    pages.mkdir()
    (pages / "index.html").write_bytes(html)
    (pages / "_headers").write_text("/*\n" + "".join(f"  {k}: {v}\n" for k, v in headers.items()))
    manifest = {
        "demo_source_commit": DEMO_SOURCE,
        "demo_sha256": DEMO_SHA256,
        "script_sha256_base64": script_hash,
        "network": "offline fixtures",
        "files": {
            str(path.relative_to(output)): hashlib.sha256(path.read_bytes()).hexdigest()
            for path in sorted(output.rglob("*")) if path.is_file()
        },
    }
    (output / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("demo", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    try:
        package(args.demo, args.output)
    except (ValueError, FileExistsError) as error:
        parser.error(str(error))
