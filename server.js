
import express from "express";
import cors from "cors";
import pino from "pino";
import QRCode from "qrcode";
import path from "path";
import { fileURLToPath } from "url";
import * as baileys from "@whiskeysockets/baileys";
import { createClient } from "@supabase/supabase-js";

import { createBotState, handleCommand } from "./commands.js";
import {
  useSupabaseAuthState,
  clearSupabaseAuthState
} from "./supabaseAuth.js";

const {
  default: makeWASocket,
  DisconnectReason,
  fetchLatestBaileysVersion
} = baileys;

const app = express();
const PORT = process.env.PORT || 3000;
const MAX_BOT_SLOTS = Math.max(1, Number.parseInt(process.env.MAX_BOT_SLOTS || "10", 10) || 10);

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

// Fetch the Baileys protocol version once per server process instead of
// making every customer's connection wait for a separate network request.
let baileysVersionPromise = null;

async function getBaileysVersion() {
  if (!baileysVersionPromise) {
    baileysVersionPromise = fetchLatestBaileysVersion()
      .catch(error => {
        baileysVersionPromise = null;
        throw error;
      });
  }

  return baileysVersionPromise;
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

process.on("unhandledRejection", reason => {
  logger.error({ error: String(reason) }, "UNHANDLED REJECTION");
});

process.on("uncaughtException", error => {
  logger.fatal({
    error: error.message,
    stack: error.stack
  }, "UNCAUGHT EXCEPTION");
});

app.use(cors({
  origin: true,
  methods: ["GET", "POST", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization"]
}));

app.use(express.json({ limit: "2mb" }));

app.use((req, res, next) => {
  // API and health responses can contain account-specific or live state.
  // Keep those uncached, but allow the browser to reuse public website files.
  if (req.path.startsWith("/api/") || req.path === "/health") {
    res.setHeader("Cache-Control", "no-store");
  }
  next();
});

// --------------------------------------------------
// CUSTOMER SESSIONS
// --------------------------------------------------

const sessions = new Map();

function sessionId(userId) {
  return `unilink-${userId}`;
}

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
    qrReady: false,
    ownerJid: null,
    reconnectTimer: null,
    reconnectAttempts: 0,
    lastError: null,
    manuallyDisconnected: false,
    generation: 0,
    welcomeMessageSent: false,
    automationRules: [],
    autoReplyCooldowns: new Map(),
    awayReplyCooldowns: new Map(),
    welcomedContacts: new Set()
  };
}

function getInstance(userId) {
  if (!sessions.has(userId)) {
    sessions.set(userId, createInstance(userId));
  }

  return sessions.get(userId);
}

// --------------------------------------------------
// HELPERS
// --------------------------------------------------

function getErrorMessage(error) {
  if (!error) return "Unknown error";
  if (typeof error === "string") return error;

  return error.message ||
    error.error?.message ||
    "Unknown error";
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

function waitForPairingReady(instance, timeout = 30000) {
  return new Promise((resolve, reject) => {
    if (instance.qrReady) {
      resolve();
      return;
    }

    let finished = false;

    const waiter = {
      resolve: () => finish(),
      reject: error => finish(error)
    };

    function finish(error) {
      if (finished) return;
      finished = true;

      clearTimeout(timer);

      const index =
        instance.pairingWaiters.indexOf(waiter);

      if (index !== -1) {
        instance.pairingWaiters.splice(index, 1);
      }

      if (error) reject(error);
      else resolve();
    }

    instance.pairingWaiters.push(waiter);

    const timer = setTimeout(() => {
      finish(new Error(
        "WhatsApp pairing initialization timed out."
      ));
    }, timeout);
  });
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
    logger.error(error, "AUTHENTICATION FAILED");

    res.status(500).json({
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

  if (error) throw error;
  if (!data) return;

  if (data.mode) instance.state.mode = data.mode;
  if (data.prefix) instance.state.prefix = data.prefix;
  if (typeof data.welcome_enabled === "boolean") instance.state.welcomeEnabled = data.welcome_enabled;
  if (typeof data.away_enabled === "boolean") instance.state.awayEnabled = data.away_enabled;
  if (typeof data.welcome_message === "string") instance.state.welcomeMessage = data.welcome_message;
  if (typeof data.away_message === "string") instance.state.awayMessage = data.away_message;
  if (["friendly", "professional", "concise", "swahili"].includes(data.ai_personality)) instance.state.aiPersonality = data.ai_personality;

  const keys = [
    "autoviewstatus",
    "autoreactstatus",
    "autotyping",
    "autorecording",
    "autoreact",
    "anticall",
    "antidelete",
    "chatbot"
  ];

  for (const key of keys) {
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
    chatbot: state.chatbot,
    welcome_enabled: state.welcomeEnabled === true,
    away_enabled: state.awayEnabled === true,
    welcome_message: String(state.welcomeMessage || "Hello! Thanks for messaging. How can I help you?").slice(0, 500),
    away_message: String(state.awayMessage || "Thanks for your message. I am currently away and will reply when I am available.").slice(0, 500),
    ai_personality: ["friendly", "professional", "concise", "swahili"].includes(state.aiPersonality) ? state.aiPersonality : "friendly"
  };

  const { error } = await supabase
    .from("bot_settings")
    .upsert(settings, { onConflict: "user_id" });

  if (error) throw error;
}

async function setBotModeInDb(mode, instance) {
  if (!["public", "private"].includes(mode)) {
    throw new Error("Invalid bot mode.");
  }

  instance.state.mode = mode;
  await saveSettings(instance);
}

async function recordActivity(instance, eventType) {
  try {
    const { error } = await supabase
      .from("bot_activity_logs")
      .insert({ user_id: instance.userId, event_type: eventType });
    if (error) {
      logger.warn({ userId: instance.userId, error: getErrorMessage(error) },
        "ACTIVITY EVENT SAVE FAILED");
    }
  } catch (error) {
    logger.warn({ userId: instance.userId, error: getErrorMessage(error) },
      "ACTIVITY EVENT SAVE FAILED");
  }
}

async function loadAutomationRules(instance) {
  const { data, error } = await supabase
    .from("bot_automation_rules")
    .select("id,trigger_text,response_text,enabled")
    .eq("user_id", instance.userId)
    .order("created_at", { ascending: false });

  if (error) throw error;
  instance.automationRules = data || [];
  return instance.automationRules;
}

async function generateAutoReply(prompt, personality = "friendly") {
  if (!process.env.GEMINI_API_KEY) {
    throw new Error("AI service is not configured.");
  }

  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(process.env.GEMINI_API_KEY)}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        systemInstruction: {
          parts: [{ text: ({
            friendly: "You are a friendly, helpful WhatsApp assistant. Be warm, natural and concise. Match the sender's language when practical. Do not claim to be human.",
            professional: "You are a professional WhatsApp assistant. Be respectful, clear and accurate. Match the sender's language when practical. Do not claim to be human.",
            concise: "You are a concise WhatsApp assistant. Answer directly in a few sentences and match the sender's language when practical. Do not claim to be human.",
            swahili: "You are a helpful bilingual WhatsApp assistant. Prefer clear, natural Kiswahili, but answer in English when the sender uses English. Do not claim to be human."
          })[personality] || "You are a helpful WhatsApp assistant. Reply naturally and concisely. Do not claim to be a human." }]
        },
        contents: [{ role: "user", parts: [{ text: prompt.slice(0, 1200) }] }],
        generationConfig: { maxOutputTokens: 350, temperature: 0.7 }
      }),
      signal: AbortSignal.timeout(25000)
    }
  );

  const result = await response.json();
  if (!response.ok) {
    throw new Error(result?.error?.message || "AI provider request failed.");
  }

  const answer = result?.candidates?.[0]?.content?.parts
    ?.map(part => part.text || "").join("\n").trim();

  if (!answer) throw new Error("AI provider returned an empty response.");
  return answer.slice(0, 3000);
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
// WHATSAPP CONNECTION
// --------------------------------------------------

