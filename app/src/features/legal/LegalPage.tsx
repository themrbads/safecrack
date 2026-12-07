import { Navigate, useParams } from "react-router";
import { LEGAL_VERSION } from "../../../../packages/shared/src/security";
import { Notice, Page, PageHeader, Prose, Section } from "../../components/ui";
import { DOCS, isLegalDoc } from "./content";
import { Inline } from "./Inline";
import { LegalFooter } from "./LegalFooter";

/** /legal/:doc: Terms, Privacy Policy, Cookie note and Responsible play. Static and always on. */
export function LegalPage() {
  const { doc } = useParams();
  if (!isLegalDoc(doc)) return <Navigate to="/legal/terms" replace />;
  const d = DOCS[doc];
  return (
    <Page width="narrow">
      <PageHeader title={d.title} description={d.summary} />
      <Notice tone="signal" title="Draft, not legal advice.">
        A person must read this before launch. Version {LEGAL_VERSION}.
      </Notice>
      {d.sections.map((s) => (
        <Section key={s.heading} title={s.heading}>
          <Prose>
            {s.body?.map((p) => (
              <p key={p}>
                <Inline text={p} />
              </p>
            ))}
            {s.bullets && (
              <ul>
                {s.bullets.map((b) => (
                  <li key={b}>
                    <Inline text={b} />
                  </li>
                ))}
              </ul>
            )}
          </Prose>
        </Section>
      ))}
      <LegalFooter />
    </Page>
  );
}
