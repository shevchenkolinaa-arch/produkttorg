// Cloudflare Worker: n8n-free bridge from the catalog to the EXISTING Telegram bot.
// Set two secrets in Cloudflare Worker settings: TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID.
// Publish separately and only then change const HOOK in index.html to the Worker URL.
const SITE_ORIGIN = 'https://dostavkaproduktovkhv.ru';
const MAX_BODY_BYTES = 16_000;

function cors() {
  return {
    'Access-Control-Allow-Origin': SITE_ORIGIN,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Vary': 'Origin',
    'Cache-Control': 'no-store'
  };
}
function reply(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors(), 'Content-Type': 'application/json; charset=utf-8' }
  });
}
export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin');
    if (origin && origin !== SITE_ORIGIN) return reply(403, { ok: false, error: 'origin_not_allowed' });
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors() });
    if (request.method !== 'POST') return reply(405, { ok: false, error: 'method_not_allowed' });
    if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID) return reply(503, { ok: false, error: 'not_configured' });

    const length = Number(request.headers.get('Content-Length') || 0);
    if (length > MAX_BODY_BYTES) return reply(413, { ok: false, error: 'too_large' });
    let payload;
    try {
      const raw = await request.text();
      if (new TextEncoder().encode(raw).length > MAX_BODY_BYTES) return reply(413, { ok: false, error: 'too_large' });
      payload = JSON.parse(raw);
    } catch { return reply(400, { ok: false, error: 'invalid_json' }); }
    if (!payload || typeof payload !== 'object') return reply(400, { ok: false, error: 'invalid_payload' });

    const msg = typeof payload.text === 'string' ? payload.text.trim() : '';
    const phone = typeof payload.phone === 'string' ? payload.phone.trim() : '';
    if (!msg || msg.length > 3900 || !/^\\+?[0-9 ()-]{7,24}$/.test(phone))
      return reply(422, { ok: false, error: 'invalid_order' });

    try {
      const response = await fetch('https://api.telegram.org/bot' + env.TELEGRAM_BOT_TOKEN + '/sendMessage', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: env.TELEGRAM_CHAT_ID, text: msg, disable_web_page_preview: true })
      });
      const result = await response.json().catch(() => null);
      if (!response.ok || !result?.ok) {
        console.error('Telegram sendMessage failed', response.status, result?.error_code, result?.description);
        return reply(502, { ok: false, error: 'telegram_delivery_failed' });
      }
      return reply(200, { ok: true });
    } catch (error) {
      console.error('Telegram upstream error', String(error));
      return reply(502, { ok: false, error: 'telegram_unavailable' });
    }
  }
};
