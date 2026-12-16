
import express from "express";
import cors from "cors";
import pino from "pino";
import QRCode from "qrcode";
import axios from "axios";
import fs from "fs";
import path from "path";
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
app.use(express.json({ limit: "1mb" }));

const PORT = process.env.PORT || 3000;

const SUPABASE_URL = process.env.SUPABASE_URL || "";
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "";

const supabase =
  SUPABASE_URL && SUPABASE_KEY
    ? createClient(SUPABASE_URL, SUPABASE_KEY)
    : null;

const AUTH_SESSION_ID = "classic-nehy-main";
const AUTH_DIR = path.join(process.cwd(), "auth_info");
const PUBLIC_DIR = path.join(process.cwd(), "public");

const logger = pino({ level: "silent" });

let sock = null;
let botStatus = "Not connected";
let latestQrDataUrl = null;
let welcomeSent = false;
let isStarting = false;
let reconnectTimer = null;
let reconnectAttempts = 0;

const botSentIds = new Set();

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function sendBotMessage(jid, content, options = {}) {
  if (!sock) throw new Error("WhatsApp is not connected.");

  const sent = await sock.sendMessage(jid, content, options);

  if (sent?.key?.id) {
    botSentIds.add(sent.key.id);
    setTimeout(() => botSentIds.delete(sent.key.id), 60000);
  }

  return sent;
}

// --------------------------------------------------
// SUPABASE SETTINGS
// --------------------------------------------------

async function syncModeFromDb() {
  if (!supabase) return;

  try {
    const { data, error } = await supabase
      .from("bot_settings")
      .select("mode")
      .limit(1)
      .maybeSingle();

    if (error) throw error;

    if (data?.mode) botState.mode = data.mode;
  } catch (error) {
    console.error("Mode restore failed:", error.message);
  }
}

async function setBotModeInDb(newMode) {
  if (!supabase) return;

  try {
    const { data: existing, error: readError } = await supabase
      .from("bot_settings")
      .select("id")
      .limit(1)
      .maybeSingle();

    if (readError) throw readError;

    if (existing) {
      const { error } = await supabase
        .from("bot_settings")
        .update({ mode: newMode })
        .eq("id", existing.id);

      if (error) throw error;
    }
  } catch (error) {
    console.error("Mode save failed:", error.message);
  }
}

// --------------------------------------------------
// BAILEYS AUTHENTICATION BACKUP
// --------------------------------------------------

async function saveSessionToSupabase(state) {
  if (!supabase || !state) return;

  try {
    const records = [
      {
        session_id: AUTH_SESSION_ID,
        key: "creds",
        value: state.creds
      }
    ];

    for (const [key, value] of Object.entries(state.keys)) {
      records.push({
        session_id: AUTH_SESSION_ID,
        key: `key:${key}`,
        value
      });
    }

    const { error } = await supabase
      .from("baileys_auth")
      .upsert(records, {
        onConflict: "session_id,key"
      });

    if (error) throw error;

    console.log("WhatsApp authentication backed up.");
  } catch (error) {
    console.error("Authentication backup failed:", error.message);
  }
}

async function restoreSessionFromSupabase() {
  if (!supabase) {
    console.error("Supabase is not configured.");
    return false;
  }

  try {
    const { data, error } = await supabase
      .from("baileys_auth")
      .select("key,value")
      .eq("session_id", AUTH_SESSION_ID);

    if (error) throw error;

    if (!data?.length) {
      console.log("No saved WhatsApp session found.");
      return false;
    }

    const creds = data.find(item => item.key === "creds");

    if (!creds) {
      console.log("Saved session has no credentials.");
      return false;
    }

    fs.mkdirSync(AUTH_DIR, { recursive: true });

    // Restore credentials.
    fs.writeFileSync(
      path.join(AUTH_DIR, "creds.json"),
      JSON.stringify(creds.value)
    );

    // Restore multi-file key records.
    for (const item of data) {
      if (!item.key.startsWith("key:")) continue;

      const keyName = item.key.slice(4);

      // Baileys multi-file auth stores key files by category.
      fs.mkdirSync(path.join(AUTH_DIR, "keys"), {
        recursive: true
      });

      fs.writeFileSync(
        path.join(AUTH_DIR, "keys", `${keyName}.json`),
        JSON.stringify(item.value)
      );
    }

    console.log("WhatsApp session restored.");
    return true;
  } catch (error) {
    console.error("Session restoration failed:", error.message);
    return false;
  }
}

// --------------------------------------------------
// WHATSAPP CONNECTION
// --------------------------------------------------

async function scheduleReconnect() {
  if (reconnectTimer) return;

  reconnectAttempts++;

  const wait = Math.min(
    5000 * reconnectAttempts,
    60000
  );

  console.log(`Reconnecting in ${wait / 1000} seconds...`);

  reconnectTimer = setTimeout(async () => {
    reconnectTimer = null;
    await startWhatsApp(false);
  }, wait);
}

