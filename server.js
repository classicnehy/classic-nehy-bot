
import express from "express";
import cors from "cors";
import pino from "pino";
import QRCode from "qrcode";
import path from "path";
import { fileURLToPath } from "url";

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
process.on("unhandledRejection", (reason) => {
  console.error("UNHANDLED REJECTION DETAILS:", reason);
  console.error("REJECTION JSON:", JSON.stringify(reason, null, 2));
});

process.on("uncaughtException", (error) => {
  console.error("UNCAUGHT EXCEPTION:", error);
});
const {
  default: makeWASocket,
  DisconnectReason,
  fetchLatestBaileysVersion
} = baileys;

// --------------------------------------------------
// CONFIGURATION
// --------------------------------------------------

const app = express();
const PORT = process.env.PORT || 3000;

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_SERVICE_ROLE_KEY =
  process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
  throw new Error("Missing Supabase environment variables.");
}

const supabase = createClient(
  SUPABASE_URL,
  SUPABASE_SERVICE_ROLE_KEY,
  {
    auth: {
      autoRefreshToken: false,
      persistSession: false
    }
  }
);

const logger = pino({
  level: process.env.LOG_LEVEL || "info"
});

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// --------------------------------------------------
// MIDDLEWARE
// --------------------------------------------------

app.use(cors({
  origin: true,
  methods: ["GET", "POST", "OPTIONS"],
  allowedHeaders: [
    "Content-Type",
    "Authorization"
  ]
}));

app.use(express.json({ limit: "2mb" }));

app.use((req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  next();
});

// --------------------------------------------------
// MULTI-USER SESSION STORAGE
// --------------------------------------------------

const sessions = new Map();

function createInstance(userId) {
  return {
    userId,
    sock: null,
    state: createBotState(),
    connected: false,
    connecting: false,
    pairing: false,
    pairingCode: null,
    qr: null,
    ownerJid: null,
    reconnectTimer: null,
    lastError: null,
    manuallyDisconnected: false
  };
}

function getInstance(userId) {
  if (!sessions.has(userId)) {
    sessions.set(userId, createInstance(userId));
  }

  return sessions.get(userId);
}

function sessionId(userId) {
  return `unilink-${userId}`;
}

// --------------------------------------------------
// SUPABASE AUTHENTICATION
// --------------------------------------------------

async function authenticate(req, res, next) {
  try {
    const header = req.headers.authorization || "";

    if (!header.startsWith("Bearer ")) {
      return res.status(401).json({
        error: "Authentication required."
      });
    }

    const token = header.slice(7).trim();

    if (!token) {
      return res.status(401).json({
        error: "Missing access token."
      });
    }

    const {
      data,
      error
    } = await supabase.auth.getUser(token);

    if (error || !data?.user?.id) {
      return res.status(401).json({
        error: "Invalid or expired login session."
      });
    }

    req.user = data.user;
    next();

  } catch (error) {
    logger.error(error, "Authentication error");

    return res.status(500).json({
      error: "Authentication service unavailable."
    });
  }
}

// --------------------------------------------------
// SETTINGS
// --------------------------------------------------

async function loadSettings(instance) {
  const { data, error } = await supabase
    .from("bot_settings")
    .select("*")
    .eq("user_id", instance.userId)
    .maybeSingle();

  if (error) {
    logger.error(error, "Settings load failed");
    return;
  }

  if (!data) return;

  if (data.mode) {
    instance.state.mode = data.mode;
  }

  if (data.prefix) {
    instance.state.prefix = data.prefix;
  }

  const settings = [
    "autoviewstatus",
    "autoreactstatus",
    "autotyping",
    "autorecording",
    "autoreact",
    "anticall",
    "antidelete",
    "chatbot"
  ];

  for (const key of settings) {
    if (typeof data[key] === "boolean") {
      instance.state[key] = data[key];
    }
  }
}

async function saveSettings(instance) {
  const state = instance.state;

  const settings = {
    user_id: instance.userId,
    mode: state.mode,
    prefix: state.prefix,
    autoviewstatus: state.autoviewstatus,
    autoreactstatus: state.autoreactstatus,
    autotyping: state.autotyping,
    autorecording: state.autorecording,
    autoreact: state.autoreact,
    anticall: state.anticall,
    antidelete: state.antidelete,
    chatbot: state.chatbot
  };

  const { error } = await supabase
    .from("bot_settings")
    .upsert(settings, {
      onConflict: "user_id"
    });

  if (error) {
    logger.error(error, "Settings save failed");
    throw error;
  }
}

