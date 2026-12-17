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

// 5. Classes & Roster Management
function initClassesManagement() {
  const form = document.getElementById('addClassForm');
  const rosterForm = document.getElementById('importRosterForm');
  const classesTbody = document.getElementById('classesTableBody');

  if (classesTbody) {
    classesTbody.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-action]');
      if (!btn) return;
      const action = btn.dataset.action;
      const id = Number(btn.dataset.id);
      const name = btn.dataset.name || '';
      const maxNo = Number(btn.dataset.max || 45);
      if (action === 'edit') {
        editClassMaxNo(id, name, maxNo);
      } else if (action === 'delete') {
        deleteClassItem(id, name);
      }
    });
  }

  if (rosterForm) {
    rosterForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fileInput = document.getElementById('rosterFileInput');
      const file = fileInput?.files?.[0];
      if (!file) {
        showRosterNotice('error', '请先选择 Excel 名单文件');
        return;
      }

      const btn = document.getElementById('btnImportRoster');
      const btnText = document.getElementById('btnImportRosterText');
      btn.disabled = true;
      btnText.textContent = '⏳ 正在解析导入...';

      try {
        const formData = new FormData();
        formData.append('file', file);
        const res = await fetch('/api/roster/import', {
          method: 'POST',
          body: formData
        });
        const json = await res.json();
        if (json.success) {
          showRosterNotice('success', escapeHtml(json.message));
          rosterForm.reset();
          loadClassesList();
          loadClassesForFilter();
        } else {
          showRosterNotice('error', escapeHtml(json.message || '导入失败'));
        }
      } catch (err) {
        showRosterNotice('error', '上传或导入请求失败');
      } finally {
        btn.disabled = false;
        btnText.textContent = '导入并更新内置名单';
      }
    });
  }

  if (form) {
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const name = (document.getElementById('newClassName').value || '').trim();
      const maxNo = parseInt(document.getElementById('newClassMaxNo').value, 10) || 45;

      if (!name) {
        showClassNotice('error', '请输入班级名称');
        return;
      }

      try {
        const res = await fetch('/api/classes', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name, max_student_no: maxNo })
        });
        const json = await res.json();
        if (json.success) {
          showClassNotice('success', `班级【${escapeHtml(name)}】添加成功`);
          form.reset();
          document.getElementById('newClassMaxNo').value = 45;
          loadClassesList();
          loadClassesForFilter();
        } else {
          showClassNotice('error', escapeHtml(json.message || '添加失败'));
        }
      } catch (err) {
        showClassNotice('error', '添加班级请求失败');
      }
    });
  }
}

function showRosterNotice(type, msg) {
  const el = document.getElementById('rosterNotice');
  if (!el) return;
  el.className = `notice notice-${type}`;
  el.innerHTML = msg;
  el.style.display = 'flex';
}

function showClassNotice(type, msg) {
  const el = document.getElementById('classNotice');
  if (!el) return;
  el.className = `notice notice-${type}`;
  el.innerHTML = msg;
  el.style.display = 'flex';
}

async function loadClassesList() {
  const tbody = document.getElementById('classesTableBody');
  if (!tbody) return;

  try {
    const res = await fetch('/api/classes');
    const json = await res.json();

    if (!json.success || !json.data || json.data.length === 0) {
      tbody.innerHTML = `
        <tr>
          <td colspan="6" style="text-align: center; color: var(--text-muted); padding: 40px;">
            暂无班级，请在上方导入名单或添加新班级
          </td>
        </tr>
      `;
      return;
    }

    cachedClasses = json.data;
    let html = '';
    cachedClasses.forEach((cls, idx) => {
      const rosterBadge = cls.roster_count > 0
        ? `<span class="badge badge-green">已导入 ${cls.roster_count} 人</span>`
        : `<span class="badge badge-gray">未导入姓名</span>`;
      const safeName = escapeHtml(cls.name);
      html += `
        <tr>
          <td>${idx + 1}</td>
          <td><strong>${safeName}</strong></td>
          <td>01 号 ~ ${String(cls.max_student_no).padStart(2, '0')} 号 (共 ${cls.max_student_no} 人)</td>
          <td>${rosterBadge}</td>
          <td style="font-size: 13px; color: var(--text-muted);">${escapeHtml(formatDate(cls.created_at))}</td>
          <td style="text-align: center;">
            <button type="button" class="btn btn-outline btn-sm" data-action="edit" data-id="${cls.id}" data-name="${safeName}" data-max="${cls.max_student_no}">改人数</button>
            <button type="button" class="btn btn-outline-danger btn-sm" style="margin-left: 4px;" data-action="delete" data-id="${cls.id}" data-name="${safeName}">删除</button>
          </td>
        </tr>
      `;
    });
    tbody.innerHTML = html;
  } catch (err) {
    tbody.innerHTML = `
      <tr>
        <td colspan="6" style="text-align: center; color: var(--danger); padding: 30px;">
          加载班级列表失败
        </td>
      </tr>
    `;
  }
}

