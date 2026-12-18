// Utility: Escape HTML to prevent XSS
function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Utility: Format file size
function formatBytes(bytes) {
  if (!bytes || bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
}

// Utility: Format date
function formatDate(dateStr) {
  if (!dateStr) return '';
  return dateStr.replace('T', ' ').slice(0, 19);
}

// Global data caches
let cachedClasses = [];
let cachedSubmissions = [];
let filteredSubmissionIds = [];
let filteredBatchTargets = [];
let currentPreviewSubmissionId = null;
let docxRenderSeq = 0;
let docxResizeObserver = null;
let mpRenderSeq = 0;
let activeMpScaffolding = null;
let activeMpBlobUrls = [];
let batchRecheckRunning = false;
let batchRecheckAbort = false;
let cachedPresets = [];
let checkSettingsState = null;
let aiChannelsState = [];
let activeSettingsSubTab = 'ai';
let currentMissingList = [];
let currentClassSummary = null;
let broadcastState = { active: false, className: '' };
let activeTab = 'submissions';
let submissionsSubView = 'detail';
let lastSubmissionsSignature = '';
let teacherEventSource = null;
let currentTimeScope = 'today';

function getTodayDateString() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function getCurrentIsoWeekString() {
  const now = new Date();
  const date = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const dayNum = date.getDay() || 7;
  date.setDate(date.getDate() + 4 - dayNum);
  const yearStart = new Date(date.getFullYear(), 0, 1);
  const weekNo = Math.ceil((((date - yearStart) / 86400000) + 1) / 7);
  return `${date.getFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

function buildTimeQueryFromState(scope, inputs = {}) {
  const qs = new URLSearchParams();
  if (scope === 'date') {
    qs.set('scope', 'date');
    qs.set('date', inputs.date || getTodayDateString());
    return qs.toString();
  }
  if (scope === 'week_picker') {
    qs.set('scope', 'week');
    qs.set('week', inputs.week || getCurrentIsoWeekString());
    return qs.toString();
  }
  if (scope === 'week') {
    qs.set('scope', 'week');
    qs.set('week', getCurrentIsoWeekString());
    return qs.toString();
  }
  if (scope === 'custom') {
    const start = inputs.startDate || getTodayDateString();
    const end = inputs.endDate || start;
    qs.set('scope', 'custom');
    qs.set('start_date', start <= end ? start : end);
    qs.set('end_date', start <= end ? end : start);
    return qs.toString();
  }
  if (scope === 'all') {
    qs.set('scope', 'all');
    return qs.toString();
  }
  qs.set('scope', 'today');
  return qs.toString();
}

function getTimeFilterParams() {
  const dateInput = document.getElementById('filterDateInput');
  const weekInput = document.getElementById('filterWeekInput');
  const startInput = document.getElementById('filterStartDate');
  const endInput = document.getElementById('filterEndDate');
  if (currentTimeScope === 'date') {
    return { scope: 'date', date: (dateInput && dateInput.value) || getTodayDateString() };
  }
  if (currentTimeScope === 'week_picker') {
    return { scope: 'week', week: (weekInput && weekInput.value) || getCurrentIsoWeekString() };
  }
  if (currentTimeScope === 'week') {
    return { scope: 'week', week: getCurrentIsoWeekString() };
  }
  if (currentTimeScope === 'custom') {
    const start = (startInput && startInput.value) || getTodayDateString();
    const end = (endInput && endInput.value) || start;
    return {
      scope: 'custom',
      start_date: start <= end ? start : end,
      end_date: start <= end ? end : start
    };
  }
  if (currentTimeScope === 'all') {
    return { scope: 'all' };
  }
  return { scope: 'today' };
}

function buildTimeQueryString() {
  const p = getTimeFilterParams();
  const qs = new URLSearchParams();
  qs.set('scope', p.scope);
  if (p.date) qs.set('date', p.date);
  if (p.week) qs.set('week', p.week);
  if (p.start_date) qs.set('start_date', p.start_date);
  if (p.end_date) qs.set('end_date', p.end_date);
  return qs.toString();
}

// Redirect back to login screen whenever any teacher API returns 401
const nativeFetch = window.fetch.bind(window);
window.fetch = async function (...args) {
  const res = await nativeFetch(...args);
  if (res.status === 401) {
    window.location.replace('/teacher');
  }
  return res;
};

// Initialize
document.addEventListener('DOMContentLoaded', () => {
  initTeacherSecurity();
  initServerInfo();
  initTabs();
  initClassesManagement();
  initMaterialsManagement();
  initCheckSettingsPanel();
  initPreviewModal();
  initSubmissionsManagement();
  initCompactSubmissions();
  initStudentSummaryTab();
  initExportZipModal();
  initTeacherRealtimeSync();

  // Fallback silent sync every 10 seconds while viewing submissions tab
  setInterval(() => {
    if (activeTab === 'submissions') {
      loadBroadcastState();
      if (submissionsSubView === 'summary') {
        loadStudentSummary(true);
      } else {
        loadSubmissions(true);
      }
    }
  }, 10000);
});

function initTeacherRealtimeSync() {
  const badge = document.getElementById('realtimeSyncBadge');
  const textEl = document.getElementById('realtimeSyncText');
  if (typeof EventSource === 'undefined') return;

  if (teacherEventSource) {
    try { teacherEventSource.close(); } catch (e) {}
  }

  teacherEventSource = new EventSource('/api/teacher/events');

  teacherEventSource.addEventListener('connected', () => {
    if (badge) badge.style.opacity = '1';
    if (textEl) textEl.textContent = '实时同步中';
    window.TeacherClassroom?.onSseConnectionChange?.(true);
  });

  teacherEventSource.addEventListener('submissions_updated', () => {
    if (activeTab === 'submissions') {
      if (submissionsSubView === 'summary') {
        loadStudentSummary(true);
      } else {
        loadSubmissions(true);
      }
    }
  });

  teacherEventSource.addEventListener('classroom_updated', (ev) => {
    let payload = {};
    try { payload = JSON.parse(ev.data || '{}'); } catch (e) {}
    window.TeacherClassroom?.onSseEvent?.(payload);
    if (activeTab === 'submissions' && ['submitted', 'attempt_deleted', 'batch_deleted'].includes(payload.reason)) {
      if (submissionsSubView === 'summary') {
        loadStudentSummary(true);
      } else {
        loadSubmissions(true);
      }
    }
  });

  teacherEventSource.addEventListener('broadcast_updated', () => {
    loadBroadcastState();
  });

  teacherEventSource.onerror = () => {
    if (textEl) textEl.textContent = '重连中...';
    window.TeacherClassroom?.onSseConnectionChange?.(false);
  };
}

// 1. Server Info
async function initServerInfo() {
  try {
    const res = await fetch('/api/info');
    const json = await res.json();
    if (json.success && json.data) {
      const el = document.getElementById('serverUrl');
      if (el) el.textContent = json.data.primaryUrl;
    }
  } catch (e) {
    console.error('获取服务地址失败:', e);
  }

  const ipBadge = document.getElementById('ipBadge');
  if (ipBadge) {
    ipBadge.addEventListener('click', async () => {
      const urlText = document.getElementById('serverUrl')?.textContent?.trim();
      const hint = document.getElementById('copyUrlHint');
      if (!urlText || urlText === '加载中...') return;
      try {
        await navigator.clipboard.writeText(urlText);
        if (hint) {
          hint.textContent = '已复制';
          setTimeout(() => { hint.textContent = '复制'; }, 1600);
        }
      } catch (e) {}
    });
  }
}

// 2. Tab Navigation
function switchSettingsSubTab(subTabId) {
  activeSettingsSubTab = subTabId || 'ai';
  document.querySelectorAll('.settings-subtab-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.subtab === activeSettingsSubTab);
  });
  const map = {
    ai: 'settingsSubAi',
    presets: 'settingsSubPresets',
    guards: 'settingsSubGuards',
    classes: 'settingsSubClasses'
  };
  Object.entries(map).forEach(([key, elId]) => {
    const el = document.getElementById(elId);
    if (el) el.style.display = key === activeSettingsSubTab ? 'flex' : 'none';
  });
  if (activeSettingsSubTab === 'classes') {
    loadClassesList();
  }
}

function switchTeacherTab(targetId, subTabId = '') {
  const tabs = document.querySelectorAll('.tab-btn');
  tabs.forEach(t => t.classList.toggle('active', t.dataset.tab === targetId));

  activeTab = targetId;
  const tabMap = {
    submissions: 'tabSubmissions',
    classroom: 'tabClassroom',
    materials: 'tabMaterials',
    settings: 'tabSettings'
  };
  Object.entries(tabMap).forEach(([key, elId]) => {
    const el = document.getElementById(elId);
    if (!el) return;
    el.classList.toggle('hidden', key !== targetId);
    el.style.display = key === targetId ? 'block' : 'none';
  });

  if (targetId === 'materials') loadMaterialsList();
  if (targetId === 'settings') {
    loadCheckSettingsPanel();
    if (subTabId) {
      switchSettingsSubTab(subTabId);
    } else if (activeSettingsSubTab === 'classes') {
      loadClassesList();
    }
  }
  if (targetId === 'submissions') {
    if (submissionsSubView === 'summary') {
      loadStudentSummary();
    } else {
      loadSubmissions();
    }
    loadBroadcastState();
  }
  if (targetId === 'classroom') {
    window.TeacherClassroom?.onTabActivated?.();
  }
}

function initTabs() {
  const tabs = document.querySelectorAll('.tab-btn');
  tabs.forEach(tab => {
    tab.addEventListener('click', () => {
      switchTeacherTab(tab.dataset.tab);
    });
  });

  document.querySelectorAll('.settings-subtab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      switchSettingsSubTab(btn.dataset.subtab || 'ai');
    });
  });

  const btnGoToSettings = document.getElementById('btnGoToSettings');
  if (btnGoToSettings) {
    btnGoToSettings.addEventListener('click', () => {
      switchTeacherTab('settings', 'ai');
    });
  }
}

function refreshActiveSubmissionsView() {
  if (submissionsSubView === 'summary') {
    loadStudentSummary();
  } else {
    loadSubmissions();
  }
}

function switchSubmissionsSubView(view) {
  submissionsSubView = view === 'summary' ? 'summary' : 'detail';
  document.querySelectorAll('#submissionsSubviewBar [data-subview]').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.subview === submissionsSubView);
  });
  const detailView = document.getElementById('submissionsDetailView');
  const summaryView = document.getElementById('submissionsSummaryView');
  if (detailView) detailView.style.display = submissionsSubView === 'detail' ? 'block' : 'none';
  if (summaryView) summaryView.style.display = submissionsSubView === 'summary' ? 'block' : 'none';

  document.querySelectorAll('.detail-only-ctrl').forEach(el => {
    el.style.display = submissionsSubView === 'detail' ? '' : 'none';
  });
  document.querySelectorAll('.summary-only-ctrl').forEach(el => {
    el.style.display = submissionsSubView === 'summary' ? '' : 'none';
  });

  refreshActiveSubmissionsView();
}

// 3. Submissions Management & Broadcast Control
function initSubmissionsManagement() {
  const filterSelect = document.getElementById('filterClassSelect');
  const filterRecordTypeSelect = document.getElementById('filterRecordTypeSelect');
  const filterCheckSelect = document.getElementById('filterCheckStatusSelect');
  const filterDeviceSelect = document.getElementById('filterDeviceSelect');
  const searchKeyword = document.getElementById('searchKeyword');
  const btnRefresh = document.getElementById('btnRefreshSubmissions');
  const btnExportZip = document.getElementById('btnExportZip');
  const btnBatchDelete = document.getElementById('btnBatchDelete');
  const btnCopyMissing = document.getElementById('btnCopyMissing');
  const btnToggleBroadcast = document.getElementById('btnToggleBroadcast');
  const btnGlobalStopBroadcast = document.getElementById('btnGlobalStopBroadcast');
  const btnSwitchBroadcastClass = document.getElementById('btnSwitchBroadcastClass');
  const timeScopeGroup = document.getElementById('timeScopeGroup');
  const filterDateInput = document.getElementById('filterDateInput');
  const filterWeekInput = document.getElementById('filterWeekInput');
  const filterCustomRange = document.getElementById('filterCustomRange');
  const filterStartDate = document.getElementById('filterStartDate');
  const filterEndDate = document.getElementById('filterEndDate');
  const chkSyncPetClass = document.getElementById('chkSyncPetClass');
  const petClassSyncWrap = document.getElementById('petClassSyncWrap');
  const PET_CLASS_SYNC_KEY = 'homework_sync_pet_class';

  if (chkSyncPetClass) {
    const saved = localStorage.getItem(PET_CLASS_SYNC_KEY);
    chkSyncPetClass.checked = saved !== '0';
    chkSyncPetClass.addEventListener('change', () => {
      localStorage.setItem(PET_CLASS_SYNC_KEY, chkSyncPetClass.checked ? '1' : '0');
    });
  }

  function updatePetSyncHint() {
    if (!petClassSyncWrap) return;
    if (currentTimeScope === 'today') {
      petClassSyncWrap.style.opacity = '1';
      petClassSyncWrap.title = '时间范围为“今天”时，切换班级自动同步到电子宠物系统';
    } else {
      petClassSyncWrap.style.opacity = '0.55';
      petClassSyncWrap.title = '当前正在查看历史时间范围，切换班级不会联动宠物系统';
    }
  }

  function syncPetClassFromFilter(className) {
    if (!className || currentTimeScope !== 'today') return;
    if (chkSyncPetClass && !chkSyncPetClass.checked) return;
    fetch('/api/pet/sync-class', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ class_name: className, source: 'homework_filter' })
    }).catch(() => {});
  }

  updatePetSyncHint();

  document.querySelectorAll('#submissionsSubviewBar [data-subview]').forEach(btn => {
    btn.addEventListener('click', () => {
      switchSubmissionsSubView(btn.dataset.subview || 'detail');
    });
  });

  if (filterDateInput && !filterDateInput.value) {
    filterDateInput.value = getTodayDateString();
  }
  if (filterWeekInput && !filterWeekInput.value) {
    filterWeekInput.value = getCurrentIsoWeekString();
  }
  if (filterStartDate && !filterStartDate.value) {
    filterStartDate.value = getTodayDateString();
  }
  if (filterEndDate && !filterEndDate.value) {
    filterEndDate.value = getTodayDateString();
  }

  if (timeScopeGroup) {
    timeScopeGroup.querySelectorAll('.time-scope-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const scope = btn.dataset.scope || 'today';
        currentTimeScope = scope;
        timeScopeGroup.querySelectorAll('.time-scope-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');

        if (filterDateInput) {
          filterDateInput.style.display = scope === 'date' ? 'inline-block' : 'none';
        }
        if (filterWeekInput) {
          filterWeekInput.style.display = scope === 'week_picker' ? 'inline-block' : 'none';
        }
        if (filterCustomRange) {
          filterCustomRange.style.display = scope === 'custom' ? 'flex' : 'none';
        }
        updatePetSyncHint();
        refreshActiveSubmissionsView();
      });
    });
  }

  if (filterDateInput) {
    filterDateInput.addEventListener('change', () => {
      if (currentTimeScope === 'date') refreshActiveSubmissionsView();
    });
  }

  if (filterWeekInput) {
    filterWeekInput.addEventListener('change', () => {
      if (currentTimeScope === 'week_picker') refreshActiveSubmissionsView();
    });
  }

  if (filterStartDate) {
    filterStartDate.addEventListener('change', () => {
      if (currentTimeScope === 'custom') refreshActiveSubmissionsView();
    });
  }

  if (filterEndDate) {
    filterEndDate.addEventListener('change', () => {
      if (currentTimeScope === 'custom') refreshActiveSubmissionsView();
    });
  }

  if (filterSelect) {
    filterSelect.addEventListener('change', () => {
      syncPetClassFromFilter(filterSelect.value);
      refreshActiveSubmissionsView();
    });
  }

  if (filterRecordTypeSelect) {
    filterRecordTypeSelect.addEventListener('change', () => {
      renderSubmissionsTable();
    });
  }

  if (filterCheckSelect) {
    filterCheckSelect.addEventListener('change', () => {
      renderSubmissionsTable();
    });
  }

  if (filterDeviceSelect) {
    filterDeviceSelect.addEventListener('change', () => {
      renderSubmissionsTable();
    });
  }

  const submissionsTbody = document.getElementById('submissionsTableBody');
  if (submissionsTbody) {
    submissionsTbody.addEventListener('click', (e) => {
      const chip = e.target.closest('.device-filter-chip');
      if (!chip || !filterDeviceSelect) return;
      const targetDeviceId = chip.dataset.deviceId || '';
      if (!targetDeviceId) return;
      filterDeviceSelect.value = filterDeviceSelect.value === targetDeviceId ? '' : targetDeviceId;
      renderSubmissionsTable();
    });
  }

  if (searchKeyword) {
    searchKeyword.addEventListener('input', () => {
      if (submissionsSubView === 'summary') {
        renderStudentSummaryTable();
      } else {
        renderSubmissionsTable();
      }
    });
  }

  if (btnRefresh) {
    btnRefresh.addEventListener('click', () => {
      refreshActiveSubmissionsView();
      loadBroadcastState();
    });
  }

  if (btnExportZip) {
    btnExportZip.addEventListener('click', () => {
      const selectedClass = filterSelect ? filterSelect.value : '';
      openExportZipModal({
        className: selectedClass,
        scope: currentTimeScope,
        date: filterDateInput?.value || getTodayDateString(),
        week: filterWeekInput?.value || getCurrentIsoWeekString(),
        startDate: filterStartDate?.value || getTodayDateString(),
        endDate: filterEndDate?.value || getTodayDateString()
      });
    });
  }

  if (btnBatchDelete) {
    btnBatchDelete.addEventListener('click', async () => {
      const selectedClass = filterSelect ? filterSelect.value : '';
      const keyword = (searchKeyword?.value || '').trim();
      const rangeLabel = document.getElementById('timeRangeBadge')?.textContent || '当前范围';
      const classLabel = selectedClass || '全部班级';
      const count = cachedSubmissions.length;
      if (count === 0) {
        alert('当前筛选范围内没有可清理的作业记录。');
        return;
      }

      const firstConfirm = confirm(
        `确定要批量清理以下范围内的作业记录和磁盘文件吗？\n\n` +
        `班级：${classLabel}\n` +
        `时间范围：${rangeLabel}\n` +
        (keyword ? `关键词：${keyword}\n` : '') +
        `\n此操作不可恢复！`
      );
      if (!firstConfirm) return;

      const secondConfirm = confirm(`再次确认：将永久删除【${classLabel} / ${rangeLabel}】下符合条件的作业文件，是否继续？`);
      if (!secondConfirm) return;

      try {
        const res = await fetch('/api/submissions/batch-delete', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            class_name: selectedClass,
            keyword,
            ...getTimeFilterParams()
          })
        });
        const json = await res.json();
        if (json.success) {
          alert(json.message || `已清理 ${json.deletedCount} 条作业记录`);
          loadSubmissions();
          loadBroadcastState();
        } else {
          alert(json.message || '批量清理失败');
        }
      } catch (err) {
        alert('批量清理请求失败，请检查网络');
      }
    });
  }

  if (btnCopyMissing) {
    btnCopyMissing.addEventListener('click', () => {
      if (currentMissingList.length === 0) {
        alert('当前班级已全员交齐！');
        return;
      }
      const text = `未交学号: ${currentMissingList.join(', ')}`;
      navigator.clipboard.writeText(text).then(() => {
        alert(`已成功复制到剪贴板：\n${text}`);
      }).catch(() => {
        alert(text);
      });
    });
  }

  if (btnToggleBroadcast) {
    btnToggleBroadcast.addEventListener('click', async () => {
      const selectedClass = filterSelect ? filterSelect.value : '';
      if (!selectedClass) return;

      const isBroadcastingThis = broadcastState.active && broadcastState.className === selectedClass;
      if (isBroadcastingThis) {
        await stopBroadcast();
      } else {
        await startBroadcast(selectedClass);
      }
    });
  }

  if (btnGlobalStopBroadcast) {
    btnGlobalStopBroadcast.addEventListener('click', stopBroadcast);
  }

  if (btnSwitchBroadcastClass) {
    btnSwitchBroadcastClass.addEventListener('click', () => {
      if (broadcastState.active && broadcastState.className && filterSelect) {
        filterSelect.value = broadcastState.className;
        loadSubmissions();
      }
    });
  }

  // Initial load
  initBatchRecheckButton();
  loadClassesForFilter().then(() => {
    loadSubmissions();
    loadBroadcastState();
  });
}

function gradingCourseMeta(x) {
  const name = String(x.name || '');
  const m = /^(六|七|八)年级[｜|\s]+(.*)$/.exec(name);
  if (m) {
    const number = +(m[2].match(/^第\s*(\d+)\s*课/)?.[1] || 0);
    return { ...x, group: m[1], label: m[2], number,
      ready: Boolean(String(x.prompt || '').trim() || x.reference_files?.length) };
  }
  return { ...x, group: /^[AB]\d{2}-/.test(name) ? '六' : '其他', label: name, number: 0, ready: true };
}
function currentGradingPreset() {
  const n = Number(document.getElementById('gradingCourseSelect')?.value);
  return Number.isSafeInteger(n) && n > 0 ? {id:n} : null;
}
function initInlineGradingCourse() {
  const toggle = document.getElementById('gradingCourseToggle');
  const panel = document.getElementById('gradingCourseInline');
  const grade = document.getElementById('gradingCourseGrade');
  const search = document.getElementById('gradingCourseSearch');
  const select = document.getElementById('gradingCourseSelect');
  const reset = document.getElementById('gradingCourseReset');
  const cls = document.getElementById('filterClassSelect');
  if (!toggle || !panel || !grade || !search || !select || !reset) return;
  function sync() {
    const option = select.selectedOptions[0];
    toggle.textContent = select.value && option ? '批改课次：'+option.textContent : '批改课次：自动识别';
    const compact = document.getElementById('compactCourse');
    if (compact) compact.textContent = select.value && option ? option.textContent : '逐份自动识别';
  }
  function render(keep = true) {
    const selected = keep ? select.value : "";
    const q = search.value.toLocaleLowerCase().replace(/\s+/g,'');
    const entries = cachedPresets.map(gradingCourseMeta).filter(p => p.group === grade.value &&
       (p.label.toLocaleLowerCase().replace(/\s+/g,'').includes(q) || String(p.number) === q))
       .sort((a,b)=>(a.number||99)-(b.number||99)||a.label.localeCompare(b.label,'zh-CN',{numeric:true}));
    select.replaceChildren(new Option('逐份自动识别',''),...entries.map(p=>{
      const opt=new Option(p.label + (p.ready?'':'（缺批改依据）'), String(p.id)); opt.disabled=!p.ready; return opt;
    }));
    select.value = entries.some(p=>p.ready && String(p.id)===selected) ? selected : '';
    sync();
  }
  function resetFilters(){grade.value=/^[六七八]/.exec(cls?.value||'')?.[0]||'六';search.value='';render(false);}
  cls?.addEventListener('change', resetFilters);
  toggle.addEventListener('click',async()=>{
    panel.hidden = !panel.hidden;
    toggle.setAttribute('aria-expanded',String(!panel.hidden));
    if (!panel.hidden && !cachedPresets.length) { await loadCheckSettingsPanel(); resetFilters(); }
    else if (!panel.hidden) { if(!currentGradingPreset())resetFilters(); else render(); }
  });
  grade.addEventListener('change',()=>{search.value='';render(false);});
  search.addEventListener('input',()=>render());
  select.addEventListener('change',sync);
  reset.addEventListener('click',()=>{render(false);panel.hidden=true;toggle.setAttribute('aria-expanded','false');});
}
function postFileGrade(url, preset, keepTeacherReview = false) {
  return fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({presetId:preset ? Number(preset.id) : null,keepTeacherReview})});
}

function initBatchRecheckButton() {
  const btnBatchRecheck = document.getElementById('btnBatchRecheck');
  if (!btnBatchRecheck) return;

  const defaultBtnHtml = btnBatchRecheck.innerHTML;
  initInlineGradingCourse();

  btnBatchRecheck.addEventListener('click', async () => {
    if (batchRecheckRunning) {
      batchRecheckAbort = true;
      btnBatchRecheck.textContent = '正在停止...';
      btnBatchRecheck.disabled = true;
      return;
    }

    const allFiltered = filteredBatchTargets.slice();
    if (allFiltered.length === 0) {
      alert('当前筛选范围内没有可批改的作业或学习单。');
      return;
    }

    const isFile = s => (s.record_type || 'file') !== 'classroom';
    const fileMode = allFiltered.some(isFile);
    const inScope = fileMode ? allFiltered.filter(isFile) : allFiltered;
    const targets = inScope.filter(s => s.check_source !== 'teacher');
    const teacherReviewedCount = inScope.length - targets.length;
    if (!targets.length) {
      alert('这批作业都已经人工评定，保留原评定，不做批量覆盖。');
      return;
    }
    let pickedPreset = null;
    if (fileMode) {
      pickedPreset = currentGradingPreset();
    } else if (!confirm('继续按各学习单自带的课次批改这 ' + targets.length + ' 份？' + (teacherReviewedCount ? ' 已人工评定的 '+teacherReviewedCount+' 份会跳过。' : ''))) {
      return;
    }

    batchRecheckRunning = true;
    batchRecheckAbort = false;
    let nextIdx = 0;
    let done = 0;
    let excellent = 0;
    let good = 0;
    let passed = 0;
    let needsRevision = 0;
    let pendingCount = 0;
    let skippedCount = 0;
    let aiCount = 0;
    let ruleCount = 0;
    let failedCount = 0;

    const updateProgressText = () => {
      if (!batchRecheckAbort) {
        btnBatchRecheck.textContent = `批改中 ${done}/${targets.length}（点击停止）`;
      }
    };
    updateProgressText();

    const worker = async () => {
      while (true) {
        if (batchRecheckAbort) return;
        const idx = nextIdx++;
        if (idx >= targets.length) return;
        const item = targets[idx];
        try {
          const url = (item.record_type || 'file') === 'classroom'
            ? `/api/classroom/batches/${Number(item.batch_id)}/students/${Number(item.student_no)}/recheck`
            : `/api/submissions/${item.id}/recheck`;
          const res = fileMode ? await postFileGrade(url, pickedPreset, true) : await fetch(url, { method: 'POST' });
          const json = await res.json();
          if (json.success && json.checkInfo) {
            const st = json.checkInfo.status;
            if (st === 'excellent') excellent += 1;
            else if (st === 'good') good += 1;
            else if (st === 'passed') passed += 1;
            else if (st === 'needs_revision') needsRevision += 1;
            else pendingCount += 1;
            if (json.checkInfo.source === 'ai') aiCount += 1;
            else ruleCount += 1;
          } else if (json.skipped) {
            skippedCount += 1;
          } else {
            failedCount += 1;
          }
        } catch (err) {
          failedCount += 1;
        } finally {
          done += 1;
          updateProgressText();
          if (done % 3 === 0) {
            loadSubmissions(true);
          }
        }
      }
    };

    try {
      const workerCount = Math.min(2, targets.length);
      await Promise.all(Array.from({ length: workerCount }, () => worker()));
    } finally {
      batchRecheckRunning = false;
      const wasAborted = batchRecheckAbort;
      batchRecheckAbort = false;
      btnBatchRecheck.innerHTML = defaultBtnHtml;
      btnBatchRecheck.disabled = false;
      await loadSubmissions(true);
      alert(
        `${wasAborted ? '已停止批量批改' : '批量批改完成'}（处理 ${done}/${targets.length} 份）\n\n` +
        `结果统计：优秀 ${excellent} 份 · 良好 ${good} 份 · 合格 ${passed} 份 · 待修改 ${needsRevision} 份 · 待核对 ${pendingCount} 份` +
        (failedCount ? ` · 失败 ${failedCount} 份` : '') + (skippedCount ? ` · 保留人工评定 ${skippedCount} 份` : '') +
        `\n执行方式：AI 评定 ${aiCount} 份 · 本地规则 ${ruleCount} 份`
      );
    }
  });
}

async function startBroadcast(className) {
  try {
    const res = await fetch('/api/broadcast/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        class_name: className,
        ...getTimeFilterParams()
      })
    });
    const json = await res.json();
    if (json.success) {
      await loadBroadcastState();
      renderBroadcastButtons();
    } else {
      alert(json.message || '开启广播失败');
    }
  } catch (err) {
    alert('开启广播请求失败，请检查网络');
  }
}

async function stopBroadcast() {
  try {
    const res = await fetch('/api/broadcast/stop', { method: 'POST' });
    const json = await res.json();
    if (json.success) {
      await loadBroadcastState();
      renderBroadcastButtons();
    } else {
      alert(json.message || '停止广播失败');
    }
  } catch (err) {
    alert('停止广播请求失败，请检查网络');
  }
}

async function loadBroadcastState() {
  try {
    const res = await fetch('/api/broadcast');
    const json = await res.json();
    if (json.success && json.data) {
      broadcastState = json.data;
      renderActiveBroadcastBar();
      renderBroadcastButtons();
    }
  } catch (e) {
    // Silent
  }
}

function renderActiveBroadcastBar() {
  const bar = document.getElementById('activeBroadcastBar');
  const textEl = document.getElementById('activeBroadcastText');
  const switchBtn = document.getElementById('btnSwitchBroadcastClass');
  const filterClass = document.getElementById('filterClassSelect')?.value || '';
  if (!bar) return;

  if (!broadcastState.active || !broadcastState.className) {
    bar.style.display = 'none';
    return;
  }

  bar.style.display = 'flex';
  const rangeNote = broadcastState.rangeLabel ? `（${broadcastState.rangeLabel}）` : '';
  textEl.textContent = `正在向所有学生端实时广播：【${broadcastState.className}】${rangeNote}未交学号（已交 ${broadcastState.submittedCount}/${broadcastState.totalCount}，未交 ${broadcastState.missingCount} 人）`;
  if (switchBtn) {
    switchBtn.style.display = filterClass === broadcastState.className ? 'none' : 'inline-flex';
  }
}

function renderBroadcastButtons() {
  const btn = document.getElementById('btnToggleBroadcast');
  const filterClass = document.getElementById('filterClassSelect')?.value || '';
  if (!btn || !filterClass) return;

  const isBroadcastingThis = broadcastState.active && broadcastState.className === filterClass;
  if (isBroadcastingThis) {
    btn.className = 'btn btn-danger btn-sm';
    btn.textContent = '停止广播';
  } else {
    btn.className = 'btn btn-warning btn-sm';
    btn.textContent = broadcastState.active
      ? `切换广播为【${filterClass}】`
      : '广播未交学号到学生端';
  }
}

function populateClassSelect(selectEl, classes) {
  if (!selectEl) return;
  const currentVal = selectEl.value;
  selectEl.innerHTML = '<option value="">全部班级</option>';

  const gradeGroups = {
    '六年级': [],
    '七年级': [],
    '八年级': [],
    '其他班级': []
  };

  classes.forEach(cls => {
    if (cls.name.startsWith('六年级')) {
      gradeGroups['六年级'].push(cls);
    } else if (cls.name.startsWith('七年级')) {
      gradeGroups['七年级'].push(cls);
    } else if (cls.name.startsWith('八年级')) {
      gradeGroups['八年级'].push(cls);
    } else {
      gradeGroups['其他班级'].push(cls);
    }
  });

  for (const [grade, items] of Object.entries(gradeGroups)) {
    if (items.length > 0) {
      const groupEl = document.createElement('optgroup');
      groupEl.label = `--- ${grade} (${items.length}个班) ---`;
      items.forEach(cls => {
        const opt = document.createElement('option');
        opt.value = cls.name;
        opt.textContent = `${cls.name} (${cls.roster_count || cls.max_student_no || 45}人)`;
        groupEl.appendChild(opt);
      });
      selectEl.appendChild(groupEl);
    }
  }

  if (currentVal && classes.some(c => c.name === currentVal)) {
    selectEl.value = currentVal;
  }
}

async function loadClassesForFilter() {
  const filterSelect = document.getElementById('filterClassSelect');
  if (!filterSelect) return;

  try {
    const res = await fetch('/api/classes');
    const json = await res.json();
    if (json.success && json.data) {
      cachedClasses = json.data;
      populateClassSelect(filterSelect, cachedClasses);
      populateClassSelect(document.getElementById('exportModalClass'), cachedClasses);
    }
  } catch (e) {
    console.error('加载班级筛选失败:', e);
  }
}

async function loadSubmissions(silent = false) {
  const filterSelect = document.getElementById('filterClassSelect');
  const selectedClass = filterSelect ? filterSelect.value : '';
  const tbody = document.getElementById('submissionsTableBody');
  const timeQs = buildTimeQueryString();
  if (!silent) updateCompactSubmissionSummary(selectedClass,true);
  if (!silent && tbody) {
    tbody.innerHTML = `
      <tr>
        <td colspan="9" style="text-align: center; color: var(--text-muted); padding: 30px;">
          正在加载作业数据...
        </td>
      </tr>
    `;
  }

  try {
    const reqs = [fetch(`/api/submissions?class_name=${encodeURIComponent(selectedClass)}&${timeQs}`)];
    if (selectedClass) {
      reqs.push(fetch(`/api/teacher/class-summary?class_name=${encodeURIComponent(selectedClass)}&${timeQs}`));
    }
    const responses = await Promise.all(reqs);
    const subJson = await responses[0].json();
    const sumJson = responses[1] ? await responses[1].json() : null;
    if ((filterSelect?.value || '') !== selectedClass || buildTimeQueryString() !== timeQs) return;

    currentClassSummary = (sumJson && sumJson.success) ? sumJson.data : null;

    const rangeBadge = document.getElementById('timeRangeBadge');
    if (rangeBadge && subJson.range && subJson.range.label) {
      rangeBadge.textContent = subJson.range.label;
    }

    if (subJson.success && subJson.data) {
      const nextSig = JSON.stringify({
        filter: selectedClass,
        time: timeQs,
        items: subJson.data.map(s => [s.id, s.updated_at, s.file_size, s.original_name, s.check_status, s.check_source, s.check_feedback, s.check_detail_parsed, s.check_detail, s.device_id]),
        missing: sumJson && sumJson.data ? sumJson.data.missingCount : -1
      });
      cachedSubmissions = subJson.data;
      if (!silent || nextSig !== lastSubmissionsSignature) {
        lastSubmissionsSignature = nextSig;
        populateDeviceFilterOptions(cachedSubmissions);
        renderSubmissionsTable();
      }
    }
  } catch (err) {
    if (!silent && tbody) {
      tbody.innerHTML = `
        <tr>
          <td colspan="9" style="text-align: center; color: var(--danger); padding: 30px;">
            加载作业列表失败，请重试
          </td>
        </tr>
      `;
    }
  }
}

function compactIsReview(item) {
  return item.check_status === 'pending' && Boolean(reviewDetail(item).reviewNeeded);
}
function compactReviewReason(item) {
  const detail = reviewDetail(item);
  const labels = {
    no_model: 'AI 渠道暂不可用', models_disagree: '两次判法不同',
    second_model_unavailable: '没有可用的第二模型', review_invalid: '模型未给出可核对结果',
    no_confirmation: '第二次仍拿不准', missing_lesson_basis: '未匹配到本课评分要求',
    unreadable_submission: '未能完整读取文件', missing_answer_key: '缺少本课答案',
    assignment_mismatch: '与所选课次不一致', lesson_not_identified: '无法确认是哪课',
    a13_color_needs_test: '请运行舞台确认气球是否破碎'
  };
  return labels[detail.reviewReason] || '现有信息不足';
}
function compactReviewHtml(item) {
  return compactIsReview(item) ? '<span class="submission-review-reason">' + escapeHtml(compactReviewReason(item)) + '</span>' : '';
}
function compactTimeHtml(value) {
  const date = formatDate(value);
  return '<time title="' + escapeHtml(date) + '">' + escapeHtml(currentTimeScope === 'today' ? date.slice(11,16) || date : date) + '</time>';
}
function updateCompactSubmissionSummary(filterClass, loading = false) {
  const byId = id => document.getElementById(id);
  const review = byId('compactReview');
  if (!review) return;
  byId('submissionsDetailView').classList.toggle('compact-one-class',!!filterClass);
  const validScope = !!filterClass || currentTimeScope === 'today';
  const rows = loading ? [] : cachedSubmissions;
  const needed = rows.filter(compactIsReview).length;
  const reviewOnly = byId('filterCheckStatusSelect').value === 'review_needed';
  review.disabled = loading || (!reviewOnly && (!needed || !validScope));
  review.textContent = reviewOnly ? '返回全部结果' : validScope && !loading ? '看 ' + needed + ' 份待核对' : '待核对';
  review.setAttribute('aria-pressed',String(reviewOnly));
  review.title = !validScope && !reviewOnly ? '请选择班级，或切回今天' : '';
  const countsByStudent = records => new Set(records.filter(r => r.student_no != null).map(r => r.class_name + '|' + r.student_no)).size;
  const total = currentClassSummary?.className === filterClass ? Number(currentClassSummary.totalCount) : 0;
  const done = rows.filter(r => ['excellent','good','passed','needs_revision','rejected'].includes(r.check_status));
  const submitted = countsByStudent(rows);
  byId('compactSubmitted').textContent = loading ? '…' : submitted + (total > 0 ? ' / ' + total : '') + ' 人';
  byId('compactProcessed').textContent = loading ? '…' : done.length + ' 份';
  const missing = byId('compactMissing');
  if (missing) {
    missing.hidden = !filterClass || loading;
    const count = byId('statUnsubmittedCount')?.textContent;
    if (count && count !== '-') missing.querySelector('summary').textContent = '未交 ' + count;
  }
}
function initCompactSubmissions() {
  const byId = id => document.getElementById(id);
  const scope = byId('compactScope'), review = byId('compactReview'), status = byId('filterCheckStatusSelect');
  const date = byId('timeScopeGroup'), range = byId('timeRangeBadge');
  if (!scope || !review || !status || !date || !range) return;
  const stage = byId('tabSubmissions');
  const menus = [...stage.querySelectorAll('.submission-pop')];
  for (const menu of menus) menu.addEventListener('toggle',() => {
    if (menu.open) menus.filter(other => other !== menu).forEach(other => { other.open = false; });
  });
  document.addEventListener('click',event => { menus.filter(m => !m.contains(event.target)).forEach(m => {m.open = false;}); });
  stage.addEventListener('keydown',event => {
    if (event.key !== 'Escape') return;
    const open = menus.find(menu => menu.open && menu.contains(event.target));
    if (open) { open.open = false; open.querySelector('summary').focus(); }
  });
  const syncScope = () => { scope.textContent = date.querySelector('.time-scope-btn.active')?.textContent || '时间范围'; };
  date.addEventListener('click',event => {
    const option = event.target.closest('[data-scope]');
    if (!option) return;
    syncScope();
    if (['today','week','all'].includes(option.dataset.scope)) date.closest('details').open = false;
  });
  byId('compactCourseEdit').addEventListener('click',() => { byId('gradingCourseToggle').click(); });
  byId('submissionFullColumns').addEventListener('change',event => {
    byId('submissionsDetailView').classList.toggle('compact-full-columns',event.target.checked);
  });
  let oldFilters = null;
  const secondaryIds = ['filterRecordTypeSelect','filterDeviceSelect','searchKeyword'];
  review.addEventListener('click',() => {
    if (status.value === 'review_needed') {
      for (const id of secondaryIds) if (oldFilters?.[id] != null) byId(id).value = oldFilters[id];
      status.value = oldFilters?.status || '';
      oldFilters = null;
    } else {
      oldFilters = Object.fromEntries(secondaryIds.map(id => [id,byId(id).value]));
      oldFilters.status = status.value;
      for (const id of secondaryIds) byId(id).value = '';
      status.value = 'review_needed';
    }
    status.dispatchEvent(new Event('change'));
  });
  byId('filterClassSelect').addEventListener('change',() => { oldFilters = null; });
  syncScope();
}

function reviewDetail(item) {
  if(item?.check_detail_parsed)return item.check_detail_parsed;
  try{return JSON.parse(item?.check_detail||'{}')||{};}catch{return {};}
}
function getCheckStatusMeta(status,detail) {
  if(status==='pending'&&detail?.reviewNeeded)return {label:'待核对',cls:'badge-check-pending'};
  const map = {
    excellent: { label: '优秀', cls: 'badge-check-excellent' },
    good: { label: '良好', cls: 'badge-check-good' },
    passed: { label: '合格', cls: 'badge-check-passed' },
    needs_revision: { label: '待修改', cls: 'badge-check-revision' },
    rejected: { label: '已打回', cls: 'badge-check-rejected' },
    pending: { label: '待检查', cls: 'badge-check-pending' }
  };
  return map[status] || map.pending;
}

function buildDeviceStats(submissions = []) {
  const map = new Map();
  let noDeviceCount = 0;

  for (const item of submissions) {
    const devId = String(item?.device_id || '').trim();
    if (!devId) {
      noDeviceCount += 1;
      continue;
    }
    let entry = map.get(devId);
    if (!entry) {
      entry = {
        deviceId: devId,
        shortId: devId.slice(0, 6).toUpperCase(),
        students: new Set(),
        submissionCount: 0,
        ips: new Set()
      };
      map.set(devId, entry);
    }
    entry.submissionCount += 1;
    entry.students.add(`${item.class_name || ''}__${item.student_no}`);
    if (item.ip_address) {
      entry.ips.add(String(item.ip_address));
    }
  }

  for (const entry of map.values()) {
    entry.studentCount = entry.students.size;
  }

  return { map, noDeviceCount };
}

function populateDeviceFilterOptions(submissions = []) {
  const select = document.getElementById('filterDeviceSelect');
  if (!select) return;

  const prevValue = select.value;
  const { map, noDeviceCount } = buildDeviceStats(submissions);
  const devices = Array.from(map.values()).sort((a, b) => {
    const aMulti = a.studentCount >= 2 ? 1 : 0;
    const bMulti = b.studentCount >= 2 ? 1 : 0;
    if (bMulti !== aMulti) return bMulti - aMulti;
    if (b.studentCount !== a.studentCount) return b.studentCount - a.studentCount;
    if (b.submissionCount !== a.submissionCount) return b.submissionCount - a.submissionCount;
    return a.shortId.localeCompare(b.shortId);
  });

  const repeatedDevices = devices.filter(d => d.submissionCount >= 2);
  const multiDevices = devices.filter(d => d.studentCount >= 2);
  const multiSubmissionTotal = multiDevices.reduce((sum, d) => sum + d.submissionCount, 0);

  const options = ['<option value="">全部设备码</option>'];
  if (repeatedDevices.length > 0) options.push(`<option value="__multi_submission__">同机多份（${repeatedDevices.length} 台）</option>`);
  if (multiDevices.length > 0) {
    options.push(`<option value="__multi_student__">多人共用设备 (${multiDevices.length}台·${multiSubmissionTotal}份)</option>`);
  }
  for (const dev of devices) {
    const label = `${dev.shortId} (${dev.studentCount}人·${dev.submissionCount}份)${dev.studentCount >= 2 ? ' [同机多交]' : ''}`;
    options.push(`<option value="${escapeHtml(dev.deviceId)}">${escapeHtml(label)}</option>`);
  }
  if (noDeviceCount > 0) {
    options.push(`<option value="__no_device__">无设备码 (${noDeviceCount}份)</option>`);
  }

  select.innerHTML = options.join('');
  const stillExists = Array.from(select.options).some(opt => opt.value === prevValue);
  select.value = stillExists ? prevValue : '';
}

function getCheckSourceLabel(source) {
  if (source === 'ai') return 'AI';
  if (source === 'teacher') return '教师';
  if (source === 'rule') return '规则';
  return '';
}

function renderSubmissionsTable() {
  const tbody = document.getElementById('submissionsTableBody');
  const keyword = (document.getElementById('searchKeyword')?.value || '').trim().toLowerCase();
  const filterClass = document.getElementById('filterClassSelect')?.value || '';
  const filterType = document.getElementById('filterRecordTypeSelect')?.value || '';
  const filterCheck = document.getElementById('filterCheckStatusSelect')?.value || '';
  const filterDevice = document.getElementById('filterDeviceSelect')?.value || '';
  const { map: deviceStatsMap } = buildDeviceStats(cachedSubmissions);

  let list = cachedSubmissions;
  if (filterType) {
    list = list.filter(item => (item.record_type || 'file') === filterType);
  }
  if (filterCheck) {
    if (filterCheck === 'needs_review') {
      list = list.filter(item => item.check_status === 'needs_revision' || item.check_status === 'rejected');
    } else {
      list = list.filter(item => filterCheck==='review_needed' ? (item.check_status==='pending'&&reviewDetail(item).reviewNeeded) : (item.check_status || 'pending') === filterCheck);
    }
  }
  if (filterDevice) {
    if (filterDevice === '__multi_submission__' || filterDevice === '__multi_student__') {
      list = list
        .filter(item => {
          const devId = String(item.device_id || '').trim();
          const counts=deviceStatsMap.get(devId);
          return devId && (filterDevice==='__multi_student__' ? counts?.studentCount : counts?.submissionCount) >= 2;
        })
        .sort((a, b) => {
          const devCmp = String(a.device_id || '').localeCompare(String(b.device_id || ''));
          if (devCmp !== 0) return devCmp;
          return String(a.updated_at || a.submitted_at || '').localeCompare(String(b.updated_at || b.submitted_at || ''));
        });
    } else if (filterDevice === '__no_device__') {
      list = list.filter(item => !String(item.device_id || '').trim());
    } else {
      list = list
        .filter(item => String(item.device_id || '').trim() === filterDevice)
        .sort((a, b) => String(a.updated_at || a.submitted_at || '').localeCompare(String(b.updated_at || b.submitted_at || '')));
    }
  }
  if (keyword) {
    list = list.filter(item => {
      const noMatch = String(item.student_no).includes(keyword);
      const nameMatch = (item.student_name || '').toLowerCase().includes(keyword);
      const fileMatch = (item.original_name || '').toLowerCase().includes(keyword);
      const deviceMatch = (item.device_id || '').toLowerCase().includes(keyword);
      const ipMatch = (item.ip_address || '').toLowerCase().includes(keyword);
      return noMatch || nameMatch || fileMatch || deviceMatch || ipMatch;
    });
  }

  if ((filterClass || currentTimeScope === 'today') && !filterDevice) {
    list = list.slice().sort((a,b) => Number(compactIsReview(b)) - Number(compactIsReview(a)));
  }

  // Only file submissions have numeric IDs for preview modal; batch recheck handles both files and classroom sheets
  filteredBatchTargets = list.slice();
  filteredSubmissionIds = list
    .filter(item => (item.record_type || 'file') !== 'classroom')
    .map(item => Number(item.id));

  const statCount = document.getElementById('statSubmittedCount');
  const statTotal = document.getElementById('statTotalStudents');
  const statUnsubmitted = document.getElementById('statUnsubmittedCount');
  const missingBox = document.getElementById('missingStudentsBox');
  const missingListEl = document.getElementById('missingStudentsList');
  const missingLabelEl = document.getElementById('missingClassLabel');

  const uniqueStudentCount = new Set(list.map(s => `${s.class_name}__${s.student_no}`)).size;
  if (statCount) {
    statCount.textContent = uniqueStudentCount !== list.length
      ? `${uniqueStudentCount} 人 / ${list.length} 份`
      : `${list.length} 份`;
  }

  if (filterClass) {
    let totalCount = 0;
    let missingDetails = [];

    if (currentClassSummary && currentClassSummary.className === filterClass) {
      totalCount = currentClassSummary.totalCount;
      missingDetails = currentClassSummary.missingDetails || [];
    } else {
      const clsInfo = cachedClasses.find(c => c.name === filterClass);
      const maxNo = clsInfo ? clsInfo.max_student_no : 45;
      totalCount = maxNo;
      const submittedSet = new Set(cachedSubmissions.map(s => Number(s.student_no)));
      for (let i = 1; i <= maxNo; i++) {
        if (!submittedSet.has(i)) {
          missingDetails.push({ student_no: i, student_name: '' });
        }
      }
    }

    currentMissingList = missingDetails.map(d => String(d.student_no).padStart(2, '0'));

    if (statTotal) statTotal.textContent = `${totalCount} 人`;
    if (statUnsubmitted) statUnsubmitted.textContent = `${missingDetails.length} 人`;

    if (missingBox) {
      missingBox.style.display = 'flex';
      missingLabelEl.textContent = `【${filterClass}】未交名单 (${missingDetails.length}人):`;
      if (missingDetails.length === 0) {
        missingListEl.textContent = '全员已交齐';
      } else {
        missingListEl.textContent = missingDetails
          .map(d => {
            const p = String(d.student_no).padStart(2, '0');
            return d.student_name ? `${p}号(${d.student_name})` : `${p}号`;
          })
          .join('、');
      }
      renderBroadcastButtons();
    }
  } else {
    if (statTotal) statTotal.textContent = '-';
    if (statUnsubmitted) statUnsubmitted.textContent = '-';
    if (missingBox) missingBox.style.display = 'none';
  }

  updateCompactSubmissionSummary(filterClass);

  if (!list || list.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="9" style="text-align: center; color: var(--text-muted); padding: 40px;">
          暂无符合条件的作业提交记录
        </td>
      </tr>
    `;
    return;
  }

  let html = '';
  list.forEach(item => {
    const paddedNo = String(item.student_no).padStart(2, '0');
    const isClassroom = (item.record_type || 'file') === 'classroom';
    if (isClassroom) {
      const rawDeviceId = String(item.device_id || '').trim();
      const shortDeviceId = rawDeviceId ? escapeHtml(rawDeviceId.slice(0, 6).toUpperCase()) : '';
      const deviceCell = shortDeviceId
        ? `<span class="badge badge-gray" title="${escapeHtml(rawDeviceId)}">${shortDeviceId}</span>`
        : '<span style="font-size:12px; color:var(--text-muted);">-</span>';
      const lessonTitle = escapeHtml(String(item.original_name || '').replace(/^\[课堂学习单\]\s*/, ''));
      const checkMeta = getCheckStatusMeta(item.check_status || 'pending',reviewDetail(item));
      html += `
        <tr>
          <td><span class="badge badge-blue">${escapeHtml(item.class_name)}</span></td>
          <td><strong>${paddedNo} 号</strong></td>
          <td>${item.student_name ? escapeHtml(item.student_name) : '<span style="color:var(--text-muted);">未署名</span>'}</td>
          <td>
            <div style="font-weight: 600; word-break: break-all; display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
              <span class="badge badge-gray">学习单</span>
              <span>${lessonTitle || '课堂学习单'}</span>
            </div>
          </td>
          <td><span style="font-size:12px; color:var(--text-muted);">-</span></td>
          <td class="grading-result-cell"><span class="badge ${checkMeta.cls}">${checkMeta.label}</span>${compactReviewHtml(item)}</td>
          <td style="font-size: 12.5px; color: var(--text-muted);">${compactTimeHtml(item.updated_at || item.submitted_at)}</td>
          <td>${deviceCell}</td>
          <td style="text-align: center; white-space: nowrap;">
            <button type="button" class="btn btn-outline btn-sm" onclick="openClassroomAttemptFromSubmissions(${Number(item.batch_id)}, ${Number(item.student_no)})" title="查看作答、AI点评与过程复盘">${compactIsReview(item) ? '核对' : '查看'}</button>
            <details class="submission-row-menu"><summary aria-label="学习单更多操作">···</summary>
            <button type="button" class="btn btn-outline btn-sm" style="margin-left: 4px;" onclick="recheckClassroomAttemptFromSubmissions(${Number(item.batch_id)}, ${Number(item.student_no)}, this)" title="立即触发 AI/规则批改">批改</button>
            <button type="button" class="btn btn-outline-danger btn-sm" style="margin-left: 4px;" onclick="deleteClassroomAttemptFromSubmissions(${Number(item.batch_id)}, ${Number(item.student_no)})" title="删除该生学习单记录">删除</button></details>
          </td>
        </tr>
      `;
      return;
    }

    const kindName = /\.(mp|sb3)$/i.test(item.original_name || '') ? '程序' : /\.docx?$/i.test(item.original_name || '') ? 'Word' : '文件';
    const safeNote = escapeHtml(item.note || '');
    const noteBadge = item.note ? `<span title="${safeNote}" class="badge badge-orange" style="margin-left: 4px; cursor:help;">备注</span>` : '';
    const checkMeta = getCheckStatusMeta(item.check_status || 'pending',reviewDetail(item));
    const rawDeviceId = String(item.device_id || '').trim();
    const shortDeviceId = rawDeviceId ? escapeHtml(rawDeviceId.slice(0, 6).toUpperCase()) : '';
    const devStat = rawDeviceId ? deviceStatsMap.get(rawDeviceId) : null;
    const isMultiDevice = Boolean(devStat && devStat.submissionCount >= 2);
    const isDeviceFilterActive = Boolean(rawDeviceId && filterDevice === rawDeviceId);
    const deviceTitle = rawDeviceId
      ? `浏览器设备标识: ${escapeHtml(rawDeviceId)}${devStat ? `（当前范围 ${devStat.studentCount} 人 · ${devStat.submissionCount} 份）` : ''}，点击按此设备筛选`
      : '';
    const deviceIpHtml = shortDeviceId
      ? `<button type="button" class="device-filter-chip${isMultiDevice ? ' is-multi' : ''}${isDeviceFilterActive ? ' is-active' : ''}" data-device-id="${escapeHtml(rawDeviceId)}" title="${deviceTitle}">${shortDeviceId}${isMultiDevice ? ` · ${devStat.submissionCount}份` : ''}</button><div style="font-size:11px; color:var(--text-muted); margin-top:2px;">${escapeHtml(item.ip_address || '-')}</div>`
      : `<span style="font-size:12px; color:var(--text-muted);">${escapeHtml(item.ip_address || '-')}</span>`;

    html += `
      <tr>
        <td><span class="badge badge-blue">${escapeHtml(item.class_name)}</span></td>
        <td><strong>${paddedNo} 号</strong></td>
        <td>${item.student_name ? escapeHtml(item.student_name) : '<span style="color:var(--text-muted);">未署名</span>'}</td>
        <td>
          <div style="font-weight: 600; word-break: break-all;">
            ${escapeHtml(item.original_name)} ${noteBadge}
          </div>
          <div class="submission-kind">${kindName}</div>
          ${item.note ? `<div style="font-size: 11px; color: var(--text-secondary); margin-top: 2px;">备注: ${safeNote}</div>` : ''}
        </td>
        <td><span class="badge badge-gray">${formatBytes(item.file_size)}</span></td>
        <td class="grading-result-cell"><span class="badge ${checkMeta.cls}">${checkMeta.label}</span>${compactReviewHtml(item)}</td>
        <td style="font-size: 12.5px; color: var(--text-muted);">${compactTimeHtml(item.updated_at || item.submitted_at)}</td>
        <td>${deviceIpHtml}</td>
        <td style="text-align: center; white-space: nowrap;">
          <button type="button" class="btn btn-outline btn-sm" onclick="openPreviewModal(${item.id})" title="在线预览并复核">${compactIsReview(item) ? '核对' : '查看'}</button>
          <details class="submission-row-menu"><summary aria-label="文件更多操作">···</summary>
          <button type="button" class="btn btn-outline btn-sm" style="margin-left: 4px;" onclick="recheckSingleSubmission(${item.id}, this)" title="立即触发 AI/自动批改">批改</button>
          <a href="/api/submissions/download/${item.id}" class="btn btn-outline btn-sm" style="margin-left: 4px;" download title="下载原文件">下载</a>
          <button type="button" class="btn btn-outline-danger btn-sm" style="margin-left: 4px;" onclick="deleteSubmissionItem(${item.id})" title="删除">删除</button></details>
        </td>
      </tr>
    `;
  });
  tbody.innerHTML = html;
}

