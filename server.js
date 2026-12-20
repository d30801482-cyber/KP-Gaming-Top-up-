const express = require('express');
const axios = require('axios');
const app = express();

app.use(express.json());

const DB_URL = (process.env.FIREBASE_DB_URL || "https://gaming-top-up-692ce-default-rtdb.asia-southeast1.firebasedatabase.app/").replace(/\/?$/, '/');
const BOT_TOKEN = process.env.BOT_TOKEN || "8899225049:AAE9bw4yp5DDzWjfkP6BRf737Za90qIIErU";
const USER_ADMIN_CHAT_ID = String(process.env.USER_ADMIN_CHAT_ID || "-1005744308757");

const REJECT_REASONS = {
    dep: {
        bad_dep: "ငွေသွင်းမှု မမှန်ကန်ပါ",
        fake_slip: "ပြေစာအတု ဖြစ်နေပါသည်",
        no_match: "ငွေပမာဏ မကိုက်ညီပါ"
    },
    game: {
        wrong_id: "ID မှားယွင်းနေပါသည်",
        wrong_zone: "Server / Zone ID မှားယွင်းနေပါသည်",
        maint: "Server Maintenance ဖြစ်နေပါသည်"
    }
};

function getMainKeyboard(actionType, orderId) {
    return {
        inline_keyboard: [[
            { text: "✅ အတည်ပြုမည်", callback_data: `${actionType}_approve_${orderId}` },
            { text: "❌ ငြင်းပယ်မည်", callback_data: `${actionType}_menu_${orderId}` }
        ]]
    };
}

function getReasonKeyboard(actionType, orderId) {
    if (actionType === 'dep') {
        return {
            inline_keyboard: [
                [{ text: "🚫 ငွေသွင်းမှု မမှန်ကန်ပါ", callback_data: `dep_reject_${orderId}_bad_dep` }],
                [{ text: "🧾 ပြေစာအတု ဖြစ်နေပါသည်", callback_data: `dep_reject_${orderId}_fake_slip` }],
                [{ text: "⚖️ ငွေပမာဏ မကိုက်ညီပါ", callback_data: `dep_reject_${orderId}_no_match` }],
                [{ text: "⬅️ နောက်သို့", callback_data: `dep_back_${orderId}` }]
            ]
        };
    }
    return {
        inline_keyboard: [
            [{ text: "🆔 ID မှားယွင်းနေပါသည်", callback_data: `game_reject_${orderId}_wrong_id` }],
            [{ text: "🌐 Server/Zone မှားပါသည်", callback_data: `game_reject_${orderId}_wrong_zone` }],
            [{ text: "🔧 Server Maintenance", callback_data: `game_reject_${orderId}_maint` }],
            [{ text: "⬅️ နောက်သို့", callback_data: `game_back_${orderId}` }]
        ]
    };
}

function getUserKeyboard(userKey, status) {
    const isBanned = status === 'banned';
    return {
        inline_keyboard: [[
            {
                text: isBanned ? "✅ Unban (ပြန်ဖွင့်မည်)" : "🚫 Ban (ပိတ်မည်)",
                callback_data: `${isBanned ? 'usr_unban' : 'usr_ban'}_${userKey}`
            }
        ]]
    };
}

function formatUserCard(userKey, user, ordersMap) {
    const userOrders = Object.values(ordersMap || {}).filter(
        (o) => o && (o.userKey === userKey || (user.gmail && o.gmail === user.gmail))
    );
    const purchaseCount = userOrders.filter((o) => o.type && o.type !== 'deposit').length;
    const status = user.status || 'active';

    return [
        "👤 *User Profile*",
        `• User ID: \`${user.usId || '-'}\``,
        `• Status: ${status === 'banned' ? "🚫 BANNED" : "✅ ACTIVE"}`,
        `• Gmail: \`${user.gmail || '-'}\``,
        `• Password: \`${user.password || '-'}\``,
        `• Balance: *${Number(user.balance || 0).toLocaleString()} MMK*`,
        `• ဝယ်ယူမှုအရေအတွက်: *${purchaseCount}*`,
        user.banReason ? `• Ban Reason: ${user.banReason}` : null
    ].filter(Boolean).join("\n");
}

function findUserEntry(usersMap, query) {
    const q = String(query || '').trim().toLowerCase();
    const normalizedKey = q.replace(/\./g, '_');
    return Object.entries(usersMap || {}).find(([key, u]) => {
        if (!u) return false;
        return (
            key.toLowerCase() === normalizedKey ||
            String(u.usId || '').toLowerCase() === q ||
            String(u.gmail || '').toLowerCase() === q
        );
    });
}

async function sendTelegramMessage(chatId, text, replyMarkup = null) {
    const payload = {
        chat_id: chatId,
        text,
        parse_mode: 'Markdown'
    };
    if (replyMarkup) payload.reply_markup = replyMarkup;
    await axios.post(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, payload);
}

