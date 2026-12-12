function notifyPetServer({ className, studentNo, fileCount, isUpdate }) {
  const petBaseUrl = process.env.PET_SERVER_URL || 'http://127.0.0.1:3001';
  fetch(`${petBaseUrl}/api/internal/homework-reward`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ className, studentNo, fileCount, isUpdate }),
    signal: AbortSignal.timeout(1500)
  }).catch(() => {
    // 宠物服务未启动或不可达时静默忽略，确保不影响正常交作业
  });
}

function buildPetSyncSummary(rawResult, { className = '', studentNo = '', status = '', unlockFreeActivity = true, error = null, httpStatus = 0 } = {}) {
  const isRejected = status === 'rejected';
  const failPrefix = isRejected ? '未能通知宠物系统收回权限：' : '宠物权限未开启：';

  if (error) {
    return `${failPrefix}无法连接宠物系统（服务未启动或 3001 端口超时）`;
  }

  if (httpStatus && (httpStatus < 200 || httpStatus >= 300)) {
    const msg = rawResult?.message ? `，${rawResult.message}` : '';
    return `${failPrefix}宠物系统返回异常（HTTP ${httpStatus}${msg}）`;
  }

  if (!rawResult || typeof rawResult !== 'object') {
    return `${failPrefix}宠物系统响应为空`;
  }

  if (rawResult.applied === false) {
    if (rawResult.reason === 'class_mismatch') {
      return `${failPrefix}班级不匹配（当前提交班级为「${className}」，宠物系统当前班级为「${rawResult.currentClassName || '未设置'}」）`;
    }
    if (rawResult.reason === 'student_not_found') {
      return `${failPrefix}宠物系统当前班级中未找到学号 ${rawResult.username || studentNo}`;
    }
    if (rawResult.reason === 'student_frozen') {
      return `${failPrefix}该生宠物账号已冻结（${rawResult.username || studentNo}）`;
    }
    return `${failPrefix}宠物系统未生效（${rawResult.reason || '未知原因'}）`;
  }

  if (isRejected) {
    return '已通知宠物系统收回自由活动权限';
  }

  if (!unlockFreeActivity || !rawResult.unlocked) {
    return '未开启宠物自由活动权限：教师端未勾选“检查合格后自动联动宠物系统开放激励”';
  }

  const coinsText = Number(rawResult.coinsAdded) > 0 ? `（+${Number(rawResult.coinsAdded)}币）` : '';
  return `已同步开启宠物自由活动权限${coinsText}`;
}

async function notifyPetHomeworkStatus({ className, studentNo, status, feedback = '', source = 'auto', unlockFreeActivity = true }) {
  const petBaseUrl = process.env.PET_SERVER_URL || 'http://127.0.0.1:3001';
  const syncedAt = new Date().toLocaleTimeString('zh-CN', { hour12: false });
  try {
    const resp = await fetch(`${petBaseUrl}/api/internal/homework-status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        className,
        studentNo,
        status,
        feedback,
        source,
        unlockFreeActivity
      }),
      signal: AbortSignal.timeout(2500)
    });
    const json = await resp.json().catch(() => null);
    if (!resp.ok) {
      return {
        ...(json && typeof json === 'object' ? json : {}),
        success: false,
        applied: false,
        unlocked: false,
        reason: json?.reason || 'http_error',
        httpStatus: resp.status,
        summary: buildPetSyncSummary(json, { className, studentNo, status, unlockFreeActivity, httpStatus: resp.status }),
        syncedAt
      };
    }
    const base = json && typeof json === 'object' ? json : { success: false, applied: false, unlocked: false };
    return {
      ...base,
      summary: buildPetSyncSummary(base, { className, studentNo, status, unlockFreeActivity }),
      syncedAt
    };
  } catch (e) {
    return {
      success: false,
      applied: false,
      unlocked: false,
      reason: e?.name === 'TimeoutError' ? 'timeout' : 'unreachable',
      error: e?.message || '连接失败',
      summary: buildPetSyncSummary(null, { className, studentNo, status, unlockFreeActivity, error: e }),
      syncedAt
    };
  }
}

async function notifyPetSwitchClass({ className, source = 'homework_platform' } = {}) {
  const targetClass = String(className || '').trim();
  if (!targetClass) {
    return { success: false, switched: false, reason: 'empty_class_name' };
  }
  const petBaseUrl = process.env.PET_SERVER_URL || 'http://127.0.0.1:3001';
  try {
    const resp = await fetch(`${petBaseUrl}/api/internal/switch-class`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ className: targetClass, source }),
      signal: AbortSignal.timeout(1500)
    });
    const json = await resp.json().catch(() => null);
    if (!resp.ok) {
      return {
        ...(json && typeof json === 'object' ? json : {}),
        success: false,
        switched: false,
        httpStatus: resp.status
      };
    }
    return json && typeof json === 'object'
      ? json
      : { success: false, switched: false, reason: 'empty_response' };
  } catch (e) {
    return {
      success: false,
      switched: false,
      reason: e?.name === 'TimeoutError' ? 'timeout' : 'unreachable',
      error: e?.message || '连接失败'
    };
  }
}

module.exports = {
  notifyPetServer,
  notifyPetHomeworkStatus,
  notifyPetSwitchClass,
  buildPetSyncSummary
};
