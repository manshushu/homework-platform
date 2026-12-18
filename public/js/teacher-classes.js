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

