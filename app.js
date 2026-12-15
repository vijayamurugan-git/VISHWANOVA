const $ = (id) => document.getElementById(id);

const input = $("messageInput");
const sendButton = $("sendButton");
const messages = $("messages");

const STORAGE_CHATS = "nucleus_conversations_v1";
const STORAGE_INSIGHTS = "nucleus_saved_insights_v1";

let history = [];
let currentChatId = null;
let busy = false;
let listening = false;
let recognition = null;
let currentMode = "chat";

// Show notification
function toast(message) {
  const el = $("toast");
  el.textContent = message;
  el.classList.add("show");
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => {
    el.classList.remove("show");
  }, 2600);
}

// Protect displayed text from HTML injection
function escapeHTML(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  }[c]));
}

function formatInline(text, sources = []) {
  let out = escapeHTML(text);
  // Inline code
  out = out.replace(/`([^`\n]+)`/g, "<code>$1</code>");
  // Bold & italic
  out = out.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
  out = out.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, "$1<em>$2</em>");
  // Inline citations like [1], [2]
  out = out.replace(/\[(\d+)\]/g, (match, num) => {
    const idx = parseInt(num, 10) - 1;
    const src = sources && sources[idx];
    if (src && src.url) {
      return `<a class="inline-cite" href="${escapeHTML(src.url)}" target="_blank" rel="noopener noreferrer" title="${escapeHTML(src.title || "Source")}">[${num}]</a>`;
    }
    return match;
  });
  return out;
}

// Safe Markdown + citation formatter
function safeTextToHTML(text, sources = []) {
  if (!text) return "";
  const codeBlocks = [];
  const withPlaceholders = String(text).replace(/```([a-zA-Z0-9_-]*)\n?([\s\S]*?)```/g, (_, lang, code) => {
    const token = `@@CODEBLOCK_${codeBlocks.length}@@`;
    codeBlocks.push(`<pre><code>${escapeHTML(code.replace(/\n$/, ""))}</code></pre>`);
    return token;
  });

  const lines = withPlaceholders.split(/\r?\n/);
  const htmlParts = [];
  let listType = null;

  const closeList = () => {
    if (listType) {
      htmlParts.push(listType === "ul" ? "</ul>" : "</ol>");
      listType = null;
    }
  };

  for (const rawLine of lines) {
    const line = rawLine.trimEnd();
    const trimmed = line.trim();

    if (/^@@CODEBLOCK_\d+@@$/.test(trimmed)) {
      closeList();
      htmlParts.push(trimmed);
      continue;
    }

    const headingMatch = trimmed.match(/^(#{1,3})\s+(.+)$/);
    if (headingMatch) {
      closeList();
      const level = headingMatch[1].length;
      htmlParts.push(`<h${level}>${formatInline(headingMatch[2], sources)}</h${level}>`);
      continue;
    }

    const ulMatch = trimmed.match(/^[-*•]\s+(.+)$/);
    if (ulMatch) {
      if (listType !== "ul") {
        closeList();
        listType = "ul";
        htmlParts.push("<ul>");
      }
      htmlParts.push(`<li>${formatInline(ulMatch[1], sources)}</li>`);
      continue;
    }

    const olMatch = trimmed.match(/^\d+\.\s+(.+)$/);
    if (olMatch) {
      if (listType !== "ol") {
        closeList();
        listType = "ol";
        htmlParts.push("<ol>");
      }
      htmlParts.push(`<li>${formatInline(olMatch[1], sources)}</li>`);
      continue;
    }

    closeList();
    if (!trimmed) {
      continue;
    }
    htmlParts.push(`<p>${formatInline(trimmed, sources)}</p>`);
  }
  closeList();

  let finalHTML = htmlParts.join("");
  codeBlocks.forEach((block, i) => {
    finalHTML = finalHTML.replace(`@@CODEBLOCK_${i}@@`, block);
  });
  return finalHTML;
}

// LocalStorage helpers
function readStorage(key) {
  try {
    return JSON.parse(localStorage.getItem(key) || "[]");
  } catch {
    return [];
  }
}

function writeStorage(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore quota errors
  }
}

function saveCurrentConversation() {
  if (!history.length) return;
  if (!currentChatId) {
    currentChatId = "chat_" + Date.now();
  }
  const firstUser = history.find((m) => m.role === "user");
  const title = (firstUser ? firstUser.content : "Conversation").slice(0, 65);
  const chats = readStorage(STORAGE_CHATS).filter((c) => c.id !== currentChatId);
  chats.unshift({
    id: currentChatId,
    title,
    mode: currentMode,
    updatedAt: new Date().toISOString(),
    messages: history.slice(-30),
  });
  writeStorage(STORAGE_CHATS, chats.slice(0, 25));
}

function toggleSavedInsight(content, sources = [], btn = null) {
  const insights = readStorage(STORAGE_INSIGHTS);
  const existingIdx = insights.findIndex((item) => item.content === content);
  if (existingIdx >= 0) {
    insights.splice(existingIdx, 1);
    writeStorage(STORAGE_INSIGHTS, insights);
    if (btn) {
      btn.textContent = "☆ Save";
      btn.classList.remove("saved");
    }
    toast("Removed from saved insights");
  } else {
    insights.unshift({
      id: "ins_" + Date.now(),
      content,
      sources,
      savedAt: new Date().toISOString(),
    });
    writeStorage(STORAGE_INSIGHTS, insights.slice(0, 50));
    if (btn) {
      btn.textContent = "★ Saved";
      btn.classList.add("saved");
    }
    toast("Saved to insights");
  }
}

function isInsightSaved(content) {
  return readStorage(STORAGE_INSIGHTS).some((item) => item.content === content);
}

// Drawer UI
function openDrawer(kind) {
  $("drawerTitle").textContent = kind === "saved" ? "Saved insights" : "Recent conversations";
  renderDrawer(kind);
  $("drawerBackdrop").classList.remove("hidden");
  $("spaceDrawer").classList.remove("hidden");
}

function closeDrawer() {
  $("drawerBackdrop").classList.add("hidden");
  $("spaceDrawer").classList.add("hidden");
}

function renderDrawer(kind) {
  const body = $("drawerBody");
  body.innerHTML = "";

  if (kind === "saved") {
    const insights = readStorage(STORAGE_INSIGHTS);
    if (!insights.length) {
      body.innerHTML = '<div class="drawer-empty">No saved insights yet.<br>Click <strong>☆ Save</strong> under any AI response to bookmark it here.</div>';
      return;
    }
    for (const item of insights) {
      const card = document.createElement("div");
      card.className = "drawer-item";
      const dateStr = new Date(item.savedAt).toLocaleString();
      card.innerHTML = `
        <div class="drawer-item-preview">${escapeHTML(item.content)}</div>
        <div class="drawer-item-meta">
          <span>${escapeHTML(dateStr)}</span>
          <div class="drawer-item-actions">
            <button class="drawer-btn copy-ins">Copy</button>
            <button class="drawer-btn danger del-ins">Delete</button>
          </div>
        </div>
      `;
      card.querySelector(".copy-ins").addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(item.content);
          toast("Insight copied");
        } catch {
          toast("Could not copy to clipboard.");
        }
      });
      card.querySelector(".del-ins").addEventListener("click", () => {
        const next = readStorage(STORAGE_INSIGHTS).filter((x) => x.id !== item.id);
        writeStorage(STORAGE_INSIGHTS, next);
        renderDrawer("saved");
      });
      body.appendChild(card);
    }
    return;
  }

  const chats = readStorage(STORAGE_CHATS);
  if (!chats.length) {
    body.innerHTML = '<div class="drawer-empty">No recent conversations yet.<br>Start a chat and it will be saved automatically in your browser.</div>';
    return;
  }
  for (const chat of chats) {
    const card = document.createElement("div");
    card.className = "drawer-item";
    const dateStr = new Date(chat.updatedAt).toLocaleString();
    card.innerHTML = `
      <div class="drawer-item-title">${escapeHTML(chat.title)}</div>
      <div class="drawer-item-meta">
        <span>${chat.messages.length} messages · ${escapeHTML(dateStr)}</span>
        <div class="drawer-item-actions">
          <button class="drawer-btn load-chat">Open</button>
          <button class="drawer-btn danger del-chat">Delete</button>
        </div>
      </div>
    `;
    card.querySelector(".load-chat").addEventListener("click", () => {
      loadConversation(chat);
      closeDrawer();
    });
    card.querySelector(".del-chat").addEventListener("click", () => {
      const next = readStorage(STORAGE_CHATS).filter((x) => x.id !== chat.id);
      writeStorage(STORAGE_CHATS, next);
      if (currentChatId === chat.id) currentChatId = null;
      renderDrawer("history");
    });
    body.appendChild(card);
  }
}

function loadConversation(chat) {
  currentChatId = chat.id;
  history = [...chat.messages];
  messages.innerHTML = "";
  setMode(chat.mode || "chat");
  for (const m of history) {
    addMessage(m.role, m.content, m.sources || []);
  }
  toast("Conversation loaded");
}

// Change AI modes
function setMode(mode) {
  currentMode = mode;
  const titles = {
    chat: "AI Conversation",
    research: "Research mode",
    reason: "Reasoning lab",
    predict: "Scenario explorer",
  };
  $("modeTitle").textContent = titles[mode] || titles.chat;
  $("chatMode").value = mode === "chat" ? "normal" : mode;
  document.querySelectorAll(".nav-item[data-mode]").forEach((b) => {
    b.classList.toggle("active", b.dataset.mode === mode);
  });
  const hints = {
    chat: "Curious minds start here",
    research: "Research mode — retrieve supporting sources",
    reason: "Reasoning mode — examine assumptions and alternatives",
    predict: "Scenario mode — explore possible outcomes",
  };
  $("composerHint").textContent = hints[mode] || hints.chat;
}

function renderSourcesHTML(sources = []) {
  if (!sources.length) return "";
  return `<div class="source-list">
    ${sources.map((s, i) => `
      <a class="source-link"
         href="${escapeHTML(s.url)}"
         target="_blank"
         rel="noopener noreferrer">
         ↗ [${i + 1}] ${escapeHTML((s.title || "Source").slice(0, 55))}
      </a>
    `).join("")}
  </div>`;
}

function attachMessageActions(wrap, getContent, getSources) {
  const speak = wrap.querySelector(".speak-message");
  if (speak) {
    speak.addEventListener("click", () => speakText(getContent()));
  }
  const copy = wrap.querySelector(".copy-message");
  if (copy) {
    copy.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(getContent());
        toast("Response copied");
      } catch {
        toast("Could not copy to clipboard.");
      }
    });
  }
  const save = wrap.querySelector(".save-message");
  if (save) {
    save.addEventListener("click", () => toggleSavedInsight(getContent(), getSources(), save));
  }
}

// Add a chat message
function addMessage(role, content, sources = [], typing = false) {
  $("welcome").classList.add("hidden");
  $("conversation").classList.remove("hidden");

  const wrap = document.createElement("div");
  wrap.className = `message ${role}`;

  const avatar = role === "assistant" ? "N" : "Y";
  const name = role === "assistant" ? "NUCLEUS AI" : "YOU";
  const saved = role === "assistant" && !typing && isInsightSaved(content);

  wrap.innerHTML = `
    <div class="message-avatar">${avatar}</div>
    <div class="message-content">
      <div class="message-meta">
        ${name}
        ${role === "assistant" ? " · INTELLIGENCE" : " · MESSAGE"}
      </div>
      <div class="bubble">
        ${typing ? '<div class="typing-dots"><i></i><i></i><i></i></div>' : safeTextToHTML(content, sources)}
      </div>
      <div class="message-footer">
        ${
          typing
            ? ""
            : renderSourcesHTML(sources) +
              (role === "assistant"
                ? `<div class="message-actions">
                     <button class="speak-message">▶ Read aloud</button>
                     <button class="copy-message">Copy</button>
                     <button class="save-message ${saved ? "saved" : ""}">${saved ? "★ Saved" : "☆ Save"}</button>
                   </div>`
                : "")
        }
      </div>
    </div>
  `;

  messages.appendChild(wrap);
  if (!typing) {
    attachMessageActions(wrap, () => content, () => sources);
  }

  $("conversation").scrollTop = $("conversation").scrollHeight;
  return wrap;
}

// AI voice playback
function speakText(text) {
  if (!("speechSynthesis" in window)) {
    return toast("Voice playback is not supported in this browser.");
  }
  speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(text.replace(/[*#`]/g, ""));
  utterance.rate = 1;
  utterance.pitch = 1.03;
  speechSynthesis.speak(utterance);
}

