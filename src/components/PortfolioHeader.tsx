/** Logo-only header linking back to the main portfolio site, so visitors can navigate away from this spike. */
export function PortfolioHeader() {
  return (
    <header className="px-8 md:px-16 lg:px-24 py-6">
      <a
        href="https://martinaperez.com/"
        className="text-lg text-foreground hover:opacity-70 transition-opacity"
        style={{ fontFamily: "'Redacted Script', cursive" }}
      >
        martina brel
      </a>
    </header>
  );
}
