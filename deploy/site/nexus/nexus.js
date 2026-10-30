/* 下载页：月洞门里跑一枚演示星环（数据为示例，不连任何接口）；读取 version.json 填版本与大小 */
(function(){
  'use strict';
  var DOM = [
    {k: 'ENG', zh: '工程', col: '#ff9a1f'}, {k: 'BIZ', zh: '业务', col: '#4f8bff'},
    {k: 'PROP', zh: '物业', col: '#2fd27a'}, {k: 'MISC', zh: '杂项', col: '#c27bff'}
  ];
  var DEMO = [
    [0, 2, '联系 张工 确认验收时间'], [0, 9, '准备：竣工图纸、检测报告'], [0, 15, '3号楼消防验收'],
    [1, 5, '跟李总确认折扣'], [1, 21, '给华东客户发报价'], [2, 1, '阳光小区漏水回访'],
    [2, 12, '物业例会：电梯年检台账'], [2, 33, '保洁考核表'], [3, 40, '报销差旅费'], [0, 52, '工地安全检查']
  ];

  function demoData(){
    var buckets = [], i;
    for (i = 0; i < 72; i++) buckets.push([]);
    var tasks = DEMO.map(function(d, i){
      buckets[d[1]].push(d[0]);
      return {id: 'demo' + i, domain: d[0], late: false, urg: Math.max(0, 1 - d[1] / 36), nextSeg: d[1], segs: [d[1], Math.min(71, d[1] + 4)]};
    });
    var now = new Date();
    var upcoming = DEMO.slice().sort(function(a, b){ return a[1] - b[1]; }).map(function(d){
      var t = new Date(+now + d[1] * 12e5);
      return ('0' + t.getHours()).slice(-2) + ':' + ('0' + t.getMinutes()).slice(-2) + ' ' + DOM[d[0]].k + ' ' + d[2];
    });
    return {tasks: tasks, buckets: buckets, links: [[0, 2, 'demo0', 'demo5'], [1, 2, 'demo3', 'demo6']], filter: null, selId: null,
      upcoming: upcoming, counts: [4, 2, 3, 1], done: [6, 4, 7, 2], today: 6};
  }

  var gate = document.querySelector('.gate');
  var ok = window.Ring3D && window.Ring3D.init(document.getElementById('ring'), {
    domains: DOM, fit: .8,
    onTask: function(){},
    onDomain: function(i){ var d = demoData(); d.filter = i; window.Ring3D.update(d); }
  });
  if (ok) window.Ring3D.update(demoData());
  else gate.classList.add('nogl');

  fetch('version.json', {cache: 'no-store'}).then(function(r){ return r.ok ? r.json() : null; }).then(function(v){
    if (!v) return;
    var mb = v.size ? (v.size / 1048576).toFixed(1) + ' MB' : '';
    document.getElementById('dlMeta').textContent = ['APK', 'v' + v.version, mb, v.date].filter(Boolean).join(' · ');
    document.getElementById('ver').textContent = 'v' + v.version;
  }).catch(function(){});
})();
