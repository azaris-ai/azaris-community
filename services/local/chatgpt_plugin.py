"""The owner's ChatGPT plan, for Hermes. Requests go to Azaris' own server on this computer
(services/local/chatgpt_relay.go), which holds the sign-in. The key below opens nothing else."""

import json
import os
import threading
import time
import urllib.request

from providers import register_provider
from providers.base import ProviderProfile

URL = os.environ.get("AZARIS_CHATGPT_URL", "")
FRESH, AGAIN = 600, 30  # seconds until the list is read again, after a good and a bad answer


class ChatGPTPlan(ProviderProfile):
    _lock, _models, _next = threading.Lock(), {}, 0.0

    def _catalog(self):
        """What the plan runs, from the server's own copy: a moment on this computer."""
        cls = type(self)
        with cls._lock:
            if time.monotonic() < cls._next:
                return cls._models
            cls._next = time.monotonic() + AGAIN
            try:
                ask = urllib.request.Request(URL + "/models", headers={"Authorization": "Bearer " + os.environ["AZARIS_CHATGPT_KEY"]})
                with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(ask, timeout=9) as answer:
                    models = {m["id"]: m for m in json.load(answer)["data"]}
                if models:
                    cls._models, cls._next = models, time.monotonic() + FRESH
            except Exception:  # the list Hermes had, or its own defaults
                pass
            return cls._models

    def fetch_models(self, *, api_key=None, base_url=None, timeout=8.0):
        return list(self._catalog()) or None

    def get_model_context_length(self, model):
        return self._catalog().get(model, {}).get("context_length") or None

    def supported_reasoning_efforts(self, model):
        return tuple(self._catalog().get(model or "", {}).get("efforts") or ()) or None


def classify(error, *, error_code=None, message="", **_):
    """What asking again at once can't change."""
    said = f"{error_code or ''} {message or ''}".lower()
    if "usage limit of your chatgpt plan" in said or "usage_limit_exceeded" in said:
        return {"reason": "rate_limit", "retryable": False}
    if "chatgpt sign-in has expired" in said or "chatgpt plan can't be used" in said:
        return {"reason": "auth_permanent", "retryable": False}
    return None


if URL:
    # No models_dev_id: what models.dev says about "openai" would replace api_mode.
    register_provider(ChatGPTPlan(
        name="azaris-chatgpt", display_name="ChatGPT plan", api_mode="codex_responses", auth_type="api_key",
        env_vars=("AZARIS_CHATGPT_KEY",), secret_env_vars=("AZARIS_CHATGPT_KEY",), base_url=URL,
        hostnames=("127.0.0.1",), supports_vision=True,
        responses_issuer_kind="azaris_chatgpt", classify_api_error=classify,
    ))
