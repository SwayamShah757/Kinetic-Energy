"""Optional language model. The app works fully without one (see coach.py); this makes the wording and chat richer.

  LLM_PROVIDER=anthropic           Claude, with the official SDK
  LLM_PROVIDER=openai_compatible   OpenAI, a free local model with Ollama, or any service with the same API
"""
import logging
from urllib.parse import urlparse

import httpx

from . import config

log = logging.getLogger("app.llm")


class LLMUnavailable(Exception):
    pass


def is_local():
    """A model on this computer: the athlete's data does not leave it."""
    return config.LLM_PROVIDER == "openai_compatible" and urlparse(config.LLM_BASE_URL).hostname in ("localhost", "127.0.0.1", "::1")


def configured():
    if config.LLM_PROVIDER == "anthropic":
        return bool(config.LLM_API_KEY)
    if config.LLM_PROVIDER == "openai_compatible":
        return bool(config.LLM_BASE_URL and config.LLM_MODEL and (config.LLM_API_KEY or is_local()))
    return False


def allowed_for(minor, profile):
    """An online model gets an athlete's data only when the athlete said yes. A local model keeps the data here."""
    return configured() and (is_local() or (bool((profile or {}).get("share_with_ai")) and (not minor or config.LLM_ALLOW_MINORS)))


def ask(system, messages):
    """messages: [{"role": "user"|"assistant", "content": str}]. Returns text, or raises LLMUnavailable."""
    text = _anthropic(system, messages) if config.LLM_PROVIDER == "anthropic" else _openai_compatible(system, messages)
    if not text.strip():
        raise LLMUnavailable("empty answer")
    return text.strip()


def _anthropic(system, messages):
    import anthropic
    client = anthropic.Anthropic(api_key=config.LLM_API_KEY, base_url=config.LLM_BASE_URL or "https://api.anthropic.com",
                                 timeout=config.LLM_TIMEOUT_S, max_retries=1)
    try:
        r = client.beta.messages.create(
            model=config.LLM_MODEL or "claude-opus-5-6", max_tokens=8000, system=system, messages=messages,
            output_config={"effort": "medium"}, betas=["server-side-fallback-2026-07-01"], fallbacks="default")
    except anthropic.AuthenticationError as e:
        log.error("the Claude key was refused")
        raise LLMUnavailable("key refused") from e
    except anthropic.RateLimitError as e:
        raise LLMUnavailable("rate limit") from e
    except anthropic.APIStatusError as e:
        log.error("Claude error %s", e.status_code)
        raise LLMUnavailable(f"status {e.status_code}") from e
    except anthropic.APIConnectionError as e:
        raise LLMUnavailable("no connection") from e
    if r.stop_reason in ("refusal", "max_tokens"):
        raise LLMUnavailable(r.stop_reason)
    return "".join(b.text for b in r.content if b.type == "text")


def _openai_compatible(system, messages):
    headers = {"Authorization": f"Bearer {config.LLM_API_KEY}"} if config.LLM_API_KEY else {}
    try:
        r = httpx.post(f"{config.LLM_BASE_URL}/chat/completions", headers=headers, timeout=config.LLM_TIMEOUT_S,
                       json={"model": config.LLM_MODEL, "messages": [{"role": "system", "content": system}, *messages]})
        r.raise_for_status()
        choice = r.json()["choices"][0]
        if choice.get("finish_reason") == "length":
            raise LLMUnavailable("answer was cut off")
        return choice["message"]["content"] or ""
    except httpx.HTTPStatusError as e:
        log.error("language model error %s", e.response.status_code)
        raise LLMUnavailable(f"status {e.response.status_code}") from e
    except (httpx.HTTPError, KeyError, IndexError, ValueError) as e:
        log.error("language model failed: %s", type(e).__name__)
        raise LLMUnavailable(type(e).__name__) from e