async function recheckSingleSubmission(id, btnEl) {
  if (!id) return;
  const preset = currentGradingPreset();
  const origHtml = btnEl ? btnEl.innerHTML : '';
  if (btnEl) {
    btnEl.disabled = true;
    btnEl.textContent = '...';
  }
  try {
    const res = await postFileGrade(`/api/submissions/${id}/recheck`, preset, true);
    const json = await res.json();
    if (!json.success) {
      alert(json.message || '批改失败');
      return;
    }
    if (['passed', 'good', 'excellent'].includes(json.checkInfo?.status) && json.petSync && !json.petSync.unlocked && json.petSync.summary) {
      alert(`批改已完成，但${json.petSync.summary}`);
    }
    await loadSubmissions(true);
  } catch (err) {
    alert('批改请求失败，请检查网络');
  } finally {
    if (btnEl && btnEl.isConnected) {
      btnEl.disabled = false;
      btnEl.innerHTML = origHtml || '批改';
    }
  }
}

async function deleteSubmissionItem(id) {
  if (!confirm('确定要删除这条作业提交记录及对应文件吗？删除后不可恢复。')) return;
  try {
    const res = await fetch(`/api/submissions/${id}`, { method: 'DELETE' });
    const json = await res.json();
    if (json.success) {
      loadSubmissions();
      loadBroadcastState();
    } else {
      alert(json.message || '删除失败');
    }
  } catch (err) {
    alert('请求失败，请检查网络');
  }
}

