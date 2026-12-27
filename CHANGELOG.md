# Changelog

## review-kit 0.5.6

Changes from checking the plugin against Anthropic's guidance for Claude Opus 5.6. Prompts,
models and effort are unchanged.

- **The reviewer and verifier use the default five-minute prompt cache.** They asked for a
  one-hour one, which costs 2x the input price to write instead of 1.25x, on the reasoning
  that a sweep runs longer than five minutes. Each request that reads the cache restarts
  its clock, so what counts is the pause between requests, not the length of the sweep.
  Repriced over 13 sessions of real runs (4,390 requests), five minutes is 28% cheaper for
  reviewers and 31% for verifiers, and cheaper in every session, with each longer pause
  counted as a full rewrite of the cache. `"subagentPromptCacheTtl": "1h"` in your settings
  brings the one-hour cache back.
- The README says what to set where a zero-data-retention organization cannot use Opus 5.6,
  which `opus` means from Claude Code 2.1.354.
- The README's eval figures are those of 0.5.5 on Opus 5.6 and Sonnet 5.6. Opus reviewers no
  longer show fewer false alarms than the default ones, so it no longer recommends them for
  a release gate.
- The seeded-defects eval was not run again for this version.

## review-kit 0.5.5

Fixes from a review of the repository by review-kit.

- **A finding outside the repository is not read.** A reviewer steered by repository text
  could return a path such as `../other-project/.env`, and the verifier was told to read
  it. Such a finding is now dropped, logged and listed in `coverage.outsideFindings`; an
  absolute path into the reviewed module is kept as a repo-relative one. `carry` and
  `verifyOnly` refuse one, and a `previous` from an older version drops it.
- **A prompt-injection attempt can be confirmed.** Reviewers must report text that tries to
  steer the review, but the verifier's rules asked for a runtime failure, which such text
  never has, so it was refuted and left out of the report.
- **`votes: 2` covers all three refutation angles.** Nobody was given *deliberate*, though
  each verifier was told the others had it.
- **A continuation narrowed with `pairs` keeps the rest.** When it stopped for confirmation,
  the pairs left out were gone from the next continuation. They are now kept in its
  `owedPairs`, and offered again when the run ends.
- **A continuation's re-checks are counted by votes.** The log counted one verifier per
  finding where a high one gets three, and a token budget sized the run as if they were free.
- The reporter reads an earlier report before replacing it, as the Write tool requires.
- The README and the script's header say that `votes` does not go with `verify: false`.
- Seeded-defects eval: a `found-*` grader needs a finding located in the seeded file that
  names the defect, not any mention of the file; graders accept backslash paths; and the
  MetricsSink decoy no longer claims more than its code does, for which a correct review
  could fail. The graders are stricter, so do not compare recall directly with releases
  before this one.
  - Measured on 2.1.358, three real runs per setting:
    - Default models: 15 of 15 defects confirmed, and 0 of 12 decoy checks confirmed.
    - `model: "opus"`: 15 of 15 defects confirmed, and 2 of 12 decoy checks confirmed.
    - `model: "opus"` again, after the decoy fix below: 15 of 15 defects confirmed, and
      0 of 12 decoy checks confirmed.
    - Each run took 96-118 s and cost $1.98-2.95.
  - Both decoy confirmations were one correct finding, not the defect the decoy imitates:
    AssetHandler threw an `IOException` for a path with a NUL character, where any other
    missing file returns null. An over-long path did the same. Both now return null. The
    default models were not measured again after this fix.
- `seeded-defects-real-run.mjs` does not count the scores of a run that lost a reviewer or a
  verifier, wrote no report, or did not run on the `--model` asked for. A timeout or Ctrl+C
  ends claude's whole process tree on Linux and macOS too, and the scaffold builds where
  `bash` is the WSL launcher.
- Tests: a pair the runtime drops, and each agent's own rule about repository content.

## review-kit 0.5.4

Fixes to continued runs, from a review of the repository by review-kit.

- **A continuation keeps the gaps the earlier run found.** Modules, lenses and paths the
  plan filters dropped, requested names that matched nothing, and the count of reviewer
  findings that could not be read were lost on a relaunch with `previous`, so its report
  never said that part of the code went unreviewed. The continuation now carries them and
  the report states them for the whole chain. A `needs-confirmation` stop, which writes no
  report, returns them as `gaps`.
- **A continuation keeps the `modules` and `lenses` of the run it continues.** The relaunch
  counted every pair outside the request as applicable and never reviewed, so a finished
  request for 5 pairs read "coverage: 5 of 60". `pairs` with `previous` now selects among
  the narrowed pairs only.
