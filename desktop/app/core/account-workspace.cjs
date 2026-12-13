'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { MEMBERSHIP_COMMANDS } = require('./membership.cjs');
const { requiresCreationPermission } = require('./membership-policy.cjs');
const {
  claimState,
  legacyDirectory,
  stageLegacyWorkspace
} = require('./legacy-workspace-claim.cjs');

const validId = (id) =>
  typeof id === 'string' && id.length > 0 && id.length <= 200 && !id.includes('\0');
const fail = (code, message) => {
  throw Object.assign(new Error(message), { code });
};
const changed = () => fail('WORKSPACE_CHANGED', '账号工作区已切换，请在当前窗口重新打开。');
const OFFLINE_READ_COMMANDS = new Set([
  'app.state',
  'project.get',
  'project.context',
  'project.workflow',
  'project.history',
  'project.trash.list',
  'request.get',
  'request.list',
  'assistant.chat.get',
  'assistant.sessions.list',
  'assistant.sessions.recall',
  'assistant.tasks.artifact',
  'assistant.market.evidence',
  'canvas.get',
  'canvas.run.get',
  'canvas.run.list',
  'generation.get',
  'generation.list',
  'writing.catalog',
  'writing.get',
  'writing.list',
  'writing.artifact',
  'writing.manuscript',
  'writing.draft.get',
  'longform.catalog',
  'longform.get',
  'longform.list',
  'longform.artifact',
  'longform.manuscript',
  'screenplay.get',
  'screenplay.run.get',
  'screenplay.run.list',
  'screenplay.auto.get',
  'screenplay.auto.list',
  'screenplay.guide.get',
  'screenplay.guide.list',
  'screenplay.video.get',
  'screenplay.video.list',
  'screenplay.video.assembly.get',
  'screenplay.video.assembly.list',
  'video.editDraft.get',
  'video.jianying.get',
  'video.jianying.list',
  'video.jianying.results',
  'novel.topic.get',
  'novel.topic.list',
  'research.get',
  'research.list',
  'research.digest.get',
  'update.status',
  'update.check',
  'update.startup',
  'update.defer',
  'update.download'
]);

function accountWorkspacePath(profileDir, accountId) {
  if (!validId(accountId)) fail('WORKSPACE_ACCOUNT_INVALID', '无法识别工作区账号。');
  return path.join(
    path.resolve(profileDir),
    'account-workspaces',
    createHash('sha256').update(accountId).digest('hex')
  );
}

function establishDirectory(directory) {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (
    fs.lstatSync(directory).isSymbolicLink() ||
    path.relative(directory, fs.realpathSync.native(directory))
  )
    fail('WORKSPACE_PATH_INVALID', '账号工作区不能指向其他资料目录。');
}

function verifiedIdentity(command, result) {
  if (!validId(result?.user?.id) || result.user.disabled === true) return null;
  if (command === 'membership.heartbeat') return result.user.id;
  if (command === 'membership.login' && result.loggedIn === true) return result.user.id;
  if (
    command === 'membership.status' &&
    result.loggedIn === true &&
    (!result.offline || result.permissionsVerified === true || result.offlineWorkspaceRead === true)
  )
    return result.user.id;
  return null;
}

class AccountWorkspace {
  constructor({
    profileDir,
    membership,
    openHost,
    onChange = () => {},
    onAccessChange = () => {},
    onRevoke = () => {},
    onError = () => {}
  }) {
    this.profileDir = path.resolve(profileDir);
    Object.assign(this, { membership, openHost, onChange, onAccessChange, onRevoke, onError });
    this.epochs = 0;
    this.pending = Promise.resolve();
    this.scope = this.#open(null);
  }

