'use strict';

const STORAGE_KEY = 'bom_timetable_v1';
const DAYS        = ['월', '화', '수', '목', '금'];
const PERIODS     = [1, 2, 3, 4, 5, 6, 7];
const ALL_SLOTS   = DAYS.flatMap(d => PERIODS.map(p => `${d}${p}`));

// ── 슬롯 헬퍼 ─────────────────────────────────────────────────
function slotIsEmpty(v) {
  if (!v) return true;
  if (typeof v === 'object') return !v.subject && !v.code && !v.classNum;
  return String(v).trim() === '';
}

function slotDisplay(v) {
  if (slotIsEmpty(v)) return '';
  if (typeof v === 'object') {
    const sub = v.subject || '';
    const cls = v.classNum || v.code || '';
    if (sub && cls) return `${sub}\n${cls}`;
    return sub || cls;
  }
  return String(v);
}

function slotRaw(v) {
  return slotDisplay(v).replace(/\n/g, ' / ') || '';
}

function getSlotSubject(v) {
  if (slotIsEmpty(v)) return '';
  if (typeof v === 'object') return String(v.subject || '').trim();
  return String(v).trim().split('\n')[0].trim();
}

function getClassGrade(v) {
  const cls = extractClass(v);
  if (!cls) return null;
  const m = cls.match(/^(\d+)/);
  return m ? m[1] : null;
}

function extractClass(v) {
  if (slotIsEmpty(v)) return null;
  const str = typeof v === 'object' ? (v.classNum || v.code || '') : String(v);
  // X-Y 패턴 우선 추출
  const m = str.match(/(\d+[-]\d+)/);
  if (m) return m[1];
  const trimmed = str.trim();
  if (!trimmed) return null;
  // 숫자가 없으면 과목명이 반코드 칸에 잘못 복사된 것 → 반코드로 인정하지 않음
  if (!/\d/.test(trimmed)) return null;
  return trimmed;
}

// 유효한 교사명 판단: 2자 이상이고 순수 숫자(날짜·코드 등)가 아닌 것
function isValidTeacherName(name) {
  if (!name || name.length < 2) return false;
  if (/^\d+$/.test(name)) return false;           // "20260224" 같은 날짜·숫자 제외
  if (/^\d{4}[-./]\d{2}[-./]\d{2}$/.test(name)) return false; // "2026-02-24" 등
  return true;
}

