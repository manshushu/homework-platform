// 4. Materials Management (Upload assignment & handouts)
function bindMaterialPermissions(){
 const by=id=>document.getElementById(id),scope=by('materialScope'),cls=by('materialScopeClass'),dialog=by('materialPermissionDialog'),editScope=by('editMaterialScope'),editClass=by('editMaterialClass');
 if(!scope||!dialog)return;
 let item=null;
 async function fill(select,value){
   if(!cachedClasses.length)await loadClassesForFilter();
   select.replaceChildren(new Option('请选择班级',''),...cachedClasses.map(c=>new Option(c.name,c.name)));
   select.value=value||'';
 }
 scope.addEventListener('change',()=>{cls.hidden=scope.value!=='class';if(!cls.hidden)fill(cls,cls.value);});
 editScope.addEventListener('change',()=>{editClass.hidden=editScope.value!=='class';by('copyMaterialLink').hidden=true;by('materialReadonlyLink').hidden=true;by('materialLinkHelp').hidden=editClass.hidden;});
 editClass.addEventListener('change',()=>{by('copyMaterialLink').hidden=true;by('materialReadonlyLink').hidden=true;});
 function copyControls(){
   const has=item?.permission?.scope==='class'&&Boolean(item.permission.sharedPath);
   const field=by('materialReadonlyLink');
   field.hidden=true;
   field.value=has?new URL(item.permission.sharedPath,location.origin).href:'';
   by('copyMaterialLink').hidden=!has;
   by('materialLinkHelp').hidden=!has;
 }
 window.openMaterialPermission=async material=>{
   item=material;
   by('materialPermissionFile').textContent=item.title;
   by('materialPermissionNotice').textContent='';
   editScope.value=item.permission?.scope||'all';
   await fill(editClass,item.permission?.className);
   editClass.hidden=editScope.value!=='class';
   copyControls();dialog.showModal();
 };
 by('cancelMaterialPermission').addEventListener('click',()=>dialog.close());
 by('copyMaterialLink').addEventListener('click',async()=>{
   const field=by('materialReadonlyLink');if(!field.value)return;
   try{await navigator.clipboard.writeText(field.value);by('materialPermissionNotice').textContent='已复制下载链接。';}
   catch{field.hidden=false;field.focus();field.select();by('materialPermissionNotice').textContent='请复制已选中的下载链接。';}
 });
 by('saveMaterialPermission').addEventListener('click',async e=>{
   if(!item)return;
   if(editScope.value==='class'&&!editClass.value){by('materialPermissionNotice').textContent='请先选择班级。';return;}
   const button=e.currentTarget;button.disabled=true;
   try{
     const res=await fetch('/api/materials/'+encodeURIComponent(item.id)+'/permission',{
       method:'PATCH',headers:{'Content-Type':'application/json'},
       body:JSON.stringify({scope:editScope.value,className:editClass.value})
     });
     const json=await res.json();if(!json.success)throw Error(json.message||'未保存');
     item=json.data;copyControls();by('materialPermissionNotice').textContent='权限已保存。';void loadMaterialsList();
   }catch(err){by('materialPermissionNotice').textContent=err.message||'未保存，请重试。';}
   finally{button.disabled=false;}
 });
}

