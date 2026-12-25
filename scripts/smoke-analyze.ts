/** End-to-end: fetch a PR, explain it, print it. npx tsx scripts/smoke-analyze.ts [url] */
import { parsePrUrl, fetchPrBundle } from "../lib/github";
import { analyzePr } from "../lib/analyze";
import { readCache, writeCache } from "../lib/cache";

/** Catches the label characters that break Mermaid before a browser does. */
function lintMermaid(name: string, src: string): string[] {
  const problems: string[] = [];
  if (!/^\s*(flowchart|graph)\s+(TD|LR|TB|RL|BT)/m.test(src)) {
    problems.push(`${name}: does not start with a flowchart/graph declaration`);
  }
  for (const label of src.matchAll(/"([^"]*)"/g)) {
    const bad = label[1].match(/[()[\]{}<>;|`]/g);
    if (bad) problems.push(`${name}: label ${JSON.stringify(label[1])} contains ${[...new Set(bad)].join(" ")}`);
  }
  return problems;
}

async function main() {
  const input = process.argv[2] ?? "https://github.com/Nano-Collective/nanocoder/pull/2651";
  const bundle = await fetchPrBundle(parsePrUrl(input));
  console.log(`PR: ${bundle.title}\n`);

  const cached = await readCache(bundle);
  const started = Date.now();
  const explanation = cached?.explanation ?? (await analyzePr(bundle, { onRepair: () => console.log("[repairing]") }));
  if (!cached) await writeCache(bundle, explanation);
  console.log(`${cached ? "from cache" : `fresh in ${((Date.now() - started) / 1000).toFixed(1)}s`}\n`);

  console.log("ONE-LINER:", explanation.oneLiner);
  console.log("\nPROBLEM:", explanation.problem.summary);
  console.log("WHY IT MATTERED:", explanation.problem.whyItMattered);
  console.log("EVIDENCE:", explanation.problem.evidence);
  console.log("\nAPPROACH:", explanation.approach.summary);
  for (const d of explanation.approach.keyDecisions) {
    console.log(`  - ${d.decision}\n      why: ${d.why}\n      tradeoff: ${d.tradeoff}`);
  }
  console.log("\nBEFORE/AFTER:\n" + explanation.diagrams.beforeAfter);
  console.log("\nFILE MAP:\n" + explanation.diagrams.fileMap);
  console.log("\nQUIZ:");
  explanation.quiz.forEach((q, i) => {
    console.log(`  Q${i + 1}. ${q.question}`);
    q.options.forEach((o, j) => console.log(`      ${j === q.answerIndex ? "*" : " "} ${o}`));
    console.log(`      -> ${q.explanation} [${q.file ?? "-"}]`);
  });
  console.log("\nUNKNOWNS:", explanation.unknowns);

  const problems = [
    ...lintMermaid("beforeAfter", explanation.diagrams.beforeAfter),
    ...lintMermaid("fileMap", explanation.diagrams.fileMap),
  ];
  console.log("\nMERMAID LINT:", problems.length ? problems : "clean");
}

main().catch((e) => {
  console.error("FAILED:", e.message, e.detail ? `\n${e.detail}` : "");
  process.exit(1);
});
