#!/usr/bin/env python3
import json, re
from pathlib import Path
root=Path(__file__).resolve().parents[1]
p=root/'index.html'; s=p.read_text()
s=s.replace('<link rel="icon" href="data:,">', '''<meta name="description" content="DraftCaster is the ultimate NFL Draft simulator. Run all seven rounds for any of the 32 teams with trades, scouting, grades and shareable recap cards.">
<link rel="canonical" href="https://nfldraftcaster.com/">
<meta property="og:type" content="website"><meta property="og:site_name" content="NFL DraftCaster"><meta property="og:title" content="DraftCaster: The Ultimate NFL Draft Simulator"><meta property="og:description" content="Run all seven rounds for any of the 32 teams. Trade, draft, grade and share your class."><meta property="og:url" content="https://nfldraftcaster.com/"><meta property="og:image" content="https://nfldraftcaster.com/assets/draftcaster-card.jpg">
<meta name="twitter:card" content="summary_large_image"><meta name="twitter:title" content="DraftCaster: The Ultimate NFL Draft Simulator"><meta name="twitter:description" content="Run all seven rounds for any of the 32 teams."><meta name="twitter:image" content="https://nfldraftcaster.com/assets/draftcaster-card.jpg">
<link rel="icon" href="/assets/draftcaster-card.jpg">''')
s=s.replace('href="/css/embeds.css"','href="/css/embeds.css"')
s=s.replace('href="news-central.css"','href="/css/news-central.css"')
s=s.replace('src="/img/draftcaster-card.jpg"','src="/assets/draftcaster-card.jpg"')
s=s.replace('<option value="DAL" selected>Dallas Cowboys</option>','<option value="DAL">Dallas Cowboys</option>')
s=s.replace('Pick your team. Cowboys default. Jerry is waiting.','Pick any of the 32 teams. The war room is yours.')
s=s.replace('Data: How Bout Wow consensus board, team needs, GM tendencies, trade pricing in pipelines/draftcaster.','Data: DraftCaster consensus board, team needs, GM tendencies and trade pricing. Built by <a href="https://howboutwow.com/">How Bout Wow</a>.')
s=s.replace("lines.push('','howboutwow.com/draftcaster');","lines.push('','nfldraftcaster.com');")
s=s.replace("howboutwow.com/draftcaster · Consensus Big Board","nfldraftcaster.com · Consensus Big Board")
s=s.replace("function shareURL(){return 'https://howboutwow.com/draftcaster/#r='+enc(payload())}","function shareURL(){return location.origin+'/#r='+enc(payload())}")
s=s.replace('Grokbot media/profile fill still needed for this rank.','Profile fill still needed for this rank.')
s=s.replace("let curTeam=$('team').value||'DAL';", "let _q=new URLSearchParams(location.search).get('team'),_saved=localStorage.getItem('nfldraftcasterTeam'),_ref=/howboutwow\\.com/.test(document.referrer||'')?'DAL':null,curTeam=[_q,_saved,_ref,'MIA'].find(x=>x&&D.teams[x])||'MIA';")
s=s.replace("$('team').onchange=()=>{if(!D)return;intel();renderBoard();renderDraftBoard()};","$('team').onchange=()=>{localStorage.setItem('nfldraftcasterTeam',$('team').value);if(!D)return;intel();renderBoard();renderDraftBoard()};")
s=s.replace('src="news-central.js"','src="/js/news-central.js"')
# footer/nav + analytics placeholder + overflow guard before </body>, style before </head> last style? append style in head via first </head> none? document has no explicit? check
extra='''<style>html,body{max-width:100%;overflow-x:clip}*,*::before,*::after{box-sizing:border-box}img,iframe,video,canvas{max-width:100%}.wrap{margin-left:auto;margin-right:auto}.sitefoot{max-width:1600px;margin:0 auto;padding:18px 14px 28px;text-align:center;color:#536578;font-size:13px;line-height:1.6}.sitefoot a{color:#10283e;font-weight:700}@media(max-width:768px){.wrap{width:100%;padding-left:8px;padding-right:8px}.masthead img{max-width:100%}.clockstrip,.toolbar,.settingsheet{max-width:100%}}</style>'''
if '</head>' in s: s=s.replace('</head>',extra+'</head>',1)
else: s=s.replace('<body>',extra+'<body>',1)
foot='''<footer class="sitefoot"><nav><a href="/">Simulator</a> · <a href="/#news">Draft News</a> · <a href="/about/">About</a> · <a href="/privacy/">Privacy</a> · <a href="/terms/">Terms</a> · <a href="/contact/">Contact</a> · <a href="/feedback/">Feedback</a></nav><div>DraftCaster is an independent fan simulator, not affiliated with the NFL or any team. Built by <a href="https://howboutwow.com/">How Bout Wow</a>.</div></footer><script src="/js/analytics.js" defer></script>
<script>
  window.va = window.va || function () { (window.vaq = window.vaq || []).push(arguments); };
</script>
<script defer src="/_vercel/insights/script.js"></script>'''
s=s.replace('</body>',foot+'</body>')
p.write_text(s)

