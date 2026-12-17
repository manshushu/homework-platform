function injectClassroomAdapter(htmlContent, { activityIndex = 0, embed = false } = {}) {
  const html = String(htmlContent || '');
  const embedCss = embed
    ? `<style id="__cr_embed_style__">
        header, nav, .tabs, .record, .sheet-tag { display: none !important; }
        body { background: #f8fafc !important; font-size: 15px !important; line-height: 1.5 !important; }
        main { padding: 8px 10px !important; margin-top: 2px !important; max-width: none !important; }
        .panel { padding: 12px 14px !important; }
        .card { padding: 10px 12px !important; margin-top: 8px !important; }
        h2 { font-size: 18px !important; margin-bottom: 6px !important; }
        h3 { font-size: 15.5px !important; margin: 8px 0 4px !important; }
        .controls { margin: 8px 0 !important; gap: 8px !important; }
        button, select, input[type="text"], input[type="number"] { min-height: 36px !important; padding: 6px 10px !important; font-size: 14px !important; }
      </style>`
    : '';

  const replayCss = `<style id="__cr_replay_style__">
    @keyframes __crReplayPulse {
      0% { box-shadow: 0 0 0 0 rgba(37, 99, 235, 0.75); outline: 2px solid #2563eb; }
      70% { box-shadow: 0 0 0 10px rgba(37, 99, 235, 0); outline: 2px solid #3b82f6; }
      100% { box-shadow: 0 0 0 0 rgba(37, 99, 235, 0); outline: 2px solid transparent; }
    }
    .__cr-replay-pulse__ {
      animation: __crReplayPulse 0.9s ease-out 1 !important;
      position: relative;
      z-index: 5;
    }
    @keyframes __crRippleOut {
      0% { transform: translate(-50%, -50%) scale(0.35); opacity: 0.95; }
      100% { transform: translate(-50%, -50%) scale(2.4); opacity: 0; }
    }
    .__cr-click-ripple__ {
      position: fixed;
      width: 24px;
      height: 24px;
      border-radius: 50%;
      border: 3px solid #ef4444;
      background: rgba(239, 68, 68, 0.22);
      box-shadow: 0 0 0 2px rgba(255, 255, 255, 0.85);
      pointer-events: none;
      z-index: 99999;
      animation: __crRippleOut 0.9s ease-out forwards;
    }
    .__cr-click-ripple__::after {
      content: '';
      position: absolute;
      left: 50%;
      top: 50%;
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background: #ef4444;
      transform: translate(-50%, -50%);
    }
  </style>`;

  const actIdx = Number(activityIndex) || 0;
  const bridgeScript = `<script id="__cr_auto_adapter__">
(function () {
  var targetTab = ${actIdx};
  window.__crReplaying = false;
  var lastUserAction = null;

  function trySwitchTab() {
    if (targetTab < 1) return;
    var btns = document.querySelectorAll('button[data-tab], button[aria-controls], button[role="tab"]');
    if (!btns.length) btns = document.querySelectorAll('nav button, .tabs button, [role="tab"], button[id^="tab"]');
    if (btns && btns.length >= targetTab) {
      var targetBtn = btns[targetTab - 1];
      var isAlreadyActive = targetBtn.classList.contains('active') || targetBtn.getAttribute('aria-selected') === 'true';
      if (!isAlreadyActive && typeof targetBtn.click === 'function') {
        targetBtn.click();
      }
    }
  }

  function escapeIdent(id) {
    if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') return CSS.escape(id);
    return String(id).replace(/[^a-zA-Z0-9_-]/g, '\\\\$&');
  }

  function buildSelector(el) {
    if (!el || el.nodeType !== 1) return '';
    if (el.id) return '#' + escapeIdent(el.id);
    var parts = [];
    var cur = el;
    while (cur && cur.nodeType === 1 && cur !== document.body && cur !== document.documentElement) {
      if (cur.id) {
        parts.unshift('#' + escapeIdent(cur.id));
        break;
      }
      var tag = cur.tagName.toLowerCase();
      var idx = 1;
      var sib = cur.previousElementSibling;
      while (sib) {
        if (sib.tagName === cur.tagName) idx += 1;
        sib = sib.previousElementSibling;
      }
      parts.unshift(tag + ':nth-of-type(' + idx + ')');
      cur = cur.parentElement;
    }
    return parts.join(' > ');
  }

  function buildReplayAction(el, kind, coords) {
    if (!el || el.nodeType !== 1) return null;
    var tag = (el.tagName || '').toLowerCase();
    var text = (el.textContent || el.value || '').trim().replace(/\\s+/g, ' ').slice(0, 28);
    var action = {
      kind: kind || 'click',
      selector: buildSelector(el),
      tag: tag,
      text: text
    };
    if (coords && typeof coords.rx === 'number' && typeof coords.ry === 'number') {
      action.rx = coords.rx;
      action.ry = coords.ry;
    }
    if (tag === 'input' || tag === 'select' || tag === 'textarea') {
      if (el.type === 'checkbox' || el.type === 'radio') {
        action.checked = Boolean(el.checked);
      } else {
        action.value = String(el.value != null ? el.value : '');
      }
    }
    return action;
  }

  function resolveInteractiveTarget(rawTarget) {
    var cur = rawTarget && rawTarget.nodeType === 1 ? rawTarget : (rawTarget && rawTarget.parentElement ? rawTarget.parentElement : null);
    for (var depth = 0; cur && cur.nodeType === 1 && cur !== document.body && cur !== document.documentElement && depth < 5; depth++) {
      if (cur.closest && cur.closest('nav, .tabs')) return null;
      var tag = cur.tagName;
      if (tag === 'SELECT' || tag === 'TEXTAREA' || tag === 'LABEL') return null;
      if (tag === 'INPUT') {
        var tp = (cur.type || '').toLowerCase();
        if (tp === 'button' || tp === 'submit' || tp === 'reset') return cur;
        return null;
      }
      if (tag === 'BUTTON' || tag === 'CANVAS' || cur.getAttribute('role') === 'button') {
        return cur;
      }
      if (tag === 'A' || tag === 'SUMMARY' || cur.hasAttribute('onclick')) {
        return cur;
      }
      var ti = cur.getAttribute('tabindex');
      if (ti !== null && ti !== '-1') {
        return cur;
      }
      if (cur.hasAttribute('data-action') || cur.hasAttribute('data-tab') || cur.hasAttribute('data-page') ||
          cur.hasAttribute('data-color') || cur.hasAttribute('data-predict') || cur.hasAttribute('data-case') ||
          cur.hasAttribute('data-step') || cur.hasAttribute('data-cut') || cur.hasAttribute('data-idx') || cur.hasAttribute('data-index')) {
        return cur;
      }
      try {
        if (window.getComputedStyle(cur).cursor === 'pointer') {
          return cur;
        }
      } catch (e) {}
      cur = cur.parentElement;
    }
    return null;
  }

  function computeNormalizedCoords(el, clientX, clientY) {
    if (!el || typeof clientX !== 'number' || typeof clientY !== 'number') {
      return { rx: 0.5, ry: 0.5 };
    }
    var rect = el.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) {
      return { rx: 0.5, ry: 0.5 };
    }
    var rx = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    var ry = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
    return {
      rx: Math.round(rx * 10000) / 10000,
      ry: Math.round(ry * 10000) / 10000
    };
  }

  function describeClickedElement(el, rx, ry) {
    if (!el) return '';
    if (el.tagName === 'CANVAS') {
      var cLabel = (el.getAttribute('aria-label') || el.getAttribute('title') || '').trim();
      if (!cLabel && el.closest) {
        var box = el.closest('figure, .card, section');
        var cap = box ? box.querySelector('figcaption, h3, h4') : null;
        if (cap && cap.textContent) cLabel = cap.textContent.trim();
      }
      cLabel = (cLabel || '画布').replace(/\\s+/g, ' ').slice(0, 14);
      var px = Math.round((typeof rx === 'number' ? rx : 0.5) * 100);
      var py = Math.round((typeof ry === 'number' ? ry : 0.5) * 100);
      return '点击画布「' + cLabel + '」(' + px + '%, ' + py + '%)';
    }
    var txt = (el.textContent || el.value || '').trim().replace(/\\s+/g, ' ').slice(0, 28);
    if (txt) return '点击「' + txt + '」';
    var aria = (el.getAttribute('aria-label') || el.getAttribute('title') || '').trim().replace(/\\s+/g, ' ').slice(0, 28);
    if (aria) return '点击「' + aria + '」';
    var idx = 1;
    var sib = el.previousElementSibling;
    while (sib) {
      if (sib.tagName === el.tagName) idx += 1;
      sib = sib.previousElementSibling;
    }
    var suffix = el.tagName === 'BUTTON' ? '按钮' : '元素';
    var colorHint = (el.dataset && el.dataset.color) ? '（色号 ' + el.dataset.color + '）' : '';
    return '点击第 ' + idx + ' 格' + suffix + colorHint;
  }

  function wrapNativeBridge() {
    if (typeof window.emitToHost === 'function' && !window.emitToHost.__crWrapped) {
      var origEmit = window.emitToHost;
      var wrapped = function (eventType, payload) {
        if (window.__crReplaying) return;
        var nextPayload = payload;
        if (lastUserAction && (Date.now() - lastUserAction.ts <= 300)) {
          if (!nextPayload || typeof nextPayload !== 'object') {
            nextPayload = { replayAction: lastUserAction.replayAction };
          } else if (!nextPayload.replayAction) {
            nextPayload = Object.assign({}, nextPayload, { replayAction: lastUserAction.replayAction });
          }
        }
        return origEmit.call(this, eventType, nextPayload);
      };
      wrapped.__crWrapped = true;
      window.emitToHost = wrapped;
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () {
      setTimeout(trySwitchTab, 20);
      wrapNativeBridge();
    });
  } else {
    setTimeout(trySwitchTab, 20);
    wrapNativeBridge();
  }
  setTimeout(wrapNativeBridge, 50);

  function postGeneric(eventType, summary, replayAction) {
    if (window.__crReplaying || window.__CLASSROOM_NATIVE_BRIDGE__) return;
    try {
      if (window.parent && window.parent !== window) {
        var origin = (window.location.origin && window.location.origin !== 'null') ? window.location.origin : '*';
        var payload = { summary: summary };
        if (replayAction) payload.replayAction = replayAction;
        window.parent.postMessage({
          source: 'classroom_app',
          activityTab: targetTab > 0 ? targetTab : 1,
          eventType: eventType,
          payload: payload
        }, origin);
      }
    } catch (e) {}
  }

  document.addEventListener('click', function (e) {
    if (window.__crReplaying) return;
    var target = resolveInteractiveTarget(e.target);
    if (!target) return;
    var coords = computeNormalizedCoords(target, e.clientX, e.clientY);
    var kind = target.tagName === 'CANVAS' ? 'canvas_click' : 'click';
    var act = buildReplayAction(target, kind, coords);
    lastUserAction = { ts: Date.now(), replayAction: act };
    var desc = describeClickedElement(target, coords.rx, coords.ry);
    if (desc) postGeneric('app_interaction', desc, act);
  }, true);

  function getControlLabel(el) {
    if (!el) return '';
    var aria = el.getAttribute && el.getAttribute('aria-label');
    if (aria) return aria.trim().slice(0, 24);
    if (el.id) {
      var lbl = document.querySelector('label[for="' + el.id + '"]');
      if (lbl && lbl.textContent) return lbl.textContent.trim().slice(0, 24);
    }
    var parentLbl = el.closest && el.closest('label');
    if (parentLbl && parentLbl.textContent) return parentLbl.textContent.trim().slice(0, 24);
    if (el.placeholder) return String(el.placeholder).trim().slice(0, 24);
    return '';
  }

  document.addEventListener('change', function (e) {
    if (window.__crReplaying) return;
    var el = e.target;
    if (!el) return;
    var lbl = getControlLabel(el);
    if (el.tagName === 'SELECT') {
      var opt = el.options && el.options[el.selectedIndex];
      var txt = opt ? opt.textContent.trim().slice(0, 28) : el.value;
      var actSel = buildReplayAction(el, 'change');
      lastUserAction = { ts: Date.now(), replayAction: actSel };
      postGeneric('app_interaction', (lbl ? lbl + '：' : '') + '选择「' + txt + '」', actSel);
    } else if (el.tagName === 'INPUT' && el.type === 'range') {
      var actRng = buildReplayAction(el, 'change');
      lastUserAction = { ts: Date.now(), replayAction: actRng };
      postGeneric('app_interaction', (lbl ? lbl + '：' : '') + '调整滑块到 ' + el.value, actRng);
    } else if (el.tagName === 'INPUT' && (el.type === 'checkbox' || el.type === 'radio')) {
      var actChk = buildReplayAction(el, 'check');
      lastUserAction = { ts: Date.now(), replayAction: actChk };
      postGeneric('app_interaction', (el.checked ? '勾选' : '取消') + '「' + (lbl || el.value || '选项') + '」', actChk);
    } else if (el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && (el.type === 'text' || el.type === 'number' || !el.type))) {
      var valTxt = String(el.value || '').trim().slice(0, 32);
      var actInp = buildReplayAction(el, 'input');
      lastUserAction = { ts: Date.now(), replayAction: actInp };
      if (valTxt) {
        postGeneric('app_interaction', (lbl ? lbl + '：' : '') + '输入「' + valTxt + '」', actInp);
      }
    }
  }, true);

  document.addEventListener('input', function (e) {
    if (window.__crReplaying) return;
    var el = e.target;
    if (!el || el.nodeType !== 1) return;
    var kind = (el.tagName === 'INPUT' && el.type === 'range') ? 'change' : 'input';
    lastUserAction = { ts: Date.now(), replayAction: buildReplayAction(el, kind) };
  }, true);

  function findTargetElement(action) {
    if (!action) return null;
    if (action.selector) {
      try {
        var matched = document.querySelector(action.selector);
        if (matched) return matched;
      } catch (e) {}
    }
    if (action.tag && action.text) {
      var candidates = document.querySelectorAll(action.tag);
      for (var i = 0; i < candidates.length; i++) {
        var c = candidates[i];
        if (c.offsetParent === null && c.getClientRects().length === 0) continue;
        var txt = (c.textContent || c.value || '').trim().replace(/\\s+/g, ' ').slice(0, 28);
        if (txt === action.text) return c;
      }
    }
    return null;
  }

  function pulseElement(el) {
    try {
      el.classList.remove('__cr-replay-pulse__');
      void el.offsetWidth;
      el.classList.add('__cr-replay-pulse__');
      setTimeout(function () {
        el.classList.remove('__cr-replay-pulse__');
      }, 950);
      el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    } catch (e) {}
  }

  function showClickRipple(cx, cy) {
    try {
      var dot = document.createElement('div');
      dot.className = '__cr-click-ripple__';
      dot.style.left = cx + 'px';
      dot.style.top = cy + 'px';
      document.body.appendChild(dot);
      setTimeout(function () {
        if (dot.parentNode) dot.parentNode.removeChild(dot);
      }, 950);
    } catch (e) {}
  }

  window.addEventListener('message', function (event) {
    if (window.location.origin && window.location.origin !== 'null' && event.origin !== window.location.origin) return;
    var d = event.data;
    if (!d || d.source !== 'classroom_replay' || d.type !== 'apply_action') return;
    var action = d.action;
    var el = findTargetElement(action);
    if (el) {
      window.__crReplaying = true;
      try {
        if (action.kind === 'canvas_click') {
          el.scrollIntoView({ block: 'nearest', behavior: 'auto' });
          var rect = el.getBoundingClientRect();
          var rx = typeof action.rx === 'number' ? action.rx : 0.5;
          var ry = typeof action.ry === 'number' ? action.ry : 0.5;
          var cx = rect.left + rect.width * rx;
          var cy = rect.top + rect.height * ry;
          var evtOpts = { bubbles: true, cancelable: true, view: window, clientX: cx, clientY: cy, button: 0 };
          el.dispatchEvent(new MouseEvent('mousedown', evtOpts));
          el.dispatchEvent(new MouseEvent('mouseup', evtOpts));
          el.dispatchEvent(new MouseEvent('click', evtOpts));
          showClickRipple(cx, cy);
        } else if (action.kind === 'click') {
          el.click();
          pulseElement(el);
          var r2 = el.getBoundingClientRect();
          if (r2 && r2.width > 0 && r2.height > 0) {
            var rx2 = typeof action.rx === 'number' ? action.rx : 0.5;
            var ry2 = typeof action.ry === 'number' ? action.ry : 0.5;
            showClickRipple(r2.left + r2.width * rx2, r2.top + r2.height * ry2);
          }
        } else if (action.kind === 'check') {
          el.checked = Boolean(action.checked);
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
          pulseElement(el);
        } else {
          el.value = action.value != null ? String(action.value) : '';
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
          pulseElement(el);
        }
      } catch (e) {} finally {
        window.__crReplaying = false;
      }
    }
    try {
      var origin = (window.location.origin && window.location.origin !== 'null') ? window.location.origin : '*';
      window.parent.postMessage({
        source: 'classroom_replay_ack',
        ok: Boolean(el),
        seq: d.seq
      }, origin);
    } catch (e) {}
  });
})();
</script>`;

  const injection = `${embedCss}\n${replayCss}\n${bridgeScript}`;
  if (/<\/body>/i.test(html)) {
    return html.replace(/<\/body>/i, `${injection}\n</body>`);
  }
  return `${html}\n${injection}`;
}

module.exports = {
  injectClassroomAdapter
};
