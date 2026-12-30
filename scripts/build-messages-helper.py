"""Private, offline native build. No signing, trust changes, helper execution or publishing."""
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import platform
import re
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
PIN = ROOT / "packaging/messages-helper.json"


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def verify_source(sdk, source, git):
    require(git("rev-parse", "--show-toplevel") == str(sdk) and
            git("rev-parse", "HEAD") == source["commit"], "Expected the pinned SDK checkout")
    require(not git("status", "--porcelain", "--untracked-files=all", "--ignored"),
            "The SDK checkout must be pristine, including ignored Cargo overrides")
    for path, key in [("Cargo.lock", "cargoLockSha256"), ("rust-toolchain.toml", "toolchainSha256"),
                      ("scripts/licenses.py", "licenseScriptSha256")]:
        file = sdk / path
        require(not file.is_symlink() and digest(file.read_bytes()) == source[key], "Unexpected SDK " + path)


def inventory(metadata, events, server_commit):
    # The SDK's checked-in text is for Linux. Use actual compiler artifacts,
    # including build dependencies and proc macros, for this host and target.
    used = {item["package_id"] for item in events if item["reason"] == "compiler-artifact"}
    known = {item["id"]: item for item in metadata["packages"]}
    require(used and used <= known.keys(), "Incomplete Cargo package information")
    packages = sorted((known[key] for key in used), key=lambda p: (p["name"], p["version"]))
    names = {(p["name"], p["version"]) for p in packages}
    require(len(names) == len(packages), "Ambiguous Cargo package sources")
    server = f"git+https://github.com/tetsuo-ai/agenc-relay-server.git?rev={server_commit}#{server_commit}"
    require(any(p["source"] == server for p in packages) and
            any(p["name"] == "agenc-relay-cli" and p["source"] is None for p in packages),
            "Missing relay packages")
    for p in packages:
        require(p["source"] in (server, "registry+https://github.com/rust-lang/crates.io-index") or
                (p["source"] is None and p["id"] in metadata["workspace_members"]), "Unexpected dependency source")
        require(p["name"] not in ("agenc-relay-fixture", "agenc-relay-testkit"), "Test package in helper")
    return packages


def notices(sdk, packages, target, source):
    # Reuse the pinned SDK's curated text supplements, including native dependencies.
    spec = importlib.util.spec_from_file_location("arc_licenses", sdk / "scripts/licenses.py")
    licenses = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(licenses)
    table = [f"agenc-relay-cli ({target})", "SDK " + source["commit"], "Server " + source["serverCommit"],
             "Rust standard library (MIT OR Apache-2.0)"]
    texts = {}

    def add(name, file):
        text = file.read_text(encoding="utf-8").strip()
        require(text and "\x00" not in text, "Missing license text for " + name)
        texts.setdefault(text, set()).add(name)

    # As in the SDK, use the Apache text for Rust. The SDK's MIT
    # copyright statement belongs only to its own packages.
    add("Rust standard library", sdk / "LICENSE-APACHE")
    for p in packages:
        name = p["name"] + " " + p["version"]
        require(p["license"] or p.get("license_file"), "Missing license for " + name)
        table.append(name + "   " + (p["license"] or "See license text"))
        package_dir = Path(p["manifest_path"]).parent
        if p["source"] and p["source"].startswith("git+") and package_dir.parent.name == "vendor":
            require(name == "opaque-ke 4.0.1" and package_dir.name == "opaque-ke-4.0.1" and
                    p["license"] == "Apache-2.0 OR MIT", "Review the vendored package license")
            files = [package_dir / "LICENSE-MIT", package_dir / "LICENSE-APACHE"]
        elif p["source"] is None or p["source"].startswith("git+"):
            require(p["license"] == "MIT OR Apache-2.0" and package_dir.parent.name == "crates",
                    "Review the relay package license")
            root = package_dir.parent.parent
            files = [root / "LICENSE-MIT", root / "LICENSE-APACHE"]
        else:
            files = licenses.license_files(p)
            if p.get("license_file"):
                files = [*files, Path(p["manifest_path"]).parent / p["license_file"]]
        require(files, "Missing license texts for " + name)
        for file in files:
            add(name, file)
    return ("\n".join(table) + "\n" + "".join(
        "\n" + "=" * 80 + "\n" + ", ".join(sorted(names)) + "\n\n" + text + "\n"
        for text, names in sorted(texts.items()))).encode()


