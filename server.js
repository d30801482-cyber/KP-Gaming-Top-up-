const express = require('express');
const axios = require('axios');
const app = express();

app.use(express.json());

// CORS (index.html ကို တခြား domain/origin ကနေ ခေါ်ရင် အဆင်ပြေစေရန်)
app.use((req, res, next) => {
    res.header('Access-Control-Allow-Origin', '*');
    res.header('Access-Control-Allow-Headers', 'Content-Type');
    res.header('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
    if (req.method === 'OPTIONS') return res.sendStatus(200);
    next();
});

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

const BAN_REASONS = {
    fraud: "သင်သည်တရားမဝင်လိမ်လည်မှုများကြောင့်သင့်အကောင့်ပိတ်သိမ်းပါသည်",
    suspicious: "သင့်အကောင့်တွင်မသင်ကာစရာများတွေ့ရှိသောကြောင့်ပိတ်သိမ်းသည်",
    system_error: "စနစ် error ကြောင့်ပိတ်သိမ်းသည်"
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
                callback_data: `${isBanned ? 'usr_unban' : 'usr_banmenu'}_${userKey}`
            }
        ]]
    };
}

function getBanReasonKeyboard(userKey) {
    return {
        inline_keyboard: [
            [{ text: "1. တရားမဝင်လိမ်လည်မှုများကြောင့်", callback_data: `usr_banreason_${userKey}_fraud` }],
            [{ text: "2. မသင်ကာစရာများ တွေ့ရှိသောကြောင့်", callback_data: `usr_banreason_${userKey}_suspicious` }],
            [{ text: "3. စနစ် error ကြောင့်", callback_data: `usr_banreason_${userKey}_system_error` }],
            [{ text: "⬅️ နောက်သို့", callback_data: `usr_banback_${userKey}` }]
        ]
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
    const basePayload = {
        chat_id: chatId,
        text,
        parse_mode: 'Markdown'
    };
    if (replyMarkup) basePayload.reply_markup = replyMarkup;

    try {
        await axios.post(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, basePayload);
    } catch (err) {
        const fallbackPayload = { chat_id: chatId, text };
        if (replyMarkup) fallbackPayload.reply_markup = replyMarkup;
        await axios.post(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, fallbackPayload);
    }
}

/* ==================== PASSWORD RECOVERY APIs ==================== */
app.post('/api/recovery-request', async (req, res) => {
    try {
        const gmail = String(req.body.gmail || '').trim().toLowerCase();
        if (!/^[a-zA-Z0-9._%+-]+@gmail\.com$/.test(gmail)) {
            return res.status(400).json({ ok: false, error: "စာတန်းနဲ့ Gmail မမှတ်မိပါက အကြုံးမဝင်ပါ" });
        }

        const userIdInput = String(req.body.userId || '').trim();
        const orderCountInput = Number(req.body.orderCount || 0);
        const oldPasswordHint = String(req.body.oldPasswordHint || '').trim();
        const balanceHint = Number(req.body.balanceHint || 0);

        const [usersRes, ordersRes] = await Promise.all([
            axios.get(`${DB_URL}users.json`),
            axios.get(`${DB_URL}orders.json`)
        ]);
        const usersMap = usersRes.data || {};
        const ordersMap = ordersRes.data || {};

        const scored = Object.entries(usersMap)
            .filter(([, u]) => u && typeof u === 'object')
            .map(([key, u]) => {
                let score = 0;
                const uGmail = String(u.gmail || '').toLowerCase();
                const uId = String(u.usId || '').toLowerCase();
                const uOrders = Object.values(ordersMap).filter(
                    o => o && (o.userKey === key || (u.gmail && o.gmail === u.gmail)) && o.type && o.type !== 'deposit'
                ).length;

                if (uGmail === gmail) score += 100;
                if (userIdInput && uId === userIdInput.toLowerCase()) score += 60;
                if (orderCountInput > 0 && uOrders === orderCountInput) score += 15;
                if (oldPasswordHint && String(u.password || '') === oldPasswordHint) score += 20;
                if (balanceHint > 0 && Math.abs(Number(u.balance || 0) - balanceHint) <= 1000) score += 15;

                return { key, user: u, orderCount: uOrders, score };
            })
            .sort((a, b) => b.score - a.score);

        const best = scored[0] || null;
        const reqId = `rec_${Date.now()}_${Math.floor(1000 + Math.random() * 9000)}`;

        const payload = {
            reqId,
            gmail,
            userIdInput,
            orderCountInput,
            oldPasswordHint,
            balanceHint,
            matchedUserKey: best ? best.key : null,
            matchedScore: best ? best.score : 0,
            status: 'pending',
            createdAt: Date.now()
        };

        await axios.put(`${DB_URL}recovery_requests/${reqId}.json`, payload);

        const fdbSummary = best
            ? [
                `• User ID: \`${best.user.usId || best.key}\``,
                `• Gmail: \`${best.user.gmail || '-'}\``,
                `• Balance: *${Number(best.user.balance || 0).toLocaleString()} MMK*`,
                `• Orders: *${best.orderCount}*`,
                `• Score: *${best.score}*`
            ].join('\n')
            : "• FDB ထဲတွင် တိုက်ဆိုင်သော User မတွေ့ပါ";

        await sendTelegramMessage(
            USER_ADMIN_CHAT_ID,
            [
                `🔑 *Password Recovery Request* (\`${reqId}\`)`,
                ``,
                `*User ဖြည့်သွင်းချက်*`,
                `• Gmail: \`${gmail}\``,
                `• User ID: \`${userIdInput || '-'}\``,
                `• ဝယ်ယူမှုအကြိမ်ရေ: *${orderCountInput || 0}*`,
                `• Password Hint: \`${oldPasswordHint || '-'}\``,
                `• လက်ကျန်ငွေ Hint: *${Number(balanceHint || 0).toLocaleString()} MMK*`,
                ``,
                `*FDB အနီးစပ်ဆုံး ကိုက်ညီမှု*`,
                fdbSummary
            ].join('\n'),
            {
                inline_keyboard: [[
                    { text: "✅ အတည်ပြုမည်", callback_data: `rec_approve_${reqId}` },
                    { text: "❌ ငြင်းပယ်မည်", callback_data: `rec_reject_${reqId}` }
                ]]
            }
        );

        return res.json({ ok: true, reqId, status: 'pending' });
    } catch (err) {
        console.error("recovery-request error:", err?.response?.data || err.message);
        return res.status(500).json({
            ok: false,
            error: err?.response?.data?.error || err.message || "တောင်းဆိုမှု ပို့၍ မရပါ။"
        });
    }
});

app.get('/api/recovery-status/:reqId', async (req, res) => {
    try {
        const snap = await axios.get(`${DB_URL}recovery_requests/${req.params.reqId}.json`);
        if (!snap.data) return res.status(404).json({ ok: false, error: "Request မတွေ့ပါ။" });
        return res.json({ ok: true, data: snap.data });
    } catch (err) {
        return res.status(500).json({ ok: false, error: "စစ်ဆေး၍ မရပါ။" });
    }
});

app.post('/api/recovery-reset-password', async (req, res) => {
    try {
        const { reqId, newPassword } = req.body || {};
        if (!reqId || !newPassword) {
            return res.status(400).json({ ok: false, error: "Password အသစ် ထည့်ပါ။" });
        }
        if (!/^(?=.*[A-Z])(?=.*\d)[^-_:;!]{6,}$/.test(String(newPassword))) {
            return res.status(400).json({ ok: false, error: "Password တွင် စာလုံးကြီး၊ ဂဏန်း ပါရမည် (-_:;! မပါရ)။" });
        }

        const snap = await axios.get(`${DB_URL}recovery_requests/${reqId}.json`);
        const rec = snap.data;
        if (!rec || rec.status !== 'approved') {
            return res.status(403).json({ ok: false, error: "Admin အတည်ပြုချက် မရသေးပါ။" });
        }

        const usersRes = await axios.get(`${DB_URL}users.json`);
        const usersMap = usersRes.data || {};
        const targetKey = rec.matchedUserKey || String(rec.gmail || '').replace(/\./g, '_');

        if (!usersMap[targetKey]) {
            return res.status(404).json({ ok: false, error: "FDB ထဲတွင် User မတွေ့ပါ။" });
        }

        await axios.patch(`${DB_URL}users/${targetKey}.json`, {
            password: String(newPassword),
            passwordUpdatedAt: Date.now()
        });

        await axios.patch(`${DB_URL}recovery_requests/${reqId}.json`, {
            status: 'completed',
            completedAt: Date.now()
        });

        return res.json({ ok: true, message: "Password အသစ် အစားထိုးပြီးပါပြီ။ အမြဲအသုံးပြုလို့ရပါပြီ။" });
    } catch (err) {
        console.error("recovery-reset-password error:", err.message);
        return res.status(500).json({ ok: false, error: "Password ပြောင်း၍ မရပါ။" });
    }
});

/* ==================== USER ADMIN COMMANDS ==================== */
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
                "• `/ban US-001` - Ban အကြောင်းပြချက် button ရွေးရန်",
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
        const entries = Object.entries(usersRes.data || {}).slice(-10).reverse();
        if (!entries.length) {
            await sendTelegramMessage(chatId, "User မရှိသေးပါ။");
            return;
        }
        for (const [key, user] of entries) {
            await sendTelegramMessage(chatId, formatUserCard(key, user, ordersRes.data || {}), getUserKeyboard(key, user.status));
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
        await sendTelegramMessage(chatId, formatUserCard(key, user, ordersRes.data || {}), getUserKeyboard(key, user.status));
        return;
    }

    if (command === '/ban') {
        const target = text.replace(/^\/ban(@\w+)?\s*/i, '').trim().split(/\s+/)[0];
        if (!target) {
            await sendTelegramMessage(chatId, "အသုံးပြုပုံ: `/ban US-001`");
            return;
        }
        const [usersRes, ordersRes] = await Promise.all([
            axios.get(`${DB_URL}users.json`),
            axios.get(`${DB_URL}orders.json`)
        ]);
        const found = findUserEntry(usersRes.data || {}, target);
        if (!found) {
            await sendTelegramMessage(chatId, `❌ "${target}" User မတွေ့ပါ။`);
            return;
        }
        const [key, user] = found;
        await sendTelegramMessage(
            chatId,
            `${formatUserCard(key, user, ordersRes.data || {})}\n\n🚫 *Ban အကြောင်းပြချက် ရွေးပါ:*`,
            getBanReasonKeyboard(key)
        );
        return;
    }

    if (command === '/unban') {
        const target = text.replace(/^\/unban(@\w+)?\s*/i, '').trim().split(/\s+/)[0];
        if (!target) {
            await sendTelegramMessage(chatId, "အသုံးပြုပုံ: `/unban US-001`");
            return;
        }
        const usersRes = await axios.get(`${DB_URL}users.json`);
        const found = findUserEntry(usersRes.data || {}, target);
        if (!found) {
            await sendTelegramMessage(chatId, `❌ "${target}" User မတွေ့ပါ။`);
            return;
        }
        const [key, user] = found;
        await axios.patch(`${DB_URL}users/${key}.json`, { status: 'active', banReason: '' });
        await sendTelegramMessage(chatId, `✅ *${user.usId || key}* (${user.gmail || '-'}) ကို ပြန်ဖွင့်ပြီးပါပြီ။`);
    }
}