  #open(accountId, kind = 'current', offlineRead = false) {
    const directory = accountId
      ? kind === 'legacy'
        ? legacyDirectory(this.profileDir, accountId)
        : accountWorkspacePath(this.profileDir, accountId)
      : path.join(this.profileDir, 'account-workspaces', 'locked');
    establishDirectory(path.dirname(directory));
    establishDirectory(directory);
    for (const item of fs.readdirSync(directory, { withFileTypes: true })) {
      if (item.isSymbolicLink())
        fail('WORKSPACE_PATH_INVALID', '账号工作区包含指向其他位置的链接。');
    }
    const scope = {
      directory,
      accountId,
      kind,
      offlineRead,
      identity: ++this.epochs,
      controller: new AbortController(),
      token: accountId ? this.membership.state.token : null,
      epoch: this.membership.sessionEpoch
    };
    scope.signal = scope.controller.signal;
    let mounting = true;
    try {
      scope.host = this.openHost(directory, {
        accountId: () =>
          (mounting ? this.#matches(scope) : this.#valid(scope)) ? scope.accountId : null,
        assertCurrent: () => this.assertCurrent(scope),
        signal: scope.signal
      });
    } finally {
      mounting = false;
    }
    return scope;
  }

  #matches(scope) {
    return (
      !scope.accountId ||
      (scope.token &&
        scope.token === this.membership.state.token &&
        scope.epoch === this.membership.sessionEpoch &&
        scope.accountId === this.membership.state.user?.id &&
        (!scope.offlineRead || this.membership.offlineWorkspaceOwner() === scope.accountId))
    );
  }

  #valid(scope) {
    return !this.closing && this.scope === scope && !scope.signal.aborted && this.#matches(scope);
  }

  assertCurrent(scope) {
    if (!this.#valid(scope)) changed();
  }

  capture() {
    this.assertCurrent(this.scope);
    return this.scope;
  }

  get host() {
    return this.scope.host;
  }

  async #bind(
    accountId,
    kind = this.scope.accountId === accountId ? this.scope.kind : 'current',
    offlineRead = false
  ) {
    const old = this.scope;
    if (old.accountId === accountId && old.kind === kind && this.#valid(old)) {
      if (!offlineRead && old.offlineRead) {
        old.offlineRead = false;
        this.onAccessChange(old);
      }
      return false;
    }
    const token = this.membership.state.token;
    const epoch = this.membership.sessionEpoch;
    this.#revoke(old);
    try {
      await old.host.close();
    } catch (error) {
      this.onError(error);
    }
    if (this.closing) return;
    if (
      accountId &&
      (this.membership.state.token !== token ||
        this.membership.sessionEpoch !== epoch ||
        this.membership.state.user?.id !== accountId ||
        (offlineRead && this.membership.offlineWorkspaceOwner() !== accountId))
    )
      accountId = null;
    try {
      this.scope = this.#open(accountId, accountId ? kind : 'current', !!accountId && offlineRead);
    } catch (error) {
      this.scope = this.#open(null);
      this.onChange(this.scope);
      throw error;
    }
    this.onChange(this.scope);
    return true;
  }

  legacyStatus(captured = this.capture()) {
    this.assertCurrent(captured);
    return { state: claimState(this.profileDir, captured.accountId), active: captured.kind };
  }

  async #authorizeLegacy(captured) {
    this.assertCurrent(captured);
    if (!captured.accountId) fail('LEGACY_WORKSPACE_LOGIN', '请先登录，再接收本机旧工作区。');
    const status = await this.membership.status();
    this.assertCurrent(captured);
    if (
      !status.loggedIn ||
      status.offline ||
      status.permissionsVerified === false ||
      status.user?.disabled === true ||
      status.user?.id !== captured.accountId
    )
      fail('LEGACY_WORKSPACE_LOGIN', '接收旧工作区需要在线核验当前账号，请恢复网络或重新登录。');
  }

  claimLegacy(args, captured = this.capture()) {
    if (!args || Array.isArray(args) || Object.keys(args).length !== 1 || args.confirm !== true)
      fail('LEGACY_WORKSPACE_CONFIRM', '接收旧工作区前需要在桌面明确确认。');
    return this.#sequence(async () => {
      await this.#authorizeLegacy(captured);
      await stageLegacyWorkspace(this.profileDir, captured.accountId, {
        signal: captured.signal,
        assertCurrent: () => this.assertCurrent(captured),
        authorizePublish: () => this.#authorizeLegacy(captured)
      });
      return this.legacyStatus(captured);
    });
  }

  selectWorkspace(kind, captured = this.capture()) {
    if (!['current', 'legacy'].includes(kind))
      fail('LEGACY_WORKSPACE_SELECTION', '所选工作区无效。');
    return this.#sequence(async () => {
      this.assertCurrent(captured);
      if (!captured.accountId) fail('LEGACY_WORKSPACE_LOGIN', '请先登录，再选择本机工作区。');
      if (kind === 'legacy') legacyDirectory(this.profileDir, captured.accountId);
      await this.#bind(captured.accountId, kind, captured.offlineRead);
      const scope = this.capture();
      if (
        scope.kind !== kind ||
        scope.accountId !== captured.accountId ||
        scope.epoch !== captured.epoch
      )
        changed();
      return this.legacyStatus(scope);
    });
  }

  #revoke(scope) {
    if (scope.signal.aborted) return;
    scope.controller.abort();
    this.onRevoke(scope);
  }

  #sequence(operation) {
    const next = this.pending.then(operation);
    this.pending = next.catch(() => {});
    return next;
  }

  syncSession() {
    const scope = this.scope;
    if (!scope.accountId || this.#matches(scope)) return;
    this.#revoke(scope);
    return this.#sequence(async () => {
      if (this.scope === scope && !this.#matches(scope)) await this.#bind(null);
    });
  }

  async execute(command, args, key, assistantOrigin, desktopOrigin, context, captured) {
    if (MEMBERSHIP_COMMANDS.includes(command)) {
      return this.#sequence(async () => {
        if (this.closing) changed();
        if (captured) this.assertCurrent(captured);
        const previous = this.scope;
        let result;
        try {
          result = await previous.host.execute(
            command,
            args,
            key,
            assistantOrigin,
            desktopOrigin,
            context
          );
        } finally {
          const account = verifiedIdentity(command, result);
          if (
            account &&
            this.membership.state.token &&
            account === this.membership.state.user?.id
          ) {
            const mounted = await this.#bind(
              account,
              undefined,
              result.offlineWorkspaceRead === true
            );
            if (
              this.scope.accountId === account &&
              result.user?.permissions?.create === true &&
              !result.offline &&
              (mounted || ['membership.status', 'membership.login'].includes(command))
            )
              this.scope.host.resumeWorkspaceProviderTasks();
          } else if (!this.#matches(previous)) await this.#bind(null);
        }
        return result;
      });
    }
    const scope = captured || this.capture();
    this.assertCurrent(scope);
    if (
      scope.offlineRead &&
      (!desktopOrigin ||
        assistantOrigin ||
        context?.externalAgent ||
        !OFFLINE_READ_COMMANDS.has(command) ||
        requiresCreationPermission(command, args) ||
        (command === 'generation.get' && args?.retryPersistence === true))
    )
      fail(
        'WORKSPACE_OFFLINE_READ_ONLY',
        '当前离线许可仅可在桌面读取已保存资料。联网核验后可继续操作。'
      );
    try {
      const value = await scope.host.execute(
        command,
        args,
        key,
        assistantOrigin,
        desktopOrigin,
        context
      );
      this.assertCurrent(scope);
      return value;
    } finally {
      void this.syncSession()?.catch(this.onError);
    }
  }

  close() {
    if (!this.closePromise) {
      this.closing = true;
      this.scope.controller.abort();
      this.closePromise = this.pending.then(() => this.scope.host.close());
    }
    return this.closePromise;
  }
}

module.exports = { AccountWorkspace, accountWorkspacePath };
