(function () {
  'use strict';

  var $ = function (id) {
    return document.getElementById(id);
  };

  var loginScreen = $('login-screen');
  var appScreen = $('app-screen');
  var loginForm = $('login-form');
  var loginUsername = $('login-username');
  var loginPassword = $('login-password');
  var loginError = $('login-error');
  var loginInfo = $('login-info');
  var loginSubmit = $('login-submit');
  var shiftInfo = $('shift-info');
  var notiButton = $('noti-button');
  var notiCount = $('noti-count');
  var notiPanel = $('noti-panel');
  var notiReadAll = $('noti-read-all');
  var notiList = $('noti-list');
  var connStatus = $('conn-status');
  var connStatusText = connStatus.querySelector('span');
  var userDisplay = $('user-display');
  var userUsername = $('user-username');
  var logoutButton = $('logout-button');
  var instanceList = $('instance-list');
  var instanceCount = $('instance-count');
  var emptyState = $('empty-state');
  var viewerPanel = $('viewer-panel');
  var viewerDot = $('viewer-dot');
  var viewerName = $('viewer-name');
  var viewerStatus = $('viewer-status');
  var viewerNotice = $('viewer-notice');
  var focusButton = $('focus-button');
  var stage = $('stage');
  var stagePlaceholder = $('stage-placeholder');
  var stagePlaceholderText = $('stage-placeholder-text');
  var screenImage = $('screen-image');
  var stageHint = $('stage-hint');
  var keyboardCapture = $('keyboard-capture');
  var stageStopped = $('stage-stopped');

  var state = {
    user: null,
    instances: [],
    selectedId: null,
    ws: null,
    wsOpen: false,
    viewReady: false,
    frameUrl: null,
    imgLoaded: false,
    focused: false,
    composing: false,
    pressedButton: null,
    pressedPointerId: null,
    pendingMove: null,
    moveTimer: null,
    reconnectTimer: null,
    pingTimer: null,
    sessionInvalid: false,
    loggingOut: false,
    reconnectAttempts: 0,
    shift: null,
    alerts: [],
    seen: {},
    notiOpen: false,
    audioCtx: null,
  };

  var BASE_TITLE = document.title;

  var KEY_SPECIAL = {
    Enter: 13,
    Backspace: 8,
    Tab: 9,
    Escape: 27,
    Delete: 46,
    ArrowLeft: 37,
    ArrowUp: 38,
    ArrowRight: 39,
    ArrowDown: 40,
    Home: 36,
    End: 35,
    PageUp: 33,
    PageDown: 34,
    Insert: 45,
  };

  function showToast(message) {
    if (!message) return;
    var existing = document.querySelector('.toast');
    if (existing) existing.remove();
    var el = document.createElement('div');
    el.className = 'toast';
    el.textContent = message;
    document.body.appendChild(el);
    setTimeout(function () {
      if (el.parentNode) el.remove();
    }, 4200);
  }

  function setConnStatus(kind) {
    connStatus.classList.remove('online', 'connecting', 'offline');
    connStatus.classList.add(kind);
    if (kind === 'online') connStatusText.textContent = 'Đã kết nối';
    else if (kind === 'connecting') connStatusText.textContent = 'Đang kết nối';
    else connStatusText.textContent = 'Mất kết nối — đang thử lại';
  }

  function showLoginError(message) {
    if (!message) {
      loginError.textContent = '';
      loginError.classList.add('hidden');
      return;
    }
    loginError.textContent = message;
    loginError.classList.remove('hidden');
  }

  function showLoginInfo(message) {
    if (!message) {
      loginInfo.textContent = '';
      loginInfo.classList.add('hidden');
      return;
    }
    loginInfo.textContent = message;
    loginInfo.classList.remove('hidden');
  }

  function pad2(n) {
    return n < 10 ? '0' + n : String(n);
  }

  function formatClock(ts) {
    if (!ts) return '--:--:--';
    var d = new Date(ts);
    return pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
  }

  function formatDateTime(ts) {
    if (!ts) return '';
    var d = new Date(ts);
    return formatClock(ts) + ' ' + pad2(d.getDate()) + '/' + pad2(d.getMonth() + 1) + '/' + d.getFullYear();
  }

  function formatRemaining(ms) {
    if (ms <= 0) return 'Quá hạn';
    var total = Math.ceil(ms / 1000);
    var m = Math.floor(total / 60);
    var s = total % 60;
    return 'Còn ' + m + ':' + pad2(s);
  }

  function showLoginScreen() {
    appScreen.classList.add('hidden');
    loginScreen.classList.remove('hidden');
    loginPassword.value = '';
    showLoginError('');
    showLoginInfo('');
    setTimeout(function () {
      loginUsername.focus();
    }, 30);
  }

  // ------------------------------------------------------------- shift & notifications

  function setShift(shift) {
    state.shift = shift && typeof shift.checkInAt === 'number' ? shift : null;
    if (state.shift) {
      shiftInfo.textContent = 'Vào ca lúc ' + formatClock(state.shift.checkInAt);
      shiftInfo.title = 'Giờ vào ca: ' + formatDateTime(state.shift.checkInAt);
      shiftInfo.classList.remove('hidden');
    } else {
      shiftInfo.textContent = '';
      shiftInfo.classList.add('hidden');
    }
  }

  function seenStorageKey() {
    return state.user ? 'zpc_portal_seen_' + state.user.id : '';
  }

  function loadSeen() {
    state.seen = {};
    var key = seenStorageKey();
    if (!key) return;
    try {
      var raw = window.localStorage.getItem(key);
      var parsed = raw ? JSON.parse(raw) : {};
      if (parsed && typeof parsed === 'object') state.seen = parsed;
    } catch (err) {
      state.seen = {};
    }
  }

  function saveSeen() {
    var key = seenStorageKey();
    if (!key) return;
    try {
      window.localStorage.setItem(key, JSON.stringify(state.seen));
    } catch (err) {
      // Storage can be unavailable in private mode; seen state stays in memory.
    }
  }

  function isAlertUnread(alert) {
    var seen = state.seen[alert.id];
    if (!seen) return true;
    return alert.lastMessageAt > seen;
  }

  function unreadCount() {
    var count = 0;
    for (var i = 0; i < state.alerts.length; i++) {
      if (isAlertUnread(state.alerts[i])) count += 1;
    }
    return count;
  }

  function ensureAudio() {
    if (state.audioCtx) return state.audioCtx;
    var Ctor = window.AudioContext || window.webkitAudioContext;
    if (!Ctor) return null;
    try {
      state.audioCtx = new Ctor();
    } catch (err) {
      state.audioCtx = null;
    }
    return state.audioCtx;
  }

  function playChime() {
    var ctx = ensureAudio();
    if (!ctx) return;
    try {
      if (ctx.state === 'suspended') ctx.resume();
      var now = ctx.currentTime;
      [880, 1175].forEach(function (freq, index) {
        var osc = ctx.createOscillator();
        var gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.0001, now + index * 0.16);
        gain.gain.exponentialRampToValueAtTime(0.18, now + index * 0.16 + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + index * 0.16 + 0.22);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + index * 0.16);
        osc.stop(now + index * 0.16 + 0.25);
      });
    } catch (err) {
      // Sound is best-effort.
    }
  }

  function resolveReasonLabel(reason) {
    if (reason === 'staff-input') return 'đã xử lý';
    if (reason === 'instance-stopped') return 'Zalo PC đã dừng';
    if (reason === 'instance-deleted') return 'Zalo PC đã bị xóa';
    if (reason === 'portal-stopped') return 'Portal đã dừng';
    return 'đã đóng';
  }

  function markAlertSeen(alert) {
    if (!alert) return;
    state.seen[alert.id] = Math.max(alert.lastMessageAt || 0, Date.now());
    saveSeen();
  }

  function markAllSeen() {
    var now = Date.now();
    for (var i = 0; i < state.alerts.length; i++) {
      var alert = state.alerts[i];
      state.seen[alert.id] = Math.max(alert.lastMessageAt || 0, now);
    }
    saveSeen();
    renderAlerts();
  }

  function mergeAlert(alert) {
    if (!alert || !alert.id) return;
    var replaced = false;
    for (var i = 0; i < state.alerts.length; i++) {
      if (state.alerts[i].id === alert.id) {
        state.alerts[i] = alert;
        replaced = true;
        break;
      }
    }
    if (!replaced) state.alerts.unshift(alert);
    state.alerts.sort(function (a, b) {
      return (b.lastMessageAt || b.receivedAt || 0) - (a.lastMessageAt || a.receivedAt || 0);
    });
    renderAlerts();
  }

  function removeAlert(id) {
    var next = [];
    for (var i = 0; i < state.alerts.length; i++) {
      if (state.alerts[i].id !== id) next.push(state.alerts[i]);
    }
    state.alerts = next;
    delete state.seen[id];
    saveSeen();
    renderAlerts();
  }

  function setAlerts(list) {
    state.alerts = Array.isArray(list) ? list.slice() : [];
    state.alerts.sort(function (a, b) {
      return (b.lastMessageAt || b.receivedAt || 0) - (a.lastMessageAt || a.receivedAt || 0);
    });
    renderAlerts();
  }

  function renderAlerts() {
    var unread = unreadCount();
    notiCount.textContent = String(unread);
    notiCount.classList.toggle('hidden', unread === 0);
    notiButton.classList.toggle('has-unread', unread > 0);
    document.title = unread > 0 ? '(' + unread + ') Tin nhắn mới — ' + BASE_TITLE : BASE_TITLE;

    notiPanel.classList.toggle('hidden', !state.notiOpen);
    notiList.textContent = '';
    if (state.alerts.length === 0) {
      var empty = document.createElement('div');
      empty.className = 'noti-empty';
      empty.textContent = 'Chưa có tin nhắn khách hàng nào cần xử lý.';
      notiList.appendChild(empty);
      return;
    }
    state.alerts.forEach(function (alert) {
      var unreadItem = isAlertUnread(alert);
      var missed = alert.status === 'missed';
      var item = document.createElement('div');
      item.className =
        'noti-item' +
        (unreadItem ? ' unread' : '') +
        (missed ? ' missed' : '');

      var top = document.createElement('div');
      top.className = 'noti-item-top';
      var name = document.createElement('span');
      name.className = 'noti-customer';
      name.textContent = alert.customerName || 'Khách hàng';
      var time = document.createElement('span');
      time.className = 'noti-time';
      time.textContent = formatClock(alert.lastMessageAt || alert.receivedAt);
      top.appendChild(name);
      top.appendChild(time);

      var inst = document.createElement('div');
      inst.className = 'noti-instance';
      inst.textContent = alert.instanceName || alert.instanceId;

      var body = document.createElement('div');
      body.className = 'noti-preview';
      body.textContent = alert.preview || '(không có nội dung)';

      var foot = document.createElement('div');
      foot.className = 'noti-foot';
      var deadline = document.createElement('span');
      deadline.className = 'noti-deadline' + (missed ? ' overdue' : '');
      deadline.dataset.deadline = String(alert.deadlineAt || 0);
      deadline.dataset.status = missed ? 'missed' : 'pending';
      deadline.textContent = missed ? 'Quá hạn xử lý' : formatRemaining((alert.deadlineAt || 0) - Date.now());
      foot.appendChild(deadline);

      if (unreadItem) {
        var dot = document.createElement('span');
        dot.className = 'noti-unread-dot';
        dot.title = 'Chưa xem';
        foot.appendChild(dot);
      }

      item.appendChild(top);
      item.appendChild(inst);
      item.appendChild(body);
      item.appendChild(foot);
      item.addEventListener('click', function () {
        markAlertSeen(alert);
        state.notiOpen = false;
        renderAlerts();
        var exists = false;
        for (var i = 0; i < state.instances.length; i++) {
          if (state.instances[i].id === alert.instanceId) {
            exists = true;
            break;
          }
        }
        if (exists) selectInstance(alert.instanceId);
      });
      notiList.appendChild(item);
    });
  }

  function refreshDeadlines() {
    var nodes = notiList.querySelectorAll('.noti-deadline');
    for (var i = 0; i < nodes.length; i++) {
      var node = nodes[i];
      if (node.dataset.status === 'missed') continue;
      var deadline = Number(node.dataset.deadline);
      if (!deadline) continue;
      node.textContent = formatRemaining(deadline - Date.now());
    }
  }

  function showAppScreen() {
    loginScreen.classList.add('hidden');
    appScreen.classList.remove('hidden');
    window.scrollTo(0, 0);
  }

  function updateUserHeader() {
    if (!state.user) return;
    userDisplay.textContent = state.user.displayName || state.user.username;
    userUsername.textContent = '@' + state.user.username;
  }

  function selectedInstance() {
    if (!state.selectedId) return null;
    for (var i = 0; i < state.instances.length; i++) {
      if (state.instances[i].id === state.selectedId) return state.instances[i];
    }
    return null;
  }

  function selectedRunning() {
    var inst = selectedInstance();
    return Boolean(inst && inst.running);
  }

  function setNotice(message, ok) {
    viewerNotice.textContent = message || '';
    viewerNotice.classList.toggle('ok', Boolean(ok && message));
  }

  function sendWs(payload) {
    var ws = state.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    try {
      ws.send(JSON.stringify(payload));
      return true;
    } catch (err) {
      return false;
    }
  }

  function sendInput(payload) {
    if (!state.viewReady || !state.selectedId || !selectedRunning()) return;
    payload.type = 'input';
    sendWs(payload);
  }

  function sendText(text) {
    if (!text) return;
    sendInput({ kind: 'text', text: text });
  }

  function sendKey(vk) {
    sendInput({ kind: 'key', action: 'down', vk: vk });
    sendInput({ kind: 'key', action: 'up', vk: vk });
  }

  function clearFrame() {
    var previous = state.frameUrl;
    state.frameUrl = null;
    if (previous) {
      try {
        URL.revokeObjectURL(previous);
      } catch (err) {
        // Ignore.
      }
    }
    screenImage.onload = null;
    screenImage.onerror = null;
    screenImage.removeAttribute('src');
    screenImage.classList.add('hidden');
    state.imgLoaded = false;
    stagePlaceholder.classList.remove('hidden');
    stagePlaceholderText.textContent = 'Đang kết nối luồng hình ảnh...';
    updateHint();
  }

  function updateHint() {
    var show = Boolean(state.selectedId && selectedRunning() && state.imgLoaded);
    stageHint.classList.toggle('hidden', !show);
    stageHint.classList.toggle('focused', Boolean(state.focused));
    focusButton.textContent = state.focused ? 'Đang bật bàn phím' : 'Bật bàn phím';
  }

  function updateViewerForSelection() {
    var inst = selectedInstance();
    if (!inst) {
      viewerPanel.classList.add('hidden');
      emptyState.classList.remove('hidden');
      return;
    }
    emptyState.classList.add('hidden');
    viewerPanel.classList.remove('hidden');

    viewerName.textContent = inst.name;
    viewerDot.classList.toggle('running', inst.running);
    viewerStatus.textContent = inst.running ? 'Đang chạy' : 'Đã dừng';
    viewerStatus.classList.toggle('running', inst.running);

    if (inst.running) {
      stageStopped.classList.add('hidden');
      if (!state.imgLoaded) {
        stagePlaceholder.classList.remove('hidden');
        stagePlaceholderText.textContent = state.viewReady
          ? 'Đang chờ hình ảnh Zalo PC...'
          : 'Đang kết nối luồng hình ảnh...';
      }
      focusButton.disabled = !state.viewReady;
    } else {
      stageStopped.classList.remove('hidden');
      stagePlaceholder.classList.add('hidden');
      focusButton.disabled = true;
      if (document.activeElement === keyboardCapture) keyboardCapture.blur();
    }
    updateHint();
  }

  function renderInstanceList() {
    instanceCount.textContent = String(state.instances.length);
    instanceList.textContent = '';
    if (!state.instances.length) {
      var empty = document.createElement('div');
      empty.className = 'instance-empty';
      empty.textContent =
        'Chưa được phân công Zalo PC nào. Vui lòng liên hệ quản trị viên để được gán Zalo PC.';
      instanceList.appendChild(empty);
      return;
    }
    state.instances.forEach(function (inst) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'instance-item' + (inst.id === state.selectedId ? ' active' : '');
      btn.dataset.id = inst.id;
      btn.title = inst.name;

      var dot = document.createElement('span');
      dot.className = 'dot' + (inst.running ? ' running' : '');

      var meta = document.createElement('span');
      meta.className = 'instance-meta';
      var name = document.createElement('span');
      name.className = 'instance-name';
      name.textContent = inst.name;
      var stateText = document.createElement('span');
      stateText.className = 'instance-state';
      stateText.textContent = inst.running ? 'Đang chạy' : 'Đã dừng';
      meta.appendChild(name);
      meta.appendChild(stateText);

      btn.appendChild(dot);
      btn.appendChild(meta);
      if (inst.running) {
        var badge = document.createElement('span');
        badge.className = 'instance-badge';
        badge.textContent = 'Xem được';
        btn.appendChild(badge);
      }
      btn.addEventListener('click', function () {
        selectInstance(inst.id);
      });
      instanceList.appendChild(btn);
    });
  }

  function requestView() {
    if (!state.selectedId || !state.wsOpen) return;
    state.viewReady = false;
    clearFrame();
    updateViewerForSelection();
    sendWs({ type: 'view', instanceId: state.selectedId });
  }

  function selectInstance(id) {
    if (!state.selectedId && state.instances.length === 0) return;
    var exists = false;
    for (var i = 0; i < state.instances.length; i++) {
      if (state.instances[i].id === id) {
        exists = true;
        break;
      }
    }
    if (!exists) return;
    if (state.selectedId === id) {
      if (selectedRunning()) focusKeyboard();
      return;
    }
    state.selectedId = id;
    state.focused = false;
    state.pressedButton = null;
    state.pendingMove = null;
    clearTimeout(state.moveTimer);
    state.moveTimer = null;
    setNotice('');
    renderInstanceList();
    updateViewerForSelection();
    requestView();
  }

  function clearSelection(sendToServer) {
    if (state.selectedId && sendToServer !== false) {
      sendWs({ type: 'view', instanceId: null });
    }
    state.selectedId = null;
    state.viewReady = false;
    state.focused = false;
    state.pressedButton = null;
    state.pendingMove = null;
    clearTimeout(state.moveTimer);
    state.moveTimer = null;
    if (document.activeElement === keyboardCapture) keyboardCapture.blur();
    clearFrame();
    stageStopped.classList.add('hidden');
    setNotice('');
    viewerPanel.classList.add('hidden');
    emptyState.classList.remove('hidden');
    renderInstanceList();
  }

  function focusKeyboard() {
    if (!state.selectedId || !selectedRunning()) return;
    try {
      keyboardCapture.focus({ preventScroll: true });
    } catch (err) {
      keyboardCapture.focus();
    }
  }

  // ------------------------------------------------------------- WebSocket

  function connectSocket() {
    if (!state.user || state.sessionInvalid) return;
    if (state.ws && (state.ws.readyState === WebSocket.OPEN || state.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }
    clearTimeout(state.reconnectTimer);
    state.reconnectTimer = null;
    setConnStatus('connecting');

    var protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    var ws;
    try {
      ws = new WebSocket(protocol + '//' + window.location.host + '/ws');
    } catch (err) {
      setConnStatus('offline');
      scheduleReconnect();
      return;
    }
    ws.binaryType = 'arraybuffer';
    state.ws = ws;

    ws.onopen = function () {
      if (state.ws !== ws) return;
      state.wsOpen = true;
      state.reconnectAttempts = 0;
      setConnStatus('online');
      if (state.pingTimer) clearInterval(state.pingTimer);
      state.pingTimer = setInterval(function () {
        if (state.ws === ws && ws.readyState === WebSocket.OPEN) {
          sendWs({ type: 'ping' });
        }
      }, 20000);
    };

    ws.onmessage = function (event) {
      if (state.ws !== ws) return;
      if (typeof event.data !== 'string') {
        handleFrame(event.data);
        return;
      }
      var msg;
      try {
        msg = JSON.parse(event.data);
      } catch (err) {
        return;
      }
      handleWsMessage(msg);
    };

    ws.onclose = function (event) {
      if (state.ws !== ws) return;
      state.ws = null;
      state.wsOpen = false;
      state.viewReady = false;
      if (state.pingTimer) {
        clearInterval(state.pingTimer);
        state.pingTimer = null;
      }
      if (state.sessionInvalid || state.loggingOut || !state.user) return;
      if (event.code === 4001) {
        handleSessionInvalid('Phiên đăng nhập đã kết thúc. Vui lòng đăng nhập lại.');
        return;
      }
      setConnStatus('offline');
      scheduleReconnect();
    };

    ws.onerror = function () {
      // The close handler manages reconnection.
    };
  }

  function scheduleReconnect() {
    if (!state.user || state.sessionInvalid || state.loggingOut) return;
    clearTimeout(state.reconnectTimer);
    state.reconnectAttempts += 1;
    var delay = Math.min(4000, 900 + state.reconnectAttempts * 500);
    state.reconnectTimer = setTimeout(function () {
      state.reconnectTimer = null;
      connectSocket();
    }, delay);
  }

  function handleSessionInvalid(message) {
    state.sessionInvalid = true;
    clearTimeout(state.reconnectTimer);
    state.reconnectTimer = null;
    if (state.pingTimer) {
      clearInterval(state.pingTimer);
      state.pingTimer = null;
    }
    var ws = state.ws;
    state.ws = null;
    state.wsOpen = false;
    if (ws) {
      try {
        ws.close();
      } catch (err) {
        // Ignore.
      }
    }
    state.user = null;
    state.notiOpen = false;
    setAlerts([]);
    setShift(null);
    clearSelection(false);
    showLoginScreen();
    showLoginError(message || 'Phiên đăng nhập không còn hợp lệ.');
  }

  function handleWsMessage(msg) {
    if (!msg || typeof msg !== 'object') return;
    var type = msg.type;
    if (type === 'hello') {
      if (msg.user) {
        state.user = {
          id: msg.user.id,
          username: msg.user.username,
          displayName: msg.user.displayName,
        };
        updateUserHeader();
      }
      if (msg.shift !== undefined) setShift(msg.shift);
      if (Array.isArray(msg.alerts)) setAlerts(msg.alerts);
      state.instances = Array.isArray(msg.instances) ? msg.instances : [];
      renderInstanceList();
      reconcileSelection();
      if (state.selectedId) {
        requestView();
      }
      return;
    }
    if (type === 'instances') {
      var previousRunning = selectedRunning();
      state.instances = Array.isArray(msg.instances) ? msg.instances : [];
      if (Array.isArray(msg.alerts)) setAlerts(msg.alerts);
      renderInstanceList();
      reconcileSelection();
      var currentRunning = selectedRunning();
      if (state.selectedId && currentRunning && !previousRunning) {
        requestView();
      } else if (state.selectedId && currentRunning) {
        updateViewerForSelection();
      }
      return;
    }
    if (type === 'view-ack') {
      if (msg.ok && msg.instanceId === state.selectedId) {
        state.viewReady = true;
        setNotice('');
        updateViewerForSelection();
      }
      return;
    }
    if (type === 'view-error') {
      if (state.selectedId) {
        state.viewReady = false;
        clearFrame();
        setNotice(msg.message || 'Không thể xem Zalo PC này.', true);
        updateViewerForSelection();
      }
      return;
    }
    if (type === 'view-ended') {
      var message = msg.message || 'Bạn không còn được phân công Zalo PC này.';
      clearSelection(false);
      showToast(message);
      return;
    }
    if (type === 'new-message') {
      var alert = msg.alert;
      if (!alert || !alert.id) return;
      mergeAlert(alert);
      playChime();
      var preview = alert.preview ? ': ' + alert.preview : '';
      showToast(
        'Tin nhắn mới từ ' + (alert.customerName || 'khách hàng') + ' (' + (alert.instanceName || 'Zalo PC') + ')' + preview,
      );
      return;
    }
    if (type === 'alert-update') {
      var updated = msg.alert;
      if (!updated || !updated.id) return;
      var wasMissed = false;
      for (var i = 0; i < state.alerts.length; i++) {
        if (state.alerts[i].id === updated.id && state.alerts[i].status === 'missed') wasMissed = true;
      }
      mergeAlert(updated);
      if (!wasMissed && updated.status === 'missed') {
        showToast(
          'Tin nhắn của ' + (updated.customerName || 'khách hàng') + ' (' + (updated.instanceName || 'Zalo PC') + ') quá hạn chưa xử lý!',
        );
      }
      return;
    }
    if (type === 'alert-resolved') {
      if (msg.id) removeAlert(msg.id);
      return;
    }
    if (type === 'session-invalid') {
      handleSessionInvalid(msg.message);
    }
  }

  function reconcileSelection() {
    if (!state.selectedId) return;
    var inst = selectedInstance();
    if (!inst) {
      clearSelection(false);
      showToast('Zalo PC này đã bị xóa hoặc không còn được phân công cho bạn.');
      return;
    }
    updateViewerForSelection();
  }

  function handleFrame(arrayBuffer) {
    if (!state.selectedId || !state.viewReady || !selectedRunning()) return;
    if (!(arrayBuffer instanceof ArrayBuffer) || arrayBuffer.byteLength === 0) return;

    var url;
    try {
      url = URL.createObjectURL(new Blob([arrayBuffer], { type: 'image/jpeg' }));
    } catch (err) {
      return;
    }
    var previous = state.frameUrl;
    state.frameUrl = url;

    screenImage.onload = function () {
      if (state.frameUrl !== url) {
        try {
          URL.revokeObjectURL(url);
        } catch (err) {
          // Ignore.
        }
        return;
      }
      if (previous) {
        try {
          URL.revokeObjectURL(previous);
        } catch (err) {
          // Ignore.
        }
      }
      state.imgLoaded = true;
      screenImage.classList.remove('hidden');
      stagePlaceholder.classList.add('hidden');
      updateHint();
    };
    screenImage.onerror = function () {
      if (state.frameUrl === url) {
        state.frameUrl = null;
        try {
          URL.revokeObjectURL(url);
        } catch (err) {
          // Ignore.
        }
      }
    };
    screenImage.src = url;
  }

  // ------------------------------------------------------------- pointer input

  function imagePointFromEvent(event) {
    if (!state.imgLoaded) return null;
    var rect = screenImage.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    var x = (event.clientX - rect.left) / rect.width;
    var y = (event.clientY - rect.top) / rect.height;
    if (x < 0 || x > 1 || y < 0 || y > 1) return null;
    return { x: x, y: y };
  }

  function browserButtonToHelper(button) {
    if (button === 0) return 0;
    if (button === 2) return 1;
    if (button === 1) return 2;
    return -1;
  }

  function flushMove() {
    state.moveTimer = null;
    if (!state.pendingMove) return;
    var point = state.pendingMove;
    state.pendingMove = null;
    sendInput({ kind: 'mouse', action: 'move', x: point.x, y: point.y });
  }

  function queueMove(point) {
    state.pendingMove = point;
    if (state.moveTimer) return;
    state.moveTimer = setTimeout(flushMove, 35);
  }

  stage.addEventListener('pointerdown', function (event) {
    if (!state.viewReady || !selectedRunning() || !state.imgLoaded) {
      focusKeyboard();
      return;
    }
    var point = imagePointFromEvent(event);
    if (!point) {
      focusKeyboard();
      return;
    }
    var helperButton = browserButtonToHelper(event.button);
    if (helperButton < 0) return;
    event.preventDefault();
    focusKeyboard();
    state.pressedButton = helperButton;
    state.pressedPointerId = event.pointerId;
    try {
      stage.setPointerCapture(event.pointerId);
    } catch (err) {
      // Pointer capture is best-effort.
    }
    sendInput({ kind: 'mouse', action: 'move', x: point.x, y: point.y });
    sendInput({ kind: 'mouse', action: 'down', button: helperButton, x: point.x, y: point.y });
    stage.classList.add('controlling');
  });

  stage.addEventListener('pointermove', function (event) {
    if (!state.viewReady || !selectedRunning() || !state.imgLoaded) return;
    var point = imagePointFromEvent(event);
    if (!point) return;
    queueMove(point);
  });

  function finishPointer(event) {
    if (state.pressedButton === null) return;
    var button = state.pressedButton;
    var pointerId = state.pressedPointerId;
    state.pressedButton = null;
    state.pressedPointerId = null;
    stage.classList.remove('controlling');
    var point = imagePointFromEvent(event);
    if (!point && event) {
      var rect = screenImage.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        var x = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
        var y = Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height));
        point = { x: x, y: y };
      }
    }
    if (!point) return;
    sendInput({ kind: 'mouse', action: 'up', button: button, x: point.x, y: point.y });
    if (pointerId !== null && pointerId !== undefined) {
      try {
        stage.releasePointerCapture(pointerId);
      } catch (err) {
        // Ignore.
      }
    }
  }

  stage.addEventListener('pointerup', finishPointer);
  stage.addEventListener('pointercancel', finishPointer);
  stage.addEventListener('lostpointercapture', function (event) {
    if (state.pressedButton !== null) finishPointer(event);
  });

  stage.addEventListener('pointerleave', function () {
    if (state.pendingMove) flushMove();
  });

  stage.addEventListener(
    'wheel',
    function (event) {
      if (!state.viewReady || !selectedRunning() || !state.imgLoaded) return;
      var point = imagePointFromEvent(event);
      if (!point) return;
      event.preventDefault();
      if (event.deltaY === 0) return;
      var delta = event.deltaY > 0 ? -120 : 120;
      sendInput({ kind: 'wheel', delta: delta, x: point.x, y: point.y });
    },
    { passive: false },
  );

  stage.addEventListener('contextmenu', function (event) {
    event.preventDefault();
  });

  focusButton.addEventListener('mousedown', function (event) {
    event.preventDefault();
  });
  focusButton.addEventListener('click', function () {
    focusKeyboard();
  });

  // ------------------------------------------------------------- keyboard input

  keyboardCapture.addEventListener('focus', function () {
    state.focused = true;
    updateHint();
  });

  keyboardCapture.addEventListener('blur', function () {
    state.focused = false;
    updateHint();
  });

  keyboardCapture.addEventListener('compositionstart', function () {
    state.composing = true;
  });

  function flushTypedText() {
    var text = keyboardCapture.value;
    if (text) {
      keyboardCapture.value = '';
      sendText(text);
    }
  }

  keyboardCapture.addEventListener('compositionend', function () {
    state.composing = false;
    flushTypedText();
  });

  keyboardCapture.addEventListener('input', function () {
    if (!state.composing) flushTypedText();
  });

  keyboardCapture.addEventListener('paste', function (event) {
    var text = '';
    try {
      text = (event.clipboardData || window.clipboardData).getData('text') || '';
    } catch (err) {
      text = '';
    }
    event.preventDefault();
    if (text) sendText(text);
  });

  keyboardCapture.addEventListener('keyup', function (event) {
    if (state.composing || event.isComposing) return;
    var vk = KEY_SPECIAL[event.key];
    if (vk && !event.ctrlKey && !event.metaKey && !event.altKey) {
      sendInput({ kind: 'key', action: 'up', vk: vk });
    }
  });

  keyboardCapture.addEventListener('keydown', function (event) {
    if (state.composing || event.isComposing) return;
    if (!state.viewReady || !selectedRunning()) return;
    if (event.ctrlKey || event.metaKey) {
      // Let the hidden textarea handle paste/copy/cut; paste is caught above.
      return;
    }
    if (event.altKey) return;
    var vk = KEY_SPECIAL[event.key];
    if (vk) {
      event.preventDefault();
      event.stopPropagation();
      sendInput({ kind: 'key', action: 'down', vk: vk });
    }
  });

  // ------------------------------------------------------------- auth & app flow

  function apiJson(path, options) {
    var opts = options || {};
    opts.credentials = 'same-origin';
    opts.headers = Object.assign({ 'Content-Type': 'application/json' }, opts.headers || {});
    return fetch(path, opts).then(function (res) {
      return res
        .json()
        .catch(function () {
          return {};
        })
        .then(function (data) {
          return { ok: res.ok, status: res.status, data: data };
        });
    });
  }

  function enterApp(user, instances, shift, alerts) {
    state.user = user;
    state.sessionInvalid = false;
    state.loggingOut = false;
    state.instances = Array.isArray(instances) ? instances : [];
    loadSeen();
    updateUserHeader();
    setShift(shift || null);
    setAlerts(alerts || []);
    setConnStatus('connecting');
    showAppScreen();
    clearSelection(false);
    renderInstanceList();
    connectSocket();
  }

  loginForm.addEventListener('submit', function (event) {
    event.preventDefault();
    var username = loginUsername.value.trim();
    var password = loginPassword.value;
    if (!username || !password) {
      showLoginError('Vui lòng nhập đầy đủ tên đăng nhập và mật khẩu.');
      return;
    }
    showLoginError('');
    showLoginInfo('');
    ensureAudio();
    loginSubmit.disabled = true;
    loginSubmit.textContent = 'Đang đăng nhập...';
    apiJson('/api/login', {
      method: 'POST',
      body: JSON.stringify({ username: username, password: password }),
    })
      .then(function (result) {
        if (!result.ok) {
          showLoginError((result.data && result.data.error) || 'Đăng nhập thất bại.');
          return;
        }
        loginPassword.value = '';
        var shift = result.data.shift || null;
        enterApp(result.data.user, result.data.instances, shift, result.data.alerts);
        if (shift && typeof shift.checkInAt === 'number') {
          showToast('Đã vào ca lúc ' + formatClock(shift.checkInAt));
        }
      })
      .catch(function () {
        showLoginError('Không kết nối được tới máy chủ portal. Vui lòng thử lại.');
      })
      .finally(function () {
        loginSubmit.disabled = false;
        loginSubmit.textContent = 'Đăng nhập';
      });
  });

  logoutButton.addEventListener('click', function () {
    state.loggingOut = true;
    clearTimeout(state.reconnectTimer);
    state.reconnectTimer = null;
    if (state.pingTimer) {
      clearInterval(state.pingTimer);
      state.pingTimer = null;
    }
    var ws = state.ws;
    state.ws = null;
    state.wsOpen = false;
    if (ws) {
      try {
        ws.close();
      } catch (err) {
        // Ignore.
      }
    }
    var logoutRequest = fetch('/api/logout', { method: 'POST', credentials: 'same-origin' })
      .then(function (res) {
        return res.json().catch(function () {
          return {};
        });
      })
      .catch(function () {
        // Ignore network errors; local session is cleared anyway.
        return {};
      });
    state.user = null;
    state.sessionInvalid = false;
    state.notiOpen = false;
    setAlerts([]);
    setShift(null);
    clearSelection(false);
    state.instances = [];
    showLoginScreen();
    logoutRequest.then(function (data) {
      // Only show the check-out notice if the user is still on the login screen.
      if (!state.user && data && typeof data.checkOutAt === 'number') {
        showLoginInfo('Đã ghi giờ ra ca lúc ' + formatClock(data.checkOutAt) + ' (' + formatDateTime(data.checkOutAt) + ').');
      }
    });
    state.loggingOut = false;
  });

  notiButton.addEventListener('click', function (event) {
    event.stopPropagation();
    state.notiOpen = !state.notiOpen;
    renderAlerts();
  });

  notiPanel.addEventListener('click', function (event) {
    event.stopPropagation();
  });

  notiReadAll.addEventListener('click', function () {
    markAllSeen();
  });

  document.addEventListener('click', function () {
    if (!state.notiOpen) return;
    state.notiOpen = false;
    renderAlerts();
  });

  window.setInterval(function () {
    if (state.notiOpen) refreshDeadlines();
  }, 1000);

  function bootstrap() {
    apiJson('/api/session', { method: 'GET', headers: {} })
      .then(function (result) {
        if (result.ok && result.data && result.data.user) {
          enterApp(
            result.data.user,
            result.data.instances,
            result.data.shift,
            result.data.alerts,
          );
        } else {
          showLoginScreen();
        }
      })
      .catch(function () {
        showLoginScreen();
        showLoginError('Không kết nối được tới máy chủ portal.');
      });
  }

  window.addEventListener('online', function () {
    if (state.user && !state.ws && !state.sessionInvalid) connectSocket();
  });

  window.addEventListener('beforeunload', function () {
    if (state.frameUrl) {
      try {
        URL.revokeObjectURL(state.frameUrl);
      } catch (err) {
        // Ignore.
      }
    }
  });

  bootstrap();
})();
