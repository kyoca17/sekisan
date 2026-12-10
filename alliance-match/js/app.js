// 画面制御
import { OcrEngine, loadImage, extractVoteCards, extractDateTime } from './ocr.js?v=20';
import { parsePower, formatPowerM, formTeams, formFixedTeams, buildAnnouncement, topMember, nameSimilarity, resolveName, learnName, sameName, teamLabel, DEFAULT_TEMPLATE, DEFAULT_EVENT_NAME } from './matching.js?v=20';
import { loadNames, saveNames, fetchSeed as fetchNamesSeed, applySeedIfNewer, emptyNames } from './names.js?v=20';
import { emptyMembers, normalizeMember, sameMember, loadMembers, saveMembers, fetchMembersSeed, applyMembersSeedIfNewer, mainAccounts, summarize, exportMembersJson, RANKS, ACTIVITIES } from './members.js?v=20';
import { emptyFixed, loadFixed, saveFixed, labelsFor, teamOf, autoAssign, teamStats, fixedText, isR4 } from './fixed.js?v=20';

const APP_VERSION = '20'; // 配信キャッシュ対策。公開時は index.html の ?v= と合わせて上げる
const $ = (sel, root = document) => root.querySelector(sel);
/** 要素が無くても落ちないイベント登録(古いHTMLがキャッシュされていても他の機能は動くように) */
const on = (sel, ev, fn) => { const el = $(sel); if (el) el.addEventListener(ev, fn); else console.warn('要素がありません:', sel); };
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const newId = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));

// ?ocr=local を付けると ./vendor 配下のファイル(オフライン用)を使う
const params = new URLSearchParams(location.search);
// ?ocr=local または window.OCR_LOCAL=true で ./vendor 配下のファイル(オフライン用)を使う。
// window.OCR_LANG_URLS={jpn,eng} があれば言語データはページ側で取得してワーカーに渡す(Artifact 配信用)
const abs = (p) => new URL(p, location.href).href;
const ocrPaths = (params.get('ocr') === 'local' || window.OCR_LOCAL === true)
  ? {
      workerPath: abs('./vendor/worker.min.js'),
      corePath: abs('./vendor/'),
      ...(window.OCR_LANG_URLS
        ? { langUrls: Object.fromEntries(Object.entries(window.OCR_LANG_URLS).map(([k, v]) => [k, abs(v)])) }
        : { langPath: abs('./vendor/lang'), gzip: true }),
    }
  : {};
const engine = new OcrEngine(ocrPaths);

const state = {
  images: [],        // {id, kind:'vote'|'poll', name, status:'busy'|'done'|'removed'}
  voters: [],        // {id, name, raw, resolved, power, nameConf, powerConf, sources:Set<imageId>}
  names: emptyNames(), // 名前マスター {names:[], aliases:{}}
  teams: [],
  dateTime: '',      // スクショから読んだ開催日時("9/24(木)22:30")
  dateTimeSource: '',// 'ocr' | 'manual' | ''
  leaderName: null,  // 本部リーダー(null なら最上位を自動)
  annPrefs: { template: DEFAULT_TEMPLATE, eventName: DEFAULT_EVENT_NAME, showPower: false, seedVersion: 0 },
  teamsConfig: { version: 0, leaders: [], supports: [] }, // チーム設定(リーダー固定・R4サポート)
  substitutes: {}, // 今回だけの代理リーダー { [label]: name }(リーダーが休みのとき)
  members: emptyMembers(), // メンバーマスター(役職・戦力・リーダー候補・参加傾向・サブ垢)
  fixed: emptyFixed(),     // 固定チーム分け { teamCount, assign: { 本垢名: 'A' } }
};

/* ---------- 共通 ---------- */
function setStatus(id, msg, isErr = false) {
  const el = $(id);
  el.textContent = msg;
  el.classList.toggle('err', isErr);
}

function switchTab(name) {
  $$('.tab').forEach((t) => t.classList.toggle('on', t.dataset.tab === name));
  $$('.screen').forEach((s) => s.classList.toggle('on', s.id === `screen-${name}`));
}
$$('.tab').forEach((t) => t.addEventListener('click', () => switchTab(t.dataset.tab)));

function bindDrop(dropId, inputId, handler) {
  const drop = $(dropId), input = $(inputId);
  if (!drop || !input) { console.warn('要素がありません:', dropId, inputId); return; }
  input.addEventListener('change', () => { if (input.files.length) handler(Array.from(input.files)); input.value = ''; });
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (e) => {
    e.preventDefault(); drop.classList.remove('over');
    const files = Array.from(e.dataTransfer.files).filter((f) => f.type.startsWith('image/'));
    if (files.length) handler(files);
  });
}

/** サムネイルを追加。✕ でその画像と読み取り結果を取り消せる */
function addThumb(file, kind) {
  const id = newId();
  state.images.push({ id, kind, name: file.name, status: 'busy' });
  const wrap = document.createElement('div');
  wrap.className = 'thumb busy';
  wrap.dataset.id = id;
  const img = document.createElement('img');
  img.src = URL.createObjectURL(file);
  img.alt = file.name;
  img.onload = () => URL.revokeObjectURL(img.src);
  const lbl = document.createElement('span');
  lbl.className = 'lbl';
  lbl.textContent = kind === 'vote' ? '投票メンバー' : '同盟投票';
  const rm = document.createElement('button');
  rm.className = 'rm'; rm.type = 'button'; rm.title = 'この画像を取り消す'; rm.textContent = '✕';
  rm.addEventListener('click', () => removeImage(id));
  wrap.append(img, lbl, rm);
  $('#thumbs-vote').appendChild(wrap);
  return id;
}

function markThumbDone(id) {
  const im = state.images.find((x) => x.id === id);
  if (im && im.status === 'busy') im.status = 'done';
  $(`.thumb[data-id="${id}"]`)?.classList.remove('busy');
}

function isRemoved(id) {
  return state.images.find((x) => x.id === id)?.status === 'removed';
}

/** 画像を取り消し、その画像だけから読み取ったメンバー/日時を消す(処理中なら完了時に結果を捨てる) */
function removeImage(id) {
  const im = state.images.find((x) => x.id === id);
  if (!im) return;
  im.status = 'removed';
  $(`.thumb[data-id="${id}"]`)?.remove();
  if (im.kind === 'vote') {
    state.voters = state.voters.filter((v) => { v.sources.delete(id); return v.sources.size > 0 || v.manual; });
    renderVoters();
    updateVoteState();
    renderNames();
    setStatus('#status-vote', `画像を取り消しました(残り ${state.voters.length} 人)。`);
  } else {
    if (state.dateTimeSource === 'ocr') { state.dateTime = ''; state.dateTimeSource = ''; }
    $('#state-poll').textContent = '';
    setStatus('#status-vote', '同盟投票の画像を取り消しました。');
  }
  renderAnnouncement();
}

