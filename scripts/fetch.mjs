#!/usr/bin/env node
// Fetches every source and writes site/data/hot.json.
// A source that fails keeps the items it had in the last published data; the run
// only exits non-zero when nothing at all could be fetched.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = resolve(HERE, '../site/data/hot.json');
const PREVIOUS_URL = 'http://news.hackerfun.org/data/hot.json';
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';

async function get(url, init = {}) {
  const res = await fetch(url, {
    ...init,
    headers: { 'User-Agent': UA, ...init.headers },
    signal: AbortSignal.timeout(25000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res;
}
const getJson = async (url, init) => (await get(url, init)).json();
const getText = async (url, init) => (await get(url, init)).text();

const clean = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const iso = (v) => {
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};
// A hand-maintained JSON file. A missing or malformed file is skipped with a warning
// rather than stopping the whole run, so one typo cannot freeze the published data.
async function readJsonFile(path, fallback = {}) {
  let text;
  try { text = await readFile(path, 'utf8'); } catch (err) {
    if (err.code !== 'ENOENT') console.warn(`WARNING: cannot read ${path}: ${err.message}`);
    return fallback;
  }
  try { return JSON.parse(text); } catch (err) {
    console.warn(`WARNING: skipping ${path}, it is not valid JSON: ${err.message}`);
    if (process.env.GITHUB_ACTIONS) console.log(`::warning file=${path}::not valid JSON, skipped: ${err.message}`);
    return fallback;
  }
}
const wan = (n) => (n >= 10000 ? `${(n / 10000).toFixed(1).replace(/\.0$/, '')} 万` : String(n));

// Entity decoding in one pass, so "&amp;lt;" becomes "&lt;" and not "<".
const NAMED = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '—', ndash: '–', hellip: '…',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', middot: '·', copy: '©', reg: '®', trade: '™', times: '×',
};
const decodeEntities = (s) =>
  String(s ?? '').replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, (m, e) => {
    if (e[0] !== '#') return NAMED[e.toLowerCase()] ?? m;
    const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1));
    try { return String.fromCodePoint(n); } catch { return m; }
  });
// Only real tags and comments are removed: "<" must be followed by a tag name and
// then only attribute-shaped text, so "a<b", "x < y > z" or "a<b 和 c>" survive.
const TAG = /<!--[\s\S]*?-->|<\/?[a-z][a-z0-9-]*(?::[a-z][a-z0-9-]*)?(?:\s+[a-z_:][\w:.-]*(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'<>=`]+))?)*\s*\/?>/gi;
const htmlToText = (html) => clean(decodeEntities(String(html ?? '').replace(TAG, ' ')));

// Minimal feed reader: RSS <item> blocks and Atom <entry> blocks of well-formed feeds.
// A field's text is XML first (CDATA, or escaped markup), then HTML: unwrap or
// unescape the XML once, then drop the tags and decode the HTML entities.
function feedItems(xml) {
  const decode = (s) => {
    const raw = String(s ?? '');
    const cdata = raw.match(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/);
    return htmlToText(cdata ? cdata[1] : decodeEntities(raw));
  };
  return [...xml.matchAll(/<(item|entry)>([\s\S]*?)<\/\1>/g)].map(([, , body]) => {
    const tag = (name) => decode(body.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`))?.[1]);
    return {
      title: tag('title'),
      link: tag('link') || body.match(/<link[^>]*rel="alternate"[^>]*href="([^"]+)"/)?.[1] || body.match(/<link[^>]*href="([^"]+)"/)?.[1] || '',
      date: tag('pubDate') || tag('published') || tag('updated'),
      description: tag('description') || tag('summary'),
      creator: tag('dc:creator'), author: tag('author'),
      words: tag('content:encoded').split(' ').filter(Boolean).length,
    };
  });
}

// An English-language feed. Titles are given their Chinese translation later; see translate().
// substack: the newsletter's host. Its archive listing says which posts are for paying
// subscribers and how long each is in full; set against the length of the public text
// in the feed, that gives the share a non-subscriber can read.
const englishFeed = (id, name, sub, home, feed, { tier = 1, skip, substack } = {}) => ({
  id, name, sub, home, tier, english: true,
  async fetch() {
    const items = feedItems(await getText(feed)).filter((i) => !skip?.test(i.title)).slice(0, 10);
    const posts = new Map();
    if (substack) {
      try {
        const archive = await getJson(`https://${substack}/api/v1/archive?sort=new&limit=25`);
        for (const post of archive.posts ?? archive) posts.set(post.canonical_url, post);
      } catch (err) {
        console.log(`${id}: no archive listing (${err.message}), paid posts are not marked`);
      }
    }
    return items.map((i) => {
      const post = posts.get(i.link);
      const paid = post && post.audience !== 'everyone';
      return {
        title: i.title, url: i.link, excerpt: i.description.slice(0, 240), time: iso(i.date),
        paid: paid || undefined,
        free: paid && post.wordcount ? Math.min(100, Math.round((i.words / post.wordcount) * 100)) : undefined,
      };
    });
  },
});

// A Chinese podcast on 小宇宙. There is no public API; the show's page embeds its
// newest episodes as JSON. Episodes are audio only, so items link to the player page.
const podcast = (id, tier, name, sub, pid) => ({
  id, tier, name, sub, home: `https://www.xiaoyuzhoufm.com/podcast/${pid}`,
  async fetch() {
    const html = await getText(`https://www.xiaoyuzhoufm.com/podcast/${pid}`);
    const page = JSON.parse(html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/)[1]);
    return page.props.pageProps.podcast.episodes.slice(0, 10).map((e) => ({
      title: clean(e.title), url: `https://www.xiaoyuzhoufm.com/episode/${e.eid}`, excerpt: clean(e.description).slice(0, 240),
      meta: [`${Math.round(e.duration / 60)} 分钟`], time: iso(e.pubDate),
    }));
  },
});

