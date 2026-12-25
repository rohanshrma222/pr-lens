import { NextRequest } from "next/server";
import { parsePrUrl, fetchPrBundle, GitHubError } from "@/lib/github";
import { analyzePr, AnalysisError } from "@/lib/analyze";
import { readCache, writeCache } from "@/lib/cache";

// Next 16 with cacheComponents rejects `runtime` and `dynamic` route config.
// The Node runtime is the default, and a POST handler is never prerendered,
// so child_process and the filesystem are safe to use here.
export const maxDuration = 300;

type Event =
  | { stage: "fetching" }
  | { stage: "analyzing"; title: string; includedFiles: number; totalChangedFiles: number }
  | { stage: "repairing" }
  | { stage: "done"; cached: boolean; bundle: unknown; explanation: unknown }
  | { stage: "error"; message: string; detail?: string };

/**
 * Streams newline-delimited progress because a cold analysis takes 30-90s, and
 * a spinner that tells the user nothing for a minute feels broken.
 */
export async function POST(request: NextRequest) {
  let url: string;
  try {
    ({ url } = await request.json());
  } catch {
    return Response.json({ message: "Expected a JSON body with a `url` field." }, { status: 400 });
  }

  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    async start(controller) {
      const send = (event: Event) => {
        try {
          controller.enqueue(encoder.encode(JSON.stringify(event) + "\n"));
        } catch {
          // The client hung up; the abort signal below stops the work.
        }
      };

      try {
        const ref = parsePrUrl(url);
        send({ stage: "fetching" });

        const bundle = await fetchPrBundle(ref);
        send({
          stage: "analyzing",
          title: bundle.title,
          includedFiles: bundle.budget.includedFiles,
          totalChangedFiles: bundle.budget.totalChangedFiles,
        });

        const cached = await readCache(bundle);
        if (cached) {
          send({ stage: "done", cached: true, bundle: cached.bundle, explanation: cached.explanation });
          controller.close();
          return;
        }

        const explanation = await analyzePr(bundle, {
          signal: request.signal,
          onRepair: () => send({ stage: "repairing" }),
        });
        await writeCache(bundle, explanation);

        send({ stage: "done", cached: false, bundle, explanation });
      } catch (err) {
        if (err instanceof GitHubError || err instanceof AnalysisError) {
          send({
            stage: "error",
            message: err.message,
            detail: err instanceof AnalysisError ? err.detail : undefined,
          });
        } else {
          console.error("[pr-lens]", err);
          send({ stage: "error", message: (err as Error)?.message ?? "Something went wrong." });
        }
      } finally {
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}