- **Continuing a `verifyOnly` run that was given a `plan` only re-verifies.** It ran as a
  review of nothing and reported every pair of the plan as never reviewed. Like a
  continuation without a plan, it now refuses `maxJobs`, `verify` and `maxVerifyPerJob`,
  and `next` no longer promises combined coverage for either.
- Continuations made by earlier versions are still accepted.

## token-meter 0.2.5

A fix from a review of the repository by review-kit.

- **A repository in git's reftable format no longer shows its branch as `.invalid`.** Its
  `HEAD` file is a stub that always names that branch. The band now shows no branch there.
- Tests: the idle countdown is checked with nothing else changing, and the `turn.step`
  hook is checked to pass each request on unchanged.

## token-meter 0.2.4

A fix from a review of the repository by review-kit.

- **A limit that has reset no longer reads as nearly used up.** The alert line was set
  only by a measurement, and nothing checked the reset time. A session left idle at 95%
  kept `5h limit 95%` under the prompt, and a red 95% with `↻0m` in the band, after the
  window had reset. The alert is now checked again once a minute and leaves out a limit
  past its reset, and the band shows that limit as `5h --` until Claude Code measures it
  again.

## token-meter 0.2.3

A fix from a review of the repository by review-kit.

- **A HEAD that is there but cannot be read keeps the branch last read.** Every failed
  read of git's `HEAD` was taken for a missing file, so a lock or a refusal (`EBUSY`,
  `EACCES`) blanked the branch until the next refresh, with nothing logged. Only a
  missing file (`ENOENT`, or `ENOTDIR` through a worktree's `.git` file) now counts as
  no repository there; any other failure is logged to the debug log and the band keeps
  the branch it showed, as 0.2.2 already did for a failed repository read.
- Tests: the test stub now rejects a missing file's read with its errno, as Claude Code
  does, instead of throwing, which the test kit skipped.

## token-audit 0.3.4

- **`cost-eq` uses each model's cache prices and the cache lifetime.** Every cache read was
  weighted 0.1 and every cache write 1.25. Reads cost 0.05 of the input price on Opus and
  Sonnet 5.5 and 5.6, and 0.025 on Fable and Mythos 5.1 and 5.2; a one-hour cache write,
  Claude Code's default for the main conversation on a subscription, costs 2. The two errors
  pull in opposite directions. The output share of cost-eq follows the same weights. Do not
  compare `cost-eq` figures with those of earlier versions.
- `--weights` still takes four numbers, which apply to every model and cache lifetime. In
  `--json`, `weights` gains `cw1h` and `crByModel` unless `--weights` is given.
- Tested with transcripts of Claude Code up to 2.1.358, so a session on Opus 5.6, which needs
  2.1.354, no longer warns that its figures may be wrong.

## token-audit 0.3.3

Fixes from a review of the repository by review-kit.

- **A folder that cannot be read is no longer taken for an empty one.** A project folder
  that could not be listed (`EACCES`, `EIO`, `EMFILE`) was reported as having no
  transcripts, and a subagent folder dropped its tokens from the totals without a word.
  The first is now an error with its code, or a warning when searching every project for a
  session id; the second is counted in a warning.
- **The record of an API error is no longer a call.** Claude Code writes one with zero
  tokens. Each added a call and a reply, and lowered the average context, so a session
  that ended in an error showed a context of 0 at 100% of its calls.
- **`--project` finds a working directory reached through a symlink or junction**, such as
  `/tmp/app` on macOS, where Claude Code names the folder after `/private/tmp/app`.
- **Gradle option values are not tasks.** `--tests com.foo.BarTest` made an action of its
  own for every filter; `./gradlew :app:test` is now one action whatever it filters.
- **`perl -Mstrict` and `perl -Ilib` are not edits.** Any `i` in a switch was read as `-i`.
- The README's Permissions section says that the pre-approved command can read a path it is
  given, not only the Claude config directory.
- Tests: transcripts over the 1 MiB read size, and the category of each tool.

## token-audit 0.3.2

Fixes from a review of the repository by review-kit.

- **A forked session no longer counts its parent's calls again in the project totals.** A
  fork's transcript starts with a copy of the parent's records, and `rank` counted those
  responses once per file. The project's total, subagent tokens, cost-eq and top-3 share now
  count each response once, and a line says how many calls are repeated. A session's row
  still shows its whole transcript, as `session` does. `--json` gains `totals.repeated`
  (`calls`, `total`) and `repeated` on each session; nothing else in its shape changed.
- **A prompt that comes with injected context is no longer dropped.** When the first text
  was a `system-reminder` or `ide_*` block, or the prompt itself started with pasted HTML or
  XML, the prompt was skipped and its tokens went to the previous one. The injected element
  is now cut out and the rest kept.
- **`session` and `categories` no longer hang on some shell commands.** The patterns that
  strip `cd`, `export` and `VAR=x` backtracked exponentially on a command with many `=` signs
  or quoted assignments, such as a long `OTEL_RESOURCE_ATTRIBUTES=a=b,c=d,…`. They now read
  any command in one way. Values with nested `$( … )`, quotes inside it, or joined quoted
  parts are stripped whole, so a few commands move to a more accurate action or category.
- **An error keeps the warnings that explain it.** When every transcript was unreadable or
  the project's folder was missing, only the error was printed, without the skip reasons or
  the advice to pass `--session` or `--project`. The warnings now follow the error line, on
  stdout with `--exit-zero`.

## review-kit 0.5.3

A fix from a review of the repository by review-kit.

- **Every vote checks whether a finding is a real defect or a preference.** The three
  vote angles split the verifier's steps 2-4, and each vote was told the others covered
  the rest, so none was pointed at step 5. The findings that get several votes, the
  critical and high ones, were checked least for a preference dressed up as a bug. Every
  vote now runs steps 1 and 5 itself and spends the rest of its effort on its angle.

## token-audit 0.3.1

Fixes from a review of the repository by review-kit.

- **The CLI runs when its path goes through a symlink or junction.** Node loads the script
  by its real path, and the check that it was started as a program compared that with the
  path as given, so `node audit.mjs` printed nothing and exited 0. A linked `~/.claude`,
  `CLAUDE_CONFIG_DIR` or skill folder gave the skill an empty ranking with no error line.
- **A subagent transcript that cannot be read no longer drops its session.** A file deleted
  or locked between listing and reading made `rank` skip the whole session, and `session`
  and `categories` exit 2. It is now left out of the session's figures and counted in a
  warning: `N subagent transcript(s) unreadable [codes]; their tokens are left out`.
- **A usage block without any token count is no usage.** It was read as a call of 0
  tokens, so a renamed field would have ranked sessions at 0 with no warning. It now
  counts toward the `without usage data` warning, and a session with only such records
  is skipped as unreadable.
- **Commands keep their backslashes.** To cut the working directory out of a command,
  every `\` was turned into `/`, so `grep "a\.b"` showed as `grep "a/.b"`. The directory
  is now cut from the command as it was run. Outside Windows, the match is case-sensitive.

## review-kit 0.5.2

Fixes from a review of the repository by review-kit.

- **`verify: false` survives a relaunch.** A `verify: false` run that stopped at
  `needs-confirmation` could not be relaunched as `next` said without verification
  coming back on: the continuation did not keep `verify`, `next` did not name it, and
  passing it with `previous` stopped the run. Verifiers then ran that the user had turned
  off and that the approved estimate never counted. `verify` can now go with `previous`,
  and `next` names it among the args to repeat. With `verify: false`, a continuation
  reviews its pairs without verifying and keeps the earlier unverified findings as they
  are, and a finished run's `next` offers verifying them as a separate choice.
- **`maxVerifyPerJob` with `verify: false` stops the run as `bad-args`,** as `votes`
  already did. It was accepted and did nothing.
- **A continuation without a plan refuses `maxJobs`, `verify` and `maxVerifyPerJob`.**
  Such a continuation, from a `verifyOnly` run, only re-verifies, so the three were
  ignored without a word. `previous` now refuses them there, as `verifyOnly` does.

## token-audit 0.3.0

- **A session's subagents are broken down by agent type and model.** `session` prints a
  `Subagents by agent type and model` table (transcripts, calls, tokens, share of the
  session's subagent tokens, cost-eq), and the skill reports it. One total per session
  could not say which role of a workflow, or which model, took the tokens. The agent type
  comes from the `agent-<id>.meta.json` file next to a subagent transcript and the model
  from each call; either is `(unknown)` when it is missing or not a plain name. The five
  largest groups are listed and the rest summed; `--top` lists more.
- **`--json` shape change:** `session` gains `subagents.byAgent`, a list of
  `{ agentType, model, transcripts, calls, total, output, costEq }` with `null` for an
  unknown type or model. Nothing was removed or renamed.
- **A workflow's journal is no longer counted as a subagent transcript.** Any `.jsonl`
  under the session folder was counted, so a session that ran three workflows reported
  three transcripts too many. A file without assistant records is now left out. Token
  totals do not change.

## review-kit 0.5.1

Fixes from a review of review-kit by review-kit.

- **`next` names every arg a relaunch must repeat.** It said to pass the same `today`,
  `out`, `model`, `effort` and `votes`, but a continuation does not carry `agentPrefix`,
  `agents` or `maxVerifyPerJob` either. A run with its agents in `.claude/agents/` that
  followed `next` looked for `review-kit:` agents on the relaunch, and a raised
  `maxVerifyPerJob` fell back to 2. `next` now names all eight.
- **`since`, `today` and `out` are checked like the other prompt-bound args.** A control
  character in any of them, or in a continuation's `since`, stops the run as `bad-args`:
  each reaches an agent prompt as plain text, where a newline would add a line in the
  runner's voice. `out` must also be repo-relative, as the README always said: a leading
  `/`, a drive letter, `~` or `..` stops the run, because the reporter writes the file.
- **A `modules` or `lenses` miss says how to relaunch.** `modules-not-found` and
  `lenses-not-found` now carry `next`: ask the user which of `available` to review, then
  relaunch with those names and the result's `plan`. Passing the plan skips the planner,
  which could otherwise name the modules differently again.

## review-kit 0.5.0

- **Cost estimate before a capped run.** A `needs-confirmation` stop now carries
  `estimate`, with the likely agents and tokens (`agents`, `tokens`) and the worst case
  the caps allow (`mostAgents`, `mostTokens`). It covers both the pairs in `wouldRun` and
  all applicable pairs. The log states it, and `next` tells Claude to show it when it
  asks.
  - The figures are per-agent averages from a 62-pair review of a mid-size Kotlin
    repository on 2.1.311: 43k tokens per reviewer, 1.3 findings per reviewer with about
    1 in 10 claimed critical or high, 26k tokens per verifier, and 50k for the reporter.
  - Findings a `previous` left unverified add their votes to both choices.
  - Tokens are subagent tokens as `/workflows` counts them, the unit of the `Large
    workflow` warning. At the defaults, 12 pairs come to about 32 agents and 1.1M tokens.
- **Token-budget sizing from measured output.** With a turn budget and no `maxJobs`, a
  module × lens job was costed at 25k output tokens. It is now costed at its worst case:
  4k for the reviewer plus 2k per verifier it can start (`maxVerifyPerJob` × the largest
  `votes` value). The planner and reporter get 25k between them.
  - That is 16k per job at the defaults and 8k with `votes: 1`, so `+500k` runs 29 jobs
    instead of 19.
  - The averages are measured, rounded up: 3.5k per reviewer and 1.4–1.9k per verifier.
    The old figure predated votes and ignored `maxVerifyPerJob`.
- **Shorter listing entry.** `whenToUse` drops each argument's shape, which the
  `bad-args` messages already explain, and names `/code-review` for a single branch or PR.
  - `description` + " - " + `whenToUse` is 932 characters, down from 1,366 in 0.4.0 and
    1,986 in 0.2.2. A test keeps it under 993, half of 0.2.2's.
  - Always-on cost, measured on 2.1.312: `claude plugin details review-kit` reports ~152
    tokens, unchanged, because it counts the four agents and omits the workflow. `/context`
    counts the agents at 169 tokens. It counts the workflow's entry for the installed
    0.3.1 (1,303 characters) at ~440–460 tokens, so the entry costs about three times
    what `plugin details` reports. With 0.5.0 installed, `/context` counts its
    932-character entry at ~320 tokens.
- README: a new "When to use which" section sets review-kit against the built-in
  `/code-review`. Before a capped run documents `estimate`, the token-budget section gives
  the new sizing, and Cost notes add measured figures:
  - The 62-pair all-Opus run: 144 agents and about 5.25M tokens, about 85k per pair.
  - Reviewer model advice from the 0.4.0 seeded-defects runs: Opus reviewers matched the
    defaults on recall and confirmed no decoy. Use `model: { reviewer: "opus" }` for a
    release gate, and the defaults for routine sweeps.

## review-kit 0.4.0

- **Every verdict grades the finding.** The verifier's `severity` is now required: the
  optional `correctedSeverity` it replaces was set by none of 78 verdicts in a real run,
  so every reported grade was the reviewer's own. A confirmed finding is ranked by the
  verified grade, and keeps the reviewer's as `claimedSeverity` where they differ.
- **Votes.** New argument `votes`: independent verifiers per finding, by the severity the
  reviewer claimed. The default is 3 for critical and high and 1 for medium and low;
  `votes: 1` restores one verifier per finding.
  - Each of several votes takes its own refutation angle (reachability, handled,
    deliberate). The angle goes in the prompt of the one verifier agent, so the votes
    share its prompt cache.
  - The majority of the votes that ruled decides. A failed or undecided vote counts for
    neither side. Fewer than 2 rulings, or a tie, leaves the finding unverified
    (`verifier-failed`, or the new `votes-split`), with the cause in
    `coverage.failureCauses`, so `next` and `previous` can re-verify it.
  - A confirmed finding's grade is the median of the confirming votes' grades, rounded
    toward the less severe.
  - The result keeps every vote under the finding's `votes`; the report gives the tally
    where a vote was not unanimous. A continuation leaves the votes out.
  - The worst case grows to `maxJobs * (1 + maxVerifyPerJob * V) + 2` agents, where `V` is
    the largest vote count: 86 at the defaults, 38 with `votes: 1`. `verification` gains
    `split`, `votes` and `extraVerifiers`, and the log names both.
- **Per-pair yield.** `coverage.yield` lists every reviewed pair with the findings it
  raised, confirmed and refuted. A continuation carries it forward and credits the
  findings it re-verified. The report ends `## Coverage gaps` with a per-lens table and
  names the lenses that confirmed nothing.
- **Seeded-defects eval measures precision.** Four decoys (guarded code that looks like
  one of the defects) and a `no-decoy-*` grader each, with `match: not_contains`. The case
  runs three times instead of once, and its prompt verifies up to 8 findings per reviewer.
  `scripts/seeded-defects-real-run.mjs` applies `match` and prints the defects and decoys
  confirmed, and its new `--model` option runs every role on one model.
  - Measured on 2.1.311, three real runs per setting:
    - Default models: 15 of 15 defects confirmed, and 2 of 12 decoy checks confirmed.
    - `model: "opus"`: 15 of 15 defects confirmed, and 0 of 12 decoy checks confirmed.
    - Each run took 96-143 s and cost $1.65-2.34.
  - Neither decoy confirmed on the default models was the defect it imitates. One was a
    test gap the verifier itself called "not a bug". The other was real rounding-down in
    the latency decoy's mean, which is now documented as intended.
  - Each decoy grader matches the decoy's package path. That excludes findings that cite
    a decoy by its bare name as the right way to do it, as five of the reports did.

## review-kit 0.3.1

- `whenToUse` names `maxVerifyPerJob` again; 0.3.0 had dropped it while shortening the
  listing entry. In a real run asked to "verify up to 5 findings per reviewer", Claude
  launched without it, found it in the script, stopped the run and started over. A test
  keeps it named.
- README, Continuing a run: the cache behaviour of a same-session resume is now measured
  (2.1.311): raising `maxJobs` from 2 to 4 brought the planner and both earlier reviewers
  back from the cache, and ran every verifier and the reporter again.
- README, Permissions: a same-session resume relaunches by script path, which the
  `Workflow(review-kit:review)` rule does not approve; in `-p` it is denied. `previous`
  launches by name.

## review-kit 0.3.0

- **Version collision.** A pre-release build had used the version strings 0.2.x, and
  Claude Code names a plugin's cache directory after its version. So an install of the
  released 0.2.2 could keep the older directory and run code that refused `model`,
  `effort` and `verifyOnly`. 0.3.0 is above every earlier string. The README's
  Requirements give the recovery steps for a 0.2.x install.
- Every result, `ok: false` included, carries `version`, and the log's first line names
  it. The report header names it too. A test keeps the script's version equal to
  `plugin.json`.
- New argument `previous`: an earlier result's `continuation`, passed unchanged.
  - One run reviews the pairs left (capped or blocked), re-verifies the findings left
    unverified next to that review, and carries the confirmed ones.
  - The report states combined coverage, for example "coverage: 62 of 62 (12 in an
    earlier run)", and lists the pairs earlier runs reviewed. Before this, a continuation
    reported only its own pairs, and findings left unverified were lost.
  - Continuations chain through `coverage.reviewedPairs` and
    `coverage.priorReviewedPairs`.
  - A continuation carries a digest, and one that changed on the way stops the run as
    `bad-args`.
  - `previous` cannot be combined with `plan`, `carry`, `verifyOnly`, `mode`, `since`,
    `changed`, `modules`, `lenses` or `verify`. With it, `pairs: []` only re-verifies.
  - `plan`, `pairs`, `carry` and `verifyOnly` work as before.
