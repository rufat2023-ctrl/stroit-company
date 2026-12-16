// Vercel-функция: POST /api/lead принимает заявку с сайта и отправляет её в Telegram.
// Токен и chat id берутся только из переменных окружения Vercel, в код сайта они не попадают.

const TYPES = ['Частный дом', 'Коммерческий объект', 'Промышленный объект', 'Ремонт или отделка', 'Другое']
const hits = new Map()

const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const line = (v, max) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max) : '')
const text = (v, max) => (typeof v === 'string' ? v.replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, '').trim().slice(0, max) : '')

// Простая защита от спама: не больше 5 заявок в минуту с одного адреса
const limited = ip => {
  const now = Date.now()
  if (hits.size > 500) hits.clear()
  const recent = (hits.get(ip) || []).filter(t => now - t < 60000)
  recent.push(now)
  hits.set(ip, recent)
  return recent.length > 5
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store')

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST')
    return res.status(405).json({ ok: false, error: 'method_not_allowed' })
  }

  let body = req.body
  if (typeof body === 'string') {
    try { body = JSON.parse(body) } catch { body = null }
  }
  if (!body || typeof body !== 'object') return res.status(400).json({ ok: false, error: 'bad_request' })

  // Скрытое поле-ловушка для ботов: людям оно не видно, боты его заполняют
  if (body.website) return res.status(200).json({ ok: true })

  const ip = (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'unknown'
  if (limited(ip)) return res.status(429).json({ ok: false, error: 'too_many_requests' })

  const name = line(body.n, 80)
  const phone = line(body.p, 30)
  const type = line(body.t, 40)
  const area = line(body.a, 12)
  const description = text(body.d, 2000)

  const fields = {}
  if (name.length < 2) fields.n = 'Укажите имя'
  const digits = phone.replace(/\D/g, '')
  if (digits.length < 10 || digits.length > 15) fields.p = 'Укажите телефон'
  if (!TYPES.includes(type)) fields.t = 'Выберите тип объекта'
  if (area && !/^\d+([.,]\d+)?$/.test(area)) fields.a = 'Площадь — число'
  if (Object.keys(fields).length) return res.status(400).json({ ok: false, error: 'validation', fields })

  const token = process.env.TELEGRAM_BOT_TOKEN
  const chatId = process.env.TELEGRAM_CHAT_ID
  if (!token || !chatId) return res.status(503).json({ ok: false, error: 'not_configured' })

  const message = [
    '<b>Новая заявка с сайта MONOLITH</b>',
    `Имя: ${esc(name)}`,
    `Телефон: ${esc(phone)}`,
    `Тип объекта: ${esc(type)}`,
    area ? `Площадь: ${esc(area)} м²` : '',
    description ? `Описание: ${esc(description)}` : ''
  ].filter(Boolean).join('\n')

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 8000)

  try {
    const response = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text: message, parse_mode: 'HTML', disable_web_page_preview: true }),
      signal: controller.signal
    })

    if (!response.ok) throw new Error(`telegram status ${response.status}`)

    return res.status(200).json({ ok: true })
  } catch (error) {
    // В лог пишем только причину, без адреса запроса, чтобы токен не попал в логи
    console.error('lead send failed:', error.name === 'AbortError' ? 'timeout' : error.message)

    return res.status(502).json({ ok: false, error: 'send_failed' })
  } finally {
    clearTimeout(timer)
  }
}
