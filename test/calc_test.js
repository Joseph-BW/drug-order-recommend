// 계산 시험 — `node test/calc_test.js` (Node 18 이상 · 설치할 것 없음)
// HTML 안의 <script id="calc">를 그대로 꺼내 돌린다(화면이 쓰는 코드와 같은 코드).
// 자료는 모두 지어낸 약·제약사다(실제 트루닥 파일을 넣지 않는다).
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const test = require('node:test');
const assert = require('node:assert/strict');

const html = fs.readFileSync(path.join(__dirname, '..', 'drug_order_recommend.html'), 'utf8');
const src = /<script id="calc">([\s\S]*?)<\/script>/.exec(html)[1];
const box = { globalThis: {} };
vm.runInNewContext(src, box);
const C = box.globalThis.OrderCalc;

const HIST_HEAD = ['청구코드', '의약품 구분', '약품 명칭', '제약사', '입/출고', '입/출고일', '유효기간', '입고량', '출고량', '비고'];
const LIST_HEAD = ['청구코드', '의약품 구분', '약품 명칭', '사용 여부', '제약사', '현재 재고량'];
const NIMS_HEAD = ['제품명', '제조번호', '유효기간', '낱개단위재고'];

function day(base, k) { return C.fmt(C.toDate(base) + k * 86400000); }

// 매일 n개씩 from부터 to까지(포함) 자동출고
function daily(rows, code, kind, name, from, to, n, maker) {
  for (let d = C.toDate(from); d <= C.toDate(to); d += 86400000) {
    rows.push([code, kind, name, maker || '가람제약', '자동출고', C.fmt(d), '', '', n, '']);
  }
}

function build(hist, list, nims, period) {
  return {
    history: C.parseHistory([[period === undefined ? '조회기간 20261101 ~ 20261210' : period], HIST_HEAD].concat(hist)),
    list: C.parseList([LIST_HEAD].concat(list)),
    nims: nims ? C.parseNims([NIMS_HEAD].concat(nims)) : null
  };
}

const O = { asof: '2026-12-10', snap: '2026-12-10', target: 30, lead: 3, win: 30, cons: { '자동출고': 1 }, returnMonths: 6 };
const row = (r, code) => r.rows.find(x => x.code === code);
// 계산 코드가 다른 vm 안에서 돌아 배열 원형이 달라 deepEqual 전에 평범한 값으로
const plain = x => JSON.parse(JSON.stringify(x));

test('날짜 읽기: 여러 모양 · 엑셀 날짜 칸 · 해·달만', () => {
  const want = Date.UTC(2026, 11, 1);
  for (const v of ['2026-12-01', '2026.12.01', '2026/12/01', '20261201', '2026-12-01 09:30', '2026. 12. 1', '2026년 12월 1일', 20261201, 46357, '46357']) {
    assert.equal(C.toDate(v), want, String(v));
  }
  assert.equal(C.toDate('2027-05', true), Date.UTC(2027, 4, 31));
  assert.equal(C.toDate('2027-05'), null);
  assert.equal(C.toDate('2026-02-30'), null);
  assert.equal(C.toDate(''), null);
  assert.equal(C.toDate('모름'), null);
});

test('수량 읽기: 쉼표·공백', () => {
  assert.equal(C.qty('1,234'), 1234);
  assert.equal(C.qty(' 12 '), 12);
  assert.equal(C.qty(''), 0);
  assert.ok(Number.isNaN(C.qty('열 개')));
});

test('보통 약: 30일 평균 · 주문 권장(종전 계산과 같음)', () => {
  const h = []; daily(h, 'A1', '일반', '가람정10밀리그램', '2026-11-11', '2026-12-10', 10);
  const r = C.compute(build(h, [['A1', '일반', '가람정10밀리그램', 'Y', '가람제약', 100]]), O);
  const a = row(r, 'A1');
  assert.equal(a.daily, 10);
  assert.equal(a.qty, 10 * 33 - 100);
  assert.equal(a.status, '주문 필요');
});

test('새로 쓰기 시작한 약은 재고가 없던 날을 빼고 나눈다(30일로 나눠 「충분」이 되던 결함)', () => {
  const h = [['B1', '일반', '나래캡슐', '나래약품', '입고', '2026-12-01', '2028-01-31', 150, '', '']];
  daily(h, 'B1', '일반', '나래캡슐', '2026-12-01', '2026-12-10', 5, '나래약품');
  const r = C.compute(build(h, [['B1', '일반', '나래캡슐', 'Y', '나래약품', 100]]), O);
  const b = row(r, 'B1');
  assert.equal(b.days, 10);
  assert.equal(b.daily, 5);
  assert.equal(b.status, '주문 필요');
  assert.equal(b.qty, 5 * 33 - 100);
  assert.match(b.note, /재고 없던 20일 빼고 10일 기준/);
});

