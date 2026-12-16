
import express from "express";
import cors from "cors";
import pino from "pino";
import QRCode from "qrcode";
import axios from "axios";
import path from "path";
import * as baileys from "@whiskeysockets/baileys";
import { createClient } from "@supabase/supabase-js";

import {
  botState,
  handleCommand,
  OWNER_JID
} from "./commands.js";

import {
  useSupabaseAuthState,
  clearSupabaseAuthState
} from "./supabaseAuth.js";

// --------------------------------------------------
// BAILEYS
// --------------------------------------------------

const makeWASocket =
  baileys.default || baileys.makeWASocket;

const {
  DisconnectReason,
  Browsers,
  fetchLatestBaileysVersion
} = baileys;

// --------------------------------------------------
// EXPRESS SERVER
// --------------------------------------------------

const app = express();

app.use(cors());
app.use(express.json({ limit: "1mb" }));

const PORT = process.env.PORT || 3000;

// --------------------------------------------------
// SUPABASE
// --------------------------------------------------

const SUPABASE_URL =
  process.env.SUPABASE_URL || "";

const SUPABASE_KEY =
  process.env.SUPABASE_SERVICE_ROLE_KEY || "";

const supabase =
  SUPABASE_URL && SUPABASE_KEY
    ? createClient(SUPABASE_URL, SUPABASE_KEY)
    : null;

const AUTH_SESSION_ID = "classic-nehy-main";

const logger = pino({
  level: "silent"
});

// --------------------------------------------------
// BOT VARIABLES
// --------------------------------------------------

let sock = null;

let botStatus = "Not connected";

let waConnectionState = "close";

let waRegistered = false;

let latestQrDataUrl = null;

let welcomeSent = false;

let isStarting = false;

let pairingInProgress = false;

let reconnectTimer = null;

let reconnectAttempts = 0;

const botSentIds = new Set();

// --------------------------------------------------
// STATISTICS
// --------------------------------------------------

function getStatistics() {
  const botsPaired =
    botStatus === "Connected" ? 1 : 0;

  const servers = 1;

  const slotLimit = Math.max(
    1,
    Number.parseInt(
      process.env.BOT_SLOT_LIMIT || "1",
      10
    ) || 1
  );

  const availableSlots = Math.max(
    0,
    slotLimit - botsPaired
  );

  return {
    botsPaired,
    servers,
    availableSlots
  };
}

// --------------------------------------------------
// HELPERS
// --------------------------------------------------

function delay(ms) {
  return new Promise(resolve => {
    setTimeout(resolve, ms);
  });
}

async function sendBotMessage(
  jid,
  content,
  options = {}
) {
  if (!sock || botStatus !== "Connected") {
    throw new Error(
      "WhatsApp is not connected."
    );
  }

  const sent = await sock.sendMessage(
    jid,
    content,
    options
  );

  if (sent?.key?.id) {
    botSentIds.add(sent.key.id);

    setTimeout(() => {
      botSentIds.delete(sent.key.id);
    }, 60000);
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

    if (data?.mode) {
      botState.mode = data.mode;
    }

  } catch (error) {
    console.error(
      "Mode restore failed:",
      error.message
    );
  }
}

async function setBotModeInDb(newMode) {
  if (!supabase) return;

  try {
    const {
      data: existing,
      error: readError
    } = await supabase
      .from("bot_settings")
      .select("id")
      .limit(1)
      .maybeSingle();

    if (readError) throw readError;

    if (existing) {
      const { error } = await supabase
        .from("bot_settings")
        .update({
          mode: newMode
        })
        .eq("id", existing.id);

      if (error) throw error;
    }

  } catch (error) {
    console.error(
      "Mode save failed:",
      error.message
    );
  }
}

// --------------------------------------------------
// RECONNECTION
// --------------------------------------------------

async function scheduleReconnect() {
  if (reconnectTimer) return;

  reconnectAttempts++;

  const wait = Math.min(
    5000 * reconnectAttempts,
    60000
  );

  console.log(
    `Reconnecting in ${wait / 1000} seconds...`
  );

  reconnectTimer = setTimeout(async () => {
    reconnectTimer = null;

    await startWhatsApp();
  }, wait);
}