function updateVoteState() {
  $('#state-vote').textContent = state.voters.length ? `✔ ${state.voters.length} 人` : '';
}

/* ---------- 投票メンバー読み取り ---------- */
bindDrop('#drop-vote', '#file-vote', async (files) => {
  const jobs = files.map((f) => ({ file: f, id: addThumb(f, 'vote') }));
  try {
    await engine.init((m) => setStatus('#status-vote', m));
    for (const [i, { file, id }] of jobs.entries()) {
      if (isRemoved(id)) continue;
      const prefix = jobs.length > 1 ? `画像 ${i + 1}/${jobs.length}: ` : '';
      const { rows } = await extractVoteCards(engine, file, (m) => setStatus('#status-vote', prefix + m));
      if (isRemoved(id)) continue; // 処理中に取り消された
      for (const r of rows) {
        if (!r.name && r.power == null) continue;
        const resolvedName = resolveName(r.name, state.names).name;
        // 同じ人の判定: 名前がほぼ同じ(飾り記号やゴミ付きの読み取りも含む)で、戦力も同じ
        const looseSame = (a, b) => {
          if (!a || !b) return false;
          if (nameSimilarity(a, b) >= 0.9 || sameName(a, b)) return true;
          const core = (v) => (v || '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
          const [x, y] = [core(a), core(b)].sort((p, q) => p.length - q.length);
          return x.length >= 4 && y.includes(x);
        };
        const dup = state.voters.find((v) => (looseSame(v.name, r.name) || looseSame(v.name, resolvedName) || looseSame(v.raw, r.name)) && (v.power == null || r.power == null || Math.abs(v.power - r.power) < 2e5));
        if (dup) { dup.sources.add(id); continue; }
        const res = resolveName(r.name, state.names);
        state.voters.push({ id: newId(), name: res.name, raw: r.name, resolved: res.how, power: r.power, nameConf: res.how ? Math.max(r.nameConf, 90) : r.nameConf, powerConf: r.powerConf, sources: new Set([id]) });
      }
      markThumbDone(id);
      renderVoters();
      updateVoteState();
      renderNames();
    }
    renderAnnouncement();
    if (jobs.every((j) => isRemoved(j.id))) return; // すべて取り消された
    setStatus('#status-vote', `${state.voters.length} 人を読み取りました。${state.dateTime ? '' : '同盟投票のスクショも選ぶと開催日時が入ります。'}内容を確認して「組分けを作成」へ進んでください。`);
  } catch (err) {
    console.error(err);
    jobs.forEach((j) => markThumbDone(j.id));
    setStatus('#status-vote', '読み取りに失敗しました: ' + err.message, true);
  }
});

/* ---------- 同盟投票(開催日時)読み取り ---------- */
bindDrop('#drop-poll', '#file-poll', async (files) => {
  const f = files[0];
  // 同盟投票は1枚だけなので、前の画像があれば置き換える
  state.images.filter((x) => x.kind === 'poll' && x.status !== 'removed').forEach((x) => removeImage(x.id));
  const id = addThumb(f, 'poll');
  try {
    await engine.init((m) => setStatus('#status-vote', m));
    setStatus('#status-vote', '開催日時を探しています…');
    const img = await loadImage(f);
    const { found } = await extractDateTime(engine, img);
    markThumbDone(id);
    if (isRemoved(id)) return; // 処理中に取り消された
    if (found) {
      state.dateTime = found.text; state.dateTimeSource = 'ocr';
      $('#state-poll').textContent = `✔ ${found.text}`;
      setStatus('#status-vote', `開催日時: ${found.text} と読み取りました。${state.voters.length ? '' : '投票メンバーのスクショも選んでください。'}`);
    } else {
      $('#state-poll').textContent = '読み取れず';
      setStatus('#status-vote', '開催日時が見つかりませんでした。お知らせ文の「開催日時」欄に入力してください。', true);
    }
    renderAnnouncement();
  } catch (err) {
    console.error(err);
    markThumbDone(id);
    setStatus('#status-vote', '読み取りに失敗しました: ' + err.message, true);
  }
});

function renderVoters() {
  $('#voters-card').hidden = state.voters.length === 0;
  $('#teams-card').hidden = state.voters.length === 0;
  renderLeaderRoster();
  refreshPickOptions();
  const tbody = $('#voters-table tbody');
  tbody.innerHTML = state.voters.map((v, i) => {
    const warn = v.nameConf < 60 || v.powerConf < 60 || v.power == null || !v.name;
    return `<tr data-id="${esc(v.id)}" class="${warn ? 'warn' : ''}">
      <td>${i + 1}</td>
      <td><input type="text" class="name" data-field="name" value="${esc(v.name)}"><div class="conf">${v.raw && v.raw !== v.name ? `読み取り: ${esc(v.raw)}${v.resolved === 'alias' ? '(辞書)' : v.resolved ? '(自動)' : ''}` : `信頼度 ${v.nameConf ?? '-'}`}</div></td>
      <td><input type="text" class="pow" data-field="power" value="${esc(v.power != null ? formatPowerM(v.power) : '')}"><div class="conf">信頼度 ${v.powerConf ?? '-'}</div></td>
      <td><button class="del" title="除外" data-del>✕</button></td>
    </tr>`;
  }).join('');
  tbody.querySelectorAll('input').forEach((el) => el.addEventListener('change', (e) => {
    const v = state.voters.find((x) => x.id === e.target.closest('tr').dataset.id);
    if (e.target.dataset.field === 'name') {
      const name = e.target.value.trim();
      if (name && v.raw && name !== v.name) {
        // 直した名前を名前マスターに覚える
        state.names = learnName(state.names, v.raw, name);
        saveNames(state.names);
        renderNames();
      }
      v.name = name; v.nameConf = 100; v.resolved = v.raw && v.raw !== name ? 'alias' : v.resolved;
    }
    else { v.power = parsePower(e.target.value); v.powerConf = 100; }
    renderVoters();
  }));
  tbody.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', (e) => {
    const id = e.target.closest('tr').dataset.id;
    state.voters = state.voters.filter((x) => x.id !== id);
    renderVoters();
    updateVoteState();
  }));
}

