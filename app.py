"""
NUCLEUS AI — lightweight Python backend
Run: python app.py
Optional environment variable: GEMINI_API_KEY
"""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs
import json, os, urllib.request, urllib.error, urllib.parse, re, html, time

ROOT = os.path.dirname(os.path.abspath(__file__))
PORT = int(os.environ.get("PORT", "8000"))
GEMINI_API_KEY = os.environ.get("GEMINI_API_KEY", "").strip()
GEMINI_MODEL = os.environ.get("GEMINI_MODEL", "gemini-3.6-flash").strip()

MODE_INSTRUCTIONS = {
    "research": "Use a research-oriented approach: identify evidence, compare sources, and clearly state uncertainty.",
    "reason": "Use deep reasoning: break down the problem, surface assumptions, consider counterarguments, and explain the conclusion.",
    "predict": "Treat this as scenario exploration: state assumptions, variables, possible outcomes, and uncertainty. Do not claim certainty.",
}

def http_json(url, headers=None, data=None, timeout=18):
    req = urllib.request.Request(url, data=data, headers=headers or {})
    with urllib.request.urlopen(req, timeout=timeout) as response:
        return json.loads(response.read().decode("utf-8"))

def search_web(query, limit=5):
    """DuckDuckGo Instant Answer API + Wikipedia search for live/retrieved context."""
    results = []
    q = urllib.parse.quote(query)
    try:
        data = http_json(
            f"https://api.duckduckgo.com/?q={q}&format=json&no_html=1&skip_disambig=1",
            headers={"User-Agent": "NucleusAI/1.0"},
            timeout=6
        )
        abstract = data.get("AbstractText")
        if abstract:
            results.append({
                "title": data.get("Heading") or "Research overview",
                "snippet": abstract,
                "url": data.get("AbstractURL") or "https://duckduckgo.com/"
            })
        for item in data.get("RelatedTopics", []):
            if isinstance(item, dict) and item.get("Text"):
                results.append({
                    "title": item.get("Text", "").split(" - ")[0][:100],
                    "snippet": item.get("Text", ""),
                    "url": item.get("FirstURL", "")
                })
            if len(results) >= limit:
                break
    except Exception:
        pass
    try:
        wiki = http_json(
            f"https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch={q}&format=json& srlimit=4".replace("& ", "&"),
            headers={"User-Agent": "NucleusAI/1.0 (educational prototype)"},
            timeout=6
        )
        for item in wiki.get("query", {}).get("search", []):
            title = item.get("title", "")
            snippet = re.sub("<.*?>", "", item.get("snippet", ""))
            results.append({
                "title": title,
                "snippet": html.unescape(snippet),
                "url": "https://en.wikipedia.org/wiki/" + urllib.parse.quote(title.replace(" ", "_"))
            })
    except Exception:
        pass
    unique, seen = [], set()
    for item in results:
        if item.get("url") and item["url"] not in seen:
            seen.add(item["url"])
            unique.append(item)
    return unique[:limit]

def gemini_answer(message, history, sources, mode="normal"):
    if not GEMINI_API_KEY:
        return None
    context = "\n".join(
        f"- {s['title']}: {s['snippet']} ({s['url']})" for s in sources
    ) or "No external search results were retrieved."
    mode_guidance = MODE_INSTRUCTIONS.get(mode, "")
    mode_block = f"\nMode guidance: {mode_guidance}\n" if mode_guidance else "\n"
    system = (
        "You are NUCLEUS AI, a warm, rigorous, human-friendly research and reasoning assistant. "
        "Answer naturally and directly. For factual/current claims, use the supplied retrieved sources "
        "and cite them inline as [1], [2]. Never invent citations or pretend to have checked data that "
        "was not retrieved. Distinguish facts, inference, and uncertainty. For predictions, state "
        "assumptions and uncertainty; do not present speculation as fact. If sources are weak or absent, "
        "say so and ask a useful follow-up. You can discuss general topics, science, technology, research, "
        "business, education, and everyday questions. Keep answers clear and conversational."
        f"{mode_block}\n"
        f"Retrieved web context:\n{context}"
    )
    contents = []
    for turn in (history or [])[-8:]:
        role = "model" if turn.get("role") == "assistant" else "user"
        text = str(turn.get("content", ""))[:5000]
        if text:
            contents.append({"role": role, "parts": [{"text": text}]})
    contents.append({"role": "user", "parts": [{"text": message[:8000]}]})
    payload = {
        "system_instruction": {"parts": [{"text": system}]},
        "contents": contents,
        "generationConfig": {"maxOutputTokens": 1200}
    }
    models_to_try = []
    for m in (GEMINI_MODEL, "gemini-3.6-flash", "gemini-3.5-flash-lite", "gemini-4-hydrogen"):
        if m and m not in models_to_try:
            models_to_try.append(m)

    last_error = ""
    for idx, model_name in enumerate(models_to_try):
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{urllib.parse.quote(model_name)}:generateContent"
        try:
            data = http_json(
                url,
                headers={"Content-Type": "application/json", "x-goog-api-key": GEMINI_API_KEY},
                data=json.dumps(payload).encode(),
                timeout=20,
            )
            return data["candidates"][0]["content"]["parts"][0]["text"]
        except urllib.error.HTTPError as exc:
            detail = ""
            try:
                detail = exc.read().decode("utf-8", errors="ignore")[:220]
            except Exception:
                detail = str(exc)
            last_error = f"HTTP {exc.code}: {detail}"
            if exc.code in (404, 429, 503) and idx < len(models_to_try) - 1:
                time.sleep(0.5)
                continue
            return f"NUCLEUS AI could not reach the configured AI service right now. Check your API key and model. (Details: {last_error})"
        except (TimeoutError, urllib.error.URLError, OSError) as exc:
            last_error = str(exc)[:180]
            if idx < len(models_to_try) - 1:
                continue
            return f"NUCLEUS AI could not reach the configured AI service right now. Check your API key and connection. (Details: {last_error})"
        except Exception as exc:
            return f"NUCLEUS AI could not reach the configured AI service right now. Check your API key and connection. (Details: {str(exc)[:180]})"
    return f"NUCLEUS AI could not reach the configured AI service right now. (Details: {last_error})"