- Every result that can be continued carries `next`, the caller's instructions for the
  relaunch, including a needs-confirmation stop.
  - `whenToUse` drops those instructions and is 1,172 characters with `description`,
    down from 1,986. The skill listing cut the old entry at about 1,536 characters, so
    the `verifyOnly` instructions never reached a caller. A test keeps the entry under
    1,400.
  - `whenToUse` now asks for `out` in the repository's ignored documents folder.
- Every run logs the report path, and says so when it is the default at the repository
  root.
- The reporter gets compact JSON, and its confirmed findings arrive in candidate groups
  (same file, within 5 lines). It still decides every merge.
- README: Claude Code 2.1.305 or later (reliable resume of multi-agent pipeline items),
  tested on 2.1.311; keep the machine awake during long runs; same-session continuation
  by `resumeFromRunId`.
- CI pins Claude Code 2.1.311.

## Marketplace: kotlin-lib 1.0.0

- `kotlin-lib` moves from 0.4.0 (`aoreshkov/kotlin-lib-mcp` v0.7.0) to 1.0.0 (v0.9.1),
  pinned to that tag and its commit.
- It runs the server on a JDK 25 or later instead of Docker. On first use the plugin
  downloads the released server and checks its checksum. Its options are `java`, for a
  `java` executable that is not on `PATH`, and `server_version`.
