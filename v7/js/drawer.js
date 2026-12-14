/* 抽屜共用行為：點標題列右側 ✕ 關閉、按 Esc 關閉最上層抽屜 */
(function () {
  function closeTop() { var l = document.querySelectorAll('.modal-bg'); if (l.length) l[l.length - 1].click(); }
  document.addEventListener('click', function (e) {
    var t = e.target; if (!t.matches || !t.matches('.modal h3')) return;
    if (e.offsetX > t.clientWidth - 52) t.closest('.modal-bg').click();
  });
  document.addEventListener('keydown', function (e) { if (e.key !== 'Escape') return; if (closeHints()) return; closeTop(); });
  /* 說明圖示（details.hint）：一次只開一個，點外面、捲動或 Esc 收合；浮層依圖示位置定位並限制在畫面內 */
  function closeHints(keep) {
    var n = 0; document.querySelectorAll('details.hint[open]').forEach(function (d) { if (d !== keep) { d.open = false; n++; } }); return n;
  }
  document.addEventListener('click', function (e) { closeHints(e.target.closest && e.target.closest('details.hint')); }, true);
  document.addEventListener('toggle', function (e) {
    var d = e.target; if (!d.matches || !d.matches('details.hint') || !d.open) return;
    var r = d.querySelector('summary').getBoundingClientRect(), p = d.querySelector('.hint-pop');
    p.style.left = Math.max(8, Math.min(r.left - 12, window.innerWidth - p.offsetWidth - 8)) + 'px';
    p.style.top = (r.bottom + p.offsetHeight + 8 > window.innerHeight ? Math.max(8, r.top - p.offsetHeight - 8) : r.bottom + 8) + 'px';
  }, true);
  window.addEventListener('scroll', function (e) { if (!(e.target.closest && e.target.closest('.hint-pop'))) closeHints(); }, true);
  window.addEventListener('resize', function () { closeHints(); });
})();
