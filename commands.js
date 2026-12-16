
import axios from "axios";
import * as baileys from "@whiskeysockets/baileys";
import { Sticker, StickerTypes } from "wa-sticker-formatter";

const { downloadMediaMessage } = baileys;

export const OWNER_NUMBER = "255762559055";
export const OWNER_JID = `${OWNER_NUMBER}@s.whatsapp.net`;

// --------------------------------------------------
// CREATE A SEPARATE STATE FOR EACH CUSTOMER
// --------------------------------------------------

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

// Backward compatibility
export const botState = createBotState();

// --------------------------------------------------
// HELPERS
// --------------------------------------------------

const sleep = ms =>
  new Promise(resolve => setTimeout(resolve, ms));

function randomItem(items) {
  return items[Math.floor(Math.random() * items.length)];
}

function safeText(value) {
  return String(value || "").trim();
}

function safeNumber(value) {
  const number = Number(value);

  if (!Number.isFinite(number)) {
    throw new Error("Invalid number.");
  }

  return number;
}

// Safe arithmetic parser. Does not use eval or Function.
function calculate(expression) {
  const input = expression.replace(/\s+/g, "");
  let position = 0;

  function parseExpression() {
    let value = parseTerm();

    while (input[position] === "+" || input[position] === "-") {
      const operator = input[position++];

      const next = parseTerm();

      value = operator === "+"
        ? value + next
        : value - next;
    }

    return value;
  }

  function parseTerm() {
    let value = parseFactor();

    while (
      input[position] === "*" ||
      input[position] === "/" ||
      input[position] === "%"
    ) {
      const operator = input[position++];
      const next = parseFactor();

      if (
        (operator === "/" || operator === "%") &&
        next === 0
      ) {
        throw new Error("Division by zero.");
      }

      if (operator === "*") value *= next;
      if (operator === "/") value /= next;
      if (operator === "%") value %= next;
    }

    return value;
  }

  function parseFactor() {
    if (input[position] === "+") {
      position++;
      return parseFactor();
    }

    if (input[position] === "-") {
      position++;
      return -parseFactor();
    }

    if (input[position] === "(") {
      position++;

      const value = parseExpression();

      if (input[position] !== ")") {
        throw new Error("Missing closing bracket.");
      }

      position++;

      return value;
    }

    const match = input.slice(position).match(
      /^(?:\d+\.?\d*|\.\d+)/
    );

    if (!match) {
      throw new Error("Invalid mathematical expression.");
    }

    position += match[0].length;

    return Number(match[0]);
  }

  if (!input || input.length > 100) {
    throw new Error("Expression is empty or too long.");
  }

  const result = parseExpression();

  if (position !== input.length || !Number.isFinite(result)) {
    throw new Error("Invalid mathematical expression.");
  }

  return result;
}

// --------------------------------------------------
// MENU
// --------------------------------------------------

