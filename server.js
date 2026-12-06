import express from "express";
import cors from "cors";
import pino from "pino";
import QRCode from "qrcode";
import * as baileys from "@whiskeysockets/baileys";
import { createClient } from "@supabase/supabase-js";

const makeWASocket = baileys.default || baileys.makeWASocket;
const {
  DisconnectReason,
  useMultiFileAuthState,
  Browsers,
  fetchLatestBaileysVersion
} = baileys;

const app = express();
app.use(cors());
app.use(express.json());

const PORT = process.env.PORT || 3000;
const SUPABASE_URL = process.env.SUPABASE_URL || "";
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "";

const supabase =
  SUPABASE_URL && SUPABASE_KEY
    ? createClient(SUPABASE_URL, SUPABASE_KEY)
    : null;

const logger = pino({ level: "silent" });
let sock = null;
let botStatus = "Not connected";
let latestQrDataUrl = null;
let welcomeSent = false;

// Track bot's own sent message IDs so it never replies to itself in a loop
const botSentIds = new Set();

async function sendBotMessage(jid, content) {
  const sent = await sock.sendMessage(jid, content);
  if (sent?.key?.id) {
    botSentIds.add(sent.key.id);
    setTimeout(() => botSentIds.delete(sent.key.id), 60000);
  }
  return sent;
}

async function getBotMode() {
  if (!supabase) return "private";
  try {
    const { data } = await supabase
      .from("bot_settings")
      .select("mode")
      .limit(1)
      .maybeSingle();
    return data?.mode || "private";
  } catch {
    return "private";
  }
}

async function setBotMode(newMode) {
  if (!supabase) return;
  try {
    const { data: existing } = await supabase
      .from("bot_settings")
      .select("id")
      .limit(1)
      .maybeSingle();
    if (existing) {
      await supabase
        .from("bot_settings")
        .update({ mode: newMode })
        .eq("id", existing.id);
    }
  } catch (e) {
    console.error("Failed to update mode:", e.message);
  }
}

async function saveSessionToSupabase() {
  if (!supabase) return;
  try {
    const fs = await import("fs");
    if (!fs.existsSync("./auth_info/creds.json")) return;
    const raw = fs.readFileSync("./auth_info/creds.json", "utf-8");
    await supabase.from("whatsapp_sessions").upsert({
      id: "creds",
      data: JSON.parse(raw),
      updated_at: new Date().toISOString()
    });
  } catch (e) {
    console.error("Failed to backup creds to Supabase:", e.message);
  }
}

async function restoreSessionFromSupabase() {
  if (!supabase) return false;
  try {
    const fs = await import("fs");
    const { data } = await supabase
      .from("whatsapp_sessions")
      .select("data")
      .eq("id", "creds")
      .maybeSingle();
    if (!data?.data) return false;
    fs.mkdirSync("./auth_info", { recursive: true });
    fs.writeFileSync("./auth_info/creds.json", JSON.stringify(data.data));
    return true;
  } catch {
    return false;
  }
}

