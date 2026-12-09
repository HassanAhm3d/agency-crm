const prod = process.env.NODE_ENV === 'production';
function need(name: string, dev?: string): string {
  const v = process.env[name]?.trim() || (prod ? undefined : dev);
  if (!v) throw new Error(`${name} is required`);
  return v;
}
/** US dollars per million tokens, which is also millionths of a dollar per token. The model provider's price list. */
export const AI_PRICES: Record<string, { in: number; out: number }> = {
  'claude-haiku-5-5': { in: 0.1, out: 0.5 },
  'claude-sonnet-5-5': { in: 2, out: 10 },
};
function model(name: string, usual: string): string {
  const m = process.env[name]?.trim() || usual;
  if (!AI_PRICES[m]) throw new Error(`${name}: add the price of ${m} to AI_PRICES first, or the spending limit cannot work`);
  return m;
}
function dollars(name: string, usual: number): number {
  const n = Number(process.env[name]?.trim() || usual);
  if (!Number.isFinite(n) || n < 0) throw new Error(`${name} must be an amount in US dollars`);
  return Math.round(n * 1_000_000);
}
/** Who the agents write for. The prompts and the practice answers take everything about the business from here. */
export const BUSINESS = {
  about: 'AI Advanced Gen is an agency that builds and runs things for small businesses: websites, AI agents, automations, ads, video and branding. Its customers are people at those businesses, or people thinking of hiring it.',
  services: { website: 'website', ai_agent: 'AI agent', automation: 'automation', ads: 'ads', video: 'video', branding: 'branding', other: 'something else' },
};

export const config = {
  prod,
  port: Number(process.env.CRM_PORT ?? 4100),
  host: process.env.CRM_HOST ?? '127.0.0.1',
  /** Public origin, no trailing slash. Used for links and the same-origin check. */
  get publicUrl() { return need('CRM_PUBLIC_URL', 'http://localhost:5173').replace(/\/$/, ''); },
  get appDbUrl() { return need('CRM_APP_DATABASE_URL'); },
  get platformDbUrl() { return need('CRM_PLATFORM_DATABASE_URL'); },
  ai: {
    /** Setting this is what turns the agents on for real dealerships. */
    get key() { return process.env.ANTHROPIC_API_KEY?.trim() || null; },
    get models() {
      return {
        lead: model('CRM_MODEL_LEAD', 'claude-haiku-5-5'), reply: model('CRM_MODEL_REPLY', 'claude-sonnet-5-5'),
        followup: model('CRM_MODEL_FOLLOWUP', 'claude-haiku-5-5'), manager: model('CRM_MODEL_MANAGER', 'claude-sonnet-5-5'),
      };
    },
    /** Millionths of a US dollar per calendar month (UTC). */
    get capPerDealership() { return dollars('CRM_AI_CAP_DEALERSHIP_USD', 15); },
    get capTotal() { return dollars('CRM_AI_CAP_TOTAL_USD', 50); },
    timeoutMs: 45_000,
  },
  /** The end-of-day email to the owners, over Gmail with an app password. Unset = it is simply not sent. */
  mail: {
    get smtp() {
      const user = process.env.CRM_SMTP_USER?.trim(), pass = process.env.CRM_SMTP_PASS?.replace(/\s+/g, ''); // Google shows app passwords in groups of four
      if (!user || !pass) return null;
      const port = Number(process.env.CRM_SMTP_PORT?.trim() || 587);
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('CRM_SMTP_PORT must be a port number');
      return { host: process.env.CRM_SMTP_HOST?.trim() || 'smtp.gmail.com', port, user, pass };
    },
    get from() { return process.env.CRM_REVIEW_FROM?.trim() || process.env.CRM_SMTP_USER?.trim() || null; },
    fromName: 'AI Advanced Gen CRM',
  },
  /** The service that takes pictures of client websites. Unset = no pictures. */
  get pictures() {
    const url = process.env.CRM_SHOTS_URL?.trim(), key = process.env.CRM_SHOTS_KEY?.trim();
    if (!url && !key) return null;
    if (!url || !key || key.length < 32) throw new Error('CRM_SHOTS_URL and CRM_SHOTS_KEY (at least 32 characters) go together');
    return { url: url.replace(/\/$/, ''), key };
  },
};
