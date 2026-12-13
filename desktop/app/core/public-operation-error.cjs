'use strict';

// Public transport envelopes contain only a stable code and an actionable notice.
// Normal business errors are preserved; native diagnostics never expose local paths.
function publicOperationError(error) {
  const originalCode =
    typeof error?.code === 'string' && /^[a-z][a-z0-9_.-]{0,79}$/i.test(error.code)
      ? error.code
      : '';
  const code = originalCode || 'OPERATION_FAILED';
  const message =
    typeof error?.message === 'string'
      ? error.message
      : typeof error === 'string'
        ? error
        : '本机操作失败，请重试。';
  const nativeCode = String(error?.code || error?.cause?.code || '').toUpperCase();
  const fileNotFound = ['ENOENT', 'ENOTDIR'].includes(nativeCode);
  const fileDenied = ['EACCES', 'EPERM', 'EROFS'].includes(nativeCode);
  if (fileNotFound) return { code, message: '文件不存在或已移动，请重新选择文件后重试。' };
  if (fileDenied)
    return { code, message: '无法访问文件，请检查文件权限及是否被其他程序占用后重试。' };
  if (['ENOSPC', 'EDQUOT'].includes(nativeCode))
    return { code, message: '磁盘空间不足，请腾出空间后重试。' };
  if (['EBUSY', 'ETXTBSY', 'EMFILE', 'ENFILE'].includes(nativeCode))
    return { code, message: '文件暂时被占用，请关闭占用文件的程序后重试。' };
  if (['EIO', 'EISDIR', 'EEXIST', 'ENAMETOOLONG', 'ELOOP', 'EXDEV'].includes(nativeCode))
    return { code, message: '文件处理未完成，请检查所选文件或保存位置后重试。' };
  if (
    /^(?:ERR_)?SQLITE(?:_|$)/.test(nativeCode) ||
    /(?:database (?:is locked|disk image is malformed)|no such (?:table|column):|SQLITE_(?:ERROR|BUSY|CORRUPT))/.test(
      message
    )
  )
    return {
      code: originalCode || 'LOCAL_DATA_ERROR',
      message:
        /BUSY|LOCKED/.test(nativeCode) || /database is locked/.test(message)
          ? '本机资料正在被占用，请稍后重试。'
          : '本机资料暂时无法读取或保存，请重新打开软件后重试；若仍失败，请联系支持。'
    };
  if (
    /^(?:ECONNRESET|ECONNREFUSED|ECONNABORTED|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|ENOTFOUND|EAI_AGAIN|UND_ERR_|ERR_TLS_|ERR_SSL_|CERT_|DEPTH_ZERO_SELF_SIGNED_CERT|UNABLE_TO_VERIFY_LEAF_SIGNATURE)/.test(
      nativeCode
    ) ||
    (error?.name === 'TypeError' && /^(?:fetch failed|Failed to fetch)$/i.test(message))
  )
    return {
      code: originalCode || 'NETWORK_UNAVAILABLE',
      message: '网络连接未完成，请检查网络后重试。'
    };
  const diagnostic =
    /(?:^|[\s('"=:,])(?:[a-z]:[\\/]|\\\\[^\\\s]|\\[^\\\s]+\\)|file:\/\/|(?:^|[\s('"=,])\/(?!\/)[^\s'"<>/]+\/[^\s'"<>]+/i.test(
      message
    ) ||
    /(?:^|\n)\s*at\s+(?:.+\(|(?:node:|[a-z]:[\\/]|\/))|Traceback \(most recent call last\)/i.test(
      message
    );
  if (diagnostic)
    return { code, message: '本机操作未完成，请重新打开软件后重试；若仍失败，请联系支持。' };
  return { code, message };
}

module.exports = { publicOperationError };
