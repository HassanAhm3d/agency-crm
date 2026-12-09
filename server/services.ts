/** What we sell. The one list, used by the server and the pages. */
export const SERVICES = ['Website', 'AI agent', 'Automation', 'Ads', 'Video', 'Branding', 'Marketing', 'Other'] as const;
/** The service a job's type stands for, however it was typed, or null when it is not on the list. */
export const serviceOf = (type: string | null | undefined) => SERVICES.find((s) => s.toLowerCase() === type?.trim().toLowerCase()) ?? null;
/** In the order of the list, each once. */
export const inOrder = (services: readonly string[]): string[] => SERVICES.filter((s) => services.includes(s));
