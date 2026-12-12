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

// Persistent browser device ID to identify individual student machines behind NAT routers
function getOrCreateDeviceId() {
  try {
    let id = localStorage.getItem('hw_device_id');
    if (!id || id.length < 6) {
      if (window.crypto && typeof window.crypto.randomUUID === 'function') {
        id = window.crypto.randomUUID().replace(/-/g, '').slice(0, 16);
      } else {
        id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`.slice(0, 16);
      }
      localStorage.setItem('hw_device_id', id);
    }
    return id;
  } catch (e) {
    return '';
  }
}

// Global state
let classList = [];
let cachedMaterials = [];
let currentStudentPassed = false;
let latestBroadcastData = null;
let selectedFiles = [];
let uploadPolicy = {
  maxFileSizeMB: 20,
  maxFilesPerSubmit: 3,
  maxSubmitsPerDay: 5,
  cooldownSeconds: 15,
  allowedExts: [],
  blockedExts: [],
  checkEnabled: false,
  autoUnlockPet: true,
  sendPetEntryOnPass: false
};

// Initialize app
document.addEventListener('DOMContentLoaded', () => {
  localStorage.removeItem('last_student_name');
  loadUploadPolicy();
  loadMaterials();
  loadClasses();
  initFormEvents();
  loadBroadcastState();
  loadClassroomEntry();
  setInterval(() => {
    loadBroadcastState();
    loadClassroomEntry();
  }, 3000);
});

async function loadUploadPolicy() {
  try {
    const res = await fetch('/api/upload-policy');
    const json = await res.json();
    if (json.success && json.data) {
      uploadPolicy = json.data;
      const hintEl = document.getElementById('uploadPolicyHint');
      const fileInput = document.getElementById('fileInput');
      if (hintEl) {
        const parts = [
          `单文件 ≤ ${uploadPolicy.maxFileSizeMB}MB`,
          `最多 ${uploadPolicy.maxFilesPerSubmit} 个文件`
        ];
        if (uploadPolicy.maxSubmitsPerDay > 0) {
          parts.push(`每日限交 ${uploadPolicy.maxSubmitsPerDay} 次`);
        }
        if (uploadPolicy.activePresetName) {
          parts.push(`当前课次：${uploadPolicy.activePresetName}`);
        }
        hintEl.textContent = `限制：${parts.join(' · ')}`;
        hintEl.title = uploadPolicy.allowedExts?.length
          ? `允许格式：${uploadPolicy.allowedExts.join(' ')}`
          : '';
      }
      if (fileInput && Array.isArray(uploadPolicy.allowedExts) && uploadPolicy.allowedExts.length > 0) {
        fileInput.setAttribute('accept', uploadPolicy.allowedExts.join(','));
      }
      renderMaterialsList();
    }
  } catch (e) {
    // Keep defaults silently
  }
}

function getPetStudentUrl() {
  const host = window.location.hostname || '127.0.0.1';
  return `http://${host}:3001/student/`;
}

function renderMaterialsList() {
  const container = document.getElementById('materialsList');
  if (!container) return;

  let petEntryHtml = '';
  if (Boolean(uploadPolicy.sendPetEntryOnPass) && currentStudentPassed) {
    const petUrl = escapeHtml(getPetStudentUrl());
    petEntryHtml = `
      <div class="material-item" style="background:#fffbeb; border-color:#fcd34d;">
        <div class="material-info">
          <span class="material-icon">🐾</span>
          <div class="material-details">
            <div class="material-name" title="电子宠物入口.html">
              电子宠物入口.html
            </div>
            <div class="material-meta" style="color:#b45309;">
              <span>作业已合格 · 可直接打开或下载到桌面</span>
            </div>
          </div>
        </div>
        <div style="display:flex; align-items:center; gap:6px; flex-shrink:0;">
          <a href="${petUrl}" target="_blank" rel="noopener" class="btn btn-primary btn-sm">
            🐾 打开
          </a>
          <a href="/api/pet-entry/download" class="btn btn-outline btn-sm" download="电子宠物入口.html">
            ⬇️ 下载
          </a>
        </div>
      </div>
    `;
  }

  if (!petEntryHtml && (!cachedMaterials || cachedMaterials.length === 0)) {
    container.innerHTML = `
      <div class="empty-state">
        <div class="empty-state-icon">📂</div>
        <p>老师尚未发布课堂资料或作业要求</p>
        <div style="font-size: 12px; margin-top: 4px; color: var(--text-muted);">
          老师在教师端上传文件后，此处将自动显示下载入口
        </div>
      </div>
    `;
    return;
  }

  let html = petEntryHtml;
  for (const item of cachedMaterials) {
    const ext = item.original_name.split('.').pop().toLowerCase();
    let icon = '📄';
    if (['sb3', 'sb2'].includes(ext)) icon = '🐱';
    else if (['py', 'ipynb'].includes(ext)) icon = '🐍';
    else if (['mp'].includes(ext)) icon = '💡';
    else if (['zip', 'rar', '7z'].includes(ext)) icon = '📦';
    else if (['doc', 'docx'].includes(ext)) icon = '📝';
    else if (['ppt', 'pptx'].includes(ext)) icon = '📊';
    else if (['jpg', 'png', 'jpeg'].includes(ext)) icon = '🖼️';

    const displayTitle = escapeHtml(item.title || item.original_name);
    html += `
      <div class="material-item">
        <div class="material-info">
          <span class="material-icon">${icon}</span>
          <div class="material-details">
            <div class="material-name" title="${displayTitle}">
              ${displayTitle}
            </div>
            <div class="material-meta">
              <span>大小: ${formatBytes(item.file_size)}</span>
              <span style="margin: 0 6px;">•</span>
              <span>发布: ${formatDate(item.created_at)}</span>
            </div>
          </div>
        </div>
        <a href="/api/materials/download/${item.id}" class="btn btn-outline btn-sm" download>
          ⬇️ 下载
        </a>
      </div>
    `;
  }
  container.innerHTML = html;
}

// 1. Fetch server info (IP and port)
async function initServerInfo() {
  try {
    const res = await fetch('/api/info');
    const json = await res.json();
    if (json.success && json.data) {
      const serverUrlEl = document.getElementById('serverUrl');
      if (serverUrlEl) {
        serverUrlEl.textContent = json.data.primaryUrl;
      }
    }
  } catch (err) {
    console.error('获取服务信息失败:', err);
  }
}

// 2. Fetch and render materials list
async function loadMaterials() {
  const container = document.getElementById('materialsList');
  if (!container) return;

  try {
    const res = await fetch('/api/materials');
    const json = await res.json();
    cachedMaterials = (json.success && Array.isArray(json.data)) ? json.data : [];
    renderMaterialsList();
  } catch (err) {
    container.innerHTML = `
      <div class="empty-state" style="color: var(--danger);">
        <p>加载资料失败，请检查网络连接</p>
      </div>
    `;
  }
}

// 3. Fetch and populate classes with grade optgroups
async function loadClasses() {
  const classSelect = document.getElementById('classSelect');
  if (!classSelect) return;

  try {
    const res = await fetch('/api/classes');
    const json = await res.json();
    if (json.success && json.data) {
      classList = json.data;
      classSelect.innerHTML = '<option value="">-- 请选择班级 --</option>';

      const gradeGroups = {
        '六年级': [],
        '七年级': [],
        '八年级': [],
        '其他班级': []
      };

      classList.forEach(cls => {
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
            opt.dataset.max = cls.max_student_no || 45;
            opt.textContent = `${cls.name} (${cls.roster_count || cls.max_student_no || 45}人)`;
            groupEl.appendChild(opt);
          });
          classSelect.appendChild(groupEl);
        }
      }

      // Restore saved class from localStorage if available
      const savedClass = localStorage.getItem('last_class_name');
      if (savedClass && classList.some(c => c.name === savedClass)) {
        classSelect.value = savedClass;
        await updateStudentNoOptions(savedClass);
      }
    }
  } catch (err) {
    console.error('加载班级失败:', err);
  }
}

// Update student number options based on selected class (strictly numbers only)
async function updateStudentNoOptions(className) {
  const studentNoSelect = document.getElementById('studentNoSelect');
  if (!studentNoSelect) return;

  if (!className) {
    studentNoSelect.innerHTML = '<option value="">-- 请先选择班级 --</option>';
    checkMySubmissionStatus();
    renderBroadcastBanner();
    return;
  }

  let nos = [];
  try {
    const res = await fetch(`/api/classes/student-nos?class_name=${encodeURIComponent(className)}`);
    const json = await res.json();
    if (json.success && Array.isArray(json.data)) {
      nos = json.data;
    }
  } catch (err) {
    console.error('获取学号列表失败:', err);
  }

  if (nos.length === 0) {
    const cls = classList.find(c => c.name === className);
    const maxNo = cls ? (cls.max_student_no || 45) : 45;
    for (let i = 1; i <= maxNo; i++) nos.push(i);
  }

  studentNoSelect.innerHTML = '<option value="">-- 请选择学号 --</option>';
  for (const no of nos) {
    const padded = String(no).padStart(2, '0');
    const opt = document.createElement('option');
    opt.value = no;
    opt.textContent = `${padded} 号`;
    studentNoSelect.appendChild(opt);
  }

  const savedStudentNo = localStorage.getItem('last_student_no');
  if (savedStudentNo && nos.includes(parseInt(savedStudentNo, 10))) {
    studentNoSelect.value = savedStudentNo;
  }

  checkMySubmissionStatus();
  renderBroadcastBanner();
  loadClassroomEntry();
}

// Check single student's own submission status (no names)
async function loadClassroomEntry() {
  const card = document.getElementById('classroomEntryCard');
  const titleEl = document.getElementById('classroomEntryTitle');
  const metaEl = document.getElementById('classroomEntryMeta');
  const btn = document.getElementById('btnEnterClassroom');
  if (!card || !btn) return;

  const className = document.getElementById('classSelect')?.value || '';
  const studentNo = document.getElementById('studentNoSelect')?.value || '';
  if (!className) {
    card.style.display = 'none';
    return;
  }

  try {
    const res = await fetch(`/api/classroom/active?class_name=${encodeURIComponent(className)}`);
    const json = await res.json();
    if (!json.success || !json.data || !json.data.active || !json.data.batch) {
      card.style.display = 'none';
      return;
    }
    const { batch, templateSummary } = json.data;
    if (titleEl) titleEl.textContent = batch.title || templateSummary?.title || '课堂学习单';
    if (metaEl) {
      const statusText = batch.joinOpen ? '正在进行中' : '已暂停新同学加入（已进入同学可点此恢复）';
      const coreQ = templateSummary?.coreQuestion ? ` · ${templateSummary.coreQuestion}` : '';
      metaEl.textContent = `${batch.className} · ${statusText}${coreQ}`;
    }
    const params = new URLSearchParams({
      batchId: String(batch.id),
      className: batch.className
    });
    if (studentNo) params.set('studentNo', String(studentNo));
    btn.href = `/worksheet?${params.toString()}`;
    card.style.display = 'block';
  } catch (e) {
    // Keep silent on polling error
  }
}

async function checkMySubmissionStatus() {
  const className = document.getElementById('classSelect')?.value || '';
  const studentNo = document.getElementById('studentNoSelect')?.value || '';
  const statusBox = document.getElementById('myStatusBox');
  if (!statusBox) return;

  if (!className || !studentNo) {
    currentStudentPassed = false;
    renderMaterialsList();
    statusBox.style.display = 'none';
    statusBox.innerHTML = '';
    return;
  }

  try {
    const res = await fetch(`/api/submission-status?class_name=${encodeURIComponent(className)}&student_no=${encodeURIComponent(studentNo)}`);
    const json = await res.json();
    if (!json.success || !json.data) return;

    const data = json.data;
    const padded = String(studentNo).padStart(2, '0');
    currentStudentPassed = Boolean(
      (data.submitted && ['passed', 'good', 'excellent'].includes(data.latestCheckStatus))
      || data.classroomPassed
    );
    renderMaterialsList();
    statusBox.style.display = 'flex';

    if (data.submitted) {
      const checkStatus = data.latestCheckStatus || 'pending';
      const checkFeedback = data.latestCheckFeedback || '';
      const files = Array.isArray(data.files) && data.files.length > 0
        ? data.files
        : [{ originalName: data.originalName, fileSize: data.fileSize, updatedAt: data.updatedAt }];
      const filesText = files
        .map(f => `${escapeHtml(f.originalName)}（${formatBytes(f.fileSize)}）`)
        .join('、');

      let boxClass = 'personal-status-box status-submitted';
      let titleIcon = '✅';
      let badgeHtml = '<span class="badge badge-green">重交自动加时间戳保留</span>';
      let checkLine = '';

      if (checkStatus === 'excellent') {
        boxClass = 'personal-status-box status-excellent';
        titleIcon = '🌟';
        badgeHtml = '<span class="badge" style="background:#fef3c7; color:#b45309;">作业优秀</span>';
        checkLine = `<div style="font-size:12px; margin-top:3px;">检查结果：🌟 优秀${checkFeedback ? `（${escapeHtml(checkFeedback)}）` : ''}</div>`;
      } else if (checkStatus === 'good') {
        boxClass = 'personal-status-box status-good';
        titleIcon = '👍';
        badgeHtml = '<span class="badge" style="background:#dbeafe; color:#1d4ed8;">作业良好</span>';
        checkLine = `<div style="font-size:12px; margin-top:3px;">检查结果：👍 良好${checkFeedback ? `（${escapeHtml(checkFeedback)}）` : ''}</div>`;
      } else if (checkStatus === 'passed') {
        boxClass = 'personal-status-box status-submitted';
        titleIcon = '✅';
        badgeHtml = '<span class="badge badge-green">检查合格</span>';
        checkLine = `<div style="font-size:12px; margin-top:3px;">检查结果：✅ 合格${checkFeedback ? `（${escapeHtml(checkFeedback)}）` : ''}</div>`;
      } else if (checkStatus === 'needs_revision') {
        boxClass = 'personal-status-box status-unsubmitted';
        titleIcon = '⚠️';
        badgeHtml = '<span class="badge" style="background:#ffedd5; color:#c2410c;">待修改后重交</span>';
        checkLine = `<div style="font-size:12px; margin-top:3px;">检查提示：${escapeHtml(checkFeedback || '请修改完善后重新提交')}</div>`;
      } else if (checkStatus === 'rejected') {
        boxClass = 'personal-status-box status-rejected';
        titleIcon = '❌';
        badgeHtml = '<span class="badge" style="background:#fee2e2; color:#991b1b;">老师打回 · 请重交</span>';
        checkLine = `<div style="font-size:12px; margin-top:3px;">打回说明：${escapeHtml(checkFeedback || '请按要求修改后重新提交')}</div>`;
      }

      statusBox.className = boxClass;
      statusBox.innerHTML = `
        <div>
          <strong>${titleIcon} ${escapeHtml(className)} ${padded}号 今日已交 ${files.length} 个文件</strong>
          <div style="font-size: 12px; margin-top: 2px;">
            已交文件：${filesText} · 提交时间：${escapeHtml(formatDate(data.updatedAt))}
          </div>
          ${checkLine}
        </div>
        ${badgeHtml}
      `;
    } else {
      statusBox.className = 'personal-status-box status-unsubmitted';
      statusBox.innerHTML = `
        <div>
          <strong>⏳ ${escapeHtml(className)} ${padded}号 今日尚未提交作业</strong>
          <div style="font-size: 12px; margin-top: 2px;">请在下方选择作业文件并点击“确认提交作业”</div>
        </div>
        <span class="badge" style="background:#fef3c7; color:#b45309;">待提交</span>
      `;
    }
  } catch (err) {
    console.error('查询提交状态失败:', err);
  }
}

// Broadcast polling & rendering (strictly student numbers only, zero names)
async function loadBroadcastState() {
  try {
    const res = await fetch('/api/broadcast');
    const json = await res.json();
    if (json.success) {
      latestBroadcastData = json.data;
      renderBroadcastBanner();
    }
  } catch (err) {
    // Silent retry on next interval
  }
}

function renderBroadcastBanner() {
  const panel = document.getElementById('broadcastPanel');
  const titleEl = document.getElementById('broadcastTitle');
  const statsEl = document.getElementById('broadcastStats');
  const missingRowEl = document.getElementById('broadcastMissingRow');
  const seatGridEl = document.getElementById('broadcastSeatGrid');
  if (!panel) return;

  const data = latestBroadcastData;
  if (!data || !data.active) {
    panel.style.display = 'none';
    return;
  }

  panel.style.display = 'block';
  const myClass = document.getElementById('classSelect')?.value || '';
  const myNo = parseInt(document.getElementById('studentNoSelect')?.value || '0', 10);
  const isSameClass = myClass && myClass === data.className;

  const rangeText = data.rangeLabel ? `（${data.rangeLabel}）` : '';
  titleEl.textContent = `📢 教师正在广播：【${data.className}】${rangeText}未交作业情况`;
  statsEl.innerHTML = `
    <span class="badge badge-green">已交 ${data.submittedCount} / ${data.totalCount} 人</span>
    <span class="badge" style="background:#fee2e2; color:#991b1b;">未交 ${data.missingCount} 人</span>
  `;

  if (data.missingNos.length === 0) {
    missingRowEl.style.background = '#f0fdf4';
    missingRowEl.style.borderColor = '#bbf7d0';
    missingRowEl.innerHTML = `<span style="color:#166534; font-weight:700;">🎉 【${escapeHtml(data.className)}】全员已交齐！</span>`;
  } else {
    missingRowEl.style.background = '#fef2f2';
    missingRowEl.style.borderColor = '#fecaca';
    let tagsHtml = `<span class="missing-tags-label">未交学号 (${data.missingNos.length}人)：</span>`;
    for (const no of data.missingNos) {
      const padded = String(no).padStart(2, '0');
      const isMine = isSameClass && myNo === no;
      tagsHtml += `<span class="missing-tag ${isMine ? 'is-mine' : ''}">${padded}号${isMine ? ' (你)' : ''}</span>`;
    }
    missingRowEl.innerHTML = tagsHtml;
  }

  const submittedSet = new Set(data.submittedNos || []);
  let gridHtml = '';
  for (const no of (data.allNos || [])) {
    const padded = String(no).padStart(2, '0');
    const isSubmitted = submittedSet.has(no);
    const isMine = isSameClass && myNo === no;
    const statusCls = isSubmitted ? 'seat-submitted' : 'seat-missing';
    const mineCls = isMine ? 'seat-mine' : '';
    const titleTip = `${padded}号：${isSubmitted ? '已交成功' : '尚未提交'}${isMine ? '（当前所选学号）' : ''}`;
    gridHtml += `<div class="seat-chip ${statusCls} ${mineCls}" title="${titleTip}">${isSubmitted ? '✓ ' : ''}${padded}${isMine ? '·我' : ''}</div>`;
  }
  seatGridEl.innerHTML = gridHtml;
}

// 4. Form and dropzone events
function initFormEvents() {
  const classSelect = document.getElementById('classSelect');
  const studentNoSelect = document.getElementById('studentNoSelect');
  const dropzone = document.getElementById('dropzone');
  const btnPickFiles = document.getElementById('btnPickFiles');
  const dropEscTip = document.getElementById('dropEscTip');
  const btnCloseDropEscTip = document.getElementById('btnCloseDropEscTip');
  const fileInput = document.getElementById('fileInput');
  const fileInfo = document.getElementById('fileInfo');
  const fileCountLabel = document.getElementById('fileCountLabel');
  const fileListItems = document.getElementById('fileListItems');
  const btnClearFiles = document.getElementById('btnClearFiles');
  const form = document.getElementById('submissionForm');
  const btnRefreshMaterials = document.getElementById('btnRefreshMaterials');

  // Class selection change
  if (classSelect) {
    classSelect.addEventListener('change', (e) => {
      const cls = e.target.value;
      updateStudentNoOptions(cls);
      if (cls) localStorage.setItem('last_class_name', cls);
    });
  }

  // Student no change
  if (studentNoSelect) {
    studentNoSelect.addEventListener('change', (e) => {
      if (e.target.value) {
        localStorage.setItem('last_student_no', e.target.value);
      }
      checkMySubmissionStatus();
      renderBroadcastBanner();
      loadClassroomEntry();
    });
  }

  // Refresh materials button
  if (btnRefreshMaterials) {
    btnRefreshMaterials.addEventListener('click', () => {
      loadUploadPolicy();
      loadMaterials();
      checkMySubmissionStatus();
    });
  }

  function renderSelectedFiles() {
    if (!fileInfo || !fileCountLabel || !fileListItems) return;
    if (selectedFiles.length === 0) {
      fileInfo.style.display = 'none';
      fileListItems.innerHTML = '';
      return;
    }

    const totalSize = selectedFiles.reduce((sum, f) => sum + f.size, 0);
    fileCountLabel.textContent = `📄 已选 ${selectedFiles.length} 个文件（共 ${formatBytes(totalSize)}）`;
    fileListItems.innerHTML = selectedFiles.map((file, idx) => `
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

  function getFileExt(filename) {
    const idx = String(filename || '').lastIndexOf('.');
    return idx >= 0 ? String(filename).slice(idx).toLowerCase() : '';
  }

  function appendFiles(fileList, { fromDrop = false } = {}) {
    if (!fileList || fileList.length === 0) return;

    const maxFiles = Math.max(1, Number(uploadPolicy.maxFilesPerSubmit) || 3);
    const maxBytes = Math.max(1, Number(uploadPolicy.maxFileSizeMB) || 20) * 1024 * 1024;
    const allowedSet = new Set((uploadPolicy.allowedExts || []).map(e => e.toLowerCase()));
    const blockedSet = new Set((uploadPolicy.blockedExts || []).map(e => e.toLowerCase()));
    const errors = [];

    for (const file of Array.from(fileList)) {
      const ext = getFileExt(file.name);
      if (file.size > maxBytes) {
        errors.push(`「${file.name}」超过 ${uploadPolicy.maxFileSizeMB}MB 限制`);
        continue;
      }
      if (ext && blockedSet.has(ext)) {
        errors.push(`不允许上传 ${ext} 类型文件（${file.name}）`);
        continue;
      }
      if (allowedSet.size > 0 && (!ext || !allowedSet.has(ext))) {
        errors.push(`「${file.name}」格式不符合当前课次要求`);
        continue;
      }

      const existingIdx = selectedFiles.findIndex(f => f.name === file.name);
      if (existingIdx >= 0) {
        selectedFiles[existingIdx] = file;
      } else {
        if (selectedFiles.length >= maxFiles) {
          errors.push(`单次最多只能提交 ${maxFiles} 个文件`);
          continue;
        }
        selectedFiles.push(file);
      }
    }

    if (errors.length > 0) {
      showNotice('error', escapeHtml(errors.join('；')));
    }
    if (fromDrop && dropEscTip) {
      dropEscTip.style.display = 'flex';
    }
    renderSelectedFiles();
  }

  if (btnCloseDropEscTip && dropEscTip) {
    btnCloseDropEscTip.addEventListener('click', () => {
      dropEscTip.style.display = 'none';
    });
  }

  // Only the dedicated button opens the OS file picker (dragging never gets blocked)
  if (btnPickFiles && fileInput) {
    btnPickFiles.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      fileInput.click();
    });
  }

  // File selection change
  if (fileInput) {
    fileInput.addEventListener('change', () => {
      if (fileInput.files && fileInput.files.length > 0) {
        appendFiles(fileInput.files, { fromDrop: false });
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
        selectedFiles.splice(idx, 1);
        renderSelectedFiles();
      }
    });
  }

  if (btnClearFiles) {
    btnClearFiles.addEventListener('click', () => {
      selectedFiles = [];
      if (fileInput) fileInput.value = '';
      renderSelectedFiles();
    });
  }

  // Full-window drag & drop support so students can drop files anywhere in the browser window
  const globalOverlay = document.getElementById('globalDropOverlay');
  let dragCounter = 0;

  function hasDraggedFiles(e) {
    const dt = e.dataTransfer;
    if (!dt) return false;
    if (dt.types && Array.from(dt.types).includes('Files')) return true;
    return dt.files && dt.files.length > 0;
  }

  window.addEventListener('dragenter', (e) => {
    if (!hasDraggedFiles(e)) return;
    e.preventDefault();
    dragCounter++;
    if (globalOverlay) globalOverlay.style.display = 'flex';
  });

  window.addEventListener('dragover', (e) => {
    if (!hasDraggedFiles(e)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  });

  window.addEventListener('dragleave', (e) => {
    if (!hasDraggedFiles(e)) return;
    e.preventDefault();
    dragCounter = Math.max(0, dragCounter - 1);
    if (dragCounter === 0 && globalOverlay) {
      globalOverlay.style.display = 'none';
    }
  });

  window.addEventListener('drop', (e) => {
    e.preventDefault();
    dragCounter = 0;
    if (globalOverlay) globalOverlay.style.display = 'none';
    if (dropzone) dropzone.classList.remove('dragover');
    if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      appendFiles(e.dataTransfer.files, { fromDrop: true });
    }
  });

  // Drag and drop handlers for the dropzone card (no click-to-open-dialog on empty area)
  if (dropzone) {
    ['dragenter', 'dragover'].forEach(eventName => {
      dropzone.addEventListener(eventName, (e) => {
        e.preventDefault();
        dropzone.classList.add('dragover');
      }, false);
    });

    ['dragleave', 'drop'].forEach(eventName => {
      dropzone.addEventListener(eventName, (e) => {
        e.preventDefault();
        dropzone.classList.remove('dragover');
      }, false);
    });
  }

  // Form submit handler
  if (form) {
    form.addEventListener('submit', async (e) => {
      e.preventDefault();

      const className = classSelect.value;
      const studentNo = studentNoSelect.value;
      const note = (document.getElementById('note').value || '').trim();

      if (!className) {
        showNotice('error', '请先选择你所在的班级');
        return;
      }
      if (!studentNo) {
        showNotice('error', '请选择你的学号');
        return;
      }
      if (selectedFiles.length === 0) {
        showNotice('error', '请选择要提交的作业文件');
        return;
      }

      localStorage.setItem('last_class_name', className);
      localStorage.setItem('last_student_no', studentNo);

      const formData = new FormData();
      formData.append('class_name', className);
      formData.append('student_no', studentNo);
      formData.append('note', note);
      const deviceId = getOrCreateDeviceId();
      if (deviceId) formData.append('device_id', deviceId);
      for (const file of selectedFiles) {
        formData.append('files', file);
      }

      const btnSubmit = document.getElementById('btnSubmit');
      const btnSubmitText = document.getElementById('btnSubmitText');
      btnSubmit.disabled = true;
      btnSubmitText.textContent = `⏳ 正在上传 ${selectedFiles.length} 个文件，请稍候...`;

      try {
        const res = await fetch('/api/submissions', {
          method: 'POST',
          body: formData
        });
        const result = await res.json();

        if (result.success) {
          const padded = String(studentNo).padStart(2, '0');
          const fileSummary = (result.data && result.data.originalName) || selectedFiles.map(f => f.name).join('、');
          const totalSize = selectedFiles.reduce((sum, f) => sum + f.size, 0);
          const checkStatus = result.data?.checkResult?.status || '';
          const noticeType = checkStatus === 'needs_revision' ? 'error' : 'success';
          const msg = `${escapeHtml(result.message)}（${escapeHtml(className)} ${padded}号 · ${escapeHtml(fileSummary)}）`;
          showNotice(noticeType, msg);
          if (dropEscTip) dropEscTip.style.display = 'none';

          saveLocalHistory({
            className,
            studentNo: padded,
            fileName: selectedFiles.length > 1 ? `${selectedFiles[0].name} 等 ${selectedFiles.length} 个文件` : selectedFiles[0].name,
            fileSize: formatBytes(totalSize),
            time: new Date().toLocaleTimeString('zh-CN', { hour12: false })
          });

          selectedFiles = [];
          fileInput.value = '';
          renderSelectedFiles();
          document.getElementById('note').value = '';

          // Immediately refresh upload policy, personal status (which updates pet entry) and live broadcast wall
          loadUploadPolicy();
          checkMySubmissionStatus();
          loadBroadcastState();
        } else {
          showNotice('error', escapeHtml(result.message || '提交失败，请重试'));
        }
      } catch (err) {
        showNotice('error', '网络异常或服务未响应，请检查局域网连接');
      } finally {
        btnSubmit.disabled = false;
        btnSubmitText.textContent = '🚀 提交作业';
      }
    });
  }
}

// Notice banner
function showNotice(type, message) {
  const notice = document.getElementById('submitNotice');
  if (!notice) return;
  notice.className = `notice notice-${type}`;
  notice.innerHTML = message;
  notice.style.display = 'flex';
  notice.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

// Local history storage (strictly no student names)
function saveLocalHistory(item) {
  let list = [];
  try {
    const raw = localStorage.getItem('homework_local_history');
    if (raw) list = JSON.parse(raw);
  } catch (e) {}

  list.unshift({
    className: item.className,
    studentNo: item.studentNo,
    fileName: item.fileName,
    fileSize: item.fileSize,
    time: item.time
  });
  if (list.length > 10) list = list.slice(0, 10);

  try {
    localStorage.setItem('homework_local_history', JSON.stringify(list));
  } catch (e) {}

  renderLocalHistory();
}

function renderLocalHistory() {
  const container = document.getElementById('localHistoryList');
  if (!container) return;

  let list = [];
  try {
    const raw = localStorage.getItem('homework_local_history');
    if (raw) list = JSON.parse(raw);
  } catch (e) {}

  if (!list || list.length === 0) {
    container.innerHTML = '<span style="color: var(--text-muted);">暂无本机提交记录。</span>';
    return;
  }

  let html = '<div style="display:flex; flex-direction:column; gap:6px;">';
  list.forEach(item => {
    html += `
      <div style="background: #ffffff; border: 1px solid var(--border); border-radius: var(--radius-sm); padding: 8px 12px; display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;">
        <div>
          <span class="badge badge-blue">${escapeHtml(item.className)}</span>
          <span style="font-weight: 600; margin-left: 6px;">${escapeHtml(item.studentNo)}号</span>
          <span style="margin-left: 8px; color: var(--text-main);">${escapeHtml(item.fileName)}</span>
          <span style="color: var(--text-muted); font-size: 11px; margin-left: 4px;">${escapeHtml(item.fileSize)}</span>
        </div>
        <div style="display: flex; align-items: center; gap: 8px;">
          <span style="font-size: 12px; color: var(--text-muted);">${escapeHtml(item.time)}</span>
          <span class="badge badge-green">已保存</span>
        </div>
      </div>
    `;
  });
  html += '</div>';
  container.innerHTML = html;
}
