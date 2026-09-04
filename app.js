'use strict';

let teachers        = [];
let selected        = [];
let searchHighlight = -1;
let lastSwap        = null;
let planMeta        = { teacher: '', date: '', reason: '' };
let planRows        = [];


// ── 초기화 ────────────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', () => {
  initSchedule();

  // 헤더 h1을 7번 클릭하면 관리자 페이지로 이동
  let _hcc = 0, _hct = null;
  const _ht = document.querySelector('header h1');
  if (_ht) {
    _ht.style.cursor = 'default';
    _ht.addEventListener('click', () => {
      _hcc++;
      clearTimeout(_hct);
      _hct = setTimeout(() => { _hcc = 0; }, 3000);
      if (_hcc >= 7) { _hcc = 0; window.location.href = 'admin.html'; }
    });
  }
});

document.addEventListener('click', e => {
  if (!e.target.closest('.search-wrap'))
    document.getElementById('searchDropdown').hidden = true;
});

function initSchedule() {
  const data = storageLoad();

  if (!data || !data.teachers || data.teachers.length === 0) {
    document.getElementById('scheduleTable').innerHTML =
      `<tr><td class="no-data-cell">관리자 페이지에서 시간표를 먼저 업로드하세요.</td></tr>`;
    return;
  }

  teachers = data.teachers;

  const fnEl = document.getElementById('scheduleFilename');
  if (fnEl) fnEl.textContent = data.filename || '';
  document.getElementById('teacherCountBadge').textContent = `교사 ${teachers.length}명`;
  const exportBtn = document.getElementById('exportBtn');
  if (exportBtn) exportBtn.hidden = false;

  selected        = [];
  searchHighlight = -1;

  renderTable();
  showRecPlaceholder();
}

function showRecPlaceholder() {
  document.getElementById('recPanelTitle').textContent = '후보 목록';
  document.getElementById('recGroups').innerHTML =
    '<div class="rec-placeholder">시간표에서 교사 칸을 클릭하면 교체·변동·보강 후보 목록이 표시됩니다.</div>';
}

// ── 교사 검색 ─────────────────────────────────────────────────
function onSearchInput(val) {
  const q        = val.trim();
  const dropdown = document.getElementById('searchDropdown');
  if (!q) { clearSearch(); return; }
  const matches = teachers.map((t, ti) => ({ t, ti })).filter(({ t }) => t.name.includes(q));
  if (!matches.length) {
    dropdown.hidden = true;
    searchHighlight = -1;
    renderTable();
    return;
  }
  // 항상 드롭다운 표시 (1개여도 자동 점프하지 않음)
  dropdown.hidden    = false;
  dropdown.innerHTML = matches.slice(0, 8).map(({ t, ti }) =>
    `<div class="search-item" onclick="jumpToTeacher(${ti})">${esc(t.name)}</div>`
  ).join('');
}

function onSearchKey(e) {
  if (e.key === 'Escape') { clearSearch(); return; }
  if (e.key === 'Enter')  { const f = document.querySelector('.search-item'); if (f) f.click(); }
}

function jumpToTeacher(ti) {
  searchHighlight = ti;
  document.getElementById('teacherSearch').value  = teachers[ti].name;
  document.getElementById('searchDropdown').hidden = true;
  renderTable();
  const row = document.getElementById(`tr-${ti}`);
  const sc  = document.getElementById('tableScroll');
  if (row && sc) sc.scrollTop = row.offsetTop - sc.offsetTop - 40;
}

function clearSearch() {
  searchHighlight = -1;
  document.getElementById('teacherSearch').value  = '';
  document.getElementById('searchDropdown').hidden = true;
  renderTable();
}

// ── 시간표 렌더링 ──────────────────────────────────────────────
function renderTable() {
  if (!teachers.length) return;
  const tbl = document.getElementById('scheduleTable');
  const sc  = document.getElementById('tableScroll');
  const sv  = sc ? { top: sc.scrollTop, left: sc.scrollLeft } : { top: 0, left: 0 };

  const feasMap = selected.length === 1 ? computeFeasibility(selected[0]) : null;
  // 2칸 선택 시 해당 두 교사만 표시
  const showSet = selected.length === 2
    ? new Set([selected[0].ti, selected[1].ti]) : null;

  let html = '<thead>';
  html += `<tr><th class="corner day-header" rowspan="2">교사명</th>`;
  DAYS.forEach((d, di) => { html += `<th class="day-header day-${di}" colspan="7">${d}요일</th>`; });
  html += '</tr><tr>';
  DAYS.forEach((d, di) => {
    PERIODS.forEach((p, pi) => {
      const sep = (pi === 0 && di > 0) ? ' day-sep' : '';
      html += `<th class="period-header day-${di}${sep}">${p}교시</th>`;
    });
  });
  html += '</tr></thead><tbody>';

  const visitingMap = visitingLoad() || {};

  teachers.forEach((t, ti) => {
    if (showSet && !showSet.has(ti)) return;
    const isHL     = ti === searchHighlight;
    const awayDays = visitingMap[t.name] || [];
    html += `<tr id="tr-${ti}"${isHL ? ' class="row-highlight"' : ''}>`;
    html += `<td class="teacher-col${isHL ? ' teacher-col-hl' : ''}">${esc(t.name)}</td>`;

    ALL_SLOTS.forEach((slot, si) => {
      const val    = t.slots[slot];
      const empty  = slotIsEmpty(val);
      const sep    = (si % 7 === 0 && si > 0) ? ' day-sep' : '';
      const isAway = awayDays.includes(slot[0]);
      const selIdx = selected.findIndex(c => c.ti === ti && c.slot === slot);
      const selCls = selIdx === 0 ? ' selected-1' : selIdx === 1 ? ' selected-2' : '';

      const display = slotDisplay(val);
      const lines   = display ? display.split('\n') : [];
      let inner = '';
      if (lines.length >= 2)
        inner = `<span class="cl-sub">${esc(lines[0])}</span><span class="cl-cls">${esc(lines[1])}</span>`;
      else if (lines.length === 1)
        inner = `<span class="cl-sub">${esc(lines[0])}</span>`;

      if (isAway) {
        html += `<td class="schedule-cell cell-away${sep}" title="${esc(t.name)} ${slot}교시 — 순회교사 미출근">${inner}</td>`;
        return;
      }

      let feasCls = '';
      if (feasMap && selIdx === -1) {
        const f = feasMap[`${ti}_${slot}`];
        if      (f === 'can-swap')  feasCls = ' can-swap';
        else if (f === 'can-move')  feasCls = ' can-move';
        else if (f === 'can-bogan') feasCls = ' can-bogan';
      }

      const title = `${esc(t.name)} ${slot}교시${display ? ': ' + esc(slotRaw(val)) : ' (비어있음)'}`;
      html += `<td class="schedule-cell ${empty ? 'empty' : 'has-class'}${selCls}${feasCls}${sep}"
                   onclick="cellClick(${ti},'${slot}')" title="${title}">${inner}</td>`;
    });
    html += '</tr>';
  });
  html += '</tbody>';
  tbl.innerHTML = html;
  if (sc) { sc.scrollTop = sv.top; sc.scrollLeft = sv.left; }

  // 교시 헤더의 sticky top을 요일 헤더의 실제 렌더 높이로 맞춤
  requestAnimationFrame(() => {
    const dh = tbl.querySelector('th.day-header:not(.corner)');
    if (!dh) return;
    const h = Math.ceil(dh.getBoundingClientRect().height);
    tbl.querySelectorAll('.period-header').forEach(el => { el.style.top = h + 'px'; });
  });
}

