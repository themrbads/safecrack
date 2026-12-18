import { Link } from "react-router";
import { LEGAL_LINKS } from "./content";
import "./legal.css";

/** Links to the four legal pages. Sits under every screen and at the end of each legal page. */
export function LegalFooter() {
  return (
    <nav className="lg-foot" aria-label="Legal">
      {LEGAL_LINKS.map((l) => (
        <Link key={l.to} to={l.to}>
          {l.label}
        </Link>
      ))}
    </nav>
  );
}
