import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { PrExplanation } from "./schema";
import type { PrBundle } from "./github";

/** Keyed by head SHA, so a new push to the PR invalidates it automatically. */
const CACHE_DIR = path.join(process.cwd(), ".cache");

export interface CachedResult {
  bundle: PrBundle;
  explanation: PrExplanation;
  cachedAt: string;
}

function keyFor(bundle: PrBundle): string {
  const { owner, repo, number } = bundle.ref;
  return `${owner}__${repo}__${number}__${bundle.headSha.slice(0, 10)}.json`.replace(/[^\w.-]/g, "_");
}

export async function readCache(bundle: PrBundle): Promise<CachedResult | null> {
  try {
    const raw = await readFile(path.join(CACHE_DIR, keyFor(bundle)), "utf8");
    return JSON.parse(raw) as CachedResult;
  } catch {
    return null;
  }
}

export async function writeCache(bundle: PrBundle, explanation: PrExplanation): Promise<void> {
  try {
    await mkdir(CACHE_DIR, { recursive: true });
    const payload: CachedResult = { bundle, explanation, cachedAt: new Date().toISOString() };
    await writeFile(path.join(CACHE_DIR, keyFor(bundle)), JSON.stringify(payload, null, 2), "utf8");
  } catch (err) {
    // A cache miss is not worth failing a request over.
    console.warn("[pr-lens] could not write cache:", (err as Error).message);
  }
}