// ── 셀 클릭 ───────────────────────────────────────────────────
function cellClick(ti, slot) {
  const idx = selected.findIndex(c => c.ti === ti && c.slot === slot);
  if (idx !== -1) {
    // 이미 선택된 칸 재클릭 → 전체 초기화
    clearSelection();
    return;
  }
  if (selected.length >= 2) selected = []; // 2개 선택 상태에서 새 클릭 → 초기화
  selected.push({ ti, slot });

  const selPanel = document.getElementById('selectionPanel');
  const recPanel = document.getElementById('recPanel');

  if (selected.length === 0) {
    selPanel.hidden = true;
    showRecPlaceholder();
  } else {
    selPanel.hidden = false;
    updateSelectionPanel();
    if (selected.length === 1) {
      showRecommendations(selected[0]);
    } else {
      showActionResult(selected[0], selected[1]);
    }
  }
  renderTable();
}

// ── 추천 후보 요일별 가로 그리드 HTML 생성 ───────────────────
function buildDayGridHtml(s1) {
  const feasMap = computeFeasibility(s1);
  const v1      = teachers[s1.ti].slots[s1.slot];
  const t1      = teachers[s1.ti];

  const swapList = [];
  teachers.forEach((t, ti) => {
    if (ti === s1.ti) return;
    ALL_SLOTS.forEach(slot => {
      if (feasMap[`${ti}_${slot}`] === 'can-swap') swapList.push({ ti, slot, t });
    });
  });

  const grade1      = getClassGrade(v1);
  const allowedMove = grade1 ? (getMoveSlots()[grade1] || []) : ALL_SLOTS;
  const moveList    = ALL_SLOTS
    .filter(slot => slot !== s1.slot && slotIsEmpty(t1.slots[slot]) && allowedMove.includes(slot))
    .map(slot => ({ ti: s1.ti, slot }));

  const { exact: boganExact } = getBoganCandidates(s1);
  const subj1 = getSlotSubject(v1);

  // day → period → candidates 맵
  const dayMap = {};
  const addC   = (slot, c) => {
    const d = slot[0], p = slot.slice(1);
    if (!dayMap[d]) dayMap[d] = {};
    if (!dayMap[d][p]) dayMap[d][p] = [];
    dayMap[d][p].push(c);
  };
  swapList.forEach(({ ti, slot, t }) =>
    addC(slot, { type: '교체', cls: 'can-swap-item', ti, slot,
      name: t.name, detail: slotRaw(t.slots[slot]) || '' }));
  moveList.forEach(({ ti, slot }) =>
    addC(slot, { type: '변동', cls: 'move-item', ti, slot,
      name: teachers[ti].name, detail: '' }));
  boganExact.forEach(({ ti, t }) =>
    addC(s1.slot, { type: '보강', cls: 'bogan-item', ti, slot: s1.slot,
      name: t.name, detail: subj1 }));

  // 가로 요일 그리드
  const tagCls = { '교체': 'tag-swap', '변동': 'tag-move', '보강': 'tag-bogan' };
  let hasAny = false;
  let html   = '<div class="rec-day-grid">';

  DAYS.forEach(day => {
    html += `<div class="rec-day-col">`;
    html += `<div class="rec-day-hd">${day}</div>`;
    const pm = dayMap[day];
    if (pm) {
      PERIODS.forEach(p => {
        const cands = pm[String(p)];
        if (!cands) return;
        hasAny = true;
        html += `<div class="rec-day-entry">`;
        html += `<span class="rec-day-per">${p}교시</span>`;
        cands.forEach(c => {
          html += `<span class="rec-item ${c.cls}" onclick="selectRecommendation(${c.ti},'${esc(c.slot)}')">`;
          html += `<span class="rec-tag ${tagCls[c.type] || 'tag-swap'}">${c.type}</span>`;
          html += ` <span class="rec-item-name">${esc(c.name)}</span>`;
          if (c.detail) html += `<br><span class="rec-item-detail">${esc(c.detail)}</span>`;
          html += `</span>`;
        });
        html += `</div>`;
      });
    }
    html += `</div>`;
  });
  html += '</div>';

  if (!hasAny) return '<div class="rec-empty">교체·변동·보강 가능한 선생님을 찾을 수 없습니다.</div>';
  return html;
}