test('재고가 있었던 날은 안 썼어도 센다(드물게 쓰는 약을 부풀리지 않음)', () => {
  const h = [['C1', '일반', '다솜정', '가람제약', '자동출고', '2026-12-05', '', '', 6, ''],
             ['Z9', '일반', '다른약', '가람제약', '자동출고', '2026-12-10', '', '', 1, '']];  // 이력 끝 = 12/10
  const r = C.compute(build(h, [['C1', '일반', '다솜정', 'Y', '가람제약', 60]]), O);
  assert.equal(row(r, 'C1').days, 30);
});

test('새 약이 하루 이틀만 썼으면 최소 7일로 나눈다', () => {
  const h = [['D1', '일반', '라온정', '가람제약', '입고', '2026-12-10', '2028-01-31', 100, '', ''],
             ['D1', '일반', '라온정', '가람제약', '자동출고', '2026-12-10', '', '', 14, '']];
  const r = C.compute(build(h, [['D1', '일반', '라온정', 'Y', '가람제약', 86]]), O);
  assert.equal(row(r, 'D1').days, 7);
  assert.equal(row(r, 'D1').daily, 2);
});

test('엑셀 날짜 칸(숫자)도 소모로 센다 · 읽지 못한 날짜는 센다', () => {
  const h = [];
  for (let i = 0; i < 30; i++) h.push(['E1', '일반', '마루정', '가람제약', '자동출고', 46337 + i, '', '', 10, '']);
  h.push(['E1', '일반', '마루정', '가람제약', '자동출고', '어제', '', '', 99, '']);
  const data = build(h, [['E1', '일반', '마루정', 'Y', '가람제약', 100]]);
  assert.equal(data.history.badDate, 1);
  assert.equal(row(C.compute(data, O), 'E1').daily, 10);
});

test('기준일을 앞으로 돌리면 그 뒤 입출고를 되돌린다', () => {
  const h = []; daily(h, 'F1', '일반', '바다정', '2026-11-11', '2026-12-10', 10);
  h.push(['F1', '일반', '바다정', '가람제약', '입고', '2026-12-08', '2028-01-31', 200, '', '']);
  const r = C.compute(build(h, [['F1', '일반', '바다정', 'Y', '가람제약', 300]]), Object.assign({}, O, { asof: '2026-12-07' }));
  // 12/08~12/10 출고 30 되돌림, 입고 200 되돌림 → 300 - 200 + 30
  assert.equal(row(r, 'F1').stock, 130);
});

test('향정: NIMS 재고 우선 · 지난 묶음 제외 · 유효기간 못 읽은 묶음은 쓸 수 있는 재고로', () => {
  const h = []; daily(h, 'P1', '향정', '사랑정0.5밀리그램', '2026-11-11', '2026-12-10', 2, '사랑제약');
  const list = [['P1', '향정', '사랑정0.5밀리그램_(알약)', 'Y', '사랑제약', 999]];
  const nims = [['사랑정0.5mg', 'L1', '2026-11-30', 20], ['사랑정0.5mg', 'L2', '2028-06-30', 50], ['사랑정0.5mg', 'L3', '모름', 10]];
  const r = C.compute(build(h, list, nims), O);
  const p = row(r, 'P1');
  assert.equal(p.src, 'NIMS');
  assert.equal(p.stock, 60);
  assert.equal(r.unknownExp, 1);
  assert.match(p.note, /유효기간 지난 1묶음 제외\(20\)/);
});

test('반품 기한 설정: 6개월이면 「반품 기한 지남」, 3개월이면 「반품 마감 임박」', () => {
  const h = []; daily(h, 'P2', '향정', '하늘정', '2026-11-11', '2026-12-10', 1, '하늘약품');
  const list = [['P2', '향정', '하늘정', 'Y', '하늘약품', 200]];
  // 2027-04-05 만료 200정 · 하루 1정 → 기한까지 116일 = 116정 쓰고 84정 남음
  const nims = [['하늘정', 'H1', '2027-04-05', 200]];
  const six = C.compute(build(h, list, nims), O);
  const l6 = six.lots.find(l => l.lotNo === 'H1');
  assert.equal(l6.status, '반품 기한 지남');
  assert.equal(l6.leftover, 84);
  assert.equal(C.fmt(l6.cutoff), '2026-10-05');
  const three = C.compute(build(h, list, nims), Object.assign({}, O, { returnMonths: 3 }));
  const l3 = three.lots.find(l => l.lotNo === 'H1');
  assert.equal(l3.status, '반품 마감 임박');
  assert.equal(C.fmt(l3.cutoff), '2027-01-05');
  assert.equal(l3.toCut, 26);
  const one = C.compute(build(h, list, nims), Object.assign({}, O, { returnMonths: 1 }));
  assert.equal(one.lots.find(l => l.lotNo === 'H1').status, '다 못 쓸 수 있음');
  // 기한 전에 못 쓸 84는 주문 계산 재고에서 뺀다 → 116 남음 · 하루 1 × 33 = 33 → 충분
  assert.equal(row(six, 'P2').eff, 116);
});