def fallback_answer(message, sources):
    if sources:
        lines = ["I found a few useful starting points. Here is what the retrieved information suggests:"]
        for i, s in enumerate(sources[:4], 1):
            lines.append(f"{i}. **{s['title']}** — {s['snippet']}")
        lines.append("These search results are starting evidence, not a complete verification. Add a Gemini API key to enable deeper conversational reasoning.")
        return "\n\n".join(lines)
    return (
        "I can help explore that. For a reliable answer, I need stronger source material than the information retrieved just now. "
        "Try rephrasing the question with a specific subject, place, organisation or time period. "
        "For full conversational reasoning, set the GEMINI_API_KEY environment variable and restart NUCLEUS AI."
    )

class Handler(BaseHTTPRequestHandler):
    def _send(self, status, body, content_type="application/json; charset=utf-8"):
        raw = body if isinstance(body, bytes) else body.encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):
        path = urllib.parse.unquote(urlparse(self.path).path)
        if path == "/api/status":
            return self._send(200, json.dumps({
                "ai_configured": bool(GEMINI_API_KEY),
                "voice": "browser-supported",
                "live_retrieval": True
            }))
        if path == "/":
            path = "/index.html"
        safe = os.path.normpath(os.path.join(ROOT, path.lstrip("/")))
        try:
            in_root = os.path.commonpath([ROOT, safe]) == ROOT
        except ValueError:
            in_root = False
        if not in_root or not os.path.isfile(safe):
            return self._send(404, "Not found", "text/plain; charset=utf-8")
        mime = "text/plain; charset=utf-8"
        if safe.endswith(".html"): mime = "text/html; charset=utf-8"
        elif safe.endswith(".css"): mime = "text/css; charset=utf-8"
        elif safe.endswith(".js"): mime = "application/javascript; charset=utf-8"
        with open(safe, "rb") as f:
            return self._send(200, f.read(), mime)

    def do_POST(self):
        if urlparse(self.path).path != "/api/chat":
            return self._send(404, json.dumps({"error": "Not found"}))
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if length > 30000:
                return self._send(413, json.dumps({"error": "Message too large"}))
            payload = json.loads(self.rfile.read(length) or b"{}")
            message = str(payload.get("message", "")).strip()
            history = payload.get("history", [])
            mode = str(payload.get("mode", "normal")).strip()
            if not message:
                return self._send(400, json.dumps({"error": "Please enter a message."}))
            sources = search_web(message)
            answer = gemini_answer(message, history, sources, mode) or fallback_answer(message, sources)
            return self._send(200, json.dumps({
                "answer": answer,
                "sources": sources,
                "mode": "AI + retrieved sources" if GEMINI_API_KEY else "Retrieved sources / setup mode",
                "ai_configured": bool(GEMINI_API_KEY)
            }, ensure_ascii=False))
        except Exception as exc:
            return self._send(500, json.dumps({"error": f"Server error: {str(exc)[:180]}"}))

    def log_message(self, fmt, *args):
        print("[NUCLEUS]", fmt % args)

if __name__ == "__main__":
    server = ThreadingHTTPServer(("0.0.0.0", PORT), Handler)
    print(f"\nNUCLEUS AI is running at http://localhost:{PORT}")
    print("AI API:", "configured" if GEMINI_API_KEY else "not configured — set GEMINI_API_KEY for full AI chat")
    print("Press Ctrl+C to stop.\n")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down NUCLEUS AI.")
        server.server_close()