// tier is the depth rating shown as a filter on the page: 1 深度 (★★★), 2 有料 (★★), 3 消遣 (★).
const SOURCES = [
  {
    id: 'zhihu', tier: 3, name: '知乎', sub: '热榜', home: 'https://www.zhihu.com/hot',
    async fetch() {
      const body = await getJson('https://api.zhihu.com/topstory/hot-list?limit=50&reverse_order=0', {
        headers: { Accept: 'application/json' },
      });
      return body.data.map((entry) => {
        const t = entry.target ?? {};
        // Question ids exceed Number.MAX_SAFE_INTEGER, so read them from string fields
        // rather than the numeric target.id that JSON.parse has already rounded.
        const id = (t.url ?? '').match(/(\d+)\/?$/)?.[1] ?? (entry.card_id ?? '').match(/(\d+)$/)?.[1];
        return {
          title: clean(t.title),
          url: id && `https://www.zhihu.com/question/${id}`,
          excerpt: clean(t.excerpt),
          meta: [clean(entry.detail_text).replace(/\s+/g, ''), `${wan(t.answer_count ?? 0)} 回答`],
          isNew: Boolean(entry.debut),
          image: entry.children?.find((c) => c.thumbnail)?.thumbnail ?? '',
        };
      });
    },
  },
  {
    id: 'zhihu-daily', tier: 2, name: '知乎日报', sub: '今日', home: 'https://daily.zhihu.com/',
    async fetch() {
      const body = await getJson('https://daily.zhihu.com/api/4/news/latest');
      return body.stories.map((s) => ({ title: clean(s.title), url: s.url, meta: [clean(s.hint)] }));
    },
  },
  {
    id: 'v2ex', tier: 2, name: 'V2EX', sub: '分享创造', home: 'https://www.v2ex.com/go/create',
    async fetch() {
      // The node's newest topics; the site-wide hot list was mostly small talk.
      const list = await getJson('https://www.v2ex.com/api/topics/show.json?node_name=create');
      return list.map((t) => ({
        title: clean(t.title), url: t.url, excerpt: htmlToText(t.content).slice(0, 300),
        meta: [`${t.replies} 回复`], time: iso(t.created * 1000),
      }));
    },
  },
  {
    // The most-starred GitHub repositories of agent skills, each with a one-line
    // Chinese summary written by hand (translations/skills.json); a repository
    // without one falls back to its own description.
    id: 'skills', tier: 2, name: 'Skill 排行榜', sub: 'GitHub 星数', brief: true,
    home: 'https://github.com/search?q=agent+skills&type=repositories&s=stars&o=desc',
    async fetch() {
      const zh = await readJsonFile(resolve(HERE, 'translations/skills.json'));
      const search = (q) => getJson(
        `https://api.github.com/search/repositories?q=${encodeURIComponent(q)}&sort=stars&order=desc&per_page=40`,
        { headers: {
          Accept: 'application/vnd.github+json',
          ...(process.env.GITHUB_TOKEN ? { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {}),
        } },
      );
      // Two keyword searches, plus two topic searches that are only trusted when the
      // repository also calls itself a skill: the topics are used loosely.
      const [byAgent, byClaude, topicAgent, topicClaude] = await Promise.all([
        search('agent skills in:name,description'), search('claude skills in:name,description'),
        search('topic:agent-skills'), search('topic:claude-skills'),
      ]);
      const saysSkill = (r) => /skill/i.test(`${r.name} ${r.description ?? ''}`);
      const repos = new Map();
      for (const r of [...byAgent.items, ...byClaude.items, ...[...topicAgent.items, ...topicClaude.items].filter(saysSkill)]) {
        repos.set(r.full_name, r);
      }
      return [...repos.values()]
        .sort((a, b) => b.stargazers_count - a.stargazers_count)
        .slice(0, 20)
        .map((r) => ({
          title: r.full_name, url: r.html_url, excerpt: zh[r.full_name] ?? clean(r.description),
          meta: [`${wan(r.stargazers_count)} 星`],
        }));
    },
  },
  {
    id: 'latepost', tier: 1, name: '晚点', sub: 'LatePost', home: 'https://www.latepost.com/',
    async fetch() {
      const body = await getJson('https://www.latepost.com/news/get-news-data', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'page=1&limit=10&programa=',
      });
      return body.data.map((a) => ({
        title: clean(a.title), url: `https://www.latepost.com${a.detail_url ?? `/news/dj_detail?id=${a.id}`}`, excerpt: clean(a.abstract),
        meta: [clean(a.release_time)],
      }));
    },
  },
  podcast('zhangxiaojun', 1, '张小珺', '商业访谈录', '626b46ea9cbbf0451cf5a962'),
  podcast('latetalk', 1, '晚点聊', 'LateTalk', '61933ace1b4320461e91fd55'),
  podcast('sv101', 2, '硅谷101', '科技深度专题', '5e5c52c9418a84a04625e6cc'),
  podcast('42zhangjing', 2, '42章经', 'AI 创业', '648b0b641c48983391a63f98'),
  podcast('luanfanshu', 2, '乱翻书', '互联网圆桌', '61358d971c5d56efe5bcb5d2'),
  podcast('zhixing', 2, '知行小酒馆', '投资理财', '6013f9f58e2f7ee375cf4216'),
  podcast('shangye', 2, '商业就是这样', '商业案例', '6022a180ef5fdaddc30bb101'),
  {
    id: 'ruanyifeng', tier: 2, name: '阮一峰', sub: '科技爱好者周刊', home: 'https://www.ruanyifeng.com/blog/weekly/',
    async fetch() {
      return feedItems(await getText('https://www.ruanyifeng.com/blog/atom.xml')).map((i) => ({
        title: i.title, url: i.link.replace(/^http:/, 'https:'), excerpt: i.description.slice(0, 240), time: iso(i.date),
      }));
    },
  },
  {
    id: 'guokr', tier: 2, name: '果壳', sub: '科学人', home: 'https://www.guokr.com/scientific/',
    async fetch() {
      const list = await getJson('https://www.guokr.com/beta/proxy/science_api/articles?retrieve_type=by_category&page=1');
      return list.map((a) => ({
        title: clean(a.title), url: `https://www.guokr.com/article/${a.id}/`, excerpt: clean(a.summary),
        meta: [clean(a.author?.nickname)], time: iso(a.date_published),
      }));
    },
  },
  {
    id: 'jiqizhixin', tier: 2, name: '机器之心', sub: '文章库', home: 'https://www.jiqizhixin.com/articles',
    async fetch() {
      const body = await getJson('https://www.jiqizhixin.com/api/article_library/articles.json?sort=time&page=1&per=30');
      // Pieces signed 新闻资讯 are company announcements, not the site's own reporting.
      return body.articles.filter((a) => clean(a.author) !== '新闻资讯').map((a) => ({
        title: clean(a.title), url: `https://www.jiqizhixin.com/articles/${a.slug}`, excerpt: clean(a.content).slice(0, 300),
        meta: [clean(a.author)], time: iso(`${String(a.publishedAt).replace(/\//g, '-').replace(' ', 'T')}:00+08:00`),
      }));
    },
  },
  // ---- 其他: candidates on trial, kept apart from the main topics ----
  {
    id: 'huanqiukexue', tier: 2, name: '环球科学', sub: '《科学美国人》中文版', home: 'https://www.huanqiukexue.com/',
    async fetch() {
      return feedItems(await getText('https://www.huanqiukexue.com/?feed=rss2')).map((i) => ({
        title: i.title, url: i.link, excerpt: i.description.slice(0, 240), time: iso(i.date),
      }));
    },
  },
  {
    id: 'dili360', tier: 2, name: '中国国家地理', sub: '官网文章', home: 'https://www.dili360.com/',
    async fetch() {
      // No feed: article links are read from the home page. Links given in full are the
      // site's own announcements, so only the site-relative ones are kept.
      const html = await getText('https://www.dili360.com/');
      const seen = new Set();
      return [...html.matchAll(/<a[^>]+href="(\/article\/[^"]+\.htm)"[^>]*>([\s\S]*?)<\/a>/g)]
        .map(([, path, inner]) => ({
          url: `https://www.dili360.com${path}`,
          title: clean(inner.replace(/<[^>]+>/g, ' ')).replace(/\s*作者[:：].*$/, ''),
        }))
        .filter((x) => x.title.length > 5 && !seen.has(x.url) && seen.add(x.url))
        .slice(0, 15);
    },
  },
  {
    id: 'thepaper-sixiang', tier: 2, name: '澎湃', sub: '思想', home: 'https://www.thepaper.cn/channel_25952',
    async fetch() {
      // The channel page embeds its article list as JSON.
      const html = await getText('https://www.thepaper.cn/channel_25952');
      const page = JSON.parse(html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/)[1]).props.pageProps;
      return [...(page.topData?.data?.recommendImg ?? []), ...page.data.data.list].map((a) => ({
        title: clean(a.name), url: `https://www.thepaper.cn/newsDetail_forward_${a.contId}`,
        meta: [clean(a.nodeInfo?.name), clean(a.pubTime)],
      }));
    },
  },
  {
    id: 'gcores', tier: 2, name: '机核', sub: '游戏与流行文化', home: 'https://www.gcores.com/',
    async fetch() {
      return feedItems(await getText('https://www.gcores.com/rss')).slice(0, 15).map((i) => ({
        title: i.title, url: i.link, excerpt: i.description.slice(0, 240), time: iso(i.date),
      }));
    },
  },
  {
    id: 'douban-books', tier: 2, name: '豆瓣读书', sub: '新书速递', home: 'https://book.douban.com/latest',
    async fetch() {
      const html = await getText('https://book.douban.com/latest');
      return html.split('<li class="media clearfix">').slice(1).map((block) => {
        const link = block.match(/<h2[^>]*>\s*<a[^>]*href="(https:\/\/book\.douban\.com\/subject\/\d+\/)"[^>]*>([\s\S]*?)<\/a>/);
        if (!link) return null;
        const text = (re) => clean((block.match(re)?.[1] ?? '').replace(/<[^>]+>/g, ''));
        const rating = text(/<span class="font-small fleft">([\d.]+)<\/span>/);
        return {
          title: clean(link[2]), url: link[1], excerpt: text(/subject-abstract[^>]*>([\s\S]*?)<\/p>/),
          meta: [rating && `豆瓣 ${rating}`, text(/\((\d+人评价)\)/)],
        };
      }).filter(Boolean).slice(0, 20);
    },
  },
  podcast('gushifm', 2, '故事FM', '亲历者自述', '5e280fad418a84a0461fb38b'),
  podcast('suijibodong', 2, '随机波动', '泛文化', '5e7cc741418a84a046b0c2bd'),
  podcast('huzuohuyou', 2, '忽左忽右', '历史文化沙龙', '5e4ee557418a84a0466737b7'),
  podcast('ritan', 2, '日谈公园', '聊天', '5e280faa418a84a0461f9ad8'),
  englishFeed('semianalysis', 'SemiAnalysis', '半导体与算力', 'https://newsletter.semianalysis.com/', 'https://newsletter.semianalysis.com/feed',
    { substack: 'newsletter.semianalysis.com' }),
  englishFeed('dwarkesh', 'Dwarkesh', '长访谈', 'https://www.dwarkesh.com/', 'https://www.dwarkesh.com/feed', { substack: 'www.dwarkesh.com' }),
  englishFeed('importai', 'Import AI', 'AI 周报', 'https://jack-clark.net/', 'https://importai.substack.com/feed',
    { substack: 'importai.substack.com' }),
  englishFeed('interconnects', 'Interconnects', '模型与开源', 'https://www.interconnects.ai/', 'https://www.interconnects.ai/feed',
    { substack: 'www.interconnects.ai' }),
  englishFeed('chinatalk', 'ChinaTalk', '中国科技政策', 'https://www.chinatalk.media/', 'https://www.chinatalk.media/feed',
    { substack: 'www.chinatalk.media' }),
  englishFeed('damodaran', 'Damodaran', '估值与市场', 'https://aswathdamodaran.blogspot.com/', 'https://aswathdamodaran.blogspot.com/feeds/posts/default?alt=rss&max-results=15'),
  englishFeed('construction-physics', 'Construction Physics', '基建与制造', 'https://www.construction-physics.com/', 'https://www.construction-physics.com/feed',
    { skip: /^Reading List\b/i, substack: 'www.construction-physics.com' }), // the weekly link round-ups; keep the essays

];

