import { tokenize } from "@safecrack/shared/discussions";
import { Link } from "react-router";

/** Post text: escaped plain text, with links and @mentions as the only parsed parts. */
export function Body({ text }: { text: string }) {
  return (
    <p className="dz-body">
      {tokenize(text).map((t, i) => {
        if (t.t === "text") return t.text;
        if (t.t === "mention") {
          return (
            // biome-ignore lint/suspicious/noArrayIndexKey: tokens are positional and never reorder
            <Link key={i} to={`/u/${t.handle}`}>
              @{t.handle}
            </Link>
          );
        }
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: tokens are positional and never reorder
          <a key={i} href={t.href} target="_blank" rel="noopener noreferrer nofollow ugc">
            {t.label}
          </a>
        );
      })}
    </p>
  );
}
