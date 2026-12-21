const express = require("express");

const app = express();
app.use(express.json({ limit: "15mb" }));

const DB_URL =
  process.env.FIREBASE_DB_URL ||
  "https://gaming-top-up-692ce-default-rtdb.asia-southeast1.firebasedatabase.app";
const BOT_TOKEN =
  process.env.BOT_TOKEN || "8899225049:AAE9bw4yp5DDzWjfkP6BRf737Za90qIIErU";
const ORDER_CHAT_ID =
  process.env.ORDER_CHAT_ID ||
  process.env.CHAT_ID ||
  "-1004437985328";
const RECOVERY_CHAT_ID =
  process.env.RECOVERY_CHAT_ID || "-1005744308757";

function gmailToKey(gmail) {
  return String(gmail || "")
    .trim()
    .toLowerCase()
    .replace(/\./g, "_");
}

function validateGmail(gmail) {
  return /^[a-zA-Z0-9._%+-]+@gmail\.com$/.test(gmail);
}

function validatePassword(pass) {
  return /^(?=.*[A-Z])(?=.*\d)[^-_:;!]{6,}$/.test(pass);
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatMyanmarTime(ms = Date.now()) {
  return new Date(ms).toLocaleString("en-GB", {
    timeZone: "Asia/Yangon",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: true,
  });
}

async function dbGet(path) {
  const res = await fetch(`${DB_URL}${path}.json`);
  if (!res.ok) throw new Error(`DB GET failed (${res.status})`);
  return res.json();
}

async function dbPut(path, data) {
  const res = await fetch(`${DB_URL}${path}.json`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  if (!res.ok) throw new Error(`DB PUT failed (${res.status})`);
  return res.json();
}

async function sendTelegramMessage(
  text,
  replyMarkup = null,
  chatId = ORDER_CHAT_ID,
  parseMode = "Markdown"
) {
  const payload = {
    chat_id: chatId,
    text,
  };
  if (parseMode) payload.parse_mode = parseMode;
  if (replyMarkup) payload.reply_markup = replyMarkup;

  const res = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return res.json().catch(() => null);
}

async function editTelegramMessageReplyMarkup(chatId, messageId, replyMarkup = null) {
  if (!chatId || !messageId) return;
  await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/editMessageReplyMarkup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      chat_id: chatId,
      message_id: messageId,
      reply_markup: replyMarkup || { inline_keyboard: [] },
    }),
  }).catch(() => {});
}

async function answerTelegramCallback(callbackQueryId, text, showAlert = false) {
  await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/answerCallbackQuery`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      callback_query_id: callbackQueryId,
      text,
      show_alert: showAlert,
    }),
  }).catch(() => {});
}

async function sendTelegramPhotoBase64(
  base64Data,
  fileName,
  caption,
  replyMarkup = null,
  chatId = ORDER_CHAT_ID
) {
  const cleaned = String(base64Data || "").replace(/^data:image\/\w+;base64,/, "");
  const buffer = Buffer.from(cleaned, "base64");
  const formData = new FormData();
  formData.append("chat_id", chatId);
  formData.append("photo", new Blob([buffer]), fileName || "proof.jpg");
  formData.append("caption", caption);
  if (replyMarkup) {
    formData.append("reply_markup", JSON.stringify(replyMarkup));
  }

  const res = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendPhoto`, {
    method: "POST",
    body: formData,
  });
  return res.json().catch(() => null);
}

function buildUserBanKeyboard(userKey, user) {
  const isBanned = String(user?.status || "active").toLowerCase() === "banned";
  if (isBanned) {
    return {
      inline_keyboard: [[
        { text: "✅ Ban ဖြည်မည် (Unban)", callback_data: `unban_user_${userKey}` },
      ]],
    };
  }
  return {
    inline_keyboard: [[
      { text: "🚫 အကောင့် Ban မည်", callback_data: `ban_menu_${userKey}` },
    ]],
  };
}