function openClassroomAttemptFromSubmissions(batchId, studentNo) {
  if (!batchId || !studentNo) return;
  window.TeacherClassroom?.openStudentDetailForBatch?.(batchId, studentNo);
}

async function recheckClassroomAttemptFromSubmissions(batchId, studentNo, btnEl) {
  if (!batchId || !studentNo) return;
  const origHtml = btnEl ? btnEl.innerHTML : '';
  if (btnEl) {
    btnEl.disabled = true;
    btnEl.textContent = '...';
  }
  try {
    const res = await fetch(`/api/classroom/batches/${batchId}/students/${studentNo}/recheck`, { method: 'POST' });
    const json = await res.json();
    if (!json.success) {
      alert(json.message || '批改失败');
      return;
    }
    if (['passed', 'good', 'excellent'].includes(json.checkInfo?.status) && json.petSync && !json.petSync.unlocked && json.petSync.summary) {
      alert(`批改已完成，但${json.petSync.summary}`);
    }
    await loadSubmissions(true);
  } catch (err) {
    alert('批改请求失败，请检查网络');
  } finally {
    if (btnEl && btnEl.isConnected) {
      btnEl.disabled = false;
      btnEl.innerHTML = origHtml || '批改';
    }
  }
}

async function deleteClassroomAttemptFromSubmissions(batchId, studentNo) {
  if (!batchId || !studentNo) return;
  if (!confirm(`确定删除 ${String(studentNo).padStart(2, '0')} 号学生的本节课堂学习单提交记录吗？删除后不可恢复。`)) return;
  try {
    const res = await fetch(`/api/classroom/batches/${batchId}/students/${studentNo}`, { method: 'DELETE' });
    const json = await res.json();
    if (json.success) {
      refreshActiveSubmissionsView();
      loadBroadcastState();
    } else {
      alert(json.message || '删除失败');
    }
  } catch (err) {
    alert('请求失败，请检查网络');
  }
}


