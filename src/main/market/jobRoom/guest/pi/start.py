"""Start the pinned Pi with only the room model and its checked tool."""
import json
import os
from pathlib import Path
import tempfile


def start():
    if os.getuid() != 1000:
        raise ValueError("Expected the job user.")
    home = Path(tempfile.mkdtemp(prefix="pi-", dir="/tmp"))
    model = {"id": "paid", "name": "Paid job", "reasoning": False, "input": ["text"],
             "contextWindow": 128000, "maxTokens": 8192}
    provider = {"baseUrl": "http://127.0.0.1:18321/v1", "api": "openai-completions",
                "apiKey": "$PI_ROOM_KEY", "models": [model],
                "compat": {"supportsStore": False, "supportsDeveloperRole": False,
                           "maxTokensField": "max_tokens", "supportsStrictMode": False}}
    (home / "models.json").write_text(json.dumps({"providers": {"room": provider}}))
    (home / "settings.json").write_text(json.dumps({"retry": {"enabled": False},
                                                    "compaction": {"enabled": False}}))
    env = {**os.environ, "HOME": str(home), "PI_CODING_AGENT_DIR": str(home),
           "PI_ROOM_KEY": "room-placeholder", "PI_OFFLINE": "1"}
    args = ["/agent/pi", "--mode", "rpc", "--no-session", "--offline", "--no-approve",
            "--no-context-files", "--no-skills", "--no-prompt-templates", "--no-themes",
            "--no-extensions", "--no-mcp", "--no-builtin-tools", "--tools", "room_bash",
            "--extension", "/agent/room-tool.mjs", "--model", "room/paid", "--thinking", "off"]
    os.execve(args[0], args, env)


if __name__ == "__main__":
    start()
