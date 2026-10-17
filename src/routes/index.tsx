import { createFileRoute } from "@tanstack/react-router";
import { useState, useCallback, useEffect, useRef } from "react";
import posthog from "posthog-js";
import { ArrowCounterClockwise } from "@phosphor-icons/react";
import { Head3D, type HeadViewMode, type PainVariant } from "@/components/Head3D";
import { PortfolioHeader } from "@/components/PortfolioHeader";
import { PortfolioFooter } from "@/components/PortfolioFooter";
import { DesignNote } from "@/components/DesignNote";
import { HEAD_REGION_IDS, HEAD_REGION_LABELS, type HeadRegionId } from "@/lib/headRegions";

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
  {
    id: "breathing",
    label: "Breathing",
    hint: "Grows slightly and returns, opacity fading in sync — a calm inhale/exhale",
  },
  {
    id: "current",
    label: "Fog",
    hint: "Billowy fog drifts slowly in one direction and fades softly at the edges; boundary stays still",
  },
  {
    id: "drift",
    label: "Swell",
    hint: "Boundary swells and recedes unevenly against resistance, while density redistributes internally like a viscous gel",
  },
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
        content:
          "Technical spike: rotatable 3D head for selecting headache regions, using the Vagalume region model.",
      },
    ],
  }),
  component: Index,
});

/**
 * Idle walkthrough: until the visitor does anything, the head turns slowly
 * and walks through what the tool can do: mark pain, the four ways of
 * showing active pain, then the view over time; then again with other
 * regions. The first gesture on the head or the controls stops it and
 * leaves whatever is on screen.
 */
type TourStep = {
  mode: HeadViewMode;
  variant?: PainVariant;
  select: HeadRegionId[];
  label: string;
};
const TOUR_ROUNDS: HeadRegionId[][] = [
  ["left_temple", "right_temple", "forehead"],
  ["back_head_lower", "left_cervical", "right_cervical"],
  ["crown", "left_eye", "right_eye"],
];
const tourSteps = (regions: HeadRegionId[]): TourStep[] => [
  { mode: "selection", select: regions.slice(0, 1), label: "Mark pain" },
  { mode: "selection", select: regions.slice(0, 2), label: "Mark pain" },
  { mode: "selection", select: regions, label: "Mark pain" },
  { mode: "active", variant: "diffusion", select: regions, label: "Active pain · Diffusion" },
  { mode: "active", variant: "breathing", select: regions, label: "Active pain · Breathing" },
  { mode: "active", variant: "current", select: regions, label: "Active pain · Fog" },
  { mode: "active", variant: "drift", select: regions, label: "Active pain · Swell" },
  { mode: "aggregation", select: regions, label: "Over time" },
];
const TOUR: TourStep[] = TOUR_ROUNDS.flatMap(tourSteps);
const TOUR_STEP_MS = 3500;