// 9. Homework Online Preview & Manual Review Modal
function gradingReviewSummary(first, second) {
  const text = v => typeof v === 'string' && v.trim() && !/\[object Object\]/.test(v) ? v.trim() : '';
  const words={met:"已看到",contradicted:"发现冲突",unknown:"没能确认",unclear:"没能确认",correct:"正确",wrong:"有误",partial:"部分符合",missing:"缺少作答"};
  const good = r => Boolean(r && typeof r === 'object' && !Array.isArray(r));
  const rows = v => Array.isArray(v) ? v.filter(good) : [];
  const key = r => String(r.id ?? r.itemId ?? r.point ?? "");
  const state = r => words[r?.status || r?.verdict] || '';
  const a = rows(first), b = rows(second), compared=[];
  for(const r of a){
    const rb=b.find(x=>key(x)===key(r));
    if(!rb||!state(r)||!state(rb)||state(r)===state(rb))continue;
    const title=text(r.point) || text(rb.point) || ('第'+key(r)+'项');
    compared.push(title.slice(0,70)+'：初判'+state(r)+'，复判'+state(rb));
  }
  if(compared.length)return compared.slice(0,2);
  const plain=[text(first),text(second)].filter(Boolean);
  if(plain.length)return Array.from(new Set(plain)).slice(0,2);
  const out=[...a,...b].filter(r=>state(r)&&state(r)!=="已看到"&&state(r)!=="正确").map(r=>text(r.detail)||text(r.comment)).filter(Boolean);
  return Array.from(new Set(out)).slice(0,2);
}