/* ==================== WEBHOOK ==================== */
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

        // Password Recovery Approve / Reject
        if (data.startsWith('rec_approve_') || data.startsWith('rec_reject_')) {
            if (String(chatId) !== USER_ADMIN_CHAT_ID) {
                await answerCallback(callbackQuery.id, "ခွင့်ပြုချက် မရှိပါ");
                return res.sendStatus(200);
            }
            const isApprove = data.startsWith('rec_approve_');
            const reqId = data.replace(isApprove ? 'rec_approve_' : 'rec_reject_', '');
            const nextStatus = isApprove ? 'approved' : 'rejected';

            await axios.patch(`${DB_URL}recovery_requests/${reqId}.json`, {
                status: nextStatus,
                reviewedAt: Date.now()
            });

            const baseText = callbackQuery.message.text || `Recovery Request: ${reqId}`;
            await editTelegramMessage(
                chatId,
                messageId,
                `${baseText}\n\n📌 Status: *${isApprove ? 'APPROVED (အတည်ပြုပြီး)' : 'REJECTED (ငြင်းပယ်ပြီး)'}*`,
                true
            );
            await answerCallback(callbackQuery.id, isApprove ? "အတည်ပြုပြီးပါပြီ" : "ငြင်းပယ်ပြီးပါပြီ");
            return res.sendStatus(200);
        }

        // User Admin Ban Reason Menu / Select / Back / Unban
        if (data.startsWith('usr_banmenu_')) {
            const userKey = data.replace('usr_banmenu_', '');
            await editTelegramMarkup(chatId, messageId, getBanReasonKeyboard(userKey));
            await answerCallback(callbackQuery.id, "Ban အကြောင်းပြချက်ကို ရွေးပါ");
            return res.sendStatus(200);
        }

        if (data.startsWith('usr_banback_')) {
            const userKey = data.replace('usr_banback_', '');
            const userRes = await axios.get(`${DB_URL}users/${userKey}.json`);
            const status = userRes.data?.status || 'active';
            await editTelegramMarkup(chatId, messageId, getUserKeyboard(userKey, status));
            await answerCallback(callbackQuery.id, "မူလ Menu သို့ ပြန်သွားပါပြီ");
            return res.sendStatus(200);
        }

        if (data.startsWith('usr_banreason_')) {
            const rest = data.replace('usr_banreason_', '');
            const lastUnderscore = rest.lastIndexOf('_');
            const userKey = rest.slice(0, lastUnderscore);
            const reasonKey = rest.slice(lastUnderscore + 1);
            const reasonText = BAN_REASONS[reasonKey] || BAN_REASONS.suspicious;

            const [userRes, ordersRes] = await Promise.all([
                axios.get(`${DB_URL}users/${userKey}.json`),
                axios.get(`${DB_URL}orders.json`)
            ]);
            const user = userRes.data;
            if (!user) {
                await answerCallback(callbackQuery.id, "User မတွေ့ပါ");
                return res.sendStatus(200);
            }

            await axios.patch(`${DB_URL}users/${userKey}.json`, {
                status: 'banned',
                banReason: reasonText
            });

            user.status = 'banned';
            user.banReason = reasonText;

            await editTelegramMessage(
                chatId,
                messageId,
                formatUserCard(userKey, user, ordersRes.data || {}),
                false,
                getUserKeyboard(userKey, 'banned')
            );
            await answerCallback(callbackQuery.id, "Ban ပြီးပါပြီ");
            return res.sendStatus(200);
        }

        if (data.startsWith('usr_unban_')) {
            const userKey = data.replace('usr_unban_', '');
            const [userRes, ordersRes] = await Promise.all([
                axios.get(`${DB_URL}users/${userKey}.json`),
                axios.get(`${DB_URL}orders.json`)
            ]);
            const user = userRes.data;
            if (!user) {
                await answerCallback(callbackQuery.id, "User မတွေ့ပါ");
                return res.sendStatus(200);
            }

            await axios.patch(`${DB_URL}users/${userKey}.json`, {
                status: 'active',
                banReason: ''
            });

            user.status = 'active';
            user.banReason = '';

            await editTelegramMessage(
                chatId,
                messageId,
                formatUserCard(userKey, user, ordersRes.data || {}),
                false,
                getUserKeyboard(userKey, 'active')
            );
            await answerCallback(callbackQuery.id, "Unban ပြီးပါပြီ");
            return res.sendStatus(200);
        }

        // Order Approve / Reject
        const parts = data.split('_');
        const actionType = parts[0];
        const status = parts[1];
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
                await editTelegramCaption(chatId, messageId, `✅ ငွေသွင်းအတည်ပြုပြီးပါပြီ\nOrder ID: ${orderId}\nပမာဏ: ${amount.toLocaleString()} MMK\n⏱️ ${nowTime}`, true);
                await answerCallback(callbackQuery.id, "ငွေသွင်းအော်ဒါ အတည်ပြုပြီးပါပြီ");
            } else if (status === 'reject') {
                const reasonText = REJECT_REASONS.dep[reasonCode] || "ငြင်းပယ်ခံရပါသည်";
                await axios.patch(`${DB_URL}orders/${orderId}.json`, {
                    status: 'rejected',
                    reason: reasonText,
                    time: nowTime,
                    updatedAt: nowMs
                });
                await editTelegramCaption(chatId, messageId, `❌ ငွေသွင်းငြင်းပယ်လိုက်ပါသည်\nOrder ID: ${orderId}\n📌 အကြောင်းပြချက်: ${reasonText}\n⏱️ ${nowTime}`, true);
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
                await editTelegramMessage(chatId, messageId, `✅ ဂိမ်းအော်ဒါ အကောင်အထည်ဖော်ပြီးပါပြီ\nOrder ID: ${orderId}\n⏱️ ${nowTime}`, true);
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
                await editTelegramMessage(chatId, messageId, `❌ ဂိမ်းအော်ဒါ ငြင်းပယ်ပြီး ငွေပြန်အမ်းပေးလိုက်ပါပြီ\nOrder ID: ${orderId}\n📌 အကြောင်းပြချက်: ${reasonText}\n⏱️ ${nowTime}`, true);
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
        await axios.post(`https://api.telegram.org/bot${BOT_TOKEN}/answerCallbackQuery`, { callback_query_id: callbackQueryId, text });
    } catch (e) {}
}
async function editTelegramMarkup(chatId, messageId, replyMarkup) {
    try {
        await axios.post(`https://api.telegram.org/bot${BOT_TOKEN}/editMessageReplyMarkup`, {
            chat_id: chatId,
            message_id: messageId,
            reply_markup: replyMarkup || { inline_keyboard: [] }
        });
    } catch (e) {}
}
async function editTelegramMessage(chatId, messageId, text, removeButtons = false, customMarkup = null) {
    const payload = { chat_id: chatId, message_id: messageId, text, parse_mode: 'Markdown' };
    if (customMarkup) payload.reply_markup = customMarkup;
    else if (removeButtons) payload.reply_markup = { inline_keyboard: [] };
    try {
        await axios.post(`https://api.telegram.org/bot${BOT_TOKEN}/editMessageText`, payload);
    } catch (e) {
        if (customMarkup) await editTelegramMarkup(chatId, messageId, customMarkup);
        else if (removeButtons) await editTelegramMarkup(chatId, messageId, { inline_keyboard: [] });
    }
}
async function editTelegramCaption(chatId, messageId, caption, removeButtons = false) {
    const payload = { chat_id: chatId, message_id: messageId, caption };
    if (removeButtons) payload.reply_markup = { inline_keyboard: [] };
    try {
        await axios.post(`https://api.telegram.org/bot${BOT_TOKEN}/editMessageCaption`, payload);
    } catch (e) {
        if (removeButtons) await editTelegramMarkup(chatId, messageId, { inline_keyboard: [] });
    }
}

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Server running on port ${PORT}`));

module.exports = app;