test('기한 전에 다 못 쓸 양을 빼면 주문이 생긴다', () => {
  const h = []; daily(h, 'G1', '일반', '아라정', '2026-11-11', '2026-12-10', 5);
  h.push(['G1', '일반', '아라정', '가람제약', '입고', '2026-11-01', '2026-12-20', 300, '', '']);
  const r = C.compute(build(h, [['G1', '일반', '아라정', 'Y', '가람제약', 150]]), O);
  const g = row(r, 'G1');
  // 150정 전부 12/20 만료 · 10일에 50정만 씀 → 100 못 씀 → 쓸 수 있는 재고 50
  assert.equal(g.waste, 100);
  assert.equal(g.eff, 50);
  assert.equal(g.qty, 5 * 33 - 50);
  assert.equal(g.status, '주문 필요');
});

test('일반약 묶음 추정: 남은 수량 = 가장 최근 입고분부터', () => {
  const h = [
    ['K1', '일반', '자람정', '가람제약', '입고', '2026-11-05', '2027-03-31', 100, '', ''],
    ['K1', '일반', '자람정', '가람제약', '입고', '2026-11-25', '2028-12-31', 60, '', '']
  ];
  daily(h, 'K1', '일반', '자람정', '2026-11-11', '2026-12-10', 1);
  const r = C.compute(build(h, [['K1', '일반', '자람정', 'Y', '가람제약', 90]]), O);
  // 90 = 최근 60(2028-12) + 앞 30(2027-03) → 2027-03 묶음 30정은 하루 1정이면 기한 전에 다 씀
  assert.equal(r.lots.filter(l => l.code === 'K1').length, 0);
  assert.equal(row(r, 'K1').shortN, 30);
});

test('입고 기록 밖 재고는 「유효기간 모름」으로 세고 점검에서 뺀다', () => {
  const h = []; daily(h, 'M1', '일반', '차오름정', '2026-11-11', '2026-12-10', 1);
  const r = C.compute(build(h, [['M1', '일반', '차오름정', 'Y', '가람제약', 500]]), O);
  assert.equal(r.outsideDrugs, 1);
  assert.equal(row(r, 'M1').waste, 0);
});

test('향정 수량 대조: 차이 · 마약류 파일에 없음 · 목록에서 못 찾음', () => {
  const list = [['P1', '향정', '사랑정0.5밀리그램', 'Y', '사랑제약', 70], ['P2', '향정', '하늘정', 'Y', '하늘약품', 30], ['P3', '향정', '별빛정', 'Y', '별빛제약', 12]];
  const nims = [['사랑정0.5mg', 'L1', '2026-11-30', 20], ['사랑정0.5mg', 'L2', '2028-06-30', 50], ['하늘정', 'H1', '2028-01-31', 28], ['구름정', 'Z1', '2028-01-31', 5]];
  const r = C.compute(build([], list, nims), O);
  const by = n => r.psy.find(x => x.name === n);
  assert.equal(by('사랑정0.5밀리그램').status, '일치');
  assert.equal(by('하늘정').status, '차이');
  assert.equal(by('하늘정').diff, 2);
  assert.equal(by('별빛정').status, '마약류 파일에 없음');
  assert.equal(by('구름정').status, '목록에서 못 찾음');
  assert.equal(r.psy[0].status, '차이');
});

test('포장 단위: 통으로 올림 · 제약사별 주문 문구', () => {
  const h = []; daily(h, 'A1', '일반', '가람정', '2026-11-11', '2026-12-10', 10);
  daily(h, 'B2', '일반', '나래정', '2026-11-11', '2026-12-10', 1, '나래약품');
  const list = [['A1', '일반', '가람정', 'Y', '가람제약', 100], ['B2', '일반', '나래정', 'Y', '나래약품', 0]];
  const r = C.compute(build(h, list), Object.assign({}, O, { packs: { A1: 100 } }));
  assert.deepEqual(JSON.parse(JSON.stringify(row(r, 'A1').order)), { packs: 3, units: 300 });
  assert.equal(C.orderText(r.rows, '2026-12-10'),
    '[가람제약] 주문 (2026-12-10)\n- 가람정 3통(300개)\n\n[나래약품] 주문 (2026-12-10)\n- 나래정 33개');
});

