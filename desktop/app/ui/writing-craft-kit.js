/* REIGNIX · 原位写作增强工具包（零费用硬门体检、划词局部改写、挂边备忘录、防重名起名、风格蒸馏、技能库与本地导出） */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root && typeof root === 'object') root.SJWritingCraft = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const SKILLS_KEY = 'reignix.writing.craftSkills.v1';
  const MEMO_PREFIX = 'reignix.writing.memo.v1.';
  const GACHA_KEY = 'reignix.writing.gachaMode.v1';

  const BUILTIN_SKILLS = Object.freeze([
    {
      id: 'deai-hardgate',
      name: '去AI润色与四层慢校',
      short: '零分号 / 零破折号 / 零非古言玄关 / 清声音标签',
      directive:
        '【写作硬门·去AI与四层慢校】全篇禁止使用全角或半角分号（；;）、禁止使用破折号（——/--），非古言非修仙禁止出现「玄关」；删除「声音很轻/很脆/顿了顿/眼底闪过一丝/不是……而是……/这意味着/显然」等AI评价腔与通用微动作，用人物具体动作与对话推进。',
      defaultOn: true,
      kinds: ['long', 'short']
    },
    {
      id: 'name-and-para',
      name: '人物称呼与自然分段',
      short: '称呼一致 / 对话归属清楚 / 连贯动作不硬拆',
      directive:
        '【人物称呼与自然分段】保留原作称呼，不擅自缩写成单姓。多人同场写清谁在说、谁在听、谁动了手。换人说话另起一段，同一人的动作和反应可用两三句连写。按语意检查长段和连续短句，避免机械断行。',
      defaultOn: true,
      kinds: ['long', 'short']
    },
    {
      id: 'tomato-four-redlines',
      name: '人物四大红线与 12 项自查',
      short: '防人设崩塌 / 防反派降智 / 防主角被动 / 防配角工具人',
      directive:
        '【人物塑造四大红线】①守住角色底层行为逻辑，反常转变必有伏笔、强触发与挣扎；②反派有智商有章法有 Plan B 后手，主角靠信息差与布局赢博弈，禁反派送人头；③主角关键节点自己拍板、靠自身本事或提前经营脱困，胜利附带真实代价；④配角有独立目标、立场顾虑、专属口癖与离场交代。',
      defaultOn: true,
      kinds: ['long', 'short']
    },
    {
      id: 'tomato-safety-2026',
      name: '2026 平台内容安全与去雷留爽',
      short: '八大红线排雷 / 铁证规则依法反杀 / 正能量立意',
      directive:
        '【2026 内容安全硬红线】禁美化主观作恶、煽动性别/地域对立或刻意夸大父母子女代际仇恨；禁色情暗示引流、低俗收服主线、偷窥金手指及血缘/收养/继亲拟制亲属禁忌卖点；禁私刑复仇/以暴制暴、犯罪手法教学与无意义血腥杀戮；禁美化出轨偷情；严护未成年人；禁宣扬封建迷信灵验；禁丑化公职群体或用金手指凌驾法律纪检司法之上；所有反杀落在铁证、规则、真本事与依法追责。',
      defaultOn: true,
      kinds: ['long', 'short']
    },
    {
      id: 'ep1-hook',
      name: '第1集导语直融（200-400字）',
      short: '高压单场直融第1集开头 + ...... 衔接 + 遮壳可读',
      directive:
        '【中/短篇开篇导语】不单设第0章，直接将 200—400 非空白字的高压单场导语放在第1节最开头，前120字内交代正在行动的对立力量、荒谬主张、可见损失与主角即时动作，首次到峰即停并独立一行写「......」衔接正文。',
      defaultOn: true,
      kinds: ['short']
    },
    {
      id: 'plain-speech',
      name: '下沉剧纯大白话爆款法',
      short: '全篇纯大白话零术语 / 去系统 / 强情绪反转',
      directive:
        '【下沉受众大白话】全篇采用通俗接地气的大白话，禁止金融/科技/法律生僻术语，不加冰冷系统面板；靠实打实真本事、铁证物证与阶梯式当众打脸拉满爽感。',
      defaultOn: false,
      kinds: ['short', 'long']
    }
  ]);

  const SURNAME_POOL = [
    '林',
    '周',
    '陈',
    '沈',
    '许',
    '陆',
    '宋',
    '顾',
    '程',
    '唐',
    '韩',
    '谢',
    '秦',
    '苏',
    '梁',
    '贺'
  ];
  const GIVEN_POOL_F = [
    '秀兰',
    '桂芳',
    '婉清',
    '秋月',
    '知夏',
    '素芬',
    '念安',
    '明珠',
    '青禾',
    '疏影'
  ];
  const GIVEN_POOL_M = [
    '卫东',
    '国栋',
    '怀瑾',
    '承泽',
    '德海',
    '建军',
    '明远',
    '景川',
    '砚书',
    '长青'
  ];

  function storage() {
    try {
      return (
        (typeof window !== 'undefined' && (window.SJLocalStorage || window.localStorage)) || null
      );
    } catch {
      return null;
    }
  }

  function countWords(text) {
    return String(text || '').replace(/\s+/g, '').length;
  }

  function scanManuscript(text, opts = {}) {
    const raw = String(text || '');
    const issues = [];
    if (!raw.trim()) return {wordCount: 0, issues: [{code:'empty',label:'请先填写正文',count:1}], ok:false};
    const semi = (raw.match(/[；;]/g) || []).length;
    if (semi) issues.push({ code: 'semicolon', label: `分号 ${semi} 处`, count: semi });
    const dash = (raw.match(/——|--/g) || []).length;
    if (dash) issues.push({ code: 'dash', label: `破折号 ${dash} 处`, count: dash });
    if (!opts.allowXuanguan) {
      const xg = (raw.match(/玄关|玄關/g) || []).length;
      if (xg) issues.push({ code: 'xuanguan', label: `非古言玄关 ${xg} 处`, count: xg });
    }
    const aiMatches =
      raw.match(
        /声音很轻|声音很脆|顿了顿|眼底闪过一丝|不是[^，。！？\n]{1,14}而是|这意味着|这说明|显然，|我终于明白/g
      ) || [];
    if (aiMatches.length) {
      issues.push({
        code: 'ai_phrase',
        advisory: true,
        label: `可结合语境复看的表达 ${aiMatches.length} 处`,
        count: aiMatches.length
      });
    }
    const paras = raw
      .split(/\n+/)
      .map((p) => p.trim())
      .filter((p) => p && !/^[.…·—-]{3,}$/.test(p));
    const longParas = paras.filter((p) => countWords(p) > 70).length;
    if (longParas) {
      issues.push({
        code: 'long_para',
        advisory: true,
        label: `建议回读的长段 ${longParas} 段`,
        count: longParas
      });
    }
    const divider = opts.checkHook && /(?:^|\r?\n)[ \t]*\.{5,6}[ \t]*(?:\r?\n|$)/u.exec(raw);
    if (divider) {
      const hookPart = raw.slice(0,divider.index).replace(/^# [^\n]*\r?\n/u,'');
      const hookLen = countWords(hookPart);
      if (hookLen < 200 || hookLen > 400) {
        issues.push({
          code: 'hook_length', advisory: true,
          label: `开篇导语 ${hookLen} 字（建议 200—400 字）`,
          count: 1
        });
      }
    }
    return { wordCount: countWords(raw), issues, ok: issues.every((issue) => issue.advisory) };
  }

  function cleanManuscript(text, opts = {}) {
    let next = String(text || '');
    const before = next;
    let changes = 0;
    const apply = (pattern, replacement) => {
      next = next.replace(pattern, (...args) => {
        changes++;
        return typeof replacement === 'function' ? replacement(...args) : replacement;
      });
    };
    apply(/[；;]/g, '，');
    apply(/——|--/g, '，');
    if (!opts.allowXuanguan) {
      apply(/客厅玄关|客厅玄關/g, '客厅门边');
      apply(/玄关|玄關/g, '门口');
    }
    apply(/声音很轻地说[，：]?/g, '压低嗓子说，');
    apply(/声音很脆地说[，：]?/g, '开口说，');
    apply(/，{2,}/g, '，');
    return { text: next, changes: next === before ? 0 : Math.max(1, changes) };
  }

  function distillStyleFromSample(sampleText, customName) {
    const raw = String(sampleText || '').trim();
    const chars = countWords(raw);
    if (chars < 60) {
      throw new Error('请至少贴入 60 字以上的样章片段，便于准确提炼句长与节奏特征。');
    }
    const sentences = raw
      .split(/[。！？!?]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const avgSent = sentences.length
      ? Math.round(sentences.reduce((sum, s) => sum + countWords(s), 0) / sentences.length)
      : 18;
    const shortRatio = sentences.length
      ? Math.round((sentences.filter((s) => countWords(s) <= 16).length / sentences.length) * 100)
      : 50;
    const dialogueMatches = raw.match(/[“「][^”」]+[”」]/g) || [];
    const dialogueChars = dialogueMatches.reduce((sum, s) => sum + countWords(s), 0);
    const dialogueRatio = Math.min(95, Math.round((dialogueChars / Math.max(1, chars)) * 100));
    const paras = raw
      .split(/\n+/)
      .map((p) => p.trim())
      .filter(Boolean);
    const avgPara = paras.length
      ? Math.round(paras.reduce((sum, p) => sum + countWords(p), 0) / paras.length)
      : 45;
    const cadence =
      avgSent <= 16
        ? '短句快切、强节奏'
        : avgSent <= 24
          ? '中短句交替、动作带对白'
          : '舒展叙事、注重场景铺陈';
    const name = String(customName || '').trim() || `私有文风 · ${cadence.slice(0, 6)}`;
    const directive = `【私有风格技能·${name}】仅学习句法节奏，严禁复刻原样章剧情与人名：样章平均句长约 ${avgSent} 字（短句占比约 ${shortRatio}%），对白占比约 ${dialogueRatio}%，样章平均段长约 ${avgPara} 字。这些统计仅作参考，不要求逐项对齐。保留${cadence}的语感，同时严格遵守零分号、零破折号与去AI腔硬门。`;
    return {
      id: 'custom-' + Date.now(),
      name,
      short: `均句 ${avgSent} 字 · 短句 ${shortRatio}% · 对白 ${dialogueRatio}%`,
      directive,
      custom: true,
      kinds: ['long', 'short']
    };
  }

  function loadCustomSkills() {
    try {
      const raw = storage()?.getItem(SKILLS_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  function saveCustomSkills(list) {
    try {
      storage()?.setItem(SKILLS_KEY, JSON.stringify(list));
    } catch {}
  }

  function listSkills() {
    return [...BUILTIN_SKILLS, ...loadCustomSkills()];
  }

  function addCustomSkill(skill) {
    const list = loadCustomSkills().filter((item) => item.name !== skill.name);
    list.unshift(skill);
    saveCustomSkills(list.slice(0, 20));
    return skill;
  }

  function removeCustomSkill(id) {
    saveCustomSkills(loadCustomSkills().filter((item) => item.id !== id));
  }

  function checkNameCollisions(candidates, existingNames = []) {
    const existing = existingNames.map((n) => String(n || '').trim()).filter(Boolean);
    return candidates.map((name) => {
      const clean = String(name || '').trim();
      const exact = existing.find((e) => e === clean);
      if (exact) return { name: clean, status: 'collision', reason: `与已有角色「${exact}」重名` };
      const surname = clean.slice(0, 1);
      const sameSurname = existing.find((e) => e.startsWith(surname));
      if (sameSurname) {
        return { name: clean, status: 'warn', reason: `与「${sameSurname}」同姓` };
      }
      return { name: clean, status: 'ok', reason: '零重名' };
    });
  }

  function suggestNames(existingNames = [], gender = 'all', count = 6) {
    const existing = existingNames.map((n) => String(n || '').trim()).filter(Boolean);
    const usedSurnames = new Set(existing.map((n) => n.slice(0, 1)));
    const preferredSurnames = SURNAME_POOL.filter((s) => !usedSurnames.has(s));
    const surnames = preferredSurnames.length ? preferredSurnames : SURNAME_POOL;
    const pool =
      gender === 'female'
        ? GIVEN_POOL_F
        : gender === 'male'
          ? GIVEN_POOL_M
          : [...GIVEN_POOL_F, ...GIVEN_POOL_M];
    const picked = [];
    for (let i = 0; i < surnames.length && picked.length < count; i++) {
      const s = surnames[i];
      const g = pool[(i * 3 + existing.length) % pool.length];
      const candidate = s + g;
      if (!existing.includes(candidate) && !picked.includes(candidate)) picked.push(candidate);
    }
    return checkNameCollisions(picked, existing);
  }

  function loadMemos(scopeKey) {
    try {
      const raw = storage()?.getItem(MEMO_PREFIX + (scopeKey || 'default'));
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  function saveMemos(scopeKey, list) {
    try {
      storage()?.setItem(MEMO_PREFIX + (scopeKey || 'default'), JSON.stringify(list.slice(0, 50)));
    } catch {}
  }

  function triggerDownload(filename, content, mime) {
    if (typeof document === 'undefined' || typeof Blob === 'undefined') return false;
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    return true;
  }

  function exportWordDoc(title, content) {
    const safeTitle = String(title || 'REIGNIX文稿').replace(/[\\/:*?"<>|]+/g, '_');
    const esc = (s) =>
      String(s || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
    const paras = String(content || '')
      .split(/\n+/)
      .map((p) => p.trim())
      .filter(Boolean)
      .map((p) => `<p style="text-indent:2em;line-height:1.85;margin:0 0 10pt;">${esc(p)}</p>`)
      .join('\n');
    const html = `<!doctype html><html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word"><head><meta charset="utf-8"><title>${esc(safeTitle)}</title></head><body style="font-family:KaiTi,SimSun,serif;font-size:12pt;"><h1 style="text-align:center;">${esc(safeTitle)}</h1>${paras}</body></html>`;
    return triggerDownload(`${safeTitle}.doc`, '\ufeff' + html, 'application/msword;charset=utf-8');
  }

  function exportWriterAssistantTxt(title, content) {
    const safeTitle = String(title || 'REIGNIX文稿').replace(/[\\/:*?"<>|]+/g, '_');
    const normalized = String(content || '')
      .split(/\n+/)
      .map((p) => p.trim())
      .filter(Boolean)
      .join('\n\n');
    return triggerDownload(
      `${safeTitle}-作家助手格式.txt`,
      `${safeTitle}\n\n${normalized}\n`,
      'text/plain;charset=utf-8'
    );
  }

  function showToast(msg) {
    if (typeof document === 'undefined') return;
    const node = document.getElementById('toast');
    if (!node) return;
    node.textContent = msg;
    node.hidden = false;
    node.classList.remove('error');
    clearTimeout(showToast._t);
    showToast._t = setTimeout(() => {
      node.hidden = true;
    }, 2600);
  }

  function sendToAssistant(prompt, opts = {}) {
    if (typeof document === 'undefined') return false;
    const rail = document.getElementById('assistant-rail');
    const restore = document.getElementById('assistant-restore');
    if (
      rail &&
      (rail.hidden ||
        rail.classList.contains('folded') ||
        getComputedStyle(rail).display === 'none')
    ) {
      restore?.click?.();
    }
    if (opts.member) {
      const btn = document.querySelector(
        `#rail-team-controls [data-member="${opts.member}"], #rail-team-controls [data-team-member="${opts.member}"]`
      );
      btn?.click?.();
    }
    const input = document.getElementById('assistant-input');
    if (!input) return false;
    const next = opts.append && input.value.trim() ? `${input.value.trim()}\n${prompt}` : prompt;
    input.value = next;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.focus();
    showToast(opts.toast || '已填进右侧创作助手，按回车即可发送！');
    return true;
  }

  /* ---------- 弹窗工具（风格蒸馏 / 防重名起名 / 写作技能库） ---------- */
  function ensureDialog() {
    let dlg = document.getElementById('rx-craft-dialog');
    if (dlg) return dlg;
    dlg = document.createElement('dialog');
    dlg.id = 'rx-craft-dialog';
    dlg.className = 'rx-craft-dialog';
    dlg.innerHTML =
      '<div class="rx-craft-dialog-head"><h3 id="rx-craft-dialog-title"></h3><button type="button" class="subtle" id="rx-craft-dialog-close">关闭</button></div><div class="rx-craft-dialog-body" id="rx-craft-dialog-body"></div>';
    document.body.appendChild(dlg);
    dlg.querySelector('#rx-craft-dialog-close').onclick = () => dlg.close();
    return dlg;
  }

  function openCraftDialog(title, renderBody) {
    const dlg = ensureDialog();
    dlg.querySelector('#rx-craft-dialog-title').textContent = title;
    const body = dlg.querySelector('#rx-craft-dialog-body');
    body.replaceChildren();
    renderBody(body, () => dlg.close());
    if (!dlg.open) dlg.showModal();
  }

  function openDistillModal(onSaved) {
    openCraftDialog('🧪 风格蒸馏 → 生成私有写作技能', (body, close) => {
      const tip = document.createElement('p');
      tip.className = 'muted';
      tip.textContent =
        '粘贴 2—3 段心仪样章（≥60 字），自动提炼句长节奏、短句与对白占比，生成私有 Skill（绝不抄袭原样章剧情）。';
      const nameInput = document.createElement('input');
      nameInput.placeholder = '给这套风格起个名字（例如：冷面短句打脸风）';
      const area = document.createElement('textarea');
      area.rows = 6;
      area.placeholder = '在此粘贴参考样章片段…';
      const status = document.createElement('p');
      status.className = 'muted';
      const row = document.createElement('div');
      row.className = 'rx-upgrade-actions';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'primary';
      btn.textContent = '提炼并保存为私有技能';
      btn.onclick = () => {
        try {
          const sk = distillStyleFromSample(area.value, nameInput.value);
          addCustomSkill(sk);
          onSaved?.(sk);
          showToast(`已保存私有技能「${sk.name}」`);
          close();
        } catch (err) {
          status.textContent = err.message;
        }
      };
      row.append(btn);
      body.append(tip, nameInput, area, status, row);
    });
  }

  function openNamingModal(existingNames = []) {
    openCraftDialog('✨ 防重名 AI 起名器（自动核对已有角色）', (body, close) => {
      const names = Array.isArray(existingNames) ? existingNames.filter(Boolean) : [];
      const tip = document.createElement('p');
      tip.className = 'muted';
      tip.textContent = names.length
        ? `当前已核对 ${names.length} 位已有角色：${names.slice(0, 12).join('、')}`
        : '当前作品暂无登记角色，可手动输入已有角色名（用顿号或逗号分隔）避开重名与撞姓：';
      const existInput = document.createElement('input');
      existInput.value = names.join('、');
      existInput.placeholder = '输入已有角色名，例如：周建军、赵淑芬、林德海';
      const grid = document.createElement('div');
      grid.className = 'rx-name-grid';
      const render = (gender = 'all') => {
        const list = existInput.value
          .split(/[、,，\s]+/)
          .map((s) => s.trim())
          .filter(Boolean);
        const picks = suggestNames(list, gender, 6);
        grid.replaceChildren();
        for (const item of picks) {
          const card = document.createElement('div');
          card.className = 'rx-skill-row';
          const strong = document.createElement('strong');
          strong.textContent = item.name;
          const badge = document.createElement('span');
          badge.className = 'rx-pill ' + (item.status === 'ok' ? 'is-ok' : 'is-warn');
          badge.textContent = item.reason;
          card.append(strong, badge);
          grid.appendChild(card);
        }
      };
      const controls = document.createElement('div');
      controls.className = 'rx-upgrade-actions';
      for (const [g, label] of [
        ['all', '换一批综合名'],
        ['female', '仅女性名'],
        ['male', '仅男性名']
      ]) {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = label;
        b.onclick = () => render(g);
        controls.appendChild(b);
      }
      const askMosheng = document.createElement('button');
      askMosheng.type = 'button';
      askMosheng.className = 'primary';
      askMosheng.textContent = '让墨生按题材定制起名 →';
      askMosheng.onclick = () => {
        close();
        sendToAssistant(
          `请墨生帮我起 8 个贴合本书题材的新角色名字，严禁与以下已有角色重名或撞姓：${existInput.value || '（暂无）'}。`,
          { member: 'writing' }
        );
      };
      controls.appendChild(askMosheng);
      existInput.addEventListener('input', () => render('all'));
      render('all');
      body.append(tip, existInput, controls, grid);
    });
  }

  function openSkillsModal() {
    openCraftDialog('✦ 写作技能库（内置硬门 + 私有风格技能）', (body, close) => {
      const tip = document.createElement('p');
      tip.className = 'muted';
      tip.textContent =
        '所有技能均按需注入，不拖慢普通对话；点「加入当前助手」可立刻把规则喂给墨生。';
      const listEl = document.createElement('div');
      listEl.className = 'rx-craft-dialog-body';
      const paint = () => {
        listEl.replaceChildren();
        for (const sk of listSkills()) {
          const row = document.createElement('div');
          row.className = 'rx-skill-row';
          const info = document.createElement('div');
          const title = document.createElement('strong');
          title.textContent = sk.name + (sk.custom ? '（私有）' : '（内置）');
          const sub = document.createElement('div');
          sub.className = 'muted';
          sub.textContent = sk.short;
          info.append(title, sub);
          const acts = document.createElement('div');
          acts.className = 'rx-upgrade-actions';
          const useBtn = document.createElement('button');
          useBtn.type = 'button';
          useBtn.className = 'primary';
          useBtn.textContent = '加入助手';
          useBtn.onclick = () => {
            close();
            sendToAssistant(sk.directive, { member: 'writing', append: true });
          };
          acts.appendChild(useBtn);
          if (sk.custom) {
            const del = document.createElement('button');
            del.type = 'button';
            del.className = 'subtle';
            del.textContent = '删除';
            del.onclick = () => {
              removeCustomSkill(sk.id);
              paint();
            };
            acts.appendChild(del);
          }
          row.append(info, acts);
          listEl.appendChild(row);
        }
      };
      const topActs = document.createElement('div');
      topActs.className = 'rx-upgrade-actions';
      const distillBtn = document.createElement('button');
      distillBtn.type = 'button';
      distillBtn.textContent = '🧪 风格蒸馏新建私有技能';
      distillBtn.onclick = () => openDistillModal(() => openSkillsModal());
      topActs.appendChild(distillBtn);
      paint();
      body.append(tip, topActs, listEl);
    });
  }

  /* ---------- 1. 新建中长篇 / 中短篇页面：本轮新增写作增强区 ---------- */
  function mountCreationUpgradeBox(host, opts = {}) {
    if (!host || typeof document === 'undefined') return { getSelectedDirectives: () => '' };
    const kind = opts.kind === 'long' ? 'long' : 'short';
    const box = document.createElement('section');
    box.className = 'rx-upgrade-box';
    box.dataset.rxUpgradeKind = kind;

    const head = document.createElement('div');
    head.className = 'rx-upgrade-head';
    const heading = document.createElement('strong');
    heading.textContent =
      kind === 'long'
        ? '✦ 本轮新增中长篇写作增强（勾选即自动注入立项要求）'
        : '✦ 本轮新增中/短篇写作增强（勾选即自动注入成稿与终审）';
    const actions = document.createElement('div');
    actions.className = 'rx-upgrade-actions';
    const distillBtn = document.createElement('button');
    distillBtn.type = 'button';
    distillBtn.className = 'subtle';
    distillBtn.textContent = '🧪 风格蒸馏';
    const nameBtn = document.createElement('button');
    nameBtn.type = 'button';
    nameBtn.className = 'subtle';
    nameBtn.textContent = '✨ 防重名起名';
    nameBtn.onclick = () => openNamingModal([]);
    actions.append(distillBtn, nameBtn);
    head.append(heading, actions);

    const chipWrap = document.createElement('div');
    chipWrap.className = 'rx-tchips';
    const selectedIds = new Set(
      listSkills()
        .filter((s) => s.kinds.includes(kind) && (s.defaultOn || s.custom))
        .map((s) => s.id)
    );

    const renderChips = () => {
      chipWrap.replaceChildren();
      for (const sk of listSkills().filter((s) => !s.kinds || s.kinds.includes(kind))) {
        const b = document.createElement('button');
        b.type = 'button';
        const on = selectedIds.has(sk.id);
        b.className = 'rx-tchip' + (on ? ' is-on' : '');
        b.setAttribute('aria-pressed', String(on));
        b.textContent = (on ? '✓ ' : '＋ ') + sk.name;
        b.title = sk.short;
        b.onclick = () => {
          if (selectedIds.has(sk.id)) selectedIds.delete(sk.id);
          else selectedIds.add(sk.id);
          renderChips();
        };
        chipWrap.appendChild(b);
      }
    };
    distillBtn.onclick = () =>
      openDistillModal((created) => {
        selectedIds.add(created.id);
        renderChips();
      });
    renderChips();

    const foot = document.createElement('small');
    foot.className = 'muted';
    foot.textContent =
      '进入正文工作台后原地支持：零费用硬门体检一键清理 · 划词发给墨生局部改写 · 挂边备忘录 · 三版抽卡 · 本地导出 Word / 作家助手。';
    box.append(head, chipWrap, foot);
    host.appendChild(box);

    return {
      element: box,
      getSelectedDirectives() {
        return listSkills()
          .filter((s) => selectedIds.has(s.id))
          .map((s) => s.directive)
          .join('\n');
      }
    };
  }

  /* ---------- 2. 章节 / 短篇正文工作台：原位硬门体检 + 备忘录 + 导出 + 划词局改 ---------- */
  function bindSelectionPopover(container, scopeKey) {
    if (!container || container.dataset.rxSelBound === 'true') return;
    container.dataset.rxSelBound = 'true';
    let pop = document.getElementById('rx-sel-popover');
    if (!pop) {
      pop = document.createElement('div');
      pop.id = 'rx-sel-popover';
      pop.className = 'rx-sel-popover';
      pop.innerHTML =
        '<button type="button" class="primary" data-rx-sel="deai">✦ 墨生去AI味局改</button><button type="button" data-rx-sel="plain">💬 改纯大白话</button><button type="button" data-rx-sel="memo">📌 存备忘录</button>';
      document.body.appendChild(pop);
      pop.querySelectorAll('[data-rx-sel]').forEach((btn) => {
        btn.onmousedown = (e) => e.preventDefault();
        btn.onclick = () => {
          const text = pop.dataset.selText || '';
          const memoKey = pop.dataset.memoKey || 'default';
          pop.classList.remove('is-open');
          if (!text) return;
          if (btn.dataset.rxSel === 'memo') {
            const list = loadMemos(memoKey);
            list.unshift({ id: String(Date.now()), text: '摘录：' + text.slice(0, 120) });
            saveMemos(memoKey, list);
            showToast('已保存到挂边备忘录！');
            return;
          }
          const ask =
            btn.dataset.rxSel === 'plain'
              ? `请墨生仅局部改写下面这段文字，改成通俗纯大白话、去术语、零分号零破折号，绝不要重吐整章：\n\n「${text}」`
              : `请墨生仅局部润色下面这段文字，去除AI腔与声音标签、零分号零破折号、用动作推进，绝不要重吐整章：\n\n「${text}」`;
          sendToAssistant(ask, { member: 'writing' });
        };
      });
    }
    container.addEventListener('mouseup', () => {
      const sel = window.getSelection?.();
      if (!sel || sel.isCollapsed) {
        pop.classList.remove('is-open');
        return;
      }
      const txt = sel.toString().trim();
      if (txt.length < 4 || !container.contains(sel.anchorNode)) return;
      const rect = sel.getRangeAt(0).getBoundingClientRect();
      pop.dataset.selText = txt;
      pop.dataset.memoKey = scopeKey || 'default';
      pop.style.left = Math.max(12, Math.min(window.innerWidth - 380, rect.left)) + 'px';
      pop.style.top = Math.max(54, rect.top - 52) + 'px';
      pop.classList.add('is-open');
    });
  }

  function mountWorkbenchToolbar(host, opts = {}) {
    if (!host || typeof document === 'undefined') return;
    const scopeKey = opts.scopeKey || 'default';
    const getText = () => String(opts.getText?.() || '');
    const getTitle = () => String(opts.getTitle?.() || 'REIGNIX文稿');
    const getCharacters = () => (Array.isArray(opts.getCharacters?.()) ? opts.getCharacters() : []);

    const wrap = document.createElement('div');
    wrap.className = 'rx-craft-wrap';

    const bar = document.createElement('div');
    bar.className = 'rx-craft-bar';
    const left = document.createElement('div');
    left.className = 'rx-craft-group';
    const right = document.createElement('div');
    right.className = 'rx-craft-group';

    const gatePill = document.createElement('button');
    gatePill.type = 'button';
    gatePill.className = 'rx-pill';

    const lintPanel = document.createElement('div');
    lintPanel.className = 'rx-lint-panel';
    lintPanel.hidden = true;

    const memoPanel = document.createElement('div');
    memoPanel.className = 'rx-memo-panel';
    memoPanel.hidden = true;

    const refreshGate = () => {
      const report = scanManuscript(getText(), { checkHook: opts.kind === 'short' });
      gatePill.className = 'rx-pill ' + (!report.issues.length ? 'is-ok' : 'is-warn');
      gatePill.textContent = !report.wordCount ? '等待正文'
        : report.issues.length ? '可复看 ' + report.issues.length + ' 项'
        : '本地未见异常（' + report.wordCount + ' 字）';
      return report;
    };

    const renderLint = () => {
      const report = refreshGate();
      lintPanel.replaceChildren();
      const head = document.createElement('div');
      head.className = 'rx-upgrade-head';
      const msg = document.createElement('strong');
      msg.textContent = !report.issues.length
        ? '本地规则未发现异常。请继续核对上下文、人物和错字。'
        : report.issues.map((i) => i.label).join(' · ');
      const acts = document.createElement('div');
      acts.className = 'rx-upgrade-actions';
      if (report.wordCount && report.issues.length) {
        const cleanBtn = document.createElement('button');
        cleanBtn.type = 'button';
        cleanBtn.className = 'primary';
        cleanBtn.textContent = '复制替换建议（保留原文）';
        cleanBtn.onclick = async () => {
          const { text, changes } = cleanManuscript(getText());
          try {
            await navigator.clipboard.writeText(text);
            showToast(changes ? '已复制替换建议，请核对 ' + changes + ' 处变动。' : '原文已复制，未自动改动。');
          } catch { showToast('未能写入剪贴板，原文保留。'); }
        };
        const askBtn = document.createElement('button');
        askBtn.type = 'button';
        askBtn.textContent = '请墨生结合原文复核 →';
        askBtn.onclick = () => {
          sendToAssistant(
            `请墨生结合上下文复核【${getTitle()}】，重点解决：${report.issues.map((i) => i.label).join('、')}。段长、词频只作线索，若无实际问题就保留原句，不强制拆段。保留原剧情和人物声线。`,
            { member: 'writing' }
          );
        };
        acts.append(cleanBtn, askBtn);
      }
      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'subtle';
      closeBtn.textContent = '收起';
      closeBtn.onclick = () => {
        lintPanel.hidden = true;
      };
      acts.append(closeBtn);
      head.append(msg, acts);
      lintPanel.append(head);
    };

    gatePill.onclick = () => {
      lintPanel.hidden = !lintPanel.hidden;
      if (!lintPanel.hidden) renderLint();
    };

    const renderMemo = () => {
      memoPanel.replaceChildren();
      const head = document.createElement('div');
      head.className = 'rx-upgrade-head';
      const title = document.createElement('strong');
      title.textContent = '📝 挂边备忘录（本作品伏笔与人物红线，自动保存在本机）';
      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'subtle';
      closeBtn.textContent = '收起';
      closeBtn.onclick = () => {
        memoPanel.hidden = true;
      };
      head.append(title, closeBtn);

      const list = document.createElement('div');
      list.className = 'rx-memo-list';
      const items = loadMemos(scopeKey);
      if (!items.length) {
        const empty = document.createElement('small');
        empty.className = 'muted';
        empty.textContent = '还没有记录，写一条伏笔、人物称呼红线，或在正文划词点「存备忘录」。';
        list.append(empty);
      } else {
        for (const item of items) {
          const row = document.createElement('div');
          row.className = 'rx-memo-item';
          const span = document.createElement('span');
          span.textContent = item.text;
          const del = document.createElement('button');
          del.type = 'button';
          del.className = 'subtle';
          del.textContent = '×';
          del.onclick = () => {
            saveMemos(
              scopeKey,
              loadMemos(scopeKey).filter((x) => x.id !== item.id)
            );
            renderMemo();
          };
          row.append(span, del);
          list.append(row);
        }
      }

      const form = document.createElement('form');
      form.className = 'rx-memo-form';
      const inp = document.createElement('input');
      inp.placeholder = '记一条伏笔、物证编号或人物红线…';
      const add = document.createElement('button');
      add.type = 'submit';
      add.className = 'primary';
      add.textContent = '记下';
      form.onsubmit = (e) => {
        e.preventDefault();
        const val = inp.value.trim();
        if (!val) return;
        const next = loadMemos(scopeKey);
        next.unshift({ id: String(Date.now()), text: val });
        saveMemos(scopeKey, next);
        inp.value = '';
        renderMemo();
      };
      form.append(inp, add);
      memoPanel.append(head, list, form);
    };

    const memoBtn = document.createElement('button');
    memoBtn.type = 'button';
    memoBtn.className = 'subtle';
    memoBtn.textContent = '📝 备忘录';
    memoBtn.onclick = () => {
      memoPanel.hidden = !memoPanel.hidden;
      if (!memoPanel.hidden) renderMemo();
    };

    const nameBtn = document.createElement('button');
    nameBtn.type = 'button';
    nameBtn.className = 'subtle';
    nameBtn.textContent = '✨ 防重名起名';
    nameBtn.onclick = () => openNamingModal(getCharacters());

    const distillBtn = document.createElement('button');
    distillBtn.type = 'button';
    distillBtn.className = 'subtle';
    distillBtn.textContent = '🧪 风格蒸馏';
    distillBtn.onclick = () => openDistillModal();

    const docBtn = document.createElement('button');
    docBtn.type = 'button';
    docBtn.className = 'subtle';
    docBtn.textContent = '📄 导出 Word';
    docBtn.onclick = () => {
      exportWordDoc(getTitle(), getText());
      showToast('已本地导出 Word (.doc) 文稿！');
    };

    const txtBtn = document.createElement('button');
    txtBtn.type = 'button';
    txtBtn.className = 'subtle';
    txtBtn.textContent = '作家助手 TXT';
    txtBtn.onclick = () => {
      exportWriterAssistantTxt(getTitle(), getText());
      showToast('已本地导出作家助手空行纯文本！');
    };

    left.append(gatePill);
    right.append(memoBtn, nameBtn, distillBtn, docBtn, txtBtn);
    bar.append(left, right);
    wrap.append(bar, lintPanel, memoPanel);
    host.append(wrap);
    refreshGate();

    if (opts.selectionContainer) bindSelectionPopover(opts.selectionContainer, scopeKey);
    return { refreshGate };
  }

  /* ---------- 3. 右侧助手与顶栏挂载（@技能 / #引用 / 三版抽卡 / 写作技能库入口） ---------- */
  function mountAssistantCraftBar() {
    if (typeof document === 'undefined') return;
    const composer = document.querySelector('#assistant-rail .assistant-composer');
    const input = document.getElementById('assistant-input');
    if (composer && input && !document.getElementById('rx-ast-craft-bar')) {
      const bar = document.createElement('div');
      bar.id = 'rx-ast-craft-bar';
      bar.className = 'rx-ast-craft-bar';

      const pop = document.createElement('div');
      pop.className = 'rx-ast-pop';
      pop.hidden = true;

      const atBtn = document.createElement('button');
      atBtn.type = 'button';
      atBtn.className = 'subtle';
      atBtn.textContent = '@ 技能';

      const hashBtn = document.createElement('button');
      hashBtn.type = 'button';
      hashBtn.className = 'subtle';
      hashBtn.textContent = '# 引用';

      let gacha = storage()?.getItem(GACHA_KEY) === 'on';
      const gachaBtn = document.createElement('button');
      gachaBtn.type = 'button';
      gachaBtn.className = 'subtle' + (gacha ? ' is-on' : '');
      const paintGacha = () => {
        gachaBtn.textContent = `🎲 三版抽卡：${gacha ? '开' : '关'}`;
        gachaBtn.classList.toggle('is-on', gacha);
        gachaBtn.setAttribute('aria-pressed', String(gacha));
      };
      paintGacha();
      gachaBtn.onclick = () => {
        gacha = !gacha;
        try {
          storage()?.setItem(GACHA_KEY, gacha ? 'on' : 'off');
        } catch {}
        paintGacha();
        if (gacha) {
          const cue =
            '【三版抽卡】请给我并发产出 A / B / C 三种不同节奏的候选版本，等我选定一版后再写入。';
          if (!input.value.includes('【三版抽卡】')) {
            input.value = input.value.trim() ? `${cue}\n${input.value}` : cue + '\n';
            input.dispatchEvent(new Event('input', { bubbles: true }));
          }
          showToast('已开启三版抽卡模式，发送时会自动要求产出 3 个候选版本！');
        }
      };

      const showMenu = (kind) => {
        pop.replaceChildren();
        const items =
          kind === 'skill'
            ? listSkills().map((s) => ({ label: `@${s.name}`, sub: s.short, insert: s.directive }))
            : [
                {
                  label: '#引用当前作品正文与设定',
                  sub: '读取当前作品正文与约束',
                  insert: '请先读取当前作品的最新正文与核心设定，再结合以下要求继续：'
                },
                {
                  label: '#引用原版拆书库结构',
                  sub: '调用本机拆书库已验证结构',
                  insert: '请结合我本机拆书库中保存的拆解结构与节拍参考来推进：'
                },
                {
                  label: '#引用全书人物防重名台账',
                  sub: '严格核对人物全名与称呼',
                  insert: '请核对当前作品的人物表，严禁重名撞姓，严禁擅自省称人物全名为单姓：'
                }
              ];
        for (const it of items) {
          const b = document.createElement('button');
          b.type = 'button';
          const l = document.createElement('strong');
          l.textContent = it.label;
          const s = document.createElement('small');
          s.className = 'muted';
          s.textContent = it.sub;
          b.append(l, s);
          b.onclick = () => {
            input.value = input.value.trim()
              ? `${input.value.trim()}\n${it.insert}\n`
              : `${it.insert}\n`;
            input.dispatchEvent(new Event('input', { bubbles: true }));
            input.focus();
            pop.hidden = true;
          };
          pop.appendChild(b);
        }
        pop.hidden = false;
      };

      atBtn.onclick = (e) => {
        e.stopPropagation();
        if (!pop.hidden && pop.dataset.kind === 'skill') {
          pop.hidden = true;
          return;
        }
        pop.dataset.kind = 'skill';
        showMenu('skill');
      };
      hashBtn.onclick = (e) => {
        e.stopPropagation();
        if (!pop.hidden && pop.dataset.kind === 'ref') {
          pop.hidden = true;
          return;
        }
        pop.dataset.kind = 'ref';
        showMenu('ref');
      };
      document.addEventListener('click', (e) => {
        if (!bar.contains(e.target)) pop.hidden = true;
      });

      bar.append(pop, atBtn, hashBtn, gachaBtn);
      const actionsRow = composer.querySelector('.actions');
      if (actionsRow) composer.insertBefore(bar, actionsRow);
      else composer.append(bar);
    }

    const topActions = document.querySelector('.topbar .top-actions');
    const astToggle = document.getElementById('assistant-toggle');
    if (topActions && astToggle && !document.getElementById('rx-skills-btn')) {
      const btn = document.createElement('button');
      btn.id = 'rx-skills-btn';
      btn.type = 'button';
      btn.className = 'subtle';
      btn.setAttribute('data-access-view', '');
      btn.textContent = '✦ 写作技能';
      btn.title = '查看内置写作硬门技能与私有风格蒸馏库';
      btn.onclick = () => openSkillsModal();
      topActions.insertBefore(btn, astToggle);
    }
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', mountAssistantCraftBar);
    } else {
      mountAssistantCraftBar();
    }
  }

  return Object.freeze({
    BUILTIN_SKILLS,
    countWords,
    scanManuscript,
    cleanManuscript,
    distillStyleFromSample,
    listSkills,
    addCustomSkill,
    removeCustomSkill,
    checkNameCollisions,
    suggestNames,
    loadMemos,
    saveMemos,
    exportWordDoc,
    exportWriterAssistantTxt,
    sendToAssistant,
    openDistillModal,
    openNamingModal,
    openSkillsModal,
    mountCreationUpgradeBox,
    mountWorkbenchToolbar,
    mountAssistantCraftBar
  });
});