async function openPreviewModal(submissionId) {
  const modal = document.getElementById('previewModal');
  const stage = document.getElementById('previewContentStage');
  const msgEl = document.getElementById('previewActionMsg');
  if (!modal || !stage) return;

  currentPreviewSubmissionId = Number(submissionId);
  docxRenderSeq += 1;
  mpRenderSeq += 1;
  cleanupDocxPreviewObserver();
  cleanupMindPlusPreview();
  if (msgEl) msgEl.textContent = '';
  stage.innerHTML = '<div style="text-align:center; padding:40px; color:var(--text-muted);">正在解析作业内容...</div>';
  modal.classList.remove('hidden');

  const idx = filteredSubmissionIds.indexOf(currentPreviewSubmissionId);
  const btnPrev = document.getElementById('btnPreviewPrev');
  const btnNext = document.getElementById('btnPreviewNext');
  if (btnPrev) btnPrev.disabled = idx <= 0;
  if (btnNext) btnNext.disabled = idx < 0 || idx >= filteredSubmissionIds.length - 1;

  try {
    const res = await fetch(`/api/submissions/${currentPreviewSubmissionId}/preview`);
    const json = await res.json();
    if (!json.success || !json.data) {
      stage.innerHTML = `<div class="empty-state" style="color:var(--danger);"><p>${escapeHtml(json.message || '读取预览失败')}</p></div>`;
      return;
    }

    const sub = json.data.submission;
    const preview = json.data.preview;
    const paddedNo = String(sub.student_no).padStart(2, '0');
    const namePart = sub.student_name ? ` ${sub.student_name}` : '';

    document.getElementById('previewModalTitle').textContent = `${sub.class_name} ${paddedNo}号${namePart} - 作业预览`;
    document.getElementById('previewFileMeta').textContent = `${sub.original_name} (${formatBytes(sub.file_size)})`;
    document.getElementById('btnPreviewDownload').href = preview.downloadUrl || `/api/submissions/download/${sub.id}`;

    document.getElementById('previewStudentMeta').textContent = `${sub.class_name} · ${paddedNo}号${namePart}`;
    document.getElementById('previewSubmitMeta').textContent = `提交时间：${formatDate(sub.updated_at || sub.submitted_at)}${sub.note ? ` · 备注：${sub.note}` : ''}`;

    const meta = getCheckStatusMeta(sub.check_status || 'pending',reviewDetail(sub));
    const badgeEl = document.getElementById('previewCheckBadge');
    badgeEl.className = `badge ${meta.cls}`;
    badgeEl.textContent = `${meta.label}${sub.check_score ? ` (${sub.check_score}分)` : ''}`;

    document.getElementById('previewCheckFeedback').textContent = sub.check_feedback || '暂无检查评语';
    const detail = sub.check_detail_parsed;
    const detailParts = [];
    if (sub.device_id) detailParts.push(`设备ID：${String(sub.device_id).slice(0, 8).toUpperCase()}`);
    if (sub.check_source) detailParts.push(`检查方式：${getCheckSourceLabel(sub.check_source)}`);
    if (detail?.matchedPresetName) {
      const methodLabel = detail.matchMethod === 'pinned' ? '指定预设' : '自动识别';
      const confStr = (detail.matchConfidence && detail.matchMethod !== 'pinned') ? ` (${detail.matchConfidence}%)` : '';
      detailParts.push(`${methodLabel}课次：${detail.matchedPresetName}${confStr}`);
    } else if (detail?.matchMethod === 'none' && sub.check_status && sub.check_status !== 'pending') {
      detailParts.push('识别课次：未匹配预设（通用检查）');
    }
    if(detail?.reviewNeeded){
      const why={no_model:'AI 渠道暂不可用',models_disagree:'两次判法不同',second_model_unavailable:'没有可用的第二模型',review_invalid:'模型未给出可核对结果',no_confirmation:'第二模型仍拿不准',missing_lesson_basis:'本次未匹配到评分要求',unreadable_submission:'文件内容未能提取完整',missing_answer_key:'缺少本课答案',assignment_mismatch:'文件类型、年级或课号和所选课次不一致',lesson_not_identified:'未能认出这份作业的课次',a13_color_needs_test:'气球取色和参考素材不一致，请在舞台运行确认是否会破碎'};
      detailParts.push('待核对：'+(why[detail.reviewReason]||'现有信息不足'));
      detailParts.push(...gradingReviewSummary(detail.firstReview,detail.secondReview));
    }
    const excerpt=detail?.checks?.find(x=>x.quote)?.quote;
    if(excerpt)detailParts.push('作业摘录：'+excerpt);
    if (detail?.coveragePct !== undefined) detailParts.push(`参考结构匹配度：${detail.coveragePct}%`);
    if (detail?.overlapPct !== undefined) detailParts.push(`答案要点覆盖：${detail.overlapPct}%`);
    if (detail?.missingOpcodes?.length) detailParts.push(`缺失参考积木：${detail.missingOpcodes.join(', ')}`);
    const detailBox = document.getElementById('previewCheckDetailBox');
    detailBox.textContent = detailParts.join(' · ');
    detailBox.style.color = '';
    detailBox.style.fontWeight = '';

    document.getElementById('previewReviewFeedback').value = '';
    renderPreviewContentStage(preview);
  } catch (err) {
    stage.innerHTML = '<div class="empty-state" style="color:var(--danger);"><p>预览加载异常，请重试</p></div>';
  }
}

