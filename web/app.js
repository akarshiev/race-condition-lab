const $ = (selector) => document.querySelector(selector);
const escapeHTML = (value) =>
  String(value).replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
const strategies = {
  unsafe: {
    name: "No protection",
    badge: "THE PROBLEM",
    title: "A check is not a guarantee.",
    kicker: "01 / THE NAIVE APPROACH",
    copy: "Everyone reads the same available ticket. By the time they write, that decision is already out of date. Each transaction can still commit an order.",
    sql: "BEGIN;\nSELECT remaining FROM lab_inventory\nWHERE run_id = :run;  -- reads 1\n\n-- Meanwhile, another buyer reads 1 too.\nUPDATE lab_inventory SET remaining = 0\nWHERE run_id = :run;\nINSERT INTO lab_orders VALUES (:run, :buyer);\nCOMMIT;",
    takeaway:
      "The inventory can say 0 while multiple orders exist. A transaction alone does not prevent a stale read.",
    wire: "everyone reads 1",
  },
  atomic: {
    name: "Atomic SQL",
    badge: "ONE STATEMENT",
    title: "Let the database decide.",
    kicker: "02 / CONDITIONAL UPDATE",
    copy: "Move the availability check into the write. PostgreSQL locks the row and rechecks the condition against its latest version. Only one update succeeds.",
    sql: "BEGIN;\nUPDATE lab_inventory\nSET remaining = remaining - 1\nWHERE run_id = :run\n  AND remaining > 0;\n\n-- Only insert when one row was updated.\nINSERT INTO lab_orders VALUES (:run, :buyer);\nCOMMIT;",
    takeaway:
      "One row updated means one winner. Zero rows updated means sold out. The check and change happen together.",
    wire: "one atomic decision",
  },
  optimistic: {
    name: "Optimistic locking",
    badge: "DETECT A CONFLICT",
    title: "Trust. Then verify the version.",
    kicker: "03 / COMPARE AND SWAP",
    copy: "Buyers read without a lock. Before updating, each checks the version it originally saw. One wins; the others detect a conflict and roll back.",
    sql: "BEGIN;\nSELECT remaining, version\nFROM lab_inventory WHERE run_id = :run;\n\nUPDATE lab_inventory\nSET remaining = 0, version = version + 1\nWHERE run_id = :run AND version = :seen;\n-- Book only if one row changed.\nCOMMIT;",
    takeaway:
      "This lab rejects conflicts without retrying. A real application may retry, then discover that the ticket is sold out.",
    wire: "compare the version",
  },
  pessimistic: {
    name: "Pessimistic locking",
    badge: "WAIT YOUR TURN",
    title: "Take the lock. Then take a look.",
    kicker: "04 / ROW-LEVEL LOCKING",
    copy: "The first buyer locks the row before reading. Everyone else waits. Once the winner commits, waiting buyers see that there are no tickets left.",
    sql: "BEGIN;\nSELECT remaining FROM lab_inventory\nWHERE run_id = :run\nFOR UPDATE;  -- lock before reading\n\n-- If remaining > 0, write and book.\nUPDATE lab_inventory SET remaining = 0\nWHERE run_id = :run;\nCOMMIT;  -- release the lock",
    takeaway:
      "The lock lasts until the transaction ends. It protects the decision, but other buyers spend time waiting.",
    wire: "one buyer at a time",
  },
};
let selected = "unsafe",
  running = false,
  events = [],
  result = null,
  autoFollow = true,
  toastTimer;
const statuses = {
  idle: "ready",
  begin: "started",
  read: "read 1",
  write: "writing",
  waiting: "waiting",
  locked: "locked",
  committed: "booked ✓",
  rejected: "rejected",
  error: "failed",
};
const avatar =
  '<svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="6.5" r="3"/><path d="M4.5 17v-2a5.5 5.5 0 0 1 11 0v2"/></svg>';

