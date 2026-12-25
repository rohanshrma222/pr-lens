"use client";

import { useState } from "react";
import type { PrExplanation } from "@/lib/schema";

type Question = PrExplanation["quiz"][number];

export default function Quiz({ questions }: { questions: Question[] }) {
  const [index, setIndex] = useState(0);
  const [picked, setPicked] = useState<number | null>(null);
  const [correct, setCorrect] = useState(0);
  const [finished, setFinished] = useState(false);

  const question = questions[index];
  const isLast = index === questions.length - 1;

  function choose(option: number) {
    if (picked !== null) return;
    setPicked(option);
    if (option === question.answerIndex) setCorrect((c) => c + 1);
  }

  function next() {
    if (isLast) {
      setFinished(true);
      return;
    }
    setIndex((i) => i + 1);
    setPicked(null);
  }

  function restart() {
    setIndex(0);
    setPicked(null);
    setCorrect(0);
    setFinished(false);
  }

  if (finished) {
    const score = `${correct}/${questions.length}`;
    const verdict =
      correct === questions.length
        ? "You understood this one."
        : correct >= questions.length / 2
          ? "Mostly there. Re-read the files flagged in the answers you missed."
          : "Worth a second pass through the diff before you move on.";

    return (
      <div className="rounded-xl border border-edge bg-panel p-6">
        <p className="font-mono text-3xl text-accent">{score}</p>
        <p className="mt-2 text-sm text-muted">{verdict}</p>
        <button
          onClick={restart}
          className="mt-4 rounded-lg border border-edge-bright px-3 py-1.5 text-sm text-text transition hover:border-accent hover:text-accent"
        >
          Try again
        </button>
      </div>
    );
  }

  return (
    <div className="rounded-xl border border-edge bg-panel p-6">
      <div className="flex items-center justify-between text-xs text-faint">
        <span className="font-mono">
          {index + 1} / {questions.length}
        </span>
        <span className="font-mono">{correct} correct</span>
      </div>

      <p className="mt-3 text-base leading-relaxed text-text">{question.question}</p>

      <ul className="mt-4 space-y-2">
        {question.options.map((option, i) => {
          const isAnswer = i === question.answerIndex;
          const isPicked = picked === i;

          let tone = "border-edge hover:border-edge-bright";
          if (picked !== null) {
            if (isAnswer) tone = "border-good/60 bg-good/5";
            else if (isPicked) tone = "border-bad/60 bg-bad/5";
            else tone = "border-edge opacity-50";
          }

          return (
            <li key={i}>
              <button
                onClick={() => choose(i)}
                disabled={picked !== null}
                className={`w-full rounded-lg border px-4 py-3 text-left text-sm leading-relaxed transition ${tone} ${
                  picked === null ? "cursor-pointer" : "cursor-default"
                }`}
              >
                <span className="mr-2 font-mono text-xs text-faint">{"ABCD"[i]}</span>
                {option}
              </button>
            </li>
          );
        })}
      </ul>

      {picked !== null && (
        <div className="mt-4 space-y-3 rounded-lg border border-edge bg-panel-raised p-4">
          <p className={`text-xs font-medium ${picked === question.answerIndex ? "text-good" : "text-bad"}`}>
            {picked === question.answerIndex ? "Correct" : "Not quite"}
          </p>
          <p className="text-sm leading-relaxed text-muted">{question.explanation}</p>
          {question.file && (
            <p className="font-mono text-xs text-faint">
              go read <span className="text-accent">{question.file}</span>
            </p>
          )}
          <button
            onClick={next}
            className="rounded-lg border border-edge-bright px-3 py-1.5 text-sm text-text transition hover:border-accent hover:text-accent"
          >
            {isLast ? "See score" : "Next question"}
          </button>
        </div>
      )}
    </div>
  );
}