async function setBotModeInDb(mode, instance) {
  if (!["public", "private"].includes(mode)) {
    throw new Error("Invalid bot mode.");
  }

  instance.state.mode = mode;
  await saveSettings(instance);

  return true;
}

// --------------------------------------------------
// CONNECTION STATUS
// --------------------------------------------------

function statusResponse(instance) {
  return {
    connected: instance.connected,
    whatsapp: instance.connected ? "Connected" : "Not Connected",
    connecting: instance.connecting,
    pairing: instance.pairing,
    pairingCode: instance.pairingCode,
    mode: instance.state.mode,
    prefix: instance.state.prefix,
    error: instance.lastError
  };
}

// --------------------------------------------------
// WHATSAPP CONNECTION
// --------------------------------------------------

async function startWhatsApp(instance) {
  if (instance.connected || instance.connecting) {
    return;
  }

  instance.connecting = true;
  instance.manuallyDisconnected = false;
  instance.lastError = null;

  try {
    await loadSettings(instance);

    const { state, saveCreds } =
      await useSupabaseAuthState(
        supabase,
        sessionId(instance.userId)
      );

    const { version } = await fetchLatestBaileysVersion();

    const sock = makeWASocket({
      version,
      auth: state,
      logger: pino({ level: "silent" }),
      browser: [
        "Classic Nehy Bot",
        "Chrome",
        "1.0.0"
      ],
      printQRInTerminal: false,
      markOnlineOnConnect: false,
      syncFullHistory: false,
      generateHighQualityLinkPreview: false
    });

    instance.sock = sock;

    sock.ev.on("creds.update", saveCreds);

    sock.ev.on("connection.update", async (update) => {
      const {
        connection,
        lastDisconnect,
        qr
      } = update;

      if (qr) {
        instance.qr = await QRCode.toDataURL(qr);
        instance.pairing = false;
      }

      if (connection === "open") {
        instance.connected = true;
        instance.connecting = false;
        instance.pairing = false;
        instance.pairingCode = null;
        instance.qr = null;
        instance.lastError = null;

        instance.ownerJid =
          sock.user?.id?.split(":")[0] + "@s.whatsapp.net";

        logger.info(
          { userId: instance.userId },
          "Customer WhatsApp connected"
        );
      }

      if (connection === "close") {
        instance.connected = false;
        instance.connecting = false;
        instance.pairing = false;
        instance.pairingCode = null;

        const statusCode =
          lastDisconnect?.error?.output?.statusCode;

        const loggedOut =
          statusCode === DisconnectReason.loggedOut;

        if (loggedOut || instance.manuallyDisconnected) {
          instance.lastError = loggedOut
            ? "WhatsApp session logged out."
            : null;

          instance.sock = null;
          instance.ownerJid = null;

          logger.info(
            { userId: instance.userId },
            "WhatsApp session closed"
          );

          return;
        }

        instance.lastError =
          lastDisconnect?.error?.message ||
          "WhatsApp connection closed.";

        logger.warn(
          {
            userId: instance.userId,
            statusCode,
            error: instance.lastError
          },
          "WhatsApp disconnected"
        );

        clearTimeout(instance.reconnectTimer);

        instance.reconnectTimer = setTimeout(() => {
          startWhatsApp(instance).catch(error => {
            logger.error(error, "Reconnect failed");
          });
        }, 5000);
      }
    });

    // ----------------------------------------------
    // MESSAGE HANDLER
    // ----------------------------------------------

    sock.ev.on("messages.upsert", async ({ messages, type }) => {
      if (type !== "notify") return;

      for (const msg of messages) {
        try {
          if (!msg.message) continue;

          const remoteJid = msg.key.remoteJid;

          if (!remoteJid) continue;

          if (remoteJid === "status@broadcast") {
            continue;
          }

          if (remoteJid.endsWith("@newsletter")) {
            continue;
          }

          const message =
            msg.message.conversation ||
            msg.message.extendedTextMessage?.text ||
            msg.message.imageMessage?.caption ||
            msg.message.videoMessage?.caption ||
            "";

          if (!message) continue;

          const prefix = instance.state.prefix || ".";

          if (!message.startsWith(prefix)) continue;

          const parts = message
            .slice(prefix.length)
            .trim()
            .split(/\s+/);

          const command = (parts.shift() || "").toLowerCase();
          const args = parts;

          if (!command) continue;

          const isOwner =
            Boolean(instance.ownerJid) &&
            msg.key.participant === instance.ownerJid;

          const sendBotMessage = async (jid, text, options = {}) => {
            return sock.sendMessage(jid, {
              text,
              ...options
            });
          };

          await handleCommand({
            sock,
            msg,
            command,
            args,
            isOwner,
            ownerJid: instance.ownerJid,
            botState: instance.state,
            sendBotMessage,
            setBotModeInDb: (mode) =>
              setBotModeInDb(mode, instance),
            logger
          });

          await saveSettings(instance).catch(error => {
            logger.error(error, "Settings synchronization failed");
          });

        } catch (error) {
          logger.error(
            {
              userId: instance.userId,
              error: error.message
            },
            "Message handling failed"
          );
        }
      }
    });

    // ----------------------------------------------
    // CALL HANDLER
    // ----------------------------------------------

    sock.ev.on("call", async (calls) => {
      if (!instance.state.anticall) return;

      for (const call of calls) {
        if (call.status !== "offer") continue;

        try {
          await sock.rejectCall(call.id, call.from);
        } catch (error) {
          logger.error(error, "Call rejection failed");
        }
      }
    });

  } catch (error) {
    instance.connecting = false;
    instance.lastError = error.message;

    logger.error(
      {
        userId: instance.userId,
        error: error.message
      },
      "WhatsApp startup failed"
    );

    throw error;
  }
}

