# pr-lens

Paste a pull request, find out what it actually does.

AI makes it easy to ship a PR you do not fully understand. Review tools
summarise a diff *for the reviewer*; pr-lens explains it to the **author** —
the problem behind it, the approach, the trade-offs — and then quizzes you to
check it landed.

For one PR you get:

- a one-line summary of what shipped
- **the problem**: what was wrong before, why it mattered, with evidence from
  the diff and the linked issue
- **the approach**: the judgement calls, each with its cost
- **a before/after diagram** of the code path that changed
- **a file map** of what depends on what
- **a quiz** that tests reasoning rather than recall
- **what it could not establish** — the questions the diff alone cannot answer

## Running it

```bash
npm install
npm run dev
```

Then open http://localhost:3000.

### Requirements

- Node 20+
- **Claude Code installed and logged in.** v1 drives the local `claude` CLI, so
  there is no API key to set up — and, equally, **this build cannot be
  deployed**. It only runs on a machine where Claude Code is logged in.
- `gh` logged in, *or* a `GITHUB_TOKEN`. Neither is strictly required for
  public PRs, but without one GitHub allows only 60 requests an hour.

### Environment

| Variable | Default | Purpose |
|---|---|---|
| `CLAUDE_CLI_PATH` | auto-detected | Explicit path to the `claude` binary |
| `PR_LENS_MODEL` | `sonnet` | Model alias passed to the CLI |
| `GITHUB_TOKEN` | falls back to `gh auth token` | GitHub API auth |

## Moving off the CLI

Every model call goes through one function — `runModel` in
[`lib/llm.ts`](lib/llm.ts). Replace its body with an Anthropic Messages API
call and the rest of the app is unchanged. That is the only file that knows how
the model is reached.

## How it works

```
paste URL
  -> lib/github.ts    fetch the PR, its files and any linked issue; budget the diff
  -> lib/analyze.ts   build the prompt, call the model, validate with zod
  -> lib/llm.ts       spawn `claude -p`, read .result off the JSON envelope
  -> .cache/          keyed by head SHA, so a new push invalidates it
  -> app/page.tsx     story, diagrams, quiz
```

**The diff budget** is the part that decides whether the output is any good. A
PR can change hundreds of files; a model reads a focused subset far better than
a truncated everything. So `budgetDiff` drops lockfiles, generated, vendored
and binary files, ranks the rest by source priority and churn, caps at 60 files
and ~120 KB, and truncates long patches. **Everything it leaves out is counted
and shown in the UI** — a partial reading says so rather than sounding
confident about files it never saw.

**Cost.** Each analysis is one CLI call, roughly $0.01–0.25 depending on diff
size. Calls strip Claude Code's agent harness (`--tools ""`, a minimal
`--system-prompt`), which costs about 900 cached tokens instead of 38,000 —
40x cheaper per call. Results are cached on disk by head SHA.

## Scripts

```bash
npx tsx scripts/smoke-llm.ts                 # verify the CLI contract
npx tsx scripts/smoke-github.ts [pr-url]     # fetch + budget only
npx tsx scripts/smoke-analyze.ts [pr-url]    # full analysis, printed, with a Mermaid lint
```

## Known limits

- Local only; no deployment without swapping `lib/llm.ts`.
- Public repos, unless the local `gh` login can see the private one.
- Over 300 changed files, the rest are never listed (GitHub pagination cap).
  The UI says so.
- Model-written Mermaid occasionally has bad syntax. The diagram then falls
  back to showing its source instead of breaking the page.
- The explanation is a *reading* of the diff. The diff is the truth.
