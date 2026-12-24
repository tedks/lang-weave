// The reader's answer about Gemini: one local record, written only by an explicit choice on the welcome page.
// `disclosure` is the version of the explanation in welcome.html that the reader answered. Raise DISCLOSURE
// whenever that explanation changes what is sent, when, to whom, or what they may do with it. Every earlier
// "yes" then stops counting and the reader is asked again; an earlier "no" stands, so nobody who refused is
// asked twice. A Chrome site grant is not an answer. Neither is `consentShown`, the flag that builds before
// 0.17.0 set for a site choice made under a shorter explanation. Browser fixtures spell this record out.
export const CONSENT_KEY = 'geminiConsent';
export const DISCLOSURE = 1;
export const consentRecord = (agreed) => ({ disclosure: DISCLOSURE, agreed });

export function consentState(record) {
  if (record?.agreed === false) return 'declined';
  return record?.agreed === true && record.disclosure === DISCLOSURE ? 'agreed' : 'undecided';
}
