import { LEGAL_DOCS, type LegalDoc } from "../../../../../packages/shared/src/security";
import { cookies } from "./cookies";
import { privacy } from "./privacy";
import { responsiblePlay } from "./responsible-play";
import { terms } from "./terms";
import type { LegalDocument } from "./types";

export type { LegalDocument, LegalSection } from "./types";

export const DOCS: Record<LegalDoc, LegalDocument> = {
  terms,
  privacy,
  cookies,
  "responsible-play": responsiblePlay,
};

export const LEGAL_LINKS = LEGAL_DOCS.map((d) => ({ to: `/legal/${d}`, label: DOCS[d].title }));

export const isLegalDoc = (s: string | undefined): s is LegalDoc => !!s && (LEGAL_DOCS as readonly string[]).includes(s);
