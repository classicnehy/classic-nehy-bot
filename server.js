
import express from "express";
import cors from "cors";
import pino from "pino";
import QRCode from "qrcode";
import path from "path";
import * as baileys from "@whiskeysockets/baileys";
import { createClient } from "@supabase/supabase-js";

import {
  createBotState,
  handleCommand,
  OWNER_JID
} from "./commands.js";

import {
  useSupabaseAuthState,
  clearSupabaseAuthState
} from "./supabaseAuth.js";

const makeWASocket =
  baileys.default || baileys.makeWASocket;

const {
  DisconnectReason,
  Browsers,
  fetchLatestBaileysVersion
} = baileys;

const app = express();
app.use(cors());
app.use(express.json({ limit: "1mb" }));

const PORT = process.env.PORT || 3000;
const ROOT_DIR = process.cwd();

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_KEY =
  process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!SUPABASE_URL || !SUPABASE_KEY) {
  throw new Error("Missing Supabase environment variables.");
}

const supabase = createClient(
  SUPABASE_URL,
  SUPABASE_KEY
);

const logger = pino({ level: "silent" });

const sessions = new Map();

const SLOT_LIMIT = Math.max(
  1,
  Number.parseInt(process.env.BOT_SLOT_LIMIT || "5", 10) || 5
);

const delay = ms =>
  new Promise(resolve => setTimeout(resolve, ms));

function getSessionId(userId) {
  return `user-${userId}`;
}

function createSession(userId) {
  return {
    userId,
    sessionId: getSessionId(userId),
    sock: null,
    state: createBotState(),
    status: "Not connected",
    connection: "close",
    registered: false,
    qr: null,
    pairing: false,
    starting: false,
    reconnectTimer: null,
    reconnectAttempts: 0,
    welcomeSent: false,
    botSentIds: new Set(),
    generation: 0
  };
}

function getOrCreateSession(userId) {
  if (!sessions.has(userId)) {
    sessions.set(userId, createSession(userId));
  }

  return sessions.get(userId);
}

async function authenticate(req, res, next) {
  try {
    const header = req.headers.authorization || "";
    const token = header.startsWith("Bearer ")
      ? header.slice(7).trim()
      : "";

    if (!token) {
      return res.status(401).json({
        error: "Authentication required."
      });
    }

    const { data, error } =
      await supabase.auth.getUser(token);

    if (error || !data?.user?.id) {
      return res.status(401).json({
        error: "Your login session is invalid. Please log in again."
      });
    }

    req.user = data.user;
    req.botSession = getOrCreateSession(data.user.id);

    next();
  } catch (error) {
    console.error("Authentication error:", error.message);

    return res.status(401).json({
      error: "Authentication failed."
    });
  }
}

async function getUserSettings(userId) {
  const { data, error } = await supabase
    .from("bot_settings")
    .select("*")
    .eq("user_id", userId)
    .maybeSingle();

  if (error) throw error;

  return data;
}

async function saveUserSettings(userId, values) {
  const { error } = await supabase
    .from("bot_settings")
    .upsert(
      {
        user_id: userId,
        ...values
      },
      { onConflict: "user_id" }
    );

  if (error) throw error;
}

async function syncSettings(session) {
  const settings = await getUserSettings(session.userId);

  if (!settings) return;

  const state = session.state;

  for (const key of [
    "mode",
    "prefix",
    "anticall",
    "antidelete",
    "antilink",
    "welcome",
    "goodbye"
  ]) {
    if (settings[key] !== undefined && settings[key] !== null) {
      if (key === "antilink") {
        state.antilinkEnabled = Boolean(settings[key]);
      } else if (key === "welcome") {
        state.welcomeEnabled = Boolean(settings[key]);
      } else if (key === "goodbye") {
        state.goodbyeEnabled = Boolean(settings[key]);
      } else {
        state[key] = settings[key];
      }
    }
  }
}

async function sendBotMessage(session, jid, content, options = {}) {
  if (!session.sock || session.status !== "Connected") {
    throw new Error("WhatsApp is not connected.");
  }

  const sent = await session.sock.sendMessage(
    jid,
    content,
    options
  );

  if (sent?.key?.id) {
    session.botSentIds.add(sent.key.id);

    setTimeout(() => {
      session.botSentIds.delete(sent.key.id);
    }, 60000);
  }

  return sent;
}

function sessionStats() {
  let connected = 0;

  for (const session of sessions.values()) {
    if (session.status === "Connected") connected++;
  }

  return {
    botsPaired: connected,
    servers: 1,
    availableSlots: Math.max(0, SLOT_LIMIT - connected),
    slotLimit: SLOT_LIMIT
  };
}