test('재고가 비었거나 음수면 수량을 내지 않는다', () => {
  const h = []; daily(h, 'N1', '일반', '누리정', '2026-11-11', '2026-12-10', 1);
  const r = C.compute(build(h, [['N1', '일반', '누리정', 'Y', '가람제약', ''], ['N2', '일반', '누리정2', 'Y', '가람제약', -3]]), O);
  assert.equal(row(r, 'N1').status, '재고 확인 필요');
  assert.equal(row(r, 'N1').qty, null);
  assert.equal(row(r, 'N2').status, '재고 확인 필요');
});

// ── 12/13 Fable 검토 반영 ──

test('A1 NIMS 잇기: 함량이 다른 제품은 붙지 않는다', () => {
  const h = []; daily(h, 'S1', '향정', '별빛정(2mg)', '2026-11-11', '2026-12-10', 2, '별빛제약');
  daily(h, 'T1', '향정', '구름정10밀리그램', '2026-11-11', '2026-12-10', 1, '구름제약');
  daily(h, 'U1', '향정', '하늘정5밀리그램', '2026-11-11', '2026-12-10', 1, '하늘약품');
  const list = [['S1', '향정', '별빛정(2mg)', 'Y', '별빛제약', 20], ['T1', '향정', '구름정10밀리그램', 'Y', '구름제약', 20], ['U1', '향정', '하늘정5밀리그램', 'Y', '하늘약품', 20]];
  const nims = [['별빛정(2mg)', 'A', '2028-01-31', 20], ['별빛정(5mg)', 'B', '2028-01-31', 300], ['구름정1', 'C', '2028-01-31', 300],
                ['하늘정(성분명)', 'D', '2028-01-31', 200]];
  const r = C.compute(build(h, list, nims), O);
  assert.equal(row(r, 'S1').stock, 20);
  assert.equal(row(r, 'S1').qty, 46);
  const um = plain(r.unmatched.map(u => u.name)).sort();
  assert.deepEqual(um, ['구름정1', '별빛정(5mg)', '하늘정(성분명)'].sort());
  assert.equal(row(r, 'T1').stock, 20);
  assert.equal(row(r, 'U1').stock, 20);
});

test('A1 NIMS 잇기: 단위 표기만 다른 같은 약은 붙는다', () => {
  assert.equal(C.strengths('사랑정0.5mg'), C.strengths('사랑정0.5밀리그램'));
  assert.equal(C.strengths('가람서방정 10 MG'), '10밀리그램');
  const list = [['P1', '향정', '사랑정0.5밀리그램_(알약)', 'Y', '사랑제약', 50], ['P9', '향정', '바람정(10mg)', 'Y', '바람제약', 30]];
  const nims = [['사랑정0.5mg', 'L1', '2028-06-30', 50], ['바람정 10mg (졸피뎀)', 'W', '2028-06-30', 30]];
  const r = C.compute(build([], list, nims), O);
  assert.equal(r.unmatched.length, 0);
  assert.equal(r.psy.find(x => x.code === 'P1').status, '일치');
  assert.equal(r.psy.find(x => x.code === 'P9').nimsNames, '바람정 10mg (졸피뎀)');
});

test('A2 목록과 NIMS가 다르면 작은 쪽으로 계산하고 메모를 남긴다', () => {
  const h = []; daily(h, 'P4', '향정', '달빛정', '2026-11-11', '2026-12-10', 2, '달빛제약');
  const r = C.compute(build(h, [['P4', '향정', '달빛정', 'Y', '달빛제약', 40]], [['달빛정', 'Q', '2028-01-31', 100]]), O);
  const p = row(r, 'P4');
  assert.equal(p.stock, 40);
  assert.equal(p.qty, 26);
  assert.match(p.note, /목록 40 · NIMS 100/);
  // NIMS 쪽이 작으면 NIMS
  const r2 = C.compute(build(h, [['P4', '향정', '달빛정', 'Y', '달빛제약', 100]], [['달빛정', 'Q', '2028-01-31', 40]]), O);
  assert.equal(row(r2, 'P4').stock, 40);
  assert.equal(row(r2, 'P4').src, 'NIMS');
});

test('A2 마약류 파일에 없는 향정은 메모를 남긴다', () => {
  const r = C.compute(build([], [['P5', '향정', '새벽정', 'Y', '새벽제약', 10]], [['다른정', 'Z', '2028-01-31', 1]]), O);
  assert.match(row(r, 'P5').note, /마약류 파일에서 못 찾아/);
});

