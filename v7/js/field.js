/* 現場作業頁 (RWD：平板／手機) - Vue 3 全域版 + IndexedDB */
const { createApp, reactive, ref, computed, watch, onMounted, nextTick } = Vue;

createApp({
  setup() {
    const Q = QMS;
    const d = reactive({ tenders: [], subworks: [], templates: [], selfChecks: [], requests: [], spotChecks: [], defects: [], docs: [], users: [], params: {} });
    const loaded = ref(false), now = ref(Date.now());
    const view = ref('todo'), todoTab = ref('hold'), tenderSel = ref('all');
    const role = ref((() => { try { return localStorage.getItem('qms7-role') || 'contractor'; } catch (e) { return 'contractor'; } })());
    const isSup = computed(() => role.value !== 'contractor'), isDirector = computed(() => role.value === 'director');
    watch(role, v => { try { localStorage.setItem('qms7-role', v); } catch (e) { /* ignore */ } });
    // 捷運局工務所（同仁／主任）依單位區分標案權限：2J／2B／2F，規則同後台（標案本身或其區段標屬於該單位）
    const dept = ref((() => { try { return localStorage.getItem('qms7-field-dept') || '2J'; } catch (e) { return '2J'; } })());
    watch(dept, v => { try { localStorage.setItem('qms7-field-dept', v); } catch (e) { /* ignore */ } });
    const deptName = computed(() => (Q.DEPTS.find(x => x.id === dept.value) || {}).name || '');
    watch([role, dept], () => { if (loaded.value) load().then(() => loadPrep()); });
    // 目前身分 → 對應帳號（模擬捷運團隊系統／EIP 登入帶入）（不再寫死姓名與單位）
    // v4：廠商只有一種身分「施工廠商人員」，有該標案權限（承攬廠商）的人都可擔任檢查人員與工地授權代表簽認
    const VENDOR = '施工廠商人員';
    const ROLE_NAME = { contractor: VENDOR, supervisor: '捷運局工務所同仁', director: '捷運局工務所主任' };
    const userOf = (roleName, org) => d.users.find(u => u.role === roleName && (!org || u.org === org)) || d.users.find(u => u.role === roleName) || null;
    const vendorsOf = co => d.users.filter(u => u.role === VENDOR && (!co || u.org === co));
    // 廠商身分：可選擇以哪一位廠商人員帳號操作（雛型示範；正式版由捷運團隊帳號登入帶入）
    const vendorId = ref((() => { try { return localStorage.getItem('qms7-vendor') || ''; } catch (e) { return ''; } })());
    watch(vendorId, v => { try { localStorage.setItem('qms7-vendor', v); } catch (e) { /* ignore */ } if (loaded.value) load().then(() => loadPrep()); });
    const vendorUser = () => d.users.find(u => u.id === vendorId.value && u.role === VENDOR) || d.users.find(u => u.role === VENDOR) || null;
    const allDepts = ref(Q.DEPTS.slice());
    const me = computed(() => { const t = ROLE_NAME[role.value], u = role.value === 'contractor' ? vendorUser() : userOf(t); return { id: u ? u.id : '', name: u ? u.name : `（未設定${t}帳號）`, org: role.value !== 'contractor' && deptName.value ? `${deptName.value}（${dept.value}）` : (u ? u.org : ''), title: t }; });
    const online = ref(navigator.onLine); window.addEventListener('online', () => { online.value = true; }); window.addEventListener('offline', () => { online.value = false; });
    const wide = ref(window.matchMedia('(min-width: 900px)').matches);
    window.matchMedia('(min-width: 900px)').addEventListener('change', e => { wide.value = e.matches; });
    const toastMsg = ref(''), toastNg = ref(false); let tt;
    function toast(m, ng) { toastMsg.value = m; toastNg.value = !!ng; clearTimeout(tt); tt = setTimeout(() => { toastMsg.value = ''; }, 2800); }

    async function load() {
      const names = ['tenders', 'subworks', 'templates', 'selfChecks', 'requests', 'spotChecks', 'defects', 'docs', 'users'];
      const res = await Promise.all(names.map(s => Q.all(s)).concat([Q.getParams()]));
      names.forEach((n, i) => { d[n] = res[i]; }); d.params = res[names.length];
      // 全局：工務單位清單依已加入的標案補齊
      Q.setDepts(d.tenders.flatMap(t => [{ id: t.sectionId, name: t.sectionName }, t.parentSectionId ? { id: t.parentSectionId, name: t.parentSectionName || t.parentSectionId } : null]).filter(Boolean)); allDepts.value = Q.DEPTS.slice();
      // v4：廠商只看本身承攬的標案；工務所身分只看本單位的標案
      if (role.value === 'contractor') {
        const u = vendorUser(), co = u ? u.org : '\u0000';
        const vis = new Set(d.tenders.filter(t => t.contractor === co).map(t => t.id)), inT = x => vis.has(x.tenderId), keys = new Set(d.tenders.filter(t => vis.has(t.id)).map(Q.projKey));
        d.tenders = d.tenders.filter(t => vis.has(t.id)); ['subworks', 'templates', 'selfChecks', 'requests', 'spotChecks', 'defects'].forEach(n => { d[n] = d[n].filter(inT); }); d.docs = d.docs.filter(x => keys.has(x.projKey));
      } else {
        const vis = new Set(d.tenders.filter(t => Q.tenderInDept(t, dept.value)).map(t => t.id)), inT = x => vis.has(x.tenderId), keys = new Set(d.tenders.filter(t => vis.has(t.id)).map(Q.projKey));
        d.tenders = d.tenders.filter(t => vis.has(t.id)); ['subworks', 'templates', 'selfChecks', 'requests', 'spotChecks', 'defects'].forEach(n => { d[n] = d[n].filter(inT); }); d.docs = d.docs.filter(x => keys.has(x.projKey));
      }
      if (tenderSel.value !== 'all' && !d.tenders.some(t => t.id === tenderSel.value)) tenderSel.value = 'all';
      d.tenders = Q.sortTenders(d.tenders);
      now.value = Date.now(); loaded.value = true;
    }
    const tplOf = id => d.templates.find(t => t.id === id);
    // 參考文件：依區段標／單一標篩選
    const docProj = ref('');
    const docList = computed(() => d.docs.filter(x => !x.disabled).filter(x => !docProj.value || x.projKey === docProj.value).sort((a, b) => (a.projKey || '').localeCompare(b.projKey || '') || a.code.localeCompare(b.code)));
    const rel = ts => Q.relTime(ts, now.value);
    const inTender = x => tenderSel.value === 'all' || x.tenderId === tenderSel.value;
    const hh = ts => { const t = new Date(ts); return String(t.getHours()).padStart(2, '0') + ':' + String(t.getMinutes()).padStart(2, '0'); };
    const todayLabel = computed(() => { const t = new Date(now.value); return `${t.getMonth() + 1}/${String(t.getDate()).padStart(2, '0')}（${'日一二三四五六'[t.getDay()]}）`; });

    /* ---------- 照片：壓浮水印＋壓縮 ---------- */
    let lastGps = null;
    function getGps() {
      return new Promise(res => {
        if (!navigator.geolocation) return res(lastGps);
        setTimeout(() => res(lastGps), 2000); // 使用者未回應定位授權時不卡住拍照
        navigator.geolocation.getCurrentPosition(p => { lastGps = `${p.coords.latitude.toFixed(5)},${p.coords.longitude.toFixed(5)}`; res(lastGps); }, () => res(lastGps), { timeout: 1500, maximumAge: 60000 });
      });
    }
    async function stamp(srcDrawFn, w, h, label, album) {
      const c = document.createElement('canvas'); c.width = w; c.height = h; const g = c.getContext('2d'); srcDrawFn(g, w, h);
      const gps = await getGps(); const bar = Math.max(36, Math.round(h * 0.09)); g.fillStyle = 'rgba(15,23,42,.78)'; g.fillRect(0, h - bar, w, bar);
      g.fillStyle = '#fff'; g.font = `${Math.round(bar * 0.38)}px sans-serif`;
      g.fillText(`${Q.fmtFull(Date.now())}・${label}`, 10, h - bar * 0.55); g.fillText(album ? `相簿上傳（檔案時間 ${Q.fmtFull(album)}）・GPS ${gps || '未取得'}` : `GPS ${gps || '未取得'}`, 10, h - bar * 0.12);
      const maxB = (Number(d.params.photoMaxKB) || 400) * 1024; let q = 0.85, url = c.toDataURL('image/jpeg', q);
      while (url.length * 0.75 > maxB && q > 0.2) { q -= 0.1; url = c.toDataURL('image/jpeg', q); }
      return url;
    }
    function fileToPhoto(file, label, album) {
      return new Promise((resolve, reject) => {
        const img = new Image(), u = URL.createObjectURL(file);
        img.onload = async () => { const s = Math.min(1, 1280 / Math.max(img.width, img.height)), w = Math.round(img.width * s), h = Math.round(img.height * s); const r = await stamp(g => g.drawImage(img, 0, 0, w, h), w, h, label, album ? (file.lastModified || Date.now()) : 0); URL.revokeObjectURL(u); resolve(r); };
        img.onerror = reject; img.src = u;
      });
    }
    // v4（C-05）：可現場拍照或從相簿選取；相簿照片浮水印標示「相簿上傳」與檔案時間；取不到 GPS 仍可上傳
    const photoPick = ref(null);
    function pickPhoto(label, cb) { photoPick.value = { label, cb }; }
    function doPickPhoto(album) {
      const p = photoPick.value; photoPick.value = null; if (!p) return;
      const i = document.createElement('input'); i.type = 'file'; i.accept = 'image/*'; if (!album) i.setAttribute('capture', 'environment');
      i.onchange = async () => { if (i.files[0]) { try { p.cb(await fileToPhoto(i.files[0], p.label, album)); } catch (e) { toast('照片處理失敗', true); } } }; i.click();
    }
    async function demoPhoto(label, cb) {
      cb(await stamp((g, w, h) => { const gr = g.createLinearGradient(0, 0, w, h); gr.addColorStop(0, '#cbd5e1'); gr.addColorStop(1, '#94a3b8'); g.fillStyle = gr; g.fillRect(0, 0, w, h); g.fillStyle = '#475569'; g.font = '28px sans-serif'; g.fillText('示範照片', 20, 50); }, 640, 480, label));
    }

    /* ---------- 待辦 ---------- */
    const reqCls = r => ({ pending: 'warn', scheduled: 'blue', inspecting: 'blue', passed: 'ok', failed: 'ng', rejected: 'ng' }[r.status]);
    const todoReqs = computed(() => d.requests.filter(r => ['pending', 'scheduled', 'inspecting'].includes(r.status) && inTender(r)).sort((a, b) => a.scheduledAt - b.scheduledAt));
    const draftSpots = computed(() => isSup.value ? d.spotChecks.filter(s => s.status === 'draft' && s.fillMode !== 'pdf' && inTender(s)) : []);
    const openDefects = computed(() => d.defects.filter(x => x.status !== 'closed' && inTender(x)));
    // PDF 表單簽辦待辦：依目前身分，只列出「輪到我」的表單
    const pdfTodos = computed(() => {
      const out = [], nm = me.value.name, push = (kind, rec, act) => out.push({ kind, rec, act });
      d.selfChecks.filter(s => s.fillMode === 'pdf' && inTender(s) && s.wfStatus !== '已結案').forEach(s => {
        if (role.value !== 'contractor') return; const st = s.wfStatus;
        if (st === '鎖定中') { if (s.lockedBy === nm) push('self', s, '您已鎖定，請上傳並簽名'); }
        else if (st === '待流轉') push('self', s, s.lastUpdatedBy === nm ? '請辦理憑證加簽結案' : '可下載續填');
        else if (st === '未開始') push('self', s, '請下載空白範本並鎖定');
      });
      d.spotChecks.filter(s => s.fillMode === 'pdf' && inTender(s) && s.wfStatus !== '已結案').forEach(s => {
        const st = s.wfStatus;
        if (role.value === 'contractor') { if (st === '待廠商簽名') push('spot', s, '請簽名後上傳'); return; }
        if (st === '鎖定中') { if (s.lockedBy === nm) push('spot', s, '您已鎖定，請上傳並簽名'); }
        else if (st === '未開始') push('spot', s, '請下載空白範本並鎖定');
        else if (st === '待流轉') push('spot', s, '待局內人員續填');
        else if (st === '待主任加簽' && isDirector.value) push('spot', s, '請以憑證加簽結案');
      });
      return out.sort((a, b) => (b.rec.updatedAt || b.rec.createdAt) - (a.rec.updatedAt || a.rec.createdAt));
    });
    // 廠商：被退回、尚未重新申請的停留點
    const rejectedCards = computed(() => isSup.value ? [] : d.requests.filter(r => r.status === 'rejected' && r.scId && inTender(r)).map(r => ({ r, sc: d.selfChecks.find(s => s.id === r.scId) })).filter(x => x.sc && x.sc.status === 'draft' && ((x.sc.hold || {})[x.r.itemNo] || {}).requestId === x.r.id && Q.holdState(x.sc, x.r.itemNo) === 'none'));
    const defTodos = computed(() => openDefects.value.filter(defMine));
    const todoCount = computed(() => todoReqs.value.length + rejectedCards.value.length + draftSpots.value.length + pdfTodos.value.length + defTodos.value.length);
    const openPdfTodo = x => x.kind === 'self' ? openSc(x.rec.id) : openSpot(x.rec.id);
    const holdFilter = ref('all');
    const holdsList = computed(() => d.requests.filter(r => holdFilter.value === 'all' || r.status === holdFilter.value).sort((a, b) => b.appliedAt - a.appliedAt));

    /* 請求詳情面板 */
    const selReqId = ref(null), sched = reactive({ dt: '', reason: '', rejecting: false, cancelling: false, tplId: '', tplOpts: [] });
    const selReq = computed(() => d.requests.find(r => r.id === selReqId.value));
    function selectReq(r) { selReqId.value = r.id; sched.dt = Q.toLocalInput(r.scheduledAt); sched.reason = ''; sched.rejecting = false; sched.cancelling = false; sched.tplOpts = []; sched.tplId = ''; Q.spotOptions(r.id).then(o => { if (selReqId.value !== r.id) return; sched.tplOpts = o.tpls.map(t => ({ id: t.id, name: t.name, pdf: t.fillMode === 'pdf' })); sched.tplId = o.def ? o.def.id : ''; }); }
    const reqText = r => { const sc = d.selfChecks.find(s => s.id === r.scId); return sc && sc.answers[r.itemNo] ? sc.answers[r.itemNo].text || '' : ''; };
    const reqPhotos = r => { const sc = d.selfChecks.find(s => s.id === r.scId); const a = sc && sc.answers[r.itemNo]; return a && a.photos && a.photos.length ? a.photos : Array.from({ length: r.photoCount || 0 }, () => '*'); };
    const lockedAfter = r => { const sc = d.selfChecks.find(s => s.id === r.scId), tpl = sc && tplOf(sc.templateId); return tpl ? tpl.items.filter(i => i.hold && i.no > r.itemNo && Q.holdState(sc, i.no) !== 'passed').map(i => i.name) : []; };
    async function doSchedule() { const ts = Q.fromLocalInput(sched.dt); if (!ts) return toast('請選擇時間', true); const r = selReq.value; await Q.schedule(r.id, ts, me.value.name, r.status === 'scheduled'); await load(); toast('已排定並通知廠商'); }
    async function doReject() { if (!sched.reason.trim()) return toast('請填寫退回原因', true); await Q.reject(selReq.value.id, sched.reason); sched.rejecting = false; await load(); toast('已退回申請'); }
    async function doCancel() { try { await Q.cancelInspection(selReq.value.id, sched.reason, me.value.name); sched.cancelling = false; sched.reason = ''; await load(); toast('已取消會驗，抽查紀錄草稿已作廢'); } catch (e) { toast(e.message, true); } }
    async function doStart(r) { try { const req = r || selReq.value; const sp = await Q.startInspection(req.id, !r && sched.tplId ? sched.tplId : undefined); await load(); openSpot(sp.id); } catch (e) { toast(e.message, true); } }

    /* ---------- 自主檢查清單 / 新增 ---------- */
    /* ---------- 自主檢查／抽查紀錄清單的篩選：標號 → 工項 → 單元 → 表單（選項只列清單中實際有的資料） ---------- */
    const NO_UNIT = '__none__';
    const fc = reactive({ proj: '', tender: '', sw: '', unit: '', tpl: '' }), fsp = reactive({ proj: '', tender: '', sw: '', unit: '', tpl: '' });
    const projOf = x => Q.projKey(d.tenders.find(t => t.id === x.tenderId));
    const projOpts = computed(() => Q.projOptions(d.tenders));
    const tplKey = x => (tplOf(x.templateId) || {}).code || x.templateCode || x.templateName;
    const tplLabel = x => { const t = tplOf(x.templateId); return x.templateCode || (t && t.kind === 'self') ? `表${tplKey(x)} ${x.templateName}` : x.templateName; };
    const F_LV = ['proj', 'tender', 'sw', 'unit', 'tpl'];
    const passF = (f, x, upto) => { const n = upto === 'all' ? 9 : F_LV.indexOf(upto) - 1;
      return (n < 0 || !f.proj || projOf(x) === f.proj) && (n <= 0 || !f.tender || x.tenderId === f.tender) && (n <= 1 || !f.sw || x.subworkId === f.sw) && (n <= 2 || !f.unit || (f.unit === NO_UNIT ? !x.unit : x.unit === f.unit)) && (n <= 3 || !f.tpl || tplKey(x) === f.tpl); };
    const uniq = (arr, key) => { const m = new Map(); arr.forEach(x => { const k = key(x); if (k[0] !== undefined && k[0] !== '' && !m.has(k[0])) m.set(k[0], k[1]); }); return [...m].map(([v, l]) => ({ v, l })); };
    function filterOpts(list, f) {
      const swName = id => { const s = d.subworks.find(x => x.id === id); return s ? `${s.no}、${s.name}` : id; };
      const tenders = d.tenders.filter(t => !f.proj || Q.projKey(t) === f.proj).map(t => ({ v: t.id, l: Q.tLabel(t) })).sort((a, b) => a.l.localeCompare(b.l));   // 標號列出（所選區段標下的）全部標案
      const sws = uniq(list.filter(x => passF(f, x, 'sw')), x => [x.subworkId, swName(x.subworkId)]).sort((a, b) => ((d.subworks.find(s => s.id === a.v) || {}).order ?? 99) - ((d.subworks.find(s => s.id === b.v) || {}).order ?? 99));
      const l3 = list.filter(x => passF(f, x, 'unit')), units = uniq(l3.filter(x => x.unit), x => [x.unit, x.unit]).sort((a, b) => a.v.localeCompare(b.v, 'zh-Hant', { numeric: true }));
      if (units.length && l3.some(x => !x.unit)) units.push({ v: NO_UNIT, l: '（無單元）' });
      const tpls = uniq(list.filter(x => passF(f, x, 'tpl')), x => [tplKey(x), tplLabel(x)]).sort((a, b) => a.v.localeCompare(b.v, 'zh-Hant', { numeric: true }));
      return { projs: projOpts.value, tenders, sws, units, tpls };
    }
    // 上層改變時，清掉已經不存在的下層選擇
    function fixF(f, o) { if (f.proj && !o.projs.some(x => x.v === f.proj)) f.proj = ''; if (f.tender && !o.tenders.some(x => x.v === f.tender)) f.tender = ''; if (f.sw && !o.sws.some(x => x.v === f.sw)) f.sw = ''; if (f.unit && !o.units.some(x => x.v === f.unit)) f.unit = ''; if (f.tpl && !o.tpls.some(x => x.v === f.tpl)) f.tpl = ''; }
    function setF(f, lv, v) { f[lv] = v; F_LV.slice(F_LV.indexOf(lv) + 1).forEach(k => { f[k] = ''; }); if (lv === 'tender' || lv === 'proj') tenderSel.value = f.tender || 'all'; }
    const clearF = f => { f.proj = ''; f.tender = ''; f.sw = ''; f.unit = ''; f.tpl = ''; tenderSel.value = 'all'; };
    watch(tenderSel, v => { const t = v === 'all' ? '' : v; [fc, fsp].forEach(f => { if (f.tender !== t) setF(f, 'tender', t); }); }, { immediate: true });
    const scAll = computed(() => d.selfChecks.slice().sort((a, b) => b.updatedAt - a.updatedAt));
    const scOpts = computed(() => { const o = filterOpts(scAll.value, fc); fixF(fc, o); return o; });
    const scList = computed(() => scAll.value.filter(x => passF(fc, x, 'all')));
    const scProgress = sc => { if (sc.fillMode === 'pdf') return { n: sc.pdfFile ? 1 : 0, total: 1 }; const t = tplOf(sc.templateId); return { n: Object.values(sc.answers).filter(a => a.judge).length, total: t ? t.items.length : 0 }; };
    const newForm = ref(null);
    // 新增表單的三層選擇：標號 → 工項(分項工程) → 表單
    const byOrder = (a, b) => (a.order == null ? 1e9 : a.order) - (b.order == null ? 1e9 : b.order);
    // 標號 → 工項 → 單元（工項有設定單元才出現）→ 表單；表單只列「該單元」的範本，未指定單元則列分項工程層的範本
    // v5：新表單與離線準備只用「最新的已定版版本」（草稿、送審中的版本現場看不到；執行中的表單已記住 templateId，版次不變）
    const liveTpls = computed(() => Q.liveTemplates(d.templates));
    const tplAll = (sid, kind) => liveTpls.value.filter(t => t.subworkId === sid && t.kind === kind);
    const tplOpts = (sid, kind, unit) => tplAll(sid, kind).filter(t => (t.unitNo || '') === (unit || '')).sort((a, b) => byOrder(a, b) || b.items.length - a.items.length);
    const swOpts = (tid, kind) => d.subworks.filter(s => s.tenderId === tid && tplAll(s.id, kind).length).sort(byOrder);
    // 單元選單：只列有該類表單的單元；若分項工程層也有範本，多一個「不指定單元」
    const unitOpts = (sid, kind) => { const sw = d.subworks.find(s => s.id === sid), l = ((sw && sw.unitList) || []).filter(u => tplOpts(sid, kind, u).length); return l.length && tplOpts(sid, kind, '').length ? [''].concat(l) : l; };
    const ut = (u, pre) => u ? (pre || '') + '單元 ' + u : '';
    const where = (unit, swName) => unit ? '單元 ' + unit : swName;
    // 標號選單「全部」：所有標案同屬一個區段標時顯示該區段標
    const allTenderLabel = computed(() => { const ps = [...new Set(d.tenders.map(t => t.parentCode || ''))]; return ps.length === 1 && ps[0] ? `${ps[0]} 區段標` : '全部標案'; });
    const tenderOpts = () => d.tenders.slice();
    function cascade(f, kind, from) {
      if (from === 'tender') f.subworkId = (swOpts(f.tenderId, kind)[0] || {}).id || '';
      if (from === 'tender' || from === 'sw') { const u = unitOpts(f.subworkId, kind); f.unit = u.includes(f.unit) ? f.unit : (u[0] || ''); }
      if (from !== 'tpl') f.templateId = (tplOpts(f.subworkId, kind, f.unit)[0] || {}).id || '';
      f.dupWarn = ''; f.forceDup = false;
    }
    function newFormInit(kind, unit) {
      const ts = tenderOpts().filter(x => swOpts(x.id, kind).length), t = ts.find(x => x.id === tenderSel.value) || ts[0] || tenderOpts()[0] || {}; const f = { tenderId: t.id || '', subworkId: '', templateId: '', unit: unit || '', location: '', dupWarn: '', forceDup: false }; cascade(f, kind, 'tender');
      // 指定單元時：找出設定了該單元的工項並預先選好
      if (unit) { const hit = d.subworks.find(s => (s.unitList || []).includes(unit) && unitOpts(s.id, kind).includes(unit)); if (hit) { f.tenderId = hit.tenderId; f.subworkId = hit.id; f.unit = unit; cascade(f, kind, 'unit'); } else toast(`後台尚未設定單元 ${unit} 的表單，請手動選擇`, true); }
      return f;
    }
    function openNew(unit) { newForm.value = newFormInit('self', unit); }
    /* 建立表單：避免連點；失敗或太久沒回應都要讓使用者看得到 */
    const creating = ref(false);
    async function runCreate(job) {
      if (creating.value) return; creating.value = true;
      const slow = setTimeout(() => { creating.value = false; toast('本機資料庫沒有回應，請關閉此分頁後重新開啟', true); }, 8000);
      try { await job(); } catch (e) { console.error(e); toast('建立失敗：' + (e && (e.message || e.name) || e), true); } finally { clearTimeout(slow); creating.value = false; }
    }
    const createSc = () => runCreate(doCreateSc), createSpot = () => runCreate(doCreateSpot);
    async function doCreateSc() {
      const f = newForm.value; if (!f.tenderId || !f.subworkId || !f.templateId) return toast('請依序選擇標號、工項、表單', true);
      if (unitOpts(f.subworkId, 'self').length && !unitOpts(f.subworkId, 'self').includes(f.unit)) return toast('請選擇單元', true);
      // 同標案、工項、單元、表號只能填寫一次：已存在（填寫中或已簽認）就直接開啟；要重填須先作廢
      const tpl = tplOf(f.templateId), unit = f.unit || '', sw = d.subworks.find(s => s.id === f.subworkId) || {}, w = where(unit, sw.name);
      const same = (await Q.findSelfDup({ tenderId: f.tenderId, subworkId: f.subworkId, unit, code: tpl.code }));
      if (same) { newForm.value = null; await openSc(same.id); return toast(`${w} 的表${tpl.code} 已建立過（${same.id}），同標案、工項、單元、表號只能填寫一次，已直接開啟`); }
      let sc; try { sc = await Q.newSelfCheck({ templateId: f.templateId, unit, location: f.location.trim() }); } catch (e) { return toast(e.message, true); }
      newForm.value = null; await load(); await openSc(sc.id);
    }

    /* ---------- 自主檢查表單 ---------- */
    const cur = ref(null), stageTab = ref('pre'), itemNo = ref(1), saveMsg = ref(''), docShow = ref(null), linkShow = ref(null), applyForm = ref(null);
    let saveTimer = null;
    const curTpl = computed(() => cur.value && tplOf(cur.value.templateId));
    // v4（H-01）：同一張表同一時間只允許一人編輯；被他人鎖定時唯讀
    const scLockedBy = ref(null), spLockedBy = ref(null);
    const readonly = computed(() => !cur.value || cur.value.status === 'signed' || isSup.value || !!scLockedBy.value);
    async function takeLock(store, rec, target) {
      target.value = null; if (!rec || rec.status === 'signed' || rec.voided) return;
      if (store === 'selfChecks' ? isSup.value : !isSup.value) return;   // 自主檢查表＝廠商編輯；抽查紀錄表＝工務所編輯
      const r = await Q.editLock(store, rec.id, me.value.name);
      if (!r.ok) { target.value = r; toast(`${r.by} 正在編輯此表單（${Q.fmtDT(r.at)} 起），目前僅能檢視`, true); return; }
      rec.editLock = { by: me.value.name, at: Date.now() };
    }
    const dropLock = (store, rec) => rec && Q.editUnlock(store, rec.id, me.value.name);
    const stageList = computed(() => curTpl.value ? Q.stageItems(curTpl.value, stageTab.value) : []);
    const curItem = computed(() => curTpl.value && (curTpl.value.items.find(i => i.no === itemNo.value) || curTpl.value.items[0]));
    const shownItems = computed(() => wide.value ? (curItem.value ? [curItem.value] : []) : stageList.value);
    const judged = computed(() => cur.value ? Object.values(cur.value.answers).filter(a => a.judge).length : 0);
    const total = computed(() => curTpl.value ? curTpl.value.items.length : 0);
    const stageStat = st => { if (st === 'att') return String(attList.value.length);
       const l = curTpl.value ? Q.stageItems(curTpl.value, st) : []; return `${l.filter(i => ans(i.no).judge).length}/${l.length}`; };
    const stageDone = st => curTpl.value && Q.stageDone(cur.value, curTpl.value, st);
    function ans(no) { const a = cur.value && cur.value.answers[no]; return a || { judge: null, values: {}, photos: [], note: '' }; }
    function ensure(no) { if (!cur.value.answers[no]) { const it = curTpl.value && curTpl.value.items.find(i => i.no === no); cur.value.answers[no] = { judge: null, values: {}, photos: [], note: '', text: it && it.type === 'text' ? (it.defText || '') : '' }; } return cur.value.answers[no]; }
    const lockOf = it => cur.value && curTpl.value ? Q.lockReason(cur.value, curTpl.value, it) : null;
    const hstate = it => Q.holdState(cur.value, it.no);
    const hreq = it => d.requests.find(r => r.id === ((cur.value.hold[it.no] || {}).requestId));
    // 該項簽名後不可再修改（唯一例外：停留點判 ╳ 後須改善重判 ○，才能申請會驗）
    const signLocked = (a, it) => !!(a && a.sig) && !(it.hold && a.judge === 'ng');
    const itemEditable = it => !readonly.value && !lockOf(it) && ['none', 'failed'].includes(hstate(it)) && !signLocked(ans(it.no), it);
    const itemIcon = it => { const j = ans(it.no).judge; return j === 'ok' ? '○' : j === 'ng' ? '╳' : j === 'na' ? '╱' : ''; };

    function queueSave() { if (!cur.value || cur.value.status === 'signed') return; saveMsg.value = '儲存中…'; clearTimeout(saveTimer); saveTimer = setTimeout(flush, 500); }
    async function flush() {
      clearTimeout(saveTimer); saveTimer = null; if (!cur.value || cur.value.status === 'signed') return;
      if (scLockedBy.value) return; if (cur.value.editLock && cur.value.editLock.by === me.value.name) cur.value.editLock.at = Date.now();
      await Q.saveSelf(Q.clone(cur.value)); const t = new Date(); saveMsg.value = `已自動儲存 ${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}・資料暫存於本機`;
    }
    async function openSc(id) {
      const sc = await Q.get('selfChecks', id);
      if (sc.fillMode === 'pdf') return openPdf('self', sc);
      const scx = Q.clone(sc); await takeLock('selfChecks', scx, scLockedBy);
      cur.value = reactive(scx); stageTab.value = Q.stagesOf(tplOf(sc.templateId))[0].key; saveMsg.value = '';
      const t0 = tplOf(sc.templateId); if (t0) t0.items.forEach(i => { const a = cur.value.answers[i.no] || (cur.value.answers[i.no] = { judge: null, values: {}, photos: [], note: '' }); if (i.type === 'text' && a.text === undefined) a.text = i.defText || ''; });   // 實際檢查情形：帶入範本的預設文字
      const t = tplOf(sc.templateId); if (t) { const first = t.items.find(i => !(sc.answers[i.no] || {}).judge) || t.items[0]; itemNo.value = first.no; stageTab.value = first.stage; }
      syncLinked(); view.value = 'form'; window.scrollTo(0, 0);
    }
    function gotoItem(it) { itemNo.value = it.no; stageTab.value = it.stage; }
    function setStage(st) { stageTab.value = st; if (st === 'att') return; const l = Q.stageItems(curTpl.value, st); const f = l.find(i => !ans(i.no).judge) || l[0]; if (f) itemNo.value = f.no; }
    function step(dir) { const its = curTpl.value.items, i = its.findIndex(x => x.no === itemNo.value) + dir; if (i >= 0 && i < its.length) gotoItem(its[i]); }
    function setJudge(it, j) {
      if (readonly.value) return toast(isSup.value ? '工務所同仁身分僅能檢視自主檢查表' : '表單已簽認，不可修改', true);
      const lk = lockOf(it); if (lk) return toast('項目已鎖定：' + lk, true);
      if (!['none', 'failed'].includes(hstate(it))) return toast('已申請會驗，判定不可更改', true);
      const a = ensure(it.no); if (signLocked(a, it)) return toast('該項已簽名，不可修改', true);
      if (a.judge === j) { a.judge = null; delete a.sig; dropDefect(a, it); queueSave(); return; }
      if (j === 'ok') {
        if (it.photo && !a.photos.length) return toast('此項必須拍照後才能判定 ○', true);
      }
      const prev = a.judge; a.judge = j; delete a.sig; if (j !== 'ng') dropDefect(a, it); queueSave();
      if (j !== 'na') openItemSign('self', it);   // 每一項檢查完，檢查人員即簽名
      if (it.hold && j === 'ng' && !a.defectId) {
        // 停留點判缺失：立即建立缺失追蹤；改善後重新判定 ○ 再申請會驗，會驗合格時缺失自動結案
        const c = cur.value;
        Q.createDefect({ tenderCode: c.tenderCode, title: it.name, location: `${c.tenderCode}｜${c.subworkName} ${c.unit}`, source: '自主檢查（停留點）', refId: c.id, itemNo: it.no, subworkId: c.subworkId, scId: c.id, scItemNo: it.no }).then(df => { a.defectId = df.id; queueSave(); load(); });
        toast('停留點判定缺失，已建立缺失追蹤；改善後請重新判定 ○（缺失即結案）並申請會驗');
      } else if (it.hold && j === 'ok' && prev === 'ng' && a.defectId) {
        a.fixedAt = Date.now(); Q.setDefectStatus(a.defectId, 'closed', '廠商改善後重新判定 ○，自行結案').then(load);
        toast('已改善並重新判定 ○，缺失已結案；請申請會驗');
      } else if (j === 'ng') toast('已判定缺失；檢查人員簽名後系統即開立缺失單');
      if (wide.value && j && curTpl.value) { /* 判定後不自動跳項，讓使用者可申請會驗 */ }
    }
    function addPhoto(it) { if (!itemEditable(it)) return toast('此項目目前不可編輯', true); pickPhoto(`${cur.value.tenderCode}・${where(cur.value.unit, cur.value.subworkName)}・${it.name}`, url => { ensure(it.no).photos.push(url); queueSave(); }); }
    function addDemoPhoto(it) { if (!itemEditable(it)) return toast('此項目目前不可編輯', true); demoPhoto(`${cur.value.tenderCode}・${where(cur.value.unit, cur.value.subworkName)}・${it.name}`, url => { ensure(it.no).photos.push(url); queueSave(); }); }
    function delPhoto(it, i) { if (!itemEditable(it)) return; ensure(it.no).photos.splice(i, 1); const a = ensure(it.no); if (it.photo && !a.photos.length && a.judge === 'ok') { a.judge = null; delete a.sig; } queueSave(); }
    /* 關聯子表單：連到同一單元的真實紀錄，簽認／結案後才算完成 */
    const returnTo = ref(null);
    const linkedRec = code => !cur.value ? null : d.selfChecks.filter(s => s.tenderId === cur.value.tenderId && (s.unit || '') === (cur.value.unit || '') && (cur.value.unit || s.subworkId === cur.value.subworkId) && s.templateCode === code && !s.voided && s.id !== cur.value.id).sort((a, b) => (b.status === 'signed') - (a.status === 'signed') || b.updatedAt - a.updatedAt)[0] || null;
    const linkedDone = code => { const r = linkedRec(code); return !!(r && r.status === 'signed'); };
    const linkedTpl = code => { const l = liveTpls.value.filter(t => t.kind === 'self' && t.code === code); return l.find(t => curTpl.value && t.subworkId === curTpl.value.subworkId && (t.unitNo || '') === (curTpl.value.unitNo || '')) || l.find(t => curTpl.value && t.subworkId === curTpl.value.subworkId) || l[0] || null; };
    const linkName = code => { const t = linkedTpl(code); return t ? t.name : (Q.LINKED[code] || ''); };
    const preLinked = computed(() => curTpl.value ? [...new Set(curTpl.value.items.filter(i => i.type === 'linked' && i.linked && i.stage === firstStage.value).map(i => i.linked))] : []);
    const linkStatus = code => { const r = linkedRec(code); return !r ? '尚未建立' : r.status === 'signed' ? (r.fillMode === 'pdf' ? '已結案' : '已簽認') : (r.fillMode === 'pdf' ? r.wfStatus : '填寫中'); };
    function syncLinked() {
      if (!cur.value || cur.value.status === 'signed' || !curTpl.value) return; let ch = false; cur.value.linkedRefs = cur.value.linkedRefs || {};
      curTpl.value.items.filter(i => i.type === 'linked' && i.linked).forEach(i => {
        const r = linkedRec(i.linked), done = !!(r && r.status === 'signed');
        if (!!cur.value.linked[i.linked] !== done) { cur.value.linked[i.linked] = done; ch = true; }
        if (r && cur.value.linkedRefs[i.linked] !== r.id) { cur.value.linkedRefs[i.linked] = r.id; ch = true; }
      });
      if (ch) queueSave();
    }
    async function openLinked(code) { const r = linkedRec(code); if (!r) return; returnTo.value = cur.value.id; linkShow.value = null; await flush(); openSc(r.id); }
    async function createLinked(code) {
      const t = linkedTpl(code); if (!t) return toast(`後台尚未設定表${code} 範本`, true);
      const c = cur.value; returnTo.value = c.id; linkShow.value = null; await flush();
      let sc; try { sc = await Q.newSelfCheck({ templateId: t.id, unit: c.unit, location: c.location }); } catch (e) { return toast(e.message, true); } await load(); openSc(sc.id); toast(`已建立表${code}（${where(c.unit, c.subworkName)}），完成後回主表即自動帶入`);
    }

    /* 申請停留點會驗 */
    // v7：工務所抽查開立的缺失單（同一張自檢表、同一停留點）尚未改善完成（複查結案）前，不能（重新）申請會驗
    const openSpotDefects = it => d.defects.filter(x => x.scId === cur.value.id && x.scItemNo === it.no && x.source === '抽查' && x.status !== 'closed');
    function canApply(it) { const a = ans(it.no); return it.hold && a.judge === 'ok' && !!a.sig && (!it.photo || a.photos.length) && ['none', 'failed'].includes(hstate(it)) && !readonly.value && !lockOf(it) && !openSpotDefects(it).length; }
    function openApply(it) { applyForm.value = { itemNo: it.no, dt: Q.toLocalInput(Q.atDay(1, 9, 0)), reason: '', location: cur.value.location }; }
    const applyShort = computed(() => applyForm.value ? (Q.fromLocalInput(applyForm.value.dt) - now.value) < d.params.holdAdvanceHours * Q.H : false);
    const applyHours = computed(() => applyForm.value ? Math.max(0, Math.round((Q.fromLocalInput(applyForm.value.dt) - now.value) / Q.H)) : 0);
    async function submitApply() {
      const f = applyForm.value; const ts = Q.fromLocalInput(f.dt); if (!ts) return toast('請選擇預定會驗時間', true);
      try { await flush(); const r = await Q.applyHold(cur.value.id, f.itemNo, { scheduledAt: ts, reason: f.reason, location: f.location, applicant: `${me.value.org} ${me.value.name}`.trim() }); const sc = await Q.get('selfChecks', cur.value.id); cur.value.hold = sc.hold; applyForm.value = null; await load(); toast(`已送出會驗申請 ${r.id}，Email 已通知監造`); } catch (e) { toast(e.message, true); }
    }
    const wasRejected = it => { const r = hstate(it) === 'none' && hreq(it); return r && r.status === 'rejected' ? r : null; };
    const holdText = it => wasRejected(it) ? '已退回' : Q.HOLD_TEXT[hstate(it)];

    /* 送出前總覽 */
    const summary = computed(() => { const a = cur.value ? Object.values(cur.value.answers) : []; return { ok: a.filter(x => x.judge === 'ok').length, ng: a.filter(x => x.judge === 'ng').length, na: a.filter(x => x.judge === 'na').length, photos: a.reduce((n, x) => n + (x.photos || []).length, 0) }; });
    const holdItems = computed(() => curTpl.value ? curTpl.value.items.filter(i => i.hold) : []);
    const attachCodes = computed(() => cur.value ? Object.keys(cur.value.linked).filter(k => cur.value.linked[k]).sort() : []);
    const holdPending = computed(() => cur.value ? holdItems.value.filter(i => ans(i.no).judge !== 'na' && hstate(i) !== 'passed') : []);
    const canSubmit = computed(() => judged.value === total.value && total.value > 0 && !holdPending.value.length);
    async function goSign() {
      if (judged.value < total.value) return toast(`尚有 ${total.value - judged.value} 項未判定`, true);
      { const miss = curTpl.value.items.filter(i => needSig(ans(i.no))); if (miss.length) { gotoItem(miss[0]); return toast(`尚有 ${miss.length} 項檢查人員未簽名：${miss.slice(0, 3).map(i => i.name).join('、')}${miss.length > 3 ? '…' : ''}`, true); } }
      if (holdPending.value.length) { stageTab.value = 'sum'; return toast(`尚有 ${holdPending.value.length} 個停留點未經監造放行：${holdPending.value.map(i => i.name).join('、')}`, true); }
      await flush(); openSign('self', cur.value.id);
    }
    function finishStage() {
      const order = stageTabs.value.map(s => s[0]), i = order.indexOf(stageTab.value); if (stageTab.value === 'att') return setStage(order[1]); if (!stageDone(stageTab.value)) return toast('本階段尚有項目未判定', true);
      if (order[i + 1] === 'sum') { stageTab.value = 'sum'; } else setStage(order[i + 1]);
    }
    // 階段頁籤依表單範本設定（預設施工前／中／後，可自訂如挖掘前／中／後）
    const tabsOf = t => [['att', '上傳附件']].concat(Q.stagesOf(t).map(s => [s.key, s.name]), [['sum', '總覽']]);
    const stageTabs = computed(() => tabsOf(curTpl.value));
    const firstStage = computed(() => Q.stagesOf(curTpl.value)[0].key);
    const stageNext = computed(() => {
      const l = stageTabs.value, i = l.findIndex(s => s[0] === stageTab.value); if (i < 0 || l[i][0] === 'sum' || l[i][0] === 'att') return '';
      return l[i + 1][0] === 'sum' ? '送出前總覽 ›' : `完成${l[i][1]}檢查，進入${l[i + 1][1]}`;
    });
    async function leaveForm() { await flush(); await dropLock('selfChecks', cur.value); scLockedBy.value = null; const back = returnTo.value; returnTo.value = null; cur.value = null; view.value = 'checks'; await load(); if (back) openSc(back); }

    /* ---------- 抽查紀錄（與自主檢查相同：分階段、逐項判定）---------- */
    const sp = ref(null), spStage = ref('pre'), spItemNo = ref(1), spSaveMsg = ref(''), spNew = ref(null);
    const spTpl = computed(() => sp.value && tplOf(sp.value.templateId));
    const spReq = computed(() => sp.value && d.requests.find(r => r.id === sp.value.requestId));
    const spSc = computed(() => sp.value && d.selfChecks.find(s => s.id === sp.value.scId));
    const spEditable = computed(() => sp.value && sp.value.status !== 'signed' && isSup.value && !spLockedBy.value);
    const spStageList = computed(() => spTpl.value ? Q.stageItems(spTpl.value, spStage.value) : []);
    const spCurItem = computed(() => spTpl.value && (spTpl.value.items.find(i => i.no === spItemNo.value) || spTpl.value.items[0]));
    const spShown = computed(() => wide.value ? (spCurItem.value ? [spCurItem.value] : []) : spStageList.value);
    const spItemEd = it => !!spEditable.value && !signLocked(spA(it.no), it);
    const spA = no => (sp.value && sp.value.answers[no]) || { judge: null, values: {}, photos: [], note: '' };
    const spJudged = computed(() => sp.value ? Object.values(sp.value.answers).filter(a => a.judge).length : 0);
    const spTotal = computed(() => spTpl.value ? spTpl.value.items.length : 0);
    const spSummary = computed(() => { const a = sp.value ? Object.values(sp.value.answers) : []; return { ok: a.filter(x => x.judge === 'ok').length, ng: a.filter(x => x.judge === 'ng').length, na: a.filter(x => x.judge === 'na').length, none: a.filter(x => !x.judge).length, photos: a.reduce((n, x) => n + (x.photos || []).length, 0) }; });
    const spStageStat = st => { if (st === 'att') return String(spAttList.value.length);
       const l = spTpl.value ? Q.stageItems(spTpl.value, st) : []; return `${l.filter(i => spA(i.no).judge).length}/${l.length}`; };
    const spSelfAns = it => { const sc = spSc.value; if (!sc) return null; const st = tplOf(sc.templateId), si = st && it.srcKey && st.items.find(x => x.key === it.srcKey); const no = si ? si.no : it.srcKey ? 0 : it.srcNo; return (no && sc.answers[no]) || null; };   // 未對應的抽查項目不帶廠商自檢
    const spSelfJudge = it => (spSelfAns(it) || {}).judge || null;
    const spSelfText = it => (spSelfAns(it) || {}).text || '';
    const spCalc = computed(() => ((spTpl.value || {}).calcFields || []).filter(c => (c.label || '').trim()));
    const spLocked = computed(() => spReq.value ? lockedAfter(spReq.value) : []);
    const spAll = computed(() => d.spotChecks.slice().sort((a, b) => b.createdAt - a.createdAt));
    const spOpts = computed(() => { const o = filterOpts(spAll.value, fsp); fixF(fsp, o); return o; });
    const spList = computed(() => spAll.value.filter(x => passF(fsp, x, 'all')));
    const spProgress = x => x.fillMode === 'pdf' ? { n: x.pdfFile ? 1 : 0, total: 1 } : ({ n: Object.values(x.answers || {}).filter(a => a.judge).length, total: Object.keys(x.answers || {}).length });
    let spTimer = null;
    function spSave() { if (!sp.value || sp.value.status === 'signed') return; spSaveMsg.value = '儲存中…'; clearTimeout(spTimer); spTimer = setTimeout(spFlush, 500); }
    async function spFlush() { clearTimeout(spTimer); spTimer = null; if (!sp.value || sp.value.status === 'signed' || spLockedBy.value) return; if (sp.value.editLock && sp.value.editLock.by === me.value.name) sp.value.editLock.at = Date.now(); await Q.put('spotChecks', Q.clone(sp.value)); spSaveMsg.value = '已自動儲存 ' + hh(Date.now()); }
    async function openSpot(id) {
      await Q.migrateSpots(); const rec = await Q.get('spotChecks', id);
      if (rec.fillMode === 'pdf') return openPdf('spot', rec);
      const spx = Q.clone(rec); await takeLock('spotChecks', spx, spLockedBy);
      sp.value = reactive(spx); spSaveMsg.value = ''; if (!sp.value.calc) sp.value.calc = {};
      const t = tplOf(rec.templateId);
      if (t) t.items.forEach(i => { const a = sp.value.answers[i.no] || (sp.value.answers[i.no] = { judge: null, values: {}, photos: [], note: '' }); if (i.type === 'text' && a.text === undefined) a.text = i.defText || ''; });   // 實際抽查情形：帶入範本的預設文字
      const first = t && (t.items.find(i => i.no === rec.focusNo) || t.items[0]);
      if (first) { spItemNo.value = first.no; spStage.value = first.stage; } view.value = 'spot'; window.scrollTo(0, 0);
    }
    function spGoto(it) { spItemNo.value = it.no; spStage.value = it.stage; }
    const spStageTabs = computed(() => tabsOf(spTpl.value));
    function spNextStage() { const l = spStageTabs.value, i = l.findIndex(s => s[0] === spStage.value); const n = l[Math.min(i + 1, l.length - 1)][0]; if (n === 'sum') spStage.value = 'sum'; else spSetStage(n); }
    function spSetStage(st) { spStage.value = st; if (st === 'att') return; const l = Q.stageItems(spTpl.value, st); const f = l.find(i => i.no === sp.value.focusNo) || l.find(i => !spA(i.no).judge) || l[0]; if (f) spItemNo.value = f.no; }
    function spJudge(it, j) {
      if (!spEditable.value) return toast(isSup.value ? '表單已簽認，不可修改' : '抽查紀錄由監造人員填寫（請於「我的」切換為監造）', true);
      const a = sp.value.answers[it.no]; if (signLocked(a, it)) return toast('該項已簽名，不可修改', true); if (a.judge === j) { a.judge = null; delete a.sig; dropDefect(a, it); spSave(); return; }
      if (j === 'ok' && it.photo && !a.photos.length) return toast('此項必須拍照後才能判定 ○', true);
      a.judge = j; delete a.sig; if (j !== 'ng') dropDefect(a, it); spSave(); if (j === 'ng') toast('已判定缺失；抽查人員簽名後系統即開立缺失單');
      if (j !== 'na') openItemSign('spot', it);   // 每一項抽查完，抽查人員即簽名
    }
    const spLabel = it => `${sp.value.tenderCode}・${where(sp.value.unit, sp.value.subworkName)}・${it.name}`;
    function spPhoto(it) { if (!spItemEd(it)) return toast('目前不可編輯', true); pickPhoto(spLabel(it), u => { sp.value.answers[it.no].photos.push(u); spSave(); }); }
    function spDemoPhoto(it) { if (!spItemEd(it)) return toast('目前不可編輯', true); demoPhoto(spLabel(it), u => { sp.value.answers[it.no].photos.push(u); spSave(); }); }
    function spDelPhoto(it, i) { if (!spItemEd(it)) return; const a = sp.value.answers[it.no]; a.photos.splice(i, 1); if (it.photo && !a.photos.length && a.judge === 'ok') { a.judge = null; delete a.sig; } spSave(); }
    async function spGoSign() {
      if (!spEditable.value) return toast('抽查紀錄由監造人員填寫', true);
      const f = sp.value.focusNo; if (f && !sp.value.answers[f].judge) { spGoto(spTpl.value.items.find(i => i.no === f)); return toast('請先判定本次會驗項目：' + sp.value.title, true); }
      if (!f && !spJudged.value) return toast('請至少抽查並判定一個項目', true);
      { const miss = spTpl.value.items.filter(i => needSig(sp.value.answers[i.no])); if (miss.length) { spGoto(miss[0]); return toast(`尚有 ${miss.length} 項抽查人員未簽名：${miss.slice(0, 3).map(i => i.name).join('、')}${miss.length > 3 ? '…' : ''}`, true); } }
      Q.autoNa(sp.value); await spFlush(); openSign('spot', sp.value.id);
    }
    async function leaveSpot() { await spFlush(); await dropLock('spotChecks', sp.value); spLockedBy.value = null; sp.value = null; view.value = 'spots'; await load(); }
    function openSpotNew() { spNew.value = newFormInit('spot'); }
    async function doCreateSpot() {
      const f = spNew.value; if (!f.tenderId || !f.subworkId || !f.templateId) return toast('請依序選擇標號、工項、表單', true);
      if (unitOpts(f.subworkId, 'spot').length && !unitOpts(f.subworkId, 'spot').includes(f.unit)) return toast('請選擇單元', true);
      const rec = await Q.newSpotCheck({ templateId: f.templateId, unit: f.unit || '', location: f.location.trim() }); spNew.value = null; await load(); await openSpot(rec.id);
    }

    /* ---------- 空白範本（PDF）工作流程：下載鎖定 → 上傳續填 → 現地手寫簽名 → 憑證加簽結案 ---------- */
    const pf = ref(null), pfPreview = ref(false), pfUrl = ref('');
    const wfUp = ref(null), wfCert = ref(null), wfVen = ref(null), wfUnf = ref(null);
    const pfTpl = computed(() => pf.value && tplOf(pf.value.rec.templateId));
    const pfRec = computed(() => pf.value && pf.value.rec);
    const pfSelf = computed(() => pf.value && pf.value.kind === 'self');
    const pfSt = computed(() => pfRec.value ? pfRec.value.wfStatus : '');
    const wfCls = st => st === '已結案' ? 'ok' : st === '未開始' ? '' : 'warn';
    const pfOperator = computed(() => pfSelf.value ? role.value === 'contractor' : isSup.value);
    const pfCanLock = computed(() => pfOperator.value && ['未開始', '待流轉'].includes(pfSt.value));
    const pfIsLocker = computed(() => pfSt.value === '鎖定中' && pfRec.value.lockedBy === me.value.name);
    const pfCanClose = computed(() => pfSelf.value ? (pfSt.value === '待流轉' && pfRec.value.lastUpdatedBy === me.value.name && role.value === 'contractor') : (pfSt.value === '待主任加簽' && isDirector.value));
    const pfCanVendor = computed(() => !pfSelf.value && pfSt.value === '待廠商簽名' && role.value === 'contractor');
    const pfCanUnfreeze = computed(() => pfSt.value === '已結案' && pfRec.value.lastUpdatedBy === me.value.name && !(pf.value.kind === 'spot' && pfRec.value.requestId));
    const pfHint = computed(() => {
      const st = pfSt.value, r = pfRec.value; if (!r) return '';
      if (st === '鎖定中') return pfIsLocker.value ? '您已鎖定本表。請離線填寫並簽名後，按「上傳並簽名」；不需要時可「取消鎖定」。' : `本表由「${r.lockedBy}」鎖定中，僅鎖定人可上傳或取消。`;
      if (st === '待流轉') return pfSelf.value ? (pfCanClose.value ? '已上傳並簽名，請辦理憑證加簽結案。' : `待最後上傳人「${r.lastUpdatedBy}」憑證加簽結案；亦可由他人下載續填。`) : '已轉下一位局內人員，可下載並鎖定後續填。';
      if (st === '待廠商簽名') return pfCanVendor.value ? '請下載最新版本，由施工廠商簽名後上傳。' : '待施工廠商簽名後上傳。';
      if (st === '待主任加簽') return isDirector.value ? '請以憑證辦理加簽及結案。' : '待工務所主任以憑證加簽結案。';
      if (st === '已結案') return '本表已結案並鎖定。';
      return pfOperator.value ? '尚未開始。請下載空白範本並鎖定後，離線填寫。' : (pfSelf.value ? '自主檢查表由廠商填寫；目前身分僅供檢視。' : '抽查紀錄由捷運局工務所同仁填寫；目前身分僅供檢視。');
    });
    function openPdf(kind, rec) { pf.value = { kind, rec: reactive(Q.clone(rec)) }; pfPreview.value = false; view.value = 'pdf'; window.scrollTo(0, 0); }
    watch([pfPreview, pfTpl], () => { if (pfUrl.value) URL.revokeObjectURL(pfUrl.value); pfUrl.value = pfPreview.value && pfTpl.value && pfTpl.value.pdf ? Q.pdfBlobUrl(pfTpl.value.pdf.data) : ''; });
    const pfStore = () => pf.value.kind === 'self' ? 'selfChecks' : 'spotChecks';
    async function pfRefresh() { const rec = await Q.get(pfStore(), pf.value.rec.id); pf.value.rec = reactive(Q.clone(rec)); await load(); }
    function pfDownloadBlank() { const f = pfTpl.value && pfTpl.value.pdf; if (!f) return toast('此範本尚未上傳空白 PDF，請至後台上傳', true); Q.downloadPdf(f); }
    function pfDownloadCur() { Q.downloadPdf(pfRec.value.pdfFile); }
    async function pfRun(fn, okMsg) { try { await fn(); await pfRefresh(); if (okMsg) toast(okMsg); } catch (e) { toast(e.message, true); } }
    async function pfLock() {
      await pfRun(async () => { await Q.wfLock(pf.value.kind, pfRec.value.id, me.value.name); }, null);
      const f = pfRec.value.version > 0 ? pfRec.value.pdfFile : (pfTpl.value && pfTpl.value.pdf); if (f && pfIsLocker.value) { Q.downloadPdf(f); toast(pfRec.value.version > 0 ? '已下載最新版本並鎖定，請續填後上傳' : '已下載空白範本並鎖定，請離線填寫'); }
    }
    const pfCancel = () => pfRun(() => Q.wfCancel(pf.value.kind, pfRec.value.id, me.value.name), '已取消鎖定，釋放表單控制權');
    // 上傳並簽名（含現地手寫簽名）
    async function openWfUp() { wfUp.value = { file: null, next: 'vendor' }; drawn.value = false; await nextTick(); initCanvas(); }
    async function readPdfFile(e) {
      const file = e.target.files[0]; e.target.value = ''; if (!file) return null;
      if (!/\.pdf$/i.test(file.name) && file.type !== 'application/pdf') { toast('請選擇 PDF 檔案', true); return null; }
      if (file.size > 10 * 1048576) { toast('PDF 檔案過大（上限 10 MB）', true); return null; }
      return { name: file.name, size: file.size, data: await Q.fileToDataUrl(file), at: Date.now() };
    }
    async function onWfUpFile(e) { const f = await readPdfFile(e); if (f) wfUp.value.file = f; }
    async function submitWfUp() {
      const u = wfUp.value; if (!u.file) return toast('請上傳填寫後的 PDF 成果檔', true);
      if (!drawn.value) return toast('請於畫布完成手寫簽名', true);
      const sig = canvasEl.value.toDataURL('image/png'); const args = { file: u.file, sig, next: u.next };
      await pfRun(() => Q.wfUpload(pf.value.kind, pfRec.value.id, me.value.name, args), pfSelf.value ? '成果上傳與現地手寫簽名完成，待憑證加簽結案' : { relay: '已轉下一位局內人員續填', vendor: '已轉施工廠商簽名', supervisor: '已轉工務所主任加簽結案' }[u.next]); wfUp.value = null;
    }
    // 廠商簽名後上傳（抽查表）
    function openWfVen() { wfVen.value = { file: null }; }
    async function onWfVenFile(e) { const f = await readPdfFile(e); if (f) wfVen.value.file = f; }
    async function submitWfVen() { if (!wfVen.value.file) return toast('請上傳簽名後的 PDF', true); await pfRun(() => Q.wfVendorSign(pfRec.value.id, me.value.name, wfVen.value.file), '簽名後 PDF 已上傳，已轉工務所主任加簽結案'); wfVen.value = null; }
    // 憑證加簽結案（模擬讀卡／行動憑證簽章）
    function openWfCert() { wfCert.value = { method: 'ic-card', running: false, pct: 0 }; }
    function submitWfCert() {
      const c = wfCert.value; c.running = true; c.pct = 0;
      const t = setInterval(async () => {
        c.pct += 50; if (c.pct < 100) return; clearInterval(t);
        await pfRun(() => Q.wfClose(pf.value.kind, pfRec.value.id, me.value.name, c.method), pfSelf.value ? '憑證加簽與結案作業完成，已發送 EIP 及 Email 結案通知給標案工務所同仁' : '主任加簽與結案作業完成，已發送 EIP 及 Email 結案通知給標案工務所同仁'); wfCert.value = null;
      }, 500);
    }
    function openWfUnf() { wfUnf.value = { reason: '' }; }
    async function submitWfUnf() { if (!wfUnf.value.reason.trim()) return toast('請填寫解除結案原因', true); await pfRun(() => Q.wfUnfreeze(pf.value.kind, pfRec.value.id, me.value.name, wfUnf.value.reason.trim()), '已解除結案'); wfUnf.value = null; }
    function dlLog(l) { Q.downloadPdf(l.file); }
    async function leavePdf() { const k = pf.value.kind, back = k === 'self' ? returnTo.value : null; returnTo.value = null; pf.value = null; view.value = k === 'self' ? 'checks' : 'spots'; await load(); if (back) openSc(back); }

    /* ---------- 簽認 ---------- */
    const signCtx = ref(null), signHash = ref(''), signAgree = ref(false), canvasEl = ref(null);
    let drawn = ref(false), drawing = false, lastPt = null;
    // 簽認人依帳號帶入（模擬捷運團隊系統／EIP）：廠商人員對應該標案承包商
    const signer = (key, title, u, roleName) => ({ key, title, name: u ? u.name : `（未設定${roleName}帳號）`, org: u ? `${u.name}・${u.org}` : '（示範帳號未設定）' });
    const signers = computed(() => {
      if (!signCtx.value) return []; const rec = signCtx.value.rec, tender = d.tenders.find(t => t.id === rec.tenderId) || {}, co = rec.contractor || tender.contractor;
      // 廠商簽認欄（自主檢查表兩欄、抽查表隨同人員）不指定帳號，現場有人簽名即可，簽名欄記承攬廠商
      const anon = (key, title) => ({ key, title, name: co || '施工廠商', org: (co || '承攬廠商') + '（不指定人員，現場有人簽名即可）', anon: true });
      if (signCtx.value.kind === 'self') return [anon('site', '現場工程師（檢查人員）'), anon('rep', '工地授權代表或其授權主管')];
      const insp = isSup.value ? userOf(me.value.title) : userOf('捷運局工務所同仁');
      // 施工廠商隨同人員不指定帳號，現場有人簽名即可（簽名欄只記承攬廠商）
      return [signer('insp', '監造工務所（抽查人員）', insp, '捷運局工務所同仁'), anon('att', '施工廠商隨同人員')];
    });
    const signRec = computed(() => signCtx.value && (signCtx.value.kind === 'self' ? signCtx.value.rec : signCtx.value.rec));
    const signIdx = ref(0);
    const curSigner = computed(() => signers.value[signIdx.value]);
    const signSummary = computed(() => {
      const c = signCtx.value; if (!c) return [];
      if (c.kind === 'self') return [['檢查結果', `○ ${summary.value.ok}　╳ ${summary.value.ng}　╱ ${summary.value.na}`], ['檢驗停留點', `${holdItems.value.filter(i => hstate(i) === 'passed').length} 項已放行`], ['現場照片', summary.value.photos + ' 張'], ['自動附件', attachCodes.value.map(x => '表' + x).join('、') || '—'], ['內容雜湊', (signHash.value || '').slice(0, 14) + '…']];
      return [['抽查結果', `○ ${spSummary.value.ok}　╳ ${spSummary.value.ng}　╱ ${spSummary.value.na}`], ['抽查時機', c.rec.kind === 'hold' ? '檢驗停留點：★' + c.rec.title : '隨機抽查'], ['現場照片', spSummary.value.photos + ' 張'], ['自動附件', '廠商自主檢查表 ' + (c.rec.scId || '—')], ['內容雜湊', (signHash.value || '').slice(0, 14) + '…']];
    });
    async function openSign(kind, id) {
      const rec = kind === 'self' ? cur.value : sp.value;
      signCtx.value = { kind, id, rec }; signIdx.value = rec.signatures && rec.signatures[signers.value[0].key] ? 1 : 0; signAgree.value = false; drawn.value = false;
      signHash.value = await Q.hashOf(kind === 'self' ? { a: rec.answers, l: rec.linked, h: rec.hold } : { a: rec.answers, c: rec.calc });
      view.value = 'sign'; await nextTick(); initCanvas();
    }
    function initCanvas() {
      const c = canvasEl.value; if (!c) return; const r = c.getBoundingClientRect(), dpr = window.devicePixelRatio || 1; c.width = r.width * dpr; c.height = r.height * dpr;
      const g = c.getContext('2d'); g.scale(dpr, dpr); g.lineWidth = 2.4; g.lineCap = 'round'; g.lineJoin = 'round'; g.strokeStyle = '#111827'; drawn.value = false;
    }
    function pt(e) { const r = canvasEl.value.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }
    function sDown(e) { e.preventDefault(); drawing = true; lastPt = pt(e); canvasEl.value.setPointerCapture && canvasEl.value.setPointerCapture(e.pointerId); }
    function sMove(e) { if (!drawing) return; e.preventDefault(); const p = pt(e), g = canvasEl.value.getContext('2d'); g.beginPath(); g.moveTo(lastPt.x, lastPt.y); g.lineTo(p.x, p.y); g.stroke(); lastPt = p; drawn.value = true; }
    function sUp() { drawing = false; }
    function clearSign() { const c = canvasEl.value; c.getContext('2d').clearRect(0, 0, c.width, c.height); drawn.value = false; }
    async function applySaved() {
      if (curSigner.value.anon) return;
      const m = await Q.get('meta', 'sig-' + curSigner.value.name); if (!m) return toast('尚無已存簽名，請先簽名並勾選「儲存簽名」', true);
      const img = new Image(); img.onload = () => { const c = canvasEl.value, r = c.getBoundingClientRect(); clearSign(); c.getContext('2d').drawImage(img, 0, 0, r.width, r.height); drawn.value = true; }; img.src = m.img;
    }
    const saveSig = ref(true);
    async function confirmSign() {
      if (!drawn.value) return toast('請先在框內簽名', true); if (!signAgree.value) return toast('請勾選確認聲明', true);
      const c = signCtx.value, s = curSigner.value, img = canvasEl.value.toDataURL('image/png');
      c.rec.signatures = c.rec.signatures || {}; c.rec.signatures[s.key] = { img, at: Date.now(), name: s.name };
      if (saveSig.value && !s.anon) await Q.put('meta', { id: 'sig-' + s.name, img });
      if (c.kind === 'self') await Q.put('selfChecks', Q.clone(c.rec)); else await Q.put('spotChecks', Q.clone(c.rec));
      if (signIdx.value < signers.value.length - 1) { signIdx.value++; signAgree.value = false; await nextTick(); initCanvas(); toast(`${s.title} 已簽認，請 ${signers.value[signIdx.value].title} 簽名`); return; }
      await Q.editUnlock(c.kind === 'self' ? 'selfChecks' : 'spotChecks', c.id, me.value.name);
      if (c.kind === 'self') { const r = await Q.finalizeSelf(c.id); toast('自主檢查表已簽認完成並鎖定；' + ((r.closeNotice || {}).text || '')); cur.value = null; view.value = 'checks'; }
      else { const r = await Q.finalizeSpot(c.id); const ng = Object.values(c.rec.answers).some(a => a.judge === 'ng'); toast((ng ? '抽查完成：有缺失，已建立缺失追蹤' : (c.rec.requestId ? '抽查完成：合格放行，後續項目已解鎖' : '抽查紀錄已簽認完成')) + '；' + ((r.closeNotice || {}).text || '')); sp.value = null; view.value = 'spots'; }
      signCtx.value = null; await load();
    }
    /* 逐項簽名：每一項檢查／抽查完（判定 ○ 或 ╳），檢查人員／抽查人員即簽名；判定變更須重簽 */
    // 模擬 AI 判定：填完實際檢查／抽查情形後，以檢查標準比對內容，給出建議判定
    const aiBusy = reactive({});
    const aiLabel = j => AIJudge.LABEL[j] || j, aiCls = j => j === 'ok' ? 'ok' : j === 'ng' ? 'ng' : 'warn';
    async function runAi(kind, it) {
      const rec = kind === 'self' ? cur.value : sp.value; if (!rec) return; const a = rec.answers[it.no], k = kind + it.no;
      if (!a || !(a.text || '').trim() || a.text === (it.defText || '') && !a.ai) return;
      if (kind === 'self' ? !itemEditable(it) : !spItemEd(it)) return;
      const text = a.text; aiBusy[k] = text;
      const r = await AIJudge.judge(it.std, text, it.name);
      if (aiBusy[k] !== text) return; delete aiBusy[k];
      a.ai = { judge: r.judge, reasons: r.reasons, text, at: Date.now() }; if (kind === 'self') queueSave(); else spSave();
    }
    function applyAi(kind, it) { const rec = kind === 'self' ? cur.value : sp.value, a = rec.answers[it.no]; if (!a || !a.ai || a.judge === a.ai.judge) return; kind === 'self' ? setJudge(it, a.ai.judge) : spJudge(it, a.ai.judge); }
    // 判定 ╳ 並簽名後立即開立缺失單；判定改掉（或取消）就撤回
    async function openDefectOnSign(kind, no, a) {
      if (a.judge !== 'ng' || a.defectId) return; const rec = kind === 'self' ? cur.value : sp.value, tpl = kind === 'self' ? curTpl.value : spTpl.value, it = tpl.items.find(i => i.no === no);
      const df = kind === 'self'
        ? await Q.createDefect({ tenderCode: rec.tenderCode, title: it.name, location: `${rec.tenderCode}｜${rec.subworkName} ${rec.unit}`, source: '自主檢查', refId: rec.id, itemNo: it.no, subworkId: rec.subworkId, scId: rec.id, scItemNo: it.no })
        : await Q.createDefect({ tenderCode: rec.tenderCode, title: it.name, location: `${rec.tenderCode}｜${rec.location}`, source: '抽查', refId: rec.id, itemNo: it.no, subworkId: rec.subworkId, scId: rec.scId, scItemNo: it.no === rec.focusNo ? rec.itemNo : 0 });
      a.defectId = df.id; await load(); toast(`已簽名並開立缺失單 ${df.id}，請廠商於「缺失改善」處理`);
    }
    function dropDefect(a, it) { if (a.defectId && !it.hold) { const id = a.defectId; delete a.defectId; Q.withdrawDefect(id, '判定已變更，缺失單撤銷').then(load); } }
    const itemSign = ref(null);
    const needSig = a => !!a && (a.judge === 'ok' || a.judge === 'ng') && !a.sig;
    async function openItemSign(kind, it) {
      if (kind === 'self' ? readonly.value : !spEditable.value) return;
      const m = await Q.get('meta', 'sig-item-' + me.value.name);
      itemSign.value = { kind, no: it.no, name: it.name, saved: m ? m.img : '' }; drawn.value = false; await nextTick(); initCanvas();
    }
    async function confirmItemSign(useSaved) {
      const f = itemSign.value; if (!f) return; if (!useSaved && !drawn.value) return toast('請先在框內簽名', true);
      const img = useSaved ? f.saved : canvasEl.value.toDataURL('image/png');
      if (f.kind.startsWith('def-')) { if (!useSaved) await Q.put('meta', { id: 'sig-item-' + me.value.name, img }); itemSign.value = null; return finishDefSign(f, { img, name: me.value.name, at: Date.now() }); }
      const a = f.kind === 'self' ? ensure(f.no) : sp.value.answers[f.no];
      a.sig = { img, name: me.value.name, at: Date.now() };
      if (!useSaved) await Q.put('meta', { id: 'sig-item-' + me.value.name, img });
      itemSign.value = null; await openDefectOnSign(f.kind, f.no, a);
      if (f.kind === 'self') queueSave(); else spSave();
    }
    // v4（B-06）：整張表簽認前，簽名人本人可撤回該項簽名後修改重簽；撤回紀錄保留在 sigLog
    const canWithdrawSig = (kind, it) => {
      const rec = kind === 'self' ? cur.value : sp.value; if (!rec || rec.status === 'signed') return false;
      const a = kind === 'self' ? ans(it.no) : spA(it.no); if (!a || !a.sig || a.sig.name !== me.value.name) return false;
      if (kind === 'self') return !readonly.value && !(it.hold && !['none', 'failed'].includes(hstate(it)));
      return !!spEditable.value;
    };
    async function withdrawSig(kind, it) {
      if (!canWithdrawSig(kind, it)) return toast('只有簽名人本人，且表單尚未簽認時可撤回', true);
      const a = kind === 'self' ? ensure(it.no) : sp.value.answers[it.no];
      if (a.defectId && !it.hold) {
        const df = d.defects.find(x => x.id === a.defectId);
        // v7：缺失單改善完成（複查結案）後可撤回簽名，重新填寫合格／不合格；結案的缺失單保留作紀錄，不撤銷
        if (df && df.status === 'closed') { if (!confirm(`缺失單 ${df.id} 已改善完成。撤回簽名後可重新填寫合格／不合格，該缺失單維持結案紀錄，確定撤回？`)) return; delete a.defectId; }
        else {
          if (df && (df.status !== 'open' || df.fix || df.lastFix)) return toast(`缺失單 ${df.id} 已進入改善流程、尚未複查結案，不可撤回簽名`, true);
          if (!confirm(`撤回簽名會一併撤銷缺失單 ${a.defectId}，確定撤回？`)) return;
          const id = a.defectId; delete a.defectId; await Q.withdrawDefect(id, '簽名人撤回簽名，缺失單撤銷');
        }
      } else if (!confirm('確定撤回此項簽名？撤回後可修改判定、實際檢查情形與照片，再重新簽名。')) return;
      (a.sigLog = a.sigLog || []).push({ at: Date.now(), by: me.value.name, action: '撤回簽名', sigAt: a.sig.at });
      delete a.sig; if (kind === 'self') queueSave(); else spSave(); await load(); toast('已撤回簽名，修改後請重新簽名');
    }
    function cancelSign() { const c = signCtx.value; signCtx.value = null; view.value = c.kind === 'self' ? 'form' : 'spot'; }

    /* ---------- 缺失、參考文件、我的 ---------- */
    const defCls = x => x.due < now.value ? 'ng' : x.status === 'review' ? 'warn' : 'blue';
    const defText = x => x.status === 'review' ? (Q.isSelfDefect(x) ? '待廠商複查' : '待複查') : x.due < now.value ? `逾期 ${Math.ceil((now.value - x.due) / Q.D)} 天` : `期限 ${Q.fmtD(x.due)}`;
    // 缺失：廠商回報改善（說明＋照片）／工務所複查（合格結案或退回）
    const defForm = ref(null);
    // mode: fix=缺失改善（廠商：多筆照片＋說明，簽名）／recheck=缺失複查（自主檢查＝廠商；抽查＝工務所，簽名）／view=僅檢視
    const recheckBySup = x => !Q.isSelfDefect(x);
    const defMine = x => x.status === 'open' ? !isSup.value : x.status === 'review' ? (recheckBySup(x) ? isSup.value : !isSup.value) : false;
    function defMode(x) { return !defMine(x) ? 'view' : x.status === 'open' ? 'fix' : 'recheck'; }
    const defBtn = x => defMode(x) === 'fix' ? '缺失改善' : defMode(x) === 'recheck' ? '缺失複查' : '';
    const defCan = x => defMode(x) !== 'view';
    const defWait = x => x.status === 'open' ? '待廠商缺失改善' : recheckBySup(x) ? '待工務所缺失複查' : '待廠商缺失複查';
    function defAct(x) { defForm.value = { x, mode: defMode(x), note: '', items: [{ photo: '', desc: '' }], pass: null }; }
    function defItemAdd() { defForm.value.items.push({ photo: '', desc: '' }); }
    function defItemDel(i) { defForm.value.items.splice(i, 1); }
    function defItemPhoto(i, demo) { const f = defForm.value, label = `${f.x.tenderCode}・缺失 ${f.x.id}・改善後（${i + 1}）`; (demo ? demoPhoto : pickPhoto)(label, u => { f.items[i].photo = u; }); }
    // 自主缺失：改善／複查送出前先簽名
    async function defGoSign() {
      const f = defForm.value;
      if (f.mode === 'fix') {
        const it = f.items; if (!it.length) return toast('請至少新增 1 筆改善照片與說明', true);
        const bad = it.findIndex(x => !x.photo || !x.desc.trim()); if (bad >= 0) return toast(`第 ${bad + 1} 筆須同時有照片與說明`, true);
      } else {
        if (f.pass === null) return toast('請選擇複查結果（合格／不合格）', true);
        if (!f.pass && !f.note.trim()) return toast('複查不合格請填寫原因', true);
      }
      const m = await Q.get('meta', 'sig-item-' + me.value.name);
      itemSign.value = { kind: f.mode === 'fix' ? 'def-fix' : 'def-recheck', no: '', name: `${f.mode === 'fix' ? '缺失改善' : '缺失複查'} ${f.x.id}｜${f.x.title}`, saved: m ? m.img : '' }; drawn.value = false; await nextTick(); initCanvas();
    }
    async function finishDefSign(f, sig) {
      const g = defForm.value; if (!g) return;
      try {
        if (f.kind === 'def-fix') { await Q.reportFix(g.x.id, { items: g.items, by: me.value.name, sig }); toast('缺失改善已簽名送出，請接著進行缺失複查'); }
        else { await Q.recheckDefect(g.x.id, { pass: g.pass, note: g.note, by: me.value.name, sig }); toast(g.pass ? '缺失複查合格並簽名，缺失已結案' : '複查不合格，已退回缺失改善'); }
        defForm.value = null; await load();
      } catch (e) { toast(e.message, true); }
    }
    async function resetDemo() { if (!confirm('將清除所有資料並還原示範資料，確定？')) return; await Q.seed(true); Q.resetOutbox(); cur.value = null; sp.value = null; view.value = 'todo'; await load(); toast('已還原示範資料'); }
    async function clearSigs() { for (const k of ['site', 'rep', 'insp', 'att']) await Q.del('meta', 'sig-' + k); toast('已清除已存簽名'); }
    const navItems = computed(() => [['todo', '待辦', todoCount.value], ['checks', '自主檢查', 0], ['spots', '抽查紀錄', 0], ['holds', '停留點', 0], ['docs', '參考文件', 0], ['me', '我的', syncN.value]]);
    function nav(v) { if (view.value === 'form') { const c = cur.value; flush().then(() => dropLock('selfChecks', c)); scLockedBy.value = null; } if (view.value === 'spot') { const c = sp.value; spFlush().then(() => dropLock('spotChecks', c)); spLockedBy.value = null; } view.value = v; if (v !== 'form') cur.value = null; sp.value = null; pf.value = null; selReqId.value = null; window.scrollTo(0, 0); }
    const navActive = computed(() => ({ pdf: pf.value && pf.value.kind === 'spot' ? 'spots' : 'checks', form: 'checks', spot: 'spots', sign: signCtx.value && signCtx.value.kind === 'self' ? 'checks' : 'spots' })[view.value] || view.value);
    // 列印：與後台「下載 PDF」相同的紙本版面（共用 FormPDF.formHtml），產生 PDF 後下載
    async function printForm() {
      const kind = view.value === 'spot' ? 'spot' : 'self', rec = kind === 'self' ? cur.value : sp.value; if (!rec) return;
      try { toast('產生 PDF 中…'); if (rec.status !== 'signed') { if (kind === 'self') await flush(); else await spFlush(); }
        const ctx = { d, tplOf }, name = FormPDF.recFile(kind, rec, ctx);
        FormPDF.save(await FormPDF.recPdf(kind, Q.clone(rec), ctx), name); toast('已下載 ' + name); }
      catch (e) { console.error(e); toast('PDF 產生失敗：' + e.message, true); }
    }

    /* ---------- 作廢自主檢查表（讓出「同標案、工項、單元、表號」的填寫名額）---------- */
    const voidForm = ref(null);
    const canVoid = computed(() => !!cur.value && !cur.value.voided && !isSup.value && cur.value.status === 'signed');
    function openVoid() { voidForm.value = { reason: '' }; }
    async function submitVoid() {
      const f = voidForm.value; try { await Q.voidSelfCheck(cur.value.id, f.reason, me.value.name); voidForm.value = null; cur.value = null; view.value = 'checks'; await load(); toast('表單已作廢，可重新新增此表號'); } catch (e) { toast(e.message, true); }
    }

    /* ---------- 上傳附件：廠商與局內同仁皆可上傳，也能互相查看／下載 ---------- */
    const ATT_MAX = 5 * 1048576, ATT_OK = /\.(jpe?g|png|gif|webp|heic|pdf|docx?|xlsx?|pptx?)$/i;
    const attSort = rec => ((rec && rec.attachments) || []).slice().sort((a, b) => b.at - a.at);
    const attList = computed(() => attSort(cur.value)), spAttList = computed(() => attSort(sp.value));
    const attNote = ref('');
    const attIcon = f => /^data:image\//.test(f.data || '') ? '' : /pdf/i.test(f.name) ? 'PDF' : /xls/i.test(f.name) ? 'XLS' : /doc/i.test(f.name) ? 'DOC' : /ppt/i.test(f.name) ? 'PPT' : 'FILE';
    const attMine = a => a.by === me.value.name && a.role === (role.value === 'contractor' ? '廠商' : '捷運局');
    function pickAttach(kind) {
      const rec = kind === 'self' ? cur.value : sp.value; if (!rec) return;
      const i = document.createElement('input'); i.type = 'file'; i.multiple = true; i.accept = 'image/*,.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx';
      i.onchange = async () => {
        let n = 0;
        for (const f of i.files) {
          if (!ATT_OK.test(f.name)) { toast(`${f.name}：僅支援圖片、PDF、Word、Excel、PowerPoint`, true); continue; }
          if (f.size > ATT_MAX) { toast(`${f.name} 超過單檔 5 MB 上限`, true); continue; }
          const att = { id: Q.uid('AT'), name: f.name, size: f.size, data: await Q.fileToDataUrl(f), at: Date.now(), by: me.value.name, role: role.value === 'contractor' ? '廠商' : '捷運局', org: me.value.org, note: attNote.value.trim() };
          rec.attachments = await Q.addAttachment(kind, rec.id, att); n++;
        }
        if (n) { attNote.value = ''; toast(`已上傳 ${n} 個附件，廠商與局內同仁皆可查看`); }
      };
      i.click();
    }
    async function delAttach(kind, a) {
      const rec = kind === 'self' ? cur.value : sp.value; if (!rec || !attMine(a)) return;
      if (!confirm(`移除附件「${a.name}」？\n（檔案一律不刪除：移除後標示為已移除，檔案仍保留於系統並可下載）`)) return; rec.attachments = await Q.delAttachment(kind, rec.id, a.id, me.value.name);
    }
    const openAtt = a => Q.canPreview(a) ? Q.openAny(a) : Q.downloadAny(a);


    /* ---------- 待上傳：現場寫入先記在本機佇列，連線後自動（模擬）上傳；離線時累積，畫面顯示筆數 ---------- */
    const sync = reactive({ items: [], busy: false, lastAt: null });
    const syncN = computed(() => sync.items.length);
    const syncGroups = computed(() => { const g = {}; sync.items.forEach(x => { const k = { selfChecks: '自主檢查表', spotChecks: '抽查紀錄表', defects: '缺失單', requests: '會驗申請' }[x.store]; g[k] = (g[k] || 0) + 1; }); return Object.entries(g); });
    const syncText = computed(() => sync.busy ? '上傳中…' : syncN.value ? (online.value ? `待上傳 ${syncN.value} 筆` : `離線・待上傳 ${syncN.value} 筆`) : '已同步');
    let syncTimer = null;
    function syncSchedule() { clearTimeout(syncTimer); if (online.value && syncN.value && !sync.busy) syncTimer = setTimeout(flushSync, 3000); }
    // v4（H-01）：簽名時間＝裝置時間；上傳成功時另記上傳時間（開啟中的表單同步補上，避免被本機暫存覆蓋）
    function patchUploaded(store, id, u) {
      const o = store === 'selfChecks' ? cur.value : store === 'spotChecks' ? sp.value : null; if (!o || o.id !== id || !u) return;
      o.sigUploaded = Object.assign({}, o.sigUploaded || {}, u.sigUploaded); o.syncedAt = u.syncedAt;
    }
    async function flushSync() {
      if (sync.busy || !online.value || !sync.items.length) return; sync.busy = true;
      try { for (const x of sync.items.slice()) { if (!online.value) break; await new Promise(r => setTimeout(r, 250)); Q.clearOutbox(x.key, x.at); if (!x.gone) { const u = await Q.markUploaded(x.store, x.id); patchUploaded(x.store, x.id, u); } }   // 模擬逐筆上傳；正式系統在此呼叫 API，成功才移出佇列
        if (!Q.getOutbox().length) { sync.lastAt = Date.now(); await Q.put('meta', { id: 'lastSync', at: sync.lastAt }); } }
      finally { sync.busy = false; syncSchedule(); }
    }
    watch([online, syncN], syncSchedule);
    /* ---------- 離線準備：出門前把現場要用的資料與程式整批備齊，並記錄備妥時間；範本或文件有異動時提示重做 ----------
     * 雛型沒有後端，資料原本就在本機 IndexedDB；這裡模擬「從伺服器下載」並實際檢查：程式快取、標案／單元／範本／參考文件是否齊全、儲存空間 */
    const prep = reactive({ busy: false, step: '', result: null, saved: null });
    const sigOf = () => liveTpls.value.map(t => t.id + '@' + t.version).sort().join(',') + '|' + d.docs.map(x => x.id + (x.file ? x.file.size : 0)).sort().join(',') + '|' + d.tenders.map(t => t.id).sort().join(',');
    const prepStale = computed(() => !!prep.saved && prep.saved.sig !== sigOf());
    const prepOk = computed(() => !!prep.saved && !prepStale.value);
    /* 其他頁面不放操作按鈕，只顯示狀態橫幅（點擊跳到「我的」）：離線中，或尚未／需重做離線準備 */
    const statusBar = computed(() => {
      if (view.value === 'me') return '';
      if (!online.value) return `目前離線：可繼續填寫，資料暫存在本機${syncN.value ? `（待上傳 ${syncN.value} 筆）` : ''}；點此到「我的」查看`;
      if (!prepOk.value) return prepStale.value ? '標案、範本或文件已更新，出門前請到「我的」重做離線準備' : '尚未做離線準備；要到沒有網路的地點作業前，請到「我的」先備妥資料';
      return '';
    });
    const barCls = computed(() => (online.value ? 'warn' : 'off'));
    watch(statusBar, v => { try { document.body.classList.toggle('has-bar', !!v); } catch (e) {} }, { immediate: true });
    /* 提示條高度（手機可能換行）寫入 --barh，版面高度與抽屜依此扣除 */
    const fitBar = () => nextTick(() => { const el = document.querySelector('.status-bar'); document.body.style.setProperty('--barh', (el ? el.offsetHeight : 0) + 'px'); });
    watch([statusBar, loaded], fitBar, { immediate: true });
    window.addEventListener('resize', fitBar);
    async function loadPrep() { prep.saved = (await Q.get('meta', 'offlinePrep:' + role.value + ':' + (role.value === 'contractor' ? vendorId.value : dept.value))) || null; }
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    async function runPrep() {
      if (prep.busy) return; prep.busy = true; const items = [], warn = [];
      try {
        prep.step = '更新程式與頁面快取…'; await sleep(300);
        let shell = { ok: 0, total: 0, active: false };
        if ('serviceWorker' in navigator) {
          const reg = await navigator.serviceWorker.getRegistration().catch(() => null);
          if (reg && reg.active) { shell.active = true; reg.update().catch(() => {});
            const r = await new Promise(res => { const t = setTimeout(() => res(null), 8000); navigator.serviceWorker.addEventListener('message', function h(e) { if (e.data && e.data.type === 'refreshed') { clearTimeout(t); navigator.serviceWorker.removeEventListener('message', h); res(e.data); } }); reg.active.postMessage('refresh'); });
            if (r) { shell.ok = r.ok; shell.total = r.total; } }
        }
        items.push(shell.active ? `程式與頁面：已快取 ${shell.ok}/${shell.total} 個檔案` : '程式與頁面：尚未啟用離線快取（需 https 或 localhost，且曾連線開啟過）');
        if (!shell.active || shell.ok < shell.total) warn.push('程式快取不完整，離線時可能無法開啟頁面，請在有網路時重新按「離線準備」。');
        prep.step = '下載標案、分項工程、單元、帳號…'; await load(); await sleep(450);
        const units = d.subworks.reduce((n, s) => n + (s.unitList || []).length, 0);
        items.push(`標案 ${d.tenders.length} 件、分項工程 ${d.subworks.length} 項、單元 ${units} 個、帳號 ${d.users.length} 位`);
        if (!d.tenders.length) warn.push('目前身分沒有可看到的標案。');
        prep.step = '下載已定版的表單範本…'; await sleep(450);
        const pub = liveTpls.value, self = pub.filter(t => t.kind === 'self').length, spot = pub.filter(t => t.kind === 'spot').length;
        items.push(`表單範本：自主檢查表 ${self} 張、抽查紀錄表 ${spot} 張（含版本，離線填寫沿用此版）`);
        { const no = d.subworks.filter(s => !pub.some(t => t.subworkId === s.id)); if (no.length) items.push(`另有 ${no.length} 項分項工程尚未設定表單範本（現場無法新增表單）：${no.slice(0, 3).map(s => s.name).join('、')}${no.length > 3 ? '…' : ''}`); }
        prep.step = '下載參考文件檔案…'; await sleep(450);
        const withFile = d.docs.filter(x => x.file), bytes = withFile.reduce((n, x) => n + (x.file.size || 0), 0);
        items.push(`參考文件：${withFile.length}/${d.docs.length} 份已備妥檔案（${Q.fmtSize(bytes)}）`);
        { const nf = d.docs.filter(x => !x.file); if (nf.length) warn.push(`${nf.length} 份參考文件尚未上傳檔案，離線時無法開啟：${nf.slice(0, 3).map(x => x.code).join('、')}${nf.length > 3 ? '…' : ''}`); }
        prep.step = '確認本機儲存空間…'; await sleep(250);
        let persisted = null, usage = '';
        if (navigator.storage) {
          if (navigator.storage.persist) persisted = await navigator.storage.persist().catch(() => null);
          if (navigator.storage.estimate) { const e = await navigator.storage.estimate().catch(() => null); if (e && e.quota) usage = `已用 ${Q.fmtSize(e.usage)} / 可用約 ${Q.fmtSize(e.quota)}`; if (e && e.quota && e.usage / e.quota > 0.8) warn.push('本機儲存空間快滿了，請先上傳或清理。'); }
        }
        items.push(`本機儲存：${persisted ? '已設為持久儲存（瀏覽器不會自動清除）' : '未取得持久儲存（瀏覽器空間不足時可能清除資料）'}${usage ? '；' + usage : ''}`);
        if (persisted === false) warn.push('瀏覽器未允許持久儲存：請用「加到主畫面」安裝後再試，並避免清除瀏覽資料。');
        const rec = { id: 'offlinePrep:' + role.value + ':' + (role.value === 'contractor' ? vendorId.value : dept.value), at: Date.now(), sig: sigOf(), items, warn };
        await Q.put('meta', rec); prep.saved = rec; prep.result = rec;
        toast(warn.length ? `離線準備完成，有 ${warn.length} 項提醒` : '離線準備完成，可以放心外出');
      } catch (e) { toast('離線準備失敗：' + e.message, true); } finally { prep.busy = false; prep.step = ''; }
    }
    watch(wide, () => { if (view.value === 'sign') nextTick(initCanvas); });
    onMounted(async () => {
      await Q.ready; await load(); await loadPrep(); await Q.trackOutbox(); Q.onOutbox(() => { sync.items = Q.getOutbox(); }); sync.items = Q.getOutbox(); const ls = await Q.get('meta', 'lastSync'); sync.lastAt = ls ? ls.at : null;
      const q = new URLSearchParams(location.search); if (q.get('role')) role.value = q.get('role');
      Q.onChange(async () => { await load(); if (cur.value) { const sc = await Q.get('selfChecks', cur.value.id); if (sc) cur.value.attachments = sc.attachments || []; if (sc && cur.value.status !== 'signed') { cur.value.hold = sc.hold; syncLinked(); } } if (sp.value) { const r = await Q.get('spotChecks', sp.value.id); if (r) sp.value.attachments = r.attachments || []; } });
      setInterval(async () => { await Q.tickOverdue(); await load(); }, 30000);
      window.addEventListener('beforeunload', () => { if (saveTimer) flush(); });
      // 使用記錄：以目前身分記一次登入；切換身分視為登出再登入（雛型示範，正式版由捷運團隊帳號登入帶入）
      const fieldWho = () => { const u = d.users.find(x => x.id === me.value.id); return u ? { acct: u.empNo || u.id, name: u.name, org: u.org, cat: Q.userCat(u) } : null; };
      let lastWho = fieldWho(); if (lastWho) Q.logLogin(lastWho, 'qms7-field-sess');
      watch(() => me.value.id, () => { const w = fieldWho(); if (!w || (lastWho && w.acct === lastWho.acct)) return; if (lastWho) Q.logLogout(lastWho, 'qms7-field-sess'); Q.logLogin(w, 'qms7-field-sess'); lastWho = w; });
      window.addEventListener('pagehide', () => { if (lastWho) Q.logLogout(lastWho, 'qms7-field-sess', true); });
    });

    return {
      creating, Q, d, loaded, now, statusBar, barCls, scLockedBy, spLockedBy, photoPick, doPickPhoto, canWithdrawSig, withdrawSig, vendorId, vendorsOf, allDepts, online, sync, syncN, syncGroups, syncText, flushSync, prep, prepOk, prepStale, runPrep, view, todoTab, tenderSel, dept, deptName, projOf, projOpts, docProj, docList, fc, fsp, scOpts, spOpts, setF, clearF, NO_UNIT, scAll, spAll, allTenderLabel, role, isSup, me, wide, toastMsg, toastNg, toast, tplOf, rel, hh, todayLabel, reqCls,
      todoReqs, rejectedCards, defTodos, draftSpots, pdfTodos, openPdfTodo, openDefects, todoCount, holdFilter, holdsList, selReqId, selReq, sched, selectReq, reqText, reqPhotos, lockedAfter, doSchedule, doReject, doStart, doCancel,
      pf, pfPreview, pfUrl, pfTpl, pfRec, pfSelf, pfSt, wfCls, pfCanLock, pfIsLocker, pfCanClose, pfCanVendor, pfCanUnfreeze, pfHint, pfDownloadBlank, pfDownloadCur, pfLock, pfCancel, wfUp, wfCert, wfVen, wfUnf, openWfUp, onWfUpFile, submitWfUp, openWfVen, onWfVenFile, submitWfVen, openWfCert, submitWfCert, openWfUnf, submitWfUnf, dlLog, leavePdf, isDirector, scList, scProgress, newForm, tenderOpts, swOpts, tplOpts, unitOpts, ut, cascade, openNew, createSc,
      cur, curTpl, stageTab, itemNo, saveMsg, docShow, linkShow, applyForm, readonly, stageList, curItem, shownItems, judged, total, stageStat, stageDone, ans, ensure, lockOf, hstate, hreq, itemEditable, itemIcon, signLocked, spItemEd,
      itemSign, needSig, openItemSign, confirmItemSign, aiBusy, aiLabel, aiCls, runAi, applyAi,
      flush, queueSave, openSc, gotoItem, setStage, step, setJudge, addPhoto, addDemoPhoto, delPhoto, linkName, preLinked, linkedRec, linkedDone, linkedTpl, linkStatus, openLinked, createLinked, returnTo, canApply, openSpotDefects, openApply, applyShort, applyHours, submitApply, holdText, wasRejected,
      summary, holdItems, holdPending, attachCodes, canSubmit, goSign, finishStage, stageTabs, firstStage, stageNext, spStageTabs, spNextStage, leaveForm,
      sp, spStage, spItemNo, spSaveMsg, spNew, spTpl, spReq, spSc, spEditable, spStageList, spCurItem, spShown, spA, spJudged, spTotal, spSummary, spStageStat, spSelfJudge, spSelfText, spCalc, spLocked, spList, spProgress, spSave, spFlush, openSpot, spGoto, spSetStage, spJudge, spPhoto, spDemoPhoto, spDelPhoto, spGoSign, leaveSpot, openSpotNew, createSpot,
      signCtx, signHash, signAgree, canvasEl, drawn, signers, signIdx, curSigner, signSummary, sDown, sMove, sUp, clearSign, applySaved, saveSig, confirmSign, cancelSign,
      defCls, defText, defAct, defForm, defMode, defBtn, defCan, defMine, defWait, defItemAdd, defItemDel, defItemPhoto, defGoSign, voidForm, canVoid, openVoid, submitVoid, attList, spAttList, attNote, attIcon, attMine, pickAttach, delAttach, openAtt, resetDemo, clearSigs, navItems, nav, navActive, printForm
    };
  }
}).mount('#app');
/* 其他未預期錯誤也顯示出來，手機上沒有主控台可看 */
window.addEventListener('unhandledrejection', e => { const r = e.reason, el = document.createElement('div'); el.className = 'toast ng'; el.textContent = '發生錯誤：' + ((r && (r.message || r.name)) || r); document.body.appendChild(el); setTimeout(() => el.remove(), 6000); });
