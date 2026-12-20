/* ПостМейкер AI — логика мини-приложения Telegram.
   Данные хранит сервер (src/worker.js): посты, каналы, тариф, переписка с AI.
   Посты публикует наш бот — сам и по расписанию. */
(() => {
  'use strict';

  // ---------- Telegram ----------
  const tg = window.Telegram && window.Telegram.WebApp ? window.Telegram.WebApp : null;
  const inTg = !!(tg && tg.initData);
  const tgAtLeast = (v) => inTg && typeof tg.isVersionAtLeast === 'function' && tg.isVersionAtLeast(v);

  function haptic(kind) {
    if (!tgAtLeast('6.1') || !tg.HapticFeedback) return;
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
  const plain = (t) => String(t || '').replace(/<\/?(b|i|u|s|a)(\s[^>]*)?>/g, '');
  const pad = (n) => String(n).padStart(2, '0');
  const dayKey = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
  const fmtTime = (ms) => { const d = new Date(ms); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
  const WD = ['Вс', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];
  const WD_FULL = ['Воскресенье', 'Понедельник', 'Вторник', 'Среда', 'Четверг', 'Пятница', 'Суббота'];
  const MONTHS = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
  const MONTHS_NOM = ['Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь', 'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'];
  function relDay(ms) {
    const k = dayKey(new Date(ms));
    if (k === dayKey()) return 'сегодня';
    if (k === dayKey(addDays(new Date(), 1))) return 'завтра';
    if (k === dayKey(addDays(new Date(), -1))) return 'вчера';
    const d = new Date(ms);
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
    toastTimer = setTimeout(() => el.classList.remove('show'), 2800);
  }

  // ---------- Сервер ----------
  const TZ = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch (e) { return ''; } })();
  async function api(path, opts = {}) {
    let res;
    try {
      res = await fetch('/api' + path, {
        method: opts.method || 'GET',
        headers: {
          'Content-Type': 'application/json',
          'X-Init-Data': inTg ? tg.initData : '',
          'X-TZ-Offset': String(-new Date().getTimezoneOffset()),
          'X-TZ': TZ
        },
        body: opts.body ? JSON.stringify(opts.body) : undefined
      });
    } catch (e) {
      throw new Error('Нет связи с сервером. Проверьте интернет.');
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || 'Ошибка сервера');
      err.code = data.code;
      throw err;
    }
    return data;
  }

  // ---------- Данные ----------
  const TOPICS = [
    { id: 'biz', label: 'Бизнес', color: '#35D0FF', rgb: '53, 208, 255' },
    { id: 'motiv', label: 'Мотивация', color: '#FFB547', rgb: '255, 181, 71' },
    { id: 'fun', label: 'Юмор', color: '#FF6FAE', rgb: '255, 111, 174' },
    { id: 'news', label: 'Новости', color: '#3BE8B0', rgb: '59, 232, 176' },
    { id: 'own', label: 'Своя тема', color: '#9B7BFF', rgb: '155, 123, 255' }
  ];
  const TOPIC = Object.fromEntries(TOPICS.map((t) => [t.id, t]));
  const IDEAS = [
    { text: 'Пост-знакомство с командой', topic: 'biz', about: 'знакомим подписчиков с нашей командой' },
    { text: '5 фактов о вашем продукте', topic: 'biz', about: '5 интересных фактов о нашем продукте' },
    { text: 'Опрос для подписчиков', topic: 'own', about: 'хотим узнать мнение подписчиков' },
    { text: 'Мотивация на неделю', topic: 'motiv', about: 'новая неделя — новые возможности' },
    { text: 'Закулисье: как мы работаем', topic: 'biz', about: 'показываем, как всё устроено изнутри' },
    { text: 'Смешная история из жизни', topic: 'fun', about: 'забавная история, которая с нами случилась' },
    { text: 'Главные новости недели', topic: 'news', about: 'итоги недели в одном посте' },
    { text: 'Ответы на частые вопросы', topic: 'own', about: 'отвечаем на самые частые вопросы подписчиков' },
    { text: 'Акция для подписчиков', topic: 'biz', about: 'специальное предложение только для подписчиков канала' },
    { text: 'Полезный совет дня', topic: 'own', about: 'полезный совет по теме канала' },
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
  const CHAT_SUGGEST = [
    'Напиши пост про наши новинки и опубликуй завтра в 10:00',
    'Придумай 3 идеи постов на эту неделю',
    'Составь план постов на неделю и запланируй их на 18:00',
    'Что у меня запланировано?'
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
    start: { id: 'start', name: 'Старт', color: '#3BE8B0', rgb: '59, 232, 176', month: 0, year: 0, features: ['3 AI-запроса в день', '1 канал', 'Автопубликация по расписанию'] },
    pro: { id: 'pro', name: 'Про', color: '#B9A4FF', rgb: '155, 123, 255', month: 149, year: 1430, popular: true, features: ['Безлимитный AI-ассистент', 'До 5 каналов', 'Обложки и голос бренда', 'Автопостинг серий постов'] },
    biz: { id: 'biz', name: 'Бизнес', color: '#FFC266', rgb: '255, 181, 71', month: 399, year: 3830, features: ['До 20 каналов', 'Всё из тарифа «Про»', 'Расширенная аналитика'] }
  };
  const STATUS = {
    published: { label: 'Опубликован', cls: 'st-published' },
    scheduled: { label: 'Запланирован', cls: 'st-scheduled' },
    draft: { label: 'Черновик', cls: 'st-draft' },
    failed: { label: 'Ошибка', cls: 'st-failed' }
  };
  const AVATAR_GRADS = ['linear-gradient(135deg, #FFC266, #FF6FAE)', 'linear-gradient(135deg, #35D0FF, #9B7BFF)', 'linear-gradient(135deg, #3BE8B0, #35D0FF)', 'linear-gradient(135deg, #9B7BFF, #FF6FAE)'];

  // Состояние приходит с сервера
  let S = { user: null, channels: [], posts: [], bot: { username: '' }, ai: false };
  let selectedChannel = null;
  let ideasOffset = 0;
  const settings = () => (S.user ? S.user.settings : {});
  const planOf = () => PLANS[S.user ? S.user.plan : 'start'];
  const userName = () => (S.user && S.user.first_name) || 'Друг';
  const whenOf = (p) => p.published_at || p.scheduled_at || p.created_at;
  const channelById = (id) => S.channels.find((c) => c.id === id);
  async function refresh() {
    S = await api('/state');
    if (current) render(current);
  }
  async function saveSettings(patch) {
    Object.assign(S.user.settings, patch);
    try { await api('/settings', { method: 'POST', body: { settings: patch } }); }
    catch (e) { toast(e.message); }
  }

  // ---------- Обложка (картинка рисуется на устройстве) ----------
  async function makeCover(coverId, text, ch) {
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
    ctx.fillText(ch ? chLabel(ch) : 'ПостМейкер AI', 80, H - 100);
    return cv.toDataURL('image/jpeg', 0.85);
  }
  function toTgHtml(text) {
    let s = String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    s = s.replace(/&lt;(\/?)(b|i|u|s)&gt;/g, '<$1$2>');
    s = s.replace(/&lt;a href="(https?:\/\/[^"\s<>]+)"&gt;/g, '<a href="$1">').replace(/&lt;\/a&gt;/g, '</a>');
    return s;
  }

  // ---------- Навигация ----------
  const TABS = ['home', 'planner', 'channels', 'profile'];
  let current = null;
  let lastTab = 'home';
  function go(name, opts = {}) {
    if (name === 'create' && current !== 'create') prepareCreate(opts);
    if (TABS.includes(name)) lastTab = name;
    current = name;
    $$('.screen').forEach((s) => s.classList.toggle('active', s.id === 'screen-' + name));
    $$('.nav [data-tab]').forEach((b) => b.classList.toggle('on', b.dataset.tab === name || (name === 'pricing' && b.dataset.tab === 'profile')));
    $('#nav').classList.toggle('hide', name === 'create' || name === 'chat');
    $('#actionbar').classList.toggle('show', name === 'create');
    $('#chatbar').classList.toggle('show', name === 'chat');
    window.scrollTo(0, 0);
    render(name);
    updateBackButton();
    updateClosingConfirm();
  }
  function back() {
    if ($('#sheet').classList.contains('open')) return closeSheet();
    if (!TABS.includes(current)) go(lastTab);
  }
  function updateBackButton() {
    if (!tgAtLeast('6.1') || !tg.BackButton) return;
    const need = !TABS.includes(current) || $('#sheet').classList.contains('open');
    if (need) tg.BackButton.show(); else tg.BackButton.hide();
  }
  function updateClosingConfirm() {
    if (!tgAtLeast('6.2')) return;
    if (current === 'create' && $('#editor').value.trim()) tg.enableClosingConfirmation();
    else tg.disableClosingConfirmation();
  }
  function render(name) {
    if (!S.user) return;
    ({ home: renderHome, planner: renderPlanner, channels: renderChannels, profile: renderProfile, pricing: renderPricing, create: renderCreate, chat: renderChat }[name] || (() => {}))();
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
  const ICON_CLOCK = (c) => `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="${c}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>`;
  const ICON_STAR = '<svg width="16" height="16" viewBox="0 0 24 24" fill="#FFC266" aria-hidden="true"><path d="M12 2.5l2.9 6.1 6.6.8-4.9 4.6 1.3 6.6L12 17.3l-5.9 3.3 1.3-6.6-4.9-4.6 6.6-.8z"/></svg>';
  function chLabel(ch) { return ch ? (ch.username ? '@' + ch.username : ch.title) : 'канал не выбран'; }
  function postCard(p) {
    const t = TOPIC[p.topic] || TOPIC.own;
    const st = STATUS[p.status] || STATUS.draft;
    const when = whenOf(p);
    return `<button class="glass post-item" data-post="${esc(p.id)}">
      <span class="post-time" style="color:${t.color}">${fmtTime(when)}<small>${relDay(when)}</small></span>
      <span class="post-main">
        <span class="post-head"><span class="post-ch">${esc(chLabel(channelById(p.channel_id)))}${p.source === 'ai' ? ' · AI' : ''}</span><span class="status ${st.cls}">${st.label}</span></span>
        <span class="post-text">${esc(plain(p.text).slice(0, 140))}</span>
      </span>
    </button>`;
  }
  function bindPostCards(root) {
    $$('[data-post]', root).forEach((b) => b.addEventListener('click', () => { haptic(); postActions(b.dataset.post); }));
  }
  function bindGo(root) {
    $$('[data-go]', root).forEach((b) => {
      if (b._bound) return;
      b._bound = true;
      b.addEventListener('click', () => { haptic(); go(b.dataset.go); });
    });
  }

  // ---------- Главная ----------
  function renderHome() {
    $('#home-hello').textContent = `Привет, ${userName()}!`;
    const u = S.user;
    $('#home-plan').textContent = `Тариф «${planOf().name}» · ` + (u.plan === 'start' ? `осталось ${u.usage_left} AI-${plural(u.usage_left, 'запрос', 'запроса', 'запросов')} сегодня` : 'безлимитный AI');
    $('#home-pro').hidden = u.plan !== 'start';
    const weekAgo = Date.now() - 7 * 864e5;
    const published = S.posts.filter((p) => p.status === 'published' && p.published_at > weekAgo).length;
    const scheduled = S.posts.filter((p) => p.status === 'scheduled').length;
    const stats = [
      [published, plural(published, 'пост', 'поста', 'постов') + ' за неделю', '#35D0FF', 'planner'],
      [scheduled, 'в планах', '#9B7BFF', 'planner'],
      [S.channels.length, plural(S.channels.length, 'канал', 'канала', 'каналов'), '#3BE8B0', 'channels']
    ];
    $('#home-stats').innerHTML = stats.map(([n, c, col, to]) => `<button class="glass stat" data-go="${to}"><span class="bar" style="background:${col}"></span><span class="num">${n}</span><span class="cap">${c}</span></button>`).join('');
    const up = S.posts.filter((p) => p.status === 'scheduled').sort((a, b) => a.scheduled_at - b.scheduled_at).slice(0, 3);
    $('#home-upcoming').innerHTML = up.length ? up.map(postCard).join('')
      : `<div class="glass empty">Пока нет запланированных постов<button class="btn-secondary" data-go="${S.channels.length ? 'chat' : 'channels'}">${S.channels.length ? 'Попросить AI запланировать' : 'Сначала подключить канал'}</button></div>`;
    bindPostCards($('#home-upcoming'));
    const ideas = [0, 1, 2].map((i) => (ideasOffset * 3 + i) % IDEAS.length);
    $('#home-ideas').innerHTML = ideas.map((i) => {
      const idea = IDEAS[i], t = TOPIC[idea.topic];
      return `<button class="idea" data-idea="${i}" style="background: rgba(${t.rgb}, 0.12); border: 1px solid rgba(${t.rgb}, 0.45)">${ICON_SPARK(t.color)}<span style="flex:1">${esc(idea.text)}</span>${ICON_CHEV}</button>`;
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
    const scheduled = S.posts.filter((p) => p.status === 'scheduled').length;
    $('#planner-sub').textContent = `${MONTHS_NOM[today.getMonth()]} ${today.getFullYear()} · ${scheduled} ${plural(scheduled, 'пост', 'поста', 'постов')} в очереди`;
    const colorsByDay = {};
    S.posts.filter((p) => p.status !== 'draft').forEach((p) => {
      const k = dayKey(new Date(whenOf(p)));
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
    auto.classList.toggle('on', !!settings().autoBest);
    auto.setAttribute('aria-pressed', String(!!settings().autoBest));
    const sel = new Date(plannerDay + 'T12:00:00');
    $('#day-label').textContent = `${WD_FULL[sel.getDay()]}, ${sel.getDate()} ${MONTHS[sel.getMonth()]}`;
    const list = S.posts.filter((p) => p.status !== 'draft' && dayKey(new Date(whenOf(p))) === plannerDay).sort((a, b) => whenOf(a) - whenOf(b));
    const drafts = plannerDay === dayKey() ? S.posts.filter((p) => p.status === 'draft') : [];
    $('#day-posts').innerHTML = (list.length || drafts.length)
      ? list.map(postCard).join('') + (drafts.length ? `<span class="label" style="margin-top:6px">Черновики</span>` + drafts.map(postCard).join('') : '')
      : `<div class="glass empty">На этот день постов нет<button class="btn-secondary" id="plan-this-day">Запланировать пост</button></div>`;
    bindPostCards($('#day-posts'));
    const ptd = $('#plan-this-day');
    if (ptd) ptd.addEventListener('click', () => go('create', { planned: true, date: plannerDay }));
  }

  // ---------- AI-ассистент ----------
  let chatMessages = null;
  let chatBusy = false;
  async function renderChat() {
    const u = S.user;
    $('#chat-sub').textContent = !S.ai ? 'AI ещё не подключён на сервере'
      : u.plan === 'start' ? `Осталось сегодня: ${u.usage_left}` : 'Безлимит';
    if (chatMessages === null) {
      $('#chat-list').innerHTML = '<div class="typing"><i></i><i></i><i></i></div>';
      try { chatMessages = (await api('/chat')).messages.map((m) => ({ role: m.role, text: m.text })); }
      catch (e) { chatMessages = []; toast(e.message); }
    }
    drawChat();
  }
  function actionHtml(a) {
    if (a.type === 'scheduled') return `<button class="action-card" data-go-planner="${dayKey(new Date(a.at))}">${ICON_CLOCK('#3BE8B0')}<span>Запланировано: ${relDay(a.at)} в ${fmtTime(a.at)} · ${esc(a.channel)}</span></button>`;
    if (a.type === 'published') return `<div class="action-card pub">${ICON_CHECK('#35D0FF')}<span>Опубликовано в ${esc(a.channel)}</span></div>`;
    if (a.type === 'cancelled') return `<div class="action-card cancel">${ICON_CHECK('#FF8DBF')}<span>Публикация отменена</span></div>`;
    return '';
  }
  function drawChat() {
    const list = $('#chat-list');
    if (!chatMessages.length) {
      list.innerHTML = `<div class="glass chat-hello"><b style="font-size:15px">Привет! Я ваш AI-ассистент 👋</b>
        <span>Напишите, что нужно: придумаю идеи, напишу пост, опубликую его или поставлю в расписание — бот выложит сам в нужное время.</span>
        ${S.channels.length ? '' : '<span style="color:#FFE0A8">Чтобы я мог публиковать, подключите канал во вкладке «Каналы».</span>'}</div>`;
    } else {
      list.innerHTML = chatMessages.map((m) => {
        if (m.role === 'action') return actionHtml(m.action);
        return `<div class="msg ${m.role === 'user' ? 'user' : 'ai'} ${m.err ? 'err' : ''}">${esc(plain(m.text))}</div>`;
      }).join('') + (chatBusy ? '<div class="typing"><i></i><i></i><i></i></div>' : '');
    }
    $$('[data-go-planner]', list).forEach((b) => b.addEventListener('click', () => { plannerDay = b.dataset.goPlanner; go('planner'); }));
    $('#chat-suggest').innerHTML = chatMessages.length > 1 || chatBusy ? '' : CHAT_SUGGEST.map((s, i) => `<button data-sug="${i}">${esc(s)}</button>`).join('');
    $$('[data-sug]').forEach((b) => b.addEventListener('click', () => { $('#chat-input').value = CHAT_SUGGEST[+b.dataset.sug]; autosize(); $('#chat-input').focus(); }));
    requestAnimationFrame(() => window.scrollTo(0, document.body.scrollHeight));
  }
  function autosize() {
    const ta = $('#chat-input');
    ta.style.height = 'auto';
    ta.style.height = Math.min(140, ta.scrollHeight) + 'px';
  }
  async function sendChat() {
    const ta = $('#chat-input');
    const text = ta.value.trim();
    if (!text || chatBusy) return;
    if (!S.ai) { toast('AI ещё не подключён на сервере'); return; }
    haptic();
    chatMessages.push({ role: 'user', text });
    ta.value = ''; autosize();
    chatBusy = true; drawChat();
    try {
      const r = await api('/chat', { method: 'POST', body: { text } });
      r.actions.forEach((a) => chatMessages.push({ role: 'action', action: a }));
      chatMessages.push({ role: 'assistant', text: r.reply });
      S.user.usage_left = r.usage_left;
      if (r.actions.length) { haptic('success'); refresh().catch(() => {}); }
    } catch (e) {
      chatMessages.push({ role: 'assistant', text: e.message, err: true });
      haptic('error');
      if (e.code === 'limit' && await confirmBox(e.message + '\n\nПосмотреть тарифы?')) { chatBusy = false; go('pricing'); return; }
    } finally {
      chatBusy = false;
    }
    if (current === 'chat') { renderChat(); }
  }

  // ---------- Новый пост ----------
  const ed = { mode: 'ai', topic: 'biz', cover: 'none', planned: false, date: 'today', time: '18:00', generated: false, lastIdea: '', editingId: null };
  function defaultTime() {
    if (settings().autoBest) return '18:00';
    const d = new Date(Date.now() + 60 * 60 * 1000);
    return `${pad(d.getHours())}:00`;
  }
  function prepareCreate(opts = {}) {
    Object.assign(ed, { mode: 'ai', topic: 'biz', cover: 'none', planned: false, date: 'today', time: defaultTime(), generated: false, lastIdea: '', editingId: null });
    $('#editor').value = '';
    if (opts.post) {
      const p = opts.post;
      Object.assign(ed, { mode: 'self', topic: p.topic || 'own', cover: p.has_cover ? 'keep' : 'none', editingId: p.id });
      $('#editor').value = p.text;
      if (p.channel_id) selectedChannel = p.channel_id;
      if (p.scheduled_at && p.status === 'scheduled') {
        const d = new Date(p.scheduled_at);
        Object.assign(ed, { planned: true, date: dayKey(d), time: `${pad(d.getHours())}:${pad(d.getMinutes())}` });
      }
    }
    if (opts.mode) ed.mode = opts.mode;
    if (opts.topic) ed.topic = opts.topic;
    if (opts.text != null) $('#editor').value = opts.text;
    if (opts.planned) { ed.planned = true; ed.date = opts.date || 'today'; }
    if (ed.planned && ed.date === dayKey()) ed.date = 'today';
    $('#plan-time').value = ed.time;
    if (ed.planned && ed.date === 'today' && plannedDate() <= new Date()) ed.date = 'tomorrow';
  }
  function currentChannel() {
    let ch = channelById(selectedChannel);
    if (!ch && S.channels.length) { ch = S.channels[0]; selectedChannel = ch.id; }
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
      : 'Напишите текст поста. Кнопка «Улучшить с AI» добавит цепляющее начало, абзацы и призыв';
    $('#ai-label').textContent = ed.mode === 'self' ? 'Улучшить с AI' : (ed.generated ? 'Ещё вариант' : 'Сгенерировать');
    $('#cover-swatches').innerHTML = COVERS.map((c) => {
      const on = c.id === ed.cover;
      return `<button class="swatch ${c.id === 'none' ? 'none' : ''} ${on ? 'on' : ''}" data-cover="${c.id}" aria-label="${c.name}" aria-pressed="${on}"><i style="${c.css ? 'background:' + c.css : ''}"></i></button>`;
    }).join('');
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
    const el = $('#counter');
    el.textContent = `${len} / 4096`;
    el.classList.toggle('over', len > 4096);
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
    if (!S.ai) { toast('AI ещё не подключён на сервере'); return; }
    const improve = ed.mode === 'self';
    if (improve && !ta.value.trim()) { toast('Сначала напишите текст поста'); return; }
    if (!improve && !ed.generated) ed.lastIdea = plain(ta.value).trim();
    const btn = $('#ai-btn');
    btn.classList.add('loading');
    try {
      const r = await api('/generate', { method: 'POST', body: improve ? { mode: 'improve', text: ta.value, topic: ed.topic } : { mode: 'generate', idea: ed.lastIdea, topic: ed.topic, variant: ed.generated } });
      ta.value = r.text;
      S.user.usage_left = r.usage_left;
      if (!improve) ed.generated = true;
      haptic('success');
      toast(improve ? 'Готово! Текст улучшен' : S.user.plan === 'start' ? `Пост готов! Осталось сегодня: ${r.usage_left}` : 'Пост готов! Можно отредактировать');
      renderCreate();
      onEditorInput();
    } catch (e) {
      haptic('error');
      if (e.code === 'limit') { if (await confirmBox(e.message + '\n\nПосмотреть тарифы?')) go('pricing'); }
      else alertBox(e.message);
    } finally {
      btn.classList.remove('loading');
    }
  }
  async function savePost(action) {
    const text = $('#editor').value.trim();
    const ch = currentChannel();
    const body = { text, topic: ed.topic, channel_id: ch ? ch.id : null, action, edit_id: ed.editingId || undefined };
    if (ed.cover === 'none') body.cover_img = null;
    else if (ed.cover !== 'keep') body.cover_img = (await makeCover(ed.cover, text, ch)).split(',')[1];
    if (action === 'schedule') body.scheduled_at = plannedDate().getTime();
    return api('/posts', { method: 'POST', body });
  }
  async function onDraft() {
    if (!$('#editor').value.trim()) { toast('Пустой пост нельзя сохранить'); return; }
    const btn = $('#draft-btn');
    btn.classList.add('loading');
    try {
      await savePost('draft');
      haptic('success');
      toast('Черновик сохранён — он в «Планах»');
      $('#editor').value = '';
      plannerDay = dayKey();
      await refresh();
      go('planner');
    } catch (e) { haptic('error'); alertBox(e.message); }
    finally { btn.classList.remove('loading'); }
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
    }
    const btn = $('#send-btn');
    btn.classList.add('loading');
    try {
      const r = await savePost(ed.planned ? 'schedule' : 'publish');
      haptic('success');
      $('#editor').value = '';
      if (ed.planned) {
        toast(`Запланировано: ${relDay(r.post.scheduled_at)} в ${fmtTime(r.post.scheduled_at)}. Бот опубликует сам`);
        plannerDay = dayKey(new Date(r.post.scheduled_at));
        await refresh();
        go('planner');
      } else {
        toast(`Опубликовано в ${chLabel(ch)}`);
        await refresh();
        go('home');
      }
    } catch (e) {
      haptic('error');
      alertBox('Не получилось.\n\n' + e.message);
    } finally {
      btn.classList.remove('loading');
    }
  }
  function openChannelPicker() {
    if (!S.channels.length) {
      confirmBox('Каналов пока нет. Подключить канал?').then((ok) => ok && go('channels'));
      return;
    }
    openSheet(`<span class="h3" id="sheet-title">Куда публикуем</span>
      ${S.channels.map((c, i) => `<button class="sheet-btn" data-pick="${esc(c.id)}"><span class="avatar-sm" style="background:${AVATAR_GRADS[i % 4]}">${esc((c.title || '?').charAt(0).toUpperCase())}</span><span style="flex:1">${esc(chLabel(c))}</span>${c.id === selectedChannel ? ICON_CHECK('#3BE8B0') : ''}</button>`).join('')}
      <button class="sheet-btn" data-add><span class="avatar-sm" style="background:rgba(255,255,255,0.1);color:#fff">+</span>Подключить ещё канал</button>`, (root) => {
      $$('[data-pick]', root).forEach((b) => b.addEventListener('click', () => { selectedChannel = b.dataset.pick; haptic('select'); closeSheet(); renderCreate(); }));
      $('[data-add]', root).addEventListener('click', () => { closeSheet(); go('channels'); });
    });
  }
  async function openPreview() {
    const text = $('#editor').value.trim();
    if (!text) { toast('Пока нечего показывать — напишите текст'); return; }
    const ch = currentChannel();
    let img = '';
    if (ed.cover !== 'none' && ed.cover !== 'keep') img = `<img src="${await makeCover(ed.cover, text, ch)}" alt="Обложка поста">`;
    else if (ed.cover === 'keep') img = '<span class="hint">Обложка останется прежней</span>';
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
    const s = ta.selectionStart, e = ta.selectionEnd;
    const selected = ta.value.slice(s, e);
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
    const p = S.posts.find((x) => x.id === id);
    if (!p) return;
    const st = STATUS[p.status] || STATUS.draft;
    const canSend = p.status !== 'published';
    const when = p.status === 'scheduled' ? `<span class="hint">${ICON_CLOCK('#8FD8FF')}Выйдет ${relDay(p.scheduled_at)} в ${fmtTime(p.scheduled_at)} в ${esc(chLabel(channelById(p.channel_id)))}</span>` : '';
    openSheet(`<div class="row-between"><span class="h3" id="sheet-title">Пост</span><span class="status ${st.cls}">${st.label}</span></div>
      ${when}${p.error ? `<span class="hint" style="color:#FFB3CF">${esc(p.error)}</span>` : ''}
      <div class="preview"><div class="txt">${toTgHtml(p.text)}</div></div>
      ${canSend ? `<button class="sheet-btn" data-act="send">${ICON_SPARK('#3BE8B0')}Опубликовать сейчас</button>` : ''}
      ${canSend ? `<button class="sheet-btn" data-act="edit">${ICON_SPARK('#8FD8FF')}Редактировать</button>` : ''}
      <button class="sheet-btn" data-act="copy">${ICON_SPARK('#B9A4FF')}Скопировать текст</button>
      <button class="sheet-btn" data-act="dup">${ICON_SPARK('#FFC266')}Создать похожий</button>
      <button class="sheet-btn danger" data-act="del">${ICON_SPARK('#FF8DBF')}${p.status === 'scheduled' ? 'Отменить публикацию' : 'Удалить'}</button>`, (root) => {
      $$('.txt a', root).forEach((a) => a.addEventListener('click', (e) => e.preventDefault()));
      $$('[data-act]', root).forEach((b) => b.addEventListener('click', async () => {
        const act = b.dataset.act;
        if (act === 'send') {
          if (!p.channel_id) { toast('Выберите канал: нажмите «Редактировать»'); return; }
          b.classList.add('loading');
          try { await api(`/posts/${p.id}/publish`, { method: 'POST' }); haptic('success'); closeSheet(); toast('Опубликовано!'); await refresh(); }
          catch (e) { b.classList.remove('loading'); haptic('error'); alertBox('Не получилось опубликовать.\n\n' + e.message); }
        } else if (act === 'edit') {
          closeSheet(); go('create', { post: p });
        } else if (act === 'copy') {
          try { await navigator.clipboard.writeText(plain(p.text)); toast('Текст скопирован'); } catch (e) { toast('Не удалось скопировать'); }
          haptic();
        } else if (act === 'dup') {
          closeSheet(); go('create', { mode: 'self', topic: p.topic, text: p.text });
        } else if (act === 'del') {
          if (await confirmBox(p.status === 'scheduled' ? 'Отменить публикацию и удалить пост?' : 'Удалить этот пост? Его нельзя будет вернуть.')) {
            try { await api(`/posts/${p.id}`, { method: 'DELETE' }); haptic('success'); closeSheet(); toast('Пост удалён'); await refresh(); }
            catch (e) { alertBox(e.message); }
          }
        }
      }));
    });
  }

  // ---------- Каналы ----------
  function renderChannels() {
    const bot = S.bot.username;
    $('#bot-name-step').textContent = bot ? '@' + bot : 'бота';
    $('#add-bot-label').textContent = 'Добавить бота в канал';
    $('#channel-list').innerHTML = S.channels.length
      ? S.channels.map((c, i) => `<div class="glass ch-item">
          <span class="avatar-md" style="background:${AVATAR_GRADS[i % 4]}">${esc((c.title || '?').charAt(0).toUpperCase())}</span>
          <span class="ch-meta"><b>${esc(chLabel(c))}</b><span>${esc(c.title)}</span></span>
          <span class="ok-pill"><span class="dot" style="background:#3BE8B0;width:6px;height:6px"></span>Подключён</span>
          <button class="more-btn" data-ch="${esc(c.id)}" aria-label="Действия с каналом ${esc(chLabel(c))}"><svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg></button>
        </div>`).join('')
      : `<div class="glass empty">Каналов пока нет — подключите первый ниже</div>`;
    $$('[data-ch]').forEach((b) => b.addEventListener('click', () => channelActions(b.dataset.ch)));
  }
  function channelActions(id) {
    const c = channelById(id);
    if (!c) return;
    openSheet(`<span class="h3" id="sheet-title">${esc(chLabel(c))}</span>
      <button class="sheet-btn" data-a="test">${ICON_SPARK('#3BE8B0')}Отправить тестовое сообщение</button>
      ${c.username ? `<button class="sheet-btn" data-a="open">${ICON_SPARK('#8FD8FF')}Открыть канал</button>` : ''}
      <button class="sheet-btn danger" data-a="del">${ICON_SPARK('#FF8DBF')}Отключить канал</button>`, (root) => {
      $$('[data-a]', root).forEach((b) => b.addEventListener('click', async () => {
        if (b.dataset.a === 'test') {
          b.classList.add('loading');
          try { await api(`/channels/${c.id}/test`, { method: 'POST' }); haptic('success'); closeSheet(); toast('Тестовое сообщение отправлено'); }
          catch (e) { b.classList.remove('loading'); haptic('error'); alertBox(e.message); }
        } else if (b.dataset.a === 'open') {
          openTgLink('https://t.me/' + c.username);
        } else if (await confirmBox(`Отключить ${chLabel(c)}? Запланированные посты в этот канал станут черновиками.`)) {
          try { await api(`/channels/${c.id}`, { method: 'DELETE' }); haptic('success'); closeSheet(); toast('Канал отключён'); await refresh(); }
          catch (e) { alertBox(e.message); }
        }
      }));
    });
  }
  function addBotToChannel() {
    if (!S.bot.username) { toast('Сервер ещё не знает имя бота'); return; }
    haptic();
    toast('Выберите канал — он подключится сам');
    openTgLink(`https://t.me/${S.bot.username}?startchannel&admin=post_messages+edit_messages+delete_messages`);
  }
  async function onConnect() {
    const chat = $('#chan').value.trim();
    if (!chat) { haptic('error'); toast('Укажите канал, например @my_channel'); return; }
    const btn = $('#connect-btn');
    btn.classList.add('loading');
    try {
      const r = await api('/channels', { method: 'POST', body: { chat } });
      selectedChannel = r.channel.id;
      $('#chan').value = '';
      haptic('success');
      toast(`Канал ${chLabel(r.channel)} подключён!`);
      await refresh();
    } catch (e) {
      haptic('error');
      if (e.code === 'channel_limit') { if (await confirmBox(e.message + '\n\nПосмотреть тарифы?')) go('pricing'); }
      else alertBox('Не получилось подключить канал.\n\n' + e.message);
    } finally {
      btn.classList.remove('loading');
    }
  }

  // ---------- Тарифы и оплата звёздами ----------
  let period = 'month';
  let chosenPlan = null;
  function renderPricing() {
    const curPlan = S.user.plan;
    if (!chosenPlan) chosenPlan = curPlan === 'start' ? 'pro' : curPlan;
    $$('#period-seg [data-period]').forEach((b) => { const on = b.dataset.period === period; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
    const until = S.user.plan_until ? new Date(S.user.plan_until) : null;
    $('#plans').innerHTML = Object.values(PLANS).map((p) => {
      const on = p.id === chosenPlan;
      const price = (period === 'year' ? p.year : p.month).toLocaleString('ru-RU');
      const per = p.month === 0 ? 'навсегда' : period === 'year' ? '/ год' : '/ мес';
      const cur = curPlan === p.id ? `<span class="current">Ваш текущий тариф${until && p.id !== 'start' ? ` · до ${until.getDate()} ${MONTHS[until.getMonth()]}` : ''}</span>` : '';
      return `<button class="glass plan ${on ? 'on' : ''}" data-plan="${p.id}" aria-pressed="${on}" style="${on ? `background: rgba(${p.rgb}, 0.16); border-color: ${p.color}; box-shadow: 0 0 32px rgba(${p.rgb}, 0.35)` : ''}">
        <span class="plan-head">
          <span class="row" style="gap:8px"><span class="dot" style="background:${p.color};width:10px;height:10px;border-radius:5px"></span><span class="plan-name">${p.name}</span>${p.popular ? '<span class="badge grad">Популярный</span>' : ''}</span>
          <span class="plan-price"><b>${price}</b>${ICON_STAR}<span>${per}</span></span>
        </span>
        ${cur}
        <span class="stack" style="gap:6px">${p.features.map((f) => `<span class="feat">${ICON_CHECK(p.color)}${f}</span>`).join('')}</span>
      </button>`;
    }).join('');
    $$('#plans [data-plan]').forEach((b) => b.addEventListener('click', () => { chosenPlan = b.dataset.plan; haptic('select'); renderPricing(); }));
    const sel = PLANS[chosenPlan];
    const btn = $('#buy-btn');
    const price = (period === 'year' ? sel.year : sel.month).toLocaleString('ru-RU');
    btn.disabled = sel.id === 'start';
    btn.innerHTML = sel.id === 'start' ? (curPlan === 'start' ? 'Это ваш тариф' : 'Бесплатный тариф включится сам после окончания платного')
      : `${ICON_STAR.replace('#FFC266', 'currentColor')} ${curPlan === sel.id ? 'Продлить' : 'Оформить'} «${sel.name}» за ${price}`;
  }
  async function onBuy() {
    const sel = PLANS[chosenPlan];
    if (!sel || sel.id === 'start') return;
    if (!tgAtLeast('6.1') || typeof tg.openInvoice !== 'function') { alertBox('Оплата работает только внутри Telegram. Обновите приложение Telegram.'); return; }
    const btn = $('#buy-btn');
    btn.classList.add('loading');
    try {
      const { link } = await api('/invoice', { method: 'POST', body: { plan: sel.id, period } });
      tg.openInvoice(link, async (status) => {
        if (status === 'paid') {
          haptic('success');
          toast('Оплата прошла! Включаем тариф…');
          for (let i = 0; i < 8; i++) {
            await new Promise((r) => setTimeout(r, 1500));
            await refresh().catch(() => {});
            if (S.user.plan === sel.id) break;
          }
          toast(`Тариф «${sel.name}» включён`);
        } else if (status === 'failed') {
          haptic('error'); toast('Оплата не прошла. Попробуйте ещё раз');
        }
      });
    } catch (e) {
      haptic('error'); alertBox(e.message);
    } finally {
      btn.classList.remove('loading');
    }
  }

  // ---------- Профиль ----------
  function streakInfo() {
    const days = new Set(S.posts.filter((p) => p.status === 'published' || p.status === 'scheduled').map((p) => dayKey(new Date(whenOf(p)))));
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
    $('#profile-sub').textContent = `Тариф «${planOf().name}» · ${S.channels.length} ${plural(S.channels.length, 'канал', 'канала', 'каналов')}`;
    const pro = S.user.plan !== 'start';
    const until = S.user.plan_until ? new Date(S.user.plan_until) : null;
    $('#premium-title').textContent = pro ? `У вас «${planOf().name}»` : 'ПостМейкер Про';
    $('#premium-sub').textContent = pro && until ? `Действует до ${until.getDate()} ${MONTHS[until.getMonth()]} · продлить` : 'Безлимитный AI, 5 каналов, обложки';
    const left = S.user.usage_left, lim = S.user.daily;
    if (pro) {
      $('#usage-num').innerHTML = '∞<span style="color:#8A90B2"> безлимит</span>';
      $('#usage-bar').style.gridTemplateColumns = '1fr';
      $('#usage-bar').innerHTML = '<span style="background:linear-gradient(90deg,#35D0FF,#9B7BFF,#FF6FAE)"></span>';
    } else {
      const cols = ['#35D0FF', '#9B7BFF', '#FF6FAE'];
      $('#usage-num').innerHTML = `${left}<span style="color:#8A90B2">/${lim}</span>`;
      $('#usage-bar').style.gridTemplateColumns = `repeat(${lim}, minmax(0, 1fr))`;
      $('#usage-bar').innerHTML = Array.from({ length: lim }, (_, i) => `<span style="background:${i < left ? cols[i % 3] : 'rgba(255,255,255,0.16)'}"></span>`).join('');
    }
    const s = streakInfo();
    $('#streak-num').textContent = s.n;
    $('#streak-word').textContent = plural(s.n, 'день подряд', 'дня подряд', 'дней подряд');
    $('#streak-bar').innerHTML = s.last7.map((on) => `<span style="background:${on ? '#FFB547' : 'rgba(255,255,255,0.16)'}"></span>`).join('');
    const weekPub = S.posts.filter((p) => p.status === 'published' && p.published_at > Date.now() - 7 * 864e5).length;
    $('#an-week').textContent = weekPub ? `${weekPub} за 7 дн.` : '';
    const tones = { friendly: 'дружелюбный', pro: 'деловой', bold: 'дерзкий' };
    $('#brand-sub').textContent = `Стиль: ${tones[settings().tone] || 'дружелюбный'}`;
    $('#tpl-count').textContent = TEMPLATES.length;
    const nt = $('#notif-toggle');
    nt.classList.toggle('on', !!settings().notif);
    nt.setAttribute('aria-pressed', String(!!settings().notif));
    bindGo($('#screen-profile'));
  }
  function openAnalytics() {
    const by = (st) => S.posts.filter((p) => p.status === st).length;
    const topicCounts = TOPICS.map((t) => ({ t, n: S.posts.filter((p) => p.topic === t.id).length }));
    const max = Math.max(1, ...topicCounts.map((x) => x.n));
    const wd = [0, 0, 0, 0, 0, 0, 0];
    S.posts.filter((p) => p.status === 'published').forEach((p) => wd[new Date(p.published_at).getDay()]++);
    const bestWd = wd.some(Boolean) ? WD_FULL[wd.indexOf(Math.max(...wd))] : '—';
    const byAi = S.posts.filter((p) => p.source === 'ai').length;
    openSheet(`<span class="h3" id="sheet-title">Аналитика</span>
      <div class="stats">
        <div class="glass stat"><span class="bar" style="background:#3BE8B0"></span><span class="num">${by('published')}</span><span class="cap">опубликовано</span></div>
        <div class="glass stat"><span class="bar" style="background:#9B7BFF"></span><span class="num">${by('scheduled')}</span><span class="cap">в планах</span></div>
        <div class="glass stat"><span class="bar" style="background:#FFB547"></span><span class="num">${by('draft')}</span><span class="cap">черновики</span></div>
      </div>
      <span class="label">Темы постов</span>
      <div class="bars">${topicCounts.map(({ t, n }) => `<div class="bar-row"><span>${t.label}</span><span class="bar-track"><span class="bar-fill" style="display:block;width:${(n / max) * 100}%;background:${t.color}"></span></span><span class="mono">${n}</span></div>`).join('')}</div>
      <div class="glass" style="padding:12px 14px;display:flex;justify-content:space-between"><span>Самый активный день</span><b>${bestWd}</b></div>
      <div class="glass" style="padding:12px 14px;display:flex;justify-content:space-between"><span>Посты от AI-ассистента</span><b class="mono">${byAi}</b></div>`);
  }
  function openBrand() {
    const b = settings();
    const seg = (key, items) => `<div class="seg seg-3">${items.map(([v, l]) => `<button data-k="${key}" data-v="${v}" class="${b[key] === v ? 'on' : ''}" aria-pressed="${b[key] === v}">${l}</button>`).join('')}</div>`;
    openSheet(`<span class="h3" id="sheet-title">Голос бренда</span>
      <span class="sub">AI-ассистент будет писать посты в этом стиле — как будто их пишете вы</span>
      <span class="label">Тон</span>${seg('tone', [['friendly', 'Дружелюбный'], ['pro', 'Деловой'], ['bold', 'Дерзкий']])}
      <span class="label">Длина постов</span>${seg('length', [['short', 'Короткие'], ['mid', 'Средние'], ['long', 'Длинные']])}
      <div class="glass" style="overflow:hidden">
        <button class="toggle-row ${b.emoji ? 'on' : ''}" data-flip="emoji" aria-pressed="${b.emoji}"><span>Добавлять эмодзи</span><span class="switch"></span></button>
        <button class="toggle-row ${b.hashtags ? 'on' : ''}" data-flip="hashtags" aria-pressed="${b.hashtags}" style="border-top:1px solid rgba(255,255,255,0.07)"><span>Добавлять хештеги</span><span class="switch"></span></button>
      </div>
      <div class="field"><label for="sig">Подпись в конце поста</label><input id="sig" class="input" maxlength="80" value="${esc(b.signature)}" placeholder="Например: — Команда кофейни «Утро»"></div>
      <button class="btn-primary shine" id="brand-save">Сохранить</button>`, (root) => {
      $$('[data-k]', root).forEach((btn) => btn.addEventListener('click', () => { saveSettings({ [btn.dataset.k]: btn.dataset.v }); haptic('select'); openBrand(); }));
      $$('[data-flip]', root).forEach((btn) => btn.addEventListener('click', () => { saveSettings({ [btn.dataset.flip]: !b[btn.dataset.flip] }); haptic('select'); openBrand(); }));
      $('#brand-save', root).addEventListener('click', async () => {
        await saveSettings({ signature: $('#sig', root).value.trim() });
        closeSheet(); toast('Голос бренда сохранён'); renderProfile();
      });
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
    const bot = S.bot.username ? '@' + S.bot.username : 'нашего бота';
    openSheet(`<span class="h3" id="sheet-title">Настройки и помощь</span>
      <div class="glass" style="padding:14px;display:flex;flex-direction:column;gap:8px">
        <b>Как подключить канал</b>
        <span class="step"><i style="background:var(--cyan)">1</i>Вкладка «Каналы» → «Добавить ${esc(bot)} в канал»</span>
        <span class="step"><i style="background:var(--violet)">2</i>Выберите свой канал и подтвердите права</span>
        <span class="step"><i style="background:var(--pink)">3</i>Готово — канал появится в списке</span>
      </div>
      <div class="glass" style="padding:14px;display:flex;flex-direction:column;gap:6px">
        <b>Как работает AI-ассистент</b>
        <span class="sub">Напишите ему, например: «Сделай пост про акцию и опубликуй в пятницу в 18:00». Он покажет текст, а после вашего «да» поставит пост в расписание. Бот опубликует его сам, даже если приложение закрыто.</span>
      </div>
      <button class="sheet-btn" data-s="support">${ICON_SPARK('#8FD8FF')}Помощь с оплатой</button>
      <button class="sheet-btn danger" data-s="reset">${ICON_SPARK('#FF8DBF')}Удалить мои посты, каналы и переписку</button>
      <p class="note" style="text-align:center">ПостМейкер AI · версия 2.0</p>`, (root) => {
      $('[data-s="support"]', root).addEventListener('click', () => { if (S.bot.username) openTgLink(`https://t.me/${S.bot.username}?start=paysupport`); });
      $('[data-s="reset"]', root).addEventListener('click', async () => {
        if (await confirmBox('Удалить все ваши посты, каналы, переписку с AI и настройки? Это нельзя отменить. Оплаченный тариф сохранится.')) {
          try { await api('/me', { method: 'DELETE' }); chatMessages = null; haptic('success'); closeSheet(); toast('Данные удалены'); await refresh(); go('home'); }
          catch (e) { alertBox(e.message); }
        }
      });
    });
  }
  function invite() {
    const link = S.bot.username ? `https://t.me/${S.bot.username}` : location.origin;
    const text = 'Пишу и публикую посты для Telegram-канала с AI — попробуй ПостМейкер AI';
    haptic();
    openTgLink(`https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent(text)}`);
  }

  // ---------- Привязка событий ----------
  function bindStatic() {
    $$('.nav [data-tab]').forEach((b) => b.addEventListener('click', () => { haptic('select'); go(b.dataset.tab); }));
    $('#fab').addEventListener('click', () => { haptic('medium'); go('create'); });
    $$('[data-back]').forEach((b) => b.addEventListener('click', back));
    $('.sheet-backdrop').addEventListener('click', closeSheet);
    bindGo(document);

    $('#ideas-refresh').addEventListener('click', () => { ideasOffset = (ideasOffset + 1) % Math.ceil(IDEAS.length / 3); haptic('select'); renderHome(); });
    $('#auto-toggle').addEventListener('click', () => { saveSettings({ autoBest: !settings().autoBest }); haptic('select'); renderPlanner(); toast(settings().autoBest ? 'Новые посты будут на 18:00' : 'Время по умолчанию — через час'); });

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

    $('#chat-send').addEventListener('click', sendChat);
    $('#chat-input').addEventListener('input', autosize);
    $('#chat-input').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !('ontouchstart' in window)) { e.preventDefault(); sendChat(); } });
    $('#chat-clear').addEventListener('click', async () => {
      if (!(await confirmBox('Очистить переписку с AI? Запланированные посты останутся.'))) return;
      try { await api('/chat', { method: 'DELETE' }); chatMessages = []; drawChat(); toast('Переписка очищена'); } catch (e) { alertBox(e.message); }
    });

    $('#add-bot-btn').addEventListener('click', addBotToChannel);
    $('#connect-btn').addEventListener('click', onConnect);

    $$('#period-seg [data-period]').forEach((b) => b.addEventListener('click', () => { period = b.dataset.period; haptic('select'); renderPricing(); }));
    $('#buy-btn').addEventListener('click', onBuy);

    $$('[data-sheet]').forEach((b) => b.addEventListener('click', () => {
      haptic();
      ({ analytics: openAnalytics, brand: openBrand, templates: openTemplates, settings: openSettings })[b.dataset.sheet]();
    }));
    $('#invite-btn').addEventListener('click', invite);
    $('#notif-toggle').addEventListener('click', () => { saveSettings({ notif: !settings().notif }); haptic('select'); renderProfile(); });
  }

  function fillDigits() {
    const make = (gen, n = 30) => { const a = Array.from({ length: n }, gen); return a.concat(a).join('\n'); };
    $('#digits1').textContent = make(() => pad(Math.floor(Math.random() * 100)));
    $('#digits2').textContent = make(() => Math.floor(Math.random() * 256).toString(16).toUpperCase().padStart(2, '0'));
    $('#digits3').textContent = make(() => (Math.random() > 0.5 ? '1' : '0'));
  }

  // ---------- Запуск ----------
  async function showGateOutsideTelegram() {
    $('#gate-title').textContent = 'Откройте через Telegram';
    $('#gate-text').textContent = 'ПостМейкер AI работает внутри Telegram. Откройте нашего бота и нажмите кнопку «Открыть».';
    try {
      const { username } = await api('/bot');
      const a = $('#gate-btn');
      a.href = `https://t.me/${username}`;
      a.textContent = `Открыть @${username}`;
      a.hidden = false;
    } catch (e) { /* сервер ещё не настроен */ }
  }
  async function init() {
    fillDigits();
    bindStatic();
    if (!inTg) { showGateOutsideTelegram(); return; }
    document.body.classList.add('in-tg');
    try {
      tg.ready();
      tg.expand();
      if (tgAtLeast('6.1')) { tg.setHeaderColor('#070B18'); tg.setBackgroundColor('#070B18'); tg.BackButton.onClick(back); }
      if (tgAtLeast('7.10') && tg.setBottomBarColor) tg.setBottomBarColor('#070B18');
      if (tgAtLeast('7.7')) tg.disableVerticalSwipes();
    } catch (e) { /* старая версия Telegram */ }
    try {
      S = await api('/state');
    } catch (e) {
      $('#gate-title').textContent = 'Не удалось загрузить';
      $('#gate-text').textContent = e.message;
      return;
    }
    $('#gate').classList.add('hide');
    const start = tg.initDataUnsafe && tg.initDataUnsafe.start_param;
    go(start === 'chat' ? 'chat' : start === 'pricing' ? 'pricing' : 'home');
    // посты публикует сервер — подтягиваем свежие статусы
    setInterval(() => { if (!document.hidden && current !== 'create' && !chatBusy) refresh().catch(() => {}); }, 30000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden && current !== 'create') refresh().catch(() => {}); });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
