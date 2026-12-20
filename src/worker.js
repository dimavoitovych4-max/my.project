/* ПостМейкер AI — сервер (Cloudflare Worker).
   Здесь: база данных, AI-ассистент, автопубликация по расписанию,
   оплата звёздами Telegram и бот, который публикует посты в каналы. */

const PLANS = {
  start: { name: 'Старт', daily: 3, channels: 1, month: 0, year: 0 },
  pro: { name: 'Про', daily: 200, channels: 5, month: 149, year: 1430 },
  biz: { name: 'Бизнес', daily: 500, channels: 20, month: 399, year: 3830 }
};
const DAY = 24 * 60 * 60 * 1000;
const MAX_INIT_AGE = 7 * 24 * 3600; // секунд
const TOPICS = { biz: 'Бизнес', motiv: 'Мотивация', fun: 'Юмор', news: 'Новости', own: 'Своя тема' };

// ---------- ответы ----------
const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }
});
class HttpError extends Error {
  constructor(status, message, code) { super(message); this.status = status; this.code = code; }
}
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

// ---------- база данных ----------
let schemaReady = false;
async function ensureSchema(env) {
  if (schemaReady) return;
  await env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY, first_name TEXT, username TEXT, plan TEXT DEFAULT 'start', plan_until INTEGER DEFAULT 0, usage_date TEXT, usage_count INTEGER DEFAULT 0, settings TEXT DEFAULT '{}', created_at INTEGER)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS channels (user_id INTEGER, id TEXT, title TEXT, username TEXT, created_at INTEGER, PRIMARY KEY (user_id, id))`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS posts (id TEXT PRIMARY KEY, user_id INTEGER, channel_id TEXT, text TEXT, topic TEXT, cover_img TEXT, status TEXT, scheduled_at INTEGER, published_at INTEGER, error TEXT, source TEXT, created_at INTEGER)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS posts_due ON posts (status, scheduled_at)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS posts_user ON posts (user_id, created_at)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS messages (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, role TEXT, text TEXT, created_at INTEGER)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS payments (charge_id TEXT PRIMARY KEY, user_id INTEGER, plan TEXT, period TEXT, amount INTEGER, created_at INTEGER)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT)`)
  ]);
  schemaReady = true;
}
async function getMeta(env, k) {
  const r = await env.DB.prepare('SELECT v FROM meta WHERE k = ?').bind(k).first();
  return r ? r.v : null;
}
const setMeta = (env, k, v) => env.DB.prepare('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').bind(k, v).run();

async function upsertUser(env, u) {
  await env.DB.prepare(`INSERT INTO users (id, first_name, username, created_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET first_name = excluded.first_name, username = excluded.username`)
    .bind(u.id, u.first_name || '', u.username || '', Date.now()).run();
  return env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(u.id).first();
}
function effectivePlan(user) {
  if (user.plan !== 'start' && (user.plan_until || 0) < Date.now()) return 'start';
  return PLANS[user.plan] ? user.plan : 'start';
}
function settingsOf(user) {
  let s = {};
  try { s = JSON.parse(user.settings || '{}'); } catch (e) { /* пусто */ }
  return Object.assign({ tone: 'friendly', length: 'mid', emoji: true, hashtags: true, signature: '', notif: true, autoBest: true }, s);
}
function todayKey(offsetMin) {
  const d = new Date(Date.now() + (offsetMin || 0) * 60000);
  return d.toISOString().slice(0, 10);
}
function usageLeft(user, offsetMin) {
  const p = PLANS[effectivePlan(user)];
  const used = user.usage_date === todayKey(offsetMin) ? user.usage_count : 0;
  return Math.max(0, p.daily - used);
}
async function takeUsage(env, user, offsetMin) {
  if (usageLeft(user, offsetMin) <= 0) {
    throw new HttpError(429, effectivePlan(user) === 'start'
      ? 'Бесплатные AI-запросы на сегодня закончились. Перейдите на «Про» для безлимита.'
      : 'Дневной лимит AI-запросов исчерпан. Попробуйте завтра.', 'limit');
  }
  const day = todayKey(offsetMin);
  await env.DB.prepare(`UPDATE users SET usage_count = CASE WHEN usage_date = ? THEN usage_count + 1 ELSE 1 END, usage_date = ? WHERE id = ?`)
    .bind(day, day, user.id).run();
  user.usage_count = user.usage_date === day ? user.usage_count + 1 : 1;
  user.usage_date = day;
}

// ---------- Telegram Bot API ----------
function tgBase(env) { return (env.TG_API_BASE || 'https://api.telegram.org') + '/bot' + env.BOT_TOKEN; }
function humanTgError(desc) {
  const d = String(desc || '').toLowerCase();
  if (d.includes('chat not found')) return 'Канал не найден. Проверьте имя канала.';
  if (d.includes('not enough rights') || d.includes('administrator') || d.includes('not a member') || d.includes('kicked')) return 'У бота нет прав в канале. Сделайте его администратором с правом публикации.';
  if (d.includes("can't parse entities")) return 'Ошибка в оформлении текста (жирный, курсив или ссылка).';
  if (d.includes('too long')) return 'Текст слишком длинный для Telegram.';
  if (d.includes('too many requests')) return 'Telegram просит подождать. Попробуем позже.';
  return desc || 'Ошибка Telegram';
}
async function tg(env, method, params = {}, file) {
  let body, headers;
  if (file) {
    body = new FormData();
    Object.entries(params).forEach(([k, v]) => { if (v !== undefined && v !== null) body.append(k, typeof v === 'object' ? JSON.stringify(v) : String(v)); });
    body.append(file.field, file.blob, file.name);
  } else {
    body = JSON.stringify(params);
    headers = { 'Content-Type': 'application/json' };
  }
  const res = await fetch(`${tgBase(env)}/${method}`, { method: 'POST', body, headers });
  const data = await res.json().catch(() => ({ ok: false, description: 'Telegram недоступен' }));
  if (!data.ok) throw new Error(humanTgError(data.description));
  return data.result;
}
async function botInfo(env) {
  const cached = await getMeta(env, 'bot');
  if (cached) return JSON.parse(cached);
  const me = await tg(env, 'getMe');
  const info = { id: me.id, username: me.username, name: me.first_name };
  await setMeta(env, 'bot', JSON.stringify(info));
  return info;
}
async function sha256hex(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
const webhookSecret = async (env) => (await sha256hex('webhook:' + env.BOT_TOKEN)).slice(0, 48);

// Разрешаем только теги, которые понимает Telegram
function toTgHtml(text) {
  let s = String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  s = s.replace(/&lt;(\/?)(b|i|u|s)&gt;/g, '<$1$2>');
  s = s.replace(/&lt;a href="(https?:\/\/[^"\s<>]+)"&gt;/g, '<a href="$1">').replace(/&lt;\/a&gt;/g, '</a>');
  return s;
}
const plain = (t) => String(t || '').replace(/<\/?(b|i|u|s|a)(\s[^>]*)?>/g, '');

