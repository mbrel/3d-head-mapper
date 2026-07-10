import { useEffect, useState } from "react";

export type HeadModelChoice = "woman" | "man";

const STORAGE_KEY = "vagalume.headModel";

export function useHeadModelChoice() {
  const [choice, setChoice] = useState<HeadModelChoice | null>(null);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const stored = sessionStorage.getItem(STORAGE_KEY);
    if (stored === "woman" || stored === "man") setChoice(stored);
  }, []);

  const pick = (c: HeadModelChoice) => {
    setChoice(c);
    if (typeof window !== "undefined") {
      sessionStorage.setItem(STORAGE_KEY, c);
    }
  };

  const clear = () => {
    setChoice(null);
    if (typeof window !== "undefined") sessionStorage.removeItem(STORAGE_KEY);
  };

  return { choice, pick, clear };
}

type Props = { onPick: (c: HeadModelChoice) => void };

export function HeadModelPicker({ onPick }: Props) {
  return (
    <div className="absolute inset-0 z-10 flex items-center justify-center bg-background/70 backdrop-blur-sm">
      <div className="mx-6 max-w-sm rounded-2xl border bg-card p-6 text-center shadow-sm">
        <p className="text-xs uppercase tracking-[0.2em] text-muted-foreground">
          Vagalume
        </p>
        <h2 className="mt-2 text-lg font-medium">
          Which model would you like to use?
        </h2>
        <p className="mt-2 text-sm text-muted-foreground">
          Both models share the same nine selectable regions.
        </p>
        <div className="mt-5 grid grid-cols-2 gap-3">
          {(["woman", "man"] as const).map((c) => (
            <button
              key={c}
              type="button"
              onClick={() => onPick(c)}
              className="rounded-xl border px-4 py-3 text-sm capitalize transition-colors hover:bg-secondary"
              style={{
                boxShadow:
                  "inset 0 0 0 1px color-mix(in oklab, var(--head-line) 30%, transparent)",
              }}
            >
              {c}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}