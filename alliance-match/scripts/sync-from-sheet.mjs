// Google スプレッドシート（マスタ）を読み、data/fixed-teams.json と data/team-rules.json を更新して公開ページを作り直す
//   SHEET_ID=<スプレッドシートID> node scripts/sync-from-sheet.mjs
//   node scripts/sync-from-sheet.mjs --from-dir <dir>   # dir/メンバー.csv, dir/運用ルール.csv を読む（テスト用）
// シートは「リンクを知っている人が閲覧可」以上で共有されている必要がある
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const fromDir = args.includes('--from-dir') ? args[args.indexOf('--from-dir') + 1] : null;
const sheetId = process.env.SHEET_ID;
if (!fromDir && !sheetId) { console.error('SHEET_ID が未設定です'); process.exit(2); }

// RFC4180 相当の CSV パーサ（引用符・改行入りセル対応）
export function parseCsv(text) {
  const rows = []; let row = []; let cell = ''; let q = false;
  text = text.replace(/^﻿/, '');
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; }
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

async function loadSheet(name) {
  if (fromDir) return fs.readFileSync(path.join(fromDir, `${name}.csv`), 'utf8');
  const url = `https://docs.google.com/spreadsheets/d/${sheetId}/gviz/tq?tqx=out:csv&sheet=${encodeURIComponent(name)}`;
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`);
  const text = await res.text();
  if (/^\s*</.test(text)) throw new Error(`${name}: CSV ではなく HTML が返りました（共有設定を確認）`);
  return text;
}

const yes = (v) => /^(○|◯|〇|TRUE|true|1|はい|yes)$/i.test(String(v ?? '').trim());
const num = (v) => { const n = parseFloat(String(v ?? '').replace(/[^\d.\-]/g, '')); return Number.isFinite(n) ? n : null; };
const RANKS = new Set(['R5', 'R4', 'R3', 'R2', 'R1']);

// ---- メンバー ----
const mem = parseCsv(await loadSheet('メンバー'));
const head = mem[0].map((h) => h.trim());
const col = (label) => { const i = head.indexOf(label); if (i < 0) throw new Error(`メンバー: 列「${label}」が見つかりません`); return i; };
const iTeam = col('チーム'), iName = col('名前'), iRank = col('階級'), iPow = col('戦力(M)'), iLead = col('リーダー候補'), iSub = col('サブ垢'), iMain = col('本垢');
const members = [];
const warnings = [];
for (const r of mem.slice(1)) {
  const name = (r[iName] ?? '').trim();
  if (!name) continue;
  const rank = (r[iRank] ?? '').trim().toUpperCase();
  if (!RANKS.has(rank)) warnings.push(`${name}: 階級「${r[iRank]}」が不明`);
  let team = (r[iTeam] ?? '').trim() || '未定';
  if (!/^[A-Z]$/.test(team) && team !== '未定' && team !== '脱退') { warnings.push(`${name}: チーム「${team}」が不明 → 未定`); team = '未定'; }
  members.push({ team, name, rank: RANKS.has(rank) ? rank : 'R3', power: num(r[iPow]), leader: yes(r[iLead]), sub: yes(r[iSub]), mainName: (r[iMain] ?? '').trim() });
}
if (members.length < 10) throw new Error(`メンバーが ${members.length} 人しか読めませんでした。中断します`);
const snap = { version: 1, alliance: 'and', updatedAt: new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' }), members };

// ---- 運用ルール ----
const ru = parseCsv(await loadSheet('運用ルール'));
const rules = { title: '', lead: '', period: '', sections: [] };
let inItems = false;
for (const r of ru) {
  const k = (r[0] ?? '').trim(); const v = (r[1] ?? '').trim();
  if (!inItems) {
    if (k === 'タイトル') rules.title = v;
    else if (k === '説明') rules.lead = v;
    else if (k === '期間') rules.period = v;
    else if (k === '区分') inItems = true;
    continue;
  }
  if (!k || !v) continue;
  let sec = rules.sections.find((s) => s.title === k);
  if (!sec) { sec = { title: k, items: [] }; rules.sections.push(sec); }
  sec.items.push(v);
}
if (!rules.title || !rules.sections.length) throw new Error('運用ルールが読めませんでした。中断します');

// ---- 書き出し（内容が変わったときだけ） ----
const write = (p, obj) => {
  const next = JSON.stringify(obj, null, 1) + '\n';
  const prev = fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '';
  // updatedAt だけの差分は更新扱いにしない
  const strip = (s) => s.replace(/"updatedAt": "[^"]*"/, '');
  if (strip(prev) === strip(next)) return false;
  fs.writeFileSync(p, next); return true;
};
const changed = [write(path.join(root, 'data/fixed-teams.json'), snap), write(path.join(root, 'data/team-rules.json'), rules)].some(Boolean);
for (const w of warnings) console.warn('警告:', w);
if (changed) {
  execFileSync(process.execPath, [path.join(root, 'scripts/build-teams-page.mjs')], { stdio: 'ignore' });
  console.log(`更新あり: 本垢 ${members.filter((m) => !m.sub && m.team !== '脱退').length} 人 / ルール ${rules.sections.length} 区分`);
} else {
  console.log('変更なし');
}
