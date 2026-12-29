# 热榜速读

把几个中文热榜和信息源放在一个安静的页面里：知乎热榜、知乎日报、V2EX、晚点、七档中文播客（张小珺商业访谈录、晚点聊、硅谷101、42章经、乱翻书、知行小酒馆、商业就是这样）、阮一峰周刊、果壳、机器之心、GitHub 上的 Skill 排行榜，几个英文来源（SemiAnalysis、Dwarkesh Patel、ChinaTalk），以及二十多位作者的个人博客。点条目在新标签页打开原站，本页留在原处。

线上地址：<https://news.hackerfun.org/>。

每个来源有一个深度星级（★★★ 深度、★★ 有料、★ 消遣，标准与 HackerFun 主站相同，定义在 `scripts/fetch.mjs` 的 `tier` 字段），页面顶部的三个按钮按星级筛选来源。旁边的“只看一手”按单篇文章筛选，只留下一手文章，一篇都不剩的来源会隐藏，默认关闭，可以和星级同时用，选择记在浏览器里。

来源还按话题分成七类（生活、商业财经、AI 科技、个人博客、音频、分享，以及放试用来源的“其他”，对应 `scripts/fetch.mjs` 里的 `TOPIC` 表），页面顶部的导航栏按话题切换。某个话题在当前筛选下没有来源时，页面会提示，并给出“显示全部来源”的按钮。

每篇文章都标了是一手还是二手。判断的办法是问：拿掉这篇，世上会不会少一条事实？会少的是一手，包括亲历（自己做过、见过）、采访（自己问来的）、实测（自己测出、查出的）；不会少的是二手，包括分析（事实是公开的，判断是自己的）、转述（把别人的内容重讲一遍）、汇总（链接清单）。先查 `scripts/item-origins.json`（人工判断，按网址），没有的再走 `scripts/item-kind.mjs` 里的规则，规则也不管的就用该来源的默认类别（`scripts/origins.json` 的 `kind`，新加来源时要补上，漏了抓取时会警告）。由规则判断的在页面上标“自动”。规则故意偏严：宁可漏掉一手，也不让二手混进来。拿规则没见过的 24 篇 TLDR 旧文测，判对 18 篇，错的 6 篇全是漏标。

“个人博客”一栏收的是个人署名写的文章：投资人、创始人、研究员、学者各自的博客，每人取最新几篇。名字一律用作者本名，刊物名（如 Import AI、Interconnects）写在后面的小字里。每个人的介绍（是谁、履历、为什么关注、给两星的原因）写在 `scripts/authors.json`，人工维护，显示在页面上各人的名字下面。没有 RSS 的网站（Paul Graham、Dario Amodei、Howard Marks）直接读文章列表页。

“X 精选”和“X 热度榜”都取自 AINews 邮件（X 本身要付费才能读）：前者每期一篇，列出最近 5 期，按主题分要点，每条要点下面是 X 原帖的按钮；后者是它的 “Top tweets (by engagement)”，按互动量排。“X 精选”的中文概要是手写的，放在 `scripts/digests/xposts.json`（按期的网址归档，要点以第一个没用过的 X 帖子编号为键）；还没写中文的期次先显示英文。来历和排序标准写在 `scripts/guides.json`，显示在页面上这两个来源的名字下面。

数据超过 6 小时没有更新时，页面顶部会提示数据可能过期；某个来源最近一次没抓到、沿用旧内容超过 1 小时时，它的标题旁会写“此来源 X 小时前更新”。页面上的“X 分钟前”每分钟自动刷新。

