import { runModel, ModelError } from "./llm";
import { prExplanationSchema, type PrExplanation } from "./schema";
import type { PrBundle } from "./github";

export class AnalysisError extends Error {
  constructor(message: string, readonly detail?: string) {
    super(message);
    this.name = "AnalysisError";
  }
}

const SYSTEM_PROMPT =
  "You explain pull requests to the engineer who wrote them, so they understand " +
  "what they shipped. You are rigorous about grounding every claim in the diff " +
  "you are given. You reply with a single JSON object and nothing else.";

/** The model sees the shape as annotated TypeScript -- clearer than JSON Schema. */
const OUTPUT_SHAPE = `{
  "oneLiner": string,            // <=200 chars. What this PR does, in one plain sentence.
  "problem": {
    "summary": string,           // What was wrong or missing before this PR.
    "whyItMattered": string,     // The consequence of leaving it alone.
    "evidence": string[]         // 1-5 concrete pointers: a file, a function, a line of the diff, or the linked issue.
  },
  "approach": {
    "summary": string,           // How the PR solves it, in 2-4 sentences.
    "keyDecisions": [            // 1-5. The judgement calls, not the mechanics.
      { "decision": string, "why": string, "tradeoff": string }
    ]
  },
  "changedFiles": [              // One entry per file you were shown. Group trivial ones.
    { "path": string, "role": string, "whatChanged": string }
  ],
  "diagrams": {
    "beforeAfter": string,       // Mermaid source. See the Mermaid rules.
    "fileMap": string            // Mermaid source. See the Mermaid rules.
  },
  "quiz": [                      // 3-5 questions.
    { "question": string, "options": [string, string, string, string],
      "answerIndex": 0|1|2|3, "explanation": string, "file": string }
  ],
  "unknowns": string[]           // What the diff alone could NOT establish. May be empty, but prefer honesty.
}`;

const MERMAID_RULES = `Mermaid rules -- these exist because invalid syntax will not render:
- Start with "flowchart TD" (or "flowchart LR").
- Every node label is double-quoted: A["does the thing"].
- Never put parentheses, braces, square brackets, angle brackets, quotes,
  semicolons, backticks or the "|" character INSIDE a label. Write "calls foo"
  not "calls foo()". Write "if nil" not "if (nil)".
- Node ids are short and alphanumeric: A, B, C1, Step2. No dots or slashes.
- Keep each diagram to 8 nodes or fewer, and every label to 6 words or fewer.
  A diagram that has to be scrolled is a diagram nobody reads. Fewer, shorter
  nodes beat completeness -- the prose sections carry the detail.
- Edge labels use the form A -->|"label"| B with the label double-quoted.

"beforeAfter": two subgraphs, one titled "Before" and one titled "After",
showing the behaviour of the code path this PR touches. The point is the
contrast -- what the old path did wrong or lacked, and what the new path does.
Declare the Before subgraph first, and after both subgraphs add one dotted
link from a Before node to an After node, like B2 -.->|"this PR"| E1, so the
two stack in reading order instead of landing side by side.

"fileMap": the changed files as nodes (use the file's base name as the label,
not the full path) with edges showing which calls, imports or feeds which, so
the reader can see the ripple. Omit files that connect to nothing.`;

function renderFiles(bundle: PrBundle): string {
  return bundle.files
    .map(
      (file) =>
        `--- ${file.path} (${file.status}, +${file.additions}/-${file.deletions})\n` +
        "```diff\n" +
        file.patch +
        "\n```",
    )
    .join("\n\n");
}

function renderBudgetNote(bundle: PrBundle): string {
  const { budget } = bundle;
  const notes: string[] = [];
  if (budget.skippedForSize.length) {
    notes.push(
      `${budget.skippedForSize.length} changed file(s) were left out to fit the budget: ${budget.skippedForSize.slice(0, 10).join(", ")}.`,
    );
  }
  if (budget.truncatedFiles.length) {
    notes.push(`These files are shown only in part: ${budget.truncatedFiles.join(", ")}.`);
  }
  if (budget.notFetched > 0) {
    notes.push(
      `${budget.notFetched} further changed file(s) were never listed: this PR is past the pagination cap.`,
    );
  }
  if (budget.skippedAsNoise.length) {
    notes.push(
      `${budget.skippedAsNoise.length} lockfile/generated/binary file(s) were excluded as noise.`,
    );
  }
  if (!notes.length) return "You are seeing every meaningful file in this PR.";
  return (
    notes.join(" ") +
    " If something you were not shown is load-bearing for the explanation, say so in `unknowns`."
  );
}

