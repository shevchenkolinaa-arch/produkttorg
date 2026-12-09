-- Выполнить один раз в Cloudflare D1 (база dostavka-orders) → Console.
-- Нумерация начинается с 1 после запуска; старые заявки не импортированы.
-- Сохраняем только ID запроса и статус отправки, не телефоны/адреса.
CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  request_id TEXT NOT NULL UNIQUE,
  delivery_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (delivery_status IN ('pending', 'sent')),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  delivered_at TEXT
);
CREATE INDEX IF NOT EXISTS orders_delivery_status ON orders (delivery_status);
-- Просмотр последних заявок:
-- SELECT id, delivery_status, created_at, delivered_at FROM orders ORDER BY id DESC LIMIT 20;
-- Счётчик подтверждённых Telegram заявок:
-- SELECT COUNT(*) AS telegram_delivered FROM orders WHERE delivery_status = 'sent';
