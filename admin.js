'use strict';

let pending = null, pendingName = '', pendingWs = null, pendingRaw = null, pendingBorderMap = null;

// 편집기 상태
let typeState    = {}; // { grade: { subject: '공통'|'선택'|'' } }
let deptGroups   = []; // [ { name: '수학과', members: [teacherName, ...] }, ... ]
let schedTeachers = [];

// ── 시간표 편집기 상태 ──────────────────────────────────────────
let _teIdx   = -1;
let _teSlots = {};

document.addEventListener('DOMContentLoaded', () => {
  if (typeof XLSX === 'undefined') {
    document.getElementById('xlsxWarning').style.display = 'block';
  }
  cleanupInvalidTeachers();   // 잘못 저장된 날짜·숫자 교사명 자동 제거
  renderScheduleStatus();
  renderCombinedStatus();
  initEditor();
  renderMoveSlotsEditor();
  renderVisitingStatus();
  populateTeacherSelect();
  teInit();
  setupDragDrop();
  document.getElementById('fileInput').addEventListener('change', function () {
    const f = this.files[0]; if (f) loadFile(f); this.value = '';
  });
});

// ── 시간표 상태 ────────────────────────────────────────────────
function renderScheduleStatus() {
  const el   = document.getElementById('scheduleStatus');
  const data = storageLoad();
  if (!data || !data.teachers || !data.teachers.length) {
    el.innerHTML = '<span class="status-badge status-none">저장된 시간표 없음</span>';
    return;
  }
  el.innerHTML = `
    <div class="status-row">
      <span class="status-badge status-ok">✓ 저장됨</span>
      <span class="status-info">파일: <strong>${esc(data.filename || '알 수 없음')}</strong></span>
      <span class="status-info">교사: <strong>${data.teacherCount || 0}명</strong></span>
      <span class="status-info">저장: <strong>${esc(data.savedAt || '')}</strong></span>
      <button class="abtn abtn-danger" onclick="clearSchedule()" style="margin-left:auto">🗑 삭제</button>
    </div>`;
}

function clearSchedule() {
  if (!confirm('저장된 시간표를 삭제하시겠습니까?\n과목 구분 및 동교과 그룹도 함께 초기화됩니다.')) return;
  storageClear();
  localStorage.removeItem(STORAGE_KEY_SUBJECT_TYPES);
  localStorage.removeItem(STORAGE_KEY_DEPT_GROUPS);
  typeState  = { '2': {}, '3': {} };
  deptGroups = [];
  renderScheduleStatus();
  renderCombinedStatus();
  initEditor();
  document.getElementById('previewCard').style.display = 'none';
  document.getElementById('filename').textContent = '';
  pending = null;
}

// ── 드래그 앤 드롭 ─────────────────────────────────────────────
function setupDragDrop() {
  const area = document.getElementById('uploadArea');
  area.addEventListener('dragover',  e => { e.preventDefault(); area.classList.add('dragover'); });
  area.addEventListener('dragleave', () => area.classList.remove('dragover'));
  area.addEventListener('drop', e => {
    e.preventDefault(); area.classList.remove('dragover');
    const f = e.dataTransfer.files[0]; if (f) loadFile(f);
  });
}

// ── 여러 시트 중 "전체 교사 시간표" 시트 선택 ──────────────────
// 시트가 1개뿐이면 그대로 사용, 여러 개면 이름에 '교사'+'시간표'가
// 모두 들어간 시트(공백 무시)를 우선 선택한다. 못 찾으면 null 반환.
function findTeacherScheduleSheetIndex(sheetNames) {
  if (sheetNames.length === 1) return 0;
  const idx = sheetNames.findIndex(n => {
    const norm = String(n).replace(/\s/g, '');
    return norm.includes('교사') && norm.includes('시간표');
  });
  return idx;
}

