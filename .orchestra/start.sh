#!/usr/bin/env bash
# Open Claude, Codex and the conversation panel in one tmux session.
# Usage: start.sh [--detached]    CLAUDE_CMD replaces the command in the Claude pane.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
name=${SESSION_NAME:-pimp}
state="$root/.orchestra/state"
attach() {
  if [ "${1:-}" = --detached ]; then return; fi
  if [ ! -t 0 ]; then echo "Run this in a normal terminal, not inside Claude."; exit 1; fi
  if [ -n "${TMUX:-}" ]; then tmux switch-client -t "=$name"; else tmux attach -t "=$name"; fi
}
if [ "${1:-}" != --detached ] && [ ! -t 0 ]; then attach; fi
if tmux has-session -t "=$name" 2>/dev/null; then attach "$@"; exit; fi

mkdir -p "$state"
tree="$(dirname "$root")/$(basename "$root")-agents/codex"
[ -d "$tree" ] || git -C "$root" worktree add --detach "$tree" main
codex_cmd="codex -s workspace-write -a never"
[ ! -s "$state/codex.live" ] || codex_cmd="codex resume $(cat "$state/codex.live") --no-daemon -s workspace-write -a never"
claude=$(tmux new-session -d -P -F '#{pane_id}' -s "$name" -c "$root" -x 200 -y 50 "${CLAUDE_CMD:-claude -c}")
# Keep a pane that exits visible, so its error can be read.
tmux set -w -t "$claude" remain-on-exit on
codex=$(tmux split-window -h -l 45% -P -F '#{pane_id}' -t "$claude" -c "$tree" "$codex_cmd")
panel=$(tmux split-window -f -v -l 30% -P -F '#{pane_id}' -t "$claude" -c "$root" "python3 .orchestra/panel.py")
label() { tmux set -p -t "$1" @agent "$2"; tmux set -p -t "$1" @color "$3"; tmux set -p -t "$1" @root "$root"; }
label "$claude" CLAUDE '#d97757'; label "$codex" CODEX '#10a37f'; label "$panel" PANEL '#60a5fa'
tmux set -t "$name" mouse on
tmux set -t "$name" status-style 'bg=#262626,fg=#a3a3a3'
tmux set -w -t "$claude" pane-border-status bottom
tmux set -w -t "$claude" pane-border-format \
  '#[bg=#{@color},fg=#111111,bold] #{?pane_active,●,○} #{@agent} #[default]'
tmux select-pane -t "$claude"
attach "$@"