async function handleUserAdminMessage(msg) {
    const chatId = String(msg.chat.id);
    const text = (msg.text || '').trim();
    if (!text) return;

    const command = text.split(/\s+/)[0].split('@')[0].toLowerCase();

    if (command === '/help' || command === '/start') {
        await sendTelegramMessage(
            chatId,
            [
                "🛠️ *User Admin Commands*",
                "• `/users` - နောက်ဆုံး User ၁၀ ဦး ကြည့်ရန်",
                "• `/find US-001` သို့မဟုတ် `/find mail@gmail.com` - အကောင့်ရှာရန်",
                "• `/ban US-001 အကြောင်းပြချက်` - အကောင့်ပိတ်ရန်",
                "• `/unban US-001` - အကောင့်ပြန်ဖွင့်ရန်"
            ].join("\n")
        );
        return;
    }

    if (command === '/users') {
        const [usersRes, ordersRes] = await Promise.all([
            axios.get(`${DB_URL}users.json`),
            axios.get(`${DB_URL}orders.json`)
        ]);
        const usersMap = usersRes.data || {};
        const ordersMap = ordersRes.data || {};
        const entries = Object.entries(usersMap).slice(-10).reverse();

        if (!entries.length) {
            await sendTelegramMessage(chatId, "User မရှိသေးပါ။");
            return;
        }

        for (const [key, user] of entries) {
            await sendTelegramMessage(
                chatId,
                formatUserCard(key, user, ordersMap),
                getUserKeyboard(key, user.status)
            );
        }
        return;
    }

    if (command === '/find') {
        const query = text.replace(/^\/find(@\w+)?\s*/i, '').trim();
        if (!query) {
            await sendTelegramMessage(chatId, "အသုံးပြုပုံ: `/find US-001` သို့မဟုတ် `/find example@gmail.com`");
            return;
        }
        const [usersRes, ordersRes] = await Promise.all([
            axios.get(`${DB_URL}users.json`),
            axios.get(`${DB_URL}orders.json`)
        ]);
        const found = findUserEntry(usersRes.data || {}, query);
        if (!found) {
            await sendTelegramMessage(chatId, `❌ "${query}" နှင့် ကိုက်ညီသော User မတွေ့ပါ။`);
            return;
        }
        const [key, user] = found;
        await sendTelegramMessage(
            chatId,
            formatUserCard(key, user, ordersRes.data || {}),
            getUserKeyboard(key, user.status)
        );
        return;
    }

    if (command === '/ban' || command === '/unban') {
        const rest = text.replace(/^\/(ban|unban)(@\w+)?\s*/i, '').trim();
        const parts = rest.split(/\s+/);
        const target = parts.shift();
        const reason = parts.join(' ') || (command === '/ban' ? "တရားမဝင် လုပ်ဆောင်မှုကြောင့် ပိတ်သိမ်းထားပါသည်။" : "");

        if (!target) {
            await sendTelegramMessage(chatId, `အသုံးပြုပုံ: \`${command} US-001\``);
            return;
        }

        const usersRes = await axios.get(`${DB_URL}users.json`);
        const found = findUserEntry(usersRes.data || {}, target);
        if (!found) {
            await sendTelegramMessage(chatId, `❌ "${target}" User မတွေ့ပါ။`);
            return;
        }

        const [key, user] = found;
        const nextStatus = command === '/ban' ? 'banned' : 'active';
        const nextReason = command === '/ban' ? reason : '';

        await axios.patch(`${DB_URL}users/${key}.json`, {
            status: nextStatus,
            banReason: nextReason
        });

        await sendTelegramMessage(
            chatId,
            nextStatus === 'banned'
                ? `🚫 *${user.usId || key}* (${user.gmail || '-'}) ကို Ban လုပ်ပြီးပါပြီ။\n📌 ${nextReason}`
                : `✅ *${user.usId || key}* (${user.gmail || '-'}) ကို ပြန်ဖွင့်ပြီးပါပြီ။`
        );
    }
}