on('#btn-add-voter', 'click', () => {
  // 空の行を追加して表の中で入力してもらう(ダイアログが使えない環境でも動く)
  const id = newId();
  state.voters.push({ id, name: '', raw: '', resolved: null, power: null, nameConf: 100, powerConf: 100, sources: new Set(), manual: true });
  renderVoters();
  const input = $(`tr[data-id="${id}"] input.name`);
  if (input) input.focus();
});
on('#btn-clear-voters', 'click', () => {
  state.voters = []; state.teams = []; state.leaderName = null;
  state.images.forEach((x) => { x.status = 'removed'; });
  if (state.dateTimeSource === 'ocr') { state.dateTime = ''; state.dateTimeSource = ''; }
  $('#thumbs-vote').innerHTML = ''; $('#state-vote').textContent = ''; $('#state-poll').textContent = '';
  $('#teams').innerHTML = ''; $('#announce-card').hidden = true;
  setStatus('#status-vote', '');
  renderVoters();
});

/* ---------- 組分け ---------- */
function buildTeams() {
  const members = state.voters.map((v) => ({ name: v.name, power: v.power ?? 0 })).filter((m) => m.name);
  const missing = members.filter((m) => !m.power).length;
  state.teams = state.teamsConfig.leaders.length
    ? formFixedTeams(members, state.teamsConfig, { substitutes: state.substitutes })
    : formTeams(members, { size: 3 });
  renderTeams();
  const notes = [];
  if (missing) notes.push(`${missing} 人は戦力が不明のため 0 として扱いました。`);
  const absent = state.teams.flatMap((t) => t.members.filter((m) => m.absent).map((m) => m.name));
  if (absent.length) notes.push(`リーダー ${absent.join('・')} は読み取り結果に無いため名前だけ入れています(戦力0扱い)。休みなら上の「今回のリーダー」で代理を選んでください。`);
  const absentSup = state.teams.flatMap((t) => t.absentSupports || []);
  if (absentSup.length) notes.push(`サポート ${absentSup.join('・')} は不参加のため入れていません。`);
  if (notes.length) setStatus('#status-vote', notes.join(' '));
}

/** 「今回のリーダー」: 登録リーダーの出欠を示し、休みのときは参加者から代理を選べるようにする */
function renderLeaderRoster() {
  const el = $('#leader-roster');
  if (!el) return;
  const cfg = state.teamsConfig;
  if (!cfg.leaders.length || !state.voters.length) { el.innerHTML = ''; return; }
  const voters = state.voters.filter((v) => v.name);
  const findVoter = (name) => voters.find((v) => sameName(v.name, name));
  const fixedNames = new Set([...cfg.leaders.map((l) => l.name), ...cfg.leaders.flatMap((l) => l.supports || [])]);
  const candidates = voters
    .filter((v) => ![...fixedNames].some((n) => sameName(v.name, n)))
    .sort((a, b) => (b.power || 0) - (a.power || 0));
  // 読み取り結果から消えた代理は解除
  for (const [label, name] of Object.entries(state.substitutes)) if (!findVoter(name)) delete state.substitutes[label];
  el.innerHTML = `<h3>今回のリーダー</h3>
  <p class="hint">登録リーダーが休みのときは、代わりの人を選んでください(戦力の高い順)。</p>
  <div class="table-wrap"><table class="tbl"><thead><tr><th>チーム</th><th>登録リーダー</th><th>今回</th></tr></thead><tbody>
  ${cfg.leaders.map((l) => {
    const present = !!findVoter(l.name);
    const sub = state.substitutes[l.label] || '';
    const opts = [`<option value=""${sub ? '' : ' selected'}>${esc(l.name)}${present ? '(参加)' : '(休み・名前だけ載せる)'}</option>`]
      .concat(candidates.map((v) => `<option value="${esc(v.name)}"${sameName(v.name, sub) ? ' selected' : ''}>${esc(v.name)}(${formatPowerM(v.power || 0)})</option>`));
    return `<tr data-label="${esc(l.label)}">
      <td><b>【${esc(l.label)}】</b></td>
      <td>${esc(l.name)} <span class="tag ${present ? 'ok' : 'new'}">${present ? '参加' : '休み'}</span></td>
      <td><select class="sub-leader" data-label="${esc(l.label)}">${opts.join('')}</select></td>
    </tr>`;
  }).join('')}
  </tbody></table></div>`;
  el.querySelectorAll('select.sub-leader').forEach((sel) => sel.addEventListener('change', () => {
    const label = sel.dataset.label;
    if (sel.value) state.substitutes[label] = sel.value; else delete state.substitutes[label];
    if (state.teams.length) buildTeams();
  }));
}

function renderTeams() {
  const el = $('#teams');
  const roleTag = (m) => m.role === 'leader' ? ` <span class="tag ok">${m.substitute ? '代理リーダー' : 'リーダー'}</span>` : m.role === 'support' ? ' <span class="tag">サポート</span>' : '';
  el.innerHTML = state.teams.map((t) => `<div class="team">
    <h4>【${esc(t.label)}】 <span>合計 ${formatPowerM(t.total)} ・ ${t.members.length}人</span></h4>
    <ul>${t.members.map((m) => `<li class="${m.role === 'leader' ? 'leader' : ''}"><span>${esc(m.name)}${roleTag(m)}${m.absent ? ' <span class="tag new">未読取</span>' : ''}</span><span class="p">${m.absent ? '-' : formatPowerM(m.power)}</span></li>`).join('')}</ul>
  </div>`).join('');
  $('#announce-card').hidden = state.teams.length === 0;
  renderAnnouncement();
}