async function startWhatsApp(instance) {
  if (instance.connected || instance.connecting) {
    return instance.sock;
  }

  // This process owns its sockets in memory. Enforce a conservative local
  // ceiling so a burst of sign-ins cannot exhaust the Render instance.
  const activeSockets = [...sessions.values()]
    .filter(session => session.connected || session.connecting).length;
  if (activeSockets >= MAX_BOT_SLOTS) {
    throw new Error("Bot connection capacity reached. Please try again later.");
  }

  instance.connecting = true;
  instance.manuallyDisconnected = false;
  instance.lastError = null;

  const generation = ++instance.generation;

  try {
    // These operations are independent; run them together to reduce
    // the time users wait before the WhatsApp socket can start.
    const [authState, versionInfo] = await Promise.all([
      Promise.all([
        loadSettings(instance),
        loadAutomationRules(instance),
        useSupabaseAuthState(sessionId(instance.userId))
      ]).then(([, , auth]) => auth),
      getBaileysVersion()
    ]);

    const { state, saveCreds } = authState;
    const { version } = versionInfo;

    if (generation !== instance.generation) {
      throw new Error("Connection cancelled.");
    }

    const sock = makeWASocket({
      version,
      auth: state,
      logger: pino({ level: "silent" }),
      browser: ["Classic Nehy Bot", "Chrome", "1.0.0"],
      printQRInTerminal: false,
      markOnlineOnConnect: false,
      syncFullHistory: false,
      generateHighQualityLinkPreview: false
    });

    instance.sock = sock;
    instance.connectionState = "connecting";

    sock.ev.on("creds.update", () => {
      saveCreds().catch(error => {
        logger.error({
          userId: instance.userId,
          error: getErrorMessage(error)
        }, "CREDENTIAL SAVE FAILED");
      });
    });

    // CONNECTION EVENTS

    sock.ev.on("connection.update", update => {
      void (async () => {
        if (generation !== instance.generation || instance.sock !== sock) return;

        const { connection, lastDisconnect, qr } = update;

        if (connection) {
          instance.connectionState = connection;
        }

        if (connection === "connecting") {
          instance.connecting = true;
        }

        if (qr) {
          try {
            // Finish rendering the QR image before resolving API waiters.
            // This prevents the QR-start endpoint racing ahead with null data.
            const qrImage = await QRCode.toDataURL(qr);
            if (generation !== instance.generation || instance.sock !== sock) return;
            instance.qr = qrImage;
            instance.qrReady = true;
            resolvePairingWaiters(instance);
          } catch (error) {
            logger.error(error, "QR GENERATION FAILED");
            rejectPairingWaiters(instance, error);
          }
        }

        if (connection === "open") {
          instance.connected = true;
          instance.connecting = false;
          instance.reconnectAttempts = 0;
          instance.pairing = false;
          instance.pairingCode = null;
          instance.qr = null;
          instance.lastError = null;
          instance.ownerJid = normalizeJid(sock.user?.id);

          logger.info({
            userId: instance.userId,
            ownerJid: instance.ownerJid
          }, "CUSTOMER WHATSAPP CONNECTED");

          // Send the confirmation in the background so a slow send does
          // not hold up the connection event handler or bot readiness.
          if (instance.ownerJid && !instance.welcomeMessageSent) {
            instance.welcomeMessageSent = true;
            void sock.sendMessage(instance.ownerJid, {
              text: "✅ CLASSIC NEHY BOT connected successfully! Your WhatsApp account is now linked."
            }).then(() => {
              logger.info({
                userId: instance.userId,
                ownerJid: instance.ownerJid
              }, "WHATSAPP CONNECTION CONFIRMATION SENT");
            }).catch(messageError => {
              instance.welcomeMessageSent = false;
              logger.error({
                userId: instance.userId,
                error: getErrorMessage(messageError)
              }, "WHATSAPP CONNECTION CONFIRMATION FAILED");
            });
          }
        }

        if (connection === "close") {
          // Ignore close events from an obsolete socket. A late event from an
          // old connection must never tear down a newer healthy connection.
          if (instance.sock !== sock || generation !== instance.generation) return;
          instance.connected = false;
          instance.connecting = false;
          instance.connectionState = "closed";
          instance.qrReady = false;
          instance.pairingCode = null;

          const statusCode =
            lastDisconnect?.error?.output?.statusCode;

          const errorMessage =
            getErrorMessage(lastDisconnect?.error);

          // Baileys can report a 401 alongside a stream conflict. A conflict
          // is not proof that the user logged out; deleting credentials here
          // destroys a recoverable session and forces unnecessary re-linking.
          const isSessionConflict = /conflict/i.test(errorMessage);
          const loggedOut =
            statusCode === DisconnectReason.loggedOut && !isSessionConflict;

          instance.lastError = errorMessage;

          rejectPairingWaiters(
            instance,
            new Error(errorMessage)
          );

          logger.warn({
            userId: instance.userId,
            statusCode,
            error: errorMessage
          }, "WHATSAPP DISCONNECTED");

          instance.sock = null;

          if (loggedOut || instance.manuallyDisconnected) {
            instance.ownerJid = null;
            instance.pairing = false;
            instance.qr = null;
            instance.qrReady = false;

            // A device removed from WhatsApp becomes logged out.
            // Remove its obsolete Baileys credentials so the next
            // pairing attempt starts with fresh authentication state.
            if (loggedOut) {
              try {
                await clearSupabaseAuthState(
                  sessionId(instance.userId)
                );

                logger.info({
                  userId: instance.userId
                }, "LOGGED-OUT WHATSAPP CREDENTIALS CLEARED");
              } catch (clearError) {
                logger.error({
                  userId: instance.userId,
                  error: getErrorMessage(clearError)
                }, "FAILED TO CLEAR LOGGED-OUT WHATSAPP CREDENTIALS");
              }
            }

            return;
          }

          if (instance.pairing) {
            instance.pairing = false;
            return;
          }

          clearTimeout(instance.reconnectTimer);

          // Exponential backoff avoids rapid reconnect loops and reduces
          // duplicate-session conflicts when WhatsApp is temporarily unstable.
          const delay = Math.min(30000, 2000 * (2 ** Math.min(instance.reconnectAttempts, 4)));
          instance.reconnectAttempts += 1;
          clearTimeout(instance.reconnectTimer);
          instance.reconnectTimer = setTimeout(() => {
            if (instance.manuallyDisconnected || instance.connected || instance.connecting || instance.sock) return;
            startWhatsApp(instance).catch(error => {
              logger.error({ userId: instance.userId, error: getErrorMessage(error) }, "RECONNECTION FAILED");
            });
          }, delay);
        }
      })().catch(error => {
        logger.error({
          userId: instance.userId,
          error: getErrorMessage(error)
        }, "CONNECTION EVENT ERROR");
      });
    });

    // INCOMING MESSAGES

    sock.ev.on("messages.upsert", ({ messages, type }) => {
      void (async () => {
        // Ignore events from sockets replaced during reconnect/deploy races.
        if (generation !== instance.generation || instance.sock !== sock) return;
        if (type !== "notify") return;

        for (const msg of messages || []) {
          try {
            if (!msg.message || msg.key.fromMe) continue;

            const remoteJid = msg.key.remoteJid;
            if (!remoteJid) continue;

            if (
              remoteJid === "status@broadcast" ||
              remoteJid.endsWith("@newsletter")
            ) continue;

            const content =
              baileys.extractMessageContent(msg.message);

            const message =
              content?.conversation ||
              content?.extendedTextMessage?.text ||
              content?.imageMessage?.caption ||
              content?.videoMessage?.caption ||
              content?.documentMessage?.caption ||
              "";

            if (!message) continue;

            logger.info({
              userId: instance.userId,
              remoteJid,
              message
            }, "INCOMING MESSAGE");
            void recordActivity(instance, "message_received");

            const prefix = instance.state.prefix || ".";
            const trimmedMessage = message.trim();
            const isDirectChat =
              remoteJid.endsWith("@s.whatsapp.net") ||
              remoteJid.endsWith("@lid");

            // Keyword automations and AI auto-replies are opt-in.
            // They only answer direct chats, never groups or broadcast lists.
            if (isDirectChat && trimmedMessage && !trimmedMessage.startsWith(prefix)) {
              const now = Date.now();
              const lastReplyAt = instance.autoReplyCooldowns.get(remoteJid) || 0;
              const hasCooldownPassed = now - lastReplyAt >= 15000;

              if (hasCooldownPassed) {
                const matchedRule = instance.automationRules.find(rule =>
                  rule.enabled &&
                  trimmedMessage.toLowerCase().includes(String(rule.trigger_text || "").toLowerCase())
                );

                if (matchedRule) {
                  instance.autoReplyCooldowns.set(remoteJid, now);
                  await sock.sendMessage(remoteJid, {
                    text: matchedRule.response_text
                  }, { quoted: msg });
                  void recordActivity(instance, "auto_reply_sent");
                  continue;
                }

                if (instance.state.awayEnabled) {
                  const lastAwayAt = instance.awayReplyCooldowns.get(remoteJid) || 0;
                  if (now - lastAwayAt >= 6 * 60 * 60 * 1000) {
                    instance.awayReplyCooldowns.set(remoteJid, now);
                    await sock.sendMessage(remoteJid, {
                      text: instance.state.awayMessage || "Thanks for your message. I am currently away and will reply when I am available."
                    }, { quoted: msg });
                    void recordActivity(instance, "away_reply_sent");
                  }
                  continue;
                }

                if (instance.state.welcomeEnabled && !instance.welcomedContacts.has(remoteJid)) {
                  instance.welcomedContacts.add(remoteJid);
                  await sock.sendMessage(remoteJid, {
                    text: instance.state.welcomeMessage || "Hello! Thanks for messaging. How can I help you?"
                  }, { quoted: msg });
                  void recordActivity(instance, "welcome_message_sent");
                }

                if (instance.state.chatbot && process.env.GEMINI_API_KEY) {
                  instance.autoReplyCooldowns.set(remoteJid, now);
                  try {
                    if (instance.state.autotyping) {
                      await sock.sendPresenceUpdate("composing", remoteJid);
                    }
                    const answer = await generateAutoReply(trimmedMessage, instance.state.aiPersonality);
                    await sock.sendMessage(remoteJid, {
                      text: answer
                    }, { quoted: msg });
                    void recordActivity(instance, "ai_reply_sent");
                  } catch (aiError) {
                    logger.error({
                      userId: instance.userId,
                      error: getErrorMessage(aiError)
                    }, "AI AUTO-REPLY FAILED");
                  } finally {
                    if (instance.state.autotyping) {
                      await sock.sendPresenceUpdate("paused", remoteJid).catch(() => {});
                    }
                  }
                }
              }
            }

            if (!trimmedMessage.startsWith(prefix)) continue;

            const parts = message
              .trim()
              .slice(prefix.length)
              .trim()
              .split(/\s+/);

            const command =
              (parts.shift() || "").toLowerCase();

            if (!command) continue;

            const args = parts;

            const sender = normalizeJid(
              msg.key.participant || remoteJid
            );

            const isOwner =
              Boolean(instance.ownerJid) &&
              sender === instance.ownerJid;

            const sendBotMessage = async (jid, text, options = {}) => {
              logger.info({ userId: instance.userId, jid },
                "SENDING BOT MESSAGE");

              const result = await sock.sendMessage(jid, {
                text,
                ...options
              });

              logger.info({ userId: instance.userId, jid },
                "BOT MESSAGE SENT");

              return result;
            };

            logger.info({
              userId: instance.userId,
              command,
              sender,
              isOwner,
              mode: instance.state.mode
            }, "PROCESSING COMMAND");

            void recordActivity(instance, "command_used");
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
              logger.error({
                userId: instance.userId,
                error: getErrorMessage(error)
              }, "SETTINGS SYNC FAILED");
            });

            logger.info({
              userId: instance.userId,
              command
            }, "COMMAND COMPLETED");

          } catch (error) {
            logger.error({
              userId: instance.userId,
              error: getErrorMessage(error),
              stack: error?.stack
            }, "MESSAGE HANDLING FAILED");
          }
        }
      })().catch(error => {
        logger.error(error, "MESSAGE EVENT FAILED");
      });
    });

    // CALL EVENTS

    sock.ev.on("call", calls => {
      void (async () => {
        // An obsolete socket must not act on behalf of the current session.
        if (generation !== instance.generation || instance.sock !== sock) return;
        if (!instance.state.anticall) return;

        for (const call of calls) {
          if (call.status !== "offer") continue;

          try {
            await sock.rejectCall(call.id, call.from);
          } catch (error) {
            logger.error(error, "CALL REJECTION FAILED");
          }
        }
      })();
    });

    return sock;

  } catch (error) {
    instance.connecting = false;
    instance.connectionState = "closed";
    instance.lastError = getErrorMessage(error);

    logger.error({
      userId: instance.userId,
      error: getErrorMessage(error)
    }, "WHATSAPP STARTUP FAILED");

    throw error;
  }
}

