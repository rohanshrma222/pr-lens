/** Fetch and budget a real PR. npx tsx scripts/smoke-github.ts [url] */
import { parsePrUrl, fetchPrBundle } from "../lib/github";

async function main() {
  const input = process.argv[2] ?? "https://github.com/Nano-Collective/nanocoder/pull/2651";
  const ref = parsePrUrl(input);
  console.log("ref:", ref);

  const bundle = await fetchPrBundle(ref);
  console.log("title:", bundle.title);
  console.log("author:", bundle.author, "| merged:", bundle.merged, "| head:", bundle.headSha.slice(0, 8));
  console.log("churn:", `+${bundle.additions}/-${bundle.deletions}`);
  console.log("linked issues:", bundle.linkedIssues.map((i) => `#${i.number} ${i.title}`));
  console.log("budget:", {
    ...bundle.budget,
    skippedAsNoise: bundle.budget.skippedAsNoise.slice(0, 5),
    skippedForSize: bundle.budget.skippedForSize.slice(0, 5),
  });
  console.log("files:");
  for (const f of bundle.files) {
    console.log(`  ${f.path}  (${f.status} +${f.additions}/-${f.deletions}${f.truncated ? ", truncated" : ""})`);
  }
}

main().catch((e) => {
  console.error("FAILED:", e.message);
  process.exit(1);
});
