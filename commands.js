
import axios from "axios";
import QRCode from "qrcode";
import * as baileys from "@whiskeysockets/baileys";
import { Sticker, StickerTypes } from "wa-sticker-formatter";

const { downloadMediaMessage } = baileys;

export const OWNER_NUMBER = "255762559055";
export const OWNER_JID = `${OWNER_NUMBER}@s.whatsapp.net`;

// Each customer gets a completely separate state.
export function createBotState() {
  return {
    prefix: ".",
    mode: "private",
    autoviewstatus: true,
    autoreactstatus: true,
    autotyping: false,
    autorecording: false,
    autoreact: false,
    anticall: false,
    antidelete: true,
    chatbot: false,
    antilinkGroups: new Set(),
    welcomeGroups: new Set(),
    goodbyeGroups: new Set(),
    sudoUsers: new Set(),
    riddles: new Map(),
    messageStore: new Map()
  };
}

// Backwards compatibility for older imports.
export const botState = createBotState();

function formatUptime(seconds) {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  return `${h}h ${m}m ${s}s`;
}

export function buildFullMenu(
  pushName,
  pingMs,
  prefix,
  state = botState
) {
  const now = new Date().toLocaleString("en-US", {
    timeZone: "Africa/Dar_es_Salaam"
  });

  const uptime = formatUptime(process.uptime());

  return `*Hey @${pushName || "User"}*
╔════════◇◆◇═══════╗
├ *❄️🌹𝐂𝐋𝐀𝐒𝐒𝐈𝐂-𝐍𝐄𝐇𝐘-𝐁𝐎𝐓🌹❄️*
├▢👑 Creator: *Dkt.Classic Nehy*
├▢🕐 *${now}*
├▢⏱️ Uptime: *${uptime}*
├▢📶 Ping: *${pingMs}ms*
├▢🔖 Version: *v1.2.0*
├▢📚 Commands: *68*
├▢🔑 Prefix: *[ ${prefix} ]*
├▢🔒 Mode: *${state.mode.toUpperCase()}*
╚════════◇◆◇═══════╝

╔═══════════════╗
  👑 *OWNER*
╠───────────────╣
║ ➣ *${prefix}mode*
║ ➣ *${prefix}settings*
║ ➣ *${prefix}setprefix*
║ ➣ *${prefix}delprefix*
║ ➣ *${prefix}autoviewstatus*
║ ➣ *${prefix}autoreactstatus*
║ ➣ *${prefix}poststatus*
║ ➣ *${prefix}save*
║ ➣ *${prefix}autotyping*
║ ➣ *${prefix}autorecording*
║ ➣ *${prefix}autoreact*
║ ➣ *${prefix}anticall*
║ ➣ *${prefix}antidelete*
║ ➣ *${prefix}chatbot*
║ ➣ *${prefix}vv*
║ ➣ *${prefix}addsudo*
║ ➣ *${prefix}delsudo*
║ ➣ *${prefix}sudolist*
║ ➣ *${prefix}block*
║ ➣ *${prefix}unblock*
║ ➣ *${prefix}join*
║ ➣ *${prefix}leavegc*
║ ➣ *${prefix}setbotbio*
╚═══════════════╝

╔═══════════════╗
  💻 *BOT*
╠───────────────╣
║ ➣ *${prefix}menu*
║ ➣ *${prefix}owner*
║ ➣ *${prefix}ping*
║ ➣ *${prefix}alive*
║ ➣ *${prefix}runtime*
╚═══════════════╝

╔═══════════════╗
  👥 *GROUP*
╠───────────────╣
║ ➣ *${prefix}add*
║ ➣ *${prefix}kick*
║ ➣ *${prefix}promote*
║ ➣ *${prefix}demote*
║ ➣ *${prefix}mute*
║ ➣ *${prefix}unmute*
║ ➣ *${prefix}antilink*
║ ➣ *${prefix}welcome*
║ ➣ *${prefix}goodbye*
║ ➣ *${prefix}poll*
║ ➣ *${prefix}grouplink*
║ ➣ *${prefix}revoke*
║ ➣ *${prefix}tagall*
║ ➣ *${prefix}hidetag*
║ ➣ *${prefix}groupinfo*
║ ➣ *${prefix}jid*
║ ➣ *${prefix}delete*
╚═══════════════╝

╔═══════════════╗
  🤖 *AI & TOOLS*
╠───────────────╣
║ ➣ *${prefix}ai*
║ ➣ *${prefix}gpt*
║ ➣ *${prefix}translate*
║ ➣ *${prefix}weather*
║ ➣ *${prefix}calc*
║ ➣ *${prefix}qr*
║ ➣ *${prefix}shorturl*
║ ➣ *${prefix}wiki*
║ ➣ *${prefix}base64*
║ ➣ *${prefix}reverse*
╚═══════════════╝

╔═══════════════╗
  🎨 *CONVERTER*
╠───────────────╣
║ ➣ *${prefix}sticker*
║ ➣ *${prefix}s*
║ ➣ *${prefix}toimg*
╚═══════════════╝

╔══════════════════╗
  🎮 *GAMES & FUN*
╠──────────────────╣
║ ➣ *${prefix}riddle*
║ ➣ *${prefix}answer*
║ ➣ *${prefix}8ball*
║ ➣ *${prefix}dice*
║ ➣ *${prefix}coin*
║ ➣ *${prefix}rps*
║ ➣ *${prefix}truth*
║ ➣ *${prefix}dare*
║ ➣ *${prefix}joke*
║ ➣ *${prefix}fact*
║ ➣ *${prefix}quote*
║ ➣ *${prefix}roast*
║ ➣ *${prefix}ship*
║ ➣ *${prefix}simp*
║ ➣ *${prefix}animepic*
║ ➣ *${prefix}waifu*
╚══════════════════╝

╔══════════════════╗
        *ABOUT US*
╠──────────────────╣
 *CLASSIC NEHY BOT ❤️‍🔥*
 Creator: *Dkt.Classic Nehy*
 Contact: *+255762559055*
 Thanks For Using Our Bot🙏
╚══════════════════╝`;
}

