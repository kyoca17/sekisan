// 固定チーム分け(メンバーマスターの本垢をチームに割り当てる)
import { mainAccounts } from './members.js?v=20';

const KEY = 'alliance-match:fixed:v1';
export const teamLabelOf = (i) => String.fromCharCode(65 + (i % 26)) + (i >= 26 ? Math.floor(i / 26) : '');
export const isR4 = (m) => m.rank === 'R4' || m.rank === 'R5';

export function emptyFixed(teamCount = 7) {
  return { version: 1, teamCount, assign: {}, updatedAt: '' };
}
export function normalizeFixed(f) {
  const out = emptyFixed();
  if (f && typeof f === 'object') {
    out.teamCount = Math.min(26, Math.max(1, Number(f.teamCount) || 7));
    if (f.assign && typeof f.assign === 'object') for (const [k, v] of Object.entries(f.assign)) if (k && typeof v === 'string' && v) out.assign[k] = v;
    out.updatedAt = f.updatedAt || '';
  }
  return out;
}
export function loadFixed() {
  try { const raw = localStorage.getItem(KEY); return raw ? normalizeFixed(JSON.parse(raw)) : null; } catch (_) { return null; }
}
export function saveFixed(f) {
  f.updatedAt = new Date().toISOString();
  try { localStorage.setItem(KEY, JSON.stringify(f)); } catch (_) { /* 保存不可でも続ける */ }
  return f;
}
export const labelsFor = (n) => Array.from({ length: n }, (_, i) => teamLabelOf(i));

/** 本垢のチーム(サブ垢は本垢に付く) */
export function teamOf(member, master, fixed) {
  if (member.sub && member.mainName) {
    const main = master.members.find((m) => !m.sub && m.name === member.mainName);
    if (main) return fixed.assign[main.name] || '';
  }
  return fixed.assign[member.name] || '';
}

/**
 * 自動振り分け。
 * 1) R4・R5 を戦力順に各チーム1人 → 2) リーダー候補を候補の少ないチームへ
 * 3) 残り(不参加気味を除く)を戦力の高い人から総戦力の低いチームへ(人数上限あり)
 * 4) 不参加気味の人を人数の少ないチームへ
 */
export function autoAssign(master, teamCount) {
  const labels = labelsFor(teamCount);
  const mains = mainAccounts(master).filter((m) => m.name);
  const byPower = (a, b) => (b.power ?? 0) - (a.power ?? 0);
  const assign = {};
  const teams = labels.map((label) => ({ label, members: [], power: 0, leaders: 0, r4: 0, active: 0 }));
  const put = (t, m) => { assign[m.name] = t.label; t.members.push(m); if (m.activity !== 'absent') { t.power += m.power ?? 0; t.active++; } if (m.leader) t.leaders++; if (isR4(m)) t.r4++; };
  const lowestPower = (list) => list.reduce((a, b) => (b.power < a.power ? b : a));

  const r4s = mains.filter(isR4).sort(byPower);
  const rest = mains.filter((m) => !isR4(m));
  r4s.forEach((m, i) => { if (i < teams.length) put(teams[i], m); else rest.push(m); });

  const active = rest.filter((m) => m.activity !== 'absent').sort(byPower);
  const absent = rest.filter((m) => m.activity === 'absent').sort(byPower);
  const cap = Math.ceil((r4s.length + active.length) / teams.length);
  const open = () => { const o = teams.filter((t) => t.active < cap); return o.length ? o : teams; };

  for (const m of active.filter((x) => x.leader)) {
    const o = open();
    const fewest = Math.min(...o.map((t) => t.leaders + t.r4));
    put(lowestPower(o.filter((t) => t.leaders + t.r4 === fewest)), m);
  }
  for (const m of active.filter((x) => !x.leader)) put(lowestPower(open()), m);
  for (const m of absent) {
    const fewest = Math.min(...teams.map((t) => t.members.length));
    put(lowestPower(teams.filter((t) => t.members.length === fewest)), m);
  }
  return assign;
}

/** チームごとの集計 */
export function teamStats(master, fixed) {
  const labels = labelsFor(fixed.teamCount);
  const stats = labels.map((label) => ({ label, mains: [], subs: [], power: 0, activePower: 0, active: 0, r4: [], leaders: [], online: 0, offline: 0, absent: 0, unset: 0 }));
  const unassigned = [];
  for (const m of master.members) {
    if (!m.name) continue;
    const label = teamOf(m, master, fixed);
    const t = stats.find((s) => s.label === label);
    if (!t) { if (!m.sub) unassigned.push(m); continue; }
    if (m.sub) { t.subs.push(m); continue; }
    t.mains.push(m);
    t.power += m.power ?? 0;
    if (m.activity !== 'absent') { t.activePower += m.power ?? 0; t.active++; }
    if (isR4(m)) t.r4.push(m);
    if (m.leader) t.leaders.push(m);
    if (m.activity === 'online') t.online++; else if (m.activity === 'offline') t.offline++; else if (m.activity === 'absent') t.absent++; else t.unset++;
  }
  const byPower = (a, b) => (b.power ?? 0) - (a.power ?? 0);
  for (const t of stats) { t.mains.sort(byPower); t.subs.sort(byPower); }
  unassigned.sort(byPower);
  return { teams: stats, unassigned };
}

const fmtM = (p) => (p == null ? '' : `${Math.round(p * 10) / 10}M`);
/** お知らせ用の文章 */
export function fixedText(master, fixed, { showPower = true } = {}) {
  const { teams, unassigned } = teamStats(master, fixed);
  const lines = [`【固定チーム】同盟 ${master.alliance || ''}`.trim(), ''];
  for (const t of teams) {
    const head = [`■ チーム${t.label}`, `${t.mains.length}人`, showPower ? `総戦力 ${fmtM(t.power)}` : ''].filter(Boolean).join(' ・ ');
    lines.push(head);
    if (t.r4.length) lines.push(`R4: ${t.r4.map((m) => m.name).join('、')}`);
    if (t.leaders.length) lines.push(`リーダー候補: ${t.leaders.map((m) => m.name).join('、')}`);
    lines.push(t.mains.map((m) => (showPower && m.power != null ? `${m.name}(${fmtM(m.power)})` : m.name)).join(' / '));
    if (t.subs.length) lines.push(`サブ垢: ${t.subs.map((m) => m.name).join('、')}`);
    lines.push('');
  }
  if (unassigned.length) lines.push(`未定: ${unassigned.map((m) => m.name).join('、')}`);
  return lines.join('\n').trim();
}