try {
  document.documentElement.dataset.theme =
    localStorage.getItem("race-lab-theme") || "light";
} catch {
  /* Browser storage is optional. */
}
function toast(message) {
  $("#toast").textContent = message;
  $("#toast").classList.add("visible");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $("#toast").classList.remove("visible"), 2500);
}
function renderNav() {
  $("#strategy-nav").innerHTML = Object.entries(strategies)
    .map(
      ([id, s], i) =>
        `<button class="strategy-button ${id === selected ? "active" : ""}" data-strategy="${id}" aria-pressed="${id === selected}" ${running ? "disabled" : ""}><span class="strategy-number">0${i + 1}</span>${s.name}<span class="strategy-check">↗</span></button>`,
    )
    .join("");
  document
    .querySelectorAll("[data-strategy]")
    .forEach((button) =>
      button.addEventListener("click", () =>
        selectStrategy(button.dataset.strategy),
      ),
    );
}
function highlightSQL(sql) {
  return sql
    .split("\n")
    .map((line) => {
      const comment = line.indexOf("--");
      const code = comment >= 0 ? line.slice(0, comment) : line;
      return (
        escapeHTML(code).replace(
          /\b(BEGIN|SELECT|FROM|WHERE|UPDATE|SET|AND|INSERT INTO|VALUES|COMMIT|FOR UPDATE)\b/g,
          '<span class="sql-keyword">$1</span>',
        ) +
        (comment >= 0
          ? `<span class="sql-comment">${escapeHTML(line.slice(comment))}</span>`
          : "")
      );
    })
    .join("\n");
}
function selectStrategy(id) {
  if (running || !strategies[id]) return;
  selected = id;
  renderNav();
  const s = strategies[id];
  $("#approach-name").textContent = s.name;
  $("#approach-badge").textContent = s.badge;
  $("#explanation-title").textContent = s.title;
  $("#code-kicker").textContent = s.kicker;
  $("#explanation-copy").textContent = s.copy;
  $("#sql-code").innerHTML = highlightSQL(s.sql);
  $("#takeaway").textContent = s.takeaway;
  $("#wire-label").textContent = s.wire;
  resetExperiment();
  writeHash();
}
function renderBuyers() {
  const count = Number($("#buyers").value);
  $("#buyers-value").textContent = String(count).padStart(2, "0");
  $("#buyer-count-label").textContent =
    `${String(count).padStart(2, "0")} CLIENTS`;
  $("#buyer-nodes").innerHTML = Array.from(
    { length: count },
    (_, i) =>
      `<div class="buyer-node idle" id="buyer-${i + 1}"><span class="buyer-avatar">${avatar}</span><span class="buyer-name">Buyer ${String(i + 1).padStart(2, "0")}</span><span class="buyer-phase">ready</span></div>`,
  ).join("");
  const height = Math.max(220, count * 41 + 24);
  $(".scene").style.minHeight = `${height + 25}px`;
  $(".connections").style.height = `${height}px`;
  const top = (height - count * 41) / 2 + 28;
  $("#connection-lines").setAttribute("viewBox", `0 0 200 ${height}`);
  $("#connection-lines").innerHTML = Array.from({ length: count }, (_, i) => {
    const y = top + i * 41;
    return `<path id="wire-${i + 1}" d="M 0 ${y} C 100 ${y}, 90 ${height / 2}, 200 ${height / 2}"/>`;
  }).join("");
}
const emptyTimeline = () =>
  '<div class="timeline-empty"><span>⌁</span><strong>A little chaos, coming right up.</strong><p>Run the experiment to see each transaction,<br>from the first read to the final commit.</p><div class="empty-lines"><i></i><i></i><i></i></div></div>';