on('#btn-form', 'click', buildTeams);
/* ---------- お知らせ文(ひな形の保存・共有) ---------- */
const ANN_KEY = 'alliance-match:announcement:v2';
const TEMPLATE_SEED_URL = './data/template.json';
function loadAnnPrefs() {
  const def = { template: DEFAULT_TEMPLATE, eventName: DEFAULT_EVENT_NAME, showPower: false, seedVersion: 0 };
  try { return { ...def, ...(JSON.parse(localStorage.getItem(ANN_KEY) || '{}')) }; }
  catch (_) { return def; }
}
function saveAnnPrefs(patch) {
  state.annPrefs = { ...state.annPrefs, ...patch };
  try { localStorage.setItem(ANN_KEY, JSON.stringify(state.annPrefs)); } catch (_) { /* 保存できなくても動作には影響しない */ }
}
/** 編集欄に反映(保存はしない) */
function fillTemplateInputs() {
  $('#ann-template').value = state.annPrefs.template;
  $('#ann-event').value = state.annPrefs.eventName;
  $('#ann-power').checked = state.annPrefs.showPower;
}
function templateDirty() {
  return $('#ann-template').value !== state.annPrefs.template || $('#ann-event').value.trim() !== state.annPrefs.eventName;
}
let seedVersionKnown = 0; // リポジトリ同梱の既定ひな形(data/template.json)のバージョン
async function initAnnouncement() {
  state.annPrefs = loadAnnPrefs();
  // 以前のひな形を保存している端末向けの置き換え(本部リーダーの記号を ◾️ から ・ に)
  if (state.annPrefs.template.includes('◾️本部リーダー')) saveAnnPrefs({ template: state.annPrefs.template.replace('◾️本部リーダー', '・本部リーダー') });
  // リポジトリ同梱の既定ひな形を取得(バージョンが端末の保存分より新しければ取り込む)
  let seed = null;
  try {
    const res = await fetch(TEMPLATE_SEED_URL + '?t=' + Date.now(), { cache: 'no-store' });
    if (res.ok) seed = await res.json();
  } catch (_) { /* 取得できなければ端末の保存分を使う */ }
  if (seed && typeof seed.template === 'string') seedVersionKnown = Number(seed.version) || 0;
  if (seed && typeof seed.template === 'string' && seedVersionKnown > (state.annPrefs.seedVersion || 0)) {
    saveAnnPrefs({ template: seed.template, eventName: String(seed.eventName || DEFAULT_EVENT_NAME), seedVersion: seedVersionKnown });
  }
  fillTemplateInputs();
  renderTemplatePreview();
  for (const id of ['#ann-template', '#ann-event']) {
    on(id, 'input', () => { renderTemplatePreview(); setStatus('#status-tpl', templateDirty() ? '未保存の変更があります。「保存」を押すと確定します。' : ''); });
  }
  on('#ann-power', 'change', () => { saveAnnPrefs({ showPower: $('#ann-power').checked }); renderAnnouncement(); });
  $('#ann-datetime').addEventListener('input', (e) => {
    state.dateTime = e.target.value.trim();
    state.dateTimeSource = state.dateTime ? 'manual' : '';
    renderAnnouncement();
  });
  $('#ann-leader').addEventListener('change', (e) => { state.leaderName = e.target.value || null; renderAnnouncement(); });
}
on('#btn-tpl-save', 'click', () => {
  const template = $('#ann-template').value;
  if (!template.includes('{組分け}')) { setStatus('#status-tpl', 'ひな形に {組分け} が必要です(組分けが入る場所)。', true); return; }
  saveAnnPrefs({ template, eventName: $('#ann-event').value.trim() || DEFAULT_EVENT_NAME, seedVersion: Math.max(seedVersionKnown, state.annPrefs.seedVersion || 0) });
  renderAnnouncement();
  setStatus('#status-tpl', '保存しました。次回からこのひな形で作られます。');
});
on('#btn-ann-reset', 'click', () => {
  $('#ann-template').value = DEFAULT_TEMPLATE;
  renderTemplatePreview();
  setStatus('#status-tpl', '元の文面に戻しました。「保存」を押すと確定します。');
});

/** お知らせ文編集タブのプレビュー(組分けが無ければ見本のメンバーで) */
function renderTemplatePreview() {
  const el = $('#tpl-preview');
  if (!el) return;
  const sample = state.teams.length ? state.teams : formTeams([
    { name: 'メンバーA', power: 20e6 }, { name: 'メンバーB', power: 15e6 }, { name: 'メンバーC', power: 12e6 },
    { name: 'メンバーD', power: 10e6 }, { name: 'メンバーE', power: 9e6 }, { name: 'メンバーF', power: 8e6 },
  ]);
  el.value = buildAnnouncement(sample, {
    template: $('#ann-template').value,
    eventName: $('#ann-event').value.trim() || DEFAULT_EVENT_NAME,
    dateTime: state.dateTime || '9/24(木)22:30',
    leader: state.teams.length ? (state.leaderName || topMember(state.teams)?.name) : 'メンバーA',
    showPower: $('#ann-power').checked,
  });
}

function renderAnnouncement() {
  renderTemplatePreview();
  if (!state.teams.length) return;
  // 開催日時
  const dtInput = $('#ann-datetime');
  if (document.activeElement !== dtInput) dtInput.value = state.dateTime;
  dtInput.classList.toggle('missing', !state.dateTime);
  $('#ann-datetime-note').textContent = state.dateTimeSource === 'ocr' ? '(スクショから読み取り。違っていたら直してください)' : state.dateTime ? '' : '(読み取れませんでした。入力してください)';
  // 本部リーダー: 既定は全体で最も戦力の高い人
  const top = topMember(state.teams);
  const names = state.teams.flatMap((t) => t.members.map((m) => m.name));
  if (state.leaderName && !names.includes(state.leaderName)) state.leaderName = null;
  const leader = state.leaderName || top?.name || '';
  $('#ann-leader').innerHTML = names.map((n) => `<option value="${esc(n)}" ${n === leader ? 'selected' : ''}>${esc(n)}${n === top?.name ? '(最高戦力)' : ''}</option>`).join('');
  $('#ann-text').value = buildAnnouncement(state.teams, {
    template: state.annPrefs.template,
    eventName: state.annPrefs.eventName || DEFAULT_EVENT_NAME,
    dateTime: state.dateTime,
    leader,
    showPower: $('#ann-power').checked,
  });
  setStatus('#status-ann', '');
}
on('#btn-ann-regen', 'click', renderAnnouncement);
on('#btn-copy', 'click', async () => {
  const ta = $('#ann-text');
  try {
    // クリップボード権限の確認で待たされる環境があるので、時間切れなら選択+copy コマンドに切り替える
    await Promise.race([navigator.clipboard.writeText(ta.value), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 1500))]);
  } catch (_) { ta.focus(); ta.select(); document.execCommand('copy'); }
  setStatus('#status-ann', state.dateTime ? 'コピーしました。同盟チャットやメールに貼り付けてください💌' : 'コピーしました。開催日時が未設定なので、貼り付け後に日時を入れてください');
});

