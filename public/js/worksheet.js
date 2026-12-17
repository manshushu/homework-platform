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