// --------------------------------------------------
// HEALTH
// --------------------------------------------------

app.get("/health", (req, res) => {
  const activeSessions = [...sessions.values()];
  const connected = activeSessions.filter(session => session.connected).length;
  const connecting = activeSessions.filter(session => session.connecting).length;
  res.json({
    success: true,
    service: "Classic Nehy Bot",
    status: "Online",
    capacity: {
      maximum: MAX_BOT_SLOTS,
      connected,
      connecting,
      available: Math.max(0, MAX_BOT_SLOTS - connected - connecting)
    },
    timestamp: new Date().toISOString()
  });
});

// --------------------------------------------------
// AUTOMATION RULES
// --------------------------------------------------

app.get("/api/automation/rules", authenticate, async (req, res) => {
  try {
    const instance = getInstance(req.user.id);
    const rules = await loadAutomationRules(instance);
    res.json({ success: true, rules });
  } catch (error) {
    logger.error({ error: getErrorMessage(error) }, "AUTOMATION RULES LOAD FAILED");
    res.status(500).json({ error: "Unable to load automation rules." });
  }
});

app.post("/api/automation/rules", authenticate, async (req, res) => {
  try {
    const trigger = String(req.body?.trigger || "").trim();
    const response = String(req.body?.response || "").trim();

    if (!trigger || trigger.length > 80 || !response || response.length > 1000) {
      return res.status(400).json({
        error: "Trigger must be 1–80 characters and reply must be 1–1000 characters."
      });
    }

    const { data, error } = await supabase
      .from("bot_automation_rules")
      .insert({
        user_id: req.user.id,
        trigger_text: trigger,
        response_text: response,
        enabled: true
      })
      .select("id,trigger_text,response_text,enabled")
      .single();

    if (error) {
      if (error.code === "23505") {
        return res.status(409).json({ error: "A rule with this trigger already exists." });
      }
      throw error;
    }

    const instance = getInstance(req.user.id);
    await loadAutomationRules(instance);
    res.status(201).json({ success: true, rule: data, rules: instance.automationRules });
  } catch (error) {
    logger.error({ error: getErrorMessage(error) }, "AUTOMATION RULE CREATE FAILED");
    res.status(500).json({ error: "Unable to create automation rule." });
  }
});


