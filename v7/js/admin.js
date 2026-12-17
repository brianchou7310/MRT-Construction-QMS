/* 後台管理頁 (Vue 3 全域版 + IndexedDB) */
const { createApp, reactive, ref, computed, watch, onMounted, nextTick } = Vue;

createApp({
  setup() {
    const Q = QMS;
    const d = reactive({ tenders: [], subworks: [], templates: [], selfChecks: [], requests: [], spotChecks: [], defects: [], docs: [], users: [], perms: [], params: {} });
    const now = ref(Date.now());
    const loaded = ref(false);
    // v5 後台示範身分：右上角下拉切換 Q.ADMIN_IDS（系統管理員／工務所同仁（區段標、子標權限）／廠商（標案權限）），記在 localStorage
    // 正式版：身分與權限由登入帶入（局內人員：人事 pub API＋捷運團隊系統的標案權限；廠商：捷運團隊系統的標案權限），不提供切換
    const idKey = ref((() => { try { return localStorage.getItem('qms7-admin-id') || 'admin'; } catch (e) { return 'admin'; } })());
    const me = computed(() => Q.ADMIN_IDS.find(x => x.id === idKey.value) || Q.ADMIN_IDS[0]);
    const dept = computed(() => me.value.dept || '');
    const deptName = computed(() => me.value.name);
    const allTenders = ref([]);
    const isAdm = computed(() => me.value.cat === '管理'), isVendor = computed(() => me.value.cat === '廠商'), isBureau = computed(() => me.value.cat === '捷運局');
    // 權限判斷（UI 依此隱藏／disabled，函式內也再檢查，避免繞過）；t 為標案物件（或標案 id）
    const tObj = t => (typeof t === 'string' ? (allTenders.value.find(x => x.id === t) || {}) : t) || {};
    const canTender = t => { t = tObj(t); return !!t.code && (isAdm.value || (isBureau.value && me.value.sections.includes(Q.projKey(t)))); };   // 區段標權限：維護區段標底下的標案（新增、移除、排序）
    const canSubwork = t => { t = tObj(t); return !!t.code && (isAdm.value || (isBureau.value && me.value.subs.includes(t.code))); };   // 子標權限：維護分項工程
    const canTplEdit = t => { t = tObj(t); return !!t.code && (isAdm.value || (isVendor.value && me.value.tenders.includes(t.code))); };   // 廠商標案權限：維護表單範本
    const canTplReview = t => { t = tObj(t); return !!t.code && (isAdm.value || (isBureau.value && (me.value.subs.includes(t.code) || (!t.parentCode && me.value.sections.includes(t.code))))); };   // 工務所：審核／解除鎖定（子標權限；單一標以本身權限）。區段標權限只管標案，不能審子標的範本
    const canAddTender = computed(() => isAdm.value || (isBureau.value && me.value.sections.length > 0));
    const canDoc = computed(() => !isVendor.value);   // 參考文件：局內人員可維護，廠商唯讀
    const guard = (ok, msg) => { if (!ok) { toast(msg, true); return false; } return true; };
    // 頁首說明：目前身分能做什麼
    const idNote = computed(() => {
      const m = me.value, L = a => a.join('、');
      if (m.cat === '管理') return `您以 ${m.name} 身分登入：全部權限（所有標案、標案與分項工程、表單範本、系統維護）`;
      if (m.cat === '廠商') return `您以 ${m.name}（標案 ${L(m.tenders)}）身分登入：可維護 ${L(m.tenders)} 的表單範本（新增、編輯、匯入、送審），標案與分項工程、參考文件為唯讀`;
      const parts = []; if (m.sections.length) parts.push(`區段標 ${L(m.sections)}`); if (m.subs.length) parts.push(`子標 ${L(m.subs)}`);
      const can = []; if (m.sections.length) can.push(`可維護 ${L(m.sections)} 底下的標案、審核表單範本`); if (m.subs.length) can.push(`可維護 ${L(m.subs)} 的分項工程、審核表單範本`);
      return `您以 ${m.name}（${parts.join('、')}）身分登入：${can.join('；')}${m.sections.length && !m.subs.length ? '，分項工程為唯讀' : m.subs.length && !m.sections.length ? '，標案為唯讀' : ''}；表單範本由廠商維護`;
    });
    async function setAdminId(v) {
      Q.logLogout(logWho(), 'qms7-admin-sess'); idKey.value = v; try { localStorage.setItem('qms7-admin-id', v); } catch (e) { /* ignore */ }
      Q.logLogin(logWho(), 'qms7-admin-sess'); await load(); if (!allowedPage(page.value)) go(isVendor.value ? 'templates' : 'projects'); toast(`已切換示範身分：${me.value.label}`);
      audit('修改', '切換示範身分', { id: v }, { name: me.value.name, cat: me.value.cat });
    }
    const fixPage = p => (p === 'import' ? 'templates' : (!p || p === 'dashboard') ? (me.value.cat === '廠商' ? 'templates' : 'holds') : p); // 範本匯入頁已移除；查驗總覽已移除，首頁為停留點會驗管理（廠商身分為表單範本）
    // 廠商只看：標案與分項工程（唯讀）、表單範本、參考文件（唯讀）；系統維護只有系統管理員
    const VENDOR_PAGES = ['projects', 'templates', 'docs'], ADMIN_PAGES = ['users', 'audit', 'usage', 'params'];
    const allowedPage = p => isVendor.value ? VENDOR_PAGES.includes(p) : isAdm.value || !ADMIN_PAGES.includes(p);
    const page = ref(fixPage((location.hash || '#holds').slice(1)));
    if (!allowedPage(page.value)) page.value = isVendor.value ? 'templates' : 'projects';
    const menuOpen = ref(false);
    const toastMsg = ref(''), toastNg = ref(false);
    function toast(m, ng) { toastMsg.value = m; toastNg.value = !!ng; setTimeout(() => { toastMsg.value = ''; }, 2600); }

    async function load() {
      const [tenders, subworks, templates, selfChecks, requests, spotChecks, defects, docs, users, params] = await Promise.all(
        ['tenders', 'subworks', 'templates', 'selfChecks', 'requests', 'spotChecks', 'defects', 'docs', 'users'].map(s => Q.all(s)).concat([Q.getParams()]));
      d.perms = await Q.getPermUsers();
      // 依後台示範身分只顯示可見標案及其資料（管理員全部、工務所同仁＝其工務所的標案、廠商＝標案權限名單）；allTenders 保留全部，供「新增標案」判斷是否已加入
      allTenders.value = tenders;
      const vis = new Set(tenders.filter(t => Q.adminVisible(t, me.value)).map(t => t.id)), inT = x => vis.has(x.tenderId), keys = new Set(tenders.filter(t => vis.has(t.id)).map(Q.projKey));
      Object.assign(d, { tenders: Q.sortTenders(tenders.filter(t => vis.has(t.id))), subworks: subworks.filter(inT), templates: templates.filter(inT), selfChecks: selfChecks.filter(inT), requests: requests.filter(inT), spotChecks: spotChecks.filter(inT), defects: defects.filter(inT), docs: docs.filter(x => isAdm.value || keys.has(x.projKey)), users, params });
      if (d.tenders.length && !d.tenders.some(t => t.id === selTenderId.value)) selTenderId.value = d.tenders[0].id;
      if (tenderFilter.value !== 'all' && !d.tenders.some(t => t.id === tenderFilter.value)) tenderFilter.value = 'all';
      { const g = swGroups.value[0]; if (g && !d.subworks.some(x => x.id === tplSw.value)) tplSw.value = g.subs[0].id; }   // 目前選的分項工程不在可見標案內時，改選第一個
      now.value = Date.now(); loaded.value = true;
    }
    function go(p) { if (!allowedPage(p)) return toast('目前身分沒有此頁面的使用權限', true); page.value = p; location.hash = p; menuOpen.value = false; window.scrollTo(0, 0); audit('查詢', '初始化' + (titles[p] || p)); if (p === 'audit') auditSearch(); if (p === 'usage') usageSearch(); if (p === 'users') userSearch(); }
    window.addEventListener('hashchange', () => { const p = fixPage((location.hash || '#holds').slice(1)); page.value = allowedPage(p) ? p : (isVendor.value ? 'templates' : 'projects'); });

    /* ---------- 共用 ---------- */
    const tenderById = id => d.tenders.find(t => t.id === id) || {};
    const swById = id => d.subworks.find(s => s.id === id) || {};
    const tenderFilter = ref('all');
    const ft = arr => tenderFilter.value === 'all' ? arr : arr.filter(x => x.tenderId === tenderFilter.value);
    const supervisors = computed(() => d.users.filter(u => /工務所/.test(u.role)));
    const reqCls = r => ({ pending: 'warn', scheduled: 'blue', inspecting: 'blue', passed: 'ok', failed: 'ng', rejected: 'ng' }[r.status]);
    const rel = ts => Q.relTime(ts, now.value);
    const openReqs = computed(() => ft(d.requests).filter(r => r.status === 'pending').sort((a, b) => a.replyDue - b.replyDue));
    const overdueReqs = computed(() => openReqs.value.filter(r => r.replyDue < now.value));
    const openDefects = computed(() => ft(d.defects).filter(x => x.status !== 'closed'));
    const overdueDefects = computed(() => openDefects.value.filter(x => x.due < now.value));
    const today0 = () => { const t = new Date(now.value); t.setHours(0, 0, 0, 0); return t.getTime(); };
    const weekHolds = computed(() => ft(d.requests).filter(r => ['scheduled', 'pending', 'inspecting'].includes(r.status) && r.scheduledAt >= today0() && r.scheduledAt < today0() + 7 * Q.D));
    // 抽查統計：只計「已簽認／已結案」的抽查紀錄；PDF 抽查依上傳時的判定結果
    const spotDone = p => p.status === 'signed';
    const spotNg = p => p.fillMode === 'pdf' ? false : Object.values(p.answers || {}).some(a => a.judge === 'ng');
    // v4（E-01）：不計算抽查率，也不提醒抽查比例
    const todayAgenda = computed(() => {
      const s = new Date(); s.setHours(0, 0, 0, 0); const a = s.getTime(), b = a + Q.D;
      return ft(d.requests).filter(r => ['scheduled', 'inspecting', 'pending'].includes(r.status) && r.scheduledAt >= a && r.scheduledAt < b).sort((x, y) => x.scheduledAt - y.scheduledAt);
    });
    const tplOf = id => d.templates.find(t => t.id === id);
    const liveTpls = computed(() => Q.liveTemplates(d.templates));   // v5：現場與新表單使用的範本（每張表取最新已定版版本）
    const usedCount = t => d.selfChecks.filter(s => s.templateId === t.id).length + d.spotChecks.filter(s => s.templateId === t.id).length;

    /* ---------- 查驗總覽：分項進度 ---------- */
    const progTender = ref('T671'), progFilter = ref('施工中');
    const progRows = computed(() => d.subworks.filter(s => s.tenderId === progTender.value).sort((a, b) => a.order - b.order).map(s => {
      const selfT = d.templates.filter(t => t.subworkId === s.id && t.kind === 'self' && t.status === 'published');
      const spotT = d.templates.filter(t => t.subworkId === s.id && t.kind === 'spot' && t.status === 'published');
      const spots = d.spotChecks.filter(p => p.subworkId === s.id && spotDone(p));
      const rate = spots.length ? Math.round(spots.filter(p => !spotNg(p)).length / spots.length * 100) : null;
      return { sw: s, selfN: selfT.length, spotN: spotT.length, holdN: selfT.reduce((n, t) => n + t.items.filter(i => i.hold).length, 0), rate, open: d.defects.filter(x => x.subworkId === s.id && x.status !== 'closed').length };
    }).filter(r => progFilter.value === '全部' || r.sw.status === progFilter.value));
    const progCount = status => d.subworks.filter(s => s.tenderId === progTender.value && (status === '全部' || s.status === status)).length;

    /* ---------- 停留點會驗管理 ---------- */
    const holdTab = ref('pending'), selReqId = ref(null), calView = ref(false);
    const sched = reactive({ dt: '', inspector: '', reason: '', rejecting: false, cancelling: false, tplId: '', tplOpts: [] });
    const holdTabs = [['pending', '待回覆'], ['scheduled', '已排定'], ['inspecting', '檢驗中'], ['passed', '合格放行'], ['failed', '不合格'], ['rejected', '已退回'], ['all', '全部']];
    const holdCount = k => ft(d.requests).filter(r => k === 'all' || r.status === k).length;
    const holdList = computed(() => ft(d.requests).filter(r => holdTab.value === 'all' || r.status === holdTab.value).sort((a, b) => holdTab.value === 'pending' ? a.replyDue - b.replyDue : b.scheduledAt - a.scheduledAt));
    const holdByDate = computed(() => { const m = {}; holdList.value.forEach(r => { (m[Q.fmtD(r.scheduledAt)] = m[Q.fmtD(r.scheduledAt)] || []).push(r); }); return Object.entries(m); });
    const selReq = computed(() => d.requests.find(r => r.id === selReqId.value));
    watch(selReqId, () => {
      const r = selReq.value; if (!r) return;
      sched.dt = Q.toLocalInput(r.scheduledAt); sched.inspector = r.inspector || (supervisors.value[0] || {}).name || ''; sched.reason = ''; sched.rejecting = false; sched.cancelling = false; sched.tplOpts = []; sched.tplId = '';
      Q.spotOptions(r.id).then(o => { if (selReqId.value !== r.id) return; sched.tplOpts = o.tpls.map(t => ({ id: t.id, name: t.name, pdf: t.fillMode === 'pdf' })); sched.tplId = o.def ? o.def.id : ''; });
    });
    watch(holdList, l => { if (!l.find(r => r.id === selReqId.value)) selReqId.value = l.length ? l[0].id : null; }, { immediate: true });
    const lockedAfter = r => {
      const sc = d.selfChecks.find(s => s.id === r.scId), tpl = sc && tplOf(sc.templateId); if (!tpl) return [];
      return tpl.items.filter(i => i.hold && i.no > r.itemNo && Q.holdState(sc, i.no) !== 'passed').map(i => i.name);
    };
    const hoursBefore = r => Math.max(0, Math.round((r.scheduledAt - r.appliedAt) / Q.H));
    async function doSchedule() {
      const r = selReq.value; const ts = Q.fromLocalInput(sched.dt);
      if (!ts) return toast('請選擇會驗時間', true);
      await Q.schedule(r.id, ts, sched.inspector, r.status === 'scheduled'); await load(); toast(r.status === 'pending' ? '已確認排定，並 Email 通知廠商' : '已改期');
    }
    async function doReject() {
      if (!sched.reason.trim()) return toast('請填寫退回原因', true);
      await Q.reject(selReq.value.id, sched.reason); sched.rejecting = false; await load(); toast('已退回申請');
    }
    async function doCancel() { try { await Q.cancelInspection(selReq.value.id, sched.reason, adminUser.value.name); sched.cancelling = false; sched.reason = ''; await load(); toast('已取消會驗，抽查紀錄草稿已作廢'); } catch (e) { toast(e.message, true); } }
    async function doStart() { try { await Q.startInspection(selReq.value.id, sched.tplId || undefined); await load(); toast('已建立抽查紀錄，請至現場作業頁填寫（平板／手機）'); } catch (e) { toast(e.message, true); } }

    /* ---------- 紀錄清單 ---------- */
    const showSC = ref(null), showSP = ref(null);
    const itemsOf = sc => { const t = tplOf(sc.templateId); return t ? t.items.map(i => ({ it: i, a: (sc.answers || {})[i.no] || {} })) : []; };
    const reqText = r => { const sc = d.selfChecks.find(s => s.id === r.scId); return sc && sc.answers[r.itemNo] ? sc.answers[r.itemNo].text || '' : ''; };
    const judgeText = j => j ? Q.JUDGE[j] : '—';
    const spotCount = (sp, j) => Object.values(sp.answers || {}).filter(a => a.judge === j).length;
    const defCls = x => x.status === 'closed' ? 'ok' : x.due < now.value ? 'ng' : x.status === 'review' ? 'warn' : 'blue';
    const defText = x => x.status === 'closed' ? '已結案' : x.status === 'review' ? (Q.isSelfDefect(x) ? '待廠商複查' : '待複查') : x.due < now.value ? `逾期 ${Math.ceil((now.value - x.due) / Q.D)} 天` : '改善中';
    const defTab = ref('open');
    const defList = computed(() => ft(d.defects).filter(x => defTab.value === 'all' || (defTab.value === 'open' ? x.status !== 'closed' : x.status === 'closed')).sort((a, b) => a.due - b.due));
    // 缺失複查：須廠商回報改善後才可結案，可退回重新改善
    const defShow = ref(null);
    function defAct(x) { defShow.value = { x }; }

    /* ---------- 標案與分項工程 ---------- */
    const selTenderId = ref('T671'), swSearch = ref(''), swStatus = ref(''), swPage = ref(1);
    const selTender = computed(() => tenderById(selTenderId.value));
    // 左側樹狀：各層可收合；點分項工程時右側直接篩選到該項
    const treeOpen = reactive({ T671: true }), grpOpen = reactive({}), swPick = ref(null);
    // 標案樹：區段標 → 子標；單一標另成一組
    const treeGroups = computed(() => { const m = new Map(); visTenders.value.slice().forEach(t => { const k = t.parentCode || ''; if (!m.has(k)) m.set(k, { key: k, code: k, name: t.parentName || '', items: [] }); m.get(k).items.push(t); });
      return [...m.values()].sort((a, b) => (a.key ? 0 : 1) - (b.key ? 0 : 1) || a.key.localeCompare(b.key)); });
    // 線別篩選（下拉含各線標案數）與標號下拉（可搜尋、依區段標分組）
    const lineSel = ref(''), tcOpen = ref(false), tcQ = ref(''), moreOpen = ref(false);
    const lineOpts = computed(() => { const n = new Map(); d.tenders.forEach(t => Q.tLines(t).forEach(l => n.set(l.cd, { cd: l.cd, nm: l.nm, n: ((n.get(l.cd) || {}).n || 0) + 1 })));
      return [...n.values()].sort((a, b) => (Q.LINE_ORDER.indexOf(a.cd) + 1 || 99) - (Q.LINE_ORDER.indexOf(b.cd) + 1 || 99) || a.cd.localeCompare(b.cd)); });
    const visTenders = computed(() => d.tenders.filter(t => !lineSel.value || Q.tLines(t).some(l => l.cd === lineSel.value)));
    const comboGroups = computed(() => { const q = tcQ.value.trim().toLowerCase(); const hit = t => !q || (t.code + ' ' + t.name).toLowerCase().includes(q);
      return treeGroups.value.map(g => ({ ...g, items: g.items.filter(hit) })).filter(g => g.items.length); });
    const tLineN = t => Q.tLines(t).length;
    function onLineSel() { if (!visTenders.value.some(t => t.id === selTenderId.value)) { selTenderId.value = (visTenders.value[0] || {}).id || ''; swPick.value = null; } }
    function toggleCombo() { tcOpen.value = !tcOpen.value; moreOpen.value = false; if (tcOpen.value) { tcQ.value = ''; nextTick(() => { const i = document.getElementById('tcQ'); if (i) i.focus(); }); } }
    function comboPick(t) { selTenderId.value = t.id; swPick.value = null; tcOpen.value = false; }
    function comboEnter() { const g = comboGroups.value[0]; if (g && g.items[0]) comboPick(g.items[0]); }
    document.addEventListener('click', e => { if (!e.target.closest || !e.target.closest('.pc-combo')) tcOpen.value = false; if (!e.target.closest || !e.target.closest('.pj-more')) moreOpen.value = false; });
    const grpIsOpen = g => grpOpen[g.key || '_'] !== false;
    // 標案架構：同一區段標內的子標可拖曳調整順序（排序同步套用到表單範本、現場新增表單等下拉選單）
    const tDragId = ref(null), tDragOver = ref(null);
    function tDragStart(e, t) { tDragId.value = t.id; e.dataTransfer.effectAllowed = 'move'; try { e.dataTransfer.setData('text/plain', t.id); } catch (x) { /* ignore */ } }
    function tDragEnd() { tDragId.value = null; tDragOver.value = null; }
    async function tDrop(target) {
      const id = tDragId.value; tDragEnd(); if (!id || id === target.id) return;
      const mover = d.tenders.find(x => x.id === id); if (!mover) return;
      if (!guard(canTender(mover) && canTender(target), '您沒有此區段標的標案維護權限')) return;
      if ((mover.parentCode || '') !== (target.parentCode || '')) return toast('只能在同一個區段標內調整子標順序', true);
      const list = d.tenders.filter(x => (x.parentCode || '') === (target.parentCode || '')), from = list.findIndex(x => x.id === id), to = list.findIndex(x => x.id === target.id);
      const [m] = list.splice(from, 1); list.splice(to, 0, m);
      for (let i = 0; i < list.length; i++) { const t = Q.clone(list[i]); t.order = i; await Q.put('tenders', t); }
      await load(); toast('已調整子標順序，表單範本等下拉選單同步套用');
    }
    function treeAll(open) { treeGroups.value.forEach(g => { grpOpen[g.key || '_'] = open; }); d.tenders.forEach(t => { treeOpen[t.id] = open; }); }
    function pickTender(t) { if (selTenderId.value === t.id && !swPick.value) { treeOpen[t.id] = !treeOpen[t.id]; return; } selTenderId.value = t.id; swPick.value = null; treeOpen[t.id] = true; }
    function pickSw(s) { selTenderId.value = s.tenderId; swSearch.value = ''; swStatus.value = ''; swPick.value = s.id; swPage.value = 1; }
    const swAll = computed(() => d.subworks.filter(s => s.tenderId === selTenderId.value).sort((a, b) => a.order - b.order).filter(s => (!swPick.value || s.id === swPick.value) && (!swSearch.value || s.name.includes(swSearch.value)) && (!swStatus.value || s.status === swStatus.value)));
    const swPaged = computed(() => swAll.value.slice((swPage.value - 1) * 15, swPage.value * 15));
    const swPages = computed(() => Math.max(1, Math.ceil(swAll.value.length / 15)));
    watch([swSearch, swStatus, selTenderId], () => { swPage.value = 1; });
    watch(selTenderId, id => { if (swPick.value && (d.subworks.find(s => s.id === swPick.value) || {}).tenderId !== id) swPick.value = null; });
    // v5：「現場可用」的表單＝已定版的最新版本（編輯中、送審中的不算）
    const swTplText = (s, kind) => { const l = liveTpls.value.filter(t => t.subworkId === s.id && t.kind === kind); const p = l.filter(t => t.fillMode === 'pdf').length; return l.length ? l.length + ' 張' + (p ? `（PDF ${p}）` : '') : '未設定'; };
    const swHold = s => liveTpls.value.filter(t => t.subworkId === s.id && t.kind === 'self').reduce((n, t) => n + (t.fillMode === 'pdf' ? 0 : t.items.filter(i => i.hold).length), 0);
    const swForm = ref(null);
    async function saveSw() {
      const s = swForm.value; if (!guard(canSubwork(selTender.value), '您沒有此子標的分項工程維護權限')) return; if (!s.name.trim()) return toast('請輸入分項工程名稱', true);
      if (!s.id) { s.id = Q.uid('S'); s.order = d.subworks.length; s.tenderId = selTenderId.value; }
      s.qty = Number(s.qty) || 0; await Q.put('subworks', s); swForm.value = null; await load(); toast('分項工程已儲存');
    }
    /* ---------- 分項工程匯入（Excel／CSV） ---------- */
    const SW_HEAD = ['項次', '分項工程', '數量', '單位', '狀態'], SW_ST = ['施工中', '未開始', '已完成'];
    const swImp = ref(null);
    function openSwImp() { if (!selTenderId.value) return toast('請先選擇標案', true); if (!guard(canSubwork(selTender.value), '您沒有此子標的分項工程維護權限')) return; swImp.value = { fileName: '', rows: [], err: '', mode: 'upsert' }; }
    // 匯入樣本：標案尚無分項工程 → 空白樣本（標題＋一列範例）；已有分項工程 → 帶出現有全部分項工程，可直接修改後匯入
    function swSample() {
      const cur = d.subworks.filter(s => s.tenderId === selTenderId.value).sort((a, b) => a.order - b.order).map(s => [s.no, s.name, s.qty, s.unit, s.status]);
      return cur.length ? [SW_HEAD].concat(cur) : [SW_HEAD, ['99', '（範例）新增分項工程名稱', 100, 'M', '未開始']];
    }
    function downloadSwSample() {
      const ws = XLSX.utils.aoa_to_sheet(swSample()); ws['!cols'] = [8, 36, 10, 8, 10].map(w => ({ wch: w }));
      const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, '分項工程'); XLSX.writeFile(wb, `${selTender.value.code || '標案'}_分項工程匯入樣本.xlsx`);
    }
    function parseSwRows(rows) {
      const m = swImp.value; m.rows = []; m.err = '';
      if (!rows.length) { m.err = '檔案沒有資料'; return; }
      const head = rows[0].map(h => String(h).trim()), ix = n => head.indexOf(n);
      const miss = ['分項工程'].filter(n => ix(n) < 0); if (miss.length) { m.err = '找不到必要欄位：' + miss.join('、') + '（第一列須為欄位標題：' + SW_HEAD.join('、') + '）'; return; }
      const cell = (r, n) => ix(n) < 0 ? '' : String(r[ix(n)] == null ? '' : r[ix(n)]).trim();
      const exist = d.subworks.filter(s => s.tenderId === selTenderId.value), seen = {};
      rows.slice(1).forEach((r, k) => {
        if (!r.some(x => String(x).trim())) return;
        const errs = [], name = cell(r, '分項工程'), no = cell(r, '項次'), qtyT = cell(r, '數量').replace(/,/g, ''), unit = cell(r, '單位') || '式', st = cell(r, '狀態') || '施工中';
        if (!name) errs.push('分項工程名稱不可空白');
        if (qtyT && isNaN(Number(qtyT))) errs.push('數量「' + qtyT + '」不是數字');
        if (!SW_ST.includes(st)) errs.push('狀態「' + st + '」須為 施工中／未開始／已完成');
        if (name && seen[name]) errs.push('與第 ' + seen[name] + ' 列名稱重複'); else if (name) seen[name] = k + 2;
        const hit = exist.find(s => s.name === name) || (no && exist.find(s => s.no === no));
        m.rows.push({ line: k + 2, no, name, qty: qtyT && !isNaN(Number(qtyT)) ? Number(qtyT) : 0, qtyText: qtyT, unit, status: st, hit: hit ? hit.id : '', errs });
      });
      if (!m.rows.length) m.err = '沒有資料列，請確認第一列為欄位標題';
    }
    function onSwFile(e) {
      const f = e.target.files[0]; if (!f) return; const m = swImp.value; m.fileName = f.name; const rd = new FileReader();
      if (/\.xlsx?$/i.test(f.name)) {
        rd.onload = () => { try { const wb = XLSX.read(rd.result, { type: 'array' }); parseSwRows(XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: false, defval: '' })); } catch (ex) { m.err = '無法讀取 Excel：' + ex.message; } };
        rd.readAsArrayBuffer(f);
      } else { rd.onload = () => parseSwRows(parseCsv(String(rd.result).replace(/^\ufeff/, ''))); rd.readAsText(f, 'utf-8'); }
    }
    const swImpOk = computed(() => swImp.value ? swImp.value.rows.filter(r => !r.errs.length) : []);
    const swImpBad = computed(() => swImp.value ? swImp.value.rows.length - swImpOk.value.length : 0);
    async function doSwImp() {
      const m = swImp.value, ok = swImpOk.value; if (!guard(canSubwork(selTender.value), '您沒有此子標的分項工程維護權限')) return; if (!ok.length) return toast('沒有可匯入的列', true);
      let order = Math.max(-1, ...d.subworks.filter(s => s.tenderId === selTenderId.value).map(s => s.order || 0)) + 1, add = 0, upd = 0;
      for (const r of ok) {
        const old = m.mode === 'upsert' && r.hit ? d.subworks.find(s => s.id === r.hit) : null;
        if (old) { await Q.put('subworks', Object.assign(Q.clone(old), { no: r.no || old.no, name: r.name, qty: r.qty, unit: r.unit, status: r.status })); upd++; }
        else { await Q.put('subworks', { id: Q.uid('S'), tenderId: selTenderId.value, no: r.no || String(order + 1), name: r.name, qty: r.qty, unit: r.unit, status: r.status, order: order++ }); add++; }
      }
      swImp.value = null; await load(); treeOpen[selTenderId.value] = true;
      toast(`分項工程匯入完成：新增 ${add} 項、更新 ${upd} 項${swImpBad.value ? `（略過錯誤列）` : ''}`);
    }
    async function moveSw(s, dir) {
      if (!guard(canSubwork(s.tenderId), '您沒有此子標的分項工程維護權限')) return;
      const list = d.subworks.filter(x => x.tenderId === s.tenderId).sort((a, b) => a.order - b.order), i = list.findIndex(x => x.id === s.id), j = i + dir;
      if (j < 0 || j >= list.length) return;
      const a = list[i], b = list[j]; const t = a.order; a.order = b.order; b.order = t; await Q.put('subworks', a); await Q.put('subworks', b); await load();
    }
    // 刪除前檢查引用：有範本或紀錄就不可刪
    function swRefs(s) { const n = (arr, f) => arr.filter(f).length; return [['表單範本', n(d.templates, t => t.subworkId === s.id)], ['自主檢查紀錄', n(d.selfChecks, x => x.subworkId === s.id)], ['抽查紀錄', n(d.spotChecks, x => x.subworkId === s.id)], ['會驗申請', n(d.requests, x => x.subworkId === s.id)], ['缺失', n(d.defects, x => x.subworkId === s.id)]].filter(x => x[1]); }
    async function delSw(s) {
      if (!guard(canSubwork(s.tenderId), '您沒有此子標的分項工程維護權限')) return;
      const refs = swRefs(s); if (refs.length) return toast(`「${s.name}」已有 ${refs.map(r => r[0] + ' ' + r[1] + ' 筆').join('、')}，不可刪除；不再使用請將狀態改為「已完工」`, true);
      if (!confirm(`刪除分項工程「${s.name}」？`)) return; await Q.del('subworks', s.id); await load();
    }
    // 移除標案：標案底下已有填寫紀錄（自主檢查、抽查、會驗、缺失）者不可刪除；沒有紀錄則連同分項工程、表單範本一併移除
    function tenderRefs(t) { const n = (arr) => arr.filter(x => x.tenderId === t.id).length; return [['自主檢查紀錄', n(d.selfChecks)], ['抽查紀錄', n(d.spotChecks)], ['會驗申請', n(d.requests)], ['缺失追蹤', n(d.defects)]].filter(r => r[1]); }
    const rm = ref(null);
    function delTender(t) {
      moreOpen.value = false;
      if (!guard(canTender(t), '您沒有此區段標的標案維護權限')) return;
      const refs = tenderRefs(t); if (refs.length) return toast(`「${Q.tLabel(t)}」已有 ${refs.map(r => r[0] + ' ' + r[1] + ' 筆').join('、')}，不可移除`, true);
      rm.value = { t, text: '', sws: d.subworks.filter(s => s.tenderId === t.id).length, tps: d.templates.filter(x => x.tenderId === t.id).length, sibs: t.parentCode ? d.tenders.filter(x => x.parentCode === t.parentCode && x.id !== t.id).length : -1 };
    }
    async function doRmTender() {
      const t = rm.value && rm.value.t; if (!t || rm.value.text.trim() !== t.code) return;
      const sws = d.subworks.filter(s => s.tenderId === t.id), tps = d.templates.filter(x => x.tenderId === t.id);
      for (const x of tps) await Q.del('templates', x.id); for (const x of sws) await Q.del('subworks', x.id); await Q.del('tenders', t.id);
      rm.value = null; swPick.value = null; await load(); if (!d.tenders.some(x => x.id === selTenderId.value)) selTenderId.value = (visTenders.value[0] || {}).id || ''; toast('已移除標案');
    }
    /* ---------- 新增標案：由標案管理系統（ProjBase）挑選 ----------
       依登入部門（WORK_SECTION_ID）列出：該部門的區段標＋底下全部子標（子標不比對部門）、該部門的單一標；v5：再限縮為該身分有「區段標權限」的區段標（管理員不限） */
    const pick = ref(null);
    function newTender() {
      if (!guard(canAddTender.value, '您沒有區段標權限，不能新增標案')) return;
      if (!window.QMS_PROJBASE) return toast('找不到標案管理系統資料', true);
      pick.value = { q: '', kw: '', step: 'B', line: '', sel: {}, open: {} };
    }
    const pickData = computed(() => {
      if (!pick.value) return { rows: [], avail: [], total: 0 };
      const P = window.QMS_PROJBASE, dp = dept.value, secOk = c => isAdm.value || me.value.sections.includes(c), f = pick.value, q = f.kw.trim().toLowerCase(), have = new Set(allTenders.value.map(t => t.code));
      const ok = r => (!f.step || r.STEP_TYPE === f.step) && (!f.line || String(r.LINE_CD || '').split(/[,，、;；\/\s　]+/).includes(f.line)) && (!q || (r.PROJ_ID + ' ' + r.PROJ_NAME_C + ' ' + (r.CONT_COMP_NAME_C || '')).toLowerCase().includes(q));
      const row = r => ({ r, have: have.has(r.PROJ_ID) });
      const kids = new Map(); P.forEach(r => { if (r.PROJ_TYPE === '子') { if (!kids.has(r.PROJ_UP)) kids.set(r.PROJ_UP, []); kids.get(r.PROJ_UP).push(r); } });
      const groups = P.filter(r => r.PROJ_TYPE === '區' && (!dp || r.WORK_SECTION_ID === dp) && secOk(r.PROJ_ID)).map(g => {
        const all = (kids.get(g.PROJ_ID) || []).sort((a, b) => a.PROJ_ID.localeCompare(b.PROJ_ID)), gHit = !q || (g.PROJ_ID + ' ' + g.PROJ_NAME_C).toLowerCase().includes(q);
        const items = all.filter(r => (!f.step || r.STEP_TYPE === f.step) && (!f.line || String(r.LINE_CD || '').split(/[,，、;；\/\s　]+/).includes(f.line)) && (gHit || ok(r))).map(row);
        return { g, items, n: all.length };
      }).filter(x => x.items.length).sort((a, b) => a.g.PROJ_ID.localeCompare(b.g.PROJ_ID));
      const singles = P.filter(r => r.PROJ_TYPE === '單' && (!dp || r.WORK_SECTION_ID === dp) && secOk(r.PROJ_ID) && ok(r)).sort((a, b) => a.PROJ_ID.localeCompare(b.PROJ_ID)).map(row);
      const LIM = 300; let n = 0; const cut = arr => arr.filter(() => ++n <= LIM);
      // 區段標只是分類，不能被加入；清單只列子標（註明所屬區段標）與單一標
      const total = groups.reduce((a, x) => a + x.items.length, 0) + singles.length;
      const rows = cut([...groups.flatMap(x => x.items.map(i => ({ ...i, up: x.g.PROJ_ID }))), ...singles.map(i => ({ ...i, up: '' }))]);
      return { rows, avail: rows.filter(i => !i.have), total, more: n > LIM };
    });
    const pickSel = computed(() => pick.value ? Object.keys(pick.value.sel).filter(k => pick.value.sel[k]) : []);
    function pickAll(on) { pickData.value.avail.forEach(i => { pick.value.sel[i.r.PROJ_ID] = on; }); }
    async function doPick() {
      const P = window.QMS_PROJBASE, by = new Map(P.map(r => [r.PROJ_ID, r])), codes = pickSel.value.filter(c => by.get(c) && (isAdm.value || me.value.sections.includes(by.get(c).PROJ_UP || c))); if (!canAddTender.value) return toast('您沒有區段標權限，不能新增標案', true); if (!codes.length) return toast('請勾選要加入的標案', true);
      const have = new Set(allTenders.value.map(t => t.code)), add = codes.filter(c => !have.has(c)).map(c => { const r = by.get(c); return Q.tenderFromProj(r, r.PROJ_UP ? by.get(r.PROJ_UP) : null); });
      await Q.putMany('tenders', add); pick.value = null; await load();
      if (add[0]) { selTenderId.value = add[0].id; swPick.value = null; grpOpen[add[0].parentCode || '_'] = true; }
      toast(`已加入 ${add.length} 個標案，請接著建立分項工程`);
    }

    /* ---------- 表單範本 ---------- */
    // 分項工程下拉：先依標號，再依項次(order)排列
    const swGroups = computed(() => d.tenders.slice().map(t => ({ tender: t, subs: d.subworks.filter(s => s.tenderId === t.id).sort((a, b) => a.order - b.order) })).filter(g => g.subs.length));
    const tplSw = ref('S671-5'), selTplId = ref(null), tplTab = ref('items'), edit = ref(null), previewOn = ref(false);
    // 單元（選用）：標案 → 分項工程 → [單元] → 表單
    const tplUnit = ref(''), unitForm = ref(null);
    const tplUnits = computed(() => (swById(tplSw.value) || {}).unitList || []);
    const unitTplN = (sid, u) => d.templates.filter(t => t.subworkId === sid && (t.unitNo || '') === u && t.status === 'published').length;
    const unitRecN = (sid, u) => d.selfChecks.filter(x => x.subworkId === sid && x.unit === u).length + d.spotChecks.filter(x => x.subworkId === sid && x.unit === u).length;
    function openUnitForm() { unitForm.value = { code: '', err: '' }; }
    async function addUnit() {
      const f = unitForm.value, code = f.code.trim(), sw = Q.clone(swById(tplSw.value)); if (!code) { f.err = '請輸入單元編號'; return; }
      const list = sw.unitList || []; if (list.some(u => u.toUpperCase() === code.toUpperCase())) { f.err = `單元編號「${code}」在此分項工程已存在`; return; }
      if (!list.length) {
        const lvl = d.templates.filter(t => t.subworkId === sw.id && !t.unitNo);
        if (lvl.length) { if (!confirm(`此分項工程目前有 ${lvl.length} 張表單範本掛在分項工程層。\n設定單元後，表單只能掛在單元下，這些表單將一併移到單元「${code}」。確定？`)) return; for (const t of lvl) { const c = Q.clone(t); c.unitNo = code; await Q.put('templates', c); } }
      }
      sw.unitList = list.concat(code); await Q.put('subworks', sw); await load(); f.code = ''; f.err = ''; toast(`已新增單元 ${code}`);
    }
    async function delUnit(u) {
      const n = unitTplN(tplSw.value, u), r = unitRecN(tplSw.value, u);
      if (n || r) return toast(`單元 ${u} 已有 ${n} 張表單範本${r ? `、${r} 筆填寫紀錄` : ''}，不可刪除`, true);
      const sw = Q.clone(swById(tplSw.value)); sw.unitList = (sw.unitList || []).filter(x => x !== u); await Q.put('subworks', sw); if (tplUnit.value === u) tplUnit.value = ''; await load(); toast(`已刪除單元 ${u}`);
    }
    // 分項工程有設定單元時，表單只能掛在單元下：單元選單沒有「不指定單元」，預設選第一個單元
    watch(tplUnits, u => { if (u.length && !u.includes(tplUnit.value)) tplUnit.value = u[0]; else if (!u.length && tplUnit.value) tplUnit.value = ''; });
    const tplList = kind => d.templates.filter(t => t.subworkId === tplSw.value && (t.unitNo || '') === tplUnit.value && t.kind === kind && t.status === 'published').sort((a, b) => (a.order == null ? 1e9 : a.order) - (b.order == null ? 1e9 : b.order));
    const dragId = ref(null), dragOver = ref(null);
    function onDragStart(e, t) { dragId.value = t.id; e.dataTransfer.effectAllowed = 'move'; try { e.dataTransfer.setData('text/plain', t.id); } catch (x) { /* ignore */ } }
    function onDragEnd() { dragId.value = null; dragOver.value = null; }
    async function onDrop(kind, target) {
      const id = dragId.value; onDragEnd(); if (!id || id === target.id) return; if (!guard(canNewTpl.value, '您沒有此標案的表單範本維護權限')) return;
      const list = tplList(kind), from = list.findIndex(x => x.id === id), to = list.findIndex(x => x.id === target.id); if (from < 0 || to < 0) return;
      const [m] = list.splice(from, 1); list.splice(to, 0, m);
      for (let i = 0; i < list.length; i++) { const t = Q.clone(list[i]); t.order = i; await Q.put('templates', t); }
      await load();
    }
    // 版本紀錄：同分項工程、單元、類別、表號的各版本（審查紀錄 reviewLog 由新版累計承接，取最新版本顯示）
    const tplHistory = computed(() => edit.value ? d.templates.filter(t => t.code === edit.value.code && t.subworkId === edit.value.subworkId && (t.unitNo || '') === (edit.value.unitNo || '') && t.kind === edit.value.kind).sort((a, b) => b.version - a.version) : []);
    const tplLog = computed(() => ((tplHistory.value[0] || {}).reviewLog || []).slice().sort((a, b) => b.at - a.at));
    /* ---------- 表單範本審查流程：送審 → 定版 → 解除鎖定（v5） ---------- */
    const rvOf = t => Q.reviewOf(t), rvText = t => Q.REVIEW_TEXT[Q.reviewOf(t)], rvCls = t => ({ draft: 'warn', submitted: 'blue', locked: 'ok' }[Q.reviewOf(t)]);
    const tplTender = computed(() => tenderById(((edit.value && (swById(edit.value.subworkId) || {}).tenderId) || (swById(tplSw.value) || {}).tenderId)));   // 目前編輯（或選取分項工程）所屬標案
    const canEditTpl = computed(() => !!edit.value && canTplEdit(tplTender.value));   // 有標案權限（廠商）
    const tplEditable = computed(() => canEditTpl.value && rvOf(edit.value) === 'draft');   // 只有「編輯中」才能修改、儲存、匯入、刪除
    const canReviewTpl = computed(() => !!edit.value && canTplReview(tplTender.value));
    const canNewTpl = computed(() => canTplEdit(tenderById((swById(tplSw.value) || {}).tenderId)));
    const tplNote = computed(() => {
      const t = edit.value; if (!t) return { cls: 'gray', text: '' }; const st = rvOf(t), prev = t.version > 1;
      if (st === 'draft') return canEditTpl.value ? { cls: 'warn', text: `編輯中：尚未送審，廠商可修改、儲存（草稿從未被現場使用，儲存直接覆寫）；完成後按「送審」交工務所審核。${prev ? `現場目前仍使用已定版的 v${t.version - 1}，v${t.version} 核定定版後，新建立的表單才會使用。` : '核定定版前現場看不到此表單。'}` } : { cls: 'warn', text: `編輯中：由廠商維護中，您目前只能檢視（唯讀）。${prev ? `現場目前仍使用已定版的 v${t.version - 1}。` : ''}` };
      if (st === 'submitted') return { cls: 'info', text: `送審中：已送工務所審核，內容唯讀。工務所可「核定定版」，或填寫原因「退回」讓廠商修改。` };
      return { cls: 'ok', text: `已定版：內容不可修改，現場新建立的表單使用此版本（執行中的表單版次不變）。計畫書若再改版，須由工務所「解除鎖定」，廠商修改後再送審、核定定版。` };
    });
    const reviewForm = ref(null);
    function openReview(act) {
      const t = edit.value; if (!t) return;
      if (act === '送審' && !guard(canEditTpl.value, '您沒有此標案的表單範本維護權限')) return;
      if (act !== '送審' && !guard(canReviewTpl.value, '您沒有此標案的表單範本審核權限')) return;
      reviewForm.value = { act, batch: false, note: '', need: act === '退回' || act === '解除鎖定', n: 1 };
    }
    // 送審本分項（含各單元）全部編輯中的表單
    const draftsOfSw = computed(() => d.templates.filter(t => t.subworkId === tplSw.value && t.status === 'published' && rvOf(t) === 'draft'));
    function openSubmitAll() {
      if (!guard(canNewTpl.value, '您沒有此標案的表單範本維護權限')) return; if (!draftsOfSw.value.length) return toast('本分項沒有編輯中的表單', true);
      reviewForm.value = { act: '送審', batch: true, note: '', need: false, n: draftsOfSw.value.length };
    }
    const REVIEW_MSG = { 送審: '已送審，等待工務所審核', 退回: '已退回，廠商可繼續修改', 核定: '已核定定版，現場新建立的表單將使用此版本', 解除鎖定: '已解除鎖定，已建立新版本（編輯中），廠商修改後再送審' };
    async function doReview() {
      const f = reviewForm.value, who = me.value.name, note = f.note.trim();
      if (f.need && !note) return toast(f.act === '退回' ? '請填寫退回原因' : '請填寫解除鎖定原因（例如計畫書改版）', true);
      try {
        if (f.batch) {
          if (!guard(canNewTpl.value, '您沒有此標案的表單範本維護權限')) return;
          const list = draftsOfSw.value.slice(); let notice = ''; for (const t of list) { const r = await Q.reviewTemplate(t.id, '送審', who, note); notice = (r.reviewLog[r.reviewLog.length - 1] || {}).notice || notice; }
          reviewForm.value = null; await load(); const cur = edit.value && d.templates.find(x => x.id === edit.value.id); if (cur) pickTpl(cur); return toast(`已送審 ${list.length} 張表單，等待工務所審核${notice ? '；' + notice : ''}`);
        }
        const t = edit.value;
        if (f.act === '送審') { if (!guard(canEditTpl.value, '您沒有此標案的表單範本維護權限')) return; if (!(await writeEdit())) return; }
        else if (!guard(canReviewTpl.value, '您沒有此標案的表單範本審核權限')) return;
        const r = await Q.reviewTemplate(t.id, f.act, who, note); reviewForm.value = null; await load(); pickTpl(d.templates.find(x => x.id === r.id) || r); toast(REVIEW_MSG[f.act] + (f.act === '送審' ? '；' + ((r.reviewLog[r.reviewLog.length - 1] || {}).notice || '') : ''));
      } catch (e) { toast(e.message, true); }
    }

    function pickTpl(t) { selTplId.value = t.id; edit.value = Q.clone(t); reviewForm.value = null; tplTab.value = t.fillMode === 'pdf' ? 'file' : 'items'; }
    const isPdf = t => !!t && t.fillMode === 'pdf';
    // 自主檢查表含 ☆停留點時不可改為 PDF（PDF 無逐項判定，無法申請會驗）
    const pdfBlockedHolds = t => t && t.kind === 'self' ? t.items.filter(i => i.hold) : [];
    watch(() => edit.value && edit.value.fillMode, m => {
      if (m === 'pdf' && pdfBlockedHolds(edit.value).length) { edit.value.fillMode = 'online'; toast(`此表含 ${pdfBlockedHolds(edit.value).length} 個 ☆停留點，PDF 範本無法逐項判定與申請會驗；請維持線上表單，或先取消停留點勾選`, true); return; }
      if (m === 'pdf') tplTab.value = 'file'; else if (tplTab.value === 'file') tplTab.value = 'items';
    });
    const tplPickFirst = () => { const l = tplList('self')[0] || tplList('spot')[0]; if (l) pickTpl(l); else { selTplId.value = null; edit.value = null; } };
    watch(tplSw, () => { tplUnit.value = tplUnits.value[0] || ''; tplPickFirst(); });
    watch(tplUnit, tplPickFirst);
    watch(() => d.templates.length, () => { if (!edit.value && loaded.value) { const l = tplList('self')[0]; if (l) pickTpl(l); } });
    const editUsed = computed(() => edit.value ? usedCount(edit.value) : 0);
    const editStages = computed(() => edit.value ? Q.stagesOf(edit.value).map(s => ({ key: s.key, name: s.name, items: edit.value.items.map((it, idx) => ({ it, idx })).filter(x => x.it.stage === s.key) })) : []);
    /* ---------- 階段設定（每張表單可自訂，例：挖掘前／挖掘中／挖掘後） ---------- */
    const STAGE_PRESETS = [['施工前', '施工中', '施工後'], ['挖掘前', '挖掘中', '挖掘後'], ['施工前', '施工後']];
    const stageForm = ref(null);
    const stageItemN = key => edit.value ? edit.value.items.filter(i => i.stage === key).length : 0;
    function openStageForm() { if (!guard(tplEditable.value, '此範本目前不可修改')) return; stageForm.value = { rows: Q.clone(Q.stagesOf(edit.value)), err: '' }; }
    function stageAdd() { stageForm.value.rows.push({ key: Q.uid('ST'), name: '' }); }
    function stageMove(i, dir) { const r = stageForm.value.rows, j = i + dir; if (j < 0 || j >= r.length) return; const t = r[i]; r[i] = r[j]; r[j] = t; }
    function stageDel(i) { const r = stageForm.value.rows; if (stageItemN(r[i].key)) return toast(`「${r[i].name}」還有 ${stageItemN(r[i].key)} 個檢查項目，請先移除或改到其他階段`, true); if (r.length <= 1) return toast('至少要有一個階段', true); r.splice(i, 1); }
    function stagePreset(names) { const r = stageForm.value.rows; names.forEach((n, i) => { if (r[i]) r[i].name = n; else r.push({ key: Q.uid('ST'), name: n }); }); for (let i = r.length - 1; i >= names.length; i--) if (!stageItemN(r[i].key)) r.splice(i, 1); }
    function applyStages() {
      const f = stageForm.value, rows = f.rows.map(s => ({ key: s.key, name: s.name.trim() }));
      if (rows.some(s => !s.name)) { f.err = '階段名稱不可空白'; return; }
      if (new Set(rows.map(s => s.name)).size !== rows.length) { f.err = '階段名稱不可重複'; return; }
      edit.value.stages = rows; stageForm.value = null; toast('階段已更新，按「儲存」後生效');
    }
    // 依階段名稱對應 key；名稱不存在就新增階段（匯入用）
    function buildStages(names, base) {
      const out = Q.clone(base || []);
      names.forEach(n => { if (n && !out.some(s => s.name === n)) out.push({ key: SR[n] && !out.some(s => s.key === SR[n]) ? SR[n] : Q.uid('ST'), name: n }); });
      return out;
    }
    const stageKey = (stages, name) => (stages.find(s => s.name === name) || {}).key;
    const TYPES = { option: '選項', photo: '照片', text: '文字', linked: '連結表單' };
    const holdN = computed(() => edit.value ? edit.value.items.filter(i => i.hold).length : 0);
    function addItem(stage) { if (!tplEditable.value) return; edit.value.items.push(Q.I(0, stage, '新檢查項目', '', { photo: false })); }
    function delItem(idx) { if (!tplEditable.value) return; edit.value.items.splice(idx, 1); }
    function moveItem(idx, dir) {
      if (!tplEditable.value) return;
      const arr = edit.value.items, it = arr[idx]; let j = idx + dir;
      while (j >= 0 && j < arr.length && arr[j].stage !== it.stage) j += dir;
      if (j < 0 || j >= arr.length) return; arr.splice(idx, 1); arr.splice(j, 0, it);
    }
    function onType(it) { if (it.type !== 'linked') it.linked = ''; else if (!it.linked) it.linked = (linkOpts.value[0] || {}).code || ''; }
    // 連結表單選項：同分項工程、已發布（最新版，含編輯中）的其他自主檢查表（取代寫死的表5-4～5-9）；僅供編輯時挑選表號，現場實際使用已定版版本
    const linkOpts = computed(() => !edit.value ? [] : [...new Map(d.templates.filter(t => t.kind === 'self' && t.status === 'published' && t.subworkId === edit.value.subworkId && t.code !== edit.value.code).map(t => [t.code, { code: t.code, name: t.name }])).values()]);
    const adminUser = computed(() => ({ empNo: me.value.empNo, name: me.value.name, org: me.value.org }));   // 後台操作者＝目前的示範身分；正式版由登入帳號帶入
    function finalizeItems(t) {
      const order = Object.fromEntries(Q.stagesOf(t).map((s, i) => [s.key, i]));
      t.items = t.items.map((x, i) => [x, i]).sort((a, b) => (order[a[0].stage] ?? 99) - (order[b[0].stage] ?? 99) || a[1] - b[1]).map(x => x[0]);
      t.items.forEach((x, i) => { x.no = i + 1; if (t.kind === 'self' || !x.srcNo) x.srcNo = x.srcNo || x.no; if (!x.key) x.key = Q.uid('K'); });
      return t;
    }
    /* ---------- 匯入此分項全部表單（單元＋線上表單＋檢查項目，支援「共用＋單元覆蓋」） ---------- */
    const bulk = ref(null);
    const BULK_TYPE = { 選項: 'option', 照片: 'photo', 文字: 'text', 連結表單: 'linked' };
    const BULK_KIND = { 自主檢查表: 'self', 抽查紀錄表: 'spot' };
    function openBulk() { if (!guard(canNewTpl.value, '您沒有此標案的表單範本維護權限')) return; bulk.value = { fileName: '', err: '', units: [], forms: [], loose: [], sel: null, done: null, pdf: { busy: false, step: '', err: '', res: null, file: null, done: null } }; }
    function bulkSheet(wb, name) {
      const ws = wb.Sheets[name]; if (!ws) return null;
      const rows = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: '' }); if (!rows.length) return [];
      const head = rows[0].map(h => String(h).replace(/\*/g, '').trim());
      return rows.slice(1).map((r, i) => { const o = { _line: i + 2 }; head.forEach((h, k) => { if (h) o[h] = typeof r[k] === 'string' ? r[k].trim() : r[k]; }); return o; });
    }
    const yn = v => /^y/i.test(String(v || '').trim());
        const splitList = v => String(v || '').replace(/[，,\s]+/g, '、').split('、').map(x => x.trim()).filter(Boolean);
    function onBulkFile(e) {
      const f = e.target.files[0]; if (!f) return; const b = bulk.value; Object.assign(b, { fileName: f.name, err: '', units: [], forms: [], loose: [], sel: null, done: null });
      const rd = new FileReader();
      rd.onload = () => { try { parseBook(XLSX.read(rd.result, { type: 'array' }), swById(tplSw.value), b); } catch (ex) { b.err = '無法讀取 Excel：' + ex.message; } };
      rd.readAsArrayBuffer(f); e.target.value = '';
    }
    function parseBook(wb, sw, b) {
      const swKey = Q.projKey(tenderById(sw && sw.tenderId));
      const shU = bulkSheet(wb, '單元') || [], shF = bulkSheet(wb, '表單'), shI = bulkSheet(wb, '檢查項目');
      if (!shF || !shI) { b.err = '找不到「表單」或「檢查項目」工作表，請使用「下載匯入範本」的格式'; return; }
      // 單元
      const sysUnits = sw.unitList || [], seenU = {};
      b.units = shU.filter(r => r['單元編號'] !== '' && r['單元編號'] != null).map(r => {
        const code = String(r['單元編號']).trim(), k = code.toUpperCase(), errs = [];
        if (seenU[k]) errs.push(`與第 ${seenU[k]} 列重複`); else seenU[k] = r._line;
        return { code, line: r._line, exists: sysUnits.some(u => u.toUpperCase() === k), errs };
      });
      const allUnits = sysUnits.concat(b.units.filter(u => !u.errs.length && !u.exists).map(u => u.code));
      const unitOf = c => allUnits.find(u => u.toUpperCase() === String(c).trim().toUpperCase());
      // 表單
      const fileSelf = shF.filter(r => r['表單類型'] === '自主檢查表').map(r => String(r['表號']));
      const sysSelf = c => d.templates.some(t => t.subworkId === sw.id && t.kind === 'self' && t.status === 'published' && t.code === c);
      const forms = [], byCode = {};
      shF.filter(r => r['表號'] !== '' && r['表號'] != null).forEach(r => {
        const code = String(r['表號']).trim(), errs = [], kind = BULK_KIND[r['表單類型']];
        if (byCode[code]) errs.push(`表單第 ${r._line} 列：表號 ${code} 重複`);
        if (!r['表單名稱']) errs.push(`表單第 ${r._line} 列：表單名稱不可空白`);
        if (!kind) errs.push(`表單第 ${r._line} 列：表單類型須為 自主檢查表／抽查紀錄表`);
        const ap = String(r['適用單元'] || '').trim(); let units = [''];
        if (!ap && allUnits.length) errs.push(`表單第 ${r._line} 列：此分項工程已設定單元，表單不可掛在分項工程層，「適用單元」請填單元編號或「全部」`);
        if (ap === '全部') { units = allUnits.slice(); if (!units.length) errs.push(`表單第 ${r._line} 列：適用單元填「全部」，但沒有任何單元`); }
        else if (ap) { units = []; splitList(ap).forEach(u => { const hit = unitOf(u); if (hit) units.push(hit); else errs.push(`表單第 ${r._line} 列：單元「${u}」不存在`); }); }
        const stNames = splitList(r['階段設定']);
        if (new Set(stNames).size !== stNames.length) errs.push(`表單第 ${r._line} 列：階段名稱重複`);
        const pair = String(r['配對自主檢查表號'] || '').trim();
        if (pair && kind !== 'spot') errs.push(`表單第 ${r._line} 列：配對自主檢查表號僅限抽查紀錄表`);
        if (pair && kind === 'spot' && !fileSelf.includes(pair) && !sysSelf(pair)) errs.push(`表單第 ${r._line} 列：配對自主檢查表號「${pair}」不存在`);
        const fm = { code, name: r['表單名稱'], kind, kindText: r['表單類型'], units, applyText: ap, stageNames: stNames.length ? stNames : Q.DEF_STAGES.map(x => x.name),
          source: r['來源依據'] || '', pair, order: r['排序'] === '' ? forms.length : Number(r['排序']), line: r._line, errs, items: [], views: {} };
        if (!byCode[code]) byCode[code] = fm; forms.push(fm);
      });
      forms.forEach(f => { if (forms.filter(x => x.code === f.code).length > 1 && !f.errs.some(e => e.includes('重複'))) f.errs.push(`表單第 ${f.line} 列：表號 ${f.code} 在「表單」工作表出現多次`); });
      // 檢查項目
      b.loose = [];
      const iSeen = {};
      shI.filter(r => r['表號'] !== '' && r['表號'] != null).forEach(r => {
        const code = String(r['表號']).trim(), fm = byCode[code], L = `檢查項目第 ${r._line} 列`;
        if (!fm) { b.loose.push(`${L}：表號 ${code} 不在「表單」工作表`); return; }
        const unit = r['單元編號'] === '' ? '' : String(r['單元編號']).trim(), no = Number(r['項次']), ex = yn(r['排除']), e = fm.errs;
        const u = unit ? unitOf(unit) : '';
        if (!no || no < 1 || !Number.isInteger(no)) { e.push(`${L}：項次需為正整數`); return; }
        if (unit && (!u || !fm.units.includes(u))) e.push(`${L}：單元「${unit}」不在此表單的適用單元內`);
        const k = `${u}|${no}`; if (iSeen[code + '#' + k]) e.push(`${L}：項次 ${no}${u ? '（' + u + '）' : ''} 重複`); iSeen[code + '#' + k] = 1;
        if (ex && !unit) e.push(`${L}：「排除」只能用在單元列`);
        const it = { unit: u, no, ex, line: r._line, stage: r['階段'], name: r['檢查項目'], std: r['檢查標準'] == null ? '' : String(r['檢查標準']), typeText: r['判定類型'], type: BULK_TYPE[r['判定類型']],
          hold: yn(r['停留點']), photo: yn(r['必拍照']), linked: String(r['連結表號'] || '').trim(), defText: r['預設文字'] == null ? '' : String(r['預設文字']) };
        if (!ex) {
          if (!it.stage || !it.name || !it.typeText) e.push(`${L}：階段、檢查項目、判定類型必填`);
          if (it.stage && !fm.stageNames.includes(it.stage)) e.push(`${L}：階段「${it.stage}」不在此表單的階段（${fm.stageNames.join('／')}）`);
          if (it.typeText && !it.type) e.push(`${L}：判定類型「${it.typeText}」須為 選項／照片／文字／連結表單`);
          if (it.type === 'linked' && !it.linked) e.push(`${L}：判定類型為連結表單時須填連結表號`);
          if (it.linked && !fileSelf.includes(it.linked) && !sysSelf(it.linked)) e.push(`${L}：連結表號「${it.linked}」不存在`);
        }
        fm.items.push(it);
      });
      for (const fm of forms) fm.items.filter(i => i.ex && i.unit).forEach(i => { if (!fm.items.some(x => !x.unit && x.no === i.no)) fm.errs.push(`檢查項目第 ${i.line} 列：排除的項次 ${i.no} 沒有對應的共用項目`); });
      // 依單元展開（共用＋單元覆蓋），並檢查展開後的結果
      forms.forEach(fm => {
        fm.units.forEach(u => {
          const map = new Map();
          fm.items.filter(i => !i.unit).forEach(i => map.set(i.no, Object.assign({ src: '共用' }, i)));
          fm.items.filter(i => u && i.unit === u).forEach(i => { if (i.ex) map.delete(i.no); else map.set(i.no, Object.assign({ src: map.has(i.no) ? '覆蓋' : '單元新增' }, i)); });
          const order = fm.stageNames;
          const items = [...map.values()].sort((a, b) => order.indexOf(a.stage) - order.indexOf(b.stage) || a.no - b.no);
          const where = u ? `（單元 ${u}）` : '';
          if (!items.length) fm.errs.push(`表單 ${fm.code}${where}：沒有任何檢查項目`);
          const old = d.templates.filter(t => t.subworkId === sw.id && (t.unitNo || '') === u && t.code === fm.code && t.status === 'published').sort((a, b) => b.version - a.version)[0];
          if (old && old.kind !== fm.kind) fm.errs.push(`表單 ${fm.code}${where}：系統已有同表號但類型不同的表單`);
          if (old && old.fillMode === 'pdf') fm.errs.push(`表單 ${fm.code}${where}：系統已有同表號的空白範本 PDF 表單，不可用線上表單覆蓋`);
          if (old && Q.reviewOf(old) !== 'draft') fm.errs.push(`表單 ${fm.code}${where}：目前為「${Q.REVIEW_TEXT[Q.reviewOf(old)]}」，不可匯入覆蓋（定版後須由工務所解除鎖定，廠商修改後再送審）`);
          fm.views[u] = { items, old, action: !old ? '新增（編輯中）' : Q.reviewOf(old) === 'draft' ? `更新 v${old.version}（編輯中）` : `不可覆蓋：v${old.version} ${Q.REVIEW_TEXT[Q.reviewOf(old)]}` };
        });
        fm.errs = [...new Set(fm.errs)];
      });
      b.forms = forms.sort((a, b) => a.order - b.order);
      const f0 = b.forms[0]; b.sel = f0 ? { code: f0.code, unit: f0.units[0] } : null;
    }
    const bulkOk = computed(() => bulk.value ? bulk.value.forms.filter(f => !f.errs.length) : []);
    const bulkView = computed(() => { const b = bulk.value; if (!b || !b.sel) return null; const fm = b.forms.find(f => f.code === b.sel.code); return fm && fm.views[b.sel.unit] ? { fm, v: fm.views[b.sel.unit] } : null; });
    async function doBulk() {
      const b = bulk.value, sw = Q.clone(swById(tplSw.value)), ok = bulkOk.value; if (!guard(canNewTpl.value, '您沒有此標案的表單範本維護權限')) return; if (!ok.length) return toast('沒有可匯入的表單', true);
      const newUnits = b.units.filter(u => !u.errs.length && !u.exists).map(u => u.code);
      if (newUnits.length) { sw.unitList = (sw.unitList || []).concat(newUnits); await Q.put('subworks', sw); }
      const res = { add: 0, upd: 0, ver: 0, units: newUnits.length }, saved = [];
      // 自主檢查表先建，抽查表的配對才找得到
      for (const fm of ok.slice().sort((a, b) => (a.kind === 'spot') - (b.kind === 'spot'))) {
        for (const u of fm.units) {
          const v = fm.views[u], old = v.old;
          const stages = fm.stageNames.map(n => { const o = old && Q.stagesOf(old).find(s => s.name === n); return o ? { key: o.key, name: n } : { key: SR[n] || Q.uid('ST'), name: n }; });
          // 同名項目沿用舊的永久代碼（key），讓抽查表對應與統計不中斷
          const items = v.items.map((i, k) => { const prev = old && old.items.find(x => x.name === i.name); return Object.assign(Q.I(k + 1, stages.find(s => s.name === i.stage).key, i.name, i.std, { type: i.type, hold: !!i.hold, photo: !!i.photo || i.type === 'photo', linked: i.type === 'linked' ? i.linked : '', defText: i.type === 'text' ? (i.defText || '') : '' }), prev && prev.key ? { key: prev.key } : {}); });
          let pairedSelf = '';
          if (fm.pair) { const sp = d.templates.concat(saved).filter(t => t.subworkId === sw.id && t.kind === 'self' && t.status === 'published' && t.code === fm.pair).sort((a, b) => ((b.unitNo || '') === u) - ((a.unitNo || '') === u) || b.version - a.version)[0]; pairedSelf = sp ? sp.id : ''; }
          if (pairedSelf) { const ps = d.templates.concat(saved).find(x => x.id === pairedSelf); if (ps) items.forEach(i => { const si = ps.items.find(x => x.name === i.name) || (old && (old.items.find(x => x.name === i.name) || {}).srcKey ? ps.items.find(x => x.key === old.items.find(y => y.name === i.name).srcKey) : null); if (si) { i.srcKey = si.key; i.srcNo = si.no; } }); }
          const base = { tenderId: sw.tenderId, subworkId: sw.id, unitNo: u, kind: fm.kind, code: fm.code, name: fm.name, source: fm.source || ('匯入：' + b.fileName), fillMode: 'online', stages, items, order: fm.order, pairedSelf };
          let t;
          if (!old) { t = Object.assign({ id: Q.uid('TP-'), version: 1, status: 'published', used: 0, review: 'draft', reviewLog: [] }, base); await Q.put('templates', Q.ensureKeys(t)); res.add++; }
          else { t = Object.assign(Q.clone(old), base); await Q.put('templates', Q.ensureKeys(t)); res.upd++; }
          saved.push(t);
        }
      }
      await load(); b.done = res;
      toast(`匯入完成（皆為編輯中）：新增 ${res.add} 張、更新 ${res.upd} 張${res.units ? `，新增單元 ${res.units} 個` : ''}`);
      tplPickFirst();
    }

    /* ---------- 上傳 PDF（自主檢查表／抽查記錄表）→ 模擬 AI 分析 → 預覽 → 匯入成表單範本；PDF 自動成為「原始表單」 ---------- */
    async function onBulkPdf(e) {
      const file = e.target.files[0]; e.target.value = ''; if (!file) return;
      const p = bulk.value.pdf; p.err = ''; p.res = null; p.done = null;
      if (!/\.pdf$/i.test(file.name) && file.type !== 'application/pdf') { p.err = '請選擇 PDF 檔案'; return; }
      if (file.size > 10 * 1048576) { p.err = 'PDF 檔案過大（上限 10 MB）'; return; }
      p.busy = true; p.step = '讀取 PDF 檔案…';
      try { const res = await PdfImport.analyze(file, t => { p.step = t; }); res.unit = tplUnits.value.includes(tplUnit.value) ? tplUnit.value : ''; p.file = { name: file.name, size: file.size, data: await Q.fileToDataUrl(file), at: Date.now() }; p.res = res; }
      catch (err) { p.err = err.message || 'AI 分析失敗'; } finally { p.busy = false; }
    }
    const pdfStageOpts = computed(() => Q.DEF_STAGES);
    async function doPdfImport() {
      const p = bulk.value.pdf, r = p.res, sw = swById(tplSw.value); if (!r) return;
      const code = r.code.trim(), name = r.name.trim(); r.items = r.items.filter(i => i.name.trim());
      if (!name) return toast('請輸入表單名稱', true); if (!code) return toast('請輸入表號', true); if (!r.items.length) return toast('沒有可匯入的檢查項目', true);
      if (tplUnits.value.length && !r.unit) return toast('此分項工程已設定單元，表單必須掛在單元下，請選擇建立位置', true);
      if (!guard(canNewTpl.value, '您沒有此標案的表單範本維護權限')) return;
      const unit = r.unit || '', old = d.templates.find(t => t.subworkId === sw.id && t.kind === r.kind && t.code === code && (t.unitNo || '') === unit && t.status === 'published' && t.fillMode !== 'pdf');
      if (old && Q.reviewOf(old) !== 'draft') return toast(`表${code} 目前為「${Q.REVIEW_TEXT[Q.reviewOf(old)]}」，不可匯入覆蓋（須由工務所解除鎖定）`, true);
      if (d.templates.some(t => t.subworkId === sw.id && t.kind === r.kind && t.code === code && (t.unitNo || '') === unit && t.status === 'published' && t.fillMode === 'pdf')) return toast(`${unit ? '單元 ' + unit : '此分項工程'}已有同表號 ${code} 的「空白範本（PDF）」表單，請改用其他表號或建立位置`, true);
      const items = r.items.map((i, k) => Q.I(k + 1, i.stage, i.name.trim(), (i.std || '').trim(), { type: 'text', hold: !!i.hold, photo: false, linked: '', defText: (i.defText || '').trim() }));
      const base = { tenderId: sw.tenderId, subworkId: sw.id, unitNo: unit, kind: r.kind, code, name, source: `匯入：PDF「${p.file.name}」（AI 分析）`, fillMode: 'online', stages: Q.clone(Q.DEF_STAGES), items, order: old ? old.order : d.templates.filter(t => t.subworkId === sw.id && t.kind === r.kind).length + 1, pairedSelf: old ? (old.pairedSelf || '') : '', original: p.file };
      finalizeItems(base); let t, how;
      if (!old) { t = Object.assign({ id: Q.uid('TP-'), version: 1, status: 'published', used: 0, review: 'draft', reviewLog: [] }, base); await Q.put('templates', Q.ensureKeys(t)); how = '新增'; }
      else { t = Object.assign(Q.clone(old), base); await Q.put('templates', Q.ensureKeys(t)); how = '更新'; }
      if (unit) tplUnit.value = unit; await load(); p.done = { how, id: t.id, name }; pickTpl(d.templates.find(x => x.id === t.id) || t);
      toast(`已${how}表單範本「${name}」，PDF 已設為原始表單`);
    }
    // 原始表單：範本右側可上傳／下載（任意檔案類型），透過 PDF 匯入時自動帶入
    async function onEditOriginal(e) {
      const file = e.target.files[0]; e.target.value = ''; if (!file || !guard(tplEditable.value, '此範本目前不可修改')) return;
      if (file.size > 10 * 1048576) return toast('檔案過大（上限 10 MB）', true);
      if (edit.value.original && edit.value.original.data) (edit.value.originalHistory = edit.value.originalHistory || []).push(Object.assign({}, edit.value.original, { replacedAt: Date.now() }));
      edit.value.original = { name: file.name, size: file.size, data: await Q.fileToDataUrl(file), at: Date.now() }; toast('已選擇原始表單，按「儲存」後生效');
    }
    function delOriginal() { if (!guard(tplEditable.value, '此範本目前不可修改')) return; if (edit.value.original && edit.value.original.data) (edit.value.originalHistory = edit.value.originalHistory || []).push(Object.assign({}, edit.value.original, { replacedAt: Date.now() })); edit.value.original = null; toast('已移除原始表單（檔案保留於歷史紀錄），按「儲存」後生效'); }
    // 匯出目前內容：本分項工程全部線上表單（自主檢查表＋抽查紀錄表），格式與匯入範本相同，可修改後整批匯入
    // 同表號建在多個單元時，還原成「共用＋單元覆蓋」：第一個單元的內容當共用列，其他單元只寫差異（覆蓋／新增／排除）
    function exportSubwork() {
      const sw = swById(tplSw.value), unitOrder = sw.unitList || [];
      const tpls = d.templates.filter(t => t.subworkId === sw.id && t.status === 'published' && t.fillMode !== 'pdf');
      const groups = new Map(); tpls.forEach(t => { if (!groups.has(t.code)) groups.set(t.code, []); groups.get(t.code).push(t); });
      const out = { 單元: unitOrder.map(u => [u, '']), 表單: [], 檢查項目: [], 可連結表單: linkableRows(sw.id) }, skipped = [];
      const sameItem = (a, ta, b, tb) => Q.stageName(ta, a.stage) === Q.stageName(tb, b.stage) && (a.std || '') === (b.std || '') && a.type === b.type && !!a.hold === !!b.hold && !!a.photo === !!b.photo && (a.linked || '') === (b.linked || '') && (a.defText || '') === (b.defText || '');
      const itemRow = (t, u, no, i) => [t.code, u, no, Q.stageName(t, i.stage), i.name, i.std || '', TYPE_TEXT[i.type] || '選項', i.hold ? 'Y' : 'N', i.photo ? 'Y' : 'N', i.linked || '', '', i.type === 'text' ? (i.defText || '') : ''];
      [...groups.values()].sort((a, b) => (a[0].order ?? 1e9) - (b[0].order ?? 1e9) || a[0].code.localeCompare(b[0].code, 'zh-Hant', { numeric: true })).forEach(list => {
        const unitT = list.filter(t => t.unitNo).sort((a, b) => unitOrder.indexOf(a.unitNo) - unitOrder.indexOf(b.unitNo)), lvl = list.filter(t => !t.unitNo);
        if (unitT.length && lvl.length) skipped.push(list[0].code);
        const set = unitT.length ? unitT : lvl.slice(0, 1), base = set[0], code = base.code;
        // 階段：以共用版本為準，其他單元多出的階段接在後面
        const stNames = []; set.forEach(t => Q.stagesOf(t).forEach(st => { if (!stNames.includes(st.name)) stNames.push(st.name); }));
        const isDef = stNames.join() === Q.DEF_STAGES.map(x => x.name).join();
        const pair = base.pairedSelf ? (d.templates.find(x => x.id === base.pairedSelf) || {}).code || '' : '';
        out.表單.push([code, base.name, base.kind === 'spot' ? '抽查紀錄表' : '自主檢查表', unitT.length ? unitT.map(t => t.unitNo).join('、') : '', base.source || '', pair, '', isDef ? '' : stNames.join('、')]);
        // 共用列＝第一個（或唯一的）版本；其他單元只寫差異。先用 1、2、3 編項次，模擬匯入後順序若和系統不同，改用 10、20、30 留空位讓單元新增項目插在正確位置
        const stIdx = n => { const k = stNames.indexOf(n); return k < 0 ? 99 : k; };
        const layout = step => {
          const I = [], shared = base.items.map((i, k) => ({ no: (k + 1) * step, i }));
          shared.forEach(x => I.push(itemRow(base, '', x.no, x.i)));
          for (const t of set.slice(1)) {
            const u = t.unitNo, used = new Set(), pairOf = new Array(t.items.length).fill(-1);
            t.items.forEach((i, ui) => { const bk = base.items.findIndex((b, k) => !used.has(k) && b.name === i.name); if (bk >= 0) { pairOf[ui] = bk; used.add(bk); } });
            // 名稱改了的項目：同位置、同階段、都沒配到 → 視為覆蓋（同項次）
            // 名稱改了的項目：在前後兩個已配對項目之間、同階段、還沒配到的原項目 → 視為覆蓋（同項次）
            t.items.forEach((i, ui) => {
              if (pairOf[ui] >= 0) return;
              let p = -1, q = base.items.length; for (let k = ui - 1; k >= 0; k--) if (pairOf[k] >= 0) { p = pairOf[k]; break; } for (let k = ui + 1; k < t.items.length; k++) if (pairOf[k] >= 0) { q = pairOf[k]; break; }
              const bk = base.items.findIndex((b, k) => k > p && k < q && !used.has(k) && Q.stageName(base, b.stage) === Q.stageName(t, i.stage));
              if (bk >= 0) { pairOf[ui] = bk; used.add(bk); }
            });
            base.items.forEach((b, k) => { if (!used.has(k)) I.push([code, u, shared[k].no, '', '', '', '', '', '', '', 'Y', '']); });
            let prevNo = null, prevStage = null, off = 0, nextPlain = base.items.length;
            for (let ui = 0; ui < t.items.length; ui++) {
              const i = t.items[ui], stn = Q.stageName(t, i.stage);
              if (pairOf[ui] >= 0) {
                const bk = pairOf[ui], b = base.items[bk], no = shared[bk].no; prevNo = no; prevStage = stn; off = 0;
                if (b.name !== i.name || !sameItem(i, t, b, base)) I.push(itemRow(t, u, no, i));
                continue;
              }
              let no;
              if (step === 1) no = ++nextPlain;
              else {
                if (prevStage !== stn) { const first = shared.find(x => Q.stageName(base, x.i.stage) === stn); prevNo = (first ? first.no : (base.items.length + 1) * step) - step; prevStage = stn; off = 0; }
                no = prevNo + (++off); if (off >= step) return null;
              }
              I.push(itemRow(t, u, no, i));
            }
          }
          return { I };
        };
        // 模擬匯入：依「共用＋單元覆蓋」展開後，項目順序要和系統內每個版本一致
        const simulate = (L, t) => {
          const m = new Map(); L.I.filter(r => r[1] === '').forEach(r => m.set(r[2], r));
          if (t.unitNo && t !== base) L.I.filter(r => r[1] === t.unitNo).forEach(r => { if (r[10] === 'Y') m.delete(r[2]); else m.set(r[2], r); });
          return [...m.values()].sort((a, b) => stIdx(a[3]) - stIdx(b[3]) || a[2] - b[2]).map(r => r[4]).join('\u0001');
        };
        let L = null;
        for (const step of [1, 10, 100]) { const c = layout(step); if (c && set.every(t => simulate(c, t) === t.items.map(i => i.name).join('\u0001'))) { L = c; break; } }
        if (!L) L = layout(100) || layout(1);
        out.檢查項目.push(...L.I);
      });
      if (!out.表單.length) return toast('本分項工程尚無線上表單可匯出', true);
      if (buildXlsx(out, `${sw.no || ''}${sw.name || ''}_全部表單.xlsx`, `分項工程表單匯出：${sw.no || ''}、${sw.name || ''}`,
        `由系統「匯出目前內容」產生，含本分項工程全部線上表單（${out.表單.length} 張）。同表號建在多個單元時以「共用＋單元覆蓋」表示。修改後可用「匯入此分項全部表單」匯入；空白範本 PDF 不在匯出範圍。`))
        toast(`已匯出 ${out.表單.length} 張表單` + (skipped.length ? `；表號 ${skipped.join('、')} 同時建在分項工程層與單元下，只匯出單元版本` : ''), !!skipped.length);
    }
    // 空白範本（含範例資料）：連續壁工程的示範內容，看完範例可清掉後填自己的表單
    function downloadBulkSample() { const a = document.createElement('a'); a.href = 'templates/分項工程表單匯入範本.xlsx'; a.download = '分項工程表單匯入範本（含範例資料）.xlsx'; document.body.appendChild(a); a.click(); a.remove(); }
    // v5：草稿從未被現場使用，儲存一律直接覆寫；版本只在工務所「解除鎖定」時 +1
    async function writeEdit() {
      if (!guard(tplEditable.value, '只有「編輯中」的範本，且具有此標案的表單範本維護權限者可以儲存')) return null;
      if (!edit.value.name.trim()) { toast('請輸入表單名稱', true); return null; }
      if (edit.value.fillMode === 'pdf' && !edit.value.pdf) { toast('請上傳空白範本 PDF', true); return null; }
      if (edit.value.fillMode === 'pdf' && pdfBlockedHolds(edit.value).length) { toast('含 ☆停留點的自主檢查表不可設為 PDF', true); return null; }
      const t = finalizeItems(Q.clone(edit.value));
      if (t.calcFields) t.calcFields = t.calcFields.filter(c => (c.label || '').trim()).map(c => ({ key: c.key, label: c.label.trim(), unit: (c.unit || '').trim() }));
      try { const saved = await Q.saveTemplate(t); await load(); pickTpl(d.templates.find(x => x.id === saved.id)); return saved; } catch (e) { toast(e.message, true); return null; }
    }
    async function saveEdit() { if (await writeEdit()) toast('範本已儲存（編輯中，送審前現場不會使用）'); }
    // 抽查表配對自主檢查表：同分項工程、同單元的已發布自主檢查表（每個表號取最新版）
    const latestSelf = code => d.templates.filter(t => t.kind === 'self' && t.status === 'published' && t.subworkId === edit.value.subworkId && (t.unitNo || '') === (edit.value.unitNo || '') && t.code === code).sort((a, b) => b.version - a.version)[0];
    const pairOpts = computed(() => !edit.value || edit.value.kind !== 'spot' ? [] : [...new Map(d.templates.filter(t => t.kind === 'self' && t.status === 'published' && t.subworkId === edit.value.subworkId && (t.unitNo || '') === (edit.value.unitNo || '')).sort((a, b) => a.version - b.version).map(t => [t.code, { code: t.code, name: t.name }])).values()]);
    const pairCode = computed({
      get: () => { const p = edit.value && d.templates.find(t => t.id === edit.value.pairedSelf); return p ? p.code : ''; },
      set: code => { if (!code) { edit.value.pairedSelf = ''; edit.value.items.forEach(i => { delete i.srcKey; delete i.srcNo; }); toast('已取消配對（項目對應一併清除）'); return; } const s = latestSelf(code); if (!s) return; edit.value.pairedSelf = s.id; syncFromSelf(); }
    });
    // 抽查項目對應的自主檢查表項目（以永久代碼 srcKey 比對，舊資料用 srcNo）
    const srcOf = it => { const p = edit.value && d.templates.find(t => t.id === edit.value.pairedSelf); if (!p) return null; const self = latestSelf(p.code) || p; return self.items.find(si => (it.srcKey && si.key === it.srcKey) || (!it.srcKey && it.srcNo && si.no === it.srcNo)) || null; };
    // 手動指定對應：配對自主檢查表（最新發布版）的檢查項目清單
    const pairSelf = computed(() => { const p = edit.value && edit.value.kind === 'spot' && d.templates.find(t => t.id === edit.value.pairedSelf); return p ? (latestSelf(p.code) || p) : null; });
    const pairItems = computed(() => pairSelf.value ? pairSelf.value.items.map(i => ({ key: i.key, no: i.no, name: i.name, hold: !!i.hold, stage: Q.stageName(pairSelf.value, i.stage) })) : []);
    function setSrc(it, key) { const si = pairSelf.value && pairSelf.value.items.find(i => i.key === key); if (si) { it.srcKey = si.key; it.srcNo = si.no; } else { delete it.srcKey; delete it.srcNo; } }
    const srcDup = it => { const si = srcOf(it); return si ? edit.value.items.filter(x => x !== it && srcOf(x) === si).length : 0; };
    // 抽查表計價欄位：使用者自訂（名稱、單位），存在範本的 calcFields
    function addCalc() { if (!tplEditable.value) return; (edit.value.calcFields = edit.value.calcFields || []).push({ key: Q.uid('C'), label: '', unit: '' }); }
    const calcOf = r => ((tplOf(r.templateId) || {}).calcFields || []).filter(c => (c.label || '').trim());
    function syncFromSelf() {
      if (!guard(tplEditable.value, '此範本目前不可修改')) return;
      const paired = d.templates.find(t => t.id === edit.value.pairedSelf); if (!paired) return toast('此抽查表未對應自主檢查表', true);
      // 永遠對應自主檢查表的「最新發布版本」，以項目永久代碼（key）比對，不受項次重排影響
      const self = d.templates.filter(t => t.kind === 'self' && t.status === 'published' && t.code === paired.code && t.subworkId === paired.subworkId).sort((a, b) => b.version - a.version)[0] || paired;
      { const st = Q.clone(Q.stagesOf(edit.value)); Q.stagesOf(self).forEach(s => { const hit = st.find(x => x.key === s.key); if (hit) hit.name = s.name; else st.push(Q.clone(s)); }); edit.value.stages = st; }
      edit.value.pairedSelf = self.id;
      let added = 0;
      // 名稱比對時忽略空白、☆★與全半形括號差異
      const norm = n => String(n || '').replace(/[\s☆★]/g, '').replace(/（/g, '(').replace(/）/g, ')');
      let linked = 0;
      const keys = new Set(self.items.map(i => i.key)), mapped = x => !!x.srcKey && keys.has(x.srcKey);
      self.items.forEach(si => {
        // 1. 已用永久代碼對應
        if (edit.value.items.some(x => si.key && x.srcKey === si.key)) return;
        // 2. 已有同名稱的抽查項目（尚未對應到這張自主檢查表）：直接建立對應，不重複新增
        const same = edit.value.items.find(x => !mapped(x) && norm(x.name) === norm(si.name)); if (same) { same.srcKey = si.key; same.srcNo = si.no; linked++; return; }
        // 3. 舊資料：只記了項次
        const old = edit.value.items.find(x => !x.srcKey && x.srcNo === si.no); if (old) { old.srcKey = si.key; return; }
        const c = Q.clone(si); c.srcNo = si.no; c.srcKey = si.key; c.key = Q.uid('K'); c.hold = false; edit.value.items.push(c); added++; });
      toast(added || linked ? `已同步：新增 ${added} 項${linked ? `、同名稱項目建立對應 ${linked} 項` : ''}` : '已與自主檢查表同步，無新增項目');
    }
    // 新增範本：先選「線上表單」或「空白範本 PDF」
    const newTplForm = ref(null);
    function newTpl(kind) { if (!guard(canNewTpl.value, '您沒有此標案的表單範本維護權限')) return; newTplForm.value = { kind, fillMode: 'online', code: kind === 'self' ? '' : 'SP-', name: '', pdf: null }; }
    async function readPdf(file) {
      if (!file) return null;
      if (!/\.pdf$/i.test(file.name) && file.type !== 'application/pdf') { toast('請選擇 PDF 檔案', true); return null; }
      if (file.size > 10 * 1048576) { toast('PDF 檔案過大（上限 10 MB）', true); return null; }
      return { name: file.name, size: file.size, data: await Q.fileToDataUrl(file), at: Date.now() };
    }
    async function onNewPdf(e) { const f = await readPdf(e.target.files[0]); if (f) { newTplForm.value.pdf = f; if (!newTplForm.value.name) newTplForm.value.name = f.name.replace(/\.pdf$/i, '').replace(/_?空白範本$/, ''); } }
    async function onEditPdf(e) { if (!guard(tplEditable.value, '此範本目前不可修改')) { e.target.value = ''; return; } const f = await readPdf(e.target.files[0]); if (f) { edit.value.pdf = f; toast('已選擇新的 PDF，按「儲存」後生效'); } e.target.value = ''; }
    async function createTpl() {
      const f = newTplForm.value; if (!guard(canNewTpl.value, '您沒有此標案的表單範本維護權限')) return; if (!f.name.trim()) return toast('請輸入表單名稱', true);
      if (f.fillMode === 'pdf' && !f.pdf) return toast('請上傳空白範本 PDF', true);
      const sw = swById(tplSw.value); if (tplUnits.value.length && !tplUnit.value) return toast('此分項工程已設定單元，表單必須掛在單元下，請先選擇單元', true);
      const t = { id: Q.uid('TP-'), tenderId: sw.tenderId, subworkId: sw.id, unitNo: tplUnit.value, kind: f.kind, code: f.code.trim() || (f.kind === 'self' ? '新表' : 'SP-新'), name: f.name.trim(), version: 1, status: 'published', source: f.fillMode === 'pdf' ? '空白範本 PDF' : '', fillMode: f.fillMode, pdf: f.fillMode === 'pdf' ? f.pdf : null, items: f.fillMode === 'pdf' ? [] : [Q.I(1, 'pre', '新檢查項目', '')], used: 0, review: 'draft', reviewLog: [] };
      await Q.put('templates', Q.ensureKeys(t)); newTplForm.value = null; await load(); pickTpl(d.templates.find(x => x.id === t.id)); toast('已建立表單範本（編輯中，完成後請送審）');
    }
    // PDF 預覽（Blob URL）
    const pdfUrl = ref(''); let pdfUrlSrc = null;
    watch(() => edit.value && edit.value.pdf && edit.value.pdf.data, v => { if (pdfUrl.value) URL.revokeObjectURL(pdfUrl.value); pdfUrl.value = v ? Q.pdfBlobUrl(v) : ''; pdfUrlSrc = v; }, { immediate: true });
    function downloadFile(f) { Q.downloadPdf(f); }
    const wfCls = st => st === '已結案' ? 'ok' : st === '未開始' ? '' : 'warn';
    async function delTpl() {
      const t = edit.value; if (!guard(tplEditable.value && t.version === 1, '只有「編輯中」的 v1 草稿可以刪除；已送審、已定版或已改版的範本不可刪除')) return;
      const vers = d.templates.filter(x => x.code === t.code && x.subworkId === t.subworkId && x.kind === t.kind && (x.id === t.id || x.id.replace(/-v\d+$/, '') === t.id.replace(/-v\d+$/, '')));
      const used = vers.reduce((n, v) => n + usedCount(v), 0);
      if (used > 0) return toast(`此表單已有 ${used} 張填寫紀錄，不可刪除（刪除會讓紀錄失去版本內容）`, true);
      if (!confirm(`確定刪除「${t.name}」${vers.length > 1 ? `（含 ${vers.length} 個版本）` : ''}？此動作無法復原。`)) return;
      for (const v of vers) await Q.del('templates', v.id);
      selTplId.value = null; edit.value = null; await load();
      const l = tplList('self')[0] || tplList('spot')[0]; if (l) pickTpl(l);
      toast('已刪除表單範本');
    }
    function download(name, text, type) {
      const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['﻿' + text], { type: type || 'text/csv;charset=utf-8' })); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    }
    function parseCsv(text) {
      const rows = []; let row = [], cell = '', q = false;
      for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
        else if (c === '"') q = true; else if (c === ',') { row.push(cell); cell = ''; }
        else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; } else if (c !== '\r') cell += c;
      }
      if (cell !== '' || row.length) { row.push(cell); rows.push(row); } return rows.filter(r => r.some(x => x.trim() !== ''));
    }
    const RT = { 選項: 'option', 照片: 'photo', 文字: 'text', 連結表單: 'linked' }, SR = { 施工前: 'pre', 施工中: 'during', 施工後: 'post' };
    /* ---------- 單張表單的匯出／匯入檢查項目：與「匯入此分項全部表單」同一個 Excel 格式 ---------- */
    const XH = {
      unit: ['單元編號 *', '說明'],
      form: ['表號 *', '表單名稱 *', '表單類型 *', '適用單元', '來源依據', '配對自主檢查表號', '排序', '階段設定'],
      item: ['表號 *', '單元編號', '項次 *', '階段 *', '檢查項目 *', '檢查標準', '判定類型 *', '停留點', '必拍照', '連結表號', '排除'],
      field: ['表號 *', '單元編號', '項次 *', '欄位名稱 *', '單位', '下限', '上限', '排除']
    };
    const TYPE_TEXT = { option: '選項', photo: '照片', text: '文字', linked: '連結表單' };
    // 本分項工程系統內的自主檢查表（含 PDF）：給 Excel「可連結表單」工作表，做為連結表號／配對表號的下拉清單
    function linkableRows(swId) {
      const m = new Map();
      d.templates.filter(t => t.subworkId === swId && t.kind === 'self' && t.status === 'published').sort((a, b) => a.code.localeCompare(b.code, 'zh-Hant', { numeric: true })).forEach(t => {
        const r = m.get(t.code) || { code: t.code, name: t.name, units: new Set(), pdf: t.fillMode === 'pdf' }; r.units.add(t.unitNo || '（分項工程層）'); m.set(t.code, r);
      });
      return [...m.values()].map(r => [r.code, r.name, [...r.units].join('、'), r.pdf ? '空白範本 PDF' : '線上表單']);
    }
    // 以內建底稿（與匯入範本相同的填寫說明、欄位、檢查公式、下拉選單）產生 Excel，再把資料填進去
    function buildXlsx(data, fileName, title, sub) {
      if (!window.QMS_EXPORT_TPL) return toast('匯出底稿未載入', true);
      const u8 = Uint8Array.from(atob(window.QMS_EXPORT_TPL), c => c.charCodeAt(0)), cfb = XLSX.CFB.read(u8, { type: 'array' });
      const ent = p => XLSX.CFB.find(cfb, p), rd = p => new TextDecoder().decode(ent(p).content), wr = (p, x) => { ent(p).content = new TextEncoder().encode(x); };
      const dp = new DOMParser(), xs0 = new XMLSerializer(), NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
      const xs = { serializeToString: d => '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' + xs0.serializeToString(d) };
      // 工作表名稱 → 檔案路徑
      const wbDoc = dp.parseFromString(rd('/xl/workbook.xml'), 'application/xml'), relDoc = dp.parseFromString(rd('/xl/_rels/workbook.xml.rels'), 'application/xml');
      const relOf = {}; [...relDoc.getElementsByTagName('Relationship')].forEach(r => { relOf[r.getAttribute('Id')] = r.getAttribute('Target').replace(/^\/?(xl\/)?/, ''); });
      const pathOf = {}; [...wbDoc.getElementsByTagName('sheet')].forEach(sh => { pathOf[sh.getAttribute('name')] = '/xl/' + relOf[sh.getAttribute('r:id') || sh.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id')]; });
      // 列印範圍＝實際資料列；資料範圍（dimension）涵蓋公式欄
      const PRINT = { 單元: 'B', 表單: 'M', 檢查項目: 'N', 可連結表單: 'E' }, DIM = Object.assign({}, PRINT, { 可連結表單: 'O' }), sheetEls = [...wbDoc.getElementsByTagName('sheet')];
      let dn = wbDoc.getElementsByTagName('definedNames')[0];
      if (!dn) { dn = wbDoc.createElementNS(NS, 'definedNames'); const sheetsEl = wbDoc.getElementsByTagName('sheets')[0]; sheetsEl.parentNode.insertBefore(dn, sheetsEl.nextSibling); }
      [...dn.getElementsByTagName('definedName')].filter(x => x.getAttribute('name') === '_xlnm.Print_Area').forEach(x => dn.removeChild(x));
      Object.keys(PRINT).forEach(name => { const idx = sheetEls.findIndex(x => x.getAttribute('name') === name); if (idx < 0) return; const el = wbDoc.createElementNS(NS, 'definedName'); el.setAttribute('name', '_xlnm.Print_Area'); el.setAttribute('localSheetId', String(idx)); const n = name === '可連結表單' ? (data[name] || []).length + (data.表單 || []).filter(r => r[2] === '自主檢查表' && !(data[name] || []).some(x => x[0] === r[0])).length : (data[name] || []).length; el.textContent = `'${name}'!$A$1:$${PRINT[name]}$${Math.max(n + 1, 2)}`; dn.appendChild(el); });
      // 開啟時重新計算公式
      let calc = wbDoc.getElementsByTagName('calcPr')[0]; if (!calc) { calc = wbDoc.createElementNS(NS, 'calcPr'); wbDoc.documentElement.appendChild(calc); } calc.setAttribute('fullCalcOnLoad', '1'); wr('/xl/workbook.xml', xs.serializeToString(wbDoc));
      // 樣式參考格：代碼表!H1 一般列、H2 單元列、H3 自動欄位
      const cdDoc = dp.parseFromString(rd(pathOf['代碼表']), 'application/xml'), styleOf = ref => { const c = [...cdDoc.getElementsByTagName('c')].find(x => x.getAttribute('r') === ref); return c ? c.getAttribute('s') : null; };
      const ST = { norm: styleOf('H1'), unit: styleOf('H2'), auto: styleOf('H3') };
      const col = n => { let s = ''; for (n++; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + (n - 1) % 26) + s; return s; };
      const colIdx = ref => ref.replace(/\d+/g, '').split('').reduce((a, ch) => a * 26 + ch.charCodeAt(0) - 64, 0) - 1;
      const setVal = (doc, c, v) => {
        while (c.firstChild) c.removeChild(c.firstChild);
        if (v === '' || v == null) { c.removeAttribute('t'); return; }
        if (typeof v === 'number') { c.removeAttribute('t'); const ve = doc.createElementNS(NS, 'v'); ve.textContent = String(v); c.appendChild(ve); }
        else { c.setAttribute('t', 'inlineStr'); const is = doc.createElementNS(NS, 'is'), te = doc.createElementNS(NS, 't'); te.setAttribute('xml:space', 'preserve'); te.textContent = String(v); is.appendChild(te); c.appendChild(is); }
      };
      // 填寫說明的標題與說明文字
      { const doc = dp.parseFromString(rd(pathOf['填寫說明']), 'application/xml'), cs = [...doc.getElementsByTagName('c')];
        [['B2', title], ['B3', sub]].forEach(([ref, v]) => { const c = cs.find(x => x.getAttribute('r') === ref); if (c && v) setVal(doc, c, v); });
        wr(pathOf['填寫說明'], xs.serializeToString(doc)); }
      Object.entries(data).forEach(([name, rows]) => {
        const doc = dp.parseFromString(rd(pathOf[name]), 'application/xml'), sd = doc.getElementsByTagName('sheetData')[0];
        const rowEls = {}; [...sd.getElementsByTagName('row')].forEach(r => { rowEls[r.getAttribute('r')] = r; });
        [...sd.getElementsByTagName('f')].forEach(fe => { const v = fe.parentNode.getElementsByTagName('v')[0]; if (v) v.parentNode.removeChild(v); fe.parentNode.removeAttribute('t'); });
        const OFF = name === '可連結表單' ? 11 : 0;   // 可連結表單：系統現有資料寫在隱藏的 L–O 欄，看得到的 A–E 欄是公式
        rows.forEach((vals, k) => {
          const rn = String(k + 2), unitRow = name === '檢查項目' && !!vals[1];
          let row = rowEls[rn]; if (!row) { row = doc.createElementNS(NS, 'row'); row.setAttribute('r', rn); const after = [...sd.getElementsByTagName('row')].find(x => +x.getAttribute('r') > +rn); sd.insertBefore(row, after || null); }
          const cells = {}; [...row.getElementsByTagName('c')].forEach(c => { cells[colIdx(c.getAttribute('r'))] = c; });
          Object.entries(cells).forEach(([ci, c]) => { if (name !== '可連結表單' && +ci >= vals.length && ST.auto) c.setAttribute('s', ST.auto); });   // 灰底自動欄位
          vals.forEach((v, ci) => {
            const cx = ci + OFF; let c = cells[cx];
            if (!c) { c = doc.createElementNS(NS, 'c'); c.setAttribute('r', col(cx) + rn); const after = [...row.getElementsByTagName('c')].find(x => colIdx(x.getAttribute('r')) > cx); row.insertBefore(c, after || null); }
            const st = name === '可連結表單' ? null : unitRow ? ST.unit : ST.norm; if (st) c.setAttribute('s', st);
            setVal(doc, c, v);
          });
        });
        // 更新工作表的資料範圍（dimension），否則新增的列可能被讀檔程式忽略
        const dim = doc.getElementsByTagName('dimension')[0], lastRow = Math.max(rows.length + 1, ...[...sd.getElementsByTagName('row')].map(r => +r.getAttribute('r')));
        if (dim) dim.setAttribute('ref', `A1:${DIM[name]}${lastRow}`);
        wr(pathOf[name], xs.serializeToString(doc));
      });
      const out = XLSX.CFB.write(cfb, { type: 'array', fileType: 'zip' });
      const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([out], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
      a.download = fileName; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 3000);
      return true;
    }
    // 匯出 Excel：目前這張表單
    function exportXlsx() {
      const t = edit.value, sw = swById(t.subworkId), stNames = Q.stagesOf(t).map(s => s.name), isDef = stNames.join() === Q.DEF_STAGES.map(s => s.name).join();
      const pair = t.pairedSelf ? (d.templates.find(x => x.id === t.pairedSelf) || {}).code || '' : '';
      const data = {
        單元: t.unitNo ? [[t.unitNo, '']] : [],
        表單: [[t.code, t.name, t.kind === 'spot' ? '抽查紀錄表' : '自主檢查表', t.unitNo || '', t.source || '', pair, '', isDef ? '' : stNames.join('、')]],
        檢查項目: t.items.map(i => [t.code, '', i.no, Q.stageName(t, i.stage), i.name, i.std || '', TYPE_TEXT[i.type] || '選項', i.hold ? 'Y' : 'N', i.photo ? 'Y' : 'N', i.linked || '', '', i.type === 'text' ? (i.defText || '') : '']),
        可連結表單: linkableRows(t.subworkId)
      };
      if (buildXlsx(data, `${t.code}_${t.name}${t.unitNo ? '_' + t.unitNo : ''}.xlsx`, `表單匯出檔：${t.kind === 'self' ? '表' : ''}${t.code} ${t.name}${t.unitNo ? '（單元 ' + t.unitNo + '）' : ''}`,
        `由系統「匯出 Excel」產生（${sw.no || ''}、${sw.name || ''}），欄位、檢查欄與規則和「分項工程表單匯入範本」相同。修改後可用表單範本的「匯入檢查項目」或「匯入此分項全部表單」匯入。`))
        toast('已匯出（含填寫說明、檢查欄與可連結表單）');
    }
    const itemImp = ref(null);
    function openItemImp() { if (!guard(tplEditable.value, '只有「編輯中」的範本可以匯入檢查項目')) return; itemImp.value = { fileName: '', err: '', res: null, code: '', unit: '', mode: 'replace' }; }
    function onItemFile(e) {
      const f = e.target.files[0]; if (!f) return; const m = itemImp.value; Object.assign(m, { fileName: f.name, err: '', res: null }); const rd = new FileReader();
      rd.onload = () => {
        try {
          const res = { units: [], forms: [], loose: [], err: '' }; parseBook(XLSX.read(rd.result, { type: 'array' }), swById(edit.value.subworkId), res);
          if (res.err) { m.err = res.err; return; } if (!res.forms.length) { m.err = '「表單」工作表沒有資料'; return; }
          const fm = res.forms.find(x => x.code === edit.value.code) || res.forms[0];
          m.res = res; m.code = fm.code; m.unit = fm.units.includes(edit.value.unitNo || '') ? (edit.value.unitNo || '') : fm.units[0];
        } catch (ex) { m.err = '無法讀取 Excel：' + ex.message; }
      };
      rd.readAsArrayBuffer(f); e.target.value = '';
    }
    const itemImpForm = computed(() => { const m = itemImp.value; return m && m.res ? m.res.forms.find(x => x.code === m.code) : null; });
    const itemImpView = computed(() => { const fm = itemImpForm.value; return fm && fm.views[itemImp.value.unit] ? fm.views[itemImp.value.unit] : null; });
    // 單張匯入只看這張表單本身的錯誤（不檢查「系統已有同表號」這類整批匯入才需要的規則）
    const itemImpErrs = computed(() => { const fm = itemImpForm.value; if (!fm) return []; const e = fm.errs.filter(x => !/系統已有同表號/.test(x)); if (fm.kind && fm.kind !== edit.value.kind) e.push(`檔案中的表單類型為「${fm.kindText}」，與目前編輯的表單不同`); return e; });
    function doItemImp() {
      const m = itemImp.value, fm = itemImpForm.value, v = itemImpView.value; if (!fm || !v || itemImpErrs.value.length) return toast('有錯誤，無法匯入', true);
      const t = edit.value, base = m.mode === 'replace' ? [] : Q.stagesOf(t);
      // 階段：沿用同名階段的 key，其餘依檔案的階段設定新增
      const stages = m.mode === 'replace' ? fm.stageNames.map(n => { const o = Q.stagesOf(t).find(s => s.name === n); return o ? Q.clone(o) : { key: SR[n] || Q.uid('ST'), name: n }; }) : buildStages(fm.stageNames, base);
      const items = v.items.map(i => { const prev = t.items.find(x => x.name === i.name); return Object.assign(Q.I(0, stageKey(stages, i.stage), i.name, i.std, { type: i.type, hold: !!i.hold, photo: !!i.photo || i.type === 'photo', linked: i.type === 'linked' ? i.linked : '', defText: i.type === 'text' ? (i.defText || '') : '' }), m.mode === 'replace' && prev && prev.key ? { key: prev.key } : {}); });
      t.stages = stages; t.items = m.mode === 'replace' ? items : t.items.concat(items);
      toast(`已匯入 ${items.length} 項（${m.mode === 'replace' ? '取代原有項目' : '加在現有項目後面'}），請按「儲存」生效`); itemImp.value = null;
    }

    /* ---------- 其他 ---------- */
    const docForm = ref(null);
    // 參考文件：以區段標／單一標為鍵值，可依此篩選；範本項目只能引用同一區段標／單一標的文件
    const docProj = ref('');
    const docList = computed(() => d.docs.filter(x => !docProj.value || x.projKey === docProj.value).sort((a, b) => (a.projKey || '').localeCompare(b.projKey || '') || a.code.localeCompare(b.code)));
    // 參考文件：可上傳檔案（PDF、Word、Excel、圖檔等，上限 50 MB），現場作業可下載；v4 檔案一律不刪除：更換檔案時舊檔保留在 fileHistory，文件「停用」不刪除
    function newDoc() { if (!guard(canDoc.value, '廠商身分的參考文件為唯讀')) return; docForm.value = { id: '', code: '', name: '', note: '', projKey: docProj.value || (projOpts.value[0] || {}).v || '', file: null, isNew: true }; }
    function editDoc(x) { if (!guard(canDoc.value, '廠商身分的參考文件為唯讀')) return; docForm.value = Object.assign(Q.clone(x), { isNew: false }); }
    async function onDocFile(e) {
      const f = e.target.files[0]; e.target.value = ''; if (!f) return;
      if (f.size > 50 * 1048576) return toast('檔案過大（上限 50 MB）', true);
      if (docForm.value.file && docForm.value.file.data) (docForm.value.fileHistory = docForm.value.fileHistory || []).push(Object.assign({}, docForm.value.file, { replacedAt: Date.now() }));
      docForm.value.file = { name: f.name, size: f.size, type: f.type, data: await Q.fileToDataUrl(f), at: Date.now() };
      if (!docForm.value.name.trim()) docForm.value.name = f.name.replace(/\.[^.]+$/, '');
    }
    async function saveDoc() {
      const x = docForm.value; if (!guard(canDoc.value, '廠商身分的參考文件為唯讀')) return; if (!x.projKey) return toast('請選擇區段標／單一標', true); if (!x.code.trim()) return toast('請輸入文件編號', true); if (!x.name.trim()) return toast('請輸入文件名稱', true);
      if (x.isNew && await Q.get('docs', x.code.trim())) return toast('文件編號已存在', true);
      const rec = { id: x.isNew ? x.code.trim() : x.id, code: x.isNew ? x.code.trim() : x.code, name: x.name.trim(), note: x.note || '', projKey: x.projKey, file: x.file || null, fileHistory: x.fileHistory || [], disabled: x.disabled || null, source: x.source, tmNo: x.tmNo, tmAt: x.tmAt };
      await Q.put('docs', rec); docForm.value = null; await load(); toast(rec.file ? '已儲存，現場作業可下載此文件' : '已儲存（尚未上傳檔案）');
    }
    /* ---------- 參考文件：從 TM 系統帶入（雛型模擬）----------
       正式版：呼叫 TM 系統 API 依標號、關鍵字、文件日期查詢，帶入時由 TM 取回檔案；雛型用 Q.tmSearch（db.js 的 TM_DOCS）模擬，檔案為程式產生的小型 PDF。
       已帶入判斷：同區段標／單一標（projKey）＋同文件編號已存在於參考文件 */
    const tm = ref(null);
    const tmNoOpts = computed(() => { const m = new Map(); d.tenders.forEach(t => { if (t.parentCode) m.set(t.parentCode, '區段標'); m.set(t.code, Q.PROJ_TYPE_TEXT[t.type] || '標案'); }); return [...m].sort((a, b) => a[0].localeCompare(b[0])).map(([v, k]) => ({ v, l: `${v}（${k}）` })); });
    const tmKey = no => { const t = d.tenders.find(x => x.code === no); return t ? Q.projKey(t) : no; };   // 子標取上層區段標，區段標、單一標取本身
    function openTm() { if (!guard(canDoc.value, '廠商身分的參考文件為唯讀')) return; tm.value = { no: '', kw: '', from: '', to: '', busy: false, rows: [], done: false, sel: {} }; }
    async function tmQuery() {
      const f = tm.value; if (f.from && f.to && f.from > f.to) return toast('日期起不可晚於日期訖', true);
      f.busy = true; f.sel = {};
      try {
        const res = await Q.tmSearch({ no: f.no || tmNoOpts.value.map(o => o.v), kw: f.kw, from: f.from, to: f.to });   // 標號「全部」＝目前身分可見標案的標號
        const have = new Set((await Q.all('docs')).map(x => x.projKey + '|' + x.code));
        f.rows = res.map(x => Object.assign(x, { have: have.has(tmKey(x.no) + '|' + x.code) })); f.done = true;
        audit('查詢', 'TM系統參考文件查詢', { no: f.no || '*', kw: f.kw.trim(), from: f.from, to: f.to }, { total: f.rows.length });
      } catch (e) { toast('TM 系統查詢失敗：' + e.message, true); } finally { f.busy = false; }
    }
    const tmPickable = computed(() => tm.value ? tm.value.rows.filter(r => !r.have) : []);
    const tmSelected = computed(() => tmPickable.value.filter(r => tm.value.sel[r.code]));
    const tmAll = computed({ get: () => tmPickable.value.length > 0 && tmSelected.value.length === tmPickable.value.length, set: v => tmPickable.value.forEach(r => { tm.value.sel[r.code] = v; }) });
    async function doTmImport() {
      if (!guard(canDoc.value, '廠商身分的參考文件為唯讀')) return;
      const f = tm.value, list = tmSelected.value; if (!list.length) return toast('請勾選要帶入的文件', true);
      const exist = await Q.all('docs'); let n = 0;
      for (const r of list) {
        const key = tmKey(r.no); if (exist.some(x => x.projKey === key && x.code === r.code)) continue;
        const id = exist.some(x => x.id === r.code) ? r.code + '@' + key : r.code;
        await Q.put('docs', { id, code: r.code, name: r.name, note: r.note || '', projKey: key, file: Q.tmPdfFile(r.code, r.file), fileHistory: [], disabled: null, source: 'TM', tmNo: r.no, tmAt: Date.now() }); n++;
      }
      list.forEach(r => { r.have = true; }); f.sel = {}; await load(); toast(`已從 TM 系統帶入 ${n} 份參考文件`);
    }
    async function delRow(store, id) {
      if (store === 'docs' && !guard(canDoc.value, '廠商身分的參考文件為唯讀')) return;
      if (store === 'docs') { const x = await Q.get('docs', id); if (!x) return; if (x.disabled) { delete x.disabled; await Q.put('docs', x); await load(); return toast('已重新啟用文件'); }
        if (!confirm('停用後現場作業與範本引用清單不再列出此文件；文件與檔案保留在系統（不刪除），可再啟用。確定停用？')) return; x.disabled = { at: Date.now() }; await Q.put('docs', x); await load(); return toast('已停用文件（檔案保留）'); }
      if (!confirm('確定刪除？')) return; await Q.del(store, id); audit('刪除', store + ' 刪除', { id }, { id }); await load();
    }
    async function saveParams() {
      const p = d.params; ['holdAdvanceHours', 'replyHours', 'photoMaxKB', 'defectDueDays'].forEach(k => { p[k] = Number(p[k]) || 0; });
      await Q.put('meta', Object.assign({ id: 'params' }, p)); audit('修改', '參數設定儲存', p); toast('參數已儲存');
    }
    async function resetDemo() { if (!confirm('將清除所有資料並還原示範資料，確定？')) return; await Q.seed(true); await load(); audit('修改', '還原示範資料'); toast('已還原示範資料'); }
    /* ---------- 系統維護：人員作業權限維護、軌跡紀錄查詢、使用記錄查詢 ---------- */
    // 後台操作者（雛型）：目前切換的示範身分；正式版由登入帳號帶入
    const logWho = () => { const u = adminUser.value; return { acct: u.empNo, name: u.name, org: u.org || '', cat: isVendor.value ? '廠商' : '捷運局' }; };
    function audit(act, func, req, res) { if (!loaded.value) return; Q.logAction(logWho(), act, func, req, res); }
    const logged = (fn, act, func, reqOf) => async (...a) => { let q = {}; try { q = reqOf ? reqOf(...a) : {}; } catch (e) { /* ignore */ } const r = await fn(...a); audit(act, func, q); return r; };
    // 分頁（共 N 項、每頁筆數、頁碼、前往）
    function makePager(src) {
      const p = reactive({ page: 1, size: 10, jump: 1 });
      p.total = computed(() => src.value.length); p.pages = computed(() => Math.max(1, Math.ceil(src.value.length / p.size)));
      p.rows = computed(() => src.value.slice((p.page - 1) * p.size, p.page * p.size));
      p.nums = computed(() => { const n = p.pages, c = p.page, out = []; for (let i = 1; i <= n; i++) if (i === 1 || i === n || Math.abs(i - c) <= 2) out.push(i); else if (out[out.length - 1] !== '…') out.push('…'); return out; });
      p.go = n => { p.page = Math.min(p.pages, Math.max(1, Number(n) || 1)); p.jump = p.page; };
      watch(() => [src.value.length, p.size], () => { if (p.page > p.pages) p.go(p.pages); });
      return p;
    }
    // 人員作業權限維護
    const uq = reactive({ empNo: '', name: '' }), uqOn = reactive({ empNo: '', name: '' });
    const userList = computed(() => d.perms.filter(u => (!uqOn.empNo || u.empNo.includes(uqOn.empNo)) && (!uqOn.name || u.name.includes(uqOn.name))).sort((a, b) => a.empNo.localeCompare(b.empNo)));
    const userPg = makePager(userList);
    function userSearch() { Object.assign(uqOn, { empNo: uq.empNo.trim(), name: uq.name.trim() }); userPg.go(1); audit('查詢', '員工列表查詢', Q.clone(uqOn), { total: userList.value.length }); }
    // 使用權限設定：新增時輸入員工編號，呼叫人事 pub API 帶出姓名、職稱、服務單位；編輯時員工編號不可改
    const permForm = ref(null);
    function openPerm(u) { permForm.value = { isNew: false, empNo: u.empNo, u: Q.clone(u), pick: Q.PERM_ITEMS[0], busy: false, err: '' }; }
    function newUser() { permForm.value = { isNew: true, empNo: '', u: null, pick: Q.PERM_ITEMS[0], busy: false, err: '' }; }
    async function lookupEmp() {
      const f = permForm.value, no = f.empNo.trim(); if (!f.isNew || (f.u && f.u.empNo === no)) return; f.u = null; f.err = ''; if (!no) return;
      const have = d.perms.find(u => u.empNo === no); if (have) { f.isNew = false; f.u = Q.clone(have); return; }
      f.busy = true; const r = await Q.pubStaff(no); f.busy = false; if (permForm.value !== f || f.empNo.trim() !== no) return;
      audit('查詢', '人事資料查詢（pub API）', { empNo: no }, r ? { empNo: r.empNo, name: r.name, title: r.title, org: r.org } : { found: false });
      if (r) f.u = Object.assign(r, { perms: [] }); else f.err = `查無員工編號「${no}」的人事資料`;
    }
    async function savePerms(f, act, item) { await Q.setPermUser(f.u); audit(act, '使用權限設定', { empNo: f.u.empNo, item }, { perms: f.u.perms }); await load(); }
    async function addPerm() {
      const f = permForm.value; if (!f.u) return toast(f.empNo.trim() ? '請先確認員工編號（查無人事資料）' : '請輸入員工編號', true);
      if (f.u.perms.includes(f.pick)) return toast(`已有「${f.pick}」授權`, true); f.u.perms.push(f.pick); await savePerms(f, '新增', f.pick); f.isNew = false; toast(`已加入授權：${f.pick}`);
    }
    async function delPerm(item) {
      const f = permForm.value; if (item === '系統管理員' && d.perms.filter(u => u.perms.includes('系統管理員') && u.empNo !== f.u.empNo).length < 1) return toast('至少要保留一位系統管理員', true);
      if (!confirm(`移除「${item}」授權？${f.u.perms.length === 1 ? '移除後此人員已無授權項目，將自列表移除。' : ''}`)) return;
      f.u.perms = f.u.perms.filter(x => x !== item); await savePerms(f, '刪除', item); toast(`已移除授權：${item}`); if (!f.u.perms.length) permForm.value = null;
    }
    // 日期輸入（yyyy-mm-dd）與民國日期顯示
    const ymd = t => { const x = new Date(t), z = n => String(n).padStart(2, '0'); return `${x.getFullYear()}-${z(x.getMonth() + 1)}-${z(x.getDate())}`; };
    const dayRange = (a, b) => [a ? new Date(a + 'T00:00:00').getTime() : 0, b ? new Date(b + 'T00:00:00').getTime() + Q.D : Infinity];
    const fmtSec = t => { if (!t) return ''; const x = new Date(t), z = n => String(n).padStart(2, '0'); return `${ymd(t)} ${z(x.getHours())}:${z(x.getMinutes())}:${z(x.getSeconds())}`; };
    const fmtMin = t => (t ? fmtSec(t).slice(0, 16) : '');
    const ACTS = ['查詢', '新增', '修改', '刪除', '匯出', '登入', '登出'];
    // 軌跡紀錄查詢
    const aq = reactive({ from: ymd(Date.now()), to: ymd(Date.now()), acct: '', act: '' }), auditRows = ref([]), auditDetail = ref(null);
    const auditPg = makePager(auditRows);
    async function auditSearch() {
      if (!aq.from || !aq.to) return toast('請輸入操作期間', true); if (aq.from > aq.to) return toast('操作期間起日不可晚於迄日', true);
      const [a, b] = dayRange(aq.from, aq.to), k = aq.acct.trim(); const req = { startDate: aq.from, endDate: aq.to, userAcct: k, actiCode: aq.act || '*' };
      auditRows.value = (await Q.getAudit()).filter(x => x.at >= a && x.at < b && (!k || x.acct.includes(k) || x.name.includes(k)) && (!aq.act || x.act === aq.act)).sort((x, y) => y.at - x.at); auditPg.go(1);
      audit('查詢', '軌跡紀錄列表查詢', req, { total: auditRows.value.length, actiCodeList: [{ text: '全部', value: '*' }].concat(ACTS.map(x => ({ text: x, value: x }))) });
    }
    // 使用記錄查詢：依帳號彙總期間內的登入次數、最後登入／登出時間
    const uuq = reactive({ from: ymd(Date.now()), to: ymd(Date.now()), cat: '', acct: '', min: 0 }), usageRows = ref([]);
    const usagePg = makePager(usageRows);
    async function usageSearch() {
      if (!uuq.from || !uuq.to) return toast('請輸入日期區間', true); if (uuq.from > uuq.to) return toast('日期區間起日不可晚於迄日', true);
      const [a, b] = dayRange(uuq.from, uuq.to), k = uuq.acct.trim(), min = Number(uuq.min) || 0, m = new Map();
      (await Q.getLogins()).filter(x => x.inAt >= a && x.inAt < b && (!uuq.cat || x.cat === uuq.cat) && (!k || x.acct.includes(k) || x.name.includes(k))).forEach(x => {
        const r = m.get(x.acct) || { cat: x.cat, acct: x.acct, name: x.name, org: x.org, lastIn: 0, lastOut: 0, n: 0 }; r.n++;
        if (x.inAt > r.lastIn) r.lastIn = x.inAt; if (x.outAt && x.outAt > r.lastOut) r.lastOut = x.outAt; m.set(x.acct, r);
      });
      usageRows.value = [...m.values()].filter(r => r.n > min).sort((x, y) => y.lastIn - x.lastIn); usagePg.go(1);
      audit('查詢', '登入記錄列表查詢', { startDate: uuq.from, endDate: uuq.to, userType: uuq.cat || '*', userAcct: k, loginCountGt: min }, { total: usageRows.value.length });
    }
    const prettyJson = v => JSON.stringify(v == null ? {} : v, null, 2);

    /* ---------- 查詢統計：批次下載（表單版面 PDF） ---------- */
    const JS = { ok: '○', ng: '╳', na: '╱' };
    const isImg = u => typeof u === 'string' && /^data:image\//.test(u);
    // 依紙本格式排出表單版面（HTML），交給 FormPDF 轉成 A4 PDF
    //   自主檢查表：表號名稱／廠商名稱／施工自主檢查表 → 表頭 → 檢查項目（階段直書）→ 缺失複查結果 → 備註 → 簽認
    //   抽查記錄表：工程處／表單名稱 → 表頭 → 抽查項目 → 單元計價 → 缺失複查結果 → 備註 → 簽認
    const formHtml = (kind, r) => FormPDF.formHtml(kind, r, { d, tplOf });
    const recCode = r => (tplOf(r.templateId) || {}).code || r.templateCode || '';
    const recFile = (kind, r) => FormPDF.safeName(`${kind === 'self' ? '自主檢查' : '抽查'}_${r.tenderCode || ''}_${recCode(r)}${r.unit ? '_' + r.unit : ''}_${r.id}.pdf`);
    // 單筆 PDF：空白範本 PDF 填寫且已上傳 → 直接用簽名後的 PDF；其餘依表單版面產生
    async function recPdf(kind, r) {
      if (r.fillMode === 'pdf' && r.pdfFile && r.pdfFile.data) return new Blob([FormPDF.dataUrlToBytes(r.pdfFile.data)], { type: 'application/pdf' });
      return (await FormPDF.render(formHtml(kind, r))).blob;
    }
    // 查詢統計：自主檢查紀錄／抽查紀錄的查詢條件（標號 → 工項 → 單元，上層變更時清除下層）
    const swText = r => { const s = d.subworks.find(x => x.id === r.subworkId); return s ? `${s.no}、${s.name}` : (r.subworkName || '—'); };
    const projOf = r => Q.projKey(tenderById(r.tenderId));
    const projOpts = computed(() => Q.projOptions(d.tenders));
    const projText = k => (projOpts.value.find(x => x.v === k) || {}).l || k || '—';
    const tendersOfProj = k => d.tenders.filter(t => !k || Q.projKey(t) === k);
    const qf = reactive({ self: { proj: '', tender: '', sw: '', unit: '' }, spot: { proj: '', tender: '', sw: '', unit: '' } });
    const QF_LV = ['proj', 'tender', 'sw', 'unit'];
    const qfSrc = kind => kind === 'self' ? d.selfChecks : d.spotChecks;
    const qfPass = (f, r, upto) => { const n = upto === 'all' ? 9 : QF_LV.indexOf(upto);
      return (n <= 0 || !f.proj || projOf(r) === f.proj) && (n <= 1 || !f.tender || r.tenderId === f.tender) && (n <= 2 || !f.sw || r.subworkId === f.sw) && (n <= 3 || !f.unit || (f.unit === '__none__' ? !r.unit : r.unit === f.unit)); };
    function qfOptsOf(kind) {
      const f = qf[kind], L = qfSrc(kind), swOrder = id => (d.subworks.find(s => s.id === id) || {}).order ?? 99;
      const sws = [...new Map(L.filter(r => qfPass(f, r, 'sw') && r.subworkId).map(r => [r.subworkId, swText(r)]))].map(([v, l]) => ({ v, l })).sort((a, b) => swOrder(a.v) - swOrder(b.v));
      const L3 = L.filter(r => qfPass(f, r, 'unit')), units = [...new Set(L3.filter(r => r.unit).map(r => r.unit))].sort((a, b) => a.localeCompare(b, 'zh-Hant', { numeric: true })).map(v => ({ v, l: v }));
      if (units.length && L3.some(r => !r.unit)) units.push({ v: '__none__', l: '（無單元）' });
      if (f.sw && !sws.some(x => x.v === f.sw)) f.sw = ''; if (f.unit && !units.some(x => x.v === f.unit)) f.unit = '';
      return { sws, units };
    }
    const qfOpts = computed(() => ({ self: qfOptsOf('self'), spot: qfOptsOf('spot') }));
    const qfList = computed(() => ({ self: d.selfChecks.filter(r => qfPass(qf.self, r, 'all')), spot: d.spotChecks.filter(r => qfPass(qf.spot, r, 'all')) }));
    function qfSet(kind, lv, v) { const f = qf[kind]; f[lv] = v; QF_LV.slice(QF_LV.indexOf(lv) + 1).forEach(k => { f[k] = ''; }); }
    function qfClear(kind) { QF_LV.forEach(k => { qf[kind][k] = ''; }); }
    const ex = reactive({ proj: '', tender: '', sw: '', unit: '', kind: '', tpl: '', status: '', from: '', to: '', busy: '' });
    // v4（I-03）：日期區間（依表單日期，含起訖日）
    const exDate = r => r.date || r.createdAt || 0;
    const exInRange = r => { const t = exDate(r); if (ex.from && t < new Date(ex.from + 'T00:00:00').getTime()) return false; if (ex.to && t >= new Date(ex.to + 'T00:00:00').getTime() + Q.D) return false; return true; };
    const EX_LV = ['proj', 'tender', 'sw', 'unit', 'kind', 'tpl', 'status'];
    const exRows = computed(() => d.selfChecks.map(r => ({ kind: 'self', r })).concat(d.spotChecks.map(r => ({ kind: 'spot', r })))
      .map(x => Object.assign(x, { key: x.kind + ':' + recCode(x.r), date: x.r.date || x.r.createdAt || 0 })).sort((a, b) => b.date - a.date));
    const exPass = (x, upto) => { const n = upto === 'all' ? 99 : EX_LV.indexOf(upto), r = x.r;
      return (n <= 0 || !ex.proj || projOf(r) === ex.proj) && (n <= 1 || !ex.tender || r.tenderId === ex.tender) && (n <= 2 || !ex.sw || r.subworkId === ex.sw) && (n <= 3 || !ex.unit || (ex.unit === '__none__' ? !r.unit : r.unit === ex.unit))
        && (n <= 4 || !ex.kind || x.kind === ex.kind) && (n <= 5 || !ex.tpl || x.key === ex.tpl) && (n <= 6 || !ex.status || (ex.status === 'signed' ? r.status === 'signed' : r.status !== 'signed')); };
    const exOpts = computed(() => {
      const L = exRows.value, uq = (arr, f) => { const m = new Map(); arr.forEach(x => { const [k, l] = f(x); if (k && !m.has(k)) m.set(k, l); }); return [...m].map(([v, l]) => ({ v, l })); };
      const swOrder = id => (d.subworks.find(s => s.id === id) || {}).order ?? 99;
      const sws = uq(L.filter(x => exPass(x, 'sw')), x => { const s = d.subworks.find(y => y.id === x.r.subworkId); return [x.r.subworkId, s ? `${s.no}、${s.name}` : x.r.subworkName]; }).sort((a, b) => swOrder(a.v) - swOrder(b.v));
      const L3 = L.filter(x => exPass(x, 'unit')), units = uq(L3.filter(x => x.r.unit), x => [x.r.unit, x.r.unit]).sort((a, b) => a.v.localeCompare(b.v, 'zh-Hant', { numeric: true }));
      if (units.length && L3.some(x => !x.r.unit)) units.push({ v: '__none__', l: '（無單元）' });
      const tpls = uq(L.filter(x => exPass(x, 'tpl')), x => [x.key, x.kind === 'self' ? `表${recCode(x.r)} ${x.r.templateName}` : `${x.r.templateName}（${recCode(x.r)}）`]).sort((a, b) => a.v.localeCompare(b.v, 'zh-Hant', { numeric: true }));
      const o = { sws, units, tpls };
      if (ex.sw && !sws.some(x => x.v === ex.sw)) ex.sw = ''; if (ex.unit && !units.some(x => x.v === ex.unit)) ex.unit = ''; if (ex.tpl && !tpls.some(x => x.v === ex.tpl)) ex.tpl = '';
      return o;
    });
    const exList = computed(() => exRows.value.filter(x => exPass(x, 'all') && exInRange(x.r)));
    function exSet(lv, v) { ex[lv] = v; EX_LV.slice(EX_LV.indexOf(lv) + 1).filter(k => k !== 'status').forEach(k => { ex[k] = ''; }); }
    function exClear() { EX_LV.forEach(k => { ex[k] = ''; }); ex.from = ''; ex.to = ''; }
    async function downloadRec(kind, r) {
      try { toast('產生 PDF 中…'); FormPDF.save(await recPdf(kind, r), recFile(kind, r)); toast('已下載 ' + recFile(kind, r)); }
      catch (e) { console.error(e); toast('PDF 產生失敗：' + e.message, true); }
    }
    // 多筆勾選下載：勾選狀態以「類別＋紀錄編號」為鍵，換篩選條件後仍保留，但只下載目前查詢結果內有勾選的
    const exSel = reactive({});
    const exSelList = computed(() => exList.value.filter(x => exSel[x.kind + x.r.id]));
    const exAllOn = computed(() => exList.value.length > 0 && exList.value.every(x => exSel[x.kind + x.r.id]));
    function exToggleAll(on) { exList.value.forEach(x => { exSel[x.kind + x.r.id] = on; }); }
    async function downloadSelected() { return downloadBatch(exSelList.value.slice()); }
    async function downloadBatch(listArg) {
      const list = Array.isArray(listArg) ? listArg : exList.value; if (!list.length) return toast('沒有符合條件的表單', true); if (ex.busy) return;
      const zip = new JSZip(), stamp = new Date(), pad = n => String(n).padStart(2, '0');
      const idx = [['類別', '紀錄編號', '區段標／單一標', '標號', '分項工程', '單元', '表號', '表單名稱', '版本', '日期', '填寫方式', '狀態', '檔案']];
      try {
        for (let i = 0; i < list.length; i++) {
          const { kind, r } = list[i]; ex.busy = `${i + 1} / ${list.length}`;
          const folder = kind === 'self' ? '自主檢查表/' : '抽查紀錄表/', name = recFile(kind, r);
          zip.file(folder + name, await recPdf(kind, r));
          idx.push([kind === 'self' ? '自主檢查表' : '抽查紀錄表', r.id, projOf(r), r.tenderCode || '', r.subworkName || '', r.unit || '', recCode(r), r.templateName, 'v' + r.templateVer, Q.fmtD(r.date || r.createdAt), r.fillMode === 'pdf' ? '空白範本 PDF' : '線上表單', r.status === 'signed' ? '已簽認' : '填寫中', folder + name]);
        }
        ex.busy = '壓縮中…';
        const ws = XLSX.utils.aoa_to_sheet(idx); ws['!cols'] = [12, 22, 12, 8, 22, 8, 8, 30, 6, 11, 12, 8, 50].map(w => ({ wch: w }));
        const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, '下載清單'); zip.file('下載清單.xlsx', XLSX.write(wb, { type: 'array', bookType: 'xlsx' }));
        const blob = await zip.generateAsync({ type: 'blob' });
        FormPDF.save(blob, `${Array.isArray(listArg) ? '表單勾選下載' : '表單批次下載'}_${stamp.getFullYear()}${pad(stamp.getMonth() + 1)}${pad(stamp.getDate())}-${pad(stamp.getHours())}${pad(stamp.getMinutes())}.zip`);
        toast(`已下載 ${list.length} 筆表單（ZIP）`);
      } catch (e) { console.error(e); toast('批次下載失敗：' + e.message, true); }
      finally { ex.busy = ''; }
    }
    const navItems = [['g', '基本資料'], ['projects', '標案與分項工程'], ['templates', '表單範本'], ['docs', '參考文件'], ['g', '查驗作業'], ['holds', '停留點會驗', 'badge'], ['defects', '缺失追蹤', 'dbadge'], ['g', '查詢統計'], ['selfchecks', '自主檢查紀錄'], ['spots', '抽查紀錄'], ['export', '批次下載'], ['g', '系統維護'], ['users', '人員作業權限維護'], ['audit', '軌跡紀錄查詢'], ['usage', '使用記錄查詢'], ['params', '參數設定']];
    // 側邊選單：分組可收合（狀態記在 localStorage）；依身分過濾（廠商只有基本資料三頁，系統維護只有系統管理員），廠商的標案與分項工程、參考文件為唯讀
    const navTree = computed(() => { const t = []; navItems.filter(n => n[0] === 'g' || allowedPage(n[0])).map(n => n[0] === 'g' ? n : (isVendor.value && ['projects', 'docs'].includes(n[0]) ? [n[0], n[1] + '（唯讀）'] : n)).forEach(n => { if (n[0] === 'g') t.push({ group: n[1], items: [] }); else if (t.length) t[t.length - 1].items.push(n); else t.push({ link: n }); }); return t.filter(g => !g.group || g.items.length); });
    const collapsed = reactive((() => { try { return JSON.parse(localStorage.getItem('qms7-nav-collapsed') || '{}'); } catch (e) { return {}; } })());
    function toggleGroup(name) { collapsed[name] = !collapsed[name]; try { localStorage.setItem('qms7-nav-collapsed', JSON.stringify(collapsed)); } catch (e) { /* ignore */ } }
    watch(page, p => { const g = navTree.value.find(x => x.group && x.items.some(i => i[0] === p)); if (g && collapsed[g.group]) toggleGroup(g.group); }, { immediate: true });
    const titles = Object.fromEntries(navItems.filter(n => n[0] !== 'g').map(n => [n[0], n[1]]));
    // v6：導覽列——字級（小／預設／大）、全文檢索（雛形：比對選單名稱後跳頁）、麵包屑所屬群組
    const fontSize = ref((() => { try { return localStorage.getItem('qms7-fs') || 'def'; } catch (e) { return 'def'; } })());
    watch(fontSize, v => { document.documentElement.classList.toggle('fs-sm', v === 'sm'); document.documentElement.classList.toggle('fs-lg', v === 'lg'); try { localStorage.setItem('qms7-fs', v); } catch (e) { /* ignore */ } }, { immediate: true });
    const ftq = ref('');
    function ftSearch() { const q = ftq.value.trim(); if (!q) return; const hit = navTree.value.flatMap(g => g.link ? [g.link] : g.items).find(i => i[1].includes(q)); if (hit) { go(hit[0]); ftq.value = ''; } else toast('雛形示範：全文檢索僅比對功能選單名稱，找不到「' + q + '」', true); }
    const crumbGroup = computed(() => { const g = navTree.value.find(x => x.group && x.items.some(i => i[0] === page.value)); return g ? g.group : ''; });
    const homePage = computed(() => { const f = navTree.value.flatMap(g => g.link ? [g.link] : g.items)[0]; return f ? f[0] : 'projects'; });
    const todayStr = () => { const t = new Date(); return `${Q.fmtD(t)}（${'日一二三四五六'[t.getDay()]}）`; };

    onMounted(async () => {
      await Q.ready; await load(); const l = tplList('self').sort((a, b) => b.items.length - a.items.length)[0]; if (l) pickTpl(l);
      Q.onChange(async () => { await load(); });
      setInterval(async () => { await Q.tickOverdue(); await load(); }, 30000);
      Q.logLogin(logWho(), 'qms7-admin-sess'); window.addEventListener('pagehide', () => Q.logLogout(logWho(), 'qms7-admin-sess', true));
      if (page.value === 'users') userSearch(); else if (page.value === 'audit') auditSearch(); else if (page.value === 'usage') usageSearch(); else audit('查詢', '初始化' + (titles[page.value] || page.value));
    });

    return {
      Q, d, now, loaded, page, menuOpen, toastMsg, toastNg, toast, go, tenderById, swById, tenderFilter, supervisors, reqCls, rel, openReqs, overdueReqs, openDefects, overdueDefects, weekHolds, todayAgenda, tplOf, usedCount,
      progTender, progFilter, progRows, progCount, holdTab, holdTabs, holdCount, holdList, holdByDate, selReqId, selReq, calView, sched, lockedAfter, hoursBefore, doSchedule: logged(doSchedule, '修改', '停留點會驗排定', () => ({ reqId: selReqId.value, at: sched.dt, inspector: sched.inspector })), doReject: logged(doReject, '修改', '停留點會驗退回', () => ({ reqId: selReqId.value })), doStart: logged(doStart, '新增', '停留點會驗建立抽查紀錄', () => ({ reqId: selReqId.value })), doCancel: logged(doCancel, '修改', '停留點會驗取消', () => ({ reqId: selReqId.value })),
      addCalc, calcOf, pairOpts, pairCode, srcOf, pairItems, setSrc, srcDup, showSC, showSP, itemsOf, reqText, judgeText, spotCount, defCls, defText, defTab, defList, defAct, defShow,
      selTenderId, selTender, treeGroups, lineSel, lineOpts, visTenders, comboGroups, tcOpen, tcQ, moreOpen, tLineN, onLineSel, toggleCombo, comboPick, comboEnter, rm, doRmTender, tenderRefs, delTender: logged(delTender, '刪除', '標案移除', x => ({ id: x.id, code: x.code })), tDragId, tDragOver, tDragStart, tDragEnd, tDrop, grpOpen, grpIsOpen, treeOpen, swPick, treeAll, dept, deptName, allTenders, pick, pickData, pickSel, pickAll, doPick, pickTender, pickSw, swSearch, swStatus, swPage, swPages, swPaged, swAll, swTplText, swHold, swForm, saveSw: logged(saveSw, '修改', '分項工程儲存', () => swForm.value && { id: swForm.value.id, name: swForm.value.name }), moveSw, delSw: logged(delSw, '刪除', '分項工程刪除', x => ({ id: x.id, name: x.name })), newTender, swImp, openSwImp, downloadSwSample, onSwFile, swImpOk, swImpBad, doSwImp: logged(doSwImp, '新增', '分項工程匯入', () => ({ tenderId: selTenderId.value })),
      tplSw, tplUnit, tplUnits, onBulkPdf, doPdfImport, pdfStageOpts, onEditOriginal, delOriginal, unitForm, unitTplN, openUnitForm, addUnit, delUnit, swGroups, selTplId, tplTab, edit, previewOn, tplList, tplHistory, pickTpl, editUsed, editStages, isPdf, newTplForm, onNewPdf, onEditPdf, createTpl: logged(createTpl, '新增', '表單範本新增'), pdfUrl, downloadFile, wfCls, readPdf, TYPES, holdN, addItem, delItem, moveItem, onType, saveEdit: logged(saveEdit, '修改', '表單範本儲存', () => edit.value && { id: edit.value.id, code: edit.value.code, name: edit.value.name }), delTpl: logged(delTpl, '刪除', '表單範本刪除', () => edit.value && { id: edit.value.id, code: edit.value.code }), syncFromSelf, bulk, openBulk, onBulkFile, bulkOk, bulkView, doBulk: logged(doBulk, '新增', '表單範本整批匯入', () => ({ file: bulk.value && bulk.value.fileName })), downloadBulkSample, exportSubwork, stageForm, stageItemN, openStageForm, stageAdd, stageMove, stageDel, stagePreset, applyStages, STAGE_PRESETS, newTpl, exportXlsx: logged(exportXlsx, '匯出', '表單範本匯出'), dragId, dragOver, onDragStart, onDragEnd, onDrop, itemImp, openItemImp, onItemFile, itemImpForm, itemImpView, itemImpErrs, doItemImp,
      linkOpts, adminUser, swText, projOf, projOpts, projText, tendersOfProj, qf, qfOpts, qfList, qfSet, qfClear, ex, exOpts, exList, exRows, exSet, exClear, downloadRec, exSel, exSelList, exAllOn, exToggleAll, downloadBatch: logged(downloadBatch, '匯出', '批次下載', (...a) => ({ count: Array.isArray(a[0]) ? a[0].length : exList.value.length })), downloadSelected: logged(downloadSelected, '匯出', '批次下載（勾選）', () => ({ count: exSelList.value.length })), recCode,
      uq, userList, userPg, userSearch, newUser, permForm, openPerm, lookupEmp, addPerm, delPerm, aq, auditRows, auditPg, auditSearch, auditDetail, uuq, usageRows, usagePg, usageSearch, ACTS, fmtSec, fmtMin, prettyJson,
      me, isAdm, isVendor, isBureau, canTender, canSubwork, canTplEdit, canTplReview, canAddTender, canDoc, idNote, setAdminId, tm, tmNoOpts, openTm, tmQuery, tmPickable, tmSelected, tmAll, doTmImport: logged(doTmImport, '新增', 'TM系統參考文件帶入', () => ({ no: tm.value.no || '*', count: tmSelected.value.length, codes: tmSelected.value.map(r => r.code) })),
      liveTpls, rvOf, rvText, rvCls, tplLog, tplEditable, canEditTpl, canReviewTpl, canNewTpl, tplNote, reviewForm, openReview, openSubmitAll, draftsOfSw, doReview: logged(doReview, '修改', '表單範本審查', () => reviewForm.value && { act: reviewForm.value.act, id: edit.value && edit.value.id, code: edit.value && edit.value.code, batch: reviewForm.value.batch }),
      docForm, docProj, docList, saveDoc: logged(saveDoc, '修改', '參考文件儲存', () => docForm.value && { code: docForm.value.code, name: docForm.value.name }), newDoc, editDoc, onDocFile, delRow, saveParams, resetDemo, navItems, navTree, collapsed, toggleGroup, titles, fontSize, ftq, ftSearch, crumbGroup, homePage, todayStr
    };
  }
}).mount('#app');
