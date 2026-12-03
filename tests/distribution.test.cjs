const {test} = require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const html=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
const headers=['ID договора внутренний','ID должника','ФИО','Рабочий статус','Наименование цессии в КСК','Оператор взаимодействия','Сумма платежа','Сумма долга + ГП остаток'];
const row=(contract,debtor,portfolio,amount,status='В работе')=>Object.fromEntries(headers.map((h,i)=>[h,[contract,debtor,'Тест '+debtor,status,portfolio,'',1000,amount][i]]));
const employees=['А','Б','В'].map(name=>({name,active:true,weight:1}));
function app(rows, overrides={}, cols=headers){
  const settings={method:'balanced',order:'desc',employees,statusCol:'Рабочий статус',statusColTouched:true,statusExcluded:[],
    portfolioCol:'Наименование цессии в КСК',portfolioColTouched:true,portfolioExcluded:[],operatorCol:'Оператор взаимодействия',operatorColTouched:true,operatorExcluded:[],
    amountMin:50000,amountMax:100000,...overrides};
  const storage=new Map([['settings',JSON.stringify(settings)],['data',JSON.stringify({rows,headers:cols})]]);
  const elements=new Map();
  const context={window:{},MODULE_REGISTRY:{},document:{getElementById(id){if(!elements.has(id))elements.set(id,{style:{},classList:{toggle(){}},addEventListener(){},querySelectorAll(){return[];}});return elements.get(id)},addEventListener(){}},
    localStorage:{getItem:k=>storage.get(k)||null,removeItem:k=>storage.delete(k)},safeSetItem:(k,v)=>storage.set(k,v),
    fmtInt:new Intl.NumberFormat('ru-RU'),fmtMoney:new Intl.NumberFormat('ru-RU'),maxOf:xs=>Math.max(...xs),esc:v=>String(v??''),
    normalizeAmount:v=>Number(v)||0,normalizeDate:v=>String(v??''),classifyColumns:()=>({}),pickStatusColumn:()=>null};
  vm.createContext(context);
  const start=html.indexOf('  function createDistribModule('), end=html.indexOf('  createPaymentsModule(',start);
  const code=html.slice(start,end).replace('    loadSettings();\n    loadData();','    window.testDistrib={state,settings,distribute,recomputeBreakdown,reassignGroup,populateIdentitySelects};\n    loadSettings();\n    loadData();');
  vm.runInContext(code+'createDistribModule("ds_","settings","data");',context);
  return {...context.window.testDistrib, elements, storage, exported:()=>context.MODULE_REGISTRY.ds_.getRows()};
}
test('filters apply to individual contracts, exact range boundaries included, grouping is across portfolios',()=>{
  const a=app([
    row('1','d1','Альфа',50000),row('2','d1','Аврора',100000),
    row('3','d1','Альфа',100001),row('4','d1','Аврора',60000,'Исполнено'),
    row('5','d2','Другой',60000),row('6','d3','Альфа',49999),row('7','d4','Альфа',60000)
  ],{statusIncluded:['В работе'],portfolioIncluded:['Альфа','Аврора']});
  const result=a.distribute();assert.equal(result.ok,true);assert.equal(result.excludedCount,4);
  const r=a.state.rows;assert.ok(r[0].__employee);assert.equal(r[0].__employee,r[1].__employee);
  assert.equal(a.exported().length,3);assert.equal(a.state.amountCol,'Сумма долга + ГП остаток');
});
test('balanced, count and amount modes each diversify equal portfolios across employees',()=>{
  const rows=[]; for(const p of ['Альфа','Аврора','Третий'])for(let i=0;i<30;i++)rows.push(row(p+i,p+i,p,50000+i*1000));
  for(const method of ['balanced','count','amount']){
    const a=app(rows,{method}), out=a.distribute(); assert.equal(out.ok,true);
    for(const l of out.breakdown){
      assert.ok(l.count>=29&&l.count<=31,method+' count '+l.count);
      assert.equal(l.ports.size,3);
      for(const n of l.ports.values()) assert.ok(n>=9&&n<=11,method+' portfolio '+n);
      assert.ok(Math.abs(l.sum-1935000)<100000,method+' sum '+l.sum);
    }
    assert.equal(a.exported().length,90);
  }
});
test('count-only quota uses multiple employees, mixes portfolios, never splits a group or exceeds cap',()=>{
  const rows=[row('a1','big','Альфа',100000),row('a2','big','Аврора',100000),row('a3','big','Аврора',100000)];
  for(let i=0;i<10;i++)rows.push(row('b'+i,'b'+i,'Альфа',90000),row('c'+i,'c'+i,'Аврора',60000));
  const a=app(rows,{method:'targets',employees:employees.map(e=>({...e,targetCount:4}))});
  const out=a.distribute();assert.equal(out.ok,true);
  for(const l of out.breakdown){assert.equal(l.count,4);assert.equal(l.ports.size,2);}
  assert.equal(out.noSlotCount,11);
  const r=a.state.rows;assert.equal(r[0].__employee,r[1].__employee);assert.equal(r[1].__employee,r[2].__employee);
});
test('oversize group stays entirely outside quotas; manual move transfers group or is rejected by cap',()=>{
  const rows=[row('a','d','Альфа',60000),row('b','d','Аврора',60000),row('c','e','Альфа',60000)];
  const a=app(rows,{method:'targets',employees:[{...employees[0],targetCount:1},{...employees[1],targetCount:1}]});
  const r=a.distribute();assert.equal(r.noSlotCount,2);assert.equal(a.state.rows[0].__employee,null);assert.equal(a.state.rows[1].__employee,null);
  const b=app(rows);b.distribute();
  assert.ok(b.reassignGroup(b.state.rows[0],'В'));assert.equal(b.state.rows[1].__employee,'В');
  const c=app(rows,{method:'targets',employees:[{...employees[0],targetCount:2},{...employees[1],targetCount:2}]});
  c.distribute(); const assigned=c.state.rows[0].__employee;
  assert.equal(c.reassignGroup(c.state.rows[0],assigned==='А'?'Б':'А'),false);
  assert.equal(c.state.rows[1].__employee,assigned);
});
test('missing identity and invalid debt are visible and never exported',()=>{
  const a=app([row('1','','Альфа',60000),row('2','d2','Альфа','ошибка'),row('3','d3','Альфа',60000)]);
  const r=a.distribute();assert.equal(r.unidentifiedCount,1);assert.equal(r.badDebtCount,1);assert.equal(a.exported().length,1);
  assert.match(a.elements.get('ds_bodyWrap').innerHTML,/Нет идентификатора должника/);
});
test('explicit filters persist across new data and missing columns or invalid range stop allocation',()=>{
  const a=app([row('1','d','Альфа',60000,'Новый')],{statusIncluded:['В работе']});assert.equal(a.distribute().excludedCount,1);
  const b=app([row('1','d','Альфа',60000)],{statusCol:'Несуществующая колонка'});assert.equal(b.distribute().ok,false);assert.equal(b.exported().length,0);
  const c=app([row('1','d','Альфа',60000)],{amountMin:100000,amountMax:50000});assert.equal(c.distribute().ok,false);assert.equal(c.exported().length,0);
  const d=app([row('1','d','Альфа',60000)],{debtorCol:'ID договора внутренний'});assert.equal(d.distribute().ok,false);
});
test('same FIO with distinct dates does not merge; same FIO normalized and same date stays together',()=>{
  const cols=[...headers,'Дата рождения'];
  const rows=[row('1','a','Альфа',60000),row('2','b','Аврора',80000),row('3','c','Альфа',70000)];
  rows.forEach((r,i)=>{r['ФИО']=i===1?'  тест   Ёлкин ':'Тест Елкин';r['Дата рождения']=i===2?'1980-01-01':'1990-01-01';});
  const a=app(rows,{debtorCol:'ФИО'},cols);assert.equal(a.state.birthCol,'Дата рождения');
  assert.equal(a.distribute().ok,true);assert.equal(a.state.groups.size,2);assert.equal(a.state.rows[0].__employee,a.state.rows[1].__employee);
});

