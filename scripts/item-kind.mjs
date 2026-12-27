// Decides, article by article, whether the information is first-hand or second-hand.
// First-hand: 亲历 (own experience), 采访 (own reporting), 实测 (own tests or data).
// Second-hand: 分析 (own judgement on public facts), 转述 (retelling), 汇总 (a list of links).
//
// item-origins.json holds the articles judged by hand (URL -> kind) and always wins.
// New articles go through the rules below, first match wins, and an article no rule
// covers gets its source's usual kind (`kind` in origins.json). The rules lean strict:
// under 只看一手 a second-hand article slipping in is worse than a first-hand one missed,
// so a source that mixes the two defaults to second-hand and needs a sign to count.
export const FIRSTHAND = { 亲历: true, 采访: true, 实测: true, 分析: false, 转述: false, 汇总: false };

const title = (re, kind) => (it) => re.test(`${it.original ?? ''} ${it.title}`) && kind;
const excerpt = (re, kind) => (it) => re.test(it.excerpt ?? '') && kind;
const host = (it) => { try { return new URL(it.url).hostname.replace(/^www\./, ''); } catch { return ''; } };

// A podcast episode is first-hand when the guest talks about their own work: someone who
// makes things, not an investor, lawyer or scholar commenting on the news.
const MAKER = /创始人|CEO|CTO|COO|总裁|董事长|总经理|负责人|从业者|作家|记者|员工|创业者|运动员|导演/i;
const COMMENTATOR = /合伙人|投资|Ventures|Capital|Partners|Fund|律师事务所|分析师|策略师|教授|学者|研究者|研究院|影评|评论家|主编|博主|博士/i;
const NEWS_TALK = /解读|详解|拆解|领读|复盘|盘点|聊聊|之后|季报|招股书|冲击|背后/;
const guest = (it) => {
  const talk = /对话|对谈|访谈|专访/.test(it.title);
  const g = (it.guests ?? '').split(/本期主播|主播\s*[|｜:：]|时间轴|时间线|剪辑|【你将听到】|\[\d\d:/)[0];
  if (!g && NEWS_TALK.test(it.title) && !talk) return '分析';
  if (MAKER.test(g) && !COMMENTATOR.test(g)) return '采访';
  return talk && !COMMENTATOR.test(g) ? '采访' : '分析';
};

// Accounts that run their own benchmarks, and accounts that mostly pass on other people's news.
const X_TESTERS = /^(artificialanlys|arena|lmarena_ai|semianalysis_|metr_evals|epochairesearch|valsai|scale_ai)$/i;
const X_RELAYS = /^(kimmonismus|testingcatalog|_akhaliq|rohanpaul_ai|theturingpost|dair_ai|omarsar0|scaling01|resilientcyber|therundownai|polymarket)$/i;
const REPORTERS = /(^|\.)(ft|wsj|bloomberg|nytimes|reuters|theinformation|washingtonpost|theguardian|wired|404media|restofworld|businessinsider|cnbc|politico|axios|theatlantic|newyorker|economist|fortune|forbes|apnews|bbc|thecut|scmp|nikkei|theverge|propublica|semafor|technologyreview)\.(com|co|org|uk|co\.uk)$/;

const RULES = {
  guokr: [title(/^\s*[\p{Script=Han}]{2,4}\s*[｜|]/u, '亲历')],
  latepost: [title(/独家|专访|对话|访谈/, '采访'), title(/消费税|新规|财报|底盘/, '分析')],
  jiqizhixin: [title(/实测/, '实测'), excerpt(/(本文|论文)[^。]{0,8}(第一|共同|通讯)作者/, '亲历')],
  semianalysis: [title(/\bwar\b|congress|export control|policy|election|backlash|bipartisan|roundup|recap|\bwrap\b|monday|jensen/i, '分析')],
  dwarkesh: [title(/ [–—-] \w|debate|touring/i, '采访'), excerpt(/watch now|listen now|touring|^["“]/i, '采访'), title(/benchmark/i, '实测')],
  chinatalk: [title(/wartalk|interview|\bwith [A-Z]\w+ [A-Z]/, '采访'), excerpt(/^[A-Z][\w.]+ [A-Z]\w+ on /, '采访')],
  ftchinese: [excerpt(/^[^，。：:]{2,16}[：:]/, '分析'), title(/意味着什么|吗[？?]?\s*$|为什么|为何|如何|盘点|赢家|展望|启示/, '分析')],
  eladgil: [title(/discussion w|interview|conversation|fireside|transcript/i, '采访'), excerpt(/fireside|transcript/i, '采访'), title(/\b(my|we|our)\b/i, '亲历')],
  raschka: [title(/from scratch|experiment|benchmarking|hands-on|^using/i, '实测'), title(/^my /i, '亲历')],
  deanball: [excerpt(/career news|^introducing|\bjoining\b/i, '亲历')],
  karpathy: [title(/year in review/i, '分析')],
  interconnects: [title(/artifacts|latest open/i, '汇总'), title(/podcast/i, '分析'), title(/\bmy (recent|talk|visit|trip)|\bour (letter|new|first)\b|advice|open letter/i, '亲历'), excerpt(/research note|\bour (data|analysis|own)\b/i, '实测')],
  mollick: [title(/gpt|claude|gemini|fable|mythos|opus|grok|guide|work with|\bi (built|made|slept)|while i/i, '实测')],
  damodaran: [title(/teaching|classes|data update/i, '亲历')],
  normaltech: [title(/new paper|announcing|introducing/i, '实测'), excerpt(/case stud|evidence from|^introducing|\bwe (tested|ran|measured|find|found|built)\b/i, '实测')],
  kk: [title(/china|asia|travel|trip/i, '亲历')],
  zhangxiaojun: [title(/领读|解读|技术报告|产业史观/, '分析')],
  latetalk: [guest], sv101: [guest], shangye: [guest], suijibodong: [guest],
  luanfanshu: [title(/解读|拆解|聊起/, '分析'), guest],
  zhixing: [title(/故事会/, '亲历')],
  huzuohuyou: [title(/亲临|亲历|采风|游记|往事|漫谈旅行/, '亲历')],
  ritan: [title(/指南|地理|历史|帝王|帝国|王朝|十六国|悲歌|灾难|补课|漫威|电影|新书/, '分析')],
  skills: [title(/awesome/i, '汇总')],
  xposts: [(it) => {
    const who = (it.url.match(/x\.com\/([^/]+)\//) ?? [])[1] ?? '';
    return X_TESTERS.test(who) ? '实测' : X_RELAYS.test(who) && '转述';
  }],
  'tldr-founders': [
    title(/census|survey|benchmark report|state of|\bstudy\b|our data|\bi (looked at|analy[sz]ed|tested|tracked)|we (looked at|analy[sz]ed|tested|tracked)/i, '实测'),
    // Companies that publish numbers from their own platform.
    (it) => /(^|\.)(stripe|sparktoro|vercel|openai|anthropic|ramp|carta|revenuecat|econlab\.substack|openrouter)\.(com|ai)$/.test(host(it)) && /\d/.test(`${it.title} ${it.excerpt}`) && '实测',
    (it) => host(it) === 'steveblank.com' && '亲历',
    title(/\binterview\b|\b(CEO|CTO|COO|VP|founder)\b.* on /i, '采访'), (it) => REPORTERS.test(host(it)) && '采访', excerpt(/\b(discusses|talks about|in conversation|joins us)\b/i, '采访'),
    title(/\b(how|what|why|when) (we|i)\b|\b(our|my) (team|company|startup|first|journey|business)\b/i, '亲历'),
    excerpt(/\b(I|we) (built|launched|started|run|sold|shipped|founded|grew)\b|surveyed \d/i, '亲历'),
  ],
  techmeme: [
    title(/^\s*(study|report|research|chinese state media|survey)\b[^:]{0,30}:/i, '转述'),
    title(/an? (interview|q&a) with/i, '采访'),
    (it) => (/\/opinions?\//.test(it.url) ? '分析' : REPORTERS.test(host(it)) ? '采访' : host(it) === 'x.com' && '亲历'),
  ],
};

export function ruleKind(sourceId, it, usual) {
  for (const rule of RULES[sourceId] ?? []) {
    const kind = rule(it);
    if (kind) return kind;
  }
  return usual;
}