// ── 파싱: 학교 표준 양식 ──────────────────────────────────────
// 헤더: 번호·교사·요일(병합)·… / 1·2·3·4·5·6·7·1·…
// 교사 블록은 "번호 열에 새 숫자가 나올 때까지"로 동적 감지 (2~4행 혼용 가능)
function parseSchoolFormat(data) {
  // 1. '번호' 헤더 행 찾기 (최대 15행 탐색)
  let dayHRow = -1;
  for (let r = 0; r < Math.min(data.length, 15); r++) {
    if (data[r].some(c => String(c || '').trim() === '번호')) { dayHRow = r; break; }
  }
  if (dayHRow === -1) return null;

  const dayRow = data[dayHRow];
  const nCol = (() => {
    const i = dayRow.findIndex(c => String(c || '').trim() === '번호');
    return i >= 0 ? i : 0;
  })();
  const nameCol = (() => {
    const i = dayRow.findIndex((c, i) =>
      i > nCol && /^(교사|성명|이름)$/.test(String(c || '').trim())
    );
    return i >= 0 ? i : nCol + 1;
  })();

  // 2. 교시 행 탐색 (dayHRow+1 ~ +3 중 숫자 1~9가 5개 이상인 행)
  let periodRow = null, pRowIdx = -1;
  for (let off = 1; off <= 3 && dayHRow + off < data.length; off++) {
    const row = data[dayHRow + off];
    const cnt = row.filter(c => { const n = parseInt(String(c || '').trim()); return n >= 1 && n <= 9; }).length;
    if (cnt >= 5) { periodRow = row; pRowIdx = dayHRow + off; break; }
  }
  if (!periodRow) return null;

  // 3. 열 → 슬롯 매핑
  const colMap = {};
  let curDay = '';
  const maxC = Math.max(dayRow.length, periodRow.length);
  for (let c = 0; c < maxC; c++) {
    const dc = String(dayRow[c] || '').trim();
    if (dc) { const fd = DAYS.find(d => dc.includes(d)); if (fd) curDay = fd; }
    const p = parseInt(String(periodRow[c] || '').trim());
    if (curDay && p >= 1 && p <= 9) {
      const slot = `${curDay}${p}`;
      if (ALL_SLOTS.includes(slot) && colMap[slot] === undefined) colMap[slot] = c;
    }
  }
  if (Object.keys(colMap).length < 10) return null;

  // 4. 교사 시작 행 동적 감지
  //    번호 열에 "이전과 다른 숫자"가 나오는 행 = 새 교사 블록 시작
  //    (병합셀 확장 후에도 동일 번호 중복 행은 자동 스킵)
  const dataStart = pRowIdx + 1;
  const teacherStarts = []; // { r, name }
  let lastNum = '';
  for (let r = dataStart; r < data.length; r++) {
    const numStr = String(data[r]?.[nCol] ?? '').trim();
    if (!/^\d+$/.test(numStr) || numStr === lastNum) continue;
    if (parseInt(numStr, 10) > 999) continue; // 날짜(20260224 등) 필터
    const name = String(data[r]?.[nameCol] ?? '').trim();
    if (!isValidTeacherName(name)) { lastNum = numStr; continue; }
    teacherStarts.push({ r, name });
    lastNum = numStr;
  }
  if (!teacherStarts.length) return null;

  // 5. 교사별 슬롯 파싱 (다음 교사 시작 행까지가 이 교사의 블록)
  const result = [];
  for (let i = 0; i < teacherStarts.length; i++) {
    const { r, name } = teacherStarts[i];
    const nextR = i + 1 < teacherStarts.length ? teacherStarts[i + 1].r : r + 4;
    const rpt   = Math.max(1, Math.min(nextR - r, 4));
    const rows  = Array.from({ length: rpt }, (_, j) => data[r + j] || []);

    const slots = {};
    ALL_SLOTS.forEach(s => { slots[s] = ''; });
    ALL_SLOTS.forEach(slot => {
      const c = colMap[slot];
      if (c === undefined) return;
      const vals = rows.map(row => String(row[c] ?? '').trim());
      const subject = vals[0] || '';
      if (!vals.some(Boolean)) return;

      let code = '', classNum = '';
      if (rpt >= 3) {
        // 병합셀 확장으로 과목명이 반코드·반번호 칸에 그대로 복사된 경우 제거
        code     = (vals[1] && vals[1] !== subject) ? vals[1] : '';
        classNum = (vals[2] && vals[2] !== subject) ? vals[2] : '';
      } else if (rpt === 2) {
        const v1 = (vals[1] && vals[1] !== subject) ? vals[1] : '';
        if (/^\d+-\d+$/.test(v1)) classNum = v1; else code = v1;
      }

      // 반코드·반번호 순서 정규화
      if (/^\d+-\d+$/.test(code) && !classNum) { classNum = code; code = ''; }
      if (/[A-Za-z]/.test(classNum) && /^\d+-\d+$/.test(code)) { [code, classNum] = [classNum, code]; }

      if (subject || code || classNum) slots[slot] = { subject, code, classNum };
    });
    result.push({ name, slots });
  }
  return result.length > 0 ? result : null;
}

// ── 파싱: 단순 양식 ───────────────────────────────────────────
// 첫 행: 교사명, 월1, 월2, … 금7
function parseSimpleFormat(data) {
  if (data.length < 2) return null;
  const headers = data[0].map(h => String(h || '').trim());
  const result  = [];
  for (let r = 1; r < data.length; r++) {
    const row  = data[r];
    const name = String(row[0] ?? '').trim();
    if (!isValidTeacherName(name)) continue;
    const slots = {};
    ALL_SLOTS.forEach(s => { slots[s] = ''; });
    headers.forEach((h, i) => {
      if (i === 0 || !ALL_SLOTS.includes(h)) return;
      slots[h] = String(row[i] ?? '').trim();
    });
    result.push({ name, slots });
  }
  return result.length > 0 ? result : null;
}

