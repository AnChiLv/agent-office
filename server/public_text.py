"""Shared rules for visible messages, control characters and common secrets."""
import re

CONTROL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]")
SECRET = re.compile(
    r"(?i)\b(?:sk-[\w-]{16,}|gh[pousr]_[\w-]{16,}|github_pat_[\w-]{20,}"
    r"|AIza[\w-]{24,}|ya29\.[\w.-]{20,}|xox[baprs]-[\w-]{14,})\b"
    r"|\b(?:Bearer|Basic)\s+[\w.=/+-]{16,}"
    r"""|\b(?:api[_ -]?key|access[_ -]?token|refresh[_ -]?token|password|passwd|client[_ -]?secret|authorization|private[_ -]?key|secret[_ -]?key)["']?\s*[:=]\s*["']?[^\s\""'\x60,]{4,}"""
)
PRIVATE = re.compile(r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----.*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|\Z)", re.S)
_METADATA = re.compile(
    r"(?is)<(think|thinking|analysis|reasoning|additional_metadata|system_message|"
    r"environment_context|developer_instructions|user_instructions|system|developer|"
    r"tool_result|tool_output|function_call_output)\b[^<>]*>.*?(?:</\1\s*>|\Z)"
)
_MEDIA = re.compile(r"(?i)data:[^,\s<>]{0,200};base64,[a-z0-9+/=_-]+")
_HEADER = re.compile(r"(?im)^[ \t]*(?:set-)?cookie[ \t]*:[^\n\r]+")
_URI_LOGIN = re.compile(r"(?i)(https?://)[^\s/@<>]+@")
_JWT = re.compile(r"(?<![\w-])eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}")
_ASSIGNMENT = re.compile(
    r"""(?i)(?<![a-z0-9])(?:[a-z0-9]{1,40}[_-]){0,4}(?:api[_ -]?key|access[_ -]?token|refresh[_ -]?token|"""
    r"""client[_ -]?secret|private[_ -]?key|secret[_ -]?key|secret|password|passwd|office[_ -]?key|"""
    r"""(?:github|gitlab|gh|hf|auth|api|private|bearer)[_ -]?token|"""
    r"""authorization|cookie|密钥|密码|访问码)["']?\s*[:=：]\s*"""
    r"""(?:"[^"\r\n]*"|'[^'\r\n]*'|(?:Bearer|Basic)\s+[^\s,]+|[^\s,，；。&]+)"""
)
_CONTEXT = ("# agents.md instructions", "<environment_context", "<user_instructions",
            "<instructions>", "<external_codex_", "<subagent_notification", "<turn_aborted",
            "<developer_instructions", "<system_message", "<permissions instructions",
            "<collaboration_mode", "<skill>", "<skills_instructions", "<subagent_role",
            "<system>", "<developer>", "<task_notification", "<app-context")


def visible(row):
    # 'thinking' on an Antigravity envelope is a separate field. Do not read
    # that field, but keep the envelope's independently public content.
    return (not any(row.get(k) for k in ("hidden", "private", "internal", "thought", "isThought"))
            and row.get("role") in (None, "", "user", "assistant", "gemini", "model")
            and not str(row.get("source") or "").lower().startswith(("system", "tool", "developer", "internal"))
            and row.get("phase") in (None, "", "commentary", "final", "final_answer")
            and row.get("channel") in (None, "", "commentary", "final")
            and row.get("recipient") in (None, "", "all")
            and str(row.get("visibility") or "").lower() in ("", "public", "visible", "user"))


def _redact_keys(text):
    text = re.sub(r"(?i)(https?://)[^\s/@]+:[^\s/@]+@", r"\1[已隐藏]@", text)
    text = re.sub(r"(?i)([?&](?:token|key|signature)=)[^\s&)]+", r"\1[已隐藏]", text)
    text = re.sub(r"(?i)\b(?:sk-[\w-]{12,}|gh[pousr]_[\w-]{12,}|github_pat_[\w-]{12,}|AIza[\w-]{25,})", "[已隐藏]", text)
    text = re.sub(r"(?i)\b(?:bearer|basic)\s+[\w+=./-]{12,}", "[已隐藏]", text)
    text = re.sub(r'''(?i)((?:api[_-]?key|access[_-]?token|password|secret|密码|密钥)["']?\s*[:=：]\s*)["']?[^\s"'&,，。]+''',
                  r"\1[已隐藏]", text)
    return text


def body(text, user):
    text = text.replace("\r\n", "\n").strip()
    if user:
        if text.lower().startswith(_CONTEXT):
            return ""
        request = re.search(r"(?i)<USER_REQUEST>", text)
        if request:
            text = re.split(r"(?i)</USER_REQUEST>", text[request.end():], maxsplit=1)[0]
        if text.startswith("# Context from my IDE:") and "## My request for Codex:" in text:
            text = text.split("## My request for Codex:", 1)[1]
    text = _METADATA.sub("", text).strip()
    if user and text.lower().startswith(_CONTEXT):
        return ""
    return CONTROL.sub("", re.sub(r"[\ud800-\udfff]", "", text))


def redact(text):
    text = _MEDIA.sub("［媒体已省略］", PRIVATE.sub("[已隐藏]", text))
    text = _URI_LOGIN.sub(r"\1[已隐藏]@", _HEADER.sub("[已隐藏]", text))
    text = _JWT.sub("[已隐藏]", text)
    text = _ASSIGNMENT.sub("[已隐藏]", text)
    return SECRET.sub("[已隐藏]", _redact_keys(text))


def clean_text(text, user=False):
    """Filter a complete public message after the caller has checked its source and role."""
    return redact(body(text, user)) if isinstance(text, str) else ""
