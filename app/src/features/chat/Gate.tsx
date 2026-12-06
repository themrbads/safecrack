// What a chat screen shows when its flag is off, when the server has no chat, or when the
// player isn't signed in. Each state says what's wrong and what to do next.
import type { ReactNode } from "react";
import { Link } from "react-router";
import { type Flag, useFlag } from "../../lib/flags";
import { chatOrigin, useSession } from "./api";

export function Soon({ title, what }: { title: string; what: string }) {
  return (
    <section className="page" aria-labelledby="chat-soon">
      <header className="page-head">
        <h2 id="chat-soon">{title}</h2>
        <p className="empty">{what} is coming soon.</p>
      </header>
      <p>
        <Link to="/">Back to the open vault</Link>
      </p>
    </section>
  );
}

/** Flag off → "coming soon". No chat server → say so. `needSession` asks for sign-in. */
export function ChatGate({
  flag,
  title,
  what,
  needSession,
  children,
}: {
  flag: Flag;
  title: string;
  what: string;
  needSession?: boolean;
  children: (me: string | null) => ReactNode;
}) {
  const on = useFlag(flag);
  const session = useSession();
  if (!on) return <Soon title={title} what={what} />;
  if (chatOrigin === null)
    return (
      <section className="page">
        <header className="page-head">
          <h2>{title}</h2>
          <p className="empty">Chat runs on the Safecrack server. This copy of the app doesn't use it.</p>
        </header>
      </section>
    );
  if (session.isPending)
    return (
      <p className="empty" role="status">
        Loading…
      </p>
    );
  const me = session.data ?? null;
  if (needSession && !me)
    return (
      <section className="page">
        <header className="page-head">
          <h2>{title}</h2>
          <p>
            Sign in to see your {what.toLowerCase()}. <Link to="/you">Open You</Link> and use Sign in.
          </p>
        </header>
      </section>
    );
  return <>{children(me)}</>;
}
