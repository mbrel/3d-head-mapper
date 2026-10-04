import { createFileRoute } from "@tanstack/react-router";
import { useState, useCallback } from "react";
import { Head3D, type HeadViewMode, type PainVariant } from "@/components/Head3D";
import { PortfolioHeader } from "@/components/PortfolioHeader";
import { PortfolioFooter } from "@/components/PortfolioFooter";
import {
  HEAD_REGION_IDS,
  HEAD_REGION_LABELS,
  type HeadRegionId,
} from "@/lib/headRegions";

// Pain Representation Lab: four independent visual states over the same
// underlying head + selection data (see HeadViewMode's docblock in
// Head3D.tsx for what each one renders and why).
const TABS: { id: HeadViewMode; label: string }[] = [
  { id: "empty", label: "No pain" },
  { id: "selection", label: "Mark pain" },
  { id: "active", label: "Active pain" },
  { id: "aggregation", label: "Over time" },
];

// Active tab only — three explorations of the "pain beneath porcelain"
// visual language, switchable live for comparison (see PainVariant's
// docblock in Head3D.tsx for what each one actually does).
// Labels/hints describe the actual animation, not the original metaphor —
// several of these drifted from their first name as the effects underneath
// them changed. `id` stays stable (used throughout Head3D.tsx); only the
// display text changed here.
const PAIN_VARIANTS: { id: PainVariant; label: string; hint: string }[] = [
  { id: "diffusion", label: "Diffusion", hint: "Static — soft embedded color, no motion" },
  { id: "breathing", label: "Breathing", hint: "Grows slightly and returns, opacity fading in sync — a calm inhale/exhale" },
  { id: "current", label: "Fog", hint: "Billowy fog drifts slowly in one direction and fades softly at the edges; boundary stays still" },
  { id: "drift", label: "Swell", hint: "Boundary swells and recedes unevenly against resistance, while density redistributes internally like a viscous gel" },
];

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "3D Headache Map — Vagalume spike · Martina Pérez" },
      {
        name: "description",
        content:
          "Technical spike: rotatable 3D head for selecting headache regions, using the Vagalume region model.",
      },
      { property: "og:title", content: "3D Headache Map — Vagalume spike · Martina Pérez" },
      {
        property: "og:description",
        content: "Technical spike: rotatable 3D head for selecting headache regions, using the Vagalume region model.",
      },
    ],
  }),
  component: Index,
});

