export function purchaseSaveMessage(error: unknown): string {
  const message = formatErrorMessage(error);
  if (/failed to fetch|networkerror|network request failed|load failed|ERR_CONNECTION|timeout|timed out/i.test(message)) {
    return '网络连接异常，暂时无法确认采购任务是否已保存。请检查网络，恢复后先到“我的采购订单”核对，确认未生成再重试。';
  }
  if (/JWT expired|invalid JWT|status: 401/i.test(message)) {
    return '登录已失效，请重新登录后到“我的采购订单”核对，确认未生成再重试。';
  }
  if (/permission denied|row-level security|42501|status: 403/i.test(message)) {
    return '当前账号权限不足，请联系管理员核对采购任务和账号权限。';
  }
  return '暂时无法确认采购任务是否已保存。请先到“我的采购订单”核对，确认未生成再重试。若仍失败，请联系管理员。';
}

export function formatErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (!error || typeof error !== 'object') return String(error);

  const payload = error as {
    message?: unknown;
    code?: unknown;
    details?: unknown;
    hint?: unknown;
    status?: unknown;
    statusText?: unknown;
  };

  const parts = [
    payload.message,
    payload.code ? `code: ${payload.code}` : '',
    payload.details ? `details: ${payload.details}` : '',
    payload.hint ? `hint: ${payload.hint}` : '',
    payload.status ? `status: ${payload.status}` : '',
    payload.statusText ? `statusText: ${payload.statusText}` : '',
  ].filter(Boolean);

  if (parts.length > 0) return parts.join('；');

  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}
