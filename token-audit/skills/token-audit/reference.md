# token-audit reference

What each figure in the script's output means, and where it is only an estimate.

## Source

Claude Code writes one JSONL transcript per session to
`<config>/projects/<project>/<session-id>.jsonl` (`<config>` is `CLAUDE_CONFIG_DIR`, else
`~/.claude`), and subagent transcripts under `<project>/<session-id>/`. The format is
internal to Claude Code and may change in any release, so the script reads few fields,
skips what it cannot parse, and warns when transcripts come from a newer Claude Code than
it was tested with. Transcripts older than `cleanupPeriodDays` (30 days by default) are
deleted, so the ranking covers only what is still on disk.

## Figures

| Figure | Meaning |
|---|---|
| call | One API response. A response is split over several transcript records with the same message id; it is counted once. |
| total | Input + cache write + cache read + output tokens, from the API's usage data. Exact, not estimated. |
| context | Input + cache write + cache read of one call: what the model read to make it. |
| cost-eq | Tokens weighted by price, relative to the input price of the call's own model: input 1, output 5, cache write 1.25 (2 for the one-hour cache), cache read 0.1 (0.05 on Opus and Sonnet 5.5 and 5.6, 0.025 on Fable and Mythos 5.1 and 5.2). A model not named here gets 0.1. `--weights in,cw,cr,out` replaces these with four numbers for every model and cache lifetime. For comparing sessions, not dollars: a small model's tokens weigh as much as a large one's. |
| output share of cost-eq (main session) | Output tokens x the output weight, over the cost-eq of the main transcript, subagents left out on both sides. Follows `--weights`. |
| repeated calls | Responses that are in more than one session's transcript, as when a session is forked and its transcript starts with a copy of the parent's records. The project's total, subagent tokens, cost-eq and top-3 share count each once, in the highest-ranked session that has it. A session's own row and breakdown show its whole transcript, copies included, so the rows can add up to more than the total. |
| sub | Share of a session's tokens spent in subagents (their transcripts plus sidechain records). |
| subagents by agent type and model | Subagent tokens grouped by the agent type in a transcript's `agent-<id>.meta.json` and the model of each call. `transcripts` counts the subagent transcripts with a call in that group; `share` is of the session's subagent tokens. `(unknown)` is a type or model the transcript does not record, sidechain records included. The five largest groups are listed and the rest summed (`--top` lists more). |
| round-trip tokens | An action's share of the call that issued it. A call that issued three tool uses gives each a third; a call with none is `(reply / thinking)`. |
| ~result | Estimated size of the tool result: characters / 3.5, plus 1,600 per image. |
| ~carry | ~result x the number of later calls in the same context segment. A compaction ends the segment. It approximates how often a result was re-read. |
| prompt tokens | Total of the calls between one user prompt and the next. Prompts show as 110-character snippets; one ending in `...` was cut. Context Claude Code adds (`system-reminder`, `ide_*`) is left out of the snippet; a block it writes itself, such as command output or a task notification, starts no prompt. |
| parallel | Calls that issued more than one tool use. |
| compactions | Context compactions (`/compact` or automatic) in the session. |

## Categories

From the tool name, and for shell commands from the leading command after `cd`,
`export`, and variable assignments are stripped:

| Category | Tools and commands |
|---|---|
| read/search | Read, Grep, Glob, LSP; `cat`, `grep`, `rg`, `sed` (not `-i`), `head`, `tail`, `find`, `ls`, `wc`, `Get-Content`, ... |
| edit | Edit, Write, NotebookEdit; `sed -i`, `perl -i`, heredoc to a file, `rm`, `mv`, `cp`, `Set-Content`, ... |
| build/test/wait | `gradle(w)`, `mvn`, `npm`, `cargo`, `go`, `make`, `docker`, `java`, `timeout`, `until`, `while`, `sleep`, `wsl`, ... |
| git | `git`, `gh` |
| subagent | Agent, Workflow |
| reply | Calls with no tool use |
| other | Everything else, including MCP tools and scripts (`python`, `node`) |

## Locating a project

`rank` takes the working directory's project by default. `--project` names another: its
transcripts folder, `<config>/projects/<name>`, or its working directory, which is mapped to
that folder (the warning says which folder was used). A working directory reached through a
symlink or junction is looked up by its real path too. A transcript that cannot be read is
skipped and named, with its error code; text output names the first five and counts the
rest, and `--json` lists them all. A subagent transcript that cannot be read is left out
of its session's figures and counted in a warning; the session is still listed. The same
goes for a subagent folder that cannot be listed. A project folder that cannot be listed is
an error, or, in a search for a session id, a warning that it was not searched. When a
command ends in an error, the warnings collected until then follow the error line.

## Limits

- Result sizes and carry are estimates; totals are not.
- Titles, prompts, commands and action names are shown without terminal escapes, control
  characters or bidi controls, in text and in `--json`, so they cannot recolour, rewrite or
  reorder the output. A timestamp that is not an ISO date and time is counted in a warning
  and left out.
- A record Claude Code writes for a failed request (its four token counts are all 0) made no
  API call and is not counted as one.
- An assistant record whose usage block holds none of the four token counts is counted as
  without usage data, not as a call of 0 tokens.
- Only this machine's transcripts. For ongoing or team-wide tracking, Claude Code's
  OpenTelemetry export (`claude_code.token.usage`, `api_request` and `tool_result`
  events) is the supported source; `/usage` shows billing figures.
