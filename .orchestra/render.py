"""Turn agent text and steps into short, readable terminal lines."""
import re
import shutil
import textwrap
from pathlib import PurePath

BOLD, DIM, BLUE, CYAN, OFF = "\033[1m", "\033[2m", "\033[94m", "\033[36m", "\033[0m"
MARK = re.compile(r"\x1b\[[0-9;]*m")
COMMANDS = [
    (r"\b(cargo test|vitest|npm test|pytest)\b", "Testleri çalıştırıyor"),
    (r"\b(clippy|cargo fmt|tsc|eslint)\b", "Kodu denetliyor"),
    (r"\b(cargo (build|check|run)|vite build|tauri build)\b", "Derliyor"),
    (r"^\s*(cat|sed -n|head|tail|less|ls|find|grep|rg|git (status|diff|log|show))\b", "Koda bakıyor"),
]


def step(tool, params):
    """Describe one tool call in a few words."""
    name = PurePath(str(params.get("Path") or "")).name
    if re.search(r"write|edit|replace|create", tool):
        return f"✎ Yazıyor: {name}" if name else "✎ Yazıyor"
    if command := params.get("CommandLine"):
        return "▶ " + next((text for rule, text in COMMANDS if re.search(rule, command)),
                           "Komut çalıştırıyor")
    if re.search(r"read|view|list|search|grep|find", tool):
        return f"○ Okuyor: {name}" if name else "○ Koda bakıyor"
    return f"· {tool.replace('_', ' ')}"


def wrap(line, width):
    """Wrap one Markdown line at words and show its marks as styles."""
    if not line.strip():
        return [""]
    if re.match(r"^\s*(```|---+\s*$|\|[-| :]+\|$)", line):
        return []
    if line[0] in "✎▶○·✓✗" and not line.startswith("· ·"):
        return [f"{DIM}{line[:width]}{OFF}" if line[0] in "○·" else f"{CYAN}{line[:width]}{OFF}"]
    heading = re.match(r"^#+\s+(.*)", line)
    text = heading[1] if heading else line
    text = re.sub(r"\[([^\]]+)\]\([^)]*\)", r"\1", text)
    text = re.sub(r"^(\s*)[-*]\s+", r"\1• ", text)
    lead = re.match(r"^\s*(?:• |\d+\. )?", text)[0]
    if heading:
        text = f"**{text.replace('**', '')}**"
    out, bold, code = [], False, False
    for part in textwrap.wrap(text, width, subsequent_indent=" " * len(lead),
                              break_long_words=True, break_on_hyphens=False):
        shown = (BOLD if bold else "") + (BLUE if code else "")
        for piece in re.split(r"(\*\*|`)", part):
            if piece == "**":
                bold = not bold
            elif piece == "`":
                code = not code
            else:
                shown += piece
                continue
            shown += OFF + (BOLD if bold else "") + (BLUE if code else "")
        out.append(shown + OFF)
    return ([""] if heading else []) + out


def show(text, end="\n"):
    width = max(30, shutil.get_terminal_size().columns - 2)
    for line in text.split("\n"):
        for part in wrap(line.rstrip(), width):
            print(part, flush=True)
