// Shared numeric local operator settings. These are safety caps, not
// provider-approved quotas. No credentials are returned by these helpers.
export function validateEbayQuotaLimits({ dailyLimit, minuteLimit }) {
  if (!Number.isInteger(dailyLimit) || dailyLimit < 1 || dailyLimit > 10000 ||
      !Number.isInteger(minuteLimit) || minuteLimit < 1 || minuteLimit > 300) {
    throw new Error('Invalid local eBay request limits (daily 1–10000, minute 1–300)');
  }
  return { dailyLimit, minuteLimit };
}
export function readLocalQuotaLimits(env = process.env) {
  return validateEbayQuotaLimits({
    dailyLimit: Number(env.PINGED_EBAY_DAILY_BUDGET ?? 1000),
    minuteLimit: Number(env.PINGED_EBAY_MINUTE_BUDGET ?? 30)
  });
}
export function readPollMinutes(env = process.env) {
  const minutes = Number(env.PINGED_EBAY_POLL_MINUTES ?? 15);
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 60) {
    throw new Error('Invalid PINGED_EBAY_POLL_MINUTES (1–60)');
  }
  return minutes;
}
