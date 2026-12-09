// Заказы с сайта -> прежний Telegram бот. Нумерация хранится в Cloudflare D1.
// ОБЯЗАТЕЛЬНО: Cloudflare Worker binding DB -> D1 "dostavka-orders"
// SQL для D1: см. integrations/orders-schema.sql
// Secrets: TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID.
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
    if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID || !env.DB) {
      return reply(503, { ok: false, error: 'not_configured' });
    }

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
    if (!msg || msg.length > 3600 || !/^\+?[0-9 ()-]{7,24}$/.test(phone)) {
      return reply(422, { ok: false, error: 'invalid_order' });
    }
    // Один request_id на несколько повторных попыток: повтор не создаёт новый номер.
    const requestId = payload.request_id === undefined
      ? crypto.randomUUID()
      : payload.request_id;
    if (typeof requestId !== 'string' || !/^[a-zA-Z0-9_-]{10,100}$/.test(requestId)) {
      return reply(422, { ok: false, error: 'invalid_request_id' });
    }

    let order;
    try {
      order = await env.DB.prepare(
        'INSERT INTO orders (request_id) VALUES (?) ON CONFLICT(request_id) DO NOTHING RETURNING id, delivery_status'
      ).bind(requestId).first();
      if (!order) {
        order = await env.DB.prepare('SELECT id, delivery_status FROM orders WHERE request_id = ?')
          .bind(requestId).first();
      }
      if (!order) throw Error('order_not_found');
    } catch (error) {
      console.error('D1 order insert failed', String(error));
      return reply(503, { ok: false, error: 'order_storage_unavailable' });
    }

    if (order.delivery_status === 'sent') {
      return reply(200, { ok: true, order_number: Number(order.id), already_sent: true });
    }

    const number = Number(order.id);
    const displayedNumber = String(number).padStart(6, '0');
    const notification = '🔔 НОВЫЙ ЗАКАЗ №' + displayedNumber +
      '\nЗаказ по счёту: ' + number + '\n\\n' + msg;
    try {
      const response = await fetch('https://api.telegram.org/bot' + env.TELEGRAM_BOT_TOKEN + '/sendMessage', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: env.TELEGRAM_CHAT_ID,
          text: notification,
          disable_web_page_preview: true
        })
      });
      const result = await response.json().catch(() => null);
      if (!response.ok || !result?.ok) {
        console.error('Telegram sendMessage failed', response.status, result?.error_code, result?.description);
        return reply(502, { ok: false, error: 'telegram_delivery_failed' });
      }
      try {
        await env.DB.prepare("UPDATE orders SET delivery_status = 'sent', delivered_at = CURRENT_TIMESTAMP WHERE id = ?")
          .bind(number).run();
      } catch (error) {
        // Telegram уже подтвердил приём. Не выдаём ошибку покупателю,
        // иначе он повторит заказ. Сохраняем номер в ответе и пишем в журнал.
        console.error('D1 status update failed after Telegram delivery', number, String(error));
      }
      return reply(200, { ok: true, order_number: number });
    } catch (error) {
      console.error('Telegram upstream error', String(error));
      return reply(502, { ok: false, error: 'telegram_unavailable' });
    }
  }
};
