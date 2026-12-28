/**
 * Composite distress score 0–100 for Oregon and Columbia SC seller leads.
 * Same function for both markets so rankings are comparable.
 *
 * Weights:
 *  1. Foreclosure stage (lis pendens / active filing highest, then pre-foreclosure, then tax delinquency)
 *  2. Days since last filing or missed payment
 *  3. Equity (LTV > 80% or negative equity)
 *  4. Condition signals (code violations, assessor notes, photo analysis)
 *  5. Owner signals (absentee, out-of-state mailing, multiple properties, probate/estate)
 */

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function textBlob(lead) {
  return [
    lead?.foreclosureStage,
    lead?.foreclosureStatus,
    lead?.distressType,
    lead?.notes,
    lead?.assessorNotes,
    lead?.codeViolations,
    lead?.condition,
    lead?.photoAnalysis,
    lead?.ownerName,
    lead?.name,
    lead?.probate,
    lead?.estate,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
}

export function foreclosureStageScore(lead) {
  const blob = textBlob(lead);
  const stage = String(lead?.foreclosureStage || lead?.foreclosureStatus || '').toLowerCase();
  if (
    /lis[\s_-]?pendens|active filing|notice of default|\bnod\b|foreclosure filed|auction/.test(stage) ||
    /lis[\s_-]?pendens|active filing|notice of default|foreclosure filed/.test(blob)
  ) {
    return { points: 30, reason: 'lis pendens / active filing' };
  }
  if (
    /pre[-\s]?foreclosure|notice of sale|preforeclosure/.test(stage) ||
    /pre[-\s]?foreclosure|preforeclosure/.test(blob)
  ) {
    return { points: 20, reason: 'pre-foreclosure notice' };
  }
  if (
    /tax[-\s]?delinq|delinquent tax|tax lien/.test(stage) ||
    /tax[-\s]?delinq|delinquent tax|tax lien/.test(blob) ||
    lead?.taxDelinquent === true
  ) {
    return { points: 10, reason: 'tax delinquency' };
  }
  return { points: 0, reason: '' };
}

export function daysSinceScore(lead, now = new Date()) {
  const raw =
    lead?.lastFilingAt ||
    lead?.lastFilingDate ||
    lead?.missedPaymentAt ||
    lead?.lastMissedPayment ||
    lead?.delinquentSince;
  if (!raw) {
    const days = num(lead?.daysSinceFiling ?? lead?.daysDelinquent);
    if (days == null) return { points: 0, days: null, reason: '' };
    return scoreDays(days);
  }
  const t = new Date(raw).getTime();
  if (Number.isNaN(t)) return { points: 0, days: null, reason: '' };
  const days = Math.max(0, Math.round((now.getTime() - t) / 86_400_000));
  return scoreDays(days);
}

function scoreDays(days) {
  if (days >= 180) return { points: 20, days, reason: `${days} days since filing/missed payment` };
  if (days >= 90) return { points: 15, days, reason: `${days} days since filing/missed payment` };
  if (days >= 30) return { points: 10, days, reason: `${days} days since filing/missed payment` };
  if (days > 0) return { points: 5, days, reason: `${days} days since filing/missed payment` };
  return { points: 0, days, reason: '' };
}

export function equityScore(lead) {
  let ltv = num(lead?.ltv ?? lead?.loanToValue);
  const value = num(lead?.estimatedValue ?? lead?.assessedValue ?? lead?.marketValue);
  const loan = num(lead?.loanBalance ?? lead?.mortgageBalance ?? lead?.estimatedLoan);
  if (ltv == null && value && loan != null && value > 0) ltv = (loan / value) * 100;
  const equity = num(lead?.equity ?? lead?.estimatedEquity);
  if (equity != null && equity < 0) {
    return { points: 20, reason: 'negative equity' };
  }
  if (ltv != null && ltv > 100) return { points: 20, reason: `LTV ${Math.round(ltv)}% (negative equity)` };
  if (ltv != null && ltv > 80) return { points: 14, reason: `LTV ${Math.round(ltv)}%` };
  if (lead?.negativeEquity === true) return { points: 20, reason: 'negative equity' };
  return { points: 0, reason: '' };
}

export function conditionScore(lead) {
  const reasons = [];
  let points = 0;
  const violations = lead?.codeViolations;
  const violationCount = Array.isArray(violations)
    ? violations.length
    : num(lead?.codeViolationCount) || (violations ? 1 : 0);
  if (violationCount > 0) {
    points += Math.min(10, 4 + violationCount * 2);
    reasons.push(`${violationCount} code violation${violationCount === 1 ? '' : 's'}`);
  }
  const notes = String(lead?.assessorNotes || lead?.condition || '').toLowerCase();
  if (/uninhabit|condemn|boarded|vacant|fire|dilapidat|poor|deferred/.test(notes)) {
    points += 6;
    reasons.push('assessor/condition notes');
  }
  const photo = String(lead?.photoAnalysis || '').toLowerCase();
  if (/damage|roof|boarded|overgrown|distress|poor/.test(photo)) {
    points += 4;
    reasons.push('photo distress');
  }
  return { points: Math.min(20, points), reason: reasons.join(', ') };
}

function mailingState(lead) {
  return String(lead?.mailState || lead?.mailingState || '').trim().toUpperCase();
}

function propertyState(lead) {
  const explicit = String(lead?.state || lead?.propertyState || '').trim().toUpperCase();
  if (explicit) return explicit;
  if (lead?.market === 'south_carolina') return 'SC';
  if (lead?.market === 'oregon') return 'OR';
  return '';
}

export function ownerSignalScore(lead) {
  const reasons = [];
  let points = 0;
  const mail = String(lead?.mailAddress || lead?.mailingAddress || '').toLowerCase();
  const situs = String(lead?.propertyAddress || lead?.address || '').toLowerCase();
  const absentee =
    lead?.absenteeOwner === true ||
    lead?.absentee === true ||
    (mail && situs && mail.replace(/\s+/g, ' ') !== situs.replace(/\s+/g, ' ') && !situs.includes(mail.slice(0, 12)));
  if (absentee) {
    points += 6;
    reasons.push('absentee owner');
  }
  const mState = mailingState(lead);
  const pState = propertyState(lead);
  if (mState && pState && mState !== pState) {
    points += 6;
    reasons.push(`out-of-state mailing (${mState})`);
  } else if (lead?.outOfState === true) {
    points += 6;
    reasons.push('out-of-state mailing');
  }
  const owned = num(lead?.ownedPropertyCount ?? lead?.propertiesOwned ?? lead?.portfolioSize);
  if (owned != null && owned >= 2) {
    points += 4;
    reasons.push(`${owned} owned properties`);
  } else if (lead?.multipleProperties === true) {
    points += 4;
    reasons.push('multiple owned properties');
  }
  const blob = textBlob(lead);
  if (
    lead?.probate === true ||
    lead?.estate === true ||
    /\bprobate\b|\bestate of\b|\bdeceased\b|\bheirs?\b/.test(blob) ||
    lead?.deceased === true
  ) {
    points += 8;
    reasons.push('probate/estate');
  }
  return { points: Math.min(20, points), reason: reasons.join(', ') };
}

export function distressBand(score) {
  if (score >= 80) return 'red';
  if (score >= 60) return 'orange';
  return 'gray';
}

export function scoreDistress(lead, now = new Date()) {
  const stage = foreclosureStageScore(lead);
  const days = daysSinceScore(lead, now);
  const equity = equityScore(lead);
  const condition = conditionScore(lead);
  const owner = ownerSignalScore(lead);
  const raw = stage.points + days.points + equity.points + condition.points + owner.points;
  const distressScore = Math.max(0, Math.min(100, Math.round(raw)));
  const reasons = [stage.reason, days.reason, equity.reason, condition.reason, owner.reason].filter(Boolean);
  const distressReason = reasons.length
    ? reasons.join('; ')
    : 'No strong distress signals on file';
  return {
    distressScore,
    distressReason: distressReason.slice(0, 180),
    distressBand: distressBand(distressScore),
    factors: { stage, days, equity, condition, owner },
  };
}

export function applyDistressScore(lead, now = new Date()) {
  const scored = scoreDistress(lead, now);
  return { ...lead, ...scored };
}

export function sortByDistress(leads) {
  return [...(leads || [])].sort((a, b) => {
    const ds = Number(b.distressScore || 0) - Number(a.distressScore || 0);
    if (ds) return ds;
    return String(a.propertyAddress || a.id || '').localeCompare(String(b.propertyAddress || b.id || ''));
  });
}
