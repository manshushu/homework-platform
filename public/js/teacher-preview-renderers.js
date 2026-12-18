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