export function buildPrompt(bundle: PrBundle): string {
  const issues = bundle.linkedIssues.length
    ? bundle.linkedIssues
        .map((issue) => `### Linked issue #${issue.number}: ${issue.title}\n\n${issue.body || "(no description)"}`)
        .join("\n\n")
    : "(no linked issue found)";

  return `A developer shipped this pull request and wants to understand what they
actually shipped: the problem behind it, the approach taken, and the reasoning.
Explain it to them.

## Pull request

Repository: ${bundle.ref.owner}/${bundle.ref.repo}
PR #${bundle.ref.number}: ${bundle.title}
Author: ${bundle.author} | State: ${bundle.merged ? "merged" : bundle.state} | ${bundle.headRef} -> ${bundle.baseRef}
Size: +${bundle.additions}/-${bundle.deletions} across ${bundle.budget.totalChangedFiles} file(s)

### Description as written by the author

${bundle.body.trim() || "(the author left the description empty)"}

${issues}

## Diff

${renderBudgetNote(bundle)}

${renderFiles(bundle)}

## How to answer

Return a single JSON object of exactly this shape, with no prose and no code
fences around it:

${OUTPUT_SHAPE}

Rules that matter:
- Ground every claim in the diff, the description or the linked issue. If you
  are inferring, put the inference in \`unknowns\` instead of asserting it.
- The PR description may be thin, wrong, or AI-written. The diff is the truth.
- \`keyDecisions\` are judgement calls with real alternatives, each with an
  honest cost in \`tradeoff\`. "Added a test" is not a decision. Choosing to
  cap a cache instead of evicting by age is.
- Quiz questions test *reasoning*, not recall. Ask "why was this guard added
  before the loop and not inside it?", never "how many files changed?". Every
  wrong option must be plausible to someone who skimmed the PR. The
  \`explanation\` says why the answer is right AND points at the file to go read.
- Write for someone who knows how to code but has not read this codebase.
  No filler, no praise, no restating the title.

${MERMAID_RULES}`;
}

/** Models wrap JSON in fences no matter how firmly you ask them not to. */
function extractJson(text: string): string {
  const trimmed = text.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/);
  if (fenced) return fenced[1].trim();

  // Or surround it with a sentence; fall back to the outermost braces.
  const first = trimmed.indexOf("{");
  const last = trimmed.lastIndexOf("}");
  if (first > 0 || (last !== -1 && last < trimmed.length - 1)) {
    if (first !== -1 && last > first) return trimmed.slice(first, last + 1);
  }
  return trimmed;
}

function validate(text: string): { ok: true; data: PrExplanation } | { ok: false; errors: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(extractJson(text));
  } catch (err) {
    return { ok: false, errors: `The output was not valid JSON: ${(err as Error).message}` };
  }

  const result = prExplanationSchema.safeParse(parsed);
  if (result.success) return { ok: true, data: result.data };

  return {
    ok: false,
    errors: result.error.issues
      .slice(0, 12)
      .map((issue) => `- ${issue.path.join(".") || "(root)"}: ${issue.message}`)
      .join("\n"),
  };
}

export async function analyzePr(
  bundle: PrBundle,
  options: { signal?: AbortSignal; onRepair?: () => void } = {},
): Promise<PrExplanation> {
  const prompt = buildPrompt(bundle);

  let raw: string;
  try {
    raw = await runModel(prompt, { system: SYSTEM_PROMPT, signal: options.signal });
  } catch (err) {
    if (err instanceof ModelError) throw new AnalysisError(err.message, err.detail);
    throw err;
  }

  const first = validate(raw);
  if (first.ok) return first.data;

  // One repair round-trip, quoting the exact failures. Cheaper than a retry
  // from scratch, and usually enough.
  options.onRepair?.();
  const repairPrompt = `Your previous answer did not match the required shape.

${first.errors}

Here is what you returned:

${raw.slice(0, 20_000)}

Return the corrected JSON object. Same shape, same content where it was valid,
no prose, no code fences.`;

  let repaired: string;
  try {
    repaired = await runModel(repairPrompt, { system: SYSTEM_PROMPT, signal: options.signal });
  } catch (err) {
    if (err instanceof ModelError) throw new AnalysisError(err.message, err.detail);
    throw err;
  }

  const second = validate(repaired);
  if (second.ok) return second.data;

  throw new AnalysisError(
    "The model could not produce an explanation in the required shape, even after a repair attempt.",
    second.errors,
  );
}