// Safe arithmetic parser. Does not execute JavaScript.
function calculate(expression) {
  const tokens = expression.match(
    /(?:\d+(?:\.\d*)?|\.\d+)|[()+\-*/%]/g
  );

  if (!tokens || tokens.join("") !== expression.replace(/\s+/g, "")) {
    throw new Error("Invalid expression");
  }

  let position = 0;

  function factor() {
    const token = tokens[position++];

    if (token === "+") return factor();
    if (token === "-") return -factor();

    if (token === "(") {
      const value = addSub();
      if (tokens[position++] !== ")") {
        throw new Error("Missing closing bracket");
      }
      return value;
    }

    const number = Number(token);
    if (!Number.isFinite(number)) {
      throw new Error("Invalid number");
    }

    return number;
  }

  function multiplyDivide() {
    let value = factor();

    while (
      ["*", "/", "%"].includes(tokens[position])
    ) {
      const operator = tokens[position++];
      const right = factor();

      if (
        (operator === "/" || operator === "%") &&
        right === 0
      ) {
        throw new Error("Division by zero");
      }

      if (operator === "*") value *= right;
      if (operator === "/") value /= right;
      if (operator === "%") value %= right;
    }

    return value;
  }

  function addSub() {
    let value = multiplyDivide();

    while (
      tokens[position] === "+" ||
      tokens[position] === "-"
    ) {
      const operator = tokens[position++];
      const right = multiplyDivide();

      value = operator === "+"
        ? value + right
        : value - right;
    }

    return value;
  }

  const result = addSub();

  if (
    position !== tokens.length ||
    !Number.isFinite(result)
  ) {
    throw new Error("Invalid calculation");
  }

  return result;
}