async function startWhatsApp(resetSession = false) {
  if (sock) {
    try {
      sock.ev.removeAllListeners();
      sock.end(undefined);
    } catch {}
    sock = null;
  }

  const fs = await import("fs");
  if (resetSession) {
    welcomeSent = false;
    fs.rmSync("./auth_info", { recursive: true, force: true });
    if (supabase) {
      await supabase.from("whatsapp_sessions").delete().neq("id", "");
    }
  }

  const { state, saveCreds } = await useMultiFileAuthState("./auth_info");
  const { version } = await fetchLatestBaileysVersion();

  sock = makeWASocket({
    version,
    auth: state,
    logger,
    browser: Browsers.ubuntu("Chrome"),
    printQRInTerminal: false,
    syncFullHistory: false,
    connectTimeoutMs: 60000,
    defaultQueryTimeoutMs: 60000
  });

  sock.ev.on("creds.update", async () => {
    await saveCreds();
    await saveSessionToSupabase();
  });

  sock.ev.on("connection.update", async ({ connection, lastDisconnect, qr }) => {
    if (qr) {
      latestQrDataUrl = await QRCode.toDataURL(qr);
    }

    if (connection === "open") {
      botStatus = "Connected";
      latestQrDataUrl = null;
      await saveSessionToSupabase();
      console.log("CLASSIC NEHY BOT connected to WhatsApp!");

      // Send a message to your own WhatsApp number confirming the bot is active
      if (!welcomeSent && sock.user?.id) {
        welcomeSent = true;
        const ownerJid = sock.user.id.split(":")[0] + "@s.whatsapp.net";
        const mode = await getBotMode();
        await sendBotMessage(ownerJid, {
          text:
            `✅ *CLASSIC NEHY BOT IS ACTIVE!*\n\n` +
            `• *Owner:* Classic Nehy\n` +
            `• *Prefix:* .\n` +
            `• *Mode:* ${mode.toUpperCase()}\n\n` +
            `Send *.menu* here anytime to view commands and control your bot directly from WhatsApp.`
        });
      }
    } else if (connection === "close") {
      botStatus = "Not connected";
      const statusCode = lastDisconnect?.error?.output?.statusCode;
      console.log("Closed with code:", statusCode);

      if (statusCode === DisconnectReason.loggedOut) {
        welcomeSent = false;
        fs.rmSync("./auth_info", { recursive: true, force: true });
        if (supabase) {
          await supabase.from("whatsapp_sessions").delete().neq("id", "");
        }
        sock = null;
      } else if (statusCode === DisconnectReason.restartRequired) {
        startWhatsApp(false);
      }
    }
  });

  sock.ev.on("messages.upsert", async ({ messages, type }) => {
    if (type !== "notify") return;

    for (const msg of messages) {
      if (!msg.message) continue;
      // Ignore messages sent by the bot itself to prevent infinite loops
      if (botSentIds.has(msg.key.id)) continue;

      const text = (
        msg.message.conversation ||
        msg.message.extendedTextMessage?.text ||
        ""
      ).trim();

      if (!text.startsWith(".")) continue;

      const isOwner = Boolean(msg.key.fromMe);
      const mode = await getBotMode();

      // In Private mode, only respond to the owner (your own number)
      if (mode === "private" && !isOwner) continue;

      const command = text.slice(1).split(" ")[0].toLowerCase();
      const chatJid = msg.key.remoteJid;

      if (command === "ping") {
        await sendBotMessage(chatJid, {
          text: `🏓 *Pong!* CLASSIC NEHY BOT is online.\nMode: *${mode.toUpperCase()}*`
        });
      } else if (command === "menu" || command === "help") {
        await sendBotMessage(chatJid, {
          text:
            `🤖 *CLASSIC NEHY BOT MENU*\n\n` +
            `• *.ping* — Check bot response\n` +
            `• *.status* — View current mode & uptime\n` +
            `• *.public* — Allow everyone to use commands (Owner)\n` +
            `• *.private* — Restrict commands to owner only (Owner)\n` +
            `• *.menu* — Show this command list`
        });
      } else if (command === "status") {
        const uptimeSec = Math.floor(process.uptime());
        await sendBotMessage(chatJid, {
          text:
            `📊 *BOT STATUS*\n` +
            `• *State:* Online ✅\n` +
            `• *Mode:* ${mode.toUpperCase()}\n` +
            `• *Uptime:* ${uptimeSec}s`
        });
      } else if (command === "public" && isOwner) {
        await setBotMode("public");
        await sendBotMessage(chatJid, {
          text: "🌍 Bot mode switched to *PUBLIC*. Anyone can now use commands."
        });
      } else if (command === "private" && isOwner) {
        await setBotMode("private");
        await sendBotMessage(chatJid, {
          text: "🔒 Bot mode switched to *PRIVATE*. Only you can use commands."
        });
      }
    }
  });
}

app.get("/health", (req, res) => {
  res.status(200).json({
    status: "online",
    service: "CLASSIC NEHY BOT Backend",
    whatsapp: botStatus,
    supabaseConfigured: Boolean(supabase)
  });
});

app.get("/qr", async (req, res) => {
  if (botStatus === "Connected") {
    return res.json({ status: "Connected" });
  }
  if (!sock) {
    await startWhatsApp(true);
    await new Promise((r) => setTimeout(r, 2500));
  }
  res.json({ status: botStatus, qr: latestQrDataUrl });
});

app.post("/pair", async (req, res) => {
  const { phoneNumber } = req.body;
  if (!phoneNumber) {
    return res.status(400).json({ error: "Phone number with country code is required" });
  }

  try {
    botStatus = "Pairing...";
    await startWhatsApp(true);
    const cleanNumber = phoneNumber.replace(/[^0-9]/g, "");
    await new Promise((resolve) => setTimeout(resolve, 3500));
    const code = await sock.requestPairingCode(cleanNumber);
    res.status(200).json({ pairingCode: code, qr: latestQrDataUrl });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.listen(PORT, "0.0.0.0", async () => {
  console.log(`Backend running on port ${PORT}`);
  const restored = await restoreSessionFromSupabase();
  if (restored) startWhatsApp(false);
});
