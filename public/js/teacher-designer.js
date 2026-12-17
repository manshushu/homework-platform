(function () {
  'use strict';

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  const state = {
    template: null, // full server template object (with htmlFiles, config)
    config: null,   // editable clone of template.config
    previewMode: false,
    onSavedCallback: null,
    selectedDocx: null,
    selectedHtml: null
  };

  async function apiJson(url, options = {}) {
    const headers = { ...(options.headers || {}) };
    if (options.body && !(options.body instanceof FormData) && !headers['Content-Type']) {
      headers['Content-Type'] = 'application/json';
    }
    const res = await fetch(url, { ...options, headers });
    return res.json();
  }

  function ensureOverlaysExist() {
    if (!document.getElementById('crCreateModal')) {
      const m = document.createElement('div');
      m.id = 'crCreateModal';
      m.className = 'modal-backdrop hidden';
      m.innerHTML = `
        <div class="modal-card" style="width:min(620px, 95vw);">
          <div class="modal-header">
            <div class="modal-title">上传新建学习单</div>
            <button type="button" class="modal-close" id="btnCloseCreateModal">✕</button>
          </div>
          <div class="modal-body" id="crCreateModalBody" style="display:flex; flex-direction:column; gap:14px;"></div>
        </div>
      `;
      document.body.appendChild(m);
    }

    if (!document.getElementById('crDesignerOverlay')) {
      const ov = document.createElement('div');
      ov.id = 'crDesignerOverlay';
      ov.className = 'crd-overlay hidden';
      document.body.appendChild(ov);
    }
  }

  function renderCreateModal() {
    const body = document.getElementById('crCreateModalBody');
    if (!body) return;
    body.innerHTML = `
      <div style="font-size:13.5px; color:var(--text-secondary); line-height:1.6;">
        直接上传你平时备课用的 <strong>Word 学习单 (.docx)</strong> 和 <strong>离线互动网页 (.html)</strong>，系统会按活动拆分题目并内嵌网页。单选题后独立一行写「答案：B」，可自动带入参考答案。生成后可立即在网页里可见式修改。
      </div>

      <div class="crd-drop-box ${state.selectedDocx ? 'is-ready' : ''}">
        <div style="font-weight:700; font-size:14px;">1. 选择 Word 学习单（.docx）</div>
        <div style="font-size:12.5px; color:var(--text-muted); margin:4px 0 10px;">
          ${state.selectedDocx ? `已选：${escapeHtml(state.selectedDocx.name)}` : '自动识别活动标题、对比表格（留空与圈选）、单选题和短答题'}
        </div>
        <label class="btn btn-outline btn-sm" style="cursor:pointer;">
          选择 .docx 文件
          <input type="file" id="crdPickDocx" accept=".docx" style="display:none;">
        </label>
      </div>

      <div class="crd-drop-box ${state.selectedHtml ? 'is-ready' : ''}">
        <div style="font-weight:700; font-size:14px;">2. 选择离线互动网页（.html）</div>
        <div style="font-size:12.5px; color:var(--text-muted); margin:4px 0 10px;">
          ${state.selectedHtml ? `已选：${escapeHtml(state.selectedHtml.name)}` : '零改代码自动按活动内嵌，页内导航自动对应第 1 / 2 / 3 步'}
        </div>
        <label class="btn btn-outline btn-sm" style="cursor:pointer;">
          选择 .html 文件
          <input type="file" id="crdPickHtml" accept=".html,.htm" style="display:none;">
        </label>
      </div>

      <div id="crdConflictBox" style="display:none; padding:12px 14px; border:1px solid var(--danger-border); background:var(--danger-soft); border-radius:10px; font-size:13px; color:var(--danger-ink);"></div>

      <div style="display:flex; justify-content:space-between; align-items:center; gap:10px; flex-wrap:wrap; margin-top:4px;">
        <button type="button" class="btn btn-outline" id="btnCrdBlank">跳过文件，新建空白学习单</button>
        <button type="button" class="btn btn-primary" id="btnCrdGenerate">一键生成并进入可见式编辑</button>
      </div>
    `;

    document.getElementById('btnCloseCreateModal')?.addEventListener('click', () => {
      document.getElementById('crCreateModal')?.classList.add('hidden');
    });

    body.querySelector('#crdPickDocx')?.addEventListener('change', (e) => {
      state.selectedDocx = e.target.files?.[0] || null;
      renderCreateModal();
    });

    body.querySelector('#crdPickHtml')?.addEventListener('change', (e) => {
      state.selectedHtml = e.target.files?.[0] || null;
      renderCreateModal();
    });

    body.querySelector('#btnCrdBlank')?.addEventListener('click', async () => {
      const blankCfg = {
        id: `lesson_${Date.now().toString(36)}`,
        title: '新课堂学习单',
        coreQuestion: '请在这里输入本节课的核心问题...',
        activities: [{
          id: 'act_1',
          order: 1,
          title: '活动一：动手探究',
          question: '请操作上方互动网页并完成下方记录。',
          iframeFile: '',
          iframeQuery: '',
          iframeHeight: 540,
          hint: '',
          items: [{
            id: 'item_1_1',
            type: 'short_text',
            label: '1. 写下你的观察与发现：',
            placeholder: '请自己动手输入...',
            required: true
          }]
        }]
      };
      const res = await apiJson('/api/classroom/templates', {
        method: 'POST',
        body: JSON.stringify(blankCfg)
      });
      if (!res.success) {
        alert(res.message || '创建失败');
        return;
      }
      document.getElementById('crCreateModal')?.classList.add('hidden');
      if (state.onSavedCallback) await state.onSavedCallback(res.data.id);
      openWithTemplateObj(res.data);
    });

    async function submitFromFiles(extraFields = {}) {
      if (!state.selectedDocx && !state.selectedHtml) {
        alert('请至少选择一个 Word (.docx) 或互动网页 (.html) 文件');
        return;
      }
      const btn = body.querySelector('#btnCrdGenerate');
      const conflictBox = body.querySelector('#crdConflictBox');
      if (btn) { btn.disabled = true; btn.textContent = '正在解析生成...'; }

      const fd = new FormData();
      if (state.selectedDocx) fd.append('docx', state.selectedDocx);
      if (state.selectedHtml) fd.append('html', state.selectedHtml);
      Object.entries(extraFields).forEach(([k, v]) => {
        if (v !== undefined && v !== null && v !== '') fd.append(k, String(v));
      });

      const res = await apiJson('/api/classroom/templates/from-files', {
        method: 'POST',
        body: fd
      });

      if (res.conflict && res.data?.matchedTemplate) {
        const matched = res.data.matchedTemplate;
        if (btn) { btn.disabled = false; btn.textContent = '一键生成并进入可见式编辑'; }
        if (conflictBox) {
          conflictBox.style.display = 'block';
          conflictBox.innerHTML = `
            <div style="font-weight:700; margin-bottom:6px;">
              检测到已有同名或同课号的学习单：${matched.lessonLabel ? `[${escapeHtml(matched.lessonLabel)}] ` : ''}《${escapeHtml(matched.title)}》
            </div>
            <div style="font-size:12.5px; margin-bottom:10px; color:var(--text-secondary);">
              你可以选择直接覆盖更新原课（保留原课程 ID，避免列表重复），或另存为一门新课。
            </div>
            <div style="display:flex; gap:8px; flex-wrap:wrap;">
              <button type="button" class="btn btn-primary btn-sm" id="btnCrdConflictOverwrite">覆盖更新原课（推荐）</button>
              <button type="button" class="btn btn-outline btn-sm" id="btnCrdConflictCreateNew">另存为新课</button>
              <button type="button" class="btn btn-outline btn-sm" id="btnCrdConflictCancel">返回重选文件</button>
            </div>
          `;
          conflictBox.querySelector('#btnCrdConflictOverwrite')?.addEventListener('click', () => {
            submitFromFiles({ duplicateAction: 'overwrite', targetTemplateId: matched.id });
          });
          conflictBox.querySelector('#btnCrdConflictCreateNew')?.addEventListener('click', () => {
            submitFromFiles({ duplicateAction: 'create_new' });
          });
          conflictBox.querySelector('#btnCrdConflictCancel')?.addEventListener('click', () => {
            conflictBox.style.display = 'none';
            conflictBox.innerHTML = '';
          });
        }
        return;
      }

      if (!res.success || !res.data) {
        alert(res.message || '解析生成失败');
        if (btn) { btn.disabled = false; btn.textContent = '一键生成并进入可见式编辑'; }
        return;
      }
      document.getElementById('crCreateModal')?.classList.add('hidden');
      if (state.onSavedCallback) await state.onSavedCallback(res.data.id);
      openWithTemplateObj(res.data);
      notifyWordAnswers(res.importAnswerSummary);
      notifyHtmlBinding(res.importBindingSummary);
    }

    body.querySelector('#btnCrdGenerate')?.addEventListener('click', () => {
      submitFromFiles();
    });
  }

  function notifyHtmlBinding(summary) {
    if (!summary) return;
    const warnings = Array.isArray(summary.warnings) ? summary.warnings : [];
    if (warnings.length) alert('互动网页有 ' + warnings.length + ' 处尚未确认对应，已保留未配对的活动。请在编辑预览中核对。\\n' + warnings.slice(0, 3).join('\\n'));
  }

  function openWithTemplateObj(tplObj) {
    state.template = tplObj;
    state.config = JSON.parse(JSON.stringify(tplObj.config || {}));
    state.previewMode = false;
    document.getElementById('crDesignerOverlay')?.classList.remove('hidden');
    renderDesigner();
  }

  function syncDomInputsToConfig() {
    const ov = document.getElementById('crDesignerOverlay');
    const cfg = state.config;
    if (!ov || !cfg || state.previewMode) return;

    const titleEl = ov.querySelector('#crdTitle');
    if (titleEl) cfg.title = titleEl.value.trim() || cfg.title;
    const subEl = ov.querySelector('#crdSubtitle');
    if (subEl) cfg.subtitle = subEl.value.trim();
    const coreEl = ov.querySelector('#crdCoreQ');
    if (coreEl) cfg.coreQuestion = coreEl.value.trim();

    (cfg.activities || []).forEach((act, aIdx) => {
      const box = ov.querySelector(`[data-crd-act="${aIdx}"]`);
      if (!box) return;
      const tEl = box.querySelector('[data-crd-field="act-title"]');
      if (tEl) act.title = tEl.value.trim() || act.title;
      const qEl = box.querySelector('[data-crd-field="act-question"]');
      if (qEl) act.question = qEl.value.trim();
      const hEl = box.querySelector('[data-crd-field="act-hint"]');
      if (hEl) act.hint = hEl.value.trim();

      (act.items || []).forEach((it, iIdx) => {
        const itBox = box.querySelector(`[data-crd-item="${iIdx}"]`);
        if (!itBox) return;
        const lEl = itBox.querySelector('[data-crd-field="item-label"]');
        if (lEl) it.label = lEl.value.trim() || it.label;

        if (it.type === 'short_text') {
          const pEl = itBox.querySelector('[data-crd-field="item-placeholder"]');
          if (pEl) it.placeholder = pEl.value.trim();
        } else if (it.type === 'single_choice') {
          (it.options || []).forEach((op, oIdx) => {
            const oEl = itBox.querySelector(`[data-crd-opt="${oIdx}"]`);
            if (oEl) op.label = oEl.value.trim() || op.label;
          });
        } else if (it.type === 'table') {
          (it.headers || []).forEach((_, hIdx) => {
            const hInp = itBox.querySelector(`[data-crd-th="${hIdx}"]`);
            if (hInp) it.headers[hIdx] = hInp.value.trim() || `列${hIdx + 1}`;
          });
          (it.rows || []).forEach((row, rIdx) => {
            row.forEach((cell, cIdx) => {
              const cWrap = itBox.querySelector(`[data-crd-cell="${rIdx}_${cIdx}"]`);
              if (!cWrap) return;
              const valInp = cWrap.querySelector('[data-crd-cell-val]');
              if (!valInp) return;
              const raw = valInp.value.trim();
              if (cell.type === 'text') cell.text = raw;
              else if (cell.type === 'input') cell.placeholder = raw || '请输入...';
              else if (cell.type === 'choice') {
                cell.options = raw.split('/').map((s) => s.trim()).filter(Boolean);
              }
            });
          });
        }
      });
    });
  }

  function renderTableItem(act, aIdx, it, iIdx) {
    const headers = it.headers || ['列1', '列2'];
    const rows = it.rows || [];

    if (state.previewMode) {
      return `
        <div style="border:1px solid var(--border); border-radius:10px; padding:12px 14px; background:#ffffff;">
          <div style="font-size:14px; font-weight:600; margin-bottom:8px;">${escapeHtml(it.label)}</div>
          <div style="overflow-x:auto; border:1px solid var(--border-strong); border-radius:8px;">
            <table style="width:100%; border-collapse:collapse; font-size:13.5px;">
              <thead>
                <tr style="background:var(--bg-subtle); color:var(--text-primary);">
                  ${headers.map((h) => `<th style="padding:8px 10px; border-bottom:1px solid var(--border-strong); text-align:left;">${escapeHtml(h)}</th>`).join('')}
                </tr>
              </thead>
              <tbody>
                ${rows.map((row) => `
                  <tr>
                    ${row.map((cell) => {
                      if (cell.type === 'input') return `<td style="padding:8px 10px; border-top:1px solid var(--border);"><input type="text" class="form-input" placeholder="${escapeHtml(cell.placeholder || '请输入...')}" disabled></td>`;
                      if (cell.type === 'choice') return `<td style="padding:8px 10px; border-top:1px solid var(--border);">${(cell.options || []).map((o) => `<span style="display:inline-block; padding:3px 8px; border:1px solid var(--border-strong); border-radius:6px; margin-right:4px; font-size:12px;">${escapeHtml(o)}</span>`).join('')}</td>`;
                      return `<td style="padding:8px 10px; border-top:1px solid var(--border);">${escapeHtml(cell.text)}</td>`;
                    }).join('')}
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        </div>
      `;
    }

    return `
      <div data-crd-item="${iIdx}" style="border:1px solid var(--border-strong); border-radius:10px; padding:12px 14px; background:#ffffff;">
        <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; margin-bottom:8px;">
          <input type="text" class="crd-inline-input" data-crd-field="item-label" value="${escapeHtml(it.label)}" style="font-weight:600; font-size:14px;">
          <button type="button" class="btn btn-outline-danger btn-sm" data-crd-act-op="del-item:${aIdx}:${iIdx}">删题</button>
        </div>
        <div style="overflow-x:auto; border:1px solid var(--border-strong); border-radius:8px;">
          <table style="width:100%; border-collapse:collapse; font-size:13px;">
            <thead>
              <tr style="background:var(--bg-subtle);">
                ${headers.map((h, hIdx) => `
                  <th style="padding:6px 8px; border-bottom:1px solid var(--border-strong); border-right:1px solid var(--border);">
                    <input type="text" class="crd-inline-input" data-crd-th="${hIdx}" value="${escapeHtml(h)}" style="font-weight:600; color:var(--text-primary);">
                  </th>
                `).join('')}
              </tr>
            </thead>
            <tbody>
              ${rows.map((row, rIdx) => `
                <tr>
                  ${row.map((cell, cIdx) => {
                    const valStr = cell.type === 'text'
                      ? (cell.text || '')
                      : (cell.type === 'input' ? (cell.placeholder || '') : (cell.options || []).join(' / '));
                    const valHint = cell.type === 'text'
                      ? '固定显示文字'
                      : (cell.type === 'input' ? '填空提示语' : '用 / 分隔圈选选项');
                    return `
                      <td data-crd-cell="${rIdx}_${cIdx}" style="padding:6px 8px; border-top:1px solid var(--border); border-right:1px solid var(--border); vertical-align:top;">
                        <div class="crd-table-cell-edit">
                          <div class="crd-cell-mode-bar">
                            <button type="button" class="crd-mode-chip ${cell.type === 'text' ? 'is-active' : ''}" data-crd-cell-mode="${aIdx}:${iIdx}:${rIdx}:${cIdx}:text">固定</button>
                            <button type="button" class="crd-mode-chip ${cell.type === 'input' ? 'is-active' : ''}" data-crd-cell-mode="${aIdx}:${iIdx}:${rIdx}:${cIdx}:input">填空</button>
                            <button type="button" class="crd-mode-chip ${cell.type === 'choice' ? 'is-active' : ''}" data-crd-cell-mode="${aIdx}:${iIdx}:${rIdx}:${cIdx}:choice">圈选</button>
                          </div>
                          <input type="text" class="form-input" style="padding:4px 7px; font-size:12.5px;" data-crd-cell-val value="${escapeHtml(valStr)}" placeholder="${valHint}">
                        </div>
                      </td>
                    `;
                  }).join('')}
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
        <div style="display:flex; gap:6px; flex-wrap:wrap; margin-top:8px;">
          <button type="button" class="btn btn-outline btn-sm" data-crd-tbl-op="add-row:${aIdx}:${iIdx}">+ 加一行</button>
          <button type="button" class="btn btn-outline btn-sm" data-crd-tbl-op="del-row:${aIdx}:${iIdx}">- 删末行</button>
          <button type="button" class="btn btn-outline btn-sm" data-crd-tbl-op="add-col:${aIdx}:${iIdx}">+ 加一列</button>
          <button type="button" class="btn btn-outline btn-sm" data-crd-tbl-op="del-col:${aIdx}:${iIdx}">- 删末列</button>
        </div>
      </div>
    `;
  }

  function notifyWordAnswers(summary) {
    if (!summary || (!summary.imported && !summary.pending)) return;
    alert('已识别 ' + summary.imported + ' 道单选题答案。' + (summary.pending
      ? '另有 ' + summary.pending + ' 道未识别，请核对后点击「设为答案」。' : '请在编辑页核对。'));
  }

  function renderItemCard(act, aIdx, it, iIdx) {
    if (it.type === 'table') return renderTableItem(act, aIdx, it, iIdx);

    if (state.previewMode) {
      return `
        <div style="border:1px solid var(--border); border-radius:10px; padding:12px 14px; background:#ffffff;">
          <div style="font-size:14px; font-weight:600; margin-bottom:8px;">${escapeHtml(it.label)}</div>
          ${it.type === 'single_choice'
            ? `<div style="display:flex; gap:8px; flex-wrap:wrap;">${(it.options || []).map((op) => `<span style="padding:7px 13px; border:1px solid var(--border-strong); border-radius:8px; font-size:13px;">${escapeHtml(op.label)}</span>`).join('')}</div>`
            : `<textarea class="form-input" rows="2" placeholder="${escapeHtml(it.placeholder || '请自己动手输入...')}" disabled></textarea>`
          }
        </div>
      `;
    }

    return `
      <div data-crd-item="${iIdx}" style="border:1px solid var(--border-strong); border-radius:10px; padding:12px 14px; background:#ffffff;">
        <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; margin-bottom:6px;">
          <input type="text" class="crd-inline-input" data-crd-field="item-label" value="${escapeHtml(it.label)}" style="font-weight:600; font-size:14px;">
          <button type="button" class="btn btn-outline-danger btn-sm" data-crd-act-op="del-item:${aIdx}:${iIdx}">删题</button>
        </div>
        ${it.type === 'single_choice' ? `
          <div style="display:flex; flex-direction:column; gap:6px; margin-top:6px;">
            ${(it.options || []).map((op, oIdx) => `
              <div style="display:flex; align-items:center; gap:6px;">
                <input type="text" class="form-input" data-crd-opt="${oIdx}" value="${escapeHtml(op.label)}" style="flex:1; padding:5px 8px; font-size:13px;">
                <button type="button" class="btn btn-sm ${it.correctValue === op.value ? 'btn-primary' : 'btn-outline'}" data-crd-act-op="set-correct:${aIdx}:${iIdx}:${oIdx}">
                  ${it.correctValue === op.value ? '✓ 参考答案' : '设为答案'}
                </button>
                <button type="button" class="btn btn-outline-danger btn-sm" data-crd-act-op="del-opt:${aIdx}:${iIdx}:${oIdx}">×</button>
              </div>
            `).join('')}
            <div>
              <button type="button" class="btn btn-outline btn-sm" data-crd-act-op="add-opt:${aIdx}:${iIdx}">+ 加一个选项</button>
            </div>
          </div>
        ` : `
          <input type="text" class="form-input" data-crd-field="item-placeholder" value="${escapeHtml(it.placeholder || '')}" placeholder="输入框里的提示文字（选填）" style="font-size:13px;">
        `}
      </div>
    `;
  }

  function renderDesigner() {
    const ov = document.getElementById('crDesignerOverlay');
    const cfg = state.config;
    if (!ov || !cfg) return;

    const htmlFiles = new Set((state.template?.htmlFiles || []).map((f) => f.filename));
    const acts = cfg.activities || [];

    ov.innerHTML = `
      <div class="crd-topbar">
        <div style="display:flex; align-items:center; gap:10px; flex-wrap:wrap;">
          <button type="button" class="btn btn-outline btn-sm" id="btnCrdBack">← 返回看板</button>
          <strong style="font-size:15px;">${state.previewMode ? '学生视角预览' : '可见式编辑学习单'}</strong>
          <span class="badge ${state.previewMode ? 'badge-green' : 'badge-gray'}">改完保存对当前和后续班级实时生效</span>
        </div>
        <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
          <label class="btn btn-outline btn-sm" style="cursor:pointer;">
            替换 Word (.docx)
            <input type="file" id="crdReplaceDocx" accept=".docx" style="display:none;">
          </label>
          <label class="btn btn-outline btn-sm" style="cursor:pointer;">
            上传/覆盖互动网页 (.html)
            <input type="file" id="crdReplaceHtml" accept=".html,.htm" style="display:none;">
          </label>
          <button type="button" class="btn btn-outline btn-sm" id="btnCrdTogglePreview">
            ${state.previewMode ? '切回编辑模式' : '预览学生界面'}
          </button>
          <button type="button" class="btn btn-outline-danger btn-sm" id="btnCrdDelete">删除课程</button>
          <button type="button" class="btn btn-primary btn-sm" id="btnCrdSave">保存并实时生效</button>
        </div>
      </div>

      <div class="crd-canvas-scroll">
        <div class="crd-canvas ${state.previewMode ? 'crd-is-preview' : ''}">
          <!-- Hero Card -->
          <section style="background:#fff; border:1px solid var(--border); border-radius:12px; padding:16px 20px;">
            ${state.previewMode ? `
              <div style="font-size:12px; font-weight:600; color:var(--accent);">${escapeHtml(cfg.subtitle || '课堂学习单')}</div>
              <h1 style="font-size:21px; margin:4px 0 0;">${escapeHtml(cfg.title)}</h1>
              <div style="margin-top:10px; padding:10px 14px; background:var(--bg-subtle); border-left:3px solid var(--accent); border-radius:8px; font-size:14.5px;">
                <strong>核心问题：</strong>${escapeHtml(cfg.coreQuestion || '')}
              </div>
            ` : `
              <input type="text" id="crdSubtitle" class="crd-inline-input" value="${escapeHtml(cfg.subtitle || '')}" placeholder="单元/年级副标题（选填，点此编辑）" style="font-size:12.5px; color:var(--accent); font-weight:600;">
              <input type="text" id="crdTitle" class="crd-inline-input" value="${escapeHtml(cfg.title)}" placeholder="学习单标题" style="font-size:21px; font-weight:600; margin-top:2px;">
              <div style="margin-top:8px; padding:8px 12px; background:var(--bg-subtle); border-left:3px solid var(--accent); border-radius:8px;">
                <div style="font-size:12px; font-weight:700; color:var(--text-secondary);">核心问题（点下方文字可直接修改）</div>
                <textarea id="crdCoreQ" class="crd-inline-input" rows="2" placeholder="输入本课核心问题...">${escapeHtml(cfg.coreQuestion || '')}</textarea>
              </div>
            `}
          </section>

          <!-- Activities -->
          ${acts.map((act, aIdx) => {
            const iframeFile = String(act.iframeFile || '').trim();
            const hasIframe = Boolean(iframeFile) && htmlFiles.has(iframeFile);
            const curTabMatch = String(act.iframeQuery || '').match(/activity=(\d+)/);
            const curTabNum = curTabMatch ? Number(curTabMatch[1]) : (aIdx + 1);
            const verParam = `v=${encodeURIComponent(String(cfg.appUpdatedAt || '1'))}`;
            const rawQ = String(act.iframeQuery || '').trim();
            const joiner = rawQ ? (rawQ.startsWith('?') ? `${rawQ}&${verParam}` : `?${rawQ}&${verParam}`) : `?${verParam}`;
            const iframeSrc = `/classroom-apps/${encodeURIComponent(cfg.id)}/${encodeURIComponent(iframeFile)}${joiner}`;

            const rightItemsColHtml = `
              ${state.previewMode
                ? `<div style="font-size:15px; line-height:1.6;">${escapeHtml(act.question || '')}</div>`
                : `<textarea class="crd-inline-input" data-crd-field="act-question" rows="2" placeholder="输入本步操作说明或提问...">${escapeHtml(act.question || '')}</textarea>`
              }

              <div style="display:flex; flex-direction:column; gap:10px;">
                ${(act.items || []).map((it, iIdx) => renderItemCard(act, aIdx, it, iIdx)).join('')}
              </div>

              ${!state.previewMode ? `
                <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap; padding-top:4px;">
                  <div style="display:flex; gap:6px; flex-wrap:wrap;">
                    <button type="button" class="btn btn-outline btn-sm" data-crd-add-item="${aIdx}:short_text">+ 加短答题</button>
                    <button type="button" class="btn btn-outline btn-sm" data-crd-add-item="${aIdx}:single_choice">+ 加单选题</button>
                    <button type="button" class="btn btn-outline btn-sm" data-crd-add-item="${aIdx}:table">+ 加对比表格</button>
                  </div>
                  <input type="text" class="crd-inline-input" data-crd-field="act-hint" value="${escapeHtml(act.hint || '')}" placeholder="给学生的操作提示（留空则不显示提示按钮）" style="width:100%; max-width:340px; font-size:12.5px; background:var(--bg-subtle); border:1px solid var(--border);">
                </div>
              ` : ''}
            `;

            const iframeBoxHtml = hasIframe ? `
              <div style="border:1px solid var(--border-strong); border-radius:10px; overflow:hidden; background:var(--bg-subtle);">
                ${!state.previewMode ? `
                  <div class="crd-iframe-strip">
                    <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
                      <strong>内嵌互动网页：</strong>
                      <span>对应原网页第</span>
                      ${[1, 2, 3, 4].map((num) => `
                        <button type="button" class="crd-tab-btn ${curTabNum === num ? 'is-active' : ''}" data-crd-iframe-tab="${aIdx}:${num}">第${num}步</button>
                      `).join('')}
                    </div>
                    <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
                      <span>高度 ${Number(act.iframeHeight) || 540}px</span>
                      <button type="button" class="crd-tab-btn" data-crd-iframe-h="${aIdx}:-60">-60</button>
                      <button type="button" class="crd-tab-btn" data-crd-iframe-h="${aIdx}:60">+60</button>
                      <label class="crd-tab-btn" style="cursor:pointer;">
                        换此步 HTML
                        <input type="file" class="crd-step-html-input" data-act-idx="${aIdx}" accept=".html,.htm" style="display:none;">
                      </label>
                      <button type="button" class="crd-tab-btn" data-crd-act-op="hide-iframe:${aIdx}">隐藏网页</button>
                    </div>
                  </div>
                ` : ''}
                <iframe class="crd-app-iframe" src="${iframeSrc}" style="display:block; width:100%; height:${Number(act.iframeHeight) || 540}px; border:none; background:#fff;"></iframe>
              </div>
            ` : '';

            const bodyInnerHtml = hasIframe ? `
              <div class="crd-split-layout">
                <div class="crd-iframe-col">
                  ${iframeBoxHtml}
                </div>
                <div class="crd-items-col">
                  ${rightItemsColHtml}
                </div>
              </div>
            ` : `
              ${!state.previewMode ? `
                <div style="padding:10px 14px; border:1px dashed var(--border-strong); border-radius:8px; display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap; font-size:13px; color:var(--text-muted);">
                  <span>当前活动尚未嵌入互动网页</span>
                  <div style="display:flex; gap:6px;">
                    ${htmlFiles.has('app.html') ? `<button type="button" class="btn btn-outline btn-sm" data-crd-act-op="use-main-iframe:${aIdx}">嵌入整课网页</button>` : ''}
                    <label class="btn btn-outline btn-sm" style="cursor:pointer;">
                      上传此步独立 HTML
                      <input type="file" class="crd-step-html-input" data-act-idx="${aIdx}" accept=".html,.htm" style="display:none;">
                    </label>
                  </div>
                </div>
              ` : ''}
              ${rightItemsColHtml}
            `;

            return `
              <section data-crd-act="${aIdx}" style="background:#fff; border:1px solid var(--border); border-radius:12px; overflow:hidden;">
                <div style="padding:12px 18px; background:var(--bg-subtle); border-bottom:1px solid var(--divider); display:flex; justify-content:space-between; align-items:center; gap:10px;">
                  ${state.previewMode
                    ? `<strong style="font-size:16.5px;">${escapeHtml(act.title)}</strong>`
                    : `<input type="text" class="crd-inline-input" data-crd-field="act-title" value="${escapeHtml(act.title)}" style="font-size:16.5px; font-weight:700;">`
                  }
                  ${!state.previewMode ? `
                    <div style="display:flex; gap:6px; flex-shrink:0;">
                      <button type="button" class="btn btn-outline btn-sm" data-crd-act-op="move-up:${aIdx}" ${aIdx === 0 ? 'disabled' : ''}>↑</button>
                      <button type="button" class="btn btn-outline btn-sm" data-crd-act-op="move-down:${aIdx}" ${aIdx === acts.length - 1 ? 'disabled' : ''}>↓</button>
                      <button type="button" class="btn btn-outline-danger btn-sm" data-crd-act-op="del-act:${aIdx}">删活动</button>
                    </div>
                  ` : ''}
                </div>

                <div style="padding:16px 18px; display:flex; flex-direction:column; gap:12px;">
                  ${bodyInnerHtml}
                </div>
              </section>
            `;
          }).join('')}

          ${!state.previewMode ? `
            <button type="button" class="btn btn-outline" id="btnCrdAddAct" style="padding:12px;">+ 新增一个活动</button>
          ` : ''}
        </div>
      </div>
    `;

    bindDesignerEvents(ov);
  }

  function bindDesignerEvents(ov) {
    ov.querySelector('#btnCrdBack')?.addEventListener('click', () => {
      ov.classList.add('hidden');
    });

    ov.querySelector('#btnCrdTogglePreview')?.addEventListener('click', () => {
      syncDomInputsToConfig();
      state.previewMode = !state.previewMode;
      renderDesigner();
    });

    ov.querySelector('#btnCrdSave')?.addEventListener('click', async () => {
      syncDomInputsToConfig();
      const res = await apiJson('/api/classroom/templates', {
        method: 'POST',
        body: JSON.stringify(state.config)
      });
      if (!res.success) {
        alert(res.message || '保存失败');
        return;
      }
      state.template = res.data;
      state.config = JSON.parse(JSON.stringify(res.data.config));
      if (state.onSavedCallback) await state.onSavedCallback(res.data.id);
      renderDesigner();
      alert('已保存！正在上课和后续开课的班级都会同步使用新版。');
    });

    ov.querySelector('#btnCrdDelete')?.addEventListener('click', async () => {
      if (!confirm(`确定删除「${state.config.title}」吗？（已有的上课历史记录不会丢失）`)) return;
      const res = await apiJson(`/api/classroom/templates/${encodeURIComponent(state.config.id)}`, { method: 'DELETE' });
      if (res.success) {
        ov.classList.add('hidden');
        if (state.onSavedCallback) await state.onSavedCallback(null);
      } else {
        alert(res.message || '删除失败');
      }
    });

    ov.querySelector('#crdReplaceDocx')?.addEventListener('change', async (e) => {
      const f = e.target.files?.[0];
      if (!f) return;
      const fd = new FormData();
      fd.append('templateId', state.config.id);
      fd.append('docx', f);
      const res = await apiJson('/api/classroom/templates/from-files', { method: 'POST', body: fd });
      if (!res.success) { alert(res.message || '解析失败'); return; }
      if (state.onSavedCallback) await state.onSavedCallback(res.data.id);
      openWithTemplateObj(res.data);
      notifyWordAnswers(res.importAnswerSummary);
      notifyHtmlBinding(res.importBindingSummary);
    });

    ov.querySelector('#crdReplaceHtml')?.addEventListener('change', async (e) => {
      const f = e.target.files?.[0];
      if (!f) return;
      syncDomInputsToConfig();
      await apiJson('/api/classroom/templates', { method: 'POST', body: JSON.stringify(state.config) });
      const fd = new FormData();
      fd.append('templateId', state.config.id);
      fd.append('html', f);
      const res = await apiJson('/api/classroom/templates/from-files', { method: 'POST', body: fd });
      if (!res.success) { alert(res.message || '上传失败'); return; }
      if (state.onSavedCallback) await state.onSavedCallback(res.data.id);
      openWithTemplateObj(res.data);
      notifyHtmlBinding(res.importBindingSummary);
    });

    ov.querySelectorAll('.crd-step-html-input').forEach((inp) => {
      inp.addEventListener('change', async (e) => {
        const f = e.target.files?.[0];
        if (!f) return;
        syncDomInputsToConfig();
        await apiJson('/api/classroom/templates', { method: 'POST', body: JSON.stringify(state.config) });
        const aIdx = Number(inp.dataset.actIdx);
        const act = state.config.activities[aIdx];
        const fd = new FormData();
        fd.append('file', f);
        fd.append('activityId', act.id);
        const res = await apiJson(`/api/classroom/templates/${encodeURIComponent(state.config.id)}/upload-html`, {
          method: 'POST',
          body: fd
        });
        if (!res.success) { alert(res.message || '上传失败'); return; }
        if (state.onSavedCallback) await state.onSavedCallback(state.config.id);
        openWithTemplateObj(res.data.template);
      });
    });

    ov.querySelectorAll('[data-crd-iframe-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        syncDomInputsToConfig();
        const [aIdx, tabNum] = btn.dataset.crdIframeTab.split(':').map(Number);
        const act = state.config.activities[aIdx];
        if (act) {
          act.iframeQuery = `?activity=${tabNum}&embed=1`;
          renderDesigner();
        }
      });
    });

    ov.querySelectorAll('[data-crd-iframe-h]').forEach((btn) => {
      btn.addEventListener('click', () => {
        syncDomInputsToConfig();
        const [aIdx, delta] = btn.dataset.crdIframeH.split(':').map(Number);
        const act = state.config.activities[aIdx];
        if (act) {
          act.iframeHeight = Math.max(260, Math.min(1100, (Number(act.iframeHeight) || 540) + delta));
          renderDesigner();
        }
      });
    });

    ov.querySelectorAll('[data-crd-cell-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        syncDomInputsToConfig();
        const [aIdx, iIdx, rIdx, cIdx, mode] = btn.dataset.crdCellMode.split(':');
        const cell = state.config.activities[Number(aIdx)]?.items[Number(iIdx)]?.rows[Number(rIdx)]?.[Number(cIdx)];
        if (!cell) return;
        cell.type = mode;
        if (mode === 'choice' && (!cell.options || cell.options.length === 0)) {
          cell.options = ['选项1', '选项2'];
        }
        renderDesigner();
      });
    });

    ov.querySelectorAll('[data-crd-tbl-op]').forEach((btn) => {
      btn.addEventListener('click', () => {
        syncDomInputsToConfig();
        const [op, aIdxStr, iIdxStr] = btn.dataset.crdTblOp.split(':');
        const it = state.config.activities[Number(aIdxStr)]?.items[Number(iIdxStr)];
        if (!it || it.type !== 'table') return;
        const cols = it.headers.length;
        if (op === 'add-row') {
          it.rows.push(Array.from({ length: cols }, () => ({ type: 'input', text: '', placeholder: '请输入...', options: [] })));
        } else if (op === 'del-row' && it.rows.length > 1) {
          it.rows.pop();
        } else if (op === 'add-col') {
          it.headers.push(`列${cols + 1}`);
          it.rows.forEach((r) => r.push({ type: 'input', text: '', placeholder: '请输入...', options: [] }));
        } else if (op === 'del-col' && cols > 1) {
          it.headers.pop();
          it.rows.forEach((r) => r.pop());
        }
        renderDesigner();
      });
    });

    ov.querySelectorAll('[data-crd-add-item]').forEach((btn) => {
      btn.addEventListener('click', () => {
        syncDomInputsToConfig();
        const [aIdxStr, type] = btn.dataset.crdAddItem.split(':');
        const act = state.config.activities[Number(aIdxStr)];
        if (!act) return;
        const uid = `item_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`;
        if (type === 'table') {
          act.items.push({
            id: uid,
            type: 'table',
            label: '对比记录表：',
            headers: ['项目', '观察结果', '判断（圈选）'],
            rows: [[
              { type: 'text', text: '测试 1' },
              { type: 'input', placeholder: '请输入...' },
              { type: 'choice', options: ['对', '错'] }
            ]],
            required: true
          });
        } else if (type === 'single_choice') {
          act.items.push({
            id: uid,
            type: 'single_choice',
            label: '新单选题（点此改题目）',
            options: [{ value: 'A', label: 'A. 选项一' }, { value: 'B', label: 'B. 选项二' }],
            correctValue: '',
            required: true
          });
        } else {
          act.items.push({
            id: uid,
            type: 'short_text',
            label: '新短答题（点此改题目）',
            placeholder: '请自己动手输入...',
            required: true
          });
        }
        renderDesigner();
      });
    });

    ov.querySelectorAll('[data-crd-act-op]').forEach((btn) => {
      btn.addEventListener('click', () => {
        syncDomInputsToConfig();
        const parts = btn.dataset.crdActOp.split(':');
        const op = parts[0];
        const aIdx = Number(parts[1]);
        const acts = state.config.activities;
        if (op === 'move-up' && aIdx > 0) {
          [acts[aIdx - 1], acts[aIdx]] = [acts[aIdx], acts[aIdx - 1]];
        } else if (op === 'move-down' && aIdx < acts.length - 1) {
          [acts[aIdx], acts[aIdx + 1]] = [acts[aIdx + 1], acts[aIdx]];
        } else if (op === 'del-act') {
          if (acts.length <= 1) { alert('至少保留 1 个活动'); return; }
          acts.splice(aIdx, 1);
        } else if (op === 'hide-iframe') {
          acts[aIdx].iframeFile = '';
          acts[aIdx].iframeQuery = '';
        } else if (op === 'use-main-iframe') {
          acts[aIdx].iframeFile = 'app.html';
          acts[aIdx].iframeQuery = `?activity=${aIdx + 1}&embed=1`;
        } else if (op === 'del-item') {
          acts[aIdx].items.splice(Number(parts[2]), 1);
        } else if (op === 'add-opt') {
          const it = acts[aIdx].items[Number(parts[2])];
          const letter = String.fromCharCode(65 + (it.options?.length || 0));
          it.options.push({ value: letter, label: `${letter}. 新选项` });
        } else if (op === 'del-opt') {
          const it = acts[aIdx].items[Number(parts[2])];
          if (it.options.length > 2) it.options.splice(Number(parts[3]), 1);
        } else if (op === 'set-correct') {
          const it = acts[aIdx].items[Number(parts[2])];
          const opt = it.options[Number(parts[3])];
          it.correctValue = it.correctValue === opt.value ? '' : opt.value;
        }
        renderDesigner();
      });
    });

    ov.querySelector('#btnCrdAddAct')?.addEventListener('click', () => {
      syncDomInputsToConfig();
      const acts = state.config.activities;
      const n = acts.length + 1;
      const hasMain = (state.template?.htmlFiles || []).some((f) => f.filename === 'app.html');
      acts.push({
        id: `act_${Date.now().toString(36)}`,
        order: n,
        title: `活动${n}：新活动`,
        question: '请操作上方互动网页并完成下方记录。',
        iframeFile: hasMain ? 'app.html' : '',
        iframeQuery: hasMain ? `?activity=${n}&embed=1` : '',
        iframeHeight: 540,
        hint: '',
        items: [{
          id: `item_${Date.now().toString(36)}`,
          type: 'short_text',
          label: '1. 写下你的发现：',
          placeholder: '请自己动手输入...',
          required: true
        }]
      });
      renderDesigner();
    });
  }

  window.TeacherDesigner = {
    openCreateModal(onSaved) {
      ensureOverlaysExist();
      state.onSavedCallback = onSaved || null;
      state.selectedDocx = null;
      state.selectedHtml = null;
      document.getElementById('crCreateModal')?.classList.remove('hidden');
      renderCreateModal();
    },
    openEditor(tplObj, onSaved) {
      ensureOverlaysExist();
      state.onSavedCallback = onSaved || null;
      openWithTemplateObj(tplObj);
    }
  };
})();