// Send message to Python backend (streaming SSE)
async function sendMessage(text = input.value.trim()) {
  if (!text || busy) return;

  busy = true;
  sendButton.disabled = true;

  const mode = $("chatMode").value;
  const historyToSend = history.slice(-8).map((m) => ({ role: m.role, content: m.content }));

  addMessage("user", text);
  history.push({ role: "user", content: text });
  saveCurrentConversation();

  input.value = "";
  input.style.height = "auto";

  const assistantWrap = addMessage("assistant", "", [], true);
  const bubble = assistantWrap.querySelector(".bubble");
  const footer = assistantWrap.querySelector(".message-footer");

  let fullText = "";
  let retrievedSources = [];

  try {
    const response = await fetch("/api/chat/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: text,
        mode,
        history: historyToSend,
      }),
    });

    if (!response.ok) {
      let errMsg = "Request failed";
      try {
        const errJson = await response.json();
        errMsg = errJson.error || errMsg;
      } catch {}
      throw new Error(errMsg);
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const parts = buffer.split("\n\n");
      buffer = parts.pop() || "";

      for (const part of parts) {
        const line = part.trim();
        if (!line.startsWith("data:")) continue;
        let evt;
        try {
          evt = JSON.parse(line.slice(5).trim());
        } catch {
          continue;
        }

        if (evt.type === "sources") {
          retrievedSources = evt.sources || [];
          $("statusDetail").textContent = evt.ai_configured
            ? "AI reasoning and source retrieval connected."
            : "Source retrieval active. Add GEMINI_API_KEY for full AI chat.";
        } else if (evt.type === "chunk") {
          fullText += evt.text || "";
          bubble.innerHTML = safeTextToHTML(fullText, retrievedSources);
          $("conversation").scrollTop = $("conversation").scrollHeight;
        } else if (evt.type === "done") {
          if (!fullText) {
            bubble.innerHTML = safeTextToHTML("No response received.", retrievedSources);
          }
          const saved = isInsightSaved(fullText);
          footer.innerHTML =
            renderSourcesHTML(retrievedSources) +
            `<div class="message-actions">
               <button class="speak-message">▶ Read aloud</button>
               <button class="copy-message">Copy</button>
               <button class="save-message ${saved ? "saved" : ""}">${saved ? "★ Saved" : "☆ Save"}</button>
             </div>`;
          attachMessageActions(assistantWrap, () => fullText, () => retrievedSources);
        }
      }
    }

    if (fullText) {
      history.push({ role: "assistant", content: fullText, sources: retrievedSources });
      saveCurrentConversation();
    }
  } catch (error) {
    assistantWrap.remove();
    addMessage(
      "assistant",
      "I couldn't complete that request: " +
        error.message +
        "\n\nCheck that the Python server is running and that your internet connection is available."
    );
  } finally {
    busy = false;
    sendButton.disabled = false;
    input.focus();
  }
}