function Index() {
  const [selected, setSelected] = useState<HeadRegionId[]>([]);
  const [mode, setMode] = useState<HeadViewMode>("selection");
  const [painVariant, setPainVariant] = useState<PainVariant>("diffusion");

  const toggle = useCallback((id: HeadRegionId) => {
    setSelected((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  }, []);

  return (
    <div className="min-h-screen text-foreground" style={{ background: "var(--page-gradient)" }}>
      <PortfolioHeader />
      <div className="mx-auto max-w-5xl px-6 py-10">
        <header className="mb-6">
          <p className="text-xs uppercase tracking-widest text-muted-foreground">
            A design exploration for Vagalume
          </p>
          <h1 className="mt-2 font-display text-3xl font-normal leading-tight tracking-tight">
            3D headache map
          </h1>
          <p className="mt-3 max-w-xl text-sm font-light leading-relaxed text-muted-foreground">
            How could someone mark exactly where a headache hurts? This tests
            selecting pain locations directly on a 3D head, for Vagalume's
            headache tracker.{" "}
            {mode === "selection"
              ? "Drag to rotate. Tap a region on the front, sides or back of the head to select or deselect."
              : "Drag to rotate."}
          </p>
          <a
            href="https://martinaperez.com/notes/representing-pain"
            className="mt-2 inline-block text-xs text-muted-foreground underline decoration-muted-foreground/40 underline-offset-2 hover:text-foreground transition-colors"
          >
            Read how this was built →
          </a>
        </header>

        {/* Pain Representation Lab tabs — same underlying head + selection,
            four independent renderings of it (see HeadViewMode in
            Head3D.tsx). Switching tabs never clears `selected`. */}
        <div className="mb-6 flex flex-wrap items-center gap-3">
          <div className="inline-flex gap-1 rounded-full border p-1">
            {TABS.map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setMode(tab.id)}
                className={
                  "rounded-full px-3 py-1.5 text-xs font-medium transition-colors " +
                  (mode === tab.id
                    ? "bg-secondary text-foreground"
                    : "text-muted-foreground hover:text-foreground")
                }
              >
                {tab.label}
              </button>
            ))}
          </div>

          {mode === "active" && (
            <>
              <div className="h-6 w-px bg-border" />
              <div className="flex flex-wrap items-center gap-2">
                {PAIN_VARIANTS.map((v) => (
                  <button
                    key={v.id}
                    type="button"
                    onClick={() => setPainVariant(v.id)}
                    title={v.hint}
                    className={
                      "rounded-full border px-3 py-1.5 text-xs font-medium transition-colors " +
                      (painVariant === v.id
                        ? "border-transparent bg-secondary text-foreground"
                        : "text-muted-foreground hover:text-foreground")
                    }
                  >
                    {v.label}
                  </button>
                ))}
              </div>
            </>
          )}
        </div>

        <div className="grid gap-6 md:grid-cols-[1fr_260px]">
          <div
            // Border removed and radius matched to Vagalume's actual card
            // radius (headache-tracker/src/index.css --radius-card: 1.5rem)
            // instead of Spike's own --radius-2xl (18px) — separation from
            // the page now comes from the canvas-surface/page-gradient tone
            // gap alone, the way Vagalume's cards work, not from an outline.
            // Radial "atmosphere" replacing the flat fill: brightest right
            // behind where the head sits (~38% down, matching the crop),
            // fading to a hair cooler tone at the edges. The stops are only
            // ~2% apart in lightness and the ellipse covers nearly the whole
            // canvas, so there's no visible ring or vignette — just enough
            // that the sculpture reads as gently lit within a space, not
            // pasted on a flat card.
            className="relative aspect-square w-full overflow-hidden"
            style={{
              background:
                "radial-gradient(ellipse 75% 70% at 50% 38%, var(--canvas-surface) 0%, var(--canvas-surface-edge) 100%)",
              borderRadius: "1.5rem",
            }}
          >
            <Head3D selected={selected} onToggle={toggle} mode={mode} painVariant={painVariant} />
            <div className="pointer-events-none absolute bottom-3 left-1/2 -translate-x-1/2 text-[11px] uppercase tracking-[0.18em] text-muted-foreground">
              drag to rotate
            </div>
          </div>

          <aside className="rounded-2xl border p-4">
            <h2 className="text-sm font-medium">Selected regions</h2>
            <p className="mt-1 text-xs text-muted-foreground">
              {selected.length === 0
                ? "None yet — tap the head."
                : `${selected.length} of ${HEAD_REGION_IDS.length}`}
            </p>
            <ul className="mt-3 space-y-1.5">
              {HEAD_REGION_IDS.map((id) => {
                const on = selected.includes(id);
                return (
                  <li key={id}>
                    <button
                      type="button"
                      onClick={() => toggle(id)}
                      className="flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-sm transition-colors hover:bg-secondary"
                    >
                      <span className={on ? "text-foreground" : "text-muted-foreground"}>
                        {HEAD_REGION_LABELS[id]}
                      </span>
                      <span
                        aria-hidden
                        className="h-2 w-2 rounded-full transition-all"
                        style={{
                          background: on ? "var(--head-selected)" : "transparent",
                          boxShadow: on
                            ? "0 0 10px 2px color-mix(in oklab, var(--head-selected-glow) 60%, transparent)"
                            : "inset 0 0 0 1px var(--head-line)",
                        }}
                      />
                    </button>
                  </li>
                );
              })}
            </ul>
            {selected.length > 0 && (
              <button
                type="button"
                onClick={() => setSelected([])}
                className="mt-4 w-full rounded-md border px-3 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-secondary"
              >
                Clear
              </button>
            )}
          </aside>
        </div>
      </div>
      <PortfolioFooter />
    </div>
  );
}
