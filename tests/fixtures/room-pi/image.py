"""Build the test image with the same observer as the other connected rooms."""
import importlib.util
from pathlib import Path
import sys

sys.dont_write_bytecode = True
here = Path(__file__).resolve().parent


def load(name, file):
    spec = importlib.util.spec_from_file_location(name, file)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


pi = load("pi_image", here.parents[2] / "scripts/build-pi-room-image.py")
observer = load("observer", here.parent / "room-acp/image.py")
def observe_pi(agent):
    observer.observe(agent, every_reply=True)
    runner = agent / "run.py"
    source = runner.read_text()
    needle = "stderr=subprocess.DEVNULL"
    if source.count(needle) != 1:
        raise ValueError("The Pi diagnostic stream changed.")
    source = source.replace(needle, 'stderr=open("/tmp/pi-room.log", "xb")')
    # The shared observer waits with time.sleep, and this runner does not import it.
    if "\nimport time\n" not in source:
        source = source.replace("import threading\n", "import threading\nimport time\n", 1)
    runner.write_text(source)


if __name__ == "__main__":
    pi.build(*map(Path, sys.argv[1:4]), sys.argv[4] if len(sys.argv) > 4 else "x86_64", observe_pi)