- `site/` — 页面本体（单文件 `index.html`）和数据快照 `data/hot.json`
- `scripts/fetch.mjs` — 逐个抓取各来源的公开接口或 RSS，生成 `site/data/hot.json`；某个来源失败时沿用它上一次的内容（每个来源记有自己的 `updatedAt`），全部来源都失败时以非零状态退出
- `scripts/translations/` — 英文来源标题的中文翻译，人工维护（`titles.json` 只有标题，`semianalysis.json` 是早先连副标题一起翻的一批）。键可以是英文标题，也可以是文章网址；标题按宽松方式匹配（忽略大小写、引号、破折号和标点），上游小改标题不会丢翻译。文件写坏时脚本跳过它并打印警告，不会中断抓取。没翻译的新文章显示英文；标题翻了而摘要没翻的，英文摘要以灰色小字显示
- `scripts/digests/` — 英文文章的中文导读，人工维护，按文章网址索引
- “Skill 排行榜”一栏是 GitHub 上星数最高的 agent skill 仓库（仓库搜索接口），每个仓库的一句话中文简介写在 `scripts/translations/skills.json`
- `.github/workflows/pages.yml` — 抓取并部署到 GitHub Pages（自定义域名 news.hackerfun.org）。触发方式：推送代码；GitHub 定时任务每小时排四次（第 7、22、37、52 分钟，GitHub 常会跳过一部分）；也可以手动或由外部定时器通过 `workflow_dispatch` 触发。抓取全部失败时，定时 / 手动运行直接失败，线上保留上一次成功的部署；推送时改用线上现有的数据部署（`scripts/keep-live-data.mjs`），读不到线上数据就失败，绝不用仓库里旧的快照覆盖线上数据

## 本地预览

```sh
node scripts/fetch.mjs          # 可选：刷新数据
python3 -m http.server -d site  # 打开 http://localhost:8000
```

## 已知限制

- 知乎的回答正文接口需要登录并有反爬校验，所以页面里只有热榜自带的问题说明摘录，看回答要跳转到知乎。
- 手机上点知乎条目会先在新标签页打开本站的一个中转地址（`#go=<网址>`），再由这个标签页跳到知乎：直接打开知乎链接会被交给知乎 App，而知乎的手机网页在拒绝“打开 App”后会关掉由别的网页用脚本打开的标签页。

## 片单标记（`site/movies/`）

豆瓣 Top 250 和 IMDb Top 250 的观影标记墙：点格子右上角的圆圈标记“看过”，点格子本身可以标“想看”、跳到各播放源搜索这部片，并记下哪个播放源有、播放页网址是什么。

- `site/movies/index.html` — 页面本体；标记存在浏览器 localStorage，可在“播放源与备份”里导出 / 导入
- `site/movies/data/movies.json` — 两个榜单合并后的片单（由脚本生成）
- `scripts/build-movies.mjs` — 拉取豆瓣榜单快照并与 `scripts/movies/imdb-top250.json` 合并；影片进出豆瓣榜或豆瓣换了编号时 id 会变，脚本把它用过的旧 id 记在 `alts` 里，页面据此把旧 id 下的标记迁到新 id
- `site/movies/config.js` — 登录与云端同步的配置；留空时不显示登录，标记只存本地
- 播放源默认有欧乐影院和爱壹帆，搜索网址可在页面里修改或添加

```sh
node scripts/build-movies.mjs   # 刷新片单
```

### 开启登录和云端同步（可选）

登录用的是 Firebase（Google 账号、邮箱登录链接），标记存在 Firestore 里，每个账号只能读写自己的那一份。

1. 在 [Firebase 控制台](https://console.firebase.google.com/) 新建一个项目（免费的 Spark 方案即可）。
2. **Authentication → 登录方法**：启用 “Google”；启用 “电子邮件/密码”，并勾选其中的 “电子邮件链接（无密码登录）”。
3. **Authentication → 设置 → 授权网域**：添加网站的域名（本站是 `news.hackerfun.org`）。
4. **Firestore Database**：创建数据库（生产模式），把“规则”换成：

   ```
   rules_version = '2';
   service cloud.firestore {
     match /databases/{database}/documents {
       match /users/{uid} {
         allow read, write: if request.auth != null && request.auth.uid == uid;
       }
     }
   }
   ```

5. **项目设置 → 你的应用**：添加一个 Web 应用，把给出的 `firebaseConfig` 填进 `site/movies/config.js`。这段配置是公开信息，可以提交；数据靠上面的规则和授权网域保护。

第一次在某个浏览器登录时，本地已有的标记会和云端合并；之后以云端为准，多台设备实时同步。
