
const $ = (id) => document.getElementById(id);

const input = $("messageInput");
const sendButton = $("sendButton");
const messages = $("messages");

let history = [];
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
  return String(s).replace(/[&<>"']/g, c => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  }[c]));
}

// Format AI response
function safeTextToHTML(text) {
  let safe = escapeHTML(text);
  safe = safe.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
  safe = safe.replace(/\n/g, "<br>");
  return safe;
}

// Change AI modes
function setMode(mode) {
  currentMode = mode;

  const titles = {
    chat: "AI Conversation",
    research: "Research mode",
    reason: "Reasoning lab",
    predict: "Scenario explorer"
  };

  $("modeTitle").textContent = titles[mode] || titles.chat;

  $("chatMode").value =
    mode === "chat" ? "normal" : mode;

  document.querySelectorAll(".nav-item[data-mode]")
    .forEach(b => {
      b.classList.toggle("active", b.dataset.mode === mode);
    });

  const hints = {
    chat: "Curious minds start here",
    research: "Research mode — retrieve supporting sources",
    reason: "Reasoning mode — examine assumptions and alternatives",
    predict: "Scenario mode — explore possible outcomes"
  };

  $("composerHint").textContent = hints[mode] || hints.chat;
}

// Add a chat message
function addMessage(role, content, sources = [], typing = false) {

  $("welcome").classList.add("hidden");
  $("conversation").classList.remove("hidden");

  const wrap = document.createElement("div");
  wrap.className = `message ${role}`;

  const avatar = role === "assistant" ? "N" : "Y";
  const name = role === "assistant" ? "NUCLEUS AI" : "YOU";

  const sourceHTML = sources.length
    ? `<div class="source-list">
        ${sources.map((s, i) => `
          <a class="source-link"
             href="${escapeHTML(s.url)}"
             target="_blank"
             rel="noopener noreferrer">
             ↗ [${i + 1}] ${escapeHTML((s.title || "Source").slice(0, 55))}
          </a>
        `).join("")}
      </div>`
    : "";

  wrap.innerHTML = `
    <div class="message-avatar">${avatar}</div>

    <div class="message-content">

      <div class="message-meta">
        ${name}
        ${role === "assistant" ? " · INTELLIGENCE" : " · MESSAGE"}
      </div>

      <div class="bubble">
        ${
          typing
            ? '<div class="typing-dots"><i></i><i></i><i></i></div>'
            : safeTextToHTML(content)
        }
      </div>

      ${
        typing
          ? ""
          : sourceHTML +
            (role === "assistant"
              ? `<div class="message-actions">
                   <button class="speak-message">▶ Read aloud</button>
                   <button class="copy-message">Copy</button>
                 </div>`
              : "")
      }

    </div>
  `;

  messages.appendChild(wrap);

  if (!typing) {

    const speak = wrap.querySelector(".speak-message");

    if (speak) {
      speak.addEventListener("click", () => speakText(content));
    }

    const copy = wrap.querySelector(".copy-message");

    if (copy) {
      copy.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(content);
          toast("Response copied");
        } catch (err) {
          toast("Could not copy to clipboard.");
        }
      });
    }
  }

  $("conversation").scrollTop =
    $("conversation").scrollHeight;

  return wrap;
}

