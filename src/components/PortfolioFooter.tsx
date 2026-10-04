import { LinkedinLogo } from "@phosphor-icons/react";

/** Footer matching the main portfolio site: logo left, LinkedIn icon right (same as Brel Tools). */
export function PortfolioFooter() {
  return (
    <footer className="px-8 md:px-16 lg:px-24 py-16">
      <div className="flex items-center justify-between">
        <a
          href="https://martinaperez.com/me"
          className="flex items-baseline gap-2 text-muted-foreground hover:opacity-70 transition-opacity"
        >
          <span className="text-sm">An experiment by</span>
          <span className="text-lg" style={{ fontFamily: "'Redacted Script', cursive" }}>
            martina brel
          </span>
        </a>
        <a
          href="https://www.linkedin.com/in/martinabrel/"
          target="_blank"
          rel="noopener noreferrer"
          className="text-foreground hover:text-foreground/50 transition-colors"
        >
          <LinkedinLogo size={20} />
        </a>
      </div>
    </footer>
  );
}