/* ---------- 名前マスター ---------- */
async function initNames() {
  let m = loadNames() || emptyNames();
  // 同梱データ(data/names.json)が端末の保存分より新しければ追記する
  const seed = await fetchNamesSeed();
  const { master, applied } = applySeedIfNewer(m, seed);
  if (applied) saveNames(master);
  state.names = master;
  renderNames();
  reresolveVoters();
}

function persistNames() {
  saveNames(state.names);
  renderNames();
}

/** マスターが変わったら、手で直していない読み取り名を解決し直す */
function reresolveVoters() {
  for (const v of state.voters) {
    if (!v.raw || v.nameConf === 100) continue;
    const res = resolveName(v.raw, state.names);
    v.name = res.name; v.resolved = res.how;
  }
  renderVoters();
  renderAnnouncement();
}

function renderNames() {
  // 今回読み取った名前の一覧(読み取り → 正しい名前)。それ以外の管理画面は出さない
  const rows = state.voters.filter((v) => v.raw);
  $('#learn-empty').hidden = rows.length > 0;
  $('#btn-learn-done').hidden = rows.length === 0;
  $('#learn-table tbody').innerHTML = rows.map((v) => `<tr data-id="${esc(v.id)}">
    <td class="raw">${esc(v.raw)}</td>
    <td><input type="text" class="name" data-field="correct" value="${esc(v.name)}" list="names-datalist"></td>
  </tr>`).join('');
  // 入力候補(登録済みの名前)
  let dl = $('#names-datalist');
  if (!dl) { dl = document.createElement('datalist'); dl.id = 'names-datalist'; document.body.appendChild(dl); }
  dl.innerHTML = [...state.names.names].sort((a, b) => a.localeCompare(b, 'ja')).map((n) => `<option value="${esc(n)}"></option>`).join('');
}

on('#btn-learn-done', 'click', () => {
  let changed = 0;
  $('#learn-table tbody').querySelectorAll('tr').forEach((tr) => {
    const v = state.voters.find((x) => x.id === tr.dataset.id);
    const correct = tr.querySelector('[data-field=correct]').value.trim();
    if (!v || !correct || correct === v.name) return;
    state.names = learnName(state.names, v.raw, correct);
    v.name = correct; v.nameConf = 100; v.resolved = v.raw !== correct ? 'alias' : 'exact';
    changed++;
  });
  if (changed) saveNames(state.names);
  renderNames();
  renderVoters();
  renderAnnouncement();
  setStatus('#status-learn', changed ? `${changed} 件を修正しました。学習したので次回から正しく読み取ります。` : '修正はありませんでした。');
  if (changed) { switchTab('match'); setStatus('#status-vote', `名前を ${changed} 件修正しました。`); }
});