async function previous() {
  try { return await getJson(PREVIOUS_URL); } catch {}
  try { return JSON.parse(await readFile(OUT, 'utf8')); } catch {}
  return null;
}

const before = await previous();
const now = new Date().toISOString();
const sources = await Promise.all(SOURCES.map(async ({ fetch: run, ...info }) => {
  try {
    const items = (await run())
      .filter((x) => x.title && x.url)
      .map((x) => ({ ...x, meta: (x.meta ?? []).filter(Boolean) }));
    if (items.length === 0) throw new Error('no items');
    console.log(`${info.id}: ${items.length} items`);
    return { ...info, updatedAt: now, items };
  } catch (err) {
    const old = before?.sources?.find((s) => s.id === info.id);
    console.log(`${info.id}: FAILED (${err.message})${old ? ', keeping the previous items' : ''}`);
    return { ...info, updatedAt: old?.updatedAt ?? null, items: old?.items ?? [] };
  }
}));

if (!sources.some((s) => s.updatedAt === now)) throw new Error('every source failed');

// Topic of each source, for the page's top navigation. The page lists the topics in
// its own order; within a topic, sources appear in the order written here. A source
// missing from this table lands in 'life', after the listed ones.
const TOPIC = {
  zhihu: 'life', 'zhihu-daily': 'life', guokr: 'life',
  // In each topic the Chinese sources come first and the English ones after them.
  ruanyifeng: 'ai', jiqizhixin: 'ai',
  semianalysis: 'ai', dwarkesh: 'ai', importai: 'ai', interconnects: 'ai', chinatalk: 'ai',
  latepost: 'biz',
  damodaran: 'biz', 'construction-physics': 'biz',
  zhangxiaojun: 'podcast', latetalk: 'podcast', sv101: 'podcast', '42zhangjing': 'podcast',
  luanfanshu: 'podcast', zhixing: 'podcast', shangye: 'podcast',
  v2ex: 'share', skills: 'share',
  // On trial; within the topic, text sources first, then podcasts.
  huanqiukexue: 'other', dili360: 'other', 'thepaper-sixiang': 'other', gcores: 'other', 'douban-books': 'other',
  gushifm: 'other', suijibodong: 'other', huzuohuyou: 'other', ritan: 'other',
};
const position = (id) => { const i = Object.keys(TOPIC).indexOf(id); return i < 0 ? Infinity : i; };
sources.sort((a, b) => position(a.id) - position(b.id));
for (const src of sources) src.topic = TOPIC[src.id] ?? 'life';