async function scheduleReconnect(session) {
  if (session.reconnectTimer) return;

  session.reconnectAttempts++;

  const wait = Math.min(
    5000 * session.reconnectAttempts,
    60000
  );

  session.reconnectTimer = setTimeout(async () => {
    session.reconnectTimer = null;

    await startWhatsApp(session);
  }, wait);
}

async function startWhatsApp(session) {
  if (session.starting || session.status === "Connected") {
    return;
  }

  if (
    !session.sock &&
    session.status !== "Connected" &&
    sessionStats().botsPaired >= SLOT_LIMIT
  ) {
    session.status = "Server capacity reached";
    return;
  }

  session.starting = true;

  if (session.reconnectTimer) {
    clearTimeout(session.reconnectTimer);
    session.reconnectTimer = null;
  }

  const generation = ++session.generation;

  try {
    await syncSettings(session);

    const { state, saveCreds } =
      await useSupabaseAuthState(session.sessionId);

    session.registered = Boolean(state.creds?.registered);

    const { version } = await fetchLatestBaileysVersion();

    const socket = makeWASocket({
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

    session.sock = socket;

    socket.ev.on("creds.update", async () => {
      try {
        await saveCreds();
        session.registered = Boolean(state.creds?.registered);
      } catch (error) {
        console.error("Credential save failed:", error.message);
      }
    });

    socket.ev.on("call", async calls => {
      if (!session.state.anticall) return;

      for (const call of calls) {
        if (call.status !== "offer") continue;

        try {
          await socket.rejectCall(call.id, call.from);

          await sendBotMessage(
            session,
            call.from,
            {
              text: "📵 Calls are automatically rejected."
            }
          );
        } catch {}
      }
    });

    socket.ev.on(
      "group-participants.update",
      async ({ id, participants, action }) => {
        try {
          if (
            action === "add" &&
            session.state.welcomeGroups.has(id)
          ) {
            for (const user of participants) {
              await sendBotMessage(session, id, {
                text: `👋 Welcome @${user.split("@")[0]}!`,
                mentions: [user]
              });
            }
          }

          if (
            action === "remove" &&
            session.state.goodbyeGroups.has(id)
          ) {
            for (const user of participants) {
              await sendBotMessage(session, id, {
                text: `🚪 Goodbye @${user.split("@")[0]}!`,
                mentions: [user]
              });
            }
          }
        } catch {}
      }
    );

    socket.ev.on(
      "connection.update",
      async ({ connection, lastDisconnect, qr }) => {
        if (session.generation !== generation) return;

        if (connection) session.connection = connection;

        if (qr) {
          try {
            session.qr = await QRCode.toDataURL(qr);
            session.status = "Waiting for QR scan";
          } catch (error) {
            console.error("QR generation failed:", error.message);
          }
        }

        if (connection === "open") {
          session.status = "Connected";
          session.connection = "open";
          session.qr = null;
          session.reconnectAttempts = 0;
          session.pairing = false;

          console.log("Customer WhatsApp connected:", session.userId);

          if (!session.welcomeSent && socket.user?.id) {
            session.welcomeSent = true;

            const jid =
              socket.user.id.split(":")[0] +
              "@s.whatsapp.net";

            try {
              await sendBotMessage(session, jid, {
                text:
                  `❄️🌹 *CLASSIC NEHY BOT IS ACTIVE!* 🌹❄️\n\n` +
                  `Prefix: ${session.state.prefix}\n` +
                  `Mode: ${String(session.state.mode).toUpperCase()}\n\n` +
                  `Send ${session.state.prefix}menu to view commands.`
              });
            } catch {}
          }
        }

        if (connection === "close") {
          session.status = "Not connected";
          session.connection = "close";
          session.qr = null;
          session.welcomeSent = false;
          session.pairing = false;

          const code =
            lastDisconnect?.error?.output?.statusCode;

          if (session.sock === socket) {
            session.sock = null;
          }

          if (code === DisconnectReason.loggedOut) {
            session.registered = false;
            console.log("Customer logged out:", session.userId);
            return;
          }

          await scheduleReconnect(session);
        }
      }
    );

    socket.ev.on("messages.upsert", async ({ messages, type }) => {
      if (type !== "notify") return;

      for (const msg of messages) {
        try {
          if (!msg.message) continue;

          if (session.botSentIds.has(msg.key.id)) continue;

          const chatJid = msg.key.remoteJid;
          const state = session.state;

          if (chatJid === "status@broadcast") {
            const posterJid = msg.key.participant;

            if (!posterJid || msg.key.fromMe) continue;

            if (state.autoviewstatus) {
              await socket.readMessages([msg.key]);
            }

            if (state.autoreactstatus) {
              const emojis = ["❤️", "🔥", "😍", "👏", "😂", "⚡", "💯", "🙌"];
              const emoji = emojis[Math.floor(Math.random() * emojis.length)];

              try {
                await socket.sendMessage(
                  "status@broadcast",
                  {
                    react: {
                      key: msg.key,
                      text: emoji
                    }
                  },
                  { statusJidList: [posterJid] }
                );
              } catch {}
            }

            continue;
          }

          if (
            msg.message.protocolMessage?.type === 0 &&
            state.antidelete
          ) {
            const deletedId =
              msg.message.protocolMessage.key?.id;

            const cached = state.messageStore.get(deletedId);

            if (cached) {
              const ownerJid =
                socket.user?.id?.split(":")[0] + "@s.whatsapp.net";

              await sendBotMessage(session, ownerJid, {
                text:
                  `🗑️ *ANTI-DELETE DETECTED*\n` +
                  `From: ${cached.sender}\n` +
                  `Message: ${cached.text}`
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
            state.messageStore.set(msg.key.id, {
              sender: senderJid,
              text
            });

            if (state.messageStore.size > 500) {
              const first = state.messageStore.keys().next().value;
              state.messageStore.delete(first);
            }
          }

          if (state.autoreact && !isOwner) {
            const emojis = ["❤️", "🔥", "👍", "😂", "⚡"];
            const emoji = emojis[Math.floor(Math.random() * emojis.length)];

            await socket.sendMessage(chatJid, {
              react: {
                text: emoji,
                key: msg.key
              }
            });
          }

          if (
            chatJid.endsWith("@g.us") &&
            state.antilinkGroups.has(chatJid) &&
            !isOwner &&
            /https?:\/\/|chat\.whatsapp\.com/i.test(text)
          ) {
            await socket.sendMessage(chatJid, {
              delete: msg.key
            });

            await sendBotMessage(session, chatJid, {
              text: `⚠️ Links are not allowed here, @${senderJid.split("@")[0]}!`,
              mentions: [senderJid]
            });

            continue;
          }

          if (text.startsWith(state.prefix)) {
            if (
              state.mode === "private" &&
              !isOwner &&
              !state.sudoUsers.has(senderJid)
            ) continue;

            if (state.autotyping) {
              await socket.sendPresenceUpdate("composing", chatJid);
            } else if (state.autorecording) {
              await socket.sendPresenceUpdate("recording", chatJid);
            }

            const parts = text
              .slice(state.prefix.length)
              .trim()
              .split(/\s+/);

            const command = (parts[0] || "").toLowerCase();
            const args = parts.slice(1);

            await handleCommand({
              sock: socket,
              msg,
              command,
              args,
              fullText: text,
              isOwner,
              botState: state,
              ownerJid: socket.user?.id?.split(":")[0] + "@s.whatsapp.net",
              sendBotMessage: (jid, content, options) =>
                sendBotMessage(session, jid, content, options),
              setBotModeInDb: async newMode => {
                state.mode = newMode;
                await saveUserSettings(session.userId, {
                  mode: newMode
                });
              },
              logger
            });

            continue;
          }

          if (
            state.chatbot &&
            !isOwner &&
            !chatJid.endsWith("@g.us") &&
            text.length > 1
          ) {
            try {
              const response = await fetch(
                `https://text.pollinations.ai/${encodeURIComponent(text)}`
              );

              if (!response.ok) throw new Error("AI service unavailable");

              const answer = await response.text();

              await sendBotMessage(session, chatJid, {
                text: answer
              }, { quoted: msg });
            } catch (error) {
              console.error("AI chatbot error:", error.message);
            }
          }
        } catch (error) {
          console.error("Message processing error:", error.message);
        }
      }
    });

  } catch (error) {
    console.error("WhatsApp startup failed:", error.message);

    session.status = "Startup failed";
    session.connection = "close";
    session.sock = null;

    await scheduleReconnect(session);
  } finally {
    session.starting = false;
  }
}

// Website files
for (const file of [
  "index.html",
  "auth.html",
  "dashboard.html",
  "config.js",
  "app.js",
  "google525657d28cde1cea.html"
]) {
  app.get(`/${file}`, (req, res) => {
    res.sendFile(path.join(ROOT_DIR, file));
  });
}

app.get("/", (req, res) => {
  res.sendFile(path.join(ROOT_DIR, "index.html"));
});

// Public health endpoint
app.get("/health", (req, res) => {
  res.json({
    status: "online",
    service: "CLASSIC NEHY BOT Backend",
    uptime: Math.floor(process.uptime()),
    supabaseConfigured: true,
    stats: sessionStats()
  });
});

// User-specific WhatsApp status
app.get("/api/whatsapp/status", authenticate, (req, res) => {
  const session = req.botSession;

  res.json({
    status: session.status,
    connection: session.connection,
    registered: session.registered,
    mode: session.state.mode,
    qr: session.qr,
    stats: sessionStats()
  });
});

// User-specific QR
app.get("/api/whatsapp/qr", authenticate, async (req, res) => {
  const session = req.botSession;

  if (session.status !== "Connected" && !session.sock && !session.starting) {
    await startWhatsApp(session);
  }

  await delay(1500);

  res.json({
    status: session.status,
    qr: session.qr
  });
});

// User-specific pairing
app.post("/api/whatsapp/pair", authenticate, async (req, res) => {
  const session = req.botSession;

  const cleanNumber = String(req.body?.phoneNumber || "")
    .replace(/[^0-9]/g, "");

  if (cleanNumber.length < 8 || cleanNumber.length > 15) {
    return res.status(400).json({
      error: "Enter a valid phone number with country code."
    });
  }

  if (session.status === "Connected") {
    return res.status(409).json({
      error: "Your WhatsApp is already connected."
    });
  }

  if (session.pairing) {
    return res.status(409).json({
      error: "Your pairing request is already in progress."
    });
  }

  if (session.registered) {
    return res.status(409).json({
      error: "Your WhatsApp session already exists. Allow it to reconnect."
    });
  }

  if (
    !session.sock &&
    sessionStats().botsPaired >= SLOT_LIMIT
  ) {
    return res.status(503).json({
      error: "The server has reached its bot capacity."
    });
  }

  session.pairing = true;

  try {
    if (!session.sock) {
      await startWhatsApp(session);
    }

    let attempts = 0;

    while (
      attempts < 60 &&
      (!session.sock || session.connection !== "connecting")
    ) {
      await delay(500);
      attempts++;
    }

    if (!session.sock || session.connection !== "connecting") {
      throw new Error("WhatsApp connection did not become ready.");
    }

    const socket = session.sock;
    const code = await socket.requestPairingCode(cleanNumber);

    if (session.sock !== socket) {
      throw new Error("Connection changed. Please try again.");
    }

    res.json({
      pairingCode: code
    });
  } catch (error) {
    res.status(500).json({
      error: error.message || "Could not generate pairing code."
    });
  } finally {
    session.pairing = false;
  }
});

// Disconnect only this customer's WhatsApp session
app.post("/api/whatsapp/disconnect", authenticate, async (req, res) => {
  const session = req.botSession;

  if (session.reconnectTimer) {
    clearTimeout(session.reconnectTimer);
    session.reconnectTimer = null;
  }

  if (session.sock) {
    try {
      session.sock.end(undefined);
    } catch {}
  }

  session.sock = null;
  session.status = "Not connected";
  session.connection = "close";
  session.qr = null;
  session.registered = false;

  await clearSupabaseAuthState(session.sessionId);

  res.json({
    success: true,
    message: "Your WhatsApp session has been disconnected."
  });
});

// Save settings for the authenticated user
app.post("/api/whatsapp/settings", authenticate, async (req, res) => {
  const allowed = [
    "mode",
    "prefix",
    "anticall",
    "antidelete",
    "antilink",
    "welcome",
    "goodbye"
  ];

  const values = {};

  for (const key of allowed) {
    if (req.body?.[key] !== undefined) {
      values[key] = req.body[key];
    }
  }

  try {
    await saveUserSettings(req.user.id, values);
    await syncSettings(req.botSession);

    res.json({
      success: true,
      message: "Settings saved."
    });
  } catch (error) {
    res.status(500).json({
      error: "Could not save settings."
    });
  }
});

// Premium payment preparation
app.post("/api/payments/prepare", authenticate, async (req, res) => {
  try {
    const { data, error } = await supabase
      .from("payments")
      .insert({
        user_id: req.user.id,
        plan: "premium",
        amount: 3000,
        currency: "TZS",
        provider: "clickpesa",
        status: "pending"
      })
      .select("id, status, amount, currency")
      .single();

    if (error) throw error;

    res.json({
      success: true,
      payment: data,
      message: "Payment request prepared. Checkout is not yet available."
    });
  } catch (error) {
    console.error("Payment preparation error:", error.message);

    res.status(500).json({
      success: false,
      message: "Could not prepare payment."
    });
  }
});

// Restore saved customer sessions
async function restoreSessions() {
  const { data, error } = await supabase
    .from("baileys_auth")
    .select("session_id")
    .like("session_id", "user-%");

  if (error) {
    console.error("Session restore lookup failed:", error.message);
    return;
  }

  const userIds = [
    ...new Set(
      (data || []).map(row =>
        row.session_id.replace(/^user-/, "")
      )
    )
  ];

  for (const userId of userIds) {
    if (sessions.size >= SLOT_LIMIT) break;

    const session = getOrCreateSession(userId);

    console.log("Restoring WhatsApp session:", userId);

    await startWhatsApp(session);

    await delay(2000);
  }
}

app.listen(PORT, "0.0.0.0", async () => {
  console.log(`CLASSIC NEHY BOT backend running on port ${PORT}`);

  await restoreSessions();
});
