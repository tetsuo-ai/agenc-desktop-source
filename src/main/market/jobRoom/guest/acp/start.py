"""Run as the job user. Only placeholders and guest paths enter the CLI."""
import json
import os
from pathlib import Path
import sys

BASE = "http://127.0.0.1:18321"
KEY = "room-placeholder"


def config(path, text):
    file = Path(path)
    file.parent.mkdir(parents=True, exist_ok=True)
    file.write_text(text)


def start(agent, model_process=False):
    if os.getuid() != 1000:
        raise ValueError("Expected the job user.")
    env = dict(os.environ)
    if agent == "grok":
        env.update(XAI_API_KEY=KEY, GROK_HOME="/work/.grok", GROK_DISABLE_AUTO_UPDATE="1")
        config("/work/.grok/config.toml", """
[models]
default = "room"
[model.room]
model = "grok-4.7"
name = "Room"
base_url = "http://127.0.0.1:18321/v1"
api_backend = "chat_completions"
env_key = "XAI_API_KEY"
""")
        args = ["/agent/grok", "agent", "--no-leader", "stdio"]
    elif agent in ("opencode", "opencode-go"):
        env.update(OPENCODE_CONFIG="/work/.room-opencode.json", ROOM_API_KEY=KEY, OPENCODE_DISABLE_AUTOUPDATE="1",
                   OPENCODE_DISABLE_MODELS_FETCH="1", OPENCODE_DISABLE_DEFAULT_PLUGINS="1",
                   OPENCODE_DISABLE_LSP_DOWNLOAD="1", OPENCODE_DISABLE_AUTO_SHARE="1")
        model = "kimi-k2.7-code"
        config(env["OPENCODE_CONFIG"], json.dumps({"model": "room/" + model, "small_model": "room/" + model,
            "enabled_providers": ["room"], "share": "disabled", "autoupdate": False,
            "provider": {"room": {"npm": "@ai-sdk/openai-compatible", "name": "Room",
                "options": {"baseURL": BASE + "/v1", "apiKey": KEY}, "models": {model: {"name": "Room"}}}},
            "permission": {"*": "deny", "bash": "ask"}, "mcp": {}, "lsp": False, "formatter": False}))
        args = ["/agent/opencode", "acp"]
    elif agent == "hermes":
        env.update(HERMES_HOME="/work/.hermes", OPENAI_API_KEY=KEY, OPENAI_BASE_URL=BASE+"/v1",
                   PYTHONPATH="/agent/hermes/src:/agent/hermes/lib", PYTHONDONTWRITEBYTECODE="1", HERMES_INFERENCE_PROVIDER="custom")
        config("/work/.hermes/config.yaml", "model:\n  provider: custom\n  default: qwen/qwen3-32b\n"
               "  base_url: "+BASE+"/v1\n  api_key: "+KEY+"\n"
               "toolsets: [terminal]\nterminal:\n  backend: local\n")
        command = ["--profile", "default", "gateway", "run", "--quiet"] if model_process else ["acp"]
        args = ["/agent/hermes/runtime/bin/python3.14", "-IB", "/agent/hermes-cli.py", *command]
    elif agent == "antigravity":
        env.update(GEMINI_API_KEY=KEY, GOOGLE_GEMINI_BASE_URL=BASE)
        config("/work/.gemini/antigravity-cli/settings.json", json.dumps({"modelProvider": "gemini"}))
        args = ["/agent/agy", "acp", "--disable-telemetry"]
    else:
        raise ValueError("Unknown room agent.")
    os.execve(args[0], args, env)


if __name__ == "__main__":
    start(sys.argv[1], sys.argv[2:] == ["model-process"])
