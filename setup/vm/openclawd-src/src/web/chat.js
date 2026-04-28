/**
 * OpenClawd Chat Client — Multi-Room
 * One Brain, Multiple Rooms: all rooms share persistent memory via the same backend.
 */

const STORAGE_KEY = 'openclawd_rooms';
const OLD_STORAGE_KEY = 'openclawd_chat_session';

// ─── State ──────────────────────────────────────────────────
let state = {
  activeRoomId: null,
  rooms: [],
};
let isStreaming = false;
let selectedImage = null;
let currentModel = null;
let openContextMenu = null; // tracks which room's context menu is open

// ─── DOM Elements ───────────────────────────────────────────
const elements = {};

// ─── Init ───────────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', () => {
  cacheElements();
  loadState();
  setupEventListeners();
  renderSidebar();
  switchToRoom(state.activeRoomId);
  checkConnection();
});

function cacheElements() {
  elements.sidebar = document.getElementById('sidebar');
  elements.sidebarToggle = document.getElementById('sidebar-toggle');
  elements.sidebarOverlay = document.getElementById('sidebar-overlay');
  elements.roomsList = document.getElementById('rooms-list');
  elements.newRoomBtn = document.getElementById('new-room-btn');
  elements.roomTitle = document.getElementById('room-title');
  elements.deleteRoomBtn = document.getElementById('delete-room-btn');
  elements.messagesContainer = document.getElementById('messages-container');
  elements.chatForm = document.getElementById('chat-form');
  elements.messageInput = document.getElementById('message-input');
  elements.sendBtn = document.getElementById('send-btn');
  elements.imageInput = document.getElementById('image-input');
  elements.imagePreviewContainer = document.getElementById('image-preview-container');
  elements.previewImg = document.getElementById('preview-img');
  elements.removeImage = document.getElementById('remove-image');
  elements.connectionStatus = document.getElementById('connection-status');
  elements.sessionInfo = document.getElementById('session-info');
  elements.modelInfo = document.getElementById('model-info');
  elements.sidebarModelInfo = document.getElementById('sidebar-model-info');
  elements.sidebarStatusDot = document.getElementById('sidebar-status-dot');
  // Rename modal
  elements.renameModal = document.getElementById('rename-modal');
  elements.renameInput = document.getElementById('rename-input');
  elements.renameCancel = document.getElementById('rename-cancel');
  elements.renameConfirm = document.getElementById('rename-confirm');
}

// ─── State Management ───────────────────────────────────────
function loadState() {
  // Try loading multi-room state
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved) {
      const parsed = JSON.parse(saved);
      state.activeRoomId = parsed.activeRoomId;
      state.rooms = parsed.rooms || [];
    }
  } catch (e) {
    console.error('Failed to load rooms state:', e);
  }

  // Migrate old single-session format
  if (state.rooms.length === 0) {
    try {
      const oldSession = localStorage.getItem(OLD_STORAGE_KEY);
      if (oldSession) {
        const old = JSON.parse(oldSession);
        const migratedRoom = {
          id: old.id || generateId(),
          name: 'Previous Chat',
          createdAt: old.updatedAt || Date.now(),
          updatedAt: old.updatedAt || Date.now(),
          messages: old.messages || [],
        };
        state.rooms.push(migratedRoom);
        state.activeRoomId = migratedRoom.id;
        localStorage.removeItem(OLD_STORAGE_KEY);
        saveState();
      }
    } catch (e) {
      console.error('Failed to migrate old session:', e);
    }
  }

  // Ensure at least one room exists
  if (state.rooms.length === 0) {
    const defaultRoom = createRoomObject('General');
    state.rooms.push(defaultRoom);
    state.activeRoomId = defaultRoom.id;
    saveState();
  }

  // Ensure activeRoomId is valid
  if (!state.rooms.find(r => r.id === state.activeRoomId)) {
    state.activeRoomId = state.rooms[0].id;
  }
}

function saveState() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      activeRoomId: state.activeRoomId,
      rooms: state.rooms,
    }));
  } catch (e) {
    console.error('Failed to save rooms state:', e);
  }
}

function getActiveRoom() {
  return state.rooms.find(r => r.id === state.activeRoomId);
}

// ─── Room CRUD ──────────────────────────────────────────────
function createRoomObject(name) {
  return {
    id: 'room_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8),
    name: name || 'New Room',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    messages: [],
  };
}

function createRoom() {
  const room = createRoomObject('New Room');
  state.rooms.unshift(room);
  state.activeRoomId = room.id;
  saveState();
  renderSidebar();
  switchToRoom(room.id);
  elements.messageInput.focus();
}

