'use strict';
const { createHash } = require('node:crypto');
const { isLocalPersistenceSaveRequest } = require('./membership-policy.cjs');
const hash = (value) =>
  createHash('sha256')
    .update(typeof value === 'string' ? value : JSON.stringify(value))
    .digest('hex');
const key = (run) => run.projectId + ':' + run.id;
const fail = (message) => {
  throw Object.assign(new Error(message), { code: 'WRITING_PERSISTENCE' });
};
function state(service) {
  service.writingUnsaved ||= new Map();
  service.writingDurableSources ||= new WeakMap();
  service.writingActiveCalls ||= new WeakMap();
  return service.writingUnsaved;
}
function beginModel(service, run, use) {
  state(service);
  service.writingActiveCalls.set(run, use);
}
function finishModel(service, run) {
  service.writingActiveCalls?.delete(run);
}
function durable(service, run) {
  return (
    service.store?.db
      ?.prepare('SELECT json FROM writing_runs WHERE id=? AND project_id=?')
      .get(run.id, run.projectId)?.json ?? null
  );
}
function documents(service, run) {
  return service.store?._get ? hash(service.store._get(run.projectId).documentHashes) : null;
}
function observe(service, run, json) {
  state(service);
  service.writingDurableSources.set(run, {
    rowSha256: json === null ? null : hash(json),
    documentsSha256: documents(service, run)
  });
  return run;
}
function overlay(service, projectId, runId) {
  return state(service).get(projectId + ':' + runId)?.run;
}
function assertSaved(service, run) {
  if (state(service).has(key(run)) || run.localStateSaved === false)
    fail(
      '本机任务记录尚未可靠保存。请先“重试保存任务记录”；该动作不会重新请求模型，保存成功后再选择继续。'
    );
}
function reconciliationMessage(run) {
  return run.responseReconciliationRequired?.artifactIds?.length
    ? '本次回复已保留在历史材料，但保存失败中断了执行步骤；当前尚未核对其适用来源，普通继续不会重发模型，也不会自动采用回复。'
    : '本次外部请求的结果尚待核对，尚不能证明完整回复已保存；请核对原渠道。普通继续不会重发模型，也不会自动采用不明材料。';
}
function assertExecution(service, run) {
  assertSaved(service, run);
  if (run.responseReconciliationRequired)
    throw Object.assign(new Error(reconciliationMessage(run)), {
      code: 'WRITING_RESPONSE_RECONCILIATION'
    });
}
function mark(service, run, error, originalError) {
  const entries = state(service);
  let pending = entries.get(key(run));
  if (!pending) {
    let source = service.writingDurableSources.get(run);
    if (!source) {
      try {
        const json = durable(service, run);
        source = {
          rowSha256: json === null ? null : hash(json),
          documentsSha256: documents(service, run)
        };
      } catch {
        source = { unverified: true };
      }
    }
    pending = { run, source, canResume: run.canResume };
    entries.set(key(run), pending);
  }
  if (originalError && !pending.originalError)
    pending.originalError = {
      code: originalError.code || 'WRITING_FAILED',
      message: service.assistant?.redact?.(originalError.message) || String(originalError.message),
      ...(originalError.transport
        ? {
            transport:
              service.assistant?.clean?.(originalError.transport) ||
              structuredClone(originalError.transport)
          }
        : {}),
      ...(originalError.outputMode ? { outputMode: originalError.outputMode } : {})
    };
  if (pending.originalError) run.error = pending.originalError;
  const use = service.writingActiveCalls.get(run),
    transport = use?.transport || use?.transportProgress || (originalError || error)?.transport,
    mode = use?.outputMode || (originalError || error)?.outputMode;
  if (
    !run.responseReconciliationRequired &&
    (mode === 'unknown' ||
      mode === 'partial' ||
      use?.status === 'response_received' ||
      (mode !== 'not_sent' && transport?.requestSent === true && transport?.state === 'unknown') ||
      (use?.status === 'request_prepared' && transport?.requestSent === true))
  )
    run.responseReconciliationRequired = {
      status:
        use?.status === 'response_received' ? 'response_not_durably_captured' : 'response_unknown',
      sourceCall: use?.call ?? null,
      sourceStep: use?.step || run.currentStep || null,
      artifactIds: [],
      ordinaryResumeAllowed: false,
      automaticallyAdopted: false
    };
  run.localStateSaved = false;
  if (error?.code !== 'WRITING_PERSISTENCE' || !run.persistenceError)
    run.persistenceError = {
      code: String(error?.code || 'LOCAL_WRITE_FAILED'),
      message: service.assistant?.redact?.(String(error?.message || error)) || '本机保存失败'
    };
  run.canResume = false;
  if (['queued', 'running', 'ready_for_user', 'waiting_approval'].includes(run.status))
    run.status = 'failed';
  run.message =
    '本机任务记录保存失败；当前失败与未保存材料仍在本次会话内，已停止新增模型调用。请重试保存任务记录，成功后再选择继续。';
  return run;
}
function write(service, run, commit) {
  const entries = state(service);
  if (entries.has(key(run)) && service.writingLocalSaveInProgress !== key(run))
    assertSaved(service, run);
  try {
    commit();
    observe(service, run, JSON.stringify(run));
  } catch (error) {
    mark(service, run, error);
    throw error;
  }
}
function retainArtifact(service, run, artifact, error) {
  mark(service, run, error);
  const pending = state(service).get(key(run));
  pending.artifacts ||= new Map();
  pending.artifacts.set(artifact.id, structuredClone(artifact));
  if (
    artifact.machineOnly !== true &&
    (artifact.model ||
      artifact.reviewer ||
      [
        'draft',
        'proposal',
        'outline',
        'packaging',
        'author',
        'reader',
        'reference',
        'state',
        'volume',
        'editor_report_raw',
        'plan_discussion'
      ].includes(artifact.stepId))
  ) {
    run.responseReconciliationRequired = {
      status: 'awaiting_source_reconciliation',
      artifactIds: [
        ...new Set([...(run.responseReconciliationRequired?.artifactIds || []), artifact.id])
      ],
      ordinaryResumeAllowed: false,
      automaticallyAdopted: false
    };
  }
}
function pendingArtifacts(service, run) {
  return [...(state(service).get(key(run))?.artifacts?.values() || [])];
}
function validateRetryRequest(args) {
  if (!isLocalPersistenceSaveRequest('writing.resume', args))
    fail('仅重试保存任务记录须明确当前作品、任务和请求，不能混入意见、模型、其他操作或动态属性。');
}
function retry(service, run, args) {
  validateRetryRequest(args);
  const pending = state(service).get(key(run));
  if (!pending) {
    if (run.localSaveReceipts?.[args.requestId]) return service.public(run);
    fail('当前没有等待本机保存的任务记录。');
  }
  if (service.workers.has(run.id)) fail('本次任务仍在收尾，请稍后重试本机保存。');
  const save = () => {
    const json = durable(service, run);
    if (
      pending.source.unverified ||
      (json === null ? null : hash(json)) !== pending.source.rowSha256 ||
      documents(service, run) !== pending.source.documentsSha256
    )
      fail(
        '已保存任务或作品正文在此期间发生变化；未用旧内存状态覆盖新材料，请保留当前会话并核对来源。'
      );
    for (const artifact of pending.artifacts?.values() || []) {
      const existing = service.store.db
        .prepare('SELECT json FROM writing_artifacts WHERE id=?')
        .get(artifact.id);
      if (existing) {
        if (existing.json !== JSON.stringify(artifact))
          fail('同编号工件已有不同内容，未覆盖任何历史回复。');
      } else
        service.store.db
          .prepare('INSERT INTO writing_artifacts VALUES(?,?,?)')
          .run(artifact.id, run.id, JSON.stringify(artifact));
      run.lastArtifactId = artifact.id;
    }
    delete run.persistenceError;
    run.localStateSaved = true;
    run.canResume = !run.responseReconciliationRequired && pending.canResume !== false;
    run.localSaveReceipts ||= {};
    run.localSaveReceipts[args.requestId] = { savedLocallyOnly: true, modelResubmitted: false };
    run.message =
      (run.error?.message || '当前任务材料保留。') +
      ' 本机任务记录已保存，未重新请求模型；' +
      (run.responseReconciliationRequired
        ? reconciliationMessage(run)
        : '可核对状态后选择下一步。');
    service.writingLocalSaveInProgress = key(run);
    try {
      service.write(run);
    } finally {
      delete service.writingLocalSaveInProgress;
    }
  };
  try {
    if (service.store._transaction) service.store._transaction(save);
    else save();
  } catch (error) {
    mark(service, run, error);
    throw error;
  }
  state(service).delete(key(run));
  return service.public(run);
}
function projectBlocked(service, projectId, requestId) {
  return [...state(service).values()].some(
    ({ run }) =>
      (projectId && run.projectId === projectId) || (requestId && run.requestId === requestId)
  );
}
module.exports = {
  observe,
  overlay,
  assertSaved,
  assertExecution,
  mark,
  write,
  retry,
  validateRetryRequest,
  projectBlocked,
  retainArtifact,
  pendingArtifacts,
  beginModel,
  finishModel
};
