/* Settings → My account: each person makes and turns off their own keys. */
import { z } from 'zod';
import { config } from '../config.js';
import { api } from '../http.js';
import { createClaudeKey, listClaudeKeys, revokeClaudeKey } from '../platform/claude-keys.js';

const r = api('/settings/claude-keys');
const endpoint = () => `${config.publicUrl}/mcp`;

r.get('/', 'rep', async (c) => ({ keys: await listClaudeKeys(c.tenant.id, c.user.id), endpoint: endpoint(), me: c.user.id }));
r.post('/', 'rep', async (c) => {
  const { name } = c.body(z.object({ name: z.string().trim().min(1, 'needs a name').max(60) }));
  const made = await createClaudeKey(c.tenant.id, c.user.id, name);
  return { ...made, endpoint: endpoint() };
});
r.post('/:claudeKeyId/revoke', 'rep', async (c) => { await revokeClaudeKey(c.tenant.id, c.user.id, c.params.claudeKeyId!); });
export default r.router;
