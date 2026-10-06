const NAME = "martina brel";

/**
 * Signature logotype with a letter-by-letter "streaming" hover animation:
 * each character rolls upward and is replaced by a duplicate, staggered
 * left to right like handwriting being redrawn. Each letter is a two-line
 * stack inside a one-line window; sliding the stack up by half (one line)
 * swaps in the copy. Also runs on keyboard focus; skipped for reduced motion.
 */
export function SignatureLogo({ muted = false }: { muted?: boolean }) {
  return (
    <a
      href="https://martinaperez.com/"
      aria-label="Martina Pérez, portfolio"
      className={`signature-logo group inline-block overflow-hidden align-middle text-lg leading-none ${
        muted ? "text-muted-foreground" : "text-foreground"
      }`}
      style={{ fontFamily: "'Redacted Script', cursive" }}
    >
      {NAME.split("").map((ch, i) => {
        const glyph = ch === " " ? " " : ch;
        return (
          <span key={i} className="relative inline-block h-[1.1em] overflow-hidden" aria-hidden>
            <span
              className="block transition-transform duration-300 ease-out group-hover:-translate-y-1/2 group-focus-visible:-translate-y-1/2 motion-reduce:transition-none motion-reduce:group-hover:translate-y-0 motion-reduce:group-focus-visible:translate-y-0"
              style={{ transitionDelay: `${i * 28}ms` }}
            >
              <span className="block h-[1.1em]">{glyph}</span>
              <span className="block h-[1.1em]">{glyph}</span>
            </span>
          </span>
        );
      })}
    </a>
  );
}