export async function handleCommand({
  sock,
  msg,
  command,
  args,
  isOwner,
  botState: suppliedState,
  ownerJid,
  sendBotMessage,
  setBotModeInDb,
  logger
}) {
  // All commands use this customer's state.
  const state = suppliedState || botState;
  const customerOwnerJid =
    ownerJid || sock.user?.id?.split(":")[0] + "@s.whatsapp.net";

  const chatJid = msg.key.remoteJid;
  const isGroup = chatJid.endsWith("@g.us");
  const senderJid = msg.key.participant || chatJid;
  const pushName = msg.pushName || "User";
  const p = state.prefix;

  const reply = text =>
    sendBotMessage(
      chatJid,
      { text },
      { quoted: msg }
    );

  // ==================== BOT & MENU ====================

  if (command === "menu" || command === "help") {
    const start = Date.now();
    const pingMs = Math.max(1, Date.now() - start);

    return sendBotMessage(chatJid, {
      text: buildFullMenu(pushName, pingMs, p, state),
      mentions: [senderJid]
    });
  }

  if (command === "ping") {
    const start = Date.now();
    const sent = await reply("🏓 Pinging...");
    const latency = Date.now() - start;

    return sock.sendMessage(chatJid, {
      text:
        `🏓 *Pong!*\n` +
        `⚡ Speed: *${latency}ms*\n` +
        `🔒 Mode: *${state.mode.toUpperCase()}*`,
      edit: sent.key
    });
  }

  if (command === "alive" || command === "runtime") {
    return reply(
      `❄️ *CLASSIC NEHY BOT IS ALIVE!*\n\n` +
      `👑 *Owner:* WhatsApp account connected\n` +
      `⏱️ *Uptime:* ${formatUptime(process.uptime())}\n` +
      `🔒 *Mode:* ${state.mode.toUpperCase()}\n` +
      `🔑 *Prefix:* ${p}`
    );
  }

  if (command === "owner") {
    const vcard =
      "BEGIN:VCARD\n" +
      "VERSION:3.0\n" +
      "FN:Dkt.Classic Nehy\n" +
      "ORG:CLASSIC NEHY BOT;\n" +
      `TEL;type=CELL;type=VOICE;waid=${OWNER_NUMBER}:+${OWNER_NUMBER}\n` +
      "END:VCARD";

    await sock.sendMessage(
      chatJid,
      {
        contacts: {
          displayName: "Dkt.Classic Nehy",
          contacts: [{ vcard }]
        }
      },
      { quoted: msg }
    );

    return reply(
      `👑 *PLATFORM CREATOR CONTACT*\n\n` +
      `• *Name:* Dkt.Classic Nehy\n` +
      `• *WhatsApp:* +${OWNER_NUMBER}\n` +
      `• *Direct Chat:* https://wa.me/${OWNER_NUMBER}`
    );
  }

  // ==================== OWNER CONTROLS ====================

  if (command === "mode") {
    if (!isOwner) return reply("❌ Owner only command.");

    const choice = (args[0] || "").toLowerCase();

    if (!["public", "private"].includes(choice)) {
      return reply(
        `Usage: *${p}mode public* or *${p}mode private*\n` +
        `Current mode: *${state.mode.toUpperCase()}*`
      );
    }

    state.mode = choice;

    if (setBotModeInDb) {
      await setBotModeInDb(choice);
    }

    return reply(`✅ Bot mode set to *${choice.toUpperCase()}*.`);
  }

  if (command === "setprefix") {
    if (!isOwner) return reply("❌ Owner only command.");

    if (!args[0] || args[0].length > 3) {
      return reply(`Usage: *${p}setprefix !*`);
    }

    state.prefix = args[0];
    return reply(`✅ Prefix changed to *${state.prefix}*`);
  }

  if (command === "delprefix") {
    if (!isOwner) return reply("❌ Owner only command.");

    state.prefix = ".";
    return reply("✅ Prefix reset to default ( *.* )");
  }

  if (command === "settings") {
    if (!isOwner) return reply("❌ Owner only command.");

    return reply(
      `⚙️ *CLASSIC NEHY BOT SETTINGS*\n\n` +
      `• *Mode:* ${state.mode.toUpperCase()}\n` +
      `• *Prefix:* ${state.prefix}\n` +
      `• *AutoViewStatus:* ${state.autoviewstatus ? "ON ✅" : "OFF ❌"}\n` +
      `• *AutoReactStatus:* ${state.autoreactstatus ? "ON ✅" : "OFF ❌"}\n` +
      `• *AutoTyping:* ${state.autotyping ? "ON ✅" : "OFF ❌"}\n` +
      `• *AutoRecording:* ${state.autorecording ? "ON ✅" : "OFF ❌"}\n` +
      `• *AutoReact:* ${state.autoreact ? "ON ✅" : "OFF ❌"}\n` +
      `• *AntiCall:* ${state.anticall ? "ON ✅" : "OFF ❌"}\n` +
      `• *AntiDelete:* ${state.antidelete ? "ON ✅" : "OFF ❌"}\n` +
      `• *Chatbot:* ${state.chatbot ? "ON ✅" : "OFF ❌"}`
    );
  }

  const toggles = [
    "autoviewstatus",
    "autoreactstatus",
    "autotyping",
    "autorecording",
    "autoreact",
    "anticall",
    "antidelete",
    "chatbot"
  ];

  if (toggles.includes(command)) {
    if (!isOwner) return reply("❌ Owner only command.");

    const val = (args[0] || "").toLowerCase();

    if (!["on", "off"].includes(val)) {
      return reply(`Usage: *${p}${command} on* or *${p}${command} off*`);
    }

    state[command] = val === "on";

    return reply(
      `✅ *${command.toUpperCase()}* is now *${val.toUpperCase()}*.`
    );
  }

  if (command === "poststatus") {
    if (!isOwner) return reply("❌ Owner only command.");

    const statusText = args.join(" ");

    if (!statusText) {
      return reply(`Usage: *${p}poststatus Hello from CLASSIC NEHY BOT!*`);
    }

    await sock.sendMessage(
      "status@broadcast",
      { text: statusText },
      { backgroundColor: "#0b1020", font: 1 }
    );

    return reply("✅ Posted text status to your WhatsApp Status!");
  }

  if (command === "save") {
    if (!isOwner) return reply("❌ Owner only command.");

    const quoted =
      msg.message?.extendedTextMessage?.contextInfo?.quotedMessage;

    if (!quoted) {
      return reply(`Reply to a status image or video with *${p}save*`);
    }

    try {
      const buffer = await downloadMediaMessage(
        { message: quoted },
        "buffer",
        {},
        { logger }
      );

      if (quoted.imageMessage) {
        return sock.sendMessage(
          customerOwnerJid,
          { image: buffer, caption: "📥 Saved Status" }
        );
      }

      if (quoted.videoMessage) {
        return sock.sendMessage(
          customerOwnerJid,
          { video: buffer, caption: "📥 Saved Status" }
        );
      }

      return reply("❌ Only image or video statuses can be saved.");
    } catch (error) {
      return reply("❌ Failed to save status: " + error.message);
    }
  }

  if (command === "addsudo" || command === "delsudo") {
    if (!isOwner) return reply("❌ Owner only command.");

    const target =
      msg.message?.extendedTextMessage?.contextInfo?.mentionedJid?.[0] ||
      msg.message?.extendedTextMessage?.contextInfo?.participant ||
      (
        args[0]
          ? args[0].replace(/[^0-9]/g, "") + "@s.whatsapp.net"
          : null
      );

    if (!target) {
      return reply(`Tag, reply to, or enter a number: *${p}${command} 2557...*`);
    }

    if (command === "addsudo") {
      state.sudoUsers.add(target);
      return reply(`✅ Added @${target.split("@")[0]} to Sudo users.`);
    }

    state.sudoUsers.delete(target);
    return reply(`✅ Removed @${target.split("@")[0]} from Sudo users.`);
  }

  if (command === "sudolist") {
    if (!isOwner) return reply("❌ Owner only command.");

    const list = Array.from(state.sudoUsers);

    if (!list.length) {
      return reply("📋 Sudo list is currently empty.");
    }

    return reply(
      "👑 *SUDO USERS:*\n" +
      list.map(user => `• @${user.split("@")[0]}`).join("\n")
    );
  }

  if (command === "setbotbio") {
    if (!isOwner) return reply("❌ Owner only command.");

    const bio = args.join(" ");

    if (!bio) {
      return reply(`Usage: *${p}setbotbio Powered by CLASSIC NEHY BOT*`);
    }

    await sock.updateProfileStatus(bio);
    return reply("✅ WhatsApp bio updated!");
  }

  if (command === "join") {
    if (!isOwner) return reply("❌ Owner only command.");

    const link = args[0] || "";
    const match = link.match(
      /chat\.whatsapp\.com\/([0-9A-Za-z]{20,24})/
    );

    if (!match) {
      return reply(`Usage: *${p}join https://chat.whatsapp.com/...*`);
    }

    await sock.groupAcceptInvite(match[1]);
    return reply("✅ Joined the group!");
  }

  if (command === "leavegc") {
    if (!isOwner || !isGroup) {
      return reply("❌ Owner only in groups.");
    }

    await reply("👋 Goodbye! Leaving group...");
    return sock.groupLeave(chatJid);
  }

  if (command === "block" || command === "unblock") {
    if (!isOwner) return reply("❌ Owner only command.");

    const target =
      msg.message?.extendedTextMessage?.contextInfo?.mentionedJid?.[0] ||
      msg.message?.extendedTextMessage?.contextInfo?.participant ||
      (
        args[0]
          ? args[0].replace(/[^0-9]/g, "") + "@s.whatsapp.net"
          : null
      );

    if (!target) {
      return reply(`Tag, reply to, or enter a number: *${p}${command} 2557...*`);
    }

    await sock.updateBlockStatus(target, command);

    return reply(
      `✅ Successfully ${command}ed @${target.split("@")[0]}`
    );
  }

  if (command === "vv") {
    if (!isOwner) return reply("❌ Owner only command.");

    const quoted =
      msg.message?.extendedTextMessage?.contextInfo?.quotedMessage;

    const viewOnce =
      quoted?.viewOnceMessageV2?.message ||
      quoted?.viewOnceMessage?.message ||
      quoted;

    if (!viewOnce?.imageMessage && !viewOnce?.videoMessage) {
      return reply(`Reply to a View-Once photo or video with *${p}vv*`);
    }

    const buffer = await downloadMediaMessage(
      { message: viewOnce },
      "buffer",
      {},
      { logger }
    );

    if (viewOnce.imageMessage) {
      return sock.sendMessage(chatJid, {
        image: buffer,
        caption: "🔓 View-Once Recovered"
      });
    }

    if (viewOnce.videoMessage) {
      return sock.sendMessage(chatJid, {
        video: buffer,
        caption: "🔓 View-Once Recovered"
      });
    }
  }

  // ==================== GROUP COMMANDS ====================

  const groupCommands = [
    "kick", "add", "promote", "demote",
    "mute", "unmute", "antilink", "welcome",
    "goodbye", "poll", "grouplink", "revoke",
    "tagall", "hidetag", "groupinfo", "delete"
  ];

  if (groupCommands.includes(command)) {
    if (!isGroup) {
      return reply("❌ This command only works in groups.");
    }

    const meta = await sock.groupMetadata(chatJid);

    const admins = meta.participants
      .filter(user => user.admin)
      .map(user => user.id);

    const isSenderAdmin =
      admins.includes(senderJid) || isOwner;

    if (!isSenderAdmin) {
      return reply("❌ Group Admins only.");
    }

    if (command === "mute") {
      await sock.groupSettingUpdate(chatJid, "announcement");
      return reply("🔒 Group muted. Only admins can send messages.");
    }

    if (command === "unmute") {
      await sock.groupSettingUpdate(chatJid, "not_announcement");
      return reply("🔓 Group unmuted. Everyone can send messages.");
    }

    if (command === "antilink") {
      const opt = (args[0] || "").toLowerCase();

      if (opt === "on") {
        state.antilinkGroups.add(chatJid);
        return reply("🛡️ *Anti-Link* enabled for this group.");
      }

      if (opt === "off") {
        state.antilinkGroups.delete(chatJid);
        return reply("🛡️ *Anti-Link* disabled for this group.");
      }

      return reply(`Usage: *${p}antilink on* or *${p}antilink off*`);
    }

    if (command === "welcome") {
      const opt = (args[0] || "").toLowerCase();

      if (opt === "on") {
        state.welcomeGroups.add(chatJid);
        return reply("👋 *Welcome messages* enabled for this group.");
      }

      if (opt === "off") {
        state.welcomeGroups.delete(chatJid);
        return reply("👋 *Welcome messages* disabled for this group.");
      }

      return reply(`Usage: *${p}welcome on* or *${p}welcome off*`);
    }

    if (command === "goodbye") {
      const opt = (args[0] || "").toLowerCase();

      if (opt === "on") {
        state.goodbyeGroups.add(chatJid);
        return reply("🚪 *Goodbye messages* enabled for this group.");
      }

      if (opt === "off") {
        state.goodbyeGroups.delete(chatJid);
        return reply("🚪 *Goodbye messages* disabled for this group.");
      }

      return reply(`Usage: *${p}goodbye on* or *${p}goodbye off*`);
    }

    if (command === "poll") {
      const parts = args.join(" ")
        .split("|")
        .map(value => value.trim())
        .filter(Boolean);

      if (parts.length < 3) {
        return reply(`Usage: *${p}poll Question? | Option 1 | Option 2*`);
      }

      return sock.sendMessage(chatJid, {
        poll: {
          name: parts[0],
          values: parts.slice(1),
          selectableCount: 1
        }
      });
    }

    if (command === "delete") {
      const ctx =
        msg.message?.extendedTextMessage?.contextInfo;

      if (!ctx?.stanzaId) {
        return reply(`Reply to a message with *${p}delete*`);
      }

      return sock.sendMessage(chatJid, {
        delete: {
          remoteJid: chatJid,
          fromMe:
            ctx.participant ===
            sock.user?.id?.split(":")[0] + "@s.whatsapp.net",
          id: ctx.stanzaId,
          participant: ctx.participant
        }
      });
    }

    if (command === "grouplink") {
      const code = await sock.groupInviteCode(chatJid);
      return reply(`🔗 *Group Link:*\nhttps://chat.whatsapp.com/${code}`);
    }

    if (command === "revoke") {
      await sock.groupRevokeInvite(chatJid);
      return reply("✅ Group invite link reset!");
    }

    if (command === "groupinfo") {
      return reply(
        `👥 *GROUP INFO*\n` +
        `• *Name:* ${meta.subject}\n` +
        `• *Members:* ${meta.participants.length}\n` +
        `• *Admins:* ${admins.length}\n` +
        `• *Description:* ${meta.desc || "None"}`
      );
    }

    if (command === "hidetag") {
      const text = args.join(" ") || "📢 Attention everyone!";
      const mentions = meta.participants.map(user => user.id);

      return sock.sendMessage(chatJid, {
        text,
        mentions
      });
    }

    if (command === "tagall") {
      const msgText = args.join(" ") || "📢 Group Tag";
      const mentions = meta.participants.map(user => user.id);

      const list = mentions
        .map(user => `• @${user.split("@")[0]}`)
        .join("\n");

      return sock.sendMessage(chatJid, {
        text: `*${msgText}*\n\n${list}`,
        mentions
      });
    }

    const target =
      msg.message?.extendedTextMessage?.contextInfo?.mentionedJid?.[0] ||
      msg.message?.extendedTextMessage?.contextInfo?.participant ||
      (
        args[0]
          ? args[0].replace(/[^0-9]/g, "") + "@s.whatsapp.net"
          : null
      );

    if (!target) {
      return reply("Tag or reply to a member first.");
    }

    if (command === "kick") {
      await sock.groupParticipantsUpdate(chatJid, [target], "remove");
      return reply(`👢 Removed @${target.split("@")[0]}`);
    }

    if (command === "add") {
      await sock.groupParticipantsUpdate(chatJid, [target], "add");
      return reply(`➕ Added @${target.split("@")[0]}`);
    }

    if (command === "promote") {
      await sock.groupParticipantsUpdate(chatJid, [target], "promote");
      return reply(`⬆️ Promoted @${target.split("@")[0]} to Admin`);
    }

    if (command === "demote") {
      await sock.groupParticipantsUpdate(chatJid, [target], "demote");
      return reply(`⬇️ Demoted @${target.split("@")[0]}`);
    }
  }

  if (command === "jid") {
    return reply(`🆔 *Chat JID:* ${chatJid}`);
  }

  // ==================== AI & TOOLS ====================

  if (command === "ai" || command === "gpt") {
    const prompt = args.join(" ");

    if (!prompt) {
      return reply(`Ask something: *${p}ai Explain computing*`);
    }

    try {
      if (process.env.GEMINI_API_KEY) {
        const response = await axios.post(
          "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent",
          {
            contents: [{
              parts: [{ text: prompt }]
            }]
          },
          {
            params: {
              key: process.env.GEMINI_API_KEY
            },
            timeout: 30000
          }
        );

        const answer =
          response.data?.candidates?.[0]?.content?.parts?.[0]?.text ||
          "No response.";

        return reply(`🤖 *AI:*\n\n${answer}`);
      }

      const response = await axios.get(
        `https://text.pollinations.ai/${encodeURIComponent(prompt)}`,
        { timeout: 30000 }
      );

      return reply(`🤖 *AI:*\n\n${response.data}`);
    } catch (error) {
      return reply("❌ AI error: " + error.message);
    }
  }

  if (command === "weather") {
    const city = args.join(" ") || "Dar es Salaam";

    try {
      const response = await axios.get(
        `https://wttr.in/${encodeURIComponent(city)}?format=3`,
        { timeout: 15000 }
      );

      return reply(`🌦️ *Weather:* ${response.data}`);
    } catch {
      return reply("❌ Could not fetch weather for that location.");
    }
  }

  if (command === "calc") {
    const expression = args.join(" ");

    if (!expression) {
      return reply(`Usage: *${p}calc 25 * 4 + 10*`);
    }

    try {
      const result = calculate(expression);

      return reply(
        `🧮 *Result:* ${expression} = *${result}*`
      );
    } catch {
      return reply("❌ Invalid math expression.");
    }
  }

  if (command === "qr") {
    const data = args.join(" ");

    if (!data) {
      return reply(`Usage: *${p}qr https://google.com*`);
    }

    const buffer = await QRCode.toBuffer(data);

    return sock.sendMessage(chatJid, {
      image: buffer,
      caption: `📱 QR Code for: ${data}`
    });
  }

  if (command === "shorturl") {
    const url = args[0];

    if (!url) {
      return reply(`Usage: *${p}shorturl https://example.com*`);
    }

    try {
      const response = await axios.get(
        "https://tinyurl.com/api-create.php",
        {
          params: { url },
          timeout: 15000
        }
      );

      return reply(`🔗 *Short URL:* ${response.data}`);
    } catch {
      return reply("❌ Failed to shorten URL.");
    }
  }

  if (command === "wiki") {
    const query = args.join(" ");

    if (!query) {
      return reply(`Usage: *${p}wiki Tanzania*`);
    }

    try {
      const response = await axios.get(
        `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(query)}`,
        { timeout: 15000 }
      );

      return reply(
        `📚 *${response.data.title}*\n\n` +
        `${response.data.extract || "No summary available."}`
      );
    } catch {
      return reply("❌ No Wikipedia article found.");
    }
  }

  if (command === "translate" || command === "tr") {
    const lang = args[0];
    const text = args.slice(1).join(" ");

    if (!lang || !text) {
      return reply(`Usage: *${p}translate sw Hello how are you*`);
    }

    try {
      const response = await axios.get(
        "https://api.mymemory.translated.net/get",
        {
          params: {
            q: text,
            langpair: `en|${lang}`
          },
          timeout: 15000
        }
      );

      return reply(
        `🌐 *Translation (${lang}):*\n` +
        `${response.data.responseData.translatedText}`
      );
    } catch {
      return reply("❌ Translation failed.");
    }
  }

  if (command === "base64") {
    const text = args.join(" ");

    if (!text) return reply(`Usage: *${p}base64 Hello*`);

    return reply(
      `🔐 *Base64:* ${Buffer.from(text).toString("base64")}`
    );
  }

  if (command === "reverse") {
    const text = args.join(" ");

    if (!text) return reply(`Usage: *${p}reverse Hello*`);

    return reply(`🔄 *Reversed:* ${text.split("").reverse().join("")}`);
  }

  // ==================== CONVERTER ====================

  if (command === "sticker" || command === "s") {
    const quoted =
      msg.message?.extendedTextMessage?.contextInfo?.quotedMessage;

    const targetMsg =
      quoted?.imageMessage || quoted?.videoMessage
        ? { message: quoted }
        : msg;

    const hasMedia =
      targetMsg.message?.imageMessage ||
      targetMsg.message?.videoMessage;

    if (!hasMedia) {
      return reply(`Send or reply to an image/short video with *${p}sticker*`);
    }

    try {
      const buffer = await downloadMediaMessage(
        targetMsg,
        "buffer",
        {},
        { logger }
      );

      const sticker = new Sticker(buffer, {
        pack: "CLASSIC NEHY BOT",
        author: "Dkt.Classic Nehy",
        type: StickerTypes.FULL,
        quality: 70
      });

      const stickerBuf = await sticker.toBuffer();

      return sock.sendMessage(chatJid, {
        sticker: stickerBuf
      });
    } catch (error) {
      return reply("❌ Sticker creation failed: " + error.message);
    }
  }

  if (command === "toimg") {
    const quoted =
      msg.message?.extendedTextMessage?.contextInfo?.quotedMessage;

    if (!quoted?.stickerMessage) {
      return reply(`Reply to a non-animated sticker with *${p}toimg*`);
    }

    try {
      const buffer = await downloadMediaMessage(
        { message: quoted },
        "buffer",
        {},
        { logger }
      );

      return sock.sendMessage(chatJid, {
        image: buffer,
        caption: "🖼️ Converted by CLASSIC NEHY BOT"
      });
    } catch (error) {
      return reply("❌ Failed to convert sticker: " + error.message);
    }
  }

  // ==================== GAMES & FUN ====================

  if (command === "8ball") {
    if (!args.length) {
      return reply(`Ask a yes/no question: *${p}8ball Will I pass?*`);
    }

    const answers = [
      "Yes, definitely! ✅",
      "Without a doubt. 🌟",
      "Ask again later. ⏳",
      "Better not tell you now. 🤫",
      "My sources say no. ❌",
      "Outlook not so good. 😬",
      "Signs point to yes! 🎯"
    ];

    return reply(
      `🎱 *Magic 8-Ball:* ${answers[Math.floor(Math.random() * answers.length)]}`
    );
  }

  if (command === "dice") {
    return reply(
      `🎲 You rolled a *${Math.floor(Math.random() * 6) + 1}*!`
    );
  }

  if (command === "coin") {
    return reply(
      `🪙 Coin landed on *${Math.random() < 0.5 ? "HEADS" : "TAILS"}*!`
    );
  }

  if (command === "rps") {
    const user = (args[0] || "").toLowerCase();
    const choices = ["rock", "paper", "scissors"];

    if (!choices.includes(user)) {
      return reply(`Usage: *${p}rps rock*, *paper*, or *scissors*`);
    }

    const bot = choices[Math.floor(Math.random() * 3)];

    let outcome = "It's a tie! 🤝";

    if (
      (user === "rock" && bot === "scissors") ||
      (user === "paper" && bot === "rock") ||
      (user === "scissors" && bot === "paper")
    ) {
      outcome = "You win! 🎉";
    } else if (user !== bot) {
      outcome = "I win! 😎";
    }

    return reply(
      `You chose *${user}*\nI chose *${bot}*\n\n*${outcome}*`
    );
  }

  if (command === "truth") {
    const truths = [
      "What is the biggest lie you have ever told?",
      "Who is your secret crush right now?",
      "What is the most embarrassing thing in your search history?",
      "Have you ever ghosted someone and regretted it?"
    ];

    return reply(
      `🤫 *TRUTH:* ${truths[Math.floor(Math.random() * truths.length)]}`
    );
  }

  if (command === "dare") {
    const dares = [
      "Send a voice note singing your favorite song!",
      "Change your WhatsApp bio to 'I love CLASSIC NEHY BOT' for 1 hour.",
      "Text a friend a kind message.",
      "Share a favourite photo with a friend."
    ];

    return reply(
      `🔥 *DARE:* ${dares[Math.floor(Math.random() * dares.length)]}`
    );
  }

  if (command === "riddle") {
    const riddles = [
      { q: "What has keys, but no locks; space, but no room?", a: "keyboard" },
      { q: "What gets wetter the more it dries?", a: "towel" },
      { q: "What has hands, but cannot clap?", a: "clock" },
      { q: "What has a head and a tail but no body?", a: "coin" }
    ];

    const pick = riddles[Math.floor(Math.random() * riddles.length)];

    state.riddles.set(chatJid, pick.a);

    return reply(
      `🧩 *RIDDLE:*\n${pick.q}\n\nReply with *${p}answer <your guess>*`
    );
  }

  if (command === "answer") {
    const correct = state.riddles.get(chatJid);

    if (!correct) {
      return reply(`No active riddle! Start one with *${p}riddle*`);
    }

    const guess = args.join(" ").toLowerCase();

    if (guess.includes(correct)) {
      state.riddles.delete(chatJid);
      return reply(`🎉 *Correct!* The answer was *${correct}*!`);
    }

    return reply("❌ Wrong guess! Try again.");
  }

  if (command === "joke") {
    try {
      const response = await axios.get(
        "https://official-joke-api.appspot.com/random_joke",
        { timeout: 15000 }
      );

      return reply(
        `😂 *${response.data.setup}*\n\n${response.data.punchline}`
      );
    } catch {
      return reply(
        "😂 Why do programmers prefer dark mode? Because light attracts bugs!"
      );
    }
  }

  if (command === "fact") {
    try {
      const response = await axios.get(
        "https://uselessfacts.jsph.pl/api/v2/facts/random",
        {
          params: { language: "en" },
          timeout: 15000
        }
      );

      return reply(`🧠 *Did You Know?*\n\n${response.data.text}`);
    } catch {
      return reply(
        "🧠 Honey never spoils—archaeologists have found ancient edible honey!"
      );
    }
  }

  if (command === "quote") {
    try {
      const response = await axios.get(
        "https://zenquotes.io/api/random",
        { timeout: 15000 }
      );

      return reply(
        `💬 *"${response.data[0].q}"*\n— *${response.data[0].a}*`
      );
    } catch {
      return reply(
        `💬 *"Code is like humor. When you have to explain it, it's bad."*`
      );
    }
  }

  if (command === "roast") {
    const roasts = [
      "I'd agree with you, but then we'd both be wrong.",
      "Your Wi-Fi has more connection than your arguments.",
      "You bring everyone so much joy… when you leave the room."
    ];

    return reply(
      `🔥 ${roasts[Math.floor(Math.random() * roasts.length)]}`
    );
  }

  if (command === "ship") {
    const percent = Math.floor(Math.random() * 101);

    return reply(
      `💘 *Compatibility Game:* *${percent}%* ` +
      `${percent > 70 ? "Great teamwork! ❤️‍🔥" : "Good friends! 💫"}`
    );
  }

  if (command === "simp") {
    return reply(
      `🥺 *Simp Meter:* *${Math.floor(Math.random() * 101)}%*`
    );
  }

  if (command === "animepic" || command === "waifu") {
    try {
      const response = await axios.get(
        "https://api.waifu.pics/sfw/waifu",
        { timeout: 15000 }
      );

      return sock.sendMessage(chatJid, {
        image: { url: response.data.url },
        caption: "🌸 *CLASSIC NEHY ANIME*"
      });
    } catch {
      return reply("❌ Could not fetch anime image right now.");
    }
  }
}
