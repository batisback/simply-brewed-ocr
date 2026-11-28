// Bank-specific deposit slip extraction rules.
//
// Each rule set lists:
//   detect           - patterns identifying the bank
//   validationBlock  - printed text marking the machine-validation area
//   primary          - labels whose following amount IS the machine-validated amount
//   secondary        - other printed amounts in the validation area used as a cross-check
//   confirmations    - text that must appear for a validated (accepted) transaction
//   calibrated       - false until the rules are tested on real slips from this bank;
//                      uncalibrated banks always go to manual review
//
// Handwritten staff annotations are ignored because only amounts that follow a
// printed anchor ("Cash In:", "PHP" inside the validation block) are used.

export const BANK_RULES = {
  BDO: {
    name: 'BDO',
    detect: [/\bBDO\b/i, /banco\s*de\s*oro/i],
    calibrated: true,
    validationBlock: [/machine\s*validation/i, /cash\s*deposit/i, /host\s*accept/i, /cash\s*in\s*[:;.]/i],
    primary: [/cash\s*in\s*[:;.,]?/i],
    secondary: [/(?<![a-z])(?:PHP|Php)(?![a-z])/],
    confirmations: [/host\s*accept/i],
    requireCrossCheck: true,
  },
  SECURITY_BANK: {
    name: 'Security Bank',
    detect: [/security\s*bank/i, /\bSECB\b/i],
    calibrated: false, // TODO: calibrate with real Security Bank validated slips
    validationBlock: [/cash\s*dep/i, /validat/i, /teller/i],
    primary: [/cash\s*dep(?:osit)?\s*(?:amt|amount)?\s*[:;.,]?/i],
    secondary: [/(?<![a-z])(?:PHP|Php)(?![a-z])/, /(?<![a-z])(?:amount|amt)\s*[:;.]?/i],
    confirmations: [],
    requireCrossCheck: true,
  },
  BPI: { name: 'BPI', detect: [/\bBPI\b/i, /bank\s*of\s*the\s*philippine\s*islands/i], calibrated: false },
  METROBANK: { name: 'Metrobank', detect: [/metrobank/i, /metropolitan\s*bank/i], calibrated: false },
  LANDBANK: { name: 'Land Bank', detect: [/land\s*bank/i], calibrated: false },
  UNIONBANK: { name: 'UnionBank', detect: [/union\s*bank/i], calibrated: false },
  CHINABANK: { name: 'China Bank', detect: [/china\s*bank/i], calibrated: false },
  PNB: { name: 'PNB', detect: [/\bPNB\b/, /philippine\s*national\s*bank/i], calibrated: false },
};

export function detectBank(text) {
  const scores = Object.entries(BANK_RULES)
    .map(([id, r]) => ({ id, score: r.detect.reduce((n, re) => n + (re.test(text) ? 1 : 0), 0) }))
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score);
  return { bankId: scores[0]?.id ?? null, candidates: scores.map((s) => s.id) };
}