function resetExperiment() {
  events = [];
  result = null;
  renderBuyers();
  $("#timeline").innerHTML = emptyTimeline();
  $("#event-count").textContent = "0 events";
  $("#stock-value").innerHTML = "1 <small>ticket</small>";
  $("#sold-value").innerHTML = "—<small>waiting for a run</small>";
  $("#sold-value").parentElement.className = "metric";
  $("#rejected-value").innerHTML = "—<small>nothing to reject yet</small>";
  $("#duration-value").innerHTML = "—<small>measured on the server</small>";
  $("#verdict").className = "verdict";
  $("#verdict").innerHTML =
    '<span class="verdict-icon">↳</span><p><strong>The setup is simple. The outcome isn’t.</strong> Start with no protection. Can five buyers book the same ticket?</p>';
  $("#experiment-status").className = "experiment-status";
  $("#experiment-status").innerHTML = "<i></i> Ready to experiment";
  $("#run-id").textContent = "No experiment yet";
  $("#export").disabled = true;
  $("#error-banner").hidden = true;
}
function renderEvent(event) {
  if (!events.length) $("#timeline").replaceChildren();
  events.push(event);
  $("#event-count").textContent = `${events.length} events`;
  const row = document.createElement("div");
  row.className = `event-row ${event.phase}`;
  row.innerHTML = `<span class="event-time">+${event.elapsedMs}ms</span><span class="event-buyer">B${String(event.buyer).padStart(2, "0")}</span><span class="event-message">${escapeHTML(event.message)}</span>`;
  $("#timeline").append(row);
  if (autoFollow) $("#timeline").scrollTop = $("#timeline").scrollHeight;
  const node = $(`#buyer-${event.buyer}`);
  node.className = `buyer-node ${event.phase}`;
  node.querySelector(".buyer-phase").textContent =
    event.phase === "read"
      ? `read ${event.message.match(/remaining=(\d+)/)?.[1] || "0"}`
      : statuses[event.phase] || event.phase;
  const wire = $(`#wire-${event.buyer}`);
  wire.classList.remove("active", "committed", "rejected");
  if (event.phase === "committed") {
    wire.classList.add("committed");
    $("#stock-value").innerHTML = "0 <small>tickets</small>";
  } else if (event.phase === "rejected" || event.phase === "error")
    wire.classList.add("rejected");
  else wire.classList.add("active");
}
function renderResult(data) {
  result = data;
  $("#sold-value").innerHTML =
    `${String(data.sold).padStart(2, "0")}<small>${data.sold > 1 ? "for a single ticket" : "committed orders"}</small>`;
  $("#sold-value").parentElement.className =
    `metric ${data.sold > 1 ? "warning" : "good"}`;
  $("#rejected-value").innerHTML =
    `${String(data.rejected).padStart(2, "0")}<small>${data.errors ? `${data.errors} failed transactions` : "safely rolled back"}</small>`;
  $("#duration-value").innerHTML =
    `${data.durationMs}<small>milliseconds · server measured</small>`;
  $("#stock-value").innerHTML = `${data.remaining} <small>tickets</small>`;
  $("#run-id").textContent = `RUN ${data.runId.slice(0, 8).toUpperCase()}`;
  $("#export").disabled = false;
  const bad = data.sold > 1;
  $("#verdict").className = `verdict ${!bad && !data.errors ? "success" : ""}`;
  const title = data.errors
    ? "Some transactions failed."
    : bad
      ? `One ticket. ${data.sold} confirmed bookings. That’s a race condition.`
      : "One ticket. One booking. Exactly as it should be.";
  const explanation = data.errors
    ? "Inspect the error events before drawing conclusions."
    : bad
      ? "Every buyer passed the check before anyone updated the inventory."
      : selected === "optimistic"
        ? "The other buyers detected a version conflict and rolled back."
        : "The database kept the availability check and booking consistent.";
  $("#verdict").innerHTML =
    `<span class="verdict-icon">${bad ? "↳" : "✓"}</span><p><strong>${title}</strong> ${explanation}</p>`;
}
function writeHash() {
  const params = new URLSearchParams({
    strategy: selected,
    buyers: $("#buyers").value,
    delay: $("#delay").value,
  });
  history.replaceState(null, "", `#${params}`);
}
function readHash() {
  const p = new URLSearchParams(location.hash.slice(1));
  const buyers = Number(p.get("buyers")),
    delay = Number(p.get("delay"));
  if (
    p.has("buyers") &&
    Number.isInteger(buyers) &&
    buyers >= 2 &&
    buyers <= 12
  )
    $("#buyers").value = String(buyers);
  if (p.has("delay") && Number.isInteger(delay) && delay >= 0 && delay <= 1200)
    $("#delay").value = String(Math.round(delay / 100) * 100);
  $("#delay-value").innerHTML = `${$("#delay").value} <small>ms</small>`;
  selectStrategy(strategies[p.get("strategy")] ? p.get("strategy") : "unsafe");
}
async function runExperiment() {
  if (running) return;
  resetExperiment();
  running = true;
  renderNav();
  $("#run").disabled = true;
  $("#buyers").disabled = true;
  $("#delay").disabled = true;
  $("#run").innerHTML = "<span>◌</span> Experiment running";
  $("#experiment-status").className = "experiment-status running";
  $("#experiment-status").innerHTML = "<i></i> Transactions in flight";
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 35000);
  try {
    const params = new URLSearchParams({
      strategy: selected,
      buyers: $("#buyers").value,
      delay: $("#delay").value,
    });
    const response = await fetch(`/api/run?${params}`, {
      method: "POST",
      signal: controller.signal,
    });
    if (!response.ok) {
      const data = await response.json();
      throw new Error(data.error || "Could not start experiment");
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "",
      ended = false;
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      buffer += decoder.decode(chunk.value, { stream: true });
      let boundary;
      while ((boundary = buffer.indexOf("\n\n")) >= 0) {
        const frame = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        const type = frame
          .split("\n")
          .find((l) => l.startsWith("event: "))
          ?.slice(7);
        const raw = frame
          .split("\n")
          .find((l) => l.startsWith("data: "))
          ?.slice(6);
        if (!raw) continue;
        const data = JSON.parse(raw);
        if (type === "transaction") renderEvent(data);
        if (type === "result") renderResult(data);
        if (type === "failure") throw new Error(data.error);
        if (type === "end") ended = true;
      }
    }
    if (!ended || !result)
      throw new Error(
        "Connection interrupted before the final result. Please run again.",
      );
    $("#experiment-status").className = "experiment-status";
    $("#experiment-status").innerHTML = "<i></i> Experiment complete";
  } catch (error) {
    $("#error-banner").textContent =
      error.name === "AbortError"
        ? "The experiment timed out. Check the backend and retry."
        : error.message;
    $("#error-banner").hidden = false;
    $("#experiment-status").className = "experiment-status";
    $("#experiment-status").textContent = "Experiment interrupted";
    document
      .querySelectorAll(".connections path.active")
      .forEach((path) => path.classList.remove("active"));
  } finally {
    clearTimeout(timeout);
    running = false;
    renderNav();
    $("#run").disabled = false;
    $("#buyers").disabled = false;
    $("#delay").disabled = false;
    $("#run").innerHTML = "<span>▶</span> Run again <kbd>↵</kbd>";
  }
}
$("#run").addEventListener("click", runExperiment);
$("#buyers").addEventListener("input", () => {
  resetExperiment();
  writeHash();
});
$("#delay").addEventListener("input", () => {
  $("#delay-value").innerHTML = `${$("#delay").value} <small>ms</small>`;
  resetExperiment();
  writeHash();
});
$("#follow").addEventListener("click", () => {
  autoFollow = !autoFollow;
  $("#follow").setAttribute("aria-pressed", String(autoFollow));
  $("#follow").innerHTML =
    `<i style="opacity:${autoFollow ? 1 : 0.3}"></i> ${autoFollow ? "Auto-follow" : "Follow paused"}`;
  if (autoFollow) $("#timeline").scrollTop = $("#timeline").scrollHeight;
});
$("#copy-sql").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(strategies[selected].sql);
    toast("SQL copied to clipboard");
  } catch {
    toast("Clipboard unavailable in this browser");
  }
});
$("#share").addEventListener("click", async () => {
  writeHash();
  try {
    await navigator.clipboard.writeText(location.href);
    toast("Experiment setup link copied");
  } catch {
    toast("Copy the setup link from your address bar");
  }
});
$("#export").addEventListener("click", () => {
  if (!result) return;
  const blob = new Blob(
    [
      JSON.stringify(
        { result, events, settings: { delayMs: Number($("#delay").value) } },
        null,
        2,
      ),
    ],
    { type: "application/json" },
  );
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `race-lab-${result.runId.slice(0, 8)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});
$("#theme-toggle").addEventListener("click", () => {
  const theme =
    document.documentElement.dataset.theme === "dark" ? "light" : "dark";
  document.documentElement.dataset.theme = theme;
  try {
    localStorage.setItem("race-lab-theme", theme);
  } catch {}
});
document.addEventListener("keydown", (e) => {
  if (
    e.key === "Enter" &&
    !running &&
    !["BUTTON", "INPUT", "A"].includes(document.activeElement.tagName)
  ) {
    e.preventDefault();
    runExperiment();
  }
});
window.addEventListener("hashchange", () => {
  if (!running && location.hash.includes("strategy=")) readHash();
});
readHash();
async function checkHealth() {
  try {
    const r = await fetch("/api/health");
    if (!r.ok) throw new Error();
    $("#db-dot").className = "connection-dot connected";
    $("#db-label").textContent = "PostgreSQL connected";
  } catch {
    $("#db-dot").className = "connection-dot offline";
    $("#db-label").textContent = "Database unavailable";
  }
}
checkHealth();
setInterval(checkHealth, 20000);