// ── JSZip 으로 xlsx 내부 XML 에서 border 정보 추출 ─────────────
// styles.xml → border 배열, cellXfs → styleIdx→borderId 매핑
// sheetN.xml → 각 셀의 styleIdx 읽기 → 최종 셀별 top border style 반환
async function parseBorderInfoFromZip(binaryString, sheetIndex = 0) {
  if (typeof JSZip === 'undefined') return null;
  const zip = await JSZip.loadAsync(binaryString, { type: 'binary' });

  // --- styles.xml ---
  const stylesFile = zip.file('xl/styles.xml');
  if (!stylesFile) return null;
  const stylesXml  = await stylesFile.async('text');
  const stylesDoc  = new DOMParser().parseFromString(stylesXml, 'application/xml');

  // border 배열: [ { top: 'thin'|'hair'|null, bottom: ... }, ... ]
  const borders = [];
  stylesDoc.querySelectorAll('borders > border').forEach(border => {
    const getStyle = tag => border.querySelector(tag)?.getAttribute('style') || null;
    borders.push({ top: getStyle('top'), bottom: getStyle('bottom') });
  });

  // cellXfs: styleIdx → borderId
  const xfBorderIds = [];
  stylesDoc.querySelectorAll('cellXfs > xf').forEach(xf => {
    xfBorderIds.push(parseInt(xf.getAttribute('borderId') || '0', 10));
  });

  // --- sheetN.xml (대상 시트) ---
  // SheetNames 순서대로 xl/worksheets/sheet1.xml, sheet2.xml… 을 시도
  const sheetFile = zip.file(`xl/worksheets/sheet${sheetIndex + 1}.xml`);
  if (!sheetFile) return null;
  const sheetXml = await sheetFile.async('text');
  const sheetDoc = new DOMParser().parseFromString(sheetXml, 'application/xml');

  // 셀 참조 → top border style 매핑
  const cellBorderMap = {};
  sheetDoc.querySelectorAll('row > c').forEach(c => {
    const ref = c.getAttribute('r');
    if (!ref) return;
    const s       = parseInt(c.getAttribute('s') || '0', 10);
    const borderId = xfBorderIds[s] ?? 0;
    cellBorderMap[ref] = (borders[borderId] || {}).top || null;
  });

  return cellBorderMap; // { 'A5': 'thin', 'A8': 'hair', ... }
}

// ── 병합셀 확장 ────────────────────────────────────────────────
// 병합셀은 첫 번째 셀에만 값이 들어오므로, 나머지 셀에도 같은 값을 채운다
function expandMergedCells(ws) {
  const merges = ws['!merges'] || [];
  merges.forEach(({ s, e }) => {
    const origin = XLSX.utils.encode_cell({ r: s.r, c: s.c });
    const cell   = ws[origin];
    if (!cell) return;
    for (let r = s.r; r <= e.r; r++) {
      for (let c = s.c; c <= e.c; c++) {
        if (r === s.r && c === s.c) continue;
        ws[XLSX.utils.encode_cell({ r, c })] = { v: cell.v, t: cell.t || 's', w: cell.w };
      }
    }
  });
}

// ── 시간표 파일 불러오기 ───────────────────────────────────────
function loadFile(file) {
  if (typeof XLSX === 'undefined') {
    alert('엑셀 라이브러리가 로드되지 않았습니다.\n인터넷 연결을 확인하고 새로고침하세요.');
    return;
  }
  if (!file.name.match(/\.(xlsx|xls)$/i)) { alert('.xlsx 또는 .xls 파일만 지원합니다.'); return; }
  document.getElementById('filename').textContent = '읽는 중…';
  document.getElementById('previewCard').style.display = 'none';
  pending = null;

  const reader = new FileReader();
  reader.onerror = () => alert('파일을 읽을 수 없습니다.');
  reader.onload  = async (e) => {
    try {
      const binaryStr = e.target.result;

      const wb = XLSX.read(binaryStr, { type: 'binary', cellStyles: true });
      const sheetIndex = findTeacherScheduleSheetIndex(wb.SheetNames);
      if (sheetIndex === -1) {
        alert('"전체 교사 시간표" 시트를 찾을 수 없습니다.\n\n파일 내 시트: ' + wb.SheetNames.join(', ') + '\n\n시트 이름에 "교사"와 "시간표"가 모두 포함되어야 합니다.');
        document.getElementById('filename').textContent = '';
        return;
      }
      const ws = wb.Sheets[wb.SheetNames[sheetIndex]];

      // JSZip 으로 xlsx XML 에서 border 직접 파싱 (SheetJS 보다 확실)
      pendingBorderMap = null;
      try {
        pendingBorderMap = await parseBorderInfoFromZip(binaryStr, sheetIndex);
      } catch (zipErr) {
        console.warn('[시간표] JSZip border 파싱 실패:', zipErr);
      }

      expandMergedCells(ws);   // 병합셀 먼저 펼치기
      const raw      = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' });
      const teachers = parseSchoolFormat(raw) || parseSimpleFormat(raw);
      if (!teachers || !teachers.length) {
        alert('교사 데이터를 읽을 수 없습니다.\n\n지원 형식\n① 학교 표준 양식: 번호·교사·월~금 헤더, 교사당 3행\n② 단순 양식: 첫 행에 교사명·월1…금7');
        document.getElementById('filename').textContent = '';
        return;
      }
      pending = teachers; pendingName = file.name;
      pendingWs = ws; pendingRaw = raw;
      document.getElementById('filename').textContent = `✓ ${file.name}`;
      renderPreview(teachers);
    } catch (err) {
      alert('파일 파싱 오류: ' + err.message);
      document.getElementById('filename').textContent = '';
    }
  };
  reader.readAsBinaryString(file);
}