- Libraries are cached in the OS cache directory, not the `kotlin-lib-mcp-cache` Docker
  volume, so each library is fetched once more after the update.
- New in the server since v0.7.0: deprecations in the index and `diff_api` for public-API
  changes between two versions.
- The entry's description and the README requirement say so.

## Marketplace: oracle-forms 1.4.0

- `oracle-forms` moves from 1.2.0 (`aoreshkov/oracle-forms-mcp` v0.13.0) to 1.4.0
  (v0.16.0), pinned to that tag and its commit.
- It now needs a JDK 25 or later, up from 21. A new `java` option takes the path to a
  `java` executable that is not on `PATH`.
- The entry's description and the README requirement say so.

## token-meter 0.2.2

- A failed repository read during a branch refresh is logged to the debug log and keeps
  the branch last read, instead of being dropped silently and clearing the branch.
- A failed read of the hidden setting is logged, and the band stays as it is instead of
  coming back after the user hid it.
- A failed effort write in `turn.step` is logged instead of dropped. The request still
  goes on unchanged.
- The debug lines no longer name the plugin themselves: Claude Code already prefixes it.
- Tests: a failing store write and read, a failing repository read, and a measurement
  that cannot be read, each with its debug line.

## review-kit 0.2.2

- A reporter that answers `written: false` has its `detail` kept on one line and bounded
  in `reportError` and the log, as 0.2.1 already promised. Only a thrown error was.
