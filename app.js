/* ПостМейкер AI — логика мини-приложения Telegram.
   Всё хранится на устройстве пользователя (localStorage).
   Посты отправляются в канал напрямую через Telegram Bot API. */
(() => {
  'use strict';

  // Ссылка на ваше мини-приложение для кнопки «Пригласить друзей».
  // После создания бота впишите сюда, например: 'https://t.me/postmaker_ai_bot'
  const APP_LINK = '';

  // ---------- Telegram ----------
  const tg = window.Telegram && window.Telegram.WebApp ? window.Telegram.WebApp : null;
  const inTg = !!(tg && tg.initData);
  const tgAtLeast = (v) => inTg && typeof tg.isVersionAtLeast === 'function' && tg.isVersionAtLeast(v);

  function haptic(kind) {
    if (!inTg || !tg.HapticFeedback || !tgAtLeast('6.1')) return;
    try {
      if (kind === 'success' || kind === 'error' || kind === 'warning') tg.HapticFeedback.notificationOccurred(kind);
      else if (kind === 'select') tg.HapticFeedback.selectionChanged();
      else tg.HapticFeedback.impactOccurred(kind || 'light');
    } catch (e) { /* ignore */ }
  }
  function confirmBox(text) {
    if (tgAtLeast('6.2')) return new Promise((res) => tg.showConfirm(text, (ok) => res(!!ok)));
    return Promise.resolve(window.confirm(text));
  }
  function alertBox(text) {
    if (tgAtLeast('6.2')) return new Promise((res) => tg.showAlert(text, () => res()));
    window.alert(text);
    return Promise.resolve();
  }
  function openTgLink(url) {
    if (inTg && typeof tg.openTelegramLink === 'function') tg.openTelegramLink(url);
    else window.open(url, '_blank');
  }

  // ---------- Помощники ----------
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
  const cap = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);
  const plain = (t) => String(t || '').replace(/<\/?(b|i|u|s|a)(\s[^>]*)?>/g, '');
  const pad = (n) => String(n).padStart(2, '0');
  const dayKey = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
  const fmtTime = (iso) => { const d = new Date(iso); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
  const WD = ['Вс', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];
  const WD_FULL = ['Воскресенье', 'Понедельник', 'Вторник', 'Среда', 'Четверг', 'Пятница', 'Суббота'];
  const MONTHS = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
  const MONTHS_NOM = ['Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь', 'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'];
  function relDay(iso) {
    const k = dayKey(new Date(iso));
    if (k === dayKey()) return 'сегодня';
    if (k === dayKey(addDays(new Date(), 1))) return 'завтра';
    if (k === dayKey(addDays(new Date(), -1))) return 'вчера';
    const d = new Date(iso);
    return `${d.getDate()} ${MONTHS[d.getMonth()].slice(0, 3)}`;
  }
  function plural(n, one, few, many) {
    const m10 = n % 10, m100 = n % 100;
    if (m10 === 1 && m100 !== 11) return one;
    if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
    return many;
  }

  let toastTimer;
  function toast(msg) {
    const el = $('#toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
  }

  // ---------- Данные ----------
  const TOPICS = [
    { id: 'biz', label: 'Бизнес', color: '#35D0FF', rgb: '53, 208, 255', tag: 'бизнес', emoji: ['🚀', '💼', '📈', '✨'], about: 'у нас отличные новости' },
    { id: 'motiv', label: 'Мотивация', color: '#FFB547', rgb: '255, 181, 71', tag: 'мотивация', emoji: ['🔥', '💪', '🌱', '⚡'], about: 'сегодня — лучший день, чтобы начать' },
    { id: 'fun', label: 'Юмор', color: '#FF6FAE', rgb: '255, 111, 174', tag: 'юмор', emoji: ['😂', '🙃', '🤣', '😅'], about: 'понедельник снова наступил внезапно' },
    { id: 'news', label: 'Новости', color: '#3BE8B0', rgb: '59, 232, 176', tag: 'новости', emoji: ['📰', '⚡', '📢', '🗞'], about: 'есть важные новости' },
    { id: 'own', label: 'Своя тема', color: '#9B7BFF', rgb: '155, 123, 255', tag: '', emoji: ['✨', '💡', '🎯', '💬'], about: 'хотим поделиться важным' }
  ];
  const TOPIC = Object.fromEntries(TOPICS.map((t) => [t.id, t]));
  const BODIES = {
    biz: ['Мы долго готовились, чтобы всё было на высшем уровне.', 'Для вас это значит больше выбора, удобства и внимания к деталям.', 'Каждая мелочь продумана — от первого контакта до результата.', 'Мы работаем для того, чтобы вам было проще и выгоднее.', 'Это только начало — впереди ещё много приятного.'],
    motiv: ['Маленький шаг сегодня важнее идеального плана на завтра.', 'Каждый, кто чего-то добился, когда-то просто начал.', 'Не сравнивайте себя с другими — сравнивайте с собой вчерашним.', 'Дисциплина — это выбор того, чего хочешь больше всего, а не того, чего хочешь сейчас.', 'Ошибки — это не провал, а опыт, за который уже заплачено.'],
    fun: ['Мы честно пытались сделать серьёзный пост, но не смогли.', 'Если вы узнали в этом себя — вы не одиноки.', 'Сохраните, чтобы показать тому самому другу.', 'Официально: смеяться полезно для здоровья.', 'Научно доказано: кофе решает 80% проблем. Остальные 20% — второй кофе.'],
    news: ['Рассказываем главное без лишней воды.', 'Подробности — ниже, а вопросы ждём в комментариях.', 'Следим за развитием событий и держим вас в курсе.', 'Это может повлиять на многое — разбираемся вместе.', 'Сохраните пост, чтобы ничего не пропустить.'],
    own: ['Делимся тем, что для нас действительно важно.', 'Нам интересно ваше мнение — это помогает становиться лучше.', 'Будем рады, если это окажется полезным.', 'Оставайтесь с нами — дальше будет ещё интереснее.', 'Спасибо, что читаете нас.']
  };
  const HOOKS = {
    friendly: ['{e} {About} — и мы очень этому рады!', '{e} Друзья, у нас новость: {about}!', '{e} Рассказываем, как есть: {about}.', '{e} Угадайте, что случилось? {About}!'],
    pro: ['{About}.', 'Важное обновление: {about}.', 'Коротко о главном: {about}.', 'Сообщаем: {about}.'],
    bold: ['{e} {ABOUT}. Да, вы не ослышались.', '{e} Хватит листать — {about}!', '{e} Это нужно знать каждому: {about}.', '{e} Внимание! {About}.']
  };
  const CTAS = {
    friendly: ['Пишите в комментариях, что думаете {e}', 'Поделитесь постом с тем, кому это пригодится!', 'Ставьте реакцию, если ждали этого!'],
    pro: ['Подробности — в описании канала.', 'Остались вопросы? Напишите нам в личные сообщения.', 'Сохраните пост, чтобы не потерять.'],
    bold: ['Не тяни — действуй прямо сейчас {e}', 'Перешли тому, кому это нужно. Срочно.', 'Ставь {e}, если согласен.']
  };
  const IDEAS = [
    { text: 'Пост-знакомство с командой', topic: 'biz', about: 'знакомим вас с нашей командой' },
    { text: '5 фактов о вашем продукте', topic: 'biz', about: '5 фактов о нашем продукте, о которых вы не знали' },
    { text: 'Опрос для подписчиков', topic: 'own', about: 'хотим узнать ваше мнение' },
    { text: 'Мотивация на неделю', topic: 'motiv', about: 'новая неделя — новые возможности' },
    { text: 'Закулисье: как мы работаем', topic: 'biz', about: 'показываем, как всё устроено изнутри' },
    { text: 'Смешная история из жизни', topic: 'fun', about: 'с нами случилась забавная история' },
    { text: 'Главные новости недели', topic: 'news', about: 'итоги недели в одном посте' },
    { text: 'Ответы на частые вопросы', topic: 'own', about: 'отвечаем на ваши самые частые вопросы' },
    { text: 'Акция для подписчиков', topic: 'biz', about: 'только для подписчиков канала — специальное предложение' },
    { text: 'Полезный совет дня', topic: 'own', about: 'делимся полезным советом' },
    { text: 'Цитата, которая заряжает', topic: 'motiv', about: 'мысль, которая меняет настрой' },
    { text: 'Мем про понедельник', topic: 'fun', about: 'понедельник снова наступил внезапно' }
  ];
  const TEMPLATES = [
    { title: 'Анонс', text: '🚀 Скоро запуск!\n\n[Что запускаем] — уже совсем скоро. Мы готовили это [сколько времени], и вот почти всё готово.\n\nСледите за каналом, чтобы не пропустить старт!' },
    { title: 'Акция', text: '🔥 Только для подписчиков!\n\nС [дата] по [дата] — скидка [процент]% на [что].\n\nПросто покажите этот пост или назовите кодовое слово «[слово]».' },
    { title: 'Опрос', text: '💬 Нам нужно ваше мнение!\n\n[Вопрос]?\n\n1️⃣ [Вариант 1]\n2️⃣ [Вариант 2]\n3️⃣ [Вариант 3]\n\nПишите номер в комментариях 👇' },
    { title: 'Отзыв клиента', text: '⭐ Отзыв, который нас очень порадовал:\n\n«[Текст отзыва]»\n\n— [Имя клиента]\n\nСпасибо, что выбираете нас!' },
    { title: 'Знакомство', text: '👋 Давайте знакомиться!\n\nМеня зовут [имя], я [кто вы]. В этом канале я рассказываю про [тема].\n\nЗдесь вы найдёте:\n— [польза 1]\n— [польза 2]\n— [польза 3]' },
    { title: 'Полезный совет', text: '💡 Совет дня\n\n[Проблема, знакомая подписчикам]? Попробуйте так:\n\n1. [Шаг 1]\n2. [Шаг 2]\n3. [Шаг 3]\n\nСохраните, чтобы не потерять!' },
    { title: 'Итоги недели', text: '📊 Итоги недели\n\n✅ [Что сделали]\n✅ [Что сделали]\n✅ [Что сделали]\n\nНа следующей неделе: [планы].' },
    { title: 'Вопрос подписчикам', text: '🤔 Вопрос к вам:\n\n[Интересный вопрос по теме канала]?\n\nСамые интересные ответы опубликуем в следующем посте!' }
  ];
  const EMOJIS = [['☕', 'кофе'], ['🔥', 'огонь'], ['🚀', 'ракета'], ['💡', 'идея'], ['🎉', 'праздник'], ['❤️', 'сердце'], ['✅', 'галочка']];
  const COVERS = [
    { id: 'none', name: 'Без обложки' },
    { id: 'cyan', name: 'Голубая обложка', css: '#35D0FF', stops: ['#0A2A4A', '#1478B8', '#35D0FF'] },
    { id: 'violet', name: 'Фиолетовая обложка', css: '#9B7BFF', stops: ['#1C1050', '#5B3FD6', '#9B7BFF'] },
    { id: 'pink', name: 'Розовая обложка', css: '#FF6FAE', stops: ['#3E0B26', '#B8306E', '#FF6FAE'] },
    { id: 'mix', name: 'Градиентная обложка', css: 'linear-gradient(135deg, #35D0FF, #9B7BFF, #FF6FAE)', stops: ['#1478B8', '#7C5CFF', '#E0438A'] }
  ];
  const COVER = Object.fromEntries(COVERS.map((c) => [c.id, c]));
  const PLANS = {
    start: { id: 'start', name: 'Старт', color: '#3BE8B0', rgb: '59, 232, 176', month: 0, year: 0, daily: 3, channels: 1, features: ['3 AI-поста в день', '1 канал', 'Планировщик'] },
    pro: { id: 'pro', name: 'Про', color: '#B9A4FF', rgb: '155, 123, 255', month: 149, year: 1430, daily: Infinity, channels: 5, popular: true, features: ['Безлимитные посты с AI', 'До 5 каналов', 'Обложки и голос бренда', 'Все шаблоны'] },
    biz: { id: 'biz', name: 'Бизнес', color: '#FFC266', rgb: '255, 181, 71', month: 399, year: 3830, daily: Infinity, channels: 20, features: ['До 20 каналов', 'Всё из тарифа «Про»', 'Расширенная аналитика'] }
  };
  const STATUS = {
    published: { label: 'Опубликован', cls: 'st-published' },
    scheduled: { label: 'Запланирован', cls: 'st-scheduled' },
    draft: { label: 'Черновик', cls: 'st-draft' },
    failed: { label: 'Ошибка', cls: 'st-failed' }
  };
  const AVATAR_GRADS = ['linear-gradient(135deg, #FFC266, #FF6FAE)', 'linear-gradient(135deg, #35D0FF, #9B7BFF)', 'linear-gradient(135deg, #3BE8B0, #35D0FF)', 'linear-gradient(135deg, #9B7BFF, #FF6FAE)'];

  const KEY = 'postmaker_v1';
  function defaultState() {
    return {
      plan: 'start',
      usage: { date: dayKey(), count: 0 },
      posts: [],
      channels: [],
      selectedChannel: null,
      brand: { tone: 'friendly', length: 'mid', emoji: true, hashtags: true, signature: '' },
      notif: true,
      autoBest: true,
      ideasOffset: 0
    };
  }
  let state;
  try { state = Object.assign(defaultState(), JSON.parse(localStorage.getItem(KEY) || '{}')); }
  catch (e) { state = defaultState(); }
  state.brand = Object.assign(defaultState().brand, state.brand || {});
  function save() {
    try { localStorage.setItem(KEY, JSON.stringify(state)); }
    catch (e) { toast('Не удалось сохранить данные на устройстве'); }
  }

  const plan = () => PLANS[state.plan] || PLANS.start;
  function usage() {
    if (state.usage.date !== dayKey()) { state.usage = { date: dayKey(), count: 0 }; save(); }
    return state.usage.count;
  }
  const genLeft = () => (plan().daily === Infinity ? Infinity : Math.max(0, plan().daily - usage()));
  const userName = () => {
    const u = inTg && tg.initDataUnsafe && tg.initDataUnsafe.user;
    return u ? (u.first_name || u.username || 'Друг') : 'Гость';
  };

  // ---------- Генератор постов (демо-AI на шаблонах) ----------
  const STOP = new Set(['наших', 'нашей', 'наша', 'наше', 'нашим', 'вашей', 'ваших', 'ваша', 'вашим', 'знакомим', 'которые', 'который', 'только', 'очень', 'будет', 'можно', 'этого', 'всего', 'сегодня', 'теперь', 'хотим', 'делимся', 'рассказываем', 'показываем', 'отвечаем', 'самые', 'самых', 'новая', 'новые', 'неделю', 'первую', 'вторую', 'привет', 'тестовый', 'специальное', 'предложение', 'внезапно', 'снова']);
  const TOPIC_TAGS = { biz: ['бизнес', 'полезное'], motiv: ['мотивация', 'саморазвитие'], fun: ['юмор', 'настроение'], news: ['новости', 'важное'], own: ['интересное', 'полезное'] };
  function hashtagsFor(about, topic) {
    const words = (about || '').toLowerCase().replace(/[^a-zа-яё0-9\s]/gi, ' ').split(/\s+/).filter((w) => w.length >= 6 && !STOP.has(w) && !/(ем|им|ют|ят|ть|ся)$/.test(w));
    const best = words.sort((a, b) => b.length - a.length)[0];
    const tags = (best ? [best] : []).concat(TOPIC_TAGS[topic.id] || []);
    return [...new Set(tags)].slice(0, 3).map((t) => '#' + t).join(' ');
  }
  function generatePost(idea, topicId) {
    const b = state.brand;
    const topic = TOPIC[topicId] || TOPIC.own;
    const about = (idea || '').trim().replace(/[.!?]+$/, '') || topic.about;
    const e = () => (b.emoji ? pick(topic.emoji) : '');
    const fill = (s) => s.replace('{About}', cap(about)).replace('{about}', about).replace('{ABOUT}', about.toUpperCase()).replace(/\{e\}/g, e).replace(/\s+([.!?])/g, '$1').trim();
    const hook = fill(pick(HOOKS[b.tone] || HOOKS.friendly));
    const pool = [...BODIES[topic.id]].sort(() => Math.random() - 0.5);
    const n = b.length === 'short' ? 1 : b.length === 'long' ? 4 : 2;
    const body = b.length === 'long'
      ? [pool.slice(0, 2).join(' '), pool.slice(2, 4).join(' ')]
      : [pool.slice(0, n).join(' ')];
    const parts = [hook, ...body];
    if (b.length !== 'short') parts.push(fill(pick(CTAS[b.tone] || CTAS.friendly)));
    if (b.hashtags) parts.push(hashtagsFor(about, topic));
    if (b.signature) parts.push(b.signature);
    return parts.filter(Boolean).join('\n\n');
  }
  function improvePost(text, topicId) {
    const b = state.brand;
    const topic = TOPIC[topicId] || TOPIC.own;
    let t = text.trim().replace(/[ \t]+/g, ' ');
    // абзацы по 2 предложения, если текст сплошной
    if (!t.includes('\n')) {
      const sentences = t.match(/[^.!?]+[.!?]+|[^.!?]+$/g) || [t];
      const paras = [];
      for (let i = 0; i < sentences.length; i += 2) paras.push(sentences.slice(i, i + 2).map((x) => x.trim()).join(' '));
      t = paras.join('\n\n');
    }
    if (b.emoji && !/^\p{Extended_Pictographic}/u.test(t)) t = pick(topic.emoji) + ' ' + t;
    const last = t.split('\n').filter(Boolean).pop() || '';
    if (!/[?!]\s*\S*$/.test(last) && !last.startsWith('#')) t += '\n\n' + pick(CTAS[b.tone] || CTAS.friendly).replace(/\{e\}/g, b.emoji ? pick(topic.emoji) : '').trim();
    if (b.hashtags && !/#[\wа-яё]/i.test(t)) t += '\n\n' + hashtagsFor(plain(text), topic);
    if (b.signature && !t.includes(b.signature)) t += '\n\n' + b.signature;
    return t;
  }

  // ---------- Telegram Bot API ----------
  function humanError(desc) {
    const d = String(desc || '').toLowerCase();
    if (d.includes('unauthorized') || d.includes('not found') && d.includes('bot')) return 'Неверный токен бота. Скопируйте его ещё раз из @BotFather.';
    if (d.includes('chat not found')) return 'Канал не найден. Проверьте имя канала и что бот добавлен в канал.';
    if (d.includes('not enough rights') || d.includes('administrator') || d.includes('not a member')) return 'У бота нет прав. Сделайте его администратором канала с правом публикации.';
    if (d.includes("can't parse entities")) return 'Ошибка в оформлении текста (жирный, курсив или ссылка). Проверьте теги.';
    if (d.includes('too long')) return 'Текст слишком длинный для Telegram.';
    if (d.includes('too many requests')) return 'Слишком много запросов. Подождите минуту.';
    return desc || 'Неизвестная ошибка Telegram';
  }
  async function tgCall(token, method, params = {}, file) {
    const fd = new FormData();
    Object.entries(params).forEach(([k, v]) => { if (v !== undefined && v !== null) fd.append(k, typeof v === 'object' ? JSON.stringify(v) : String(v)); });
    if (file) fd.append(file.field, file.blob, file.name);
    let res;
    try { res = await fetch(`https://api.telegram.org/bot${encodeURIComponent(token).replace('%3A', ':')}/${method}`, { method: 'POST', body: fd }); }
    catch (e) { throw new Error('Нет связи с Telegram. Проверьте интернет.'); }
    let data;
    try { data = await res.json(); } catch (e) { throw new Error('Telegram вернул непонятный ответ.'); }
    if (!data.ok) throw new Error(humanError(data.description));
    return data.result;
  }
  // Разрешаем только теги, которые понимает Telegram; всё остальное экранируем
  function toTgHtml(text) {
    let s = String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    s = s.replace(/&lt;(\/?)(b|i|u|s)&gt;/g, '<$1$2>');
    s = s.replace(/&lt;a href="(https?:\/\/[^"\s<>]+)"&gt;/g, '<a href="$1">').replace(/&lt;\/a&gt;/g, '</a>');
    return s;
  }
  async function publishPost(post) {
    const ch = state.channels.find((c) => c.id === post.channelId);
    if (!ch) throw new Error('Канал для этого поста не подключён.');
    const html = toTgHtml(post.text);
    if (post.cover && post.cover !== 'none') {
      const blob = await makeCover(post.cover, post.text, ch);
      const fits = plain(post.text).length <= 1024;
      await tgCall(ch.token, 'sendPhoto', { chat_id: ch.id, caption: fits ? html : undefined, parse_mode: fits ? 'HTML' : undefined }, { field: 'photo', blob, name: 'cover.jpg' });
      if (!fits) await tgCall(ch.token, 'sendMessage', { chat_id: ch.id, text: html, parse_mode: 'HTML' });
    } else {
      await tgCall(ch.token, 'sendMessage', { chat_id: ch.id, text: html, parse_mode: 'HTML' });
    }
  }

  // ---------- Обложка (рисуем картинку в canvas) ----------
  async function makeCover(coverId, text, ch, asDataUrl) {
    const cv = $('#cover-canvas');
    const ctx = cv.getContext('2d');
    const W = 1280, H = 720;
    const c = COVER[coverId] || COVER.violet;
    try { await document.fonts.load('700 64px Unbounded'); } catch (e) { /* шрифт по умолчанию */ }
    const g = ctx.createLinearGradient(0, 0, W, H);
    c.stops.forEach((col, i) => g.addColorStop(i / (c.stops.length - 1), col));
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    const shade = ctx.createLinearGradient(0, 0, W, 0);
    shade.addColorStop(0, 'rgba(7,11,24,0.75)'); shade.addColorStop(0.7, 'rgba(7,11,24,0.15)'); shade.addColorStop(1, 'rgba(7,11,24,0)');
    ctx.fillStyle = shade; ctx.fillRect(0, 0, W, H);
    // циферблат
    ctx.save();
    ctx.translate(W - 200, H / 2);
    ctx.strokeStyle = 'rgba(255,255,255,0.35)';
    [300, 230, 150].forEach((r, i) => { ctx.lineWidth = i === 0 ? 3 : 1.5; ctx.beginPath(); ctx.arc(0, 0, r, 0, Math.PI * 2); ctx.stroke(); });
    for (let i = 0; i < 60; i++) {
      const a = (i * 6 * Math.PI) / 180, major = i % 5 === 0, r2 = major ? 270 : 285;
      ctx.lineWidth = major ? 4 : 1.5;
      ctx.beginPath(); ctx.moveTo(Math.cos(a) * 300, Math.sin(a) * 300); ctx.lineTo(Math.cos(a) * r2, Math.sin(a) * r2); ctx.stroke();
    }
    ctx.restore();
    // заголовок — первая строка поста
    const first = (plain(text).split('\n').find((l) => l.trim()) || 'Новый пост').trim();
    ctx.fillStyle = '#FFFFFF';
    ctx.font = '700 60px Unbounded, Inter, sans-serif';
    ctx.textBaseline = 'top';
    const words = first.split(/\s+/), lines = [];
    let line = '';
    words.forEach((w) => {
      const test = line ? line + ' ' + w : w;
      if (ctx.measureText(test).width > 780 && line) { lines.push(line); line = w; } else line = test;
    });
    if (line) lines.push(line);
    const shown = lines.slice(0, 4);
    if (lines.length > 4) shown[3] = shown[3].replace(/\s*\S*$/, '') + '…';
    const lh = 76, top = (H - shown.length * lh) / 2 - 20;
    shown.forEach((l, i) => ctx.fillText(l, 80, top + i * lh));
    ctx.font = '500 30px Inter, sans-serif';
    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    ctx.fillText(ch && ch.username ? '@' + ch.username : (ch ? ch.title : 'ПостМейкер AI'), 80, H - 100);
    if (asDataUrl) return cv.toDataURL('image/jpeg', 0.85);
    return new Promise((res) => cv.toBlob(res, 'image/jpeg', 0.9));
  }

  // ---------- Навигация ----------
  const TABS = ['home', 'planner', 'channels', 'profile'];
  let current = 'home';
  let lastTab = 'home';
  function go(name, opts = {}) {
    if (name === 'create' && current !== 'create') prepareCreate(opts);
    if (TABS.includes(name)) lastTab = name;
    current = name;
    $$('.screen').forEach((s) => s.classList.toggle('active', s.id === 'screen-' + name));
    $$('.nav [data-tab]').forEach((b) => b.classList.toggle('on', b.dataset.tab === name || (name === 'pricing' && b.dataset.tab === 'profile')));
    $('#nav').classList.toggle('hide', name === 'create');
    $('#actionbar').classList.toggle('show', name === 'create');
    window.scrollTo(0, 0);
    render(name);
    updateBackButton();
    updateClosingConfirm();
  }
  function back() {
    if ($('#sheet').classList.contains('open')) return closeSheet();
    if (current === 'create' || current === 'pricing') go(lastTab);
  }
  function updateBackButton() {
    if (!inTg || !tg.BackButton || !tgAtLeast('6.1')) return;
    const need = current === 'create' || current === 'pricing' || $('#sheet').classList.contains('open');
    if (need) tg.BackButton.show(); else tg.BackButton.hide();
  }
  function updateClosingConfirm() {
    if (!inTg || !tgAtLeast('6.2')) return;
    if (current === 'create' && $('#editor').value.trim()) tg.enableClosingConfirmation();
    else tg.disableClosingConfirmation();
  }
  function render(name) {
    ({ home: renderHome, planner: renderPlanner, channels: renderChannels, profile: renderProfile, pricing: renderPricing, create: renderCreate }[name] || (() => {}))();
  }

  // ---------- Шторка ----------
  function openSheet(html, onMount) {
    $('#sheet-body').innerHTML = html;
    $('#sheet').classList.add('open');
    document.body.style.overflow = 'hidden';
    if (onMount) onMount($('#sheet-body'));
    updateBackButton();
  }
  function closeSheet() {
    $('#sheet').classList.remove('open');
    document.body.style.overflow = '';
    updateBackButton();
  }

  // ---------- Общие куски разметки ----------
  const ICON_CHEV = '<svg class="chev" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>';
  const ICON_SPARK = (c) => `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="${c}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z"/></svg>`;
  const ICON_CHECK = (c) => `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="${c}" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>`;
  const ICON_STAR = '<svg width="16" height="16" viewBox="0 0 24 24" fill="#FFC266" aria-hidden="true"><path d="M12 2.5l2.9 6.1 6.6.8-4.9 4.6 1.3 6.6L12 17.3l-5.9 3.3 1.3-6.6-4.9-4.6 6.6-.8z"/></svg>';
  function chLabel(ch) { return ch ? (ch.username ? '@' + ch.username : ch.title) : 'канал не подключён'; }
  function postCard(p) {
    const t = TOPIC[p.topic] || TOPIC.own;
    const ch = state.channels.find((c) => c.id === p.channelId);
    const st = STATUS[p.status] || STATUS.draft;
    const when = p.status === 'published' ? p.publishedAt : (p.scheduledAt || p.createdAt);
    return `<button class="glass post-item" data-post="${p.id}">
      <span class="post-time" style="color:${t.color}">${fmtTime(when)}<small>${relDay(when)}</small></span>
      <span class="post-main">
        <span class="post-head"><span class="post-ch">${esc(chLabel(ch))}</span><span class="status ${st.cls}">${st.label}</span></span>
        <span class="post-text">${esc(plain(p.text).slice(0, 140))}</span>
      </span>
    </button>`;
  }
  function bindPostCards(root) {
    $$('[data-post]', root).forEach((b) => b.addEventListener('click', () => { haptic(); postActions(b.dataset.post); }));
  }

  // ---------- Главная ----------
  function renderHome() {
    $('#home-hello').textContent = `Привет, ${userName()}!`;
    const left = genLeft();
    $('#home-plan').textContent = `Тариф «${plan().name}» · ` + (left === Infinity ? 'безлимит AI' : `осталось ${left} AI-${plural(left, 'пост', 'поста', 'постов')} сегодня`);
    $('#home-pro').hidden = state.plan !== 'start';
    const weekAgo = addDays(new Date(), -7);
    const published = state.posts.filter((p) => p.status === 'published' && new Date(p.publishedAt) > weekAgo).length;
    const scheduled = state.posts.filter((p) => p.status === 'scheduled').length;
    const stats = [
      [published, plural(published, 'пост', 'поста', 'постов') + ' за неделю', '#35D0FF', 'planner'],
      [scheduled, 'в планах', '#9B7BFF', 'planner'],
      [state.channels.length, plural(state.channels.length, 'канал', 'канала', 'каналов'), '#3BE8B0', 'channels']
    ];
    $('#home-stats').innerHTML = stats.map(([n, c, col, to]) => `<button class="glass stat" data-go="${to}"><span class="bar" style="background:${col}"></span><span class="num">${n}</span><span class="cap">${c}</span></button>`).join('');
    const up = state.posts.filter((p) => p.status === 'scheduled').sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt)).slice(0, 3);
    $('#home-upcoming').innerHTML = up.length ? up.map(postCard).join('') :
      `<div class="glass empty">Пока нет запланированных постов<button class="btn-secondary" data-go="create">Создать первый пост</button></div>`;
    bindPostCards($('#home-upcoming'));
    const ideas = [0, 1, 2].map((i) => IDEAS[(state.ideasOffset * 3 + i) % IDEAS.length]);
    $('#home-ideas').innerHTML = ideas.map((idea, i) => {
      const t = TOPIC[idea.topic];
      return `<button class="idea" data-idea="${(state.ideasOffset * 3 + i) % IDEAS.length}" style="background: rgba(${t.rgb}, 0.12); border: 1px solid rgba(${t.rgb}, 0.45)">${ICON_SPARK(t.color)}<span style="flex:1">${esc(idea.text)}</span>${ICON_CHEV}</button>`;
    }).join('');
    $$('[data-idea]').forEach((b) => b.addEventListener('click', () => {
      const idea = IDEAS[+b.dataset.idea];
      haptic();
      go('create', { mode: 'ai', topic: idea.topic, text: idea.about });
      toast('Идея добавлена — нажмите «Сгенерировать»');
    }));
    bindGo($('#screen-home'));
  }

  // ---------- Планировщик ----------
  let plannerDay = dayKey();
  function renderPlanner() {
    const today = new Date();
    const scheduled = state.posts.filter((p) => p.status === 'scheduled').length;
    $('#planner-sub').textContent = `${MONTHS_NOM[today.getMonth()]} ${today.getFullYear()} · ${scheduled} ${plural(scheduled, 'пост', 'поста', 'постов')} в очереди`;
    const colorsByDay = {};
    state.posts.forEach((p) => {
      const when = p.scheduledAt || p.publishedAt || p.createdAt;
      const k = dayKey(new Date(when));
      if (!colorsByDay[k]) colorsByDay[k] = (TOPIC[p.topic] || TOPIC.own).color;
    });
    const days = Array.from({ length: 7 }, (_, i) => addDays(today, i));
    $('#week').innerHTML = days.map((d) => {
      const k = dayKey(d);
      return `<button class="day ${k === plannerDay ? 'on' : ''}" data-day="${k}" aria-pressed="${k === plannerDay}" aria-label="${WD_FULL[d.getDay()]}, ${d.getDate()} ${MONTHS[d.getMonth()]}">
        <span class="wd">${WD[d.getDay()]}</span><span class="dn">${d.getDate()}</span><span class="pip" style="background:${colorsByDay[k] || 'transparent'}"></span></button>`;
    }).join('');
    $$('#week [data-day]').forEach((b) => b.addEventListener('click', () => { plannerDay = b.dataset.day; haptic('select'); renderPlanner(); }));
    const auto = $('#auto-toggle');
    auto.classList.toggle('on', !!state.autoBest);
    auto.setAttribute('aria-pressed', String(!!state.autoBest));
    const sel = new Date(plannerDay + 'T12:00:00');
    $('#day-label').textContent = `${WD_FULL[sel.getDay()]}, ${sel.getDate()} ${MONTHS[sel.getMonth()]}`;
    const list = state.posts
      .filter((p) => p.status !== 'draft' && dayKey(new Date(p.scheduledAt || p.publishedAt || p.createdAt)) === plannerDay)
      .sort((a, b) => (a.scheduledAt || a.publishedAt).localeCompare(b.scheduledAt || b.publishedAt));
    const drafts = plannerDay === dayKey() ? state.posts.filter((p) => p.status === 'draft') : [];
    $('#day-posts').innerHTML = (list.length || drafts.length)
      ? list.map(postCard).join('') + (drafts.length ? `<span class="label" style="margin-top:6px">Черновики</span>` + drafts.map(postCard).join('') : '')
      : `<div class="glass empty">На этот день постов нет<button class="btn-secondary" id="plan-this-day">Запланировать пост</button></div>`;
    bindPostCards($('#day-posts'));
    const ptd = $('#plan-this-day');
    if (ptd) ptd.addEventListener('click', () => go('create', { planned: true, date: plannerDay }));
  }

  // ---------- Новый пост ----------
  const ed = { mode: 'ai', topic: 'biz', cover: 'none', planned: false, date: 'today', time: '18:00', generated: false, lastIdea: '', editingId: null };
  function defaultTime() {
    if (state.autoBest) return '18:00';
    const d = new Date(Date.now() + 60 * 60 * 1000);
    return `${pad(d.getHours())}:00`;
  }
  function prepareCreate(opts = {}) {
    Object.assign(ed, { mode: 'ai', topic: 'biz', cover: 'none', planned: false, date: 'today', time: defaultTime(), generated: false, lastIdea: '', editingId: null });
    $('#editor').value = '';
    if (opts.post) {
      const p = opts.post;
      Object.assign(ed, { mode: 'self', topic: p.topic || 'own', cover: p.cover || 'none', editingId: p.id });
      $('#editor').value = p.text;
      if (p.channelId) state.selectedChannel = p.channelId;
      if (p.scheduledAt) {
        const d = new Date(p.scheduledAt);
        Object.assign(ed, { planned: true, date: dayKey(d), time: `${pad(d.getHours())}:${pad(d.getMinutes())}` });
      }
    }
    if (opts.mode) ed.mode = opts.mode;
    if (opts.topic) ed.topic = opts.topic;
    if (opts.text != null) $('#editor').value = opts.text;
    if (opts.planned) { ed.planned = true; ed.date = opts.date || 'today'; }
    if (ed.planned && ed.date === 'today' && new Date(`${dayKey()}T${ed.time}`) <= new Date()) ed.date = 'tomorrow';
    $('#plan-time').value = ed.time;
  }
  function currentChannel() {
    let ch = state.channels.find((c) => c.id === state.selectedChannel);
    if (!ch && state.channels.length) { ch = state.channels[0]; state.selectedChannel = ch.id; }
    return ch || null;
  }
  function renderCreate() {
    $('#create-title').textContent = ed.editingId ? 'Редактирование' : 'Новый пост';
    const ch = currentChannel();
    $('#ch-name').textContent = ch ? chLabel(ch) : 'Подключите канал';
    $('#ch-avatar').textContent = ch ? (ch.title || '?').trim().charAt(0).toUpperCase() : '+';
    $$('#mode-seg [data-mode]').forEach((b) => { const on = b.dataset.mode === ed.mode; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
    $('#topic-chips').hidden = ed.mode !== 'ai';
    $('#topic-chips').innerHTML = TOPICS.map((t) => {
      const on = t.id === ed.topic;
      return `<button class="chip" data-topic="${t.id}" aria-pressed="${on}" style="${on ? `background: rgba(${t.rgb}, 0.22); border-color: ${t.color}; box-shadow: 0 0 22px rgba(${t.rgb}, 0.45)` : ''}"><span class="dot" style="background:${t.color}"></span>${t.label}</button>`;
    }).join('');
    $$('#topic-chips [data-topic]').forEach((b) => b.addEventListener('click', () => { ed.topic = b.dataset.topic; haptic('select'); renderCreate(); }));
    $('#editor').placeholder = ed.mode === 'ai'
      ? 'О чём пост? Например: открываем кофейню у метро, первую неделю скидки 20%. Потом нажмите «Сгенерировать»'
      : 'Напишите текст поста. Кнопка «Улучшить с AI» добавит абзацы, призыв и хештеги';
    $('#ai-label').textContent = ed.mode === 'self' ? 'Улучшить с AI' : (ed.generated ? 'Ещё вариант' : 'Сгенерировать');
    $('#cover-swatches').innerHTML = COVERS.map((c) => `<button class="swatch ${c.id === 'none' ? 'none' : ''} ${c.id === ed.cover ? 'on' : ''}" data-cover="${c.id}" aria-label="${c.name}" aria-pressed="${c.id === ed.cover}"><i style="${c.css ? 'background:' + c.css : ''}"></i></button>`).join('');
    $$('#cover-swatches [data-cover]').forEach((b) => b.addEventListener('click', () => { ed.cover = b.dataset.cover; haptic('select'); renderCreate(); }));
    const pt = $('#plan-toggle');
    pt.classList.toggle('on', ed.planned);
    pt.setAttribute('aria-pressed', String(ed.planned));
    $('#plan-body').hidden = !ed.planned;
    const isCustom = ed.date !== 'today' && ed.date !== 'tomorrow';
    $('#day-chips').innerHTML = `
      <button class="dchip ${ed.date === 'today' ? 'on' : ''}" data-date="today">Сегодня</button>
      <button class="dchip ${ed.date === 'tomorrow' ? 'on' : ''}" data-date="tomorrow">Завтра</button>
      <label class="dchip ${isCustom ? 'on' : ''}" style="display:inline-flex;align-items:center;padding:0 8px"><span class="sr-only">Другая дата</span><input type="date" id="plan-date" min="${dayKey()}" value="${isCustom ? ed.date : ''}"></label>`;
    $$('#day-chips [data-date]').forEach((b) => b.addEventListener('click', () => { ed.date = b.dataset.date; haptic('select'); renderCreate(); }));
    $('#plan-date').addEventListener('change', (e) => { if (e.target.value) { ed.date = e.target.value; renderCreate(); } });
    $('#send-label').textContent = ed.planned ? 'Запланировать' : 'Опубликовать';
    updateCounter();
  }
  function updateCounter() {
    const len = plain($('#editor').value).length;
    const limit = ed.cover !== 'none' ? 1024 : 4096;
    const el = $('#counter');
    el.textContent = `${len} / ${limit}`;
    el.classList.toggle('over', len > limit);
    el.title = ed.cover !== 'none' && len > 1024 ? 'С обложкой подпись до 1024 символов — текст уйдёт отдельным сообщением' : '';
  }
  function plannedDate() {
    const base = ed.date === 'today' ? dayKey() : ed.date === 'tomorrow' ? dayKey(addDays(new Date(), 1)) : ed.date;
    return new Date(`${base}T${$('#plan-time').value || '18:00'}:00`);
  }
  function insertText(str) {
    const ta = $('#editor');
    const s = ta.selectionStart ?? ta.value.length, e = ta.selectionEnd ?? ta.value.length;
    ta.setRangeText(str, s, e, 'end');
    ta.focus();
    onEditorInput();
  }
  function wrapSelection(before, after, placeholder) {
    const ta = $('#editor');
    const s = ta.selectionStart, e = ta.selectionEnd;
    const sel = ta.value.slice(s, e) || placeholder;
    ta.setRangeText(before + sel + after, s, e, 'end');
    ta.setSelectionRange(s + before.length, s + before.length + sel.length);
    ta.focus();
    onEditorInput();
  }
  function onEditorInput() { updateCounter(); updateClosingConfirm(); }

  async function onAiButton() {
    const ta = $('#editor');
    if (ed.mode === 'self') {
      if (!ta.value.trim()) { toast('Сначала напишите текст поста'); return; }
      ta.value = improvePost(ta.value, ed.topic);
      haptic('success');
      toast('Готово! Текст улучшен');
      onEditorInput();
      return;
    }
    if (genLeft() <= 0) {
      haptic('warning');
      if (await confirmBox('Бесплатные AI-посты на сегодня закончились. Посмотреть тариф «Про» с безлимитом?')) go('pricing');
      return;
    }
    if (!ed.generated) ed.lastIdea = plain(ta.value).trim();
    const btn = $('#ai-btn');
    btn.classList.add('loading');
    await new Promise((r) => setTimeout(r, 650));
    ta.value = generatePost(ed.lastIdea, ed.topic);
    btn.classList.remove('loading');
    ed.generated = true;
    state.usage.count = usage() + 1;
    save();
    haptic('success');
    const left = genLeft();
    toast(left === Infinity ? 'Пост готов! Можно отредактировать' : `Пост готов! Осталось сегодня: ${left}`);
    renderCreate();
    onEditorInput();
  }
  function storePost(fields) {
    const text = $('#editor').value.trim();
    const ch = currentChannel();
    let post = ed.editingId && state.posts.find((p) => p.id === ed.editingId);
    if (!post) { post = { id: uid(), createdAt: new Date().toISOString() }; state.posts.push(post); }
    Object.assign(post, { text, topic: ed.topic, cover: ed.cover, channelId: ch ? ch.id : null, scheduledAt: null, publishedAt: null, error: null }, fields);
    save();
    return post;
  }
  async function onDraft() {
    if (!$('#editor').value.trim()) { toast('Пустой пост нельзя сохранить'); return; }
    storePost({ status: 'draft' });
    haptic('success');
    toast('Черновик сохранён — он в «Планах»');
    $('#editor').value = '';
    go('planner');
  }
  async function onSend() {
    const text = $('#editor').value.trim();
    if (!text) { haptic('error'); toast('Напишите текст поста'); return; }
    if (plain(text).length > 4096) { haptic('error'); toast('Слишком длинный текст — максимум 4096 символов'); return; }
    const ch = currentChannel();
    if (!ch) {
      if (await confirmBox('Чтобы публиковать, подключите свой канал. Перейти к подключению?')) go('channels');
      return;
    }
    if (ed.planned) {
      const at = plannedDate();
      if (isNaN(at) || at <= new Date()) { haptic('error'); toast('Выберите время в будущем'); return; }
      storePost({ status: 'scheduled', scheduledAt: at.toISOString() });
      haptic('success');
      toast(`Запланировано: ${relDay(at.toISOString())} в ${fmtTime(at.toISOString())}`);
      plannerDay = dayKey(at);
      $('#editor').value = '';
      go('planner');
      return;
    }
    const btn = $('#send-btn');
    btn.classList.add('loading');
    try {
      await publishPost({ text, cover: ed.cover, channelId: ch.id });
      storePost({ status: 'published', publishedAt: new Date().toISOString() });
      haptic('success');
      toast(`Опубликовано в ${chLabel(ch)}`);
      $('#editor').value = '';
      go('home');
    } catch (e) {
      haptic('error');
      alertBox('Не получилось опубликовать.\n\n' + e.message);
    } finally {
      btn.classList.remove('loading');
    }
  }
  function openChannelPicker() {
    if (!state.channels.length) {
      confirmBox('Каналов пока нет. Подключить канал?').then((ok) => ok && go('channels'));
      return;
    }
    openSheet(`<span class="h3" id="sheet-title">Куда публикуем</span>
      ${state.channels.map((c, i) => `<button class="sheet-btn" data-pick="${esc(c.id)}"><span class="avatar-sm" style="background:${AVATAR_GRADS[i % 4]}">${esc((c.title || '?').charAt(0).toUpperCase())}</span><span style="flex:1">${esc(chLabel(c))}</span>${c.id === state.selectedChannel ? ICON_CHECK('#3BE8B0') : ''}</button>`).join('')}
      <button class="sheet-btn" data-add><span class="avatar-sm" style="background:rgba(255,255,255,0.1);color:#fff">+</span>Подключить ещё канал</button>`, (root) => {
      $$('[data-pick]', root).forEach((b) => b.addEventListener('click', () => { state.selectedChannel = b.dataset.pick; save(); haptic('select'); closeSheet(); renderCreate(); }));
      $('[data-add]', root).addEventListener('click', () => { closeSheet(); go('channels'); });
    });
  }
  async function openPreview() {
    const text = $('#editor').value.trim();
    if (!text) { toast('Пока нечего показывать — напишите текст'); return; }
    const ch = currentChannel();
    let img = '';
    if (ed.cover !== 'none') img = `<img src="${await makeCover(ed.cover, text, ch, true)}" alt="Обложка поста">`;
    openSheet(`<span class="h3" id="sheet-title">Так пост увидят подписчики</span>
      <div class="preview">
        <div class="row"><span class="avatar-sm">${esc(ch ? (ch.title || '?').charAt(0).toUpperCase() : 'К')}</span><b>${esc(ch ? ch.title : 'Ваш канал')}</b></div>
        ${img}<div class="txt">${toTgHtml(text)}</div>
      </div>
      <button class="btn-secondary" data-close-sheet style="width:100%">Закрыть</button>`, (root) => {
      $$('.txt a', root).forEach((a) => a.addEventListener('click', (e) => e.preventDefault()));
      $('[data-close-sheet]', root).addEventListener('click', closeSheet);
    });
  }
  function openLinkSheet() {
    const ta = $('#editor');
    const selected = ta.value.slice(ta.selectionStart, ta.selectionEnd);
    const s = ta.selectionStart, e = ta.selectionEnd;
    openSheet(`<span class="h3" id="sheet-title">Вставить ссылку</span>
      <div class="field"><label for="lnk-text">Текст ссылки</label><input id="lnk-text" class="input" value="${esc(selected)}" placeholder="Например: наш сайт"></div>
      <div class="field"><label for="lnk-url">Адрес</label><input id="lnk-url" class="input" type="url" inputmode="url" placeholder="https://" autocapitalize="off"></div>
      <button class="btn-primary shine" id="lnk-ok">Вставить</button>`, (root) => {
      $('#lnk-ok', root).addEventListener('click', () => {
        let url = $('#lnk-url', root).value.trim();
        const txt = $('#lnk-text', root).value.trim() || url;
        if (!url) { toast('Введите адрес ссылки'); return; }
        if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
        closeSheet();
        ta.setSelectionRange(s, e);
        insertText(`<a href="${url.replace(/"/g, '%22')}">${txt}</a>`);
      });
    });
  }

  // ---------- Действия с постом ----------
  function postActions(id) {
    const p = state.posts.find((x) => x.id === id);
    if (!p) return;
    const st = STATUS[p.status] || STATUS.draft;
    const canSend = p.status !== 'published';
    openSheet(`<div class="row-between"><span class="h3" id="sheet-title">Пост</span><span class="status ${st.cls}">${st.label}</span></div>
      ${p.error ? `<span class="hint" style="color:#FFB3CF">${esc(p.error)}</span>` : ''}
      <div class="preview"><div class="txt">${toTgHtml(p.text)}</div></div>
      ${canSend ? `<button class="sheet-btn" data-act="send">${ICON_SPARK('#3BE8B0')}Опубликовать сейчас</button>` : ''}
      ${canSend ? `<button class="sheet-btn" data-act="edit">${ICON_SPARK('#8FD8FF')}Редактировать</button>` : ''}
      <button class="sheet-btn" data-act="copy">${ICON_SPARK('#B9A4FF')}Скопировать текст</button>
      <button class="sheet-btn" data-act="dup">${ICON_SPARK('#FFC266')}Создать похожий</button>
      <button class="sheet-btn danger" data-act="del">${ICON_SPARK('#FF8DBF')}Удалить</button>`, (root) => {
      $$('.txt a', root).forEach((a) => a.addEventListener('click', (e) => e.preventDefault()));
      $$('[data-act]', root).forEach((b) => b.addEventListener('click', async () => {
        const act = b.dataset.act;
        if (act === 'send') {
          b.classList.add('loading');
          try {
            await publishPost(p);
            Object.assign(p, { status: 'published', publishedAt: new Date().toISOString(), scheduledAt: null, error: null });
            save(); haptic('success'); closeSheet(); toast('Опубликовано!'); render(current);
          } catch (e) { b.classList.remove('loading'); haptic('error'); alertBox('Не получилось опубликовать.\n\n' + e.message); }
        } else if (act === 'edit') {
          closeSheet(); go('create', { post: p });
        } else if (act === 'copy') {
          try { await navigator.clipboard.writeText(plain(p.text)); toast('Текст скопирован'); } catch (e) { toast('Не удалось скопировать'); }
          haptic();
        } else if (act === 'dup') {
          closeSheet(); go('create', { mode: 'self', topic: p.topic, text: p.text });
        } else if (act === 'del') {
          if (await confirmBox('Удалить этот пост? Его нельзя будет вернуть.')) {
            state.posts = state.posts.filter((x) => x.id !== p.id);
            save(); haptic('success'); closeSheet(); toast('Пост удалён'); render(current);
          }
        }
      }));
    });
  }

  // ---------- Автоотправка запланированных ----------
  let sending = false;
  async function runScheduler() {
    if (sending) return;
    const due = state.posts.filter((p) => p.status === 'scheduled' && new Date(p.scheduledAt) <= new Date());
    if (!due.length) return;
    sending = true;
    for (const p of due) {
      try {
        await publishPost(p);
        Object.assign(p, { status: 'published', publishedAt: new Date().toISOString(), error: null });
        if (state.notif) toast(`Запланированный пост опубликован в ${chLabel(state.channels.find((c) => c.id === p.channelId))}`);
        haptic('success');
      } catch (e) {
        Object.assign(p, { status: 'failed', error: e.message });
        if (state.notif) toast('Не удалось отправить запланированный пост — откройте «Планы»');
      }
      save();
    }
    sending = false;
    if (current !== 'create') render(current);
  }

  // ---------- Каналы ----------
  function renderChannels() {
    $('#channel-list').innerHTML = state.channels.length
      ? state.channels.map((c, i) => `<div class="glass ch-item">
          <span class="avatar-md" style="background:${AVATAR_GRADS[i % 4]}">${esc((c.title || '?').charAt(0).toUpperCase())}</span>
          <span class="ch-meta"><b>${esc(chLabel(c))}</b><span>${esc(c.title)} · бот @${esc(c.bot)}</span></span>
          <span class="ok-pill"><span class="dot" style="background:#3BE8B0;width:6px;height:6px"></span>Подключён</span>
          <button class="more-btn" data-ch="${esc(c.id)}" aria-label="Действия с каналом ${esc(chLabel(c))}"><svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg></button>
        </div>`).join('')
      : `<div class="glass empty">Каналов пока нет — подключите первый ниже</div>`;
    $$('[data-ch]').forEach((b) => b.addEventListener('click', () => channelActions(b.dataset.ch)));
  }
  function channelActions(id) {
    const c = state.channels.find((x) => x.id === id);
    if (!c) return;
    openSheet(`<span class="h3" id="sheet-title">${esc(chLabel(c))}</span>
      <button class="sheet-btn" data-a="test">${ICON_SPARK('#3BE8B0')}Отправить тестовое сообщение</button>
      <button class="sheet-btn" data-a="open">${ICON_SPARK('#8FD8FF')}Открыть канал</button>
      <button class="sheet-btn danger" data-a="del">${ICON_SPARK('#FF8DBF')}Отключить канал</button>`, (root) => {
      $$('[data-a]', root).forEach((b) => b.addEventListener('click', async () => {
        if (b.dataset.a === 'test') {
          b.classList.add('loading');
          try {
            await tgCall(c.token, 'sendMessage', { chat_id: c.id, text: '✅ ПостМейкер AI подключён к каналу. Это тестовое сообщение — его можно удалить.' });
            haptic('success'); closeSheet(); toast('Тестовое сообщение отправлено');
          } catch (e) { b.classList.remove('loading'); haptic('error'); alertBox(e.message); }
        } else if (b.dataset.a === 'open') {
          if (c.username) openTgLink('https://t.me/' + c.username); else toast('У приватного канала нет публичной ссылки');
        } else if (await confirmBox(`Отключить ${chLabel(c)}? Запланированные посты в этот канал не отправятся.`)) {
          state.channels = state.channels.filter((x) => x.id !== c.id);
          if (state.selectedChannel === c.id) state.selectedChannel = null;
          save(); haptic('success'); closeSheet(); toast('Канал отключён'); renderChannels();
        }
      }));
    });
  }
  async function onConnect() {
    const token = $('#tok').value.trim();
    let chat = $('#chan').value.trim();
    if (!/^\d{5,}:[\w-]{20,}$/.test(token)) { haptic('error'); toast('Похоже, токен неполный. Скопируйте его целиком из @BotFather'); return; }
    if (!chat) { haptic('error'); toast('Укажите канал, например @my_channel'); return; }
    chat = chat.replace(/^https?:\/\/t\.me\//i, '').replace(/^t\.me\//i, '');
    if (!/^-100\d+$/.test(chat) && !chat.startsWith('@')) chat = '@' + chat;
    if (state.channels.length >= plan().channels) {
      haptic('warning');
      if (await confirmBox(`На тарифе «${plan().name}» можно подключить ${plan().channels} ${plural(plan().channels, 'канал', 'канала', 'каналов')}. Посмотреть тарифы?`)) go('pricing');
      return;
    }
    const btn = $('#connect-btn');
    btn.classList.add('loading');
    try {
      const me = await tgCall(token, 'getMe');
      const info = await tgCall(token, 'getChat', { chat_id: chat });
      if (info.type !== 'channel' && info.type !== 'supergroup' && info.type !== 'group') throw new Error('Это не канал. Укажите имя канала.');
      const member = await tgCall(token, 'getChatMember', { chat_id: info.id, user_id: me.id });
      if (member.status !== 'administrator' && member.status !== 'creator') throw new Error(`Бот @${me.username} не администратор канала. Добавьте его в администраторы с правом публикации.`);
      if (info.type === 'channel' && member.can_post_messages === false) throw new Error('У бота нет права публиковать сообщения. Включите его в настройках администратора.');
      const id = String(info.id);
      const ch = { id, title: info.title || chat, username: info.username || '', token, bot: me.username };
      const i = state.channels.findIndex((c) => c.id === id);
      if (i >= 0) state.channels[i] = ch; else state.channels.push(ch);
      state.selectedChannel = id;
      save();
      $('#tok').value = ''; $('#chan').value = '';
      haptic('success');
      toast(`Канал ${chLabel(ch)} подключён!`);
      renderChannels();
    } catch (e) {
      haptic('error');
      alertBox('Не получилось подключить канал.\n\n' + e.message);
    } finally {
      btn.classList.remove('loading');
    }
  }

  // ---------- Тарифы ----------
  let period = 'month';
  let chosenPlan = null;
  function renderPricing() {
    if (!chosenPlan) chosenPlan = state.plan === 'start' ? 'pro' : state.plan;
    $$('#period-seg [data-period]').forEach((b) => { const on = b.dataset.period === period; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
    $('#plans').innerHTML = Object.values(PLANS).map((p) => {
      const on = p.id === chosenPlan;
      const price = (period === 'year' ? p.year : p.month).toLocaleString('ru-RU');
      const per = p.month === 0 ? 'навсегда' : period === 'year' ? '/ год' : '/ мес';
      return `<button class="glass plan ${on ? 'on' : ''}" data-plan="${p.id}" aria-pressed="${on}" style="${on ? `background: rgba(${p.rgb}, 0.16); border-color: ${p.color}; box-shadow: 0 0 32px rgba(${p.rgb}, 0.35)` : ''}">
        <span class="plan-head">
          <span class="row" style="gap:8px"><span class="dot" style="background:${p.color};width:10px;height:10px;border-radius:5px"></span><span class="plan-name">${p.name}</span>${p.popular ? '<span class="badge grad">Популярный</span>' : ''}</span>
          <span class="plan-price"><b>${price}</b>${ICON_STAR}<span>${per}</span></span>
        </span>
        ${state.plan === p.id ? '<span class="current">Ваш текущий тариф</span>' : ''}
        <span class="stack" style="gap:6px">${p.features.map((f) => `<span class="feat">${ICON_CHECK(p.color)}${f}</span>`).join('')}</span>
      </button>`;
    }).join('');
    $$('#plans [data-plan]').forEach((b) => b.addEventListener('click', () => { chosenPlan = b.dataset.plan; haptic('select'); renderPricing(); }));
    const sel = PLANS[chosenPlan];
    const btn = $('#buy-btn');
    btn.disabled = sel.id === state.plan;
    btn.innerHTML = sel.id === state.plan ? 'Это ваш тариф'
      : sel.month === 0 ? 'Перейти на «Старт»'
      : `${ICON_STAR.replace('#FFC266', 'currentColor')} Оформить «${sel.name}» за ${(period === 'year' ? sel.year : sel.month).toLocaleString('ru-RU')}`;
  }
  async function onBuy() {
    const sel = PLANS[chosenPlan];
    if (!sel || sel.id === state.plan) return;
    const msg = sel.month === 0
      ? 'Перейти на бесплатный тариф «Старт»?'
      : `Тестовый режим: звёзды не спишутся. Включить тариф «${sel.name}» бесплатно, чтобы попробовать?`;
    if (!(await confirmBox(msg))) return;
    state.plan = sel.id;
    save();
    haptic('success');
    toast(`Тариф «${sel.name}» включён`);
    renderPricing();
  }

  // ---------- Профиль ----------
  function streakInfo() {
    const days = new Set(state.posts.filter((p) => p.status !== 'draft').map((p) => dayKey(new Date(p.publishedAt || p.scheduledAt || p.createdAt))));
    let n = 0, d = new Date();
    if (!days.has(dayKey(d))) d = addDays(d, -1);
    while (days.has(dayKey(d))) { n++; d = addDays(d, -1); }
    const last7 = Array.from({ length: 7 }, (_, i) => days.has(dayKey(addDays(new Date(), i - 6))));
    return { n, last7 };
  }
  function renderProfile() {
    const name = userName();
    $('#profile-name').textContent = name;
    const u = inTg && tg.initDataUnsafe && tg.initDataUnsafe.user;
    const av = $('#avatar');
    if (u && u.photo_url) av.innerHTML = `<img src="${esc(u.photo_url)}" alt="">`;
    else av.textContent = name.charAt(0).toUpperCase();
    $('#profile-sub').textContent = `Тариф «${plan().name}» · ${state.channels.length} ${plural(state.channels.length, 'канал', 'канала', 'каналов')}`;
    const pro = state.plan !== 'start';
    $('#premium-title').textContent = pro ? `У вас «${plan().name}»` : 'ПостМейкер Про';
    $('#premium-sub').textContent = pro ? 'Безлимит AI включён · управлять тарифом' : 'Безлимит AI, 5 каналов, обложки';
    const used = usage();
    if (plan().daily === Infinity) {
      $('#usage-num').innerHTML = `${used}<span style="color:#8A90B2"> / ∞</span>`;
      $('#usage-bar').style.gridTemplateColumns = '1fr';
      $('#usage-bar').innerHTML = '<span style="background:linear-gradient(90deg,#35D0FF,#9B7BFF,#FF6FAE)"></span>';
    } else {
      const lim = plan().daily, cols = ['#35D0FF', '#9B7BFF', '#FF6FAE'];
      $('#usage-num').innerHTML = `${Math.max(0, lim - used)}<span style="color:#8A90B2">/${lim}</span>`;
      $('#usage-bar').style.gridTemplateColumns = `repeat(${lim}, minmax(0, 1fr))`;
      $('#usage-bar').innerHTML = Array.from({ length: lim }, (_, i) => `<span style="background:${i < lim - used ? cols[i % 3] : 'rgba(255,255,255,0.16)'}"></span>`).join('');
    }
    const s = streakInfo();
    $('#streak-num').textContent = s.n;
    $('#streak-word').textContent = plural(s.n, 'день подряд', 'дня подряд', 'дней подряд');
    $('#streak-bar').innerHTML = s.last7.map((on) => `<span style="background:${on ? '#FFB547' : 'rgba(255,255,255,0.16)'}"></span>`).join('');
    const weekPub = state.posts.filter((p) => p.status === 'published' && new Date(p.publishedAt) > addDays(new Date(), -7)).length;
    $('#an-week').textContent = weekPub ? `${weekPub} за 7 дн.` : '';
    const tones = { friendly: 'дружелюбный', pro: 'деловой', bold: 'дерзкий' };
    $('#brand-sub').textContent = `Стиль: ${tones[state.brand.tone]}`;
    $('#tpl-count').textContent = TEMPLATES.length;
    const nt = $('#notif-toggle');
    nt.classList.toggle('on', !!state.notif);
    nt.setAttribute('aria-pressed', String(!!state.notif));
    bindGo($('#screen-profile'));
  }
  function openAnalytics() {
    const total = state.posts.length;
    const by = (st) => state.posts.filter((p) => p.status === st).length;
    const topicCounts = TOPICS.map((t) => ({ t, n: state.posts.filter((p) => p.topic === t.id).length }));
    const max = Math.max(1, ...topicCounts.map((x) => x.n));
    const wdCounts = [0, 0, 0, 0, 0, 0, 0];
    state.posts.filter((p) => p.status === 'published').forEach((p) => wdCounts[new Date(p.publishedAt).getDay()]++);
    const bestWd = wdCounts.some(Boolean) ? WD_FULL[wdCounts.indexOf(Math.max(...wdCounts))] : '—';
    openSheet(`<span class="h3" id="sheet-title">Аналитика</span>
      <div class="stats">
        <div class="glass stat"><span class="bar" style="background:#3BE8B0"></span><span class="num">${by('published')}</span><span class="cap">опубликовано</span></div>
        <div class="glass stat"><span class="bar" style="background:#9B7BFF"></span><span class="num">${by('scheduled')}</span><span class="cap">в планах</span></div>
        <div class="glass stat"><span class="bar" style="background:#FFB547"></span><span class="num">${by('draft')}</span><span class="cap">черновики</span></div>
      </div>
      <span class="label">Темы постов</span>
      <div class="bars">${topicCounts.map(({ t, n }) => `<div class="bar-row"><span>${t.label}</span><span class="bar-track"><span class="bar-fill" style="display:block;width:${(n / max) * 100}%;background:${t.color}"></span></span><span class="mono">${n}</span></div>`).join('')}</div>
      <div class="glass" style="padding:12px 14px;display:flex;justify-content:space-between"><span>Самый активный день</span><b>${bestWd}</b></div>
      <div class="glass" style="padding:12px 14px;display:flex;justify-content:space-between"><span>Всего постов</span><b class="mono">${total}</b></div>
      <p class="note">Просмотры и реакции из канала появятся, когда подключим сервер.</p>`);
  }
  function openBrand() {
    const b = state.brand;
    const seg = (key, items) => `<div class="seg seg-3">${items.map(([v, l]) => `<button data-k="${key}" data-v="${v}" class="${b[key] === v ? 'on' : ''}" aria-pressed="${b[key] === v}">${l}</button>`).join('')}</div>`;
    openSheet(`<span class="h3" id="sheet-title">Голос бренда</span>
      <span class="sub">AI будет писать посты в этом стиле — как будто их пишете вы</span>
      <span class="label">Тон</span>${seg('tone', [['friendly', 'Дружелюбный'], ['pro', 'Деловой'], ['bold', 'Дерзкий']])}
      <span class="label">Длина постов</span>${seg('length', [['short', 'Короткие'], ['mid', 'Средние'], ['long', 'Длинные']])}
      <div class="glass" style="overflow:hidden">
        <button class="toggle-row ${b.emoji ? 'on' : ''}" data-flip="emoji" aria-pressed="${b.emoji}"><span>Добавлять эмодзи</span><span class="switch"></span></button>
        <button class="toggle-row ${b.hashtags ? 'on' : ''}" data-flip="hashtags" aria-pressed="${b.hashtags}" style="border-top:1px solid rgba(255,255,255,0.07)"><span>Добавлять хештеги</span><span class="switch"></span></button>
      </div>
      <div class="field"><label for="sig">Подпись в конце поста</label><input id="sig" class="input" maxlength="80" value="${esc(b.signature)}" placeholder="Например: — Команда кофейни «Утро»"></div>
      <button class="btn-primary shine" data-close-sheet>Сохранить</button>`, (root) => {
      $$('[data-k]', root).forEach((btn) => btn.addEventListener('click', () => { b[btn.dataset.k] = btn.dataset.v; save(); haptic('select'); openBrand(); }));
      $$('[data-flip]', root).forEach((btn) => btn.addEventListener('click', () => { b[btn.dataset.flip] = !b[btn.dataset.flip]; save(); haptic('select'); openBrand(); }));
      $('#sig', root).addEventListener('input', (e) => { b.signature = e.target.value.trim(); save(); });
      $('[data-close-sheet]', root).addEventListener('click', () => { closeSheet(); toast('Голос бренда сохранён'); renderProfile(); });
    });
  }
  function openTemplates() {
    openSheet(`<span class="h3" id="sheet-title">Шаблоны постов</span>
      <span class="sub">Выберите шаблон и замените текст в [скобках] на свой</span>
      ${TEMPLATES.map((t, i) => `<button class="tpl" data-tpl="${i}"><b>${esc(t.title)}</b><span>${esc(t.text.replace(/\n+/g, ' '))}</span></button>`).join('')}`, (root) => {
      $$('[data-tpl]', root).forEach((b) => b.addEventListener('click', () => {
        haptic(); closeSheet();
        go('create', { mode: 'self', topic: 'own', text: TEMPLATES[+b.dataset.tpl].text });
        toast('Шаблон вставлен — замените текст в [скобках]');
      }));
    });
  }
  function openSettings() {
    openSheet(`<span class="h3" id="sheet-title">Настройки и помощь</span>
      <div class="glass" style="padding:14px;display:flex;flex-direction:column;gap:8px">
        <b>Как подключить канал</b>
        <span class="step"><i style="background:var(--cyan)">1</i>В @BotFather отправьте /newbot и получите токен</span>
        <span class="step"><i style="background:var(--violet)">2</i>Канал → Администраторы → добавьте бота</span>
        <span class="step"><i style="background:var(--pink)">3</i>Вкладка «Каналы» → токен и @имя канала</span>
      </div>
      <div class="glass" style="padding:14px;display:flex;flex-direction:column;gap:6px">
        <b>Где хранятся данные</b>
        <span class="sub">Посты, каналы и токены хранятся только на этом устройстве. Если удалить данные Telegram или зайти с другого телефона, их нужно будет подключить заново.</span>
      </div>
      <button class="sheet-btn" data-s="botfather">${ICON_SPARK('#8FD8FF')}Открыть @BotFather</button>
      <button class="sheet-btn danger" data-s="reset">${ICON_SPARK('#FF8DBF')}Удалить все данные</button>
      <p class="note" style="text-align:center">ПостМейкер AI · версия 1.0 · тестовый режим</p>`, (root) => {
      $('[data-s="botfather"]', root).addEventListener('click', () => openTgLink('https://t.me/BotFather'));
      $('[data-s="reset"]', root).addEventListener('click', async () => {
        if (await confirmBox('Удалить все посты, каналы и настройки с этого устройства? Это нельзя отменить.')) {
          localStorage.removeItem(KEY);
          state = defaultState();
          save(); haptic('success'); closeSheet(); toast('Все данные удалены'); go('home');
        }
      });
    });
  }
  function invite() {
    const link = APP_LINK || location.href.split('#')[0];
    const text = 'Пишу посты для Telegram-канала с AI за пару секунд — попробуй ПостМейкер AI';
    haptic();
    openTgLink(`https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent(text)}`);
  }

  // ---------- Привязка событий ----------
  function bindGo(root) {
    $$('[data-go]', root).forEach((b) => {
      if (b._bound) return;
      b._bound = true;
      b.addEventListener('click', () => { haptic(); go(b.dataset.go); });
    });
  }
  function bindStatic() {
    $$('.nav [data-tab]').forEach((b) => b.addEventListener('click', () => { haptic('select'); go(b.dataset.tab); }));
    $('#fab').addEventListener('click', () => { haptic('medium'); go('create'); });
    $$('[data-back]').forEach((b) => b.addEventListener('click', back));
    $('[data-close-sheet]').addEventListener('click', closeSheet);
    bindGo(document);

    $('#ideas-refresh').addEventListener('click', () => { state.ideasOffset = (state.ideasOffset + 1) % Math.ceil(IDEAS.length / 3); save(); haptic('select'); renderHome(); });
    $('#auto-toggle').addEventListener('click', () => { state.autoBest = !state.autoBest; save(); haptic('select'); renderPlanner(); toast(state.autoBest ? 'Новые посты будут на 18:00' : 'Время по умолчанию — через час'); });

    $('#pick-channel').addEventListener('click', openChannelPicker);
    $$('#mode-seg [data-mode]').forEach((b) => b.addEventListener('click', () => { ed.mode = b.dataset.mode; haptic('select'); renderCreate(); }));
    $('#editor').addEventListener('input', onEditorInput);
    $('#emoji-row').innerHTML = EMOJIS.map(([e, n]) => `<button data-emoji="${e}" aria-label="Вставить эмодзи ${n}">${e}</button>`).join('');
    $$('#emoji-row [data-emoji]').forEach((b) => b.addEventListener('click', () => { haptic('select'); insertText(b.dataset.emoji); }));
    $$('.toolbar [data-fmt]').forEach((b) => b.addEventListener('click', () => {
      haptic('select');
      if (b.dataset.fmt === 'b') wrapSelection('<b>', '</b>', 'жирный текст');
      else if (b.dataset.fmt === 'i') wrapSelection('<i>', '</i>', 'курсив');
      else openLinkSheet();
    }));
    $('#preview-btn').addEventListener('click', () => { haptic(); openPreview(); });
    $('#ai-btn').addEventListener('click', onAiButton);
    $('#plan-toggle').addEventListener('click', () => {
      ed.planned = !ed.planned;
      if (ed.planned && ed.date === 'today' && plannedDate() <= new Date()) ed.date = 'tomorrow';
      haptic('select'); renderCreate();
    });
    $('#plan-time').addEventListener('change', (e) => { ed.time = e.target.value; });
    $('#draft-btn').addEventListener('click', onDraft);
    $('#send-btn').addEventListener('click', onSend);

    $('#connect-btn').addEventListener('click', onConnect);
    $('#open-botfather').addEventListener('click', () => openTgLink('https://t.me/BotFather'));

    $$('#period-seg [data-period]').forEach((b) => b.addEventListener('click', () => { period = b.dataset.period; haptic('select'); renderPricing(); }));
    $('#buy-btn').addEventListener('click', onBuy);

    $$('[data-sheet]').forEach((b) => b.addEventListener('click', () => {
      haptic();
      ({ analytics: openAnalytics, brand: openBrand, templates: openTemplates, settings: openSettings })[b.dataset.sheet]();
    }));
    $('#invite-btn').addEventListener('click', invite);
    $('#notif-toggle').addEventListener('click', () => { state.notif = !state.notif; save(); haptic('select'); renderProfile(); });
  }

  function fillDigits() {
    const make = (gen, n = 30) => { const a = Array.from({ length: n }, gen); return a.concat(a).join('\n'); };
    $('#digits1').textContent = make(() => pad(Math.floor(Math.random() * 100)));
    $('#digits2').textContent = make(() => Math.floor(Math.random() * 256).toString(16).toUpperCase().padStart(2, '0'));
    $('#digits3').textContent = make(() => (Math.random() > 0.5 ? '1' : '0'));
  }

  // ---------- Запуск ----------
  function init() {
    if (inTg) {
      document.body.classList.add('in-tg');
      try {
        tg.ready();
        tg.expand();
        if (tgAtLeast('6.1')) { tg.setHeaderColor('#070B18'); tg.setBackgroundColor('#070B18'); }
        if (tgAtLeast('7.10') && tg.setBottomBarColor) tg.setBottomBarColor('#070B18');
        if (tgAtLeast('7.7')) tg.disableVerticalSwipes();
        if (tgAtLeast('6.1')) tg.BackButton.onClick(back);
      } catch (e) { /* старая версия Telegram */ }
    }
    fillDigits();
    bindStatic();
    go('home');
    runScheduler();
    setInterval(runScheduler, 20000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) runScheduler(); });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
