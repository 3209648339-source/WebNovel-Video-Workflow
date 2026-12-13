'use strict';
(() => {
  let viewer = null;
  function bridge() {
    if (!window.studio?.pickTeamFiles || !window.studio.previewTeamFile)
      throw new Error('请在本机桌面软件中添加或查看参考文件。');
    return window.studio;
  }
  function checkScope(scope) {
    const account = window.SJAccess?.accountId?.();
    if (account == null || String(account) !== String(scope?.accountId) || !scope?.sessionId)
      throw new Error('当前会话已变化，请重新打开团队对话。');
  }
  async function pick(scope) {
    checkScope(scope);
    const files = await bridge().pickTeamFiles(scope);
    checkScope(scope);
    return files;
  }
  async function view(scope, file) {
    checkScope(scope);
    const result = await bridge().previewTeamFile(scope, file.id);
    checkScope(scope);
    viewer?.close();
    const modal = document.createElement('dialog');
    modal.className = 'team-file-viewer';
    modal.dataset.accountId = String(scope.accountId);
    modal.setAttribute('aria-label', '参考文件预览');
    const title = document.createElement('h2');
    title.textContent = file.name;
    const close = document.createElement('button');
    close.type = 'button';
    close.textContent = '关闭预览';
    close.onclick = () => modal.close();
    let body;
    if (result.kind === 'text' || result.kind === 'notice') {
      body = document.createElement('pre');
      body.textContent = result.text;
      body.style.cssText =
        'white-space:pre-wrap;overflow-wrap:anywhere;max-height:60vh;overflow:auto';
    } else {
      body = document.createElement(result.kind === 'image' ? 'img' : result.kind);
      body.style.cssText = 'display:block;max-width:100%;max-height:62vh;margin:auto';
      if (result.kind === 'image') body.alt = file.name;
      else body.controls = true;
      body.src = result.url;
      body.onerror = () => {
        const error = document.createElement('p');
        error.textContent = '此文件在当前播放器中未能打开，请核对编码或重新添加原文件。';
        body.replaceWith(error);
      };
    }
    modal.style.cssText = 'width:min(740px,90vw);max-height:88vh;overflow:auto';
    modal.append(title, body);
    if (result.note) {
      const note = document.createElement('p');
      note.textContent = result.note;
      modal.append(note);
    }
    modal.append(close);
    modal.addEventListener(
      'close',
      () => {
        if (body.pause) body.pause();
        if (viewer === modal) viewer = null;
        modal.remove();
      },
      { once: true }
    );
    document.body.append(modal);
    viewer = modal;
    modal.showModal();
    close.focus();
  }
  function prepare(scope, files) {
    checkScope(scope);
    if (!Array.isArray(files) || files.length > 4) throw new Error('每轮最多发送4个文件。');
    // The run reads the immutable file IDs on the host under its active account and conversation.
    return { text: '', attachmentIds: [] };
  }
  window.addEventListener('sj-access-changed', (event) => {
    if (
      viewer &&
      (!event.detail?.canUse || String(event.detail.accountId) !== viewer.dataset.accountId)
    )
      viewer.close();
  });
  async function discard(scope, files) {
    checkScope(scope);
    return bridge().discardTeamFiles(
      scope,
      files.map((f) => f.id)
    );
  }
  window.teamMaterials = { pick, view, prepare, discard };
})();
