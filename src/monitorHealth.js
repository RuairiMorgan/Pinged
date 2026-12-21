// Keep monitor-state copy consistent between desktop and mobile. The next
// eligible time is not a delivery guarantee; network and quota still apply.
export const formatMoment = value => {
  const date = new Date(value ?? NaN);
  return Number.isFinite(date.getTime()) ? date.toLocaleString() : null;
};
export function monitorHealth(ping, sourceId) {
  const check = ping.checks?.[sourceId];
  const scan = check?.lastSuccessfulScan;
  let label;
  if (ping.unsupportedSource) label = 'Unsupported source';
  else if (ping.reviewRequired) label = 'Paused · review required';
  else if (ping.checking) label = 'Checking now…';
  else if (!check) label = ping.enabled ? 'Awaiting first check' : 'Paused · no check yet';
  else if (check.status === 'deferred') {
    const reason = { 'local-quota': 'API budget reached', 'provider-rate-limit': 'eBay rate limited', 'provider-unavailable': 'eBay temporarily unavailable' }[check.reason] || 'Check deferred';
    label = ping.enabled ? reason : reason + ' · paused';
  } else if (check.status === 'error') label = ping.enabled ? 'Check failed · will retry' : 'Previous check failed';
  else label = scan?.baseline && sourceId === 'ebay' ? 'Baseline established' : 'Checked successfully';
  const checkStatus = check?.status;
  const lastSuccess = formatMoment(check?.lastSuccessfulAt ?? (checkStatus === 'ok' ? check.checkedAt : null));
  const latestAttempt = formatMoment(check?.checkedAt);
  const next = ping.enabled && !ping.checking ? formatMoment(Math.max(Date.parse(check?.retryAt) || 0, ping.nextDueAt || 0) || null) : null;
  const warnings = [];
  let coverage = null;
  if (scan) {
    const reported = scan.totalReported === null || scan.totalReported === undefined ? '' : ` · eBay reported ${scan.totalReported.toLocaleString()}`;
    coverage = `${scan.scanned.toLocaleString()} listings scanned · ${scan.pages} page${scan.pages === 1 ? '' : 's'}${reported}`;
    if (scan.baseline) coverage += ' · existing results silenced';
    else coverage += ` · ${scan.newMatches} new match${scan.newMatches === 1 ? '' : 'es'}`;
    if (scan.truncated) warnings.push('Scan limit reached. Narrow your search to improve coverage.');
    if (scan.undatedSkipped) warnings.push(`${scan.undatedSkipped} listings skipped without a reliable creation date.`);
    if (scan.priceSkipped) warnings.push(`${scan.priceSkipped} listings with missing, invalid or out-of-range price/currency skipped.`);
    if (scan.filterMismatchSkipped) warnings.push(`${scan.filterMismatchSkipped} listings did not match the selected buying option, condition or item location.`);
    if (scan.titleSkipped) warnings.push(`${scan.titleSkipped} listings did not match your required or excluded title phrases.`);
    if (scan.filterEvidenceSkipped) warnings.push(`${scan.filterEvidenceSkipped} listings skipped because selected filters could not be confirmed from the listing summary.`);
  } else {
    if (check?.truncated) warnings.push('Scan limit reached. Narrow your search to improve coverage.');
    if (check?.undatedSkipped) warnings.push(`${check.undatedSkipped} listings skipped without a reliable creation date.`);
  }
  if (sourceId === 'ebay' && ping.ebayDedupFloorAt) warnings.push('High-volume search: older delayed listings may be omitted to prevent repeat alerts.');
  return { label, lastSuccess, latestAttempt, next, coverage, warnings, checkStatus, baseline: Boolean(scan?.baseline), checking: Boolean(ping.checking) };
}