async function submitTeacherReview(status) {
  if (!currentPreviewSubmissionId) return;
  const feedback = (document.getElementById('previewReviewFeedback')?.value || '').trim();
  const msgEl = document.getElementById('previewActionMsg');
  if (msgEl) {
    msgEl.style.color = 'var(--text-muted)';
    msgEl.textContent = '⏳ 正在提交复核并同步宠物系统...';
  }

  try {
    const res = await fetch(`/api/submissions/${currentPreviewSubmissionId}/review`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status, feedback })
    });
    const json = await res.json();
    if (json.success) {
      if (msgEl) {
        if (['passed', 'good', 'excellent'].includes(status) && json.petSync && !json.petSync.unlocked && json.petSync.summary) {
          msgEl.style.color = 'var(--text-secondary)';
          msgEl.textContent = `复核已保存，但${json.petSync.summary}`;
        } else {
          msgEl.style.color = 'var(--success)';
          msgEl.textContent = json.message || '复核完成';
        }
      }
      await loadSubmissions(true);
      await openPreviewModal(currentPreviewSubmissionId);
    } else if (msgEl) {
      msgEl.style.color = 'var(--danger-ink)';
      msgEl.textContent = json.message || '操作失败';
    }
  } catch (err) {
    if (msgEl) {
      msgEl.style.color = 'var(--danger-ink)';
      msgEl.textContent = '请求失败，请检查网络';
    }
  }
}