async function startWhatsApp(resetSession = false) {
  if (isStarting) return;

  isStarting = true;

  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }

  try {
    // Never reset an existing session during ordinary startup.
    if (resetSession) {
      botStatus = "Pairing requested";
      welcomeSent = false;
      fs.rmSync(AUTH_DIR, {
        recursive: true,
        force: true
      });
    }

    if (sock) {
      try {
        sock.ev.removeAllListeners();
        sock.end(undefined);
      } catch {}

      sock = null;
    }

    await syncModeFromDb();

    fs.mkdirSync(AUTH_DIR, { recursive: true });

    const { state, saveCreds } =
      await useMultiFileAuthState(AUTH_DIR);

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

    // Save the complete state after credentials updates.
    sock.ev.on("creds.update", async () => {
      await saveCreds();

      // Re-read the complete state after saving.
      const { state: currentState } =
        await useMultiFileAuthState(AUTH_DIR);

      await saveSessionToSupabase(currentState);
    });

    // Save after receiving or updating encryption keys.
    sock.ev.on("keys.update", async () => {
      const { state: currentState } =
        await useMultiFileAuthState(AUTH_DIR);

      await saveSessionToSupabase(currentState);
    });

    // ------------------------------------------------
    // ANTI-CALL
    // ------------------------------------------------

    sock.ev.on("call", async calls => {
      if (!botState.anticall) return;

      for (const call of calls) {
        if (call.status === "offer") {
          try {
            await sock.rejectCall(call.id, call.from);

            await sendBotMessage(call.from, {
              text:
                "📵 *CLASSIC NEHY BOT:* Calls are automatically rejected."
            });
          } catch {}
        }
      }
    });

    // ------------------------------------------------
    // GROUP WELCOME AND GOODBYE
    // ------------------------------------------------

    sock.ev.on(
      "group-participants.update",
      async ({ id, participants, action }) => {
        try {
          if (
            action === "add" &&
            botState.welcomeGroups.has(id)
          ) {
            for (const user of participants) {
              await sendBotMessage(id, {
                text: `👋 Welcome @${user.split("@")[0]} to the group!`,
                mentions: [user]
              });
            }
          }

          if (
            action === "remove" &&
            botState.goodbyeGroups.has(id)
          ) {
            for (const user of participants) {
              await sendBotMessage(id, {
                text: `🚪 Goodbye @${user.split("@")[0]}!`,
                mentions: [user]
              });
            }
          }
        } catch {}
      }
    );

    // ------------------------------------------------
    // CONNECTION EVENTS
    // ------------------------------------------------

    sock.ev.on(
      "connection.update",
      async ({ connection, lastDisconnect, qr }) => {
        if (qr) {
          latestQrDataUrl = await QRCode.toDataURL(qr);
          botStatus = "Waiting for QR scan";
        }

        if (connection === "open") {
          botStatus = "Connected";
          latestQrDataUrl = null;
          reconnectAttempts = 0;

          const { state: currentState } =
            await useMultiFileAuthState(AUTH_DIR);

          await saveSessionToSupabase(currentState);

          console.log("CLASSIC NEHY BOT connected!");

          if (!welcomeSent && sock?.user?.id) {
            welcomeSent = true;

            const connectedJid =
              sock.user.id.split(":")[0] +
              "@s.whatsapp.net";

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
        }

        if (connection === "close") {
          botStatus = "Not connected";

          const statusCode =
            lastDisconnect?.error?.output?.statusCode;

          console.log("WhatsApp disconnected:", statusCode);

          if (statusCode === DisconnectReason.loggedOut) {
            console.log(
              "WhatsApp logged out. Existing database backup retained."
            );

            sock = null;
            latestQrDataUrl = null;
            welcomeSent = false;
            return;
          }

          sock = null;
          await scheduleReconnect();
        }
      }
    );

    // ------------------------------------------------
    // INCOMING MESSAGES
    // ------------------------------------------------

    sock.ev.on(
      "messages.upsert",
      async ({ messages, type }) => {
        if (type !== "notify") return;

        for (const msg of messages) {
          try {
            if (!msg.message) continue;
            if (botSentIds.has(msg.key.id)) continue;

            const chatJid = msg.key.remoteJid;

            if (chatJid === "status@broadcast") {
              const posterJid = msg.key.participant;

              if (!posterJid || msg.key.fromMe) continue;

              if (botState.autoviewstatus) {
                await sock.readMessages([msg.key]);
              }

              if (botState.autoreactstatus) {
                const emojis = [
                  "❤️", "🔥", "😍", "👏", "😂",
                  "⚡", "💯", "🙌", "✨", "🥰"
                ];

                const emoji =
                  emojis[Math.floor(Math.random() * emojis.length)];

                try {
                  await sock.sendMessage(
                    "status@broadcast",
                    {
                      react: {
                        key: msg.key,
                        text: emoji
                      }
                    },
                    {
                      statusJidList: [posterJid]
                    }
                  );
                } catch {}
              }

              continue;
            }

            if (
              msg.message.protocolMessage?.type === 0 &&
              botState.antidelete
            ) {
              const deletedId =
                msg.message.protocolMessage.key?.id;

              const cached =
                botState.messageStore.get(deletedId);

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
            const senderJid =
              msg.key.participant || chatJid;

            if (text && !isOwner) {
              botState.messageStore.set(
                msg.key.id,
                {
                  sender: senderJid,
                  text
                }
              );

              if (botState.messageStore.size > 500) {
                const firstKey =
                  botState.messageStore.keys().next().value;

                botState.messageStore.delete(firstKey);
              }
            }

            if (botState.autoreact && !isOwner) {
              const emojis = [
                "❤️", "🔥", "👍", "😂", "⚡"
              ];

              const emoji =
                emojis[Math.floor(Math.random() * emojis.length)];

              await sock.sendMessage(chatJid, {
                react: {
                  text: emoji,
                  key: msg.key
                }
              });
            }

            if (
              chatJid.endsWith("@g.us") &&
              botState.antilinkGroups.has(chatJid) &&
              !isOwner &&
              /https?:\/\/|chat\.whatsapp\.com/i.test(text)
            ) {
              await sock.sendMessage(chatJid, {
                delete: msg.key
              });

              await sendBotMessage(chatJid, {
                text:
                  `⚠️ Links are not allowed here, @${senderJid.split("@")[0]}!`,
                mentions: [senderJid]
              });

              continue;
            }

            if (text.startsWith(botState.prefix)) {
              if (
                botState.mode === "private" &&
                !isOwner &&
                !botState.sudoUsers.has(senderJid)
              ) {
                continue;
              }

              if (botState.autotyping) {
                await sock.sendPresenceUpdate(
                  "composing",
                  chatJid
                );
              } else if (botState.autorecording) {
                await sock.sendPresenceUpdate(
                  "recording",
                  chatJid
                );
              }

              const withoutPrefix =
                text.slice(botState.prefix.length).trim();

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

            // AI AUTO CHATBOT
            if (
              botState.chatbot &&
              !isOwner &&
              !chatJid.endsWith("@g.us") &&
              text.length > 1
            ) {
              try {
                const url =
                  `https://text.pollinations.ai/${encodeURIComponent(text)}`;

                const response = await axios.get(url, {
                  timeout: 30000
                });

                await sendBotMessage(
                  chatJid,
                  { text: String(response.data) },
                  { quoted: msg }
                );
              } catch (error) {
                console.error("AI chatbot error:", error.message);
              }
            }
          } catch (error) {
            console.error("Message processing error:", error.message);
          }
        }
      }
    );
  } catch (error) {
    console.error("WhatsApp startup failed:", error);

    botStatus = "Startup failed";
    sock = null;

    await scheduleReconnect();
  } finally {
    isStarting = false;
  }
}

// --------------------------------------------------
// PUBLIC WEBSITE FILES
// --------------------------------------------------

// Serve only the public directory, never the entire project root.
app.use(express.static(PUBLIC_DIR));

app.get("/", (req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, "index.html"));
});

