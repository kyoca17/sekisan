// data/fixed-teams.json から公開用のチーム表(teams.html)とチャット用テキストを作る
//   node scripts/build-teams-page.mjs [rows.json]
// rows.json を渡すと [team,name,rank,power,leader,sub,mainName] の配列から data/fixed-teams.json を作り直す
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataPath = path.join(root, 'data/fixed-teams.json');
if (process.argv[2]) {
  const rows = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
  const members = rows.map(([team, name, rank, power, leader, sub, mainName]) => ({ team, name, rank, power, leader: !!leader, sub: !!sub, mainName: mainName || '' }));
  fs.writeFileSync(dataPath, JSON.stringify({ version: 1, alliance: 'and', updatedAt: new Date().toISOString().slice(0, 10), members }, null, 1) + '\n');
}
const snap = JSON.parse(fs.readFileSync(dataPath, 'utf8'));
const members = snap.members;
const labels = [...new Set(members.map((m) => m.team))].filter((t) => t && t !== '未定').sort();
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const rk = { R5: 0, R4: 1, R3: 2, R2: 3, R1: 4 };
// 並び順: リーダー候補 → R5・R4 → 戦力順
const order = (a, b) => (b.leader - a.leader) || (rk[a.rank] - rk[b.rank]) || ((b.power ?? 0) - (a.power ?? 0));
const isR4 = (m) => m.rank === 'R4' || m.rank === 'R5';

const text = [`【固定チーム表】同盟 ${snap.alliance}（${snap.updatedAt} 時点）`, 'リーダー候補を先頭に書いています。R4 が各チームの運営、リーダー候補は R4 不在時の代理です。サブ垢は本垢と同じチームです。', ''];
let cards = '';
for (const L of labels) {
  const mains = members.filter((m) => m.team === L && !m.sub).sort(order);
  const subs = members.filter((m) => m.team === L && m.sub).sort(order);
  const r4 = mains.filter(isR4);
  const ld = mains.filter((m) => m.leader);
  const pow = mains.reduce((s, m) => s + (m.power || 0), 0);
  text.push(`■ チーム${L}（${mains.length}人）`);
  if (ld.length) text.push(`リーダー候補: ${ld.map((m) => m.name).join('、')}`);
  if (r4.length) text.push(`R4: ${r4.map((m) => m.name).join('、')}`);
  text.push(mains.map((m) => (m.leader ? `★${m.name}` : m.name)).join(' / '));
  if (subs.length) text.push(`サブ垢: ${subs.map((m) => m.name).join('、')}`);
  text.push('');
  cards += `<section class="team t${L}"><h2>チーム${L} <small>${mains.length}人 ・ 総戦力 ${Math.round(pow * 10) / 10}M</small></h2>
<ul>${mains.map((m) => `<li class="${isR4(m) ? 'r4' : ''}${m.leader ? ' lead' : ''}"><span class="rank">${m.rank}</span><span class="name">${esc(m.name)}</span>${m.leader ? '<span class="tag">リーダー候補</span>' : ''}<span class="pow">${m.power != null ? m.power.toFixed(1) + 'M' : ''}</span></li>`).join('')}</ul>
${subs.length ? `<p class="subs">サブ垢: ${subs.map((m) => esc(m.name) + (m.mainName ? `（${esc(m.mainName)}）` : '')).join('、')}</p>` : ''}</section>`;
}
const unassigned = members.filter((m) => !m.sub && (!m.team || m.team === '未定'));
if (unassigned.length) text.push(`未定: ${unassigned.map((m) => m.name).join('、')}`);

const html = `<!doctype html>
<html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(snap.alliance)} 固定チーム表</title>
<style>
:root{--bg:#f4f6f9;--card:#fff;--ink:#17202b;--soft:#5d6b7c;--line:#dde3ea;--acc:#2f6fb5;color-scheme:light}
@media(prefers-color-scheme:dark){:root{--bg:#121820;--card:#1b2330;--ink:#e9eef4;--soft:#9fb0c3;--line:#2c3744;--acc:#7fb2ec;color-scheme:dark}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.5 -apple-system,"Hiragino Sans","Noto Sans JP",sans-serif;padding:16px}
header{max-width:1100px;margin:0 auto 12px}h1{font-size:22px;margin:0 0 4px}header p{margin:0;color:var(--soft);font-size:13px}
.grid{max-width:1100px;margin:0 auto;display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:14px}
.team{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:14px 16px;border-top:6px solid var(--acc)}
.tA{--acc:#2f6fb5}.tB{--acc:#2e9e63}.tC{--acc:#c99a12}.tD{--acc:#d9772b}.tE{--acc:#8b5cd6}.tF{--acc:#1f9c9c}.tG{--acc:#c94f8b}.tH{--acc:#d64545}.tI{--acc:#4f7fd9}
h2{font-size:18px;margin:0 0 8px;color:var(--acc)}h2 small{font-size:12px;color:var(--soft);font-weight:400;margin-left:6px}
ul{list-style:none;margin:0;padding:0}li{display:flex;align-items:center;gap:8px;padding:5px 0;border-bottom:1px dashed var(--line)}li:last-child{border-bottom:0}
.rank{font-size:11px;font-weight:700;color:var(--soft);min-width:24px}.r4 .rank{color:#fff;background:var(--acc);border-radius:4px;padding:1px 4px;text-align:center}
.name{flex:1;min-width:0;overflow-wrap:anywhere}.lead .name{font-weight:700}.lead{background:color-mix(in srgb,var(--acc) 8%,transparent);margin:0 -8px;padding-left:8px;padding-right:8px;border-radius:6px}
.tag{font-size:11px;color:var(--acc);border:1px solid var(--acc);border-radius:10px;padding:0 6px;white-space:nowrap}
.pow{font-size:12px;color:var(--soft);font-variant-numeric:tabular-nums}
.subs{margin:10px 0 0;font-size:12px;color:var(--soft)}
footer{max-width:1100px;margin:16px auto 0;font-size:12px;color:var(--soft)}
</style></head><body>
<header><h1>同盟 ${esc(snap.alliance)} ・ 固定チーム表</h1><p>${snap.updatedAt} 時点。各チームの先頭がリーダー候補（R4 不在時の代理）。R4 が各チームの運営。サブ垢は本垢と同じチーム（かっこ内は本垢）。</p></header>
<div class="grid">${cards}</div>
<footer>本垢 ${members.filter((m) => !m.sub).length} 人 ・ サブ垢 ${members.filter((m) => m.sub).length} 人。</footer>
</body></html>`;
fs.writeFileSync(path.join(root, 'teams.html'), html);
fs.writeFileSync(path.join(root, 'teams.txt'), text.join('\n').trim() + '\n');
console.log(text.join('\n').trim());