async function recheckCurrentSubmission() {
  if (!currentPreviewSubmissionId) return;
  const submissionId = currentPreviewSubmissionId;
  const preset = currentGradingPreset();
  const msgEl = document.getElementById('previewActionMsg');
  const btnRecheck = document.getElementById('btnRecheckSubmission');
  if (btnRecheck) btnRecheck.disabled = true;
  if (msgEl) {
    msgEl.style.color = 'var(--text-muted)';
    msgEl.textContent = '正在执行 AI/自动批改...';
  }
  try {
    const res = await postFileGrade(`/api/submissions/${submissionId}/recheck`, preset, true);
    const json = await res.json();
    if (json.success) {
      await loadSubmissions(true);
      await openPreviewModal(currentPreviewSubmissionId);
      if (msgEl) {
        const info = json.checkInfo || {};
        const srcText = info.source === 'ai' ? 'AI 评定' : '本地规则';
        const meta = getCheckStatusMeta(info.status || json.data?.check_status || 'pending',info.detail);
        const scorePart = (info.score !== undefined && info.score !== null) ? ` (${info.score}分)` : '';
        msgEl.style.color = 'var(--success)';
        msgEl.textContent = `${srcText}完成：${meta.label}${scorePart}`;
      }
    } else if (msgEl) {
      msgEl.style.color = 'var(--danger-ink)';
      msgEl.textContent = json.message || '重新检查失败';
    }
  } catch (err) {
    if (msgEl) {
      msgEl.style.color = '#dc2626';
      msgEl.textContent = '请求失败';
    }
  } finally {
    if (btnRecheck) btnRecheck.disabled = false;
  }
}