// ── 로컬스토리지 ──────────────────────────────────────────────
function storageSave(teachers, filename) {
  const now = new Date();
  const pad = n => String(n).padStart(2, '0');
  localStorage.setItem(STORAGE_KEY, JSON.stringify({
    teachers,
    filename,
    teacherCount: teachers.length,
    savedAt: `${now.getFullYear()}-${pad(now.getMonth()+1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`,
  }));
}

function storageLoad() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch { return null; }
}

function storageClear() {
  localStorage.removeItem(STORAGE_KEY);
}

// ── 선택과목 판단 ──────────────────────────────────────────────
// 판단 순서:
//   1. "1-"로 시작하는 분반(1학년 정규반) → 항상 공통 (교체 가능)
//   2. 관리자 명시 설정 → 그 값 사용
//   3. 문자코드(2E4 등 숫자+문자 조합) → 선택
//   4. 미설정 2/3학년 정규반 → 선택
function isElectiveClass(v) {
  const cls   = extractClass(v);
  const grade = (cls && /^\d+-\d+$/.test(cls)) ? cls.split('-')[0] : null;

  // 1. 1학년 정규반 → 항상 공통
  if (grade === '1') return false;

  // 2. 관리자 명시 설정
  const subj = getSlotSubject(v);
  if (subj && grade) {
    const types = subjectTypesLoad();
    const gradeMap = types && types[grade];
    if (gradeMap && gradeMap[subj] !== undefined)
      return gradeMap[subj] === '선택';
  }

  // 3. 문자코드 (숫자+문자 조합, 선택과목 전용 코드)
  if (cls && !/^\d+-\d+$/.test(cls)) return true;

  // 4. 2/3학년 미설정 → 선택
  if (grade && parseInt(grade, 10) >= 2) return true;
  return false;
}

// ── 교과군 분류 ───────────────────────────────────────────────
const SUBJECT_GROUPS = [
  { group: '국어', kw: ['국어','국a','국b','언매','화작','문학','문a','심국','토론','논술'] },
  { group: '수학', kw: ['수학','대수','경수','인수','수과탐','기하','미적'] },
  { group: '영어', kw: ['영어','영문','영독작','영a','영b','심영'] },
  { group: '사회', kw: ['국사','통사','사회','사문탐','사문','윤리','현윤','고윤','윤사','세지','지리','여지'] },
  { group: '과학', kw: ['물리','과융','과과연','과역문','화학','생명','실험','생과','지2','생2','지학'] },
  { group: '예체능', kw: ['음악','미감','미술','스생','스과','체육'] },
  { group: '생활교양', kw: ['프로','정보','인발','생탐','일어','중어','보건','진로'] },
];

// 과목명 → 교과군 이름 반환 (커스텀 우선, 없으면 기본)
function getSubjectGroup(subject) {
  if (!subject) return null;
  const customMap = subjectMapLoad();
  if (customMap) {
    if (customMap[subject]) return customMap[subject];
    const s = subject.toLowerCase().replace(/\s+/g, '');
    for (const [key, val] of Object.entries(customMap)) {
      const k = key.toLowerCase().replace(/\s+/g, '');
      if (s === k || s.startsWith(k)) return val;
    }
  }
  const s = subject.toLowerCase().replace(/\s+/g, '');
  for (const { group, kw } of SUBJECT_GROUPS) {
    if (kw.some(k => s === k || s.startsWith(k))) return group;
  }
  return null;
}

// ── 교과군/동교과 커스텀 저장소 ───────────────────────────────
const STORAGE_KEY_SUBJECT_MAP  = 'bom_subject_map_v1';
const STORAGE_KEY_SAME_SUBJECT = 'bom_same_subject_v1';

