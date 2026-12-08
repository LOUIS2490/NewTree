import { handleCloudApi } from '../cloud-api.mjs';

export async function handleNetlifyRequest(request, context, env) {
  const path = new URL(request.url).pathname;
  if (!path.startsWith('/api/')) return new Response('Not found', { status: 404 });
  // Netlify company mode never trusts a visitor-supplied platform identity/IP.
  const headers = new Headers(request.headers);
  headers.delete('oai-authenticated-user-id');
  headers.delete('cf-connecting-ip');
  headers.set('cf-connecting-ip', context?.ip || 'unknown');
  const clean = new Request(request, { headers });
  const pending = [];
  const response = await handleCloudApi(clean, { ...env, EMPLOYEE_AUTH_ENABLED: '1', STAFF_SETUP_MODE: 'key' }, { waitUntil(task) { pending.push(task); } });
  // Await bounded object cleanup; it must survive instance sleep/shutdown.
  await Promise.allSettled(pending);
  return response;
}
