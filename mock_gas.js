// In-memory Apps Script runtime (classes copied from test_code_gs_suite.js) for offline end-to-end tests.
const vm=require('vm'),fs=require('fs'),path=require('path');
class MockRange {
  constructor(sheet, row, col, numRows, numCols) {
    this.sheet = sheet;
    this.row = row;
    this.col = col;
    this.numRows = numRows || 1;
    this.numCols = numCols || 1;
  }

  getValues() {
    const res = [];
    for (let r = 0; r < this.numRows; r++) {
      const rowArr = [];
      for (let c = 0; c < this.numCols; c++) {
        const val = this.sheet.getCell(this.row + r, this.col + c);
        rowArr.push(val);
      }
      res.push(rowArr);
    }
    return res;
  }

  getValue() {
    return this.sheet.getCell(this.row, this.col);
  }

  setValues(vals) {
    for (let r = 0; r < vals.length; r++) {
      for (let c = 0; c < vals[r].length; c++) {
        this.sheet.setCell(this.row + r, this.col + c, vals[r][c]);
      }
    }
    return this;
  }

  setValue(val) {
    this.sheet.setCell(this.row, this.col, val);
    return this;
  }

  setNumberFormat(fmt) {
    return this;
  }
}

class MockSheet {
  constructor(name) {
    this.name = name;
    this.grid = [];
  }

  getName() { return this.name; }

  getCell(row, col) {
    const rIdx = row - 1;
    const cIdx = col - 1;
    if (!this.grid[rIdx]) return '';
    const v = this.grid[rIdx][cIdx];
    return v !== undefined ? v : '';
  }

  setCell(row, col, val) {
    const rIdx = row - 1;
    const cIdx = col - 1;
    while (this.grid.length <= rIdx) this.grid.push([]);
    while (this.grid[rIdx].length <= cIdx) this.grid[rIdx].push('');
    this.grid[rIdx][cIdx] = val;
  }

  getLastRow() {
    return this.grid.length;
  }

  getLastColumn() {
    let max = 0;
    for (let r of this.grid) {
      if (r.length > max) max = r.length;
    }
    return max;
  }

  getRange(row, col, numRows, numCols) {
    return new MockRange(this, row, col, numRows || 1, numCols || 1);
  }

  appendRow(rowVals) {
    const r = [...rowVals];
    this.grid.push(r);
  }

  deleteRow(rowNo) {
    if (rowNo >= 1 && rowNo <= this.grid.length) this.grid.splice(rowNo - 1, 1);
  }

  setFrozenRows(n) {}
}

class MockSpreadsheet {
  constructor() {
    this.sheets = {};
    this.id = 'MOCK_SPREADSHEET_ID';
    this.name = 'Mock Spreadsheet';
  }

  getId() { return this.id; }
  getName() { return this.name; }

  getSheets() {
    return Object.values(this.sheets);
  }

  getSheetByName(name) {
    return this.sheets[name] || null;
  }

  getSpreadsheetTimeZone() {
    return this.tz || 'Asia/Kolkata';
  }

  insertSheet(name) {
    if (!this.sheets[name]) {
      this.sheets[name] = new MockSheet(name);
    }
    return this.sheets[name];
  }
}

class MockLock {
  constructor() {
    this.locked = false;
  }
  waitLock(ms) {
    this.locked = true;
    return true;
  }
  tryLock(ms) {
    if (this.locked) return false;
    this.locked = true;
    return true;
  }
  releaseLock() {
    this.locked = false;
    return true;
  }
}


function makeEnv(files){
  const ss=new MockSpreadsheet(), lock=new MockLock(), props={ ADMIN_KEY: 'TEST_ROTATED_ADMIN_KEY' },
    /* fetchCode / fetchRaw let a test simulate a non-2xx or unreadable reply from an
       outside API. Defaults keep the old behaviour: HTTP 200 with fetchReply as JSON. */
    state={fetches:[],fetchReply:null,fetchCode:200,fetchRaw:null,triggers:[],logs:[]};
  const sb={SpreadsheetApp:{getActiveSpreadsheet:()=>ss},LockService:{getScriptLock:()=>lock},
    PropertiesService:{getScriptProperties:()=>({getProperty:k=>(k in props?props[k]:null),setProperty:(k,v)=>{props[k]=v;},deleteProperty:(k)=>{delete props[k];}})},
    UrlFetchApp:{fetch:(u,o)=>{state.fetches.push({u,o});return {
      getResponseCode:()=>state.fetchCode,
      getContentText:()=>(state.fetchRaw!==null&&state.fetchRaw!==undefined?state.fetchRaw:JSON.stringify(state.fetchReply))
    };}},
    Logger:{log:m=>{state.logs.push(typeof m==='string'?m:JSON.stringify(m));}},
    ScriptApp:{getProjectTriggers:()=>state.triggers,newTrigger:fn=>({h:fn,n:null,timeBased(){return this;},everyHours(n){this.n=n;return this;},create(){const t=this;state.triggers.push({getHandlerFunction:()=>t.h,getIntervalHours:()=>t.n});}}),deleteTrigger(t){const i=state.triggers.indexOf(t);if(i>=0)state.triggers.splice(i,1);}},
    Session:{getScriptTimeZone:()=>'Asia/Kolkata'},
    ContentService:{MimeType:{JSON:'application/json'},createTextOutput:s=>({setMimeType:()=>({getContent:()=>s})})},
    Utilities:{formatDate:(d, tz, fmt)=>{const p=n=>String(n).padStart(2,'0');if(fmt==='h:mm a'){const h24=d.getHours(),ap=h24>=12?'PM':'AM',h12=h24%12||12;return `${h12}:${p(d.getMinutes())} ${ap}`;}if(fmt==='yyMMddHHmmss'){return `${String(d.getFullYear()).slice(-2)}${p(d.getMonth()+1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;}return `${d.getFullYear()}-${p(d.getMonth()+1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;}},
    console,Date,JSON,Math,String,Number,Array,Object,RegExp,parseInt,parseFloat,isNaN};
  vm.createContext(sb);
  for(const f of files) vm.runInContext(fs.readFileSync(path.resolve(__dirname,f),'utf8'),sb);
  const get=(fn,params,key)=>JSON.parse(sb.doGet({parameter:Object.assign({fn,key:key===undefined?props.ADMIN_KEY:key},params||{})}).getContent());
  const post=o=>JSON.parse(sb.doPost({postData:{contents:JSON.stringify(o)}}).getContent());
  const sheet=n=>ss.getSheetByName(n);
  const seed=(n,objs)=>{const sh=sb.ensureSheet_(ss,n);const head=sb.headers_(sh);objs.forEach(o=>sh.appendRow(head.map(h=>o[h]!==undefined?o[h]:'')));};
  const rows=n=>sb.rows_(n);
  return {sb,ss,props,state,get,post,sheet,seed,rows,ensure:n=>sb.ensureSheet_(ss,n)};
}
module.exports={makeEnv};
