/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
import { formatINR, type TrackedPi } from "@tally-bridge/shared";
import type { AppApi, AppState } from "../api";

const bridge = (window as unknown as { bridge: AppApi }).bridge;
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const TABS = ["pending", "resolved", "activity", "settings"] as const;
type Tab = (typeof TABS)[number];
const STATUS: Record<TrackedPi["status"], [string, string]> = {
  needs_review: ["Needs review", "warn"], ready: ["Ready to post", "good"], posting: ["Sending to Tally", "warn"], failed: ["Failed", "bad"], posted: ["In Tally", "good"],
};
let state: AppState, tab: Tab = "pending", drawn = "";

const el = (tag: string, text = "", cls = "") => { const e = document.createElement(tag); e.textContent = text; if (cls) e.className = cls; return e; };
const day = (iso: string) => { const d = new Date(iso.length === 10 ? `${iso}T00:00:00` : iso); return iso && !Number.isNaN(d.getTime()) ? d.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : ""; };
const set = (id: string, text: string, cls: string) => { $(id).textContent = text; $(id).className = cls; };

function row(p: TrackedPi) {
  const tr = document.createElement("tr"), pi = document.createElement("td"), open = el("button", p.piNumber || p.fileName, "pi");
  open.title = "Open in the web app"; open.dataset.id = p.id; pi.append(open);
  const [label, tone] = STATUS[p.status], status = document.createElement("td");
  status.append(el("span", label, `status ${tone}`));
  const more = p.status === "posted" ? [p.voucherNumber && `Voucher ${p.voucherNumber}`, p.optional && "optional"].filter(Boolean).join(", ") : p.problem;
  if (more) status.append(el("small", more));
  tr.append(pi, el("td", p.buyer || "Unknown"), el("td", p.company ?? "Not chosen", p.company ? "" : "warn"), el("td", day(p.status === "posted" ? p.postedAt ?? "" : p.date), "date"), el("td", formatINR(p.total), "num"), status);
  return tr;
}

function drawList() {
  if (tab !== "pending" && tab !== "resolved") return;
  const all = state.pis[tab], total = state.pis[`${tab}Count`];
  const box = $<HTMLSelectElement>("company"), names = [...new Set([...state.pis.pending, ...state.pis.resolved].flatMap((p) => p.company ?? []))].sort();
  const q = $<HTMLInputElement>("search").value.trim().toLowerCase();
  // Redrawing only on a real change keeps the scroll position and focus.
  const key = JSON.stringify([tab, box.value, q, all, total, names, state.link.state, state.pisUpdatedAt && state.link.state !== "online"]);
  if (key === drawn) return;
  drawn = key;
  if (box.dataset.names !== names.join("\n")) {
    const was = box.value;
    box.replaceChildren(new Option("All companies", ""), ...names.map((n) => new Option(n, n)));
    box.value = names.includes(was) ? was : ""; box.dataset.names = names.join("\n");
  }
  const rows = all.filter((p) => (!box.value || p.company === box.value) && (!q || `${p.piNumber}\n${p.fileName}\n${p.buyer}`.toLowerCase().includes(q)));
  const focused = document.activeElement instanceof HTMLElement ? document.activeElement.dataset.id : undefined;
  $("rows").replaceChildren(...rows.map(row));
  if (focused) document.querySelector<HTMLElement>(`[data-id="${focused}"]`)?.focus();
  $("list").setAttribute("aria-labelledby", `tab-${tab}`);
  $("date-head").textContent = tab === "resolved" ? "Posted" : "Date";
  const empty = $("empty"); empty.hidden = rows.length > 0;
  empty.textContent = all.length ? "No PIs match." : !state.pisUpdatedAt ? "The list appears once TallyBridge is connected to the web app." : tab === "pending" ? "Nothing is pending. Every PI is in Tally." : "No PI has been posted to Tally yet.";
  $("note").textContent = [
    state.link.state !== "online" && state.pisUpdatedAt ? `Not connected. This list is from ${new Date(state.pisUpdatedAt).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}.` : "",
    total > all.length ? `Showing the newest ${all.length} of ${total}. The rest are in the web app.` : "",
  ].filter(Boolean).join(" ");
}

function draw() {
  const { link, tally, pis, config } = state;
  set("web", link.state === "online" ? `Connected as ${link.detail}` : link.state === "connecting" ? "Connecting" : link.detail, link.state === "online" ? "good" : link.state === "connecting" ? "" : "bad");
  set("tally", tally.tallyReachable ? tally.companies.map((c) => c.name).join(", ") || "Running, but no company is open" : tally.error ?? "Checking", tally.tallyReachable ? (tally.companies.length ? "good" : "warn") : tally.error ? "bad" : "");
  $("n-pending").textContent = state.pisUpdatedAt ? String(pis.pendingCount) : ""; $("n-resolved").textContent = state.pisUpdatedAt ? String(pis.resolvedCount) : "";
  $("open-web").hidden = !config.serverUrl;
  $("version").textContent = `Version ${state.version}`;
  if (tab === "activity") $("log").replaceChildren(...state.log.map((e) => { const li = el("li", "", e.level === "error" ? "bad" : ""); li.append(el("time", new Date(e.at).toLocaleTimeString("en-IN")), e.msg); return li; }));
  drawList();
}
function choose(t: Tab) {
  tab = t;
  for (const x of TABS) { const b = $(`tab-${x}`); b.setAttribute("aria-selected", String(x === t)); b.tabIndex = x === t ? 0 : -1; }
  $("list").hidden = t !== "pending" && t !== "resolved"; $("activity").hidden = t !== "activity"; $("settings").hidden = t !== "settings";
  draw();
}
function fill() {
  const { config } = state;
  $<HTMLInputElement>("server").value = config.serverUrl; $<HTMLInputElement>("host").value = config.tallyHost; $<HTMLInputElement>("port").value = String(config.tallyPort);
  $<HTMLInputElement>("autostart").checked = config.autostart;
  const token = $<HTMLInputElement>("token"); token.value = ""; token.placeholder = config.hasToken ? "Saved. Leave empty to keep it." : "Paste the token here";
}

for (const t of TABS) $(`tab-${t}`).onclick = () => choose(t);
document.querySelector("nav")!.onkeydown = (e) => {
  const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
  if (step) { choose(TABS[(TABS.indexOf(tab) + step + TABS.length) % TABS.length]!); $(`tab-${tab}`).focus(); }
};
$("rows").onclick = (e) => { const id = (e.target as HTMLElement).dataset.id; if (id) void bridge.openPi(id); };
$("search").oninput = drawList; $("company").onchange = drawList;
$("open-web").onclick = () => void bridge.openWeb();
$("logs").onclick = () => void bridge.openLogs();
$<HTMLFormElement>("form").onsubmit = async (e) => {
  e.preventDefault();
  const v = (id: string) => $<HTMLInputElement>(id).value, save = $<HTMLButtonElement>("save");
  save.disabled = true; set("msg", "Saving", "");
  try {
    const problem = await bridge.save({ serverUrl: v("server"), token: v("token"), tallyHost: v("host"), tallyPort: v("port"), autostart: $<HTMLInputElement>("autostart").checked });
    set("msg", problem ?? "Saved", problem ? "bad" : "good");
    if (!problem) { state = await bridge.state(); fill(); draw(); }
  } catch { set("msg", "The settings couldn't be saved.", "bad"); }
  save.disabled = false;
};

state = await bridge.state();
fill(); choose(state.config.serverUrl && state.config.hasToken ? "pending" : "settings");
bridge.onState((s) => { state = s; draw(); });
