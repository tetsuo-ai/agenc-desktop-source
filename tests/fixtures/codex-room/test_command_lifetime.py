"""Check the shared supervisor's cleanup on ordinary completion and timeout."""
import runpy
import tempfile
from pathlib import Path
import unittest
from unittest.mock import Mock, patch


GUEST = Path(__file__).resolve().parents[3] / "src/main/market/jobRoom/guest"


class CommandLifetime(unittest.TestCase):
    def test_both_outcomes_drain_the_dedicated_command_group(self):
        supervisor = GUEST / "acp/toolroom.py"
        self.assertTrue(supervisor.is_file(), "The agent room needs the shared tool supervisor.")
        self.assertIn('/agent/toolroom.py', (GUEST / "agent/codex.py").read_text())
        tool = runpy.run_path(str(supervisor))
        for timeout in [False, True]:
            with self.subTest(timeout=timeout), tempfile.TemporaryDirectory() as temp:
                # Stand in for cgroupfs and observe its writes in order.
                root = Path(temp)
                events = []
                proc = Mock()
                proc.wait.return_value = 0
                def write(path, value):
                    events.append((path.name, value))
                def read(path):
                    self.assertEqual(events, [("cgroup.kill", "1")])
                    events.append((path.name, "empty"))
                    return "populated 0"
                with patch.dict(tool["execute"].__globals__, {"GROUPS": root, "CONTROL": root}), \
                     patch("subprocess.Popen", return_value=proc), patch.object(Path, "write_text", write), \
                     patch.object(Path, "read_text", read), patch("time.clock_gettime", return_value=10):
                    result = tool["execute"]("group", {"command":"true", "until":9 if timeout else 20}, {})
                self.assertEqual(result["status"], 124 if timeout else 0)
                self.assertEqual(events, [("cgroup.kill","1"),("cgroup.events","empty"),("cgroup.kill","1")])
                self.assertFalse((root / "group").exists())


if __name__ == "__main__":
    unittest.main()