app.patch("/api/automation/rules/:id", authenticate, async (req, res) => {
  try {
    if (typeof req.body?.enabled !== "boolean") {
      return res.status(400).json({ error: "Enabled must be true or false." });
    }
    const { data, error } = await supabase
      .from("bot_automation_rules")
      .update({ enabled: req.body.enabled })
      .eq("id", req.params.id)
      .eq("user_id", req.user.id)
      .select("id");
    if (error) throw error;
    if (!data?.length) return res.status(404).json({ error: "Automation rule not found." });
    const instance = getInstance(req.user.id);
    await loadAutomationRules(instance);
    res.json({ success: true, rules: instance.automationRules });
  } catch (error) {
    logger.error({ error: getErrorMessage(error) }, "AUTOMATION RULE UPDATE FAILED");
    res.status(500).json({ error: "Unable to update automation rule." });
  }
});

app.delete("/api/automation/rules/:id", authenticate, async (req, res) => {
  try {
    const { error } = await supabase
      .from("bot_automation_rules")
      .delete()
      .eq("id", req.params.id)
      .eq("user_id", req.user.id);

    if (error) throw error;

    const instance = getInstance(req.user.id);
    await loadAutomationRules(instance);
    res.json({ success: true, rules: instance.automationRules });
  } catch (error) {
    logger.error({ error: getErrorMessage(error) }, "AUTOMATION RULE DELETE FAILED");
    res.status(500).json({ error: "Unable to delete automation rule." });
  }
});

