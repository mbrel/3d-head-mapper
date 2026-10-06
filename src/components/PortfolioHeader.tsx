import { SignatureLogo } from "./SignatureLogo";

/** Logo-only header linking back to the main portfolio site, so visitors can navigate away from this spike. */
export function PortfolioHeader() {
  return (
    <header className="px-8 md:px-16 lg:px-24 py-6">
      <SignatureLogo />
    </header>
  );
}