// --------------------------------------------------
// WHATSAPP CONNECTION
// --------------------------------------------------

async function startWhatsApp() {
  if (
    isStarting ||
    botStatus === "Connected"
  ) {
    return;
  }

  isStarting = true;

  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }

  try {
    if (!supabase) {
      throw new Error(
        "Supabase environment variables are missing."
      );
    }

    if (sock) {
      try {
        sock.ev.removeAllListeners();
        sock.end(undefined);
      } catch {}

      sock = null;
    }

    waConnectionState = "close";

    await syncModeFromDb();

    const {
      state,
      saveCreds
    } = await useSupabaseAuthState(
      AUTH_SESSION_ID
    );

    // Remember whether this session is already registered.
    waRegistered = Boolean(
      state?.creds?.registered
    );

    console.log(
      "WhatsApp registered session:",
      waRegistered
    );

    const { version } =
      await fetchLatestBaileysVersion();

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

    const activeSocket = sock;

    // --------------------------------------------------
    // SAVE CREDENTIALS
    // --------------------------------------------------

    sock.ev.on(
      "creds.update",
      async () => {
        try {
          await saveCreds();

          waRegistered = Boolean(
            state?.creds?.registered
          );

          console.log(
            "WhatsApp credentials saved to Supabase."
          );

        } catch (error) {
          console.error(
            "Credentials backup failed:",
            error.message
          );
        }
      }
    );

    // --------------------------------------------------
    // ANTI-CALL
    // --------------------------------------------------

    sock.ev.on(
      "call",
      async calls => {
        if (!botState.anticall) return;

        for (const call of calls) {
          if (call.status === "offer") {
            try {
              await activeSocket.rejectCall(
                call.id,
                call.from
              );

              await sendBotMessage(
                call.from,
                {
                  text:
                    "📵 *CLASSIC NEHY BOT:* Calls are automatically rejected."
                }
              );

            } catch {}
          }
        }
      }
    );

    // --------------------------------------------------
    // GROUP WELCOME AND GOODBYE
    // --------------------------------------------------

    sock.ev.on(
      "group-participants.update",
      async ({
        id,
        participants,
        action
      }) => {
        try {
          if (
            action === "add" &&
            botState.welcomeGroups.has(id)
          ) {
            for (const user of participants) {
              await sendBotMessage(
                id,
                {
                  text:
                    `👋 Welcome @${user.split("@")[0]} to the group!`,
                  mentions: [user]
                }
              );
            }
          }

          if (
            action === "remove" &&
            botState.goodbyeGroups.has(id)
          ) {
            for (const user of participants) {
              await sendBotMessage(
                id,
                {
                  text:
                    `🚪 Goodbye @${user.split("@")[0]}!`,
                  mentions: [user]
                }
              );
            }
          }

        } catch {}
      }
    );

    // --------------------------------------------------
    // CONNECTION EVENTS
    // --------------------------------------------------

    sock.ev.on(
      "connection.update",
      async ({
        connection,
        lastDisconnect,
        qr
      }) => {
        if (connection) {
          waConnectionState = connection;

          console.log(
            "WhatsApp connection state:",
            connection
          );
        }

        if (qr) {
          try {
            latestQrDataUrl =
              await QRCode.toDataURL(qr);

            botStatus = "Waiting for QR scan";

          } catch (error) {
            console.error(
              "QR generation failed:",
              error.message
            );
          }
        }

        // CONNECTION OPEN

        if (connection === "open") {
          botStatus = "Connected";

          waConnectionState = "open";

          latestQrDataUrl = null;

          reconnectAttempts = 0;

          pairingInProgress = false;

          console.log(
            "CLASSIC NEHY BOT connected!"
          );

          if (
            !welcomeSent &&
            activeSocket?.user?.id
          ) {
            welcomeSent = true;

            const connectedJid =
              activeSocket.user.id.split(":")[0] +
              "@s.whatsapp.net";

            try {
              await sendBotMessage(
                connectedJid,
                {
                  text:
                    `❄️🌹 *CLASSIC NEHY BOT IS ACTIVE!* 🌹❄️\n\n` +
                    `• *Owner:* Dkt.Classic Nehy\n` +
                    `• *Prefix:* ${botState.prefix}\n` +
                    `• *Mode:* ${botState.mode.toUpperCase()}\n` +
                    `• *AutoViewStatus:* ON ✅\n` +
                    `• *AutoReactStatus:* ON ✅\n\n` +
                    `Send *${botState.prefix}menu* to open all commands!`
                }
              );

            } catch (error) {
              console.error(
                "Welcome message failed:",
                error.message
              );
            }
          }
        }

        // CONNECTION CLOSED

        if (connection === "close") {
          botStatus = "Not connected";

          waConnectionState = "close";

          const statusCode =
            lastDisconnect?.error?.output?.statusCode;

          console.log(
            "WhatsApp disconnected:",
            statusCode
          );

          console.log(
            "Disconnect details:",
            lastDisconnect?.error?.message
          );

          if (sock === activeSocket) {
            sock = null;
          }

          latestQrDataUrl = null;

          welcomeSent = false;

          pairingInProgress = false;

          if (
            statusCode === DisconnectReason.loggedOut
          ) {
            console.log(
              "WhatsApp logged out. Saved Supabase credentials have been retained."
            );

            return;
          }

          await scheduleReconnect();
        }
      }
    );

    // --------------------------------------------------
    // INCOMING MESSAGES
    // --------------------------------------------------

    sock.ev.on(
      "messages.upsert",
      async ({
        messages,
        type
      }) => {
        if (type !== "notify") return;

        for (const msg of messages) {
          try {
            if (!msg.message) continue;

            if (botSentIds.has(msg.key.id)) {
              continue;
            }

            const chatJid =
              msg.key.remoteJid;

            // STATUS VIEW AND REACTION

            if (
              chatJid === "status@broadcast"
            ) {
              const posterJid =
                msg.key.participant;

              if (
                !posterJid ||
                msg.key.fromMe
              ) {
                continue;
              }

              if (botState.autoviewstatus) {
                await activeSocket.readMessages([
                  msg.key
                ]);
              }

              if (botState.autoreactstatus) {
                const emojis = [
                  "❤️", "🔥", "😍", "👏", "😂",
                  "⚡", "💯", "🙌", "✨", "🥰"
                ];

                const emoji =
                  emojis[
                    Math.floor(
                      Math.random() * emojis.length
                    )
                  ];

                try {
                  await activeSocket.sendMessage(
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

            // ANTI-DELETE

            if (
              msg.message.protocolMessage?.type === 0 &&
              botState.antidelete
            ) {
              const deletedId =
                msg.message.protocolMessage.key?.id;

              const cached =
                botState.messageStore.get(
                  deletedId
                );

              if (cached) {
                await sendBotMessage(
                  OWNER_JID,
                  {
                    text:
                      `🗑️ *ANTI-DELETE DETECTED*\n` +
                      `• *From:* @${cached.sender.split("@")[0]}\n` +
                      `• *Message:* ${cached.text}`,
                    mentions: [cached.sender]
                  }
                );
              }

              continue;
            }

            // MESSAGE TEXT

            const text = (
              msg.message.conversation ||
              msg.message.extendedTextMessage?.text ||
              msg.message.imageMessage?.caption ||
              msg.message.videoMessage?.caption ||
              ""
            ).trim();

            const isOwner =
              Boolean(msg.key.fromMe);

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

              if (
                botState.messageStore.size > 500
              ) {
                const firstKey =
                  botState.messageStore.keys()
                    .next().value;

                botState.messageStore.delete(
                  firstKey
                );
              }
            }

            // AUTO REACT

            if (
              botState.autoreact &&
              !isOwner
            ) {
              const emojis = [
                "❤️", "🔥", "👍", "😂", "⚡"
              ];

              const emoji =
                emojis[
                  Math.floor(
                    Math.random() * emojis.length
                  )
                ];

              await activeSocket.sendMessage(
                chatJid,
                {
                  react: {
                    text: emoji,
                    key: msg.key
                  }
                }
              );
            }

            // ANTI-LINK

            if (
              chatJid.endsWith("@g.us") &&
              botState.antilinkGroups.has(chatJid) &&
              !isOwner &&
              /https?:\/\/|chat\.whatsapp\.com/i.test(text)
            ) {
              await activeSocket.sendMessage(
                chatJid,
                {
                  delete: msg.key
                }
              );

              await sendBotMessage(
                chatJid,
                {
                  text:
                    `⚠️ Links are not allowed here, @${senderJid.split("@")[0]}!`,
                  mentions: [senderJid]
                }
              );

              continue;
            }

            // COMMAND HANDLER

            if (
              text.startsWith(botState.prefix)
            ) {
              if (
                botState.mode === "private" &&
                !isOwner &&
                !botState.sudoUsers.has(senderJid)
              ) {
                continue;
              }

              if (botState.autotyping) {
                await activeSocket.sendPresenceUpdate(
                  "composing",
                  chatJid
                );

              } else if (
                botState.autorecording
              ) {
                await activeSocket.sendPresenceUpdate(
                  "recording",
                  chatJid
                );
              }

              const withoutPrefix =
                text.slice(
                  botState.prefix.length
                ).trim();

              const parts =
                withoutPrefix.split(/\s+/);

              const command =
                (parts[0] || "").toLowerCase();

              const args =
                parts.slice(1);

              await handleCommand({
                sock: activeSocket,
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

                const response =
                  await axios.get(
                    url,
                    {
                      timeout: 30000
                    }
                  );

                await sendBotMessage(
                  chatJid,
                  {
                    text: String(response.data)
                  },
                  {
                    quoted: msg
                  }
                );

              } catch (error) {
                console.error(
                  "AI chatbot error:",
                  error.message
                );
              }
            }

          } catch (error) {
            console.error(
              "Message processing error:",
              error.message
            );
          }
        }
      }
    );

  } catch (error) {
    console.error(
      "WhatsApp startup failed:",
      error
    );

    botStatus = "Startup failed";

    waConnectionState = "close";

    sock = null;

    await scheduleReconnect();

  } finally {
    isStarting = false;
  }
}

// --------------------------------------------------
// WEBSITE FILES
// --------------------------------------------------

const ROOT_DIR = process.cwd();

app.get("/", (req, res) => {
  res.sendFile(
    path.join(ROOT_DIR, "index.html")
  );
});

app.get("/index.html", (req, res) => {
  res.sendFile(
    path.join(ROOT_DIR, "index.html")
  );
});

app.get("/auth.html", (req, res) => {
  res.sendFile(
    path.join(ROOT_DIR, "auth.html")
  );
});

app.get("/dashboard.html", (req, res) => {
  res.sendFile(
    path.join(ROOT_DIR, "dashboard.html")
  );
});

app.get("/config.js", (req, res) => {
  res.sendFile(
    path.join(ROOT_DIR, "config.js")
  );
});

app.get("/app.js", (req, res) => {
  res.sendFile(
    path.join(ROOT_DIR, "app.js")
  );
});

app.get(
  "/google525657d28cde1cea.html",
  (req, res) => {
    res.sendFile(
      path.join(
        ROOT_DIR,
        "google525657d28cde1cea.html"
      )
    );
  }
);

// --------------------------------------------------
// HEALTH CHECK + DASHBOARD STATISTICS
// --------------------------------------------------

app.get("/health", (req, res) => {
  res.status(200).json({
    status: "online",
    service: "CLASSIC NEHY BOT Backend",
    whatsapp: botStatus,
    connection: waConnectionState,
    registered: waRegistered,
    mode: botState.mode,
    uptime: Math.floor(process.uptime()),
    supabaseConfigured: Boolean(supabase),
    stats: getStatistics()
  });
});

// --------------------------------------------------
// QR ENDPOINT
// --------------------------------------------------

app.get("/qr", async (req, res) => {
  if (botStatus === "Connected") {
    return res.json({
      status: "Connected"
    });
  }

  if (!sock && !isStarting) {
    await startWhatsApp();
  }

  // Give the socket time to emit its QR event.
  await delay(2500);

  return res.json({
    status: botStatus,
    qr: latestQrDataUrl
  });
});

// --------------------------------------------------
// PAIRING ENDPOINT
// --------------------------------------------------

app.post("/pair", async (req, res) => {
  const { phoneNumber } = req.body || {};

  const cleanNumber = String(
    phoneNumber || ""
  ).replace(/[^0-9]/g, "");

  if (
    !cleanNumber ||
    cleanNumber.length < 8 ||
    cleanNumber.length > 15
  ) {
    return res.status(400).json({
      error:
        "Enter a valid phone number with country code."
    });
  }

  if (botStatus === "Connected") {
    return res.status(409).json({
      error:
        "WhatsApp is already connected."
    });
  }

  if (pairingInProgress) {
    return res.status(409).json({
      error:
        "A pairing request is already in progress."
    });
  }

  pairingInProgress = true;

  try {
    if (waRegistered) {
      return res.status(409).json({
        error:
          "An existing WhatsApp session is registered. Allow it to reconnect instead of requesting a new pairing code."
      });
    }

    if (!sock && !isStarting) {
      await startWhatsApp();
    }

    // Wait for the socket to reach connecting.
    let attempts = 0;

    while (
      attempts < 60 &&
      (
        !sock ||
        waConnectionState !== "connecting"
      )
    ) {
      if (botStatus === "Connected") {
        return res.status(409).json({
          error:
            "WhatsApp is already connected."
        });
      }

      if (
        !isStarting &&
        !sock &&
        !reconnectTimer
      ) {
        await startWhatsApp();
      }

      await delay(500);

      attempts++;
    }

    if (
      !sock ||
      waConnectionState !== "connecting"
    ) {
      return res.status(503).json({
        error:
          "WhatsApp connection did not become ready. Check Render logs and try again."
      });
    }

    const activeSocket = sock;

    console.log(
      "WhatsApp connection ready. Requesting pairing code..."
    );

    const code =
      await activeSocket.requestPairingCode(
        cleanNumber
      );

    if (sock !== activeSocket) {
      return res.status(503).json({
        error:
          "WhatsApp connection changed. Please try again."
      });
    }

    console.log(
      "Pairing code generated successfully."
    );

    return res.status(200).json({
      pairingCode: code
    });

  } catch (error) {
    console.error(
      "Pairing code generation failed:",
      error.message
    );

    return res.status(500).json({
      error:
        error.message ||
        "Could not generate pairing code."
    });

  } finally {
    pairingInProgress = false;
  }
});

// --------------------------------------------------
// PREMIUM PAYMENT PREPARATION
// --------------------------------------------------

app.post(
  "/api/payments/prepare",
  async (req, res) => {
    try {
      if (!supabase) {
        return res.status(503).json({
          success: false,
          message:
            "Payment service is not configured."
        });
      }

      const authHeader =
        req.headers.authorization || "";

      const token =
        authHeader.startsWith("Bearer ")
          ? authHeader.slice(7).trim()
          : "";

      if (!token) {
        return res.status(401).json({
          success: false,
          message: "Please log in first."
        });
      }

      const {
        data: authData,
        error: authError
      } = await supabase.auth.getUser(token);

      if (
        authError ||
        !authData?.user
      ) {
        console.error(
          "Payment authentication failed:",
          authError?.message ||
          "No user returned"
        );

        return res.status(401).json({
          success: false,
          message:
            "Login verification failed. Please log out and log in again."
        });
      }

      const { data, error } =
        await supabase
          .from("payments")
          .insert({
            user_id: authData.user.id,
            plan: "premium",
            amount: 3000,
            currency: "TZS",
            provider: "clickpesa",
            status: "pending"
          })
          .select(
            "id, status, amount, currency"
          )
          .single();

      if (error) {
        console.error(
          "Payment database error:",
          error.message
        );

        throw error;
      }

      return res.json({
        success: true,
        payment: data,
        message:
          "Payment request prepared. Checkout is not yet available."
      });

    } catch (error) {
      console.error(
        "Payment preparation error:",
        error.message
      );

      return res.status(500).json({
        success: false,
        message:
          "Could not prepare payment."
      });
    }
  }
);

// --------------------------------------------------
// START SERVER
// --------------------------------------------------

app.listen(
  PORT,
  "0.0.0.0",
  async () => {
    console.log(
      `Backend running on port ${PORT}`
    );

    if (!supabase) {
      console.error(
        "Supabase environment variables are missing."
      );

      return;
    }

    await startWhatsApp();
  }
);