// Send button
sendButton.addEventListener("click", () => sendMessage());

// Enter key to send
input.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    sendMessage();
  }
});

// Automatically resize message input
input.addEventListener("input", () => {
  input.style.height = "auto";
  input.style.height = Math.min(input.scrollHeight, 150) + "px";
});

// Suggested prompt cards
document.querySelectorAll(".prompt-card").forEach((card) => {
  card.addEventListener("click", () => sendMessage(card.dataset.prompt));
});

// Start a new conversation
$("newChat").addEventListener("click", () => {
  history = [];
  currentChatId = null;
  messages.innerHTML = "";
  $("conversation").classList.add("hidden");
  $("welcome").classList.remove("hidden");
  input.value = "";
  setMode("chat");
  toast("Fresh conversation started");
});

// Navigation modes
document.querySelectorAll(".nav-item[data-mode]").forEach((btn) => {
  btn.addEventListener("click", () => setMode(btn.dataset.mode));
});

// Mode selector
$("chatMode").addEventListener("change", (e) => {
  setMode(e.target.value === "normal" ? "chat" : e.target.value);
});

// Research mode shortcut
$("researchToggle").addEventListener("click", () => {
  $("chatMode").value = "research";
  setMode("research");
  toast("Research mode enabled");
});

// Saved insights & Conversation history drawers
$("savedBtn").addEventListener("click", () => openDrawer("saved"));
$("historyBtn").addEventListener("click", () => openDrawer("history"));
$("drawerClose").addEventListener("click", closeDrawer);
$("drawerBackdrop").addEventListener("click", closeDrawer);

