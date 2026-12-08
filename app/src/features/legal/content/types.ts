// The shape of a legal page. Text lives in one file per page, next to this one, so a change to the
// words is a change to one small file. Bump LEGAL_VERSION (packages/shared/src/security.ts) when
// any of them changes in a way a player should see again.
// Inline links in a paragraph or bullet: [text](/in-app/path) or [text](https://outside.example).

export interface LegalSection {
  heading: string;
  body?: string[];
  bullets?: string[];
}

export interface LegalDocument {
  slug: "terms" | "privacy" | "cookies" | "responsible-play";
  title: string;
  /** One line under the title. */
  summary: string;
  sections: LegalSection[];
}
