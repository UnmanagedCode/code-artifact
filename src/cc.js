import { Refusal } from './refusal.js';

/**
 * A client for the few conductor REST calls the plugin makes. `baseUrl` null means standalone:
 * project checks are skipped, session labels are unknown and every project is local.
 */
export function createCc(baseUrl, { timeoutMs = 2000 } = {}) {
  let warnedStandalone = false;
  const get = (p) => fetch(`${baseUrl}${p}`, { signal: AbortSignal.timeout(timeoutMs) });

  /** cc's `/location` answer for `name`, or null when cc does not know it. */
  async function location(name) {
    let res;
    try {
      res = await get(`/api/projects/${encodeURIComponent(name)}/location`);
      if (res.status === 404) return null;
      if (res.ok) return await res.json();
    } catch (e) {
      throw new Refusal('CC_UNREACHABLE', `cannot reach the conductor to verify project ${name}: ${e.message}`);
    }
    throw new Refusal('CC_UNREACHABLE', `the conductor answered ${res.status} when verifying project ${name}`);
  }

  return {
    /** Whether cc knows `name`. Skipped (true) standalone; throws CC_UNREACHABLE when cc cannot answer. */
    async projectExists(name) {
      if (!baseUrl) {
        if (!warnedStandalone) console.warn('code-artifact: CONDUCTOR_URL is unset; explicit project names are not verified');
        warnedStandalone = true;
        return true;
      }
      return (await location(name)) !== null;
    },

    /** `{system, remoteId}`: where `project`'s commands run. Local standalone and without a project. */
    async placement(project) {
      if (!baseUrl || !project) return { system: 'local', remoteId: null };
      const found = await location(project);
      if (!found) throw new Refusal('PROJECT_UNKNOWN', `unknown project ${project}`);
      return { system: found.system, remoteId: found.remoteId };
    },

    /** cc's `/api/exec`: `{status, body}`. No client timeout: `body.timeoutMs` bounds the command. */
    async exec(body, signal) {
      try {
        const res = await fetch(`${baseUrl}/api/exec`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal });
        return { status: res.status, body: await res.json() };
      } catch (e) {
        throw new Refusal('CC_UNREACHABLE', `cannot reach the conductor to run a command on system ${body.system}: ${e.message}`);
      }
    },

    /** The session's display label, or null (logged) when it cannot be read. */
    async sessionLabel(sessionId) {
      if (!baseUrl || !sessionId) return null;
      try {
        const res = await get('/api/instances');
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const rows = await res.json();
        return rows.find((r) => r.sessionId === sessionId)?.displayLabel ?? null;
      } catch (e) {
        console.warn(`code-artifact: cannot read the session label: ${e.message}`);
        return null;
      }
    },
  };
}