test('A3 품절 뒤 다시 들여온 약(이력이 길어도)', () => {
  const h = []; daily(h, 'R1', '일반', '새봄정', '2026-09-01', '2026-09-10', 10);
  h.push(['R1', '일반', '새봄정', '가람제약', '입고', '2026-09-01', '2028-01-31', 100, '', '']);
  h.push(['R1', '일반', '새봄정', '가람제약', '입고', '2026-12-01', '2028-01-31', 300, '', '']);
  daily(h, 'R1', '일반', '새봄정', '2026-12-01', '2026-12-10', 10);
  const r = C.compute(build(h, [['R1', '일반', '새봄정', 'Y', '가람제약', 200]], null, '조회기간 20260901 ~ 20261210'), O);
  assert.equal(row(r, 'R1').daily, 10);
  assert.equal(row(r, 'R1').qty, 130);
});

test('A4 파일을 뽑은 날 뒤의 이력 줄은 되돌리지 않는다', () => {
  const h = []; daily(h, 'A1', '일반', '가람정', '2026-11-11', '2026-12-12', 10);
  const r = C.compute(build(h, [['A1', '일반', '가람정', 'Y', '가람제약', 100]], null, '조회기간 20261101 ~ 20261212'), O);
  assert.equal(row(r, 'A1').stock, 100);
  assert.equal(row(r, 'A1').qty, 230);
});

test('A5 이력이 기준일보다 일찍 끝나면 거기까지로 나눈다 · 기간 머리줄 다른 모양', () => {
  const h = []; daily(h, 'A1', '일반', '가람정', '2026-11-06', '2026-12-05', 10);
  const r = C.compute(build(h, [['A1', '일반', '가람정', 'Y', '가람제약', 100]], null, '조회기간 20261101 ~ 20261205'), O);
  assert.equal(row(r, 'A1').daily, 10);
  assert.equal(row(r, 'A1').qty, 230);
  const h2 = []; daily(h2, 'A1', '일반', '가람정', '2026-12-01', '2026-12-10', 10);
  const d2 = build(h2, [['A1', '일반', '가람정', 'Y', '가람제약', 100]], null, '조회기간 2026-12-01 ~ 2026-12-10');
  assert.equal(C.fmt(d2.history.periodStart), '2026-12-01');
  assert.equal(row(C.compute(d2, O), 'A1').daily, 10);
  const d3 = build(h2, [['A1', '일반', '가람정', 'Y', '가람제약', 100]], null, '');
  assert.equal(row(C.compute(d3, O), 'A1').daily, 10);
});

test('A6 NIMS 수량을 못 읽으면 거짓 일치·거짓 차이 대신 「수량 읽지 못함」', () => {
  const list = [['P6', '향정', '꽃잎정', 'Y', '꽃잎제약', 0], ['P7', '향정', '이슬정', 'Y', '이슬제약', 50]];
  const nims = [['꽃잎정', 'F', '2028-01-31', '30정'], ['이슬정', 'G', '2028-01-31', '50 T']];
  const data = build([], list, nims);
  assert.equal(data.nims.badQty, 2);
  const r = C.compute(data, O);
  assert.equal(r.psy.find(x => x.code === 'P6').status, '수량 읽지 못함');
  assert.equal(r.psy.find(x => x.code === 'P7').status, '수량 읽지 못함');
  assert.match(row(r, 'P7').note, /수량을 못 읽어 목록 재고로/);
});

test('A7 꼭 있어야 하는 열이 없으면 알린다 · 기본 소모 구분 · 코드 앞 0', () => {
  const noOut = [['조회기간 20261101 ~ 20261210'], ['청구코드', '의약품 구분', '약품 명칭', '제약사', '입/출고', '입/출고일', '입고량']];
  assert.equal(C.detect(noOut), 'history');
  assert.deepEqual(plain(C.missing(noOut, 'history')), ['출고량']);
  assert.deepEqual(plain(C.missing([['청구코드', '현재 재고량']], 'list')), ['사용 여부', '약품 명칭', '의약품 구분']);
  assert.equal(C.defaultUse('자동출고'), true);
  assert.equal(C.defaultUse('수동출고'), true);
  for (const t of ['정정', '출고 수정', '반품', '폐기', '재고 이동']) assert.equal(C.defaultUse(t), false, t);
  const h = []; daily(h, '012345', '일반', '바위정', '2026-11-11', '2026-12-10', 10);
  const r = C.compute(build(h, [[12345, '일반', '바위정', 'Y', '가람제약', 100]]), O);
  assert.equal(r.rows[0].daily, 10);
  assert.equal(r.noHistory, 0);
});

