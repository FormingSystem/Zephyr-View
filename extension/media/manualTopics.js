'use strict';

// Catalog controls only describe the current page. The host retains the index.
function createManualTopics({el, button, t, choose, openBook, contents, searchAll, clearFilter}) {
  const sources = {guide:t('插件指南','Guides'), doc:t('Zephyr 文档','Zephyr docs'), api:t('API 参考','API reference')};
  const subjects = {
    intro:t('快速入门','Getting started'), kernel:t('内核与线程','Kernel and threads'),
    build:t('构建与配置','Build and configuration'), hardware:t('硬件与移植','Hardware and porting'),
    drivers:t('设备与驱动','Devices and drivers'), wireless:t('蓝牙','Bluetooth'),
    network:t('网络与连接','Networking and connectivity'), storage:t('文件与存储','Files and storage'),
    security:t('安全与加密','Security and cryptography'), debug:t('调试与测试','Debugging and testing'),
    examples:t('示例与演示','Samples and demos'), services:t('系统服务与库','Services and libraries'),
    project:t('开发与发布','Development and releases'), other:t('其他参考','Other references')
  };
  const facets = {
    testing:t('测试与静态检查','Testing and static analysis'), logging:t('日志','Logging'),
    tracing:t('跟踪与性能分析','Tracing and profiling'), debugging:t('调试','Debugging'),
    manifest:t('工作区清单','Workspace manifests'), develop:t('开发指南','Developer guides'),
    contribute:t('参与贡献','Contributing'), boards:t('开发板','Boards'),
    arch:t('体系结构','Architectures'), porting:t('硬件移植','Porting'),
    general:t('综合','General'), cmake:'CMake', kconfig:'Kconfig', devicetree:t('设备树','Devicetree'),
    snippets:t('构建片段','Build snippets'), utilities:t('通用工具与宏','Utilities and macros'),
    virtualization:t('虚拟化与仿真','Virtualization and emulation'), events:t('事件链接控制器','Event link controllers'),
    bindings:t('设备树绑定','Bindings'), west:'west', toolchain:t('工具链','Toolchains'), sysbuild:'Sysbuild',
    flashing:t('烧录与签名','Flashing and signing'), gpio:t('GPIO 与引脚','GPIO and pins'),
    serial:t('串口','Serial'), bus:t('总线','Buses'), sensor:t('传感器','Sensors'),
    timer:t('时钟与定时器','Clocks and timers'), display:t('显示与视频','Display and video'),
    power:t('电源管理','Power management'), storage:t('存储','Storage'), ip:t('IP 网络','IP networking'),
    sockets:t('套接字','Sockets'), protocols:t('网络协议','Protocols'), wifi:'Wi-Fi', ethernet:t('以太网','Ethernet'),
    usb:'USB', fieldbus:t('现场总线','Fieldbus'), threads:t('线程与调度','Threads and scheduling'),
    sync:t('同步','Synchronization'), memory:t('内存','Memory'), ipc:t('消息与通信','Messaging and IPC'),
    structures:t('数据结构','Data structures'), userspace:t('用户态与系统调用','User mode and system calls'),
    interrupts:t('中断','Interrupts'), mesh:t('蓝牙 Mesh','Bluetooth Mesh'), audio:t('音频','Audio'),
    gatt:t('GATT 与服务','GATT and services'), classic:t('经典蓝牙','Bluetooth Classic'),
    controller:t('控制器与 HCI','Controller and HCI'), connection:t('连接与信道','Connections and channels'),
    flash:t('闪存与非易失存储','Flash and NVM'), filesystems:t('文件系统','File systems'),
    block:t('磁盘与 SD 卡','Disks and SD cards'), persistent:t('设置与持久化','Settings and persistence'),
    safety:t('功能安全','Functional safety'), advisories:t('漏洞与报告','Vulnerabilities and reporting'),
    hardening:t('安全加固与标准','Hardening and standards'), authentication:t('身份认证','Authentication'),
    crypto:t('密码学与 PSA','Cryptography and PSA'), trusted:t('可信固件','Trusted firmware'),
    management:t('设备管理与升级','Device management and updates'), portability:t('兼容层与 POSIX','Portability and POSIX'),
    extensions:t('可加载扩展','Loadable extensions'), console:t('控制台与命令行','Console and shell'),
    rtio:t('实时 I/O','Real-time I/O'), serialization:t('序列化与校验','Serialization and checksums'),
    algorithms:t('算法与信号处理','Algorithms and DSP'), input:t('输入设备','Input devices'),
    analog:t('模拟外设','Analog peripherals'), motion:t('运动与执行器','Motion and actuators'),
    dma:t('直接内存访问 (DMA)','Direct memory access (DMA)'), mfd:t('多功能设备','Multifunction devices'),
    firmware:t('固件接口','Firmware interfaces'), diagnostics:t('系统诊断','System diagnostics'),
    interfaces:t('网络接口与连接','Interfaces and connections'), packets:t('数据包与缓冲区','Packets and buffers'),
    monitoring:t('网络诊断','Network diagnostics'), radio:t('低功耗无线','Low-power wireless'),
    modem:t('调制解调器','Modems'), hosts:t('主机联网与仿真','Host networking and simulation')
  };
  const guideSections = [
    [t('从这里开始','Start here'), ['GETTING_STARTED','manual-lookup','build-troubleshooting']],
    [t('工程与构建','Project setup and builds'), ['west-workspace','cmake-integration','hardware-port']],
    [t('程序设计与调试','Design and debugging'), ['threads','visual-program','gdb-debugger']]
  ];
  const guides = {
    GETTING_STARTED:[t('快速入门','Get started'), t('选择应用和开发板，完成第一次构建。','Select an application and board and run your first build.'),
      'M3 4h6l3 2 3-2h6v15h-6l-3 2-3-2H3z M12 6v15'],
    'manual-lookup':[t('从代码查手册','Look up code in the manual'), t('从函数名查返回值，核对当前构建的配置。','Check return values and compare settings with your build.'),
      'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0 M15 15l6 6'],
    'build-troubleshooting':[t('排查构建与配置问题','Troubleshoot a build'), t('从第一条报错核对目标、缓存和生成文件。','Trace the first error to the target, cache or generated files.'),
      'M12 3 2 21h20z M12 9v5m0 3v.5'],
    'west-workspace':[t('west 工作区','west workspace'), t('识别工作区根目录、清单和模块。','Locate the workspace root, manifest and modules.'),
      'M2 5h7l2 3h11v12H2z M2 11h20'],
    'cmake-integration':[t('CMake 集成','CMake integration'), t('接入编译器和本地模块，核对构建结果。','Connect a compiler and local module and verify the build.'),
      'M12 2 2 20h20z M12 2v12l10 6 M12 14 2 20'],
    'hardware-port':[t('移植开发板与 SoC','Board and SoC porting'), t('组织板级文件，检查设备树和配置。','Organize board files and check devicetree and configuration.'),
      'M5 5h14v14H5z M9 9h6v6H9z M9 2v3m6-3v3M9 19v3m6-3v3M2 9h3m-3 6h3M19 9h3m-3 6h3'],
    threads:[t('线程与消息队列','Threads and message queues'), t('跟踪一条消息如何在两个线程间传递。','Trace one message from a producer to a consumer.'),
      'M3 7h18l-4-4m4 4-4 4 M21 17H3l4 4m-4-4 4-4'],
    'visual-program':[t('可视化程序设计','Visual programming'), t('沿连线追踪消息的来源和去向。','Follow connections from a message source to its destination.'),
      'M3 3h7v6H3z M14 15h7v6h-7z M6 9v9h8 M10 6h8v9'],
    'gdb-debugger':[t('GDB 调试','GDB debugging'), t('启动调试会话，用断点检查程序状态。','Start a session and inspect program state at a breakpoint.'),
      'M7 7h10v9a5 5 0 0 1-10 0z M9 7V4l-2-2 M15 7V4l2-2 M3 8l4 3m10 0 4-3 M2 14h5m10 0h5 M3 21l4-4m10 0 4 4 M12 13v8']
  };
  const bar = el('div','catalog-sources');
  bar.setAttribute('role','group');
  bar.setAttribute('aria-label',t('分类浏览','Browse by topic'));
  const lastTopic = new Map();

  function facetLabel(id) {
    return Object.hasOwn(facets,id) ? facets[id] : t('其他','Other');
  }

  function name(id, filter) {
    if (!id) return t('分类浏览','Browse by topic');
    const [source, subject] = id.split('.');
    return [sources[source], subjects[subject], filter && facetLabel(filter)].filter(Boolean).join(' · ');
  }

  function guideCard(entry, key) {
    const card = button('',()=>openBook(entry));
    card.className='catalog-book guide-card';
    const [title, summary, path] = Object.hasOwn(guides,key) ? guides[key] : [entry.title,entry.hit];
    card.title=entry.title;
    card.dataset.book=entry.file;
    if (path) {
      const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
      const icon=document.createElementNS(svg.namespaceURI,'path');
      svg.setAttribute('viewBox','0 0 24 24');
      svg.setAttribute('aria-hidden','true');
      icon.setAttribute('d',path);
      svg.append(icon);
      card.append(svg);
    }
    card.append(el('strong','',title),el('span','',summary));
    return card;
  }

  let directoryExpanded=false;
  const expandedSubjects=new Set();
  let compactFacets=false;
  const byLabel=new Intl.Collator(t('zh-CN','en'),{sensitivity:'base',numeric:true});
  const compareFacets=(a,b)=>Number(a.id==='general')-Number(b.id==='general') || byLabel.compare(a.title,b.title);

  // Keep document and API counts on the same row, even when a source is missing.
  function directoryRow(body,subject,counts,filter) {
    const row=body.insertRow();
    const heading=el('th','');
    heading.scope='row';
    const id=(counts.doc ? 'doc.' : 'api.')+subject;
    const label=button(filter ? facetLabel(filter) : subjects[subject],()=>choose(id,filter,'label'));
    label.dataset.read=filter ? id+'.'+filter : id;
    label.title=name(id,filter);
    heading.append(label);
    row.append(heading);
    row.addEventListener('click',event=>{
      if (!event.target.closest('button')) label.click();
    });
    for (const source of ['doc','api']) {
      const cell=row.insertCell();
      if (!counts[source]) {
        cell.textContent='–';
        continue;
      }
      const id=source+'.'+subject;
      const jump=button(String(counts[source]),()=>choose(id,filter,'directory'));
      jump.dataset.jump=filter ? id+'.'+filter : id;
      jump.title=name(id,filter)+' · '+fileCount(counts[source]);
      jump.setAttribute('aria-label',jump.title);
      cell.append(jump);
    }
    return heading;
  }

  function directoryGroup(table,subject,counts,facets) {
    const heading=directoryRow(table.createTBody(),subject,counts);
    const ids=Object.keys(facets);
    if (!ids.some(id=>id!=='general')) return;
    const children=table.createTBody();
    children.className='directory-children';
    children.id='subtopics-'+subject;
    const toggle=button('',()=>show(children.hidden));
    toggle.dataset.subject=subject;
    toggle.setAttribute('aria-label',subjects[subject]);
    toggle.setAttribute('aria-controls',children.id);
    const controls=el('div','directory-heading');
    controls.append(toggle,heading.firstElementChild);
    heading.append(controls);
    function show(open) {
      if (open && !children.rows.length) {
        const options=ids.map(id=>({id,title:facetLabel(id)})).sort(compareFacets);
        for (const {id} of options) directoryRow(children,subject,facets[id],id);
      }
      children.hidden=!open;
      toggle.setAttribute('aria-expanded',String(open));
      if (open) expandedSubjects.add(subject);
      else expandedSubjects.delete(subject);
    }
    show(expandedSubjects.has(subject));
  }

  function directory(groups,facets,jump,reading=false) {
    const rows=new Map();
    for (const {id,count} of groups) {
      const [source,subject]=id.split('.');
      if (!subject) continue;
      if (!rows.has(subject)) rows.set(subject,{});
      rows.get(subject)[source]=count;
    }
    if (!rows.size) return;
    if (jump) {
      const [,subject,filter]=jump.split('.');
      if (filter) expandedSubjects.add(subject);
      if (!reading && window.innerWidth<900) directoryExpanded=true;
    }
    const title=t('按主题查阅','Browse by topic');
    const panel=el('section','catalog-directory');
    const table=el('table','');
    table.id='catalog-directory-table';
    table.setAttribute('aria-label',title);
    const toggle=button('',()=>{
      const expanded=panel.classList.toggle('is-expanded');
      if (!reading) directoryExpanded=expanded;
      toggle.setAttribute('aria-expanded',String(expanded));
    });
    panel.classList.toggle('is-expanded',!reading && directoryExpanded);
    toggle.setAttribute('aria-expanded',String(!reading && directoryExpanded));
    toggle.setAttribute('aria-controls',table.id);
    toggle.append(el('strong','',title),el('small','',t('文档与 API','Docs and APIs')));
    panel.append(toggle,table);
    const header=table.createTHead().insertRow();
    for (const label of [title,t('文档','Docs'),t('头文件','Headers')]) {
      const heading=el('th','',label);
      if (label===title) {
        heading.dataset.label=t('主题','Topic');
        heading.replaceChildren(el('span','',title));
      }
      heading.scope='col';
      header.append(heading);
    }
    for (const [subject,counts] of rows) directoryGroup(table,subject,counts,facets?.[subject] || {});
    if (reading) {
      const active=table.querySelector('[data-jump="'+CSS.escape(jump)+'"]');
      active?.setAttribute('aria-current','page');
      active?.closest('tr').classList.add('is-current');
    }
    // One tab stop for the directory. Arrows move by row or between
    // controls in the row, including the disclosure and header count.
    const stop=target=>{
      for (const control of table.querySelectorAll('button')) control.tabIndex=control===target ? 0 : -1;
    };
    stop(table.querySelector('[aria-current]') || table.querySelector('[data-read]'));
    table.addEventListener('focusin',event=>{
      if (event.target.matches('button')) stop(event.target);
    });
    table.addEventListener('keydown',event=>{
      if (event.altKey || event.ctrlKey || event.metaKey || event.isComposing || !event.target.matches('button')) return;
      const control=event.target;
      const row=control.closest('tr');
      const rows=[...table.rows].filter(entry=>entry.querySelector('button') && !entry.closest('[hidden]'));
      const index=rows.indexOf(row);
      const offset={ArrowUp:index-1,ArrowDown:index+1,Home:0,End:rows.length-1}[event.key];
      let target;
      if (offset!==undefined) target=rows[offset]?.querySelector('[data-read]');
      else if (event.key==='ArrowLeft' || event.key==='ArrowRight') {
        const cells=[...row.querySelectorAll('button')];
        target=cells[cells.indexOf(control)+(event.key==='ArrowLeft' ? -1 : 1)];
      } else return;
      event.preventDefault();
      target?.focus();
    });
    return panel;
  }

  function focusRow(panel,visit) {
    if (!visit?.jump) return;
    const [,subject,filter]=visit.jump.split('.');
    const toggle=panel.querySelector('.catalog-directory > button');
    if (toggle?.offsetWidth && toggle.getAttribute('aria-expanded')==='false') toggle.click();
    if (filter) panel.querySelector('[data-subject="'+CSS.escape(subject)+'"][aria-expanded=false]')?.click();
    const attribute=visit.readLabel ? 'data-read' : 'data-jump';
    const row=panel.querySelector('['+attribute+'="'+CSS.escape(visit.jump)+'"]');
    row?.focus({preventScroll:true});
    if (row && panel.matches('.workspace,.matches')) row.scrollIntoView({block:'nearest'});
  }

  // Keep the same 20-file budget as the catalog. Page choices fetch just
  // the requested page and open its first article in the reader.
  function bookSelector({id,filter,entries,start,total,at},pageSize,read) {
    const title=name(id,filter);
    const headers=id.startsWith('api.');
    const unit=headers ? t('头文件','Header') : t('文章','Article');
    const panel=el('div','topic-books');
    panel.setAttribute('role','group');
    panel.setAttribute('aria-label',title);
    const label=el('strong','',title);
    label.title=title;
    const select=el('select','');
    select.setAttribute('aria-label',headers ? t('同主题的头文件','Headers in this topic')
      : t('同主题的文章','Articles in this topic'));
    for (let offset=0;offset<total;offset+=pageSize) {
      if (offset===start) {
        for (const [i,entry] of entries.entries()) {
          const item=new Option(unit+' '+(start+i+1)+' / '+total+' · '+entry.title,String(start+i));
          item.title=entry.file;
          select.append(item);
        }
      } else {
        const range=(offset+1)+'–'+Math.min(total,offset+pageSize);
        const label=headers ? t('转到头文件 '+range,'Go to headers '+range) : t('转到第 '+range+' 篇','Go to articles '+range);
        select.append(new Option(label,String(offset)));
      }
    }
    select.value=String(at);
    select.title=entries[at-start].title;
    select.disabled=total===1;
    select.addEventListener('change',()=>read(Number(select.value),'select'));
    const previous=button('‹',()=>read(at-1,'button:first-of-type'));
    const next=button('›',()=>read(at+1,'button:last-of-type'));
    previous.disabled=at===0;
    next.disabled=at+1>=total;
    previous.title=headers ? t('上一个头文件','Previous header') : t('同主题上一篇','Previous article in this topic');
    next.title=headers ? t('下一个头文件','Next header') : t('同主题下一篇','Next article in this topic');
    for (const control of [previous,next]) control.setAttribute('aria-label',control.title);
    panel.append(label,previous,select,next);
    return panel;
  }

  function guideHome({entries,directory:facets},groups,jump) {
    const home = el('div','guide-home');
    const index=directory(groups,facets,jump);
    if (index) home.append(index);
    const cards=el('div','guide-cards');
    home.append(cards);
    const pending = new Map(entries.map(entry=>[entry.file.split('/').at(-1).replace(/(?:\.en)?\.md$/i,''),entry]));
    for (const [label,keys] of guideSections) {
      const section=el('section','guide-section');
      section.append(el('h2','',label));
      for (const key of keys) {
        if (!pending.has(key)) continue;
        section.append(guideCard(pending.get(key),key));
        pending.delete(key);
      }
      if (section.childElementCount>1) cards.append(section);
    }
    for (const [key,entry] of pending) cards.append(guideCard(entry,key));
    return home;
  }

  function fileCount(count,searching=false) {
    if (searching) return t('匹配 '+count+' 个文件',count===1?'1 matching file':count+' matching files');
    return t(count+' 个文件',count===1?'1 file':count+' files');
  }

  function countedGroups({groups,matches}) {
    if (!matches) return groups;
    return groups.map(group=>({...group,count:matches[group.id] || 0}));
  }

  function sourceBar(groups, source, subject, searching, pairedFilter) {
    bar.replaceChildren();
    for (const [key,label] of Object.entries(sources)) {
      const options=groups.filter(group=>group.id.split('.')[0]===key);
      if (!options.length) continue;
      const count=options.reduce((total,group)=>total+group.count,0);
      const previous=lastTopic.get(key);
      const available=searching && count ? options.filter(group=>group.count) : options;
      const peer=available.find(group=>group.id===key+'.'+subject);
      const target=peer || available.find(group=>group.id===previous?.id) || available[0];
      // Prefer the topic being read. Only carry a filter with visible matches.
      const filter=peer && pairedFilter ? pairedFilter :
        !searching && target.id===previous?.id ? previous.filter : undefined;
      const control=button(label,()=>{
        if (key===source && key!=='guide') return;
        choose(target.id,filter,'source');
      });
      control.dataset.source=key;
      control.setAttribute('aria-pressed',String(key===source));
      control.title=label+' · '+fileCount(count,searching);
      if (key!==source && key!=='guide') control.title+=' → '+name(target.id,filter);
      control.setAttribute('aria-label',control.title);
      control.append(el('small',searching?'match-count':'',String(count)));
      bar.append(control);
    }
    const all=button(t('全文搜索','Search all'),searchAll);
    all.className='catalog-all';
    all.title=all.textContent;
    all.setAttribute('aria-label',all.title);
    bar.append(all);
  }

  function selector(options, selected, label, run) {
    const select=el('select','catalog-select');
    select.setAttribute('aria-label',label);
    for (const {id,title,count} of options) {
      const row=el('option','',label+' · '+title+' ('+count+')');
      row.value=id;
      select.append(row);
    }
    select.value=selected;
    select.addEventListener('change',()=>run(select.value));
    return select;
  }

  function filters(options, selected, label, run, cls) {
    const panel=el('div',cls);
    panel.setAttribute('role','group');
    panel.setAttribute('aria-label',label);
    panel.append(selector(options,selected,label,run));
    for (const {id,title,count} of options) {
      const control=button('',()=>run(id));
      control.dataset.topic=id;
      control.setAttribute('aria-pressed',String(id===selected));
      control.append(el('span','',title),el('small','',String(count)));
      panel.append(control);
    }
    return panel;
  }

  function subtopics(catalog,heading) {
    const {active,subtopic}=catalog;
    const options=catalog.facets.map(({id,count})=>({id,count,title:facetLabel(id)}));
    const count=options.reduce((sum,item)=>sum+item.count,0);
    if (subtopic && !options.some(item=>item.id===subtopic)) {
      options.push({id:subtopic,count:0,title:facetLabel(subtopic)});
    }
    options.sort(compareFacets);
    options.unshift({id:'',title:t('全部','All'),count});
    const panel=filters(options,subtopic || '',t('细分主题','Subtopic'),
      id=>choose(active,id || undefined,'facet'),'catalog-facets');
    if (options.length>10) {
      panel.id='topic-filters';
      const toggle=button('',()=>{
        compactFacets=!compactFacets;
        refresh();
      });
      toggle.className='facet-toggle';
      toggle.setAttribute('aria-controls',panel.id);
      function refresh() {
        panel.classList.toggle('compact-facets',compactFacets);
        toggle.setAttribute('aria-expanded',String(!compactFacets));
        toggle.textContent=compactFacets ? t('展开细分','Show subtopics') : t('收起细分','Collapse subtopics');
        toggle.append(el('small','',String(options.length-1)));
      }
      refresh();
      heading.append(toggle);
    }
    return panel;
  }

  function emptyTopic(data, groups) {
    const {active,subtopic,matches}=data.catalog;
    const empty=el('div','catalog-empty');
    const message=t('当前分类没有匹配项。','No matches in this topic.');
    empty.append(el('p','empty',message));
    if (matches) {
      const other=groups.filter(group=>group.count && (active!==group.id || subtopic))
        .sort((a,b)=>Number(b.id===active)-Number(a.id===active) || b.count-a.count).slice(0,4);
      if (other.length) {
        empty.append(el('strong','',t('在这些分类中找到结果','Topics with matches')));
        for (const {id,count} of other) {
          const label=id===active ? t('当前主题的全部匹配','All matches in this topic') : name(id);
          const jump=button('',()=>choose(id,undefined,'source'));
          jump.dataset.alternative=id;
          jump.append(el('span','',label),el('small','',String(count)));
          empty.append(jump);
        }
      }
    }
    if (data.query || subtopic) empty.append(button(t('清除筛选','Clear filters'),clearFilter));
    return empty;
  }

  function symbolLinks(entry) {
    const links=el('div','catalog-symbols');
    links.setAttribute('role','group');
    links.setAttribute('aria-label',entry.title+' · '+t('跳到接口','Jump to API'));
    for (const symbol of entry.symbols) {
      const jump=button(symbol.name,()=>openBook(entry,symbol));
      jump.dataset.symbol=String(symbol.index);
      jump.title=t('查看接口','Read API')+' · '+symbol.name;
      links.append(jump);
    }
    return links;
  }

  function bookRow(entry,slot) {
    const book=button('',()=>openBook(entry));
    book.className='catalog-book';
    book.dataset.book=entry.file;
    const n=entry.count;
    const count=entry.kind==='api' ? t(n+' 个接口',n===1?'1 API':n+' APIs') :
      t(n+' 个条目',n===1?'1 entry':n+' entries');
    book.append(el('strong','',entry.title));
    if (n<2) book.append(el('small','catalog-count',count));
    if (entry.hit && !entry.symbols?.length) book.append(el('span','catalog-hit',entry.hit));
    if (entry.summary) {
      const summary=el('span','catalog-summary',entry.summary);
      summary.title=entry.summary;
      book.append(summary);
    }
    const path=el('small','catalog-path',entry.file);
    path.title=entry.file;
    book.append(path);
    if (n<2 && !entry.symbols?.length) return book;
    const row=el('article',entry.symbols?.length ? 'catalog-entry catalog-api' : 'catalog-entry');
    row.append(book);
    if (n>1) row.append(contents.control(entry,slot,count));
    if (entry.symbols?.length) row.append(symbolLinks(entry));
    return row;
  }

  function render(data, results, restore) {
    const {active,entries,subtopic}=data.catalog;
    const groups=countedGroups(data.catalog);
    const searching=!!data.catalog.matches;
    const [source,subject]=(active || '').split('.');
    const offset=restore?.rail ?? results.querySelector('.catalog-rail')?.scrollTop ?? 0;
    if (active && !searching) lastTopic.set(source,{id:active,filter:subtopic || undefined});
    sourceBar(groups,source,subject,searching,data.catalog.pairedFilter);
    if (source==='guide' && !data.query && entries.length) {
      results.replaceChildren(guideHome(data.catalog,groups,restore?.jump));
    } else {
      const options=groups.filter(group=>group.id.startsWith(source+'.'))
        .map(group=>({...group,title:subjects[group.id.split('.')[1]]}));
      const list=el('div','catalog-books');
      const total=data.counts.catalog;
      const heading=el('h2','',subjects[subject] || sources[source] || t('分类浏览','Browse by topic'));
      heading.append(el('small','',fileCount(total,searching)));
      heading.classList.toggle('filtered',!!data.query);
      list.append(heading);
      if (data.catalog.facets?.length>1 || subtopic) list.append(subtopics(data.catalog,heading));
      entries.forEach((entry,slot)=>list.append(bookRow(entry,slot)));
      if (!entries.length && !data.loading) list.append(emptyTopic(data,groups));
      if (options.length) {
        const rail=filters(options,active,t('主题','Topic'),id=>choose(id,undefined,'rail'),'catalog-rail');
        results.replaceChildren(rail,list);
        rail.scrollTop=offset;
      } else results.replaceChildren(list);
    }
    const focus=restore?.topicFocus;
    if (restore?.focus) results.querySelector('.catalog-book')?.focus({preventScroll:true});
    focusRow(results,restore);
    if (focus==='source') bar.querySelector('[aria-pressed=true]')?.focus({preventScroll:true});
    if (focus==='rail' || focus==='facet') {
      const panel=results.querySelector(focus==='rail'?'.catalog-rail':'.catalog-facets');
      const control=panel?.querySelector('[aria-pressed=true]');
      const visible=control?.offsetWidth ? control : panel?.querySelector('select');
      visible?.focus({preventScroll:true});
    }
    if (restore?.book) {
      const book=results.querySelector('[data-book="'+CSS.escape(restore.book)+'"]');
      const symbol=book?.closest('.catalog-api')?.querySelector('[data-symbol="'+restore.apiIndex+'"]');
      (symbol || book)?.focus({preventScroll:true});
    }
  }

  return {bar, name, render, directory, focusRow, bookSelector, reset() {
    directoryExpanded=compactFacets=false;
    expandedSubjects.clear();
    lastTopic.clear();
    bar.replaceChildren();
  }};
}
