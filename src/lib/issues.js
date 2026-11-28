// Shared issue/outcome helpers.
//
// Severity ladder (worst wins):
//   info    - informational only
//   warning - shown to admins, does not block automatic acceptance
//   review  - stored, but an administrator must verify before it counts
//   retake  - photograph rejected; nothing is stored and the shift slot stays free

const RANK = { info: 0, warning: 1, review: 2, retake: 3 };

export function issue(code, severity, message, extra = {}) {
  return { code, severity, message, ...extra };
}

export function outcomeOf(issues) {
  const worst = issues.reduce((w, i) => Math.max(w, RANK[i.severity] ?? 0), 0);
  return worst >= RANK.retake ? 'retake' : worst >= RANK.review ? 'review' : 'accepted';
}
