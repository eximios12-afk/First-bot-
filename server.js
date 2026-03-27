import express from "express";
import dotenv from "dotenv";
import twilio from "twilio";

dotenv.config({ path: "./.env" });

console.log("RAW ALERT_TO_WHATSAPP:", process.env.ALERT_TO_WHATSAPP);
console.log(
  Object.keys(process.env).filter(k =>
    k.includes("ALERT") || k.includes("WHATSAPP")
  )
);

console.log({
  SID: process.env.TWILIO_ACCOUNT_SID,
  TOKEN: process.env.TWILIO_AUTH_TOKEN,
  FROM: process.env.TWILIO_WHATSAPP_FROM,
  TO: process.env.ALERT_TO_WHATSAPP,
  WALLET: process.env.MONITORED_WALLET,
  SECRET: process.env.WEBHOOK_SECRET
});

const app = express();
app.use(express.json({ limit: "2mb" }));

const PORT = process.env.PORT || 3000;
const WEBHOOK_SECRET = process.env.WEBHOOK_SECRET;
const MONITORED_WALLET = process.env.MONITORED_WALLET;
const MIN_SOL = Number(process.env.MIN_SOL || 1);

const TWILIO_ACCOUNT_SID = process.env.TWILIO_ACCOUNT_SID;
const TWILIO_AUTH_TOKEN = process.env.TWILIO_AUTH_TOKEN;
const TWILIO_WHATSAPP_FROM = process.env.TWILIO_WHATSAPP_FROM;
const ALERT_TO_WHATSAPP = process.env.ALERT_TO_WHATSAPP;

if (
  !TWILIO_ACCOUNT_SID ||
  !TWILIO_AUTH_TOKEN ||
  !TWILIO_WHATSAPP_FROM ||
  !ALERT_TO_WHATSAPP ||
  !MONITORED_WALLET ||
  !WEBHOOK_SECRET
) {
  console.error("Missing required environment variables. Check your .env file.");
  process.exit(1);
}

const twilioClient = twilio(TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN);

function formatSol(value) {
  const num = Number(value || 0);
  if (Number.isNaN(num)) return "0";
  return num.toLocaleString(undefined, { maximumFractionDigits: 6 });
}

function getSolSpent(tx, wallet) {
  let spent = 0;

  if (Array.isArray(tx?.nativeTransfers)) {
    for (const transfer of tx.nativeTransfers) {
      const fromUser = transfer?.fromUserAccount || transfer?.from || "";
      const lamports = Number(transfer?.amount || 0);

      if (fromUser === wallet && lamports > 0) {
        spent += lamports / 1e9;
      }
    }
  }

  if (spent === 0 && Array.isArray(tx?.accountData)) {
    const walletRow = tx.accountData.find(
      (row) =>
        row?.account === wallet &&
        typeof row?.nativeBalanceChange === "number"
    );

    if (walletRow && walletRow.nativeBalanceChange < 0) {
      spent = Math.abs(walletRow.nativeBalanceChange) / 1e9;
    }
  }

  return spent;
}

function receivedToken(tx, wallet) {
  if (!Array.isArray(tx?.tokenTransfers)) return false;

  return tx.tokenTransfers.some((transfer) => {
    const toUser = transfer?.toUserAccount || transfer?.to || "";
    return toUser === wallet;
  });
}

function isLikelyBuy(tx, wallet) {
  const type = String(tx?.type || "").toUpperCase();

  if (type.includes("SWAP") || type.includes("BUY")) {
    return true;
  }

  const solSpent = getSolSpent(tx, wallet);
  return solSpent > 0 && receivedToken(tx, wallet);
}

function getBoughtTokenSummary(tx, wallet) {
  if (!Array.isArray(tx?.tokenTransfers)) {
    return "Token buy detected";
  }

  const incomingTransfers = tx.tokenTransfers.filter((transfer) => {
    const toUser = transfer?.toUserAccount || transfer?.to || "";
    return toUser === wallet;
  });

  if (incomingTransfers.length === 0) {
    return "Token buy detected";
  }

  const first = incomingTransfers[0];
  const mint = first?.mint || "unknown mint";
  const amount = first?.tokenAmount || first?.amount || "unknown amount";

  return `Bought ${amount} of token ${mint}`;
}

async function sendWhatsAppMessage(message) {
  return twilioClient.messages.create({
    from: TWILIO_WHATSAPP_FROM,
    to: ALERT_TO_WHATSAPP,
    body: message
  });
}

app.get("/", (req, res) => {
  res.send("Solana WhatsApp alert bot is running.");
});

app.get("/test-whatsapp", async (req, res) => {
  try {
    await sendWhatsAppMessage(
      "✅ Test message from your Solana wallet alert bot."
    );
    res.send("WhatsApp test message sent successfully.");
  } catch (error) {
    console.error("Twilio test error:", error?.message || error);
    res.status(500).send("Failed to send test WhatsApp message.");
  }
});

app.post("/webhook", async (req, res) => {
  try {
    const incomingSecret = req.headers["authorization"];

    if (incomingSecret !== WEBHOOK_SECRET) {
      return res.status(401).json({ ok: false, error: "Unauthorized" });
    }

    const events = Array.isArray(req.body) ? req.body : [req.body];

    for (const tx of events) {
      const feePayer = tx?.feePayer || "";
      const signature = tx?.signature || tx?.transactionSignature || "unknown";

      const involvedAccounts = Array.isArray(tx?.accountData)
        ? tx.accountData.map((row) => row.account)
        : [];

      const walletInvolved =
        feePayer === MONITORED_WALLET ||
        involvedAccounts.includes(MONITORED_WALLET);

      if (!walletInvolved) continue;
      if (!isLikelyBuy(tx, MONITORED_WALLET)) continue;

      const solSpent = getSolSpent(tx, MONITORED_WALLET);
      if (solSpent < MIN_SOL) continue;

      const summary = getBoughtTokenSummary(tx, MONITORED_WALLET);
      const explorerLink = `https://solscan.io/tx/${signature}`;

      const message =
        `🚨 Wallet Buy Alert\n\n` +
        `Wallet: ${MONITORED_WALLET}\n` +
        `Spent: ${formatSol(solSpent)} SOL\n` +
        `Action: ${summary}\n` +
        `Transaction: ${signature}\n` +
        `View: ${explorerLink}`;

      await sendWhatsAppMessage(message);
      console.log(`Alert sent for transaction: ${signature}`);
    }

    return res.json({ ok: true });
  } catch (error) {
    console.error("Webhook processing error:", error?.message || error);
    return res.status(500).json({ ok: false, error: "Internal server error" });
  }
});

app.get("/test-whatsapp", async (req, res) => {
  try {
    await sendWhatsApp("✅ Test message from your Solana alert bot");
    res.send("WhatsApp test sent");
  } catch (e) {
    console.error(e);
    res.status(500).send("Test failed");
  }
});

app.listen(PORT, () => {
  console.log(`Server is running on port ${PORT}`);
});