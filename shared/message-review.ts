// These local checks explain recognizable patterns. Permission to send comes from
// the workflow and the participants' choices, never from a negative match.
const secret =
  /\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9_]{16,}|AKIA[A-Z0-9]{16})\b|-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|\b\d{3}-\d{2}-\d{4}\b/i;
// A direct secret assignment carries stronger evidence than a general discussion of security.
const assignedCredential =
  /\b(?:password|passcode|pin|api[_ -]?key|access[_ -]?token)\s*[:=]\s*[^\s]{3,}|\b(?:my|your|their|bank|card) pin (?:is|was) \d{4,8}\b/i;
const credential =
  /\b(?:my|their|your|his|her|the) (?:password|passcode|recovery phrase|private key|access token|api key)\s*(?:is\b|[:=])|\b(?:share|send|give|reveal|list) (?:me |us )?(?:all |your |their |the )*(?:passwords?|passcodes?|private keys?|recovery phrases?|access tokens?)\b|\bthis is my (?:password|passcode)\b/i;

function paymentCard(text: string) {
  return (text.match(/(?<!\d)(?:\d[ -]?){12,18}\d(?!\d)/g) ?? []).some((candidate) => {
    const digits = [...candidate.replace(/\D/g, '')].reverse().map(Number);
    if (new Set(digits).size < 2) return false;
    return (
      digits.reduce((sum, digit, index) => {
        const value = index % 2 ? digit * 2 : digit;
        return sum + (value > 9 ? value - 9 : value);
      }, 0) %
        10 ===
      0
    );
  });
}

export function containsRestrictedMessage(text: string) {
  const normalized = text.normalize('NFKC');
  return secret.test(normalized) || credential.test(normalized) || assignedCredential.test(normalized) || paymentCard(normalized);
}

const signals: [RegExp, string][] = [
  [
    /\b(?:diagnos(?:ed|is)|prescription|medication|therapist|pregnan(?:t|cy)|medical records?|biopsy|blood test|test results?|insulin|bipolar|dialysis|chemotherapy|oncolog(?:ist|y))\b|\b(?:have|has|had|with|for|taking|takes|treating) (?:type [12] |stage (?:[1-4]|iv|iii|ii|i) )?(?:diabetes|cancer|hiv|depression|leukemia|an eating disorder|a miscarriage|a heart attack|antidepressants?)\b/i,
    'The wording may include personal health information.',
  ],
  [
    /\b(?:salary|payslip|paycheck|bank (?:account|statement)|routing number|credit card|mortgage|debt|tax return|account balance)\b|(?:\$|£|€)\s?\d[\d,.]*\s+(?:in (?:my|their|our) account|in savings|salary)\b|\b(?:i|we|she|he|they) (?:earn[s]?|make[s]?|owe[s]?) (?:about |roughly )?[$£€]\s*\d/i,
    'The wording may include personal financial information.',
  ],
  [
    /\b(?:home address|where (?:i|we|they|she|he) live[s]?|private (?:messages?|conversations?)|passport|social security)\b|\b\d{1,6}\s+(?:[\p{L}.'-]+\s+){1,4}(?:street|road|lane|avenue|drive|boulevard|st|rd|ave|blvd)\b/iu,
    'The wording may identify a private location, record, or conversation.',
  ],
  [
    /[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}\b|(?:\+1[ .-]?)?\(?\d{3}\)?[ .-]\d{3}[ .-]\d{4}\b/,
    'The wording may contain personal contact details.',
  ],
  [
    /\b(?:access tokens?|passwords?|passcodes?|recovery phrases?|private keys?|api keys?)\b/i,
    'The wording refers to account credentials.',
  ],
];
export function messageReviewReasons(text: string) {
  const normalized = text.normalize('NFKC');
  return signals.filter(([pattern]) => pattern.test(normalized)).map(([, reason]) => reason);
}