// ── 추천 패널 (1칸 선택 시) ───────────────────────────────────
function showRecommendations(s1) {
  const v1     = teachers[s1.ti].slots[s1.slot];
  const t1     = teachers[s1.ti];
  const v1txt  = slotRaw(v1);
  const s1grp  = getSubjectGroup(getSlotSubject(v1));
  const grpTag = s1grp ? ` <span class="rec-group-badge">${esc(s1grp)}</span>` : '';
  document.getElementById('recPanelTitle').innerHTML =
    `<strong>${esc(t1.name)}</strong> &nbsp;${s1.slot}교시` +
    (v1txt ? ` &nbsp;<span class="rec-subject">${esc(v1txt)}</span>${grpTag}` : ' (비어있음)') +
    ' &nbsp;— 후보 목록';
  document.getElementById('recGroups').innerHTML = buildDayGridHtml(s1);
  document.getElementById('recPanel').hidden = false;
}

// ── 2칸 선택 결과 패널 ────────────────────────────────────────
function showActionResult(s1, s2) {
  const t1     = teachers[s1.ti], t2 = teachers[s2.ti];
  const action = getActionType(s1, s2);
  const ok     = action.canExecute;
  const icons  = { '교체': '🔄', '변동': '↕', '보강·이동': '📋', '보강 권장': '⚠️' };

  document.getElementById('recPanelTitle').innerHTML =
    `<strong>${esc(t1.name)}</strong> ${s1.slot}교시 &nbsp;⇄&nbsp; ` +
    `<strong>${esc(t2.name)}</strong> ${s2.slot}교시 &nbsp;— 결과`;

  let html = `<div class="ar-card ${ok ? 'ar-ok' : 'ar-ng'}">`;
  html += `<div class="ar-label">${icons[action.label] || (ok ? '✓' : '✕')} &nbsp;${esc(action.label)}</div>`;
  if (action.detail) html += `<div class="ar-detail">${esc(action.detail)}</div>`;
  if (ok) html += `<button class="btn btn-do-swap ar-exec" onclick="doSwap()">실행하기 →</button>`;
  html += `</div>`;

  // 변동: 원래 교시 보강·대체 후보 표시
  if (action.label === '변동') {
    const v1 = teachers[s1.ti].slots[s1.slot];
    const v2 = teachers[s2.ti].slots[s2.slot];
    const classSlot = slotIsEmpty(v1) ? s2.slot : s1.slot;
    const classV    = slotIsEmpty(v1) ? v2 : v1;
    const { bogan, daecha } = getCoverCandidates(classSlot, classV, s1.ti);

    html += `<div class="ar-cover-section">`;
    html += `<div class="ar-cover-title">⚠️ 원래 ${esc(classSlot)}교시 — 보강·대체 필요</div>`;
    if (bogan.length === 0 && daecha.length === 0) {
      html += `<div class="ar-cover-empty">보강·대체 가능한 선생님을 찾을 수 없습니다.</div>`;
    } else {
      if (bogan.length) {
        html += `<div class="ar-cover-group"><span class="rec-tag tag-bogan">보강</span>`;
        bogan.forEach(({ ti, name }) => {
          html += `<span class="ar-cover-item" onclick="selectRecommendation(${ti},'${esc(classSlot)}')">${esc(name)}</span>`;
        });
        html += `</div>`;
      }
      if (daecha.length) {
        html += `<div class="ar-cover-group"><span class="rec-tag tag-daechae">대체</span>`;
        daecha.forEach(({ ti, name }) => {
          html += `<span class="ar-cover-item" onclick="selectRecommendation(${ti},'${esc(classSlot)}')">${esc(name)}</span>`;
        });
        html += `</div>`;
      }
    }
    html += `</div>`;
  }

  // 1번 선택 셀 기준 후보 목록도 함께 표시
  html += `<div class="ar-rec-title">후보 목록 &nbsp;<span class="ar-rec-sub">(${esc(t1.name)} ${s1.slot}교시 기준)</span></div>`;
  html += buildDayGridHtml(s1);

  document.getElementById('recGroups').innerHTML = html;
  document.getElementById('recPanel').hidden = false;
}

// 변동 후 원래 교시 커버 후보: 보강(동교과) + 대체(나머지 공강)
function getCoverCandidates(classSlot, classV, excludeTi) {
  const subj    = getSlotSubject(classV);
  const day     = classSlot[0];
  const visiting = visitingLoad() || {};
  const bogan = [], daecha = [];

  teachers.forEach((t, ti) => {
    if (ti === excludeTi) return;
    if (!slotIsEmpty(t.slots[classSlot])) return;
    if ((visiting[t.name] || []).includes(day)) return;

    if (subj) {
      let hasSame = false;
      ALL_SLOTS.forEach(sl => {
        if (slotIsEmpty(t.slots[sl])) return;
        if (isSameSubject(getSlotSubject(t.slots[sl]), subj)) hasSame = true;
      });
      if (hasSame) { bogan.push({ ti, name: t.name }); return; }
    }
    daecha.push({ ti, name: t.name });
  });

  return { bogan, daecha };
}

// 보강 후보: 동교과 선생님 리스트 우선, 없으면 시간표 스캔
function getBoganCandidates(s1) {
  const v1   = teachers[s1.ti].slots[s1.slot];
  const subj = getSlotSubject(v1);
  if (!subj || slotIsEmpty(v1)) return { exact: [] };

  const exact    = [];
  const visiting = visitingLoad() || {};
  const s1Day    = s1.slot[0];

  const isAvail = (t, ti) => {
    if (ti === s1.ti) return false;
    if (!slotIsEmpty(t.slots[s1.slot])) return false;
    if ((visiting[t.name] || []).includes(s1Day)) return false;
    return true;
  };

  // 동교과 그룹 우선 사용
  const groups  = deptGroupsLoad();
  const myGroup = groups && groups.find(g => g.members.includes(teachers[s1.ti].name));
  if (myGroup) {
    teachers.forEach((t, ti) => {
      if (!isAvail(t, ti)) return;
      if (myGroup.members.includes(t.name)) exact.push({ ti, t });
    });
    return { exact };
  }

  // 폴백: 시간표에서 동교과 과목을 가진 선생님 스캔
  teachers.forEach((t, ti) => {
    if (!isAvail(t, ti)) return;
    let has = false;
    ALL_SLOTS.forEach(sl => {
      if (slotIsEmpty(t.slots[sl])) return;
      if (isSameSubject(getSlotSubject(t.slots[sl]), subj)) has = true;
    });
    if (has) exact.push({ ti, t });
  });
  return { exact };
}