function initMaterialsManagement() {
  bindMaterialPermissions();
  const form = document.getElementById('uploadMaterialForm');
  const fileInput = document.getElementById('materialFileInput');
  const fileInfo = document.getElementById('materialFileInfo');
  const fileCountLabel = document.getElementById('materialFileCountLabel');
  const fileListItems = document.getElementById('materialFileListItems');
  const btnClearFiles = document.getElementById('btnClearMaterialFiles');
  const dropzone = document.getElementById('materialDropzone');
  const btnRefresh = document.getElementById('btnRefreshTeacherMaterials');
  let selectedMaterialFiles = [];

  function renderMaterialFiles() {
    if (!fileInfo || !fileCountLabel || !fileListItems) return;
    if (selectedMaterialFiles.length === 0) {
      fileInfo.style.display = 'none';
      fileListItems.innerHTML = '';
      return;
    }

    const totalSize = selectedMaterialFiles.reduce((sum, f) => sum + f.size, 0);
    fileCountLabel.textContent = `已选 ${selectedMaterialFiles.length} 个文件（共 ${formatBytes(totalSize)}）`;
    fileListItems.innerHTML = selectedMaterialFiles.map((file, idx) => `
      <div class="selected-file-row">
        <span class="selected-file-row-name">${escapeHtml(file.name)}</span>
        <span class="selected-file-row-meta">
          <span style="color: var(--text-muted); font-size: 12px;">${formatBytes(file.size)}</span>
          <button type="button" class="btn-remove-file" data-index="${idx}" title="移除此文件">×</button>
        </span>
      </div>
    `).join('');
    fileInfo.style.display = 'block';
  }

  function appendMaterialFiles(fileList) {
    if (!fileList || fileList.length === 0) return;
    for (const file of Array.from(fileList)) {
      const existingIdx = selectedMaterialFiles.findIndex(f => f.name === file.name);
      if (existingIdx >= 0) {
        selectedMaterialFiles[existingIdx] = file;
      } else {
        selectedMaterialFiles.push(file);
      }
    }
    if (selectedMaterialFiles.length > 20) {
      selectedMaterialFiles = selectedMaterialFiles.slice(0, 20);
      showMaterialNotice('error', '单次最多同时发布 20 个文件，已保留前 20 个');
    }
    renderMaterialFiles();
  }

  if (fileInput) {
    fileInput.addEventListener('change', () => {
      if (fileInput.files && fileInput.files.length > 0) {
        appendMaterialFiles(fileInput.files);
        fileInput.value = '';
      }
    });
  }

  if (fileListItems) {
    fileListItems.addEventListener('click', (e) => {
      const btn = e.target.closest('.btn-remove-file');
      if (!btn) return;
      const idx = parseInt(btn.dataset.index, 10);
      if (!isNaN(idx)) {
        selectedMaterialFiles.splice(idx, 1);
        renderMaterialFiles();
      }
    });
  }

  if (btnClearFiles) {
    btnClearFiles.addEventListener('click', () => {
      selectedMaterialFiles = [];
      if (fileInput) fileInput.value = '';
      renderMaterialFiles();
    });
  }

  if (dropzone) {
    dropzone.addEventListener('click', () => {
      if (fileInput) fileInput.click();
    });

    ['dragenter', 'dragover'].forEach(eventName => {
      dropzone.addEventListener(eventName, (e) => {
        e.preventDefault();
        e.stopPropagation();
        dropzone.classList.add('dragover');
      }, false);
    });

    ['dragleave', 'drop'].forEach(eventName => {
      dropzone.addEventListener(eventName, (e) => {
        e.preventDefault();
        e.stopPropagation();
        dropzone.classList.remove('dragover');
      }, false);
    });

    dropzone.addEventListener('drop', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
        appendMaterialFiles(e.dataTransfer.files);
      }
    });
  }

  if (btnRefresh) {
    btnRefresh.addEventListener('click', loadMaterialsList);
  }

  if (form) {
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (selectedMaterialFiles.length === 0) {
        showMaterialNotice('error', '请选择要上传的文件');
        return;
      }

      const title = (document.getElementById('materialTitle').value || '').trim();
      const formData = new FormData();
      formData.append('title', title);
      const scope=document.getElementById('materialScope')?.value||'all';
      const scopeClass=document.getElementById('materialScopeClass')?.value||'';
      if(scope==='class'&&!scopeClass){showMaterialNotice('error','请先选择班级');return;}
      formData.append('scope',scope);
      formData.append('className',scopeClass);
      for (const file of selectedMaterialFiles) {
        formData.append('files', file);
      }

      const btnUpload = document.getElementById('btnUploadMaterial');
      const btnUploadText = document.getElementById('btnUploadMaterialText');
      btnUpload.disabled = true;
      btnUploadText.textContent = `⏳ 正在上传 ${selectedMaterialFiles.length} 个文件...`;

      try {
        const res = await fetch('/api/materials', {
          method: 'POST',
          body: formData
        });
        const json = await res.json();
        if (json.success) {
          const names = selectedMaterialFiles.map(f => f.name).join('、');
          const msg = selectedMaterialFiles.length === 1
            ? `文件《${escapeHtml(names)}》已成功发布，学生可在学生端随时下载。`
            : `已成功发布 ${selectedMaterialFiles.length} 个文件（${escapeHtml(names)}），学生可在学生端随时下载。`;
          showMaterialNotice('success', msg);
          form.reset();
          selectedMaterialFiles = [];
          renderMaterialFiles();
          loadMaterialsList();
        } else {
          showMaterialNotice('error', escapeHtml(json.message || '上传失败'));
        }
      } catch (err) {
        showMaterialNotice('error', '网络异常或上传错误');
      } finally {
        btnUpload.disabled = false;
        btnUploadText.textContent = '立即发布文件';
      }
    });
  }
}