function subjectMapLoad() {
  try { return JSON.parse(localStorage.getItem(STORAGE_KEY_SUBJECT_MAP)  || 'null'); } catch { return null; }
}
function subjectMapSave(map)     { localStorage.setItem(STORAGE_KEY_SUBJECT_MAP,  JSON.stringify(map)); }
function sameSubjectLoad() {
  try { return JSON.parse(localStorage.getItem(STORAGE_KEY_SAME_SUBJECT) || 'null'); } catch { return null; }
}
function sameSubjectSave(groups) { localStorage.setItem(STORAGE_KEY_SAME_SUBJECT, JSON.stringify(groups)); }

// ── 과목 구분 (공통/선택) ─────────────────────────────────────
// 형식: { '국어': '공통', '문학': '선택', ... }
const STORAGE_KEY_SUBJECT_TYPES = 'bom_subject_types_v1';
function subjectTypesLoad() {
  try { return JSON.parse(localStorage.getItem(STORAGE_KEY_SUBJECT_TYPES) || 'null'); } catch { return null; }
}
function subjectTypesSave(map) { localStorage.setItem(STORAGE_KEY_SUBJECT_TYPES, JSON.stringify(map)); }

// ── 동교과 선생님 그룹 ────────────────────────────────────────
// 형식: [ ['김선생', '이선생', '박선생'], ['최선생', '한선생'] ]
// 형식: [ { name: '수학과', members: ['김선생', '이선생'] }, ... ]
const STORAGE_KEY_DEPT_GROUPS = 'bom_dept_groups_v1';
function deptGroupsLoad() {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY_DEPT_GROUPS) || 'null');
    if (!raw) return null;
    // 구형식(배열 of 배열) 자동 마이그레이션
    return raw.map(g => Array.isArray(g) ? { name: '', members: g } : g);
  } catch { return null; }
}
function deptGroupsSave(groups) { localStorage.setItem(STORAGE_KEY_DEPT_GROUPS, JSON.stringify(groups)); }

// ── 학년별 공강(변동 허용) 교시 ───────────────────────────────
// 형식: { '1': ['화3','수7','목5'], '2': [...], '3': [...] }
const STORAGE_KEY_MOVE_SLOTS = 'bom_move_slots_v1';
const MOVE_SLOTS_DEFAULT = {
  '1': ['화3', '수7', '목5'],
  '2': ['화3', '수7', '목5'],
  '3': ['화3', '수7'],
};
function moveSlotsLoad() {
  try { return JSON.parse(localStorage.getItem(STORAGE_KEY_MOVE_SLOTS) || 'null'); } catch { return null; }
}
function moveSlotsSave(map) { localStorage.setItem(STORAGE_KEY_MOVE_SLOTS, JSON.stringify(map)); }
function getMoveSlots() { return moveSlotsLoad() || MOVE_SLOTS_DEFAULT; }

// ── 순회교사 저장소 ───────────────────────────────────────────
// 형식: { '교사명': ['화', '목'] }
const STORAGE_KEY_VISITING = 'bom_visiting_v1';
function visitingLoad() {
  try { return JSON.parse(localStorage.getItem(STORAGE_KEY_VISITING) || 'null'); } catch { return null; }
}
function visitingSave(map) { localStorage.setItem(STORAGE_KEY_VISITING, JSON.stringify(map)); }

// 두 과목이 동교과인지 확인 (완전 동일 or 커스텀 그룹)
function isSameSubject(subj1, subj2) {
  if (!subj1 || !subj2) return false;
  if (subj1 === subj2) return true;
  const groups = sameSubjectLoad();
  if (!groups) return false;
  for (const grp of groups) {
    if (grp.includes(subj1) && grp.includes(subj2)) return true;
  }
  return false;
}

// ── 유틸 ──────────────────────────────────────────────────────
function esc(s) {
  if (!s) return '';
  return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}