// 추천 항목 클릭 → ② 세팅 후 필터된 2교사 뷰 표시
function selectRecommendation(ti, slot) {
  if (!selected[0]) return;
  selected = [selected[0], { ti, slot }];
  document.getElementById('recPanel').hidden = true;
  document.getElementById('selectionPanel').hidden = false;
  updateSelectionPanel();
  renderTable();
}

// ② 확인 후 교체 실행 (⇄ 버튼 클릭)
function doSwap() {
  if (selected.length < 2) return;
  const [s1, s2] = selected;
  const action    = getActionType(s1, s2);
  const conflicts = detectConflicts(s1, s2);
  if (!action.canExecute) return;
  if (conflicts.length && !confirm(`충돌 감지:\n\n${conflicts.join('\n')}\n\n그래도 실행할까요?`)) return;

  const t1 = teachers[s1.ti], t2 = teachers[s2.ti];
  const v1 = t1.slots[s1.slot], v2 = t2.slots[s2.slot];

  lastSwap = { type: action.label,
    t1name: t1.name, slot1: s1.slot, v1before: v1,
    t2name: t2.name, slot2: s2.slot, v2before: v2 };

  t1.slots[s1.slot] = v2;
  t2.slots[s2.slot] = v1;

  selected = [];
  document.getElementById('selectionPanel').hidden = true;
  document.getElementById('recPanel').hidden = true;
  renderTable();
  showPlanModal();
}

// ── 교체 가능 여부 사전 계산 ──────────────────────────────────
// 긍정 상태 3가지만 계산: can-swap(교체), can-move(변동), can-bogan(보강)
function computeFeasibility(s1) {
  const v1      = teachers[s1.ti].slots[s1.slot];
  const subj1      = getSlotSubject(v1);
  const map        = {};
  const visiting   = visitingLoad() || {};
  const t1Away     = visiting[teachers[s1.ti].name] || [];
  const s1Day      = s1.slot[0];
  const deptGroups = deptGroupsLoad();
  const myBoganGrp = deptGroups && deptGroups.find(g => g.members.includes(teachers[s1.ti].name));
  const c1v = extractClass(v1);
  const g1v = c1v && /^\d+-\d+$/.test(c1v) ? c1v.split('-')[0] : null;

  teachers.forEach((t, ti) => {
    ALL_SLOTS.forEach(slot => {
      const key = `${ti}_${slot}`;
      const v2  = t.slots[slot];

      if (ti === s1.ti) {
        // 변동: T1 자신의 빈 슬롯 중 허용 이동교시
        if (slot !== s1.slot && !slotIsEmpty(v1) && slotIsEmpty(v2)) {
          const grade = getClassGrade(v1);
          if (!grade || (getMoveSlots()[grade] || []).includes(slot)) map[key] = 'can-move';
        }
        return;
      }

      const s2Day  = slot[0];
      const t2Away = visiting[t.name] || [];
      if (t2Away.includes(s2Day) || t2Away.includes(s1Day) || t1Away.includes(s2Day)) return;

      // 보강: T2가 s1 교시에 공강 + 동교과
      if (slot === s1.slot && slotIsEmpty(v2) && !slotIsEmpty(v1)) {
        if (subj1) {
          const same = myBoganGrp
            ? myBoganGrp.members.includes(t.name)
            : ALL_SLOTS.some(sl => !slotIsEmpty(t.slots[sl]) && isSameSubject(getSlotSubject(t.slots[sl]), subj1));
          if (same) map[key] = 'can-bogan';
        }
        return;
      }

      // 교체: (1학년 같은 반) 또는 (2·3학년 공통과목 + 같은 과목 + 같은 분반)
      const subj2    = getSlotSubject(v2);
      const c2v      = extractClass(v2);
      const g2v      = c2v && /^\d+-\d+$/.test(c2v) ? c2v.split('-')[0] : null;
      const sameClass = c1v && c2v && c1v === c2v;
      const swapOk =
        (sameClass && g1v === '1' && g2v === '1') ||
        (sameClass && !isElectiveClass(v1) && !isElectiveClass(v2) && isSameSubject(subj1, subj2));
      if (!slotIsEmpty(v1) && !slotIsEmpty(v2) && swapOk) {
        if (slot !== s1.slot) {
          if (!slotIsEmpty(teachers[s1.ti].slots[slot])) return;
          if (!slotIsEmpty(t.slots[s1.slot]))            return;
        }
        if (!detectConflicts(s1, { ti, slot }).length) map[key] = 'can-swap';
      }
    });
  });
  return map;
}