async function publishPost(env, post) {
  const ch = await env.DB.prepare('SELECT * FROM channels WHERE user_id = ? AND id = ?').bind(post.user_id, post.channel_id).first();
  if (!ch) throw new Error('Канал не подключён.');
  const html = toTgHtml(post.text);
  if (post.cover_img) {
    const bin = Uint8Array.from(atob(post.cover_img), (c) => c.charCodeAt(0));
    const fits = plain(post.text).length <= 1024;
    await tg(env, 'sendPhoto', { chat_id: ch.id, caption: fits ? html : undefined, parse_mode: fits ? 'HTML' : undefined },
      { field: 'photo', blob: new Blob([bin], { type: 'image/jpeg' }), name: 'cover.jpg' });
    if (!fits) await tg(env, 'sendMessage', { chat_id: ch.id, text: html, parse_mode: 'HTML' });
  } else {
    await tg(env, 'sendMessage', { chat_id: ch.id, text: html, parse_mode: 'HTML' });
  }
  return ch;
}
const chLabel = (ch) => (ch.username ? '@' + ch.username : ch.title);

// ---------- проверка пользователя Mini App ----------
async function hmac(keyBytes, data) {
  const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(data)));
}
async function userFromInitData(env, initData) {
  if (!initData) throw new HttpError(401, 'Откройте приложение через Telegram-бота.', 'no_auth');
  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  params.delete('hash');
  const check = [...params.entries()].map(([k, v]) => `${k}=${v}`).sort().join('\n');
  const secret = await hmac(new TextEncoder().encode('WebAppData'), env.BOT_TOKEN);
  const sig = [...(await hmac(secret, check))].map((b) => b.toString(16).padStart(2, '0')).join('');
  if (!hash || sig !== hash) throw new HttpError(401, 'Не удалось проверить вход. Откройте приложение заново.', 'bad_auth');
  if (Date.now() / 1000 - Number(params.get('auth_date') || 0) > MAX_INIT_AGE) throw new HttpError(401, 'Сессия устарела. Закройте и откройте приложение заново.', 'old_auth');
  const u = JSON.parse(params.get('user') || 'null');
  if (!u || !u.id) throw new HttpError(401, 'Нет данных пользователя.', 'bad_auth');
  return u;
}

// ---------- AI (Claude) ----------
async function claude(env, body) {
  if (!env.ANTHROPIC_API_KEY) throw new HttpError(503, 'AI ещё не подключён на сервере.', 'no_ai');
  const res = await fetch((env.AI_API_BASE || 'https://api.anthropic.com') + '/v1/messages', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify(Object.assign({ model: env.AI_MODEL || 'claude-haiku-5-5', max_tokens: 1500 }, body))
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = (data.error && data.error.message) || ('код ' + res.status);
    if (res.status === 401) throw new HttpError(502, 'AI: неверный API-ключ.', 'ai');
    if (res.status === 400 && /credit|balance/i.test(msg)) throw new HttpError(502, 'AI: на счёте API закончились деньги.', 'ai');
    throw new HttpError(502, 'AI сейчас недоступен: ' + msg, 'ai');
  }
  return data;
}
const textOf = (data) => (data.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();

// Какой AI использовать: Claude, если есть ключ, иначе бесплатный Workers AI от Cloudflare
const aiProvider = (env) => (env.ANTHROPIC_API_KEY ? 'claude' : (env.AI || env.WORKERS_AI_MOCK_URL) ? 'workers' : null);

async function workersAI(env, system, messages, maxTokens = 1200) {
  const model = env.WORKERS_AI_MODEL || '@cf/meta/llama-3.3-70b-instruct-fp8-fast';
  const input = { messages: [{ role: 'system', content: system }, ...messages], max_tokens: maxTokens, temperature: 0.7 };
  let out;
  try {
    if (env.WORKERS_AI_MOCK_URL) {
      out = await (await fetch(env.WORKERS_AI_MOCK_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model, input }) })).json();
    } else {
      out = await env.AI.run(model, input);
    }
  } catch (e) {
    const msg = String(e && e.message || e);
    if (/limit|quota|neuron|429|capacity/i.test(msg)) throw new HttpError(503, 'Бесплатный AI на сегодня исчерпан (дневной лимит Cloudflare). Попробуйте завтра или подключите ключ Claude.', 'ai_quota');
    throw new HttpError(502, 'AI сейчас недоступен: ' + msg, 'ai');
  }
  let text = out && (out.response ?? (out.choices && out.choices[0] && out.choices[0].message && out.choices[0].message.content));
  if (text && typeof text === 'object') text = JSON.stringify(text);
  text = String(text || '').trim();
  if (!text) throw new HttpError(502, 'AI вернул пустой ответ. Попробуйте ещё раз.', 'ai');
  return text;
}