// --------------------------------------------------
// HEALTH CHECK
// --------------------------------------------------

app.get("/health", (req, res) => {
  res.json({
    success: true,
    service: "Classic Nehy Bot",
    status: "Online",
    timestamp: new Date().toISOString()
  });
});

// --------------------------------------------------
// CUSTOMER WHATSAPP STATUS
// --------------------------------------------------

app.get(
  "/api/whatsapp/status",
  authenticate,
  async (req, res) => {
    try {
      const instance = getInstance(req.user.id);

      res.json(statusResponse(instance));

    } catch (error) {
      res.status(500).json({
        error: error.message
      });
    }
  }
);

// --------------------------------------------------
// GENERATE PAIRING CODE
// --------------------------------------------------

app.post(
  "/api/whatsapp/pair",
  authenticate,
  async (req, res) => {
    try {
      const phone = String(
        req.body.phoneNumber || ""
      ).replace(/\D/g, "");

      if (!/^\d{10,15}$/.test(phone)) {
        return res.status(400).json({
          error: "Enter a valid phone number with country code."
        });
      }

      const instance = getInstance(req.user.id);

      if (instance.connected) {
        return res.status(409).json({
          error: "Your WhatsApp account is already connected."
        });
      }

      if (instance.pairing) {
        return res.status(409).json({
          error: "A pairing request is already running."
        });
      }

      if (instance.connecting || instance.sock) {
        return res.status(409).json({
          error: "WhatsApp is already connecting. Please wait."
        });
      }

      instance.pairing = true;

      try {
        await startWhatsApp(instance);

        if (!instance.sock) {
          throw new Error("WhatsApp socket was not created.");
        }

        const pairingCode =
          await instance.sock.requestPairingCode(phone);

        instance.pairingCode = pairingCode;

        return res.json({
          success: true,
          pairingCode
        });

      } catch (error) {
        instance.pairing = false;
        instance.pairingCode = null;

        logger.error(
          error,
          "Pairing code generation failed"
        );

        return res.status(500).json({
          error: error.message ||
            "Unable to generate pairing code."
        });
      }

    } catch (error) {
      logger.error(error, "Pair endpoint failed");

      return res.status(500).json({
        error: "Pairing request failed."
      });
    }
  }
);

// --------------------------------------------------
// CUSTOMER QR CODE
// --------------------------------------------------