/* ---------- チーム設定(リーダー固定・R4サポート) ---------- */
const TEAMS_KEY = 'alliance-match:teams:v1';
const TEAMS_SEED_URL = './data/teams.json';
const splitNames = (v) => (Array.isArray(v) ? v : String(v ?? '').split(/[\r\n,、・，]/)).map((n) => String(n ?? '').trim()).filter(Boolean);
function normalizeTeamsConfig(input) {
  const out = { version: Number(input?.version) || 0, leaders: [], supports: [] };
  for (const l of (input?.leaders || [])) {
    const name = String(l?.name ?? '').trim();
    const label = String(l?.label ?? '').trim();
    if (label) out.leaders.push({ label, name, supports: splitNames(l?.supports) });
  }
  out.supports = (input?.supports || []).map((n) => String(n ?? '').trim()).filter(Boolean);
  return out;
}
async function initTeamsConfig() {
  let cfg = null;
  try { cfg = JSON.parse(localStorage.getItem(TEAMS_KEY) || 'null'); } catch (_) { cfg = null; }
  cfg = cfg ? normalizeTeamsConfig(cfg) : null;
  let seed = null;
  try {
    const res = await fetch(TEAMS_SEED_URL + '?t=' + Date.now(), { cache: 'no-store' });
    if (res.ok) seed = normalizeTeamsConfig(await res.json());
  } catch (_) { /* 取得できなければ端末の保存分 */ }
  // 同梱の設定が端末の保存分より新しければ置き換える(リーダーやR4の変更を配布するため)
  if (seed && (!cfg || seed.version > cfg.version)) { cfg = seed; try { localStorage.setItem(TEAMS_KEY, JSON.stringify(cfg)); } catch (_) { /* noop */ } }
  state.teamsConfig = cfg || { version: 0, leaders: [], supports: [] };
  renderTeamsConfig();
  renderLeaderRoster();
}
function renderTeamsConfig() {
  const cfg = state.teamsConfig;
  $('#leaders-table tbody').innerHTML = cfg.leaders.map((l, i) => `<tr data-i="${i}">
    <td><b>【${esc(l.label)}】</b></td>
    <td><input type="text" class="name" data-field="leader" value="${esc(l.name)}" list="names-datalist"><select class="pick" data-target="leader" data-i="${i}"></select></td>
    <td><input type="text" class="name" data-field="supports" value="${esc((l.supports || []).join('、'))}" placeholder="例: navi、アンネ"><select class="pick" data-target="supports" data-i="${i}"></select></td>
    <td><button class="del team-del" data-i="${i}" title="このチームを削除" aria-label="削除">✕</button></td>
  </tr>`).join('');
  $('#supports-text').value = cfg.supports.join('\n');
  refreshPickOptions();
  $('#leaders-table tbody').querySelectorAll('select.pick').forEach((sel) => sel.addEventListener('change', () => {
    const name = sel.value;
    if (!name) return;
    const input = $(`#leaders-table tr[data-i="${sel.dataset.i}"] input[data-field="${sel.dataset.target}"]`);
    if (sel.dataset.target === 'leader') input.value = name;
    else {
      const cur = splitNames(input.value);
      if (!cur.some((n) => sameName(n, name))) cur.push(name);
      input.value = cur.join('、');
    }
    sel.value = '';
    setStatus('#status-teams', `${name} を入れました。「保存」で確定します。`);
  }));
  $('#leaders-table tbody').querySelectorAll('.team-del').forEach((b) => b.addEventListener('click', () => {
    const leaders = readTeamsForm();
    leaders.splice(Number(b.dataset.i), 1);
    state.teamsConfig = { ...state.teamsConfig, leaders: leaders.map((l, i) => ({ ...l, label: teamLabel(i) })) };
    renderTeamsConfig();
    setStatus('#status-teams', 'チームを消しました。「保存」で確定します。');
  }));
}
/** 「読み取った名前から選ぶ」プルダウンの選択肢を、今回読み取った名前(戦力順)で作り直す */
function refreshPickOptions() {
  const voters = state.voters.filter((v) => v.name).sort((a, b) => (b.power || 0) - (a.power || 0));
  const html = voters.length
    ? `<option value="">読み取った名前から選ぶ…</option>` + voters.map((v) => `<option value="${esc(v.name)}">${esc(v.name)}(${formatPowerM(v.power || 0)})</option>`).join('')
    : `<option value="">(スクショを読み取ると、その名前から選べます)</option>`;
  document.querySelectorAll('#leaders-table select.pick').forEach((sel) => { sel.innerHTML = html; sel.disabled = !voters.length; });
}
/** 入力欄の現在値からチーム一覧を読む(保存前の編集を失わないため) */
function readTeamsForm() {
  return state.teamsConfig.leaders.map((l, i) => ({
    label: l.label,
    name: ($(`#leaders-table tr[data-i="${i}"] input[data-field="leader"]`)?.value ?? l.name).trim(),
    supports: splitNames($(`#leaders-table tr[data-i="${i}"] input[data-field="supports"]`)?.value ?? (l.supports || [])),
  }));
}
on('#btn-teams-add', 'click', () => {
  const leaders = readTeamsForm();
  leaders.push({ label: teamLabel(leaders.length), name: '', supports: [] });
  state.teamsConfig = { ...state.teamsConfig, leaders };
  renderTeamsConfig();
  $(`#leaders-table tr[data-i="${leaders.length - 1}"] input[data-field="leader"]`)?.focus();
  setStatus('#status-teams', `【${teamLabel(leaders.length - 1)}】を追加しました。リーダー名を入れて「保存」してください。`);
});
on('#btn-teams-save', 'click', () => {
  const leaders = readTeamsForm().filter((l) => l.name || l.supports.length).map((l, i) => ({ ...l, label: teamLabel(i) }));
  const supports = splitNames($('#supports-text').value);
  state.teamsConfig = { version: state.teamsConfig.version, leaders, supports };
  try { localStorage.setItem(TEAMS_KEY, JSON.stringify(state.teamsConfig)); } catch (_) { /* noop */ }
  // リーダー・R4 の名前は名前マスターにも入れておく(読み取りの補正に使う)
  for (const n of [...leaders.map((l) => l.name), ...leaders.flatMap((l) => l.supports), ...supports]) if (n && !state.names.names.includes(n)) state.names.names.push(n);
  saveNames(state.names);
  renderNames();
  renderTeamsConfig();
  state.substitutes = {};
  reresolveVoters();
  if (state.teams.length) buildTeams();
  const pinned = leaders.reduce((s, l) => s + l.supports.length, 0);
  setStatus('#status-teams', `保存しました(${leaders.length} チーム / サポート ${pinned + supports.length} 人)。`);
});
on('#btn-teams-reset', 'click', async () => {
  try {
    const res = await fetch(TEAMS_SEED_URL + '?t=' + Date.now(), { cache: 'no-store' });
    if (!res.ok) throw new Error(String(res.status));
    state.teamsConfig = normalizeTeamsConfig(await res.json());
    try { localStorage.setItem(TEAMS_KEY, JSON.stringify(state.teamsConfig)); } catch (_) { /* noop */ }
    renderTeamsConfig();
    state.substitutes = {};
    renderLeaderRoster();
    if (state.teams.length) buildTeams();
    setStatus('#status-teams', '同梱の設定に戻しました。');
  } catch (_) { setStatus('#status-teams', '同梱の設定(data/teams.json)を取得できませんでした。', true); }
});

