import { createFileRoute } from "@tanstack/react-router";
import { useState, useCallback } from "react";
import { Head3D } from "@/components/Head3D";
import { HeadModelPicker, useHeadModelChoice } from "@/components/HeadModelPicker";
import {
  HEAD_REGION_IDS,
  HEAD_REGION_LABELS,
  type HeadRegionId,
} from "@/lib/headRegions";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "3D Headache Map — Vagalume spike" },
      {
        name: "description",
        content:
          "Technical spike: rotatable 3D head for selecting headache regions, using the Vagalume region model.",
      },
      { property: "og:title", content: "3D Headache Map — Vagalume spike" },
      {
        property: "og:description",
        content: "Rotate a line-drawn 3D head and tap regions to select them.",
      },
    ],
  }),
  component: Index,
});

function Index() {
  const [selected, setSelected] = useState<HeadRegionId[]>([]);
  const { choice, pick, clear } = useHeadModelChoice();

  const toggle = useCallback((id: HeadRegionId) => {
    setSelected((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  }, []);

  return (
    <div className="min-h-screen bg-background text-foreground">
      <div className="mx-auto max-w-5xl px-6 py-10">
        <header className="mb-6">
          <p className="text-xs uppercase tracking-[0.2em] text-muted-foreground">
            Vagalume · spike
          </p>
          <h1 className="mt-2 text-2xl font-medium tracking-tight">
            3D headache map
          </h1>
          <p className="mt-2 max-w-xl text-sm text-muted-foreground">
            Drag to rotate. Tap a region on the front, sides or back of the head
            to select or deselect it. Region IDs match the existing 2D map.
          </p>
        </header>

        <div className="grid gap-6 md:grid-cols-[1fr_260px]">
          <div
            className="relative aspect-square w-full overflow-hidden rounded-2xl border"
            style={{
              background:
                "radial-gradient(60% 60% at 50% 45%, color-mix(in oklab, var(--head-selected) 6%, var(--background)) 0%, var(--background) 70%)",
            }}
          >
            {choice ? (
              <>
                <Head3D selected={selected} onToggle={toggle} model={choice} />
                <div className="pointer-events-none absolute bottom-3 left-1/2 -translate-x-1/2 text-[11px] uppercase tracking-[0.18em] text-muted-foreground">
                  drag to rotate
                </div>
              </>
            ) : (
              <HeadModelPicker onPick={pick} />
            )}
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
            {choice && (
              <button
                type="button"
                onClick={clear}
                className="mt-2 w-full text-[11px] uppercase tracking-[0.18em] text-muted-foreground hover:text-foreground"
              >
                Change model
              </button>
            )}
          </aside>
        </div>
      </div>
    </div>
  );
}
