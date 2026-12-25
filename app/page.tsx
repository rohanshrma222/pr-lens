"use client";

import { useRef, useState } from "react";
import Mermaid from "@/components/Mermaid";
import Quiz from "@/components/Quiz";
import type { PrExplanation } from "@/lib/schema";
import type { PrBundle } from "@/lib/github";

type Stage = "idle" | "fetching" | "analyzing" | "repairing" | "done" | "error";

interface Result {
  bundle: PrBundle;
  explanation: PrExplanation;
  cached: boolean;
}

const EXAMPLE = "https://github.com/Nano-Collective/nanocoder/pull/2651";

const STAGE_COPY: Record<Exclude<Stage, "idle" | "done" | "error">, string> = {
  fetching: "Fetching the diff and any linked issue",
  analyzing: "Reading the diff and working out the reasoning",
  repairing: "Tidying the response",
};

export default function Home() {
  const [url, setUrl] = useState("");
  const [stage, setStage] = useState<Stage>("idle");
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<{ message: string; detail?: string } | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const busy = stage === "fetching" || stage === "analyzing" || stage === "repairing";

  async function explain(target: string) {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setStage("fetching");
    setNote(null);
    setError(null);
    setResult(null);

    try {
      const response = await fetch("/api/explain", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: target }),
        signal: controller.signal,
      });

      if (!response.body) throw new Error("No response from the server.");

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let sawTerminalEvent = false;

      // The route streams one JSON object per line.
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";

        for (const line of lines) {
          if (!line.trim()) continue;
          const event = JSON.parse(line);

          if (event.stage === "analyzing") {
            setStage("analyzing");
            setNote(
              event.includedFiles < event.totalChangedFiles
                ? `${event.title} — reading ${event.includedFiles} of ${event.totalChangedFiles} changed files`
                : event.title,
            );
          } else if (event.stage === "repairing") {
            setStage("repairing");
          } else if (event.stage === "done") {
            setResult({ bundle: event.bundle, explanation: event.explanation, cached: event.cached });
            setStage("done");
            sawTerminalEvent = true;
          } else if (event.stage === "error") {
            setError({ message: event.message, detail: event.detail });
            setStage("error");
            sawTerminalEvent = true;
          } else {
            setStage(event.stage);
          }
        }
      }

      // The stream can end without a terminal event if the server dies mid-
      // request; without this the UI would sit on "Working" forever.
      // A local flag, not state: state updates have not flushed by here.
      if (!sawTerminalEvent) {
        setError({ message: "The server closed the connection before finishing." });
        setStage("error");
      }
    } catch (err) {
      if ((err as Error).name === "AbortError") return;
      setError({ message: (err as Error).message });
      setStage("error");
    }
  }

  return (
    <main className="mx-auto w-full max-w-3xl px-6 py-14">
      <header>
        <h1 className="font-mono text-2xl tracking-tight text-text">pr-lens</h1>
        <p className="mt-2 text-sm leading-relaxed text-muted">
          Paste a pull request and find out what it actually does — the problem behind it, the
          approach, the trade-offs. Then check whether you understood it.
        </p>
      </header>

      <form
        className="mt-8"
        onSubmit={(e) => {
          e.preventDefault();
          if (url.trim() && !busy) explain(url.trim());
        }}
      >
        <div className="flex gap-2">
          <input
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://github.com/owner/repo/pull/123"
            spellCheck={false}
            className="min-w-0 flex-1 rounded-lg border border-edge bg-panel px-4 py-2.5 font-mono text-sm text-text placeholder:text-faint focus:border-accent focus:outline-none"
          />
          <button
            type="submit"
            disabled={busy || !url.trim()}
            className="rounded-lg border border-edge-bright px-4 py-2.5 text-sm text-text transition hover:border-accent hover:text-accent disabled:cursor-not-allowed disabled:opacity-40"
          >
            {busy ? "Working" : "Explain"}
          </button>
        </div>
        <button
          type="button"
          onClick={() => {
            setUrl(EXAMPLE);
            explain(EXAMPLE);
          }}
          disabled={busy}
          className="mt-2 font-mono text-xs text-faint transition hover:text-accent disabled:opacity-40"
        >
          try an example →
        </button>
      </form>

      {busy && (
        <div className="mt-8 rounded-xl border border-edge bg-panel p-5">
          <p className="flex items-center gap-2.5 text-sm text-text">
            <span className="inline-block size-1.5 animate-pulse rounded-full bg-accent" />
            {STAGE_COPY[stage as keyof typeof STAGE_COPY]}
          </p>
          {note && <p className="mt-2 pl-4 text-xs leading-relaxed text-muted">{note}</p>}
          {stage === "analyzing" && (
            <p className="mt-2 pl-4 text-xs text-faint">This takes 30–90 seconds on a first read.</p>
          )}
        </div>
      )}

      {error && (
        <div className="mt-8 rounded-xl border border-bad/40 bg-bad/5 p-5">
          <p className="text-sm text-bad">{error.message}</p>
          {error.detail && (
            <pre className="mt-3 overflow-x-auto font-mono text-xs whitespace-pre-wrap text-muted">
              {error.detail}
            </pre>
          )}
        </div>
      )}

      {result && <Explanation {...result} />}
    </main>
  );
}