function formatUserInfoHtml(userKey, u, orderCount = 0) {
  return (
    `<b>👤 User Info</b>\n` +
    `• US ID: <code>${escapeHtml(u.usId || "-")}</code>\n` +
    `• Key: <code>${escapeHtml(userKey)}</code>\n` +
    `• Gmail: <code>${escapeHtml(u.gmail || "-")}</code>\n` +
    `• Balance: ${escapeHtml(u.balance ?? 0)} MMK\n` +
    `• Status: <b>${escapeHtml(u.status || "active")}</b>\n` +
    `• Ban Reason: ${escapeHtml(u.banReason || "-")}\n` +
    `• Orders: ${escapeHtml(orderCount)}`
  );
}

// Register
app.post("/api/register", async (req, res) => {
  try {
    const gmail = String(req.body?.gmail || "").trim().toLowerCase();
    const password = String(req.body?.password || "").trim();

    if (!validateGmail(gmail)) {
      return res.status(400).json({ ok: false, error: "Gmail တွင် @gmail.com ပါရှိရပါမည်။" });
    }
    if (!validatePassword(password)) {
      return res.status(400).json({ ok: false, error: "Password တွင် စာလုံးကြီးနှင့် ဂဏန်း ပါရမည်။" });
    }

    const userKey = gmailToKey(gmail);
    const existing = await dbGet(`/users/${userKey}`);
    if (existing && existing.password) {
      return res.status(409).json({ ok: false, error: "ဤ Gmail ဖြင့် အကောင့်ဖွင့်ထားပြီးသား ဖြစ်ပါသည်။" });
    }

    const count = (await dbGet("/user_count")) || 0;
    const newCount = count + 1;

    const userData = {
      usId: `US-${String(newCount).padStart(3, "0")}`,
      gmail,
      password,
      balance: 0,
      status: "active",
      banReason: "",
    };

    await dbPut(`/users/${userKey}`, userData);
    await dbPut("/user_count", newCount);

    return res.json({ ok: true, user: userData });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message || "Register failed" });
  }
});

// Login
app.post("/api/login", async (req, res) => {
  try {
    const gmail = String(req.body?.gmail || "").trim().toLowerCase();
    const password = String(req.body?.password || "").trim();

    if (!gmail || !password) {
      return res.status(400).json({ ok: false, error: "Gmail နှင့် Password ရိုက်ထည့်ပါ" });
    }

    const userKey = gmailToKey(gmail);
    const userData = await dbGet(`/users/${userKey}`);

    if (!userData || userData.password !== password) {
      return res.status(401).json({ ok: false, error: "Gmail သို့မဟုတ် Password မှားယွင်းနေပါသည်။" });
    }

    return res.json({ ok: true, user: userData });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message || "Login failed" });
  }
});

// Sync User + Orders
app.get("/api/me", async (req, res) => {
  try {
    const gmail = String(req.query?.gmail || "").trim().toLowerCase();
    if (!gmail) return res.status(400).json({ ok: false, error: "Missing gmail" });

    const userKey = gmailToKey(gmail);
    const [user, orders] = await Promise.all([
      dbGet(`/users/${userKey}`),
      dbGet("/orders"),
    ]);

    return res.json({ ok: true, user, orders: orders || {} });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message || "Sync failed" });
  }
});

// Change Password
app.post("/api/change-password", async (req, res) => {
  try {
    const gmail = String(req.body?.gmail || "").trim().toLowerCase();
    const oldPassword = String(req.body?.oldPassword || "");
    const newPassword = String(req.body?.newPassword || "");

    if (!gmail || !validatePassword(newPassword)) {
      return res.status(400).json({ ok: false, error: "Password အသစ်စည်းကမ်း မကိုက်ညီပါ။" });
    }

    const userKey = gmailToKey(gmail);
    const user = await dbGet(`/users/${userKey}`);
    if (!user || user.password !== oldPassword) {
      return res.status(401).json({ ok: false, error: "ယခင် Password မှားယွင်းနေပါသည်။" });
    }

    await dbPut(`/users/${userKey}/password`, newPassword);
    return res.json({ ok: true });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message || "Change password failed" });
  }
});