app.get("/api/activity", authenticate, async (req, res) => {
  try {
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 30));
    const { data, error } = await supabase
      .from("bot_activity_logs")
      .select("id,event_type,created_at")
      .eq("user_id", req.user.id)
      .order("created_at", { ascending: false })
      .limit(limit);
    if (error) throw error;
    res.json({ success: true, events: data || [] });
  } catch (error) {
    logger.error({ error: getErrorMessage(error) }, "ACTIVITY LOG LOAD FAILED");
    res.status(500).json({ error: "Unable to load activity history." });
  }
});

app.get("/api/ai/status", authenticate, async (req, res) => {
  try {
    const instance = getInstance(req.user.id);
    await loadSettings(instance);
    res.json({
      success: true,
      configured: Boolean(process.env.GEMINI_API_KEY),
      enabled: instance.state.chatbot
    });
  } catch (error) {
    logger.error({ error: getErrorMessage(error) }, "AI STATUS LOAD FAILED");
    res.status(500).json({ error: "Unable to load AI status." });
  }
});

// --------------------------------------------------
// GLOBAL DASHBOARD STATISTICS
// --------------------------------------------------

app.get(
  "/api/dashboard/stats",
  authenticate,
  async (req, res) => {
    try {
      const { count, error } = await supabase
        .from("baileys_auth")
        .select("session_id", {
          count: "exact",
          head: true
        })
        .eq("key", "creds");

      if (error) throw error;

      const botsPaired = count || 0;

      res.json({
        success: true,
        stats: {
          botsPaired,
          servers: 1,
          availableSlots: Math.max(
            0,
            MAX_BOT_SLOTS - botsPaired
          )
        }
      });

    } catch (error) {
      logger.error({
        error: getErrorMessage(error)
      }, "DASHBOARD STATISTICS FAILED");

      res.status(500).json({
        error: "Unable to load dashboard statistics."
      });
    }
  }
);

// --------------------------------------------------
// WHATSAPP STATUS
// --------------------------------------------------

app.get(
  "/api/whatsapp/status",
  authenticate,
  (req, res) => {
    const instance = getInstance(req.user.id);
    res.json(statusResponse(instance));
  }
);