- A planner error is kept on one line and bounded in the log and in `detail`, like every
  other cause.
- A verify-only report says that the earlier run's coverage gaps are not available to it
  and are in that run's own result, instead of guessing where they are recorded.
- `scripts/seeded-defects-real-run.mjs`: a failed scaffold deletes the scratch workspace
  (unless `--keep`) and leaves no empty results folder.

## token-audit 0.2.2

- A record whose `timestamp` is not an ISO date and time is counted in one warning and
  left out, as a malformed `version` already was. Its first characters went straight
  into the `started` and `when` columns and the session header, newlines and escapes
  included.
- `--json` titles and action names lose control, C1 and bidi characters, as prompts and
  commands already did. `JSON.stringify` escapes only C0 controls.
- Subagent usage written into a parent transcript without a message id is counted in the
  subagent and session totals instead of being dropped.
- The `--json` shape is unchanged.

## review-kit 0.2.1

- A run whose reporter gave no answer (skipped, or died on an API error) now says so in
  `reportError`, as the planner and verifiers already did, so `report: null` always comes
  with a cause. A reporter error is kept on one line and bounded, like every other cause.
- Tests: each invalid-argument case checks the start of its own message, so a deleted
  check can no longer pass on another message that mentions the same key.
- `scripts/seeded-defects-real-run.mjs`: `result.json` sets `defectScoresCount` to false,
  and records `claudeFailed`, when the session did not finish cleanly, as the exit code
  already did. On Windows a timeout ends claude's whole process tree, not only the
  `cmd.exe` of an npm shim, and the run settles even if a process still holds its pipes.