def build(sdk):
    pin = json.loads(PIN.read_bytes())
    require(not os.path.lexists(ROOT / ".public-source") and
            (pin["ship"] is True or (pin["ship"] is False and os.environ.get("AGENC_ALLOW_NON_MAIN_BUILD") ==
                                     os.environ.get("AGENC_MESSAGES_PILOT") == "1")),
            "Build the Messages helper in a private release or an isolated pilot.")
    target = {("linux", "x86_64"): "linux-x64", ("darwin", "arm64"): "darwin-arm64"}.get(
        (sys.platform, platform.machine()))
    require(pin["schemaVersion"] == 1 and target in pin["targets"], "Unsupported build")
    triple, source = pin["targets"][target], pin["source"]
    out = ROOT / "build/messages-pilot"
    require(not os.path.lexists(out) and not out.parent.is_symlink(), "Use a fresh private build folder")
    env = {k: os.environ[k] for k in ("PATH", "HOME", "CARGO_HOME", "RUSTUP_HOME") if k in os.environ}
    env.update(CARGO_NET_OFFLINE="true", CARGO_INCREMENTAL="0", RUSTUP_AUTO_INSTALL="0", LC_ALL="C", TZ="UTC")

    def run(*args):
        return subprocess.check_output(args, cwd=sdk, env=env, text=True).strip()

    def git(*args):
        return run("git", "--no-optional-locks", *args)

    verify_source(sdk, source, git)
    env["SOURCE_DATE_EPOCH"] = git("show", "-s", "--format=%ct", "HEAD")
    rust = dict(line.split(": ", 1) for line in run("rustc", "-vV").splitlines() if ": " in line)
    require(rust["host"] == triple and rust["release"] == "1.98.0", "Unexpected native Rust toolchain")
    if target == "darwin-arm64":
        env["MACOSX_DEPLOYMENT_TARGET"] = "13.5"
    cargo_home = env.get("CARGO_HOME", env["HOME"] + "/.cargo")
    out.parent.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=ROOT / "build") as work:
        paths = [(work, "/target"), (sdk, "/arc"), (cargo_home, "/cargo"),
                 (run("rustc", "--print", "sysroot") + "/lib/rustlib/src/rust", "/rustc/" + rust["commit-hash"])]
        env["CARGO_ENCODED_RUSTFLAGS"] = "\x1f".join(f"--remap-path-prefix={a}={b}" for a, b in paths)
        env["CARGO_TARGET_DIR"] = work
        metadata = json.loads(run("cargo", "metadata", "--frozen", "--format-version", "1", "--filter-platform", triple))
        events = [json.loads(line) for line in run("cargo", "build", "--frozen", "--release", "--jobs", "1",
                  "--target", triple, "--package", "agenc-relay-cli", "--bin", "arc", "--message-format=json").splitlines()]
        arc = Path(work) / triple / "release/arc"
        require(any(item.get("executable") == str(arc) for item in events) and not arc.is_symlink(), "Missing ARC build")
        packages = inventory(metadata, events, source["serverCommit"])
        verify_source(sdk, source, git)
        text = notices(sdk, packages, target, source)
        binary = arc.read_bytes()
        record = {"schemaVersion": 1, "source": source, "target": target, "triple": triple,
                  "buildSha256": digest(binary), "noticesSha256": digest(text)}
        if target == "linux-x64":
            needs = run("readelf", "--wide", "--version-info", str(arc)).partition("Version needs section")[2]
            versions = re.findall(r"Name: GLIBC_(\d+\.\d+(?:\.\d+)?)\s", needs)
            if "Name: GLIBC_ABI_DT_RELR " in needs:
                versions.append("2.36")
            require(versions, "Cannot read the glibc versions required by the Messages helper.")
            record["glibc"] = max(versions, key=lambda version: tuple(map(int, version.split("."))))
        out.mkdir(mode=0o700)
        for name, data, mode in [("arc", binary, 0o700), ("ARC-LICENSES.txt", text, 0o600),
                                 ("build.json", (json.dumps(record, indent=2) + "\n").encode(), 0o600)]:
            with (out / name).open("xb") as file:
                file.write(data)
                os.fchmod(file.fileno(), mode)


if __name__ == "__main__":
    sys.dont_write_bytecode = True
    require(len(sys.argv) == 2, "Expected one pristine local SDK checkout")
    build(Path(sys.argv[1]).resolve(strict=True))
