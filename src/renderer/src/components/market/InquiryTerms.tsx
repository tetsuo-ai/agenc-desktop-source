import type { JobTerms } from "../../../../vendor/agenc-wallet/types.js";

type Inquiry = {
  terms: string[];
  listing: string;
  buyer: string;
  provider: string;
  version: string;
  agreementHash: string;
  payingCreator?: string;
};

/** The buyer-selected listing terms bound to this hire, shown next to the job terms. */
export function InquiryTermsRows({ terms }: { terms: JobTerms }) {
  const agreement = (terms as JobTerms & { inquiry?: Inquiry }).inquiry;
  if (!agreement) return null;
  return (
    <dl className="market-job-terms" aria-label="Agreed listing terms">
      <div><dt>Agreed terms</dt><dd><ul>{agreement.terms.map((line, i) => <li key={i}>{line}</li>)}</ul></dd></div>
      <div><dt>Listing</dt><dd>{agreement.listing}</dd></div>
      <div><dt>Listing version</dt><dd>{agreement.version}</dd></div>
      <div><dt>Asked by</dt><dd>{agreement.buyer}</dd></div>
      {/* Always shown: who pays and reviews may differ from who asked. An older record without it says so. */}
      <div><dt>Pays and reviews</dt><dd>{agreement.payingCreator || "Not recorded for this hire"}</dd></div>
      <div><dt>Provider</dt><dd>{agreement.provider}</dd></div>
      <div><dt>Agreement</dt><dd>{agreement.agreementHash}</dd></div>
    </dl>
  );
}
