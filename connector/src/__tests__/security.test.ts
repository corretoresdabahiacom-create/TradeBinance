import { describe, expect, it } from "vitest";
import { redactSecrets } from "../logger";
import { isKnownPushEndpoint } from "../notify/notifier";

describe("segredos fora dos logs", () => {
  it("mascara token do Telegram, apikey, Bearer e valores de variáveis secretas", () => {
    const tg = "fetch failed https://api.telegram.org/bot123456789:AAHabcdefghijklmnopqrstuvwxyz012345/sendMessage";
    expect(redactSecrets(tg)).not.toMatch(/AAHabc/);
    expect(redactSecrets("GET https://api.callmebot.com/whatsapp.php?phone=55&apikey=SEGREDO123&text=oi")).toContain("apikey=***");
    expect(redactSecrets("Authorization: Bearer abcdefghijklmnop12345")).not.toContain("abcdefghijklmnop12345");
    expect(redactSecrets("erro com minha-senha-longa aqui", { INGEST_TOKEN: "minha-senha-longa", SYMBOL: "BTCUSDT" })).toBe("erro com *** aqui");
    expect(redactSecrets("símbolo BTCUSDT", { SYMBOL: "BTCUSDT" })).toBe("símbolo BTCUSDT");
  });
});

describe("endereços de aviso (push)", () => {
  it("só provedores oficiais", () => {
    expect(isKnownPushEndpoint("https://fcm.googleapis.com/fcm/send/x")).toBe(true);
    expect(isKnownPushEndpoint("https://updates.push.services.mozilla.com/x")).toBe(true);
    expect(isKnownPushEndpoint("https://evil.example/x")).toBe(false);
    expect(isKnownPushEndpoint("http://fcm.googleapis.com/x")).toBe(false);
    expect(isKnownPushEndpoint("https://fcm.googleapis.com.evil.io/x")).toBe(false);
    expect(isKnownPushEndpoint("nao-e-url")).toBe(false);
  });
});