test('A7 청구코드 빈 줄·같은 코드 두 줄을 센다', () => {
  const h = [['', '일반', '빈코드정', '가람제약', '자동출고', '2026-12-01', '', '', 3, '']];
  const data = build(h, [['', '비급여', '빈코드약', 'Y', '가람제약', 5], ['A1', '일반', '가람정', 'Y', '가람제약', 1], ['A1', '일반', '가람정', 'Y', '가람제약', 1]]);
  assert.equal(data.history.noCode, 1);
  assert.equal(data.list.noCode, 1);
  assert.deepEqual(plain(C.compute(data, O).dupCodes), ['A1']);
});

test('A8 날짜 오독 막기: 여섯 자리·다섯 자리 · 해 범위', () => {
  assert.equal(C.toDate('270512', true), null);
  assert.equal(C.toDate('20275'), null);
  assert.equal(C.toDate('27050512'), null);
  assert.equal(C.toDate(270512, true), null);
  assert.equal(C.toDate('202705', true), Date.UTC(2027, 4, 31));
});

test('B1 유효기간 모르는 재고를 먼저 쓴다고 보고 못 쓸 양을 낸다', () => {
  const h = [['V1', '일반', '보리정', '가람제약', '입고', '2026-12-01', '2026-12-25', 50, '', '']];
  daily(h, 'V1', '일반', '보리정', '2026-11-11', '2026-12-10', 5);
  const r = C.compute(build(h, [['V1', '일반', '보리정', 'Y', '가람제약', 150]]), O);
  // 이력 밖 100(20일치)을 먼저 쓰면 12/25 묶음 50은 하나도 못 씀
  assert.equal(row(r, 'V1').waste, 50);
  assert.equal(row(r, 'V1').qty, 65);
});

test('B2 반품한 입고 묶음은 추정에서 빠진다', () => {
  const h = [['W1', '일반', '솔잎정', '가람제약', '입고', '2026-11-01', '2026-12-31', 100, '', ''],
             ['W1', '일반', '솔잎정', '가람제약', '반품', '2026-11-20', '2026-12-31', '', 100, ''],
             ['W1', '일반', '솔잎정', '가람제약', '입고', '2026-10-15', '2028-12-31', 200, '', '']];
  const r = C.compute(build(h, [['W1', '일반', '솔잎정', 'Y', '가람제약', 100]], null, '조회기간 20261001 ~ 20261210'), O);
  // 남은 100은 2028년 묶음(반품한 2026-12-31 묶음이 아니라)
  assert.deepEqual(plain(r.lots.filter(l => l.code === 'W1').map(l => C.fmt(l.exp))), ['2028-12-31']);
});

test('B3 재고 0 · 기간 안 사용 없음은 「재고 확인 필요」(숨지 않음)', () => {
  const r = C.compute(build([], [['X1', '일반', '오래된정', 'Y', '가람제약', 0]]), O);
  assert.equal(row(r, 'X1').status, '재고 확인 필요');
});

test('B6 소수 재고 비교는 허용 오차', () => {
  const r = C.compute(build([], [['P8', '향정', '물결시럽', 'Y', '물결제약', 0.3]], [['물결시럽', 'M1', '2028-01-31', 0.1], ['물결시럽', 'M2', '2028-01-31', 0.2]]), O);
  assert.equal(r.psy[0].status, '일치');
});

test('B7 청구코드가 constructor여도 멈추지 않는다', () => {
  const h = []; daily(h, 'constructor', '일반', '이상한정', '2026-11-11', '2026-12-10', 1);
  const r = C.compute(build(h, [['constructor', '일반', '이상한정', 'Y', '가람제약', 10]]), O);
  assert.equal(r.rows[0].daily, 1);
});


// ── 12/13 Fable 재검토 반영 ──

test('N1 목록이 지난 묶음을 이미 뺐으면 두 번 빼지 않는다(곧 떨어질 향정이 주문에서 빠지던 것)', () => {
  const h = []; daily(h, 'P1', '향정', '노을정', '2026-11-11', '2026-12-10', 2, '노을제약');
  const r = C.compute(build(h, [['P1', '향정', '노을정', 'Y', '노을제약', 5]], [['노을정', 'X', '2026-11-30', 20], ['노을정', 'Y', '2028-01-31', 5]]), O);
  const p = row(r, 'P1');
  assert.equal(p.stock, 5);
  assert.equal(p.status, '도착 전 소진');
  assert.equal(p.qty, 61);
  assert.match(C.orderText(r.rows, '2026-12-10'), /노을정 61개/);
});

