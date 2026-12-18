import { Link } from "react-router";

const LINK = /\[([^\]]+)\]\(([^)\s]+)\)/g;

/** Plain text with [label](url) links: in-app paths use the router, https links open in a new tab. */
export function Inline({ text }: { text: string }) {
  const out: React.ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(LINK)) {
    const [whole, label = "", url = ""] = m;
    if (m.index > last) out.push(text.slice(last, m.index));
    out.push(
      url.startsWith("/") ? (
        <Link key={m.index} to={url}>
          {label}
        </Link>
      ) : (
        <a key={m.index} href={url} target="_blank" rel="noopener noreferrer">
          {label}
        </a>
      ),
    );
    last = m.index + whole.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return <>{out}</>;
}
