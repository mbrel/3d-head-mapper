import posthog from "posthog-js";

/** Footer matching the main portfolio site: logo left, attribution right. */
export function PortfolioFooter() {
  return (
    <footer className="px-8 md:px-16 lg:px-24 py-16">
      <div className="flex items-center justify-between">
        <a
          href="https://martinaperez.com/"
          className="text-lg text-muted-foreground hover:opacity-70 transition-opacity"
          style={{ fontFamily: "'Redacted Script', cursive" }}
        >
          martina brel
        </a>
        <p className="text-sm text-muted-foreground">
          An experiment by{" "}
          <a
            href="https://martinaperez.com/me"
            onClick={() => posthog.capture("attribution_clicked")}
            className="font-semibold text-foreground/80 underline decoration-current/30 underline-offset-2 transition-colors hover:text-foreground"
          >
            Martina Pérez
          </a>
        </p>
      </div>
    </footer>
  );
}