function switchToRoom(roomId) {
  if (!roomId) return;
  state.activeRoomId = roomId;
  saveState();

  const room = getActiveRoom();
  if (!room) return;

  // Update header
  elements.roomTitle.textContent = room.name;

  // Update sidebar active state
  document.querySelectorAll('.room-item').forEach(el => {
    el.classList.toggle('active', el.dataset.roomId === roomId);
  });

  // Render messages
  renderMessages(room);

  // Update session info
  elements.sessionInfo.textContent = `Room: ${room.name}`;

  // Close mobile sidebar
  closeSidebar();
}

function renameRoom(roomId, newName) {
  const room = state.rooms.find(r => r.id === roomId);
  if (!room || !newName.trim()) return;
  room.name = newName.trim().slice(0, 60);
  room.updatedAt = Date.now();
  saveState();
  renderSidebar();
  if (roomId === state.activeRoomId) {
    elements.roomTitle.textContent = room.name;
    elements.sessionInfo.textContent = `Room: ${room.name}`;
  }
}

function deleteRoom(roomId) {
  if (state.rooms.length <= 1) {
    // Don't delete the last room — reset it instead
    const room = state.rooms[0];
    room.messages = [];
    room.name = 'General';
    room.updatedAt = Date.now();
    saveState();
    renderSidebar();
    switchToRoom(room.id);
    return;
  }

  const idx = state.rooms.findIndex(r => r.id === roomId);
  if (idx === -1) return;

  state.rooms.splice(idx, 1);

  if (state.activeRoomId === roomId) {
    state.activeRoomId = state.rooms[0].id;
  }

  saveState();
  renderSidebar();
  switchToRoom(state.activeRoomId);
}

function autoNameRoom(room) {
  if (room.name !== 'New Room' && room.name !== 'General') return;
  const firstUserMsg = room.messages.find(m => m.role === 'user');
  if (!firstUserMsg) return;
  const text = firstUserMsg.content.trim();
  room.name = text.length > 35 ? text.slice(0, 32) + '...' : text;
  room.updatedAt = Date.now();
  saveState();
  renderSidebar();
  elements.roomTitle.textContent = room.name;
  elements.sessionInfo.textContent = `Room: ${room.name}`;
}

// ─── Sidebar Rendering ─────────────────────────────────────
function renderSidebar() {
  const sorted = [...state.rooms].sort((a, b) => b.updatedAt - a.updatedAt);

  elements.roomsList.innerHTML = sorted.map(room => {
    const isActive = room.id === state.activeRoomId;
    const lastMsg = room.messages[room.messages.length - 1];
    const preview = lastMsg
      ? (lastMsg.content || '').slice(0, 40).replace(/\n/g, ' ')
      : 'No messages yet';
    const timeStr = lastMsg ? relativeTime(lastMsg.timestamp) : '';

    return `
      <div class="room-item ${isActive ? 'active' : ''}"
           data-room-id="${room.id}"
           onclick="switchToRoom('${room.id}')">
        <span class="room-icon">💬</span>
        <div class="room-item-info">
          <div class="room-item-name">${escapeHtml(room.name)}</div>
          <div class="room-item-preview">${escapeHtml(preview)}</div>
        </div>
        <span class="room-item-time">${timeStr}</span>
        <button class="room-item-menu"
                onclick="event.stopPropagation(); toggleContextMenu('${room.id}', this)"
                title="Room options">⋯</button>
      </div>
    `;
  }).join('');
}

function toggleContextMenu(roomId, btnEl) {
  // Close existing
  closeContextMenu();

  const menu = document.createElement('div');
  menu.className = 'room-context-menu';
  menu.innerHTML = `
    <button onclick="event.stopPropagation(); closeContextMenu(); showRenameModal('${roomId}')">✏️ Rename</button>
    <button class="danger" onclick="event.stopPropagation(); closeContextMenu(); confirmDeleteRoom('${roomId}')">🗑️ Delete</button>
  `;

  const roomItem = btnEl.closest('.room-item');
  roomItem.appendChild(menu);
  openContextMenu = menu;

  // Close on outside click
  setTimeout(() => {
    document.addEventListener('click', closeContextMenu, { once: true });
  }, 0);
}

function closeContextMenu() {
  if (openContextMenu) {
    openContextMenu.remove();
    openContextMenu = null;
  }
}

function confirmDeleteRoom(roomId) {
  const room = state.rooms.find(r => r.id === roomId);
  if (!room) return;
  if (confirm(`Delete room "${room.name}"? This cannot be undone.`)) {
    deleteRoom(roomId);
  }
}