// ── 처리 유형 판단 ─────────────────────────────────────────────
function getActionType(s1, s2) {
  const v1 = teachers[s1.ti].slots[s1.slot];
  const v2 = teachers[s2.ti].slots[s2.slot];
  if (s1.ti === s2.ti && s1.slot === s2.slot)
    return { label: '—', cls: '', detail: '', canExecute: false };
  if (slotIsEmpty(v1) && slotIsEmpty(v2))
    return { label: '—', cls: '', detail: '두 칸 모두 비어있습니다', canExecute: false };
  const conflicts = detectConflicts(s1, s2);
  if (s1.ti === s2.ti) {
    // 한쪽이 공강인 변동: 허용 이동교시 확인
    if ((slotIsEmpty(v1) || slotIsEmpty(v2)) && !(slotIsEmpty(v1) && slotIsEmpty(v2))) {
      const classV  = slotIsEmpty(v1) ? v2 : v1;
      const empSlot = slotIsEmpty(v1) ? s1.slot : s2.slot;
      const grade   = getClassGrade(classV);
      const allowed = grade ? (getMoveSlots()[grade] || []) : [];
      if (allowed.length && !allowed.includes(empSlot))
        return { label: '변동 불가', cls: 'act-error',
          detail: `${grade}학년 허용 공강이 아닙니다 (${allowed.join(' · ')}교시만 가능)`,
          canExecute: false };
    }
    return conflicts.length
      ? { label: '변동 불가', cls: 'act-error', detail: '시간 충돌로 이동 불가', canExecute: false }
      : { label: '변동',      cls: 'act-move',  detail: '같은 교사 수업 시간 이동', canExecute: true };
  }
  // 순회교사 체크: T2 자기 요일 미출근 / T2가 s1 날짜 미출근 / T1이 s2 날짜 미출근
  const visiting = visitingLoad() || {};
  const t1Away   = visiting[teachers[s1.ti].name] || [];
  const t2Away   = visiting[teachers[s2.ti].name] || [];
  if (t2Away.includes(s2.slot[0]) || t2Away.includes(s1.slot[0]) || t1Away.includes(s2.slot[0]))
    return { label: '교체 불가', cls: 'act-error',
      detail: '순회교사 미출근일이 포함되어 교체 불가', canExecute: false };
  if (slotIsEmpty(v1) || slotIsEmpty(v2)) {
    const classV  = slotIsEmpty(v1) ? v2 : v1;
    const empSlot = slotIsEmpty(v1) ? s1.slot : s2.slot;
    const grade   = getClassGrade(classV);
    const allowed = grade ? (getMoveSlots()[grade] || []) : [];
    if (allowed.length && !allowed.includes(empSlot))
      return { label: '이동 불가', cls: 'act-error',
        detail: `${grade}학년 허용 공강이 아닙니다 (${allowed.join(' · ')}교시만 가능)`,
        canExecute: false };
    return conflicts.length
      ? { label: '이동 불가', cls: 'act-error',   detail: '시간 충돌', canExecute: false }
      : { label: '보강·이동', cls: 'act-boggang', detail: '빈 시간으로 수업 이동', canExecute: true };
  }
  const c1 = extractClass(v1), c2 = extractClass(v2);
  const subj1 = getSlotSubject(v1), subj2 = getSlotSubject(v2);
  const g1 = c1 && /^\d+-\d+$/.test(c1) ? c1.split('-')[0] : null;
  const g2 = c2 && /^\d+-\d+$/.test(c2) ? c2.split('-')[0] : null;
  const grade1SameClass = c1 && c2 && c1 === c2 && g1 === '1' && g2 === '1';

  if (!grade1SameClass) {
    if (isElectiveClass(v1) || isElectiveClass(v2))
      return { label: '보강 권장', cls: 'act-warn',
        detail: '선택과목은 교체 불가 → 동교과 보강으로 처리하세요', canExecute: false };
    if (!isSameSubject(subj1, subj2))
      return { label: '교체 불가', cls: 'act-error',
        detail: `과목 불일치 (${subj1} ↔ ${subj2}) — 같은 과목만 교체 가능`, canExecute: false };
    if (c1 !== c2)
      return { label: '교체 불가', cls: 'act-error',
        detail: `분반 불일치 (${c1} ↔ ${c2}) — 같은 분반만 교체 가능`, canExecute: false };
  }
  // 1학년 같은 반, 또는 공통과목 동교과: 각자 상대 교시에 수업 없으면 교체 가능
  if (s1.slot !== s2.slot) {
    if (!slotIsEmpty(teachers[s1.ti].slots[s2.slot]))
      return { label: '교체 불가', cls: 'act-error',
        detail: `${teachers[s1.ti].name} 선생님이 ${s2.slot}교시에 다른 수업이 있습니다`, canExecute: false };
    if (!slotIsEmpty(teachers[s2.ti].slots[s1.slot]))
      return { label: '교체 불가', cls: 'act-error',
        detail: `${teachers[s2.ti].name} 선생님이 ${s1.slot}교시에 다른 수업이 있습니다`, canExecute: false };
  }
  if (conflicts.length)
    return { label: '교체 불가', cls: 'act-error', detail: '시간 충돌 발생', canExecute: false };
  const classInfo = c1 === c2 ? `${c1}반` : `${c1} · ${c2}반`;
  const subjInfo  = subj1 === subj2 ? subj1 : `${subj1} ↔ ${subj2}`;
  return { label: '교체', cls: 'act-ok', detail: `${subjInfo} 교체 (${classInfo}) — 충돌 없음 ✓`, canExecute: true };
}

// ── 선택 패널 ─────────────────────────────────────────────────
function updateSelectionPanel() {
  const fmt = c => {
    const t = teachers[c.ti];
    return `${t.name} · ${c.slot}교시 · ${slotRaw(t.slots[c.slot]) || '(비어있음)'}`;
  };
  const b1    = document.getElementById('badge1');
  const b2    = document.getElementById('badge2');
  const arrow = document.getElementById('swapArrow');

  b1.className = selected.length >= 1 ? 'cell-badge active' : 'cell-badge';
  b2.className = selected.length >= 2 ? 'cell-badge active' : 'cell-badge';
  document.getElementById('badge1Text').textContent =
    selected.length >= 1 ? fmt(selected[0]) : '첫 번째 칸 선택 대기중';
  document.getElementById('badge2Text').textContent =
    selected.length >= 2 ? fmt(selected[1]) : '아래 목록에서 선택하거나 직접 클릭';

  // ⇄ 화살표: 2개 선택 시 실행 가능 여부에 따라 버튼으로 변환
  if (selected.length === 2) {
    const action = getActionType(selected[0], selected[1]);
    if (action.canExecute) {
      arrow.innerHTML =
        `<button class="btn-do-swap" onclick="doSwap()" title="${esc(action.detail)}">`+
        `${esc(action.label)} ✓</button>`;
    } else {
      arrow.innerHTML =
        `<span class="swap-invalid" title="${esc(action.detail)}">✕ ${esc(action.label)}</span>`;
    }
  } else {
    arrow.innerHTML = '⇄';
  }
}

// ── 충돌 감지 ─────────────────────────────────────────────────
function detectConflicts(s1, s2) {
  const v1 = teachers[s1.ti].slots[s1.slot];
  const v2 = teachers[s2.ti].slots[s2.slot];
  const c1 = extractClass(v1), c2 = extractClass(v2);
  const warns = [];
  if (c2) teachers.forEach((t, i) => {
    if (i === s1.ti) return;
    if (extractClass(t.slots[s1.slot]) === c2)
      warns.push(`${c2}반이 ${s1.slot}교시에 ${t.name} 선생님 수업과 겹칩니다`);
  });
  if (c1) teachers.forEach((t, i) => {
    if (i === s2.ti) return;
    if (extractClass(t.slots[s2.slot]) === c1)
      warns.push(`${c1}반이 ${s2.slot}교시에 ${t.name} 선생님 수업과 겹칩니다`);
  });
  return warns;
}