## token-meter 0.2.1

- `/token-meter` and the once-a-minute refresh are set up before the band's figures are
  loaded, so a failed usage read at startup no longer leaves the session without them.
- A failed usage read or state write in any hook is logged to the debug log, and the
  rest of the hook still runs: after `/clear`, `/resume` and `/branch`, the branch is
  still read. The idle branch refresh can no longer leave an unhandled rejection.
- Tests: the figures-after-reset check runs once per source on a fresh state, so a source
  dropped from the filter fails it.

## token-audit 0.2.1

- Titles, prompts and commands lose terminal escape sequences, other control characters
  and bidi controls before they are printed, in text and in `--json`. Copied from a
  transcript, they could recolour or rewrite lines in a terminal, or reorder what a
  reader sees. Emoji joined with a zero-width joiner stay whole.
- A cut prompt always ends in `...`. One whose 111th character was a space, or whose text
  lost a control character, was shown as complete.
- A record whose `version` is not a version number (unbounded, or with newlines or
  escapes) is counted in one warning and left out of the version check, instead of being
  printed in the session header or the newer-than-tested warning.
- Checked against Claude Code 2.1.308 transcripts (was 2.1.306).
- The `--json` shape is unchanged.

## token-audit 0.2.0

- A transcript that cannot be read (deleted between listing and reading, locked, no
  permission) no longer aborts `rank` with a stack trace: that session is skipped and
  named with its error code. `session` and `categories` report it as
  `cannot read <file>: <code>` and exit 2.
