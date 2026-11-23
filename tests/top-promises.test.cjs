const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const headers = ['ID договора внутренний', 'ID Результата', 'Дата сообщения', 'Оператор взаимодействия'];
const deferred = 'Разговор состоялся Клиент: Отложенное обещание';
const ptp = 'Разговор состоялся Клиент: Обещание оплаты';
const portfolio = [['ID договора внутренний', 'Сумма долга + ГП остаток', 'ФИО'],
  ['101', 1000000, 'Тест А'], ['102', 2000000, 'Тест Б'], ['103', 3000000, 'Тест В']];
const event = (id, result) => [id, result, '23.11.2026', 'Тестовый оператор'];

function app(saved) {
  const elements = new Map();
  const storage = new Map(saved ? [['pulse_top', saved]] : []);
  const node = () => ({ style: {}, innerHTML: '', addEventListener() {},
    querySelectorAll() { return []; }, querySelector() { return null; } });
  const context = {
    document: { getElementById(id) { if (!elements.has(id)) elements.set(id, node()); return elements.get(id); },
      addEventListener() {}, documentElement: { clientWidth: 1280 } },
    window: {}, localStorage: { getItem: k => storage.get(k) || null, removeItem: k => storage.delete(k) },
    safeSetItem: (k, v) => storage.set(k, v), fmtInt: new Intl.NumberFormat('ru-RU'),
    fmtCompact: n => new Intl.NumberFormat('ru-RU').format(Math.round(n)), esc: s => String(s),
    DASH_COLORS: ['blue', 'green', 'red'], dCard: (a, b, c) => a + b + c,
    cmpBar: () => '', sparkSvg: () => '', ringSvg: () => '', gaugeSvg: () => '', colChartSvg: () => '',
    donutSvg: () => '', donutLegend: () => '', dashCardW: () => 400
  };
  vm.createContext(context);
  const kpiStart = html.indexOf('  function dKpi(');
  vm.runInContext(html.slice(kpiStart, html.indexOf('  function ringSvg(', kpiStart)), context);
  const start = html.indexOf('  function createTopModule(');
  const end = html.indexOf('  function createDistribModule(', start);
  const source = html.slice(start, end).replace('    state.model = compute(state.src);\n    render();\n  }',
    '    window.testTop = {parseTop, parseCalls, compute, model: () => state.model};\n' +
    '    state.model = compute(state.src);\n    render();\n  }');
  vm.runInContext(source + 'createTopModule("tp_", "pulse_top");', context);
  return { api: context.window.testTop, storage,
    load: (rows, name) => context.window.__topLoadAny([{ name: 'Лист1', aoa: rows }], name),
    rendered: () => elements.get('tp_bodyWrap').innerHTML };
}

test('all inline application scripts compile', () => {
  for (const match of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) new vm.Script(match[1]);
});

test('a new deferred contract updates its own KPI debt without changing PTP debt', () => {
  const a = app(); a.load(portfolio, 'TOP');
  a.load([headers, event('101', ptp), event('102', deferred)], 'Calls');
  assert.match(a.rendered(), /2 000 000,00 ₽ остаток долга/);
  a.load([headers, event('101', ptp), event('102', deferred), event('103', deferred)], 'Calls updated');
  const cards = [...a.rendered().matchAll(/<div class="dcard kpi[^>]*>[\s\S]*?(?=<div class="dcard kpi|<\/div><div class="dgrid">)/g)].map(m => m[0]);
  assert.equal(cards.length, 6);
  assert.match(cards[4], /Обещания оплаты \(PTP\)/);
  assert.match(cards[4], /1 000 000,00 ₽ остаток долга/);
  assert.match(cards[5], /Отложенные обещания/);
  assert.match(cards[5], /2 <small>договоров/);
  assert.match(cards[5], /5 000 000,00 ₽ остаток долга/);
});

test('repeat events and client/third-party overlap never multiply contract debt', () => {
  const a = app(); a.load(portfolio, 'TOP');
  a.load([headers, event('102', deferred), event('102', deferred),
    event('102', 'Разговор состоялся Третье лицо: Отложенное обещание')], 'Calls');
  const m = a.api.model().calls.metrics;
  assert.equal(m.def, 3); assert.equal(m.defIds, 1); assert.equal(m.defDebt, 2000000);
  assert.match(a.rendered(), /Отложенных, событий/); assert.match(a.rendered(), /Отложенных, договоров/);
});

test('unprefixed outcomes count in both debt and events without assuming a party', () => {
  const a = app(); a.load(portfolio, 'TOP');
  a.load([headers, event('101', 'Обещание оплаты'), event('102', 'Отложенное обещание')], 'Calls');
  const m = a.api.model();
  assert.equal(m.calls.metrics.ptpIds, 1); assert.equal(m.calls.metrics.ptpDebt, 1000000);
  assert.equal(m.calls.metrics.defIds, 1); assert.equal(m.calls.metrics.defDebt, 2000000);
  assert.equal(m.calls.metrics.rc, 0); assert.equal(m.calls.metrics.th, 0);
  assert.equal(m.contracts[1].defKind, 'Тип собеседника не указан');
  assert.match(a.rendered(), /Тип собеседника не указан: Отложенное обещание/);
});

test('calls can load first and saved sources recalculate after reload', () => {
  const a = app(); a.load([headers, event('102', deferred)], 'Calls'); a.load(portfolio, 'TOP');
  const b = app(a.storage.get('pulse_top'));
  assert.equal(b.api.model().calls.metrics.defDebt, 2000000);
  assert.match(b.rendered(), /2 000 000,00 ₽ остаток долга/);
});

test('duplicate portfolio rows and calls outside TOP do not inflate promise debt', () => {
  const a = app(); a.load([...portfolio, portfolio[2]], 'TOP');
  a.load([headers, event('102', deferred), event('999', deferred)], 'Calls');
  assert.equal(a.api.model().calls.metrics.defDebt, 2000000);
  assert.equal(a.api.model().calls.metrics.def, 1);
});