function renderPreview(teachers) {
  const card = document.getElementById('previewCard');
  card.style.display = 'block';
  const total = teachers.reduce((s, t) => s + ALL_SLOTS.filter(sl => !slotIsEmpty(t.slots[sl])).length, 0);

  // 수업 없는 교사(0시간) = 파싱 실패 의심
  const zeroTeachers = teachers.filter(t => ALL_SLOTS.every(s => slotIsEmpty(t.slots[s])));

  let summary = `총 ${teachers.length}명 인식 · 수업 시수 합계 ${total}교시`;
  if (zeroTeachers.length) {
    summary += ` · ⚠ 인식 0시간: ${zeroTeachers.map(t => t.name).join(', ')}`;
  }
  document.getElementById('previewSummary').textContent = summary;

  document.getElementById('teacherChips').innerHTML = teachers.map(t => {
    const cnt = ALL_SLOTS.filter(s => !slotIsEmpty(t.slots[s])).length;
    const warn = cnt === 0 ? ' style="background:#7f1d1d;border-color:#b91c1c"' : '';
    return `<span class="teacher-chip"${warn}><span>${esc(t.name)}</span><span class="chip-cnt">${cnt}시간</span></span>`;
  }).join('');
  card.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// 저장된 시간표에서 잘못 파싱된 교사(숫자/날짜 이름)를 자동 제거
function cleanupInvalidTeachers() {
  const data = storageLoad();
  if (!data || !data.teachers) return;
  const before = data.teachers.length;
  data.teachers = data.teachers.filter(t => isValidTeacherName(t.name));
  if (data.teachers.length !== before) {
    data.teacherCount = data.teachers.length;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
  }
}

// 업로드된 교사 데이터에서 동교과 그룹만 자동 감지 (공통과목은 관리자가 직접 입력)
function autoDetectOnUpload(teachers) {
  const subjMap = {};
  teachers.forEach(t => {
    ALL_SLOTS.forEach(slot => {
      const v = t.slots[slot];
      if (slotIsEmpty(v)) return;
      const subj = getSlotSubject(v);
      if (!subj) return;
      if (!subjMap[subj]) subjMap[subj] = new Set();
      subjMap[subj].add(t.name);
    });
  });
  const groups = Object.entries(subjMap)
    .filter(([, names]) => names.size >= 2)
    .map(([subj, names]) => ({ name: subj, members: [...names].sort() }))
    .sort((a, b) => a.name.localeCompare(b.name, 'ko'));
  return groups;
}

// ── 테두리 패턴 기반 동교과 그룹 감지 ────────────────────────
// 번호 열 상단 테두리 스타일로 그룹 경계를 판단한다.
//   top = 'hair'  → 같은 교과 그룹 내 연속 교사
//   top = 'thin' 또는 없음 → 새 교과 그룹 시작
// borderMap: JSZip 으로 미리 파싱한 { 'A5': 'thin', 'A8': 'hair', ... }
// borderMap 이 없으면 SheetJS cell.s 로 폴백, 둘 다 실패하면 과목명 기반으로 폴백
function detectBorderGroups(ws, teachers, raw, borderMap) {
  if (!ws || !teachers || !teachers.length || !raw) return autoDetectOnUpload(teachers);

  // 헤더 행 탐색 (학교 표준 양식 전제)
  let dayHRow = -1;
  for (let r = 0; r < Math.min(raw.length, 15); r++) {
    if (raw[r].some(c => String(c || '').trim() === '번호')) { dayHRow = r; break; }
  }
  if (dayHRow === -1) return autoDetectOnUpload(teachers);

  const dayRow = raw[dayHRow];
  const nCol = dayRow.findIndex(c => String(c || '').trim() === '번호');
  if (nCol < 0) return autoDetectOnUpload(teachers);
  const nameColIdx = dayRow.findIndex((c, i) => i > nCol && /^(교사|성명|이름)$/.test(String(c || '').trim()));
  const tNameCol = nameColIdx >= 0 ? nameColIdx : nCol + 1;

  // 교시 행 탐색
  let pRowIdx = -1;
  for (let off = 1; off <= 3; off++) {
    const row = raw[dayHRow + off] || [];
    const cnt = row.filter(c => { const n = parseInt(String(c || '').trim()); return n >= 1 && n <= 9; }).length;
    if (cnt >= 5) { pRowIdx = dayHRow + off; break; }
  }
  if (pRowIdx === -1) return autoDetectOnUpload(teachers);

  // 교사 시작 행 목록 (parseSchoolFormat 과 동일 로직)
  const dataStart = pRowIdx + 1;
  const teacherRows = [];
  let lastNum = '';
  for (let r = dataStart; r < raw.length; r++) {
    const numStr = String(raw[r]?.[nCol] ?? '').trim();
    if (!/^\d+$/.test(numStr) || numStr === lastNum) continue;
    if (parseInt(numStr, 10) > 999) continue;
    const name = String(raw[r]?.[tNameCol] ?? '').trim();
    if (!isValidTeacherName(name)) { lastNum = numStr; continue; }
    teacherRows.push({ r, name });
    lastNum = numStr;
  }
  if (teacherRows.length < 2) return autoDetectOnUpload(teachers);

  // 번호 열의 상단 테두리 스타일 읽기
  // borderMap(JSZip) 우선 → SheetJS cell.s 폴백
  const getTopStyle = (row) => {
    const ref = XLSX.utils.encode_cell({ r: row, c: nCol });
    if (borderMap && ref in borderMap) return borderMap[ref];
    return ws[ref]?.s?.border?.top?.style || null;
  };

  // hair = 같은 그룹 계속, 그 외(thin/null) = 새 그룹 시작
  const isNewGroup = (row) => getTopStyle(row) !== 'hair';

  // 첫 교사부터 그룹 분할
  const rawGroups = [];
  let cur = [teacherRows[0].name];
  let foundBoundary = false;

  for (let i = 1; i < teacherRows.length; i++) {
    if (isNewGroup(teacherRows[i].r)) {
      foundBoundary = true;
      rawGroups.push(cur);
      cur = [teacherRows[i].name];
    } else {
      cur.push(teacherRows[i].name);
    }
  }
  rawGroups.push(cur);

  // 경계가 감지됐고 2인 이상 그룹이 하나라도 있으면 성공
  const validGroups = rawGroups.filter(members => members.length >= 2);
  if (!foundBoundary || !validGroups.length) return autoDetectOnUpload(teachers);

  return validGroups.map(members => ({ name: '', members }));
}

function commitSave() {
  if (!pending || !pending.length) { alert('먼저 엑셀 파일을 업로드하세요.'); return; }
  storageSave(pending, pendingName);

  // 업로드마다 공통과목 초기화, 동교과 그룹만 자동 재감지
  subjectTypesSave({});
  deptGroupsSave(detectBorderGroups(pendingWs, pending, pendingRaw, pendingBorderMap));

  renderScheduleStatus();
  initEditor();
  teInit();
  renderCombinedStatus();
  alert(`✓ 시간표 저장 완료\n교사 ${pending.length}명 · ${pendingName}`);
}

// ── 과목 구분 · 동교과 그룹 상태 ──────────────────────────────
function renderCombinedStatus() {
  const types  = subjectTypesLoad() || {};
  const groups = deptGroupsLoad() || [];
  const el     = document.getElementById('combinedStatus');
  let common = 0;
  Object.values(types).forEach(gm => {
    if (gm && typeof gm === 'object')
      Object.values(gm).forEach(t => { if (t === '공통') common++; });
  });
  const grpCnt = groups.length;
  el.innerHTML = (common === 0 && grpCnt === 0)
    ? '<span class="status-badge status-none">설정 없음</span>'
    : `<span class="status-badge status-ok">✓ 공통과목 ${common}개 · 동교과 ${grpCnt}그룹</span>`;
}


// 시간표에 등장하는 모든 과목명 목록 수집 (자동완성용)
function collectAllSubjects() {
  const data = storageLoad();
  if (!data || !data.teachers) return [];
  const set = new Set();
  data.teachers.forEach(t => {
    ALL_SLOTS.forEach(sl => {
      const s = getSlotSubject(t.slots[sl]);
      if (s) set.add(s);
    });
  });
  return [...set].sort((a, b) => a.localeCompare(b, 'ko'));
}

// ── 인라인 편집기 ───────────────────────────────────────────────
function initEditor() {
  const editorEl = document.getElementById('combinedEditor');
  const data     = storageLoad();
  schedTeachers  = data ? data.teachers.map(t => t.name) : [];

  if (!schedTeachers.length) {
    editorEl.innerHTML = '<p class="editor-no-schedule">시간표를 먼저 업로드하면 직접 편집이 가능합니다.</p>';
    return;
  }

  // typeState: 저장된 공통과목만 로드 (학년 → 과목명 Set)
  const savedTypes = subjectTypesLoad() || {};
  typeState = {};
  ['2', '3'].forEach(g => {
    typeState[g] = {};
    const gm = savedTypes[g];
    if (gm) Object.entries(gm).forEach(([subj, t]) => {
      if (t === '공통') typeState[g][subj] = '공통';
    });
  });

  // deptGroups 초기화
  const saved = deptGroupsLoad();
  deptGroups = saved ? saved.map(g => ({ name: g.name || '', members: [...g.members] })) : [];

  renderEditorTable();
}

function renderEditorTable() {
  // 자동완성용 datalist
  const allSubjects = collectAllSubjects();
  const datalist = `<datalist id="subjDL">${allSubjects.map(s => `<option value="${esc(s)}">`).join('')}</datalist>`;

  // ① 학년별 공통과목 직접 추가
  let typeHtml = '';
  ['2', '3'].forEach(grade => {
    const commons = Object.keys(typeState[grade] || {}).sort();
    const chips = commons.map(subj =>
      `<span class="subj-chip is-common">${esc(subj)}<button class="edit-chip-remove" onclick="_removeCommon('${grade}','${esc(subj)}')" title="삭제">✕</button></span>`
    ).join('');
    const empty = commons.length === 0
      ? '<span style="color:#475569;font-size:0.78rem">추가된 과목 없음</span>' : '';
    typeHtml += `<div class="grade-type-block">
      <p class="grade-label">
        <span class="grade-label-num">${grade}학년</span>
        <span class="type-count-badge">공통 ${commons.length}개</span>
      </p>
      <div class="subject-chips" style="align-items:center">
        ${chips}${empty}
        <div style="display:flex;gap:5px;margin-top:2px">
          <input list="subjDL" id="addSubjInput${grade}" placeholder="과목명 입력" class="common-add-input"
            onkeydown="if(event.key==='Enter')_addCommon('${grade}','addSubjInput${grade}')">
          <button class="abtn abtn-outline abtn-sm" onclick="_addCommon('${grade}','addSubjInput${grade}')">+ 추가</button>
        </div>
      </div>
    </div>`;
  });

  // ② 동교과 그룹 UI
  let groupHtml = deptGroups.map(({ name, members }, gi) => {
    const chips = members.map((mname, mi) =>
      `<span class="edit-chip">${esc(mname)}<button class="edit-chip-remove" onclick="_grpRemove(${gi},${mi})" title="제거">✕</button></span>`
    ).join('');
    // 이 그룹에 없는 선생님 전체를 추가 가능 (다른 그룹에 있어도 추가 가능)
    const addOptions = schedTeachers
      .filter(n => !members.includes(n))
      .map(n => `<option value="${esc(n)}">${esc(n)}</option>`).join('');
    const addSel = addOptions
      ? `<select class="teacher-add-select" onchange="_grpAdd(${gi},this)"><option value="">+ 추가</option>${addOptions}</select>`
      : '';
    return `<div class="dept-group-row">
      <input class="dept-group-name-input" placeholder="그룹명 (예: 수학과)"
             value="${esc(name)}" oninput="_grpRename(${gi},this.value)" title="그룹명 편집">
      <div class="dept-group-chips">${chips || '<span style="color:#475569;font-size:0.78rem">비어있음</span>'}${addSel}</div>
      <button class="abtn abtn-danger abtn-sm" onclick="_grpDelete(${gi})">× 삭제</button>
    </div>`;
  }).join('');

  const addBtn = schedTeachers.length > 0
    ? `<button class="abtn abtn-outline" onclick="addDeptGroup()" style="margin-top:8px">+ 그룹 추가</button>`
    : '';

  const typeSection = `<div class="subject-type-section">
    <p class="editor-section-title">학년별 공통과목
      <span style="font-size:0.75rem;font-weight:400;color:#64748b;margin-left:6px">2·3학년만 설정 (1학년은 전체 공통)</span>
    </p>
    ${typeHtml}
  </div>`;

  document.getElementById('combinedEditor').innerHTML = `<div class="editor-wrap">
    ${datalist}
    ${typeSection}
    <p class="editor-section-title" style="margin-top:20px">동교과 선생님 그룹
      <span style="font-size:0.75rem;font-weight:400;color:#64748b;margin-left:6px">같은 그룹끼리 보강 후보로 표시됩니다</span>
    </p>
    ${groupHtml || '<p style="color:#475569;font-size:0.82rem;margin-bottom:8px">그룹이 없습니다.</p>'}
    ${addBtn}
    <div class="editor-save-bar">
      <button class="abtn abtn-success" id="editorSaveBtn" onclick="saveCombinedEdits()">💾 저장</button>
    </div>
  </div>`;
}

// ── 공통과목 추가/삭제 ─────────────────────────────────────────
function _addCommon(grade, inputId) {
  const input = document.getElementById(inputId);
  const subj  = input ? input.value.trim() : '';
  if (!subj) return;
  if (!typeState[grade]) typeState[grade] = {};
  typeState[grade][subj] = '공통';
  if (input) input.value = '';
  renderEditorTable();
}

function _removeCommon(grade, subj) {
  if (typeState[grade]) delete typeState[grade][subj];
  renderEditorTable();
}

// ── 동교과 그룹 조작 ───────────────────────────────────────────
function _grpRename(gi, val) {
  deptGroups[gi].name = val;
}

function _grpAdd(gi, sel) {
  const name = sel.value; if (!name) return;
  deptGroups[gi].members.push(name);
  renderEditorTable();
}

function _grpRemove(gi, mi) {
  deptGroups[gi].members.splice(mi, 1);
  renderEditorTable();
}

function _grpDelete(gi) {
  deptGroups.splice(gi, 1);
  renderEditorTable();
}

function addDeptGroup() {
  deptGroups.push({ name: '', members: [] });
  renderEditorTable();
}

// ── 저장 ──────────────────────────────────────────────────────
function saveCombinedEdits() {
  // 공통과목 저장 (명시적으로 추가된 것만 '공통'으로 저장)
  const typeMap = {};
  Object.entries(typeState).forEach(([grade, subjMap]) => {
    typeMap[grade] = {};
    Object.entries(subjMap).forEach(([subj, t]) => {
      if (t === '공통') typeMap[grade][subj] = '공통';
    });
  });
  subjectTypesSave(typeMap);

  // 동교과 그룹 저장 (멤버 없는 그룹 제외)
  deptGroupsSave(deptGroups.filter(g => g.members.length > 0));

  renderCombinedStatus();
  const btn = document.getElementById('editorSaveBtn');
  if (btn) {
    btn.textContent = '✓ 저장됨'; btn.style.background = '#15803d';
    setTimeout(() => { btn.textContent = '💾 저장'; btn.style.background = ''; }, 1500);
  }
}

// ── 엑셀 양식 다운로드 ─────────────────────────────────────────
function downloadCombinedTemplate() {
  if (typeof XLSX === 'undefined') { alert('XLSX 라이브러리가 필요합니다.'); return; }
  if (!schedTeachers.length) { alert('시간표를 먼저 업로드해주세요.'); return; }
  const wb         = XLSX.utils.book_new();
  const savedTypes = subjectTypesLoad() || {};

  // Sheet 1: 공통과목 (학년별)
  const rows1 = [['학년', '과목명']];
  ['2', '3'].forEach(grade => {
    const gm = savedTypes[grade];
    if (gm) Object.entries(gm).filter(([, t]) => t === '공통').forEach(([subj]) => {
      rows1.push([`${grade}학년`, subj]);
    });
  });
  if (rows1.length > 1) {
    const ws1 = XLSX.utils.aoa_to_sheet(rows1);
    ws1['!cols'] = [{ wch: 8 }, { wch: 20 }];
    XLSX.utils.book_append_sheet(wb, ws1, '공통과목');
  }

  // Sheet 2: 동교과그룹 (첫 열 = 그룹명, 이후 = 선생님 이름)
  const savedGroups = deptGroupsLoad() || [];
  const maxMem  = Math.max(...savedGroups.map(g => g.members.length), schedTeachers.length > 0 ? 2 : 1);
  const headers2 = ['그룹명', ...Array.from({ length: maxMem }, (_, i) => `선생님${i + 1}`)];
  const rows2    = [headers2];
  if (savedGroups.length) {
    savedGroups.forEach(g => {
      const row = [g.name || '', ...g.members];
      while (row.length < headers2.length) row.push('');
      rows2.push(row);
    });
  } else if (schedTeachers.length) {
    rows2.push(['', schedTeachers[0] || '', '']); // 예시 행
  }
  const ws2 = XLSX.utils.aoa_to_sheet(rows2);
  ws2['!cols'] = headers2.map(() => ({ wch: 12 }));
  XLSX.utils.book_append_sheet(wb, ws2, '동교과그룹');

  XLSX.writeFile(wb, '과목구분_동교과그룹.xlsx');
}

// ── 엑셀 파일 업로드 ───────────────────────────────────────────
function loadCombinedFile(input) {
  const file = input.files[0]; input.value = '';
  if (!file) return;
  if (typeof XLSX === 'undefined') { alert('XLSX 라이브러리가 필요합니다.'); return; }
  const reader = new FileReader();
  reader.onload = e => {
    try {
      const wb = XLSX.read(e.target.result, { type: 'binary' });
      let typeCount = 0, grpCount = 0;

      // Sheet 1: 공통과목 (학년, 과목명)
      const sn1 = wb.SheetNames.find(n => n.includes('공통') || n.includes('과목'));
      if (sn1) {
        const rows = XLSX.utils.sheet_to_json(wb.Sheets[sn1], { header: 1, defval: '' });
        const typeMap = {};
        const start = rows.length > 0 && String(rows[0][0]).trim() === '학년' ? 1 : 0;
        for (let i = start; i < rows.length; i++) {
          const gradeRaw = String(rows[i][0] || '').trim();
          const subj     = String(rows[i][1] || '').trim();
          if (!subj) continue;
          const m = gradeRaw.match(/(\d)/);
          if (!m) continue;
          const grade = m[1];
          if (!typeMap[grade]) typeMap[grade] = {};
          typeMap[grade][subj] = '공통'; typeCount++;
        }
        if (typeCount) subjectTypesSave(typeMap);
      }

      // Sheet 2: 동교과그룹 (첫 열 = 그룹명(선택), 이후 = 선생님 이름)
      const sn2 = wb.SheetNames.find(n => n.includes('동교과') || n.includes('그룹'));
      if (sn2) {
        const rows2  = XLSX.utils.sheet_to_json(wb.Sheets[sn2], { header: 1, defval: '' });
        // 헤더 행 건너뛰기
        const start2 = rows2.length > 0
          && (String(rows2[0][0]).startsWith('선생님') || String(rows2[0][0]) === '그룹명') ? 1 : 0;
        const groups = [];
        for (let i = start2; i < rows2.length; i++) {
          const cells = rows2[i].map(c => String(c || '').trim());
          // 첫 번째 셀이 그룹명인지 선생님인지 판단:
          // 그룹명 열이 있으면 첫 셀이 그룹명, 나머지가 선생님
          // 그룹명 열이 없으면 모든 셀이 선생님
          const hasNameCol = rows2[0] && String(rows2[0][0]).trim() === '그룹명';
          let grpName = '', members = [];
          if (hasNameCol) {
            grpName = cells[0] || '';
            members = cells.slice(1).filter(Boolean);
          } else {
            members = cells.filter(Boolean);
          }
          if (members.length) { groups.push({ name: grpName, members }); grpCount++; }
        }
        if (groups.length) deptGroupsSave(groups);
      }

      renderCombinedStatus();
      initEditor();
      alert(`✓ 저장 완료\n과목 구분 ${typeCount}개 · 동교과 ${grpCount}그룹`);
    } catch (err) { alert('파일 파싱 오류: ' + err.message); }
  };
  reader.readAsBinaryString(file);
}

function clearCombinedData() {
  if (!confirm('과목 구분 및 동교과 그룹 설정을 모두 삭제하시겠습니까?')) return;
  localStorage.removeItem(STORAGE_KEY_SUBJECT_TYPES);
  localStorage.removeItem(STORAGE_KEY_DEPT_GROUPS);
  renderCombinedStatus();
  initEditor();
}

// ── 순회교사 관리 ──────────────────────────────────────────────
function renderVisitingStatus() {
  const map     = visitingLoad() || {};
  const el      = document.getElementById('visitingList');
  const entries = Object.entries(map);
  if (!entries.length) {
    el.innerHTML = '<p class="status-none-text">등록된 순회교사 없음</p>';
    return;
  }
  el.innerHTML = entries.map(([name, days]) => `
    <div class="visiting-row">
      <span class="visiting-name">${esc(name)}</span>
      <span class="visiting-days">${days.map(d => `<span class="day-badge">${esc(d)}요일</span>`).join('')}</span>
      <button class="abtn abtn-danger abtn-sm" onclick="removeVisitingTeacher('${esc(name)}')">삭제</button>
    </div>
  `).join('');
}

function populateTeacherSelect() {
  const sel = document.getElementById('visitingTeacherSelect');
  if (!sel) return;
  const data     = storageLoad();
  const list     = (data && data.teachers) ? data.teachers : [];
  const existing = Object.keys(visitingLoad() || {});
  sel.innerHTML = '<option value="">— 교사 선택 —</option>' +
    list.filter(t => !existing.includes(t.name))
        .map(t => `<option value="${esc(t.name)}">${esc(t.name)}</option>`).join('');
}

function addVisitingTeacher() {
  const name = document.getElementById('visitingTeacherSelect').value.trim();
  if (!name) { alert('교사를 선택하세요.'); return; }
  const days = Array.from(document.querySelectorAll('.day-cb:checked')).map(cb => cb.value);
  if (!days.length) { alert('최소 1개 요일을 선택하세요.'); return; }
  const map = visitingLoad() || {};
  map[name] = days;
  visitingSave(map);
  document.querySelectorAll('.day-cb').forEach(cb => { cb.checked = false; });
  renderVisitingStatus();
  populateTeacherSelect();
}

function removeVisitingTeacher(name) {
  if (!confirm(`'${name}' 순회교사 설정을 삭제하시겠습니까?`)) return;
  const map = visitingLoad() || {};
  delete map[name];
  visitingSave(map);
  renderVisitingStatus();
  populateTeacherSelect();
}

// ── 학년별 공강시간 편집기 ─────────────────────────────────────
function renderMoveSlotsEditor() {
  const saved  = getMoveSlots();
  const grades = ['1', '2', '3'];

  let html = '<div class="move-grade-grid">';
  grades.forEach(grade => {
    const allowed = saved[grade] || [];
    let tbody = '';
    PERIODS.forEach(p => {
      tbody += `<tr><td class="move-period-td">${p}교시</td>`;
      DAYS.forEach(d => {
        const slot    = `${d}${p}`;
        const checked = allowed.includes(slot) ? ' checked' : '';
        tbody += `<td><input type="checkbox" class="move-cb" data-grade="${grade}" data-slot="${slot}"${checked}></td>`;
      });
      tbody += '</tr>';
    });
    html += `<div class="move-grade-block">
      <p class="move-grade-title"><span class="grade-label-num">${grade}학년</span></p>
      <table class="move-slot-table">
        <thead><tr><th></th>${DAYS.map(d => `<th>${d}</th>`).join('')}</tr></thead>
        <tbody>${tbody}</tbody>
      </table>
    </div>`;
  });
  html += '</div>';
  document.getElementById('moveSlotsEditor').innerHTML = html;
}

function saveMoveSlots() {
  const map = {};
  document.querySelectorAll('.move-cb').forEach(cb => {
    const g = cb.dataset.grade;
    if (!map[g]) map[g] = [];
    if (cb.checked) map[g].push(cb.dataset.slot);
  });
  moveSlotsSave(map);
  const btn = document.getElementById('moveSlotsBtn');
  if (btn) {
    btn.textContent = '✓ 저장됨'; btn.style.background = '#15803d';
    setTimeout(() => { btn.textContent = '💾 저장'; btn.style.background = ''; }, 1500);
  }
}

function resetMoveSlots() {
  if (!confirm('기본값으로 초기화하시겠습니까?')) return;
  localStorage.removeItem(STORAGE_KEY_MOVE_SLOTS);
  renderMoveSlotsEditor();
}

// ── 시간표 편집기 ──────────────────────────────────────────────
function teInit() {
  const sel = document.getElementById('teTeacherSel');
  const noData = document.getElementById('teNoData');
  if (!sel) return;
  const data = storageLoad();
  if (!data || !data.teachers || !data.teachers.length) {
    sel.innerHTML = '<option value="">— 교사 선택 —</option>';
    sel.style.display = 'none';
    if (noData) noData.style.display = '';
    document.getElementById('teGrid').innerHTML = '';
    document.getElementById('teSaveBar').style.display = 'none';
    _teIdx = -1;
    return;
  }
  sel.style.display = '';
  if (noData) noData.style.display = 'none';
  const prevName = _teIdx >= 0 ? (storageLoad()?.teachers[_teIdx]?.name || '') : '';
  sel.innerHTML = '<option value="">— 교사 선택 —</option>' +
    data.teachers.map((t, i) => `<option value="${i}"${t.name === prevName ? ' selected' : ''}>${esc(t.name)}</option>`).join('');
  if (prevName) {
    const newIdx = data.teachers.findIndex(t => t.name === prevName);
    if (newIdx >= 0) teLoad(String(newIdx));
  }
}

function teLoad(val) {
  const data = storageLoad();
  _teIdx = parseInt(val, 10);
  const grid = document.getElementById('teGrid');
  const bar  = document.getElementById('teSaveBar');
  if (!data || isNaN(_teIdx) || _teIdx < 0 || !val) {
    grid.innerHTML = ''; bar.style.display = 'none'; _teIdx = -1;
    return;
  }
  const t = data.teachers[_teIdx];
  _teSlots = {};
  ALL_SLOTS.forEach(slot => {
    const v = t.slots[slot];
    if (typeof v === 'object' && v) {
      _teSlots[slot] = { subject: v.subject || '', code: v.code || '', classNum: v.classNum || '' };
    } else {
      _teSlots[slot] = { subject: String(v || '').trim(), code: '', classNum: '' };
    }
  });
  teRender();
  bar.style.display = 'flex';
}

function teRender() {
  let html = '<div class="te-grid">';
  html += '<div class="te-corner"></div>';
  DAYS.forEach(d => { html += `<div class="te-day-hd">${d}</div>`; });
  PERIODS.forEach(p => {
    html += `<div class="te-period-hd">${p}</div>`;
    DAYS.forEach(d => {
      const slot = `${d}${p}`;
      const v    = _teSlots[slot];
      const subj = v.subject || '';
      const cls  = v.classNum || v.code || '';
      const empty = !subj && !cls;
      html += `<div class="te-cell${empty ? ' te-empty' : ''}">
        <input class="te-subj" placeholder="과목" value="${esc(subj)}"
               oninput="teUpdate('${slot}','s',this.value)">
        <input class="te-cls" placeholder="반" value="${esc(cls)}"
               oninput="teUpdate('${slot}','c',this.value)">
      </div>`;
    });
  });
  html += '</div>';
  document.getElementById('teGrid').innerHTML = html;
  const msg = document.getElementById('teSavedMsg');
  if (msg) msg.style.display = 'none';
}

function teUpdate(slot, field, val) {
  const v = _teSlots[slot];
  if (field === 's') {
    v.subject = val;
  } else {
    v.classNum = val;
    v.code     = val;
  }
  // 셀 empty 스타일 토글
  const isEmpty = !v.subject && !v.classNum;
  const cell = document.querySelector(`input[oninput*="'${slot}'"]`)?.closest('.te-cell');
  if (cell) cell.classList.toggle('te-empty', isEmpty);
}

function teSave() {
  if (_teIdx < 0) return;
  const data = storageLoad();
  if (!data) return;
  const normalized = {};
  ALL_SLOTS.forEach(slot => {
    const v = _teSlots[slot];
    if (!v.subject && !v.classNum && !v.code) {
      normalized[slot] = '';
    } else {
      normalized[slot] = { subject: v.subject, code: v.code, classNum: v.classNum };
    }
  });
  data.teachers[_teIdx].slots = normalized;
  localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
  const msg = document.getElementById('teSavedMsg');
  if (msg) { msg.style.display = ''; setTimeout(() => { msg.style.display = 'none'; }, 2000); }
}