// --------------------------------------------------
// PAIRING CODE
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
          error: "WhatsApp is already connected."
        });
      }

      if (
        instance.pairing ||
        instance.connecting ||
        instance.sock
      ) {
        return res.status(409).json({
          error: "A WhatsApp connection is already running."
        });
      }

      instance.pairing = true;
      instance.qrReady = false;
      instance.pairingCode = null;

      const sock = await startWhatsApp(instance);

      if (!sock) {
        throw new Error("WhatsApp socket unavailable.");
      }

      await waitForPairingReady(instance);

      if (
        instance.sock !== sock ||
        instance.connectionState === "closed"
      ) {
        throw new Error("WhatsApp connection closed.");
      }

      const pairingCode =
        await sock.requestPairingCode(phone);

      if (!pairingCode) {
        throw new Error("Pairing code was not returned.");
      }

      instance.pairingCode = pairingCode;
      instance.pairing = false;

      res.json({
        success: true,
        pairingCode
      });

    } catch (error) {
      instance.pairing = false;
      instance.pairingCode = null;
      instance.lastError = getErrorMessage(error);

      logger.error({
        userId: req.user.id,
        error: getErrorMessage(error)
      }, "PAIRING FAILED");

      res.status(500).json({
        error: instance.lastError
      });
    }
  }
);

// --------------------------------------------------
// START QR-BASED LINKING
// --------------------------------------------------

app.post(
  "/api/whatsapp/qr/start",
  authenticate,
  async (req, res) => {
    const instance = getInstance(req.user.id);

    try {
      if (instance.connected) {
        return res.status(409).json({
          error: "WhatsApp is already connected."
        });
      }

      if (instance.pairing || instance.connecting || instance.sock) {
        return res.status(409).json({
          error: "A WhatsApp connection is already running."
        });
      }

      instance.pairing = true;
      instance.qrReady = false;
      instance.qr = null;
      instance.pairingCode = null;

      const sock = await startWhatsApp(instance);
      if (!sock) throw new Error("WhatsApp socket unavailable.");

      await waitForPairingReady(instance);

      if (
        instance.sock !== sock ||
        instance.connectionState === "closed" ||
        !instance.qr
      ) {
        throw new Error("WhatsApp QR code could not be generated.");
      }

      instance.pairing = false;
      res.json({ success: true, message: "QR code is ready." });
    } catch (error) {
      instance.pairing = false;
      instance.lastError = getErrorMessage(error);
      logger.error({
        userId: req.user.id,
        error: instance.lastError
      }, "QR PAIRING FAILED");
      res.status(500).json({ error: instance.lastError });
    }
  }
);

// --------------------------------------------------
// QR CODE
// --------------------------------------------------

app.get(
  "/api/whatsapp/qr",
  authenticate,
  (req, res) => {
    const instance = getInstance(req.user.id);

    if (!instance.qr) {
      return res.status(404).json({
        error: "QR code unavailable."
      });
    }

    res.json({
      success: true,
      qr: instance.qr
    });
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
      instance.generation++;

      rejectPairingWaiters(
        instance,
        new Error("WhatsApp disconnected.")
      );

      const sock = instance.sock;

      instance.sock = null;
      instance.connected = false;
      instance.connecting = false;
      instance.connectionState = "closed";
      instance.pairingCode = null;
      instance.ownerJid = null;
      instance.qr = null;
      instance.qrReady = false;

      if (sock) {
        try {
          await sock.logout();
        } catch (error) {
          logger.warn(error, "LOGOUT FAILED");
        }
      }

      await clearSupabaseAuthState(
        sessionId(instance.userId)
      );

      res.json({
        success: true,
        message: "WhatsApp disconnected."
      });

    } catch (error) {
      logger.error(error, "DISCONNECT FAILED");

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
          chatbot: instance.state.chatbot,
          welcomeEnabled: instance.state.welcomeEnabled === true,
          awayEnabled: instance.state.awayEnabled === true,
          welcomeMessage: instance.state.welcomeMessage || "Hello! Thanks for messaging. How can I help you?",
          awayMessage: instance.state.awayMessage || "Thanks for your message. I am currently away and will reply when I am available.",
          aiPersonality: instance.state.aiPersonality || "friendly"
        }
      });

    } catch (error) {
      logger.error(error, "SETTINGS LOAD FAILED");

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
        "chatbot",
        "welcomeEnabled",
        "awayEnabled",
        "welcomeMessage",
        "awayMessage",
        "aiPersonality"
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

        } else if (key === "welcomeEnabled" || key === "awayEnabled") {
          if (typeof req.body[key] !== "boolean") {
            return res.status(400).json({ error: `Invalid value for ${key}.` });
          }
          instance.state[key] = req.body[key];
        } else if (key === "welcomeMessage" || key === "awayMessage") {
          const value = String(req.body[key] || "").trim();
          if (!value || value.length > 500) {
            return res.status(400).json({ error: `${key} must contain 1 to 500 characters.` });
          }
          instance.state[key] = value;
        } else if (key === "aiPersonality") {
          if (!["friendly", "professional", "concise", "swahili"].includes(req.body[key])) {
            return res.status(400).json({ error: "Invalid AI personality." });
          }
          instance.state.aiPersonality = req.body[key];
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
      logger.error(error, "SETTINGS UPDATE FAILED");

      res.status(500).json({
        error: "Unable to save settings."
      });
    }
  }
);


// --------------------------------------------------
// SCHEDULED DIRECT MESSAGES
// --------------------------------------------------

app.get("/api/scheduled-messages", authenticate, async (req, res) => {
  try {
    const { data, error } = await supabase
      .from("bot_scheduled_messages")
      .select("id,recipient_number,message_text,scheduled_at,status,sent_at,created_at")
      .eq("user_id", req.user.id)
      .order("scheduled_at", { ascending: true })
      .limit(50);
    if (error) throw error;
    res.json({ success: true, messages: data || [] });
  } catch (error) {
    logger.error({ error: getErrorMessage(error) }, "SCHEDULED MESSAGES LOAD FAILED");
    res.status(500).json({ error: "Unable to load scheduled messages." });
  }
});