function showMaterialNotice(type, msg) {
  const el = document.getElementById('materialNotice');
  if (!el) return;
  el.className = `notice notice-${type}`;
  el.innerHTML = msg;
  el.style.display = 'flex';
}

async function loadMaterialsList() {
  const tbody = document.getElementById('materialsTableBody');
  if (!tbody) return;

  try {
    const res = await fetch('/api/materials');
    const json = await res.json();

    if (!json.success || !json.data || json.data.length === 0) {
      tbody.innerHTML = `
        <tr>
          <td colspan="5" style="text-align: center; color: var(--text-muted); padding: 40px;">
            暂无已发布的学习资料或作业文件
          </td>
        </tr>
      `;
      return;
    }

    let html = '';
    json.data.forEach(item => {
      html += `
        <tr>
          <td>
            <div style="font-weight: 600; color: var(--text-primary);">${escapeHtml(item.title)}</div>
            <div style="font-size: 12px; color: var(--text-muted);">${escapeHtml(item.original_name)}</div>
          </td>
          <td><span class="badge badge-gray">${formatBytes(item.file_size)}</span></td>
          <td style="font-size: 13px; color: var(--text-muted);">${escapeHtml(formatDate(item.created_at))}</td>
          <td><span class="badge badge-gray">${escapeHtml(item.permission?.scope === "class" ? item.permission.className : item.permission?.scope === "teacher" ? "仅教师" : "所有学生")}</span></td>
          <td style="text-align: center;">
            <button type="button" class="btn btn-outline btn-sm" data-material-permission="${Number(item.id)}">权限</button>
            <a href="/api/materials/download/${item.id}" class="btn btn-outline btn-sm" download>下载</a>
            <button type="button" class="btn btn-outline-danger btn-sm" style="margin-left: 6px;" onclick="deleteMaterialItem(${item.id})">删除</button>
          </td>
        </tr>
      `;
    });
    tbody.innerHTML = html;
    tbody.querySelectorAll("[data-material-permission]").forEach(btn=>btn.addEventListener("click",()=>{
      const item=json.data.find(row=>String(row.id)===btn.dataset.materialPermission);
      if(item) window.openMaterialPermission?.(item);
    }));
  } catch (err) {
    tbody.innerHTML = `
      <tr>
        <td colspan="5" style="text-align: center; color: var(--danger); padding: 30px;">
          加载资料列表失败
        </td>
      </tr>
    `;
  }
}

async function deleteMaterialItem(id) {
  if (!confirm('确定要从发布列表中删除此文件吗？学生将无法再下载该文件。')) return;
  try {
    const res = await fetch(`/api/materials/${id}`, { method: 'DELETE' });
    const json = await res.json();
    if (json.success) {
      loadMaterialsList();
    } else {
      alert(json.message || '删除失败');
    }
  } catch (err) {
    alert('操作失败');
  }
}

