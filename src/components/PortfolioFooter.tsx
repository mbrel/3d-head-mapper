/** Footer matching the main portfolio site, so visitors can navigate to other places from this spike. */
export function PortfolioFooter() {
  return (
    <footer className="px-8 md:px-16 lg:px-24 py-16">
      <div className="flex flex-col md:flex-row justify-between items-start gap-12">
        <a
          href="https://martinaperez.com/"
          className="text-lg text-muted-foreground hover:opacity-70 transition-opacity"
          style={{ fontFamily: "'Redacted Script', cursive" }}
        >
          martina brel
        </a>

        <div className="flex flex-col md:flex-row gap-12 md:gap-16">
          <div className="space-y-3">
            <p className="text-xs tracking-widest uppercase text-muted-foreground mb-4">
              Brel Tools
            </p>
            <a
              href="https://sailaway.martinaperez.com/"
              target="_blank"
              rel="noopener noreferrer"
              className="block text-sm text-muted-foreground hover:text-foreground transition-colors py-1"
            >
              Sail Away
            </a>
            <a
              href="https://tools.martinaperez.com/"
              target="_blank"
              rel="noopener noreferrer"
              className="block text-sm text-muted-foreground hover:text-foreground transition-colors py-1"
            >
              Color Generator
            </a>
            <a
              href="https://tools.martinaperez.com/n8n-cost-estimator"
              target="_blank"
              rel="noopener noreferrer"
              className="block text-sm text-muted-foreground hover:text-foreground transition-colors py-1"
            >
              n8n Cost Estimator
            </a>
            <a
              href="https://tools.martinaperez.com/px-to-tailwind"
              target="_blank"
              rel="noopener noreferrer"
              className="block text-sm text-muted-foreground hover:text-foreground transition-colors py-1"
            >
              PX → Tailwind
            </a>
          </div>

          <div className="space-y-3">
            <p className="text-xs tracking-widest uppercase text-muted-foreground mb-4">
              Contact
            </p>
            <a
              href="https://www.linkedin.com/in/martinabrel/"
              target="_blank"
              rel="noopener noreferrer"
              className="block text-sm text-muted-foreground hover:text-foreground transition-colors py-1"
            >
              LinkedIn
            </a>
            <a
              href="mailto:perezperezmartina@gmail.com"
              target="_blank"
              rel="noopener noreferrer"
              className="block text-sm text-muted-foreground hover:text-foreground transition-colors py-1"
            >
              Email
            </a>
          </div>
        </div>
      </div>
    </footer>
  );
}