# news js clean
p=root/'js/news-central.js'; s=p.read_text()
s=s.replace("const FEED_URL = 'news_hub_feed.json';\n  const TAKES_URL = 'newbear_takes.json';\n  const AVATAR = '/mock-draft/nfl-draft-news-hero.jpg';","const FEED_URL = '/news/news_hub_feed.json';\n  const AVATAR = '/assets/nfl-draft-news-hero.jpg';")
s=s.replace("let feed = null, takes = {}, loadP = null, filter = 'All', openTake = null, openBlog = null, twitterLoading = false;","let feed = null, loadP = null, filter = 'All', openBlog = null, twitterLoading = false;")
s=re.sub(r"  function takeById.*?  function prospectHtml", "  function prospectHtml", s, flags=re.S)
s=s.replace("    if (filter === 'Newbear Take') return !!item.newbear_take_ref;\n","")
s=s.replace("    const take = b.newbear_take_ref && takeById(b.newbear_take_ref);\n","")
s=re.sub(r"      \$\{take \? `.*?` : ''\}\n", "", s, flags=re.S)
s=re.sub(r"    const cited =.*?\.join\(''\);\n", "", s, flags=re.S)
s=s.replace("      <h3>Newbear takes cited</h3>\n      ${cited || '<p class=\"nc-status\">No verified Newbear take cited.</p>'}\n","")
s=s.replace("'Newbear Take', ","")
s=s.replace("    } else if (openTake) {\n      $('story-' + openTake)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });\n","")
s=re.sub(r"    loadP = Promise\.all\(\[.*?\]\)\.then\(\(\[f, t\]\) => \{\n      feed = f;\n      takes = \{\};\n      \(t\.takes \|\| \[\]\)\.forEach\(x => \{ if \(x && x\.id && x\.confidence === 'confirmed_show_take'\) takes\[x\.id\] = x; \}\);\n      return feed;\n    \}\)", "    loadP = fetch(FEED_URL + '?v=2026-12-24', { cache: 'no-cache' }).then(r => { if (!r.ok) throw new Error('news_hub_feed.json HTTP ' + r.status); return r.json(); }).then(f => { feed = f; return feed; })", s, flags=re.S)
# remove take click handlers if any
s=re.sub(r".*data-take.*\n", "", s)
s=s.replace('Newbair','NFL Draft News')  # bylines stripped below; no author replacement
p.write_text(s)

# feed clean
p=root/'news/news_hub_feed.json'; d=json.loads(p.read_text())
d.pop('newbear_db',None); d.pop('newbear_takes',None)
d.pop('reporter',None); d.pop('byline_format',None)
d['disclosure']='NFL Draft News aggregates and summarizes public reporting with links to every original source.'
d['bio']='Draft order, declarations, stock watch, College Football Playoff risers and all-star invites, with what the news means for all 32 teams and the DraftCaster board.'
d['avatar']='/assets/nfl-draft-news-hero.jpg'
for b in d.get('briefs',[]):
    b.pop('byline',None)  # no draft news byline unless actual Newbear Lesniewski
    b.pop('newbear_take_ref',None)
    ctx=b.get('draft_context','')
    ctx=re.split(r'\s+(?:Newbear|fact-based / no verified Newbear)',ctx)[0].strip()
    b['draft_context']=ctx
for b in d.get('blogs',[]):
    b.pop('byline',None)
    b.pop('newbear_takes_cited',None)
    paras=[x for x in b.get('body_markdown','').split('\n\n') if 'Newbear' not in x and 'How Bout Wow' not in x and 'Noll Road' not in x]
    b['body_markdown']='\n\n'.join(paras)
    b['word_count']=len(b['body_markdown'].split())
p.write_text(json.dumps(d,indent=2,ensure_ascii=False)+'\n')
print('adapted')