// ─── Rename Modal ───────────────────────────────────────────
let renameTargetId = null;

function showRenameModal(roomId) {
  renameTargetId = roomId;
  const room = state.rooms.find(r => r.id === roomId);
  if (!room) return;
  elements.renameInput.value = room.name;
  elements.renameModal.style.display = 'flex';
  elements.renameInput.focus();
  elements.renameInput.select();
}

function hideRenameModal() {
  elements.renameModal.style.display = 'none';
  renameTargetId = null;
}

// ─── Messages Rendering ────────────────────────────────────
function renderMessages(room) {
  elements.messagesContainer.innerHTML = '';

  if (room.messages.length === 0) {
    elements.messagesContainer.innerHTML = `
      <div class="welcome-message">
        <div class="welcome-icon">🦉</div>
        <h2>Welcome to OpenClawd Chat</h2>
        <p>Start a conversation with your AI assistant. Create rooms to organize topics.</p>
      </div>
    `;
    return;
  }

  room.messages.forEach(msg => renderMessage(msg));
}

function renderMessage(message, isStreaming = false) {
  // Remove welcome if present
  const welcome = elements.messagesContainer.querySelector('.welcome-message');
  if (welcome) welcome.remove();

  const template = document.getElementById('message-template');
  const clone = template.content.cloneNode(true);
  const messageEl = clone.querySelector('.message');

  messageEl.classList.add(message.role);
  messageEl.dataset.id = message.id;

  if (message.error) messageEl.classList.add('error');

  const avatarEl = messageEl.querySelector('.message-avatar');
  avatarEl.textContent = message.role === 'user' ? '👤' : '🦉';

  const textEl = messageEl.querySelector('.message-text');
  textEl.textContent = message.content || (isStreaming ? '' : '...');

  if (message.images && message.images.length > 0) {
    const imagesEl = messageEl.querySelector('.message-images');
    message.images.forEach(imgData => {
      const img = document.createElement('img');
      img.src = imgData;
      img.alt = 'Uploaded image';
      img.addEventListener('click', () => showImageModal(imgData));
      imagesEl.appendChild(img);
    });
  }

  const timeEl = messageEl.querySelector('.message-time');
  timeEl.textContent = formatTime(message.timestamp);

  elements.messagesContainer.appendChild(messageEl);
  scrollToBottom();

  return messageEl;
}

function showTypingIndicator() {
  const template = document.getElementById('typing-template');
  const clone = template.content.cloneNode(true);
  const typingEl = clone.querySelector('.message');
  elements.messagesContainer.appendChild(typingEl);
  scrollToBottom();
  return typingEl;
}

// ─── Event Listeners ────────────────────────────────────────
function setupEventListeners() {
  elements.chatForm.addEventListener('submit', handleSubmit);
  elements.messageInput.addEventListener('input', handleInput);
  elements.messageInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSubmit(e);
    }
  });
  elements.imageInput.addEventListener('change', handleImageSelect);
  elements.removeImage.addEventListener('click', clearSelectedImage);
  elements.newRoomBtn.addEventListener('click', createRoom);
  elements.deleteRoomBtn.addEventListener('click', () => {
    const room = getActiveRoom();
    if (room) confirmDeleteRoom(room.id);
  });
  elements.roomTitle.addEventListener('click', () => {
    const room = getActiveRoom();
    if (room) showRenameModal(room.id);
  });

  // Rename modal
  elements.renameCancel.addEventListener('click', hideRenameModal);
  elements.renameConfirm.addEventListener('click', () => {
    if (renameTargetId) {
      renameRoom(renameTargetId, elements.renameInput.value);
      hideRenameModal();
    }
  });
  elements.renameInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      if (renameTargetId) {
        renameRoom(renameTargetId, elements.renameInput.value);
        hideRenameModal();
      }
    }
    if (e.key === 'Escape') hideRenameModal();
  });
  elements.renameModal.addEventListener('click', (e) => {
    if (e.target === elements.renameModal) hideRenameModal();
  });

  // Mobile sidebar
  elements.sidebarToggle.addEventListener('click', toggleSidebar);
  elements.sidebarOverlay.addEventListener('click', closeSidebar);

  // Keyboard shortcuts
  document.addEventListener('keydown', (e) => {
    if (e.ctrlKey && e.key === 'n') {
      e.preventDefault();
      createRoom();
    }
  });

  // Paste image
  document.addEventListener('paste', handlePaste);
}

