(() => {
  'use strict';

  window.TeacherClassroomPicker = {
    init(deps) {
      const {
        state,
        escapeHtml,
        apiJson,
        getSelectedTemplate,
        loadBaseOptions,
        loadSnapshot,
        renderShellControls
      } = deps;

  function renderHistoryList() {
    const box = document.getElementById('crHistoryList');
    const lbl = document.getElementById('crHistCountLabel');
    if (!box) return;
    const list = state.historyBatches || [];
    if (lbl) lbl.textContent = `共 ${list.length} 条上课记录`;
    if (list.length === 0) {
      box.innerHTML = '<div style="padding:12px; color:var(--text-muted); font-size:12.5px;">暂无符合条件的历史批次</div>';
      return;
    }
    box.innerHTML = list.map((b) => `
      <div class="cr-history-item ${b.id === state.currentBatchId ? 'is-active' : ''}" data-hist-batch="${b.id}">
        <div style="display:flex; justify-content:space-between; align-items:center; gap:6px;">
          <strong style="font-size:13px;">#${b.id} ${escapeHtml(b.className)}</strong>
          <span class="badge ${b.status === 'active' ? 'badge-green' : 'badge-gray'}">${b.status === 'active' ? '进行中' : '已结束'}</span>
        </div>
        <div style="font-size:12.5px; color:var(--text-primary); font-weight:600;">${escapeHtml(b.title)}</div>
        <div style="font-size:11.5px; color:var(--text-muted); display:flex; justify-content:space-between;">
          <span>${escapeHtml(b.startedAt)}</span>
          <span>进入 ${b.enteredCount || 0} · 已交 ${b.submittedCount || 0}/${b.totalStudents || '-'}</span>
        </div>
      </div>
    `).join('');

    box.querySelectorAll('[data-hist-batch]').forEach((el) => {
      el.addEventListener('click', async () => {
        state.currentBatchId = Number(el.dataset.histBatch) || null;
        state.filters.blockId = '';
        await loadSnapshot();
        renderHistoryList();
      });
    });
  }

  function openCoursePickerModal() {
    const modal = document.getElementById('crCoursePickerModal');
    if (!modal) return;
    state.coursePickerKeyword = '';
    const inp = document.getElementById('crCourseSearchInput');
    if (inp) inp.value = '';
    renderCoursePickerList();
    modal.classList.remove('hidden');
    setTimeout(() => inp?.focus(), 30);
  }

  function closeCoursePickerModal() {
    document.getElementById('crCoursePickerModal')?.classList.add('hidden');
  }

  function renderCoursePickerList() {
    const listEl = document.getElementById('crCoursePickerList');
    if (!listEl) return;
    const kw = state.coursePickerKeyword;
    const filtered = state.templates.filter((t) => {
      if (!kw) return true;
      const hay = `${t.lessonLabel || ''} ${t.lessonCode || ''} ${t.title || ''}`.toLowerCase();
      return hay.includes(kw);
    });

    if (filtered.length === 0) {
      listEl.innerHTML = `<div style="padding:28px; text-align:center; color:var(--text-muted); font-size:13px;">${state.templates.length === 0 ? '暂无课堂学习单，请点击右上角「+ 上传新建学习单」' : '没有找到匹配的课程'}</div>`;
      return;
    }

    const activeId = getSelectedTemplate()?.id || '';
    listEl.innerHTML = filtered.map((t) => {
      const actCount = (t.config?.activities || []).length;
      const hasWeb = (t.htmlFiles || []).length > 0;
      const isSelected = t.id === activeId;
      return `
        <div class="cr-course-picker-row ${isSelected ? 'is-selected' : ''}" data-pick-tpl-id="${escapeHtml(t.id)}">
          <div class="cr-course-picker-main">
            <span class="cr-course-badge ${t.lessonLabel ? '' : 'is-custom'}">${escapeHtml(t.lessonLabel || '自定义')}</span>
            <div class="cr-course-picker-info">
              <div class="cr-course-picker-title">${escapeHtml(t.title)}</div>
              <div class="cr-course-picker-meta">
                <span>共 ${actCount} 个活动</span>
                <span>·</span>
                <span>${hasWeb ? '含互动网页' : '纯学习单'}</span>
                ${t.lessonCode ? `<span>·</span><span>${escapeHtml(t.lessonCode)}</span>` : ''}
              </div>
            </div>
          </div>
          <div class="cr-course-picker-actions">
            <button type="button" class="btn btn-outline btn-sm" data-picker-demo="${escapeHtml(t.id)}" title="教师演示预览">演示</button>
            <button type="button" class="btn btn-outline btn-sm" data-picker-edit="${escapeHtml(t.id)}" title="可见式编辑学习单">编辑</button>
            <button type="button" class="btn btn-outline-danger btn-sm" data-picker-del="${escapeHtml(t.id)}" title="删除课程">删除</button>
          </div>
        </div>
      `;
    }).join('');

    listEl.querySelectorAll('[data-pick-tpl-id]').forEach((row) => {
      row.addEventListener('click', (e) => {
        if (e.target.closest('.cr-course-picker-actions')) return;
        state.selectedTemplateId = row.dataset.pickTplId;
        closeCoursePickerModal();
        renderShellControls();
      });
    });

    listEl.querySelectorAll('[data-picker-demo]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const tplId = btn.dataset.pickerDemo;
        window.open(`/worksheet?mode=demo&templateId=${encodeURIComponent(tplId)}`, '_blank', 'noopener');
      });
    });

    listEl.querySelectorAll('[data-picker-edit]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const tplObj = state.templates.find((t) => t.id === btn.dataset.pickerEdit);
        if (!tplObj) return;
        closeCoursePickerModal();
        window.TeacherDesigner?.openEditor(tplObj, async (savedId) => {
          if (savedId) state.selectedTemplateId = savedId;
          else if (savedId === null && state.selectedTemplateId === tplObj.id) state.selectedTemplateId = '';
          await loadBaseOptions();
          await loadSnapshot();
        });
      });
    });

    listEl.querySelectorAll('[data-picker-del]').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const tplObj = state.templates.find((t) => t.id === btn.dataset.pickerDel);
        if (!tplObj) return;
        if (!confirm(`确定删除「${tplObj.title}」吗？（已有的上课历史记录不会丢失）`)) return;
        const res = await apiJson(`/api/classroom/templates/${encodeURIComponent(tplObj.id)}`, { method: 'DELETE' });
        if (!res.success) {
          alert(res.message || '删除失败');
          return;
        }
        if (state.selectedTemplateId === tplObj.id) state.selectedTemplateId = '';
        await loadBaseOptions();
        renderShellControls();
        renderCoursePickerList();
      });
    });
  }

      return {
        renderHistoryList,
        openCoursePickerModal,
        closeCoursePickerModal,
        renderCoursePickerList
      };
    }
  };
})();
