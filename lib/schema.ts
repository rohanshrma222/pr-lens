import { z } from "zod";

/** Mermaid source the UI will try to render, falling back to the raw text. */
const mermaidSource = z.string().min(10);

export const prExplanationSchema = z.object({
  oneLiner: z.string().min(10).max(220),

  problem: z.object({
    summary: z.string().min(20),
    whyItMattered: z.string().min(20),
    evidence: z.array(z.string()).min(1).max(5),
  }),

  approach: z.object({
    summary: z.string().min(20),
    keyDecisions: z
      .array(
        z.object({
          decision: z.string().min(5),
          why: z.string().min(10),
          tradeoff: z.string().min(5),
        }),
      )
      .min(1)
      .max(5),
  }),

  changedFiles: z
    .array(
      z.object({
        path: z.string().min(1),
        role: z.string().min(3),
        whatChanged: z.string().min(10),
      }),
    )
    .min(1),

  diagrams: z.object({
    beforeAfter: mermaidSource,
    fileMap: mermaidSource,
  }),

  quiz: z
    .array(
      z.object({
        question: z.string().min(10),
        options: z.array(z.string().min(1)).length(4),
        answerIndex: z.number().int().min(0).max(3),
        explanation: z.string().min(20),
        file: z.string().optional(),
      }),
    )
    .min(3)
    .max(6),

  unknowns: z.array(z.string()),
});

export type PrExplanation = z.infer<typeof prExplanationSchema>;