function clearSelection() {
  selected = [];
  // 배지 텍스트 및 화살표 초기화
  const b1 = document.getElementById('badge1');
  const b2 = document.getElementById('badge2');
  const arrow = document.getElementById('swapArrow');
  if (b1) { b1.className = 'cell-badge'; document.getElementById('badge1Text').textContent = '첫 번째 칸 선택 대기중'; }
  if (b2) { b2.className = 'cell-badge'; document.getElementById('badge2Text').textContent = '아래 목록에서 선택하거나 직접 클릭'; }
  if (arrow) arrow.innerHTML = '⇄';
  document.getElementById('selectionPanel').hidden = true;
  showRecPlaceholder();
  renderTable();
}

// ── 결보강 계획서 모달 (학교 표준 양식: 교과 시간 변경 및 보강 계획서) ──
function todayISO() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
}

function formatKoreanDate(iso) {
  if (!iso) return '';
  const [y, m, d] = iso.split('-').map(Number);
  const dow = ['일','월','화','수','목','금','토'][new Date(y, m - 1, d).getDay()];
  return `${y}년 ${m}월 ${d}일( ${dow} )`;
}

// 결강 날짜: 하루(date) 또는 기간(dateStart~dateEnd) 모두 지원
function formatAbsenceDate(meta) {
  if (!meta.isRange || !meta.dateEnd || meta.dateEnd === meta.dateStart) {
    return formatKoreanDate(meta.dateStart);
  }
  const [y1] = meta.dateStart.split('-').map(Number);
  const [y2, m2, d2] = meta.dateEnd.split('-').map(Number);
  const dow2 = ['일','월','화','수','목','금','토'][new Date(y2, m2 - 1, d2).getDay()];
  const endPart = y1 === y2 ? `${m2}월 ${d2}일( ${dow2} )` : `${y2}년 ${m2}월 ${d2}일( ${dow2} )`;
  return `${formatKoreanDate(meta.dateStart)} ~ ${endPart}`;
}

function shortDate(iso) {
  if (!iso) return '';
  const [, m, d] = iso.split('-').map(Number);
  return `${m}/${d}`;
}

// 원본 xlsx "계획서 양식" 시트의 B~K 열 너비 비율 (계/부장/교감 결재란이
// 표 아래쪽 교과명·담당교사·구분 열과 정확히 같은 열 위에 놓이도록 공유)
const PLAN_COL_WIDTHS = [8, 10, 8, 15, 8, 10, 8, 15, 8, 10]; // 월일 학급 교시 교과명 | 월일 학급 교시 교과명 담당교사 | 구분
const PLAN_COLGROUP = `<colgroup>${PLAN_COL_WIDTHS.map(w => `<col style="width:${w}%">`).join('')}</colgroup>`;

function showPlanModal() {
  if (!lastSwap) return;
  const ls = lastSwap;

  const getPer   = s => s.slice(1);
  const getClass = v => slotIsEmpty(v) ? '' : (extractClass(v) || '');
  const getSubj  = v => slotIsEmpty(v) ? '' : (typeof v === 'object' ? (v.subject || '') : String(v).trim());

  const today = todayISO();
  planMeta = { teacher: ls.t1name, dateStart: today, dateEnd: today, isRange: false, reason: '' };

  const mk = (bClass, bPeriod, bSubject, aClass, aPeriod, aSubject, aTeacher, type) => ({
    bDate: today, bClass, bPeriod, bSubject,
    aDate: today, aClass, aPeriod, aSubject, aTeacher, type
  });

  planRows = [];
  if (ls.type === '교체') {
    const c1 = getClass(ls.v1before);
    planRows.push(mk(c1, getPer(ls.slot1), getSubj(ls.v1before), c1, getPer(ls.slot1), getSubj(ls.v1before), ls.t2name, '교체'));
  } else if (ls.type === '변동') {
    planRows.push(mk(getClass(ls.v1before), getPer(ls.slot1), getSubj(ls.v1before), getClass(ls.v1before), getPer(ls.slot2), '', '', '변동'));
  } else if (ls.type === '보강·이동') {
    if (!slotIsEmpty(ls.v1before)) {
      planRows.push(mk(getClass(ls.v1before), getPer(ls.slot1), getSubj(ls.v1before), getClass(ls.v1before), getPer(ls.slot2), getSubj(ls.v1before), ls.t2name, '보강'));
    } else {
      planRows.push(mk(getClass(ls.v2before), getPer(ls.slot2), getSubj(ls.v2before), getClass(ls.v2before), getPer(ls.slot1), getSubj(ls.v2before), ls.t1name, '보강'));
    }
  } else {
    planRows.push(mk(getClass(ls.v1before), getPer(ls.slot1), getSubj(ls.v1before), getClass(ls.v2before), getPer(ls.slot2), getSubj(ls.v2before), ls.t2name, ls.type));
  }

  document.getElementById('planTitle').textContent = '교과 시간 변경 및 보강 계획서';
  renderPlanModal();
  document.getElementById('planModal').hidden = false;
}

