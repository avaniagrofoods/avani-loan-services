import { defaultPortalAuth } from '../../src/lib/portalAuth.js';

export function createPortalAuthHandler(authStore = defaultPortalAuth) {
  return async function handler(req, res) {
    const action = req.body?.action || req.query?.action;
    const cookieHeader = req.headers?.cookie || '';
    const match = cookieHeader.match(/avani_portal_sid=([a-f0-9]+)/);
    const sid = match ? match[1] : null;

    if (req.method === 'GET') {
      const check = await authStore.validateSession(sid);
      if (!check.ok) return res.status(check.status || 401).json({ ok: false, error: check.error });
      return res.status(200).json({
        ok: true,
        user: {
          userId: check.session.userId,
          username: check.session.username,
          role: check.session.role,
          permissions: check.session.permissions
        },
        csrfToken: check.session.csrfToken
      });
    }

    if (req.method !== 'POST') {
      return res.status(405).json({ ok: false, error: 'METHOD_NOT_ALLOWED' });
    }

    if (action === 'login') {
      const result = await authStore.login(req.body?.username, req.body?.password);
      if (!result.ok) {
        return res.status(result.status).json({ ok: false, error: result.error, message: result.message });
      }
      if (typeof res.setHeader === 'function') {
        res.setHeader('Set-Cookie', result.cookie);
      }
      return res.status(200).json({ ok: true, user: result.user, csrfToken: result.csrfToken });
    }

    if (action === 'logout') {
      await authStore.logout(sid);
      if (typeof res.setHeader === 'function') {
        res.setHeader('Set-Cookie', 'avani_portal_sid=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');
      }
      return res.status(200).json({ ok: true });
    }

    if (action === 'change_password') {
      const check = await authStore.validateSession(sid);
      if (!check.ok) return res.status(check.status || 401).json({ ok: false, error: check.error });
      const csrf = req.headers?.['x-csrf-token'];
      if (!csrf || csrf !== check.session.csrfToken) {
        return res.status(403).json({ ok: false, error: 'CSRF_INVALID' });
      }
      try {
        await authStore.changePassword(sid, req.body?.newPassword);
        return res.status(200).json({ ok: true, message: 'Password updated and sessions revoked.' });
      } catch (err) {
        return res.status(400).json({ ok: false, error: 'PASSWORD_POLICY_FAILED', message: err.message });
      }
    }

    return res.status(400).json({ ok: false, error: 'INVALID_ACTION' });
  };
}

export default createPortalAuthHandler();
