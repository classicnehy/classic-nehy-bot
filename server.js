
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
  handleCommand
} from "./commands.js";

import {
  useSupabaseAuthState,
  clearSupabaseAuthState
} from "./supabaseAuth.js";

// --------------------------------------------------
// ERROR LOGGING
// --------------------------------------------------

process.on("unhandledRejection", (reason) => {
  console.error("UNHANDLED REJECTION:", reason);
});

process.on("uncaughtException", (error) => {
  console.error("UNCAUGHT EXCEPTION:", error);
});

// --------------------------------------------------
// BAILEYS
// --------------------------------------------------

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
  allowedHeaders: ["Content-Type", "Authorization"]
}));

app.use(express.json({ limit: "2mb" }));

app.use((req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  next();
});

// --------------------------------------------------
// MULTI-USER SESSIONS
// --------------------------------------------------

const sessions = new Map();

function createInstance(userId) {
  return {
    userId,
    sock: null,
    state: createBotState(),

    connected: false,
    connecting: false,
    connectionState: "closed",

    pairing: false,
    pairingCode: null,
    pairingWaiters: [],

    qr: null,
    ownerJid: null,

    reconnectTimer: null,
    lastError: null,

    manuallyDisconnected: false,
    generation: 0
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
// SMALL HELPERS
// --------------------------------------------------

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function getErrorMessage(error) {
  if (!error) return "Unknown error";

  if (typeof error === "string") {
    return error;
  }

  return (
    error.message ||
    error.error?.message ||
    error.toString?.() ||
    "Unknown error"
  );
}

function normalizeJid(jid) {
  if (!jid) return null;

  return jid.replace(/:\d+@/, "@");
}

function rejectPairingWaiters(instance, error) {
  const waiters = [...instance.pairingWaiters];
  instance.pairingWaiters = [];

  for (const waiter of waiters) {
    waiter.reject(error);
  }
}

function resolvePairingWaiters(instance) {
  const waiters = [...instance.pairingWaiters];
  instance.pairingWaiters = [];

  for (const waiter of waiters) {
    waiter.resolve();
  }
}

// --------------------------------------------------
// AUTHENTICATION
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

    const { data, error } =
      await supabase.auth.getUser(token);

    if (error || !data?.user?.id) {
      return res.status(401).json({
        error: "Invalid or expired login session."
      });
    }

    req.user = data.user;
    next();

  } catch (error) {
    logger.error(
      { error: getErrorMessage(error) },
      "Authentication error"
    );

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
    logger.error(
      { error, userId: instance.userId },
      "Settings load failed"
    );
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

  if (error) throw error;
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
// STATUS
// --------------------------------------------------

function statusResponse(instance) {
  return {
    connected: instance.connected,
    whatsapp: instance.connected
      ? "Connected"
      : "Not Connected",

    connecting: instance.connecting,
    connectionState: instance.connectionState,

    pairing: instance.pairing,
    pairingCode: instance.pairingCode,

    mode: instance.state.mode,
    prefix: instance.state.prefix,
    error: instance.lastError
  };
}

// --------------------------------------------------
// PAIRING READINESS
// --------------------------------------------------

function waitForPairingReady(instance, timeout = 20000) {
  return new Promise((resolve, reject) => {
    if (!instance.sock) {
      reject(new Error("WhatsApp socket is unavailable."));
      return;
    }

    if (instance.connectionState === "closed") {
      // The socket may not have emitted its first update yet.
    } else if (
      instance.connectionState === "connecting" ||
      instance.connectionState === "open"
    ) {
      delay(1200).then(resolve);
      return;
    }

    let finished = false;

    const finish = (error) => {
      if (finished) return;
      finished = true;

      clearTimeout(timer);

      const index = instance.pairingWaiters.indexOf(waiter);

      if (index !== -1) {
        instance.pairingWaiters.splice(index, 1);
      }

      if (error) reject(error);
      else resolve();
    };

    const waiter = {
      resolve: () => finish(null),
      reject: error => finish(error)
    };

    instance.pairingWaiters.push(waiter);

    const timer = setTimeout(() => {
      finish(new Error(
        "Timed out waiting for WhatsApp connection. Please try again."
      ));
    }, timeout);
  });
}

// --------------------------------------------------
// WHATSAPP CONNECTION
// --------------------------------------------------

async function startWhatsApp(instance) {
  if (instance.connected || instance.connecting) {
    return instance.sock;
  }

  instance.connecting = true;
  instance.manuallyDisconnected = false;
  instance.lastError = null;

  const generation = ++instance.generation;

  try {
    await loadSettings(instance);

    // Correct helper signature: session ID only.
    const { state, saveCreds } =
      await useSupabaseAuthState(
        sessionId(instance.userId)
      );

    const { version } =
      await fetchLatestBaileysVersion();

    if (generation !== instance.generation) {
      throw new Error("Connection attempt was cancelled.");
    }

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
    instance.connectionState = "connecting";

    // Always handle credential-save errors.
    sock.ev.on("creds.update", () => {
      saveCreds().catch(error => {
        logger.error(
          {
            userId: instance.userId,
            error: getErrorMessage(error)
          },
          "Credential save failed"
        );
      });
    });

    // ----------------------------------------------
    // CONNECTION UPDATE
    // ----------------------------------------------

    sock.ev.on("connection.update", update => {
      void (async () => {
        try {
          if (generation !== instance.generation) return;

          const {
            connection,
            lastDisconnect,
            qr
          } = update;

          if (connection) {
            instance.connectionState = connection;
          }

          if (connection === "connecting") {
            instance.connecting = true;
            resolvePairingWaiters(instance);
          }

          if (qr) {
            try {
              instance.qr = await QRCode.toDataURL(qr);
            } catch (error) {
              logger.error(error, "QR generation failed");
            }
          }

          if (connection === "open") {
            instance.connected = true;
            instance.connecting = false;
            instance.pairing = false;
            instance.pairingCode = null;
            instance.qr = null;
            instance.lastError = null;

            instance.ownerJid = normalizeJid(
              sock.user?.id
            );

            resolvePairingWaiters(instance);

            logger.info(
              { userId: instance.userId },
              "Customer WhatsApp connected"
            );
          }

          if (connection === "close") {
            instance.connected = false;
            instance.connecting = false;
            instance.connectionState = "closed";
            instance.pairingCode = null;

            const statusCode =
              lastDisconnect?.error?.output?.statusCode;

            const loggedOut =
              statusCode === DisconnectReason.loggedOut;

            const errorMessage = getErrorMessage(
              lastDisconnect?.error
            );

            instance.lastError = loggedOut
              ? "WhatsApp session logged out."
              : errorMessage;

            rejectPairingWaiters(
              instance,
              new Error(instance.lastError)
            );

            logger.warn(
              {
                userId: instance.userId,
                statusCode,
                error: errorMessage
              },
              "WhatsApp disconnected"
            );

            if (
              loggedOut ||
              instance.manuallyDisconnected
            ) {
              instance.sock = null;
              instance.ownerJid = null;
              instance.pairing = false;

              return;
            }

            // Do not reconnect while a pairing request
            // is being processed. The pairing endpoint
            // will report the connection failure.
            if (instance.pairing) {
              instance.pairing = false;
              instance.sock = null;
              return;
            }

            clearTimeout(instance.reconnectTimer);

            instance.reconnectTimer = setTimeout(() => {
              if (
                instance.manuallyDisconnected ||
                instance.connected ||
                instance.connecting
              ) {
                return;
              }

              startWhatsApp(instance).catch(error => {
                logger.error(
                  {
                    userId: instance.userId,
                    error: getErrorMessage(error)
                  },
                  "Reconnect failed"
                );
              });
            }, 5000);
          }

        } catch (error) {
          logger.error(
            {
              userId: instance.userId,
              error: getErrorMessage(error)
            },
            "Connection update handler failed"
          );
        }
      })();
    });

    // ----------------------------------------------
    // MESSAGE HANDLER
    // ----------------------------------------------

    sock.ev.on("messages.upsert", ({ messages, type }) => {
      void (async () => {
        if (type !== "notify") return;

        for (const msg of messages) {
          try {
            if (!msg.message) continue;

            const remoteJid = msg.key.remoteJid;

            if (!remoteJid) continue;

            if (
              remoteJid === "status@broadcast" ||
              remoteJid.endsWith("@newsletter")
            ) {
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

            const command =
              (parts.shift() || "").toLowerCase();

            const args = parts;

            if (!command) continue;

            const sender = normalizeJid(
              msg.key.participant || remoteJid
            );

            const isOwner =
              Boolean(instance.ownerJid) &&
              sender === instance.ownerJid;

            const sendBotMessage = async (
              jid,
              text,
              options = {}
            ) => {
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

              setBotModeInDb: mode =>
                setBotModeInDb(mode, instance),

              logger
            });

            await saveSettings(instance).catch(error => {
              logger.error(
                {
                  error: getErrorMessage(error),
                  userId: instance.userId
                },
                "Settings synchronization failed"
              );
            });

          } catch (error) {
            logger.error(
              {
                userId: instance.userId,
                error: getErrorMessage(error)
              },
              "Message handling failed"
            );
          }
        }
      })().catch(error => {
        logger.error(error, "Message event failed");
      });
    });

    // ----------------------------------------------
    // CALL HANDLER
    // ----------------------------------------------

    sock.ev.on("call", calls => {
      void (async () => {
        if (!instance.state.anticall) return;

        for (const call of calls) {
          if (call.status !== "offer") continue;

          try {
            await sock.rejectCall(call.id, call.from);
          } catch (error) {
            logger.error(error, "Call rejection failed");
          }
        }
      })().catch(error => {
        logger.error(error, "Call handler failed");
      });
    });

    return sock;

  } catch (error) {
    instance.connecting = false;
    instance.connectionState = "closed";
    instance.lastError = getErrorMessage(error);

    logger.error(
      {
        userId: instance.userId,
        error: getErrorMessage(error)
      },
      "WhatsApp startup failed"
    );

    throw error;
  }
}

// --------------------------------------------------
// HEALTH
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
// WHATSAPP STATUS
// --------------------------------------------------

app.get(
  "/api/whatsapp/status",
  authenticate,
  async (req, res) => {
    try {
      const instance = getInstance(req.user.id);

      res.json(statusResponse(instance));

    } catch (error) {
      logger.error(error, "Status request failed");

      res.status(500).json({
        error: "Unable to retrieve WhatsApp status."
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
    const instance = getInstance(req.user.id);

    try {
      const phone = String(
        req.body?.phoneNumber || ""
      ).replace(/\D/g, "");

      if (!/^\d{10,15}$/.test(phone)) {
        return res.status(400).json({
          error: "Enter a valid phone number with country code."
        });
      }

      if (instance.connected) {
        return res.status(409).json({
          error: "Your WhatsApp account is already connected."
        });
      }

      if (
        instance.pairing ||
        instance.connecting ||
        instance.sock
      ) {
        return res.status(409).json({
          error: "A WhatsApp connection is already running. Please wait or disconnect the existing session."
        });
      }

      instance.pairing = true;
      instance.pairingCode = null;
      instance.lastError = null;

      try {
        const sock = await startWhatsApp(instance);

        if (!sock) {
          throw new Error("WhatsApp socket was not created.");
        }

        // Wait for the socket's initial connection update.
        await waitForPairingReady(instance);

        if (
          instance.sock !== sock ||
          instance.connectionState === "closed"
        ) {
          throw new Error(
            "WhatsApp connection closed before pairing could start."
          );
        }

        // Request the pairing code only after the socket
        // has had time to initialize.
        const pairingCode =
          await sock.requestPairingCode(phone);

        if (!pairingCode) {
          throw new Error(
            "WhatsApp did not return a pairing code."
          );
        }

        instance.pairingCode = pairingCode;
        instance.pairing = false;

        logger.info(
          { userId: instance.userId },
          "Pairing code generated"
        );

        return res.json({
          success: true,
          pairingCode
        });

      } catch (error) {
        instance.pairing = false;
        instance.pairingCode = null;
        instance.lastError = getErrorMessage(error);

        logger.error(
          {
            userId: instance.userId,
            error: getErrorMessage(error),
            details: error
          },
          "Pairing code generation failed"
        );

        return res.status(500).json({
          error: instance.lastError
        });
      }

    } catch (error) {
      logger.error(
        {
          userId: req.user.id,
          error: getErrorMessage(error)
        },
        "Pair endpoint failed"
      );

      return res.status(500).json({
        error: "Pairing request failed."
      });
    }
  }
);

// --------------------------------------------------
// QR CODE
// --------------------------------------------------

app.get(
  "/api/whatsapp/qr",
  authenticate,
  async (req, res) => {
    try {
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

    } catch (error) {
      res.status(500).json({
        error: "Unable to retrieve QR code."
      });
    }
  }
);

// --------------------------------------------------
// DISCONNECT
// --------------------------------------------------

app.post(
  "/api/whatsapp/disconnect",
  authenticate,
  async (req, res) => {
    try {
      const instance = getInstance(req.user.id);

      instance.manuallyDisconnected = true;
      instance.pairing = false;

      clearTimeout(instance.reconnectTimer);

      // Invalidate old socket events.
      instance.generation++;

      rejectPairingWaiters(
        instance,
        new Error("WhatsApp session disconnected.")
      );

      const sock = instance.sock;

      instance.sock = null;
      instance.connected = false;
      instance.connecting = false;
      instance.connectionState = "closed";
      instance.pairingCode = null;
      instance.ownerJid = null;
      instance.qr = null;

      if (sock) {
        try {
          await sock.logout();
        } catch (error) {
          logger.warn(
            error,
            "WhatsApp logout request failed"
          );
        }
      }

      // Correct helper signature: session ID only.
      await clearSupabaseAuthState(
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
// GET SETTINGS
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
      logger.error(error, "Settings retrieval failed");

      res.status(500).json({
        error: "Unable to retrieve settings."
      });
    }
  }
);

// --------------------------------------------------
// UPDATE SETTINGS
// --------------------------------------------------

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
          if (
            !["public", "private"].includes(req.body.mode)
          ) {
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
// EXPRESS ERROR HANDLER
// --------------------------------------------------

app.use((err, req, res, next) => {
  logger.error(err, "Express error");

  if (res.headersSent) {
    return next(err);
  }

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
