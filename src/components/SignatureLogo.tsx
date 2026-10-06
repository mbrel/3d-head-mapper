const NAME = "martina brel";

/**
 * Signature logotype with a letter-by-letter "streaming" hover animation:
 * each character rolls upward and is replaced by a duplicate, staggered
 * left to right like handwriting being redrawn.
 */
export function SignatureLogo({ muted = false }: { muted?: boolean }) {
  return (
    <a
      href="https://martinaperez.com/"
      aria-label="Martina Pérez — portfolio"
      className={`signature-logo group inline-block overflow-hidden align-middle text-lg leading-none ${
        muted ? "text-muted-foreground" : "text-foreground"
      }`}
      style={{ fontFamily: "'Redacted Script', cursive" }}
    >
      {NAME.split("").map((ch, i) => (
        <span
          key={i}
          className="relative inline-block h-[1.1em] overflow-hidden"
          aria-hidden
        >
          <span
            className="block transition-transform duration-300 ease-out group-hover:-translate-y-full"
            style={{ transitionDelay: `${i * 28}ms` }}
          >
            {ch === " " ? "\u00A0" : ch}
            <span className="block">{ch === " " ? "\u00A0" : ch}</span>
          </span>
        </span>
      ))}
    </a>
  );
}