app.get(
  "/api/whatsapp/qr",
  authenticate,
  async (req, res) => {
    const instance = getInstance(req.user.id);

    if (!instance.qr) {
      return res.status(404).json({
        error: "QR code is not available."
      });
    }

    res.json({
      success: true,
      qr: instance.qr
    });
  }
);

// --------------------------------------------------
// DISCONNECT CUSTOMER SESSION
// --------------------------------------------------

app.post(
  "/api/whatsapp/disconnect",
  authenticate,
  async (req, res) => {
    try {
      const instance = getInstance(req.user.id);

      instance.manuallyDisconnected = true;

      clearTimeout(instance.reconnectTimer);

      if (instance.sock) {
        try {
          await instance.sock.logout();
        } catch (error) {
          logger.warn(error, "Logout request failed");
        }
      }

      instance.sock = null;
      instance.connected = false;
      instance.connecting = false;
      instance.pairing = false;
      instance.pairingCode = null;
      instance.ownerJid = null;
      instance.qr = null;

      await clearSupabaseAuthState(
        supabase,
        sessionId(instance.userId)
      );

      res.json({
        success: true,
        message: "WhatsApp disconnected."
      });

    } catch (error) {
      logger.error(error, "Disconnect failed");

      res.status(500).json({
        error: "Unable to disconnect WhatsApp."
      });
    }
  }
);

// --------------------------------------------------
// CUSTOMER SETTINGS
// --------------------------------------------------

app.get(
  "/api/settings",
  authenticate,
  async (req, res) => {
    try {
      const instance = getInstance(req.user.id);

      await loadSettings(instance);

      res.json({
        success: true,
        settings: {
          mode: instance.state.mode,
          prefix: instance.state.prefix,
          autoviewstatus: instance.state.autoviewstatus,
          autoreactstatus: instance.state.autoreactstatus,
          autotyping: instance.state.autotyping,
          autorecording: instance.state.autorecording,
          autoreact: instance.state.autoreact,
          anticall: instance.state.anticall,
          antidelete: instance.state.antidelete,
          chatbot: instance.state.chatbot
        }
      });

    } catch (error) {
      res.status(500).json({
        error: error.message
      });
    }
  }
);

app.post(
  "/api/settings",
  authenticate,
  async (req, res) => {
    try {
      const instance = getInstance(req.user.id);
      const allowed = [
        "mode",
        "prefix",
        "autoviewstatus",
        "autoreactstatus",
        "autotyping",
        "autorecording",
        "autoreact",
        "anticall",
        "antidelete",
        "chatbot"
      ];

      for (const key of allowed) {
        if (!(key in req.body)) continue;

        if (key === "mode") {
          if (!["public", "private"].includes(req.body.mode)) {
            return res.status(400).json({
              error: "Invalid mode."
            });
          }

          instance.state.mode = req.body.mode;
        } else if (key === "prefix") {
          const prefix = String(req.body.prefix);

          if (!prefix || prefix.length > 5) {
            return res.status(400).json({
              error: "Prefix must contain 1 to 5 characters."
            });
          }

          instance.state.prefix = prefix;
        } else {
          if (typeof req.body[key] !== "boolean") {
            return res.status(400).json({
              error: `Invalid value for ${key}.`
            });
          }

          instance.state[key] = req.body[key];
        }
      }

      await saveSettings(instance);

      res.json({
        success: true,
        message: "Settings saved."
      });

    } catch (error) {
      logger.error(error, "Settings update failed");

      res.status(500).json({
        error: "Unable to save settings."
      });
    }
  }
);

// --------------------------------------------------
// STATIC WEBSITE
// --------------------------------------------------

app.use(express.static(__dirname));

app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "index.html"));
});

// --------------------------------------------------
// ERROR HANDLER
// --------------------------------------------------

app.use((err, req, res, next) => {
  logger.error(err, "Express error");

  if (res.headersSent) return next(err);

  res.status(500).json({
    error: "Internal server error."
  });
});

// --------------------------------------------------
// START SERVER
// --------------------------------------------------

app.listen(PORT, "0.0.0.0", () => {
  logger.info(
    `Classic Nehy Bot server listening on port ${PORT}`
  );
});
