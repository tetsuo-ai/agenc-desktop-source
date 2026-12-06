"""Build the native Codex test room with a guest observer."""
import base64
from pathlib import Path
import runpy
import shutil
import sys
import tempfile

here = Path(__file__).resolve().parent
codex = runpy.run_path(str(here.parents[2] / "scripts/build-codex-room-image.py"))
common = codex["builder"]
with tempfile.TemporaryDirectory() as tmp:
    guest = Path(tmp)
    for name in ("init", "run.py", "codex.py"):
        shutil.copyfile(common["GUEST"] / name, guest / name)
    observer = (here.parent / "room-agent/observe.py").read_text()
    observer = 'import sys; sys.argv = ["observer","codex"]\n' + observer
    encoded = base64.b64encode(observer.encode()).decode()
    init = guest / "init"
    init.write_text(init.read_text().replace("exec /agent/job-init",
        'python3 -I -c "import base64;exec(base64.b64decode(\'' + encoded + '\'))" >/dev/null 2>&1 &\nexec /agent/job-init'))
    runner = guest / "codex.py"
    s = runner.read_text().replace("import threading", "import threading\nimport time")
    s = s.replace("    cli, agent = child_process(args, env)", """    for _ in range(500):
        if Path("/tmp/wire-ready").exists():
            break
        time.sleep(.02)
    assert Path("/tmp/wire-ready").exists()
    cli, agent = child_process(args, env)""")
    s = s.replace("        drive(prompt, gateway.channel, agent, shell, authorize)", """        drive(prompt, gateway.channel, agent, shell, authorize)
        Path("/tmp/snapshot-now").touch()
        for _ in range(1000):
            if Path("/tmp/snapshot-done").is_file():
                break
            time.sleep(.02)
        assert Path("/tmp/snapshot-done").is_file()""")
    runner.write_text(s)
    arch = sys.argv[4] if len(sys.argv) > 4 else "x86_64"
    common["build"](Path(sys.argv[1]), Path(sys.argv[2]), Path(sys.argv[3]), arch,
                    codex["CODEX"][arch], guest, codex=True)