function toggleSidebar() {
  elements.sidebar.classList.toggle('open');
  elements.sidebarOverlay.classList.toggle('open');
}

function closeSidebar() {
  elements.sidebar.classList.remove('open');
  elements.sidebarOverlay.classList.remove('open');
}

function handleInput() {
  elements.messageInput.style.height = 'auto';
  elements.messageInput.style.height = Math.min(elements.messageInput.scrollHeight, 150) + 'px';
  updateSendButton();
}

function updateSendButton() {
  const hasText = elements.messageInput.value.trim().length > 0;
  const hasImage = selectedImage !== null;
  elements.sendBtn.disabled = (!hasText && !hasImage) || isStreaming;
}

// ─── Send Message ───────────────────────────────────────────
function handleSubmit(e) {
  e.preventDefault();
  const text = elements.messageInput.value.trim();
  if ((!text && !selectedImage) || isStreaming) return;

  const room = getActiveRoom();
  if (!room) return;

  const message = {
    id: generateId(),
    role: 'user',
    content: text,
    timestamp: Date.now(),
    images: selectedImage ? [selectedImage] : undefined,
  };

  room.messages.push(message);
  room.updatedAt = Date.now();

  // Auto-name room from first message
  autoNameRoom(room);

  saveState();
  renderMessage(message);

  elements.messageInput.value = '';
  elements.messageInput.style.height = 'auto';
  clearSelectedImage();
  updateSendButton();

  sendMessage(room, message);
}