app.post('/telegram-webhook', async (req, res) => {
    try {
        const message = req.body.message;
        if (message && String(message.chat.id) === USER_ADMIN_CHAT_ID) {
            await handleUserAdminMessage(message);
            return res.sendStatus(200);
        }

        const callbackQuery = req.body.callback_query;
        if (!callbackQuery) return res.sendStatus(200);

        const data = callbackQuery.data || "";
        const chatId = callbackQuery.message.chat.id;
        const messageId = callbackQuery.message.message_id;
        const isPhoto = Boolean(callbackQuery.message.photo);

        // User Admin Group Ban / Unban Inline Buttons
        if (data.startsWith('usr_ban_') || data.startsWith('usr_unban_')) {
            if (String(chatId) !== USER_ADMIN_CHAT_ID) {
                await answerCallback(callbackQuery.id, "ခွင့်ပြုချက် မရှိပါ");
                return res.sendStatus(200);
            }
            const isBan = data.startsWith('usr_ban_');
            const userKey = data.replace(isBan ? 'usr_ban_' : 'usr_unban_', '');
            const [userRes, ordersRes] = await Promise.all([
                axios.get(`${DB_URL}users/${userKey}.json`),
                axios.get(`${DB_URL}orders.json`)
            ]);
            const user = userRes.data;
            if (!user) {
                await answerCallback(callbackQuery.id, "User မတွေ့ပါ");
                return res.sendStatus(200);
            }

            const nextStatus = isBan ? 'banned' : 'active';
            const nextReason = isBan ? "Admin မှ ပိတ်သိမ်းထားပါသည်။" : "";
            await axios.patch(`${DB_URL}users/${userKey}.json`, {
                status: nextStatus,
                banReason: nextReason
            });

            user.status = nextStatus;
            user.banReason = nextReason;

            await editTelegramMessage(
                chatId,
                messageId,
                formatUserCard(userKey, user, ordersRes.data || {}),
                false,
                getUserKeyboard(userKey, nextStatus)
            );
            await answerCallback(callbackQuery.id, isBan ? "Ban ပြီးပါပြီ" : "Unban ပြီးပါပြီ");
            return res.sendStatus(200);
        }

        // Format: <actionType>_<status>_<orderId>[_<reasonCode>]
        const parts = data.split('_');
        const actionType = parts[0]; // dep | game
        const status = parts[1];     // menu | back | approve | reject
        const orderId = parts[2];
        const reasonCode = parts.slice(3).join('_');

        if (!orderId) {
            await answerCallback(callbackQuery.id, "Order ID မတွေ့ပါ");
            return res.sendStatus(200);
        }

        if (status === 'menu') {
            await editTelegramMarkup(chatId, messageId, getReasonKeyboard(actionType, orderId));
            await answerCallback(callbackQuery.id, "ငြင်းပယ်မည့် အကြောင်းပြချက်ကို ရွေးပါ");
            return res.sendStatus(200);
        }

        if (status === 'back') {
            await editTelegramMarkup(chatId, messageId, getMainKeyboard(actionType, orderId));
            await answerCallback(callbackQuery.id, "မူလ Menu သို့ ပြန်သွားပါပြီ");
            return res.sendStatus(200);
        }

        const orderRes = await axios.get(`${DB_URL}orders/${orderId}.json`);
        const orderData = orderRes.data;

        if (!orderData || orderData.status !== 'pending') {
            const doneMsg = `⚠️ ဤအော်ဒါ ပြီးစီးပြီးသား ဖြစ်ပါသည်။\nOrder ID: ${orderId}`;
            if (isPhoto) await editTelegramCaption(chatId, messageId, doneMsg, true);
            else await editTelegramMessage(chatId, messageId, doneMsg, true);
            await answerCallback(callbackQuery.id, "ပြီးစီးပြီးသား အော်ဒါဖြစ်ပါသည်");
            return res.sendStatus(200);
        }

        const nowMs = Date.now();
        const nowTime = new Date(nowMs).toLocaleString('en-GB', { timeZone: 'Asia/Yangon' });
        const gmailKey = (orderData.gmail || '').replace(/\./g, '_');

        if (actionType === 'dep') {
            const amount = Number(orderData.amount || 0);

            if (status === 'approve') {
                if (gmailKey) {
                    const userRes = await axios.get(`${DB_URL}users/${gmailKey}.json`);
                    const newBalance = Number(userRes.data?.balance || 0) + amount;
                    await axios.patch(`${DB_URL}users/${gmailKey}.json`, { balance: newBalance });
                }
                await axios.patch(`${DB_URL}orders/${orderId}.json`, {
                    status: 'approved',
                    reason: 'ငွေသွင်းမှု အတည်ပြုပြီးပါပြီ',
                    time: nowTime,
                    updatedAt: nowMs
                });
                await editTelegramCaption(
                    chatId,
                    messageId,
                    `✅ ငွေသွင်းအတည်ပြုပြီးပါပြီ\nOrder ID: ${orderId}\nပမာဏ: ${amount.toLocaleString()} MMK\n⏱️ ${nowTime}`,
                    true
                );
                await answerCallback(callbackQuery.id, "ငွေသွင်းအော်ဒါ အတည်ပြုပြီးပါပြီ");
            } else if (status === 'reject') {
                const reasonText = REJECT_REASONS.dep[reasonCode] || "ငြင်းပယ်ခံရပါသည်";
                await axios.patch(`${DB_URL}orders/${orderId}.json`, {
                    status: 'rejected',
                    reason: reasonText,
                    time: nowTime,
                    updatedAt: nowMs
                });
                await editTelegramCaption(
                    chatId,
                    messageId,
                    `❌ ငွေသွင်းငြင်းပယ်လိုက်ပါသည်\nOrder ID: ${orderId}\n📌 အကြောင်းပြချက်: ${reasonText}\n⏱️ ${nowTime}`,
                    true
                );
                await answerCallback(callbackQuery.id, `ငြင်းပယ်ပြီးပါပြီ (${reasonText})`);
            }
        } else if (actionType === 'game') {
            const price = Number(orderData.price || 0);

            if (status === 'approve') {
                await axios.patch(`${DB_URL}orders/${orderId}.json`, {
                    status: 'approved',
                    reason: 'ဂိမ်းအော်ဒါ အကောင်အထည်ဖော်ပြီးပါပြီ',
                    time: nowTime,
                    updatedAt: nowMs
                });
                await editTelegramMessage(
                    chatId,
                    messageId,
                    `✅ ဂိမ်းအော်ဒါ အကောင်အထည်ဖော်ပြီးပါပြီ\nOrder ID: ${orderId}\n⏱️ ${nowTime}`,
                    true
                );
                await answerCallback(callbackQuery.id, "ဂိမ်းအော်ဒါ အတည်ပြုပြီးပါပြီ");
            } else if (status === 'reject') {
                const reasonText = REJECT_REASONS.game[reasonCode] || "ငြင်းပယ်ခံရပါသည်";
                await axios.patch(`${DB_URL}orders/${orderId}.json`, {
                    status: 'rejected',
                    reason: reasonText,
                    time: nowTime,
                    updatedAt: nowMs
                });

                if (gmailKey) {
                    const userRes = await axios.get(`${DB_URL}users/${gmailKey}.json`);
                    const newBalance = Number(userRes.data?.balance || 0) + price;
                    await axios.patch(`${DB_URL}users/${gmailKey}.json`, { balance: newBalance });
                }

                await editTelegramMessage(
                    chatId,
                    messageId,
                    `❌ ဂိမ်းအော်ဒါ ငြင်းပယ်ပြီး ငွေပြန်အမ်းပေးလိုက်ပါပြီ\nOrder ID: ${orderId}\n📌 အကြောင်းပြချက်: ${reasonText}\n⏱️ ${nowTime}`,
                    true
                );
                await answerCallback(callbackQuery.id, `ငွေပြန်အမ်းပြီးပါပြီ (${reasonText})`);
            }
        }

        res.sendStatus(200);
    } catch (err) {
        console.error("Webhook error:", err.message);
        res.sendStatus(200);
    }
});