function Index() {
  const [selected, setSelected] = useState<HeadRegionId[]>([]);
  const [mode, setMode] = useState<HeadViewMode>("selection");
  const [painVariant, setPainVariant] = useState<PainVariant>("diffusion");

  const reducedMotion =
    typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  // Read after mount: computing it during render made the server ("Drag")
  // and a phone ("Touch") disagree, a hydration error on touch devices.
  const [isTouch, setIsTouch] = useState(false);
  useEffect(() => {
    setIsTouch(window.matchMedia("(hover: none)").matches);
  }, []);
  const [touring, setTouring] = useState(!reducedMotion);
  const [tourIndex, setTourIndex] = useState(-1);
  const [canvasTouched, setCanvasTouched] = useState(false);
  const tourStart = useRef(typeof performance !== "undefined" ? performance.now() : 0);

  useEffect(() => {
    if (!touring) return;
    const apply = (i: number) => {
      const step = TOUR[i % TOUR.length]!;
      setMode(step.mode);
      if (step.variant) setPainVariant(step.variant);
      setSelected(step.select);
      setTourIndex(i % TOUR.length);
    };
    let i = tourIndex < 0 ? 0 : tourIndex + 1;
    const first = window.setTimeout(() => apply(i), tourIndex < 0 ? 1200 : 0);
    const id = window.setInterval(() => apply(++i), TOUR_STEP_MS);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(id);
    };
    // runs once per tour; tourIndex is only read to resume
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [touring]);

  const stopTour = (trigger: "canvas" | "controls") => {
    if (!touring) return;
    setTouring(false);
    posthog.capture("head_map_tour_stopped", {
      step: tourIndex >= 0 ? TOUR[tourIndex]!.label : "start",
      trigger,
      seconds: Math.round((performance.now() - tourStart.current) / 1000),
    });
  };

  const onCanvasGesture = () => {
    const wasTouring = touring;
    stopTour("canvas");
    if (canvasTouched) return;
    setCanvasTouched(true);
    posthog.capture("head_map_canvas_interacted", {
      step: tourIndex >= 0 ? TOUR[tourIndex]!.label : "start",
      during_tour: wasTouring,
      seconds: Math.round((performance.now() - tourStart.current) / 1000),
    });
  };

  const toggle = useCallback((id: HeadRegionId) => {
    setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }, []);

  // Pain Representation Lab tabs: inside the canvas (top-left) on desktop,
  // above it on phones, where the narrow canvas would hide the forehead.
  const labTabs = (
    <>
      {/* Pain Representation Lab tabs — same underlying head + selection,
          four independent renderings of it (see HeadViewMode in
          Head3D.tsx). Switching tabs never clears `selected`. */}
      <div
        className="flex flex-wrap items-center gap-2"
        onPointerDownCapture={() => stopTour("controls")}
        onKeyDownCapture={() => stopTour("controls")}
        // Tabs sit on the canvas but are controls, not a gesture on the head.
        onPointerDown={(e) => e.stopPropagation()}
        onPointerMove={(e) => e.stopPropagation()}
      >
        <div className="inline-flex gap-1 rounded-full border bg-background/80 p-1 backdrop-blur">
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
            <div className="flex flex-wrap items-center gap-1 rounded-full border bg-background/80 p-1 backdrop-blur">
              {PAIN_VARIANTS.map((v) => (
                <button
                  key={v.id}
                  type="button"
                  onClick={() => setPainVariant(v.id)}
                  title={v.hint}
                  className={
                    "rounded-full px-3 py-1.5 text-xs font-medium transition-colors " +
                    (painVariant === v.id
                      ? "bg-secondary text-foreground"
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
    </>
  );

  return (
    <div className="min-h-screen text-foreground" style={{ background: "var(--page-gradient)" }}>
      <PortfolioHeader />
      {/* Compact header (2026-10-17): the canvas starts ~180px down instead
          of ~320px on a 820px-tall laptop screen, so the whole head is in
          view on arrival. */}
      <div className="mx-auto max-w-5xl px-6 pt-2 pb-10">
        <header className="mb-5">
          <p className="font-['JetBrains_Mono',ui-monospace,monospace] text-[11px] uppercase tracking-[0.12em] text-muted-foreground">
            Design exploration
          </p>
          <h1 className="mt-1 font-display text-2xl font-medium leading-snug">3D headache map</h1>
          <p className="mt-1.5 max-w-4xl text-[15px] leading-[1.6] text-muted-foreground">
            Mark where it hurts, then see four ways of showing how it feels.
          </p>
        </header>

        <div className="mb-4 md:hidden">{labTabs}</div>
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
            onPointerDown={onCanvasGesture}
            onPointerMove={onCanvasGesture}
            className="relative aspect-square w-full overflow-hidden md:aspect-auto md:h-[clamp(440px,calc(100svh-200px),740px)]"
            style={{
              background:
                "radial-gradient(ellipse 75% 70% at 50% 38%, var(--canvas-surface) 0%, var(--canvas-surface-edge) 100%)",
              borderRadius: "1.5rem",
            }}
          >
            <div className="absolute left-3 top-3 right-3 z-10 hidden md:block">{labTabs}</div>
            <Head3D
              selected={selected}
              onToggle={toggle}
              mode={mode}
              painVariant={painVariant}
              autoRotate={touring}
            />
            {!canvasTouched && (
              <div
                className={`pointer-events-none absolute bottom-4 left-4 z-10 flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-[11px] backdrop-blur transition-colors duration-500 ${touring ? "" : "bg-background/80 text-muted-foreground"}`}
                style={
                  touring
                    ? {
                        background:
                          "color-mix(in oklab, var(--head-selected) 10%, var(--background))",
                        borderColor: "color-mix(in oklab, var(--head-selected) 35%, transparent)",
                      }
                    : undefined
                }
                aria-live="polite"
              >
                {/* Demo state (2026-10-17): says a walkthrough is playing, in the
                    app's own "active" blue, with a live dot; back to the neutral
                    hint once the visitor takes over. */}
                {touring ? (
                  <>
                    <span
                      aria-hidden="true"
                      className="demo-dot"
                      style={{ background: "var(--head-selected)" }}
                    />
                    <span className="font-medium" style={{ color: "var(--head-selected)" }}>
                      Demo
                    </span>
                    {(tourIndex >= 0 ? TOUR[tourIndex]!.label : null) && (
                      <span className="text-foreground">
                        · {tourIndex >= 0 ? TOUR[tourIndex]!.label : null}
                      </span>
                    )}
                    <span className="text-muted-foreground">
                      · {isTouch ? "touch" : "drag"} to take over
                    </span>
                  </>
                ) : isTouch ? (
                  "Drag to rotate, tap to mark where it hurts"
                ) : (
                  "Drag to rotate, click to mark where it hurts"
                )}
              </div>
            )}
          </div>

          <aside
            className="regions-scroll rounded-2xl border p-4 md:max-h-[clamp(440px,calc(100svh-200px),740px)] md:overflow-y-scroll"
            onPointerDownCapture={() => stopTour("controls")}
            onKeyDownCapture={() => stopTour("controls")}
          >
            {/* Same reset control as Wire Lab's Controls panel (replaced a
                "Clear" button at the bottom of the list). */}
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-medium">Selected regions</h2>
              <button
                type="button"
                onClick={() => setSelected([])}
                disabled={selected.length === 0}
                aria-label="Clear selected regions"
                title="Clear selected regions"
                className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
              >
                <ArrowCounterClockwise size={16} />
              </button>
            </div>
            {/* Anatomical order stays fixed (Martina: re-sorting moved rows
                under the cursor), so a short count tells you about marked
                regions scrolled out of view. No "of 17": the total adds nothing. */}
            <p className="mt-1 text-xs text-muted-foreground">
              {selected.length === 0 ? "None yet. Tap the head." : `${selected.length} selected`}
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
          </aside>
        </div>

        {/* After trying it: the why, as a design note, with the full story one click away */}
        <DesignNote accent="var(--head-selected)">
          <p>
            I chose a head instead of a form because people describe pain by where it is, not by
            anatomical labels. Testing it changed the plan: once people could rotate the head, they
            wanted to mark their ears and nose too, so the map grew to 17 regions.
          </p>
          <a
            href="https://martinaperez.com/notes/representing-pain"
            onClick={() =>
              posthog.capture("cta_clicked", {
                cta: "read_note",
                location: "head_map_after_canvas",
              })
            }
            className="inline-block rounded-full border border-foreground px-6 py-3 text-sm tracking-wide text-foreground transition-opacity hover:opacity-70"
          >
            Read the note →
          </a>
        </DesignNote>
      </div>
      <PortfolioFooter />
    </div>
  );
}