function Section({
  title,
  children,
  hint,
}: {
  title: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <section className="mt-12">
      <h2 className="font-mono text-xs tracking-widest text-faint uppercase">{title}</h2>
      {hint && <p className="mt-1 text-xs text-faint">{hint}</p>}
      <div className="mt-4">{children}</div>
    </section>
  );
}

function Explanation({ bundle, explanation, cached }: Result) {
  const { budget } = bundle;
  // Any shortfall counts. Reading 33 of 328 files is partial even when the
  // other 295 were all lockfiles and vendored code.
  const partial =
    budget.includedFiles < budget.totalChangedFiles || budget.truncatedFiles.length > 0;

  return (
    <article>
      <Section title="What you shipped">
        <div className="rounded-xl border border-edge bg-panel p-6">
          <a
            href={bundle.url}
            target="_blank"
            rel="noreferrer"
            className="font-mono text-xs text-faint transition hover:text-accent"
          >
            {bundle.ref.owner}/{bundle.ref.repo} #{bundle.ref.number}
          </a>
          <p className="mt-3 text-lg leading-relaxed text-text">{explanation.oneLiner}</p>
          <p className="mt-4 font-mono text-xs text-faint">
            +{bundle.additions}/−{bundle.deletions} · {budget.totalChangedFiles} files ·{" "}
            {bundle.merged ? "merged" : bundle.state}
            {cached && " · from cache"}
          </p>
        </div>
      </Section>

      {partial && (
        <div className="mt-4 rounded-lg border border-warn/30 bg-warn/5 p-4 text-xs leading-relaxed text-warn">
          Read {budget.includedFiles} of {budget.totalChangedFiles} changed files.{" "}
          {budget.skippedAsNoise.length > 0 &&
            `${budget.skippedAsNoise.length} skipped as lockfiles, generated or binary. `}
          {budget.skippedForSize.length > 0 &&
            `${budget.skippedForSize.length} left out to fit the diff budget. `}
          {budget.notFetched > 0 && `${budget.notFetched} never listed (past the pagination cap). `}
          {budget.truncatedFiles.length > 0 &&
            `${budget.truncatedFiles.length} read only in part. `}
          Treat anything resting on them with suspicion.
        </div>
      )}

      <Section title="The problem">
        <div className="space-y-4">
          <p className="leading-relaxed text-text">{explanation.problem.summary}</p>
          <p className="leading-relaxed text-muted">{explanation.problem.whyItMattered}</p>
          <ul className="space-y-1.5 border-l border-edge pl-4">
            {explanation.problem.evidence.map((item, i) => (
              <li key={i} className="text-sm leading-relaxed text-muted">
                {item}
              </li>
            ))}
          </ul>
        </div>
      </Section>

      <Section title="The approach">
        <p className="leading-relaxed text-text">{explanation.approach.summary}</p>
        <div className="mt-5 space-y-3">
          {explanation.approach.keyDecisions.map((decision, i) => (
            <div key={i} className="rounded-xl border border-edge bg-panel p-5">
              <p className="text-sm font-medium text-text">{decision.decision}</p>
              <p className="mt-2.5 text-sm leading-relaxed text-muted">
                <span className="font-mono text-xs text-faint">why </span>
                {decision.why}
              </p>
              <p className="mt-2 text-sm leading-relaxed text-muted">
                <span className="font-mono text-xs text-warn">cost </span>
                {decision.tradeoff}
              </p>
            </div>
          ))}
        </div>
      </Section>

      <Section title="Before and after" hint="How the code path this PR touches used to behave, and how it behaves now.">
        <div className="max-h-[32rem] overflow-auto rounded-xl border border-edge bg-panel p-5">
          <Mermaid source={explanation.diagrams.beforeAfter} label="before and after" />
        </div>
      </Section>

      <Section title="How the pieces connect" hint="The changed files and what depends on what.">
        <div className="max-h-[32rem] overflow-auto rounded-xl border border-edge bg-panel p-5">
          <Mermaid source={explanation.diagrams.fileMap} label="file map" />
        </div>
      </Section>

      <Section title="File by file">
        <ul className="divide-y divide-edge overflow-hidden rounded-xl border border-edge bg-panel">
          {explanation.changedFiles.map((file, i) => (
            <li key={i} className="p-4">
              <p className="font-mono text-xs break-all text-accent">{file.path}</p>
              <p className="mt-1 text-xs text-faint">{file.role}</p>
              <p className="mt-2 text-sm leading-relaxed text-muted">{file.whatChanged}</p>
            </li>
          ))}
        </ul>
      </Section>

      <Section title="Check your understanding" hint="Reasoning, not recall. Wrong answers are the ones a skim would pick.">
        <Quiz questions={explanation.quiz} />
      </Section>

      {explanation.unknowns.length > 0 && (
        <Section title="What this could not establish" hint="Read these before you trust the rest.">
          <ul className="space-y-2 border-l border-edge pl-4">
            {explanation.unknowns.map((item, i) => (
              <li key={i} className="text-sm leading-relaxed text-muted">
                {item}
              </li>
            ))}
          </ul>
        </Section>
      )}

      <footer className="mt-16 border-t border-edge pt-6 font-mono text-xs leading-relaxed text-faint">
        Written by a model reading the diff. It can be wrong — the diff is the
        truth, this is a reading of it.
      </footer>
    </article>
  );
}