async function sendMessage(room, userMessage) {
  isStreaming = true;
  updateSendButton();
  setStatus('connecting', 'Thinking...');

  const typingEl = showTypingIndicator();

  try {
    const body = {
      message: userMessage.content,
      sessionId: room.id,
      images: userMessage.images,
    };

    const response = await fetch('/api/chat/stream', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${response.statusText}`);
    }

    typingEl.remove();

    const assistantMessage = {
      id: generateId(),
      role: 'assistant',
      content: '',
      timestamp: Date.now(),
    };

    const messageEl = renderMessage(assistantMessage, true);
    const textEl = messageEl.querySelector('.message-text');

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let streamDone = false;

    while (!streamDone) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });

      // SSE events are separated by double newlines
      const blocks = buffer.split('\n\n');
      buffer = blocks.pop() || ''; // keep incomplete last block

      for (const block of blocks) {
        if (!block.trim()) continue;

        // Extract data line from block (handles named events: event: X\ndata: Y)
        const dataLine = block.split('\n').find(l => l.startsWith('data: '));
        if (!dataLine) continue;

        try {
          const data = JSON.parse(dataLine.slice(6));
          if (data.error) throw new Error(data.error);

          if (data.accumulated) {
            assistantMessage.content = data.accumulated;
            textEl.textContent = assistantMessage.content;
            scrollToBottom();
          }

          if (data.done) {
            streamDone = true;
            break;
          }
        } catch (parseError) {
          console.warn('Failed to parse SSE block:', dataLine, parseError);
        }
      }
    }

    // Save assistant message to room
    room.messages.push(assistantMessage);
    room.updatedAt = Date.now();
    saveState();
    renderSidebar(); // update preview

    setStatus('connected', 'Connected');

  } catch (error) {
    console.error('Send message error:', error);
    typingEl.remove();

    const errorMessage = {
      id: generateId(),
      role: 'assistant',
      content: `Error: ${error.message}`,
      timestamp: Date.now(),
      error: true,
    };
    room.messages.push(errorMessage);
    room.updatedAt = Date.now();
    saveState();
    renderMessage(errorMessage);
    renderSidebar();

    setStatus('disconnected', 'Error');
  } finally {
    isStreaming = false;
    updateSendButton();
  }
}


// ─── Image Handling ─────────────────────────────────────────
function handleImageSelect(e) {
  const file = e.target.files[0];
  if (!file) return;
  if (!file.type.startsWith('image/')) { alert('Please select an image file'); return; }
  const reader = new FileReader();
  reader.onload = () => {
    selectedImage = reader.result;
    elements.previewImg.src = selectedImage;
    elements.imagePreviewContainer.classList.add('visible');
    updateSendButton();
  };
  reader.readAsDataURL(file);
}

function clearSelectedImage() {
  selectedImage = null;
  elements.imageInput.value = '';
  elements.imagePreviewContainer.classList.remove('visible');
  updateSendButton();
}

function handlePaste(e) {
  const items = e.clipboardData?.items;
  if (!items) return;
  for (const item of items) {
    if (item.type.startsWith('image/')) {
      e.preventDefault();
      const file = item.getAsFile();
      if (file) {
        const reader = new FileReader();
        reader.onload = () => {
          selectedImage = reader.result;
          elements.previewImg.src = selectedImage;
          elements.imagePreviewContainer.classList.add('visible');
          updateSendButton();
        };
        reader.readAsDataURL(file);
      }
      break;
    }
  }
}

function showImageModal(src) {
  const modal = document.createElement('div');
  modal.className = 'image-modal';
  modal.innerHTML = `<img src="${src}" alt="Full size image">`;
  modal.addEventListener('click', () => modal.remove());
  document.body.appendChild(modal);
}

// ─── Connection ─────────────────────────────────────────────
async function checkConnection() {
  try {
    const response = await fetch('/api/status');
    if (response.ok) {
      const status = await response.json();
      setStatus('connected', 'Connected');
      currentModel = status.model;
      elements.modelInfo.textContent = `Model: ${currentModel || '-'}`;
      elements.sidebarModelInfo.textContent = currentModel || '-';
      elements.sidebarStatusDot.parentElement.classList.add('connected');
    } else {
      setStatus('disconnected', 'Disconnected');
    }
  } catch (error) {
    setStatus('disconnected', 'Offline');
  }
}

function setStatus(statusState, text) {
  elements.connectionStatus.className = 'status-badge ' + statusState;
  elements.connectionStatus.querySelector('.status-text').textContent = text;
}

// ─── Utilities ──────────────────────────────────────────────
function scrollToBottom() {
  elements.messagesContainer.scrollTop = elements.messagesContainer.scrollHeight;
}

function formatTime(timestamp) {
  const date = new Date(timestamp);
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function relativeTime(timestamp) {
  if (!timestamp) return '';
  const now = Date.now();
  const diff = now - timestamp;
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'now';
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d`;
  return new Date(timestamp).toLocaleDateString([], { month: 'short', day: 'numeric' });
}

function generateId() {
  return 'msg_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);
}

function escapeHtml(text) {
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}

// ─── Overseer Notification Poller ───────────────────────────
// Polls /api/chat/notifications every 10 seconds and renders
// overseer messages as system banners in the chat panel.
let overseerLastId = 0;

const LEVEL_STYLES = {
  info:    { bg: 'rgba(59,130,246,0.12)', border: '#3b82f6', icon: '👁️' },
  warn:    { bg: 'rgba(245,158,11,0.12)', border: '#f59e0b', icon: '⚠️' },
  error:   { bg: 'rgba(239,68,68,0.12)',  border: '#ef4444', icon: '❌' },
  success: { bg: 'rgba(34,197,94,0.12)',  border: '#22c55e', icon: '✅' },
};

function renderOverseerNotification(notif) {
  const style = LEVEL_STYLES[notif.level] || LEVEL_STYLES.info;
  const container = elements.messagesContainer;
  if (!container) return;

  // Remove welcome screen if present
  const welcome = container.querySelector('.welcome-message');
  if (welcome) welcome.remove();

  const el = document.createElement('div');
  el.className = 'overseer-notification';
  el.style.cssText = `
    display:flex; align-items:flex-start; gap:10px;
    padding:10px 14px; margin:6px 0;
    background:${style.bg}; border-left:3px solid ${style.border};
    border-radius:6px; font-size:0.82rem; color:var(--text-secondary, #94a3b8);
    animation: fadeIn 0.3s ease;
  `;
  const time = new Date(notif.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  el.innerHTML = `
    <span style="font-size:1rem;flex-shrink:0">${style.icon}</span>
    <div style="flex:1;min-width:0">
      <span style="font-weight:600;color:${style.border}">[${notif.source}]</span>
      <span style="margin-left:6px">${escapeHtml(notif.message)}</span>
    </div>
    <span style="flex-shrink:0;font-size:0.75rem;opacity:0.6">${time}</span>
  `;
  container.appendChild(el);
  scrollToBottom();
}

async function pollOverseerNotifications() {
  try {
    const res = await fetch(`/api/chat/notifications?sinceId=${overseerLastId}`);
    if (!res.ok) return;
    const data = await res.json();
    if (data.notifications && data.notifications.length > 0) {
      data.notifications.forEach(n => renderOverseerNotification(n));
      overseerLastId = data.latestId;
    }
  } catch {
    // silently ignore — OpenClawd may be restarting
  }
}

// Start polling after a short delay (let the page settle first)
setTimeout(() => {
  pollOverseerNotifications(); // immediate first check
  setInterval(pollOverseerNotifications, 10_000); // then every 10s
}, 2000);
