import { Link } from "react-router";
import { GUIDELINES_VERSION } from "../../../../packages/shared/src/safety";
import { GUIDELINES } from "./guidelines";
import "./safety.css";

export function GuidelinesPage() {
  return (
    <section className="page" aria-labelledby="gl-page-h">
      <header className="page-head">
        <h2 id="gl-page-h">Community guidelines</h2>
        <p>Version {GUIDELINES_VERSION}. Short on purpose.</p>
      </header>
      <ol className="rules-list">
        {GUIDELINES.map((g) => (
          <li key={g.title}>
            <b>{g.title}.</b> {g.body}
          </li>
        ))}
      </ol>
      <p>
        <Link to="/settings/safety">Your safety settings</Link>
      </p>
    </section>
  );
}
