const TERMS_URL = "https://agenc.ag/terms";

/** "Terms", opened in the person's own browser. */
export function TermsLink() {
  return <a className="terms-link" href={TERMS_URL} onClick={event => {
    event.preventDefault();
    void window.agenc.openExternal(TERMS_URL);
  }}>Terms</a>;
}