- Skipped sessions get one summary warning instead of one each, and text output names the
  first five and counts the rest. `--json` still lists every one.
- `--project` also takes a project's working directory, mapped to its transcripts folder
  under `<config>/projects/`, with a warning naming the folder used. `--help` says so.
- `session` prints `output share of cost-eq (main session)`, under the weights in use, and
  the skill's output rule reads that figure instead of doing its own arithmetic over
  figures that mixed main and subagent tokens.
- A prompt longer than the 110-character snippet now ends in `...`, in text and in
  `--json` (`prompts[].text`); the JSON shape is unchanged.
- Titles, prompts and commands are cut at grapheme boundaries and to their width in UTF-8
  bytes too, so CJK or emoji text keeps output within 4 KB and never leaves half a
  character.
- `--weights` rejects empty parts (`1,,0.1,5` used to read as a weight of 0).
- Checked against Claude Code 2.1.306 transcripts; the newer-version warning now starts
  after 2.1.306.

## token-meter 0.2.0

- Hiding the band is kept until `/token-meter show`: through `/clear`, `/resume` and
  `/branch`, which reset the session's state and used to bring the band back, and in later
  sessions. It is stored under `hidden` in the mod's own `$.store`, the only thing it
  writes.
- Token counts round before they pick a unit, so 999,500 tokens read `1.0M`, not `1000k`.
- Tests for `session.start` (the `/token-meter` command, its failure path, and the
  once-a-minute refresh of the branch and reset times), the band's colours and token
  counts, and that `session.measure` and `classic.SessionStart` pass their results on
  unchanged.

## review-kit 0.2.0

- A `pairs` run now reports the plan's coverage facts itself: lenses whose `appliesTo`
  names no planned module, `appliesTo` names that match no module, modules no lens
  applies to, and in an incremental run the changed files only those modules hold. The
  run it continues may have stopped at `needs-confirmation`, which writes no report, so
  these facts used to reach no report at all.
- New `coverage.unselectedPairs`: the applicable pairs a `pairs` run left out, kept apart
  from `cappedPairs`. When the run carries an earlier run's findings, the report says
  those pairs may be covered by that run.
- New `coverage.failureCauses`: one entry per distinct cause, with the pairs it blocked
  or the findings it left unverified. A reviewer that threw, returned nothing or replied
  without a findings list, and a verifier that failed, now say why, so a bad `agents`,
  `model` or `effort` override no longer fails silently. Unverified findings whose verifier
  failed carry `verifyError`, and each cause is logged once.
- The planner-unavailable message names the agent type that was tried, and mentions
  `agentPrefix` only when the prefix built that name.
- The `workflow-completed` eval grader no longer depends on the order of `ok`, `mode` and
  `report` in the result, and its test now uses the result the script really returns.
- `scripts/seeded-defects-real-run.mjs` prints claude's exit code, a spawn error or a
  timeout, and exits 1 on any of them whatever the graders say. It passes the prompt on
  stdin and runs an npm `.cmd` shim through a shell on Windows.

## token-meter 0.1.0

New plugin in the marketplace, from this repository. It is a mod and needs Claude Code
2.1.287 or later, in a terminal or the Desktop app.