// Достаём JSON из ответа модели (иногда она оборачивает его в ```json)
function parseJsonReply(text) {
  const clean = text.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  const start = clean.indexOf('{'), end = clean.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try { return JSON.parse(clean.slice(start, end + 1)); } catch (e) { return null; }
}

function voiceRules(s) {
  const tones = { friendly: 'дружелюбный, тёплый, на «вы»', pro: 'деловой, чёткий, без сленга', bold: 'дерзкий, энергичный, короткие фразы' };
  const lengths = { short: 'коротко: 2–3 предложения', mid: 'средне: 3 коротких абзаца', long: 'подробно: 4–6 абзацев' };
  return [
    `Тон: ${tones[s.tone] || tones.friendly}.`,
    `Длина: ${lengths[s.length] || lengths.mid}.`,
    s.emoji ? 'Используй 2–4 уместных эмодзи.' : 'Не используй эмодзи.',
    s.hashtags ? 'В конце добавь 2–3 хештега.' : 'Без хештегов.',
    s.signature ? `В самом конце поста подпись: ${s.signature}` : ''
  ].filter(Boolean).join(' ');
}
const FORMAT_RULES = 'Пиши по-русски. Оформление только для Telegram: абзацы через пустую строку, можно <b>жирный</b> и <i>курсив</i>. Не используй markdown (никаких **, ## или списков с *).';

