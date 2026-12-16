import express from "express";
import cors from "cors";
import pino from "pino";
import QRCode from "qrcode";
import axios from "axios";
import * as baileys from "@whiskeysockets/baileys";
import { createClient } from "@supabase/supabase-js";
import { botState, handleCommand, OWNER_JID } from "./commands.js";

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
let isStarting = false;
let reconnectTimer = null;

const botSentIds = new Set();

async function sendBotMessage(jid, content, options = {}) {
  const sent = await sock.sendMessage(jid, content, options);
  if (sent?.key?.id) {
    botSentIds.add(sent.key.id);
    setTimeout(() => botSentIds.delete(sent.key.id), 60000);
  }
  return sent;
}

async function syncModeFromDb() {
  if (!supabase) return;
  try {
    const { data } = await supabase
      .from("bot_settings")
      .select("mode")
      .limit(1)
      .maybeSingle();
    if (data?.mode) botState.mode = data.mode;
  } catch {}
}

async function setBotModeInDb(newMode) {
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
  } catch {}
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
  } catch {}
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
  if (isStarting) return;
  isStarting = true;

  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }

  try {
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

    await syncModeFromDb();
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
      defaultQueryTimeoutMs: 60000,
      keepAliveIntervalMs: 25000
    });

    sock.ev.on("creds.update", async () => {
      await saveCreds();
      await saveSessionToSupabase();
    });

    // Anti-Call handler
    sock.ev.on("call", async (calls) => {
      if (!botState.anticall) return;
      for (const call of calls) {
        if (call.status === "offer") {
          await sock.rejectCall(call.id, call.from);
          await sendBotMessage(call.from, {
            text: "📵 *CLASSIC NEHY BOT:* Calls are automatically rejected."
          });
        }
      }
    });

    // Group Welcome & Goodbye handler
    sock.ev.on("group-participants.update", async ({ id, participants, action }) => {
      try {
        if (action === "add" && botState.welcomeGroups.has(id)) {
          for (const user of participants) {
            await sendBotMessage(id, {
              text: `👋 Welcome @${user.split("@")[0]} to the group!`,
              mentions: [user]
            });
          }
        } else if (action === "remove" && botState.goodbyeGroups.has(id)) {
          for (const user of participants) {
            await sendBotMessage(id, {
              text: `🚪 Goodbye @${user.split("@")[0]}!`,
              mentions: [user]
            });
          }
        }
      } catch {}
    });

    sock.ev.on("connection.update", async ({ connection, lastDisconnect, qr }) => {
      if (qr) latestQrDataUrl = await QRCode.toDataURL(qr);

      if (connection === "open") {
        botStatus = "Connected";
        latestQrDataUrl = null;
        await saveSessionToSupabase();
        console.log("CLASSIC NEHY BOT connected to WhatsApp!");

        if (!welcomeSent && sock.user?.id) {
          welcomeSent = true;
          const connectedJid = sock.user.id.split(":")[0] + "@s.whatsapp.net";
          await sendBotMessage(connectedJid, {
            text:
              `❄️🌹 *CLASSIC NEHY BOT IS ACTIVE!* 🌹❄️\n\n` +
              `• *Owner:* Dkt.Classic Nehy\n` +
              `• *Prefix:* ${botState.prefix}\n` +
              `• *Mode:* ${botState.mode.toUpperCase()}\n` +
              `• *AutoViewStatus:* ON ✅\n` +
              `• *AutoReactStatus:* ON ✅\n\n` +
              `Send *${botState.prefix}menu* to open all commands!`
          });
        }
      } else if (connection === "close") {
        botStatus = "Not connected";
        const statusCode = lastDisconnect?.error?.output?.statusCode;
        console.log("Disconnected with code:", statusCode);

        if (statusCode === DisconnectReason.loggedOut) {
          welcomeSent = false;
          fs.rmSync("./auth_info", { recursive: true, force: true });
          if (supabase) {
            await supabase.from("whatsapp_sessions").delete().neq("id", "");
          }
          sock = null;
        } else {
          // Auto-reconnect after 5 seconds on any temporary drop
          console.log("Reconnecting to WhatsApp in 5 seconds...");
          reconnectTimer = setTimeout(() => {
            startWhatsApp(false);
          }, 5000);
        }
      }
    });

    sock.ev.on("messages.upsert", async ({ messages, type }) => {
      if (type !== "notify") return;

      for (const msg of messages) {
        if (!msg.message) continue;
        if (botSentIds.has(msg.key.id)) continue;

        const chatJid = msg.key.remoteJid;

        // ==================== STATUS AUTO-VIEW & AUTO-REACT ====================
        if (chatJid === "status@broadcast") {
          const posterJid = msg.key.participant;
          if (!posterJid || msg.key.fromMe) continue;

          if (botState.autoviewstatus) {
            await sock.readMessages([msg.key]);
          }

          if (botState.autoreactstatus) {
            const statusEmojis = ["❤️", "🔥", "😍", "👏", "😂", "⚡", "💯", "🙌", "✨", "🥰"];
            const randomEmoji = statusEmojis[Math.floor(Math.random() * statusEmojis.length)];
            try {
              await sock.sendMessage(
                "status@broadcast",
                { react: { key: msg.key, text: randomEmoji } },
                { statusJidList: [posterJid] }
              );
            } catch {}
          }
          continue;
        }

        // Anti-Delete message cache & detection
        if (msg.message.protocolMessage?.type === 0 && botState.antidelete) {
          const deletedId = msg.message.protocolMessage.key?.id;
          const cached = botState.messageStore.get(deletedId);
          if (cached) {
            await sendBotMessage(OWNER_JID, {
              text:
                `🗑️ *ANTI-DELETE DETECTED*\n` +
                `• *From:* @${cached.sender.split("@")[0]}\n` +
                `• *Message:* ${cached.text}`,
              mentions: [cached.sender]
            });
          }
          continue;
        }

        const text = (
          msg.message.conversation ||
          msg.message.extendedTextMessage?.text ||
          msg.message.imageMessage?.caption ||
          msg.message.videoMessage?.caption ||
          ""
        ).trim();

        const isOwner = Boolean(msg.key.fromMe);
        const senderJid = msg.key.participant || chatJid;

        if (text && !isOwner) {
          botState.messageStore.set(msg.key.id, { sender: senderJid, text });
          if (botState.messageStore.size > 500) {
            const firstKey = botState.messageStore.keys().next().value;
            botState.messageStore.delete(firstKey);
          }
        }

        // Auto-React to incoming chat messages
        if (botState.autoreact && !isOwner) {
          const emojis = ["❤️", "🔥", "👍", "😂", "⚡"];
          const emoji = emojis[Math.floor(Math.random() * emojis.length)];
          await sock.sendMessage(chatJid, { react: { text: emoji, key: msg.key } });
        }

        // Group Anti-Link protection
        if (
          chatJid.endsWith("@g.us") &&
          botState.antilinkGroups.has(chatJid) &&
          !isOwner &&
          /https?:\/\/|chat\.whatsapp\.com/i.test(text)
        ) {
          await sock.sendMessage(chatJid, { delete: msg.key });
          await sendBotMessage(chatJid, {
            text: `⚠️ Links are not allowed here, @${senderJid.split("@")[0]}!`,
            mentions: [senderJid]
          });
          continue;
        }

        // Command handling
        if (text.startsWith(botState.prefix)) {
          if (botState.mode === "private" && !isOwner && !botState.sudoUsers.has(senderJid)) {
            continue;
          }

          if (botState.autotyping) {
            await sock.sendPresenceUpdate("composing", chatJid);
          } else if (botState.autorecording) {
            await sock.sendPresenceUpdate("recording", chatJid);
          }

          const withoutPrefix = text.slice(botState.prefix.length).trim();
          const parts = withoutPrefix.split(/\s+/);
          const command = (parts[0] || "").toLowerCase();
          const args = parts.slice(1);

          await handleCommand({
            sock,
            msg,
            command,
            args,
            fullText: text,
            isOwner,
            sendBotMessage,
            setBotModeInDb,
            logger
          });
          continue;
        }

        // AI Auto-Chatbot when enabled in private chats
        if (botState.chatbot && !isOwner && !chatJid.endsWith("@g.us") && text.length > 1) {
          try {
            const res = await axios.get(`https://pollinations.ai{encodeURIComponent(text)}`);
            await sendBotMessage(chatJid, { text: String(res.data) }, { quoted: msg });
          } catch {}
        }
      }
    });
  } finally {
    isStarting = false;
  }
}
app.use(express.static(process.cwd()));
// CLASSIC NEHY BOT Homepage
app.get("/", (req, res) => {
  res.sendFile("index.html", {
    root: process.cwd()
  });
});
app.get("/auth.html", (req, res) => {
  res.sendFile("auth.html", {
    root: process.cwd()
  });
});
app.get("/health", (req, res) => {
  res.status(200).json({
    status: "online",
    service: "CLASSIC NEHY BOT Backend",
    whatsapp: botStatus,
    mode: botState.mode,
    uptime: Math.floor(process.uptime()),
    supabaseConfigured: Boolean(supabase)
  });
});

app.get("/qr", async (req, res) => {
  if (botStatus === "Connected") return res.json({ status: "Connected" });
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
