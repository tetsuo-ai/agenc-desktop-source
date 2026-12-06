"""Add an observer to the pinned native image for local tests."""
import importlib.util
from pathlib import Path
import shutil
import sys

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("images", HERE.parents[2]/"scripts/build-acp-room-image.py")
images = importlib.util.module_from_spec(spec)
spec.loader.exec_module(images)


def observe(agent, every_reply=False):
    shutil.copyfile(HERE/"observe.py", agent/"observe.py")
    init = agent/"init"
    init.write_text(init.read_text().replace("exec /agent/job-init",
        "( while ! mountpoint -q /work; do sleep .02; done; /usr/bin/python3 -I /agent/observe.py >/dev/null 2>/tmp/acp-observer-log || "
        "{ cp /tmp/acp-observer-log /work/.acp-proof-error; touch /run/acp-observer/failed; } ) &\nexec /agent/job-init"))
    runner = agent/"run.py"
    src = runner.read_text()
    wait = 'while not (Path("/run/acp-observer/{}").is_file() or Path("/run/acp-observer/failed").is_file()): time.sleep(.01)'
    src = src.replace("    gateway = http.server.HTTPServer", "    "+wait.format("ready")+"\n    gateway = http.server.HTTPServer")
    # Freeze these two slots until the observer has read this exact exchange.
    base = agent / "base.py"
    start = '            return json.loads(buf[:length])'
    gate = ('            reply = json.loads(buf[:length])\n'
            '            if "path" in message and reply.get("status") == 200:\n'
            '                Path("/tmp/acp-observe-disk").touch()\n'
            '                ' + wait.format("disk-read") + '\n            return reply')
    if every_reply:
        gate = ('            reply = json.loads(buf[:length])\n'
                '            if "path" in message and reply.get("status") == 200:\n'
                '                stage = Path("/tmp/acp-observe-next")\n'
                '                stage.write_text(str(self.seq))\n'
                '                stage.replace("/tmp/acp-observe-disk")\n'
                '                while not Path(f"/run/acp-observer/disk-{self.seq}").exists():\n'
                '                    if Path("/run/acp-observer/failed").exists(): raise ValueError("Model observation failed.")\n'
                '                    time.sleep(.01)\n'
                '            return reply')
    body = base.read_text()
    if body.count(start) != 1:
        raise ValueError("The model channel changed.")
    base.write_text(body.replace(start, gate))
    src = src.replace('                print(\'{"complete":true}\')','                Path("/tmp/acp-observe-finish").touch()\n                '+wait.format("done")+'\n                print(\'{"complete":true}\')')
    runner.write_text(src)


if __name__ == "__main__":
    images.build(Path(sys.argv[1]), Path(sys.argv[2]), Path(sys.argv[3]), sys.argv[4] if len(sys.argv) > 4 else "x86_64", observe)
