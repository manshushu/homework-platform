// 6. Student Submission Summary (Integrated inside Submissions tab)
let cachedSummaryRecords = [];

function initStudentSummaryTab() {
  const statusFilter = document.getElementById('summaryStatusFilter');
  const btnExportExcel = document.getElementById('btnExportSummaryExcel');
  const summaryTbody = document.getElementById('summaryTableBody');

  if (statusFilter) statusFilter.addEventListener('change', () => renderStudentSummaryTable());

  if (btnExportExcel) {
    btnExportExcel.addEventListener('click', () => {
      const cls = document.getElementById('filterClassSelect')?.value || '';
      const timeQs = buildTimeQueryString();
      window.location.href = `/api/teacher/student-summary/export?class_name=${encodeURIComponent(cls)}&${timeQs}`;
    });
  }

  if (summaryTbody) {
    summaryTbody.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-open-cr-batch]');
      if (!btn) return;
      const bId = Number(btn.dataset.openCrBatch);
      const sNo = Number(btn.dataset.openCrNo);
      if (bId && sNo) {
        openClassroomAttemptFromSubmissions(bId, sNo);
      }
    });
  }
}

async function loadStudentSummary(silent = false) {
  const classSelect = document.getElementById('filterClassSelect');
  const selectedClass = classSelect ? classSelect.value : '';
  const tbody = document.getElementById('summaryTableBody');
  if (!silent && tbody) {
    tbody.innerHTML = '<tr><td colspan="8" style="text-align: center; color: var(--text-muted); padding: 40px;">正在加载汇总数据...</td></tr>';
  }

  try {
    const timeQs = buildTimeQueryString();
    const res = await fetch(`/api/teacher/student-summary?class_name=${encodeURIComponent(selectedClass)}&${timeQs}`);
    const json = await res.json();
    if (json.success && json.data) {
      const { stats, records } = json.data;
      cachedSummaryRecords = Array.isArray(records) ? records : [];

      const badge = document.getElementById('timeRangeBadge');
      if (badge && json.range && json.range.label) {
        badge.textContent = json.range.label;
      }

      const elTotal = document.getElementById('sumStatTotalStudents');
      const elSub = document.getElementById('sumStatSubmittedStudents');
      const elUnsub = document.getElementById('sumStatUnsubmittedStudents');
      const elCount = document.getElementById('sumStatTotalSubmissions');
      if (elTotal) elTotal.textContent = `${stats.totalStudents || 0} 人`;
      if (elSub) elSub.textContent = `${stats.submittedStudents || 0} 人`;
      if (elUnsub) elUnsub.textContent = `${stats.unsubmittedStudents || 0} 人`;
      if (elCount) elCount.textContent = `${stats.totalSubmissions || 0} 份`;

      renderStudentSummaryTable();
    }
  } catch (err) {
    console.error('加载学生提交汇总失败:', err);
    if (!silent && tbody) {
      tbody.innerHTML = '<tr><td colspan="8" style="text-align: center; color: var(--danger-ink); padding: 30px;">加载失败，请刷新重试</td></tr>';
    }
  }
}

function renderStudentSummaryTable() {
  const tbody = document.getElementById('summaryTableBody');
  const metaEl = document.getElementById('summaryTableMeta');
  if (!tbody) return;

  const statusFilter = document.getElementById('summaryStatusFilter')?.value || 'all';
  const keyword = (document.getElementById('searchKeyword')?.value || '').trim().toLowerCase();

  let filtered = cachedSummaryRecords;
  if (statusFilter === 'submitted') {
    filtered = filtered.filter(r => r.submitted);
  } else if (statusFilter === 'unsubmitted') {
    filtered = filtered.filter(r => !r.submitted);
  }

  if (keyword) {
    filtered = filtered.filter(r => {
      const noStr = String(r.student_no);
      const nameStr = (r.student_name || '').toLowerCase();
      const clsStr = (r.class_name || '').toLowerCase();
      return noStr.includes(keyword) || nameStr.includes(keyword) || clsStr.includes(keyword);
    });
  }

  if (metaEl) {
    metaEl.textContent = `当前显示 ${filtered.length} / ${cachedSummaryRecords.length} 条记录`;
  }

  if (filtered.length === 0) {
    tbody.innerHTML = '<tr><td colspan="8" style="text-align: center; color: var(--text-muted); padding: 40px;">暂无符合条件的学生记录</td></tr>';
    return;
  }

  tbody.innerHTML = filtered.map(r => {
    const noText = `${String(r.student_no).padStart(2, '0')}号`;
    const statusBadge = r.submitted
      ? '<span class="badge badge-green">已提交</span>'
      : '<span class="badge badge-orange">未提交</span>';
    const fileListHtml = Array.isArray(r.files) && r.files.length > 0
      ? r.files.map(f => {
          if (f.is_classroom && f.batch_id) {
            const gLabel = f.grade_label ? ` · ${f.grade_label}` : '';
            return `<button type="button" class="badge badge-blue" style="margin: 2px 4px 2px 0; cursor:pointer;" data-open-cr-batch="${Number(f.batch_id)}" data-open-cr-no="${Number(r.student_no)}" title="点击查看课堂学习单作答与复盘 (${escapeHtml(f.submitted_at)})">${escapeHtml(f.original_name)}${escapeHtml(gLabel)}</button>`;
          }
          return `<span class="badge badge-gray" style="margin: 2px 4px 2px 0;" title="${escapeHtml(f.submitted_at)}">${escapeHtml(f.original_name)}</span>`;
        }).join('')
      : '<span style="color: var(--text-muted);">-</span>';

    return `
      <tr>
        <td><span class="badge badge-blue">${escapeHtml(r.class_name)}</span></td>
        <td><strong>${escapeHtml(noText)}</strong></td>
        <td>${escapeHtml(r.student_name || '-')}</td>
        <td>${statusBadge}</td>
        <td><strong>${r.submission_count}</strong></td>
        <td>${r.submitted_days}</td>
        <td style="font-size: 12px; color: var(--text-muted);">${r.latest_submitted_at ? escapeHtml(formatDate(r.latest_submitted_at)) : '-'}</td>
        <td style="max-width: 340px;">${fileListHtml}</td>
      </tr>
    `;
  }).join('');
}

