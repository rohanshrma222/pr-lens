"use client";

import { useEffect, useRef, useState } from "react";

let initialized = false;

async function getMermaid() {
  const mermaid = (await import("mermaid")).default;
  if (!initialized) {
    mermaid.initialize({
      startOnLoad: false,
      // The diagram source comes from a model reading someone else's repo, so
      // it is untrusted input: strict blocks script and foreignObject.
      securityLevel: "strict",
      theme: "base",
      themeVariables: {
        background: "#131519",
        primaryColor: "#181b20",
        primaryTextColor: "#e9ecef",
        primaryBorderColor: "#333a44",
        lineColor: "#7cc4f8",
        secondaryColor: "#1d2127",
        tertiaryColor: "#131519",
        fontFamily: "ui-sans-serif, system-ui, sans-serif",
        fontSize: "14px",
        clusterBkg: "#0f1115",
        clusterBorder: "#252a31",
        edgeLabelBackground: "#131519",
      },
      // useMaxWidth would shrink a wide diagram until the labels are
      // unreadable; draw at natural size and let the panel scroll instead.
      flowchart: { curve: "basis", padding: 16, useMaxWidth: false },
    });
    initialized = true;
  }
  return mermaid;
}

let seq = 0;

/**
 * Renders model-written Mermaid, and degrades to the source text when the
 * syntax is wrong. A malformed diagram must never take the page down.
 */
export default function Mermaid({ source, label }: { source: string; label: string }) {
  const hostRef = useRef<HTMLDivElement>(null);
  // Keyed by source, so a new diagram clears the old failure on render rather
  // than needing a setState inside the effect body.
  const [failure, setFailure] = useState<{ source: string; message: string } | null>(null);
  const failed = failure?.source === source ? failure.message : null;

  useEffect(() => {
    let cancelled = false;

    (async () => {
      try {
        const mermaid = await getMermaid();
        // parse() throws on bad syntax without touching the DOM.
        await mermaid.parse(source);
        const { svg } = await mermaid.render(`mermaid-${label.replace(/\W/g, "")}-${seq++}`, source);
        if (!cancelled && hostRef.current) hostRef.current.innerHTML = svg;
      } catch (err) {
        if (!cancelled) {
          setFailure({ source, message: err instanceof Error ? err.message : String(err) });
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [source, label]);

  if (failed) {
    return (
      <div className="space-y-2">
        <p className="text-xs text-warn">
          This diagram could not be drawn ({failed.split("\n")[0].slice(0, 120)}). The source is below.
        </p>
        <pre className="overflow-x-auto rounded-lg border border-edge bg-ink p-4 font-mono text-xs text-muted">
          {source}
        </pre>
      </div>
    );
  }

  return <div ref={hostRef} className="mermaid-host" aria-label={label} />;
}
