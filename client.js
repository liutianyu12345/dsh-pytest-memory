// One renderer for a standalone local snapshot and the Harness /pyfail command slot.
;(() => {
  const css = `
  :host{display:block;min-width:0;width:100%;color:#182c38;font:14px/1.55 "Segoe UI","Microsoft YaHei",system-ui,sans-serif;--ink:#162d38;--muted:#60717c;--line:#dce4e6;--accent:#087865;--soft:#e5f5ef;--warn:#b45029;--bad:#c14a39;--blue:#466dab;--paper:#fff;--canvas:#f3f5f6}
  *{box-sizing:border-box}button,input{font:inherit;color:inherit}button{cursor:pointer;background:transparent;border:0}button:focus-visible,input:focus-visible,summary:focus-visible{outline:3px solid #61b6a5;outline-offset:2px}
  .page{color:var(--ink);background:var(--canvas);container-type:inline-size;container-name:pyfail;border-radius:16px;padding:16px;overflow:hidden}
  .top,.flex,.name,nav,.barlegend,.row,.title{display:flex;align-items:center;gap:10px}.top,.spread,.title{justify-content:space-between}
  .top{margin:3px 2px 22px;flex-wrap:wrap}.brand{width:39px;height:39px;display:grid;place-items:center;background:#114d46;color:#fff;border-radius:12px}
  .name strong{font-weight:700;font-size:20px;letter-spacing:.4px}.project{max-width:40cqw;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .dim,.meta{color:var(--muted);font-size:12px}.sep{opacity:.3;font-size:18px}.tag{display:inline-block;color:var(--accent);background:var(--soft);border-radius:6px;padding:3px 8px;font-size:12px;font-weight:600;white-space:nowrap}
  .tag.bad{background:#fff0e9;color:#ac4326}.tag.wait{color:#53667e;background:#edf1f6}.note{border-radius:9px;background:#fff3e4;color:#944016;padding:10px 14px;margin:0 0 12px}
  .card{background:var(--paper);border:1px solid var(--line);border-radius:13px;min-width:0}.metrics{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px}
  .delivery{padding:18px 20px;margin-bottom:14px;overflow-wrap:anywhere}
  .delivery .title,.delivery .flex{flex-wrap:wrap}.decision{font-size:18px;font-weight:650}
  .delivery .detail{line-height:1.85;margin-top:4px}.delivery summary{display:flex;align-items:baseline;gap:12px;padding:10px 0}
  .delivery summary .tag{margin-left:auto}.delivery summary::before{content:'›';font-size:18px;color:var(--muted)}
  .delivery details[open] summary::before{transform:rotate(90deg)}
  .delivery .facts{margin:10px 0 6px;color:var(--muted);font-variant-numeric:tabular-nums}
  .delivery .reasons{margin:10px 0;display:grid;gap:5px}.reasons span{margin-right:7px}
  .delivery .facts span{white-space:nowrap}.delivery .facts span+span::before{content:'·';padding-right:10px}
  .metric{padding:18px;position:relative}.metric .label{font-weight:500;font-size:13px;color:var(--muted)}.num{font-size:30px;font-weight:670;letter-spacing:-.8px;line-height:1.4;font-variant-numeric:tabular-nums;padding:4px 0 6px}
  .metric .ring{position:absolute;right:16px;top:20px;width:40px;transform:rotate(-90deg)}.metric .meta{white-space:normal}
  .overview{margin-top:12px;display:grid;grid-template-columns:minmax(0,1.4fr) minmax(0,1fr);gap:12px}
  .section{padding:18px 20px}.title strong{font-size:15px}.barlegend{font-size:12px;color:var(--muted);gap:12px}.key:before{content:"";display:inline-block;width:8px;height:8px;border-radius:3px;margin-right:5px;background:var(--c)}
  .chart{display:flex;gap:4px;align-items:stretch;margin:22px 0 8px;height:116px;background:repeating-linear-gradient(0deg,var(--line) 0 1px,transparent 1px 33.33%)}
  .bar{position:relative;display:flex;flex:1;flex-direction:column;align-items:center;justify-content:flex-end;padding:0 2px;min-width:0;outline-offset:2px}
  .bar .stack{display:flex;flex-direction:column;width:72%;max-width:32px;border-radius:4px 4px 0 0;overflow:hidden;opacity:.72}.bar:hover .stack,.bar[aria-pressed=true] .stack{opacity:1}
  .bar[aria-pressed=true]{background:rgba(12,134,115,.06)}.bar .count{font-weight:600;font-size:11px;color:var(--muted);line-height:18px}
  .legendtext{color:var(--muted);font-size:12px;min-height:19px;margin-top:12px;font-variant-numeric:tabular-nums}.todo{padding:11px 0;border-bottom:1px solid var(--line);display:flex;align-items:baseline;gap:10px;font-size:13px}.todo:last-child{border-bottom:0;padding-bottom:0}
  .todo b{font:600 12px ui-monospace,monospace;color:var(--accent);flex:none}.todo span,.mono,.row,.detail{overflow-wrap:anywhere;word-break:break-word}.todo span small{display:block;font-size:12px;color:var(--muted)}
  .report{margin-top:12px;padding:0 20px 12px}nav{gap:20px;border-bottom:1px solid var(--line);flex-wrap:wrap;row-gap:0}
  nav button{display:inline-flex;align-items:center;gap:6px;padding:15px 0 13px;border-bottom:2px solid transparent;color:var(--muted);font-size:13px;white-space:nowrap}
  nav button[aria-selected=true]{border-color:var(--accent);color:var(--accent);font-weight:650}nav i{font-size:11px;font-style:normal;font-weight:500;background:var(--canvas);border-radius:6px;padding:1px 6px}
  .filter{display:flex;align-items:center;justify-content:space-between;margin:14px 0;gap:8px;flex-wrap:wrap}.filter input{border-radius:8px;border:1px solid var(--line);padding:7px 11px;font-size:13px;max-width:100%;width:260px;background:var(--paper)}
  .filter button{font-size:12px;padding:6px 9px;border:1px solid var(--line);border-radius:8px}.filter button[aria-pressed=true]{border-color:#94c8b9;color:var(--accent);background:var(--soft)}
  summary{cursor:pointer;list-style:none}summary::-webkit-details-marker{display:none}.row{display:grid;grid-template-columns:minmax(0,1fr) minmax(100px,18%) minmax(78px,12%) 84px 14px;gap:12px;padding:12px 8px;min-width:0;font-size:13px}
  .head{font-weight:500;background:var(--canvas);color:var(--muted);font-size:12px;padding:9px 8px;border-radius:7px}.mono{font-family:ui-monospace,Consolas,"Microsoft YaHei",monospace;font-size:12.5px}
  .muted{color:var(--muted)}details{border-bottom:1px solid var(--line)}details:last-child{border:0}details[open] summary{color:var(--accent)}details[open] .chev{transform:rotate(90deg)}summary:hover{background:var(--canvas)}.detail{padding:8px 14px 14px;color:var(--muted);font-size:13px;background:var(--canvas);border-radius:8px;margin:0 0 10px;white-space:pre-line}
  .empty{display:grid;place-items:center;padding:32px 12px;color:var(--muted);min-height:94px;font-size:13px;text-align:center}.foot{display:flex;justify-content:space-between;color:var(--muted);margin:14px 4px 0;font-size:12px;flex-wrap:wrap;gap:6px}
  @container pyfail (max-width:850px){.metrics{grid-template-columns:repeat(2,minmax(0,1fr))}.overview{grid-template-columns:1fr}.row{grid-template-columns:minmax(0,1fr) 100px 66px 75px 12px;gap:6px}.metric{padding:13px}}
  @container pyfail (max-width:550px){.top{margin-bottom:12px}.brand{width:30px;height:30px}.section{padding:14px}.metric .ring{width:24px;right:8px;top:12px}.metric .label{font-size:12px}.num{font-size:24px}.report{padding:0 10px 10px}.row{grid-template-columns:minmax(0,1fr) auto 12px;gap:4px}.row>*:nth-child(2),.row>*:nth-child(3){display:none}nav{gap:13px;row-gap:0}.chart{height:98px}.bar{padding:0}.bar .stack{width:85%}.barlegend{gap:5px}.tag{padding:2px 5px}.metric{padding:12px 10px}.metrics{gap:8px}}
  @container pyfail (max-width:330px){.metric .ring{display:none}.barlegend{display:none}.project{max-width:26cqw}}
  @media(prefers-color-scheme:dark){:host{--ink:#edf4f6;--paper:#1f2b31;--canvas:#152027;--line:#35454e;--muted:#adbec7;--accent:#6ed9bf;--soft:#153e37;--bad:#ef8873;--blue:#9db5ef}.tag.bad,.note{background:#492c21;color:#ffb28d}.tag.wait{background:#314455;color:#c2d9ec}}
  `
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[c])
  const date = s => new Date(s).toLocaleString('zh-CN', {month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false})
  const pct = (a,b) => b ? Math.round(a*100/b) + '%' : '—'
  const tag = (s,style='') => '<span class="tag '+style+'">'+esc(s)+'</span>'
  const empty = s => '<div class="empty">'+esc(s)+'</div>'

  function delivery(report) {
    if (!report) return ''
    const { requirements, flows, performance, scan, suite, regression, blocks, pending } = report
    const labels = { passed: '通过', failed: '未通过', review: '待确认' }
    const color = status => status === 'passed' ? '' : status === 'failed' ? 'bad' : 'wait'
    const stats = (name, items) => name + ' ' + items.filter(item => item.status === 'passed').length + '/' + items.length
    const facts = [stats('需求', requirements), stats('业务流程', flows), stats('性能', performance)]
    if (suite) facts.push('pytest ' + suite.passed + ' 通过 · ' + suite.failed + ' 失败 · ' + suite.skipped + ' 跳过')
    if (regression) facts.push('历史待核验 ' + regression.unresolved)
    const list = []
    function row(title, status, details) {
      list.push('<details' + (status !== 'passed' ? ' open' : '') + '><summary>' + esc(title) +
        tag(labels[status], color(status)) + '</summary><div class="detail">' + esc(details.join('\n')) + '</div></details>')
    }
    const evidence = (step, i) => (i + 1) + '. ' + step.name + ' · ' + labels[step.status] + ' · ' + step.message
    for (const item of requirements) row(item.id + '  ' + item.title, item.status, item.evidence.map(evidence))
    for (const flow of flows) row('流程 · ' + flow.name, flow.status, flow.steps.map(evidence))
    if (scan) {
      const count = scan.counts.quality + scan.counts.security + scan.counts.scope
      const detail = scan.issues.map(issue => issue.file + ' · ' + issue.message)
      for (const f of scan.findings) detail.push(f.file + ':' + f.line + ' [' + f.rule + '] ' + f.message)
      if (count > scan.findings.length) detail.push('另有 ' + (count - scan.findings.length) + ' 条，请分批处理后复查。')
      row('静态检查 · 代码疑点 ' + scan.counts.quality + ' · 安全提示 ' + scan.counts.security,
        scan.failed ? 'failed' : detail.length ? 'review' : 'passed', ['已扫描 ' + scan.scanned + ' 个 Python 文件', ...detail])
    }
    for (const perf of performance) {
      const time = perf.p95Ms == null ? '无有效样本' : 'P95 ' + perf.p95Ms.toFixed(4) + ' ms'
      row('性能 · ' + perf.name + ' · ' + time, perf.status, ['预算 ' + perf.maxMs + ' ms · ' + perf.message])
    }
    if (suite?.failures.length) row('pytest 失败用例', 'failed', suite.failures)
    if (regression?.unresolved) row('历史待核验', 'review', regression.nodes)
    const reasons = [...blocks.map(note => '<div>' + tag('阻塞', 'bad') + esc(note) + '</div>'),
      ...pending.map(note => '<div>' + tag('待确认', 'wait') + esc(note) + '</div>')]
    return '<section class="card delivery"><div class="title"><div class="flex"><strong class="decision">交付验收</strong>' +
      tag(report.verdict, color(report.status)) + (report.stale ? tag('历史快照', 'wait') : '') +
      '</div><span class="meta">' + date(report.at) + '</span></div><div class="flex facts">' +
      facts.map(item => '<span>' + esc(item) + '</span>').join('') + '</div><div class="reasons">' +
      reasons.join('') + '</div>' + list.join('') + '</section>'
  }

  function mount(el, data) {
    const root = el.shadowRoot || el.attachShadow({mode:'open'})
    const { project, counts, rows, runs, coverage: cov, mutation: mut, alerts } = data
    const files = cov?.files || [], variants = mut?.variants || []
    const killed = variants.filter(v=>v.status==='killed').length
    const valid = variants.filter(v=>v.status!=='invalid').length
    const latest = runs.at(-1), cases = latest && latest.passed + latest.failed
    const stale = files.some(f=>f.stale) || mut?.stale
    function metric(label, a, b, caption, color) {
      const angle = b ? a/b*100 : 0
      return `<div class="card metric"><div class="label">${label}</div><div class="num">${pct(a,b)}</div><div class="meta">${esc(caption)}</div>
        <svg class="ring" viewBox="0 0 42 42" aria-hidden="true"><circle cx="21" cy="21" r="17" fill="none" stroke="var(--line)" stroke-width="4"/><circle cx="21" cy="21" r="17" fill="none" stroke="${color}" stroke-width="4" pathLength="100" stroke-dasharray="${angle} 100" stroke-linecap="round"/></svg></div>`
    }
    const tips = []
    if (mut?.blocked) tips.push([mut.file, mut.blocked])
    for (const v of variants.filter(x=>x.status==='survived')) tips.push([mut.file+' · L'+v.line, v.hint])
    for (const f of files) {
      if (f.branchGaps.length) tips.push([f.file, '覆盖第 '+f.branchGaps.slice(0,5).join('、')+' 行条件的另一侧。'])
      if (f.uncalled.length) tips.push([f.file, '补测尚未调用的 '+f.uncalled[0].name+'。'])
    }
    for (const r of rows.filter(r=>r.status==='failed')) tips.push([r.error,r.action])
    const enabled = rows.length ? 0 : files.length ? 1 : variants.length ? 2 : alerts.length ? 3 : 0
    const tabs = [['失败记忆',rows, ['测试用例','异常类型','失败次数','最近状态'],'仅看待处理'],
      ['覆盖明细',files,['实现文件','行覆盖','分支','函数调用'],'仅看缺口'],
      ['变异记录',variants,['变异位置','运算符','行号','结果'],'仅看未识别'],
      ['历史预警',alerts,['改动文件','历史异常','次数','关联依据'],'仅看未解决']]
    const max = Math.max(1,...runs.map(r=>r.passed+r.failed+r.skipped))
    root.innerHTML = `<style>${css}</style><div class="page">
    <header class="top"><div class="name"><span class="brand"><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="3"/><path d="M8 3v18m3-9 3 3 5-6"/></svg></span><strong>回归簿</strong><span class="sep">/</span><span class="project" title="${esc(project)}">${esc(project)}</span></div><div class="flex">${tag('本地快照')}<span class="meta">${date(data.time)}</span></div></header>
    ${stale?'<div class="note">部分源码已变化，以下保留上次实测数据。请重新测量。</div>':''}
    ${latest?.code>1?'<div class="note">最近一次运行未完成或没有收集到测试，请检查测试环境。</div>':''}
    ${delivery(data.acceptance)}
    <div class="metrics">
    ${metric(latest?.limited?'部分观测':'最近通过率',latest?.passed,latest?.limited?0:cases,latest?latest.passed+' 通过 · '+latest.failed+' 失败'+(latest.limited?' · 非全量': ' · '+latest.skipped+' 跳过'):'尚无运行记录','var(--accent)')}
    ${metric('行覆盖率',cov?.hit,cov?.lines,cov?cov.hit+' / '+cov.lines+' 行已执行':'运行 /pyfail cover','var(--blue)')}
    ${metric('分支覆盖率',cov?.edges,cov?.branches,cov?cov.edges+' / '+cov.branches+' 条路径':'未测量','var(--blue)')}
    ${metric('变异检测率',killed,valid,mut?killed+' / '+valid+' 个有效变异':'运行 /pyfail mutate','var(--warn)')}
    </div>
    <div class="overview">
    <section class="section card"><div class="title"><strong>测试与修复趋势</strong><div class="barlegend"><span class="key" style="--c:#19977e">通过</span><span class="key" style="--c:#df7754">失败</span><span class="key" style="--c:#aebcc6">跳过</span></div></div>
    ${runs.length?`<div class="chart">${runs.map((r,i)=>{
      const sum=r.passed+r.failed+r.skipped
      return `<button type="button" class="bar" data-index="${i}" aria-label="第 ${i+1} 次记录，${r.passed} 通过，${r.failed} 失败"><span class="count">${sum}</span><span class="stack" style="height:${sum/max*84}%"><span style="flex:${r.skipped};background:#aebcc6"></span><span style="flex:${r.failed};background:#df7754"></span><span style="flex:${r.passed};background:#19977e"></span></span></button>`
    }).join('')}</div><div id="legend" class="legendtext" aria-live="polite"></div>`:empty('运行 /pyfail run 后查看每次测试结果')}
    </section>
    <section class="card section"><div class="title"><strong>建议补测</strong><span class="dim">${counts.failed} 待处理 · ${counts.fixed} 已修复</span></div>
    ${tips.length?tips.slice(0,3).map(([name,action],i)=>`<div class="todo"><b>0${i+1}</b><span>${esc(name)}<small>${esc(action)}</small></span></div>`).join(''):empty('当前快照中没有待补测的建议')}</section></div>
    <section class="report card"><nav role="tablist">${tabs.map(([s,items],i)=>`<button type="button" role="tab" data-tab="${i}">${s}<i>${items.length}</i></button>`).join('')}</nav>
    <div class="filter"><input type="search" aria-label="搜索当前列表" placeholder="搜索文件、用例或异常"><button id="filter" type="button" aria-pressed="false"></button></div>
    <div id="entries" role="tabpanel"></div></section>
    <div class="foot"><span>记录最近 ${runs.length} 次运行 · 观测范围可能不同</span><span>${counts.total>rows.length?'显示最近 '+rows.length+' 条历史 · ':''}展开条目查看依据与建议</span></div></div>`
    const $ = selector => root.querySelector(selector)
    const bars = [...root.querySelectorAll('.bar')]
    function showRun(i) {
      const r = runs[i]
      $('#legend').textContent = date(r.at)+' · '+({run:'执行',accept:'验收全量',cover:'覆盖',mutate:'变异基线',shell:'命令观测'}[r.action]||'执行')+' · '+r.passed+' 通过，'+r.failed+' 失败，'+r.fixed+' 项修复'
      bars.forEach((b,n)=>b.setAttribute('aria-pressed',n===i))
    }
    if (runs.length) showRun(runs.length-1)
    bars.forEach((bar,i)=>{bar.onclick=bar.onfocus=bar.onmouseenter=()=>showRun(i)})
    const input=$('input'), filter=$('#filter'), buttons=[...root.querySelectorAll('[role=tab]')]
    let tab=enabled, only=false
    function paint() {
      const [,items,headers,action]=tabs[tab]
      buttons.forEach((b,i)=>b.setAttribute('aria-selected',i===tab))
      filter.textContent=action
      filter.setAttribute('aria-pressed',only)
      const search=input.value.trim().toLowerCase()
      const list=items.filter(r=>!only || [r.status!=='passed', r.lines>r.hit||r.edges<r.branches||r.calls<r.functions, r.status==='survived', r.status==='failed'][tab])
        .filter(r=>!search||[r.node,r.file,r.error,r.category,r.reason,r.old,r.new,tab===2?mut?.file:''].join(' ').toLowerCase().includes(search))
      let title=tab===2&&mut?'变异基线 · '+date(mut.at)+' · '+mut.file+(mut.blocked?' · '+mut.blocked:''):tab===1&&cov?'测量时间 · '+date(cov.at):''
      const subtitle=title?'<div class="meta" style="padding:0 0 10px">'+esc(title)+'</div>':''
      if (!list.length) {
        $('#entries').innerHTML=subtitle+empty(items.length?'没有符合筛选条件的记录。':['还没有失败记录。','运行 /pyfail cover 查看漏测行。','运行 /pyfail mutate 文件.py 检验测试。','暂无与当前改动匹配的历史风险。'][tab])
        return
      }
      $('#entries').innerHTML=subtitle+'<div class="row head">'+headers.map(h=>'<span>'+h+'</span>').join('')+'</div>'+list.map(r=>{
        let cols, detail
        if(tab===0){
          cols=[r.node,r.error,r.count+' 次',r.status==='failed'?tag('待处理','bad'):r.status==='passed'?tag('已通过'):tag('待复测','wait')]
          detail=r.category+' · '+r.evidence+'\n'+r.action+'\n'+date(r.at)+' · '+r.id+(r.other?' · 含其他会话':'')
          if (r.verifiedBy) detail+='\n由 '+r.verifiedBy+' 验证'
        }else if(tab===1){
          cols=[r.file,pct(r.hit,r.lines),pct(r.edges,r.branches),tag(r.calls+' / '+r.functions,r.calls<r.functions?'bad':'')]
          detail=(r.stale?'源码已变动 · ':'')+'未覆盖行 '+(r.missing.join(', ')||'无')+'\n分支缺口 '+(r.branchGaps.join(', ')||'无')+'\n未调用函数 '+(r.uncalled.map(f=>f.name+' @'+f.line).join(', ')||'无')
        }else if(tab===2){
          cols=[mut.file+' · L'+r.line,r.old+' → '+r.new,'L'+r.line,r.status==='killed'?tag('已识别'):r.status==='invalid'?tag('无效','wait'):tag('未识别','bad')]
          detail=r.status==='killed'?'现有测试在变异版本上失败。':r.reason||r.hint
        }else{
          cols=[r.file,r.error,r.count+' 次',tag(r.reason,'wait')]
          detail=r.node+'\n'+r.action
        }
        return `<details><summary class="row"><span class="mono">${esc(cols[0])}</span><span>${esc(cols[1])}</span><span class="muted">${esc(cols[2])}</span><span>${cols[3]}</span><span class="chev">›</span></summary><div class="detail">${esc(detail)}</div></details>`
      }).join('')
    }
    buttons.forEach((b,i)=>b.onclick=()=>{tab=i;only=false;input.value='';paint()})
    input.oninput=paint
    filter.onclick=()=>{only=!only;paint()}
    paint()
  }
  const loader = window.__ModuleLoader__
  if (loader) loader.load({
    id: 'dsh-pytest-memory',
    factory(require) {
      const React = require('react')
      function PyfailCard({node}) {
        const ref = React.useRef(null)
        const text = node.outcome?.text ?? (node.outcome ? '已完成' : '回归簿运行中…')
        const parts = text.split('\nPYTEST_MEMORY_PANEL_V2\n')
        React.useLayoutEffect(() => {
          if (parts.length === 2 && ref.current) {
            try { mount(ref.current, JSON.parse(parts[1])) } catch { ref.current.textContent = parts[0] }
          }
        }, [text])
        return parts.length === 2 ? React.createElement('div',{ref,style:{width:'100%',minWidth:0}}) :
          React.createElement('div',{style:{whiteSpace:'pre-wrap',overflowWrap:'anywhere',fontSize:13,lineHeight:1.75}},text)
      }
      return { inject: ['slots'], apply(ctx) {
        const slots = ctx.get('slots')
        ctx.effect(()=>slots.inject('conversation.chat.commandview',()=>slots.register({
          name:'conversation.chat.commandview',key:'pyfail',
        },PyfailCard)), 'pyfail:command')
      }}
    },
  })
  else mount(document.getElementById('pyfail-panel'), JSON.parse(document.getElementById('pyfail-data').textContent))
})()