test('N4 조회기간 머리줄 끝이 뽑은 날보다 뒤여도 빈 날을 세지 않는다', () => {
  const h = []; daily(h, 'A1', '일반', '가람정', '2026-11-11', '2026-12-10', 10);
  const r = C.compute(build(h, [['A1', '일반', '가람정', 'Y', '가람제약', 100]], null, '조회기간 20261101 ~ 20261231'),
    Object.assign({}, O, { asof: '2026-12-10' }));
  assert.equal(row(r, 'A1').daily, 10);
  assert.equal(C.fmt(r.winEnd), '2026-12-10');
});

test('N3 입고 뒤 한참 안 쓰다 시작한 약은 메모를 남긴다', () => {
  const h = [['Q1', '일반', '첫눈정', '가람제약', '입고', '2026-11-20', '2028-01-31', 120, '', '']];
  daily(h, 'Q1', '일반', '첫눈정', '2026-12-05', '2026-12-10', 5);
  const r = C.compute(build(h, [['Q1', '일반', '첫눈정', 'Y', '가람제약', 90]]), O);
  assert.match(row(r, 'Q1').note, /2026-12-05부터 사용/);
});

test('A1 이름 잇기 다듬기: 함량 뒤 포장 숫자 · 중복 함량 · 사선 · 대소문자 · _( 뒤 함량', () => {
  const list = [['P1', '향정', '사랑정0.5밀리그램(30정)', 'Y', '사', 1], ['P2', '향정', '나비정1밀리그램(1mg)', 'Y', '나', 2],
                ['P3', '향정', '구슬주사액(1mg/2mL)', 'Y', '구', 3], ['P4', '향정', '바다XR정', 'Y', '바', 4],
                ['P5', '향정', '이끼정_(1mg)', 'Y', '이', 5]];
  const nims = [['사랑정0.5밀리그램(알프라졸람)', 'a', '2028-01-31', 1], ['나비정1밀리그램', 'b', '2028-01-31', 2],
                ['구슬주사액(1mg/2mL)', 'c', '2028-01-31', 3], ['바다xr정', 'd', '2028-01-31', 4], ['이끼정(성분)', 'e', '2028-01-31', 5]];
  const r = C.compute(build([], list, nims), O);
  const st = code => r.psy.find(x => x.code === code).status;
  assert.equal(st('P1'), '일치');
  assert.equal(st('P2'), '일치');
  assert.equal(st('P3'), '일치');
  assert.equal(st('P4'), '일치');
  assert.equal(st('P5'), '마약류 파일에 없음');
  assert.deepEqual(plain(r.unmatched.map(u => u.name)), ['이끼정(성분)']);
});

// ── 12/14 새 약 점검 반영 ──

test('S1 막 시작한 약은 7일로 나눠 「충분」이어도 「사용 기록 짧음」으로 보인다 · 메모 숫자가 맞다', () => {
  const h = [['D1', '일반', '새약정', '가람제약', '입고', '2026-12-09', '2028-01-31', 100, '', ''],
             ['D1', '일반', '새약정', '가람제약', '자동출고', '2026-12-09', '', '', 7, ''],
             ['D1', '일반', '새약정', '가람제약', '자동출고', '2026-12-10', '', '', 7, '']];
  const r = C.compute(build(h, [['D1', '일반', '새약정', 'Y', '가람제약', 86]]), O);
  const d = row(r, 'D1');
  assert.equal(d.days, 7);
  assert.equal(d.daily, 2);
  assert.equal(d.status, '사용 기록 짧음');
  assert.match(d.note, /재고 있던 날이 2일뿐이라 7일로 나눔/);
  assert.doesNotMatch(d.note, /재고 없던/);
  assert.equal(C.orderText(r.rows, '2026-12-10'), '');
});

test('S1 바닥 일수에 안 걸린 약은 그대로 「충분」', () => {
  const h = []; daily(h, 'A1', '일반', '가람정', '2026-11-11', '2026-12-10', 1);
  const r = C.compute(build(h, [['A1', '일반', '가람정', 'Y', '가람제약', 100]]), O);
  assert.equal(row(r, 'A1').status, '충분');
});

test('S1 막 시작한 약이라도 주문이 필요하면 「주문 필요」로 주문 문구에 들어간다', () => {
  const h = [['D2', '일반', '새약캡슐', '나래약품', '입고', '2026-12-08', '2028-01-31', 30, '', '']];
  daily(h, 'D2', '일반', '새약캡슐', '2026-12-08', '2026-12-10', 7, '나래약품');
  const r = C.compute(build(h, [['D2', '일반', '새약캡슐', 'Y', '나래약품', 9]]), O);
  const d = row(r, 'D2');
  assert.equal(d.daily, 3);
  assert.equal(d.status, '주문 필요');
  assert.match(C.orderText(r.rows, '2026-12-10'), /새약캡슐 90개/);
});