// Theme information
$("themeHint").addEventListener("click", () => {
  toast("NUCLEUS visual system: cosmic violet × electric pink");
});

// Workspace options
const moreBtn = document.querySelector(".more-btn");
if (moreBtn) {
  moreBtn.addEventListener("click", () => openDrawer("history"));
}

// Mobile sidebar
$("menuToggle").addEventListener("click", () => {
  $("sidebar").classList.toggle("open");
});

document.addEventListener("click", (e) => {
  if (
    window.innerWidth <= 680 &&
    !e.target.closest("#sidebar") &&
    !e.target.closest("#menuToggle")
  ) {
    $("sidebar").classList.remove("open");
  }
});

// Voice input setup
function setupVoice() {
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRecognition) {
    $("voiceInput").addEventListener("click", () => {
      toast("Voice input is not supported here. Try Chrome or Edge.");
    });
    return;
  }

  recognition = new SpeechRecognition();
  recognition.lang = navigator.language || "en-US";
  recognition.interimResults = true;
  recognition.continuous = false;

  recognition.onstart = () => {
    listening = true;
    $("voiceInput").classList.add("listening");
    $("voiceState").textContent = "Listening…";
  };

  recognition.onresult = (event) => {
    let transcript = "";
    for (let i = event.resultIndex; i < event.results.length; i++) {
      transcript += event.results[i][0].transcript;
    }
    input.value = transcript;
    input.dispatchEvent(new Event("input"));
  };

  recognition.onerror = (event) => {
    $("voiceState").textContent = "";
    toast("Voice input: " + event.error);
  };

  recognition.onend = () => {
    listening = false;
    $("voiceInput").classList.remove("listening");
    $("voiceState").textContent = "";
  };

  $("voiceInput").addEventListener("click", () => {
    if (listening) {
      recognition.stop();
    } else {
      try {
        recognition.start();
      } catch {
        toast("Voice recognition is already starting.");
      }
    }
  });
}

// Check backend connection
async function checkStatus() {
  try {
    const r = await fetch("/api/status");
    const d = await r.json();
    $("statusLabel").textContent = d.ai_configured ? "AI CONNECTED" : "SETUP NEEDED";
    $("statusDetail").textContent = d.ai_configured
      ? "AI reasoning and live source retrieval are ready."
      : "Live retrieval is available. Add an AI API key for full conversational responses.";
  } catch {
    $("statusLabel").textContent = "OFFLINE";
    $("statusDetail").textContent = "Start the Python app.py server to connect.";
  }
}

// Initialize NUCLEUS AI
setupVoice();
checkStatus();
input.focus();