function renderPlanModal() {
  const ls = lastSwap;
  const teacherOptions = [...new Set([ls.t1name, ls.t2name])]
    .map(n => `<option value="${esc(n)}" ${planMeta.teacher === n ? 'selected' : ''}>${esc(n)}</option>`).join('');

  const rowsHtml = planRows.map((r, i) => `
    <tr>
      <td><input type="date" value="${r.bDate}" oninput="updatePlanCell(${i},'bDate',this.value)"></td>
      <td><input type="text" value="${esc(r.bClass)}" oninput="updatePlanCell(${i},'bClass',this.value)"></td>
      <td><input type="text" value="${esc(r.bPeriod)}" oninput="updatePlanCell(${i},'bPeriod',this.value)"></td>
      <td><input type="text" value="${esc(r.bSubject)}" oninput="updatePlanCell(${i},'bSubject',this.value)"></td>
      <td class="blk-start"><input type="date" value="${r.aDate}" oninput="updatePlanCell(${i},'aDate',this.value)"></td>
      <td><input type="text" value="${esc(r.aClass)}" oninput="updatePlanCell(${i},'aClass',this.value)"></td>
      <td><input type="text" value="${esc(r.aPeriod)}" oninput="updatePlanCell(${i},'aPeriod',this.value)"></td>
      <td><input type="text" value="${esc(r.aSubject)}" oninput="updatePlanCell(${i},'aSubject',this.value)"></td>
      <td><input type="text" value="${esc(r.aTeacher)}" oninput="updatePlanCell(${i},'aTeacher',this.value)"></td>
      <td class="blk-start">
        <select onchange="updatePlanCell(${i},'type',this.value)">
          ${['교체','보강','대체','변동'].map(t => `<option ${r.type === t ? 'selected' : ''}>${t}</option>`).join('')}
        </select>
      </td>
      <td class="plan-row-del-cell">${planRows.length > 1 ? `<button class="btn-icon plan-row-del" onclick="removePlanRow(${i})" title="행 삭제">✕</button>` : ''}</td>
    </tr>`).join('');

  document.getElementById('planContent').innerHTML = `
    <table class="plan-approve-grid">
      ${PLAN_COLGROUP}
      <tr><td colspan="7"></td><th>계</th><th>부장</th><th>교감</th></tr>
      <tr><td colspan="7"></td><td class="pa-box"></td><td class="pa-box"></td><td class="pa-box"></td></tr>
    </table>
    <div class="plan-field-row">
      <label>1. 교사 :</label>
      <select onchange="updatePlanMeta('teacher', this.value)">${teacherOptions}</select>
      <span class="plan-sign-note">(서명)</span>
    </div>
    <div class="plan-field-row">
      <label>2. 결강 날짜 :</label>
      <input type="date" value="${planMeta.dateStart}" oninput="updatePlanMeta('dateStart', this.value)">
      <label class="plan-range-toggle">
        <input type="checkbox" ${planMeta.isRange ? 'checked' : ''} onchange="togglePlanRange(this.checked)"> 기간으로 입력
      </label>
      ${planMeta.isRange ? `<span class="plan-range-end">~ <input type="date" value="${planMeta.dateEnd}" oninput="updatePlanMeta('dateEnd', this.value)"></span>` : ''}
    </div>
    <div class="plan-field-row">
      <label>3. 사유 :</label>
      <input type="text" class="plan-reason-input" placeholder="예: 출장" value="${esc(planMeta.reason)}" oninput="updatePlanMeta('reason', this.value)">
    </div>
    <div class="plan-field-row"><label>4. 변경 내용</label></div>
    <div class="plan-table-wrap">
      <table class="plan-table plan-table-edit">
        <colgroup>${PLAN_COLGROUP.replace('</colgroup>', '')}<col style="width:24px"></colgroup>
        <thead>
          <tr>
            <th colspan="4">변 경 전</th>
            <th colspan="5" class="blk-start">변 경 후</th>
            <th rowspan="2" class="blk-start">교체/보강<br>/대체/변동</th>
            <th rowspan="2"></th>
          </tr>
          <tr>
            <th>월일</th><th>학급</th><th>교시</th><th>교과명</th>
            <th class="blk-start">월일</th><th>학급</th><th>교시</th><th>교과명</th><th>담당교사</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>
    </div>
    <button class="btn btn-secondary plan-add-row" onclick="addPlanRow()">+ 행 추가</button>`;
}

function updatePlanMeta(field, value) { planMeta[field] = value; }
function updatePlanCell(i, field, value) { planRows[i][field] = value; }

function togglePlanRange(checked) {
  planMeta.isRange = checked;
  if (checked && !planMeta.dateEnd) planMeta.dateEnd = planMeta.dateStart;
  renderPlanModal();
}

function addPlanRow() {
  planRows.push({ bDate: planMeta.dateStart, bClass: '', bPeriod: '', bSubject: '', aDate: planMeta.dateStart, aClass: '', aPeriod: '', aSubject: '', aTeacher: '', type: '교체' });
  renderPlanModal();
}

function removePlanRow(i) {
  if (planRows.length <= 1) return;
  planRows.splice(i, 1);
  renderPlanModal();
}

function closePlanModal() {
  document.getElementById('planModal').hidden = true;
}

