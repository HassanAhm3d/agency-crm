// My account → two-step sign-in. Everyone may use it for their own login.
import { z } from 'zod';
import { api, limiter, sessionToken } from '../http.js';
import * as twoStep from '../platform/two-step.js';

const r = api('/settings/account/two-step');
/** Each of these checks a code or a password: guesses are slowed down per person. */
const tries = limiter(10, 15 * 60_000);
const Code = z.string().trim().min(1).max(40);

r.get('/', 'rep', async (c) => twoStep.status(c.user.id));
r.post('/start', 'rep', async (c) => twoStep.start(c.user.id));
r.post('/confirm', 'rep', async (c) => {
  const { code } = c.body(z.object({ code: Code }));
  tries.hit(c.user.id);
  const out = await twoStep.confirm(c.tenant.id, c.user.id, code, sessionToken(c.req)!);
  tries.clear(c.user.id);
  return out;
});
r.post('/off', 'rep', async (c) => {
  const b = c.body(z.object({ password: z.string().min(1).max(200), code: Code }));
  tries.hit(c.user.id);
  await twoStep.turnOff(c.tenant.id, c.user.id, b.password, b.code);
  tries.clear(c.user.id);
});
r.post('/recovery-codes', 'rep', async (c) => {
  const { code } = c.body(z.object({ code: Code }));
  tries.hit(c.user.id);
  const out = await twoStep.replaceRecoveryCodes(c.tenant.id, c.user.id, code);
  tries.clear(c.user.id);
  return out;
});
export default r.router;