// 7. ZIP Export Modal
let exportModalScope = 'today';

function updateExportModalInputs() {
  const scopeGroup = document.getElementById('exportModalScopeGroup');
  const dateInput = document.getElementById('exportModalDate');
  const weekInput = document.getElementById('exportModalWeek');
  const customRange = document.getElementById('exportModalCustomRange');

  if (scopeGroup) {
    scopeGroup.querySelectorAll('.time-scope-btn').forEach(btn => {
      btn.classList.toggle('active', (btn.dataset.scope || '') === exportModalScope);
    });
  }
  if (dateInput) dateInput.style.display = exportModalScope === 'date' ? 'block' : 'none';
  if (weekInput) weekInput.style.display = exportModalScope === 'week_picker' ? 'block' : 'none';
  if (customRange) customRange.style.display = exportModalScope === 'custom' ? 'flex' : 'none';
}

function openExportZipModal(initial = {}) {
  const modal = document.getElementById('exportZipModal');
  if (!modal) return;

  const classSelect = document.getElementById('exportModalClass');
  const dateInput = document.getElementById('exportModalDate');
  const weekInput = document.getElementById('exportModalWeek');
  const startInput = document.getElementById('exportModalStartDate');
  const endInput = document.getElementById('exportModalEndDate');

  if (classSelect) classSelect.value = initial.className || '';
  exportModalScope = initial.scope || 'today';
  if (dateInput) dateInput.value = initial.date || getTodayDateString();
  if (weekInput) weekInput.value = initial.week || getCurrentIsoWeekString();
  if (startInput) startInput.value = initial.startDate || getTodayDateString();
  if (endInput) endInput.value = initial.endDate || getTodayDateString();

  updateExportModalInputs();
  modal.classList.remove('hidden');
}

function initExportZipModal() {
  const modal = document.getElementById('exportZipModal');
  if (!modal) return;

  const btnClose = document.getElementById('btnCloseExportModal');
  const btnCancel = document.getElementById('btnCancelExportModal');
  const btnConfirm = document.getElementById('btnConfirmExportZip');
  const scopeGroup = document.getElementById('exportModalScopeGroup');

  const closeModal = () => modal.classList.add('hidden');
  if (btnClose) btnClose.addEventListener('click', closeModal);
  if (btnCancel) btnCancel.addEventListener('click', closeModal);
  modal.addEventListener('click', (e) => {
    if (e.target === modal) closeModal();
  });

  if (scopeGroup) {
    scopeGroup.querySelectorAll('.time-scope-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        exportModalScope = btn.dataset.scope || 'today';
        updateExportModalInputs();
      });
    });
  }

  if (btnConfirm) {
    btnConfirm.addEventListener('click', () => {
      const selectedClass = document.getElementById('exportModalClass')?.value || '';
      const timeQs = buildTimeQueryFromState(exportModalScope, {
        date: document.getElementById('exportModalDate')?.value,
        week: document.getElementById('exportModalWeek')?.value,
        startDate: document.getElementById('exportModalStartDate')?.value,
        endDate: document.getElementById('exportModalEndDate')?.value
      });
      closeModal();
      window.location.href = `/api/submissions/export-zip?class_name=${encodeURIComponent(selectedClass)}&${timeQs}`;
    });
  }
}