// Deposit -> Order Group
app.post("/api/deposit", async (req, res) => {
  try {
    const gmail = String(req.body?.gmail || "").trim().toLowerCase();
    const amount = Number(req.body?.amount || 0);
    const payType = String(req.body?.payType || "");
    const lastDigits = String(req.body?.lastDigits || "");
    const proofBase64 = String(req.body?.proofBase64 || "");
    const proofName = String(req.body?.proofName || "proof.jpg");

    if (!gmail || !amount || !payType || !lastDigits || !proofBase64) {
      return res.status(400).json({ ok: false, error: "အချက်အလက် မပြည့်စုံပါ။" });
    }

    const userKey = gmailToKey(gmail);
    const user = await dbGet(`/users/${userKey}`);
    if (!user) return res.status(404).json({ ok: false, error: "User not found" });

    const orderId = `orkp${Math.floor(1000 + Math.random() * 9000)}`;
    const nowMs = Date.now();
    const time = formatMyanmarTime(nowMs);

    await sendTelegramPhotoBase64(
      proofBase64,
      proofName,
      `💰 ငွေသွင်းအော်ဒါ\n1. US: ${user.usId}\n2. Order ID: ${orderId}\n3. ပမာဏ: ${amount} MMK\n4. Pay: ${payType}\n5. အချိန်: ${time}\n6. ကုဒ် ၅ လုံး: ${lastDigits}`,
      {
        inline_keyboard: [[
          { text: "✅ အတည်ပြုမည်", callback_data: `dep_approve_${orderId}` },
          { text: "❌ ငြင်းပယ်မည်", callback_data: `dep_menu_${orderId}` },
        ]],
      },
      ORDER_CHAT_ID
    );

    const txData = {
      orderId,
      usId: user.usId,
      userKey,
      gmail,
      type: "deposit",
      amount,
      status: "pending",
      time,
      createdAt: nowMs,
      updatedAt: nowMs,
    };
    await dbPut(`/orders/${orderId}`, txData);

    return res.json({ ok: true, orderId });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message || "Deposit failed" });
  }
});

// MLBB Order -> Order Group
app.post("/api/order/mlbb", async (req, res) => {
  try {
    const gmail = String(req.body?.gmail || "").trim().toLowerCase();
    const gameId = String(req.body?.gameId || "").trim();
    const serverId = String(req.body?.serverId || "").trim();
    const item = String(req.body?.item || "");
    const price = Number(req.body?.price || 0);

    const userKey = gmailToKey(gmail);
    const user = await dbGet(`/users/${userKey}`);
    if (!user) return res.status(404).json({ ok: false, error: "User not found" });
    if ((user.balance || 0) < price) {
      return res.status(400).json({ ok: false, error: "လက်ကျန်ငွေ မလုံလောက်ပါ။" });
    }

    const orderId = `ordi${Math.floor(1000 + Math.random() * 9000)}`;
    const nowMs = Date.now();
    const time = formatMyanmarTime(nowMs);
    const newBalance = (user.balance || 0) - price;

    await dbPut(`/users/${userKey}/balance`, newBalance);

    await sendTelegramMessage(
      `💎 <b>MLBB Diamond အော်ဒါ</b>\n1. US: ${escapeHtml(user.usId)}\n2. Order ID: <code>${orderId}</code>\n3. Game ID: ${escapeHtml(gameId)} (${escapeHtml(serverId)})\n4. Item: ${escapeHtml(item)}\n5. ကျသင့်ငွေ: ${price} MMK\n6. အချိန်: ${escapeHtml(time)}`,
      {
        inline_keyboard: [[
          { text: "✅ အတည်ပြုမည်", callback_data: `game_approve_${orderId}` },
          { text: "❌ ငြင်းပယ်မည်", callback_data: `game_menu_${orderId}` },
        ]],
      },
      ORDER_CHAT_ID,
      "HTML"
    );

    const txData = {
      orderId,
      usId: user.usId,
      userKey,
      gmail,
      type: "mlbb",
      item,
      price,
      gameId,
      serverId,
      status: "pending",
      time,
      createdAt: nowMs,
      updatedAt: nowMs,
    };
    await dbPut(`/orders/${orderId}`, txData);

    return res.json({ ok: true, orderId, balance: newBalance });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message || "MLBB order failed" });
  }
});

