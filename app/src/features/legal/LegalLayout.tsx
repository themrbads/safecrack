import { Outlet } from "react-router";
import { Brand } from "../../components/Brand";
import { LinkButton } from "../../components/ui";

/**
 * The frame for /legal/*: a header with the logo and a way back to the game, and nothing that
 * needs the game server, so the legal pages open even when the round server is down.
 */
export function LegalLayout() {
  return (
    <div className="app">
      <header className="top">
        <div className="top-in">
          <Brand />
          <div className="top-end">
            <LinkButton to="/" variant="quiet" size="sm">
              Back to the game
            </LinkButton>
          </div>
        </div>
      </header>
      <main className="main">
        <Outlet />
      </main>
    </div>
  );
}
