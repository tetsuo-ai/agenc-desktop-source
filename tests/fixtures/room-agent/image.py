"""Build a local fixture from the same base and guest driver as Claude Code."""
import base64
import importlib.util
from pathlib import Path
import sys
import tempfile

sys.dont_write_bytecode = True
here = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("builder", here.parents[2] / "scripts/build-agent-room-image.py")
builder = importlib.util.module_from_spec(spec)
spec.loader.exec_module(builder)
with tempfile.TemporaryDirectory() as work:
    guest = Path(work)
    (guest / "run.py").write_bytes((builder.GUEST / "run.py").read_bytes())
    observer = base64.b64encode((here/"observe.py").read_bytes()).decode()
    boot = (builder.GUEST / "init").read_text().replace("exec /agent/job-init",
        "python3 -I -c \"import base64;exec(base64.b64decode('" + observer + "'))\" >/dev/null 2>&1 &\nexec /agent/job-init")
    (guest/"init").write_text(boot)
    binary = here/"stand-in.py"
    builder.build(Path(sys.argv[1]), binary, Path(sys.argv[2]), sys.argv[3] if len(sys.argv) > 3 else "x86_64", builder.digest(binary), guest)