function localNow(offsetMin, tzName) {
  const d = new Date(Date.now() + offsetMin * 60000);
  const sign = offsetMin >= 0 ? '+' : '-';
  const abs = Math.abs(offsetMin);
  const off = `${sign}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`;
  const days = ['воскресенье', 'понедельник', 'вторник', 'среда', 'четверг', 'пятница', 'суббота'];
  return { text: `${d.toISOString().slice(0, 16).replace('T', ' ')} (${days[d.getUTCDay()]}), часовой пояс UTC${off}${tzName ? ' ' + tzName : ''}`, off };
}
function fmtLocal(ms, offsetMin) {
  const d = new Date(ms + offsetMin * 60000);
  return `${String(d.getUTCDate()).padStart(2, '0')}.${String(d.getUTCMonth() + 1).padStart(2, '0')} в ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
}

const AI_TOOLS = [
  {
    name: 'schedule_post',
    description: 'Запланировать пост в канал пользователя. Пост опубликуется автоматически в указанное время, даже если приложение закрыто.',
    input_schema: {
      type: 'object',
      properties: {
        channel_id: { type: 'string', description: 'id канала из списка каналов пользователя' },
        text: { type: 'string', description: 'Готовый текст поста' },
        publish_at: { type: 'string', description: 'Время публикации в ISO 8601 с часовым поясом пользователя, например 2026-12-21T10:00:00+01:00' },
        topic: { type: 'string', enum: Object.keys(TOPICS) }
      },
      required: ['channel_id', 'text', 'publish_at']
    }
  },
  {
    name: 'publish_now',
    description: 'Сразу опубликовать пост в канал пользователя.',
    input_schema: {
      type: 'object',
      properties: { channel_id: { type: 'string' }, text: { type: 'string' }, topic: { type: 'string', enum: Object.keys(TOPICS) } },
      required: ['channel_id', 'text']
    }
  },
  {
    name: 'list_posts',
    description: 'Показать запланированные и недавно опубликованные посты пользователя.',
    input_schema: { type: 'object', properties: {} }
  },
  {
    name: 'cancel_post',
    description: 'Отменить (удалить) запланированный пост по его id.',
    input_schema: { type: 'object', properties: { post_id: { type: 'string' } }, required: ['post_id'] }
  }
];

async function runTool(env, user, name, input, offsetMin, actions) {
  const channels = (await env.DB.prepare('SELECT * FROM channels WHERE user_id = ?').bind(user.id).all()).results;
  const findCh = (id) => channels.find((c) => c.id === String(id) || ('@' + c.username) === String(id) || c.username === String(id));
  if (name === 'schedule_post' || name === 'publish_now') {
    const ch = findCh(input.channel_id);
    if (!ch) return { error: 'Канал не найден среди подключённых. Попросите пользователя подключить канал во вкладке «Каналы».' };
    const text = String(input.text || '').trim();
    if (!text) return { error: 'Пустой текст' };
    if (plain(text).length > 4096) return { error: 'Текст длиннее 4096 символов, сократи его.' };
    const post = { id: uid(), user_id: user.id, channel_id: ch.id, text, topic: TOPICS[input.topic] ? input.topic : 'own', cover_img: null, source: 'ai', created_at: Date.now() };
    if (name === 'schedule_post') {
      const at = Date.parse(input.publish_at);
      if (isNaN(at)) return { error: 'Не удалось понять время. Используй ISO 8601 с часовым поясом.' };
      if (at < Date.now() - 60000) return { error: 'Это время уже прошло. Уточни у пользователя время в будущем.' };
      if (at > Date.now() + 365 * DAY) return { error: 'Можно планировать максимум на год вперёд.' };
      await insertPost(env, Object.assign(post, { status: 'scheduled', scheduled_at: at }));
      actions.push({ type: 'scheduled', id: post.id, channel: chLabel(ch), at, text });
      return { ok: true, post_id: post.id, channel: chLabel(ch), publish_at_local: fmtLocal(at, offsetMin) };
    }
    try {
      await publishPost(env, post);
      await insertPost(env, Object.assign(post, { status: 'published', published_at: Date.now() }));
      actions.push({ type: 'published', id: post.id, channel: chLabel(ch), at: Date.now(), text });
      return { ok: true, post_id: post.id, channel: chLabel(ch) };
    } catch (e) {
      return { error: 'Не удалось опубликовать: ' + e.message };
    }
  }
  if (name === 'list_posts') {
    const rows = (await env.DB.prepare(`SELECT id, channel_id, text, status, scheduled_at, published_at FROM posts WHERE user_id = ? AND status IN ('scheduled','published','failed') ORDER BY COALESCE(scheduled_at, published_at) DESC LIMIT 15`).bind(user.id).all()).results;
    return {
      posts: rows.map((r) => {
        const ch = findCh(r.channel_id);
        return { id: r.id, status: r.status, channel: ch ? chLabel(ch) : r.channel_id, when_local: fmtLocal(r.scheduled_at || r.published_at || Date.now(), offsetMin), start: plain(r.text).slice(0, 80) };
      })
    };
  }
  if (name === 'cancel_post') {
    const r = await env.DB.prepare(`DELETE FROM posts WHERE id = ? AND user_id = ? AND status = 'scheduled'`).bind(String(input.post_id), user.id).run();
    if (!r.meta.changes) return { error: 'Запланированный пост с таким id не найден.' };
    actions.push({ type: 'cancelled', id: String(input.post_id) });
    return { ok: true };
  }
  return { error: 'Неизвестный инструмент' };
}

async function chat(env, user, text, offsetMin, tzName) {
  const s = settingsOf(user);
  const channels = (await env.DB.prepare('SELECT * FROM channels WHERE user_id = ?').bind(user.id).all()).results;
  const history = (await env.DB.prepare('SELECT role, text FROM messages WHERE user_id = ? ORDER BY id DESC LIMIT 20').bind(user.id).all()).results.reverse();
  while (history.length && history[0].role !== 'user') history.shift();
  const now = localNow(offsetMin, tzName);
  const system = [
    'Ты — AI-ассистент приложения «ПостМейкер AI» внутри Telegram. Ты помогаешь вести Telegram-каналы: придумываешь идеи, пишешь посты, публикуешь их и планируешь публикации.',
    `Сейчас у пользователя: ${now.text}. Все времена в ответах называй по его местному времени. В publish_at указывай смещение ${now.off}.`,
    channels.length
      ? 'Подключённые каналы пользователя:\n' + channels.map((c) => `- ${chLabel(c)} «${c.title}» (channel_id: ${c.id})`).join('\n')
      : 'У пользователя пока нет подключённых каналов. Если он просит опубликовать или запланировать, объясни, что сначала нужно подключить канал во вкладке «Каналы».',
    channels.length === 1 ? 'Если пользователь не назвал канал, используй единственный подключённый.' : 'Если каналов несколько и пользователь не назвал канал — уточни, в какой.',
    'Правила стиля постов: ' + voiceRules(s) + ' ' + FORMAT_RULES,
    'Перед тем как опубликовать или запланировать пост, покажи пользователю итоговый текст и время и спроси подтверждение. Без подтверждения публикуй, только если пользователь прямо попросил опубликовать или запланировать без проверки, или дал готовый текст.',
    'Если пользователь просит серию постов (например, на неделю), запланируй каждый пост отдельным вызовом schedule_post после подтверждения.',
    'После действия коротко сообщи, что сделано: канал и время. Отвечай кратко и по делу, обычным текстом без markdown.'
  ].join('\n\n');
  const messages = history.map((m) => ({ role: m.role, content: m.text }));
  messages.push({ role: 'user', content: text });
  const actions = [];
  let reply = '';
  if (aiProvider(env) === 'workers') {
    reply = await chatWorkers(env, user, system, messages, offsetMin, actions);
  } else for (let step = 0; step < 8; step++) {
    const data = await claude(env, { system, messages, tools: AI_TOOLS, max_tokens: 2000 });
    if (data.stop_reason === 'tool_use') {
      messages.push({ role: 'assistant', content: data.content });
      const results = [];
      for (const block of data.content.filter((b) => b.type === 'tool_use')) {
        const out = await runTool(env, user, block.name, block.input || {}, offsetMin, actions);
        results.push({ type: 'tool_result', tool_use_id: block.id, content: JSON.stringify(out), is_error: !!out.error });
      }
      messages.push({ role: 'user', content: results });
      continue;
    }
    reply = textOf(data);
    break;
  }
  if (!reply) reply = actions.length ? 'Готово!' : 'Не получилось ответить. Попробуйте переформулировать.';
  await env.DB.batch([
    env.DB.prepare('INSERT INTO messages (user_id, role, text, created_at) VALUES (?, ?, ?, ?)').bind(user.id, 'user', text, Date.now()),
    env.DB.prepare('INSERT INTO messages (user_id, role, text, created_at) VALUES (?, ?, ?, ?)').bind(user.id, 'assistant', reply, Date.now() + 1)
  ]);
  return { reply, actions };
}

async function generate(env, user, body) {
  const s = settingsOf(user);
  const topic = TOPICS[body.topic] || TOPICS.own;
  const system = 'Ты — копирайтер Telegram-каналов. ' + voiceRules(s) + ' ' + FORMAT_RULES + ' Верни только готовый текст поста, без пояснений и кавычек.';
  const prompt = body.mode === 'improve'
    ? `Улучши этот пост: сделай цепляющее начало, разбей на абзацы, добавь призыв к действию. Сохрани смысл и факты.\n\n${String(body.text || '').slice(0, 4000)}`
    : `Напиши пост для Telegram-канала. Тема: ${topic}. ${body.idea ? 'О чём пост: ' + String(body.idea).slice(0, 1000) : 'Придумай интересный повод сам.'}${body.variant ? '\nЭто новый вариант — сделай его заметно другим, чем обычно.' : ''}`;
  if (aiProvider(env) === 'workers') {
    return (await workersAI(env, system + ' Пиши только на русском языке.', [{ role: 'user', content: prompt }], 1200)).replace(/^["«]|["»]$/g, '').trim();
  }
  const data = await claude(env, { system, messages: [{ role: 'user', content: prompt }], max_tokens: 1200 });
  const text = textOf(data);
  if (!text) throw new HttpError(502, 'AI вернул пустой ответ. Попробуйте ещё раз.', 'ai');
  return text;
}

// Чат на бесплатном Workers AI: модель отвечает JSON-объектом с текстом и списком действий
async function chatWorkers(env, user, baseSystem, messages, offsetMin, actions) {
  const upcoming = (await env.DB.prepare(`SELECT id, channel_id, text, status, scheduled_at, published_at FROM posts WHERE user_id = ? AND status IN ('scheduled','published') ORDER BY COALESCE(scheduled_at, published_at) DESC LIMIT 10`).bind(user.id).all()).results;
  const system = [
    baseSystem.replace(/вызовом schedule_post/g, 'действием schedule_post'),
    upcoming.length
      ? 'Посты пользователя (запланированные и недавние):\n' + upcoming.map((p) => `- post_id: ${p.id}, ${p.status === 'scheduled' ? 'запланирован на' : 'опубликован'} ${fmtLocal(p.scheduled_at || p.published_at, offsetMin)}: «${plain(p.text).slice(0, 60)}»`).join('\n')
      : 'У пользователя пока нет запланированных постов.',
    'Пиши только на русском языке.',
    'ФОРМАТ ОТВЕТА: верни строго один JSON-объект и больше ничего:\n{"reply": "текст ответа пользователю", "actions": []}\n' +
    'В actions добавляй действия, только если их нужно выполнить прямо сейчас (после подтверждения пользователя):\n' +
    '{"type": "schedule_post", "channel_id": "...", "text": "готовый текст поста", "publish_at": "2026-12-21T10:00:00+01:00", "topic": "biz|motiv|fun|news|own"}\n' +
    '{"type": "publish_now", "channel_id": "...", "text": "готовый текст поста"}\n' +
    '{"type": "cancel_post", "post_id": "..."}\n' +
    'Если нужно только ответить, показать текст или задать вопрос — actions пустой. Переносы строк внутри строк пиши как \\n.'
  ].join('\n\n');
  const raw = await workersAI(env, system, messages, 2000);
  const parsed = parseJsonReply(raw);
  if (!parsed) return raw;
  const notes = [];
  for (const a of Array.isArray(parsed.actions) ? parsed.actions.slice(0, 10) : []) {
    if (!a || !['schedule_post', 'publish_now', 'cancel_post'].includes(a.type)) continue;
    const out = await runTool(env, user, a.type, a, offsetMin, actions);
    if (out.error) notes.push('⚠️ ' + out.error);
  }
  let reply = String(parsed.reply || '').trim();
  if (notes.length) reply = (reply ? reply + '\n\n' : '') + notes.join('\n');
  return reply;
}

// ---------- посты ----------
async function insertPost(env, p) {
  await env.DB.prepare(`INSERT INTO posts (id, user_id, channel_id, text, topic, cover_img, status, scheduled_at, published_at, error, source, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(p.id, p.user_id, p.channel_id || null, p.text, p.topic || 'own', p.cover_img || null, p.status, p.scheduled_at || null, p.published_at || null, p.error || null, p.source || 'app', p.created_at || Date.now()).run();
}
const postOut = (r) => ({ id: r.id, channel_id: r.channel_id, text: r.text, topic: r.topic, has_cover: !!r.cover_img, status: r.status === 'sending' ? 'scheduled' : r.status, scheduled_at: r.scheduled_at, published_at: r.published_at, error: r.error, source: r.source, created_at: r.created_at });

function validCover(img) {
  if (img == null) return null;
  const s = String(img).replace(/^data:image\/jpeg;base64,/, '');
  if (!/^[A-Za-z0-9+/=]+$/.test(s) || s.length > 900000) throw new HttpError(400, 'Обложка слишком большая.');
  return s;
}

async function runDuePosts(env) {
  const due = (await env.DB.prepare(`SELECT * FROM posts WHERE status = 'scheduled' AND scheduled_at <= ? ORDER BY scheduled_at LIMIT 25`).bind(Date.now()).all()).results;
  for (const p of due) {
    const lock = await env.DB.prepare(`UPDATE posts SET status = 'sending' WHERE id = ? AND status = 'scheduled'`).bind(p.id).run();
    if (!lock.meta.changes) continue;
    let ch = null, err = null;
    try { ch = await publishPost(env, p); } catch (e) { err = e.message; }
    if (err) await env.DB.prepare(`UPDATE posts SET status = 'failed', error = ? WHERE id = ?`).bind(err, p.id).run();
    else await env.DB.prepare(`UPDATE posts SET status = 'published', published_at = ?, error = NULL WHERE id = ?`).bind(Date.now(), p.id).run();
    const user = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(p.user_id).first();
    if (user && settingsOf(user).notif) {
      const msg = err ? `⚠️ Не удалось опубликовать запланированный пост: ${err}` : `✅ Пост опубликован в ${chLabel(ch)}`;
      await tg(env, 'sendMessage', { chat_id: p.user_id, text: msg }).catch(() => {});
    }
  }
  // «зависшие» отправки возвращаем в очередь
  await env.DB.prepare(`UPDATE posts SET status = 'scheduled' WHERE status = 'sending' AND scheduled_at < ?`).bind(Date.now() - 10 * 60000).run();
}

// ---------- каналы ----------
async function connectChannel(env, user, chatRef) {
  let chat = String(chatRef || '').trim().replace(/^https?:\/\/t\.me\//i, '').replace(/^t\.me\//i, '');
  if (!chat) throw new HttpError(400, 'Укажите канал, например @my_channel');
  if (!/^-100\d+$/.test(chat) && !chat.startsWith('@')) chat = '@' + chat;
  const bot = await botInfo(env);
  let info;
  try { info = await tg(env, 'getChat', { chat_id: chat }); }
  catch (e) { throw new HttpError(400, `Канал не найден или @${bot.username} ещё не добавлен в него.`); }
  if (info.type !== 'channel') throw new HttpError(400, 'Это не канал. Укажите имя канала.');
  const botMember = await tg(env, 'getChatMember', { chat_id: info.id, user_id: bot.id }).catch(() => null);
  if (!botMember || botMember.status !== 'administrator') throw new HttpError(400, `Сначала добавьте @${bot.username} администратором канала.`);
  if (botMember.can_post_messages === false) throw new HttpError(400, `У @${bot.username} нет права «Публикация сообщений». Включите его в настройках администратора.`);
  const me = await tg(env, 'getChatMember', { chat_id: info.id, user_id: user.id }).catch(() => null);
  if (!me || (me.status !== 'creator' && me.status !== 'administrator')) throw new HttpError(403, 'Подключить можно только канал, где вы владелец или администратор.');
  return saveChannel(env, user, info);
}
async function saveChannel(env, user, info) {
  const plan = PLANS[effectivePlan(user)];
  const existing = await env.DB.prepare('SELECT id FROM channels WHERE user_id = ?').bind(user.id).all();
  const has = existing.results.some((r) => r.id === String(info.id));
  if (!has && existing.results.length >= plan.channels) {
    throw new HttpError(403, `На тарифе «${plan.name}» можно подключить ${plan.channels} ${plan.channels === 1 ? 'канал' : 'каналов'}. Перейдите на тариф выше.`, 'channel_limit');
  }
  await env.DB.prepare(`INSERT INTO channels (user_id, id, title, username, created_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(user_id, id) DO UPDATE SET title = excluded.title, username = excluded.username`)
    .bind(user.id, String(info.id), info.title || '', info.username || '', Date.now()).run();
  return { id: String(info.id), title: info.title || '', username: info.username || '' };
}

// ---------- оплата звёздами ----------
async function createInvoice(env, user, plan, period) {
  const p = PLANS[plan];
  if (!p || plan === 'start') throw new HttpError(400, 'Неизвестный тариф');
  const per = period === 'year' ? 'year' : 'month';
  const amount = per === 'year' ? p.year : p.month;
  return tg(env, 'createInvoiceLink', {
    title: `ПостМейкер ${p.name} — ${per === 'year' ? '1 год' : '1 месяц'}`,
    description: plan === 'pro' ? 'Безлимитный AI-ассистент, до 5 каналов, автопостинг и обложки' : 'До 20 каналов, безлимитный AI, автопостинг и аналитика',
    payload: JSON.stringify({ u: user.id, p: plan, per }),
    provider_token: '',
    currency: 'XTR',
    prices: [{ label: `Тариф «${p.name}»`, amount }]
  });
}
async function onSuccessfulPayment(env, msg) {
  const pay = msg.successful_payment;
  let payload = {};
  try { payload = JSON.parse(pay.invoice_payload); } catch (e) { /* ignore */ }
  const plan = PLANS[payload.p] ? payload.p : 'pro';
  const userId = payload.u || msg.from.id;
  const ins = await env.DB.prepare('INSERT OR IGNORE INTO payments (charge_id, user_id, plan, period, amount, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(pay.telegram_payment_charge_id, userId, plan, payload.per || 'month', pay.total_amount, Date.now()).run();
  if (!ins.meta.changes) return; // уже обработан
  const user = await upsertUser(env, { id: userId, first_name: msg.from.first_name, username: msg.from.username });
  const base = user.plan === plan && user.plan_until > Date.now() ? user.plan_until : Date.now();
  const until = base + (payload.per === 'year' ? 365 : 30) * DAY;
  await env.DB.prepare('UPDATE users SET plan = ?, plan_until = ? WHERE id = ?').bind(plan, until, userId).run();
  const d = new Date(until);
  await tg(env, 'sendMessage', { chat_id: msg.chat.id, text: `🎉 Оплата прошла! Тариф «${PLANS[plan].name}» активен до ${String(d.getUTCDate()).padStart(2, '0')}.${String(d.getUTCMonth() + 1).padStart(2, '0')}.${d.getUTCFullYear()}.` }).catch(() => {});
}

// ---------- бот (вебхук) ----------
async function handleUpdate(env, upd, origin) {
  if (upd.pre_checkout_query) {
    const q = upd.pre_checkout_query;
    let ok = false;
    try {
      const pl = JSON.parse(q.invoice_payload);
      const p = PLANS[pl.p];
      ok = !!p && q.currency === 'XTR' && q.total_amount === (pl.per === 'year' ? p.year : p.month) && Number(pl.u) === q.from.id;
    } catch (e) { ok = false; }
    await tg(env, 'answerPreCheckoutQuery', ok ? { pre_checkout_query_id: q.id, ok: true } : { pre_checkout_query_id: q.id, ok: false, error_message: 'Счёт устарел. Откройте тарифы в приложении и попробуйте снова.' });
    return;
  }
  if (upd.my_chat_member) {
    const m = upd.my_chat_member;
    if (m.chat.type !== 'channel') return;
    const st = m.new_chat_member.status;
    if (st === 'administrator') {
      const user = await upsertUser(env, m.from);
      try {
        const ch = await saveChannel(env, user, m.chat);
        await tg(env, 'sendMessage', { chat_id: m.from.id, text: `✅ Канал ${chLabel(ch)} подключён к ПостМейкер AI. Теперь посты можно публиковать и планировать прямо из приложения.` }).catch(() => {});
      } catch (e) {
        await tg(env, 'sendMessage', { chat_id: m.from.id, text: '⚠️ ' + e.message }).catch(() => {});
      }
    } else if (st === 'left' || st === 'kicked' || st === 'member') {
      await env.DB.prepare('DELETE FROM channels WHERE id = ?').bind(String(m.chat.id)).run();
    }
    return;
  }
  const msg = upd.message;
  if (!msg) return;
  if (msg.successful_payment) return onSuccessfulPayment(env, msg);
  const text = msg.text || '';
  if (msg.chat.type !== 'private') return;
  if (text.startsWith('/start') && !text.includes('paysupport')) {
    await upsertUser(env, msg.from);
    await tg(env, 'sendMessage', {
      chat_id: msg.chat.id,
      text: 'Привет! Я ПостМейкер AI 👋\n\nПишу посты для Telegram-каналов, публикую их и выкладываю по расписанию — сам.\n\nНажмите кнопку ниже, чтобы открыть приложение.',
      reply_markup: { inline_keyboard: [[{ text: '✨ Открыть ПостМейкер', web_app: { url: origin + '/' } }]] }
    });
  } else if (text.startsWith('/paysupport') || text.startsWith('/start paysupport')) {
    await tg(env, 'sendMessage', { chat_id: msg.chat.id, text: `По вопросам оплаты напишите ${env.SUPPORT_CONTACT || 'нам в ответ на это сообщение'} и укажите дату платежа. Мы проверим платёж и при необходимости вернём звёзды.` });
  } else if (text.startsWith('/terms')) {
    await tg(env, 'sendMessage', { chat_id: msg.chat.id, text: 'Условия: оплата тарифа звёздами Telegram даёт доступ к функциям тарифа на оплаченный срок (30 или 365 дней). Тариф не продлевается автоматически. Вопросы по оплате — команда /paysupport.' });
  } else {
    await tg(env, 'sendMessage', {
      chat_id: msg.chat.id,
      text: 'Всё делается в приложении: там AI-ассистент, планировщик и каналы.',
      reply_markup: { inline_keyboard: [[{ text: '✨ Открыть ПостМейкер', web_app: { url: origin + '/' } }]] }
    });
  }
}

async function setup(env, origin) {
  const url = origin + '/telegram/webhook';
  await tg(env, 'setWebhook', { url, secret_token: await webhookSecret(env), allowed_updates: ['message', 'pre_checkout_query', 'my_chat_member'] });
  await tg(env, 'setChatMenuButton', { menu_button: { type: 'web_app', text: 'Открыть', web_app: { url: origin + '/' } } });
  await tg(env, 'setMyCommands', { commands: [
    { command: 'start', description: 'Открыть ПостМейкер AI' },
    { command: 'paysupport', description: 'Помощь с оплатой' },
    { command: 'terms', description: 'Условия использования' }
  ] });
  await setMeta(env, 'webhook', url);
  await env.DB.prepare(`DELETE FROM meta WHERE k = 'bot'`).run();
  const bot = await botInfo(env);
  return { ok: true, webhook: url, bot: bot.username };
}

// ---------- API для приложения ----------
async function handleApi(request, env, url) {
  const path = url.pathname.slice(4); // без /api
  const method = request.method;
  if (path === '/setup') {
    const r = await setup(env, url.origin);
    return new Response(`Готово! Бот @${r.bot} подключён к серверу.\n\nВебхук: ${r.webhook}\nКнопка «Открыть» в боте ведёт на ${url.origin}/\n\nТеперь откройте бота в Telegram и нажмите /start.`, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  }
  if (path === '/bot') return json({ username: (await botInfo(env)).username });

  // авто-настройка вебхука при первом заходе
  if ((await getMeta(env, 'webhook')) !== url.origin + '/telegram/webhook') await setup(env, url.origin).catch(() => {});

  const tgUser = await userFromInitData(env, request.headers.get('X-Init-Data'));
  const user = await upsertUser(env, tgUser);
  const offset = Math.max(-840, Math.min(840, parseInt(request.headers.get('X-TZ-Offset') || '0', 10) || 0));
  const tz = (request.headers.get('X-TZ') || '').slice(0, 60);
  const body = method === 'GET' || method === 'DELETE' ? {} : await request.json().catch(() => ({}));

  const statePayload = async () => {
    const channels = (await env.DB.prepare('SELECT id, title, username FROM channels WHERE user_id = ? ORDER BY created_at').bind(user.id).all()).results;
    const posts = (await env.DB.prepare(`SELECT * FROM posts WHERE user_id = ? ORDER BY created_at DESC LIMIT 150`).bind(user.id).all()).results.map(postOut);
    const plan = effectivePlan(user);
    return {
      user: { id: user.id, first_name: user.first_name, plan, plan_until: plan === 'start' ? 0 : user.plan_until, daily: PLANS[plan].daily, usage_left: usageLeft(user, offset), max_channels: PLANS[plan].channels, settings: settingsOf(user) },
      channels, posts, bot: { username: (await botInfo(env)).username }, ai: !!aiProvider(env), ai_provider: aiProvider(env)
    };
  };

  if (path === '/state' && method === 'GET') return json(await statePayload());

  if (path === '/settings' && method === 'POST') {
    const s = settingsOf(user);
    const inS = body.settings || {};
    if (['friendly', 'pro', 'bold'].includes(inS.tone)) s.tone = inS.tone;
    if (['short', 'mid', 'long'].includes(inS.length)) s.length = inS.length;
    ['emoji', 'hashtags', 'notif', 'autoBest'].forEach((k) => { if (typeof inS[k] === 'boolean') s[k] = inS[k]; });
    if (typeof inS.signature === 'string') s.signature = inS.signature.slice(0, 80);
    await env.DB.prepare('UPDATE users SET settings = ? WHERE id = ?').bind(JSON.stringify(s), user.id).run();
    return json({ settings: s });
  }

  if (path === '/generate' && method === 'POST') {
    await takeUsage(env, user, offset);
    const text = await generate(env, user, body);
    return json({ text, usage_left: usageLeft(user, offset) });
  }

  if (path === '/chat' && method === 'GET') {
    const rows = (await env.DB.prepare('SELECT role, text, created_at FROM messages WHERE user_id = ? ORDER BY id DESC LIMIT 60').bind(user.id).all()).results.reverse();
    return json({ messages: rows });
  }
  if (path === '/chat' && method === 'DELETE') {
    await env.DB.prepare('DELETE FROM messages WHERE user_id = ?').bind(user.id).run();
    return json({ ok: true });
  }
  if (path === '/chat' && method === 'POST') {
    const text = String(body.text || '').trim().slice(0, 4000);
    if (!text) throw new HttpError(400, 'Пустое сообщение');
    await takeUsage(env, user, offset);
    const r = await chat(env, user, text, offset, tz);
    return json(Object.assign(r, { usage_left: usageLeft(user, offset) }));
  }

  if (path === '/posts' && method === 'POST') {
    const text = String(body.text || '').trim();
    if (!text) throw new HttpError(400, 'Пустой пост');
    if (plain(text).length > 4096) throw new HttpError(400, 'Слишком длинный текст — максимум 4096 символов');
    const action = body.action;
    let channelId = body.channel_id ? String(body.channel_id) : null;
    if (action !== 'draft') {
      const ch = await env.DB.prepare('SELECT id FROM channels WHERE user_id = ? AND id = ?').bind(user.id, channelId).first();
      if (!ch) throw new HttpError(400, 'Выберите подключённый канал', 'no_channel');
    }
    const post = { id: uid(), user_id: user.id, channel_id: channelId, text, topic: TOPICS[body.topic] ? body.topic : 'own', cover_img: validCover(body.cover_img), source: 'app', created_at: Date.now() };
    if (action === 'publish') {
      try { await publishPost(env, post); } catch (e) { throw new HttpError(400, e.message); }
      post.status = 'published'; post.published_at = Date.now();
    } else if (action === 'schedule') {
      const at = Number(body.scheduled_at);
      if (!at || at < Date.now() - 60000) throw new HttpError(400, 'Выберите время в будущем');
      post.status = 'scheduled'; post.scheduled_at = at;
    } else {
      post.status = 'draft';
    }
    if (body.edit_id) {
      const old = await env.DB.prepare(`SELECT * FROM posts WHERE id = ? AND user_id = ? AND status != 'published'`).bind(String(body.edit_id), user.id).first();
      if (old) {
        if (body.cover_img === undefined) post.cover_img = old.cover_img;
        post.created_at = old.created_at;
        await env.DB.prepare('DELETE FROM posts WHERE id = ?').bind(old.id).run();
        post.id = old.id;
      }
    }
    await insertPost(env, post);
    return json({ post: postOut(post) });
  }
  let m = path.match(/^\/posts\/([\w-]+)(\/publish)?$/);
  if (m) {
    const post = await env.DB.prepare('SELECT * FROM posts WHERE id = ? AND user_id = ?').bind(m[1], user.id).first();
    if (!post) throw new HttpError(404, 'Пост не найден');
    if (m[2] && method === 'POST') {
      if (post.status === 'published') throw new HttpError(400, 'Пост уже опубликован');
      if (!post.channel_id) throw new HttpError(400, 'У поста не выбран канал', 'no_channel');
      try { await publishPost(env, post); } catch (e) { throw new HttpError(400, e.message); }
      await env.DB.prepare(`UPDATE posts SET status = 'published', published_at = ?, error = NULL WHERE id = ?`).bind(Date.now(), post.id).run();
      return json({ ok: true });
    }
    if (!m[2] && method === 'DELETE') {
      await env.DB.prepare('DELETE FROM posts WHERE id = ? AND user_id = ?').bind(post.id, user.id).run();
      return json({ ok: true });
    }
  }

  if (path === '/channels' && method === 'POST') return json({ channel: await connectChannel(env, user, body.chat) });
  m = path.match(/^\/channels\/(-?\d+)(\/test)?$/);
  if (m) {
    const ch = await env.DB.prepare('SELECT * FROM channels WHERE user_id = ? AND id = ?').bind(user.id, m[1]).first();
    if (!ch) throw new HttpError(404, 'Канал не найден');
    if (m[2] && method === 'POST') {
      try { await tg(env, 'sendMessage', { chat_id: ch.id, text: '✅ ПостМейкер AI подключён к каналу. Это тестовое сообщение — его можно удалить.' }); }
      catch (e) { throw new HttpError(400, e.message); }
      return json({ ok: true });
    }
    if (!m[2] && method === 'DELETE') {
      await env.DB.prepare('DELETE FROM channels WHERE user_id = ? AND id = ?').bind(user.id, ch.id).run();
      await env.DB.prepare(`UPDATE posts SET status = 'draft' WHERE user_id = ? AND channel_id = ? AND status = 'scheduled'`).bind(user.id, ch.id).run();
      return json({ ok: true });
    }
  }

  if (path === '/invoice' && method === 'POST') return json({ link: await createInvoice(env, user, body.plan, body.period) });

  if (path === '/me' && method === 'DELETE') {
    await env.DB.batch([
      env.DB.prepare('DELETE FROM posts WHERE user_id = ?').bind(user.id),
      env.DB.prepare('DELETE FROM channels WHERE user_id = ?').bind(user.id),
      env.DB.prepare('DELETE FROM messages WHERE user_id = ?').bind(user.id),
      env.DB.prepare(`UPDATE users SET settings = '{}', usage_count = 0 WHERE id = ?`).bind(user.id)
    ]);
    return json({ ok: true });
  }

  throw new HttpError(404, 'Нет такого адреса');
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      if (!env.BOT_TOKEN) return json({ error: 'На сервере не задан BOT_TOKEN' }, 500);
      await ensureSchema(env);
      if (url.pathname === '/telegram/webhook' && request.method === 'POST') {
        if (request.headers.get('X-Telegram-Bot-Api-Secret-Token') !== await webhookSecret(env)) return new Response('forbidden', { status: 403 });
        const upd = await request.json().catch(() => null);
        if (upd) await handleUpdate(env, upd, url.origin).catch((e) => console.log('update error', e.message));
        return new Response('ok');
      }
      if (url.pathname.startsWith('/api/')) return await handleApi(request, env, url);
      return env.ASSETS ? env.ASSETS.fetch(request) : new Response('Not found', { status: 404 });
    } catch (e) {
      if (e instanceof HttpError) return json({ error: e.message, code: e.code }, e.status);
      console.log('server error', e.stack || e.message);
      return json({ error: 'Ошибка сервера: ' + e.message }, 500);
    }
  },
  async scheduled(event, env, ctx) {
    if (!env.BOT_TOKEN) return;
    await ensureSchema(env);
    ctx.waitUntil(runDuePosts(env));
  }
};