// PUBG Order -> Order Group
app.post("/api/order/pubg", async (req, res) => {
  try {
    const gmail = String(req.body?.gmail || "").trim().toLowerCase();
    const gameId = String(req.body?.gameId || "").trim();
    const item = String(req.body?.item || "");
    const price = Number(req.body?.price || 0);

    const userKey = gmailToKey(gmail);
    const user = await dbGet(`/users/${userKey}`);
    if (!user) return res.status(404).json({ ok: false, error: "User not found" });
    if ((user.balance || 0) < price) {
      return res.status(400).json({ ok: false, error: "လက်ကျန်ငွေ မလုံလောက်ပါ။" });
    }

    const orderId = `ordp${Math.floor(1000 + Math.random() * 9000)}`;
    const nowMs = Date.now();
    const time = formatMyanmarTime(nowMs);
    const newBalance = (user.balance || 0) - price;

    await dbPut(`/users/${userKey}/balance`, newBalance);

    await sendTelegramMessage(
      `🔥 <b>PUBG UC အော်ဒါ</b>\n1. US: ${escapeHtml(user.usId)}\n2. Order ID: <code>${orderId}</code>\n3. Game ID: ${escapeHtml(gameId)}\n4. Item: ${escapeHtml(item)}\n5. ကျသင့်ငွေ: ${price} MMK\n6. အချိန်: ${escapeHtml(time)}`,
      {
        inline_keyboard: [[
          { text: "✅ အတည်ပြုမည်", callback_data: `game_approve_${orderId}` },
          { text: "❌ ငြင်းပယ်မည်", callback_data: `game_menu_${orderId}` },
        ]],
      },
      ORDER_CHAT_ID,
      "HTML"
    );

    const txData = {
      orderId,
      usId: user.usId,
      userKey,
      gmail,
      type: "pubg",
      item,
      price,
      gameId,
      status: "pending",
      time,
      createdAt: nowMs,
      updatedAt: nowMs,
    };
    await dbPut(`/orders/${orderId}`, txData);

    return res.json({ ok: true, orderId, balance: newBalance });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message || "PUBG order failed" });
  }
});

// Password Recovery Request -> Recovery Group
app.post("/api/recovery-request", async (req, res) => {
  try {
    const gmail = String(req.body?.gmail || "").trim().toLowerCase();
    if (!validateGmail(gmail)) {
      return res.status(400).json({ ok: false, error: "စာတန်းနဲ့ Gmail မမှတ်မိပါက အကြုံးမဝင်ပါ" });
    }

    const userKey = gmailToKey(gmail);
    const dbUser = await dbGet(`/users/${userKey}`).catch(() => null);

    const reqId = `rec${Date.now()}${Math.floor(100 + Math.random() * 900)}`;
    const nowMs = Date.now();
    const recData = {
      reqId,
      gmail,
      userId: String(req.body?.userId || dbUser?.usId || ""),
      orderCount: Number(req.body?.orderCount || 0),
      oldPasswordHint: String(req.body?.oldPasswordHint || ""),
      balanceHint: Number(req.body?.balanceHint || 0),
      status: "pending",
      createdAt: nowMs,
    };

    await dbPut(`/recovery_requests/${reqId}`, recData);

    await sendTelegramMessage(
      `🔑 <b>Password Recovery Request</b>\n` +
        `• Req ID: <code>${escapeHtml(reqId)}</code>\n` +
        `• Gmail: <code>/find ${escapeHtml(gmail)}</code>\n` +
        `• US ID (Req): ${escapeHtml(recData.userId || "-")}\n` +
        `• US ID (DB): <code>${escapeHtml(dbUser?.usId || "Not found")}</code>\n` +
        `• Status (DB): ${escapeHtml(dbUser?.status || "-")}\n` +
        `• Ban Reason: ${escapeHtml(dbUser?.banReason || "-")}\n` +
        `• Balance (DB): ${escapeHtml(dbUser?.balance ?? "-")} MMK\n` +
        `• Orders Hint: ${escapeHtml(recData.orderCount)}\n` +
        `• Old Pass Hint: ${escapeHtml(recData.oldPasswordHint || "-")}\n` +
        `• Balance Hint: ${escapeHtml(recData.balanceHint)} MMK\n` +
        `• Time: ${escapeHtml(formatMyanmarTime(nowMs))}`,
      {
        inline_keyboard: [[
          { text: "✅ အတည်ပြုမည်", callback_data: `rec_approve_${reqId}` },
          { text: "❌ ငြင်းပယ်မည်", callback_data: `rec_reject_${reqId}` },
        ]],
      },
      RECOVERY_CHAT_ID,
      "HTML"
    );

    return res.json({ ok: true, reqId });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message || "Recovery request failed" });
  }
});

