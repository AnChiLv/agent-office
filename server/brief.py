"""Keep explicit local conclusions and qualifications together, without a model."""
import re

_HEADING = re.compile(r"^(?:实验结果|本次结果|研究结论|核心结论|结论|结果摘要|最新进展|当前进展|结论与限制|结果)[ :：]*$")
_LABEL = re.compile(r"^(?:实验结果|本次结果|研究结论|核心结论|结论|结果摘要|最新进展|当前进展|结果)[\s:：]+(.+)$")
_CAVEAT = re.compile(
    r"^(?:但(?:是|仍|目前|还)?|不过|然而|尚未|仍未|还没|没有证据|不支持|暂不能|不能据此|需要注意|"
    r"还不能|目前(?:仍|尚|还|不能|没有)|这个结果仅|本次仅|此次仅|结果未|未通过|尚不能|"
    r"仅在|仅验证|尚需|还需|仍需|暂未|未验证|并未|未能|However\b|But\b|Not yet\b)", re.I
)
_LINE_PREFIX = re.compile(r"^(?:#{1,6}\s*|[-*>+]\s+|\d+(?:[)、]\s*|\.\s+))")
_BREAK = re.compile(r"(?<=[。？！])|(?<=[.!?])\s+")
_CODE = re.compile(r"\x60\x60\x60.*?(?:\x60\x60\x60|\Z)", re.S)
_LINK = re.compile(r"!?\[([^\]\n]{1,200})\]\([^\n)]*\)")


def _sentences(reply):
    text = _CODE.sub("", reply[:4500])
    text = _LINK.sub(r"\1", text)
    text = re.sub(r"https?://[^\s，。；]+", "", text)
    lines = []
    for raw in text.splitlines():
        line = raw.strip().replace("**", "").replace("\x60", "")
        line = _LINE_PREFIX.sub("", line).strip()
        if not line or line.startswith(("|", "$ ", "![", "<", "~~~")):
            continue
        lines.append(line)
    for idx, line in enumerate(lines[:14]):
        if _HEADING.match(line) and idx+1 < len(lines):
            lines = lines[idx+1:]
            break
        if match := _LABEL.match(line):
            lines = [match[1], *lines[idx+1:]]
            break
    else:
        idx = None
    sentences = [s.strip() for line in lines[:5] for s in _BREAK.split(line) if s.strip()]
    return idx is not None, sentences


def refine(fallback: str, reply: str, status: str) -> str:
    """Do not rephrase numbers or turn a tentative result into a success."""
    if not reply or status not in ("running", "done"):
        return fallback
    has_heading, sentences = _sentences(reply)
    if not sentences:
        return fallback
    if has_heading and 6 <= len(sentences[0]) <= 85:
        result = sentences[0]
    else:
        result = fallback
    for i, sentence in enumerate(sentences[:4]):
        if not result.endswith(sentence) or i+1 >= len(sentences):
            continue
        following = sentences[i+1]
        if (_CAVEAT.match(following) or re.search(r"尚未|仍未|未复现|未通过|未达到|仍需验证", following)
                or (has_heading and len(result) < 14)):
            spacer = "" if result.endswith(("。", "！", "？")) else " "
            if len(result) + len(following) <= 120:
                result += spacer + following
        break
    return result