// ---- Chinese titles for the English feeds ----
// Translated by hand: translations/titles.json maps an English title to its Chinese
// title; translations/semianalysis.json is an earlier batch that also carries a
// Chinese summary. A key may also be the article's URL. Titles are matched loosely
// (case, quotes, dashes and punctuation ignored), so a small edit to a title upstream
// keeps its translation. A post in neither file is shown in English.
// Reading digests (导读): Chinese summaries of individual articles, written by hand and
// kept in digests/<source id>.json, keyed by article URL. Each has a lead, sections of
// points, an optional note and the title's translation.
const digests = (id) => readJsonFile(resolve(HERE, 'digests', `${id}.json`));

const titleKey = (s) => String(s ?? '').normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');
const urlKey = (u) => String(u ?? '').trim().replace(/^https?:\/\//i, '').replace(/^www\./i, '').replace(/[?#].*$/, '').replace(/\/+$/, '').toLowerCase();
// A lookup by URL, exact title, then loose title.
function table(obj) {
  const exact = new Map(), loose = new Map(), urls = new Map();
  for (const [k, v] of Object.entries(obj ?? {})) {
    if (/^https?:\/\//i.test(k)) { urls.set(urlKey(k), v); continue; }
    exact.set(k, v);
    const lk = titleKey(k);
    if (lk && !loose.has(lk)) loose.set(lk, v);
  }
  return (title, url) => urls.get(urlKey(url)) ?? exact.get(title) ?? loose.get(titleKey(title));
}

async function translate() {
  const read = (name) => readJsonFile(resolve(HERE, 'translations', name));
  const titles = table(await read('titles.json'));
  const withSummary = table(await read('semianalysis.json'));
  let missing = 0;
  for (const src of sources.filter((s) => s.english)) {
    const byUrl = await digests(src.id);
    for (const it of src.items) {
      const en = it.original ?? it.title;
      const digest = byUrl[it.url];
      if (digest) it.digest = { lead: digest.lead, sections: digest.sections ?? [], note: digest.note || undefined };
      const pair = withSummary(en, it.url);
      const title = titles(en, it.url);
      const zh = Array.isArray(pair) && pair[0] ? { title: pair[0], excerpt: pair[1] }
        : typeof title === 'string' && title ? { title }
        : digest?.title_zh && { title: digest.title_zh };
      if (zh) {
        Object.assign(it, { title: zh.title, original: en });
        // The excerpt stays the feed's English one unless a Chinese summary exists;
        // excerptEn tells the page to show it as secondary text.
        if (zh.excerpt) { it.excerpt = zh.excerpt; delete it.excerptEn; } else if (it.excerpt) it.excerptEn = true;
      } else { it.title = en; delete it.original; delete it.excerptEn; missing++; }
    }
  }
  console.log(`translation: ${missing} titles still in English`);
}
await translate();
await mkdir(dirname(OUT), { recursive: true });
await writeFile(OUT, JSON.stringify({ updatedAt: now, sources }, null, 1) + '\n');
console.log(`wrote ${sources.reduce((n, s) => n + s.items.length, 0)} items to ${OUT}`);
