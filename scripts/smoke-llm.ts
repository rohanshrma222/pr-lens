/**
 * Verifies the one assumption the whole app rests on: that we can drive the
 * local `claude` CLI as a plain text-in/JSON-out function, with a prompt far
 * larger than a Windows command line allows.
 *
 *   npx tsx scripts/smoke-llm.ts
 */
import { runModel, ModelError } from "../lib/llm";

async function check(name: string, fn: () => Promise<void>) {
  const started = Date.now();
  try {
    await fn();
    console.log(`PASS  ${name}  (${((Date.now() - started) / 1000).toFixed(1)}s)`);
    return true;
  } catch (err) {
    const detail = err instanceof ModelError && err.detail ? `\n      detail: ${err.detail}` : "";
    console.log(`FAIL  ${name}  (${((Date.now() - started) / 1000).toFixed(1)}s)`);
    console.log(`      ${err instanceof Error ? err.message : String(err)}${detail}`);
    return false;
  }
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

async function main() {
  const results: boolean[] = [];

  results.push(
  await check("round trip: short prompt", async () => {
    const out = await runModel("Reply with exactly: OK");
    assert(out.trim() === "OK", `expected "OK", got ${JSON.stringify(out.slice(0, 120))}`);
  }),
);

  results.push(
  await check("round trip: JSON out, parsed", async () => {
    const out = await runModel(
      'Return only this JSON object, no fences, no prose: {"status":"ready","count":3}',
    );
    const parsed = JSON.parse(out.replace(/^```(?:json)?\s*|\s*```$/g, "").trim());
    assert(parsed.status === "ready" && parsed.count === 3, `unexpected JSON: ${out.slice(0, 200)}`);
  }),
);

  results.push(
  await check("large prompt on stdin (~120 KB, past the argv limit)", async () => {
    // Shaped like a real budgeted diff so we exercise the same path.
    const filler = Array.from(
      { length: 2200 },
      (_, i) => `+  const value${i} = computeSomething(${i}); // padding line ${i}`,
    ).join("\n");
    const prompt = [
      "Below is a diff. Ignore its contents entirely.",
      "Reply with exactly the word FOUND, and nothing else.",
      "",
      "```diff",
      filler,
      "```",
    ].join("\n");

    const bytes = Buffer.byteLength(prompt, "utf8");
    assert(bytes > 100_000, `prompt should exceed 100 KB, was ${bytes}`);
    console.log(`      prompt size: ${(bytes / 1024).toFixed(0)} KB`);

    const out = await runModel(prompt);
    assert(out.trim().includes("FOUND"), `expected FOUND, got ${JSON.stringify(out.slice(0, 200))}`);
  }),
);

  const failed = results.filter((ok) => !ok).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed > 0 ? 1 : 0);
}

main();