export function buildFullMenu(
  pushName = "User",
  pingMs = 0,
  prefix = ".",
  state = botState
) {
  return `
╭━━〔 CLASSIC NEHY BOT 〕━━╮
┃
┃ Welcome, ${pushName}
┃
┃ Status: ONLINE
┃ Mode: ${state.mode.toUpperCase()}
┃ Prefix: ${prefix}
┃ Speed: ${pingMs}ms
┃
╰━━━━━━━━━━━━━━━━━━━━━━╯

╭━━〔 GENERAL 〕━━╮
┃ ${prefix}menu
┃ ${prefix}help
┃ ${prefix}ping
┃ ${prefix}alive
┃ ${prefix}runtime
┃ ${prefix}owner
╰━━━━━━━━━━━━━━━━━━╯

╭━━〔 SETTINGS 〕━━╮
┃ ${prefix}mode public/private
┃ ${prefix}setprefix .
┃ ${prefix}settings
┃ ${prefix}autoviewstatus
┃ ${prefix}autoreactstatus
┃ ${prefix}autotyping
┃ ${prefix}autorecording
┃ ${prefix}autoreact
┃ ${prefix}anticall
┃ ${prefix}antidelete
┃ ${prefix}chatbot
╰━━━━━━━━━━━━━━━━━━╯

╭━━〔 STATUS 〕━━╮
┃ ${prefix}poststatus
┃ ${prefix}vv
┃ ${prefix}save
╰━━━━━━━━━━━━━━━━━━╯

╭━━〔 GROUP 〕━━╮
┃ ${prefix}kick
┃ ${prefix}add
┃ ${prefix}promote
┃ ${prefix}demote
┃ ${prefix}mute
┃ ${prefix}unmute
┃ ${prefix}antilink
┃ ${prefix}welcome
┃ ${prefix}goodbye
┃ ${prefix}poll
┃ ${prefix}grouplink
┃ ${prefix}revoke
┃ ${prefix}tagall
┃ ${prefix}hidetag
┃ ${prefix}groupinfo
┃ ${prefix}leavegc
╰━━━━━━━━━━━━━━━━━━╯

╭━━〔 AI & TOOLS 〕━━╮
┃ ${prefix}ai
┃ ${prefix}gpt
┃ ${prefix}weather
┃ ${prefix}calc
┃ ${prefix}qr
┃ ${prefix}shorturl
┃ ${prefix}wiki
┃ ${prefix}translate
┃ ${prefix}base64
┃ ${prefix}reverse
╰━━━━━━━━━━━━━━━━━━╯

╭━━〔 MEDIA 〕━━╮
┃ ${prefix}sticker
┃ ${prefix}s
┃ ${prefix}toimg
╰━━━━━━━━━━━━━━━━━━╯

╭━━〔 FUN & GAMES 〕━━╮
┃ ${prefix}8ball
┃ ${prefix}dice
┃ ${prefix}coin
┃ ${prefix}rps
┃ ${prefix}truth
┃ ${prefix}dare
┃ ${prefix}riddle
┃ ${prefix}answer
┃ ${prefix}joke
┃ ${prefix}fact
┃ ${prefix}quote
┃ ${prefix}roast
┃ ${prefix}ship
┃ ${prefix}simp
┃ ${prefix}waifu
┃ ${prefix}animepic
╰━━━━━━━━━━━━━━━━━━╯

╭━━〔 PREMIUM 〕━━╮
┃ Premium features coming soon.
╰━━━━━━━━━━━━━━━━━━╯

Powered by CLASSIC NEHY DEV
`;
}

// --------------------------------------------------
// COMMAND HANDLER
// --------------------------------------------------