async function answerCallback(callbackQueryId, text) {
    try {
        await axios.post(`https://api.telegram.org/bot${BOT_TOKEN}/answerCallbackQuery`, {
            callback_query_id: callbackQueryId,
            text
        });
    } catch (e) {
        console.error("answerCallback error:", e.message);
    }
}

async function editTelegramMarkup(chatId, messageId, replyMarkup) {
    try {
        await axios.post(`https://api.telegram.org/bot${BOT_TOKEN}/editMessageReplyMarkup`, {
            chat_id: chatId,
            message_id: messageId,
            reply_markup: replyMarkup || { inline_keyboard: [] }
        });
    } catch (e) {
        console.error("editMarkup error:", e.message);
    }
}

async function editTelegramMessage(chatId, messageId, text, removeButtons = false, customMarkup = null) {
    const payload = {
        chat_id: chatId,
        message_id: messageId,
        text,
        parse_mode: 'Markdown'
    };
    if (customMarkup) payload.reply_markup = customMarkup;
    else if (removeButtons) payload.reply_markup = { inline_keyboard: [] };

    try {
        await axios.post(`https://api.telegram.org/bot${BOT_TOKEN}/editMessageText`, payload);
    } catch (e) {
        console.error("Error editing message:", e.message);
        if (customMarkup) await editTelegramMarkup(chatId, messageId, customMarkup);
        else if (removeButtons) await editTelegramMarkup(chatId, messageId, { inline_keyboard: [] });
    }
}

async function editTelegramCaption(chatId, messageId, caption, removeButtons = false) {
    const payload = {
        chat_id: chatId,
        message_id: messageId,
        caption
    };
    if (removeButtons) {
        payload.reply_markup = { inline_keyboard: [] };
    }
    try {
        await axios.post(`https://api.telegram.org/bot${BOT_TOKEN}/editMessageCaption`, payload);
    } catch (e) {
        console.error("Error editing caption:", e.message);
        if (removeButtons) await editTelegramMarkup(chatId, messageId, { inline_keyboard: [] });
    }
}

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Server running on port ${PORT}`));