test('S2 이력에 소모가 있는데 목록에 없거나 사용 여부가 Y가 아닌 약을 알린다', () => {
  const h = [['H1', '일반', '목록없는정_(새약)', '가람제약', '자동출고', '2026-12-05', '', '', 30, ''],
             ['N1', '일반', '사용N정', '가람제약', '자동출고', '2026-12-05', '', '', 30, ''],
             ['N2', '일반', '오래전정', '가람제약', '자동출고', '2026-11-01', '', '', 5, ''],
             ['N3', '일반', '반품만정', '가람제약', '반품', '2026-12-05', '', '', 5, '']];
  const r = C.compute(build(h, [['N1', '일반', '사용N정', 'N', '가람제약', 10]]), O);
  assert.deepEqual(plain(r.unlisted), [
    { code: 'H1', name: '목록없는정', used: 30, inList: false },
    { code: 'N1', name: '사용N정', used: 30, inList: true }
  ]);
});

// ── 12/22 실제 트루닥 파일 형식 반영 ──

test('U1 수량 정정은 구분이 「출고」이고 비고에만 적힌다: 자동출고만 기본 소모', () => {
  const h = [['G1', '일반', '가람정', '가람제약', '출고', '2026-12-10', '2028-05-11', '', 1975, '수량 정정'],
             ['G1', '일반', '가람정', '가람제약', '입고', '2026-12-10', '2028-05-18', 1975, '', '수량 정정'],
             ['G1', '일반', '가람정', '가람제약', '자동출고', '2026-12-05', '', '', 10, '']];
  const data = build(h, [['G1', '일반', '가람정', 'Y', '가람제약', 1975]]);
  const seen = C.moveTypes(data.history);
  const cons = {};
  Object.keys(seen).forEach(t => { if (C.defaultUse(t, seen)) cons[t] = 1; });
  assert.deepEqual(Object.keys(cons), ['자동출고']);
  assert.equal(row(C.compute(data, Object.assign({}, O, { cons })), 'G1').status, '충분');
  assert.equal(C.defaultUse('출고', { '출고': 3 }), true);
  assert.equal(C.defaultUse('반품출고', { '반품출고': 1 }), false);
});

test('U2 마약류 제품명 끝에 함량 괄호가 한 번 더 붙어도 잇는다', () => {
  const list = [['P1', '향정', '사랑정0.25밀리그람(성분가)_(0.25mg/1정)', 'Y', '사', 10], ['P2', '향정', '사랑정0.5밀리그람(성분가)_(0.5mg/1정)', 'Y', '사', 20],
                ['P3', '향정', '나비정(성분나)_(0.5mg/1정)', 'Y', '나', 30], ['P4', '향정', '구름정5mg(성분다)_(5mg/1정)', 'Y', '구', 40],
                ['P5', '향정', '하늘정1밀리그람(성분라)_(1mg/1정)', 'Y', '하', 50]];
  const nims = [['사랑정0.25밀리그램(성분가) (0.25㎎)', 'a', '2028-01-31', 10], ['사랑정0.5밀리그램(성분가) (0.5㎎)', 'b', '2028-01-31', 20],
                ['나비정(성분나) (0.5mg)', 'c', '2028-01-31', 30], ['구름정5mg (5㎎)', 'd', '2028-01-31', 40], ['하늘정(성분라) (2mg)', 'e', '2028-01-31', 50]];
  const r = C.compute(build([], list, nims), O);
  const st = code => r.psy.find(x => x.code === code).status;
  ['P1', 'P2', 'P3', 'P4'].forEach(c => assert.equal(st(c), '일치', c));
  assert.equal(st('P5'), '마약류 파일에 없음');
  assert.deepEqual(plain(r.unmatched.map(u => u.name)), ['하늘정(성분라) (2mg)']);
});

test('U3 비고에 「반품」이라고 적힌 출고는 같은 유효기간 입고에서 뺀다', () => {
  const h = [['H1', '일반', '새솔정', '가람제약', '입고', '2026-12-01', '2027-01-31', 100, '', ''],
             ['H1', '일반', '새솔정', '가람제약', '출고', '2026-12-02', '2027-01-31', '', 100, '반품']];
  const r = C.compute(build(h, [['H1', '일반', '새솔정', 'Y', '가람제약', 50]]), O);
  assert.equal(r.lots.filter(l => l.code === 'H1').length, 0);
});
