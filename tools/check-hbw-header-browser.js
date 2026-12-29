// Dec 28, 2026: standalone DraftCaster is always neutral. No How Bout Wow header via ?from=howboutwow, referrer, or session.
const fs=require('fs'),path=require('path');
const root=path.join(__dirname,'..');
const files=['index.html','news/index.html','draft-order/index.html','about/index.html','contact/index.html','feedback/index.html','privacy/index.html','terms/index.html','lib/news-share.js'];
for(const rel of files){const t=fs.readFileSync(path.join(root,rel),'utf8');
  if(/hbw-header|dc_hbw_nav|parentOrganization/.test(t)) throw new Error(rel+' still carries How Bout Wow header/branding');
}
console.log('neutral standalone check ok');