const cedentHeaders=[...headers,'Наименование цедента'];
const cedentRow=(contract,debtor,portfolio,cedent,amount=60000,status='В работе')=>({...row(contract,debtor,portfolio,amount,status),'Наименование цедента':cedent});
test('existing settings auto-detect Наименование цедента without losing cession filter or adding restrictions',()=>{
  const a=app([cedentRow('1','d1','Альфа 1','Цедент А'),cedentRow('2','d2','Альфа 1','Цедент Б'),cedentRow('3','d3','Аврора 1','Цедент А')],{portfolioIncluded:['Альфа 1']},cedentHeaders);
  assert.equal(a.settings.cedentCol,'Наименование цедента');
  assert.equal(a.settings.cedentIncluded,null);
  assert.equal(a.settings.portfolioCol,'Наименование цессии в КСК');
  assert.equal(a.distribute().excludedCount,1);
  assert.equal(a.exported().length,2);
  assert.match(a.elements.get('ds_cedentPanel').innerHTML,/Цедент А/);
  assert.match(a.elements.get('ds_bodyWrap').innerHTML,/Баланс цедентов/);
});
test('cedent AND cession AND working status AND inclusive amount; debtor group stays intact',()=>{
  const rows=[
    cedentRow('1','d1','Альфа 1','Цедент А',50000),cedentRow('2','d1','Альфа 2','Цедент Б',100000),
    cedentRow('3','d1','Альфа 1','Цедент В'),cedentRow('4','d2','Аврора 1','Цедент А'),
    cedentRow('5','d3','Альфа 1','Цедент А',100001),cedentRow('6','d4','Альфа 1','Цедент А',60000,'Исполнено')
  ];
  const a=app(rows,{cedentCol:'Наименование цедента',cedentIncluded:['Цедент А','Цедент Б'],portfolioIncluded:['Альфа 1','Альфа 2'],statusIncluded:['В работе']},cedentHeaders);
  const out=a.distribute();assert.equal(out.ok,true);assert.equal(out.excludedCount,4);
  assert.equal(a.exported().length,2);assert.ok(a.state.rows[0].__employee);
  assert.equal(a.state.rows[0].__employee,a.state.rows[1].__employee);
  const assigned=a.state.rows[0].__employee;
  const newOwner=employees.find(e=>e.name!==assigned).name;
  assert.ok(a.reassignGroup(a.state.rows[0],newOwner));
  const l=a.recomputeBreakdown().breakdown.find(e=>e.name===newOwner);
  assert.equal(l.cedents.get('Цедент А'),1);assert.equal(l.cedents.get('Цедент Б'),1);
});
test('selected cedents survive saved settings and a new cedent is not implicitly admitted',()=>{
  const a=app([cedentRow('1','d1','Альфа 1','Цедент А'),cedentRow('2','d2','Альфа 1','Цедент Б')],{cedentCol:'Наименование цедента',cedentIncluded:['Цедент А']},cedentHeaders);
  assert.equal(a.distribute().excludedCount,1);
  const saved=JSON.parse(a.storage.get('settings'));
  const b=app([cedentRow('3','d3','Альфа 1','Цедент В')],saved,cedentHeaders);
  assert.equal(b.distribute().excludedCount,1);
  const c=app([row('1','d1','Альфа 1',60000)],saved,headers);
  assert.equal(c.distribute().ok,false);assert.equal(c.exported().length,0);
  const d=app([row('1','d1','Альфа 1',60000)]);
  assert.equal(d.settings.cedentCol,'');assert.equal(d.distribute().ok,true);
});
test('all modes balance cedents independently when one cedent has multiple cessions',()=>{
  const rows=[];
  for(const [p,c] of [['Альфа 1','Цедент А'],['Альфа 2','Цедент А'],['Аврора 1','Цедент Б']]){
    for(let i=0;i<30;i++)rows.push(cedentRow(p+i,p+i,p,c,50000+i*1000));
  }
  for(const method of ['balanced','count','amount']){
    const a=app(rows,{method},cedentHeaders), out=a.distribute();assert.equal(out.ok,true);
    for(const l of out.breakdown){
      assert.ok(l.count>=29&&l.count<=31,method+' count '+l.count);
      assert.equal(l.ports.size,3); assert.equal(l.cedents.size,2);
      assert.ok(l.cedents.get('Цедент А')>=18 && l.cedents.get('Цедент А')<=22);
      assert.ok(l.cedents.get('Цедент Б')>=9 && l.cedents.get('Цедент Б')<=11);
    }
  }
});
