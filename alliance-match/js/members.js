// メンバーマスター(同盟メンバーの一覧: 役職・戦力・リーダー候補・参加傾向・サブ垢の紐づけ)の保存・読込
/** 同じ登録名か。登録名はそのままの表記で区別する(ERROR / ERROR2、naby / ＮＡＢＹ は別人) */
export const sameMember = (a, b) => String(a ?? '').trim() === String(b ?? '').trim();

const KEY = 'alliance-match:members:v1';
export const MEMBERS_SEED_URL = './data/members.json';
export const RANKS = ['R5', 'R4', 'R3', 'R2', 'R1'];
export const ACTIVITIES = [
  { value: '', label: '未設定' },
  { value: 'online', label: 'オンライン多め' },
  { value: 'offline', label: 'オフライン参加' },
  { value: 'absent', label: '不参加気味' },
];

export function emptyMembers() {
  return { version: 1, seedVersion: 0, alliance: '', updatedAt: null, members: [] };
}

/** 1人分を内部形式に整える */
export function normalizeMember(m) {
  const name = String(m?.name ?? '').trim();
  const rank = RANKS.includes(m?.rank) ? m.rank : 'R3';
  const p = m?.power === '' || m?.power == null ? null : Number(m.power);
  const activity = ACTIVITIES.some((a) => a.value === m?.activity) ? m.activity : '';
  const mainName = String(m?.mainName ?? '').trim();
  return {
    name,
    rank,
    power: Number.isFinite(p) ? p : null, // 単位: M
    leader: !!m?.leader,                   // リーダー候補
    activity,                              // '' | online | offline | absent
    sub: !!m?.sub || !!mainName,           // サブ垢か
    mainName,                              // サブ垢なら本垢の名前(不明なら '')
    note: String(m?.note ?? '').trim(),
  };
}

export function normalizeMembers(input) {
  const out = emptyMembers();
  out.version = Number(input?.version) || 1;
  out.seedVersion = Number(input?.seedVersion) || 0;
  out.alliance = String(input?.alliance ?? '').trim();
  out.updatedAt = input?.updatedAt || null;
  for (const m of (input?.members || [])) {
    const n = normalizeMember(m);
    if (n.name && !out.members.some((x) => x.name === n.name)) out.members.push(n);
  }
  return out;
}

export function loadMembers() {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? normalizeMembers(JSON.parse(raw)) : null;
  } catch (_) { return null; }
}

export function saveMembers(master) {
  master.updatedAt = new Date().toISOString();
  try { localStorage.setItem(KEY, JSON.stringify(master)); } catch (_) { /* 保存不可でも続ける */ }
  return master;
}

export function clearMembers() {
  try { localStorage.removeItem(KEY); } catch (_) { /* noop */ }
}

/** 同梱の初期データ(data/members.json)。無ければ null */
export async function fetchMembersSeed() {
  try {
    const res = await fetch(MEMBERS_SEED_URL + '?t=' + Date.now(), { cache: 'no-store' });
    if (!res.ok) return null;
    const seed = normalizeMembers(await res.json());
    seed.seedVersion = seed.version; // 同梱データでは version が配布の版
    return seed;
  } catch (_) { return null; }
}

/**
 * 同梱データが端末の保存分より新しければ、端末に無い人を追記し、同盟名を更新する。
 * 端末側で編集した人(役職・フラグなど)はそのまま残す。
 */
export function applyMembersSeedIfNewer(current, seed) {
  if (!seed || (seed.seedVersion || 0) <= (current.seedVersion || 0)) return { master: current, applied: false };
  const members = [...current.members];
  let added = 0;
  for (const s of seed.members) {
    if (!members.some((m) => sameMember(m.name, s.name))) { members.push(s); added++; }
  }
  return { master: { ...current, members, alliance: seed.alliance || current.alliance, seedVersion: seed.seedVersion }, applied: true, added };
}

/** 本垢だけ(サブ垢を除く) */
export function mainAccounts(master) {
  return master.members.filter((m) => !m.sub);
}

/** 集計(画面の見出しに使う) */
export function summarize(master) {
  const mains = mainAccounts(master);
  const byRank = Object.fromEntries(RANKS.map((r) => [r, mains.filter((m) => m.rank === r).length]));
  const byActivity = Object.fromEntries(ACTIVITIES.map((a) => [a.value, mains.filter((m) => m.activity === a.value).length]));
  const active = mains.filter((m) => m.activity !== 'absent').length; // 不参加気味を除いた人数
  return {
    total: master.members.length,
    mains: mains.length,
    subs: master.members.length - mains.length,
    byRank,
    byActivity,
    leaders: mains.filter((m) => m.leader).length,
    r4: mains.filter((m) => m.rank === 'R4' || m.rank === 'R5').length,
    active,
    teamsFor: (size) => Math.max(1, Math.round(active / size)),
  };
}

export function exportMembersJson(master) {
  return JSON.stringify({ version: master.seedVersion || 1, alliance: master.alliance, updatedAt: master.updatedAt, members: master.members }, null, 1);
}
