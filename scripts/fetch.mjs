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
const englishFeed = (id, name, sub, home, feed, { tier = 1, skip, substack, take = 10, why } = {}) => ({
  id, name, sub, home, tier, why, english: true,
  async fetch() {
    const all = feedItems(await getText(feed)).filter((i) => !skip?.test(i.title));
    // Some newsletters send an article twice, as text and as a short video note; keep the text.
    const items = all.filter((i) => !all.some((o) => o !== i && o.title === i.title && o.words > i.words)).slice(0, take);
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

// A writer whose site has no feed: `list` returns the newest essays as {title, url}, and each
// essay's own page says which month it is from. That page is read once; after that the date
// comes from the data already published.
const englishSite = (id, name, sub, home, list, { tier = 1, why } = {}) => ({
  id, name, sub, home, tier, why, english: true,
  async fetch() {
    const known = new Map((before?.sources?.find((s) => s.id === id)?.items ?? []).map((i) => [i.url, i.time]));
    return (await Promise.all((await list()).map(async (i) => {
      if (i.time) return i;
      if (known.get(i.url)) return { ...i, monthOnly: true, time: known.get(i.url) };
      const month = htmlToText(await getText(i.url)).match(new RegExp(`(?:${MONTHS.join('|')}) 20\\d\\d`))?.[0];
      return { ...i, monthOnly: true, time: month ? iso(`1 ${month} 12:00 UTC`) : null };
    }))).sort((a, b) => ((a.time ?? '') < (b.time ?? '') ? 1 : -1));
  },
});
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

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
    id: 'ruanyifeng', tier: 2, name: '阮一峰', sub: '科技爱好者周刊（中文）', home: 'https://www.ruanyifeng.com/blog/weekly/',
    why: '中文技术圈写得最久的个人作者之一，周刊已出四百多期，每周五更新。每期先写一个话题，再列工具、文章和资源。给两星是因为它以荐读为主，面广但不深。',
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
  {
    id: 'huanqiukexue', tier: 2, name: '环球科学', sub: '《科学美国人》中文版', home: 'https://www.huanqiukexue.com/',
    async fetch() {
      return feedItems(await getText('https://www.huanqiukexue.com/?feed=rss2')).map((i) => ({
        title: i.title, url: i.link, excerpt: i.description.slice(0, 240), time: iso(i.date),
      }));
    },
  },
  podcast('gushifm', 2, '故事FM', '亲历者自述', '5e280fad418a84a0461fb38b'),
  podcast('suijibodong', 2, '随机波动', '泛文化', '5e7cc741418a84a046b0c2bd'),
  podcast('huzuohuyou', 2, '忽左忽右', '历史文化沙龙', '5e4ee557418a84a0466737b7'),
  podcast('ritan', 2, '日谈公园', '聊天', '5e280faa418a84a0461f9ad8'),
  // ---- 其他: candidates on trial, kept apart from the main topics ----
  {
    id: 'nsd', tier: 1, name: '北大国发院', sub: '观点', home: 'https://www.nsd.pku.edu.cn/sylm/gd/index.htm',
    async fetch() {
      // The school's "观点" page lists its scholars' essays; each links to the article itself.
      const html = await getText('https://www.nsd.pku.edu.cn/sylm/gd/index.htm');
      const list = html.slice(html.indexOf('class="page-header">观点'));
      return [...list.matchAll(/<h4 class="title"><a href="([^"]+)"[^>]*>([\s\S]*?)<\/a><\/h4>\s*<span class="date">([\d-]+)<\/span>/g)]
        .map(([, href, title, date]) => ({
          title: clean(title.replace(/<[^>]+>/g, '')),
          url: new URL(href.replace(/&amp;/g, '&'), 'https://www.nsd.pku.edu.cn/sylm/gd/index.htm').href,
          time: iso(`${date}T08:00:00+08:00`),
        }))
        .sort((a, b) => (a.time < b.time ? 1 : -1))
        .slice(0, 15);
    },
  },
  {
    id: 'ftchinese', tier: 1, name: 'FT中文网', sub: '一周热门', home: 'https://www.ftchinese.com/',
    async fetch() {
      return feedItems(await getText('https://www.ftchinese.com/rss/hotstoryby7day'))
        .filter((i) => !/新闻小测/.test(i.title))
        .slice(0, 15)
        .map((i) => ({ title: i.title, url: i.link, excerpt: i.description.slice(0, 240), time: iso(i.date) }));
    },
  },
  // ---- 个人博客: people writing first-hand about what they do. `why` is shown on the page. ----
  englishFeed('eladgil', 'Elad Gil', '硅谷投资人', 'https://blog.eladgil.com/', 'https://blog.eladgil.com/feed', {
    substack: 'blog.eladgil.com', take: 5,
    why: '硅谷知名的独立投资人，早期投过一批明星公司，看得到各家 AI 公司的内部节奏。一年只写几篇，但常成为圈内讨论的起点，《2027 年 AI 的十倍加速》就是他写的。',
  }),
  englishSite('paulgraham', 'Paul Graham', 'YC 联合创始人', 'https://paulgraham.com/articles.html', async () => {
    const html = await getText('https://paulgraham.com/articles.html');
    return [...html.matchAll(/<a href="([a-z0-9]+\.html)">([^<]+)<\/a>/g)].slice(0, 5)
      .map(([, page, title]) => ({ title: htmlToText(title), url: `https://paulgraham.com/${page}` }));
  }, { why: '2005 年创办创业孵化器 Y Combinator，看过几千家公司从零开始。文章讲怎么创业、怎么思考、怎么写作，几乎没有行话，写的是规律而不是新闻，放几年再读也不过时。' }),
  englishSite('amodei', 'Dario Amodei', 'Anthropic CEO', 'https://www.darioamodei.com/', async () => {
    const html = await getText('https://www.darioamodei.com/');
    return [...html.matchAll(/<a href="(\/(?:essay|post)\/[^"]+)"[^>]*>([^<]+)<\/a>/g)]
      .map(([, path, title]) => ({ title: htmlToText(title), url: `https://www.darioamodei.com${path}` }));
  }, { why: '头部 AI 公司掌门人亲自写的长文，谈 AI 的风险、监管和对社会的影响，最长的一篇有两万多词。他的判断会直接影响行业和政策。读的时候要记得他有公司立场。' }),
  englishFeed('drfeifei', '李飞飞', '斯坦福教授、AI 科学家', 'https://drfeifei.substack.com/', 'https://drfeifei.substack.com/feed', {
    skip: /^Coming soon$/i, take: 5,
    why: 'ImageNet 的缔造者，创办了做空间智能的 World Labs（今年并入 AMD）。文章不多，每篇都讲清一个大问题：世界模型是什么、AI 为什么要保持开放科学。',
  }),
  {
    id: 'karpathy', tier: 1, name: 'Andrej Karpathy', sub: 'AI 研究员', home: 'https://karpathy.bearblog.dev/blog/', english: true,
    why: 'OpenAI 创始成员、前特斯拉 AI 负责人。最会把大模型讲明白的人之一，“软件 3.0”这类说法就出自他。年度大模型复盘尤其值得看。',
    async fetch() {
      // Two blogs: short essays on Bear, long technical pieces on GitHub Pages.
      const feeds = await Promise.all(['https://karpathy.bearblog.dev/feed/', 'https://karpathy.github.io/feed.xml'].map(getText));
      return feeds.flatMap(feedItems)
        // The GitHub feed has no summaries: its descriptions are whole pages, styles included.
        .map((i) => ({ title: i.title, url: i.link.replace(/^http:/, 'https:'), time: iso(i.date), excerpt: /[{}]/.test(i.description) ? '' : i.description.slice(0, 240) }))
        .sort((a, b) => (a.time < b.time ? 1 : -1)).slice(0, 5);
    },
  },
  englishFeed('mollick', 'Ethan Mollick', '沃顿商学院教授', 'https://www.oneusefulthing.org/', 'https://www.oneusefulthing.org/feed', {
    substack: 'www.oneusefulthing.org', take: 5,
    why: '专门研究 AI 怎么改变工作和教育。每次新模型出来他都亲手试，再写给普通人看，也常和企业高管聊落地情况。一个月一两篇，全部免费，是这一栏里最实用的。',
  }),
  englishFeed('evans', 'Benedict Evans', '科技行业分析师', 'https://www.ben-evans.com/essays', 'https://www.ben-evans.com/benedictevans?format=rss', {
    take: 5,
    why: '前 a16z 合伙人，现在独立写作。擅长用历史上的技术周期对照今天的 AI，专问“谁能赚到钱”，不知道的就直说不知道。一年四五篇，篇篇有分量。',
  }),
  englishSite('marks', 'Howard Marks', '橡树资本联合创始人', 'https://www.oaktreecapital.com/insights/memos', async () => {
    const html = await getText('https://www.oaktreecapital.com/insights/memos');
    return [...html.matchAll(/datetime=">?([\d-]{10})T[^>]*>[^<]*<\/time>\s*<a class="oc-title-link" href="(\/insights\/memo\/[^"]+)">([^<]+)/g)]
      .slice(0, 5).map(([, date, path, title]) => ({ title: htmlToText(title), url: `https://www.oaktreecapital.com${path}`, time: iso(`${date}T12:00:00Z`) }));
  }, { why: '投资备忘录写了三十多年，巴菲特说过收到会第一个打开。讲市场周期、风险和泡沫，最近五篇里有三篇在谈 AI 和泡沫。想懂财经，这是最好的一手材料之一。' }),
  englishFeed('danwang', 'Dan Wang', '中国科技观察者', 'https://danwang.co/', 'https://danwang.co/feed/', {
    take: 5,
    why: '在中国做过多年科技产业分析，著有《Breakneck》。以年度长信出名，一封一万多词，把硅谷和中国放在一起比较，有大量亲历细节。一年通常只有一封，多在年初发。',
  }),
  englishFeed('brooks', 'Rodney Brooks', '机器人学家、iRobot 联合创始人', 'https://rodneybrooks.com/blog/', 'https://rodneybrooks.com/feed/', {
    take: 5,
    why: '做了几十年机器人，前 MIT 人工智能实验室主任。2018 年公开写下对自动驾驶、机器人、AI 的预测，每年元旦给自己对答案。给热潮降温，他最有资格。',
  }),
  englishFeed('normaltech', 'Narayanan 与 Kapoor', 'AI as Normal Technology', 'https://www.normaltech.ai/', 'https://www.normaltech.ai/feed', {
    substack: 'www.normaltech.ai', take: 5,
    why: '普林斯顿的两位学者 Arvind Narayanan 和 Sayash Kapoor 合写。核心观点是 AI 会像电一样慢慢渗透，而不是一夜颠覆，并用研究和数据来论证。正好和“十倍加速”派对着看。',
  }),
  englishFeed('raschka', 'Sebastian Raschka', '大模型技术作者', 'https://magazine.sebastianraschka.com/', 'https://magazine.sebastianraschka.com/feed', {
    skip: /Video Course/i, substack: 'magazine.sebastianraschka.com', take: 5,
    why: '《从零构建大模型》的作者。新模型一出，他就画图拆解内部结构，中美开源模型都讲。这一栏里技术门槛最高，想弄懂原理再看；少数文章要付费。',
  }),
  englishFeed('interconnects', 'Nathan Lambert', 'Interconnects', 'https://www.interconnects.ai/', 'https://www.interconnects.ai/feed', {
    substack: 'www.interconnects.ai', take: 5,
    why: '亲手训练过开源大模型 Olmo 的研究员，现在主持一家做开放 AI 科研的非营利机构。写模型怎么训练、中美开源模型谁领先，观点鲜明。立场偏向开源；少数文章要付费。',
  }),
  englishFeed('importai', 'Jack Clark', 'Import AI 周报', 'https://jack-clark.net/', 'https://importai.substack.com/feed', {
    take: 5,
    why: 'Anthropic 联合创始人，当过科技记者。每周从大量论文里挑几篇，讲清楚做了什么、为什么重要，篇末常附一则自己写的科幻短篇。读的时候要记得他有公司立场。',
  }),
  englishFeed('damodaran', 'Aswath Damodaran', '估值与市场', 'https://aswathdamodaran.blogspot.com/', 'https://aswathdamodaran.blogspot.com/feeds/posts/default?alt=rss&max-results=15', {
    take: 5,
    why: '纽约大学金融学教授，公认的估值权威。拿真实公司和市场数据一步步算给你看，连课程都免费公开。文章很长，想学会自己判断一家公司值多少钱，就看他。',
  }),
  englishFeed('construction-physics', 'Brian Potter', 'Construction Physics', 'https://www.construction-physics.com/', 'https://www.construction-physics.com/feed', {
    skip: /^(?:Reading List|Top Construction Physics Posts)\b/i, substack: 'www.construction-physics.com', take: 5, // skip the link round-ups; keep the essays
    why: '做了 15 年结构工程师。专讲东西是怎么造出来的、为什么变便宜或变贵：炼油厂、电视机、火箭发动机、盖房子。资料扎实，能补上只看 AI 新闻看不到的实体产业。',
  }),
  englishFeed('deanball', 'Dean Ball', 'AI 政策', 'https://www.hyperdimensional.co/', 'https://www.hyperdimensional.co/feed', {
    tier: 2, substack: 'www.hyperdimensional.co', take: 5,
    why: '在白宫参与过美国 AI 政策的制定，现在在 OpenAI 工作。讲监管背后的真实考虑，外人很少能写出来。给两星是因为话题偏美国政策，而且有雇主立场。',
  }),
  englishFeed('jasonwei', 'Jason Wei', 'AI 研究员', 'https://www.jasonwei.net/blog', 'https://www.jasonwei.net/blog?format=rss', {
    tier: 2, take: 5,
    why: '“思维链”论文的第一作者，先后在谷歌和 OpenAI 做研究。写一线研究员眼里的行业变化和职业体会，坦率好读。给两星是因为每篇只有几百到一千来词，点到为止。',
  }),
  englishFeed('dalio', 'Ray Dalio', '桥水基金创始人', 'https://raydalio.substack.com/', 'https://raydalio.substack.com/feed', {
    tier: 2, take: 5,
    why: '从债务周期和大国兴衰看宏观经济，数据扎实，全部免费。给两星是因为他反复用同一套“大周期”框架，读过几篇后新意会变少，也常顺带推自己的书。',
  }),
  englishFeed('kk', 'Kevin Kelly', '《连线》创始执行主编', 'https://kk.org/thetechnium/', 'https://kk.org/thetechnium/feed/', {
    tier: 2, skip: /^Weekly Links/i, take: 5,
    why: '《失控》的作者，每周一篇短文，角度新鲜，也常写亲身走访中国的见闻。给两星是因为篇幅短，更像灵感随笔，不是深入分析。',
  }),
  {
    id: 'wangchuan', tier: 2, name: '王川', sub: '硅谷投资观察（中文）', home: 'https://chuan.us/',
    why: '这一栏少有的中文作者。用思科、英特尔、美光几十年的股价和利润讲泡沫与周期，有数据也有趣，适合对照今天的 AI 股。给两星是因为更新不稳定，文章也多是连载。',
    async fetch() {
      const [xml, page] = await Promise.all([getText('https://chuan.us/feed'), getText('https://chuan.us/')]);
      // The feed's dates are when a post was uploaded, often weeks late and several at once;
      // the front page gives the day each was written, as （MM/DD/YYYY） after the link.
      const written = (url) => {
        const at = page.indexOf(`href="${url}"`);
        const [, m, d, y] = (at < 0 ? '' : htmlToText(page.slice(at - 3, at + 600).replace(/^[^>]*>/, ''))).match(/[（(](\d{1,2})\/(\d{1,2})\/(\d{4})[)）]/) ?? [];
        return y && iso(`${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}T12:00:00Z`);
      };
      return feedItems(xml).slice(0, 5).map((i) => {
        const url = i.link.replace(/\?utm_.*$/, '');
        return { title: i.title.replace(/^王川\s*[:：]\s*/, ''), url, excerpt: i.description.slice(0, 240), time: written(url) || iso(i.date) };
      });
    },
  },
  // ---- Guides to what people are writing and posting, linking straight to the originals ----
  {
    // The posts on X that the AI world is discussing. X itself cannot be read without paying;
    // the AINews newsletter (now part of Latent Space) reads it daily and links every post.
    id: 'xposts', tier: 2, name: 'X 热帖', sub: 'AI 圈（英文）', home: 'https://news.latent.space/',
    async fetch() {
      const xml = await getText('https://www.latent.space/feed');
      const issues = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].map((m) => m[1])
        .filter((b) => /<title>[^<]*(?:<!\[CDATA\[)?\s*\[AINews\]/.test(b) && b.includes('AI Twitter Recap')).slice(0, 2);
      const seen = new Set();
      return issues.flatMap((body) => {
        const time = iso(body.match(/<pubDate>(.*?)<\/pubDate>/)?.[1]);
        const from = body.indexOf('AI Twitter Recap'), to = body.indexOf('AI Reddit Recap', from);
        // Each bullet is "<b>headline</b>: details (links to the posts)". Nested bullets
        // ("Architecture", "Pricing") make no sense apart from their parent, so only the
        // outermost ones are taken.
        let depth = 0;
        const bullets = [];
        for (const part of body.slice(from, to < 0 ? undefined : to).split(/(?=<\/?ul[\s>]|<li[\s>])/)) {
          if (/^<ul/.test(part)) depth++;
          else if (/^<\/ul/.test(part)) depth--;
          else if (/^<li/.test(part) && depth === 1) bullets.push(part.replace(/^<li[^>]*>/, ''));
        }
        return bullets.flatMap((li) => {
          const [, head, rest] = li.match(/^\s*(?:<p[^>]*>)?\s*<b>([\s\S]*?)<\/b>([\s\S]*?)(?:<\/p>|<\/li>|$)/) ?? [];
          const post = rest?.match(/https:\/\/(?:x|twitter)\.com\/(\w+)\/status\/\d+/);
          if (!post || seen.has(post[0])) return [];
          seen.add(post[0]);
          return [{
            title: htmlToText(head).replace(/[:：]\s*$/, ''), url: post[0], time, meta: [`@${post[1]}`],
            excerpt: htmlToText(rest).replace(/^[\s:：]+/, '').slice(0, 240),
          }];
        }).slice(0, 10);
      });
    },
  },
  {
    // TLDR's edition for founders. Each issue's page links straight to the essays it picked,
    // on their authors' own blogs or on X; the lead stories come first.
    id: 'tldr-founders', tier: 2, name: 'TLDR Founders', sub: '创业长文精选（英文）', home: 'https://tldr.tech/founders',
    async fetch() {
      const issues = feedItems(await getText('https://tldr.tech/api/rss/founders')).slice(0, 5);
      const lists = await Promise.all(issues.map(async ({ link, date }) => {
        const html = await getText(link);
        return [...html.matchAll(/<article[^>]*>([\s\S]*?)<\/article>/g)].flatMap(([, a]) => {
          const [, href, head] = a.match(/<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/) ?? [];
          const text = htmlToText(head ?? '');
          if (!href || !text || /\(Sponsor\)/i.test(text)) return [];
          const url = new URL(href.replace(/&(?:amp;)+/g, '&'));
          for (const k of [...url.searchParams.keys()]) if (k.startsWith('utm_')) url.searchParams.delete(k);
          const minutes = text.match(/\((\d+) minute read\)/)?.[1];
          return [{
            title: text.replace(/\s*\((?:\d+ minute read|[\w ]{3,20})\)\s*$/, ''), url: url.href, time: iso(date),
            meta: [url.hostname.replace(/^www\./, ''), ...(minutes ? [`${minutes} 分钟`] : [])],
            excerpt: htmlToText(a.slice(a.indexOf('</a>') + 4)).slice(0, 240),
          }];
        }).slice(0, 4);
      }));
      return lists.flat();
    },
  },
  {
    // Techmeme's editors pick the tech stories being talked about, essays first posted on X
    // among them. Headlines stay in English: there are far too many a day to translate by hand.
    id: 'techmeme', tier: 2, name: 'Techmeme', sub: '科技头条（英文）', home: 'https://www.techmeme.com/',
    async fetch() {
      const xml = await getText('https://www.techmeme.com/feed.xml');
      // The headline inside each description links to the story itself, not to Techmeme.
      const story = new Map([...xml.matchAll(/<item>[\s\S]*?<link>([^<]+)<\/link>[\s\S]*?<B><A HREF="([^"]+)"[\s\S]*?<\/item>/g)]
        .map(([, link, href]) => [link, href.replace(/&amp;/g, '&')]));
      return feedItems(xml).slice(0, 15).map((i) => {
        // "Headline (Author/Outlet)"; the description repeats both and then gives the opening lines.
        const [, title, by] = i.title.match(/^([\s\S]*)\s\(([^()]*)\)$/) ?? [null, i.title, ''];
        return {
          title, url: story.get(i.link) ?? i.link, time: iso(i.date),
          excerpt: (i.description.split(/\s—\s/)[1] ?? '').slice(0, 240),
          meta: by ? [by.replace('/', ' · ')] : [],
        };
      });
    },
  },
  englishFeed('semianalysis', 'SemiAnalysis', '半导体与算力', 'https://newsletter.semianalysis.com/', 'https://newsletter.semianalysis.com/feed',
    { substack: 'newsletter.semianalysis.com' }),
  englishFeed('dwarkesh', 'Dwarkesh Patel', '长访谈', 'https://www.dwarkesh.com/', 'https://www.dwarkesh.com/feed', { substack: 'www.dwarkesh.com' }),
  englishFeed('chinatalk', 'ChinaTalk', '中国科技政策', 'https://www.chinatalk.media/', 'https://www.chinatalk.media/feed',
    { substack: 'www.chinatalk.media' }),
];

async function previous() {
  try { return await getJson(PREVIOUS_URL); } catch {}
  try { return JSON.parse(await readFile(OUT, 'utf8')); } catch {}
  return null;
}

const before = await previous();
// The copy in the repository. It only fills in for a source the live site has nothing for yet:
// *.substack.com refuses GitHub's servers most of the time, so a new one could stay empty for hours.
const stored = await readJsonFile(OUT, null);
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
    const old = [before, stored].map((d) => d?.sources?.find((s) => s.id === info.id)).find((s) => s?.items?.length);
    console.log(`${info.id}: FAILED (${err.message})${old ? ', keeping the previous items' : ''}`);
    return { ...info, updatedAt: old?.updatedAt ?? null, items: old?.items ?? [] };
  }
}));

if (!sources.some((s) => s.updatedAt === now)) throw new Error('every source failed');

// Topic of each source, for the page's top navigation. The page lists the topics in
// its own order; within a topic, sources appear in the order written here. A source
// missing from this table lands in 'life', after the listed ones.
const TOPIC = {
  zhihu: 'life', 'zhihu-daily': 'life', guokr: 'life', huanqiukexue: 'life',
  latepost: 'biz',
  // In AI 科技 the Chinese sources come first and the English ones after them.
  jiqizhixin: 'ai',
  semianalysis: 'ai', dwarkesh: 'ai', chinatalk: 'ai',
  // 个人博客: three stars first, then two.
  eladgil: 'blog', paulgraham: 'blog', amodei: 'blog', drfeifei: 'blog', karpathy: 'blog', mollick: 'blog',
  evans: 'blog', marks: 'blog', danwang: 'blog', brooks: 'blog', normaltech: 'blog', raschka: 'blog',
  interconnects: 'blog', importai: 'blog', damodaran: 'blog', 'construction-physics': 'blog',
  ruanyifeng: 'blog', deanball: 'blog', jasonwei: 'blog', dalio: 'blog', kk: 'blog', wangchuan: 'blog',
  zhangxiaojun: 'podcast', latetalk: 'podcast', sv101: 'podcast', '42zhangjing': 'podcast',
  luanfanshu: 'podcast', zhixing: 'podcast', shangye: 'podcast',
  gushifm: 'podcast', suijibodong: 'podcast', huzuohuyou: 'podcast', ritan: 'podcast',
  v2ex: 'share', skills: 'share',
  // On trial.
  ftchinese: 'other', nsd: 'other',
  xposts: 'other', 'tldr-founders': 'other', techmeme: 'other',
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