app.post("/api/scheduled-messages", authenticate, async (req, res) => {
  try {
    const recipient = String(req.body?.recipient || "").replace(/\D/g, "");
    const message = String(req.body?.message || "").trim();
    const scheduledAt = new Date(req.body?.scheduledAt);
    const delay = scheduledAt.getTime() - Date.now();

    if (!/^\d{10,15}$/.test(recipient)) {
      return res.status(400).json({ error: "Enter a recipient number with country code (10–15 digits)." });
    }
    if (!message || message.length > 1000) {
      return res.status(400).json({ error: "Message must contain 1–1000 characters." });
    }
    if (!Number.isFinite(scheduledAt.getTime()) || delay < 60000 || delay > 30 * 24 * 60 * 60 * 1000) {
      return res.status(400).json({ error: "Choose a time at least one minute and no more than 30 days ahead." });
    }

    const { data, error } = await supabase
      .from("bot_scheduled_messages")
      .insert({
        user_id: req.user.id,
        recipient_number: recipient,
        message_text: message,
        scheduled_at: scheduledAt.toISOString(),
        status: "pending"
      })
      .select("id,recipient_number,message_text,scheduled_at,status")
      .single();
    if (error) throw error;
    res.status(201).json({ success: true, scheduledMessage: data });
  } catch (error) {
    logger.error({ error: getErrorMessage(error) }, "SCHEDULED MESSAGE CREATE FAILED");
    res.status(500).json({ error: "Unable to schedule this message." });
  }
});

app.delete("/api/scheduled-messages/:id", authenticate, async (req, res) => {
  try {
    const { data, error } = await supabase
      .from("bot_scheduled_messages")
      .delete()
      .eq("id", req.params.id)
      .eq("user_id", req.user.id)
      .eq("status", "pending")
      .select("id");
    if (error) throw error;
    if (!data?.length) return res.status(404).json({ error: "Pending scheduled message not found." });
    res.json({ success: true });
  } catch (error) {
    logger.error({ error: getErrorMessage(error) }, "SCHEDULED MESSAGE DELETE FAILED");
    res.status(500).json({ error: "Unable to cancel scheduled message." });
  }
});

// One process-local worker. Prevent overlapping polls when a database or
// WhatsApp operation takes longer than the polling interval.
let scheduledWorkerRunning = false;
setInterval(async () => {
  if (scheduledWorkerRunning) return;
  scheduledWorkerRunning = true;
  try {
    const { data: due, error } = await supabase
      .from("bot_scheduled_messages")
      .select("id,user_id,recipient_number,message_text")
      .eq("status", "pending")
      .lte("scheduled_at", new Date().toISOString())
      .order("scheduled_at", { ascending: true })
      .limit(20);
    if (error) throw error;

    for (const item of due || []) {
      const instance = getInstance(item.user_id);
      if (!instance.connected || !instance.sock) continue;

      const { data: claimed, error: claimError } = await supabase
        .from("bot_scheduled_messages")
        .update({ status: "processing" })
        .eq("id", item.id)
        .eq("status", "pending")
        .select("id");
      if (claimError || !claimed?.length) continue;

      try {
        await instance.sock.sendMessage(`${item.recipient_number}@s.whatsapp.net`, {
          text: item.message_text
        });
        await supabase.from("bot_scheduled_messages")
          .update({ status: "sent", sent_at: new Date().toISOString() })
          .eq("id", item.id);
        void recordActivity(instance, "scheduled_message_sent");
      } catch (sendError) {
        await supabase.from("bot_scheduled_messages")
          .update({ status: "failed" })
          .eq("id", item.id);
        logger.error({ userId: item.user_id, messageId: item.id, error: getErrorMessage(sendError) },
          "SCHEDULED MESSAGE SEND FAILED");
      }
    }
  } catch (error) {
    logger.error({ error: getErrorMessage(error) }, "SCHEDULED MESSAGE WORKER FAILED");
  } finally {
    scheduledWorkerRunning = false;
  }
}, 15000);


 // --------------------------------------------------
 // SAVED QUICK REPLY TEMPLATES
 // --------------------------------------------------

app.get("/api/quick-replies", authenticate, async (req, res) => {
  try {
    const { data, error } = await supabase
      .from("bot_quick_replies")
      .select("id,title,message_text,created_at")
      .eq("user_id", req.user.id)
      .order("created_at", { ascending: false })
      .limit(50);
    if (error) throw error;
    res.json({ success: true, replies: data || [] });
  } catch (error) {
    logger.error({ error: getErrorMessage(error) }, "QUICK REPLIES LOAD FAILED");
    res.status(500).json({ error: "Unable to load saved replies." });
  }
});

app.post("/api/quick-replies", authenticate, async (req, res) => {
  try {
    const title = String(req.body?.title || "").trim();
    const message = String(req.body?.message || "").trim();
    if (!title || title.length > 60 || !message || message.length > 1000) {
      return res.status(400).json({ error: "Title must be 1–60 characters and reply 1–1000 characters." });
    }
    const { data, error } = await supabase
      .from("bot_quick_replies")
      .insert({ user_id: req.user.id, title, message_text: message })
      .select("id,title,message_text,created_at")
      .single();
    if (error) throw error;
    res.status(201).json({ success: true, reply: data });
  } catch (error) {
    logger.error({ error: getErrorMessage(error) }, "QUICK REPLY CREATE FAILED");
    res.status(500).json({ error: "Unable to save this quick reply." });
  }
});

