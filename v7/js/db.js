/* 捷運施工查驗系統 - 共用資料層 (IndexedDB) + 示範資料 + 業務規則
 * 後台 (admin.html) 與現場作業 (field.html) 共用同一個 IndexedDB，
 * 任一頁寫入後會透過 BroadcastChannel 通知另一頁重新載入。
 */
(function () {
  'use strict';
  const DB_NAME = 'mrt-qms-v7', DB_VER = 1;
  const STORES = ['tenders', 'subworks', 'templates', 'selfChecks', 'requests', 'spotChecks', 'defects', 'docs', 'users', 'meta'];
  const H = 3600e3, D = 24 * H;
  const LINKED = { '5-4': '導溝施工自主檢查表', '5-6': '鋼筋籠自主檢查表', '5-7': '穩定液自主檢查紀錄表', '5-8': '連續壁超音波檢測紀錄表', '5-9': '連續壁混凝土灌漿紀錄表' };
  const JUDGE = { ok: '○ 合格', ng: '╳ 缺失', na: '╱ 無此項' };
  const STAGES = { pre: '施工前', during: '施工中', post: '施工後' };
  // 階段可依表單自訂（例：挖掘前／挖掘中／挖掘後），未設定時用預設的施工前／中／後
  const DEF_STAGES = [{ key: 'pre', name: '施工前' }, { key: 'during', name: '施工中' }, { key: 'post', name: '施工後' }];
  const stagesOf = tpl => (tpl && tpl.stages && tpl.stages.length ? tpl.stages : DEF_STAGES);
  const stageName = (tpl, key) => (stagesOf(tpl).find(s => s.key === key) || {}).name || STAGES[key] || key;
  const DEFAULT_PARAMS = { id: 'params', holdAdvanceHours: 24, replyHours: 8, photoMaxKB: 400, defectDueDays: 7 };

  /* ---------- IndexedDB 基礎 ---------- */
  let dbp = null;
  function open() {
    if (dbp) return dbp;
    dbp = new Promise((res, rej) => {
      const r = indexedDB.open(DB_NAME, DB_VER);
      r.onupgradeneeded = () => { const db = r.result; STORES.forEach(s => { if (!db.objectStoreNames.contains(s)) db.createObjectStore(s, { keyPath: 'id' }); }); };
      r.onsuccess = () => { const db = r.result; db.onclose = () => { dbp = null; }; db.onversionchange = () => { db.close(); dbp = null; }; res(db); };
      r.onerror = () => { dbp = null; rej(r.error); };
    });
    return dbp;
  }
  // iOS Safari 切到背景後常中斷 IndexedDB 連線：遇到連線錯誤時重新開啟並重試一次
  const lost = e => !!e && /InvalidStateError|UnknownError|TransactionInactiveError/.test(e.name) || /connection/i.test((e && e.message) || '');
  function tx(store, mode, fn) {
    return txOnce(store, mode, fn).catch(e => { if (!lost(e)) throw e; dbp = null; return txOnce(store, mode, fn); });
  }
  function txOnce(store, mode, fn) {
    return open().then(db => new Promise((res, rej) => {
      const t = db.transaction(store, mode); let out;
      const req = fn(t.objectStore(store));
      if (req) req.onsuccess = () => { out = req.result; };
      t.oncomplete = () => res(out); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error);
    }));
  }
  const clone = o => JSON.parse(JSON.stringify(o));
  let bc = null; try { bc = new BroadcastChannel('mrt-qms-v7'); } catch (e) { /* ignore */ }
  const listeners = [];
  if (bc) bc.onmessage = () => listeners.forEach(f => f());
  function notify() { if (bc) bc.postMessage('change'); }
  const all = s => tx(s, 'readonly', st => st.getAll());
  const get = (s, id) => tx(s, 'readonly', st => st.get(id));
  /* ---------- 待上傳佇列（現場作業專用）：現場寫入的紀錄先留在本機，記入佇列，連線後再上傳；雛型沒有後端，上傳為模擬 ---------- */
  const OUT_STORES = new Set(['selfChecks', 'spotChecks', 'requests', 'defects']), outFns = [];
  let outTrack = false, outbox = {}, outTimer = null;
  const outLabel = (s, o) => s === 'selfChecks' ? `自主檢查表 表${o.templateCode} ${o.templateName}${o.unit ? '（' + o.unit + '）' : ''}` : s === 'spotChecks' ? `抽查紀錄表 ${o.title || o.templateName}${o.unit ? '（' + o.unit + '）' : ''}` : s === 'defects' ? `缺失單 ${o.id} ${o.title}` : `會驗申請 ${o.id} ${o.title}`;
  function outSave() { clearTimeout(outTimer); outTimer = setTimeout(() => tx('meta', 'readwrite', st => st.put({ id: 'outbox', items: clone(outbox) })), 150); outFns.forEach(f => f()); }
  function outMark(s, o, id, gone) { if (!outTrack || !OUT_STORES.has(s)) return; outbox[s + ':' + id] = { key: s + ':' + id, store: s, id, at: Date.now(), gone: !!gone, label: o ? outLabel(s, o) : (outbox[s + ':' + id] || {}).label || id }; outSave(); }
  async function trackOutbox() { const m = await get('meta', 'outbox'); outbox = (m && m.items) || {}; outTrack = true; outFns.forEach(f => f()); }
  const getOutbox = () => Object.values(outbox).sort((a, b) => b.at - a.at);
  function clearOutbox(key, at) { const x = outbox[key]; if (x && (at == null || x.at === at)) { delete outbox[key]; outSave(); } }
  const resetOutbox = () => { outbox = {}; outSave(); };
  const put = (s, o) => tx(s, 'readwrite', st => st.put(clone(o))).then(() => { outMark(s, o, o.id); notify(); return o; });
  const del = (s, id) => tx(s, 'readwrite', st => st.delete(id)).then(() => { outMark(s, null, id, true); notify(); });
  async function clearAll() { for (const s of STORES) await tx(s, 'readwrite', st => st.clear()); }
  async function putMany(s, arr) { for (const o of arr) await tx(s, 'readwrite', st => st.put(clone(o))); }

  /* ---------- 小工具 ---------- */
  const pad = (n, l = 2) => String(n).padStart(l, '0');
  function fmtDT(ts) { if (!ts) return '—'; const d = new Date(ts); return `${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`; }
  function fmtD(ts) { if (!ts) return '—'; const d = new Date(ts); return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())}`; }
  function fmtFull(ts) { const d = new Date(ts); return `${fmtD(ts)} ${pad(d.getHours())}:${pad(d.getMinutes())}`; }
  function toLocalInput(ts) { const d = new Date(ts); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`; }
  function fromLocalInput(s) { return s ? new Date(s).getTime() : 0; }
  function nextHour(offsetH) { const d = new Date(Date.now() + offsetH * H); d.setMinutes(0, 0, 0); return d.getTime(); }
  function atDay(offsetDays, h, m) { const d = new Date(); d.setDate(d.getDate() + offsetDays); d.setHours(h, m || 0, 0, 0); return d.getTime(); }
  function relTime(ts, now = Date.now()) {
    const diff = ts - now, a = Math.abs(diff), h = Math.floor(a / H), m = Math.floor((a % H) / 60000);
    const s = h >= 24 ? `${Math.floor(h / 24)} 天` : h > 0 ? `${h} 小時` : `${m} 分`;
    return diff < 0 ? { late: true, text: `逾時 ${s}` } : { late: false, text: `剩 ${s}`, soon: diff < 3 * H };
  }
  function uid(p) { return p + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }
  async function hashOf(obj) {
    const text = JSON.stringify(obj);
    try {
      const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
      return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
    } catch (e) { let h = 5381; for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) >>> 0; return 'x' + h.toString(16); }
  }

  /* ---------- 檢查項目規則 ---------- */
  function stageItems(tpl, stage) { return tpl.items.filter(i => i.stage === stage); }
  function stageDone(sc, tpl, stage) { return stageItems(tpl, stage).every(i => sc.answers[i.no] && sc.answers[i.no].judge); }
  // 鎖定原因：前一階段未完成 / 前面有停留點尚未放行
  function lockReason(sc, tpl, item) {
    const order = stagesOf(tpl).map(s => s.key);
    const si = order.indexOf(item.stage);
    for (let k = 0; k < si; k++) if (!stageDone(sc, tpl, order[k])) return `請先完成${stageName(tpl, order[k])}項目`;
    const blocker = tpl.items.find(i => i.hold && i.no < item.no && (sc.answers[i.no] || {}).judge !== 'na' && (sc.hold[i.no] || {}).state !== 'passed');
    if (blocker) return (sc.answers[blocker.no] || {}).judge === 'ng' ? `待 ☆${blocker.name} 缺失改善、重新判定並經監造放行` : `待 ☆${blocker.name} 監造放行`;
    return null;
  }
  const holdState = (sc, no) => (sc.hold[no] || { state: 'none' }).state;
  const HOLD_TEXT = { none: '未申請', applied: '待回覆', scheduled: '已排定', passed: '已合格放行', failed: '不合格', rejected: '已退回' };
  const REQ_TEXT = { pending: '待回覆', scheduled: '已排定', inspecting: '檢驗中', passed: '合格放行', failed: '不合格', rejected: '已退回' };

  /* ---------- 示範資料 ---------- */
  const I = (no, stage, name, std, o = {}) => Object.assign({ no, stage, name, std, type: 'option', hold: false, photo: false, linked: '' }, o);

  // 表單內容依「施工自主檢查表」紙本：實際檢查情形（敘述檢查值）= 預設文字 defText，現場填入數值
  const T = (no, stage, name, std, defText, o = {}) => I(no, stage, name, std, Object.assign({ type: 'text', defText }, o));
  function items54() {
    return [
      T(1, 'pre', '測量放樣', '依施工圖導牆偏差≦4mm/m', '實測值:'),
      T(2, 'pre', '地下管線位置確認', '現場管線試挖調查確認', '現場   有  /  無   管線', { hold: true }),
      T(3, 'during', '導溝牆鋼筋', '垂直筋:D16@15cm\n水平筋:D16@20cm', '垂直筋:D16@      cm\n水平筋:D16@      cm', { hold: true }),
      T(4, 'during', '導溝寬度', 'DW≦實測值≦DW+5cm\n(DW=100cm)', '實測值:           cm'),
      T(5, 'during', '導溝深度', 'H≧200cm', '實測值:           cm'),
      T(6, 'during', '導溝牆寬度', '≧25cm', '實測值:           cm'),
      T(7, 'during', '垂直精度', '垂直度≦4mm/m', '實測值:           mm/m'),
      T(8, 'during', '保護層', '≧10cm', '實測值:           cm'),
      T(9, 'during', '導溝鋪面預留筋', '預留筋D16@20cm', '預留筋D    @      cm', { hold: true }),
      T(10, 'during', '高程檢測', 'EL：       m', 'EL：       m'),
      T(11, 'during', '混凝土澆置', '混凝土強度:210kgf/cm2，內外導溝依高程分段澆置\n□坍度:17±4cm\n□溫度:≦32℃\n□氯離子≦0.15kg/m3\n□濕篩是否正常', '混凝土強度:     kgf/cm2\n□坍度:      cm\n□溫度:      ℃\n□氯離子:    kg/m3\n□濕篩  是  /  否 正常', { hold: true }),
      T(12, 'post', '場地清理', '無雜物', '  有  /  無   雜物'),
      T(13, 'post', '導溝內牆面平整度', '無隆起、凹陷', '  有  /  無   隆起、凹陷'),
      T(14, 'post', '回撐', '木支撐@2m(水平)上下排交錯', '木支撐間距：         m', { hold: true }),
      T(15, 'post', '開口安衛措施', '護欄、鐵板或核可材料覆蓋', '  有  /  無   覆蓋', { hold: true, photo: true })
    ];
  }
  // 連續壁抽查表的預設計價欄位（可在表單範本自行修改或刪除）
  const defCalc = () => [{ key: 'thickness', label: '單元厚度', unit: 'm' }, { key: 'length', label: '單元長度', unit: 'm' }, { key: 'depth', label: '計價深度', unit: 'm' }, { key: 'area', label: '計價面積', unit: 'm²' }];
  function items55() {
    return [
      I(1, 'pre', '導溝施作', '詳導溝施工自主檢查表', { type: 'linked', linked: '5-4' }),
      T(2, 'pre', '單元位置', '放樣於導溝面上，詳施工圖', '單元長度             m\n導溝高程EL=         m', { photo: true }),
      I(3, 'pre', '鋼筋籠製作', '詳鋼筋籠施工自主檢查表', { type: 'linked', linked: '5-6' }),
      T(4, 'pre', '穩定液液面高度控制', '不低於內導溝面下\n(GL-0.5m ± 5cm)', '穩定液面高程：        m'),
      T(5, 'during', '開挖寬度及深度', '1.寬度100±5cm\n2.不得超過設計深度50cm', '1.寬度:               cm\n2.開挖深度:            m'),
      T(6, 'during', '端鈑處理（公單元、公母單元）', '先施作單元端部鋼刷清除汙泥與雜物', '汙泥與雜物  已 / 未 清除', { photo: true }),
      T(7, 'during', '溝底沉泥清除及深度確認', '實際深度 ≥ 設計深度\n□S1：溝底EL=98.5\n□S2：溝底EL=96.0\n□S3：溝底EL=101.0', '□S1:溝底EL=\n□S2:溝底EL=\n□S3:溝底EL='),
      T(8, 'during', '垂直度（超音波檢測）', '≦1/300', '實測值：', { hold: true, photo: true }),
      I(9, 'during', '穩定液檢測（澆置混凝土前）', '詳連續壁穩定液自主檢查紀錄表', { type: 'linked', linked: '5-7', hold: true }),
      T(10, 'during', '鋼筋籠吊放高程及位置確認', '壁體垂直方向偏差:25mm\n其他方向:75mm\n鋼筋籠頂高程EL:122.9m', '垂直方向偏差:          mm\n其他方向:              mm\n鋼筋籠頂高程EL:        m', { hold: true, photo: true }),
      T(11, 'during', '特密管安裝', '1.出口端低於混凝土面1.5m\n2.特密管長度符合開挖深度\n3.壓送橡皮管\n4.特密管間距要求≦300cm', '1.出口端低於混凝土面     m\n2.特密管長度:\n3. 有  /  無  壓送橡皮管\n4.特密管間距            cm', { hold: true }),
      T(12, 'during', '混凝土試體取樣', "1. fc’≧250kgf/cm2\n2.溫度≦32℃\n3.坍度19±4.0cm\n4.氯離子含量<0.15kg/m3\n5.濕篩是否正常\n6.各特密管應平均搗灌", "1. fc’               kgf/cm2\n2.溫度                  ℃\n3.坍度                 cm\n4.氯離子含量         kg/m3\n5.濕篩正常：   是  /  否\n6.  有  /  未  平均搗灌", { hold: true }),
      T(13, 'during', '端鈑外回填碎石（母單元、公母單元）', '碎石回填2m', '碎石回填：            m'),
      I(14, 'during', '混凝土澆置紀錄', '詳連續壁混凝土灌漿紀錄表', { type: 'linked', linked: '5-9' }),
      T(15, 'post', '場地清理', '是否清理完成', '  已  /  未  完成清理'),
      T(16, 'post', '開口安衛措施', '護欄、鐵板或核可材料覆蓋', '  有  /  無   覆蓋', { hold: true, photo: true })
    ];
  }
  function mini(id, subworkId, kind, code, name, n, extra) {
    const its = [];
    for (let i = 1; i <= n; i++) its.push(I(i, i === 1 ? 'pre' : i < n ? 'during' : 'post', `${name} 檢查項目 ${i}`, '依施工圖及規範', {}));
    return Object.assign({ id, tenderId: 'T671', subworkId, kind, code, name, version: 1, status: 'published', source: 'CF671-PL-0032', fillMode: 'online', items: its, used: 0 }, extra || {});
  }

  // 空白 PDF 範本（離線填寫）：items 為空，檔案存於 pdf 欄位
  function dataUrlSize(u) { return Math.round((u.length - u.indexOf(',') - 1) * 0.75); }
  function pdfTpl(id, subworkId, kind, code, name, file) {
    const data = (window.SAMPLE_PDFS || {})[file] || '';
    return { id, tenderId: 'T671', subworkId, kind, code, name, version: 1, status: 'published', source: '空白範本 PDF', fillMode: 'pdf', pdf: data ? { name: file, size: dataUrlSize(data), data, at: Date.now() } : null, items: [], used: 0 };
  }
  function pdfBlobUrl(dataUrl) {
    if (!dataUrl) return '';
    const i = dataUrl.indexOf(','), bin = atob(dataUrl.slice(i + 1)), buf = new Uint8Array(bin.length);
    for (let k = 0; k < bin.length; k++) buf[k] = bin.charCodeAt(k);
    return URL.createObjectURL(new Blob([buf], { type: 'application/pdf' }));
  }
  function downloadPdf(f) { const u = pdfBlobUrl(f.data), a = document.createElement('a'); a.href = u; a.download = f.name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(u), 3000); }
  function fileToDataUrl(file) { return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(file); }); }
  // 任意檔案（參考文件）：data URL → Blob，保留原始檔案類型
  function fileBlobUrl(dataUrl) {
    if (!dataUrl) return ''; const i = dataUrl.indexOf(','), mime = (dataUrl.slice(5, i).split(';')[0]) || 'application/octet-stream', bin = atob(dataUrl.slice(i + 1)), buf = new Uint8Array(bin.length);
    for (let k = 0; k < bin.length; k++) buf[k] = bin.charCodeAt(k);
    return URL.createObjectURL(new Blob([buf], { type: mime }));
  }
  function downloadAny(f) { const u = fileBlobUrl(f.data), a = document.createElement('a'); a.href = u; a.download = f.name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(u), 3000); }
  function openAny(f) { const u = fileBlobUrl(f.data); window.open(u, '_blank'); setTimeout(() => URL.revokeObjectURL(u), 60000); }
  const canPreview = f => !!f && /^data:(application\/pdf|image\/)/.test(f.data || '');
  function fmtSize(n) { return n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB'; }

  function buildSeed() {
    const now = Date.now();
    const out = { tenders: [], subworks: [], templates: [], selfChecks: [], requests: [], spotChecks: [], defects: [], docs: [], users: [], meta: [] };
    // 標案：與標案管理系統（ProjBase）真實資料一致
    out.tenders.push(Object.assign(tenderFromProj(SEED_PROJ.CF671, SEED_PROJ.CF670A), { id: 'T671', members: 6, addedAt: 0 }), Object.assign(tenderFromProj(SEED_PROJ.CF624H, SEED_PROJ.CF670A), { id: 'T624', members: 4, addedAt: 0 }));
    const sw = [['一', '鋼板樁工程', 296, 'M'], ['二', '開挖支撐工程', 1, '式'], ['三', '車站開挖祛水系統', 1, '式'], ['四', '構造物回填工程', 19470, 'M3'], ['五', '連續壁工程', 15550, 'M2'], ['六', '鑽掘混凝土基樁工程', 6315, 'M'], ['七', '營建剩餘資源處理工程', 192575, 'M3'], ['八', '模板組立工程', 93026, 'M2'], ['九', '鋼筋工程', 11038, 'T'], ['十', '預拌混凝土工程', 50299, 'M3'], ['十一', '接地系統工程', 1, '式'], ['十二', '政大宿舍拆除工程', 1, '式'], ['十三', '舊廣路銅橋橋新建（含拆除）工程', 1, '式'], ['十四', '臨時排水工程', 1, '式'], ['十五', '地下調查工程', 1, '式']];
    sw.forEach((s, i) => out.subworks.push({ id: 'S671-' + (i + 1), tenderId: 'T671', no: s[0], name: s[1], qty: s[2], unit: s[3], status: '施工中', order: i }));
    [['隧道（地下）工程', 4], ['車站工程', 23]].forEach((s, i) => out.subworks.push({ id: 'S624-' + (i + 1), tenderId: 'T624', no: ['一', '二'][i], name: s[0], qty: 1, unit: '式', status: '施工中', order: i }));

    // 範本
    const t55 = { id: 'TP-5-5', tenderId: 'T671', subworkId: 'S671-5', kind: 'self', code: '5-5', name: '連續壁施工自主檢查表', version: 1, status: 'published', source: 'CF671-PL-0032 Y01站連續壁工計畫書 第5章 品質管理（p.5-10~5-11）', fillMode: 'online', items: items55(), used: 0 };
    const spotItems = items55().map(i => { i.srcNo = i.no; i.hold = [4, 8, 9, 10, 11, 12, 16].includes(i.no); return i; });
    const tSpot = { id: 'TP-SP-1', tenderId: 'T671', subworkId: 'S671-5', kind: 'spot', code: 'SP-5', name: '連續壁施工品質抽查記錄表', version: 1, status: 'published', source: 'CF671-PL-0032 連續壁工計畫書 p.5-20~5-21', pairedSelf: 'TP-5-5', fillMode: 'online', items: spotItems, used: 0, calcFields: defCalc() };
    out.templates.push(t55, tSpot);
    out.templates.push(Object.assign(mini('TP-5-4', 'S671-5', 'self', '5-4', '導溝施工自主檢查表', 1), { items: items54(), source: 'CF671-PL-0032 Y01站連續壁工計畫書 第5章 品質管理' }), mini('TP-5-6', 'S671-5', 'self', '5-6', '鋼筋籠自主檢查表', 6), pdfTpl('TP-5-7', 'S671-5', 'self', '5-7', '穩定液自主檢查紀錄表', '穩定液自主檢查紀錄表_空白範本.pdf'), mini('TP-5-8', 'S671-5', 'self', '5-8', '連續壁超音波檢測紀錄表', 4), mini('TP-5-9', 'S671-5', 'self', '5-9', '連續壁混凝土灌漿紀錄表', 4));
    out.templates.push(mini('TP-SP-2', 'S671-5', 'spot', 'SP-6', '連續壁鋼筋籠施工品質抽查記錄表', 5), pdfTpl('TP-SP-3', 'S671-5', 'spot', 'SP-7', '連續壁穩定液施工品質抽查記錄表', '連續壁穩定液施工品質抽查記錄表_空白範本.pdf'), mini('TP-SP-0', 'S671-5', 'spot', 'SP-4', '導溝施工品質抽查記錄表', 5));
    [[1, '鋼板樁'], [2, '開挖支撐'], [6, '鑽掘混凝土基樁'], [8, '模板組立'], [9, '鋼筋'], [10, '預拌混凝土']].forEach(([n, nm]) => out.templates.push(mini('TP-S' + n, 'S671-' + n, 'self', '1-' + n, nm + '自主檢查表', 4)));

    // v5：表單範本審查流程（review：draft 編輯中／submitted 送審中／locked 已定版）
    // 示範資料一律為已定版 v1；另做 2 張「v2 編輯中、v1 已定版」（鋼板樁、鋼筋）與 1 張「送審中」（模板組立），方便示範送審、定版、解除鎖定
    out.templates.forEach(t => { t.review = 'locked'; t.reviewLog = [{ at: now - 30 * D, act: '核定', by: '王世章', note: '初版核定定版', ver: 1 }]; });
    ['TP-S1', 'TP-S9'].forEach(id => {
      const o = out.templates.find(t => t.id === id), n = clone(o);
      o.status = 'superseded'; n.id = id + '-v2'; n.version = 2; n.status = 'published'; n.review = 'draft';
      n.reviewLog = o.reviewLog.concat({ at: now - 3 * D, act: '解除鎖定', by: '王世章', note: '施工計畫書改版，請廠商修正檢查項目', ver: 1 });
      n.items.push(I(n.items.length + 1, 'post', '改版新增檢查項目', '依計畫書第 2 版', {}));
      out.templates.push(n);
    });
    { const t = out.templates.find(x => x.id === 'TP-S8'); t.review = 'submitted'; t.reviewLog.push({ at: now - 1 * D, act: '送審', by: '示範品管', note: '請工務所審核', ver: 1 }); }

    // 參考文件
    [['CF671-PL-0032', 'Y01 站連續壁工計畫書', '第5章 品質管理（p.5-10~5-21）'], ['CF671-DW-0101', '連續壁施工圖', 'Y01 站 單元配置'], ['CF671-SP-0005', '施工規範 03310 混凝土', '坍度、溫度及試體規定'], ['CF671-SP-0007', '施工規範 02450 連續壁', '垂直度及穩定液管理']].forEach(d => out.docs.push({ id: d[0], code: d[0], name: d[1], note: d[2], projKey: 'CF670A' }));
    out.users.push(...SEED_USERS.map(u => Object.assign({}, u, USER_EXTRA[u.id] || {})));
    out.meta.push(clone(DEFAULT_PARAMS), { id: 'counter', req: 0, sc: 0, defect: 0, spot: 0 });

    // 自主檢查、停留點會驗、抽查紀錄、缺失追蹤不放示範資料，由使用者實際操作產生
    return out;
  }

  /* ---------- 標案（來源：標案管理系統 ProjBase） ---------- */
  const STEP_TEXT = { A: '未開工', B: '施工中', C: '驗收中', D: '保固', E: '結案', F: '仲裁中', Z: '解約' };
  const PROJ_TYPE_TEXT = { '區': '區段標', '子': '子標', '單': '單一標' };
  // 後台身份（部門）：部門代碼對應 ProjBase 的 WORK_SECTION_ID
  // v4 全局上線：有標案管理系統資料時（後台），列出全部工務單位；沒有時（現場作業）先用預設，載入標案後由 setDepts 補齊
  const DEPTS = [{ id: '2J', name: '二區工程處土十所' }, { id: '2B', name: '二區工程處土十一所' }, { id: '2F', name: '二區工程處水環二所' }];
  function setDepts(list) {
    const m = new Map(DEPTS.map(x => [x.id, x]));
    (list || []).forEach(x => { if (x && x.id && !m.has(x.id)) m.set(x.id, { id: x.id, name: x.name || x.id }); });
    DEPTS.splice(0, DEPTS.length, ...[...m.values()].sort((a, b) => a.name.localeCompare(b.name, 'zh-Hant') || a.id.localeCompare(b.id)));
  }
  if (typeof window !== 'undefined' && Array.isArray(window.QMS_PROJBASE)) {
    const seen = new Map(); window.QMS_PROJBASE.forEach(r => { if (r.WORK_SECTION_ID && !seen.has(r.WORK_SECTION_ID)) seen.set(r.WORK_SECTION_ID, { id: r.WORK_SECTION_ID, name: (r.WORK_SECTION_NAME || r.WORK_SECTION_ID).trim() }); });
    setDepts([...seen.values()]);
  }
  const rocDate = v => /^\d{7}$/.test(v || '') ? `${v.slice(0, 3)}/${v.slice(3, 5)}/${v.slice(5)}` : '';
  const office = name => { const m = String(name || '').match(/^(.*?工程處)/); return '臺北市政府捷運工程局' + (m ? m[1] : ''); };
  // 由 ProjBase 資料列建立系統內的標案（子標需帶入上層區段標）
  function tenderFromProj(r, up) {
    return { id: 'T-' + r.PROJ_ID, code: r.PROJ_ID, name: r.PROJ_NAME_C, type: r.PROJ_TYPE, parentCode: up ? up.PROJ_ID : '', parentName: up ? up.PROJ_NAME_C : '', parentSectionId: up ? up.WORK_SECTION_ID : '',
      contId: r.CONT_ID || '', line: lineOf(r).map(x => x.nm).join('、') || r.LINE_NM || '', lines: lineOf(r), contractor: (r.CONT_COMP_NAME_C || '').trim(), sectionId: r.WORK_SECTION_ID || '', sectionName: r.WORK_SECTION_NAME || '', supervisor: office(r.WORK_SECTION_NAME),
      site: String(r.WORK_LOCA || '').replace(/\s+/g, ' ').trim(), start: rocDate(r.ACTU_STAR_DATE), end: rocDate(r.PLAN_FINI_DATE), amount: r.CONT_AMT_NT || 0, step: r.STEP_TYPE || '', status: STEP_TEXT[r.STEP_TYPE] || '—', desc: '', members: 0, src: 'projbase', addedAt: Date.now() };
  }
  // 線別（捷運局公用 API /API/PUB/EM/DortsLines）：代碼 → 名稱；順序比照 LINE_SQNC（其餘依代碼）
  const LINE_NAMES = { E: '萬大線第一期', 2: '信義東延段', 3: '環狀線南環及北環', 5: '萬大線第二期', Q: '環狀線第一階段', S: '民生汐止線', J: '台中烏日文心北屯線', G: '松山線', Z: '代辦工程', X: '重置工程', 1: '土城線延伸頂埔段', 4: '環狀線東環', A: '桃園國際機場線', B: '內湖線', C: '中和線', D: '土城線', F: '桃園捷運', H: '新店線', I: '南北線', K: '新莊線', L: '蘆洲線', M: '木柵線', N: '南港線', P: '板橋線', R: '信義線', T: '淡水線', U: '南港東延段' };
  const LINE_ORDER = Object.keys(LINE_NAMES);
  // 標案的 LINE_CD 可能含多條線（以逗號、頓號、分號、斜線或空白分隔）→ 跨線
  const lineOf = r => { const cds = String(r.LINE_CD || '').split(/[,，、;；\/\s　]+/).filter(Boolean); return cds.map(cd => ({ cd, nm: LINE_NAMES[cd] || (cds.length === 1 ? r.LINE_NM : '') || cd })); };
  let _pbMap = null;
  // 系統內標案的線別：新加入的標案有 lines；舊資料依標案管理系統資料補
  function tLines(t) {
    if (t && t.lines && t.lines.length) return t.lines;
    if (!_pbMap) _pbMap = new Map((window.QMS_PROJBASE || []).map(r => [r.PROJ_ID, r]));
    const r = t && _pbMap.get(t.code);
    return r ? lineOf(r) : (t && t.line ? [{ cd: t.line, nm: t.line }] : []);
  }
  // 畫面用的短名稱：去掉共同前綴「臺北都會區大眾捷運系統」與「…區段標-」
  function tLabel(t) { if (!t) return ''; const n0 = String(t.name || ''); let n = n0.replace(/^臺北都會區大眾捷運系統/, '').replace(/^.*?區段標\s*[-－]?\s*/, '').replace(new RegExp('^' + String(t.code || '#').replace(/[^\w]/g, '') + '(施工標|標)?\\s*[-－]?\\s*'), '').trim(); return `${t.code} ${n || n0}`.trim(); }
  // 區段標／單一標鍵值：子標取上層區段標，單一標取本身標號
  // 標案排序：區段標群組（有區段標者在前，依區段標代號）→ 同群組依「標案架構」拖曳順序(order)→ 代號
  function sortTenders(list) {
    return (list || []).slice().sort((a, b) => { const ka = a.parentCode || '', kb = b.parentCode || '';
      return (ka ? 0 : 1) - (kb ? 0 : 1) || ka.localeCompare(kb) || (a.order == null ? 1e9 : a.order) - (b.order == null ? 1e9 : b.order) || String(a.code).localeCompare(String(b.code)); });
  }
  const projKey = t => t ? (t.parentCode || t.code || '') : '';
  function projOptions(tenders) { const m = new Map(); (tenders || []).slice().sort((a, b) => projKey(a).localeCompare(projKey(b))).forEach(t => { const k = projKey(t); if (k && !m.has(k)) m.set(k, { v: k, l: `${k} ${t.parentCode ? '區段標' : '單一標'}`, name: t.parentCode ? t.parentName : t.name }); }); return [...m.values()]; }
  // 部門可見：標案本身或其區段標屬於該部門
  const tenderInDept = (t, dept) => !dept || t.sectionId === dept || t.parentSectionId === dept;
  const SEED_PROJ = {
    CF670A: { PROJ_TYPE: '區', PROJ_ID: 'CF670A', PROJ_NAME_C: '臺北都會區大眾捷運系統環狀線南環段CF670A區段標工程', CONT_ID: 'E1366-1122006-000', LINE_NM: '環狀線南環及北環', CONT_AMT_NT: 8838099353, ACTU_STAR_DATE: '1120613', PLAN_FINI_DATE: '1220710', WORK_LOCA: '臺北市文山區新光路2段經秀明路2段至木新路', WORK_SECTION_ID: '2J', WORK_SECTION_NAME: '第二區工程處土木第十工務所', CONT_COMP_NAME_C: '大陸工程股份有限公司', STEP_TYPE: 'B' },
    CF671: { PROJ_TYPE: '子', PROJ_UP: 'CF670A', PROJ_ID: 'CF671', PROJ_NAME_C: '環狀線南環段Y1站(含)~Y2A站(不含)土建工程', CONT_ID: 'E1366-1122006-000', LINE_NM: '環狀線南環及北環', CONT_AMT_NT: 7645834674, ACTU_STAR_DATE: '1120613', PLAN_FINI_DATE: '1210410', WORK_LOCA: '臺北市文山區新光路2段經秀明路2段至木新路', WORK_SECTION_ID: '2J', WORK_SECTION_NAME: '第二區工程處土木第十工務所', CONT_COMP_NAME_C: '大陸工程股份有限公司', STEP_TYPE: 'B' },
    CF624H: { PROJ_TYPE: '子', PROJ_UP: 'CF670A', PROJ_ID: 'CF624H', PROJ_NAME_C: '臺北都會區大眾捷運系統環狀線南環段CF670A區段標-CF624H水電環控工程', CONT_ID: 'E1366-1122006-000', LINE_NM: '環狀線南環及北環', CONT_AMT_NT: 1192264679, ACTU_STAR_DATE: '1120613', PLAN_FINI_DATE: '1220710', WORK_LOCA: '臺北市文山區   動物園(Y01)站至政大(Y1A)站', WORK_SECTION_ID: '2F', WORK_SECTION_NAME: '第二區工程處水環第二工務所', CONT_COMP_NAME_C: '大陸工程股份有限公司', STEP_TYPE: 'B' }
  };
  // 舊示範標案（自行輸入的資料）改為與 ProjBase 一致；紀錄上的承包商一併更正
  // 參考文件以區段標／單一標為鍵值：舊資料歸到 CF670A
  async function migrateDocs() { for (const x of (await all('docs')).filter(x => !x.projKey)) { x.projKey = 'CF670A'; await put('docs', x); } }
  async function migrateTenders() {
    for (const [id, code] of [['T671', 'CF671'], ['T624', 'CF624H']]) {
      const t = await get('tenders', id); if (!t || t.src) continue;
      const n = Object.assign(tenderFromProj(SEED_PROJ[code], SEED_PROJ.CF670A), { id, members: t.members || 0, addedAt: 0 }); await put('tenders', n);
      for (const st of ['selfChecks', 'spotChecks']) for (const r of (await all(st)).filter(x => x.tenderId === id && x.contractor && x.contractor !== n.contractor)) { r.contractor = n.contractor; await put(st, r); }
    }
  }
  /* ---------- 初始化與重置 ---------- */
  async function seed(force) {
    if (!force && await get('meta', 'seeded')) return;
    if (force) await clearAll();
    const d = buildSeed();
    for (const s of Object.keys(d)) await putMany(s, d[s]);
    await put('meta', { id: 'seeded', at: Date.now() });
    if (force) await postSeed();
  }
  /* ---------- 項目永久代碼（key）：範本改版、項次重排後，抽查表仍能對應到正確的自檢項目 ---------- */
  const baseId = id => String(id).replace(/-v\d+$/, '');
  function ensureKeys(tpl) { (tpl.items || []).forEach(i => { if (!i.key) i.key = uid('K'); }); return tpl; }
  async function migrateKeys() {
    const tpls = await all('templates'), byId = Object.fromEntries(tpls.map(t => [t.id, t]));
    for (const t of tpls) {
      let ch = false;
      (t.items || []).forEach(i => { if (!i.key) { i.key = baseId(t.id) + '#' + i.no; ch = true; } });
      if (t.kind === 'spot' && t.pairedSelf && byId[t.pairedSelf]) {
        const ps = byId[t.pairedSelf];
        t.items.forEach(i => { if (i.srcNo && !i.srcKey) { const si = ps.items.find(x => x.no === i.srcNo); if (si) { i.srcKey = si.key || baseId(ps.id) + '#' + si.no; ch = true; } } });
      }
      if (ch) await put('templates', t);
    }
    for (const r of await all('requests')) {
      if (r.itemKey || !r.scId || !r.itemNo) continue;
      const sc = await get('selfChecks', r.scId), tpl = sc && await get('templates', sc.templateId), it = tpl && tpl.items.find(i => i.no === r.itemNo);
      if (it && it.key) { r.itemKey = it.key; await put('requests', r); }
    }
  }
  // 自檢表的關聯子表單（表5-4、5-6、5-7）建立真實紀錄，取代「手動標記完成」
  async function seedLinked() {
    if (await get('meta', 'linkSeed')) return;
    const now = Date.now();
    await put('meta', { id: 'linkSeed', at: now });
  }
  function mailNotice(users) { return users.length ? { at: Date.now(), text: `Email 已寄送捷運局工務所人員（${users.length} 位：${users.map(u => u.name).join('、')}）`, level: 'info' } : { at: Date.now(), text: '尚未設定捷運局工務所人員帳號，Email 未寄出', level: 'warn' }; }
  // 舊資料：會驗申請補上 subworkId（依自檢表或分項工程名稱對應）
  async function migrateReqSub() {
    const subs = await all('subworks');
    for (const r of await all('requests')) {
      if (r.subworkId) continue; const sc = r.scId ? await get('selfChecks', r.scId) : null;
      const sw = sc ? { id: sc.subworkId } : subs.find(s => s.tenderId === r.tenderId && s.name === r.subworkName) || (r.tenderId === 'T671' && /導溝|鋼筋籠|連續壁|穩定液/.test(r.subworkName + r.title) ? { id: 'S671-5' } : null);
      if (sw) { r.subworkId = sw.id; await put('requests', r); }
    }
  }
  // 舊資料：會驗申請／抽查紀錄補上對應的自主檢查表（依停留點的申請編號，或同分項工程＋同單元）
  async function migrateScLinks() {
    const scs = await all('selfChecks');
    for (const r of await all('requests')) {
      if (r.scId) continue; const sc = scs.find(s => Object.entries(s.hold || {}).some(([, h]) => h.requestId === r.id));
      if (sc) { r.scId = sc.id; r.itemNo = r.itemNo || Number(Object.entries(sc.hold).find(([, h]) => h.requestId === r.id)[0]); await put('requests', r); }
    }
    const reqs = await all('requests');
    for (const sp of await all('spotChecks')) {
      if (sp.scId) continue; const r = sp.requestId && reqs.find(x => x.id === sp.requestId);
      const sc = (r && r.scId && scs.find(s => s.id === r.scId)) || scs.filter(s => s.unit === sp.unit && s.subworkId === sp.subworkId).sort((a, b) => b.createdAt - a.createdAt)[0];
      if (sc) { sp.scId = sc.id; await put('spotChecks', sp); }
    }
  }
  async function postSeed() { await clearRecords(); await migrateNoNumber(); await migrateKeys(); await migrateReqSub(); await migrateScLinks(); await seedLinked(); await migrateUnits(); await migrateUnitsWall(); await migrateUnitRule(); await migrateDocForms(); await migrateCalcFields(); }
  // 分項工程有設定單元時，表單不可掛在分項工程層：舊資料的分項層表單移到該分項工程的第一個單元
  // 移除「數值」判定類型：既有範本的數值項目改為選項，並清除數值欄位
  // 一次性清除：自主檢查、停留點會驗、抽查紀錄、缺失追蹤的資料全部移除（只保留標案、分項工程、表單範本、參考文件、帳號等基本資料），編號重新起算
  async function clearRecords() {
    if (await get('meta', 'clearRecs1')) return;
    for (const st of ['selfChecks', 'requests', 'spotChecks', 'defects']) await tx(st, 'readwrite', o => o.clear());
    const c = (await get('meta', 'counter')) || { id: 'counter' }; Object.assign(c, { req: 0, sc: 0, defect: 0, spot: 0 }); await put('meta', c);
    await put('meta', { id: 'clearRecs1', at: Date.now() });
  }
  // 計價欄位改為範本自訂：原本固定的連續壁計價欄位帶入 SP-5，其餘抽查表不帶
  async function migrateCalcFields() {
    if (await get('meta', 'calcFields1')) return;
    for (const t of await all('templates')) if (t.kind === 'spot' && t.code === 'SP-5' && !t.calcFields) { t.calcFields = defCalc(); await put('templates', t); }
    await put('meta', { id: 'calcFields1', at: Date.now() });
  }
  // 自主檢查的缺失不再經工務所複查：已在「待複查」的直接結案
  async function migrateSelfDefects() {
    for (const df of await all('defects')) if (/^自主檢查/.test(df.source || '') && df.status === 'review') { df.status = 'closed'; df.closedAt = Date.now(); df.closedBy = (df.fix || {}).by || '廠商'; df.note = '自主檢查缺失改為廠商自行結案'; (df.history = df.history || []).push({ at: Date.now(), text: df.note }); await put('defects', df); }
  }
  async function migrateNoNumber() {
    for (const t of await all('templates')) {
      let ch = false;
      (t.items || []).forEach(i => { if (i.type === 'number') { i.type = 'option'; ch = true; } if ('fields' in i) { delete i.fields; ch = true; } });
      if (ch) await put('templates', t);
    }
  }
  // 表5-4、表5-5（含抽查表）改為紙本表單內容：實際檢查情形用預設文字；同項次沿用原永久代碼
  async function migrateDocForms() {
    if (await get('meta', 'docForms1')) return;
    for (const t of await all('templates')) {
      if (t.subworkId !== 'S671-5' || t.fillMode === 'pdf') continue;
      let items = null;
      if (t.kind === 'self' && t.code === '5-4') items = items54();
      else if (t.kind === 'self' && t.code === '5-5') items = items55();
      else if (t.kind === 'spot' && t.code === 'SP-5') items = items55().map(i => { i.srcNo = i.no; i.hold = [4, 8, 9, 10, 11, 12, 16].includes(i.no); return i; });
      if (!items) continue;
      items.forEach(i => { const o = (t.items || []).find(x => x.no === i.no); if (o && o.key) i.key = o.key; if (o && o.srcKey) i.srcKey = o.srcKey; });
      t.items = items; await put('templates', ensureKeys(t));
    }
    await put('meta', { id: 'docForms1', at: Date.now() });
  }
  async function migrateUnitRule() {
    for (const sw of await all('subworks')) {
      const first = (sw.unitList || [])[0]; if (!first) continue;
      for (const t of (await all('templates')).filter(x => x.subworkId === sw.id && !x.unitNo)) { t.unitNo = first; await put('templates', t); }
    }
  }
  // 單元示範資料：鑽掘混凝土基樁（S671-6）設定 BP-01、BP-02 兩個單元，各掛自己的表單範本
  async function migrateUnits() {
    const sw = await get('subworks', 'S671-6'); if (!sw || 'unitList' in sw) return;
    sw.unitList = ['BP-01', 'BP-02']; await put('subworks', sw);
    const t = await get('templates', 'TP-S6'); if (t && !t.unitNo) { t.unitNo = 'BP-01'; await put('templates', t); }
    const add = [mini('TP-S6-2', 'S671-6', 'self', '1-6-2', '鑽掘混凝土基樁自主檢查表（BP-02）', 4, { unitNo: 'BP-02' }), mini('TP-SP-S6', 'S671-6', 'spot', 'SP-1-6', '鑽掘混凝土基樁施工品質抽查記錄表', 4, { unitNo: 'BP-01' })];
    for (const x of add) if (!(await get('templates', x.id))) await put('templates', ensureKeys(x));
  }
  // 單元示範資料：CF671「五、連續壁工程」設定 P11、P12、P13 三個單元，檢查表／抽查紀錄表只掛在單元下（分項工程層不掛）
  // P12 沿用原範本代碼與紀錄；P11、P13 複製一份（代碼加單元尾碼），已有紀錄的 templateId 一併對應到該單元的範本
  async function migrateUnitsWall() {
    const sw = await get('subworks', 'S671-5'); if (!sw) return;
    const tpls = (await all('templates')).filter(t => t.subworkId === 'S671-5');
    if (tpls.some(t => t.unitNo)) return; // 已是單元層級
    const units = ['P11', 'P12', 'P13'], main = 'P12';
    sw.unitList = units; await put('subworks', sw);
    const ids = new Set(tpls.map(t => t.id));
    for (const t of tpls) {
      t.unitNo = main; await put('templates', t);
      for (const u of units.filter(x => x !== main)) {
        const c = clone(t); c.id = `${t.id}-${u}`; c.unitNo = u; c.used = 0; if (c.pairedSelf) c.pairedSelf = `${c.pairedSelf}-${u}`;
        if (!(await get('templates', c.id))) await put('templates', c);
      }
    }
    for (const store of ['selfChecks', 'spotChecks']) {
      for (const r of await all(store)) {
        if (r.subworkId === 'S671-5' && units.includes(r.unit) && r.unit !== main && ids.has(r.templateId)) { r.templateId = `${r.templateId}-${r.unit}`; await put(store, r); }
      }
    }
  }
  // 舊版抽查紀錄（單項 measures/judge）轉為完整表單結構
  async function migrateSpots() {
    const list = (await all('spotChecks')).filter(x => !x.answers); if (!list.length) return;
    for (const sp of list) {
      const tpl = await get('templates', sp.templateId || 'TP-SP-1'); if (!tpl) continue;
      const focus = (tpl.items.find(i => i.srcNo === sp.itemNo) || {}).no || null, ans = {};
      tpl.items.forEach(i => { ans[i.no] = { judge: sp.status === 'signed' ? 'na' : null, values: {}, photos: [], note: '' }; });
      if (focus) ans[focus] = { judge: sp.judge || null, values: sp.measures || {}, photos: sp.photos || [], note: '' };
      Object.assign(sp, { kind: sp.requestId ? 'hold' : 'random', focusNo: focus, templateVer: tpl.version, templateName: tpl.name, answers: ans, date: sp.date || sp.createdAt });
      delete sp.measures; delete sp.judge; delete sp.photos; await put('spotChecks', sp);
    }
  }
  // 舊版角色名稱「監造…」改為「捷運局工務所…」
  async function migrateRoles() {
    // v4：廠商不再區分「品管人員」「工地授權代表」，一律為「施工廠商人員」（有該標案權限即可擔任兩種簽認人）
    const R = { '監造現場工程師': '捷運局工務所同仁', '監造工務所主任': '捷運局工務所主任', '廠商品管人員': '施工廠商人員', '工地授權代表': '施工廠商人員' };
    for (const u of await all('users')) {
      if (R[u.role] || u.org === '監造工務所' || u.name === '示範監造') { u.role = R[u.role] || u.role; if (u.org === '監造工務所') u.org = '捷運局工務所'; if (u.name === '示範監造') u.name = '示範工務所同仁'; await put('users', u); }
    }
    for (const r of await all('requests')) if (r.inspector === '示範監造') { r.inspector = '示範工務所同仁'; await put('requests', r); }
  }
  const ready = open().then(() => seed(false)).then(() => migrateTenders()).then(() => migrateDocs()).then(() => migrateRoles()).then(() => migrateUsers()).then(() => migrateSpots()).then(() => migratePdfWf()).then(() => postSeed()).then(() => tickOverdue());

  async function getParams() { return Object.assign({}, DEFAULT_PARAMS, await get('meta', 'params') || {}); }
  async function counter(name) {
    const c = (await get('meta', 'counter')) || { id: 'counter' };
    c[name] = (c[name] || 0) + 1; await put('meta', c); return c[name];
  }

  /* ---------- 帳號（users）：模擬「捷運團隊系統」（廠商）與 EIP（局內）登入帶入的帳號，現場作業的身分與簽認人來源；不在後台維護 ---------- */
  const SEED_USERS = [
    { id: 'U1', name: '系統管理員', role: '系統管理員', org: '第二區工程處', email: 'admin@example.com' },
    { id: 'U2', name: '示範品管', role: '施工廠商人員', org: '大陸工程股份有限公司', email: 'qc@contractor.example.com' },
    { id: 'U3', name: '示範工地主任', role: '施工廠商人員', org: '大陸工程股份有限公司', email: 'lead@contractor.example.com' },
    { id: 'U6', name: '示範他廠人員', role: '施工廠商人員', org: '示範營造股份有限公司', email: 'staff@other.example.com' },
    { id: 'U4', name: '示範工務所同仁', role: '捷運局工務所同仁', org: '捷運局工務所', email: 'sv@supervisor.example.com' },
    { id: 'U5', name: '示範工務所主任', role: '捷運局工務所主任', org: '捷運局工務所', email: 'chief@supervisor.example.com' }
  ];
  const USER_EXTRA = { U1: { empNo: '00000' }, U2: { empNo: 'V1001' }, U3: { empNo: 'V1002' }, U6: { empNo: 'V2001' }, U4: { empNo: '18415' }, U5: { empNo: '18130' } };
  const userCat = u => (u && u.role === '施工廠商人員' ? '廠商' : '捷運局');
  async function migrateUsers() {
    if (await get('meta', 'users4b')) return;
    for (const u of await all('users')) {
      if (u.role === '捷運局人員') { await tx('users', 'readwrite', st => st.delete(u.id)); continue; }   // 12/03 上午版加入的示範人員移除（改由人事 API 查詢）
      const x = USER_EXTRA[u.id] || {}, n = Object.assign({}, u, { empNo: u.empNo || x.empNo || u.id }); delete n.title; delete n.perms; await put('users', n);
    }
    await put('meta', { id: 'users4b', at: Date.now() });
  }

  /* ---------- 人員作業權限維護：員工基本資料一律由捷運局人事 pub API 依員工編號查詢（雛型以下列名單模擬），系統只存授權項目 ---------- */
  // 人事資料來源：js/emplbase.js（GetEmplAllTestData 全部同仁）；未載入時用下列少量示範資料
  const PUB_STAFF = ((typeof window !== 'undefined' && Array.isArray(window.QMS_EMPLBASE) && window.QMS_EMPLBASE.length) ? window.QMS_EMPLBASE : [
    ['00000', '測試帳戶', '技術處第三課', '工程員', ''], ['11855', '王之憲', '技術處第二課', '高級分析師', ''], ['18130', '王世章', '二區工程處土十所', '技正', '2J'], ['11699', '陳泓堯', '二區工程處水環二所', '正工程司', '2F']
  ]).map(r => ({ empNo: r[0], name: r[1], org: r[2], title: r[3], dept: r[4] || '' }));
  const PERM_ITEMS = ['系統管理員'];
  // 模擬人事 pub API：GET /pub/api/employee/{empNo}，約 0.3 秒回應；查無回傳 null
  const pubStaff = empNo => new Promise(res => setTimeout(() => res(clone(PUB_STAFF.find(x => x.empNo === String(empNo || '').trim()) || null)), 300));
  const SEED_PERMS = [['00000', ['系統管理員']], ['11855', ['系統管理員']]];
  async function getPermUsers() {
    let m = await get('meta', 'permUsers');
    if (!m) { m = { id: 'permUsers', items: SEED_PERMS.map(([no, perms]) => Object.assign({}, PUB_STAFF.find(x => x.empNo === no), { perms, at: Date.now() })) }; await tx('meta', 'readwrite', st => st.put(clone(m))); }
    return m.items;
  }
  // 授權項目清空即自列表移除（人員資料不另存，以人事 API 為準；姓名等欄位為最後查詢的快照）
  async function setPermUser(x) {
    const items = (await getPermUsers()).filter(u => u.empNo !== x.empNo);
    if ((x.perms || []).length) items.push({ empNo: x.empNo, name: x.name, org: x.org, title: x.title, perms: x.perms.slice(), at: Date.now() });
    await put('meta', { id: 'permUsers', items }); return items;
  }

  /* ---------- 軌跡紀錄、使用記錄：雛型存在 meta（auditLog／loginLog），寫入不廣播；正式版由後端 API 統一寫入 ---------- */
  const LOG_MAX = 2000;
  let logQ = Promise.resolve();
  const logRun = fn => (logQ = logQ.then(fn).catch(e => console.warn('log', e)));
  const logSet = m => tx('meta', 'readwrite', st => st.put(clone(m)));
  const OK = body => ({ header: { code: 'OK', msg: '作業正常', msg_obj: null }, body: body == null ? {} : body });
  function logSafe(v, depth = 0) {   // 請求內容只留摘要：長字串（照片、檔案 dataURL）截斷、層數限制
    if (v == null || typeof v === 'number' || typeof v === 'boolean') return v;
    if (typeof v === 'string') return v.length > 120 ? v.slice(0, 60) + `…（共 ${v.length} 字）` : v;
    if (depth > 3) return Array.isArray(v) ? `[${v.length} 筆]` : '{…}';
    if (Array.isArray(v)) return v.length > 10 ? v.slice(0, 10).map(x => logSafe(x, depth + 1)).concat([`…共 ${v.length} 筆`]) : v.map(x => logSafe(x, depth + 1));
    if (typeof v === 'object') { if (v instanceof Event) return '{event}'; const o = {}; Object.keys(v).slice(0, 30).forEach(k => { o[k] = logSafe(v[k], depth + 1); }); return o; }
    return String(v);
  }
  // 示範紀錄的人員：局內取人事名單、廠商取帳號
  const demoWho = (users, key) => { const st = PUB_STAFF.find(x => x.empNo === key); if (st) return Object.assign({ cat: '捷運局', acct: st.empNo }, st); const u = users.find(x => x.id === key); return u ? { cat: userCat(u), acct: u.empNo || u.id, name: u.name, org: u.org } : null; };
  function demoAudit(users) {
    const out = [];
    const plan = [['00000', [['查詢', '初始化停留點會驗'], ['查詢', '初始化人員作業權限維護'], ['查詢', '員工列表查詢'], ['修改', '使用權限設定'], ['查詢', '初始化參數設定'], ['修改', '參數設定儲存']]],
      ['11855', [['登入', '系統登入'], ['查詢', '初始化軌跡紀錄查詢'], ['查詢', '軌跡紀錄列表查詢'], ['查詢', '初始化使用記錄查詢'], ['查詢', '登入記錄列表查詢']]],
      ['11033', [['登入', '系統登入'], ['查詢', '初始化表單範本'], ['新增', '表單範本新增'], ['查詢', '初始化參考文件'], ['修改', '參考文件儲存']]],
      ['11283', [['登入', '系統登入'], ['查詢', '初始化自主檢查紀錄'], ['查詢', '初始化抽查紀錄'], ['匯出', '批次下載']]]];
    for (let day = 0; day < 7; day++) plan.forEach(([key, acts], k) => {
      if ((day + k) % 3 === 2) return; const who = demoWho(users, key); if (!who) return; let at = atDay(day - 6, 9 + k * 2, 5 + day * 3);
      acts.forEach(([act, func], j) => { at += (3 + j * 2) * 60000; out.push({ id: 'AL-demo-' + out.length, at, acct: who.acct, name: who.name, org: who.org, act, func, req: act === '查詢' ? {} : { id: 'demo-' + j }, res: OK(act === '查詢' ? { total: 10 + j } : { id: 'demo-' + j }) }); });
    });
    const t = Date.now(); return out.filter(x => x.at < t);
  }
  function demoLogins(users) {
    const out = [], plan = [['00000', [9, 13]], ['11855', [8, 14]], ['10934', [10]], ['11033', [9]], ['11283', [11, 15]], ['U2', [8, 13]], ['U3', [9]]];
    for (let day = 0; day < 7; day++) plan.forEach(([key, hs], k) => {
      const who = demoWho(users, key); if (!who || (day + k) % 4 === 3) return;
      hs.forEach((h, j) => { const inAt = atDay(day - 6, h, (k * 7 + j * 11) % 60), last = day === 6 && j === hs.length - 1; if (inAt > Date.now()) return; out.push({ id: 'LG-demo-' + out.length, cat: who.cat, acct: who.acct, name: who.name, org: who.org, inAt, outAt: last ? null : inAt + (40 + k * 13) * 60000 }); });
    });
    return out;
  }
  async function logDoc(id, demo) { let m = await get('meta', id); if (!m) { m = { id, items: demo((await all('users'))) }; await logSet(m); } return m; }
  const getAudit = () => logQ.then(() => logDoc('auditLog', demoAudit)).then(m => m.items);
  const getLogins = () => logQ.then(() => logDoc('loginLog', demoLogins)).then(m => m.items);
  // 寫入軌跡紀錄：who = { acct, name, org }
  function logAction(who, act, func, req, res) {
    return logRun(async () => { const m = await logDoc('auditLog', demoAudit); m.items.push({ id: uid('AL'), at: Date.now(), acct: who.acct, name: who.name, org: who.org, act, func, req: logSafe(req == null ? {} : req), res: logSafe(res && res.header ? res : OK(res)) }); if (m.items.length > LOG_MAX) m.items.splice(0, m.items.length - LOG_MAX); await logSet(m); });
  }
  // 登入／登出：key 為本分頁 sessionStorage 鍵，重新整理不重複計次
  const ssGet = k => { try { return sessionStorage.getItem(k); } catch (e) { return null; } };
  const ssSet = (k, v) => { try { if (v) sessionStorage.setItem(k, v); else sessionStorage.removeItem(k); } catch (e) { /* ignore */ } };
  function logLogin(who, key) {
    return logRun(async () => {
      const m = await logDoc('loginLog', demoLogins), sid = ssGet(key), cur = sid && m.items.find(x => x.id === sid);
      if (cur && cur.acct === who.acct) { if (cur.outAt) { cur.outAt = null; await logSet(m); } return; }
      const x = { id: uid('LG'), cat: who.cat || '捷運局', acct: who.acct, name: who.name, org: who.org, inAt: Date.now(), outAt: null }; m.items.push(x);
      if (m.items.length > LOG_MAX) m.items.splice(0, m.items.length - LOG_MAX); await logSet(m); ssSet(key, x.id);
      const a = await logDoc('auditLog', demoAudit); a.items.push({ id: uid('AL'), at: x.inAt, acct: who.acct, name: who.name, org: who.org, act: '登入', func: '系統登入', req: { acct: who.acct }, res: OK({ acct: who.acct, name: who.name }) }); await logSet(a);
    });
  }
  function logLogout(who, key, keepKey) {
    return logRun(async () => {
      const sid = ssGet(key); if (!sid) return; const m = await logDoc('loginLog', demoLogins), cur = m.items.find(x => x.id === sid);
      if (cur && !cur.outAt) { cur.outAt = Date.now(); await logSet(m); if (!keepKey) { const a = await logDoc('auditLog', demoAudit); a.items.push({ id: uid('AL'), at: cur.outAt, acct: cur.acct, name: cur.name, org: cur.org, act: '登出', func: '系統登出', req: {}, res: OK() }); await logSet(a); } }
      if (!keepKey) ssSet(key, null);
    });
  }

  /* ---------- 業務流程 ---------- */
  // 逾時回覆：寄提醒並往上通知主管（只記錄一次）
  async function tickOverdue() {
    const now = Date.now(); const reqs = await all('requests');
    const bosses = (await all('users')).filter(u => u.role === '捷運局工務所主任').map(u => u.name);
    for (const r of reqs) {
      if (r.status === 'pending' && now > r.replyDue && !r.overdueNotified) {
        r.overdueNotified = true;
        r.notices.push({ at: r.replyDue, text: '回覆期限到期，寄出逾時提醒 Email', level: 'warn' });
        r.notices.push({ at: r.replyDue + 3600e3 > now ? now : r.replyDue + 3600e3, text: bosses.length ? `逾時未回覆，往上通知主管（${bosses.join('、')}）` : '逾時未回覆，但尚未設定「捷運局工務所主任」帳號，無法往上通知', level: 'danger' });
        await put('requests', r);
      }
    }
    // v4：缺失改善期限 — 到期前 1 天提醒廠商；逾期通知廠商並副本工務所（模擬 Email／EIP，只記錄一次）
    const sups = (await all('users')).filter(u => /^捷運局工務所/.test(u.role)).map(u => u.name);
    for (const df of await all('defects')) {
      if (df.status !== 'open' || !df.due) continue; let ch = false; df.history = df.history || [];
      if (!df.dueSoonNotified && now > df.due - D && now <= df.due) { df.dueSoonNotified = now; df.history.push({ at: now, text: `改善期限前 1 天提醒：已以 Email／EIP 通知施工廠商（期限 ${fmtFull(df.due)}）` }); ch = true; }
      if (!df.overdueNotified && now > df.due) { df.overdueNotified = now; df.history.push({ at: now, text: `已逾改善期限：已以 Email／EIP 通知施工廠商，副本工務所（${sups.join('、') || '尚未設定工務所帳號'}）` }); ch = true; }
      if (ch) await put('defects', df);
    }
  }
  // v4：表單結案通知（線上與 PDF 表單皆同）— 同步發送 EIP 及 Email 給標案工務所所有同仁（模擬，記錄在 closeNotice）
  async function closeNotice(rec) {
    const to = (await all('users')).filter(u => /^捷運局工務所/.test(u.role)).map(u => u.name);
    rec.closeNotice = { at: Date.now(), to, text: to.length ? `已發送 EIP 及 Email 結案通知給標案工務所同仁 ${to.length} 位（${to.join('、')}）` : '尚未設定工務所人員帳號，結案通知未發送' };
    return rec.closeNotice;
  }
  // v4：同一張表單同一時間只允許一人編輯（開啟即鎖定，30 分鐘未操作自動釋放）
  const EDIT_LOCK_MS = 30 * 60000;
  async function editLock(store, id, user) {
    const rec = await get(store, id); if (!rec) throw new Error('找不到表單');
    const l = rec.editLock; if (l && l.by !== user && Date.now() - l.at < EDIT_LOCK_MS) return { ok: false, by: l.by, at: l.at };
    rec.editLock = { by: user, at: Date.now() }; await tx(store, 'readwrite', st => st.put(clone(rec))); notify(); return { ok: true };
  }
  async function editUnlock(store, id, user) {
    const rec = await get(store, id); if (!rec || !rec.editLock || rec.editLock.by !== user) return;
    delete rec.editLock; await tx(store, 'readwrite', st => st.put(clone(rec))); notify();
  }
  // v4：上傳成功時記錄各簽名的「上傳時間」（簽名時間為裝置時間）；另存在 sigUploaded（不改動簽名本身，避免影響內容雜湊），不重新進入待上傳佇列
  // 鍵值：逐項簽名 'i<項次>'、表尾簽認 's:<site/rep/insp/att>'
  function sigKeys(rec) {
    const out = []; Object.entries(rec.answers || {}).forEach(([k, a]) => { if (a && a.sig && a.sig.at) out.push(['i' + k, a.sig.at]); });
    Object.entries(rec.signatures || {}).forEach(([k, s]) => { if (s && s.at) out.push(['s:' + k, s.at]); }); return out;
  }
  async function markUploaded(store, id) {
    if (!['selfChecks', 'spotChecks'].includes(store)) return null; const rec = await get(store, id); if (!rec) return null; const t = Date.now();
    const u = rec.sigUploaded = rec.sigUploaded || {}; sigKeys(rec).forEach(([k, at]) => { if (!u[k] || u[k].sigAt !== at) u[k] = { sigAt: at, at: t }; });
    rec.syncedAt = t; await tx(store, 'readwrite', st => st.put(clone(rec))); notify(); return { sigUploaded: u, syncedAt: t };
  }
  // 顯示用：取得某簽名的上傳時間（簽名重簽後時間不同即不算）
  const sigUpAt = (rec, key, sig) => { const x = rec && rec.sigUploaded && rec.sigUploaded[key]; return x && sig && x.sigAt === sig.at ? x.at : 0; };

  // 同標案、工項、單元、表號只能填寫一次（已作廢者不計）；要重填須先作廢原表單
  async function findSelfDup({ tenderId, subworkId, unit, code }) { return (await all('selfChecks')).find(s => !s.voided && s.tenderId === tenderId && s.subworkId === subworkId && (s.unit || '') === (unit || '') && s.templateCode === code) || null; }
  async function newSelfCheck({ templateId, unit, location, drawingNo }) {
    const tpl = await liveOf(await get('templates', templateId)), tender = await get('tenders', tpl.tenderId), sw = await get('subworks', tpl.subworkId);   // v5：新表單一律用最新的已定版版本
    const dup = await findSelfDup({ tenderId: tender.id, subworkId: sw.id, unit, code: tpl.code });
    if (dup) throw new Error(`同標案、工項、單元、表號只能填寫一次（已有 ${dup.id}）`);
    const n = await counter('sc'); const d = new Date();
    const sc = {
      id: `SC-${tender.code}-${String(d.getFullYear()).slice(2)}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(n, 3)}`,
      tenderId: tender.id, tenderCode: tender.code, templateId: tpl.id, templateVer: tpl.version, templateCode: tpl.code, templateName: tpl.name,
      subworkId: sw.id, subworkName: sw.name, unit: unit || '', location: location || `${tender.site || tender.name} ${unit ? '單元 ' + unit : sw.name}`, date: Date.now(), contractor: tender.contractor,
      status: 'draft', answers: {}, linked: {}, drawingNo: drawingNo || '', hold: {}, recovery: '', signatures: {}, createdAt: Date.now(), updatedAt: Date.now(),
      fillMode: tpl.fillMode || 'online', pdfFile: null,
      wfStatus: '未開始', lockedBy: null, lastUpdatedBy: null, version: 0, logs: []
    };
    await put('selfChecks', sc); return sc;
  }
  async function saveSelf(sc) { sc.updatedAt = Date.now(); return put('selfChecks', sc); }
  // 作廢自主檢查表：讓出「同標案、工項、單元、表號」的填寫名額；其未結案缺失一併結案
  async function voidSelfCheck(id, reason, by) {
    const sc = await get('selfChecks', id); if (!sc) throw new Error('找不到表單'); if (sc.voided) throw new Error('此表單已作廢');
    if (!(reason || '').trim()) throw new Error('請填寫作廢原因');
    sc.voided = { at: Date.now(), by, reason: reason.trim() }; await saveSelf(sc);
    for (const df of (await all('defects')).filter(x => x.scId === id && x.status !== 'closed')) { df.status = 'closed'; df.closedAt = Date.now(); df.closedBy = by; df.note = `表單 ${id} 已作廢，缺失一併結案`; (df.history = df.history || []).push({ at: Date.now(), text: df.note }); await put('defects', df); }
    for (const r of (await all('requests')).filter(x => x.scId === id && ['pending', 'scheduled'].includes(x.status))) { r.status = 'rejected'; r.rejectReason = '自主檢查表已作廢'; r.notices.push({ at: Date.now(), text: '自主檢查表已作廢，會驗申請自動取消', level: 'danger' }); await put('requests', r); }
    return sc;
  }
  // 附件：廠商與局內人員皆可上傳；直接對資料庫的最新紀錄增刪，避免兩邊同時編輯互相覆蓋
  const ATT_STORE = { self: 'selfChecks', spot: 'spotChecks' };
  async function addAttachment(kind, id, att) {
    const rec = await get(ATT_STORE[kind], id); if (!rec) throw new Error('找不到表單');
    att.id = att.id || uid('AT'); (rec.attachments = rec.attachments || []).push(att); await put(ATT_STORE[kind], rec); return rec.attachments;
  }
  async function delAttachment(kind, id, attId) {
    const rec = await get(ATT_STORE[kind], id); if (!rec) throw new Error('找不到表單');
    // v4：檔案一律不刪除 — 「移除」只標記，檔案保留於系統並可下載
    const a = (rec.attachments || []).find(x => x.id === attId); if (a && !a.removed) { a.removed = { at: Date.now(), by: arguments[3] || '' }; await put(ATT_STORE[kind], rec); } return rec.attachments;
  }

  async function applyHold(scId, itemNo, { scheduledAt, reason, location, applicant }) {
    const sc = await get('selfChecks', scId), tpl = await get('templates', sc.templateId), it = tpl.items.find(i => i.no === itemNo), p = await getParams();
    const open = (await all('defects')).filter(x => x.scId === scId && x.scItemNo === itemNo && x.source === '抽查' && x.status !== 'closed');
    if (open.length) throw new Error(`工務所抽查開立的缺失單（${open.map(x => x.id).join('、')}）尚未改善完成，須待複查結案後才能申請會驗`);
    const sups = (await all('users')).filter(u => /工務所/.test(u.role));
    const now = Date.now(), short = (scheduledAt - now) < p.holdAdvanceHours * H;
    if (short && !(reason || '').trim()) throw new Error(`距預定會驗不足 ${p.holdAdvanceHours} 小時，請填寫原因`);
    const n = await counter('req'); const d = new Date();
    const a = sc.answers[itemNo] || { values: {}, photos: [] };
    const req = {
      id: `HP-${sc.tenderCode}-${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(n, 3)}`, tenderId: sc.tenderId, tenderCode: sc.tenderCode, scId, itemNo, itemKey: it.key || '', title: it.name,
      subworkName: sc.subworkName, checkName: `表${sc.templateCode} ${sc.templateName}`, location: location || sc.location, unit: sc.unit, appliedAt: now, replyDue: now + p.replyHours * H, scheduledAt,
      subworkId: sc.subworkId, applicant: applicant || sc.contractor || '施工廠商', status: 'pending', shortNotice: short, shortReason: short ? reason : '', inspector: '', photoCount: (a.photos || []).length, std: it.std, values: clone(a.values || {}),
      notices: [{ at: now, text: `廠商送出會驗申請（附照片 ${(a.photos || []).length} 張）`, level: 'info' }, mailNotice(sups)]
    };
    sc.hold[itemNo] = { state: 'applied', requestId: req.id };
    await put('requests', req); await saveSelf(sc); return req;
  }
  async function syncHold(req, state) {
    if (!req.scId) return;
    const sc = await get('selfChecks', req.scId); if (!sc) return;
    if (sc.status === 'signed') return; // 已簽認鎖定的表單不再回寫（避免與簽認雜湊不符）
    sc.hold[req.itemNo] = { state, requestId: req.id }; await saveSelf(sc);
  }
  async function schedule(reqId, ts, inspector, isReschedule) {
    const r = await get('requests', reqId);
    r.scheduledAt = ts; r.inspector = inspector || r.inspector; r.status = 'scheduled';
    r.notices.push({ at: Date.now(), text: `${isReschedule ? '監造改期為' : '監造確認排定'} ${fmtDT(ts)}，指派 ${r.inspector}`, level: 'ok' });
    await put('requests', r); await syncHold(r, 'scheduled'); return r;
  }
  async function reject(reqId, reason) {
    const r = await get('requests', reqId);
    r.status = 'rejected'; r.rejectReason = reason || '（未填原因）'; r.rejectedAt = Date.now(); r.notices.push({ at: Date.now(), text: `監造退回申請：${r.rejectReason}`, level: 'danger' });
    await put('requests', r); await syncHold(r, 'none'); return r;
  }
  // 建立抽查紀錄（會驗或隨機抽查）。focus = 本次會驗的檢查項目(對應自主檢查表項次)
  async function newSpotCheck({ templateId, unit, location, request, selfCheckId }) {
    const tpl = await liveOf(await get('templates', templateId)), n = await counter('spot'), d = new Date();   // v5：新表單一律用最新的已定版版本
    const tender = await get('tenders', tpl.tenderId); const sw = await get('subworks', tpl.subworkId);
    let sc = selfCheckId ? await get('selfChecks', selfCheckId) : null;
    // 廠商自檢對照：有單元＝同分項工程＋同單元；沒有單元＝同分項工程（有配對自檢表時優先同表）
    if (!sc && (unit || !request)) { const pair = tpl.pairedSelf ? await get('templates', tpl.pairedSelf) : null; const l = (await all('selfChecks')).filter(x => x.subworkId === tpl.subworkId && (x.unit || '') === (unit || '')).sort((a, b) => (pair ? (b.templateCode === pair.code) - (a.templateCode === pair.code) : 0) || b.createdAt - a.createdAt); sc = l[0] || null; }
    const focus = request && request.itemNo ? (tpl.items.find(i => request.itemKey && i.srcKey === request.itemKey) || tpl.items.find(i => !request.itemKey && i.srcNo === request.itemNo) || {}).no || null : null;
    const answers = {}; tpl.items.forEach(i => { answers[i.no] = { judge: null, values: {}, photos: [], note: '', text: i.type === 'text' ? (i.defText || '') : '' }; });
    const sp = {
      id: `SP-${tender.code}-${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(n, 3)}`, kind: request ? 'hold' : 'random', requestId: request ? request.id : '', scId: sc ? sc.id : '', itemNo: request ? request.itemNo : 0, focusNo: focus,
      templateId: tpl.id, templateVer: tpl.version, templateCode: tpl.code, templateName: tpl.name, subworkId: tpl.subworkId, tenderId: tender.id, tenderCode: tender.code, unit: unit || (request && request.unit) || '', location: location || (request && request.location) || (sc && sc.location) || (unit ? `單元 ${unit}` : (sw ? sw.name : '')),
      title: focus ? tpl.items.find(i => i.no === focus).name : (request ? request.title : tpl.name), subworkName: sw ? sw.name : '', answers,
      calc: {}, status: 'draft', signatures: {}, date: Date.now(), createdAt: Date.now(),
      fillMode: tpl.fillMode || 'online', pdfFile: null,
      wfStatus: '未開始', lockedBy: null, lastUpdatedBy: null, version: 0, logs: []
    };
    await put('spotChecks', sp); return sp;
  }
  // 會驗可用的抽查紀錄表：同分項工程已發布者；預設為含本停留點對應項目的線上抽查表
  async function spotOptions(reqId) {
    const r = await get('requests', reqId), sc = r.scId ? await get('selfChecks', r.scId) : null, sub = (sc && sc.subworkId) || r.subworkId;
    let tpls = liveTemplates(await all('templates')).filter(t => t.kind === 'spot' && t.subworkId === sub && t.fillMode !== 'pdf');   // v5：只取最新的已定版版本
    const unit = (sc && sc.unit) || r.unit || ((String(r.location || '').match(/單元\s*([A-Za-z0-9-]+)/) || [])[1] || ''), byUnit = tpls.filter(t => (t.unitNo || '') === unit), lvl = tpls.filter(t => !t.unitNo);
    tpls = (byUnit.length ? byUnit : lvl.length ? lvl : tpls).sort((a, b) => (a.order == null ? 1e9 : a.order) - (b.order == null ? 1e9 : b.order));
    const def = (r.itemKey && tpls.find(t => t.items.some(i => i.srcKey === r.itemKey))) || tpls.find(t => t.items.some(i => i.srcNo === r.itemNo)) || tpls[0] || null;
    return { tpls, def };
  }
  async function startInspection(reqId, templateId) {
    const r = await get('requests', reqId);
    if (r.spotId) return get('spotChecks', r.spotId);
    const { tpls, def } = await spotOptions(reqId);
    if (!tpls.length) throw new Error(`「${r.subworkName || '此分項工程'}」尚未設定已發布的線上抽查紀錄表範本（停留點會驗不可使用 PDF 抽查表），請先至後台「表單範本」建立`);
    const tpl = (templateId && tpls.find(t => t.id === templateId)) || def;
    const sp = await newSpotCheck({ templateId: tpl.id, unit: r.unit, location: r.location, request: r, selfCheckId: r.scId });
    r.status = 'inspecting'; r.spotId = sp.id; r.notices.push({ at: Date.now(), text: '監造開始會驗', level: 'info' });
    await put('requests', r); return sp;
  }
  // 取消會驗：「檢驗中」回到「已排定」，未簽認的抽查紀錄草稿作廢
  async function cancelInspection(reqId, reason, user) {
    const r = await get('requests', reqId); if (r.status !== 'inspecting') throw new Error('只有「檢驗中」的會驗可以取消');
    if (!(reason || '').trim()) throw new Error('請填寫取消原因');
    if (r.spotId) { const sp = await get('spotChecks', r.spotId); if (sp && sp.status === 'signed') throw new Error('抽查紀錄已簽認，不可取消'); if (sp) { for (const a of Object.values(sp.answers || {})) if (a.defectId) await withdrawDefect(a.defectId, '會驗取消，抽查紀錄草稿作廢，缺失撤銷'); await del('spotChecks', sp.id); } }
    r.status = 'scheduled'; r.spotId = null;
    r.notices.push({ at: Date.now(), text: `${user || '監造'}取消會驗：${reason.trim()}（抽查紀錄草稿已作廢，可改期或重新開始會驗）`, level: 'warn' });
    await put('requests', r); await syncHold(r, 'scheduled'); return r;
  }
  async function createDefect({ tenderCode, title, location, source, refId, itemNo, subworkId, scId, scItemNo }) {
    const n = await counter('defect'), p = await getParams(), now = Date.now(), tender = (await all('tenders')).find(t => t.code === tenderCode);
    const df = { id: 'DF-' + pad(n, 4), tenderId: tender ? tender.id : '', tenderCode, title, location, source, refId, itemNo, subworkId: subworkId || '', scId: scId || '', scItemNo: scItemNo || 0, createdAt: now, due: now + p.defectDueDays * D, status: 'open', note: '', history: [{ at: now, text: `由「${source}」判定缺失，自動建立（改善期限 ${p.defectDueDays} 天）` }] };
    await put('defects', df); return df;
  }
  // 判定變更或表單作廢時撤回缺失單：尚未處理就直接刪除，已有改善內容則結案留底
  async function withdrawDefect(id, why) {
    const df = await get('defects', id); if (!df || df.status === 'closed') return;
    if (df.status === 'open' && !df.fix && !df.lastFix) return del('defects', id);
    df.status = 'closed'; df.closedAt = Date.now(); df.note = why || '判定已變更，缺失撤銷'; (df.history = df.history || []).push({ at: Date.now(), text: df.note }); await put('defects', df);
  }
  // 自主檢查表兩位簽認完成後鎖定
  async function finalizeSelf(scId) {
    const sc = await get('selfChecks', scId); const tpl = await get('templates', sc.templateId);
    sc.hash = await hashOf({ a: sc.answers, l: sc.linked, h: sc.hold, r: sc.recovery, t: sc.templateId, v: sc.templateVer });
    sc.status = 'signed'; await closeNotice(sc); await saveSelf(sc);
    for (const it of tpl.items) {
      const a = sc.answers[it.no] || {};
      if (a.judge === 'ng' && !a.defectId) {
        await createDefect({ tenderCode: sc.tenderCode, title: it.name, location: `${sc.tenderCode}｜${sc.subworkName} ${sc.unit}`, source: '自主檢查', refId: sc.id, itemNo: it.no, subworkId: sc.subworkId, scId: sc.id, scItemNo: it.no });
      }
    }
    return sc;
  }
  // 未抽查項目自動填 ╱
  function autoNa(sp) { Object.values(sp.answers).forEach(a => { if (!a.judge) a.judge = 'na'; }); }
  async function finalizeSpot(spId) {
    const sp = await get('spotChecks', spId); const tpl = await get('templates', sp.templateId);
    const isPdf = sp.fillMode === 'pdf';
    if (!isPdf) autoNa(sp);
    sp.hash = await hashOf({ a: sp.answers, c: sp.calc, v: sp.templateVer, p: sp.pdfFile ? [sp.pdfFile.name, sp.pdfFile.size] : null });
    sp.status = 'signed'; await closeNotice(sp); await put('spotChecks', sp);
    const ngItems = isPdf ? [] : tpl.items.filter(i => (sp.answers[i.no] || {}).judge === 'ng');
    const scItem = it => (it.no === sp.focusNo ? sp.itemNo : 0);
    for (const it of ngItems) if (!sp.answers[it.no].defectId) { const df = await createDefect({ tenderCode: sp.tenderCode, title: it.name, location: `${sp.tenderCode}｜${sp.location}`, source: '抽查', refId: sp.id, itemNo: it.no, subworkId: sp.subworkId, scId: sp.scId, scItemNo: scItem(it) }); sp.answers[it.no].defectId = df.id; }
    if (ngItems.length) await put('spotChecks', sp);
    if (sp.requestId) {
      const r = await get('requests', sp.requestId);
      const pass = isPdf ? true : (sp.focusNo ? sp.answers[sp.focusNo].judge !== 'ng' : !ngItems.length);
      r.status = pass ? 'passed' : 'failed';
      r.notices.push({ at: Date.now(), text: pass ? '抽查完成，合格放行（後續項目解鎖）' : '抽查判定有缺失，不合格', level: pass ? 'ok' : 'danger' });
      await put('requests', r); await syncHold(r, pass ? 'passed' : 'failed');
      // 停留點會驗合格 = 完成缺失複查：同一張自檢表、同一停留點的未結案缺失自動結案
      if (pass && r.scId) for (const df of (await all('defects')).filter(x => x.scId === r.scId && x.scItemNo === r.itemNo && x.status !== 'closed')) {
        df.status = 'closed'; df.closedAt = Date.now(); df.note = `經停留點會驗（${sp.id}）合格，自動結案`; (df.history = df.history || []).push({ at: Date.now(), text: df.note }); await put('defects', df);
      }
    }
    return sp;
  }
  /* ---------- PDF 範本工作流程：下載鎖定 → 上傳續填 → 現地手寫簽名 → 憑證加簽結案 ----------
   * 狀態：未開始／鎖定中／待流轉／待廠商簽名(抽查表)／待主任加簽(抽查表)／已結案 */
  const WF_STORE = { self: 'selfChecks', spot: 'spotChecks' };
  const wfGet = (kind, id) => get(WF_STORE[kind], id);
  const wfSave = (kind, rec) => kind === 'self' ? saveSelf(rec) : put('spotChecks', rec);
  function wfLog(rec, user, action, detail, extra) { (rec.logs = rec.logs || []).push(Object.assign({ at: Date.now(), user, action, detail }, extra || {})); }
  async function wfLock(kind, id, user) {
    const rec = await wfGet(kind, id);
    if (!['未開始', '待流轉'].includes(rec.wfStatus)) throw new Error('目前狀態不可鎖定');
    rec.wfStatus = '鎖定中'; rec.lockedBy = user;
    wfLog(rec, user, rec.version > 0 ? '下載續填鎖定' : '下載鎖定', rec.version > 0 ? '下載最新版本並鎖定控制權，接續填寫。' : '下載空白範本並鎖定控制權，開始填寫表單。');
    await wfSave(kind, rec); return rec;
  }
  async function wfCancel(kind, id, user) {
    const rec = await wfGet(kind, id); rec.wfStatus = rec.version > 0 ? '待流轉' : '未開始'; rec.lockedBy = null;
    wfLog(rec, user, '取消鎖定', '放棄當次修改，釋放控制權。'); await wfSave(kind, rec); return rec;
  }
  // next（抽查表）：relay 其他局內人員續填／vendor 轉廠商簽名／supervisor 免廠商簽名逕轉主任加簽
  // v4：上傳的 PDF 由系統自動更名：類別_標號_表號_單元_紀錄編號_版次.pdf（原檔名保留在 origName）
  function wfFileName(kind, rec, ver) {
    const n = [kind === 'self' ? '自主檢查' : '抽查', rec.tenderCode, rec.templateCode ? '表' + rec.templateCode : '', rec.unit, rec.id, 'v' + ver].filter(Boolean).join('_');
    return n.replace(/[\\/:*?"<>|\s]+/g, '-') + '.pdf';
  }
  function wfRename(kind, rec, file, ver) { return Object.assign({}, file, { origName: file.origName || file.name, name: wfFileName(kind, rec, ver) }); }
  async function wfUpload(kind, id, user, { file, sig, next }) {
    const rec = await wfGet(kind, id); if (rec.wfStatus !== '鎖定中' || rec.lockedBy !== user) throw new Error('需由鎖定人上傳');
    rec.version = (rec.version || 0) + 1; file = wfRename(kind, rec, file, rec.version); rec.pdfFile = file; rec.lockedBy = null; rec.lastUpdatedBy = user;
    let detail;
    if (kind === 'self') { rec.wfStatus = '待流轉'; detail = '已完成 PDF 上傳並現地手寫簽名，待辦理憑證加簽結案。'; }
    else if (next === 'vendor') { rec.wfStatus = '待廠商簽名'; detail = '完成 PDF 上傳與現地手寫簽名，轉施工廠商辦理簽名確認。'; }
    else if (next === 'supervisor') { rec.wfStatus = '待主任加簽'; detail = '完成 PDF 上傳與現地手寫簽名，本案免施工廠商簽名，逕轉工務所主任辦理加簽及結案。'; }
    else { rec.wfStatus = '待流轉'; detail = '完成 PDF 上傳與現地手寫簽名，轉下一位局內人員接續鎖定辦理。'; }
    wfLog(rec, user, '上傳並簽名', detail, { file: { name: file.name, size: file.size, data: file.data }, sig });
    await wfSave(kind, rec); return rec;
  }
  async function wfVendorSign(id, user, file) {
    const rec = await wfGet('spot', id); if (rec.wfStatus !== '待廠商簽名') throw new Error('目前狀態不需廠商簽名');
    rec.version = (rec.version || 0) + 1; file = wfRename('spot', rec, file, rec.version); rec.pdfFile = file; rec.lastUpdatedBy = user; rec.wfStatus = '待主任加簽';
    wfLog(rec, user, '廠商簽名確認', '施工廠商已上傳完成簽名之 PDF，轉工務所主任辦理加簽及結案。', { file: { name: file.name, size: file.size, data: file.data } });
    await put('spotChecks', rec); return rec;
  }
  async function wfClose(kind, id, user, method) {
    const rec = await wfGet(kind, id);
    rec.version = (rec.version || 0) + 1; rec.lastUpdatedBy = user; rec.wfStatus = '已結案'; rec.lockedBy = null;
    wfLog(rec, user, kind === 'self' ? '憑證加簽結案' : '主任加簽結案', `經${method === 'tw-fido' ? '行動自然人憑證（TW FidO）' : '實體自然人憑證'}數位簽章認證，表單正式結案。`, { file: rec.pdfFile ? { name: rec.pdfFile.name, size: rec.pdfFile.size, data: rec.pdfFile.data } : null });
    if (kind === 'self') {
      rec.hash = await hashOf({ p: [rec.pdfFile.name, rec.pdfFile.size], v: rec.templateVer, n: rec.version }); rec.status = 'signed'; rec.signatures = { site: { at: Date.now(), name: user } };
      await closeNotice(rec); await saveSelf(rec); return rec;
    }
    await put('spotChecks', rec); return finalizeSpot(id);
  }
  async function wfUnfreeze(kind, id, user, reason) {
    const rec = await wfGet(kind, id); if (kind === 'spot' && rec.requestId) throw new Error('已放行／判定之會驗抽查不可解除結案');
    rec.wfStatus = kind === 'spot' ? '待主任加簽' : '待流轉'; rec.status = 'draft'; wfLog(rec, user, '解除結案', `原因：${reason}`); await wfSave(kind, rec); return rec;
  }
  async function migratePdfWf() {
    for (const [kind, store] of [['self', 'selfChecks'], ['spot', 'spotChecks']]) {
      for (const r of (await all(store)).filter(x => x.fillMode === 'pdf' && !x.wfStatus)) {
        r.wfStatus = r.status === 'signed' ? '已結案' : r.pdfFile ? '待流轉' : '未開始'; r.version = r.pdfFile ? 1 : 0; r.lockedBy = null; r.lastUpdatedBy = r.pdfFile ? '示範品管' : null; r.logs = r.logs || [];
        await put(store, r);
      }
    }
  }

  // 缺失流程（自主檢查與抽查相同）：有缺失 → 缺失改善（廠商，多筆照片＋說明，簽名）→ 缺失複查（簽名；不合格退回改善）→ 結案
  //   複查人：自主檢查缺失＝廠商；抽查缺失＝工務所
  const isSelfDefect = df => /^自主檢查/.test(df.source || '');
  async function reportFix(id, { items, by, sig }) {
    const df = await get('defects', id); if (df.status !== 'open') throw new Error('此缺失目前不是「待改善」狀態');
    items = (items || []).filter(x => x && (x.photo || (x.desc || '').trim()));
    if (!items.length) throw new Error('請至少新增 1 筆改善照片與說明');
    const bad = items.findIndex(x => !x.photo || !(x.desc || '').trim()); if (bad >= 0) throw new Error(`第 ${bad + 1} 筆須同時有照片與說明`);
    if (!sig) throw new Error('請簽名後送出');
    items = items.map(x => ({ photo: x.photo, desc: x.desc.trim() }));
    df.fix = { items, photos: items.map(x => x.photo), note: items.map((x, k) => `${k + 1}. ${x.desc}`).join('\n'), at: Date.now(), by, sig };
    df.status = 'review'; df.recheck = null;
    (df.history = df.history || []).push({ at: Date.now(), text: `${by} 完成缺失改善（${items.length} 筆照片與說明）並簽名，待${isSelfDefect(df) ? '廠商' : '工務所'}缺失複查` });
    await put('defects', df); return df;
  }
  async function recheckDefect(id, { pass, note, by, sig }) {
    const df = await get('defects', id);
    if (df.status !== 'review') throw new Error('此缺失尚未完成改善，不可複查');
    if (!sig) throw new Error('請簽名後送出'); if (!pass && !(note || '').trim()) throw new Error('複查不合格請填寫原因');
    df.recheck = { pass: !!pass, note: (note || '').trim(), at: Date.now(), by, sig };
    (df.history = df.history || []).push({ at: Date.now(), text: pass ? `${by} 缺失複查合格並簽名，結案` : `${by} 缺失複查不合格並簽名，退回重新改善：${df.recheck.note}` });
    if (pass) { df.status = 'closed'; df.closedAt = Date.now(); df.closedBy = by; df.note = `${by} 缺失複查合格`; }
    else { df.status = 'open'; df.lastFix = df.fix; df.fix = null; df.note = '退回：' + df.recheck.note; }
    await put('defects', df); return df;
  }
  async function setDefectStatus(id, status, note) {
    const d = await get('defects', id); d.status = status; if (note != null) d.note = note; if (status === 'closed') d.closedAt = Date.now();
    (d.history = d.history || []).push({ at: Date.now(), text: note || ({ open: '轉待改善', review: '轉待複查', closed: '結案' })[status] || status }); return put('defects', d);
  }

  /* ---------- 版本控制與審查流程（v5） ---------- */
  // 審查狀態 review：draft 編輯中（廠商可修改）→ submitted 送審中（唯讀）→ locked 已定版（唯讀）；沒有 review 欄位的舊資料視為已定版
  // 版本只在「解除鎖定」時 +1：舊版維持已定版（status 改 superseded），複製新版 status:'published'、review:'draft'
  const REVIEW_TEXT = { draft: '編輯中', submitted: '送審中', locked: '已定版' };
  const reviewOf = t => (t && t.review) || 'locked';
  const tplKey = t => [t.subworkId, t.unitNo || '', t.kind, t.code].join('|');
  // 現場與新表單用的範本：依 (分項工程, 單元, 類別, 表號) 分組，取「已定版」中版本最大的一筆（不論 status 是 published 或 superseded）
  function liveTemplates(list) {
    const m = new Map();
    (list || []).forEach(t => { if (reviewOf(t) !== 'locked') return; const k = tplKey(t), o = m.get(k); if (!o || t.version > o.version) m.set(k, t); });
    return [...m.values()];
  }
  // 取同表號最新已定版版本；沒有已定版版本就丟錯（現場不出現該表單）
  async function liveOf(tpl) {
    if (!tpl) throw new Error('找不到表單範本');
    const hit = liveTemplates((await all('templates')).filter(t => tplKey(t) === tplKey(tpl)))[0];
    if (!hit) throw new Error(`表${tpl.code} ${tpl.name} 尚未經工務所核定定版，現場不能使用`);
    return hit;
  }
  // 草稿從未被現場使用，儲存一律直接覆寫（不再另存新版本）；第二個參數保留相容，不再使用
  async function saveTemplate(tpl) {
    ensureKeys(tpl);
    const old = await get('templates', tpl.id); if (old && reviewOf(old) !== 'draft') throw new Error('只有「編輯中」的範本可以儲存；送審中或已定版的範本唯讀');
    return put('templates', tpl);
  }
  // 審查動作：送審（draft→submitted）、退回（submitted→draft，須填原因）、核定（submitted→locked）、解除鎖定（locked→新版 draft，須填原因）；回傳異動後的範本（解除鎖定回傳新版）
  // v7：範本送審後寄 Email 給標案工務所所有同仁（模擬；正式版寫入系統通知佇列，SMTP 部署後才實際寄出）
  async function submitNotice(t) {
    const to = (await all('users')).filter(u => /^捷運局工務所/.test(u.role)).map(u => u.name);
    return to.length ? `已發送 Email 通知標案工務所同仁 ${to.length} 位（${to.join('、')}）` : '尚未設定工務所人員帳號，送審通知未發送';
  }
  async function reviewTemplate(id, act, by, note) {
    const t = await get('templates', id); if (!t) throw new Error('找不到表單範本');
    const st = reviewOf(t), txt = (note || '').trim(), log = { at: Date.now(), act, by: by || '', note: txt, ver: t.version };
    if (act === '送審') { if (st !== 'draft') throw new Error('只有「編輯中」的範本可以送審'); t.review = 'submitted'; log.notice = await submitNotice(t); }
    else if (act === '退回') { if (st !== 'submitted') throw new Error('只有「送審中」的範本可以退回'); if (!txt) throw new Error('請填寫退回原因'); t.review = 'draft'; }
    else if (act === '核定') { if (st !== 'submitted') throw new Error('只有「送審中」的範本可以核定'); t.review = 'locked'; }
    else if (act === '解除鎖定') {
      if (st !== 'locked' || t.status !== 'published') throw new Error('只有最新的「已定版」範本可以解除鎖定'); if (!txt) throw new Error('請填寫解除鎖定原因（例如計畫書改版）');
      t.reviewLog = (t.reviewLog || []).concat(log); t.status = 'superseded'; await put('templates', t);   // 舊版維持已定版，執行中的表單版次不變
      const nv = clone(t); nv.id = baseId(t.id) + '-v' + (t.version + 1); nv.version = t.version + 1; nv.status = 'published'; nv.review = 'draft'; nv.used = 0;
      await put('templates', nv); return nv;
    } else throw new Error('不明的審查動作');
    t.reviewLog = (t.reviewLog || []).concat(log); await put('templates', t); return t;
  }

  /* ---------- 後台示範身分（v5）----------
   * 雛型以後台右上角下拉切換身分示範「依標案權限維護」；正式版身分與權限由登入帶入：
   * 局內人員 → 人事 pub API（員工編號、單位）＋捷運團隊系統的標案權限（區段標／子標）；廠商 → 捷運團隊系統的標案權限。
   * cat：管理／捷運局／廠商；dept：工務所代碼（對應標案 sectionId）；sections：區段標權限；subs：子標／單一標權限；tenders：廠商的標案權限 */
  const ADMIN_IDS = [
    { id: 'admin', name: '系統管理員', cat: '管理', empNo: '00000', org: '第二區工程處', dept: '', sections: [], subs: [], tenders: [], label: '系統管理員（全部權限，含所有標案）' },
    { id: 'st-2J', name: '王世章', cat: '捷運局', empNo: '18130', org: '二區工程處土十所', dept: '2J', sections: ['CF670A'], subs: ['CF671'], tenders: [], label: '工務所同仁 王世章（2J 土十所，區段標 CF670A＋子標 CF671）' },
    { id: 'st-2J-b', name: '鄭彥愷', cat: '捷運局', empNo: '18415', org: '二區工程處土十所', dept: '2J', sections: ['CF670A'], subs: ['CF671'], tenders: [], label: '工務所同仁 鄭彥愷（2J 土十所，區段標 CF670A＋子標 CF671）' },
    { id: 'st-2F', name: '陳泓堯', cat: '捷運局', empNo: '11699', org: '二區工程處水環二所', dept: '2F', sections: [], subs: ['CF624H'], tenders: [], label: '工務所同仁 陳泓堯（2F 水環二所，子標 CF624H）' },
    { id: 'ven-671', name: '示範品管', cat: '廠商', empNo: 'V1001', org: '大陸工程股份有限公司', dept: '', sections: [], subs: [], tenders: ['CF671'], label: '廠商 示範品管（大陸工程，標案權限 CF671）' },
    { id: 'ven-624', name: '示範工地主任', cat: '廠商', empNo: 'V1002', org: '大陸工程股份有限公司', dept: '', sections: [], subs: [], tenders: ['CF624H'], label: '廠商 示範工地主任（大陸工程，標案權限 CF624H）' }
  ];
  // 可見標案：管理員全部；工務所同仁＝其工務所的標案（含區段標屬於該所者）；廠商＝標案權限名單內的標案
  const adminVisible = (t, who) => !!t && !!who && (who.cat === '管理' || (who.cat === '廠商' ? (who.tenders || []).includes(t.code) : tenderInDept(t, who.dept)));

  /* ---------- TM 系統參考文件介接（雛型模擬）----------
   * 正式版：後台呼叫 TM 系統 API（依標號、關鍵字、文件日期查詢文件清單與檔案），回傳格式同 TM_DOCS；
   * 雛型以下列常數模擬，並用 setTimeout 模擬 API 回應時間。欄位：no 標號、code 文件編號、name 檔案說明、note 備註、file 檔案名稱、date 文件日期 */
  const TM_DOCS = [
    { no: 'CF671', code: 'CF671-PL-0032', name: 'Y01 站連續壁工計畫書', note: '第 2 版，含品質管理章節', file: 'CF671-PL-0032_連續壁施工計畫書_R2.pdf', date: '2025-03-18' },
    { no: 'CF671', code: 'CF671-PL-0035', name: 'Y01 站開挖支撐工計畫書', note: '', file: 'CF671-PL-0035_開挖支撐施工計畫書_R1.pdf', date: '2025-06-02' },
    { no: 'CF671', code: 'CF671-PL-0041', name: '鑽掘混凝土基樁施工計畫書', note: '含試樁計畫', file: 'CF671-PL-0041_鑽掘基樁施工計畫書_R0.pdf', date: '2025-09-24' },
    { no: 'CF671', code: 'CF671-PL-0048', name: '鋼筋工程施工計畫書', note: '機械式續接器納入', file: 'CF671-PL-0048_鋼筋工程施工計畫書_R1.pdf', date: '2026-01-15' },
    { no: 'CF671', code: 'CF671-SP-0105', name: '施工規範 03310 混凝土工程', note: '依契約規範第 03310 章', file: 'CF671-SP-0105_混凝土工程規範_R1.pdf', date: '2025-02-10' },
    { no: 'CF671', code: 'CF671-SP-0112', name: '施工規範 02450 連續壁', note: '垂直度及穩定液管理', file: 'CF671-SP-0112_連續壁規範_R0.pdf', date: '2025-02-10' },
    { no: 'CF671', code: 'CF671-SP-0118', name: '施工規範 03210 鋼筋', note: '', file: 'CF671-SP-0118_鋼筋規範_R0.pdf', date: '2025-04-08' },
    { no: 'CF671', code: 'CF671-DW-C-0021', name: 'Y01 站連續壁單元配置圖', note: 'P11~P13 單元', file: 'CF671-DW-C-0021_連續壁單元配置圖_R3.pdf', date: '2025-11-05' },
    { no: 'CF671', code: 'CF671-DW-C-0034', name: '導溝詳圖', note: '', file: 'CF671-DW-C-0034_導溝詳圖_R1.pdf', date: '2026-02-20' },
    { no: 'CF624H', code: 'CF624H-PL-0006', name: '水電環控施工品質計畫書', note: '', file: 'CF624H-PL-0006_水電環控品質計畫書_R1.pdf', date: '2025-07-14' },
    { no: 'CF624H', code: 'CF624H-SP-0021', name: '施工規範 15010 管路及配件', note: '', file: 'CF624H-SP-0021_管路及配件規範_R0.pdf', date: '2025-05-12' },
    { no: 'CF624H', code: 'CF624H-DW-E-0012', name: 'Y01 站電力系統單線圖', note: '高低壓配電', file: 'CF624H-DW-E-0012_電力系統單線圖_R2.pdf', date: '2025-12-09' },
    { no: 'CF624H', code: 'CF624H-DW-E-0015', name: 'Y01 站接地系統圖', note: '', file: 'CF624H-DW-E-0015_接地系統圖_R1.pdf', date: '2026-03-03' },
    { no: 'CF624H', code: 'CF624H-DW-M-0008', name: 'Y01 站空調通風系統圖', note: '含排煙系統', file: 'CF624H-DW-M-0008_空調通風系統圖_R0.pdf', date: '2026-04-27' },
    { no: 'CF670A', code: 'CF670A-PL-0001', name: '區段標施工品質計畫書', note: '全區段標共用', file: 'CF670A-PL-0001_區段標施工品質計畫書_R4.pdf', date: '2025-01-20' },
    { no: 'CF670A', code: 'CF670A-PL-0003', name: '區段標環境保護計畫書', note: '', file: 'CF670A-PL-0003_環境保護計畫書_R2.pdf', date: '2025-08-30' },
    { no: 'CF670A', code: 'CF670A-SP-0001', name: '共同施工規範 01450 品質管制', note: '', file: 'CF670A-SP-0001_品質管制規範_R1.pdf', date: '2025-03-04' },
    { no: 'CF670A', code: 'CF670A-DW-G-0002', name: '區段標路線平面圖', note: '', file: 'CF670A-DW-G-0002_路線平面圖_R0.pdf', date: '2026-05-18' }
  ];
  // 模擬 TM API：約 0.4 秒回應；no 可為標號字串或陣列（空白＝全部）；kw 比對文件編號、檔案說明、備註、檔案名稱；from／to 比對文件日期（yyyy-mm-dd，含起訖）
  function tmSearch({ no, kw, from, to } = {}) {
    const nos = [].concat(no || []).filter(Boolean), k = String(kw || '').trim().toLowerCase();
    return new Promise(res => setTimeout(() => res(clone(TM_DOCS.filter(x => (!nos.length || nos.includes(x.no)) && (!k || [x.code, x.name, x.note, x.file].some(v => String(v || '').toLowerCase().includes(k))) && (!from || x.date >= from) && (!to || x.date <= to)))), 400));
  }
  // 雛型：由程式組一個最小 PDF（內容為 ASCII 的 "TM document (prototype)" 與文件編號），回傳參考文件的 file 物件（dataURL）
  function tmPdfFile(code, fileName) {
    const text = s => String(s).replace(/[^\x20-\x7e]/g, '?').replace(/([()\\])/g, '\\$1'), stream = `BT /F1 16 Tf 24 150 Td (${text('TM document (prototype)')}) Tj 0 -28 Td (${text(code)}) Tj ET`;
    const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 360 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
      `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
    let pdf = '%PDF-1.4\n'; const offs = [];
    objs.forEach((o, i) => { offs.push(pdf.length); pdf += `${i + 1} 0 obj\n${o}\nendobj\n`; });
    const xref = pdf.length; pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offs.map(o => String(o).padStart(10, '0') + ' 00000 n \n').join('') + `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
    return { name: fileName, size: pdf.length, type: 'application/pdf', data: 'data:application/pdf;base64,' + btoa(pdf), at: Date.now() };
  }

  window.QMS = {
    ready, open, all, get, put, del, seed, getParams, trackOutbox, getOutbox, clearOutbox, resetOutbox, onOutbox: f => outFns.push(f), onChange: f => listeners.push(f),
    LINKED, JUDGE, STAGES, DEF_STAGES, stagesOf, stageName, HOLD_TEXT, REQ_TEXT, H, D,
    fmtDT, fmtD, fmtFull, toLocalInput, fromLocalInput, nextHour, atDay, relTime, uid, clone, hashOf,
    stageItems, stageDone, lockReason, holdState,
    PERM_ITEMS, PUB_STAFF, pubStaff, getPermUsers, setPermUser, userCat, getAudit, getLogins, logAction, logLogin, logLogout,
    STEP_TEXT, PROJ_TYPE_TEXT, LINE_NAMES, LINE_ORDER, lineOf, tLines, DEPTS, rocDate, sortTenders, tenderFromProj, tLabel, tenderInDept, projKey, projOptions,
    tickOverdue, newSelfCheck, saveSelf, applyHold, schedule, reject, spotOptions, startInspection, cancelInspection, withdrawDefect, reportFix, closeNotice, editLock, editUnlock, markUploaded, sigUpAt, setDepts, EDIT_LOCK_MS, recheckDefect, voidSelfCheck, findSelfDup, addAttachment, delAttachment, newSpotCheck, autoNa, migrateSpots, wfLock, wfCancel, wfUpload, wfVendorSign, wfClose, wfUnfreeze, pdfBlobUrl, downloadPdf, downloadAny, openAny, canPreview, fileToDataUrl, fmtSize, dataUrlSize, createDefect, isSelfDefect, finalizeSelf, finalizeSpot, setDefectStatus, saveTemplate, putMany, I, ensureKeys, baseId,
    REVIEW_TEXT, reviewOf, liveTemplates, liveOf, reviewTemplate, ADMIN_IDS, adminVisible, TM_DOCS, tmSearch, tmPdfFile
  };
})();
