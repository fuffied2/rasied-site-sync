// Synchronise les annonces Discord -> annonces.json sur Neocities.
// Aucune dépendance : Node 20 suffit. Les secrets viennent des variables d'environnement.
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { writeFileSync } from "node:fs";

const CHANNELS = [
  { id: "1441548508191789098", label: "Annonces" },
  { id: "1448277083674378360", label: "RP MHA" },
  { id: "1448276363000942602", label: "Annonce RP" },
];
const REACTION = "🌐";   // seuls les messages portant cette réaction sont publiés
const MAX_ITEMS = 40;
const API = "https://discord.com/api/v10";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function clean(text) {
  return String(text)
    .replace(/@(everyone|here)/g, "")
    .replace(/<@[!&]?\d+>/g, "")          // mentions de membres et de rôles
    .replace(/<#\d+>/g, "")               // mentions de salons
    .replace(/<a?:\w+:\d+>/g, "")         // émojis personnalisés (non affichables)
    .replace(/[\u2500-\u257F]/g, "")      // caractères de cadre ╔ ║ ╚ ═ ...
    .replace(/\*\*|__|~~/g, "")           // marqueurs gras / souligné / barré
    .replace(/^#{1,3}\s+/gm, "")
    .replace(/^>\s?/gm, "")
    .replace(/^[ \t]+|[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const norm = (t) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

export function toAnnouncement(msg, label) {
  const text = clean(msg.content || "");
  if (!text) return null;
  let lines = text.split("\n");
  // Si la 1re ligne répète juste le nom du salon (ex. « RP MHA »), on prend la suivante comme titre.
  if (lines.length > 1 && norm(lines[0]) === norm(label)) {
    lines.shift();
    while (lines.length && !lines[0].trim()) lines.shift();
  }
  let title = lines.shift().trim();
  let body = lines.join("\n").trim();
  const join = (a, b) => [a, b].filter(Boolean).join("\n");

  if (title.length > 90) {
    // Titre trop long : on coupe à la fin de la 1re phrase, sinon sur un mot, sans rien répéter dans le texte.
    const m = title.match(/^(.{20,140}?[.!?]+)(?:\s+|$)/);
    if (m && m[1].length <= 140) {
      const rest = title.slice(m[0].length);
      title = m[1].replace(/\.+$/, "");
      body = join(rest, body);
    } else {
      let cut = title.lastIndexOf(" ", 90);
      if (cut < 40) cut = 90;
      const rest = title.slice(cut).trimStart();
      title = title.slice(0, cut).trimEnd() + "…";
      body = join("…" + rest, body);
    }
  }
  title = title.replace(/[:：]\s*$/, "");
  return { id: msg.id, channel: label, title, body, date: msg.timestamp };
}

async function discord(path) {
  for (let i = 0; i < 3; i++) {
    const res = await fetch(API + path, {
      headers: {
        Authorization: `Bot ${process.env.DISCORD_TOKEN}`,
        "User-Agent": "DiscordBot (https://rasiedrp.neocities.org, 1.0)",
      },
    });
    if (res.status === 429) {
      const j = await res.json().catch(() => ({}));
      await sleep((j.retry_after ?? 2) * 1000 + 200);
      continue;
    }
    if (!res.ok) throw new Error(`Discord ${res.status} sur ${path.split("?")[0]}`);
    return res.json();
  }
  throw new Error("Discord : trop de tentatives");
}

async function approved(channelId, msg, publishers) {
  const r = (msg.reactions || []).find((x) => x.emoji && !x.emoji.id && x.emoji.name === REACTION);
  if (!r) return false;
  if (publishers.length === 0) return true;
  try {
    const users = await discord(
      `/channels/${channelId}/messages/${msg.id}/reactions/${encodeURIComponent(REACTION)}?limit=100`
    );
    return users.some((u) => publishers.includes(u.id));
  } catch {
    return false;
  }
}

async function main() {
  const { DISCORD_TOKEN, NEOCITIES_API_KEY, DRY_RUN } = process.env;
  if (!DISCORD_TOKEN) throw new Error("DISCORD_TOKEN manquant");
  const requireReaction = process.env.REQUIRE_REACTION !== "false";
  const publishers = (process.env.PUBLISHER_IDS || "").split(",").map((s) => s.trim()).filter(Boolean);

  const items = [];
  let readable = 0;
  for (const ch of CHANNELS) {
    try {
      const msgs = await discord(`/channels/${ch.id}/messages?limit=50`);
      readable++;
      for (const m of msgs) {
        if (m.type !== 0 && m.type !== 19) continue;
        if (requireReaction && !(await approved(ch.id, m, publishers))) continue;
        const a = toAnnouncement(m, ch.label);
        if (a) items.push(a);
      }
    } catch (e) {
      console.error("Salon ignoré :", e.message);
    }
  }
  if (readable === 0) throw new Error("Aucun salon lisible : rien n'est envoyé.");

  items.sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
  const announcements = items.slice(0, MAX_ITEMS);
  const body = JSON.stringify({ updated: new Date().toISOString(), announcements }, null, 1);

  if (DRY_RUN) {
    writeFileSync("annonces.json", body);
    console.log(`Test : ${announcements.length} annonce(s) écrite(s) dans annonces.json (rien n'est envoyé).`);
    return;
  }

  const site = (process.env.SITE_URL || "https://rasiedrp.neocities.org").replace(/\/$/, "");
  try {
    const r = await fetch(`${site}/annonces.json?t=${Date.now()}`);
    if (r.ok) {
      const old = await r.json();
      if (JSON.stringify(old.announcements) === JSON.stringify(announcements)) {
        console.log("Aucun changement, rien à envoyer.");
        return;
      }
    }
  } catch {}

  if (!NEOCITIES_API_KEY) throw new Error("NEOCITIES_API_KEY manquant");
  const form = new FormData();
  form.append("annonces.json", new Blob([body], { type: "application/json" }), "annonces.json");
  const res = await fetch("https://neocities.org/api/upload", {
    method: "POST",
    headers: { Authorization: `Bearer ${NEOCITIES_API_KEY}` },
    body: form,
  });
  if (!res.ok) throw new Error(`Neocities ${res.status}`);
  console.log(`OK : ${announcements.length} annonce(s) publiée(s).`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error("Erreur :", e.message); process.exit(1); });
}