function buildPlanPrintHtml() {
  const rowsHtml = planRows.map(r => `
    <tr>
      <td>${esc(shortDate(r.bDate))}</td><td>${esc(r.bClass)}</td><td>${esc(r.bPeriod)}</td><td>${esc(r.bSubject)}</td>
      <td class="blk-start">${esc(shortDate(r.aDate))}</td><td>${esc(r.aClass)}</td><td>${esc(r.aPeriod)}</td><td>${esc(r.aSubject)}</td><td>${esc(r.aTeacher)}</td>
      <td class="blk-start plan-type-cell">${esc(r.type)}</td>
    </tr>`).join('');

  return `<!DOCTYPE html><html lang="ko"><head><meta charset="UTF-8"><title>교과 시간 변경 및 보강 계획서</title>
    <style>
      /* 원본 xlsx "계획서 양식" 시트의 행 높이(pt)를 그대로 px로 환산(×4/3)해서
         A4 한 장에 실제 비율대로 인쇄되도록 맞춤 */
      @page { size: A4; margin: 15mm 14mm; }
      * { box-sizing: border-box; }
      html, body { margin: 0; }
      body { font-family: 'Malgun Gothic', sans-serif; color: #000; font-size: 13px; }
      table.plan-head-table { width: 100%; border-collapse: collapse; }
      table.plan-head-table td { padding: 0; vertical-align: middle; }
      .ph-title { text-align: center; font-size: 26px; font-weight: 700; height: 81px; }
      .ph-gap { height: 26px; }
      .ph-box { border: 1px solid #000; text-align: center; }
      tr.ph-approve-h .ph-box { height: 28px; font-size: 14px; }
      tr.ph-approve-b .ph-box { height: 122px; }
      .plan-field { height: 40px; display: flex; align-items: center; font-size: 15px; }
      .plan-field:first-of-type { margin-top: 20px; }
      table.plan-table {
        border-collapse: collapse; width: 100%; margin-top: 36px;
        table-layout: fixed; border: 2px solid #000;
      }
      table.plan-table th, table.plan-table td {
        border: 1px solid #000; padding: 0 6px; text-align: center;
        vertical-align: middle; font-size: 13px; overflow-wrap: break-word;
      }
      table.plan-table thead th { height: 40px; font-weight: 700; }
      table.plan-table tbody td { height: 47px; }
      table.plan-table .blk-start { border-left: 2px solid #000; }
      table.plan-table tr { page-break-inside: avoid; }
      .plan-type-cell { font-weight: 700; }
    </style>
  </head><body>
    <table class="plan-head-table">
      ${PLAN_COLGROUP}
      <tr><td colspan="10" class="ph-title">교과 시간 변경 및 보강 계획서</td></tr>
      <tr><td colspan="10" class="ph-gap"></td></tr>
      <tr class="ph-approve-h"><td colspan="7"></td><td class="ph-box">계</td><td class="ph-box">부장</td><td class="ph-box">교감</td></tr>
      <tr class="ph-approve-b"><td colspan="7"></td><td class="ph-box"></td><td class="ph-box"></td><td class="ph-box"></td></tr>
    </table>
    <div class="plan-field">1. 교사 : &nbsp;&nbsp;${esc(planMeta.teacher)}&nbsp;&nbsp; (서명)</div>
    <div class="plan-field">2. 결강 날짜 : ${esc(formatAbsenceDate(planMeta))}</div>
    <div class="plan-field">3. 사유 : ${esc(planMeta.reason)}</div>
    <div class="plan-field">4. 변경 내용</div>
    <table class="plan-table">
      ${PLAN_COLGROUP}
      <thead>
        <tr>
          <th colspan="4">변 경 전</th>
          <th colspan="5" class="blk-start">변 경 후</th>
          <th rowspan="2" class="blk-start">교체/보강<br>/대체/변동</th>
        </tr>
        <tr>
          <th>월일</th><th>학급</th><th>교시</th><th>교과명</th>
          <th class="blk-start">월일</th><th>학급</th><th>교시</th><th>교과명</th><th>담당교사</th>
        </tr>
      </thead>
      <tbody>${rowsHtml}</tbody>
    </table>
  </body></html>`;
}

function printPlan() {
  const w = window.open('', '_blank', 'width=900,height=700');
  w.document.write(buildPlanPrintHtml());
  w.document.close();
  w.focus();
  setTimeout(() => w.print(), 300);
}

function downloadPlanXlsx() {
  const rows = [];
  rows[0]  = ['교과 시간 변경 및 보강 계획서'];
  rows[2]  = ['', '', '', '', '', '', '', '', '계', '부장', '교감'];
  rows[5]  = [`1. 교사 :   ${planMeta.teacher}   (서명)`];
  rows[6]  = [`2. 결강 날짜 : ${formatAbsenceDate(planMeta)}`];
  rows[7]  = [`3. 사유 :  ${planMeta.reason}`];
  rows[8]  = ['4. 변경 내용'];
  rows[10] = ['', '변경전', '', '', '', '변경후', '', '', '', '', '교체/보강/\n대체/변동'];
  rows[11] = ['', '월일', '학급', '교시', '교과명', '월일', '학급', '교시', '교과명', '담당교사'];
  planRows.forEach((r, i) => {
    rows[12 + i] = ['', shortDate(r.bDate), r.bClass, r.bPeriod, r.bSubject, shortDate(r.aDate), r.aClass, r.aPeriod, r.aSubject, r.aTeacher, r.type];
  });

  const ws = XLSX.utils.aoa_to_sheet(rows);
  ws['!merges'] = [
    XLSX.utils.decode_range('A1:K1'),
    XLSX.utils.decode_range('A6:J6'),
    XLSX.utils.decode_range('A7:J7'),
    XLSX.utils.decode_range('A8:J8'),
    XLSX.utils.decode_range('A9:J9'),
    XLSX.utils.decode_range('B11:E11'),
    XLSX.utils.decode_range('F11:J11'),
    XLSX.utils.decode_range('K11:K12'),
  ];
  ws['!cols'] = [{wch:3},{wch:8},{wch:8},{wch:6},{wch:10},{wch:8},{wch:8},{wch:6},{wch:10},{wch:10},{wch:12}];

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, '계획서');
  const pad = n => String(n).padStart(2, '0'), d = new Date();
  XLSX.writeFile(wb, `교과시간변경및보강계획서_${planMeta.teacher || ''}_${pad(d.getMonth()+1)}${pad(d.getDate())}.xlsx`);
}

// ── 내보내기 ──────────────────────────────────────────────────
function exportSchedule() {
  const hasObj = teachers.some(t => ALL_SLOTS.some(s => typeof t.slots[s] === 'object'));
  const rows = [];
  if (hasObj) {
    rows.push(['번호', '교사', ...ALL_SLOTS]);
    teachers.forEach((t, i) => {
      const g = s => t.slots[s];
      rows.push([i+1, t.name, ...ALL_SLOTS.map(s => (typeof g(s)==='object' ? g(s).subject  : g(s)) || '')]);
      rows.push(['', '',      ...ALL_SLOTS.map(s => (typeof g(s)==='object' ? g(s).code     : '') || '')]);
      rows.push(['', '',      ...ALL_SLOTS.map(s => (typeof g(s)==='object' ? g(s).classNum : '') || '')]);
    });
  } else {
    rows.push(['교사명', ...ALL_SLOTS]);
    teachers.forEach(t => rows.push([t.name, ...ALL_SLOTS.map(s => t.slots[s] || '')]));
  }
  const ws = XLSX.utils.aoa_to_sheet(rows);
  ws['!cols'] = [{wch:6},{wch:14},...ALL_SLOTS.map(()=>({wch:10}))];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, '수정된 시간표');
  const pad = n => String(n).padStart(2,'0'), d = new Date();
  XLSX.writeFile(wb, `시간표_수정본_${d.getFullYear()}${pad(d.getMonth()+1)}${pad(d.getDate())}.xlsx`);
}

