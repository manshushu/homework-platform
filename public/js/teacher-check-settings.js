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

