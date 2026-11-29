// ==UserScript==
// @name         Gemini Web 自动继续 (Auto Continue)
// @name:en      Gemini Web Auto Continue
// @namespace    https://github.com/RogerYong/gemini-web-auto-continue
// @version      1.1.0
// @description  监听 Gemini 网页版最新回复末尾，命中工具调用次数用完等确认提示且生成结束后，自动发送“继续”（支持中英文、防误触发、可配置与连续次数熔断）。
// @description:en Watch the tail of the latest Gemini Web response and automatically send "continue" when a tool-call confirmation prompt appears (ignores code blocks, configurable, with circuit-breaker).
// @author       RogerYong
// @license      MIT
// @homepageURL  https://github.com/RogerYong/gemini-web-auto-continue
// @supportURL   https://github.com/RogerYong/gemini-web-auto-continue/issues
// @updateURL    https://raw.githubusercontent.com/RogerYong/gemini-web-auto-continue/main/gemini-auto-continue.user.js
// @downloadURL  https://raw.githubusercontent.com/RogerYong/gemini-web-auto-continue/main/gemini-auto-continue.user.js
// @match        https://gemini.google.com/*
// @grant        none
// @run-at       document-idle
// ==/UserScript==

(function () {
  'use strict';

  // ==================== 默认配置 ====================
  const STORAGE_KEY = 'gemini_auto_continue_config_v1';

  const DEFAULT_CONFIG = {
    // 命中任意一条即触发（大小写不敏感，仅检查最新回复末尾区域且忽略代码块）
    triggerPhrases: [
      '本轮工具调用次数已用完',
      '回复确认后我将',
      'tool call limit',
      'tool calls for this turn',
      'reply to confirm',
    ],
    // 自动发送的回复文本
    replyText: '继续',
    // 仅检查最新一条模型回复末尾多少个字符，避免正文或引用误触发
    tailWindowChars: 180,
    // 生成结束后等待 DOM 稳定的时间（毫秒）
    stableDelayMs: 1800,
    // 两次自动触发之间的最小冷却时间（毫秒）
    cooldownMs: 5000,
    // 连续自动继续的最大次数（熔断保护；手动发消息或切换对话会自动清零）
    maxConsecutiveAuto: 8,
    // 定时兜底检查间隔（毫秒）
    pollIntervalMs: 2000,
    // 是否在控制台打印调试日志
    debug: false,
  };

  function loadConfig() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return { ...DEFAULT_CONFIG, triggerPhrases: [...DEFAULT_CONFIG.triggerPhrases] };
      const parsed = JSON.parse(raw);
      return {
        ...DEFAULT_CONFIG,
        ...parsed,
        triggerPhrases: Array.isArray(parsed.triggerPhrases) && parsed.triggerPhrases.length > 0
          ? parsed.triggerPhrases.map((s) => String(s).trim()).filter(Boolean)
          : [...DEFAULT_CONFIG.triggerPhrases],
        replyText: typeof parsed.replyText === 'string' && parsed.replyText.trim()
          ? parsed.replyText.trim()
          : DEFAULT_CONFIG.replyText,
        maxConsecutiveAuto: Math.max(1, Number(parsed.maxConsecutiveAuto) || DEFAULT_CONFIG.maxConsecutiveAuto),
        tailWindowChars: Math.max(40, Number(parsed.tailWindowChars) || DEFAULT_CONFIG.tailWindowChars),
      };
    } catch (_) {
      return { ...DEFAULT_CONFIG, triggerPhrases: [...DEFAULT_CONFIG.triggerPhrases] };
    }
  }

  function saveConfig(next) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        triggerPhrases: next.triggerPhrases,
        replyText: next.replyText,
        maxConsecutiveAuto: next.maxConsecutiveAuto,
        tailWindowChars: next.tailWindowChars,
      }));
    } catch (_) {
      // 忽略隐私模式或存储受限错误
    }
  }

  let config = loadConfig();

  // ==================== 选择器集合 ====================
  const SELECTORS = {
    responses: [
      'model-response',
      'message-content',
      '[data-message-author-role="model"]',
    ],
    editor: [
      'rich-textarea div.ql-editor[contenteditable="true"]',
      'div.ql-editor[contenteditable="true"]',
      'div[contenteditable="true"][role="textbox"]',
      'rich-textarea [contenteditable="true"]',
    ],
    sendButton: [
      'button.send-button:not(.stop)',
      'button[aria-label*="发送"]:not([aria-label*="停止"])',
      'button[aria-label*="Send"]:not([aria-label*="Stop"])',
      'button[mattooltip*="发送"]',
      'button[mattooltip*="Send"]',
    ],
    stopButton: [
      'button.send-button.stop',
      'button[aria-label*="停止"]',
      'button[aria-label*="Stop"]',
      'mat-icon[fonticon="stop"]',
      '.stop-icon',
    ],
  };

  // ==================== 运行状态 ====================
  let enabled = true;
  let consecutiveAutoCount = 0;
  let lastTriggerTime = 0;
  let lastUrl = location.href;
  let debounceTimer = null;
  let isSending = false;
  let statusPill = null;
  let settingsModal = null;

  const handledNodes = new WeakSet();
  let lastHandledSignature = '';

  function log(...args) {
    if (config.debug) {
      console.log('[Gemini Auto-Continue]', ...args);
    }
  }

  function queryFirst(selectorList, root = document) {
    for (const sel of selectorList) {
      const el = root.querySelector(sel);
      if (el) return el;
    }
    return null;
  }

  function getLatestModelResponse() {
    for (const sel of SELECTORS.responses) {
      const list = document.querySelectorAll(sel);
      if (list.length > 0) {
        return list[list.length - 1];
      }
    }
    return null;
  }

  function isGenerating() {
    for (const sel of SELECTORS.stopButton) {
      const el = document.querySelector(sel);
      if (el && el.offsetParent !== null) {
        return true;
      }
    }
    return false;
  }

  // 提取回复的“有效末尾文本”：克隆节点并剔除代码块/引用块，仅取最后 tailWindowChars 字符
  function extractTailPlainText(node) {
    if (!node) return '';
    const clone = node.cloneNode(true);
    clone.querySelectorAll('pre, code, blockquote').forEach((el) => el.remove());
    const fullText = (clone.textContent || '').replace(/\s+/g, ' ').trim();
    if (!fullText) return '';
    return fullText.slice(-config.tailWindowChars);
  }

  function matchesTrigger(tailText) {
    if (!tailText) return false;
    const normalized = tailText.toLowerCase();
    return config.triggerPhrases.some((phrase) => {
      const p = phrase.trim().toLowerCase();
      return p.length > 0 && normalized.includes(p);
    });
  }

  function isButtonEnabled(btn) {
    if (!btn) return false;
    if (btn.disabled) return false;
    if (btn.getAttribute('aria-disabled') === 'true') return false;
    return true;
  }

  // ==================== 填充并发送 ====================
  async function fillAndSend(text) {
    const editor = queryFirst(SELECTORS.editor);
    if (!editor) {
      log('未找到输入框');
      return false;
    }

    // 输入框非空时跳过，不覆盖用户正在输入的内容
    if (editor.textContent && editor.textContent.trim().length > 0) {
      log('输入框非空，跳过自动发送');
      return false;
    }

    isSending = true;
    try {
      editor.focus();

      let inserted = false;
      try {
        inserted = document.execCommand('insertText', false, text);
      } catch (_) {
        inserted = false;
      }

      if (!inserted || editor.textContent.trim() !== text) {
        editor.innerHTML = `<p>${text}</p>`;
        editor.dispatchEvent(new InputEvent('input', {
          bubbles: true,
          cancelable: true,
          inputType: 'insertText',
          data: text,
        }));
      }

      await new Promise((r) => setTimeout(r, 250));

      const sendBtn = queryFirst(SELECTORS.sendButton);
      if (isButtonEnabled(sendBtn)) {
        sendBtn.click();
        log('已点击发送按钮');
        return true;
      }

      editor.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'Enter',
        code: 'Enter',
        keyCode: 13,
        which: 13,
        bubbles: true,
        cancelable: true,
      }));
      log('已通过 Enter 兜底发送');
      return true;
    } finally {
      setTimeout(() => {
        isSending = false;
      }, 1000);
    }
  }

  // ==================== 核心检查逻辑 ====================
  async function evaluateAndContinue() {
    if (location.href !== lastUrl) {
      lastUrl = location.href;
      consecutiveAutoCount = 0;
      lastHandledSignature = '';
      updatePill();
    }

    if (!enabled || isSending) return;

    if (consecutiveAutoCount >= config.maxConsecutiveAuto) {
      updatePill('已达上限，点击重置');
      return;
    }

    const now = Date.now();
    if (now - lastTriggerTime < config.cooldownMs) return;

    if (isGenerating()) {
      log('模型仍在生成中，等待结束...');
      return;
    }

    const latestNode = getLatestModelResponse();
    if (!latestNode || handledNodes.has(latestNode)) return;

    const tailText = extractTailPlainText(latestNode);
    if (!matchesTrigger(tailText)) return;

    const signature = `${location.pathname}::${tailText}`;
    if (signature === lastHandledSignature) {
      handledNodes.add(latestNode);
      return;
    }

    log('命中末尾触发词，自动发送:', config.replyText);
    const sent = await fillAndSend(config.replyText);
    if (sent) {
      handledNodes.add(latestNode);
      lastHandledSignature = signature;
      lastTriggerTime = Date.now();
      consecutiveAutoCount += 1;
      updatePill();
    }
  }

  function scheduleCheck() {
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      evaluateAndContinue();
    }, config.stableDelayMs);
  }

  // 用户手动发送消息时自动清零连续计数
  document.addEventListener('keydown', (e) => {
    if (!isSending && e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      const editor = queryFirst(SELECTORS.editor);
      if (editor && editor.contains(e.target)) {
        consecutiveAutoCount = 0;
        updatePill();
      }
    }
  }, true);

  document.addEventListener('click', (e) => {
    if (isSending) return;
    const sendBtn = queryFirst(SELECTORS.sendButton);
    if (sendBtn && (e.target === sendBtn || sendBtn.contains(e.target))) {
      consecutiveAutoCount = 0;
      updatePill();
    }
  }, true);

  // ==================== 悬浮开关与设置面板 ====================
  function updatePill(customText) {
    if (!statusPill) return;
    if (customText) {
      statusPill.textContent = `自动继续: ${customText}`;
      statusPill.style.background = '#b45309';
      return;
    }
    if (enabled) {
      statusPill.textContent = `自动继续: 开 (${consecutiveAutoCount}/${config.maxConsecutiveAuto})`;
      statusPill.style.background = '#1a73e8';
    } else {
      statusPill.textContent = '自动继续: 关';
      statusPill.style.background = '#5f6368';
    }
  }

  function openSettingsModal() {
    if (settingsModal) {
      settingsModal.remove();
      settingsModal = null;
      return;
    }

    const overlay = document.createElement('div');
    overlay.id = 'gemini-auto-continue-modal';
    Object.assign(overlay.style, {
      position: 'fixed',
      inset: '0',
      zIndex: '100000',
      background: 'rgba(0,0,0,0.45)',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      fontFamily: 'system-ui, -apple-system, sans-serif',
    });

    const card = document.createElement('div');
    Object.assign(card.style, {
      width: '360px',
      maxWidth: '92vw',
      background: '#1e1f20',
      color: '#e3e3e3',
      border: '1px solid #3c4043',
      borderRadius: '12px',
      padding: '16px 18px',
      boxShadow: '0 12px 32px rgba(0,0,0,0.45)',
      fontSize: '13px',
      lineHeight: '1.5',
    });

    const inputStyle = 'width:100%;box-sizing:border-box;margin-top:4px;padding:6px 8px;border-radius:6px;border:1px solid #5f6368;background:#131314;color:#e3e3e3;font-size:12px;';

    card.innerHTML = `
      <div style="font-size:15px;font-weight:600;margin-bottom:10px;">Gemini 自动继续 · 设置</div>
      <label style="display:block;margin-bottom:10px;">
        触发词（每行一条，仅匹配回复末尾，忽略代码块）
        <textarea id="gac-phrases" rows="5" style="${inputStyle}resize:vertical;"></textarea>
      </label>
      <div style="display:flex;gap:10px;margin-bottom:10px;">
        <label style="flex:1;">
          自动回复文本
          <input id="gac-reply" type="text" style="${inputStyle}" />
        </label>
        <label style="width:90px;">
          连续上限
          <input id="gac-max" type="number" min="1" max="50" style="${inputStyle}" />
        </label>
        <label style="width:90px;">
          末尾字数
          <input id="gac-tail" type="number" min="40" max="1000" style="${inputStyle}" />
        </label>
      </div>
      <div style="display:flex;justify-content:space-between;align-items:center;margin-top:14px;">
        <button id="gac-reset" type="button" style="background:transparent;color:#9aa0a6;border:1px solid #5f6368;border-radius:6px;padding:5px 10px;cursor:pointer;font-size:12px;">恢复默认</button>
        <div style="display:flex;gap:8px;">
          <button id="gac-cancel" type="button" style="background:transparent;color:#e3e3e3;border:1px solid #5f6368;border-radius:6px;padding:5px 12px;cursor:pointer;font-size:12px;">取消</button>
          <button id="gac-save" type="button" style="background:#1a73e8;color:#fff;border:none;border-radius:6px;padding:5px 14px;cursor:pointer;font-size:12px;font-weight:500;">保存</button>
        </div>
      </div>
    `;

    overlay.appendChild(card);
    document.body.appendChild(overlay);
    settingsModal = overlay;

    const phrasesEl = card.querySelector('#gac-phrases');
    const replyEl = card.querySelector('#gac-reply');
    const maxEl = card.querySelector('#gac-max');
    const tailEl = card.querySelector('#gac-tail');

    phrasesEl.value = config.triggerPhrases.join('\n');
    replyEl.value = config.replyText;
    maxEl.value = String(config.maxConsecutiveAuto);
    tailEl.value = String(config.tailWindowChars);

    const close = () => {
      overlay.remove();
      settingsModal = null;
    };

    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) close();
    });
    card.querySelector('#gac-cancel').addEventListener('click', close);
    card.querySelector('#gac-reset').addEventListener('click', () => {
      phrasesEl.value = DEFAULT_CONFIG.triggerPhrases.join('\n');
      replyEl.value = DEFAULT_CONFIG.replyText;
      maxEl.value = String(DEFAULT_CONFIG.maxConsecutiveAuto);
      tailEl.value = String(DEFAULT_CONFIG.tailWindowChars);
    });
    card.querySelector('#gac-save').addEventListener('click', () => {
      const phrases = phrasesEl.value.split('\n').map((s) => s.trim()).filter(Boolean);
      config = {
        ...config,
        triggerPhrases: phrases.length > 0 ? phrases : [...DEFAULT_CONFIG.triggerPhrases],
        replyText: replyEl.value.trim() || DEFAULT_CONFIG.replyText,
        maxConsecutiveAuto: Math.max(1, Number(maxEl.value) || DEFAULT_CONFIG.maxConsecutiveAuto),
        tailWindowChars: Math.max(40, Number(tailEl.value) || DEFAULT_CONFIG.tailWindowChars),
      };
      saveConfig(config);
      updatePill();
      close();
    });
  }

  function mountWidget() {
    if (document.getElementById('gemini-auto-continue-wrap')) return;

    const wrap = document.createElement('div');
    wrap.id = 'gemini-auto-continue-wrap';
    Object.assign(wrap.style, {
      position: 'fixed',
      right: '16px',
      bottom: '16px',
      zIndex: '99999',
      display: 'flex',
      alignItems: 'center',
      gap: '6px',
      fontFamily: 'system-ui, -apple-system, sans-serif',
    });

    statusPill = document.createElement('button');
    statusPill.id = 'gemini-auto-continue-pill';
    statusPill.type = 'button';
    statusPill.title = '点击开关自动继续；达到上限时点击可重置计数';
    Object.assign(statusPill.style, {
      padding: '6px 12px',
      borderRadius: '999px',
      border: 'none',
      color: '#ffffff',
      fontSize: '12px',
      cursor: 'pointer',
      boxShadow: '0 2px 8px rgba(0,0,0,0.22)',
      opacity: '0.9',
      transition: 'opacity 0.15s ease',
    });

    const gearBtn = document.createElement('button');
    gearBtn.id = 'gemini-auto-continue-gear';
    gearBtn.type = 'button';
    gearBtn.textContent = '⚙';
    gearBtn.title = '配置触发词、回复文本与连续上限';
    Object.assign(gearBtn.style, {
      width: '28px',
      height: '28px',
      borderRadius: '999px',
      border: 'none',
      background: '#3c4043',
      color: '#ffffff',
      fontSize: '13px',
      cursor: 'pointer',
      boxShadow: '0 2px 8px rgba(0,0,0,0.22)',
      opacity: '0.88',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
    });

    statusPill.addEventListener('mouseenter', () => { statusPill.style.opacity = '1'; });
    statusPill.addEventListener('mouseleave', () => { statusPill.style.opacity = '0.9'; });
    gearBtn.addEventListener('mouseenter', () => { gearBtn.style.opacity = '1'; });
    gearBtn.addEventListener('mouseleave', () => { gearBtn.style.opacity = '0.88'; });

    statusPill.addEventListener('click', () => {
      if (consecutiveAutoCount >= config.maxConsecutiveAuto) {
        consecutiveAutoCount = 0;
        enabled = true;
      } else {
        enabled = !enabled;
      }
      updatePill();
      if (enabled) scheduleCheck();
    });

    gearBtn.addEventListener('click', openSettingsModal);

    wrap.appendChild(statusPill);
    wrap.appendChild(gearBtn);
    document.body.appendChild(wrap);
    updatePill();
  }

  // ==================== 启动监听 ====================
  function init() {
    mountWidget();

    const observer = new MutationObserver(() => {
      if (!document.getElementById('gemini-auto-continue-wrap')) {
        mountWidget();
      }
      scheduleCheck();
    });

    observer.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
    });

    setInterval(evaluateAndContinue, config.pollIntervalMs);
    log('监听已启动');
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