export async function handleCommand({
  sock,
  msg,
  command,
  args = [],
  isOwner = false,
  ownerJid = OWNER_JID,
  botState: suppliedState,
  sendBotMessage,
  setBotModeInDb,
  logger = console
}) {
  const state = suppliedState || botState;

  const from = msg.key.remoteJid;

  const sender =
    msg.key.participant ||
    msg.key.remoteJid;

  const isGroup = from.endsWith("@g.us");

  const message =
    msg.message?.conversation ||
    msg.message?.extendedTextMessage?.text ||
    msg.message?.imageMessage?.caption ||
    "";

  const quoted =
    msg.message?.extendedTextMessage?.contextInfo?.quotedMessage;

  const reply = async text => {
    return sendBotMessage(from, String(text), {
      quoted: msg
    });
  };

  const argText = args.join(" ");

  const isAdmin = async () => {
    if (!isGroup) return false;

    const metadata = await sock.groupMetadata(from);

    const participant = metadata.participants.find(
      item => item.id === sender
    );

    return Boolean(
      participant?.admin ||
      participant?.isAdmin ||
      participant?.isSuperAdmin
    );
  };

  const requireAdmin = async () => {
    if (!isGroup) {
      await reply("This command only works in groups.");
      return false;
    }

    if (!await isAdmin()) {
      await reply("Only group administrators can use this command.");
      return false;
    }

    return true;
  };

  const getMention = () => {
    const context =
      msg.message?.extendedTextMessage?.contextInfo;

    return (
      context?.mentionedJid?.[0] ||
      context?.participant ||
      null
    );
  };

  const mentioned =
    getMention();

  const toggle = async (key, label) => {
    state[key] = !state[key];

    await reply(
      `${label}: ${state[key] ? "ON" : "OFF"}`
    );
  };

  try {
    switch (command) {

      // --------------------------------------------
      // GENERAL
      // --------------------------------------------

      case "menu":
      case "help": {
        const start = Date.now();

        await reply(
          buildFullMenu(
            msg.pushName || "User",
            Date.now() - start,
            state.prefix,
            state
          )
        );

        break;
      }

      case "ping":
        await reply(
          `Pong! ${Date.now() - msg.messageTimestamp * 1000 || 0}ms`
        );
        break;

      case "alive":
        await reply(
          "CLASSIC NEHY BOT is online and working."
        );
        break;

      case "runtime":
        await reply(
          `Bot is running.\nMode: ${state.mode}\nPrefix: ${state.prefix}`
        );
        break;

      case "owner":
        await reply(
          `Platform creator/support:\nhttps://wa.me/${OWNER_NUMBER}`
        );
        break;

      // --------------------------------------------
      // SETTINGS
      // --------------------------------------------

      case "mode": {
        if (!isOwner) {
          await reply("Only your connected account owner can change this.");
          break;
        }

        const mode = (args[0] || "").toLowerCase();

        if (!["public", "private"].includes(mode)) {
          await reply("Usage: .mode public or .mode private");
          break;
        }

        await setBotModeInDb(mode);

        await reply(`Bot mode changed to ${mode}.`);

        break;
      }

      case "setprefix": {
        if (!isOwner) {
          await reply("Owner only.");
          break;
        }

        if (!args[0] || args[0].length > 5) {
          await reply("Usage: .setprefix !");
          break;
        }

        state.prefix = args[0];

        await reply(`Prefix changed to ${state.prefix}`);

        break;
      }

      case "delprefix":
        if (!isOwner) {
          await reply("Owner only.");
          break;
        }

        state.prefix = ".";

        await reply("Prefix reset to .");

        break;

      case "settings":
        await reply(`
CLASSIC NEHY SETTINGS

Mode: ${state.mode}
Prefix: ${state.prefix}

Auto View Status: ${state.autoviewstatus}
Auto React Status: ${state.autoreactstatus}
Auto Typing: ${state.autotyping}
Auto Recording: ${state.autorecording}
Auto React: ${state.autoreact}
Anti Call: ${state.anticall}
Anti Delete: ${state.antidelete}
Chatbot: ${state.chatbot}
`);
        break;

      case "autoviewstatus":
        await toggle("autoviewstatus", "Auto View Status");
        break;

      case "autoreactstatus":
        await toggle("autoreactstatus", "Auto React Status");
        break;

      case "autotyping":
        await toggle("autotyping", "Auto Typing");
        break;

      case "autorecording":
        await toggle("autorecording", "Auto Recording");
        break;

      case "autoreact":
        await toggle("autoreact", "Auto React");
        break;

      case "anticall":
        await toggle("anticall", "Anti Call");
        break;

      case "antidelete":
        await toggle("antidelete", "Anti Delete");
        break;

      case "chatbot":
        await toggle("chatbot", "Chatbot");
        break;

      // --------------------------------------------
      // STATUS
      // --------------------------------------------

      case "poststatus":
        if (!argText) {
          await reply("Usage: .poststatus Your message");
          break;
        }

        await sock.sendMessage("status@broadcast", {
          text: argText
        });

        await reply("Status posted.");
        break;

      case "save": {
        if (!quoted) {
          await reply("Reply to a media message.");
          break;
        }

        const buffer = await downloadMediaMessage(
          {
            key: msg.message.extendedTextMessage.contextInfo.stanzaId
              ? {
                  remoteJid: from,
                  id: msg.message.extendedTextMessage.contextInfo.stanzaId,
                  participant: sender
                }
              : msg.key,
            message: quoted
          },
          "buffer",
          {},
          {
            logger
          }
        );

        if (!ownerJid) {
          await reply("Your connected WhatsApp number is unavailable.");
          break;
        }

        await sock.sendMessage(ownerJid, {
          document: buffer,
          fileName: "saved-media",
          mimetype: "application/octet-stream"
        });

        await reply("Media sent to your connected account.");
        break;
      }

      case "vv":
        await reply(
          "Reply to a view-once message with .vv. View-once recovery depends on the message format and may not be available."
        );
        break;

      // --------------------------------------------
      // SUDO
      // --------------------------------------------

      case "addsudo":
        if (!isOwner) {
          await reply("Owner only.");
          break;
        }

        if (!mentioned) {
          await reply("Mention a user.");
          break;
        }

        state.sudoUsers.add(mentioned);

        await reply("User added to your sudo list.");
        break;

      case "delsudo":
        if (!isOwner) {
          await reply("Owner only.");
          break;
        }

        if (!mentioned) {
          await reply("Mention a user.");
          break;
        }

        state.sudoUsers.delete(mentioned);

        await reply("User removed from your sudo list.");
        break;

      case "sudolist":
        await reply(
          state.sudoUsers.size
            ? [...state.sudoUsers].join("\n")
            : "Your sudo list is empty."
        );
        break;

      // --------------------------------------------
      // GROUP COMMANDS
      // --------------------------------------------

      case "kick":
      case "remove": {
        if (!await requireAdmin()) break;

        if (!mentioned) {
          await reply("Mention the member to remove.");
          break;
        }

        await sock.groupParticipantsUpdate(
          from,
          [mentioned],
          "remove"
        );

        await reply("Member removed.");
        break;
      }

      case "add": {
        if (!await requireAdmin()) break;

        const number = args[0]?.replace(/\D/g, "");

        if (!number) {
          await reply("Usage: .add 255XXXXXXXXX");
          break;
        }

        await sock.groupParticipantsUpdate(
          from,
          [`${number}@s.whatsapp.net`],
          "add"
        );

        await reply("Add request processed.");
        break;
      }

      case "promote":
      case "demote": {
        if (!await requireAdmin()) break;

        if (!mentioned) {
          await reply("Mention a member.");
          break;
        }

        await sock.groupParticipantsUpdate(
          from,
          [mentioned],
          command === "promote" ? "promote" : "demote"
        );

        await reply(`${command} completed.`);
        break;
      }

      case "mute":
      case "unmute": {
        if (!await requireAdmin()) break;

        await sock.groupSettingUpdate(
          from,
          command === "mute"
            ? "announcement"
            : "not_announcement"
        );

        await reply(
          command === "mute"
            ? "Group muted."
            : "Group unmuted."
        );

        break;
      }

      case "antilink":
      case "welcome":
      case "goodbye": {
        if (!await requireAdmin()) break;

        const collection =
          command === "antilink"
            ? state.antilinkGroups
            : command === "welcome"
              ? state.welcomeGroups
              : state.goodbyeGroups;

        if (collection.has(from)) {
          collection.delete(from);
        } else {
          collection.add(from);
        }

        await reply(
          `${command}: ${collection.has(from) ? "ON" : "OFF"}`
        );

        break;
      }

      case "poll": {
        if (!isGroup) {
          await reply("Groups only.");
          break;
        }

        const question = args.join(" ");

        if (!question) {
          await reply("Usage: .poll Your question");
          break;
        }

        await sock.sendMessage(from, {
          poll: {
            name: question,
            values: ["Yes", "No"],
            selectableCount: 1
          }
        });

        break;
      }

      case "grouplink": {
        if (!isGroup) {
          await reply("Groups only.");
          break;
        }

        const code = await sock.groupInviteCode(from);

        await reply(
          `https://chat.whatsapp.com/${code}`
        );

        break;
      }

      case "revoke": {
        if (!await requireAdmin()) break;

        await sock.groupRevokeInvite(from);

        await reply("Group invite link reset.");
        break;
      }

      case "tagall":
      case "hidetag": {
        if (!isGroup) {
          await reply("Groups only.");
          break;
        }

        if (!await requireAdmin()) break;

        const metadata = await sock.groupMetadata(from);

        const participants =
          metadata.participants.map(p => p.id);

        await sock.sendMessage(from, {
          text: argText || "Attention everyone!",
          mentions: participants
        });

        break;
      }

      case "groupinfo": {
        if (!isGroup) {
          await reply("Groups only.");
          break;
        }

        const metadata = await sock.groupMetadata(from);

        await reply(`
GROUP INFORMATION

Name: ${metadata.subject}
Members: ${metadata.participants.length}
Description: ${metadata.desc || "None"}
`);
        break;
      }

      case "leavegc":
      case "leave":
        if (!isGroup) {
          await reply("This command only works in groups.");
          break;
        }

        if (!isOwner) {
          await reply("Owner only.");
          break;
        }

        await reply("Leaving group.");

        await sock.groupLeave(from);
        break;

      case "jid":
        await reply(`JID: ${from}`);
        break;

      // --------------------------------------------
      // AI
      // --------------------------------------------

      case "ai":
      case "gpt": {
        if (!argText) {
          await reply("Usage: .ai Ask me something");
          break;
        }

        if (!process.env.GEMINI_API_KEY) {
          await reply("AI service is not configured.");
          break;
        }

        const response = await axios.post(
          `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${process.env.GEMINI_API_KEY}`,
          {
            contents: [{
              parts: [{
                text: argText
              }]
            }]
          },
          {
            timeout: 30000
          }
        );

        const answer =
          response.data?.candidates?.[0]?.content?.parts
            ?.map(part => part.text || "")
            .join("\n") ||
          "No answer received.";

        await reply(answer);

        break;
      }

      // --------------------------------------------
      // WEATHER
      // --------------------------------------------

      case "weather": {
        if (!argText) {
          await reply("Usage: .weather Dar es Salaam");
          break;
        }

        const response = await axios.get(
          `https://wttr.in/${encodeURIComponent(argText)}?format=3`,
          {
            timeout: 15000
          }
        );

        await reply(response.data);
        break;
      }

      // --------------------------------------------
      // CALCULATOR
      // --------------------------------------------

      case "calc":
      case "calculate": {
        const result = calculate(argText);

        await reply(`Result: ${result}`);
        break;
      }

      // --------------------------------------------
      // QR CODE
      // --------------------------------------------

      case "qr": {
        if (!argText) {
          await reply("Usage: .qr Your text");
          break;
        }

        const buffer = await import("qrcode").then(
          module => module.toBuffer(argText)
        );

        await sock.sendMessage(from, {
          image: buffer,
          caption: "Generated QR code."
        }, {
          quoted: msg
        });

        break;
      }

      // --------------------------------------------
      // SHORT URL
      // --------------------------------------------

      case "shorturl": {
        if (!argText) {
          await reply("Usage: .shorturl https://example.com");
          break;
        }

        const url = new URL(args[0]);

        if (!["http:", "https:"].includes(url.protocol)) {
          throw new Error("Only HTTP and HTTPS links are supported.");
        }

        const response = await axios.get(
          "https://tinyurl.com/api-create.php",
          {
            params: {
              url: url.toString()
            },
            timeout: 15000
          }
        );

        await reply(response.data);
        break;
      }

      // --------------------------------------------
      // WIKIPEDIA
      // --------------------------------------------

      case "wiki": {
        if (!argText) {
          await reply("Usage: .wiki Tanzania");
          break;
        }

        const response = await axios.get(
          `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(argText)}`,
          {
            timeout: 15000
          }
        );

        await reply(
          `${response.data.title}\n\n${response.data.extract || "No summary found."}`
        );

        break;
      }

      // --------------------------------------------
      // TRANSLATE
      // --------------------------------------------

      case "translate": {
        if (args.length < 2) {
          await reply("Usage: .translate sw Hello");
          break;
        }

        const language = args[0];
        const text = args.slice(1).join(" ");

        const response = await axios.get(
          "https://api.mymemory.translated.net/get",
          {
            params: {
              q: text,
              langpair: `en|${language}`
            },
            timeout: 15000
          }
        );

        await reply(
          response.data.responseData.translatedText
        );

        break;
      }

      // --------------------------------------------
      // BASE64
      // --------------------------------------------

      case "base64":
        await reply(
          Buffer.from(argText, "utf8").toString("base64")
        );
        break;

      // --------------------------------------------
      // REVERSE
      // --------------------------------------------

      case "reverse":
        await reply(
          [...argText].reverse().join("")
        );
        break;

      // --------------------------------------------
      // STICKER
      // --------------------------------------------

      case "sticker":
      case "s": {
        const quotedMessage =
          msg.message?.extendedTextMessage?.contextInfo
            ?.quotedMessage;

        const source = quotedMessage || msg.message;

        if (
          !source.imageMessage &&
          !source.videoMessage
        ) {
          await reply("Send or reply to an image or short video.");
          break;
        }

        const mediaMessage = {
          key: msg.key,
          message: source
        };

        const buffer = await downloadMediaMessage(
          mediaMessage,
          "buffer",
          {},
          {
            logger
          }
        );

        const sticker = new Sticker(buffer, {
          pack: "CLASSIC NEHY",
          author: "CLASSIC NEHY DEV",
          type: StickerTypes.FULL,
          quality: 70
        });

        await sock.sendMessage(from, {
          sticker: await sticker.toBuffer()
        }, {
          quoted: msg
        });

        break;
      }

      // --------------------------------------------
      // DICE
      // --------------------------------------------

      case "dice":
        await reply(`🎲 ${1 + Math.floor(Math.random() * 6)}`);
        break;

      case "coin":
        await reply(randomItem(["Heads 🪙", "Tails 🪙"]));
        break;

      case "8ball":
        await reply(randomItem([
          "Yes.",
          "No.",
          "Maybe.",
          "Definitely.",
          "Ask again later.",
          "It looks promising."
        ]));
        break;

      // --------------------------------------------
      // ROCK PAPER SCISSORS
      // --------------------------------------------

      case "rps": {
        const choices = ["rock", "paper", "scissors"];

        const user = (args[0] || "").toLowerCase();

        if (!choices.includes(user)) {
          await reply("Usage: .rps rock/paper/scissors");
          break;
        }

        const bot = randomItem(choices);

        let result;

        if (user === bot) {
          result = "Draw!";
        } else if (
          (user === "rock" && bot === "scissors") ||
          (user === "paper" && bot === "rock") ||
          (user === "scissors" && bot === "paper")
        ) {
          result = "You win!";
        } else {
          result = "Bot wins!";
        }

        await reply(
          `You: ${user}\nBot: ${bot}\n${result}`
        );

        break;
      }

      // --------------------------------------------
      // TRUTH & DARE
      // --------------------------------------------

      case "truth":
        await reply(randomItem([
          "What is one goal you want to achieve?",
          "What is your favourite memory?",
          "What skill would you like to learn?",
          "What makes you happy?",
          "What is something you are proud of?"
        ]));
        break;

      case "dare":
        await reply(randomItem([
          "Say something positive about yourself.",
          "Share your favourite motivational quote.",
          "Tell everyone one thing you appreciate.",
          "Describe your dream project."
        ]));
        break;

      // --------------------------------------------
      // RIDDLES
      // --------------------------------------------

      case "riddle": {
        const riddles = [
          {
            question: "What has keys but cannot open locks?",
            answer: "keyboard"
          },
          {
            question: "What gets wetter as it dries?",
            answer: "towel"
          },
          {
            question: "What has a face and two hands but no arms?",
            answer: "clock"
          }
        ];

        const selected = randomItem(riddles);

        state.riddles.set(from, selected);

        await reply(selected.question);

        break;
      }

      case "answer": {
        const selected = state.riddles.get(from);

        if (!selected) {
          await reply("Start a riddle using .riddle");
          break;
        }

        if (argText.toLowerCase() === selected.answer) {
          await reply("Correct answer! 🎉");
          state.riddles.delete(from);
        } else {
          await reply("Not correct. Try again.");
        }

        break;
      }

      // --------------------------------------------
      // JOKES
      // --------------------------------------------

      case "joke": {
        const response = await axios.get(
          "https://official-joke-api.appspot.com/random_joke",
          { timeout: 15000 }
        );

        await reply(
          `${response.data.setup}\n\n${response.data.punchline}`
        );

        break;
      }

      // --------------------------------------------
      // FACT
      // --------------------------------------------

      case "fact": {
        const response = await axios.get(
          "https://uselessfacts.jsph.pl/api/v2/facts/random",
          { timeout: 15000 }
        );

        await reply(response.data.text);

        break;
      }

      // --------------------------------------------
      // QUOTE
      // --------------------------------------------

      case "quote": {
        const response = await axios.get(
          "https://zenquotes.io/api/random",
          { timeout: 15000 }
        );

        await reply(
          `"${response.data[0].q}"\n— ${response.data[0].a}`
        );

        break;
      }

      // --------------------------------------------
      // ROAST
      // --------------------------------------------

      case "roast":
        await reply(randomItem([
          "Your Wi-Fi has more connection than your plans.",
          "You are still buffering.",
          "Even autocorrect gave up.",
          "Your alarm clock is tired of trying."
        ]));
        break;

      // --------------------------------------------
      // SHIP
      // --------------------------------------------

      case "ship": {
        if (!mentioned) {
          await reply("Mention someone to play.");
          break;
        }

        const percentage = Math.floor(Math.random() * 101);

        await reply(
          `Compatibility result: ${percentage}% ❤️`
        );

        break;
      }

      // --------------------------------------------
      // SIMP
      // --------------------------------------------

      case "simp":
        await reply(
          `Simp level: ${Math.floor(Math.random() * 101)}%`
        );
        break;

      // --------------------------------------------
      // WAIFU
      // --------------------------------------------

      case "waifu":
      case "animepic": {
        const response = await axios.get(
          "https://api.waifu.pics/sfw/waifu",
          { timeout: 15000 }
        );

        await sock.sendMessage(from, {
          image: { url: response.data.url },
          caption: "CLASSIC NEHY BOT"
        }, {
          quoted: msg
        });

        break;
      }

      // --------------------------------------------
      // UNKNOWN COMMAND
      // --------------------------------------------

      default:
        break;
    }

  } catch (error) {
    logger.error?.(
      {
        command,
        error: error.message
      },
      "Command failed"
    );

    await reply(
      `Command failed: ${error.message || "Unknown error"}`
    ).catch(() => {});
  }
}