async function editClassMaxNo(id, name, currentMax) {
  const input = prompt(`修改【${name}】的班级人数（学号上限，1~120）：`, String(currentMax));
  if (input === null) return;
  const maxNo = parseInt(input, 10);
  if (!maxNo || isNaN(maxNo) || maxNo < 1 || maxNo > 120) {
    alert('请输入 1 到 120 之间的有效人数');
    return;
  }
  try {
    const res = await fetch(`/api/classes/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ max_student_no: maxNo })
    });
    const json = await res.json();
    if (json.success) {
      loadClassesList();
      loadClassesForFilter();
    } else {
      alert(json.message || '修改失败');
    }
  } catch (err) {
    alert('网络异常');
  }
}

async function deleteClassItem(id, name) {
  if (!confirm(`确定要删除班级【${name}】吗？已提交的作业记录仍会保留。`)) return;
  try {
    const res = await fetch(`/api/classes/${id}`, { method: 'DELETE' });
    const json = await res.json();
    if (json.success) {
      loadClassesList();
      loadClassesForFilter();
    } else {
      alert(json.message || '删除班级失败');
    }
  } catch (err) {
    alert('网络异常');
  }
}

function showPasswordNotice(type, msg) {
  const el = document.getElementById('passwordNotice');
  if (!el) return;
  el.className = `notice notice-${type}`;
  el.textContent = msg;
  el.style.display = 'flex';
}

function initTeacherSecurity() {
  const logoutBtn = document.getElementById('btnTeacherLogout');
  if (logoutBtn) {
    logoutBtn.addEventListener('click', async () => {
      try {
        await nativeFetch('/api/teacher/logout', { method: 'POST' });
      } finally {
        window.location.replace('/teacher');
      }
    });
  }

  const pwdForm = document.getElementById('changePasswordForm');
  if (pwdForm) {
    pwdForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const oldPassword = document.getElementById('oldPasswordInput').value;
      const newPassword = document.getElementById('newPasswordInput').value;
      const confirmPassword = document.getElementById('confirmPasswordInput').value;

      if (newPassword.length < 4 || newPassword.length > 64) {
        showPasswordNotice('error', '新密码长度请设为 4 到 64 位');
        return;
      }
      if (newPassword !== confirmPassword) {
        showPasswordNotice('error', '两次输入的新密码不一致');
        return;
      }

      try {
        const res = await fetch('/api/teacher/change-password', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            old_password: oldPassword,
            new_password: newPassword
          })
        });
        const json = await res.json();
        if (json.success) {
          showPasswordNotice('success', '教师管理密码已修改，其他浏览器下次操作需重新登录。');
          pwdForm.reset();
        } else {
          showPasswordNotice('error', json.message || '修改失败');
        }
      } catch (err) {
        showPasswordNotice('error', '网络异常，修改失败');
      }
    });
  }
}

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

// 8. Auto-Check, Reference Presets & Anti-Abuse Settings Panel
function showCheckSettingsNotice(type, text) {
  const el = document.getElementById('checkSettingsNotice');
  if (!el) return;
  el.className = `notice notice-${type}`;
  el.textContent = text;
  el.style.display = 'flex';
}

function syncAutoCheckToggles(enabled) {
  const isOn = Boolean(enabled);
  const innerChk = document.getElementById('chkAutoCheckEnabled');
  const quickChk = document.getElementById('quickAutoCheckToggle');
  const quickWrap = document.getElementById('quickAutoCheckWrap');
  if (innerChk) innerChk.checked = isOn;
  if (quickChk) quickChk.checked = isOn;
  if (quickWrap) quickWrap.classList.toggle('is-active', isOn);
}

function syncSendPetEntryToggles(enabled) {
  const isOn = Boolean(enabled);
  const innerChk = document.getElementById('chkSendPetEntryOnPass');
  const quickChk = document.getElementById('quickSendPetEntryToggle');
  const quickWrap = document.getElementById('quickSendPetEntryWrap');
  if (innerChk) innerChk.checked = isOn;
  if (quickChk) quickChk.checked = isOn;
  if (quickWrap) quickWrap.classList.toggle('is-active', isOn);
}

function parseKeysCountLocal(rawText) {
  return String(rawText || '')
    .split(/[\r\n,;，；]+/)
    .map(s => s.trim())
    .filter(Boolean).length;
}

function getAiPoolSummaryLocal(chk = {}) {
  const list = Array.isArray(aiChannelsState) && aiChannelsState.length > 0
    ? aiChannelsState
    : (Array.isArray(chk.aiChannels) ? chk.aiChannels : []);
  let enabledChannels = 0;
  let totalKeys = 0;
  for (const ch of list) {
    if (!ch || ch.enabled === false) continue;
    const typedCount = parseKeysCountLocal(ch.apiKeysText);
    const keyCount = ch.clearKeys ? typedCount : (typedCount > 0 ? typedCount : (Number(ch.apiKeyCount) || 0));
    if (keyCount > 0) {
      enabledChannels += 1;
      totalKeys += keyCount;
    }
  }
  return { enabledChannels, totalKeys };
}

function updateAiPoolBadge() {
  const badge = document.getElementById('aiPoolSummaryBadge');
  if (!badge) return;
  const pool = getAiPoolSummaryLocal(checkSettingsState?.checkConfig || {});
  const cooling = Number(checkSettingsState?.checkConfig?.aiPoolSummary?.coolingDownCount) || 0;
  badge.className = pool.totalKeys > 0 ? 'badge badge-blue' : 'badge badge-gray';
  badge.textContent = `${pool.enabledChannels} 个渠道 · ${pool.totalKeys} 个 Key${cooling > 0 ? `（${cooling} 冷却中）` : ''}`;
}

function updateCheckSettingsSummaryPill() {
  const pill = document.getElementById('checkSettingsSummaryPill');
  if (!pill || !checkSettingsState) return;
  const chk = checkSettingsState.checkConfig || {};
  const g = checkSettingsState.uploadGuard || {};
  const compact = document.getElementById('compactCheckStatus');
  if (compact) {
    compact.dataset.on = String(Boolean(chk.enabled));
    compact.textContent = chk.enabled ? '自动批改已开启' : '自动批改已关闭';
  }
  const activePreset = cachedPresets.find(p => Number(p.id) === Number(chk.activePresetId));
  const checkStr = chk.enabled ? '自动检查:开' : '自动检查:关';
  const pool = getAiPoolSummaryLocal(chk);
  const aiStr = chk.aiEnabled
    ? `AI 轮询(${pool.enabledChannels}渠道/${pool.totalKeys}Key)`
    : '纯本地规则';
  const presetStr = activePreset
    ? `预设:${activePreset.name}(${(activePreset.reference_files || []).length}参考)`
    : (chk.autoMatchPreset !== false ? '自动识别课次' : '通用检查');
  const guardStr = `上限 ${g.maxFileSizeMB || 20}MB / ${g.maxFilesPerSubmit || 3}文件`;
  pill.className = chk.enabled ? 'badge badge-blue' : 'badge badge-gray';
  pill.textContent = `${checkStr} · ${aiStr} · ${presetStr} · ${guardStr}`;
}

function getPriorityMeta(priority) {
  const p = Math.max(1, Math.min(9, parseInt(priority, 10) || 1));
  if (p === 1) return { value: 1, label: '优先', cls: 'badge-green' };
  if (p === 2) return { value: 2, label: '次选', cls: 'badge-blue' };
  return { value: 3, label: '兜底', cls: 'badge-orange' };
}

function renderAiChannelsList() {
  const container = document.getElementById('aiChannelsList');
  if (!container) return;

  if (!Array.isArray(aiChannelsState) || aiChannelsState.length === 0) {
    container.innerHTML = `
      <div class="empty-state" style="grid-column: 1 / -1; border: 1px dashed var(--border-strong); border-radius: 10px; padding: 28px 16px;">
        <p style="color: var(--text-secondary); font-weight: 500;">暂未配置 AI 渠道</p>
        <p style="font-size: 12px; color: var(--text-muted); margin-top: 4px;">点击右上角「+ 添加渠道」，把免费渠道设为“优先”、付费渠道（如 DeepSeek）设为“兜底”，即可优先薅免费额度。</p>
      </div>
    `;
    updateAiPoolBadge();
    return;
  }

  container.innerHTML = aiChannelsState.map((ch, idx) => {
    const isGemini = ch.provider === 'gemini';
    const prio = getPriorityMeta(ch.priority);
    const savedCount = ch.clearKeys ? 0 : (Number(ch.apiKeyCount) || 0);
    const maskedPills = !ch.clearKeys && Array.isArray(ch.apiKeysMasked) && ch.apiKeysMasked.length > 0
      ? ch.apiKeysMasked.map(m => `<span class="ai-key-pill">${escapeHtml(m)}</span>`).join('')
      : '<span style="color:var(--text-muted);">暂无已保存 Key</span>';
    const keyPlaceholder = savedCount > 0
      ? `已保存 ${savedCount} 个 Key；留空则保持不变。如需替换或新增，请每行粘贴一个 Key`
      : '每行粘贴一个 API Key（或用英文逗号分隔），支持批量粘贴轮询';

    return `
      <div class="ai-channel-card${ch.enabled === false ? ' disabled' : ''}" data-channel-index="${idx}">
        <div class="ai-channel-card-head">
          <div style="display:flex; align-items:center; gap:7px; flex:1; min-width:0;">
            <input type="checkbox" class="ai-ch-enabled" data-idx="${idx}" ${ch.enabled !== false ? 'checked' : ''} title="启用或停用此渠道" style="accent-color:var(--accent); width:15px; height:15px;">
            <span class="badge ${prio.cls}">${prio.label}</span>
            <input type="text" class="form-input ai-ch-name" data-idx="${idx}" value="${escapeHtml(ch.name || '')}" placeholder="渠道名称（如：免费Gemini号池）" style="font-weight:600; padding:5px 9px;">
          </div>
          <div style="display:flex; gap:4px; flex-shrink:0;">
            <button type="button" class="btn btn-outline btn-sm ai-ch-up" data-idx="${idx}" ${idx === 0 ? 'disabled' : ''} title="上移" style="padding:5px 7px;">↑</button>
            <button type="button" class="btn btn-outline btn-sm ai-ch-down" data-idx="${idx}" ${idx === aiChannelsState.length - 1 ? 'disabled' : ''} title="下移" style="padding:5px 7px;">↓</button>
            <button type="button" class="btn btn-outline btn-sm ai-ch-test" data-idx="${idx}">测试</button>
            <button type="button" class="btn btn-outline-danger btn-sm ai-ch-delete" data-idx="${idx}">删除</button>
          </div>
        </div>

        <div class="ai-channel-fields">
          <div>
            <label class="form-label" style="font-size:11.5px; margin-bottom:3px;">接口类型</label>
            <select class="form-select ai-ch-provider" data-idx="${idx}" style="padding:5px 8px; font-size:12.5px;">
              <option value="openai_compatible" ${!isGemini ? 'selected' : ''}>OpenAI 兼容</option>
              <option value="gemini" ${isGemini ? 'selected' : ''}>Gemini 官方</option>
            </select>
          </div>
          <div>
            <label class="form-label" style="font-size:11.5px; margin-bottom:3px;">调用优先级</label>
            <select class="form-select ai-ch-priority" data-idx="${idx}" style="padding:5px 8px; font-size:12.5px;">
              <option value="1" ${prio.value === 1 ? 'selected' : ''}>1 - 优先（免费主力）</option>
              <option value="2" ${prio.value === 2 ? 'selected' : ''}>2 - 次选（免费备选）</option>
              <option value="3" ${prio.value === 3 ? 'selected' : ''}>3 - 兜底（付费保底）</option>
            </select>
          </div>
          <div>
            <label class="form-label" style="font-size:11.5px; margin-bottom:3px;">模型名称</label>
            <input type="text" class="form-input ai-ch-model" data-idx="${idx}" value="${escapeHtml(ch.model || '')}" placeholder="${isGemini ? 'gemini-2.5-flash' : 'gpt-4o-mini / deepseek-chat'}" style="padding:5px 8px; font-size:12.5px;">
          </div>
        </div>

        <div>
          <label class="form-label" style="font-size:11.5px; margin-bottom:3px;">接口地址 (Endpoint)</label>
          <input type="text" class="form-input ai-ch-endpoint" data-idx="${idx}" value="${escapeHtml(ch.endpoint || '')}" placeholder="${isGemini ? 'https://generativelanguage.googleapis.com/v1beta' : 'https://api.openai.com/v1'}" style="padding:5px 8px; font-size:12.5px;">
        </div>

        <div>
          <div class="ai-channel-keys-meta" style="margin-bottom:4px;">
            <span style="font-weight:600; color:var(--text-secondary);">API Keys（每行一个）</span>
            ${savedCount > 0 ? `<button type="button" class="btn-link-clear ai-ch-clear-keys" data-idx="${idx}">清空已存 (${savedCount})</button>` : ''}
          </div>
          <textarea class="form-input ai-ch-keys" data-idx="${idx}" rows="3" placeholder="${escapeHtml(keyPlaceholder)}" style="font-family: ui-monospace, Consolas, monospace; font-size:12px;">${escapeHtml(ch.apiKeysText || '')}</textarea>
          <div class="ai-key-pills" style="margin-top:6px;">${maskedPills}</div>
        </div>
      </div>
    `;
  }).join('');

  updateAiPoolBadge();
}

function collectAiChannelsPayload() {
  return (aiChannelsState || []).map((ch, idx) => ({
    id: ch.id || `ch_${Date.now()}_${idx + 1}`,
    name: ch.name || '',
    enabled: ch.enabled !== false,
    priority: Math.max(1, Math.min(9, parseInt(ch.priority, 10) || 1)),
    provider: ch.provider === 'gemini' ? 'gemini' : 'openai_compatible',
    endpoint: ch.endpoint || '',
    model: ch.model || '',
    apiKeysText: ch.apiKeysText || '',
    clearKeys: Boolean(ch.clearKeys)
  }));
}

function renderAiTestResults(data, fallbackMsg = '') {
  const box = document.getElementById('aiTestResultsBox');
  if (!box) return;
  const results = Array.isArray(data?.results) ? data.results : [];
  if (results.length === 0) {
    box.style.display = fallbackMsg ? 'flex' : 'none';
    box.innerHTML = fallbackMsg ? `<div style="font-size:12.5px; color:var(--danger);">${escapeHtml(fallbackMsg)}</div>` : '';
    return;
  }
  box.style.display = 'flex';
  box.innerHTML = `
    <div style="font-size:12px; font-weight:600; color:var(--text-secondary); margin-bottom:2px;">
      测试完成：共 ${data.total} 个 Key · 可用 ${data.okCount} 个 · 失败 ${data.failCount} 个
    </div>
    ${results.map(r => {
      const pm = getPriorityMeta(r.priority);
      return `
      <div class="ai-test-result-row">
        <div style="min-width:0;">
          <span class="badge ${pm.cls}" style="margin-right:6px;">${pm.label}</span>
          <strong>${escapeHtml(r.channelName)}</strong>
          <span style="color:var(--text-muted); margin-left:6px;">${escapeHtml(r.model)} · ${escapeHtml(r.keyMasked)}</span>
          ${r.error ? `<div style="color:var(--danger); font-size:11.5px; margin-top:2px;">${escapeHtml(r.error)}</div>` : ''}
        </div>
        <span class="badge ${r.ok ? 'badge-green' : 'badge-check-rejected'}">
          ${r.ok ? `可用 (${r.latencyMs}ms)` : '失败'}
        </span>
      </div>`;
    }).join('')}
  `;
}

async function runAiTestRequest(channelIndex = null, triggerBtn = null) {
  const origText = triggerBtn ? triggerBtn.textContent : '';
  if (triggerBtn) {
    triggerBtn.disabled = true;
    triggerBtn.textContent = '测试中...';
  }
  try {
    const payload = channelIndex !== null && aiChannelsState[channelIndex]
      ? { channel: collectAiChannelsPayload()[channelIndex] }
      : { aiChannels: collectAiChannelsPayload() };
    const res = await fetch('/api/check-settings/test-ai', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const json = await res.json();
    renderAiTestResults(json.data, json.success ? '' : json.message);
    showCheckSettingsNotice(json.success ? 'success' : 'error', json.message || (json.success ? '连通正常' : '测试失败'));
  } catch (err) {
    showCheckSettingsNotice('error', '测试请求失败');
  } finally {
    if (triggerBtn && triggerBtn.isConnected) {
      triggerBtn.disabled = false;
      triggerBtn.textContent = origText;
    }
  }
}

function fillLessonRubricInputs(value) {
  const s=String(value||'');
  const m=/^\s*【程序批改要求】\s*$/m.exec(s);
  const a=document.getElementById('lessonPromptInput'), b=document.getElementById('lessonProgramInput');
  if(a)a.value=m?s.slice(0,m.index).trim():s;
  if(b)b.value=m?s.slice(m.index+m[0].length).trim():'';
}
function readLessonRubricInputs() {
  const a=document.getElementById('lessonPromptInput')?.value?.trim()||'';
  const b=document.getElementById('lessonProgramInput')?.value?.trim()||'';
  return b ? a+'\n【程序批改要求】\n'+b : a;
}
function renderPresetSelectAndRefs() {
  const sel = document.getElementById('presetSelect');
  const refsBox = document.getElementById('refFilesList');
  const nameInput = document.getElementById('presetNameInput');
  const promptInput = document.getElementById('lessonPromptInput');
  const extInput = document.getElementById('lessonAllowedExts');
  if (!sel || !checkSettingsState) return;

  const chk = checkSettingsState.checkConfig || {};
  const activeId = chk.activePresetId ? String(chk.activePresetId) : '';
  const isAutoMode = !activeId && chk.autoMatchPreset !== false;
  sel.innerHTML =
    '<option value="__auto__">自动识别作业课次（推荐，跨年级免切换）</option>' +
    '<option value="">不使用预设（仅通用/自定义标准）</option>' +
    cachedPresets.map(p => `<option value="${p.id}">${escapeHtml(p.name)}（${(p.reference_files || []).length}个参考文件）</option>`).join('');
  sel.value = activeId || (isAutoMode ? '__auto__' : '');

  const activePreset = cachedPresets.find(p => String(p.id) === activeId) || null;
  if (activePreset) {
    if (nameInput) nameInput.value = activePreset.name || '';
    fillLessonRubricInputs(activePreset.prompt || '');
    if (extInput) extInput.value = activePreset.allowed_exts || '';
  } else if (isAutoMode) {
    if (nameInput) nameInput.value = '';
    fillLessonRubricInputs('');
    if (extInput) extInput.value = '';
  } else {
    if (nameInput) nameInput.value = '';
  }

  if (refsBox) {
    if (!activePreset && isAutoMode) {
      refsBox.innerHTML = '<span style="font-size:12px; color:var(--text-muted);">当前为「自动识别课次」模式：将按文件名与积木/文档内容自动匹配预设，未匹配到会留在待核对</span>';
    } else if (!activePreset) {
      refsBox.innerHTML = '<span style="font-size:12px; color:var(--text-muted);">请先填写课次名称并点击「存为预设」，或直接上传参考文件</span>';
    } else if (!activePreset.reference_files || activePreset.reference_files.length === 0) {
      refsBox.innerHTML = '<span style="font-size:12px; color:var(--text-muted);">当前预设暂无参考文件，可点击右上角上传参考 Word 或 .sb3/.mp 文件</span>';
    } else {
      refsBox.innerHTML = activePreset.reference_files.map(r => `
        <span class="ref-file-chip" title="${escapeHtml(r.originalName)} (${formatBytes(r.fileSize)})">
          <span>${escapeHtml(r.originalName)}</span>
          <button type="button" onclick="deletePresetReference(${activePreset.id}, '${escapeHtml(r.id)}')" title="移除此参考文件">×</button>
        </span>
      `).join('');
    }
  }
  updateCheckSettingsSummaryPill();
}

async function loadAiUsageSummary(){
  const node=document.getElementById('aiUsageSummary');
  if(!node)return;
  try{
    const j=await (await fetch('/api/check-settings/ai-usage?days=7')).json();
    if(!j.success)throw Error();
    const label={worksheet:'学习单',upload:'文件作业',legacy:'旧版批改',grading:'批改',connection_test:'连接测试'};
    const fmt=(v)=>v==null?'未返回':Number(v).toLocaleString('zh-CN');
    if(!j.data.length){node.textContent='暂无新调用记录。过去的批改用量无法补录。';return;}
    const cols=['日期','渠道','模型','用途','调用 / 失败','无用量','输入','输出','总计'];
    node.innerHTML='<table><thead><tr>'+cols.map(k=>'<th>'+k+'</th>').join('')+'</tr></thead><tbody>'+j.data.map(x=>'<tr>'+[x.day,x.channel,x.model,label[x.purpose]||x.purpose,x.calls+' / '+x.failures,x.calls-x.measured,fmt(x.input),fmt(x.output),fmt(x.total)].map(v=>'<td style="white-space:nowrap;padding:4px 10px">'+escapeHtml(String(v??''))+'</td>').join('')+'</tr>').join('')+'</tbody></table>';
  }catch{node.textContent='暂时无法读取用量。';}
}

async function loadCheckSettingsPanel() {
  try {
    const res = await fetch('/api/check-settings');
    const json = await res.json();
    if (!json.success || !json.data) return;

    checkSettingsState = json.data;
    cachedPresets = Array.isArray(json.data.presets) ? json.data.presets : [];

    const chk = json.data.checkConfig || {};
    const g = json.data.uploadGuard || {};

    syncAutoCheckToggles(Boolean(chk.enabled));
    const autoUnlockChk = document.getElementById('chkAutoUnlockPet');
    if (autoUnlockChk) autoUnlockChk.checked = Boolean(chk.autoUnlockPet);
    syncSendPetEntryToggles(Boolean(chk.sendPetEntryOnPass));
    const promptInput = document.getElementById('lessonPromptInput');
    fillLessonRubricInputs(chk.lessonPrompt || '');
    const lessonExts = document.getElementById('lessonAllowedExts');
    if (lessonExts) lessonExts.value = chk.allowedExts || '';

    const gMaxSize = document.getElementById('guardMaxSizeMB');
    if (gMaxSize) gMaxSize.value = g.maxFileSizeMB || 20;
    const gMaxFiles = document.getElementById('guardMaxFiles');
    if (gMaxFiles) gMaxFiles.value = g.maxFilesPerSubmit || 3;
    const gMaxPerDay = document.getElementById('guardMaxPerDay');
    if (gMaxPerDay) gMaxPerDay.value = g.maxSubmitsPerDay ?? 5;
    const gCooldown = document.getElementById('guardCooldownSec');
    if (gCooldown) gCooldown.value = g.cooldownSeconds ?? 15;
    const gExts = document.getElementById('guardAllowedExts');
    if (gExts) gExts.value = g.allowedExts || '';

    const use=document.getElementById('aiUsageDetails');
    if(use){
      use.ontoggle=()=>{if(use.open)loadAiUsageSummary();};
      if(use.open)loadAiUsageSummary();
    }
    const chkAi = document.getElementById('chkAiEnabled');
    if (chkAi) chkAi.checked = Boolean(chk.aiEnabled);

    aiChannelsState = (Array.isArray(chk.aiChannels) ? chk.aiChannels : []).map(ch => ({
      ...ch,
      apiKeysText: '',
      clearKeys: false
    }));
    renderAiChannelsList();
    renderPresetSelectAndRefs();
  } catch (err) {
    console.error('加载检查设置失败:', err);
  }
}

async function saveCheckSettingsPanel(silent = false) {
  const selEl = document.getElementById('presetSelect');
  const selVal = selEl ? selEl.value : '__auto__';
  const payload = {
    checkConfig: {
      enabled: Boolean(document.getElementById('chkAutoCheckEnabled')?.checked),
      autoUnlockPet: Boolean(document.getElementById('chkAutoUnlockPet')?.checked),
      sendPetEntryOnPass: Boolean(document.getElementById('chkSendPetEntryOnPass')?.checked),
      antiCopyEnabled: document.getElementById('chkAntiCopyEnabled')?.checked !== false,
      autoMatchPreset: selVal === '__auto__',
      activePresetId: (selVal && selVal !== '__auto__') ? Number(selVal) : null,
      lessonPrompt: readLessonRubricInputs(),
      allowedExts: document.getElementById('lessonAllowedExts')?.value || '',
      aiEnabled: Boolean(document.getElementById('chkAiEnabled')?.checked),
      aiChannels: collectAiChannelsPayload()
    },
    uploadGuard: {
      maxFileSizeMB: Number(document.getElementById('guardMaxSizeMB')?.value) || 20,
      maxFilesPerSubmit: Number(document.getElementById('guardMaxFiles')?.value) || 3,
      maxSubmitsPerDay: Number(document.getElementById('guardMaxPerDay')?.value) ?? 5,
      cooldownSeconds: Number(document.getElementById('guardCooldownSec')?.value) ?? 15,
      allowedExts: document.getElementById('guardAllowedExts')?.value || ''
    }
  };

  try {
    const res = await fetch('/api/check-settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const json = await res.json();
    if (json.success) {
      await loadCheckSettingsPanel();
      if (!silent) showCheckSettingsNotice('success', '检查策略、AI 轮询池与限制设置已保存生效');
    } else if (!silent) {
      showCheckSettingsNotice('error', json.message || '保存失败');
    }
  } catch (err) {
    if (!silent) showCheckSettingsNotice('error', '保存设置请求失败');
  }
}

async function deletePresetReference(presetId, refId) {
  try {
    const res = await fetch(`/api/lesson-presets/${presetId}/references/${encodeURIComponent(refId)}`, {
      method: 'DELETE'
    });
    const json = await res.json();
    if (json.success) {
      await loadCheckSettingsPanel();
      showCheckSettingsNotice('success', '已移除参考答案文件');
    }
  } catch (err) {
    showCheckSettingsNotice('error', '移除参考文件失败');
  }
}

function initCheckSettingsPanel() {
  const quickToggle = document.getElementById('quickAutoCheckToggle');
  const quickSendPetEntryToggle = document.getElementById('quickSendPetEntryToggle');
  const chkAutoCheck = document.getElementById('chkAutoCheckEnabled');
  const chkSendPetEntry = document.getElementById('chkSendPetEntryOnPass');
  const chkAiEnabled = document.getElementById('chkAiEnabled');
  const presetSelect = document.getElementById('presetSelect');
  const btnSavePreset = document.getElementById('btnSavePreset');
  const btnDeletePreset = document.getElementById('btnDeletePreset');
  const btnUploadRefFiles = document.getElementById('btnUploadRefFiles');
  const refFileInput = document.getElementById('refFileInput');
  const btnSaveSettings = document.getElementById('btnSaveCheckSettings');
  const btnAddAiChannel = document.getElementById('btnAddAiChannel');
  const btnTestAllAi = document.getElementById('btnTestAllAi');
  const aiChannelsList = document.getElementById('aiChannelsList');

  if (quickToggle) {
    quickToggle.addEventListener('change', async () => {
      const enabled = quickToggle.checked;
      syncAutoCheckToggles(!enabled);
      try {
        const body={checkConfig:{enabled,...(enabled?{activePresetId:null,autoMatchPreset:true}:{})}};
        const res=await fetch('/api/check-settings',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
        const j=await res.json();
        if(!j.success)throw Error(j.message||'保存失败');
        await loadCheckSettingsPanel();
      } catch { alert('自动批改设置未保存，请重试。'); await loadCheckSettingsPanel(); }
    });
  }

  if (quickSendPetEntryToggle) {
    quickSendPetEntryToggle.addEventListener('change', async () => {
      const enabled = quickSendPetEntryToggle.checked;
      syncSendPetEntryToggles(enabled);
      if (checkSettingsState?.checkConfig) {
        checkSettingsState.checkConfig.sendPetEntryOnPass = enabled;
      }
      await saveCheckSettingsPanel(true);
    });
  }

  if (chkAutoCheck) {
    chkAutoCheck.addEventListener('change', async () => {
      const enabled = chkAutoCheck.checked;
      if (enabled && presetSelect) presetSelect.value = '__auto__';
      syncAutoCheckToggles(enabled);
      if (checkSettingsState?.checkConfig) {
        checkSettingsState.checkConfig.enabled = enabled;
      }
      updateCheckSettingsSummaryPill();
    });
  }

  if (chkSendPetEntry) {
    chkSendPetEntry.addEventListener('change', () => {
      const enabled = chkSendPetEntry.checked;
      syncSendPetEntryToggles(enabled);
      if (checkSettingsState?.checkConfig) {
        checkSettingsState.checkConfig.sendPetEntryOnPass = enabled;
      }
    });
  }

  if (chkAiEnabled) {
    chkAiEnabled.addEventListener('change', () => {
      if (checkSettingsState?.checkConfig) {
        checkSettingsState.checkConfig.aiEnabled = chkAiEnabled.checked;
      }
      updateCheckSettingsSummaryPill();
    });
  }

  if (btnAddAiChannel) {
    btnAddAiChannel.addEventListener('click', () => {
      const nextNum = aiChannelsState.length + 1;
      aiChannelsState.push({
        id: `ch_${Date.now()}_${nextNum}`,
        name: `渠道 ${nextNum}`,
        enabled: true,
        priority: 1,
        provider: 'openai_compatible',
        endpoint: '',
        model: 'gpt-4o-mini',
        apiKeyCount: 0,
        apiKeysMasked: [],
        apiKeysText: '',
        clearKeys: false
      });
      renderAiChannelsList();
      updateCheckSettingsSummaryPill();
    });
  }

  if (btnTestAllAi) {
    btnTestAllAi.addEventListener('click', () => runAiTestRequest(null, btnTestAllAi));
  }

  if (aiChannelsList) {
    aiChannelsList.addEventListener('input', (e) => {
      const idx = Number(e.target.dataset.idx);
      if (Number.isNaN(idx) || !aiChannelsState[idx]) return;
      const ch = aiChannelsState[idx];
      if (e.target.classList.contains('ai-ch-name')) ch.name = e.target.value;
      else if (e.target.classList.contains('ai-ch-model')) ch.model = e.target.value;
      else if (e.target.classList.contains('ai-ch-endpoint')) ch.endpoint = e.target.value;
      else if (e.target.classList.contains('ai-ch-keys')) {
        ch.apiKeysText = e.target.value;
        updateAiPoolBadge();
        updateCheckSettingsSummaryPill();
      }
    });

    aiChannelsList.addEventListener('change', (e) => {
      const idx = Number(e.target.dataset.idx);
      if (Number.isNaN(idx) || !aiChannelsState[idx]) return;
      const ch = aiChannelsState[idx];
      if (e.target.classList.contains('ai-ch-enabled')) {
        ch.enabled = e.target.checked;
        renderAiChannelsList();
        updateCheckSettingsSummaryPill();
      } else if (e.target.classList.contains('ai-ch-priority')) {
        ch.priority = Math.max(1, Math.min(9, parseInt(e.target.value, 10) || 1));
        renderAiChannelsList();
      } else if (e.target.classList.contains('ai-ch-provider')) {
        ch.provider = e.target.value === 'gemini' ? 'gemini' : 'openai_compatible';
        if (ch.provider === 'gemini') {
          if (!ch.endpoint) ch.endpoint = 'https://generativelanguage.googleapis.com/v1beta';
          if (!ch.model || ch.model === 'gpt-4o-mini') ch.model = 'gemini-2.5-flash';
        } else {
          if (ch.endpoint === 'https://generativelanguage.googleapis.com/v1beta') ch.endpoint = '';
          if (!ch.model || ch.model === 'gemini-2.5-flash') ch.model = 'gpt-4o-mini';
        }
        renderAiChannelsList();
      }
    });

    aiChannelsList.addEventListener('click', (e) => {
      const btn = e.target.closest('button');
      if (!btn) return;
      const idx = Number(btn.dataset.idx);
      if (Number.isNaN(idx) || !aiChannelsState[idx]) return;

      if (btn.classList.contains('ai-ch-up')) {
        if (idx > 0) {
          const tmp = aiChannelsState[idx - 1];
          aiChannelsState[idx - 1] = aiChannelsState[idx];
          aiChannelsState[idx] = tmp;
          renderAiChannelsList();
        }
      } else if (btn.classList.contains('ai-ch-down')) {
        if (idx < aiChannelsState.length - 1) {
          const tmp = aiChannelsState[idx + 1];
          aiChannelsState[idx + 1] = aiChannelsState[idx];
          aiChannelsState[idx] = tmp;
          renderAiChannelsList();
        }
      } else if (btn.classList.contains('ai-ch-delete')) {
        aiChannelsState.splice(idx, 1);
        renderAiChannelsList();
        updateCheckSettingsSummaryPill();
      } else if (btn.classList.contains('ai-ch-clear-keys')) {
        aiChannelsState[idx].clearKeys = true;
        aiChannelsState[idx].apiKeyCount = 0;
        aiChannelsState[idx].apiKeysMasked = [];
        renderAiChannelsList();
        updateCheckSettingsSummaryPill();
      } else if (btn.classList.contains('ai-ch-test')) {
        runAiTestRequest(idx, btn);
      }
    });
  }

  if (presetSelect) {
    presetSelect.addEventListener('change', async () => {
      const val = presetSelect.value;
      const isAuto = val === '__auto__';
      const id = (val && !isAuto) ? val : '';
      if (checkSettingsState?.checkConfig) {
        checkSettingsState.checkConfig.activePresetId = id ? Number(id) : null;
        checkSettingsState.checkConfig.autoMatchPreset = isAuto;
      }
      const p = cachedPresets.find(item => String(item.id) === String(id));
      if (p) {
        document.getElementById('presetNameInput').value = p.name || '';
        fillLessonRubricInputs(p.prompt || '');
        document.getElementById('lessonAllowedExts').value = p.allowed_exts || '';
      } else if (isAuto) {
        document.getElementById('presetNameInput').value = '';
        fillLessonRubricInputs('');
        document.getElementById('lessonAllowedExts').value = '';
        if (checkSettingsState?.checkConfig) {
          checkSettingsState.checkConfig.lessonPrompt = '';
          checkSettingsState.checkConfig.allowedExts = '';
        }
      } else {
        document.getElementById('presetNameInput').value = '';
      }
      renderPresetSelectAndRefs();
      await saveCheckSettingsPanel(true);
      showCheckSettingsNotice(
        'success',
        p
          ? `已切换到预设「${p.name}」`
          : (isAuto ? '已切换为「自动识别作业课次」模式' : '已切换为通用/自定义检查标准')
      );
    });
  }

  if (btnSavePreset) {
    btnSavePreset.addEventListener('click', async () => {
      const name = (document.getElementById('presetNameInput').value || '').trim();
      if (!name) {
        showCheckSettingsNotice('error', '请先填写课次预设名称');
        return;
      }
      const rawSel = document.getElementById('presetSelect').value;
      const curId = (rawSel && rawSel !== '__auto__') ? rawSel : null;
      const matchingByName = cachedPresets.find(p => p.name === name);
      const targetId = (curId && cachedPresets.find(p => String(p.id) === String(curId))?.name === name)
        ? Number(curId)
        : (matchingByName ? matchingByName.id : null);

      try {
        const res = await fetch('/api/lesson-presets', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            id: targetId,
            name,
            prompt: readLessonRubricInputs(),
            allowed_exts: document.getElementById('lessonAllowedExts').value,
            activate: true
          })
        });
        const json = await res.json();
        if (json.success) {
          await loadCheckSettingsPanel();
          showCheckSettingsNotice('success', `已保存并启用课次预设「${json.data.name}」`);
        } else {
          showCheckSettingsNotice('error', json.message || '保存预设失败');
        }
      } catch (err) {
        showCheckSettingsNotice('error', '保存预设请求失败');
      }
    });
  }

  if (btnDeletePreset) {
    btnDeletePreset.addEventListener('click', async () => {
      const id = document.getElementById('presetSelect').value;
      if (!id || id === '__auto__') {
        showCheckSettingsNotice('error', '请先选择要删除的具体课次预设');
        return;
      }
      if (!confirm('确定删除当前选中的课次预设及其参考文件吗？')) return;
      try {
        const res = await fetch(`/api/lesson-presets/${id}`, { method: 'DELETE' });
        const json = await res.json();
        if (json.success) {
          await loadCheckSettingsPanel();
          showCheckSettingsNotice('success', '已删除课次预设');
        }
      } catch (err) {
        showCheckSettingsNotice('error', '删除预设失败');
      }
    });
  }

  if (btnUploadRefFiles && refFileInput) {
    btnUploadRefFiles.addEventListener('click', () => {
      refFileInput.click();
    });
    refFileInput.addEventListener('change', async () => {
      if (!refFileInput.files || refFileInput.files.length === 0) return;
      let presetId = document.getElementById('presetSelect').value;
      if (!presetId || presetId === '__auto__') {
        const autoName = (document.getElementById('presetNameInput').value || '').trim() || `课堂预设_${getTodayDateString()}`;
        const createRes = await fetch('/api/lesson-presets', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: autoName,
            prompt: readLessonRubricInputs(),
            allowed_exts: document.getElementById('lessonAllowedExts').value,
            activate: true
          })
        });
        const createJson = await createRes.json();
        if (!createJson.success) {
          showCheckSettingsNotice('error', createJson.message || '自动创建预设失败');
          refFileInput.value = '';
          return;
        }
        presetId = String(createJson.data.id);
      }

      const fd = new FormData();
      for (const f of Array.from(refFileInput.files)) {
        fd.append('files', f);
      }
      try {
        const res = await fetch(`/api/lesson-presets/${presetId}/references`, {
          method: 'POST',
          body: fd
        });
        const json = await res.json();
        if (json.success) {
          await loadCheckSettingsPanel();
          showCheckSettingsNotice('success', json.message || '参考答案上传成功');
        } else {
          showCheckSettingsNotice('error', json.message || '上传参考文件失败');
        }
      } catch (err) {
        showCheckSettingsNotice('error', '上传参考文件请求失败');
      } finally {
        refFileInput.value = '';
      }
    });
  }

  if (btnSaveSettings) {
    btnSaveSettings.addEventListener('click', () => saveCheckSettingsPanel(false));
  }

  loadCheckSettingsPanel();
}

// 9. Homework Online Preview & Manual Review Modal
function cleanupDocxPreviewObserver() {
  if (docxResizeObserver) {
    docxResizeObserver.disconnect();
    docxResizeObserver = null;
  }
}

function cleanupMindPlusPreview() {
  if (activeMpScaffolding) {
    try {
      activeMpScaffolding.vm.stopAll();
      activeMpScaffolding.vm.clear();
      if (typeof activeMpScaffolding.vm.quit === 'function') {
        activeMpScaffolding.vm.quit();
      } else if (activeMpScaffolding.vm.runtime && typeof activeMpScaffolding.vm.runtime.quit === 'function') {
        activeMpScaffolding.vm.runtime.quit();
      }
    } catch (e) {}
    try {
      const ctx = activeMpScaffolding.audioEngine && activeMpScaffolding.audioEngine.audioContext;
      if (ctx && ctx.state !== 'closed' && typeof ctx.close === 'function') {
        ctx.close();
      }
    } catch (e) {}
    try {
      if (activeMpScaffolding._root) {
        activeMpScaffolding._root.remove();
      }
    } catch (e) {}
    activeMpScaffolding = null;
  }
  while (activeMpBlobUrls.length > 0) {
    const url = activeMpBlobUrls.pop();
    try {
      URL.revokeObjectURL(url);
    } catch (e) {}
  }
}

function buildMindPlusFallbackHtml(preview, noticeText = '') {
  const spritesText = (preview.sprites || []).map(s => `${escapeHtml(s.name)}(${s.blockCount})`).join('、') || '无';
  const opcodesHtml = (preview.topOpcodes || []).slice(0, 40).map(o =>
    `<span class="mp-opcode-chip">${escapeHtml(o.opcode)} ×${o.count}</span>`
  ).join('');
  const snippetsHtml = (preview.codeSnippets || []).map(c => `
    <div style="margin-top:10px;">
      <div style="font-size:12px; font-weight:600; color:var(--text-secondary); margin-bottom:4px;">${escapeHtml(c.filename)}</div>
      <pre class="code-preview-pre" style="max-height:32vh;">${escapeHtml(c.content)}</pre>
    </div>
  `).join('');
  const noticeHtml = noticeText
    ? `<div class="badge badge-blue" style="align-self:flex-start;">${escapeHtml(noticeText)}</div>`
    : '';
  return `
    <div style="display:flex; flex-direction:column; gap:10px;">
      ${noticeHtml}
      <div class="mp-stats-grid">
        <div class="mp-stat-pill">
          <div style="font-size:11px; color:var(--text-muted);">总积木数</div>
          <div style="font-size:18px; font-weight:600; color:var(--text-primary);">${preview.blockCount || 0}</div>
        </div>
        <div class="mp-stat-pill">
          <div style="font-size:11px; color:var(--text-muted);">积木种类</div>
          <div style="font-size:18px; font-weight:600; color:var(--text-primary);">${(preview.topOpcodes || []).length}</div>
        </div>
        <div class="mp-stat-pill">
          <div style="font-size:11px; color:var(--text-muted);">变量/列表</div>
          <div style="font-size:18px; font-weight:600; color:var(--text-primary);">${(preview.variables || []).length}</div>
        </div>
      </div>
      <div style="background:#fff; border:1px solid var(--border); border-radius:10px; padding:10px 12px; font-size:13px;">
        <div><strong>角色/设备：</strong>${spritesText}</div>
        ${preview.variables?.length ? `<div style="margin-top:4px;"><strong>变量清单：</strong>${escapeHtml(preview.variables.join('、'))}</div>` : ''}
        ${preview.stringLiterals?.length ? `<div style="margin-top:4px; color:var(--text-muted);"><strong>参数与文本：</strong>${escapeHtml(preview.stringLiterals.slice(0, 20).join(' | '))}</div>` : ''}
      </div>
      ${opcodesHtml ? `
        <div style="background:#fff; border:1px solid var(--border); border-radius:10px; padding:10px 12px;">
          <div style="font-size:12px; font-weight:600; margin-bottom:6px;">积木指令分布</div>
          <div class="mp-opcode-list">${opcodesHtml}</div>
        </div>
      ` : ''}
      ${snippetsHtml}
    </div>
  `;
}

function getAssetImageMime(filename) {
  const lower = String(filename || '').toLowerCase();
  if (lower.endsWith('.svg')) return 'image/svg+xml';
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.gif')) return 'image/gif';
  if (lower.endsWith('.webp')) return 'image/webp';
  return 'application/octet-stream';
}

async function parseMindPlusArchive(rawUrl) {
  const sep = rawUrl.includes('?') ? '&' : '?';
  const res = await fetch(`${rawUrl}${sep}t=${Date.now()}`, { credentials: 'same-origin' });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  const buffer = await res.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  const isZip = bytes.length >= 2 && bytes[0] === 0x50 && bytes[1] === 0x4b;
  if (!isZip) {
    return null;
  }

  const zip = await window.JSZip.loadAsync(buffer);
  const projectEntry = zip.file('project.json')
    || Object.values(zip.files).find((f) => !f.dir && f.name.toLowerCase().endsWith('/project.json'));
  if (!projectEntry) {
    return null;
  }

  const rawJson = JSON.parse(await projectEntry.async('string'));
  let sb3Project = null;
  if (rawJson?.page0 && Array.isArray(rawJson.page0.targets)) {
    sb3Project = {
      targets: rawJson.page0.targets,
      monitors: rawJson.page0.monitors || [],
      extensions: rawJson.page0.extensions || [],
      meta: rawJson.page0.meta || { semver: '3.0.0' }
    };
  } else if (Array.isArray(rawJson?.targets)) {
    sb3Project = rawJson;
  } else {
    return null;
  }

  const prefix = projectEntry.name.includes('/')
    ? projectEntry.name.slice(0, projectEntry.name.lastIndexOf('/') + 1)
    : '';

  const findZipEntry = (assetName) => {
    if (!assetName) return null;
    return zip.file(prefix + assetName)
      || zip.file(assetName)
      || Object.values(zip.files).find((f) => !f.dir && f.name.split('/').pop() === assetName);
  };

  const targetThumbnails = [];
  for (const target of sb3Project.targets) {
    let thumbUrl = '';
    const costumes = Array.isArray(target?.costumes) ? target.costumes : [];
    const costume = costumes[target.currentCostume || 0] || costumes[0];
    if (costume) {
      const assetFile = costume.md5ext || (costume.assetId && costume.dataFormat ? `${costume.assetId}.${costume.dataFormat}` : '');
      const assetEntry = findZipEntry(assetFile);
      if (assetEntry) {
        const assetBytes = await assetEntry.async('uint8array');
        const blob = new Blob([assetBytes], { type: getAssetImageMime(assetFile) });
        thumbUrl = URL.createObjectURL(blob);
        activeMpBlobUrls.push(thumbUrl);
      }
    }
    targetThumbnails.push(thumbUrl);
  }

  const sb3Zip = new window.JSZip();
  sb3Zip.file('project.json', JSON.stringify(sb3Project));
  for (const entry of Object.values(zip.files)) {
    if (entry.dir || entry.name === projectEntry.name) continue;
    const relName = prefix && entry.name.startsWith(prefix)
      ? entry.name.slice(prefix.length)
      : entry.name.split('/').pop();
    if (!relName || relName.toLowerCase() === 'project.json') continue;
    sb3Zip.file(relName, await entry.async('uint8array'));
  }

  const sb3Buffer = await sb3Zip.generateAsync({ type: 'arraybuffer' });
  return { sb3Project, sb3Buffer, targetThumbnails };
}

function getTopLevelBlockIds(target) {
  const blocks = target?.blocks && typeof target.blocks === 'object' ? target.blocks : {};
  return Object.keys(blocks).filter((id) => {
    const blk = blocks[id];
    return blk && typeof blk === 'object' && !Array.isArray(blk) && blk.topLevel && !blk.shadow;
  });
}

function normalizeBlocksForScratchblocks(blocks) {
  const normalized = {};
  for (const [id, blk] of Object.entries(blocks || {})) {
    if (!blk || typeof blk !== 'object' || Array.isArray(blk)) {
      normalized[id] = blk;
      continue;
    }
    const copy = { ...blk };
    if (copy.opcode === 'control_if_else_special') {
      copy.opcode = (copy.inputs && copy.inputs.SUBSTACK2) ? 'control_if_else' : 'control_if';
    }
    if (copy.inputs && typeof copy.inputs === 'object') {
      const cleanInputs = {};
      for (const [key, val] of Object.entries(copy.inputs)) {
        if (Array.isArray(val)) {
          if (val[1] === null || val[1] === undefined) continue;
          if (val[0] === 3 && typeof val[1] === 'string' && (val[2] === null || val[2] === undefined)) {
            cleanInputs[key] = [2, val[1]];
            continue;
          }
        }
        cleanInputs[key] = val;
      }
      copy.inputs = cleanInputs;
    }
    normalized[id] = copy;
  }
  return normalized;
}

function renderMindPlusSpriteBlocks(target, blocksHostEl) {
  if (!blocksHostEl) return;
  blocksHostEl.innerHTML = '';

  const rawBlocks = target?.blocks && typeof target.blocks === 'object' ? target.blocks : {};
  const topIds = getTopLevelBlockIds(target);
  if (topIds.length === 0) {
    blocksHostEl.innerHTML = '<div class="mp-blocks-empty">该角色/舞台未编写积木脚本</div>';
    return;
  }

  const blocks = normalizeBlocksForScratchblocks(rawBlocks);

  for (const id of topIds) {
    const blk = blocks[id];
    let scriptText = '';
    try {
      if (window.parseSB3Blocks && typeof window.parseSB3Blocks.toScratchblocks === 'function') {
        scriptText = window.parseSB3Blocks.toScratchblocks(id, blocks, 'zh-cn', { tab: '  ' });
      }
    } catch (e) {
      scriptText = '';
    }
    if (!scriptText || !scriptText.trim()) {
      scriptText = `[${blk?.opcode || '扩展积木'}] :: extension`;
    }

    const card = document.createElement('div');
    card.className = 'mp-script-card';
    try {
      if (window.scratchblocks && typeof window.scratchblocks.parse === 'function' && typeof window.scratchblocks.render === 'function') {
        const doc = window.scratchblocks.parse(scriptText, { languages: ['zh_cn', 'en'] });
        const svg = window.scratchblocks.render(doc, { style: 'scratch3', scale: 0.78 });
        card.appendChild(svg);
      } else {
        const pre = document.createElement('pre');
        pre.className = 'code-preview-pre';
        pre.textContent = scriptText;
        card.appendChild(pre);
      }
    } catch (e) {
      const pre = document.createElement('pre');
      pre.className = 'code-preview-pre';
      pre.textContent = scriptText;
      card.appendChild(pre);
    }
    blocksHostEl.appendChild(card);
  }
}

async function renderMindPlusInteractivePreview(preview, stage, seq) {
  if (!window.JSZip || !preview.rawUrl || preview.isValid === false) {
    stage.innerHTML = buildMindPlusFallbackHtml(preview, preview.error || '');
    return;
  }

  stage.innerHTML = '<div class="docx-rich-loading">正在解析 Mind+ 工程并准备舞台...</div>';

  let archive = null;
  try {
    archive = await parseMindPlusArchive(preview.rawUrl);
  } catch (err) {
    if (seq !== mpRenderSeq) return;
    stage.innerHTML = buildMindPlusFallbackHtml(preview, '工程文件读取失败，已切换为指令摘要视图');
    return;
  }

  if (seq !== mpRenderSeq) {
    cleanupMindPlusPreview();
    return;
  }

  if (!archive || !archive.sb3Project) {
    stage.innerHTML = buildMindPlusFallbackHtml(preview);
    return;
  }

  const targets = archive.sb3Project.targets || [];
  let selectedTargetIdx = targets.findIndex((t) => getTopLevelBlockIds(t).length > 0);
  if (selectedTargetIdx < 0) selectedTargetIdx = 0;

  const spriteChipsHtml = targets.map((t, idx) => {
    const scriptCount = getTopLevelBlockIds(t).length;
    const thumb = archive.targetThumbnails[idx];
    const thumbHtml = thumb
      ? `<img src="${escapeHtml(thumb)}" class="mp-sprite-thumb" alt="">`
      : `<span class="mp-sprite-thumb mp-sprite-thumb-placeholder">${t.isStage ? '舞台' : '角色'}</span>`;
    const label = t.isStage ? '舞台' : (t.name || `角色${idx + 1}`);
    return `
      <button type="button" class="mp-sprite-chip${idx === selectedTargetIdx ? ' active' : ''}" data-target-idx="${idx}">
        ${thumbHtml}
        <span>${escapeHtml(label)}</span>
        <span class="mp-sprite-count">${scriptCount}</span>
      </button>
    `;
  }).join('');

  const snippetsHtml = (preview.codeSnippets || []).map(c => `
    <div style="margin-top:8px;">
      <div style="font-size:12px; font-weight:600; color:var(--text-secondary); margin-bottom:4px;">${escapeHtml(c.filename)}</div>
      <pre class="code-preview-pre" style="max-height:26vh;">${escapeHtml(c.content)}</pre>
    </div>
  `).join('');

  const footerMetaHtml = (preview.variables?.length || snippetsHtml)
    ? `
      <div class="mp-blocks-footer">
        ${preview.variables?.length ? `<div style="font-size:12px; color:var(--text-secondary);"><strong>变量/列表：</strong>${escapeHtml(preview.variables.join('、'))}</div>` : ''}
        ${snippetsHtml}
      </div>
    `
    : '';

  stage.innerHTML = `
    <div class="mp-interactive-wrap">
      <div class="mp-preview-tabs">
        <button type="button" class="mp-tab-btn active" data-mp-tab="stage">运行效果</button>
        <button type="button" class="mp-tab-btn" data-mp-tab="blocks">积木脚本 (${preview.blockCount || 0})</button>
      </div>
      <div class="mp-panel-stage">
        <div class="mp-stage-toolbar">
          <div style="display:flex; align-items:center; gap:8px;">
            <button type="button" class="btn btn-outline btn-sm" id="btnMpGreenFlag">绿旗运行</button>
            <button type="button" class="btn btn-outline btn-sm" id="btnMpStopAll">停止</button>
          </div>
          <span class="mp-stage-hint">点击绿旗开始试玩，支持键盘与鼠标操作</span>
        </div>
        <div class="mp-stage-frame">
          <div class="mp-stage-mount"></div>
        </div>
        <div class="mp-stage-notice hidden"></div>
      </div>
      <div class="mp-panel-blocks hidden">
        <div class="mp-sprite-strip">${spriteChipsHtml}</div>
        <div class="mp-blocks-canvas"></div>
        ${footerMetaHtml}
      </div>
    </div>
  `;

  const tabBtns = stage.querySelectorAll('.mp-tab-btn');
  const stagePanel = stage.querySelector('.mp-panel-stage');
  const blocksPanel = stage.querySelector('.mp-panel-blocks');
  const stageMountEl = stage.querySelector('.mp-stage-mount');
  const stageNoticeEl = stage.querySelector('.mp-stage-notice');
  const blocksCanvasEl = stage.querySelector('.mp-blocks-canvas');
  const btnGreenFlag = stage.querySelector('#btnMpGreenFlag');
  const btnStopAll = stage.querySelector('#btnMpStopAll');

  let blocksRenderedOnce = false;
  const ensureBlocksRendered = () => {
    if (!blocksRenderedOnce && targets[selectedTargetIdx]) {
      renderMindPlusSpriteBlocks(targets[selectedTargetIdx], blocksCanvasEl);
      blocksRenderedOnce = true;
    }
  };

  tabBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      const targetTab = btn.dataset.mpTab;
      tabBtns.forEach((b) => b.classList.toggle('active', b === btn));
      if (targetTab === 'blocks') {
        stagePanel.classList.add('hidden');
        blocksPanel.classList.remove('hidden');
        ensureBlocksRendered();
      } else {
        blocksPanel.classList.add('hidden');
        stagePanel.classList.remove('hidden');
        if (activeMpScaffolding && typeof activeMpScaffolding.relayout === 'function') {
          activeMpScaffolding.relayout();
        }
      }
    });
  });

  stage.querySelectorAll('.mp-sprite-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      const nextIdx = Number(chip.dataset.targetIdx);
      if (Number.isNaN(nextIdx) || !targets[nextIdx]) return;
      selectedTargetIdx = nextIdx;
      stage.querySelectorAll('.mp-sprite-chip').forEach((c) => c.classList.toggle('active', c === chip));
      renderMindPlusSpriteBlocks(targets[selectedTargetIdx], blocksCanvasEl);
      blocksRenderedOnce = true;
    });
  });

  if (!window.Scaffolding || typeof window.Scaffolding.Scaffolding !== 'function') {
    if (stageNoticeEl) {
      stageNoticeEl.textContent = '舞台运行引擎未加载，请切换到「积木脚本」查看学生脚本。';
      stageNoticeEl.classList.remove('hidden');
    }
    return;
  }

  try {
    const scaffolding = new window.Scaffolding.Scaffolding();
    scaffolding.width = 480;
    scaffolding.height = 360;
    scaffolding.resizeMode = 'preserve-ratio';
    scaffolding.editableLists = false;
    scaffolding.usePackagedRuntime = false;

    const guardActive = (fn) => function (...args) {
      if (!this._root || !this._root.isConnected || !this._root.offsetParent) return;
      return fn.apply(this, args);
    };
    if (typeof scaffolding._onkeydown === 'function') scaffolding._onkeydown = guardActive(scaffolding._onkeydown);
    if (typeof scaffolding._onkeyup === 'function') scaffolding._onkeyup = guardActive(scaffolding._onkeyup);
    if (typeof scaffolding._onmousemove === 'function') scaffolding._onmousemove = guardActive(scaffolding._onmousemove);
    if (typeof scaffolding._onmouseup === 'function') scaffolding._onmouseup = guardActive(scaffolding._onmouseup);
    if (typeof scaffolding._onresize === 'function') scaffolding._onresize = guardActive(scaffolding._onresize);

    scaffolding.setup();
    scaffolding.appendTo(stageMountEl);
    activeMpScaffolding = scaffolding;

    await scaffolding.loadProject(archive.sb3Buffer);
    if (seq !== mpRenderSeq) {
      cleanupMindPlusPreview();
      return;
    }

    if (typeof scaffolding.relayout === 'function') {
      scaffolding.relayout();
    }

    stageMountEl.addEventListener('mousedown', () => {
      if (document.activeElement && document.activeElement !== document.body && typeof document.activeElement.blur === 'function') {
        document.activeElement.blur();
      }
    });

    if (btnGreenFlag) {
      btnGreenFlag.addEventListener('click', () => {
        btnGreenFlag.blur();
        if (activeMpScaffolding) activeMpScaffolding.greenFlag();
      });
    }
    if (btnStopAll) {
      btnStopAll.addEventListener('click', () => {
        btnStopAll.blur();
        if (activeMpScaffolding) activeMpScaffolding.stopAll();
      });
    }
  } catch (err) {
    if (seq !== mpRenderSeq) return;
    cleanupMindPlusPreview();
    if (stageNoticeEl) {
      stageNoticeEl.textContent = '该工程包含网页暂不支持运行的扩展或格式，请点击上方「积木脚本」查看完整脚本。';
      stageNoticeEl.classList.remove('hidden');
    }
  }
}

function buildDocxFallbackHtml(preview, noticeText = '') {
  const parasHtml = (preview.paragraphs || []).map(p => `<p>${escapeHtml(p)}</p>`).join('');
  const tablesHtml = (preview.tables || []).map(rows => `
    <table class="preview-data-table">
      ${rows.map(r => `<tr>${r.map(c => `<td>${escapeHtml(c)}</td>`).join('')}</tr>`).join('')}
    </table>
  `).join('');
  const noticeHtml = noticeText
    ? `<div class="badge badge-blue" style="margin-bottom:10px; display:inline-block;">${escapeHtml(noticeText)}</div>`
    : '';
  const mediaNote = preview.mediaCount
    ? `<div class="badge badge-blue" style="margin-bottom:10px; display:inline-block;">文档内嵌图片 ${preview.mediaCount} 张（如需查看图片细节可下载原文档）</div>`
    : '';
  return `
    <div class="docx-preview-box">
      ${noticeHtml}
      ${mediaNote}
      ${parasHtml || '<p style="color:var(--text-muted);">（未提取到正文段落）</p>'}
      ${tablesHtml}
    </div>
  `;
}

function fitDocxToViewport(viewportEl, scaleBoxEl, renderHostEl) {
  if (!viewportEl || !scaleBoxEl || !renderHostEl || !viewportEl.isConnected) return;

  renderHostEl.style.transform = 'none';
  renderHostEl.style.width = 'max-content';
  scaleBoxEl.style.width = 'auto';
  scaleBoxEl.style.height = 'auto';

  let naturalWidth = renderHostEl.scrollWidth || renderHostEl.offsetWidth || 0;
  renderHostEl.querySelectorAll('section.docx-paper, section').forEach((sec) => {
    if (sec.offsetWidth > naturalWidth) naturalWidth = sec.offsetWidth;
  });
  const naturalHeight = renderHostEl.scrollHeight || renderHostEl.offsetHeight || 0;
  if (!naturalWidth || !naturalHeight) return;

  const availableWidth = Math.max(200, viewportEl.clientWidth - 24);
  const scale = naturalWidth > availableWidth ? (availableWidth / naturalWidth) : 1;

  scaleBoxEl.style.width = `${Math.ceil(naturalWidth * scale)}px`;
  scaleBoxEl.style.height = `${Math.ceil(naturalHeight * scale)}px`;
  renderHostEl.style.width = `${naturalWidth}px`;
  renderHostEl.style.transformOrigin = 'top left';
  renderHostEl.style.transform = scale < 1 ? `scale(${scale})` : 'none';
}

async function renderDocxRichPreview(preview, stage, seq) {
  if (preview.isValid === false) {
    stage.innerHTML = buildDocxFallbackHtml(preview, preview.error || '文档格式异常，已切换为文字提取视图');
    return;
  }

  if (!window.docx || typeof window.docx.renderAsync !== 'function' || !window.JSZip || !preview.rawUrl) {
    stage.innerHTML = buildDocxFallbackHtml(preview);
    return;
  }

  stage.innerHTML = `
    <div class="docx-rich-viewport">
      <div class="docx-rich-loading">正在还原 Word 文档排版...</div>
      <div class="docx-rich-scale-box" style="display:none;">
        <div class="docx-rich-host"></div>
      </div>
    </div>
  `;

  const viewportEl = stage.querySelector('.docx-rich-viewport');
  const loadingEl = stage.querySelector('.docx-rich-loading');
  const scaleBoxEl = stage.querySelector('.docx-rich-scale-box');
  const renderHostEl = stage.querySelector('.docx-rich-host');

  try {
    const sep = preview.rawUrl.includes('?') ? '&' : '?';
    const res = await fetch(`${preview.rawUrl}${sep}t=${Date.now()}`, { credentials: 'same-origin' });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const buffer = await res.arrayBuffer();
    if (seq !== docxRenderSeq) return;

    await window.docx.renderAsync(buffer, renderHostEl, null, {
      className: 'docx-paper',
      inWrapper: true,
      ignoreWidth: false,
      ignoreHeight: false,
      ignoreFonts: false,
      breakPages: true,
      ignoreLastRenderedPageBreak: true,
      experimental: false,
      trimXmlDeclaration: true,
      useBase64URL: true,
      renderHeaders: true,
      renderFooters: true,
      renderFootnotes: true,
      renderEndnotes: true
    });
    if (seq !== docxRenderSeq) return;

    if (loadingEl) loadingEl.remove();
    if (scaleBoxEl) scaleBoxEl.style.display = 'block';

    const refit = () => {
      if (seq !== docxRenderSeq || !viewportEl?.isConnected) return;
      fitDocxToViewport(viewportEl, scaleBoxEl, renderHostEl);
    };

    refit();
    requestAnimationFrame(refit);

    renderHostEl.querySelectorAll('img').forEach((img) => {
      if (!img.complete) {
        img.addEventListener('load', refit, { once: true });
        img.addEventListener('error', refit, { once: true });
      }
    });

    if (typeof ResizeObserver === 'function' && viewportEl) {
      cleanupDocxPreviewObserver();
      docxResizeObserver = new ResizeObserver(refit);
      docxResizeObserver.observe(viewportEl);
    }
  } catch (err) {
    if (seq !== docxRenderSeq) return;
    cleanupDocxPreviewObserver();
    stage.innerHTML = buildDocxFallbackHtml(preview, '原排版渲染异常，已自动切换为文字提取视图（可下载原文件查看完整效果）');
  }
}

function renderPreviewContentStage(preview) {
  const stage = document.getElementById('previewContentStage');
  if (!stage) return;

  const seq = ++docxRenderSeq;
  const mpSeq = ++mpRenderSeq;
  cleanupDocxPreviewObserver();
  cleanupMindPlusPreview();

  if (!preview || preview.previewType === 'unsupported') {
    stage.innerHTML = `
      <div class="empty-state" style="background:#fff; border:1px solid var(--border); border-radius:10px; padding:40px 20px;">
        <div class="empty-state-icon">
          <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>
        </div>
        <p>${escapeHtml(preview?.error || '该文件格式暂不支持网页直接预览')}</p>
        <div style="margin-top:12px;">
          <a href="${escapeHtml(preview?.downloadUrl || '#')}" class="btn btn-primary btn-sm" download>下载查看原文件</a>
        </div>
      </div>
    `;
    return;
  }

  if (preview.previewType === 'image') {
    stage.innerHTML = `<img src="${escapeHtml(preview.rawUrl)}?t=${Date.now()}" class="preview-image-stage" alt="学生作业图片预览">`;
    return;
  }

  if (preview.previewType === 'pdf') {
    stage.innerHTML = `<iframe src="${escapeHtml(preview.rawUrl)}" class="preview-iframe-stage" title="PDF预览"></iframe>`;
    return;
  }

  if (preview.previewType === 'html') {
    stage.innerHTML = `
      <div style="display:flex; flex-direction:column; gap:10px;">
        <div style="font-size:12px; color:var(--text-muted);">网页沙箱实时预览：</div>
        <iframe sandbox="allow-scripts" srcdoc="${escapeHtml(preview.codeText || '')}" class="preview-iframe-stage" style="height:36vh;"></iframe>
        <div style="font-size:12px; color:var(--text-muted);">HTML 源码（共 ${preview.lineCount || 0} 行）：</div>
        <pre class="code-preview-pre" style="max-height:26vh;">${escapeHtml(preview.codeText || '')}</pre>
      </div>
    `;
    return;
  }

  if (preview.previewType === 'code') {
    stage.innerHTML = `
      <div style="font-size:12px; color:var(--text-muted); margin-bottom:6px;">源码内容（共 ${preview.lineCount || 0} 行）：</div>
      <pre class="code-preview-pre">${escapeHtml(preview.codeText || '')}</pre>
    `;
    return;
  }

  if (preview.previewType === 'docx') {
    renderDocxRichPreview(preview, stage, seq);
    return;
  }

  if (preview.previewType === 'pptx') {
    const slidesHtml = (preview.slides || []).map(s => `
      <div style="background:#fff; border:1px solid var(--border); border-radius:8px; padding:12px 14px; margin-bottom:10px;">
        <div style="font-weight:700; font-size:13px; color:var(--primary); margin-bottom:4px;">第 ${s.index} 页</div>
        <div style="font-size:13px; color:#1e293b; white-space:pre-wrap;">${escapeHtml((s.texts || []).join('\n') || '（本页无文本）')}</div>
      </div>
    `).join('');
    stage.innerHTML = slidesHtml || '<div class="empty-state"><p>未提取到幻灯片内容</p></div>';
    return;
  }

  if (preview.previewType === 'xlsx') {
    const sheetsHtml = (preview.sheets || []).map(s => `
      <div style="margin-bottom:14px;">
        <div style="font-weight:700; font-size:13px; margin-bottom:6px;">工作表：${escapeHtml(s.name)}（共 ${s.totalRows} 行）</div>
        <div style="overflow:auto; max-height:52vh; border:1px solid var(--border); border-radius:6px; background:#fff;">
          <table class="preview-data-table" style="margin-bottom:0;">
            ${(s.rows || []).map(row => `<tr>${row.map(cell => `<td>${escapeHtml(cell)}</td>`).join('')}</tr>`).join('')}
          </table>
        </div>
      </div>
    `).join('');
    stage.innerHTML = sheetsHtml || '<div class="empty-state"><p>表格为空</p></div>';
    return;
  }

  if (preview.previewType === 'mindplus') {
    renderMindPlusInteractivePreview(preview, stage, mpSeq);
  }
}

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