// AI voice playback
function speakText(text) {

  if (!("speechSynthesis" in window)) {
    return toast("Voice playback is not supported in this browser.");
  }

  speechSynthesis.cancel();

  const utterance = new SpeechSynthesisUtterance(
    text.replace(/[*#`]/g, "")
  );

  utterance.rate = 1;
  utterance.pitch = 1.03;

  speechSynthesis.speak(utterance);
}

// Send message to Python backend
async function sendMessage(text = input.value.trim()) {

  if (!text || busy) return;

  busy = true;
  sendButton.disabled = true;

  const mode = $("chatMode").value;
  const historyToSend = history.slice(-8);

  addMessage("user", text);

  history.push({
    role: "user",
    content: text
  });

  input.value = "";
  input.style.height = "auto";

  const typing = addMessage("assistant", "", [], true);

  try {

    const response = await fetch("/api/chat", {

      method: "POST",

      headers: {
        "Content-Type": "application/json"
      },

      body: JSON.stringify({
        message: text,
        mode,
        history: historyToSend
      })

    });

    const data = await response.json();

    typing.remove();

    if (!response.ok) {
      throw new Error(data.error || "Request failed");
    }

    addMessage(
      "assistant",
      data.answer,
      data.sources || []
    );

    history.push({
      role: "assistant",
      content: data.answer
    });

    if (data.ai_configured) {

      $("statusDetail").textContent =
        "AI reasoning and source retrieval connected.";

    } else {

      $("statusDetail").textContent =
        "Source retrieval active. Add GEMINI_API_KEY for full AI chat.";

    }

  } catch (error) {

    typing.remove();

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
sendButton.addEventListener("click", () => {
  sendMessage();
});

// Enter key to send
input.addEventListener("keydown", e => {

  if (e.key === "Enter" && !e.shiftKey) {

    e.preventDefault();
    sendMessage();

  }

});

// Automatically resize message input
input.addEventListener("input", () => {

  input.style.height = "auto";

  input.style.height =
    Math.min(input.scrollHeight, 150) + "px";

});

// Suggested prompt cards
document.querySelectorAll(".prompt-card")
  .forEach(card => {

    card.addEventListener("click", () => {
      sendMessage(card.dataset.prompt);
    });

  });

// Start a new conversation
$("newChat").addEventListener("click", () => {

  history = [];

  messages.innerHTML = "";

  $("conversation").classList.add("hidden");
  $("welcome").classList.remove("hidden");

  input.value = "";

  setMode("chat");

  toast("Fresh conversation started");

});

// Navigation modes
document.querySelectorAll(".nav-item[data-mode]")
  .forEach(btn => {

    btn.addEventListener("click", () => {
      setMode(btn.dataset.mode);
    });

  });

// Mode selector
$("chatMode").addEventListener("change", e => {

  setMode(
    e.target.value === "normal"
      ? "chat"
      : e.target.value
  );

});

// Research mode shortcut
$("researchToggle").addEventListener("click", () => {

  $("chatMode").value = "research";

  setMode("research");

  toast("Research mode enabled");

});

// Saved insights
$("savedBtn").addEventListener("click", () => {

  toast("Save an insight by copying a response. Saved-insight storage is a future extension.");

});

// Conversation history
$("historyBtn").addEventListener("click", () => {

  toast("Conversation history is kept for this active browser session only.");

});

// Theme information
$("themeHint").addEventListener("click", () => {

  toast("NUCLEUS visual system: cosmic violet × electric pink");

});

// Workspace options
const moreBtn = document.querySelector(".more-btn");
if (moreBtn) {
  moreBtn.addEventListener("click", () => {
    toast("Workspace options: single-session local mode");
  });
}

// Mobile sidebar
$("menuToggle").addEventListener("click", () => {

  $("sidebar").classList.toggle("open");

});

document.addEventListener("click", e => {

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

  const SpeechRecognition =
    window.SpeechRecognition ||
    window.webkitSpeechRecognition;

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

  recognition.onresult = event => {

    let transcript = "";

    for (
      let i = event.resultIndex;
      i < event.results.length;
      i++
    ) {

      transcript += event.results[i][0].transcript;

    }

    input.value = transcript;

    input.dispatchEvent(new Event("input"));

  };

  recognition.onerror = event => {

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

      } catch (e) {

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

    $("statusLabel").textContent =
      d.ai_configured ? "AI CONNECTED" : "SETUP NEEDED";

    $("statusDetail").textContent =
      d.ai_configured
        ? "AI reasoning and live source retrieval are ready."
        : "Live retrieval is available. Add an AI API key for full conversational responses.";

  } catch (e) {

    $("statusLabel").textContent = "OFFLINE";

    $("statusDetail").textContent =
      "Start the Python app.py server to connect.";

  }

}

// Initialize NUCLEUS AI
setupVoice();
checkStatus();
input.focus();