// Password Recovery Status
app.get("/api/recovery-status/:reqId", async (req, res) => {
  try {
    const reqId = String(req.params.reqId || "");
    const data = await dbGet(`/recovery_requests/${reqId}`);
    return res.json({ ok: true, data });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message || "Status check failed" });
  }
});

// Password Recovery Reset
app.post("/api/recovery-reset-password", async (req, res) => {
  try {
    const reqId = String(req.body?.reqId || "");
    const newPassword = String(req.body?.newPassword || "");

    if (!reqId || !validatePassword(newPassword)) {
      return res.status(400).json({ ok: false, error: "Password စည်းကမ်း မကိုက်ညီပါ။" });
    }

    const rec = await dbGet(`/recovery_requests/${reqId}`);
    if (!rec || rec.status !== "approved") {
      return res.status(403).json({ ok: false, error: "Admin အတည်ပြုချက် မရှိသေးပါ။" });
    }

    const userKey = gmailToKey(rec.gmail);
    await dbPut(`/users/${userKey}/password`, newPassword);
    await dbPut(`/recovery_requests/${reqId}/status`, "completed");

    return res.json({ ok: true });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message || "Reset failed" });
  }
});

// Telegram Webhook (Commands + Callbacks)
app.post("/telegram-webhook", async (req, res) => {
  try {
    // 1. Text Commands (/start, /find US-001)
    const msg = req.body?.message;
    if (msg?.text) {
      const text = String(msg.text).trim();
      const msgChatId = msg.chat?.id;

      if (/^\/start(?:@\w+)?$/i.test(text) && msgChatId) {
        await sendTelegramMessage(
          `👋 <b>KP Gaming Top-Up Admin Bot</b>\n\n` +
            `User အချက်အလက်ကို ရှာဖွေရန် အောက်ပါ command ကို အသုံးပြုပါ—\n` +
            `• <code>/find US-001</code>\n` +
            `• <code>/find user@gmail.com</code>\n\n` +
            `📌 <b>လုပ်ဆောင်နိုင်သည်များ</b>\n` +
            `• User balance, status, orders ကြည့်ရှုခြင်း\n` +
            `• 🚫 Account Ban / ✅ Unban ပြုလုပ်ခြင်း\n` +
            `• Order / Deposit / Recovery ခလုပ်များဖြင့် အတည်ပြုခြင်း / ငြင်းပယ်ခြင်း`,
          null,
          msgChatId,
          "HTML"
        );
        return res.json({ ok: true });
      }

      const match = text.match(/^\/find(?:@\w+)?\s+(.+)$/i);
      if (match && msgChatId) {
        const query = match[1].trim();
        const lowerQuery = query.toLowerCase();
        const users = (await dbGet("/users")) || {};

        const foundEntry = Object.entries(users).find(([key, u]) => {
          if (!u) return false;
          return (
            String(u.usId || "").toLowerCase() === lowerQuery ||
            String(u.gmail || "").toLowerCase() === lowerQuery ||
            key.toLowerCase() === lowerQuery
          );
        });

        if (!foundEntry) {
          await sendTelegramMessage(
            `❌ <code>${escapeHtml(query)}</code> နှင့် ကိုက်ညီသော User မတွေ့ပါ။`,
            null,
            msgChatId,
            "HTML"
          );
        } else {
          const [userKey, u] = foundEntry;
          const orders = (await dbGet("/orders")) || {};
          const orderCount = Object.values(orders).filter(
            (o) => o && (o.userKey === userKey || o.usId === u.usId || o.gmail === u.gmail)
          ).length;

          await sendTelegramMessage(
            formatUserInfoHtml(userKey, u, orderCount),
            buildUserBanKeyboard(userKey, u),
            msgChatId,
            "HTML"
          );
        }
        return res.json({ ok: true });
      }
    }

    // 2. Inline Button Callbacks
    const cb = req.body?.callback_query;
    if (!cb?.data) return res.json({ ok: true });

    const data = String(cb.data);
    const chatId = cb.message?.chat?.id || ORDER_CHAT_ID;
    const messageId = cb.message?.message_id;

    if (data.startsWith("ban_menu_")) {
      const userKey = data.replace("ban_menu_", "");
      await editTelegramMessageReplyMarkup(chatId, messageId, {
        inline_keyboard: [
          [
            { text: "🚫 Scam / Fraud", callback_data: `ban_user_${userKey}_fraud` },
            { text: "🚫 Abuse / Spam", callback_data: `ban_user_${userKey}_abuse` },
          ],
          [{ text: "↩️ နောက်သို့", callback_data: `ban_back_${userKey}` }],
        ],
      });
      await answerTelegramCallback(cb.id, "Ban လုပ်မည့် အကြောင်းပြချက် ရွေးပါ။");
    } else if (data.startsWith("ban_back_")) {
      const userKey = data.replace("ban_back_", "");
      const u = (await dbGet(`/users/${userKey}`)) || { status: "active" };
      await editTelegramMessageReplyMarkup(chatId, messageId, buildUserBanKeyboard(userKey, u));
      await answerTelegramCallback(cb.id, "မူလ ခလုပ်သို့ ပြန်ပြောင်းပြီးပါပြီ။");
    } else if (data.startsWith("ban_user_")) {
      const rest = data.replace("ban_user_", "");
      const isAbuse = rest.endsWith("_abuse");
      const isFraud = rest.endsWith("_fraud");
      const userKey = rest.replace(/_(abuse|fraud)$/, "");
      const reason = isAbuse
        ? "စည်းကမ်းဖောက်ဖျက်မှု / Spam"
        : isFraud
          ? "ငွေလွှဲ/အကောင့် မသမာမှု"
          : "Admin မှ Ban ထားပါသည်။";

      await dbPut(`/users/${userKey}/status`, "banned");
      await dbPut(`/users/${userKey}/banReason`, reason);
      const u = (await dbGet(`/users/${userKey}`)) || { status: "banned", banReason: reason };
      await editTelegramMessageReplyMarkup(chatId, messageId, buildUserBanKeyboard(userKey, u));
      await answerTelegramCallback(cb.id, `🚫 ${userKey} ကို Ban ပြီးပါပြီ။`);
    } else if (data.startsWith("unban_user_")) {
      const userKey = data.replace("unban_user_", "");
      await dbPut(`/users/${userKey}/status`, "active");
      await dbPut(`/users/${userKey}/banReason`, "");
      const u = (await dbGet(`/users/${userKey}`)) || { status: "active", banReason: "" };
      await editTelegramMessageReplyMarkup(chatId, messageId, buildUserBanKeyboard(userKey, u));
      await answerTelegramCallback(cb.id, `✅ ${userKey} ကို Unban ပြီးပါပြီ။`);
    } else if (data.startsWith("rec_approve_")) {
      const reqId = data.replace("rec_approve_", "");
      await dbPut(`/recovery_requests/${reqId}/status`, "approved");
      await editTelegramMessageReplyMarkup(chatId, messageId);
      await answerTelegramCallback(cb.id, "✅ Password recovery အတည်ပြုပြီးပါပြီ။");
    } else if (data.startsWith("rec_reject_")) {
      const reqId = data.replace("rec_reject_", "");
      await dbPut(`/recovery_requests/${reqId}/status`, "rejected");
      await editTelegramMessageReplyMarkup(chatId, messageId);
      await answerTelegramCallback(cb.id, "❌ Password recovery ငြင်းပယ်ပြီးပါပြီ။");
    } else if (data.startsWith("dep_approve_")) {
      const orderId = data.replace("dep_approve_", "");
      const order = await dbGet(`/orders/${orderId}`);
      if (!order) {
        await answerTelegramCallback(cb.id, "Order မတွေ့ပါ။", true);
      } else if (order.status !== "pending") {
        await answerTelegramCallback(cb.id, `ဒီ Order က ${order.status} ဖြစ်ပြီးသားပါ။`, true);
      } else {
        const currentBal = Number((await dbGet(`/users/${order.userKey}/balance`)) || 0);
        const newBal = currentBal + Number(order.amount || 0);
        await dbPut(`/users/${order.userKey}/balance`, newBal);
        await dbPut(`/orders/${orderId}/status`, "approved");
        await dbPut(`/orders/${orderId}/reason`, "ငွေဖြည့်မှု အတည်ပြုပြီးပါပြီ။");
        await dbPut(`/orders/${orderId}/updatedAt`, Date.now());
        await editTelegramMessageReplyMarkup(chatId, messageId);
        await answerTelegramCallback(cb.id, "✅ ငွေဖြည့်အော်ဒါ အတည်ပြုပြီးပါပြီ။");
      }
    } else if (data.startsWith("dep_menu_")) {
      const orderId = data.replace("dep_menu_", "");
      await editTelegramMessageReplyMarkup(chatId, messageId, {
        inline_keyboard: [
          [
            { text: "❌ ပြေစာမမှန်ပါ", callback_data: `dep_reject_slip_${orderId}` },
            { text: "❌ ငွေမဝင်ပါ", callback_data: `dep_reject_norecv_${orderId}` },
          ],
          [{ text: "↩️ နောက်သို့", callback_data: `dep_back_${orderId}` }],
        ],
      });
      await answerTelegramCallback(cb.id, "ငြင်းပယ်မည့် အကြောင်းပြချက် ရွေးပါ။");
    } else if (data.startsWith("dep_back_")) {
      const orderId = data.replace("dep_back_", "");
      await editTelegramMessageReplyMarkup(chatId, messageId, {
        inline_keyboard: [[
          { text: "✅ အတည်ပြုမည်", callback_data: `dep_approve_${orderId}` },
          { text: "❌ ငြင်းပယ်မည်", callback_data: `dep_menu_${orderId}` },
        ]],
      });
      await answerTelegramCallback(cb.id, "မူလ ခလုပ်သို့ ပြန်ပြောင်းပြီးပါပြီ။");
    } else if (data.startsWith("dep_reject_")) {
      const rest = data.replace("dep_reject_", "");
      const code = rest.startsWith("slip_") ? "slip" : "norecv";
      const orderId = rest.replace(/^(slip_|norecv_)/, "");
      const reason = code === "slip" ? "ပြေစာ အထောက်အထား မပြည့်စုံပါ။" : "ငွေလွှဲ ဝင်ရောက်မှု မတွေ့ရှိပါ။";
      const order = await dbGet(`/orders/${orderId}`);
      if (order && order.status === "pending") {
        await dbPut(`/orders/${orderId}/status`, "rejected");
        await dbPut(`/orders/${orderId}/reason`, reason);
        await dbPut(`/orders/${orderId}/updatedAt`, Date.now());
      }
      await editTelegramMessageReplyMarkup(chatId, messageId);
      await answerTelegramCallback(cb.id, "❌ ငွေဖြည့်အော်ဒါ ငြင်းပယ်ပြီးပါပြီ။");
    } else if (data.startsWith("game_approve_")) {
      const orderId = data.replace("game_approve_", "");
      const order = await dbGet(`/orders/${orderId}`);
      if (!order) {
        await answerTelegramCallback(cb.id, "Order မတွေ့ပါ။", true);
      } else if (order.status !== "pending") {
        await answerTelegramCallback(cb.id, `ဒီ Order က ${order.status} ဖြစ်ပြီးသားပါ။`, true);
      } else {
        await dbPut(`/orders/${orderId}/status`, "approved");
        await dbPut(`/orders/${orderId}/reason`, "Game Top Up ပြီးမြောက်ပါပြီ။");
        await dbPut(`/orders/${orderId}/updatedAt`, Date.now());
        await editTelegramMessageReplyMarkup(chatId, messageId);
        await answerTelegramCallback(cb.id, "✅ Game အော်ဒါ အတည်ပြုပြီးပါပြီ။");
      }
    } else if (data.startsWith("game_menu_")) {
      const orderId = data.replace("game_menu_", "");
      await editTelegramMessageReplyMarkup(chatId, messageId, {
        inline_keyboard: [
          [
            { text: "❌ ID မှားယွင်းပါသည်", callback_data: `game_reject_id_${orderId}` },
            { text: "❌ Stock ပြတ်လပ်ပါသည်", callback_data: `game_reject_stock_${orderId}` },
          ],
          [{ text: "↩️ နောက်သို့", callback_data: `game_back_${orderId}` }],
        ],
      });
      await answerTelegramCallback(cb.id, "ငြင်းပယ်မည့် အကြောင်းပြချက် ရွေးပါ။");
    } else if (data.startsWith("game_back_")) {
      const orderId = data.replace("game_back_", "");
      await editTelegramMessageReplyMarkup(chatId, messageId, {
        inline_keyboard: [[
          { text: "✅ အတည်ပြုမည်", callback_data: `game_approve_${orderId}` },
          { text: "❌ ငြင်းပယ်မည်", callback_data: `game_menu_${orderId}` },
        ]],
      });
      await answerTelegramCallback(cb.id, "မူလ ခလုပ်သို့ ပြန်ပြောင်းပြီးပါပြီ။");
    } else if (data.startsWith("game_reject_")) {
      const rest = data.replace("game_reject_", "");
      const code = rest.startsWith("id_") ? "id" : "stock";
      const orderId = rest.replace(/^(id_|stock_)/, "");
      const reason = code === "id" ? "Game ID / Server ID မှားယွင်းနေပါသည်။" : "Item Stock ခေတ္တပြတ်လပ်နေပါသည်။";
      const order = await dbGet(`/orders/${orderId}`);
      if (order && order.status === "pending") {
        const currentBal = Number((await dbGet(`/users/${order.userKey}/balance`)) || 0);
        const refundBal = currentBal + Number(order.price || 0);
        await dbPut(`/users/${order.userKey}/balance`, refundBal);
        await dbPut(`/orders/${orderId}/status`, "rejected");
        await dbPut(`/orders/${orderId}/reason`, `${reason} (ငွေပြန်အမ်းပြီး)`);
        await dbPut(`/orders/${orderId}/updatedAt`, Date.now());
      }
      await editTelegramMessageReplyMarkup(chatId, messageId);
      await answerTelegramCallback(cb.id, "❌ Game အော်ဒါ ငြင်းပယ်ပြီး ငွေပြန်အမ်းပြီးပါပြီ။");
    } else {
      await answerTelegramCallback(cb.id, "လုပ်ဆောင်ပြီးပါပြီ။");
    }

    return res.json({ ok: true });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message || "Webhook error" });
  }
});

if (require.main === module) {
  const port = process.env.PORT || 3000;
  app.listen(port, () => console.log(`Server running on ${port}`));
}

module.exports = app;
