(function () {
  'use strict';

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function formatShortDateTime(str) {
    if (!str) return '-';
    const s = String(str).replace('T', ' ');
    return s.length >= 16 ? s.slice(5, 16) : s;
  }

  function formatDurationSec(sec) {
    const n = Math.max(0, Math.round(Number(sec) || 0));
    if (n < 60) return `${n}秒`;
    const m = Math.floor(n / 60);
    const s = n % 60;
    return s > 0 ? `${m}分${s}秒` : `${m}分`;
  }

  function formatClockSec(sec) {
    const n = Math.max(0, Math.round(Number(sec) || 0));
    const m = String(Math.floor(n / 60)).padStart(2, '0');
    const s = String(n % 60).padStart(2, '0');
    return `${m}:${s}`;
  }

  const state = {
    initialized: false,
    shellBuilt: false,
    classes: [],
    templates: [],
    selectedTemplateId: '',
    coursePickerKeyword: '',
    batches: [],
    currentBatchId: null,
    snapshot: null,
    viewMode: 'board', // 'board' | 'table'
    boardFullscreen: false,
    attainmentDetailOpen: new Set(),
    attainmentInfoOpen: false,
    historyOpen: false,
    historyBatches: [],
    historyFilters: {
      className: '',
      templateId: '',
      status: '',
      scope: 'all',
      date: ''
    },
    filters: {
      status: '',
      activity: '',
      blockId: '',
      hintOnly: false,
      keyword: ''
    },
    drawerBatchId: null,
    drawerStudentNo: null,
    drawerDetail: null,
    drawerTab: 'detail', // 'detail' | 'replay'
    drawerPendingUpdates: 0,
    visualReplayBatchId: null,
    visualReplayStudentNo: null,
    visualReplayStudentNos: [],
    replayIndex: 0,
    replayPlaying: false,
    replaySpeed: 2,
    replayTimer: null,
    batchCheckRunning: false,
    batchCheckAbort: false,
    sseConnected: true,
    fallbackTimer: null,
    debounceTimer: null
  };

  async function apiJson(url, options = {}) {
    const headers = { ...(options.headers || {}) };
    if (options.body && !(options.body instanceof FormData) && !headers['Content-Type']) {
      headers['Content-Type'] = 'application/json';
    }
    const res = await fetch(url, { ...options, headers });
    return res.json();
  }

  function flagBadge(flag) {
    switch (flag) {
      case 'has_wrong_choice':
        return '<span class="cr-flag-tag is-err">选择题有误</span>';
      case 'pending_record':
        return '<span class="cr-flag-tag is-warn">本步未写完</span>';
      case 'hint_used':
        return '<span class="cr-flag-tag is-info">看过提示</span>';
      case 'offline':
        return '<span class="cr-flag-tag is-err">离线/掉线</span>';
      case 'idle':
        return '<span class="cr-flag-tag is-warn">停顿较久</span>';
      default:
        return '';
    }
  }

  function statusBadge(status) {
    if (status === 'submitted') return '<span class="badge badge-green">已提交</span>';
    if (status === 'in_progress') return '<span class="badge badge-check-good">进行中</span>';
    return '<span class="badge badge-gray">未进入</span>';
  }

  function gradeBadge(checkStatus, checkScore = 0) {
    const scorePart = Number(checkScore) > 0 ? ` ${checkScore}` : '';
    switch (checkStatus) {
      case 'excellent':
        return `<span class="badge badge-check-excellent">优秀${scorePart}</span>`;
      case 'good':
        return `<span class="badge badge-check-good">良好${scorePart}</span>`;
      case 'passed':
        return `<span class="badge badge-check-passed">合格${scorePart}</span>`;
      case 'needs_revision':
        return `<span class="badge badge-check-revision">待修改${scorePart}</span>`;
      case 'rejected':
        return `<span class="badge badge-check-rejected">已打回</span>`;
      default:
        return '';
    }
  }

  function checkSourceText(src) {
    if (src === 'ai') return 'AI 评定';
    if (src === 'teacher') return '教师复核';
    if (src === 'rule') return '本地规则';
    return '待批改';
  }

  async function loadBaseOptions() {
    const [clsRes, tplRes, batchRes] = await Promise.all([
      apiJson('/api/classes'),
      apiJson('/api/classroom/templates'),
      apiJson('/api/classroom/batches?limit=80')
    ]);
    if (clsRes.success && Array.isArray(clsRes.data)) state.classes = clsRes.data;
    if (tplRes.success && Array.isArray(tplRes.data)) {
      state.templates = tplRes.data;
      const stillExists = state.templates.some((t) => t.id === state.selectedTemplateId);
      if (!stillExists) {
        state.selectedTemplateId = state.templates[0]?.id || '';
      }
    }
    if (batchRes.success && Array.isArray(batchRes.data)) {
      state.batches = batchRes.data;
      if (!state.currentBatchId && state.batches.length > 0) {
        const active = state.batches.find((b) => b.status === 'active') || state.batches[0];
        state.currentBatchId = active.id;
      }
    }
  }

  async function loadHistoryBatches() {
    const f = state.historyFilters;
    const qs = new URLSearchParams();
    qs.set('limit', '120');
    if (f.className) qs.set('class_name', f.className);
    if (f.templateId) qs.set('template_id', f.templateId);
    if (f.status) qs.set('status', f.status);
    qs.set('scope', f.scope || 'all');
    if (f.scope === 'date' && f.date) qs.set('date', f.date);
    const res = await apiJson(`/api/classroom/batches?${qs.toString()}`);
    if (res.success && Array.isArray(res.data)) {
      state.historyBatches = res.data;
    }
    renderHistoryList();
  }

  async function loadSnapshot() {
    if (!state.currentBatchId) {
      state.snapshot = null;
      renderShellControls();
      renderSnapshot();
      return;
    }
    const res = await apiJson(`/api/classroom/batches/${state.currentBatchId}/snapshot`);
    if (res.success && res.data) {
      state.snapshot = res.data;
    }
    renderShellControls();
    renderSnapshot();
  }

  function getSelectedTemplate() {
    if (state.selectedTemplateId) {
      const found = state.templates.find((t) => t.id === state.selectedTemplateId);
      if (found) return found;
    }
    return state.templates[0] || null;
  }

  function formatCourseDisplayLabel(t) {
    if (!t) return '请选择课程学习单';
    return t.lessonLabel ? `${t.lessonLabel} · ${t.title}` : t.title;
  }

  async function startNewBatch() {
    const classSel = document.getElementById('crStartClass');
    const className = classSel?.value || '';
    const tpl = getSelectedTemplate();
    if (!className || !tpl) {
      alert('请先选择班级和课程学习单');
      return;
    }
    const res = await apiJson('/api/classroom/batches', {
      method: 'POST',
      body: JSON.stringify({
        className,
        templateId: tpl.id,
        templateVersion: tpl.version
      })
    });
    if (!res.success || !res.data) {
      alert(res.message || '开课失败');
      return;
    }
    state.currentBatchId = res.data.id;
    await loadBaseOptions();
    await loadSnapshot();
    if (state.historyOpen) await loadHistoryBatches();
  }

  function openTeacherDemo() {
    const batch = state.snapshot?.batch;
    const tpl = getSelectedTemplate();
    const tplId = batch?.templateId || tpl?.id || '';
    const qs = new URLSearchParams();
    qs.set('mode', 'demo');
    if (batch?.id) qs.set('batchId', String(batch.id));
    else if (tplId) qs.set('templateId', tplId);
    window.open(`/worksheet?${qs.toString()}`, '_blank', 'noopener');
  }

  async function updateControl(patch) {
    if (!state.currentBatchId) return;
    const res = await apiJson(`/api/classroom/batches/${state.currentBatchId}/control`, {
      method: 'PATCH',
      body: JSON.stringify(patch)
    });
    if (res.success) {
      await loadBaseOptions();
      await loadSnapshot();
      if (state.historyOpen) await loadHistoryBatches();
    }
  }

  /* ==================== Drawer & Replay Player ==================== */

  function stopReplayTimer() {
    if (state.replayTimer) {
      clearTimeout(state.replayTimer);
      state.replayTimer = null;
    }
    state.replayPlaying = false;
  }

  function updateDrawerUpdateBar() {
    const bar = document.getElementById('crDrawerUpdateNotice');
    const txt = document.getElementById('crDrawerUpdateText');
    if (!bar || !txt) return;
    if (state.drawerPendingUpdates > 0 && state.drawerStudentNo) {
      bar.classList.remove('hidden');
      txt.textContent = `该生有新动态（+${state.drawerPendingUpdates}），当前画面已锁定以免打断查看`;
    } else {
      bar.classList.add('hidden');
    }
  }

  async function openStudentDetailForBatch(batchId, studentNo, options = {}) {
    const targetBatchId = Number(batchId);
    const targetNo = Number(studentNo);
    if (!targetBatchId || !targetNo) return;

    const isSameStudent = state.drawerBatchId === targetBatchId && state.drawerStudentNo === targetNo;
    state.drawerBatchId = targetBatchId;
    state.drawerStudentNo = targetNo;
    if (!options.keepPending) state.drawerPendingUpdates = 0;
    if (!isSameStudent) {
      stopReplayTimer();
      state.drawerTab = options.tab || 'detail';
      state.replayIndex = 0;
    }
    updateDrawerUpdateBar();

    const drawer = document.getElementById('crDetailDrawer');
    const body = document.getElementById('crDetailDrawerBody');
    const title = document.getElementById('crDetailDrawerTitle');
    if (!drawer || !body) return;

    drawer.classList.remove('hidden');
    syncDrawerTabButtons();
    if (!options.silent) {
      body.innerHTML = '<div style="padding:20px; color:var(--text-muted);">正在读取过程记录...</div>';
    }

    const res = await apiJson(`/api/classroom/batches/${targetBatchId}/students/${targetNo}`);
    if (!res.success || !res.data) {
      body.innerHTML = `<div style="padding:20px; color:var(--danger);">${escapeHtml(res.message || '加载失败')}</div>`;
      return;
    }
    state.drawerDetail = res.data;
    state.drawerPendingUpdates = 0;
    updateDrawerUpdateBar();

    const d = res.data;
    const stuLabel = `${String(d.student.studentNo).padStart(2, '0')}号 ${d.student.studentName || ''}`;
    if (title) title.textContent = `${stuLabel} · 学习单过程与复盘`;

    if (state.replayIndex >= (d.timeline || []).length) {
      state.replayIndex = Math.max(0, (d.timeline || []).length - 1);
    }

    renderDrawerContent();
  }

  async function openStudentDetail(studentNo) {
    if (!state.currentBatchId) return;
    return openStudentDetailForBatch(state.currentBatchId, studentNo);
  }

  function syncDrawerTabButtons() {
    document.querySelectorAll('#crDrawerModeBar [data-drawer-tab]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.drawerTab === state.drawerTab);
    });
  }

  function renderDrawerContent() {
    const body = document.getElementById('crDetailDrawerBody');
    const d = state.drawerDetail;
    if (!body || !d) return;
    syncDrawerTabButtons();

    if (state.drawerTab === 'replay') {
      renderReplayView(body, d);
      return;
    }

    const stuLabel = `${String(d.student.studentNo).padStart(2, '0')}号 ${d.student.studentName || ''}`;

    const answersHtml = (d.answers || []).length > 0
      ? d.answers.map((a) => renderSingleAnswerCard(a)).join('')
      : '<div style="font-size:13px; color:var(--text-muted);">暂无学习单作答</div>';

    const timelineHtml = (d.timeline || []).length > 0
      ? d.timeline.map((ev, idx) => {
          let cls = 'cr-timeline-item';
          if (ev.eventType === 'run_completed' || ev.eventType === 'ambig_cut_changed') cls += ' is-run';
          else if (ev.eventType === 'hint_requested') cls += ' is-hint';
          const gapNote = ev.gapSec >= 15 ? ` · <span style="color:var(--text-secondary);">停顿 ${formatDurationSec(ev.gapSec)}</span>` : '';
          return `
            <div class="${cls}" style="cursor:pointer;" data-jump-replay="${idx}" title="点击从此处开始复盘">
              <div style="font-size:11.5px; color:var(--text-muted);">
                #${ev.seq} · ${escapeHtml(ev.activityTitle || ev.activityId)} · ${escapeHtml(ev.serverTs)}${gapNote}
              </div>
              <div style="font-weight:600; color:var(--text-primary); margin-top:2px;">${escapeHtml(ev.summary)}</div>
            </div>
          `;
        }).join('')
      : '<div style="font-size:13px; color:var(--text-muted);">暂无操作记录</div>';

    const stCheck = d.student.checkStatus || 'pending';
    const stGradeHtml = stCheck === 'pending' && d.student.checkDetail?.reviewNeeded ? '<span class="badge badge-check-revision">待核对</span>' : gradeBadge(stCheck, d.student.checkScore) || '<span class="badge badge-check-pending">待批改</span>';
    const stSourceText = checkSourceText(d.student.checkSource);
    const stFeedback = (d.student.checkFeedback || '尚未执行批改') + (stCheck==='pending' && Number.isFinite(d.student.checkDetail?.confirmedScore) ? ' 已核对题目得分率 '+d.student.checkDetail.confirmedScore+'%，总评待确认。' : '');
    const petSync = d.student.checkDetail?.petSync || null;
    let petSyncHtml = '';
    if (petSync && petSync.summary) {
      const syncOk = Boolean(petSync.unlocked) || (stCheck === 'rejected' && Boolean(petSync.applied));
      const syncStyle = syncOk
        ? 'background:var(--bg-subtle); color:var(--text-secondary); border:1px solid var(--border);'
        : 'background:var(--danger-soft); color:var(--danger-ink); border:1px solid var(--danger-border);';
      const syncTime = petSync.syncedAt ? `（${escapeHtml(petSync.syncedAt)}）` : '';
      petSyncHtml = `<div style="font-size:12px; padding:6px 10px; border-radius:7px; ${syncStyle}">${escapeHtml(petSync.summary)}${syncTime}</div>`;
    } else if (['passed', 'good', 'excellent'].includes(stCheck)) {
      petSyncHtml = `<div style="font-size:12px; color:var(--text-muted);">宠物权限同步状态：暂无记录（可点击“重新 AI 批改”或下方复核按钮重新同步）</div>`;
    }

    body.innerHTML = `
      <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap; background:var(--bg-subtle); padding:10px 12px; border-radius:8px; border:1px solid var(--border);">
        <div>
          <strong>${escapeHtml(stuLabel)}</strong>
          <span style="margin-left:8px;">${statusBadge(d.student.status)}</span>
        </div>
        <div style="font-size:12px; color:var(--text-muted);">
          已解锁第 ${d.student.unlockedStep || 0} 步 · 作答 ${d.answers.length} 题 · 最近操作 ${escapeHtml(d.student.lastSeenAt || '-')}
        </div>
      </div>

      <div style="border:1px solid var(--border); border-radius:10px; padding:11px 13px; background:#ffffff; display:flex; flex-direction:column; gap:8px;">
        <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap;">
          <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
            <strong style="font-size:13px;">批改评定：</strong>
            ${stGradeHtml}
            <span style="font-size:12px; color:var(--text-muted);">(${stSourceText})</span>
          </div>
          <button type="button" class="btn btn-outline btn-sm" id="btnCrDrawerRecheck">重新 AI 批改</button>
        </div>
        <div style="font-size:13px; color:var(--text-primary); line-height:1.5;">${escapeHtml(stFeedback)}</div>
        ${petSyncHtml}
        <div style="display:flex; gap:6px; flex-wrap:wrap; align-items:center; border-top:1px dashed var(--border); padding-top:8px;">
          <input type="text" id="crDrawerReviewInput" class="form-input" style="flex:1; min-width:160px; padding:5px 8px; font-size:12.5px;" placeholder="人工复核评语（选填）">
          <button type="button" class="btn btn-success btn-sm" data-cr-review="passed">合格 (+2币)</button>
          <button type="button" class="btn btn-info btn-sm" data-cr-review="good">良好 (+3币)</button>
          <button type="button" class="btn btn-warning btn-sm" data-cr-review="excellent">优秀 (+5币)</button>
          <button type="button" class="btn btn-danger btn-sm" data-cr-review="rejected">打回重做</button>
        </div>
      </div>

      <div>
        <div style="font-size:13.5px; font-weight:700; margin-bottom:8px;">学习单填写内容</div>
        <div style="display:flex; flex-direction:column; gap:8px;">${answersHtml}</div>
      </div>

      <div>
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
          <span style="font-size:13.5px; font-weight:700;">操作与作答时间线（共 ${d.timeline.length} 条，点击任意一步可从该步复盘）</span>
        </div>
        <div style="display:flex; flex-direction:column; gap:6px;">${timelineHtml}</div>
      </div>
    `;

    body.querySelector('#btnCrDrawerRecheck')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      btn.textContent = '批改中...';
      try {
        const res = await apiJson(`/api/classroom/batches/${state.drawerBatchId}/students/${state.drawerStudentNo}/recheck`, { method: 'POST' });
        if (!res.success) {
          alert(res.message || '批改失败');
          return;
        }
        await openStudentDetailForBatch(state.drawerBatchId, state.drawerStudentNo, { silent: true });
        if (state.currentBatchId === state.drawerBatchId) await loadSnapshot();
        window.loadSubmissions?.(true);
      } finally {
        if (btn.isConnected) {
          btn.disabled = false;
          btn.textContent = '重新 AI 批改';
        }
      }
    });

    body.querySelectorAll('[data-cr-review]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const status = btn.dataset.crReview;
        const feedback = body.querySelector('#crDrawerReviewInput')?.value.trim() || '';
        const res = await apiJson(`/api/classroom/batches/${state.drawerBatchId}/students/${state.drawerStudentNo}/review`, {
          method: 'POST',
          body: JSON.stringify({ status, feedback })
        });
        if (!res.success) {
          alert(res.message || '复核失败');
          return;
        }
        await openStudentDetailForBatch(state.drawerBatchId, state.drawerStudentNo, { silent: true });
        if (state.currentBatchId === state.drawerBatchId) await loadSnapshot();
        window.loadSubmissions?.(true);
      });
    });

    body.querySelectorAll('[data-jump-replay]').forEach((el) => {
      el.addEventListener('click', () => {
        const idx = Number(el.dataset.jumpReplay) || 0;
        openVisualReplay(state.drawerBatchId, state.drawerStudentNo, idx);
      });
    });
  }

  function renderSingleAnswerCard(a) {
    let valHtml = '';
    if (a.itemType === 'table' && a.tableHeaders && a.tableRows) {
      const cells = a.answer?.cells || {};
      valHtml = `
        <div style="overflow-x:auto; margin-top:6px;">
          <table style="width:100%; border-collapse:collapse; font-size:12px; background:#fff; border:1px solid var(--border);">
            <thead>
              <tr style="background:var(--bg-subtle);">
                ${a.tableHeaders.map((h) => `<th style="padding:5px 7px; border:1px solid var(--border); text-align:left;">${escapeHtml(h)}</th>`).join('')}
              </tr>
            </thead>
            <tbody>
              ${a.tableRows.map((row, rIdx) => `
                <tr>
                  ${row.map((cell, cIdx) => {
                    if (cell.type === 'text') return `<td style="padding:5px 7px; border:1px solid var(--border); color:var(--text-secondary);">${escapeHtml(cell.text)}</td>`;
                    const v = cells[`${rIdx}_${cIdx}`] || '';
                    return `<td style="padding:5px 7px; border:1px solid var(--border); font-weight:700; color:${v ? 'var(--accent)' : 'var(--text-muted)'};">${escapeHtml(v || '（未填）')}</td>`;
                  }).join('')}
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      `;
    } else {
      valHtml = `
        <div style="margin-top:6px; font-size:13.5px; color:var(--text-primary);">
          ${escapeHtml(a.answer?.value || '（未填内容）')}
          ${a.isCorrect === true ? ' <span class="badge badge-green">正确</span>' : ''}
          ${a.isCorrect === false ? ` <span class="badge badge-check-rejected">错（参考：${escapeHtml(a.correctValue)}）</span>` : ''}
        </div>
      `;
    }
    let aiReviewHtml = '';
    if (a.aiReview) {
      const vMap = {
        correct: { label: '✓ 正确', cls: 'is-ok' },
        partial: { label: '◐ 部分正确', cls: 'is-warn' },
        wrong: { label: '✕ 待改进', cls: 'is-err' },
        ungraded: { label: '只记录', cls: 'is-info' },
        unclear: { label: '待核对', cls: 'is-warn' },
        missing: { label: '未作答', cls: 'is-warn' }
      };
      const vm = vMap[a.aiReview.verdict] || { label: '已评', cls: 'is-info' };
      aiReviewHtml = `
        <div style="margin-top:6px; padding-top:6px; border-top:1px dashed var(--border); font-size:12px; color:var(--text-secondary); display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
          <span class="cr-flag-tag ${vm.cls}">${vm.label}</span>
          <span>${escapeHtml(a.aiReview.comment || '')}</span>
        </div>
      `;
    }

    return `
      <div style="border:1px solid var(--border); border-radius:8px; padding:10px 12px; background:var(--bg-subtle);">
        <div style="font-size:12px; color:var(--text-secondary); font-weight:600;">${escapeHtml(a.activityTitle)}</div>
        <div style="font-size:13px; font-weight:700; margin-top:2px;">${escapeHtml(a.itemLabel)}</div>
        ${valHtml}
        ${aiReviewHtml}
      </div>
    `;
  }

  function reconstructStateAtStep(detail, stepIdx) {
    const timeline = detail.timeline || [];
    const activities = detail.templateActivities || [];
    const limit = Math.max(-1, Math.min(stepIdx, timeline.length - 1));

    let currentActivityId = activities[0]?.id || '';
    let unlockedStep = 1;
    const answersByItem = {};
    const recentInteractions = [];
    const hintsOpened = new Set();
    let lastChangedItemId = '';
    let missingSnapshotWarning = false;

    for (let i = 0; i <= limit; i++) {
      const ev = timeline[i];
      if (!ev) continue;
      if (ev.activityId) currentActivityId = ev.activityId;
      if (ev.eventType === 'step_unlocked') {
        const s = Number(ev.payload?.step) || 1;
        if (s > unlockedStep) unlockedStep = s;
      } else if (ev.eventType === 'answer_saved' && ev.itemId) {
        if (ev.payload && ev.payload.answerSnapshot) {
          answersByItem[ev.itemId] = ev.payload.answerSnapshot;
        } else {
          missingSnapshotWarning = true;
        }
        if (i === limit) lastChangedItemId = ev.itemId;
      } else if (ev.eventType === 'hint_requested') {
        hintsOpened.add(ev.itemId || ev.activityId || 'hint');
      } else if (!['enter_activity', 'worksheet_submitted'].includes(ev.eventType)) {
        recentInteractions.push(ev);
      }
    }

    const currentEv = limit >= 0 ? timeline[limit] : null;
    const actObj = activities.find((a) => a.id === currentActivityId) || activities[0] || null;

    return {
      currentEv,
      currentActivityId,
      currentActivity: actObj,
      unlockedStep,
      answersByItem,
      lastChangedItemId,
      recentInteractions: recentInteractions.slice(-4).reverse(),
      hintsOpenedCount: hintsOpened.size,
      missingSnapshotWarning
    };
  }

  function scheduleNextReplayTick() {
    if (!state.replayPlaying || !state.drawerDetail) return;
    const timeline = state.drawerDetail.timeline || [];
    if (state.replayIndex >= timeline.length - 1) {
      state.replayPlaying = false;
      renderDrawerContent();
      return;
    }
    const nextEv = timeline[state.replayIndex + 1];
    const rawDelay = (Number(nextEv?.gapSec) || 1) * 1000 / (state.replaySpeed || 2);
    const delayMs = Math.max(280, Math.min(1800, rawDelay));
    state.replayTimer = setTimeout(() => {
      if (!state.replayPlaying) return;
      state.replayIndex += 1;
      renderDrawerContent();
      scheduleNextReplayTick();
    }, delayMs);
  }

  function renderReplayView(body, d) {
    const timeline = d.timeline || [];
    if (timeline.length === 0) {
      body.innerHTML = '<div style="padding:24px; text-align:center; color:var(--text-muted);">该生暂无可复盘的操作日志。</div>';
      return;
    }

    const idx = Math.max(0, Math.min(state.replayIndex, timeline.length - 1));
    state.replayIndex = idx;
    const snap = reconstructStateAtStep(d, idx);
    const ev = snap.currentEv;
    const curAct = snap.currentActivity;

    const actItemsHtml = curAct && (curAct.items || []).length > 0
      ? curAct.items.map((it) => {
          const ans = snap.answersByItem[it.id];
          const isJustChanged = snap.lastChangedItemId === it.id;
          let contentHtml = '<span style="color:var(--text-muted); font-size:12.5px;">（此时尚未填写）</span>';
          if (it.type === 'table' && it.headers && it.rows) {
            const cells = ans?.cells || {};
            contentHtml = `
              <div style="overflow-x:auto; margin-top:6px;">
                <table style="width:100%; border-collapse:collapse; font-size:12px;">
                  <thead>
                    <tr style="background:var(--bg-subtle);">
                      ${it.headers.map((h) => `<th style="padding:4px 6px; border:1px solid var(--border); text-align:left;">${escapeHtml(h)}</th>`).join('')}
                    </tr>
                  </thead>
                  <tbody>
                    ${it.rows.map((row, rIdx) => `
                      <tr>
                        ${row.map((cell, cIdx) => {
                          if (cell.type === 'text') return `<td style="padding:4px 6px; border:1px solid var(--border); color:var(--text-secondary);">${escapeHtml(cell.text)}</td>`;
                          const v = cells[`${rIdx}_${cIdx}`] || '';
                          return `<td style="padding:4px 6px; border:1px solid var(--border); font-weight:600; color:${v ? 'var(--accent)' : 'var(--text-muted)'};">${escapeHtml(v || '-')}</td>`;
                        }).join('')}
                      </tr>
                    `).join('')}
                  </tbody>
                </table>
              </div>
            `;
          } else if (ans && String(ans.value ?? '').trim()) {
            const val = String(ans.value);
            const isOk = it.correctValue ? val === it.correctValue : null;
            contentHtml = `
              <div style="margin-top:4px; font-size:13px; font-weight:600; color:var(--text-primary);">
                ${escapeHtml(val)}
                ${isOk === true ? ' <span class="badge badge-green">正确</span>' : ''}
                ${isOk === false ? ' <span class="badge badge-check-rejected">有误</span>' : ''}
              </div>
            `;
          }
          return `
            <div class="cr-replay-item-card ${isJustChanged ? 'is-just-changed' : ''}">
              <div style="font-size:12.5px; font-weight:700; color:var(--text-primary);">${escapeHtml(it.label)}</div>
              ${contentHtml}
            </div>
          `;
        }).join('')
      : '<div style="font-size:12.5px; color:var(--text-muted);">当前活动暂无记录题</div>';

    const interactionsHtml = snap.recentInteractions.length > 0
      ? snap.recentInteractions.map((ie) => `
          <div style="font-size:12px; padding:4px 8px; border-radius:6px; background:var(--bg-subtle); border:1px solid var(--border);">
            <span style="color:var(--text-muted);">+${formatClockSec(ie.elapsedSec)}</span> · ${escapeHtml(ie.summary)}
          </div>
        `).join('')
      : '<div style="font-size:12px; color:var(--text-muted);">此时尚未操作互动网页</div>';

    body.innerHTML = `
      <div class="cr-replay-bar">
        <div class="cr-replay-controls">
          <div style="display:flex; align-items:center; gap:6px;">
            <button type="button" class="cr-replay-btn" id="btnReplayFirst" ${idx === 0 ? 'disabled' : ''}>⏮</button>
            <button type="button" class="cr-replay-btn" id="btnReplayPrev" ${idx === 0 ? 'disabled' : ''}>◀ 上一步</button>
            <button type="button" class="cr-replay-btn is-primary" id="btnReplayPlay">
              ${state.replayPlaying ? '⏸ 暂停' : '▶ 播放复盘'}
            </button>
            <button type="button" class="cr-replay-btn" id="btnReplayNext" ${idx >= timeline.length - 1 ? 'disabled' : ''}>下一步 ▶</button>
          </div>
          <div style="display:flex; align-items:center; gap:8px; font-size:12px;">
            <select id="replaySpeedSelect" class="cr-replay-btn">
              ${[1, 2, 4, 8].map((sp) => `<option value="${sp}" ${state.replaySpeed === sp ? 'selected' : ''}>${sp}x 速</option>`).join('')}
            </select>
            <span>第 <strong>${idx + 1}</strong> / ${timeline.length} 步 · +${formatClockSec(ev?.elapsedSec || 0)}</span>
          </div>
        </div>
        <input type="range" id="replayScrubber" min="0" max="${timeline.length - 1}" value="${idx}" style="width:100%; accent-color:#007aff; cursor:pointer;">
      </div>

      <div class="cr-replay-spotlight">
        <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap;">
          <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
            <span class="badge badge-blue">${escapeHtml(ev?.activityTitle || '学习单')}</span>
            <span style="font-size:12px; color:var(--text-muted);">${escapeHtml(ev?.serverTs || '')}</span>
          </div>
          ${ev && ev.gapSec >= 15 ? `<span class="cr-replay-pause-tag">此前停留思考 ${formatDurationSec(ev.gapSec)}</span>` : ''}
        </div>
        <div style="font-size:14px; font-weight:600; color:var(--text-primary); margin-top:6px;">
          ${escapeHtml(ev?.summary || '')}
        </div>
      </div>

      ${snap.missingSnapshotWarning ? `
        <div style="font-size:12px; color:var(--text-secondary); background:var(--bg-subtle); border:1px solid var(--border); padding:7px 10px; border-radius:8px;">
          提示：部分较早历史版本作答记录未附带逐版快照，仅展示新版记录的每步还原。
        </div>
      ` : ''}

      <div>
        <div style="font-size:13px; font-weight:700; margin-bottom:6px;">
          当时学习单状态（已解锁第 ${snap.unlockedStep} 步 · 当前：${escapeHtml(curAct?.title || '-')}）
        </div>
        <div style="display:flex; flex-direction:column; gap:7px;">${actItemsHtml}</div>
      </div>

      <div>
        <div style="font-size:13px; font-weight:700; margin-bottom:6px;">截至此步的互动网页操作</div>
        <div style="display:flex; flex-direction:column; gap:5px;">${interactionsHtml}</div>
      </div>

      <div>
        <div style="font-size:13px; font-weight:700; margin-bottom:6px;">时间轴定位（点击跳转）</div>
        <div style="max-height:190px; overflow-y:auto; border:1px solid var(--border); border-radius:8px; padding:6px; display:flex; flex-direction:column; gap:3px;">
          ${timeline.map((tEv, tIdx) => `
            <div class="cr-replay-step-row ${tIdx === idx ? 'is-current' : ''}" data-replay-goto="${tIdx}">
              <span style="overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">#${tIdx + 1} ${escapeHtml(tEv.summary)}</span>
              <span style="color:var(--text-muted); flex-shrink:0;">+${formatClockSec(tEv.elapsedSec)}</span>
            </div>
          `).join('')}
        </div>
      </div>
    `;

    body.querySelector('#btnReplayFirst')?.addEventListener('click', () => {
      stopReplayTimer();
      state.replayIndex = 0;
      renderDrawerContent();
    });
    body.querySelector('#btnReplayPrev')?.addEventListener('click', () => {
      stopReplayTimer();
      state.replayIndex = Math.max(0, state.replayIndex - 1);
      renderDrawerContent();
    });
    body.querySelector('#btnReplayNext')?.addEventListener('click', () => {
      stopReplayTimer();
      state.replayIndex = Math.min(timeline.length - 1, state.replayIndex + 1);
      renderDrawerContent();
    });
    body.querySelector('#btnReplayPlay')?.addEventListener('click', () => {
      if (state.replayPlaying) {
        stopReplayTimer();
        renderDrawerContent();
      } else {
        if (state.replayIndex >= timeline.length - 1) state.replayIndex = 0;
        state.replayPlaying = true;
        renderDrawerContent();
        scheduleNextReplayTick();
      }
    });
    body.querySelector('#replaySpeedSelect')?.addEventListener('change', (e) => {
      state.replaySpeed = Number(e.target.value) || 2;
    });
    body.querySelector('#replayScrubber')?.addEventListener('input', (e) => {
      stopReplayTimer();
      state.replayIndex = Number(e.target.value) || 0;
      renderDrawerContent();
    });
    body.querySelectorAll('[data-replay-goto]').forEach((row) => {
      row.addEventListener('click', () => {
        stopReplayTimer();
        state.replayIndex = Number(row.dataset.replayGoto) || 0;
        renderDrawerContent();
      });
    });

    const curRow = body.querySelector('.cr-replay-step-row.is-current');
    if (curRow) curRow.scrollIntoView({ block: 'nearest' });
  }

  function getReplayStudentList(batchId) {
    if (state.currentBatchId === Number(batchId) && state.snapshot) {
      const list = filteredStudents().filter((s) => s.status !== 'not_entered').map((s) => s.studentNo);
      if (list.length > 0) return list;
    }
    return [];
  }

  function getReplayNavState(studentNo) {
    const list = state.visualReplayStudentNos || [];
    const pos = list.indexOf(Number(studentNo));
    if (pos < 0) return { hasPrev: false, hasNext: false };
    return { hasPrev: pos > 0, hasNext: pos < list.length - 1 };
  }

  function openVisualReplay(batchId, studentNo, stepIdx = 0) {
    const bId = Number(batchId);
    const sNo = Number(studentNo);
    if (!bId || !sNo) return;

    const overlay = document.getElementById('crReplayOverlay');
    const frame = document.getElementById('crReplayFrame');
    if (!overlay || !frame) return;

    const list = getReplayStudentList(bId);
    if (!list.includes(sNo)) list.push(sNo);
    state.visualReplayBatchId = bId;
    state.visualReplayStudentNo = sNo;
    state.visualReplayStudentNos = list;

    const navState = getReplayNavState(sNo);
    const wasHidden = overlay.classList.contains('hidden');
    overlay.classList.remove('hidden');

    if (!wasHidden && frame.contentWindow) {
      try {
        frame.contentWindow.postMessage({
          source: 'classroom_replay_parent',
          action: 'load_student',
          batchId: bId,
          studentNo: sNo,
          step: Number(stepIdx) || 0,
          navState
        }, window.location.origin);
        return;
      } catch (e) {}
    }

    const qs = new URLSearchParams({
      mode: 'replay',
      batchId: String(bId),
      studentNo: String(sNo),
      step: String(Number(stepIdx) || 0),
      embedded: '1',
      hasPrev: navState.hasPrev ? '1' : '0',
      hasNext: navState.hasNext ? '1' : '0'
    });
    frame.src = `/worksheet?${qs.toString()}`;
  }

  function closeVisualReplay() {
    const overlay = document.getElementById('crReplayOverlay');
    const frame = document.getElementById('crReplayFrame');
    if (frame && frame.contentWindow) {
      try {
        frame.contentWindow.postMessage({ source: 'classroom_replay_parent', action: 'pause' }, window.location.origin);
      } catch (e) {}
      frame.src = 'about:blank';
    }
    if (overlay) overlay.classList.add('hidden');
    state.visualReplayBatchId = null;
    state.visualReplayStudentNo = null;
  }

  function switchVisualReplayStudent(delta) {
    const list = state.visualReplayStudentNos || [];
    const pos = list.indexOf(Number(state.visualReplayStudentNo));
    if (pos < 0) return;
    const nextPos = pos + delta;
    if (nextPos < 0 || nextPos >= list.length) return;
    openVisualReplay(state.visualReplayBatchId, list[nextPos], 0);
  }

  function bindStaticDrawerEvents() {
    if (document.body.dataset.crDrawerBound === '1') return;
    document.body.dataset.crDrawerBound = '1';

    window.addEventListener('message', (event) => {
      if (event.origin !== window.location.origin) return;
      const d = event.data;
      if (!d || d.source !== 'classroom_replay_host') return;
      if (d.action === 'close') closeVisualReplay();
      else if (d.action === 'prev_student') switchVisualReplayStudent(-1);
      else if (d.action === 'next_student') switchVisualReplayStudent(1);
    });

    document.getElementById('btnCrCloseDrawer')?.addEventListener('click', () => {
      stopReplayTimer();
      state.drawerStudentNo = null;
      state.drawerBatchId = null;
      state.drawerPendingUpdates = 0;
      updateDrawerUpdateBar();
      document.getElementById('crDetailDrawer')?.classList.add('hidden');
    });

    document.getElementById('btnCrDrawerRefresh')?.addEventListener('click', () => {
      if (state.drawerBatchId && state.drawerStudentNo) {
        openStudentDetailForBatch(state.drawerBatchId, state.drawerStudentNo, { silent: true });
      }
    });

    document.querySelectorAll('#crDrawerModeBar [data-drawer-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.drawerTab || 'detail';
        if (tab === 'replay') {
          if (state.drawerBatchId && state.drawerStudentNo) {
            openVisualReplay(state.drawerBatchId, state.drawerStudentNo, 0);
          }
          return;
        }
        stopReplayTimer();
        state.drawerTab = tab;
        renderDrawerContent();
      });
    });

    document.getElementById('btnCrDeleteStudentInDrawer')?.addEventListener('click', async () => {
      const no = state.drawerStudentNo;
      const bId = state.drawerBatchId;
      if (!no || !bId) return;
      if (!confirm(`确定删除 ${String(no).padStart(2, '0')} 号学生的本批次全部答题与实验记录吗？`)) return;
      const res = await apiJson(`/api/classroom/batches/${bId}/students/${no}`, { method: 'DELETE' });
      if (!res.success) { alert(res.message || '删除失败'); return; }
      stopReplayTimer();
      state.drawerStudentNo = null;
      state.drawerBatchId = null;
      document.getElementById('crDetailDrawer')?.classList.add('hidden');
      if (state.currentBatchId === bId) await loadSnapshot();
      window.loadSubmissions?.(true);
    });
  }

  /* ==================== Classroom Shell & Board Rendering ==================== */

  function filteredStudents() {
    const snap = state.snapshot;
    if (!snap) return [];
    let list = snap.students || [];
    const f = state.filters;

    if (f.status) {
      if (f.status === 'offline' || f.status === 'delayed') list = list.filter((s) => s.isOffline);
      else if (f.status === 'idle') list = list.filter((s) => s.isIdle);
      else list = list.filter((s) => s.status === f.status);
    }
    if (f.activity) {
      list = list.filter((s) => s.currentActivity === f.activity);
    }
    if (f.hintOnly) {
      list = list.filter((s) => s.hintCount > 0);
    }
    if (f.blockId) {
      const blk = (snap.stumblingBlocks || []).find((b) => b.id === f.blockId)
        || (snap.stageAttainment || []).flatMap((r) => r.filters || []).find((b) => b.id === f.blockId);
      if (blk) {
        const set = new Set(blk.studentNos || []);
        list = list.filter((s) => set.has(s.studentNo));
      }
    }
    if (f.keyword) {
      const kw = f.keyword.toLowerCase();
      list = list.filter((s) =>
        String(s.studentNo).includes(kw) ||
        (s.studentName || '').toLowerCase().includes(kw) ||
        (s.lastActionText || '').toLowerCase().includes(kw)
      );
    }
    return list;
  }

  function buildShellOnce() {
    const root = document.getElementById('tabClassroom');
    if (!root || state.shellBuilt) return;
    state.shellBuilt = true;

    root.innerHTML = `
      <div class="page-header">
        <div>
          <h1 class="page-title">课堂学习单与实时学情</h1>
        </div>
        <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
          <button type="button" class="btn btn-outline btn-sm" id="btnCrNewTpl">+ 新建学习单</button>
          <button type="button" class="btn btn-outline btn-sm" id="btnCrEditTpl">可见式修改</button>
          <button type="button" class="btn btn-outline btn-sm" id="btnCrToggleHistory">历史记录</button>
          <button type="button" class="btn btn-outline btn-sm" id="btnCrDemoMode" title="无需借用学生账号，直接打开只读教师演示页">课堂演示</button>
          <span class="live-pill">
            <span class="live-dot"></span>
            <span id="crSseStatusText">${state.sseConnected ? 'SSE 实时看板' : '短轮询兜底中'}</span>
          </span>
        </div>
      </div>

      <div class="cr-shell">
        <div class="cr-control-card">
          <div class="cr-control-row">
            <div class="cr-control-group">
              <span class="cr-control-label">开新课</span>
              <select id="crStartClass" class="form-select" style="width:150px;"></select>
              <button type="button" id="btnCrCoursePicker" class="cr-course-trigger" title="点击选择课堂学习单">
                <span id="crCourseTriggerBadge" class="cr-course-badge">选课</span>
                <span id="crCourseTriggerTitle" class="cr-course-trigger-title">请选择课程学习单</span>
                <span class="cr-course-trigger-arrow">▾</span>
              </button>
              <button type="button" class="btn btn-primary btn-sm" id="btnCrStartBatch">开课</button>
            </div>

            <div class="cr-control-group">
              <span class="cr-control-label">当前批次</span>
              <select id="crBatchSelect" class="form-select" style="width:280px;"></select>
              <button type="button" class="btn btn-outline btn-sm" id="btnCrRefresh">刷新</button>
            </div>
          </div>

          <div id="crHistoryPanel" class="cr-history-panel" style="display:none;">
            <div class="cr-control-row">
              <div class="cr-control-group">
                <strong style="font-size:12.5px;">筛选历史批次：</strong>
                <select id="crHistClass" class="form-select" style="width:140px;"></select>
                <select id="crHistTemplate" class="form-select" style="width:185px;"></select>
                <select id="crHistStatus" class="form-select" style="width:115px;">
                  <option value="">全部状态</option>
                  <option value="active">进行中</option>
                  <option value="ended">已结束</option>
                </select>
                <select id="crHistScope" class="form-select" style="width:115px;">
                  <option value="all">全部时间</option>
                  <option value="today">今天</option>
                  <option value="week">本周</option>
                  <option value="date">指定日期</option>
                </select>
                <input type="date" id="crHistDate" class="form-input" style="width:140px; display:none;">
                <button type="button" class="btn btn-outline btn-sm" id="btnCrHistSearch">查询</button>
              </div>
              <span id="crHistCountLabel" style="font-size:12px; color:var(--text-muted);"></span>
            </div>
            <div id="crHistoryList" class="cr-history-list"></div>
          </div>

          <div id="crBatchBar" class="cr-control-row" style="border-top:1px solid var(--border); padding-top:10px; display:none;"></div>
        </div>

        <div id="crSnapshotRoot"></div>
      </div>

      <div id="crCoursePickerModal" class="modal-backdrop hidden">
        <div class="modal-card cr-course-picker-card">
          <div class="modal-header">
            <div>
              <div class="modal-title">选择课堂学习单</div>
              <div style="font-size:12px; color:var(--text-muted); margin-top:2px;">已按课次自动排序并去重，支持搜索、预览演示、可见式编辑与删除</div>
            </div>
            <button type="button" class="modal-close" id="btnCloseCoursePicker">✕</button>
          </div>
          <div class="cr-course-picker-toolbar">
            <input type="search" id="crCourseSearchInput" class="form-input" placeholder="输入课号或课名关键词搜索（如：第7课、图像、分词）...">
            <button type="button" class="btn btn-outline btn-sm" id="btnCrPickerNewTpl">+ 上传新建学习单</button>
          </div>
          <div id="crCoursePickerList" class="cr-course-picker-list"></div>
        </div>
      </div>
    `;

    bindShellEvents();
  }

  function renderShellControls() {
    if (!state.shellBuilt) return;
    const startClass = document.getElementById('crStartClass');
    const batchSel = document.getElementById('crBatchSelect');
    const histClass = document.getElementById('crHistClass');
    const histTpl = document.getElementById('crHistTemplate');
    const sseText = document.getElementById('crSseStatusText');

    if (sseText) sseText.textContent = state.sseConnected ? 'SSE 实时看板' : '短轮询兜底中';

    if (startClass) {
      const prev = startClass.value;
      startClass.innerHTML = `<option value="">-- 选班级 --</option>${state.classes.map((c) => `<option value="${escapeHtml(c.name)}">${escapeHtml(c.name)}</option>`).join('')}`;
      if (prev) startClass.value = prev;
    }
    const curTpl = getSelectedTemplate();
    const badgeEl = document.getElementById('crCourseTriggerBadge');
    const titleEl = document.getElementById('crCourseTriggerTitle');
    if (badgeEl && titleEl) {
      if (curTpl) {
        badgeEl.textContent = curTpl.lessonLabel || '自定义';
        badgeEl.classList.toggle('is-custom', !curTpl.lessonLabel);
        titleEl.textContent = curTpl.title;
        document.getElementById('btnCrCoursePicker')?.setAttribute('title', formatCourseDisplayLabel(curTpl));
      } else {
        badgeEl.textContent = '无课程';
        badgeEl.classList.add('is-custom');
        titleEl.textContent = '请先上传新建学习单';
      }
    }
    if (!document.getElementById('crCoursePickerModal')?.classList.contains('hidden')) {
      renderCoursePickerList();
    }
    if (batchSel) {
      batchSel.innerHTML = state.batches.length > 0
        ? state.batches.map((b) => {
            const dt = formatShortDateTime(b.startedAt);
            const cnt = b.totalStudents ? ` · 交${b.submittedCount || 0}/${b.totalStudents}` : '';
            return `<option value="${b.id}" ${b.id === state.currentBatchId ? 'selected' : ''}>${escapeHtml(dt)} · #${b.id} ${escapeHtml(b.className)} · ${escapeHtml(b.title)}${cnt} (${b.status === 'active' ? '进行中' : '已结束'})</option>`;
          }).join('')
        : '<option value="">暂无课堂批次</option>';
    }
    if (histClass) {
      const prev = histClass.value;
      histClass.innerHTML = `<option value="">全部班级</option>${state.classes.map((c) => `<option value="${escapeHtml(c.name)}">${escapeHtml(c.name)}</option>`).join('')}`;
      if (prev) histClass.value = prev;
    }
    if (histTpl) {
      const prev = histTpl.value;
      histTpl.innerHTML = `<option value="">全部课程</option>${state.templates.map((t) => `<option value="${escapeHtml(t.id)}">${escapeHtml(t.lessonLabel ? `[${t.lessonLabel}] ${t.title}` : t.title)}</option>`).join('')}`;
      if (prev) histTpl.value = prev;
    }

    const batchBar = document.getElementById('crBatchBar');
    const batch = state.snapshot?.batch || null;
    if (batchBar) {
      if (!batch) {
        batchBar.style.display = 'none';
      } else {
        batchBar.style.display = 'flex';
        batchBar.innerHTML = `
          <div class="cr-control-group">
            <span class="badge ${batch.status === 'active' ? 'badge-green' : 'badge-gray'}">
              ${batch.status === 'active' ? '批次进行中' : '批次已结束'} · 开课 ${escapeHtml(formatShortDateTime(batch.startedAt))}
            </span>
            <button type="button" class="cr-switch-pill ${batch.control.unlockAllSteps ? 'is-warn-on' : ''}" data-cr-ctrl="toggle-unlock-all">
              ${batch.control.unlockAllSteps ? '已对全班开放全部步骤（点此恢复逐步解锁）' : '当前逐步解锁（点此一键开放全部步骤）'}
            </button>
          </div>
          <div class="cr-control-group">
            <button type="button" class="btn btn-primary btn-sm" id="btnCrBatchAiCheck">批量 AI 批改本批</button>
            <button type="button" class="btn btn-outline btn-sm" data-cr-ctrl="toggle-status">
              ${batch.status === 'active' ? '结束本批次' : '重新激活批次'}
            </button>
            <button type="button" class="btn btn-outline-danger btn-sm" data-cr-ctrl="delete-batch">
              删除批次
            </button>
          </div>
        `;
        batchBar.querySelector('#btnCrBatchAiCheck')?.addEventListener('click', runBatchClassroomAiCheck);
        batchBar.querySelectorAll('[data-cr-ctrl]').forEach((el) => {
          el.addEventListener('click', async () => {
            const b = state.snapshot?.batch;
            if (!b) return;
            const act = el.dataset.crCtrl;
            if (act === 'toggle-unlock-all') updateControl({ unlockAllSteps: !b.control.unlockAllSteps });
            else if (act === 'toggle-status') updateControl({ status: b.status === 'active' ? 'ended' : 'active' });
            else if (act === 'delete-batch') {
              if (!confirm(`确定删除批次 #${b.id}（${b.className} · ${b.title}）及其全部学生答题记录吗？`)) return;
              const res = await apiJson(`/api/classroom/batches/${b.id}`, { method: 'DELETE' });
              if (!res.success) { alert(res.message || '删除批次失败'); return; }
              state.currentBatchId = null;
              state.drawerStudentNo = null;
              await loadBaseOptions();
              await loadSnapshot();
              if (state.historyOpen) await loadHistoryBatches();
            }
          });
        });
      }
    }
  }

  async function runBatchClassroomAiCheck() {
    const btn = document.getElementById('btnCrBatchAiCheck');
    if (state.batchCheckRunning) {
      state.batchCheckAbort = true;
      if (btn) {
        btn.disabled = true;
        btn.textContent = '正在停止...';
      }
      return;
    }
    const snap = state.snapshot;
    if (!snap || !state.currentBatchId) return;
    const submitted = (snap.students || []).filter((s) => s.status === 'submitted');
    if (submitted.length === 0) {
      alert('当前批次暂无已提交学习单的学生。');
      return;
    }
    const nonTeacher = submitted.filter((s) => s.checkSource !== 'teacher');
    const targets = nonTeacher;
    if (!targets.length) { alert('本批已提交的学习单均已由教师复核，未重新批改。'); return; }
    const gradingBatchId=state.currentBatchId;
    const skipNote = (nonTeacher.length > 0 && submitted.length > nonTeacher.length)
      ? `\n已自动跳过 ${submitted.length - nonTeacher.length} 位教师人工复核过的学生。`
      : '';
    if (!confirm(`确定对本批次 ${targets.length} 位已提交学生执行 AI/规则批量批改吗？${skipNote}`)) return;

    state.batchCheckRunning = true;
    state.batchCheckAbort = false;
    let nextIdx = 0;
    let done = 0;
    let aiCnt = 0;
    let ruleCnt = 0, pendingCnt = 0, failedCnt = 0;

    const updateBtn = () => {
      if (btn && !state.batchCheckAbort) {
        btn.textContent = `批改中 ${done}/${targets.length}（点击停止）`;
      }
    };
    updateBtn();

    const worker = async () => {
      while (true) {
        if (state.batchCheckAbort) return;
        const idx = nextIdx++;
        if (idx >= targets.length) return;
        const stu = targets[idx];
        try {
          const res = await apiJson(`/api/classroom/batches/${gradingBatchId}/students/${stu.studentNo}/recheck?preserveTeacher=1`, { method: 'POST' });
          if (res.success && res.checkInfo) {
            if (res.checkInfo.status === 'pending') pendingCnt += 1;
            else if (res.checkInfo.source === 'ai') aiCnt += 1;
            else ruleCnt += 1;
          } else failedCnt++;
        } catch (e) { failedCnt++; }
        done += 1;
        updateBtn();
      }
    };

    try {
      await Promise.all(Array.from({ length: Math.min(2, targets.length) }, () => worker()));
    } finally {
      state.batchCheckRunning = false;
      const aborted = state.batchCheckAbort;
      state.batchCheckAbort = false;
      if (btn) {
        btn.disabled = false;
        btn.textContent = '批量 AI 批改本批';
      }
      await loadSnapshot();
      alert(`${aborted ? '已停止' : '完成'}批量批改（处理 ${done}/${targets.length} 人：AI ${aiCnt} 人 · 规则 ${ruleCnt} 人 · 待核对 ${pendingCnt} 人 · 未更新 ${failedCnt} 人）`);
    }
  }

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

  function bindShellEvents() {
    document.getElementById('btnCrStartBatch')?.addEventListener('click', startNewBatch);
    document.getElementById('btnCrDemoMode')?.addEventListener('click', openTeacherDemo);
    document.getElementById('btnCrRefresh')?.addEventListener('click', async () => {
      await loadBaseOptions();
      await loadSnapshot();
      if (state.historyOpen) await loadHistoryBatches();
    });
    document.getElementById('crBatchSelect')?.addEventListener('change', async (e) => {
      state.currentBatchId = Number(e.target.value) || null;
      state.filters.blockId = '';
      await loadSnapshot();
    });
    document.getElementById('btnCrToggleHistory')?.addEventListener('click', async () => {
      state.historyOpen = !state.historyOpen;
      const panel = document.getElementById('crHistoryPanel');
      if (panel) panel.style.display = state.historyOpen ? 'flex' : 'none';
      if (state.historyOpen) await loadHistoryBatches();
    });
    document.getElementById('crHistScope')?.addEventListener('change', (e) => {
      state.historyFilters.scope = e.target.value;
      const dInp = document.getElementById('crHistDate');
      if (dInp) dInp.style.display = e.target.value === 'date' ? 'inline-block' : 'none';
    });
    document.getElementById('btnCrHistSearch')?.addEventListener('click', () => {
      state.historyFilters.className = document.getElementById('crHistClass')?.value || '';
      state.historyFilters.templateId = document.getElementById('crHistTemplate')?.value || '';
      state.historyFilters.status = document.getElementById('crHistStatus')?.value || '';
      state.historyFilters.scope = document.getElementById('crHistScope')?.value || 'all';
      state.historyFilters.date = document.getElementById('crHistDate')?.value || '';
      loadHistoryBatches();
    });

    document.getElementById('btnCrNewTpl')?.addEventListener('click', () => {
      window.TeacherDesigner?.openCreateModal(async (savedId) => {
        if (savedId) state.selectedTemplateId = savedId;
        await loadBaseOptions();
        await loadSnapshot();
      });
    });
    document.getElementById('btnCrEditTpl')?.addEventListener('click', () => {
      const tplObj = getSelectedTemplate() || state.templates.find((t) => t.id === state.snapshot?.template?.id);
      if (!tplObj) {
        alert('请先在上方新建一个学习单');
        return;
      }
      window.TeacherDesigner?.openEditor(tplObj, async (savedId) => {
        if (savedId) state.selectedTemplateId = savedId;
        else if (savedId === null && state.selectedTemplateId === tplObj.id) state.selectedTemplateId = '';
        await loadBaseOptions();
        await loadSnapshot();
      });
    });

    document.getElementById('btnCrCoursePicker')?.addEventListener('click', () => {
      openCoursePickerModal();
    });
    document.getElementById('btnCloseCoursePicker')?.addEventListener('click', () => {
      closeCoursePickerModal();
    });
    document.getElementById('crCoursePickerModal')?.addEventListener('click', (e) => {
      if (e.target.id === 'crCoursePickerModal') closeCoursePickerModal();
    });
    document.getElementById('crCourseSearchInput')?.addEventListener('input', (e) => {
      state.coursePickerKeyword = String(e.target.value || '').trim().toLowerCase();
      renderCoursePickerList();
    });
    document.getElementById('btnCrPickerNewTpl')?.addEventListener('click', () => {
      closeCoursePickerModal();
      window.TeacherDesigner?.openCreateModal(async (savedId) => {
        if (savedId) state.selectedTemplateId = savedId;
        await loadBaseOptions();
        await loadSnapshot();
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

  function renderBoardGridHtml(students, totalActivities) {
    if (students.length === 0) {
      return '<div style="padding:36px; text-align:center; color:var(--text-muted);">当前筛选条件下没有学生</div>';
    }
    return `
      <div class="cr-board-grid">
        ${students.map((s) => {
          let tileCls = 'cr-stu-tile';
          if (s.status === 'submitted') tileCls += ' is-submitted';
          else if (s.status === 'not_entered') tileCls += ' is-not-entered';
          else if (s.isOffline) tileCls += ' is-offline';
          else if (s.isIdle || s.wrongCount > 0) tileCls += ' is-warn';
          else tileCls += ' is-progress';

          const pct = s.totalItems > 0 ? Math.min(100, Math.round((s.answeredCount / s.totalItems) * 100)) : 0;
          const stuTitle = escapeHtml(s.studentName);
          const badges = [];
          const gb = gradeBadge(s.checkStatus, s.checkScore);
          if (gb) badges.push(gb);
          else if (s.status === 'submitted') badges.push('<span class="cr-flag-tag is-ok">已交</span>');
          if (s.isOffline) badges.push('<span class="cr-flag-tag is-err">离线</span>');
          else if (s.isIdle) badges.push('<span class="cr-flag-tag is-warn">停顿</span>');
          if (s.wrongCount > 0) badges.push(`<span class="cr-flag-tag is-err">错${s.wrongCount}</span>`);
          if (s.hintCount > 0) badges.push('<span class="cr-flag-tag is-info">提示</span>');

          return `
            <div class="${tileCls}" data-cr-student="${s.studentNo}" title="${escapeHtml(s.lastActionText)}">
              <div class="cr-stu-tile-top">
                <span class="cr-stu-no">${String(s.studentNo).padStart(2, '0')}号</span>
                <span class="cr-stu-name">${stuTitle}</span>
              </div>
              <div class="cr-stu-progress-bar">
                <div class="cr-stu-progress-fill" style="width:${s.status === 'submitted' ? 100 : pct}%;"></div>
              </div>
              <div class="cr-stu-meta">
                <span>${s.status === 'not_entered' ? '未进入' : `第${s.unlockedStep}/${totalActivities}步`}</span>
                <span>${s.status === 'not_entered' ? '-' : `${s.answeredCount}/${s.totalItems}题`}</span>
              </div>
              <div class="cr-stu-tile-foot">
                <div class="cr-stu-badges">${badges.join('')}</div>
                ${s.status !== 'not_entered' ? `<button type="button" class="cr-stu-quick-replay" data-cr-quick-replay="${s.studentNo}" title="全屏复盘该生作答界面">复盘</button>` : ''}
              </div>
            </div>
          `;
        }).join('')}
      </div>
    `;
  }

  function renderTableHtml(students) {
    return `
      <div class="table-wrapper">
        <table class="data-table">
          <thead>
            <tr>
              <th style="width:68px;">学号</th>
              <th style="width:88px;">姓名</th>
              <th style="width:88px;">状态</th>
              <th style="width:155px;">步骤 / 答题进度</th>
              <th>最近动作 / 互动实验记录</th>
              <th style="width:165px;">提醒标签</th>
              <th style="width:140px;">操作</th>
            </tr>
          </thead>
          <tbody>
            ${students.map((s) => `
              <tr data-cr-student="${s.studentNo}" style="cursor:pointer;">
                <td>${String(s.studentNo).padStart(2, '0')}</td>
                <td>${escapeHtml(s.studentName)}</td>
                <td>${statusBadge(s.status)} ${gradeBadge(s.checkStatus, s.checkScore)}</td>
                <td style="font-size:12.5px;">
                  ${s.status === 'not_entered' ? '-' : `第 ${s.unlockedStep} 步 · ${s.answeredCount}/${s.totalItems} 题`}
                </td>
                <td style="font-size:12.5px;">
                  <div>${escapeHtml(s.lastActionText)}</div>
                  ${s.latestRunSummary && s.latestRunSummary !== s.lastActionText
                    ? `<div style="color:var(--accent); margin-top:2px;">实验：${escapeHtml(s.latestRunSummary)}</div>`
                    : ''}
                </td>
                <td>${(s.flags || []).map(flagBadge).join('') || '<span style="color:var(--text-muted); font-size:12px;">-</span>'}</td>
                <td>
                  <div style="display:flex; gap:6px; align-items:center;">
                    <button type="button" class="btn btn-outline btn-sm" data-cr-student="${s.studentNo}">详情</button>
                    ${s.status !== 'not_entered' ? `<button type="button" class="btn btn-outline btn-sm" data-cr-quick-replay="${s.studentNo}">复盘</button>` : ''}
                    ${s.status !== 'not_entered' ? `<button type="button" class="btn btn-outline-danger btn-sm" data-cr-del-student="${s.studentNo}">删除</button>` : ''}
                  </div>
                </td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    `;
  }

  function renderAttainmentHtml(rows) {
    if (!rows.length) return '';
    const labels = {
      completed: '已完成',
      met: '已达成',
      retry: '需讲评',
      review: '待教师核对',
      incomplete: '未填齐',
      noEvidence: '未留证据',
      notStarted: '未到本环节',
      unconfigured: '已到 · 无评价题'
    };
    const badgeHtml = (f, hasMissingKey = false) => `
      <button type="button" class="cr-attain-badge" data-cr-attainment="${escapeHtml(f.id)}" data-evidence-status="${escapeHtml(f.status)}" aria-pressed="${state.filters.blockId === f.id}">
        <b>${f.studentNos.length}</b> 人${f.status === 'unconfigured' && hasMissingKey ? '已到 · 待设答案' : (labels[f.status] || escapeHtml(f.status))}
      </button>`;
    const panelId = (i) => `crAttainDetail-${i}`;
    const opened = state.attainmentDetailOpen;
    const hasAi = rows.some((row) => row.aiJudgedCount > 0 || (row.reviewers || []).some((r) => r.source === 'ai'));
    return `
      <section style="flex-shrink:0" class="card cr-attain" aria-label="环节达成与卡点">
        <div class="card-header cr-attain-header">
          <strong>环节达成与卡点</strong>
          <details class="cr-attain-info" data-cr-attain-info ${state.attainmentInfoOpen ? 'open' : ''}>
            <summary>统计说明 <span aria-hidden="true">ⓘ</span></summary>
            <p>达成率 = 已达成 ÷ 已判人数。已判人数含 AI 初判；已完成指必答项已填齐。无标准答案的单选只记录，未答和待核对不算错。点人数，可筛出对应学生。</p>
          </details>
        </div>
        <div class="cr-attain-table-wrap">
          <table class="cr-attain-table">
            <thead><tr>
              <th scope="col">学习环节</th><th scope="col">达成率</th><th scope="col">已判人数</th>
              <th scope="col">课堂卡点</th><th scope="col"><span class="cr-attain-sr">详情</span></th>
            </tr></thead>
            <tbody>${rows.map((row, i) => {
              const reviewers = row.reviewers || [];
              const pendingCount = Number.isInteger(row.pendingReviewCount)
                ? row.pendingReviewCount : reviewers.filter((r) => !r.verdict).length;
              const aiCount = Number.isInteger(row.aiJudgedCount)
                ? row.aiJudgedCount : reviewers.filter((r) => r.source === 'ai').length;
              const available = (row.filters || []).filter((f) => f.studentNos.length || state.filters.blockId === f.id);
              const primary = ['completed','met','retry','review','incomplete'].map((status) => available.find((f) => f.status === status)).filter(Boolean);
              if (!primary.length) {
                const next = ['noEvidence', 'review', 'notStarted', 'unconfigured'].map((status) => available.find((f) => f.status === status)).find(Boolean);
                if (next) primary.push(next);
              }
              const current = available.find((f) => f.id === state.filters.blockId);
              if (current && !primary.includes(current)) primary.push(current);
              const secondary = available.filter((f) => !primary.includes(f));
              const isOpen = opened.has(row.id);
              const noKeyOnly=row.unkeyedChoiceCount && !row.evidenceCount;
              const rateKnown = Number.isFinite(row.rate);
              const shownRate = rateKnown ? Math.max(0, Math.min(100, row.rate)) : 0;
              const title = String(row.title || '');
              const shortTitle = title.split('｜')[0].replace(/^\s*(?:活动|环节)\s*[一二三四五六七八九十\d]+\s*[:：、]\s*/, '').trim() || title;
              return `
              <tr class="cr-attain-row">
                <th scope="row"><span class="cr-attain-order">${String(row.order).padStart(2, '0')}</span> <span title="${escapeHtml(title)}">${escapeHtml(shortTitle)}</span></th>
                <td>${rateKnown ? `<div class="cr-attain-rate"><strong>${shownRate}%</strong>
                  <span class="cr-attain-bar" aria-hidden="true"><span style="width:${shownRate}%"></span></span></div>`
                  : `<span class="cr-attain-muted" title="${noKeyOnly ? '只记录选择' : row.evidenceCount ? '尚未判定' : '未配置评价题'}">${noKeyOnly?'仅记录':pendingCount?'待核对':row.evidenceCount?'暂无判定':'无评价题'}</span>`}</td>
                <td class="cr-attain-judged">${row.judged} / ${row.total}</td>
                <td><div class="cr-attain-filters">${(row.filters||[]).filter(f=>['completed','met','retry','review'].includes(f.status)).map(f=>badgeHtml(f)).join('')}${primary.filter(f=>!['completed','met','retry','review'].includes(f.status)).map(f=>badgeHtml(f)).join('')}${row.unkeyedChoiceCount ? `<span class="cr-attain-muted">只记录 · ${row.unkeyedChoiceCount} 题</span>` : ''}</div></td>
                <td><button type="button" class="cr-attain-expand" data-cr-attain-expand="${escapeHtml(row.id)}" aria-controls="${panelId(i)}"
                  aria-expanded="${isOpen}" aria-label="第 ${row.order} 环节详情"><span aria-hidden="true">›</span></button></td>
              </tr>
              <tr class="cr-attain-detail" id="${panelId(i)}" ${isOpen ? '' : 'hidden'}>
                <td colspan="5">
                  ${secondary.length ? `<div class="cr-attain-filters">${secondary.map((f) => badgeHtml(f)).join('')}</div>` : ''}
                  ${row.dominantWrong ? `<div class="cr-attain-tip">易错：${escapeHtml(row.dominantWrong.label)}（${row.dominantWrong.count} 人选错，最多误选「${escapeHtml(row.dominantWrong.topOption)}」）</div>` : ''}
                  ${row.missing ? `<div class="cr-attain-tip">未填齐最多：${escapeHtml(row.missing.label)}（${row.missing.count} 人）</div>` : ''}
                  ${row.unkeyedChoiceCount ? '<div class="cr-attain-tip">未设有效答案的单选只记录，其他评价题仍正常计算。</div>' : ''}
                  ${!row.evidenceCount ? '<div class="cr-attain-tip">未配置必答题，此环节只统计参与情况。</div>' : ''}
                  ${rateKnown && aiCount ? `<div class="cr-attain-tip">已判人数中，${aiCount} 人由 AI 初判。</div>` : ''}
                  ${row.evidenceCount && !row.unkeyedChoiceCount && !secondary.length && !row.dominantWrong && !row.missing && !aiCount && !reviewers.length ? '<div class="cr-attain-tip">暂无其他卡点。</div>' : ''}
                  ${reviewers.length ? `<details class="cr-attain-review" data-cr-review-list="${escapeHtml(row.id)}" ${state.attainmentReviewOpen?.has(row.id) ? 'open' : ''}>
                    <summary>教师核对开放题（${pendingCount} 人待核对${aiCount ? `，${aiCount} 人 AI 初判可复核` : ''}）</summary>
                    <div>${reviewers.map((r) => {
                      const src = r.source || (r.verdict ? 'teacher' : '');
                      const srcTag = src === 'teacher'
                        ? `<span class="cr-attain-src is-teacher">${r.verdict === 'met' ? '教师已确认：已达成' : '教师标为需讲评'}</span>`
                        : (src === 'ai'
                          ? `<span class="cr-attain-src is-ai">${r.verdict === 'met' ? 'AI初判：已达成' : 'AI初判：需讲评'}</span>`
                          : '');
                      const actions = src === 'teacher' ? [['reset', '撤销核对']] : [['met', '确认达成'], ['retry', '标为需讲评']];
                      return `<div class="cr-attain-reviewer">
                        <b>${r.studentNo} 号${r.studentName ? ` ${escapeHtml(r.studentName)}` : ''}</b>
                        <button type="button" class="btn btn-outline btn-sm" data-cr-student="${r.studentNo}">看原作答</button>
                        ${srcTag}
                        ${actions.map(([v, label]) => `
                          <button type="button" class="btn btn-outline btn-sm" data-cr-stage-review="${escapeHtml(v)}"
                            data-activity="${escapeHtml(row.id)}" data-student="${r.studentNo}" data-revision="${escapeHtml(r.revision)}">${label}</button>`).join('')}
                      </div>`;
                    }).join('')}</div></details>` : ''}
                </td>
              </tr>`;
            }).join('')}</tbody>
          </table>
        </div>
        ${hasAi ? '<p class="cr-attain-note">达成率含 AI 初判。</p>' : ''}
      </section>`;
  }

  function renderSnapshot() {
    const mount = document.getElementById('crSnapshotRoot');
    if (!mount) return;

    const snap = state.snapshot;
    if (!snap) {
      mount.innerHTML = `
        <div class="card">
          <div class="card-body" style="text-align:center; padding:40px; color:var(--text-muted);">
            请先在上方选择班级和课程学习单，点击「开课」，或从「历史记录」选择过往课次。
          </div>
        </div>
      `;
      return;
    }

    const ov = snap.overview || { totalStudents: 0, notEnteredCount: 0, inProgressCount: 0, submittedCount: 0, offlineCount: 0, idleCount: 0, stepProgress: [] };
    const activities = snap.template?.activities || [];
    const students = filteredStudents();
    const activeElId = document.activeElement?.id || '';
    const kwSelStart = activeElId === 'crFilterKeyword' ? document.activeElement.selectionStart : null;

    const overviewHtml = `
      <div class="cr-overview-grid-6">
        <div class="cr-stat-box is-clickable ${state.filters.status === '' ? 'is-active' : ''}" data-cr-stat-filter="">
          <div class="cr-stat-label">全班人数</div>
          <div class="cr-stat-num">${ov.totalStudents}</div>
        </div>
        <div class="cr-stat-box is-clickable ${state.filters.status === 'not_entered' ? 'is-active' : ''}" data-cr-stat-filter="not_entered">
          <div class="cr-stat-label">未进入</div>
          <div class="cr-stat-num" style="color:var(--text-muted);">${ov.notEnteredCount}</div>
        </div>
        <div class="cr-stat-box is-clickable ${state.filters.status === 'in_progress' ? 'is-active' : ''}" data-cr-stat-filter="in_progress">
          <div class="cr-stat-label">进行中</div>
          <div class="cr-stat-num">${ov.inProgressCount}</div>
        </div>
        <div class="cr-stat-box is-clickable ${state.filters.status === 'submitted' ? 'is-active' : ''}" data-cr-stat-filter="submitted">
          <div class="cr-stat-label">已提交</div>
          <div class="cr-stat-num">${ov.submittedCount}</div>
        </div>
        <div class="cr-stat-box is-clickable ${state.filters.status === 'offline' ? 'is-active' : ''}" data-cr-stat-filter="offline">
          <div class="cr-stat-label">离线/掉线 (&gt;20s)</div>
          <div class="cr-stat-num" style="color:var(--danger-ink);">${ov.offlineCount || 0}</div>
        </div>
        <div class="cr-stat-box is-clickable ${state.filters.status === 'idle' ? 'is-active' : ''}" data-cr-stat-filter="idle">
          <div class="cr-stat-label">停顿较久 (&gt;3分)</div>
          <div class="cr-stat-num">${ov.idleCount || 0}</div>
        </div>
      </div>
    `;

    const boardCardHtml = `
      <div class="card ${state.boardFullscreen ? 'cr-board-fullscreen' : ''}">
        <div class="card-header" style="display:flex; justify-content:space-between; align-items:center; gap:10px; flex-wrap:wrap;">
          <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
            <div class="subview-switch-bar" style="margin:0;">
              <button type="button" class="subview-btn ${state.viewMode === 'board' ? 'active' : ''}" data-cr-view="board">状态看板</button>
              <button type="button" class="subview-btn ${state.viewMode === 'table' ? 'active' : ''}" data-cr-view="table">明细列表</button>
            </div>
            <select id="crFilterStatus" class="form-select" style="width:130px;">
              <option value="">全部状态</option>
              <option value="not_entered" ${state.filters.status === 'not_entered' ? 'selected' : ''}>未进入</option>
              <option value="in_progress" ${state.filters.status === 'in_progress' ? 'selected' : ''}>进行中</option>
              <option value="submitted" ${state.filters.status === 'submitted' ? 'selected' : ''}>已提交</option>
              <option value="offline" ${state.filters.status === 'offline' ? 'selected' : ''}>离线/掉线</option>
              <option value="idle" ${state.filters.status === 'idle' ? 'selected' : ''}>停顿较久</option>
            </select>
            <select id="crFilterActivity" class="form-select" style="width:185px;">
              <option value="">全部步骤</option>
              ${activities.map((a) => `<option value="${escapeHtml(a.id)}" ${state.filters.activity === a.id ? 'selected' : ''}>${escapeHtml(a.title)}</option>`).join('')}
            </select>
            <label class="quick-switch-pill">
              <input type="checkbox" id="crFilterHintOnly" ${state.filters.hintOnly ? 'checked' : ''}>
              <span>用过提示</span>
            </label>
            <input type="text" id="crFilterKeyword" class="form-input" style="width:160px;" placeholder="搜学号/姓名/动作" value="${escapeHtml(state.filters.keyword)}">
            ${state.filters.blockId ? `<button type="button" class="btn btn-outline btn-sm" id="btnCrClearBlock">清除卡点筛选</button>` : ''}
          </div>
          <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
            <span style="font-size:12px; color:var(--text-muted);">显示 ${students.length} 人 · 点击查看详情或复盘</span>
            <button type="button" class="btn btn-outline btn-sm" id="btnCrBoardFullscreen">${state.boardFullscreen ? '退出全屏' : '全屏看板'}</button>
          </div>
        </div>
        ${state.boardFullscreen ? `<div style="padding:10px 14px 0;">${overviewHtml}</div>${renderAttainmentHtml(snap.stageAttainment || [])}` : ''}
        ${state.viewMode === 'board'
          ? renderBoardGridHtml(students, Math.max(1, activities.length))
          : renderTableHtml(students)}
      </div>
    `;

    const processBlocks = (snap.stumblingBlocks || []).filter((b) => b.id === 'pending_record' || b.id === 'hint_usage');

    mount.innerHTML = `
      ${state.boardFullscreen ? '' : overviewHtml}
      ${state.boardFullscreen ? '' : renderAttainmentHtml(snap.stageAttainment || [])}

      ${!state.boardFullscreen && processBlocks.length > 0 ? `
        <div class="cr-process-strip">
          ${processBlocks.map((blk) => `
            <button type="button" class="cr-process-pill ${state.filters.blockId === blk.id ? 'is-active' : ''}" data-cr-block="${escapeHtml(blk.id)}">
              <span>${escapeHtml(blk.title)}</span>
              <strong>${blk.hitCount} / ${blk.reachedCount}</strong>
            </button>
          `).join('')}
        </div>
      ` : ''}

      ${boardCardHtml}
    `;

    bindSnapshotEvents(mount);

    if (activeElId === 'crFilterKeyword') {
      const inp = document.getElementById('crFilterKeyword');
      if (inp) {
        inp.focus();
        if (kwSelStart !== null) inp.setSelectionRange(kwSelStart, kwSelStart);
      }
    }
  }

  function bindSnapshotEvents(mount) {
    mount.querySelectorAll('[data-cr-stat-filter]').forEach((el) => {
      el.addEventListener('click', () => {
        const next = el.dataset.crStatFilter || '';
        state.filters.status = state.filters.status === next && next !== '' ? '' : next;
        renderSnapshot();
      });
    });

    mount.querySelectorAll('[data-cr-view]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.viewMode = btn.dataset.crView === 'table' ? 'table' : 'board';
        renderSnapshot();
      });
    });

    mount.querySelector('#btnCrBoardFullscreen')?.addEventListener('click', () => {
      state.boardFullscreen = !state.boardFullscreen;
      renderSnapshot();
    });

    const info = mount.querySelector('[data-cr-attain-info]');
    info?.addEventListener('toggle', () => { state.attainmentInfoOpen = info.open; });

    mount.querySelectorAll('[data-cr-attain-expand]').forEach((el) => el.addEventListener('click', () => {
      const panel = mount.querySelector('#' + el.getAttribute('aria-controls'));
      if (!panel) return;
      const key = el.dataset.crAttainExpand;
      const opened = state.attainmentDetailOpen;
      const expand = !opened.has(key);
      if (expand) opened.add(key);
      else opened.delete(key);
      panel.hidden = !expand;
      el.setAttribute('aria-expanded', String(expand));
    }));

    mount.querySelectorAll('[data-cr-review-list]').forEach((el) => el.addEventListener('toggle', () => {
      state.attainmentReviewOpen ||= new Set();
      if (el.open) state.attainmentReviewOpen.add(el.dataset.crReviewList);
      else state.attainmentReviewOpen.delete(el.dataset.crReviewList);
    }));

    mount.querySelectorAll('[data-cr-stage-review]').forEach((el) => el.addEventListener('click', async () => {
      const { activity, student, revision, crStageReview } = el.dataset;
      if (!state.currentBatchId) return;
      el.disabled = true;
      try {
        const res = await apiJson(`/api/classroom/batches/${state.currentBatchId}/stage-review`, {
          method: 'POST',
          body: JSON.stringify({
            activityId: activity,
            studentNo: Number(student),
            revision,
            verdict: crStageReview
          })
        });
        if (!res.success) alert(res.message || '未能保存本次核对');
        await loadSnapshot();
      } catch (e) {
        alert('未能保存本次核对');
      } finally {
        el.disabled = false;
      }
    }));

    mount.querySelectorAll('[data-cr-attainment]').forEach((el) => {
      el.addEventListener('click', () => {
        const id = el.dataset.crAttainment;
        const next = state.filters.blockId === id ? '' : id;
        state.filters = { ...state.filters, status: '', activity: '', hintOnly: false, keyword: '', blockId: next };
        renderSnapshot();
        if (next) mount.querySelector('#btnCrClearBlock')?.scrollIntoView({ block: 'nearest' });
      });
    });

    mount.querySelectorAll('[data-cr-block]').forEach((el) => {
      el.addEventListener('click', () => {
        const bid = el.dataset.crBlock;
        state.filters.blockId = state.filters.blockId === bid ? '' : bid;
        renderSnapshot();
      });
    });

    mount.querySelector('#btnCrClearBlock')?.addEventListener('click', () => {
      state.filters.blockId = '';
      renderSnapshot();
    });
    mount.querySelector('#crFilterStatus')?.addEventListener('change', (e) => {
      state.filters.status = e.target.value;
      renderSnapshot();
    });
    mount.querySelector('#crFilterActivity')?.addEventListener('change', (e) => {
      state.filters.activity = e.target.value;
      renderSnapshot();
    });
    mount.querySelector('#crFilterHintOnly')?.addEventListener('change', (e) => {
      state.filters.hintOnly = e.target.checked;
      renderSnapshot();
    });
    mount.querySelector('#crFilterKeyword')?.addEventListener('input', (e) => {
      state.filters.keyword = e.target.value.trim();
      renderSnapshot();
    });

    mount.querySelectorAll('[data-cr-quick-replay]').forEach((el) => {
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        const no = Number(el.dataset.crQuickReplay);
        if (no && state.currentBatchId) openVisualReplay(state.currentBatchId, no, 0);
      });
    });

    mount.querySelectorAll('[data-cr-student]').forEach((el) => {
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        const no = Number(el.dataset.crStudent);
        if (no) openStudentDetail(no);
      });
    });

    mount.querySelectorAll('[data-cr-del-student]').forEach((el) => {
      el.addEventListener('click', async (e) => {
        e.stopPropagation();
        const no = Number(el.dataset.crDelStudent);
        if (!no || !state.currentBatchId) return;
        if (!confirm(`确定删除 ${String(no).padStart(2, '0')} 号学生的本批次全部答题与实验记录吗？`)) return;
        const res = await apiJson(`/api/classroom/batches/${state.currentBatchId}/students/${no}`, { method: 'DELETE' });
        if (!res.success) { alert(res.message || '删除失败'); return; }
        if (state.drawerStudentNo === no && state.drawerBatchId === state.currentBatchId) {
          stopReplayTimer();
          state.drawerStudentNo = null;
          document.getElementById('crDetailDrawer')?.classList.add('hidden');
        }
        await loadSnapshot();
      });
    });
  }

  function startFallbackPolling() {
    if (state.fallbackTimer) return;
    state.fallbackTimer = setInterval(() => {
      if (document.getElementById('tabClassroom')?.style.display !== 'none' && state.currentBatchId) {
        loadSnapshot();
      }
    }, 3000);
  }

  function stopFallbackPolling() {
    if (state.fallbackTimer) {
      clearInterval(state.fallbackTimer);
      state.fallbackTimer = null;
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    bindStaticDrawerEvents();
  });

  window.TeacherClassroom = {
    openStudentDetailForBatch,
    async onTabActivated() {
      buildShellOnce();
      bindStaticDrawerEvents();
      if (!state.initialized) {
        state.initialized = true;
        await loadBaseOptions();
      }
      await loadSnapshot();
    },
    onSseEvent(payload) {
      // Never auto-refresh an open student detail/replay drawer; show a soft prompt instead
      if (state.drawerStudentNo && state.drawerBatchId && payload?.batchId && payload?.studentNo) {
        if (Number(payload.batchId) === Number(state.drawerBatchId) && Number(payload.studentNo) === Number(state.drawerStudentNo)) {
          state.drawerPendingUpdates += 1;
          updateDrawerUpdateBar();
        }
      }

      if (!state.currentBatchId) return;
      if (payload?.batchId && Number(payload.batchId) !== Number(state.currentBatchId)) return;
      if (document.getElementById('tabClassroom')?.style.display === 'none') return;

      clearTimeout(state.debounceTimer);
      state.debounceTimer = setTimeout(() => {
        loadSnapshot();
      }, 350);
    },
    onSseConnectionChange(connected) {
      state.sseConnected = Boolean(connected);
      const sseText = document.getElementById('crSseStatusText');
      if (sseText) sseText.textContent = state.sseConnected ? 'SSE 实时看板' : '短轮询兜底中';
      if (connected) {
        stopFallbackPolling();
        if (document.getElementById('tabClassroom')?.style.display !== 'none') {
          loadSnapshot();
        }
      } else {
        startFallbackPolling();
      }
    }
  };
})();