/* ---------- メンバーマスター ---------- */
async function initMembers() {
  let cur = loadMembers() || emptyMembers();
  const seed = await fetchMembersSeed();
  const { master, applied, added } = applyMembersSeedIfNewer(cur, seed);
  state.members = master;
  if (applied) {
    saveMembers(state.members);
    addMemberNamesToMaster();
    if (added) console.info(`メンバーマスター: 同梱データから ${added} 人を追加`);
  }
  renderMembers();
  initFixed();
}
/** メンバーの名前を名前マスターにも入れておく(読み取りの補正に使う) */
function addMemberNamesToMaster() {
  let changed = false;
  for (const m of state.members.members) if (m.name && !state.names.names.includes(m.name)) { state.names.names.push(m.name); changed = true; }
  if (changed) { saveNames(state.names); renderNames(); }
}
const ACTIVITY_LABEL = Object.fromEntries(ACTIVITIES.map((a) => [a.value, a.label]));
function memberSortKey(m) { return [m.sub ? 1 : 0, RANKS.indexOf(m.rank), -(m.power ?? -1)]; }
function sortMembers(list) {
  return [...list].sort((a, b) => { const ka = memberSortKey(a), kb = memberSortKey(b); for (let i = 0; i < ka.length; i++) if (ka[i] !== kb[i]) return ka[i] - kb[i]; return a.name.localeCompare(b.name, 'ja'); });
}
function renderMembers() {
  const el = $('#members-table tbody');
  if (!el) return;
  const master = state.members;
  $('#members-alliance').textContent = master.alliance ? `同盟: ${master.alliance}` : '';
  const sm = summarize(master);
  $('#members-summary').innerHTML = [
    `本垢 <b>${sm.mains}</b> 人(R5 ${sm.byRank.R5} / R4 ${sm.byRank.R4} / R3 ${sm.byRank.R3} / R2 ${sm.byRank.R2} / R1 ${sm.byRank.R1})`,
    `サブ垢 <b>${sm.subs}</b> 人`,
    `リーダー候補 <b>${sm.leaders}</b> 人`,
    `R4・R5 <b>${sm.r4}</b> 人`,
    `参加傾向: オンライン多め ${sm.byActivity.online} / オフライン参加 ${sm.byActivity.offline} / 不参加気味 ${sm.byActivity.absent} / 未設定 ${sm.byActivity['']}`,
    `不参加気味を除く本垢 <b>${sm.active}</b> 人 → 1チーム8〜10人なら <b>${sm.teamsFor(9)}</b> チーム前後`,
  ].map((t) => `<span>${t}</span>`).join('');
  const q = ($('#members-q')?.value || '').trim();
  const f = $('#members-filter')?.value || 'all';
  const mains = mainAccounts(master).map((m) => m.name).sort((a, b) => a.localeCompare(b, 'ja'));
  const rows = sortMembers(master.members).filter((m) => {
    if (q && !sameName(m.name, q) && !m.name.toLowerCase().includes(q.toLowerCase())) return false;
    switch (f) {
      case 'main': return !m.sub;
      case 'sub': return m.sub;
      case 'r4': return !m.sub && (m.rank === 'R4' || m.rank === 'R5');
      case 'leader': return m.leader;
      case 'online': case 'offline': case 'absent': return m.activity === f;
      case 'unset': return !m.sub && !m.activity;
      default: return true;
    }
  });
  el.innerHTML = rows.map((m) => {
    const i = master.members.indexOf(m);
    return `<tr data-i="${i}" class="${m.sub ? 'sub' : ''}">
      <td><input type="text" class="name" data-f="name" value="${esc(m.name)}"></td>
      <td><select data-f="rank">${RANKS.map((r) => `<option value="${r}"${m.rank === r ? ' selected' : ''}>${r}</option>`).join('')}</select></td>
      <td><input type="number" class="pow" data-f="power" step="0.1" min="0" value="${m.power ?? ''}"></td>
      <td><label class="inline"><input type="checkbox" data-f="leader"${m.leader ? ' checked' : ''}> 候補</label></td>
      <td><select data-f="activity">${ACTIVITIES.map((a) => `<option value="${a.value}"${m.activity === a.value ? ' selected' : ''}>${a.label}</option>`).join('')}</select></td>
      <td><div class="subcell"><label class="inline"><input type="checkbox" data-f="sub"${m.sub ? ' checked' : ''}> サブ垢</label>
        <select data-f="mainName"${m.sub ? '' : ' hidden'}><option value="">本垢: 不明</option>${mains.filter((n) => n !== m.name).map((n) => `<option value="${esc(n)}"${m.mainName === n ? ' selected' : ''}>本垢: ${esc(n)}</option>`).join('')}</select></div></td>
      <td><button class="del" data-f="del" title="削除">✕</button></td>
    </tr>`;
  }).join('');
  setStatus('#status-members', `${rows.length} 人を表示中(全 ${master.members.length} 人)。変更したら「保存」を押してください。`);
}
/** 表の入力値を state.members に反映(保存前にも呼ぶ) */
function readMembersForm() {
  $$('#members-table tbody tr').forEach((tr) => {
    const m = state.members.members[Number(tr.dataset.i)];
    if (!m) return;
    m.name = tr.querySelector('[data-f="name"]').value.trim();
    m.rank = tr.querySelector('[data-f="rank"]').value;
    const p = tr.querySelector('[data-f="power"]').value;
    m.power = p === '' ? null : Number(p);
    m.leader = tr.querySelector('[data-f="leader"]').checked;
    m.activity = tr.querySelector('[data-f="activity"]').value;
    m.sub = tr.querySelector('[data-f="sub"]').checked;
    m.mainName = m.sub ? tr.querySelector('[data-f="mainName"]').value : '';
  });
}
on('#members-table', 'change', (e) => {
  const tr = e.target.closest('tr');
  if (!tr) return;
  if (e.target.dataset.f === 'sub') {
    tr.querySelector('[data-f="mainName"]').hidden = !e.target.checked;
    tr.classList.toggle('sub', e.target.checked);
  }
});
on('#members-table', 'click', (e) => {
  const btn = e.target.closest('button[data-f="del"]');
  if (!btn) return;
  readMembersForm();
  const i = Number(btn.closest('tr').dataset.i);
  const [m] = state.members.members.splice(i, 1);
  renderMembers();
  setStatus('#status-members', `${m.name} を一覧から外しました。「保存」で確定します。`);
});
on('#members-q', 'input', () => { readMembersForm(); renderMembers(); });
on('#members-filter', 'change', () => { readMembersForm(); renderMembers(); });
on('#btn-members-add', 'click', () => {
  readMembersForm();
  state.members.members.unshift(normalizeMember({ name: '', rank: 'R3' }));
  $('#members-q').value = ''; $('#members-filter').value = 'all';
  renderMembers();
  $('#members-table tbody tr input[data-f="name"]')?.focus();
  setStatus('#status-members', '1行追加しました。名前を入れて「保存」してください。');
});
on('#btn-members-from-voters', 'click', () => {
  readMembersForm();
  const known = state.members.members;
  const added = [];
  for (const v of state.voters) {
    if (!v.name || known.some((m) => sameMember(m.name, v.name))) continue;
    known.push(normalizeMember({ name: v.name, rank: 'R3', power: v.power != null ? Math.round(v.power / 1e5) / 10 : null }));
    added.push(v.name);
  }
  renderMembers();
  setStatus('#status-members', added.length ? `${added.join('・')} を追加しました。役職などを確認して「保存」してください。` : (state.voters.length ? '読み取った名前はすべて登録済みです。' : 'まずマッチング画面でスクショを読み取ってください。'));
});
on('#btn-members-save', 'click', () => {
  readMembersForm();
  state.members.members = state.members.members.filter((m) => m.name);
  // 同じ名前が2行あれば後の方を外す
  const seen = new Set();
  state.members.members = state.members.members.filter((m) => { const k = m.name; if (seen.has(k)) return false; seen.add(k); return true; });
  saveMembers(state.members);
  addMemberNamesToMaster();
  renderMembers();
  const sm = summarize(state.members);
  setStatus('#status-members', `保存しました(本垢 ${sm.mains} 人 / サブ垢 ${sm.subs} 人 / リーダー候補 ${sm.leaders} 人)。`);
  renderFixed();
});
on('#btn-members-export', 'click', () => {
  readMembersForm();
  const ta = $('#members-export');
  ta.value = exportMembersJson(state.members);
  ta.hidden = false;
  ta.focus(); ta.select();
  navigator.clipboard?.writeText(ta.value).then(() => setStatus('#status-members', '一覧をコピーしました(下の欄にも表示しています)。'), () => setStatus('#status-members', '下の欄の内容をコピーして送ってください。'));
});
on('#btn-members-reset', 'click', async () => {
  const seed = await fetchMembersSeed();
  if (!seed) { setStatus('#status-members', '同梱の一覧(data/members.json)を取得できませんでした。', true); return; }
  state.members = seed;
  saveMembers(state.members);
  addMemberNamesToMaster();
  renderMembers();
  renderFixed();
  setStatus('#status-members', '同梱の一覧に戻しました。');
});