app.get("/auth.html", (req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, "auth.html"));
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

// --------------------------------------------------
// QR ENDPOINT
// --------------------------------------------------

app.get("/qr", async (req, res) => {
  if (botStatus === "Connected") {
    return res.json({ status: "Connected" });
  }

  if (!sock && !isStarting) {
    await startWhatsApp(false);
    await delay(2500);
  }

  res.json({
    status: botStatus,
    qr: latestQrDataUrl
  });
});

// --------------------------------------------------
// PAIRING ENDPOINT
// --------------------------------------------------

app.post("/pair", async (req, res) => {
  const { phoneNumber } = req.body;

  if (!phoneNumber) {
    return res.status(400).json({
      error: "Phone number with country code is required"
    });
  }

  if (botStatus === "Connected") {
    return res.status(409).json({
      error: "WhatsApp is already connected."
    });
  }

  try {
    if (!sock && !isStarting) {
      await startWhatsApp(false);
    }

    await delay(3500);

    if (!sock) {
      return res.status(503).json({
        error: "WhatsApp connection is not ready. Try again shortly."
      });
    }

    const cleanNumber =
      String(phoneNumber).replace(/[^0-9]/g, "");

    const code =
      await sock.requestPairingCode(cleanNumber);

    res.status(200).json({
      pairingCode: code,
      qr: latestQrDataUrl
    });
  } catch (error) {
    res.status(500).json({
      error: error.message
    });
  }
});

// --------------------------------------------------
// START SERVER
// --------------------------------------------------

app.listen(PORT, "0.0.0.0", async () => {
  console.log(`Backend running on port ${PORT}`);

  if (!supabase) {
    console.error("Supabase environment variables are missing.");
    return;
  }

  const restored = await restoreSessionFromSupabase();

  if (restored) {
    await startWhatsApp(false);
  } else {
    console.log(
      "No usable saved session. Waiting for manual pairing."
    );
  }
});
