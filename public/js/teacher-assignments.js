(function teacherAssignments() {
  'use strict';
  const byId = id => document.getElementById(id);
  const tab = byId('tabAssignments'), button = document.querySelector('[data-tab="materials"]');
  if (!tab || !button) return;
  const form = byId('assignmentForm'), list = byId('assignmentList'), detail = byId('assignmentDetail');
  const cls = byId('assignmentClass'), title = byId('assignmentTitle'), initialFiles = byId('assignmentInitialFiles');
  const preview = byId('assignmentPreview'), publish = byId('assignmentPublish'), status = byId('assignmentStatus');
  const addButton = byId('assignmentAdd');
  const root = '/api/assignments/teacher';
  const states = {draft:'草稿',published:'已发布',closed:'已撤回'};
  let data = {tasks:[],classes:[],presets:[]}, selected = '', busy = false, loaded = false;
  const current = () => data.tasks.find(t => String(t.id) === selected);
  const route = task => root + '/' + encodeURIComponent(task.id);
  const fileRoute = (task,file) => route(task) + '/files/' + encodeURIComponent(file.id);
  function el(tag, text, className) {
    const node = document.createElement(tag);
    if (text != null) node.textContent = text;
    if (className) node.className = className;
    return node;
  }
  function action(text, primary, fn) {
    const node = el('button',text,'btn btn-sm ' + (primary?'btn-primary':'btn-outline'));
    node.type = 'button';
    node.addEventListener('click',fn);
    return node;
  }
  function announce(text = '', error = false) {
    status.textContent = text;
    status.hidden = !text;
    status.classList.toggle('is-error',error);
  }
  async function request(path, method = 'GET', payload) {
    const options = {method,credentials:'same-origin',cache:'no-store'};
    if (payload instanceof FormData) options.body = payload;
    else if (payload != null) {
      options.headers = {'Content-Type':'application/json'};
      options.body = JSON.stringify(payload);
    }
    const response = await fetch(path,options);
    if (response.status === 401) throw Error('登录已过期，请重新登录。');
    const out = await response.json().catch(() => null);
    if (!response.ok || !out?.success) throw Error(typeof out?.message === 'string' ? out.message : '操作未完成，请再试一次。');
    return out.data;
  }
  async function run(fn) {
    if (busy) return false;
    busy = true;
    const focused = tab.contains(document.activeElement) ? document.activeElement : null;
    const disabled = [...tab.querySelectorAll('button,input,select,textarea')].filter(node => !node.disabled);
    disabled.forEach(node => { node.disabled = true; });
    announce();
    try { await fn(); return true; }
    catch (e) { announce(e.message || '操作未完成，请再试一次。',true); return false; }
    finally {
      disabled.forEach(node => { node.disabled = false; });
      addButton.disabled = !loaded;
      busy = false;
      if (focused?.isConnected && !focused.closest('[hidden]') && (!preview.contains(focused) || preview.open)) focused.focus();
    }
  }
  function update(task) {
    selected = String(task.id);
    data.tasks = [task,...data.tasks.filter(t => String(t.id) !== selected)];
    draw();
  }
  function draw() {
    const task = current();
    list.replaceChildren();
    if (!data.tasks.length) list.append(el('p','还没发过文件','assignment-muted'));
    for (const item of data.tasks) {
      const btn = el('button',null,'assignment-list-item'); btn.type = 'button';
      if (String(item.id) === selected) btn.setAttribute('aria-current','true');
      const main = el('span',item.title); main.append(el('small',item.className));
      const chip = el('span',states[item.state] || item.state,'assignment-chip'); chip.dataset.state = item.state;
      btn.append(main,chip);
      btn.addEventListener('click',() => { if (!busy) { selected = String(item.id); announce(); draw(); list.querySelector('[aria-current="true"]')?.focus(); }});
      list.append(btn);
    }
    detail.replaceChildren();
    if (!task) {
      detail.append(el('p','添加文件后，可勾选哪些资料发给学生。','assignment-muted'));
      return;
    }
    detail.append(el('h2',task.title),el('p',task.className,'assignment-muted'));
    if (task.instructions) detail.append(el('p',task.instructions,'assignment-summary'));
    const attachments = el('div',null,'assignment-attachments');
    const files = Array.isArray(task.files) ? task.files : [];
    attachments.append(el('strong','附件'));
    if (!files.length) attachments.append(el('p','暂无附件','assignment-muted'));
    for (const file of files) {
      const row = el('div',null,'assignment-attachment-row');
      const link = el('a',file.name); link.href = fileRoute(task,file); link.download = file.name;
      row.append(link);
      const label = el('label'), check = el('input');
      check.type = 'checkbox'; check.checked = file.visibility === 'students';
      check.disabled = task.state === 'published';
      check.setAttribute('aria-label',file.name + ' 学生可见');
      check.addEventListener('change',async () => {
        const success = await run(async () => {
          update(await request(fileRoute(task,file),'PATCH',{visibility:check.checked?'students':'teacher'}));
        });
        if (!success) check.checked = file.visibility === 'students';
        else [...detail.querySelectorAll('input[type=checkbox]')].find(node => node.getAttribute('aria-label') === file.name + ' 学生可见')?.focus();
      });
      label.append(check,document.createTextNode('学生可见')); row.append(label); attachments.append(row);
    }
    if (task.state !== 'published') {
      const upload = el('input'); upload.type = 'file'; upload.multiple = true;
      upload.setAttribute('aria-label','添加附件');
      upload.addEventListener('change',() => {
        if (!upload.files.length) return;
        const body = new FormData();
        for (const file of upload.files) body.append('files',file,file.name);
        run(async () => { update(await request(route(task) + '/files','POST',body)); announce('附件已添加，暂仅教师可见。'); })
          .then(success => { if (!success) upload.value = ''; });
      });
      const wrapper = el('div',null,'assignment-attachments');
      wrapper.append(upload); attachments.append(wrapper);
    }
    detail.append(attachments);
    const controls = el('div',null,'assignment-actions');
    if (task.state === 'published') {
      if (studentURL(task)) controls.append(action('复制下载链接',true,() => copyLink(task)));
      controls.append(action('撤回',false,() => {
        if (!window.confirm('撤回后，学生将无法通过链接下载本批文件。确定撤回？')) return;
        run(async () => { update(await request(route(task),'PATCH',{state:'closed'})); announce('已撤回。'); });
      }));
    } else controls.append(action('预览并发文件',true,() => openPreview(task)));
    detail.append(controls);
  }
  function studentURL(task) {
    if (task.state !== 'published' || !/^\/#task=[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(task.studentPath || '')) return '';
    return new URL(task.studentPath,location.origin).href;
  }
  async function copyLink(task) {
    const url = studentURL(task); if (!url) return;
    try { await navigator.clipboard.writeText(url); announce('已复制下载链接。'); }
    catch {
      let input = detail.querySelector('.assignment-copy-fallback');
      if (!input) {
        input = el('input',null,'form-input assignment-copy-fallback');
        input.readOnly = true; input.setAttribute('aria-label','学生入口');
        detail.append(input);
      }
      input.value = url; input.focus(); input.select();
      try { if (document.execCommand('copy')) { announce('已复制下载链接。'); return; } } catch { /* browsers may block clipboard */ }
      announce('请复制已选中的链接。');
    }
  }
  function openPreview(task) {
    if (!(task.files || []).some(file => file.visibility === 'students')) { announce('请先勾选要发给学生的文件。',true); return; }
    const body = byId('assignmentPreviewBody');
    body.replaceChildren(el('strong',task.title),el('p',task.className,'assignment-muted'));
    if (task.instructions) body.append(el('p',task.instructions,'assignment-summary'));
    const files = (task.files || []).filter(f => f.visibility === 'students');
    body.append(el('h3','学生能看到的附件','assignment-preview-heading'));
    if (files.length) {
      const items = el('ul');
      files.forEach(file => items.append(el('li',file.name)));
      body.append(items);
    } else body.append(el('p','无','assignment-muted'));
    publish.dataset.taskId = String(task.id);
    preview.showModal();
  }
  function setClasses() {
    cls.replaceChildren(new Option('选择班级',''));
    data.classes.forEach(name => cls.append(new Option(name,name)));
  }
  let pendingUpload = null;
  addButton.disabled = true;
  form.addEventListener('submit',event => {
    event.preventDefault();
    if (!form.reportValidity() || busy) return;
    const payload = {className:cls.value,title:title.value.trim() || '课堂资料',instructions:''};
    const files = [...initialFiles.files];
    if (!files.length) return;
    run(async () => {
      const key = JSON.stringify(payload);
      let task = pendingUpload?.key === key ? data.tasks.find(t => String(t.id) === pendingUpload.id && t.state === 'draft') : null;
      if (!task) {
        task = await request(root,'POST',payload);
        pendingUpload = {key,id:String(task.id)};
        update(task);
      }
      const body = new FormData();
      for (const file of files) body.append('files',file,file.name);
      update(await request(route(task)+'/files','POST',body));
      pendingUpload = null;
      initialFiles.value = '';
      announce('文件已添加，勾选「学生可见」后再发布。');
    });
  });
  byId('assignmentPreviewCancel').addEventListener('click',() => preview.close());
  publish.addEventListener('click',async () => {
    const task = current();
    if (!task || String(task.id) !== publish.dataset.taskId || busy) return;
    const body = byId('assignmentPreviewBody');
    body.querySelector('[data-preview-error]')?.remove();
    const ok = await run(async () => {
      update(await request(route(task),'PATCH',{state:'published'}));
      preview.close();
      announce('文件已发布。');
    });
    if (!ok) {
      const error = el('p',status.textContent,'assignment-status is-error');
      error.dataset.previewError = 'true'; error.setAttribute('role','alert'); body.append(error);
    }
  });
  preview.addEventListener('cancel',event => { if (busy) event.preventDefault(); });
  function reflectTab() {
    const active = button.classList.contains('active');
    tab.hidden = !active;
    if (!active || loaded || busy) return;
    run(async () => {
      announce('正在加载文件批次…');
      const result = await request(root);
      data = {
        tasks:Array.isArray(result?.tasks)?result.tasks.filter(task => !task.presetId || task.files?.length > 0):[],
        classes:Array.isArray(result?.classes)?result.classes:[],
        presets:Array.isArray(result?.presets)?result.presets:[]
      };
      selected = data.tasks.length ? String(data.tasks[0].id) : '';
      loaded = true;
      const legacy = byId("legacyPublishedFiles");
      if (legacy) legacy.hidden = !data.tasks.some(task => task.files?.length);
      setClasses();
      announce(); draw();
    }).then(ok => {
      if (ok) return;
      const retry = action('重新加载',false,reflectTab);
      detail.replaceChildren(retry);
    });
  }
  new MutationObserver(reflectTab).observe(button,{attributes:true,attributeFilter:['class']});
  reflectTab();
})();
