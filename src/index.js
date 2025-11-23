export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const { pathname } = url;

    // API routes
    if (pathname === "/api/chat" && request.method === "POST") {
      return handleChat(request, env);
    }

    if (pathname === "/api/tickets" && request.method === "GET") {
      return listTickets(env);
    }

    if (pathname === "/api/tickets" && request.method === "POST") {
      return createTicket(request, env);
    }

    //close ticket endpoint: POST /api/tickets/:id/close
    if (
      request.method === "POST" &&
      pathname.startsWith("/api/tickets/") &&
      pathname.endsWith("/close")
    ) {
      const parts = pathname.split("/"); // ["", "api", "tickets", ":id", "close"]
      const id = parts[3];
      return closeTicket(id, env);
    }

    // Simple home page = chat UI
    if (pathname === "/" && request.method === "GET") {
      return chatPage();
    }

    return new Response("Not found", { status: 404 });
  },
};


// ---- AI CHAT ----
// ---- AI CHAT ----
async function handleChat(request, env) {
  const { sessionId, message } = await request.json();

  if (!sessionId || !message) {
    return json({ error: "sessionId and message are required" }, 400);
  }

  // 1) Load chat history from KV
  const key = `session:${sessionId}`;
  const historyJson = await env.CHAT_SESSIONS.get(key);
  const history = historyJson ? JSON.parse(historyJson) : [];

  // 2) Pull recent tickets from D1 to give the model context
  let ticketContext = "There are currently no tickets in the system.";
  try {
    const { results } = await env.CRM_DB.prepare(
      "SELECT id, customer_name, subject, status, created_at FROM tickets ORDER BY created_at DESC LIMIT 5"
    ).all();

    if (results && results.length > 0) {
      const lines = results.map(
        (t) =>
          `#${t.id} | customer="${t.customer_name}" | subject="${t.subject}" | status=${t.status} | created_at=${t.created_at}`
      );
      ticketContext =
        "Here are the most recent tickets in the CRM:\n" + lines.join("\n");
    }
  } catch (e) {
    // Don't crash chat if DB fails; just fall back to no context
    ticketContext =
      "Ticket database could not be read right now, so respond based only on user messages.";
  }

  // 3) Build messages for Workers AI
  const messages = [
    {
      role: "system",
      content:
        "You are an AI-powered CRM assistant. " +
        "You can see a snapshot of the most recent tickets in the system. " +
        "Use that ticket context when the user asks about tickets, summaries, or replies.\n\n" +
        ticketContext,
    },
    ...history,
    { role: "user", content: message },
  ];

  // 4) Call Workers AI
  const aiResponse = await env.AI.run("@cf/meta/llama-3.1-8b-instruct", {
    messages,
  });

  const reply =
    aiResponse.response ??
    aiResponse.output_text ??
    JSON.stringify(aiResponse);

  // 5) Save updated history to KV
  const newHistory = [
    ...history,
    { role: "user", content: message },
    { role: "assistant", content: reply },
  ];
  await env.CHAT_SESSIONS.put(key, JSON.stringify(newHistory));

  return json({ reply });
}


// ---- D1: TICKETS ----
async function listTickets(env) {
  const { results } = await env.CRM_DB.prepare(
    "SELECT id, customer_name, subject, status, created_at FROM tickets ORDER BY created_at DESC"
  ).all();

  return json({ tickets: results });
}

async function createTicket(request, env) {
  const { customer_name, subject, body } = await request.json();

  if (!customer_name || !subject || !body) {
    return json(
      { error: "customer_name, subject, and body are required" },
      400
    );
  }
  

  await env.CRM_DB.prepare(
    "INSERT INTO tickets (customer_name, subject, body) VALUES (?1, ?2, ?3)"
  )
    .bind(customer_name, subject, body)
    .run();

  return json({ ok: true });
}
async function closeTicket(id, env) {
  if (!id) {
    return json({ error: "Ticket id is required" }, 400);
  }

  await env.CRM_DB.prepare(
    "UPDATE tickets SET status = 'closed' WHERE id = ?1"
  )
    .bind(id)
    .run();

  return json({ ok: true });
}