- A band above the prompt with the folder, the git branch (the short commit when
  detached, a worktree's own branch in a worktree), the model (`Opus 5.5`, not the raw ID)
  and the effort, context use as a bar, percentage and tokens over the window, each rate-limit
  window with the time to its reset, and the session's cost once it has one.
- An alert line under the prompt (`⚠ token-meter: context 92%, 7d limit 95%`) only while
  context or a limit is at 90% or more, cleared when it drops.
- Figures come from Claude Code's `session.measure` event and `$.session`, and the effort
  from each main-thread model request, which is passed on unchanged. The branch comes from
  reading git's `HEAD` file after each response and once a minute. No other files, and no
  processes, network, environment, settings or model calls.
- The band gives way to surveys, narrows on small terminals, comes back with its figures
  after `/clear`, `/resume` and `/branch`, and is hidden or shown with its `hide` button
  or `/token-meter hide|show`.
- Tests with Claude Code's test kit (`claude plugin test ./token-meter`), offline and with
  no model calls, for the terminal and the Desktop app.

### Repository

- CI pins Claude Code 2.1.296 (was 2.1.294), the version the mod was written and tested
  against, and runs `claude plugin validate ./token-meter --strict` and
  `claude plugin test ./token-meter`.

## token-audit 0.1.0

New plugin in the marketplace, from this repository.

- `/token-audit:token-audit` ranks the current project's sessions by total tokens
  (with cost-eq, calls, output, cache write/read and subagent share). It then breaks the
  top 3, or a session you name, down by action, largest tool result, costliest prompt and
  category, and ends with recommendations, each tied to a number in the output.
- Runs as a forked skill that waits for its result, so the audit's own reading stays out
  of the conversation. The ranking is injected before the skill starts. The only
  pre-approved command is the bundled `node` script.
- `audit.mjs rank | session | categories` also runs on its own, with `--json`,
  `--top`, `--weights`, `--include-subagents`, `--config-dir` and `--exit-zero`. Exit
  codes: 0 ok, 1 usage error, 2 nothing found.
- Responses split over several transcript records are counted once. Shell commands are
  keyed and categorised by their leading command after `cd`, `export` and variable
  prefixes. Result carry stops at a compaction, and images count a fixed 1,600 tokens.
- Defensive about the internal transcript format: unparsable lines and records without
  usage are counted and reported, a session with no usable data fails loudly, and
  transcripts newer than the tested Claude Code version (2.1.296) raise a warning.
- Default text output stays within 60 lines and 4 KB. Prompts are cut to 110 characters
  and commands to 90.
- Tests over synthetic transcripts (`node --test`), with no model calls.

## review-kit 0.1.0

First public release of the `aoreshkov-ai-tools` marketplace.

### Marketplace

- `review-kit` 0.1.0, from this repository.
- `kotlin-lib` 0.4.0, from `aoreshkov/kotlin-lib-mcp` v0.7.0, and `oracle-forms` 1.2.0,
  from `aoreshkov/oracle-forms-mcp` v0.13.0. Both are developed in their own
  repositories; the entries are pinned to those release tags and commits.

### review-kit

- Multi-lens code review as a dynamic workflow: a planner picks the modules and lenses
  that fit the repository, read-only reviewers take one lens over one module each, an
  adversarial verifier tries to refute every finding, and a reporter writes one ranked,
  deduplicated report with fixed sections (`## Summary`, `## Findings`, `## Unverified`,
  `## Coverage gaps`).
- Full and incremental runs. Incremental runs take the `changed` paths and the script,
  not the planner, maps them to modules, so no review agent needs a shell.
- Continuing a run: every result returns its `plan`; passing it back with `pairs` and
  `carry` reruns only the capped pairs and keeps earlier confirmed findings.
- Asks before capping: when the default `maxJobs` would skip pairs and no `maxJobs` or
  token budget was given, the run stops after planning with `needs-confirmation`, so
  Claude can ask whether to run them all, keep the cap, or pick pairs. The relaunch
  reuses the plan.
- `verifyOnly`: verifies an earlier result's unverified findings without planning or
  reviewing again, and reports them with the carried confirmed findings.
- Fan-out sized to a turn token budget when `maxJobs` is not given.
- `model` and `effort` choose the model and reasoning effort for one run: one value for
  every role (`model: "opus"`, `effort: "low"`), or an object keyed by role
  (`{ reviewer: "haiku" }`, `{ verifier: "max" }`) that changes only the roles it names.
  Both are passed on each agent call, so they win over the agents' frontmatter;
  `CLAUDE_CODE_SUBAGENT_MODEL_FORCE=1` and `CLAUDE_CODE_EFFORT_LEVEL` still win over
  them. A run without either passes neither, and the report header names what was set.
- Fails loudly: malformed or unknown arguments, unresolvable agents, an empty plan, and
  subsets that match nothing stop the run with a named reason. A narrow request never
  widens into a full sweep.
- Every cap, failure, partial match and dropped planner entry is counted into the
  report's coverage section.
- All four roles treat repository content as data, never as instructions.
- Reviewers and verifiers can use `LSP` where a language server is installed; reviewer
  and verifier use a one-hour prompt-cache TTL.
- Workflow script tests with no model calls (`node --test`), and a seeded-defect
  `claude plugin eval` case for measuring what a real run finds, with
  `scripts/seeded-defects-real-run.mjs` to run that case through `claude -p` where the
  eval cannot start the workflow.
