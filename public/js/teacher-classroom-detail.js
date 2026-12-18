(() => {
  'use strict';

  window.TeacherClassroomDetail = {
    init(deps) {
      const {
        state,
        escapeHtml,
        formatShortDateTime,
        formatDurationSec,
        formatClockSec,
        apiJson,
        flagBadge,
        statusBadge,
        gradeBadge,
        checkSourceText,
        loadSnapshot
      } = deps;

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

      return {
        stopReplayTimer,
        updateDrawerUpdateBar,
        openStudentDetailForBatch,
        openStudentDetail,
        syncDrawerTabButtons,
        renderDrawerContent,
        openVisualReplay,
        closeVisualReplay,
        bindStaticDrawerEvents
      };
    }
  };
})();