// ---- SIMPLE CHAT UI (CLEANER) ----
function chatPage() {
  const html = `
<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>Cloudflare CRM Assistant</title>
    <style>
      * {
        box-sizing: border-box;
        margin: 0;
        padding: 0;
      }
      body {
        font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        background: #0f172a;
        color: #0f172a;
        display: flex;
        justify-content: center;
        align-items: center;
        min-height: 100vh;
        padding: 24px;
      }
      .card {
        width: 100%;
        max-width: 1100px;
        background: #f9fafb;
        border-radius: 16px;
        box-shadow: 0 20px 40px rgba(15, 23, 42, 0.4);
        display: flex;
        flex-direction: column;
        overflow: hidden;
      }
      .card-header {
        padding: 16px 20px;
        border-bottom: 1px solid #e5e7eb;
        background: linear-gradient(90deg, #0ea5e9, #6366f1);
        color: white;
      }
      .title {
        font-size: 1.1rem;
        font-weight: 600;
      }
      .subtitle {
        font-size: 0.85rem;
        opacity: 0.9;
        margin-top: 4px;
      }

      .layout {
        display: flex;
        gap: 0;
      }
      .column-left {
        flex: 3;
        border-right: 1px solid #e5e7eb;
        padding: 16px 16px 8px;
        display: flex;
        flex-direction: column;
        gap: 8px;
      }
      .column-right {
        flex: 2;
        padding: 16px;
        display: flex;
        flex-direction: column;
        gap: 10px;
        background: #f3f4f6;
      }

      .section-title {
        font-size: 0.9rem;
        font-weight: 600;
        color: #111827;
        margin-bottom: 4px;
      }
      .section-subtitle {
        font-size: 0.78rem;
        color: #6b7280;
        margin-bottom: 8px;
      }

      .chat-log {
        border-radius: 12px;
        background: white;
        padding: 12px;
        height: 330px;
        overflow-y: auto;
        border: 1px solid #e5e7eb;
      }
      .empty-hint {
        font-size: 0.85rem;
        color: #6b7280;
        text-align: center;
        margin-top: 4px;
      }
      .message-row {
        display: flex;
        margin-bottom: 8px;
      }
      .message-row.user {
        justify-content: flex-end;
      }
      .message-row.assistant {
        justify-content: flex-start;
      }
      .bubble {
        max-width: 75%;
        padding: 8px 12px;
        border-radius: 999px;
        font-size: 0.9rem;
        line-height: 1.4;
      }
      .bubble.user {
        background: #0ea5e9;
        color: white;
        border-bottom-right-radius: 4px;
      }
      .bubble.assistant {
        background: #e5e7eb;
        color: #111827;
        border-bottom-left-radius: 4px;
      }
      .role-label {
        font-size: 0.7rem;
        text-transform: uppercase;
        letter-spacing: 0.06em;
        margin-bottom: 2px;
        color: #9ca3af;
      }
      .input-row {
        margin-top: 10px;
        display: flex;
        gap: 8px;
      }
      .input-row input {
        flex: 1;
        padding: 10px 12px;
        border-radius: 999px;
        border: 1px solid #d1d5db;
        font-size: 0.95rem;
        outline: none;
      }
      .input-row input:focus {
        border-color: #6366f1;
        box-shadow: 0 0 0 2px rgba(99, 102, 241, 0.15);
      }
      .input-row button {
        border: none;
        border-radius: 999px;
        padding: 0 18px;
        font-size: 0.9rem;
        font-weight: 600;
        background: #6366f1;
        color: white;
        cursor: pointer;
        display: flex;
        align-items: center;
        gap: 6px;
      }
      .input-row button:hover {
        background: #4f46e5;
      }
      .input-row button:disabled {
        opacity: 0.5;
        cursor: default;
      }

      .ticket-header-row {
        display: flex;
        justify-content: space-between;
        align-items: center;
      }
      .ticket-refresh-btn {
        border: none;
        background: transparent;
        font-size: 0.8rem;
        color: #4b5563;
        cursor: pointer;
      }
      .ticket-refresh-btn:hover {
        color: #111827;
        text-decoration: underline;
      }

      .new-ticket-card {
        background: white;
        border-radius: 10px;
        padding: 10px 12px;
        border: 1px solid #e5e7eb;
      }
      .new-ticket-row {
        display: flex;
        flex-direction: column;
        gap: 6px;
        margin-top: 6px;
      }
      .new-ticket-row input,
      .new-ticket-row textarea {
        width: 100%;
        padding: 6px 8px;
        border-radius: 8px;
        border: 1px solid #d1d5db;
        font-size: 0.85rem;
        resize: vertical;
      }
      .new-ticket-row input:focus,
      .new-ticket-row textarea:focus {
        border-color: #6366f1;
        outline: none;
        box-shadow: 0 0 0 2px rgba(99, 102, 241, 0.15);
      }
      .new-ticket-actions {
        display: flex;
        justify-content: flex-end;
        margin-top: 6px;
      }
      .new-ticket-actions button {
        border: none;
        border-radius: 999px;
        padding: 6px 14px;
        font-size: 0.8rem;
        font-weight: 600;
        background: #0ea5e9;
        color: white;
        cursor: pointer;
      }
      .new-ticket-actions button:hover {
        background: #0284c7;
      }
      .new-ticket-hint {
        font-size: 0.7rem;
        color: #6b7280;
        margin-top: 4px;
      }

      .ticket-list {
        flex: 1;
        overflow-y: auto;
        display: flex;
        flex-direction: column;
        gap: 8px;
      }
      .ticket-card {
        background: white;
        border-radius: 10px;
        padding: 8px 10px;
        border: 1px solid #e5e7eb;
      }
      .ticket-title {
        font-size: 0.9rem;
        font-weight: 600;
        color: #111827;
        margin-bottom: 2px;
      }
      .ticket-meta {
        font-size: 0.75rem;
        color: #6b7280;
        margin-bottom: 4px;
      }
      .badge {
        display: inline-block;
        font-size: 0.7rem;
        padding: 2px 8px;
        border-radius: 999px;
        background: #e5e7eb;
        color: #374151;
        margin-right: 4px;
      }
      .badge.open {
        background: #dcfce7;
        color: #166534;
      }
      .badge.closed {
        background: #e5e7eb;
        color: #374151;
      }

      .footer {
        padding: 8px 20px 14px;
        font-size: 0.75rem;
        color: #6b7280;
        border-top: 1px solid #e5e7eb;
        display: flex;
        justify-content: space-between;
        align-items: center;
        background: #f9fafb;
      }
      .tag {
        font-size: 0.7rem;
        padding: 2px 8px;
        border-radius: 999px;
        background: #e5e7eb;
        color: #4b5563;
      }

      @media (max-width: 800px) {
        .layout {
          flex-direction: column;
        }
        .column-left {
          border-right: none;
          border-bottom: 1px solid #e5e7eb;
        }
      }
    </style>
  </head>
  <body>
    <div class="card">
      <div class="card-header">
        <div class="title">Cloudflare CRM Assistant</div>
        <div class="subtitle">
          Chat with an AI assistant and manage tickets side-by-side.
        </div>
      </div>

      <div class="layout">
        <!-- Left: Chat -->
        <div class="column-left">
          <div class="section-title">Assistant</div>
          <div class="section-subtitle">
            Ask for summaries, suggested replies, or help triaging tickets.
          </div>

          <div id="log" class="chat-log"></div>
          <div class="empty-hint" id="empty-hint">
            Start with “Summarize my open tickets” or “Draft a reply for a login issue.”
          </div>

          <div class="input-row">
            <input id="input" placeholder="Type a message and press Enter…" />
            <button id="send">
              <span>Send</span>
              <span>➤</span>
            </button>
          </div>
        </div>

        <!-- Right: Tickets -->
        <div class="column-right">
          <div class="ticket-header-row">
            <div>
              <div class="section-title">Recent Tickets</div>
              <div class="section-subtitle">
                Backed by D1 via /api/tickets.
              </div>
            </div>
            <button id="refresh-tickets" class="ticket-refresh-btn">Refresh</button>
          </div>

          <!-- New Ticket Form -->
          <div class="new-ticket-card">
            <div class="section-title">New Ticket</div>
            <div class="section-subtitle">Create a ticket without leaving the dashboard.</div>
            <div class="new-ticket-row">
              <input id="new-ticket-name" placeholder="Customer name" />
              <input id="new-ticket-subject" placeholder="Subject" />
              <textarea id="new-ticket-body" rows="3" placeholder="Describe the issue"></textarea>
            </div>
            <div class="new-ticket-actions">
              <button id="create-ticket-btn" type="button">Create Ticket</button>
            </div>
            <div class="new-ticket-hint">
              These tickets are stored in D1 and displayed in the panel below.
            </div>
          </div>

          <!-- Ticket list -->
          <div id="ticket-list" class="ticket-list">
            <!-- Tickets will be injected here -->
          </div>
        </div>
      </div>

      <div class="footer">
        <span class="tag">Workers AI • D1 • KV</span>
        <span>Chat history is stored in KV for short-term memory.</span>
      </div>
    </div>

    <script>
      const sessionId = crypto.randomUUID();
      const log = document.getElementById('log');
      const input = document.getElementById('input');
      const send = document.getElementById('send');
      const emptyHint = document.getElementById('empty-hint');
      const ticketList = document.getElementById('ticket-list');
      const refreshTicketsBtn = document.getElementById('refresh-tickets');

      const newTicketName = document.getElementById('new-ticket-name');
      const newTicketSubject = document.getElementById('new-ticket-subject');
      const newTicketBody = document.getElementById('new-ticket-body');
      const createTicketBtn = document.getElementById('create-ticket-btn');

      function append(role, text) {
        if (emptyHint) emptyHint.style.display = 'none';

        const row = document.createElement('div');
        row.className = 'message-row ' + (role === 'You' ? 'user' : 'assistant');

        const bubble = document.createElement('div');
        bubble.className = 'bubble ' + (role === 'You' ? 'user' : 'assistant');

        const label = document.createElement('div');
        label.className = 'role-label';
        label.textContent = role;

        const content = document.createElement('div');
        content.textContent = text;

        bubble.appendChild(label);
        bubble.appendChild(content);
        row.appendChild(bubble);
        log.appendChild(row);
        log.scrollTop = log.scrollHeight;
      }

      async function sendMessage() {
        const message = input.value.trim();
        if (!message) return;

        append('You', message);
        input.value = '';
        input.focus();
        send.disabled = true;

        try {
          const res = await fetch('/api/chat', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ sessionId, message }),
          });

          const data = await res.json();
          append('Assistant', data.reply || '[No reply]');
        } catch (err) {
          append('Assistant', 'Error contacting server. Please try again.');
        } finally {
          send.disabled = false;
        }
      }

      send.onclick = sendMessage;
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          sendMessage();
        }
      });

      // ---- Tickets panel ----
            async function loadTickets() {
        if (!ticketList) return;
        ticketList.innerHTML = '<div class="section-subtitle">Loading tickets…</div>';

        try {
          const res = await fetch('/api/tickets');
          const data = await res.json();
          const tickets = data.tickets || [];

          if (tickets.length === 0) {
            ticketList.innerHTML = '<div class="section-subtitle">No tickets yet. Create one with the form above.</div>';
            return;
          }

          ticketList.innerHTML = '';
          tickets.forEach((t) => {
            const card = document.createElement('div');
            card.className = 'ticket-card';

            const title = document.createElement('div');
            title.className = 'ticket-title';
            title.textContent = t.subject || '(No subject)';

            const meta = document.createElement('div');
            meta.className = 'ticket-meta';
            meta.textContent =
              (t.customer_name || 'Unknown customer') +
              ' • ' +
              (t.created_at || '') +
              ' • #' +
              t.id;

            const badges = document.createElement('div');

            const statusBadge = document.createElement('span');
            const isOpen = (t.status || '').toLowerCase() === 'open';
            statusBadge.className = 'badge ' + (isOpen ? 'open' : 'closed');
            statusBadge.textContent = (t.status || 'unknown').toUpperCase();
            badges.appendChild(statusBadge);

            // If ticket is open, show a "Close" button
            if (isOpen) {
              const closeBtn = document.createElement('button');
              closeBtn.textContent = 'Close';
              closeBtn.style.marginLeft = '6px';
              closeBtn.style.fontSize = '0.7rem';
              closeBtn.style.padding = '2px 8px';
              closeBtn.style.borderRadius = '999px';
              closeBtn.style.border = 'none';
              closeBtn.style.cursor = 'pointer';
              closeBtn.style.background = '#fee2e2';
              closeBtn.style.color = '#b91c1c';

              closeBtn.onclick = () => closeTicketFromUI(t.id);

              badges.appendChild(closeBtn);
            }

            card.appendChild(title);
            card.appendChild(meta);
            card.appendChild(badges);
            ticketList.appendChild(card);
          });
        } catch (err) {
          ticketList.innerHTML = '<div class="section-subtitle">Error loading tickets.</div>';
        }
      }
       async function closeTicketFromUI(id) {
        if (!id) return;
        const confirmClose = confirm('Close ticket #' + id + '?');
        if (!confirmClose) return;

        try {
          const res = await fetch('/api/tickets/' + id + '/close', {
            method: 'POST'
          });
          const data = await res.json();
          if (!data.ok) {
            alert('Error closing ticket.');
            return;
          }
          append('Assistant', 'Ticket #' + id + ' has been marked as CLOSED.');
          loadTickets();
        } catch (err) {
          alert('Error contacting server while closing ticket.');
        }
      }



      refreshTicketsBtn.onclick = loadTickets;

      // ---- New Ticket form ----
      async function createTicket() {
        const name = newTicketName.value.trim();
        const subject = newTicketSubject.value.trim();
        const body = newTicketBody.value.trim();

        if (!name || !subject || !body) {
          alert('Please fill out customer name, subject, and body.');
          return;
        }

        createTicketBtn.disabled = true;
        createTicketBtn.textContent = 'Creating…';

        try {
          const res = await fetch('/api/tickets', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              customer_name: name,
              subject,
              body
            }),
          });

          const data = await res.json();
          if (!data.ok) {
            alert('Error creating ticket. Please try again.');
          } else {
            // optional: reflect the action in chat
            append('Assistant', 'New ticket created for ' + name + ' with subject: "' + subject + '".');
            // clear form
            newTicketName.value = '';
            newTicketSubject.value = '';
            newTicketBody.value = '';
            // reload ticket list
            loadTickets();
          }
        } catch (err) {
          alert('Error connecting to server.');
        } finally {
          createTicketBtn.disabled = false;
          createTicketBtn.textContent = 'Create Ticket';
        }
      }

      createTicketBtn.onclick = createTicket;

      // Initial load of tickets + periodic refresh
      loadTickets();
      setInterval(loadTickets, 15000);
    </script>
  </body>
</html>
  `.trim();

  return new Response(html, {
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}




function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}