function initPreviewModal() {
  const modal = document.getElementById('previewModal');
  if (!modal) return;
  const btnClose = document.getElementById('btnClosePreviewModal');
  const btnPrev = document.getElementById('btnPreviewPrev');
  const btnNext = document.getElementById('btnPreviewNext');
  const btnPassed = document.getElementById('btnReviewPassed');
  const btnGood = document.getElementById('btnReviewGood');
  const btnExcellent = document.getElementById('btnReviewExcellent');
  const btnRejected = document.getElementById('btnReviewRejected');
  const btnRecheck = document.getElementById('btnRecheckSubmission');

  const closeModal = () => {
    docxRenderSeq += 1;
    mpRenderSeq += 1;
    cleanupDocxPreviewObserver();
    cleanupMindPlusPreview();
    modal.classList.add('hidden');
  };
  if (btnClose) btnClose.addEventListener('click', closeModal);
  modal.addEventListener('click', (e) => {
    if (e.target === modal) closeModal();
  });
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !modal.classList.contains('hidden')) {
      closeModal();
    }
  });

  if (btnPrev) {
    btnPrev.addEventListener('click', () => {
      const idx = filteredSubmissionIds.indexOf(currentPreviewSubmissionId);
      if (idx > 0) openPreviewModal(filteredSubmissionIds[idx - 1]);
    });
  }
  if (btnNext) {
    btnNext.addEventListener('click', () => {
      const idx = filteredSubmissionIds.indexOf(currentPreviewSubmissionId);
      if (idx >= 0 && idx < filteredSubmissionIds.length - 1) openPreviewModal(filteredSubmissionIds[idx + 1]);
    });
  }

  if (btnPassed) btnPassed.addEventListener('click', () => submitTeacherReview('passed'));
  if (btnGood) btnGood.addEventListener('click', () => submitTeacherReview('good'));
  if (btnExcellent) btnExcellent.addEventListener('click', () => submitTeacherReview('excellent'));
  if (btnRejected) btnRejected.addEventListener('click', () => submitTeacherReview('rejected'));
  if (btnRecheck) btnRecheck.addEventListener('click', recheckCurrentSubmission);
}