/* ---------- チーム分け(固定チーム) ---------- */
function initFixed() {
  const saved = loadFixed();
  if (saved) state.fixed = saved;
  else state.fixed = emptyFixed(summarize(state.members).teamsFor(9));
  const cnt = $('#fixed-count'); if (cnt) cnt.value = state.fixed.teamCount;
  renderFixed();
}
const fmtM = (p) => (p == null ? '-' : `${Math.round(p * 10) / 10}M`);
function renderFixed() {
  const body = $('#fixed-summary tbody');
  if (!body) return;
  const master = state.members;
  const { teams, unassigned } = teamStats(master, state.fixed);
  body.innerHTML = teams.map((t) => `<tr>
    <td><b>チーム${t.label}</b></td>
    <td${t.mains.length && (t.mains.length < 8 || t.mains.length > 10) ? ' class="warn"' : ''}>${t.mains.length}</td>
    <td>${t.active}</td>
    <td>${fmtM(t.power)}</td>
    <td class="names${t.mains.length && !t.r4.length ? ' warn' : ''}">${t.r4.length ? t.r4.map((m) => esc(m.name)).join('、') : (t.mains.length ? 'なし' : '')}</td>
    <td class="names">${t.leaders.map((m) => esc(m.name)).join('、') || (t.mains.length ? 'なし' : '')}</td>
    <td>${t.online} / ${t.offline} / ${t.absent} / ${t.unset}</td>
    <td>${t.subs.length}</td>
  </tr>`).join('');
  const un = $('#fixed-unassigned');
  if (un) un.textContent = unassigned.length ? `未定 ${unassigned.length} 人` : '全員のチームが決まっています';
  const labels = labelsFor(state.fixed.teamCount);
  const q = ($('#fixed-q')?.value || '').trim().toLowerCase();
  const f = $('#fixed-filter')?.value || 'all';
  const subsOf = (name) => master.members.filter((m) => m.sub && m.mainName === name).map((m) => m.name);
  const rows = sortMembers(mainAccounts(master)).filter((m) => m.name).filter((m) => {
    if (q && !m.name.toLowerCase().includes(q) && !sameName(m.name, q)) return false;
    const t = teamOf(m, master, state.fixed);
    if (f === 'none') return !t;
    if (f !== 'all') return t === f;
    return true;
  });
  const tbody = $('#fixed-table tbody');
  tbody.innerHTML = rows.map((m) => {
    const t = teamOf(m, master, state.fixed);
    const subs = subsOf(m.name);
    return `<tr data-name="${esc(m.name)}" class="${t ? '' : 'none'}">
      <td><select class="team" data-f="team"><option value="">未定</option>${labels.map((l) => `<option value="${l}"${t === l ? ' selected' : ''}>${l}</option>`).join('')}</select></td>
      <td>${esc(m.name)}</td><td>${esc(m.rank)}</td><td>${m.power ?? ''}</td>
      <td>${m.leader ? '候補' : ''}</td><td>${esc(ACTIVITY_LABEL[m.activity] || '')}</td>
      <td class="subs">${subs.map(esc).join('、')}</td>
    </tr>`;
  }).join('');
  const sel = $('#fixed-filter');
  if (sel && sel.options.length !== labels.length + 2) {
    sel.innerHTML = `<option value="all">全チーム</option><option value="none">未定だけ</option>` + labels.map((l) => `<option value="${l}">チーム${l}</option>`).join('');
    sel.value = f && [...sel.options].some((o) => o.value === f) ? f : 'all';
  }
}
on('#fixed-count', 'change', (e) => {
  const n = Math.min(26, Math.max(1, Number(e.target.value) || 1));
  e.target.value = n;
  state.fixed.teamCount = n;
  const labels = new Set(labelsFor(n));
  for (const [k, v] of Object.entries(state.fixed.assign)) if (!labels.has(v)) delete state.fixed.assign[k];
  saveFixed(state.fixed);
  renderFixed();
  setStatus('#status-fixed', `チーム数を ${n} にしました。`);
});
on('#btn-fixed-auto', 'click', () => {
  if (Object.keys(state.fixed.assign).length && !confirm('いまの割り当てを消して自動で振り分け直します。よろしいですか?')) return;
  state.fixed.assign = autoAssign(state.members, state.fixed.teamCount);
  saveFixed(state.fixed);
  renderFixed();
  const { teams } = teamStats(state.members, state.fixed);
  const noR4 = teams.filter((t) => t.mains.length && !t.r4.length).map((t) => t.label);
  setStatus('#status-fixed', `自動で振り分けました(${state.fixed.teamCount} チーム)。` + (noR4.length ? ` R4・R5 がいないチーム: ${noR4.join('・')}。` : '') + ' 表のプルダウンで入れ替えられます。');
});
on('#btn-fixed-clear', 'click', () => {
  if (!confirm('全員を未定に戻します。よろしいですか?')) return;
  state.fixed.assign = {};
  saveFixed(state.fixed);
  renderFixed();
  setStatus('#status-fixed', '全員を未定に戻しました。');
});
on('#fixed-table', 'change', (e) => {
  if (e.target.dataset.f !== 'team') return;
  const name = e.target.closest('tr').dataset.name;
  if (e.target.value) state.fixed.assign[name] = e.target.value; else delete state.fixed.assign[name];
  saveFixed(state.fixed);
  const keepQ = $('#fixed-q').value;
  renderFixed();
  $('#fixed-q').value = keepQ;
  setStatus('#status-fixed', `${name} を ${e.target.value ? 'チーム' + e.target.value : '未定'} にしました。`);
});
on('#fixed-q', 'input', renderFixed);
on('#fixed-filter', 'change', renderFixed);
on('#btn-fixed-text', 'click', () => {
  const ta = $('#fixed-text');
  ta.value = fixedText(state.members, state.fixed, { showPower: $('#fixed-show-power').checked });
  ta.hidden = false;
  ta.focus(); ta.select();
  navigator.clipboard?.writeText(ta.value).then(() => setStatus('#status-fixed', '文章をコピーしました(下の欄にも表示しています)。'), () => setStatus('#status-fixed', '下の欄の内容をコピーしてください。'));
});

/* ---------- 起動 ---------- */
initTeamsConfig();
initNames().then(initMembers);
console.info('alliance-match v' + APP_VERSION);
initAnnouncement();