app.delete("/api/quick-replies/:id", authenticate, async (req, res) => {
  try {
    const { data, error } = await supabase
      .from("bot_quick_replies")
      .delete()
      .eq("id", req.params.id)
      .eq("user_id", req.user.id)
      .select("id");
    if (error) throw error;
    if (!data?.length) return res.status(404).json({ error: "Saved reply not found." });
    res.json({ success: true });
  } catch (error) {
    logger.error({ error: getErrorMessage(error) }, "QUICK REPLY DELETE FAILED");
    res.status(500).json({ error: "Unable to delete this quick reply." });
  }
});


 // --------------------------------------------------
 // CONTACT BOOK
 // --------------------------------------------------

app.get("/api/contacts", authenticate, async (req, res) => {
  try {
    const { data, error } = await supabase
      .from("bot_contacts")
      .select("id,display_name,phone_number,tags,notes,created_at,updated_at")
      .eq("user_id", req.user.id)
      .order("display_name", { ascending: true })
      .limit(500);
    if (error) throw error;
    res.json({ success: true, contacts: data || [] });
  } catch (error) {
    logger.error({ error: getErrorMessage(error) }, "CONTACTS LOAD FAILED");
    res.status(500).json({ error: "Unable to load contacts." });
  }
});

app.post("/api/contacts", authenticate, async (req, res) => {
  try {
    const displayName = String(req.body?.displayName || "").trim();
    const phone = String(req.body?.phoneNumber || "").replace(/\D/g, "");
    const tags = String(req.body?.tags || "").trim().slice(0, 120);
    const notes = String(req.body?.notes || "").trim().slice(0, 500);
    if (!displayName || displayName.length > 80) {
      return res.status(400).json({ error: "Contact name must contain 1–80 characters." });
    }
    if (!/^\d{10,15}$/.test(phone)) {
      return res.status(400).json({ error: "Phone number must include country code and contain 10–15 digits." });
    }
    const { data, error } = await supabase
      .from("bot_contacts")
      .upsert({
        user_id: req.user.id,
        display_name: displayName,
        phone_number: phone,
        tags,
        notes,
        updated_at: new Date().toISOString()
      }, { onConflict: "user_id,phone_number" })
      .select("id,display_name,phone_number,tags,notes,created_at,updated_at")
      .single();
    if (error) throw error;
    res.status(201).json({ success: true, contact: data });
  } catch (error) {
    logger.error({ error: getErrorMessage(error) }, "CONTACT SAVE FAILED");
    res.status(500).json({ error: "Unable to save contact." });
  }
});

app.delete("/api/contacts/:id", authenticate, async (req, res) => {
  try {
    const { data, error } = await supabase
      .from("bot_contacts")
      .delete()
      .eq("id", req.params.id)
      .eq("user_id", req.user.id)
      .select("id");
    if (error) throw error;
    if (!data?.length) return res.status(404).json({ error: "Contact not found." });
    res.json({ success: true });
  } catch (error) {
    logger.error({ error: getErrorMessage(error) }, "CONTACT DELETE FAILED");
    res.status(500).json({ error: "Unable to delete contact." });
  }
});

// --------------------------------------------------
// STATIC WEBSITE
// --------------------------------------------------

app.use(express.static(__dirname, {
  maxAge: "1d",
  etag: true,
  lastModified: true,
  setHeaders(res, filePath) {
    // HTML can be refreshed frequently after a deployment; images and other
    // static files can be cached longer to avoid repeated downloads.
    if (filePath.endsWith(".html")) {
      res.setHeader("Cache-Control", "public, max-age=60, must-revalidate");
    } else {
      res.setHeader("Cache-Control", "public, max-age=86400");
    }
  }
}));

app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "index.html"));
});

// --------------------------------------------------
// ERROR HANDLER
// --------------------------------------------------

app.use((err, req, res, next) => {
  logger.error(err, "EXPRESS ERROR");

  if (res.headersSent) return next(err);

  res.status(500).json({
    error: "Internal server error."
  });
});

// --------------------------------------------------
// START SERVER
// --------------------------------------------------

app.listen(PORT, "0.0.0.0", () => {
  logger.info(`Classic Nehy Bot listening on port ${PORT}`);

  // Restore linked customer sessions after a Render/process restart.
  // Only the credential row is used as the session index; no user data is
  // loaded until that customer's socket is started.
  void (async () => {
    try {
      const { data, error } = await supabase
        .from("baileys_auth")
        .select("session_id")
        .eq("key", "creds")
        .like("session_id", "unilink-%")
        .limit(MAX_BOT_SLOTS);

      if (error) throw error;

      const sessionIds = [...new Set((data || []).map(row => row.session_id))]
        .filter(id => typeof id === "string" && id.startsWith("unilink-"));

      logger.info({ sessions: sessionIds.length }, "RESTORING SAVED WHATSAPP SESSIONS");

      for (const id of sessionIds) {
        const userId = id.slice("unilink-".length);
        if (!userId) continue;

        const instance = getInstance(userId);
        try {
          await startWhatsApp(instance);
          logger.info({ userId }, "SAVED WHATSAPP SESSION RESTORE STARTED");
        } catch (restoreError) {
          logger.error({ userId, error: getErrorMessage(restoreError) },
            "SAVED WHATSAPP SESSION RESTORE FAILED");
        }

        // Stagger socket creation to avoid a burst of concurrent auth reads
        // and WhatsApp handshakes when the service boots.
        await new Promise(resolve => setTimeout(resolve, 1200));
      }
    } catch (error) {
      logger.error({ error: getErrorMessage(error) }, "WHATSAPP SESSION RESTORE FAILED");
    }
  })();
});
