(() => {
  'use strict';

  window.WorksheetReplay = {
    create(deps) {
      const {
        state,
        escapeHtml,
        setSyncPill,
        apiFetch,
        renderStepNav,
        syncVisibleActivities,
        refreshReplayActivityItems,
        renderBottomActionCards
      } = deps;

  function formatClockSec(sec) {
    const n = Math.max(0, Math.round(Number(sec) || 0));
    const m = String(Math.floor(n / 60)).padStart(2, '0');
    const s = String(n % 60).padStart(2, '0');
    return `${m}:${s}`;
  }

  function formatDurationSec(sec) {
    const n = Math.max(0, Math.round(Number(sec) || 0));
    if (n < 60) return `${n}秒`;
    const m = Math.floor(n / 60);
    const s = n % 60;
    return s > 0 ? `${m}分${s}秒` : `${m}分`;
  }

  function stopReplayTimer() {
    if (state.replayTimer) {
      clearTimeout(state.replayTimer);
      state.replayTimer = null;
    }
    state.replayPlaying = false;
  }

  function reconstructReplayState(detail, stepIdx) {
    const timeline = detail?.timeline || [];
    const activities = detail?.template?.config?.activities || [];
    const limit = timeline.length === 0 ? -1 : Math.max(0, Math.min(stepIdx, timeline.length - 1));

    let currentActivityId = activities[0]?.id || '';
    let unlockedStep = 1;
    const answersByItem = {};
    const hintsByKey = {};
    const interactionsByAct = {};
    let lastChangedItemId = '';

    for (let i = 0; i <= limit; i++) {
      const ev = timeline[i];
      if (!ev) continue;
      if (ev.activityId) currentActivityId = ev.activityId;
      if (ev.eventType === 'step_unlocked') {
        const s = Number(ev.payload?.step) || 1;
        if (s > unlockedStep) unlockedStep = s;
      } else if (ev.eventType === 'answer_saved' && ev.itemId) {
        if (ev.payload && ev.payload.answerSnapshot) {
          answersByItem[ev.itemId] = {
            activityId: ev.activityId || currentActivityId,
            itemId: ev.itemId,
            answer: ev.payload.answerSnapshot,
            version: 1
          };
        }
        if (i === limit) lastChangedItemId = ev.itemId;
      } else if (ev.eventType === 'hint_requested') {
        const k = ev.itemId || ev.activityId || 'hint';
        hintsByKey[k] = [{ level: 1 }];
      } else if (!['enter_activity', 'worksheet_submitted'].includes(ev.eventType)) {
        const actKey = ev.activityId || currentActivityId;
        if (!interactionsByAct[actKey]) interactionsByAct[actKey] = [];
        interactionsByAct[actKey].push({
          timelineIdx: i,
          seq: ev.seq,
          summary: ev.summary || '',
          elapsedSec: ev.elapsedSec || 0,
          replayAction: ev.payload?.replayAction || null
        });
      }
    }

    const currentEv = limit >= 0 ? timeline[limit] : null;
    const actIdx = Math.max(0, activities.findIndex((a) => a.id === currentActivityId));
    return {
      limit,
      currentEv,
      currentActivityId,
      activeStepIndex: actIdx,
      unlockedStep: Math.max(unlockedStep, actIdx + 1),
      answersByItem,
      hintsByKey,
      lastChangedItemId,
      interactionsByAct
    };
  }

  function dispatchActionsToIframe(actId, iframe, actions, targetStepIdx) {
    const st = state.replayIframeState[actId] || { appliedUpToIdx: -1, loaded: false, runToken: 0 };
    state.replayIframeState[actId] = st;
    const token = ++st.runToken;

    if (!actions || actions.length === 0) {
      st.appliedUpToIdx = targetStepIdx;
      return;
    }

    let i = 0;
    function sendNext() {
      if (!state.isReplay || st.runToken !== token || !iframe.isConnected) return;
      if (i >= actions.length) {
        st.appliedUpToIdx = targetStepIdx;
        return;
      }
      const item = actions[i++];
      try {
        iframe.contentWindow?.postMessage({
          source: 'classroom_replay',
          type: 'apply_action',
          action: item.replayAction,
          seq: item.seq
        }, window.location.origin);
      } catch (e) {}
      setTimeout(sendNext, 40);
    }
    sendNext();
  }

  function bindReplayIframeLoad(actId, iframe) {
    if (!iframe || iframe.dataset.replayBound === '1') return;
    iframe.dataset.replayBound = '1';
    state.replayIframeState[actId] = { appliedUpToIdx: -1, loaded: false, pendingActions: null, pendingTargetIdx: -1, runToken: 0 };

    iframe.addEventListener('load', () => {
      const st = state.replayIframeState[actId] || { appliedUpToIdx: -1, loaded: false, runToken: 0 };
      st.loaded = true;
      state.replayIframeState[actId] = st;
      if (Array.isArray(st.pendingActions)) {
        const actions = st.pendingActions;
        const targetIdx = st.pendingTargetIdx;
        st.pendingActions = null;
        setTimeout(() => {
          dispatchActionsToIframe(actId, iframe, actions, targetIdx);
        }, 120);
      }
    });
  }

  function syncReplayIframe(actId, stepIdx, interactionsByAct, forceReset = false) {
    const actList = interactionsByAct[actId] || [];
    const bar = document.getElementById(`replayIframeBar_${actId}`);
    if (bar) {
      const latest = actList[actList.length - 1] || null;
      const hasAnyReplayAction = actList.some((x) => Boolean(x.replayAction));
      const isLegacyOnly = actList.length > 0 && !hasAnyReplayAction;
      bar.className = `ws-replay-iframe-bar${isLegacyOnly ? ' is-legacy' : ''}`;

      let textHtml = '';
      if (!latest) {
        textHtml = '<span>互动网页：此时尚未操作左侧实验</span>';
      } else if (isLegacyOnly) {
        textHtml = `<span>最近操作（+${formatClockSec(latest.elapsedSec)}）：<strong>${escapeHtml(latest.summary)}</strong> · 历史批次仅展示操作摘要，可手动操作左侧网页</span>`;
      } else {
        textHtml = `<span>已同步实验画面（+${formatClockSec(latest.elapsedSec)}）：<strong>${escapeHtml(latest.summary)}</strong></span>`;
      }

      bar.innerHTML = `
        <div style="flex:1; min-width:200px;">${textHtml}</div>
        <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
          <button type="button" class="btn btn-outline btn-sm" data-replay-toggle-act-history="${escapeHtml(actId)}" style="background:#fff;">📋 点击历史 (${actList.length})</button>
          <button type="button" class="btn btn-outline btn-sm" data-replay-reset-iframe="${escapeHtml(actId)}" style="background:#fff;">🔄 恢复到此步画面</button>
        </div>
      `;
    }

    const histEl = document.getElementById(`replayActHistory_${actId}`);
    if (histEl) {
      const isOpen = Boolean(state.replayActHistoryOpen[actId]);
      histEl.style.display = isOpen ? 'flex' : 'none';
      if (actList.length === 0) {
        histEl.innerHTML = '<div style="padding:6px 8px; font-size:12px; color:#64748b;">截至当前步骤，本活动暂无实验点击记录。</div>';
      } else {
        histEl.innerHTML = actList.map((item, idx) => {
          const isCur = item.timelineIdx === stepIdx || (idx === actList.length - 1 && !actList.some((x) => x.timelineIdx === stepIdx));
          return `
            <div class="ws-replay-act-history-row ${isCur ? 'is-current' : ''}" data-replay-jump-step="${item.timelineIdx}" title="点击跳转到此步">
              <span style="overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">#${idx + 1} ${escapeHtml(item.summary)}</span>
              <span style="color:#64748b; flex-shrink:0;">+${formatClockSec(item.elapsedSec)}</span>
            </div>
          `;
        }).join('');
        if (isOpen) {
          const cur = histEl.querySelector('.ws-replay-act-history-row.is-current');
          if (cur) cur.scrollIntoView({ block: 'nearest' });
        }
      }
    }

    const iframe = document.querySelector(`iframe[data-replay-act-id="${actId}"]`);
    if (!iframe) return;

    const st = state.replayIframeState[actId] || { appliedUpToIdx: -1, loaded: false, runToken: 0 };
    state.replayIframeState[actId] = st;

    const withActions = actList.filter((x) => Boolean(x.replayAction));
    if (!forceReset && st.loaded && stepIdx >= st.appliedUpToIdx) {
      const delta = withActions.filter((x) => x.timelineIdx > st.appliedUpToIdx && x.timelineIdx <= stepIdx);
      dispatchActionsToIframe(actId, iframe, delta, stepIdx);
      return;
    }

    const fullQueue = withActions.filter((x) => x.timelineIdx <= stepIdx);
    if (forceReset || stepIdx < st.appliedUpToIdx) {
      st.loaded = false;
      st.appliedUpToIdx = -1;
      st.pendingActions = fullQueue;
      state.replayResetNonces[actId] = Date.now();
      st.pendingTargetIdx = stepIdx;
      const url = new URL(iframe.src, window.location.origin);
      url.searchParams.set('_rr', String(state.replayResetNonces[actId]));
      iframe.src = `${url.pathname}${url.search}`;
      return;
    }

    // Not loaded yet
    st.pendingActions = fullQueue;
    st.pendingTargetIdx = stepIdx;
  }

  function renderReplayBarUI(snap) {
    const detail = state.replayDetail;
    const timeline = detail?.timeline || [];
    const stu = detail?.student || {};
    const total = timeline.length;
    const idx = state.replayIndex;

    const stuBadge = document.getElementById('wsReplayStudentBadge');
    if (stuBadge) {
      stuBadge.textContent = `${String(stu.studentNo || 0).padStart(2, '0')}号 ${stu.studentName || ''}`;
    }
    const statusTag = document.getElementById('wsReplayStatusTag');
    if (statusTag) {
      const stTxt = stu.status === 'submitted' ? '已提交' : (stu.status === 'in_progress' ? '进行中' : '未进入');
      statusTag.textContent = `· ${stTxt} · 共 ${total} 条记录`;
    }

    const navWrap = document.getElementById('wsReplayNavStudents');
    const prevStuBtn = document.getElementById('btnReplayPrevStudent');
    const nextStuBtn = document.getElementById('btnReplayNextStudent');
    if (navWrap && state.replayEmbedded) {
      navWrap.style.display = 'flex';
      if (prevStuBtn) prevStuBtn.disabled = !state.replayNavState.hasPrev;
      if (nextStuBtn) nextStuBtn.disabled = !state.replayNavState.hasNext;
    }

    const firstBtn = document.getElementById('btnWsReplayFirst');
    const prevBtn = document.getElementById('btnWsReplayPrev');
    const playBtn = document.getElementById('btnWsReplayPlay');
    const nextBtn = document.getElementById('btnWsReplayNext');
    const scrubber = document.getElementById('wsReplayScrubber');
    const stepText = document.getElementById('wsReplayStepText');
    const spotlight = document.getElementById('wsReplaySpotlight');
    const tlPanel = document.getElementById('wsReplayTimelinePanel');

    if (firstBtn) firstBtn.disabled = total === 0 || idx <= 0;
    if (prevBtn) prevBtn.disabled = total === 0 || idx <= 0;
    if (nextBtn) nextBtn.disabled = total === 0 || idx >= total - 1;
    if (playBtn) {
      playBtn.disabled = total <= 1;
      playBtn.textContent = state.replayPlaying ? '⏸ 暂停' : '▶ 播放复盘';
    }
    if (scrubber) {
      scrubber.max = String(Math.max(0, total - 1));
      scrubber.value = String(idx);
      scrubber.disabled = total <= 1;
    }

    const ev = snap?.currentEv || null;
    if (stepText) {
      stepText.textContent = total > 0
        ? `第 ${idx + 1} / ${total} 步 · +${formatClockSec(ev?.elapsedSec || 0)}`
        : '暂无操作记录';
    }

    if (spotlight) {
      if (!ev) {
        spotlight.innerHTML = '<span style="color:#94a3b8;">该生暂无操作时间线，当前显示学习单初始界面。</span>';
      } else {
        const pauseHtml = ev.gapSec >= 15
          ? `<span class="ws-replay-pause-badge">⏳ 此前停留思考 ${formatDurationSec(ev.gapSec)}</span>`
          : '';
        spotlight.innerHTML = `
          <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
            <span class="badge" style="background:#1d4ed8; color:#fff;">${escapeHtml(ev.activityTitle || '学习单')}</span>
            <strong>${escapeHtml(ev.summary || '')}</strong>
          </div>
          <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
            ${pauseHtml}
            <span style="color:#94a3b8;">${escapeHtml(ev.serverTs || '')}</span>
          </div>
        `;
      }
    }

    if (tlPanel) {
      tlPanel.style.display = state.replayTimelineOpen ? 'flex' : 'none';
      if (state.replayTimelineOpen) {
        tlPanel.innerHTML = timeline.length > 0
          ? timeline.map((tEv, tIdx) => `
              <div class="ws-replay-tl-row ${tIdx === idx ? 'is-current' : ''}" data-ws-replay-goto="${tIdx}">
                <span style="overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">#${tIdx + 1} ${escapeHtml(tEv.summary)}</span>
                <span style="flex-shrink:0; opacity:0.8;">+${formatClockSec(tEv.elapsedSec)}</span>
              </div>
            `).join('')
          : '<div style="padding:8px; color:#94a3b8; font-size:12px;">暂无操作记录</div>';
        const curRow = tlPanel.querySelector('.ws-replay-tl-row.is-current');
        if (curRow) curRow.scrollIntoView({ block: 'nearest' });
      }
    }
  }

  function applyReplayStep(stepIdx, options = {}) {
    const detail = state.replayDetail;
    if (!detail) return;
    const timeline = detail.timeline || [];
    const clamped = timeline.length > 0 ? Math.max(0, Math.min(stepIdx, timeline.length - 1)) : 0;
    state.replayIndex = clamped;

    const snap = reconstructReplayState(detail, clamped);
    state.attempt = { ...(detail.student || {}), unlockedStep: snap.unlockedStep };
    state.answersByItem = snap.answersByItem;
    state.hintsByKey = snap.hintsByKey;
    state.replayLastChangedItemId = snap.lastChangedItemId;
    state.activeStepIndex = snap.activeStepIndex;

    renderStepNav();
    syncVisibleActivities();
    renderBottomActionCards();
    renderReplayBarUI(snap);
    if (snap.currentActivityId) {
      syncReplayIframe(snap.currentActivityId, clamped, snap.interactionsByAct, Boolean(options.forceIframeReset));
    }
  }

  function scheduleNextReplayTick() {
    if (!state.replayPlaying || !state.replayDetail) return;
    const timeline = state.replayDetail.timeline || [];
    if (state.replayIndex >= timeline.length - 1) {
      state.replayPlaying = false;
      renderReplayBarUI(reconstructReplayState(state.replayDetail, state.replayIndex));
      return;
    }
    const nextEv = timeline[state.replayIndex + 1];
    const rawDelay = (Number(nextEv?.gapSec) || 1) * 1000 / (state.replaySpeed || 2);
    const delayMs = Math.max(300, Math.min(1800, rawDelay));
    state.replayTimer = setTimeout(() => {
      if (!state.replayPlaying) return;
      applyReplayStep(state.replayIndex + 1);
      scheduleNextReplayTick();
    }, delayMs);
  }

  async function loadReplayStudent(batchId, studentNo, initialStep = 0, navState = null) {
    stopReplayTimer();
    if (navState) state.replayNavState = navState;
    state.replayIframeState = {};
    state.replayResetNonces = {};
    state.replayActHistoryOpen = {};

    const res = await fetch(`/api/classroom/batches/${batchId}/students/${studentNo}`);
    const json = await res.json().catch(() => ({}));
    if (res.status === 401 || !json.success || !json.data) {
      document.getElementById('wsWorkspace').style.display = 'none';
      document.getElementById('wsJoinCard').style.display = 'block';
      const body = document.querySelector('#wsJoinCard .card-body');
      if (body) {
        body.innerHTML = `
          <div class="notice notice-error" style="display:block;">
            ${res.status === 401 ? '请先登录教师工作台，再查看学生作答复盘。' : escapeHtml(json.message || '加载学生复盘数据失败')}
          </div>
          <a href="/teacher" class="btn btn-primary btn-block" style="margin-top:10px;">前往教师工作台登录</a>
        `;
      }
      return;
    }

    const d = json.data;
    state.replayDetail = d;
    state.batch = d.batch;
    state.template = d.template || {
      id: d.batch?.templateId || '',
      version: d.batch?.templateVersion || '1.0',
      title: d.batch?.title || '课堂学习单',
      config: { activities: d.templateActivities || [] },
      htmlFiles: []
    };

    document.getElementById('wsJoinCard').style.display = 'none';
    document.getElementById('wsWorkspace').style.display = 'block';
    document.getElementById('wsReplayBar').style.display = 'flex';
    document.getElementById('wsHeaderTitle').textContent = state.template.title;
    document.getElementById('wsHeaderSub').textContent = '学生作答界面复盘';
    document.getElementById('wsLessonKicker').textContent = state.template.config?.subtitle || '课堂学习单 · 复盘模式';
    document.getElementById('wsLessonTitle').textContent = state.template.title;
    document.getElementById('wsIdentityBadge').textContent = `${String(d.student.studentNo).padStart(2, '0')}号 ${d.student.studentName || ''}`;
    document.getElementById('wsCoreQuestion').innerHTML = `<strong>核心问题：</strong>${escapeHtml(state.template.config?.coreQuestion || '')}`;
    document.getElementById('wsActivitiesContainer').innerHTML = '';

    applyReplayStep(Number(initialStep) || 0, { forceIframeReset: false });
  }

  function notifyReplayParent(action) {
    if (!state.replayEmbedded || !window.parent || window.parent === window) return;
    try {
      window.parent.postMessage({
        source: 'classroom_replay_host',
        action
      }, window.location.origin);
    } catch (e) {}
  }

  async function initReplayMode(params) {
    state.isReplay = true;
    state.replayEmbedded = params.get('embedded') === '1';
    if (state.replayEmbedded) {
      document.body.classList.add('is-replay-embedded');
      const closeBtn = document.getElementById('btnWsReplayClose');
      if (closeBtn) closeBtn.style.display = 'inline-block';
    }

    document.getElementById('btnWsReplayFirst')?.addEventListener('click', () => {
      stopReplayTimer();
      applyReplayStep(0);
    });
    document.getElementById('btnWsReplayPrev')?.addEventListener('click', () => {
      stopReplayTimer();
      applyReplayStep(state.replayIndex - 1);
    });
    document.getElementById('btnWsReplayNext')?.addEventListener('click', () => {
      stopReplayTimer();
      applyReplayStep(state.replayIndex + 1);
    });
    document.getElementById('btnWsReplayPlay')?.addEventListener('click', () => {
      const timeline = state.replayDetail?.timeline || [];
      if (state.replayPlaying) {
        stopReplayTimer();
        renderReplayBarUI(reconstructReplayState(state.replayDetail, state.replayIndex));
      } else if (timeline.length > 1) {
        if (state.replayIndex >= timeline.length - 1) applyReplayStep(0);
        state.replayPlaying = true;
        renderReplayBarUI(reconstructReplayState(state.replayDetail, state.replayIndex));
        scheduleNextReplayTick();
      }
    });
    document.getElementById('wsReplaySpeedSelect')?.addEventListener('change', (e) => {
      state.replaySpeed = Number(e.target.value) || 2;
    });
    document.getElementById('wsReplayScrubber')?.addEventListener('input', (e) => {
      stopReplayTimer();
      applyReplayStep(Number(e.target.value) || 0);
    });
    document.getElementById('btnWsReplayToggleTimeline')?.addEventListener('click', () => {
      state.replayTimelineOpen = !state.replayTimelineOpen;
      renderReplayBarUI(reconstructReplayState(state.replayDetail, state.replayIndex));
    });
    document.getElementById('wsReplayTimelinePanel')?.addEventListener('click', (e) => {
      const row = e.target.closest('[data-ws-replay-goto]');
      if (!row) return;
      stopReplayTimer();
      applyReplayStep(Number(row.dataset.wsReplayGoto) || 0);
    });
    document.getElementById('btnWsReplayClose')?.addEventListener('click', () => {
      stopReplayTimer();
      notifyReplayParent('close');
    });
    document.getElementById('btnReplayPrevStudent')?.addEventListener('click', () => {
      stopReplayTimer();
      notifyReplayParent('prev_student');
    });
    document.getElementById('btnReplayNextStudent')?.addEventListener('click', () => {
      stopReplayTimer();
      notifyReplayParent('next_student');
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && state.isReplay && state.replayEmbedded) {
        stopReplayTimer();
        notifyReplayParent('close');
      }
    });

    window.addEventListener('message', (event) => {
      if (event.origin !== window.location.origin) return;
      const d = event.data;
      if (!d || d.source !== 'classroom_replay_parent') return;
      if (d.action === 'load_student') {
        loadReplayStudent(d.batchId, d.studentNo, d.step || 0, d.navState || null);
      } else if (d.action === 'pause') {
        stopReplayTimer();
        if (state.replayDetail) {
          renderReplayBarUI(reconstructReplayState(state.replayDetail, state.replayIndex));
        }
      }
    });

    const batchId = Number(params.get('batchId')) || 0;
    const studentNo = Number(params.get('studentNo')) || 0;
    const step = Number(params.get('step')) || 0;
    const navState = {
      hasPrev: params.get('hasPrev') === '1',
      hasNext: params.get('hasNext') === '1'
    };
    if (batchId && studentNo) {
      await loadReplayStudent(batchId, studentNo, step, navState);
    }
  }

  async function initDemoMode(params) {
    state.isDemo = true;
    const qs = new URLSearchParams();
    if (params.get('batchId')) qs.set('batchId', params.get('batchId'));
    if (params.get('templateId')) qs.set('templateId', params.get('templateId'));
    if (params.get('version')) qs.set('version', params.get('version'));

    try {
      const res = await fetch(`/api/classroom/demo/template?${qs.toString()}`);
      const json = await res.json().catch(() => ({}));
      if (res.status === 401 || !json.success || !json.data) {
        document.getElementById('wsJoinCard').style.display = 'block';
        const body = document.querySelector('#wsJoinCard .card-body');
        if (body) {
          body.innerHTML = `
            <div class="notice notice-error" style="display:block;">
              ${res.status === 401 ? '请先登录教师工作台，再打开「教师演示模式」。' : escapeHtml(json.message || '加载演示课程失败')}
            </div>
            <a href="/teacher" class="btn btn-primary btn-block" style="margin-top:10px;">前往教师工作台登录</a>
          `;
        }
        return;
      }

      const d = json.data;
      state.batch = d.batch;
      state.template = d.template;
      state.attempt = { unlockedStep: 1, status: 'in_progress' };
      state.answersByItem = {};
      state.hintsByKey = {};
      state.activeStepIndex = 0;

      document.getElementById('wsDemoBar').style.display = 'flex';
      document.getElementById('wsJoinCard').style.display = 'none';
      document.getElementById('wsWorkspace').style.display = 'block';
      document.getElementById('wsHeaderTitle').textContent = state.template.title;
      document.getElementById('wsHeaderSub').textContent = '教师演示讲解模式';
      document.getElementById('wsLessonKicker').textContent = state.template.config?.subtitle || '课堂学习单 · 教师演示';
      document.getElementById('wsLessonTitle').textContent = state.template.title;
      document.getElementById('wsIdentityBadge').textContent = '教师演示';
      document.getElementById('wsCoreQuestion').innerHTML = `<strong>核心问题：</strong>${escapeHtml(state.template.config?.coreQuestion || '')}`;
      setSyncPill('ok', '演示模式');

      const refreshDemoView = () => {
        renderStepNav();
        document.getElementById('wsActivitiesContainer').innerHTML = '';
        syncVisibleActivities();
        renderBottomActionCards();
      };

      document.getElementById('btnDemoReset')?.addEventListener('click', () => {
        state.answersByItem = {};
        state.hintsByKey = {};
        state.liveLogByAct = {};
        state.demoResetNonce = Date.now();
        state.attempt = { unlockedStep: 1, status: 'in_progress' };
        state.activeStepIndex = 0;
        refreshDemoView();
      });

      document.getElementById('btnDemoCollapse')?.addEventListener('click', () => {
        document.getElementById('wsDemoBar').style.display = 'none';
        document.getElementById('wsDemoExpandBtn').style.display = 'inline-block';
      });
      document.getElementById('wsDemoExpandBtn')?.addEventListener('click', () => {
        document.getElementById('wsDemoBar').style.display = 'flex';
        document.getElementById('wsDemoExpandBtn').style.display = 'none';
      });

      refreshDemoView();
    } catch (e) {
      alert('连接服务器失败，无法启动教师演示模式');
    }
  }

      return {
        initReplayMode,
        initDemoMode,
        stopReplayTimer
      };
    }
  };
})();
