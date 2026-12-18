(function () {
  'use strict';

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function getOrCreateDeviceId() {
    try {
      let id = localStorage.getItem('hw_device_id');
      if (!id || id.length < 6) {
        id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`.slice(0, 16);
        localStorage.setItem('hw_device_id', id);
      }
      return id;
    } catch (e) {
      return '';
    }
  }

  function nowLocalStr() {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  }

  const state = {
    isDemo: false,
    isReplay: false,
    replayEmbedded: false,
    replayDetail: null,
    replayIndex: 0,
    replayPlaying: false,
    replaySpeed: 2,
    replayTimer: null,
    replayLastChangedItemId: '',
    replayIframeState: {},
    replayResetNonces: {},
    replayActHistoryOpen: {},
    replayNavState: { hasPrev: false, hasNext: false },
    replayTimelineOpen: false,
    demoResetNonce: 0,
    activeStepIndex: 0,
    batchId: null,
    className: '',
    studentNo: null,
    token: '',
    batch: null,
    template: null,
    attempt: null,
    answersByItem: {},
    hintsByKey: {},
    liveLogByAct: {},
    pendingEvents: [],
    seqCounter: 0,
    isFlushing: false,
    saveTimers: {}
  };

  function queueStorageKey() {
    return `classroom_queue_${state.batchId || '0'}_${state.studentNo || '0'}`;
  }

  function saveLocalQueue() {
    try {
      localStorage.setItem(queueStorageKey(), JSON.stringify({
        seqCounter: state.seqCounter,
        pendingEvents: state.pendingEvents
      }));
    } catch (e) {}
  }

  function loadLocalQueue() {
    try {
      const raw = localStorage.getItem(queueStorageKey());
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed.pendingEvents)) state.pendingEvents = parsed.pendingEvents;
      if (Number.isFinite(parsed.seqCounter)) {
        state.seqCounter = Math.max(state.seqCounter, parsed.seqCounter);
      }
    } catch (e) {}
  }

  function setSyncPill(mode, text) {
    const el = document.getElementById('wsSyncPill');
    if (!el) return;
    el.style.display = 'inline-flex';
    el.className = `ws-sync-pill is-${mode}`;
    el.textContent = text;
  }

  async function apiFetch(url, options = {}) {
    const headers = { ...(options.headers || {}) };
    if (state.token) headers['X-Classroom-Token'] = state.token;
    if (options.body && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
    const res = await fetch(url, { ...options, headers });
    const json = await res.json().catch(() => ({}));
    return { status: res.status, ok: res.ok, json };
  }

  function effectiveUnlockedStep() {
    const acts = state.template?.config?.activities || [];
    if (state.isDemo) return Math.max(1, acts.length);
    if (state.isReplay) return Math.max(1, Number(state.attempt?.unlockedStep) || 1);
    if (state.batch?.control?.unlockAllSteps) return Math.max(1, acts.length);
    return Math.max(1, Number(state.attempt?.unlockedStep) || 1);
  }

  function enqueueEvent({ activityId = '', itemId = '', runId = '', eventType, payload = {} }, urgent = false) {
    if (state.isDemo || state.isReplay) return;
    state.seqCounter += 1;
    const ev = {
      eventId: `ev_${state.studentNo || 0}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
      seq: state.seqCounter,
      activityId,
      itemId,
      runId,
      eventType,
      payload,
      clientTs: nowLocalStr()
    };
    state.pendingEvents.push(ev);
    saveLocalQueue();
    if (urgent || state.pendingEvents.length >= 5) {
      flushEvents(false);
    } else {
      setSyncPill('pending', `待同步 (${state.pendingEvents.length})`);
    }
  }

  async function flushEvents(allowFlushClosed = false) {
    if (state.isFlushing || state.pendingEvents.length === 0 || !state.token) return;
    state.isFlushing = true;
    const batchSlice = state.pendingEvents.slice(0, 30);
    try {
      const { status, json } = await apiFetch('/api/classroom/events', {
        method: 'POST',
        body: JSON.stringify({ events: batchSlice, flush: allowFlushClosed }),
        signal: AbortSignal.timeout(3500)
      });
      if (json.success && json.data) {
        const ackSet = new Set(json.data.ackEventIds || []);
        state.pendingEvents = state.pendingEvents.filter((e) => !ackSet.has(e.eventId));
        saveLocalQueue();
        if (json.data.batch) applyBatchState(json.data.batch);
        setSyncPill(
          state.pendingEvents.length > 0 ? 'pending' : 'ok',
          state.pendingEvents.length > 0 ? `待同步 (${state.pendingEvents.length})` : '已同步'
        );
      } else if (status === 403) {
        setSyncPill('error', '本批次已结束');
      }
    } catch (e) {
      setSyncPill('pending', `离线暂存 (${state.pendingEvents.length})，联网后自动补传`);
    } finally {
      state.isFlushing = false;
    }
  }

  function applyBatchState(batch, newTemplate = null) {
    let needRefresh = false;
    if (newTemplate && state.template) {
      const oldSig = `${state.template.updatedAt || ''}_${state.template.config?.appUpdatedAt || ''}`;
      const newSig = `${newTemplate.updatedAt || ''}_${newTemplate.config?.appUpdatedAt || ''}`;
      if (oldSig !== newSig) {
        state.template = newTemplate;
        needRefresh = true;
      }
    }
    if (batch) {
      const prevUnlockAll = Boolean(state.batch?.control?.unlockAllSteps);
      const nextUnlockAll = Boolean(batch.control?.unlockAllSteps);
      const prevStatus = state.batch?.status;
      state.batch = batch;
      renderStatusBanner();
      if ((!prevUnlockAll && nextUnlockAll) || prevStatus !== batch.status) {
        needRefresh = true;
      }
    }
    if (needRefresh) {
      document.getElementById('wsHeaderTitle').textContent = state.template.title;
      document.getElementById('wsLessonTitle').textContent = state.template.title;
      document.getElementById('wsCoreQuestion').innerHTML = `<strong>核心问题：</strong>${escapeHtml(state.template.config?.coreQuestion || '')}`;
      renderStepNav();
      document.getElementById('wsActivitiesContainer').innerHTML = '';
      syncVisibleActivities();
      renderBottomActionCards();
    }
  }

  function renderStatusBanner() {
    const banner = document.getElementById('wsStatusBanner');
    const submitBtn = document.getElementById('btnSubmitWorksheet');
    if (!banner) return;

    if (state.attempt?.status === 'submitted') {
      banner.className = 'ws-status-banner';
      banner.style.display = 'block';
      banner.textContent = `学习单已提交（${state.attempt.submittedAt || ''}），答案已锁定。`;
      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.textContent = '已提交学习单';
      }
      return;
    }

    if (state.batch && state.batch.status !== 'active') {
      banner.className = 'ws-status-banner is-closed';
      banner.style.display = 'block';
      banner.textContent = '老师已结束本批次学习单，当前内容为只读状态。';
      if (submitBtn) submitBtn.disabled = true;
      return;
    }

    banner.style.display = 'none';
  }

  function isItemComplete(item) {
    if (item.required === false) return true;
    const ans = state.answersByItem[item.id]?.answer;
    if (item.type === 'table') {
      const cells = (ans && ans.cells) || {};
      const rows = item.rows || [];
      for (let r = 0; r < rows.length; r++) {
        for (let c = 0; c < (rows[r] || []).length; c++) {
          const cell = rows[r][c];
          if (cell && (cell.type === 'input' || cell.type === 'choice')) {
            if (!String(cells[`${r}_${c}`] || '').trim()) return false;
          }
        }
      }
      return true;
    }
    return String(ans?.value ?? '').trim().length > 0;
  }

  function isActivityComplete(act) {
    for (const item of (act.items || [])) {
      if (!isItemComplete(item)) return false;
    }
    return true;
  }

  function renderStepNav() {
    const nav = document.getElementById('wsStepNav');
    if (!nav || !state.template) return;
    const acts = state.template.config?.activities || [];
    const unlocked = effectiveUnlockedStep();

    nav.innerHTML = acts.map((act, idx) => {
      const stepNum = idx + 1;
      const isUnlocked = stepNum <= unlocked;
      const isCurrent = idx === state.activeStepIndex;
      const isDone = isUnlocked && isActivityComplete(act);
      let cls = isDone ? 'is-done is-unlocked' : (isUnlocked ? 'is-unlocked' : 'is-locked');
      if (isCurrent) cls += ' is-current';
      const icon = isCurrent ? '▶' : (isDone ? '✓' : (isUnlocked ? `${stepNum}` : '🔒'));
      return `
        <button type="button" class="ws-step-pill ${cls}"
          data-step-idx="${idx}"
          data-step-jump="${escapeHtml(act.id)}"
          ${isUnlocked ? '' : 'disabled title="完成前面步骤后自动解锁"'}>
          <span>${icon}</span>
          <span>${escapeHtml(act.title.replace(/^活动[一二三四五\d]+[：:]\s*/, ''))}</span>
        </button>
      `;
    }).join('');
  }

  function renderItemBlock(act, item) {
    const saved = state.answersByItem[item.id];
    const draft = !state.isReplay && failed.get(item.id)?.answerObj;
    const val = (draft || saved?.answer)?.value ?? '';
    const readonly = state.attempt?.status==='submitted' || state.isReplay || state.batch?.status !== 'active';

    let inputHtml = '';
    if (item.type === 'table') {
      const cells = (draft || saved?.answer)?.cells || {};
      const headers = item.headers || [];
      const rows = item.rows || [];
      inputHtml = `
        <div class="ws-table-wrap">
          <table class="ws-table">
            <thead>
              <tr>
                ${headers.map((h) => `<th>${escapeHtml(h)}</th>`).join('')}
              </tr>
            </thead>
            <tbody>
              ${rows.map((row, rIdx) => `
                <tr>
                  ${row.map((cell, cIdx) => {
                    const key = `${rIdx}_${cIdx}`;
                    const cellVal = String(cells[key] || '');
                    if (cell.type === 'input') {
                      return `<td>
                        <input type="text" class="ws-cell-input"
                          data-ws-table-input
                          data-activity-id="${escapeHtml(act.id)}"
                          data-item-id="${escapeHtml(item.id)}"
                          data-cell-key="${key}"
                          value="${escapeHtml(cellVal)}"
                          placeholder="${escapeHtml(cell.placeholder || '请输入...')}"
                          ${readonly ? 'readonly' : ''}>
                      </td>`;
                    }
                    if (cell.type === 'choice') {
                      const isMulti = Boolean(cell.multi);
                      const selectedSet = isMulti
                        ? new Set(cellVal.split('、').map((s) => s.trim()).filter(Boolean))
                        : null;
                      return `<td>
                        <div class="ws-cell-choice-group"${isMulti ? ' title="可多选"' : ''}>
                          ${(cell.options || []).map((op) => {
                            const isSel = isMulti ? selectedSet.has(op) : cellVal === op;
                            return `
                            <button type="button" class="ws-cell-choice-btn ${isSel ? 'is-selected' : ''}"
                              data-ws-action="pick-table-choice"
                              data-activity-id="${escapeHtml(act.id)}"
                              data-item-id="${escapeHtml(item.id)}"
                              data-cell-key="${key}"
                              data-value="${escapeHtml(op)}"
                              ${isMulti ? 'data-multi="1"' : ''}
                              ${readonly ? 'disabled' : ''}>
                              ${escapeHtml(op)}
                            </button>`;
                          }).join('')}
                        </div>
                      </td>`;
                    }
                    return `<td class="ws-table-text">${escapeHtml(cell.text || '')}</td>`;
                  }).join('')}
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
        <div class="ws-paste-warn" id="pasteWarn_${escapeHtml(item.id)}">表格内容请自己动手填写，不支持粘贴。</div>
      `;
    } else if (item.type === 'single_choice') {
      inputHtml = `
        <div class="ws-choice-group">
          ${(item.options || []).map((opt) => `
            <button type="button" class="ws-choice-btn ${val === opt.value ? 'is-selected' : ''}"
              data-ws-action="pick-choice"
              data-activity-id="${escapeHtml(act.id)}"
              data-item-id="${escapeHtml(item.id)}"
              data-value="${escapeHtml(opt.value)}"
              ${readonly ? 'disabled' : ''}>
              ${escapeHtml(opt.label)}
            </button>
          `).join('')}
        </div>
      `;
    } else {
      inputHtml = `
        <textarea class="ws-textarea"
          data-ws-input="short-text"
          data-activity-id="${escapeHtml(act.id)}"
          data-item-id="${escapeHtml(item.id)}"
          placeholder="${escapeHtml(item.placeholder || '请自己动手输入你的观察或答案...')}"
          ${readonly ? 'readonly' : ''}>${escapeHtml(val)}</textarea>
        <div class="ws-paste-warn" id="pasteWarn_${escapeHtml(item.id)}">本题请自己动手输入，不支持粘贴或拖入文字。</div>
      `;
    }

    const itemHint = item.hint || '';
    const hintShown = (state.hintsByKey[item.id] || []).length > 0;
    const isReplayChanged = state.isReplay && state.replayLastChangedItemId === item.id;
    const pending = !state.isReplay && failed.get(item.id);
    const cardCls = [
      'ws-item-card',
      state.isReplay ? 'is-replay-readonly' : '',
      isReplayChanged ? 'is-replay-changed' : ''
    ].filter(Boolean).join(' ');

    return `
      <div class="${cardCls}" data-item-card="${escapeHtml(item.id)}">
        <div class="ws-item-label">${escapeHtml(item.label)}</div>
        ${inputHtml}
        <div class="ws-item-footer">
          <span class="ws-save-state" id="saveState_${escapeHtml(item.id)}" style="font-size:12px; color:var(--text-muted);">
            ${state.isReplay ? (saved ? '当时已记录' : '当时未填写') : (state.isDemo ? '演示模式（不入库）' : (pending?.reason === 'conflict' ? '另一页面改过这题，请核对后重选或编辑' : pending?.reason === 'retry' ? '暂未保存，稍后再试' : saved ? '已保存' : '待填写'))}
          </span>
          ${itemHint ? `
            <button type="button" class="btn btn-outline btn-sm"
              data-ws-action="request-hint"
              data-activity-id="${escapeHtml(act.id)}"
              data-item-id="${escapeHtml(item.id)}">
              💡 ${hintShown ? '隐藏提示' : '查看提示'}
            </button>
          ` : ''}
        </div>
        <div id="hintContainer_${escapeHtml(item.id)}" class="ws-hint-box" style="display:${hintShown ? 'block' : 'none'};">
          ${escapeHtml(itemHint)}
        </div>
      </div>
    `;
  }

  function buildActivityCardElement(act) {
    const cfg = state.template.config || {};
    const htmlFiles = new Set((state.template.htmlFiles || []).map((f) => f.filename));
    const iframeFile = String(act.iframeFile || '').trim();
    const hasIframeFile = Boolean(iframeFile) && htmlFiles.has(iframeFile);
    const rrNonce = state.replayResetNonces[act.id] ? `&_rr=${state.replayResetNonces[act.id]}` : '';
    const verParam = `v=${encodeURIComponent(String(cfg.appUpdatedAt || '1'))}${state.demoResetNonce ? `&_dr=${state.demoResetNonce}` : ''}${rrNonce}`;
    const rawQuery = String(act.iframeQuery || '').trim();
    const joiner = rawQuery ? (rawQuery.startsWith('?') ? `${rawQuery}&${verParam}` : `?${rawQuery}&${verParam}`) : `?${verParam}`;
    const iframeSrc = `/classroom-apps/${encodeURIComponent(state.template.id)}/${encodeURIComponent(iframeFile)}${joiner}`;
    const actHint = act.hint || '';
    const actHintShown = (state.hintsByKey[act.id] || []).length > 0;

    const section = document.createElement('section');
    section.className = 'ws-activity-card';
    section.id = `actCard_${act.id}`;

    const rightItemsHtml = `
      <div class="ws-question-box">${escapeHtml(act.question)}</div>
      ${actHint ? `
        <div id="hintContainer_act_${escapeHtml(act.id)}" class="ws-hint-box" style="display:${actHintShown ? 'block' : 'none'}; margin-top:0;">
          <strong>本步提示：</strong>${escapeHtml(actHint)}
        </div>
      ` : ''}
      <div class="ws-items-section">
        ${(act.items || []).map((item) => renderItemBlock(act, item)).join('')}
      </div>
    `;

    let bodyHtml = '';
    if (hasIframeFile) {
      bodyHtml = `
        <div class="ws-split-layout">
          <div class="ws-iframe-col">
            ${state.isReplay ? `<div class="ws-replay-iframe-bar" id="replayIframeBar_${escapeHtml(act.id)}"></div><div class="ws-replay-act-history" id="replayActHistory_${escapeHtml(act.id)}" style="display:none;"></div>` : ''}
            <div class="ws-iframe-wrap" data-iframe-wrap="${escapeHtml(act.id)}">
              <iframe class="ws-app-iframe"
                data-replay-act-id="${escapeHtml(act.id)}"
                src="${iframeSrc}"
                style="height: ${Number(act.iframeHeight) || 540}px;"
                title="${escapeHtml(act.title)}"
                loading="${state.isReplay ? 'eager' : 'lazy'}"></iframe>
            </div>
            <div class="ws-live-log-bar" id="liveLog_${escapeHtml(act.id)}"></div>
          </div>
          <div class="ws-items-col">
            ${rightItemsHtml}
          </div>
        </div>
      `;
    } else {
      bodyHtml = `
        ${iframeFile ? `
          <div style="padding:12px; border:1px dashed #cbd5e1; border-radius:8px; font-size:13px; color:var(--text-muted);">
            暂未上传互动网页文件（${escapeHtml(iframeFile)}），请直接完成下方记录。
          </div>
        ` : ''}
        ${rightItemsHtml}
      `;
    }

    section.innerHTML = `
      <div class="ws-activity-head">
        <div class="ws-activity-title">${escapeHtml(act.title)}</div>
        ${actHint ? `
          <button type="button" class="btn btn-outline btn-sm"
            data-ws-action="request-hint"
            data-activity-id="${escapeHtml(act.id)}"
            data-item-id="">
            💡 本步提示
          </button>
        ` : ''}
      </div>
      <div class="ws-activity-body">
        ${bodyHtml}
      </div>
    `;
    return section;
  }

  function refreshReplayActivityItems(act, el) {
    if (!el || !act) return;
    const sec = el.querySelector('.ws-items-section');
    if (sec) {
      sec.innerHTML = (act.items || []).map((item) => renderItemBlock(act, item)).join('');
    }
    const actHintBox = document.getElementById(`hintContainer_act_${act.id}`);
    if (actHintBox) {
      actHintBox.style.display = (state.hintsByKey[act.id] || []).length > 0 ? 'block' : 'none';
    }
    if (state.replayLastChangedItemId) {
      const changedEl = el.querySelector(`[data-item-card="${state.replayLastChangedItemId}"]`);
      if (changedEl) {
        changedEl.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      }
    }
  }

  // Append newly unlocked activities without destroying existing mounted iframes, showing only activeStepIndex
  function syncVisibleActivities() {
    const container = document.getElementById('wsActivitiesContainer');
    if (!container || !state.template) return;

    const acts = state.template.config?.activities || [];
    const unlocked = effectiveUnlockedStep();
    if (state.activeStepIndex >= unlocked) {
      state.activeStepIndex = Math.max(0, unlocked - 1);
    }
    if (state.activeStepIndex < 0) state.activeStepIndex = 0;

    for (let i = 0; i < acts.length; i++) {
      const act = acts[i];
      let el = document.getElementById(`actCard_${act.id}`);
      if (i + 1 <= unlocked) {
        if (!el) {
          el = buildActivityCardElement(act);
          container.appendChild(el);
          if (state.isReplay) {
            const ifr = el.querySelector('iframe[data-replay-act-id]');
            if (ifr) bindReplayIframeLoad(act.id, ifr);
          }
        } else if (state.isReplay) {
          refreshReplayActivityItems(act, el);
        }
        el.style.display = i === state.activeStepIndex ? 'block' : 'none';
      } else if (el) {
        el.remove();
        if (state.isReplay) delete state.replayIframeState[act.id];
      }
    }
  }

  function renderBottomActionCards() {
    const nextCard = document.getElementById('wsNextCard');
    const submitCard = document.getElementById('wsSubmitCard');
    const nextTitle = document.getElementById('wsNextTitle');
    const acts = state.template?.config?.activities || [];
    const unlocked = effectiveUnlockedStep();

    if (state.isReplay) {
      if (nextCard) nextCard.style.display = 'none';
      if (submitCard) submitCard.style.display = 'none';
      return;
    }

    if (acts.length === 0) return;

    if (unlocked < acts.length && state.activeStepIndex === unlocked - 1) {
      const nextAct = acts[unlocked];
      if (nextCard) {
        nextCard.style.display = 'flex';
        if (nextTitle) nextTitle.textContent = `完成本活动后解锁：${nextAct.title}`;
      }
      if (submitCard) submitCard.style.display = 'none';
    } else if (unlocked >= acts.length && state.activeStepIndex === acts.length - 1) {
      if (nextCard) nextCard.style.display = 'none';
      if (submitCard) {
        submitCard.style.display = state.isDemo ? 'none' : 'flex';
      }
    } else {
      if (nextCard) nextCard.style.display = 'none';
      if (submitCard) submitCard.style.display = 'none';
    }
  }

  // Serialize writes per question so rapid edits always use the latest version.
  const saving = new Map(), failed = new Map();
  function showActionHint(id, message) {
    const el = document.getElementById(id);
    if (!el) return;
    el.textContent = message;
    el.hidden = !message;
  }

  function acceptSubmitted(attempt, answers = []) {
    if (attempt?.status !== 'submitted') return false;
    if (state.attempt?.status !== 'submitted') {
      state.attempt = attempt;
      const snap = attempt.submittedSnapshot?.items;
      state.answersByItem = Object.fromEntries((Array.isArray(snap) ? snap : answers).map(a => [a.itemId, a]));
      failed.clear();
      for (const timer of Object.values(state.saveTimers)) clearTimeout(timer);
      state.saveTimers = {};
      for (const act of state.template?.config?.activities || []) {
        const sec = document.getElementById('actCard_' + act.id)?.querySelector('.ws-items-section');
        if (sec) sec.innerHTML = act.items.map(item => renderItemBlock(act, item)).join('');
      }
      setSyncPill('ok', '已交卷');
      renderStatusBanner();
      renderStepNav();
    }
    showActionHint('wsSubmitFeedback', '已交卷，不用再交。');
    showActionHint('wsNextFeedback', '');
    return true;
  }

  async function confirmSubmitted() {
    if (state.attempt?.status === 'submitted') return true;
    try {
      const { json } = await apiFetch('/api/classroom/attempt/state', { signal: AbortSignal.timeout(4500) });
      return json.success && acceptSubmitted(json.data?.attempt, json.data?.answers || []);
    } catch (_) { return false; }
  }

  function sameAnswer(a, b) {
    const normalize = v => Array.isArray(v) ? v.map(normalize) :
      v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, normalize(v[k])])) : v;
    return JSON.stringify(normalize(a)) === JSON.stringify(normalize(b));
  }
  let submitting = false;
  function saveItemAnswer(activityId, itemId, answerObj) {
    if (state.attempt?.status === 'submitted' || state.isReplay) return;
    const job = (saving.get(itemId) || Promise.resolve()).then(async () => {
      if (state.attempt?.status === 'submitted') return;
      const outcome = await persistAnswer(activityId, itemId, answerObj);
      if (outcome === true || state.isDemo || state.attempt?.status === 'submitted') failed.delete(itemId);
      else failed.set(itemId, { activityId, answerObj, reason: outcome });
    });
    saving.set(itemId, job);
    job.finally(()=>{if(saving.get(itemId)===job)saving.delete(itemId);});
    return job;
  }
  async function flushAnswers(feedbackId) {
    for(const [id,timer] of Object.entries(state.saveTimers)){
      clearTimeout(timer);
      delete state.saveTimers[id];
      const node=Array.from(document.querySelectorAll('[data-ws-input="short-text"],[data-ws-table-input]')).find(el=>el.dataset.itemId===id);
      if(node)saveItemAnswer(node.dataset.activityId,id,node.matches('[data-ws-table-input]')?{cells:collectTableCells(id)}:{value:node.value});
    }
    while(saving.size)await Promise.all([...saving.values()]);
    if (state.attempt?.status === 'submitted') return false;
    if (!failed.size) return true;
    if ([...failed.values()].some(x => x.reason === 'submitted') && await confirmSubmitted()) return false;
    // Retry temporary failures once using the actual last answer, not just the input currently in view.
    for (const [id, entry] of failed) {
      if (entry.reason === 'retry') saveItemAnswer(entry.activityId, id, entry.answerObj);
    }
    while (saving.size) await Promise.all([...saving.values()]);
    if (state.attempt?.status === 'submitted') return false;
    if (!failed.size) return true;
    if (await confirmSubmitted()) return false;
    const reasons = [...failed.values()].map(x => x.reason);
    showActionHint(feedbackId, reasons.includes('closed') ? '老师已结束本次学习单。' :
      reasons.includes('conflict') ? '有题目在另一个页面改过，请核对题目旁的提示后再试。' :
      '答案还在这个页面。请别关页面，稍后再点一次。');
    return false;
  }
  async function persistAnswer(activityId, itemId, answerObj) {
    const saveEl = document.getElementById(`saveState_${itemId}`);
    const payloadAnswer = (answerObj && typeof answerObj === 'object') ? answerObj : { value: String(answerObj ?? '') };

    if (state.isReplay) return;
    if (state.isDemo) {
      const prevVer = state.answersByItem[itemId]?.version || 0;
      state.answersByItem[itemId] = {
        activityId,
        itemId,
        answer: payloadAnswer,
        version: prevVer + 1
      };
      if (saveEl) saveEl.textContent = '演示已记录（不入库）';
      renderStepNav();
      return;
    }

    if (saveEl) saveEl.textContent = '正在保存...';
    const existing = state.answersByItem[itemId];
    const baseVersion = existing ? existing.version : 0;

    try {
      const { status, json } = await apiFetch('/api/classroom/answers', {
        method: 'POST',
        body: JSON.stringify({
          activityId,
          itemId,
          answer: payloadAnswer,
          baseVersion,
          seq: ++state.seqCounter
        }),
        signal: AbortSignal.timeout(4500)
      });

      if (state.attempt?.status === 'submitted') return true;
      if (json.success && json.data?.answer) {
        state.answersByItem[itemId] = json.data.answer;
        if (saveEl) saveEl.textContent = '已保存';
        setSyncPill('ok', '已同步');
        renderStepNav();
        return true;
      } else if (status === 409 && json.data?.latestAnswer) {
        state.answersByItem[itemId] = json.data.latestAnswer;
        renderStepNav();
        if (sameAnswer(json.data.latestAnswer.answer, payloadAnswer)) {
          if (saveEl) saveEl.textContent = '已保存';
          return true;
        }
        if (saveEl) saveEl.textContent = '另一页面改过这题，请核对后重选或编辑';
        return 'conflict';
      } else if (json.code === 'ALREADY_SUBMITTED') {
        return 'submitted';
      } else if (json.code === 'BATCH_ENDED') {
        if (saveEl) saveEl.textContent = '老师已结束学习单';
        return 'closed';
      }
    } catch (_) {}
    if (state.attempt?.status === 'submitted') return true;
    if (saveEl) saveEl.textContent = '暂未保存，稍后再试';
    return 'retry';
  }

  function collectTableCells(itemId) {
    const existingCells = { ...(failed.get(itemId)?.answerObj?.cells || state.answersByItem[itemId]?.answer?.cells || {}) };
    document.querySelectorAll(`[data-ws-table-input][data-item-id="${itemId}"]`).forEach((inp) => {
      existingCells[inp.dataset.cellKey] = inp.value;
    });
    return existingCells;
  }

  async function unlockNextStep() {
    const acts = state.template?.config?.activities || [];
    const unlocked = effectiveUnlockedStep();
    if (unlocked >= acts.length) return;

    const currentAct = acts[unlocked - 1];
    showActionHint('wsNextFeedback', '');
    if(!await flushAnswers('wsNextFeedback'))return;

    // Validate required items are filled (not checking right/wrong)
    let firstMissingId = '';
    for (const item of (currentAct.items || [])) {
      const card = document.querySelector(`[data-item-card="${item.id}"]`);
      if (!isItemComplete(item)) {
        if (!firstMissingId) firstMissingId = item.id;
        card?.classList.add('is-missing-focus');
      } else {
        card?.classList.remove('is-missing-focus');
      }
    }

    if (firstMissingId) {
      const targetCard = document.querySelector(`[data-item-card="${firstMissingId}"]`);
      targetCard?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      const warnHint = document.getElementById('wsNextHint');
      if (warnHint) {
        warnHint.style.color = '#dc2626';
        warnHint.textContent = '当前活动还有标红的题目未填写，填完后再进入下一步哦。';
      }
      return;
    }

    const nextStep = unlocked + 1;
    if (state.isDemo) {
      state.attempt = { ...(state.attempt || {}), unlockedStep: nextStep };
      state.activeStepIndex = nextStep - 1;
      renderStepNav();
      syncVisibleActivities();
      renderBottomActionCards();
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }

    const btn = document.getElementById('btnUnlockNext');
    if (btn) btn.disabled = true;

    try {
      const { json } = await apiFetch('/api/classroom/attempt/unlock-next', {
        method: 'POST',
        body: JSON.stringify({ step: nextStep, seq: ++state.seqCounter })
      });
      if (json.success && json.data?.attempt) {
        state.attempt = json.data.attempt;
        state.activeStepIndex = nextStep - 1;
        renderStepNav();
        syncVisibleActivities();
        renderBottomActionCards();
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
    } catch (e) {
      showActionHint('wsNextFeedback', '暂时没能进入下一步，请再点一次。');
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function requestHint(activityId, itemId) {
    const boxId = itemId ? `hintContainer_${itemId}` : `hintContainer_act_${activityId}`;
    const box = document.getElementById(boxId);
    if (!box) return;

    if (box.style.display === 'block') {
      box.style.display = 'none';
      return;
    }

    box.style.display = 'block';
    const key = itemId || activityId;
    if (!state.hintsByKey[key]) state.hintsByKey[key] = [];
    if (state.hintsByKey[key].length === 0) {
      state.hintsByKey[key].push({ level: 1 });
      if (!state.isDemo && !state.isReplay) {
        try {
          await apiFetch('/api/classroom/hint', {
            method: 'POST',
            body: JSON.stringify({ activityId, itemId, seq: ++state.seqCounter })
          });
        } catch (e) {}
      }
    }
  }

  async function submitWorksheet() {
    if (state.isDemo || submitting || state.attempt?.status==='submitted') return;
    submitting=true;
    const area=document.getElementById('wsActivitiesContainer');
    if(area)area.inert=true;
    const btn = document.getElementById('btnSubmitWorksheet');
    if (btn) btn.disabled = true;
    showActionHint('wsSubmitFeedback', '正在交卷，请稍等…');
    try {
      if (!await flushAnswers('wsSubmitFeedback')) return;
      await flushEvents(false);
      const { json } = await apiFetch('/api/classroom/submit', {
        method: 'POST',
        body: JSON.stringify({ seq: ++state.seqCounter }),
        signal: AbortSignal.timeout(6500)
      });
      if (json.success && acceptSubmitted(json.data?.attempt)) return;
      if (await confirmSubmitted()) return;
      showActionHint('wsSubmitFeedback', json.code === 'BATCH_ENDED' ?
        '老师已结束本次学习单。' : '还没确认交卷，请别关页面，稍后再点一次。');
    } catch (_) {
      if (!await confirmSubmitted()) {
        showActionHint('wsSubmitFeedback', '还没确认交卷，请别关页面，稍后再点一次。');
      }
    } finally {
      submitting=false;
      if(area)area.inert=false;
      if(btn)btn.disabled=state.attempt?.status==='submitted'||state.batch?.status!=='active';
    }
  }

  async function joinWorksheet({ batchId, className, studentNo }) {
    const notice = document.getElementById('wsJoinNotice');
    if (notice) notice.style.display = 'none';

    try {
      const res = await fetch('/api/classroom/join', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          batchId: batchId ? Number(batchId) : undefined,
          className,
          studentNo: Number(studentNo),
          deviceId: getOrCreateDeviceId()
        })
      });
      const json = await res.json();
      if (!json.success || !json.data) {
        if (notice) {
          notice.className = 'notice notice-error';
          notice.style.display = 'block';
          notice.textContent = json.message || '进入课堂失败';
        }
        return false;
      }

      const d = json.data;
      state.batchId = d.batch.id;
      state.className = d.batch.className;
      state.studentNo = d.attempt.studentNo;
      state.token = d.token;
      state.batch = d.batch;
      state.template = d.template;
      state.attempt = d.attempt;
      state.seqCounter = Math.max(state.seqCounter, d.attempt.lastAckSeq || 0);

      state.answersByItem = {};
      for (const a of (d.answers || [])) {
        state.answersByItem[a.itemId] = a;
      }
      state.hintsByKey = d.grantedHints || {};

      try {
        localStorage.setItem('last_class_name', state.className);
        localStorage.setItem('last_student_no', String(state.studentNo));
      } catch (e) {}

      loadLocalQueue();

      document.getElementById('wsJoinCard').style.display = 'none';
      document.getElementById('wsWorkspace').style.display = 'block';

      document.getElementById('wsHeaderTitle').textContent = state.template.title;
      document.getElementById('wsHeaderSub').textContent = `${state.className} · ${String(state.studentNo).padStart(2, '0')}号`;
      document.getElementById('wsLessonKicker').textContent = state.template.config?.subtitle || '课堂学习单';
      document.getElementById('wsLessonTitle').textContent = state.template.title;
      document.getElementById('wsIdentityBadge').textContent = `${state.className} · ${String(state.studentNo).padStart(2, '0')}号`;
      document.getElementById('wsCoreQuestion').innerHTML = `<strong>核心问题：</strong>${escapeHtml(state.template.config?.coreQuestion || '')}`;
      state.activeStepIndex = Math.max(0, effectiveUnlockedStep() - 1);

      setSyncPill('ok', '已同步');
      renderStatusBanner();
      renderStepNav();
      document.getElementById('wsActivitiesContainer').innerHTML = '';
      syncVisibleActivities();
      renderBottomActionCards();

      if (state.pendingEvents.length > 0) flushEvents(false);
      return true;
    } catch (e) {
      if (notice) {
        notice.className = 'notice notice-error';
        notice.style.display = 'block';
        notice.textContent = '连接服务器失败，请检查网络';
      }
      return false;
    }
  }

  async function initJoinSelectors(defaultClassName, defaultStudentNo) {
    const classSel = document.getElementById('wsClassSelect');
    const noSel = document.getElementById('wsStudentNoSelect');
    if (!classSel || !noSel) return;

    async function loadNos(cls) {
      if (!cls) {
        noSel.innerHTML = '<option value="">-- 请先选择班级 --</option>';
        return;
      }
      const r = await fetch(`/api/classes/student-nos?class_name=${encodeURIComponent(cls)}`);
      const j = await r.json();
      const nos = j.success && Array.isArray(j.data) ? j.data : [];
      noSel.innerHTML = '<option value="">-- 请选择学号 --</option>';
      for (const n of nos) {
        const opt = document.createElement('option');
        opt.value = String(n);
        opt.textContent = `${String(n).padStart(2, '0')} 号`;
        noSel.appendChild(opt);
      }
      if (defaultStudentNo) noSel.value = String(defaultStudentNo);
    }

    const res = await fetch('/api/classes');
    const json = await res.json();
    if (json.success && Array.isArray(json.data)) {
      for (const c of json.data) {
        const opt = document.createElement('option');
        opt.value = c.name;
        opt.textContent = c.name;
        classSel.appendChild(opt);
      }
      if (defaultClassName) {
        classSel.value = defaultClassName;
        await loadNos(defaultClassName);
      }
    }

    classSel.addEventListener('change', () => loadNos(classSel.value));
  }

  function showPasteWarning(itemId) {
    const el = document.getElementById(`pasteWarn_${itemId}`);
    if (!el) return;
    el.style.display = 'block';
    clearTimeout(el._hideTimer);
    el._hideTimer = setTimeout(() => {
      el.style.display = 'none';
    }, 2600);
  }

  function bindEvents() {
    document.getElementById('wsStepNav')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-step-jump]');
      if (!btn || btn.disabled) return;
      const idx = Number(btn.dataset.stepIdx);
      if (Number.isFinite(idx) && idx >= 0) {
        state.activeStepIndex = idx;
        renderStepNav();
        syncVisibleActivities();
        renderBottomActionCards();
      }
    });

    const container = document.getElementById('wsActivitiesContainer');
    if (container) {
      container.addEventListener('click', (e) => {
        const resetBtn = e.target.closest('[data-replay-reset-iframe]');
        if (resetBtn && state.isReplay) {
          stopReplayTimer();
          applyReplayStep(state.replayIndex, { forceIframeReset: true });
          return;
        }
        const toggleHistBtn = e.target.closest('[data-replay-toggle-act-history]');
        if (toggleHistBtn && state.isReplay) {
          const histActId = toggleHistBtn.dataset.replayToggleActHistory;
          if (histActId) {
            state.replayActHistoryOpen[histActId] = !state.replayActHistoryOpen[histActId];
            const histEl = document.getElementById(`replayActHistory_${histActId}`);
            if (histEl) {
              histEl.style.display = state.replayActHistoryOpen[histActId] ? 'flex' : 'none';
              if (state.replayActHistoryOpen[histActId]) {
                const cur = histEl.querySelector('.ws-replay-act-history-row.is-current');
                if (cur) cur.scrollIntoView({ block: 'nearest' });
              }
            }
          }
          return;
        }
        const jumpRow = e.target.closest('[data-replay-jump-step]');
        if (jumpRow && state.isReplay) {
          stopReplayTimer();
          applyReplayStep(Number(jumpRow.dataset.replayJumpStep) || 0);
          return;
        }
        const btn = e.target.closest('[data-ws-action]');
        if (!btn) return;
        const action = btn.dataset.wsAction;
        const actId = btn.dataset.activityId;
        if (state.isReplay) {
          if (action === 'request-hint') {
            requestHint(actId, btn.dataset.itemId || '');
          }
          return;
        }
        if (action === 'pick-choice') {
          const itemId = btn.dataset.itemId;
          const val = btn.dataset.value;
          btn.closest('.ws-choice-group')?.querySelectorAll('.ws-choice-btn').forEach((b) => {
            b.classList.toggle('is-selected', b === btn);
          });
          document.querySelector(`[data-item-card="${itemId}"]`)?.classList.remove('is-missing-focus');
          saveItemAnswer(actId, itemId, { value: val });
        } else if (action === 'pick-table-choice') {
          const itemId = btn.dataset.itemId;
          const key = btn.dataset.cellKey;
          const val = btn.dataset.value;
          const group = btn.closest('.ws-cell-choice-group');
          let nextVal = val;
          if (btn.dataset.multi === '1') {
            btn.classList.toggle('is-selected');
            nextVal = Array.from(group?.querySelectorAll('.ws-cell-choice-btn.is-selected') || [])
              .map((b) => b.dataset.value)
              .filter(Boolean)
              .join('、');
          } else {
            group?.querySelectorAll('.ws-cell-choice-btn').forEach((b) => {
              b.classList.toggle('is-selected', b === btn);
            });
          }
          const cells = collectTableCells(itemId);
          cells[key] = nextVal;
          state.answersByItem[itemId] = {
            ...(state.answersByItem[itemId] || { version: 0 }),
            answer: { cells }
          };
          document.querySelector(`[data-item-card="${itemId}"]`)?.classList.remove('is-missing-focus');
          saveItemAnswer(actId, itemId, { cells });
        } else if (action === 'request-hint') {
          requestHint(actId, btn.dataset.itemId || '');
        }
      });

      container.addEventListener('input', (e) => {
        if (state.isReplay) return;
        const ta = e.target.closest('[data-ws-input="short-text"]');
        if (ta) {
          const itemId = ta.dataset.itemId;
          const actId = ta.dataset.activityId;
          document.querySelector(`[data-item-card="${itemId}"]`)?.classList.remove('is-missing-focus');
          clearTimeout(state.saveTimers[itemId]);
          state.saveTimers[itemId] = setTimeout(() => {
            saveItemAnswer(actId, itemId, { value: ta.value });
          }, 700);
          return;
        }
        const cellInp = e.target.closest('[data-ws-table-input]');
        if (cellInp) {
          const itemId = cellInp.dataset.itemId;
          const actId = cellInp.dataset.activityId;
          document.querySelector(`[data-item-card="${itemId}"]`)?.classList.remove('is-missing-focus');
          clearTimeout(state.saveTimers[itemId]);
          state.saveTimers[itemId] = setTimeout(() => {
            saveItemAnswer(actId, itemId, { cells: collectTableCells(itemId) });
          }, 600);
        }
      });

      container.addEventListener('focusout', (e) => {
        if (state.isReplay) return;
        const ta = e.target.closest('[data-ws-input="short-text"]');
        if (ta) {
          const itemId = ta.dataset.itemId;
          const actId = ta.dataset.activityId;
          clearTimeout(state.saveTimers[itemId]);
          saveItemAnswer(actId, itemId, { value: ta.value });
          return;
        }
        const cellInp = e.target.closest('[data-ws-table-input]');
        if (cellInp) {
          const itemId = cellInp.dataset.itemId;
          const actId = cellInp.dataset.activityId;
          clearTimeout(state.saveTimers[itemId]);
          saveItemAnswer(actId, itemId, { cells: collectTableCells(itemId) });
        }
      });

      // Strict anti-paste on student text inputs & table cells
      ['paste', 'drop', 'contextmenu'].forEach((evName) => {
        container.addEventListener(evName, (e) => {
          const el = e.target.closest('[data-ws-input="short-text"], [data-ws-table-input]');
          if (!el) return;
          e.preventDefault();
          showPasteWarning(el.dataset.itemId);
        });
      });

      container.addEventListener('keydown', (e) => {
        const el = e.target.closest('[data-ws-input="short-text"], [data-ws-table-input]');
        if (!el) return;
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v') {
          e.preventDefault();
          showPasteWarning(el.dataset.itemId);
        }
      });
    }

    // Receive bridge events from embedded iframe apps
    window.addEventListener('message', (event) => {
      if (event.origin !== window.location.origin) return;
      if (state.isReplay) return;
      const d = event.data;
      if (!d || d.source !== 'classroom_app' || !d.eventType) return;
      const acts = state.template?.config?.activities || [];
      const tabIndex = Math.max(0, (Number(d.activityTab) || 1) - 1);
      const act = acts[tabIndex] || acts[0];
      if (!act) return;

      const info = state.liveLogByAct[act.id] || { count: 0, summary: '' };
      info.count += 1;
      if (d.payload?.summary) info.summary = d.payload.summary;
      state.liveLogByAct[act.id] = info;

      const bar = document.getElementById(`liveLog_${act.id}`);
      if (bar) {
        bar.classList.add('is-visible');
        bar.innerHTML = `
          <span>已记录互动实验 ${info.count} 次${info.summary ? ` · 最近：<strong>${escapeHtml(info.summary)}</strong>` : ''}</span>
          <span style="font-size:12px; color:#3b82f6;">自动同步至老师看板</span>
        `;
      }

      const urgent = ['run_completed', 'ambig_cut_changed', 'bpe_stage_changed', 'custom_sentence_run'].includes(d.eventType);
      enqueueEvent({
        activityId: act.id,
        eventType: d.eventType,
        payload: d.payload || {}
      }, urgent);
    });

    document.getElementById('btnUnlockNext')?.addEventListener('click', unlockNextStep);
    document.getElementById('btnSubmitWorksheet')?.addEventListener('click', submitWorksheet);

    async function sendHeartbeatPoll() {
      if (state.isDemo || state.isReplay || !state.token) return;
      try {
        const qs = `?pending=${encodeURIComponent(String(state.pendingEvents.length))}`;
        const { json } = await apiFetch(`/api/classroom/attempt/state${qs}`);
        if (json.success && json.data?.batch) {
          applyBatchState(json.data.batch, json.data.template || null);
          acceptSubmitted(json.data.attempt, json.data.answers || []);
        }
      } catch (e) {}
    }

    setInterval(() => {
      if (!state.isDemo && !state.isReplay) flushEvents(false);
    }, 2500);

    setInterval(() => {
      sendHeartbeatPoll();
    }, 5000);

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && !state.isDemo && !state.isReplay && state.token) {
        flushEvents(false);
        sendHeartbeatPoll();
      }
    });

    window.addEventListener('online', () => {
      if (!state.isDemo && !state.isReplay) flushEvents(false);
    });
  }


  let replayApi = null;

  function ensureReplayModule() {
    if (!replayApi && typeof window !== 'undefined' && window.WorksheetReplay) {
      replayApi = window.WorksheetReplay.create({
        state,
        escapeHtml,
        setSyncPill,
        apiFetch,
        renderStepNav,
        syncVisibleActivities,
        refreshReplayActivityItems,
        renderBottomActionCards
      });
    }
    return replayApi;
  }

  async function initReplayMode(params) {
    return ensureReplayModule()?.initReplayMode?.(params);
  }

  async function initDemoMode(params) {
    return ensureReplayModule()?.initDemoMode?.(params);
  }

  document.addEventListener('DOMContentLoaded', async () => {
    bindEvents();
    const params = new URLSearchParams(window.location.search);
    if (params.get('mode') === 'replay') {
      await initReplayMode(params);
      return;
    }
    if (params.get('mode') === 'demo') {
      await initDemoMode(params);
      return;
    }
    const batchId = params.get('batchId') || '';
    const className = params.get('className') || localStorage.getItem('last_class_name') || '';
    const studentNo = params.get('studentNo') || localStorage.getItem('last_student_no') || '';

    if (className && studentNo) {
      const ok = await joinWorksheet({ batchId, className, studentNo });
      if (ok) return;
    }

    document.getElementById('wsJoinCard').style.display = 'block';
    await initJoinSelectors(className, studentNo);
    document.getElementById('btnJoinWorksheet')?.addEventListener('click', () => {
      const cls = document.getElementById('wsClassSelect').value;
      const no = document.getElementById('wsStudentNoSelect').value;
      joinWorksheet({ batchId, className: cls, studentNo: no });
    });
  });
})();

